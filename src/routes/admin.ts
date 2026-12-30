// /admin: the dashboard is a Vue SPA (app/, served from Workers static assets). This file is its JSON
// API under /admin/api, plus the few routes that must stay on the server: the Cloudflare OAuth
// round trip and the CSV download. Auth: Cloudflare Access (if set up) or the emailed-code session.
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { desc, eq } from "drizzle-orm";
import type { Env } from "../env";
import { auditLog, events } from "../db/schema";
import { createApiKey, listApiKeys, revokeApiKey, SCOPES, type ApiKey } from "../core/apikeys";
import { adminEmails, makeSession, readSession, requestLoginCode, SESSION_COOKIE, verifyLoginCode } from "../core/auth";
import { cachedSendingDomains, getSetting, verifyAccessJwt, type AccessConfig } from "../core/cloudflare";
import {
  campaignCounts,
  campaignView,
  cancelCampaign,
  createCampaign,
  deleteDraft,
  getCampaign,
  listCampaigns,
  resumeCampaign,
  scheduleCampaign,
  setCampaignHidden,
  sendTest,
  unscheduleCampaign,
  updateCampaign,
} from "../core/campaigns";
import { getBaseUrl, makeCtx, type Ctx } from "../core/context";
import { createPublication, listPublications, publicationView, updatePublication, type Publication } from "../core/publications";
import { fillPlaceholders, renderCampaignDocument } from "../core/render";
import { subscriberStats } from "../core/stats";
import {
  addSubscriber,
  eraseSubscriber,
  exportSubscribersCsv,
  getSubscriber,
  importSubscribersCsv,
  listSubscribers,
  subscriberView,
  unsubscribe,
} from "../core/subscribers";
import { AppError } from "../lib/util";
import { cloudflareApi, cloudflareOAuthRoutes } from "./admin-cloudflare";

export type AdminEnv = { Bindings: Env; Variables: { ctx: Ctx; email: string; pubs: Publication[]; pub: Publication | null } };
export type C = Context<AdminEnv>;

export const admin = new Hono<AdminEnv>();
const api = new Hono<AdminEnv>();

const ok = (c: C, data: unknown = { ok: true }, status = 200) => c.json(data as object, status as 200);

export async function readJson(c: Context): Promise<Record<string, unknown>> {
  const ct = c.req.header("content-type") ?? "";
  if (ct.includes("multipart/form-data") || ct.includes("application/x-www-form-urlencoded")) return (await c.req.parseBody({ all: true })) as Record<string, unknown>;
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== "object" || Array.isArray(b)) return {};
  return b as Record<string, unknown>;
}

const keyView = ({ hash: _h, ...k }: ApiKey) => k;

const tagsFrom = (v: unknown) => {
  const list = Array.isArray(v) ? v : String(v ?? "").split(",");
  const tags = list.map((t) => String(t).trim()).filter(Boolean);
  return tags.length ? { tags } : null;
};

function pubInput(f: Record<string, unknown>) {
  const s = (k: string) => (f[k] === undefined || f[k] === null ? "" : String(f[k]));
  return {
    name: s("name"),
    slug: s("slug") || undefined,
    description: s("description"),
    fromName: s("fromName"),
    fromEmail: s("fromEmail"),
    replyTo: s("replyTo") || null,
    websiteUrl: s("websiteUrl") || null,
    footerAddress: s("footerAddress"),
    allowedOrigins: (Array.isArray(f.allowedOrigins) ? f.allowedOrigins.map(String) : s("allowedOrigins").split(/\s+/)).filter(Boolean),
    webhookUrl: s("webhookUrl") || null,
    sender: (f.sender === "ses" ? "ses" : "cloudflare") as "ses" | "cloudflare",
    doubleOptIn: f.doubleOptIn !== false && f.doubleOptIn !== "false",
    // Left alone when absent, so a dashboard tab from before this setting can't turn the archive back on.
    archiveEnabled: f.archiveEnabled === undefined ? undefined : f.archiveEnabled !== false && f.archiveEnabled !== "false",
  };
}

function embedSnippet(base: string, slug: string) {
  return `<form data-pigeonflare method="post" action="${base}/public/${slug}/subscribe">
  <input type="email" name="email" placeholder="you@example.com" required>
  <input type="hidden" name="source" value="footer">
  <div style="position:absolute;left:-10000px" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>
  <button type="submit">Subscribe</button>
  <p data-pf-message></p>
</form>
<script src="${base}/embed.js" defer></script>`;
}

// ---------- errors ----------

api.onError((err, c) => {
  if (err instanceof AppError) return c.json({ error: { code: err.code, message: err.message } }, err.status as 400);
  console.error(err);
  return c.json({ error: { code: "internal_error", message: "Something went wrong." } }, 500);
});
api.notFound((c) => c.json({ error: { code: "not_found", message: "No such endpoint." } }, 404));

// ---------- sign-in (no session needed) ----------

api.post("/login", async (c) => {
  const f = await readJson(c);
  await requestLoginCode(makeCtx(c.env, "public"), String(f.email ?? ""));
  return ok(c, { sent: true });
});

api.post("/login/verify", async (c) => {
  const f = await readJson(c);
  const ctx = makeCtx(c.env, "public");
  const email = await verifyLoginCode(ctx, String(f.email ?? ""), String(f.code ?? ""));
  if (!email) {
    // Already signed in (the code form was sent twice): that's fine.
    if (await readSession(ctx, getCookie(c, SESSION_COOKIE))) return ok(c, { signedIn: true });
    throw new AppError(400, "bad_code", "That code is wrong or expired.");
  }
  setCookie(c, SESSION_COOKIE, await makeSession(c.env.APP_SECRET, email), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: 14 * 24 * 3600,
  });
  return ok(c, { signedIn: true });
});

api.post("/logout", (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return ok(c);
});

// ---------- everything below needs a session ----------

async function authenticate(c: C) {
  const ctx = makeCtx(c.env, "user");
  const accessEmail = await verifyAccessJwt(ctx, c.req.header("cf-access-jwt-assertion")).catch(() => null);
  const email = (accessEmail && adminEmails(ctx).includes(accessEmail) ? accessEmail : null) ?? (await readSession(ctx, getCookie(c, SESSION_COOKIE)));
  if (!email) return null;
  ctx.actor = `user:${email}`;
  const pubs = await listPublications(ctx);
  const chosen = getCookie(c, "pf_pub");
  c.set("ctx", ctx);
  c.set("email", email);
  c.set("pubs", pubs);
  c.set("pub", pubs.find((p) => p.id === chosen) ?? pubs[0] ?? null);
  return email;
}

/** CSRF: state-changing requests must come from our own origin. */
function sameOrigin(c: C) {
  if (c.req.method === "GET" || c.req.method === "HEAD") return true;
  const origin = c.req.header("origin");
  return !origin || origin === new URL(c.req.url).origin;
}

api.use("*", async (c, next) => {
  if (c.req.path.startsWith("/admin/api/login") || c.req.path === "/admin/api/logout" || c.req.path === "/admin/api/session") return next();
  if (!sameOrigin(c)) return c.json({ error: { code: "forbidden", message: "Cross-origin request refused." } }, 403);
  if (!(await authenticate(c))) return c.json({ error: { code: "unauthorized", message: "Sign in first." } }, 401);
  await next();
});

const P = (c: C) => {
  const p = c.get("pub");
  if (!p) throw new AppError(409, "no_publication", "Create a newsletter first.");
  return p;
};

// Not behind the auth check: the SPA asks this first, and "not signed in" is an answer, not an error.
api.get("/session", async (c) => {
  if (!(await authenticate(c))) return ok(c, { signedIn: false });
  const ctx = c.get("ctx");
  const access = await getSetting<AccessConfig>(ctx, "access");
  return ok(c, {
    signedIn: true,
    email: c.get("email"),
    publications: c.get("pubs").map((p) => ({ id: p.id, name: p.name, slug: p.slug })),
    publication: c.get("pub") ? publicationView(c.get("pub")!) : null,
    baseUrl: await getBaseUrl(ctx),
    access: access ? { hostname: access.hostname } : null,
  });
});

api.post("/switch", async (c) => {
  const f = await readJson(c);
  const id = String(f.publicationId ?? "");
  if (!c.get("pubs").some((p) => p.id === id)) throw new AppError(404, "not_found", "No such newsletter.");
  setCookie(c, "pf_pub", id, { path: "/admin", sameSite: "Lax", httpOnly: true });
  return ok(c);
});

// ---------- overview ----------

api.get("/overview", async (c) => {
  const ctx = c.get("ctx");
  const p = P(c);
  const [stats, recent, activity] = await Promise.all([
    subscriberStats(ctx, p.id),
    listCampaigns(ctx, p.id, { limit: 5 }),
    ctx.db.select().from(auditLog).where(eq(auditLog.publicationId, p.id)).orderBy(desc(auditLog.at)).limit(12).all(),
  ]);
  return ok(c, {
    stats,
    recent: recent.map((r) => ({ id: r.id, subject: r.subject, status: r.status, sentAt: r.sentAt, scheduledAt: r.scheduledAt, createdAt: r.createdAt })),
    activity: activity.map((a) => ({ id: a.id, at: a.at, actor: a.actor, action: a.action, target: a.target })),
  });
});

// ---------- subscribers ----------

api.get("/subscribers", async (c) => {
  const r = await listSubscribers(c.get("ctx"), P(c).id, {
    status: c.req.query("status") || null,
    q: c.req.query("q") || null,
    cursor: c.req.query("cursor"),
    limit: Math.min(100, Number(c.req.query("limit")) || 50),
  });
  return ok(c, { data: r.data, nextCursor: r.nextCursor });
});

api.post("/subscribers", async (c) => {
  const f = await readJson(c);
  const r = await addSubscriber(c.get("ctx"), P(c).id, { email: f.email, source: "dashboard", tags: tagsFrom(f.tags)?.tags ?? [] });
  return ok(c, r, r.created ? 201 : 200);
});

api.post("/subscribers/import", async (c) => {
  const f = await c.req.parseBody();
  const file = f.file;
  if (!(file instanceof File)) throw new AppError(400, "no_file", "Choose a CSV file.");
  const r = await importSubscribersCsv(c.get("ctx"), P(c).id, await file.text(), { optedIn: f.opted_in === "1" || f.opted_in === "true", source: `import:${file.name}`.slice(0, 80) });
  return ok(c, r);
});

api.get("/subscribers/export.csv", async (c) => {
  const p = P(c);
  const csv = await exportSubscribersCsv(c.get("ctx"), p.id);
  return c.body(csv, 200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${p.slug}-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
});

api.get("/subscribers/:id", async (c) => {
  const ctx = c.get("ctx");
  const s = await getSubscriber(ctx, P(c).id, c.req.param("id"));
  const evs = await ctx.db.select().from(events).where(eq(events.subscriberId, s.id)).orderBy(desc(events.at)).limit(50).all();
  return ok(c, { subscriber: subscriberView(s), events: evs.map((e) => ({ id: e.id, at: e.at, type: e.type, data: e.data })) });
});

api.post("/subscribers/:id/unsubscribe", async (c) => {
  const s = await getSubscriber(c.get("ctx"), P(c).id, c.req.param("id"));
  await unsubscribe(c.get("ctx"), s.id, { method: "dashboard" });
  return ok(c);
});

api.post("/subscribers/:id/erase", async (c) => {
  await eraseSubscriber(c.get("ctx"), P(c).id, c.req.param("id"));
  return ok(c);
});

// ---------- campaigns ----------

api.get("/campaigns", async (c) => {
  const rows = await listCampaigns(c.get("ctx"), P(c).id, { limit: 200 });
  return ok(c, {
    data: rows.map((r) => ({ id: r.id, subject: r.subject, status: r.status, hidden: r.hidden, createdBy: r.createdBy, sentAt: r.sentAt, scheduledAt: r.scheduledAt, createdAt: r.createdAt })),
  });
});

const campaignInput = (f: Record<string, unknown>) => ({
  subject: f.subject,
  preheader: f.preheader,
  markdown: f.markdown,
  slug: f.slug ? String(f.slug) : undefined,
  segment: tagsFrom(f.tags),
});

api.post("/campaigns", async (c) => {
  const cmp = await createCampaign(c.get("ctx"), P(c).id, campaignInput(await readJson(c)));
  return ok(c, { id: cmp.id }, 201);
});

api.get("/campaigns/:id", async (c) => {
  const ctx = c.get("ctx");
  const p = P(c);
  const cmp = await getCampaign(ctx, p.id, c.req.param("id"));
  const view = await campaignView(ctx, cmp);
  return ok(c, {
    ...view,
    updatedAt: cmp.updatedAt,
    preview: fillPlaceholders(renderCampaignDocument(p, cmp), { unsubscribeUrl: "#", archiveUrl: "#" }),
  });
});

api.put("/campaigns/:id", async (c) => {
  await updateCampaign(c.get("ctx"), P(c).id, c.req.param("id"), campaignInput(await readJson(c)));
  return ok(c);
});

api.delete("/campaigns/:id", async (c) => {
  await deleteDraft(c.get("ctx"), P(c).id, c.req.param("id"));
  return ok(c);
});

api.post("/campaigns/:id/test", async (c) => {
  const f = await readJson(c);
  return ok(c, await sendTest(c.get("ctx"), P(c).id, c.req.param("id"), f.to ?? c.get("email")));
});

api.post("/campaigns/:id/schedule", async (c) => {
  const f = await readJson(c);
  const at = String(f.at ?? "");
  await scheduleCampaign(c.get("ctx"), P(c).id, c.req.param("id"), { at: /Z|[+-]\d\d:\d\d$/.test(at) ? at : `${at}:00Z` });
  return ok(c);
});

api.post("/campaigns/:id/send-now", async (c) => {
  await scheduleCampaign(c.get("ctx"), P(c).id, c.req.param("id"), { now: true });
  return ok(c);
});

for (const [action, fn] of [
  ["cancel", cancelCampaign],
  ["resume", resumeCampaign],
  ["unschedule", unscheduleCampaign],
] as const) {
  api.post(`/campaigns/:id/${action}`, async (c) => {
    await fn(c.get("ctx"), P(c).id, c.req.param("id"));
    return ok(c);
  });
}

api.post("/campaigns/:id/visibility", async (c) => {
  const f = await readJson(c);
  await setCampaignHidden(c.get("ctx"), P(c).id, c.req.param("id"), f.hidden);
  return ok(c);
});

api.get("/campaigns/:id/counts", async (c) => {
  const cmp = await getCampaign(c.get("ctx"), P(c).id, c.req.param("id"));
  return ok(c, { status: cmp.status, counts: await campaignCounts(c.get("ctx"), cmp.id) });
});

// ---------- API keys ----------

api.get("/keys", async (c) => {
  const keys = await listApiKeys(c.get("ctx"), P(c).id);
  return ok(c, { data: keys.map(keyView), scopes: SCOPES });
});

api.post("/keys", async (c) => {
  const f = await readJson(c);
  const scopes = ([] as unknown[]).concat(f.scopes ?? []).map(String);
  const { key, apiKey } = await createApiKey(c.get("ctx"), P(c).id, String(f.name ?? ""), scopes);
  return ok(c, { key, apiKey: keyView(apiKey) }, 201);
});

api.post("/keys/:id/revoke", async (c) => {
  await revokeApiKey(c.get("ctx"), P(c).id, c.req.param("id"));
  return ok(c);
});

// ---------- settings ----------

api.get("/settings", async (c) => {
  const ctx = c.get("ctx");
  const p = c.get("pub");
  const base = await getBaseUrl(ctx);
  const { domains } = await cachedSendingDomains(ctx);
  return ok(c, {
    publication: p ? publicationView(p) : null,
    sendingDomains: domains.filter((d) => d.enabled).map((d) => d.name),
    snippet: p ? embedSnippet(base, p.slug) : null,
  });
});

api.put("/settings", async (c) => {
  const p = await updatePublication(c.get("ctx"), P(c).id, pubInput(await readJson(c)));
  return ok(c, { publication: publicationView(p) });
});

api.post("/publications", async (c) => {
  const p = await createPublication(c.get("ctx"), pubInput(await readJson(c)));
  setCookie(c, "pf_pub", p.id, { path: "/admin", sameSite: "Lax", httpOnly: true });
  return ok(c, { publication: publicationView(p) }, 201);
});

cloudflareApi(api);

admin.route("/api", api);

// OAuth with Cloudflare needs real redirects, so it stays server-side.
admin.use("/cloudflare/*", async (c, next) => {
  if (!(await authenticate(c))) return c.redirect("/admin/login", 303);
  if (!sameOrigin(c)) return c.text("Cross-origin request refused", 403);
  await next();
});
cloudflareOAuthRoutes(admin);

// Everything else under /admin is the SPA: hashed files from the build, index.html for routes.
admin.get("*", async (c) => {
  if (!c.env.ASSETS) return c.text("The dashboard isn't built. Run `npm run build:app`.", 503);
  const res = await c.env.ASSETS.fetch(new Request(new URL(c.req.path, c.req.url)));
  if (res.status !== 404 && !c.req.path.endsWith("/") && /\.[a-z0-9]+$/i.test(c.req.path)) {
    const h = new Headers(res.headers);
    if (c.req.path.startsWith("/admin/assets/")) h.set("cache-control", "public, max-age=31536000, immutable");
    return new Response(res.body, { status: res.status, headers: h });
  }
  const index = await c.env.ASSETS.fetch(new Request(new URL("/admin/index.html", c.req.url)));
  const h = new Headers(index.headers);
  h.set("cache-control", "no-cache");
  h.set("x-robots-tag", "noindex");
  return new Response(index.body, { status: 200, headers: h });
});
