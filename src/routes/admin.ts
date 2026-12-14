import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { desc, eq } from "drizzle-orm";
import type { Env } from "../env";
import { auditLog, events } from "../db/schema";
import { createApiKey, listApiKeys, revokeApiKey, SCOPES } from "../core/apikeys";
import { adminEmails, makeSession, readSession, requestLoginCode, SESSION_COOKIE, verifyLoginCode } from "../core/auth";
import { cachedSendingDomains, getSetting, verifyAccessJwt, type AccessConfig, type SendingDomain } from "../core/cloudflare";
import { cloudflareRoutes } from "./admin-cloudflare";
import {
  campaignCounts,
  cancelCampaign,
  createCampaign,
  deleteDraft,
  getCampaign,
  listCampaigns,
  resumeCampaign,
  scheduleCampaign,
  sendTest,
  unscheduleCampaign,
  updateCampaign,
  type Campaign,
} from "../core/campaigns";
import { getBaseUrl, makeCtx, type Ctx } from "../core/context";
import { archiveUrl } from "../core/links";
import { createPublication, listPublications, updatePublication, type Publication } from "../core/publications";
import { fillPlaceholders, renderCampaignDocument } from "../core/render";
import { subscriberStats } from "../core/stats";
import {
  addSubscriber,
  eraseSubscriber,
  exportSubscribersCsv,
  getSubscriber,
  importSubscribersCsv,
  listSubscribers,
  unsubscribe,
} from "../core/subscribers";
import { AppError } from "../lib/util";
import { html, mascot, messagePage, page, raw, type Raw } from "../views/layout";
import {
  actionButton,
  alert,
  button,
  card,
  check,
  empty,
  field,
  icon,
  input,
  linkButton,
  pageHeader,
  select,
  stat,
  statusBadge,
  table,
  textarea,
  type IconName,
} from "../views/ui";

export type AdminEnv = { Bindings: Env; Variables: { ctx: Ctx; email: string; pubs: Publication[]; pub: Publication | null } };
export type C = Context<AdminEnv>;

export const admin = new Hono<AdminEnv>();

const fmtDate = (t: number | null | undefined) =>
  t ? new Date(t).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "—";

function flash(c: C) {
  const ok = c.req.query("ok");
  const err = c.req.query("err");
  return html`${ok ? alert("success", ok) : ""}${err ? alert("destructive", err) : ""}`;
}

const back = (c: C, path: string, msg: { ok?: string; err?: string }) => {
  const q = new URLSearchParams(msg as Record<string, string>).toString();
  return c.redirect(`/admin${path}${path.includes("?") ? "&" : "?"}${q}`, 303);
};

const NAV: { href: string; label: string; key: string; icon: IconName }[] = [
  { href: "", label: "Overview", key: "home", icon: "home" },
  { href: "/subscribers", label: "Subscribers", key: "subs", icon: "users" },
  { href: "/campaigns", label: "Campaigns", key: "campaigns", icon: "send" },
];
const NAV_SETUP: typeof NAV = [
  { href: "/keys", label: "API keys", key: "keys", icon: "key" },
  { href: "/cloudflare", label: "Cloudflare", key: "cloudflare", icon: "cloud" },
  { href: "/settings", label: "Settings", key: "settings", icon: "settings" },
];

function shell(c: C, title: string, active: string, body: Raw) {
  const pubs = c.get("pubs");
  const current = c.get("pub");
  const link = (n: (typeof NAV)[number]) =>
    html`<li data-slot="sidebar-item"><a data-slot="sidebar-link" href="/admin${n.href}"${active === n.key ? raw(' aria-current="page" data-active') : ""}><span data-slot="sidebar-icon">${icon(n.icon)}</span><span data-slot="sidebar-text">${n.label}</span></a></li>`;
  return c.html(
    page({
      title: `${title} · Pigeonflare`,
      noindex: true,
      body: html`<div class="pf-app"><aside data-slot="sidebar">
<div data-slot="sidebar-head"><a data-slot="sidebar-brand" class="pf-brand" href="/admin">${mascot(30)}<b>Pigeonflare</b></a></div>
<div class="pf-pub">${
        pubs.length > 1
          ? html`<form method="post" action="/admin/switch">${select(
              { name: "pub", onchange: "this.form.submit()", "aria-label": "Newsletter" },
              pubs.map((p) => ({ value: p.id, label: p.name, selected: p.id === current?.id })),
            )}<noscript>${button("Switch", { size: "sm" })}</noscript></form>`
          : current
            ? html`<span class="pf-pub-name" title="${current.name}">${current.name}</span>`
            : ""
      }</div>
<nav data-slot="sidebar-nav" aria-label="Main">
<div data-slot="sidebar-group"><p data-slot="sidebar-label">Newsletter</p><ul>${NAV.map(link)}</ul></div>
<div data-slot="sidebar-group"><p data-slot="sidebar-label">Setup</p><ul>${NAV_SETUP.map(link)}</ul></div>
</nav>
<div class="pf-side-foot"><span class="pf-who pf-small pf-muted" title="${c.get("email")}">${c.get("email")}</span>
<form method="post" action="/admin/logout">${button("Sign out", { variant: "ghost", size: "sm", icon: "logout" })}</form></div>
</aside><main class="pf-main"><div class="pf-stack-lg">${flash(c)}${body}</div></main></div>`,
    }),
  );
}

// ---------- auth ----------

admin.get("/login", async (c) => {
  // Already signed in (for example, the code form was submitted twice): go straight in.
  if (await readSession(makeCtx(c.env, "public"), getCookie(c, SESSION_COOKIE))) return c.redirect("/admin", 303);
  const access = await getSetting<AccessConfig>(makeCtx(c.env, "public"), "access");
  const onAccessHost = access && new URL(c.req.url).hostname === access.hostname;
  const sent = c.req.query("sent");
  const email = c.req.query("email") ?? "";
  const err = c.req.query("err");
  const signInWithAccess =
    access && !onAccessHost
      ? html`<p class="pf-small pf-muted">Or <a href="https://${access.hostname}/admin">sign in with Cloudflare Access</a> on ${access.hostname}.</p>`
      : "";
  return c.html(
    messagePage(
      "Sign in",
      sent
        ? html`<p class="pf-muted">If <strong>${email}</strong> is an admin address, a 6-digit code is on its way.</p>
${err ? alert("destructive", err) : ""}
<form class="pf-form" method="post" action="/admin/login/verify"><input type="hidden" name="email" value="${email}">
${field("Code", input({ name: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}", required: true, autofocus: true, class: "pf-mono" }))}
${button("Sign in", { variant: "solid" })}</form><p class="pf-small"><a href="/admin/login">Use another address</a></p>`
        : html`${err ? alert("destructive", err) : ""}<form class="pf-form" method="post" action="/admin/login">
${field("Email", input({ type: "email", name: "email", required: true, autofocus: true, autocomplete: "email" }))}${button("Email me a code", { variant: "solid", icon: "mail" })}</form>
${signInWithAccess}`,
    ),
  );
});

admin.post("/login", async (c) => {
  const form = await c.req.parseBody();
  const email = String(form.email ?? "");
  const ctx = makeCtx(c.env, "public");
  try {
    await requestLoginCode(ctx, email);
  } catch (err) {
    console.error(err);
    return c.redirect(`/admin/login?err=${encodeURIComponent((err as Error).message)}`, 303);
  }
  return c.redirect(`/admin/login?sent=1&email=${encodeURIComponent(email)}`, 303);
});

admin.post("/login/verify", async (c) => {
  const form = await c.req.parseBody();
  const email = String(form.email ?? "");
  const ctx = makeCtx(c.env, "public");
  const ok = await verifyLoginCode(ctx, email, String(form.code ?? ""));
  if (!ok && (await readSession(ctx, getCookie(c, SESSION_COOKIE)))) return c.redirect("/admin", 303);
  if (!ok) return c.redirect(`/admin/login?sent=1&email=${encodeURIComponent(email)}&err=${encodeURIComponent("That code is wrong or expired.")}`, 303);
  setCookie(c, SESSION_COOKIE, await makeSession(c.env.APP_SECRET, ok), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: 14 * 24 * 3600,
  });
  return c.redirect("/admin", 303);
});

// Everything below needs a session.
admin.use("*", async (c, next) => {
  if (c.req.path.startsWith("/admin/login")) return next();
  const ctx = makeCtx(c.env, "user");
  // Cloudflare Access (if set up) signs each request; otherwise fall back to the emailed-code session.
  const accessEmail = await verifyAccessJwt(ctx, c.req.header("cf-access-jwt-assertion")).catch(() => null);
  const email =
    (accessEmail && adminEmails(ctx).includes(accessEmail) ? accessEmail : null) ?? (await readSession(ctx, getCookie(c, SESSION_COOKIE)));
  if (!email) return c.redirect("/admin/login", 303);
  // CSRF: state-changing requests must come from our own origin.
  if (c.req.method === "POST") {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin) return c.text("Cross-origin request refused", 403);
  }
  ctx.actor = `user:${email}`;
  const pubs = await listPublications(ctx);
  const chosen = getCookie(c, "pf_pub");
  c.set("ctx", ctx);
  c.set("email", email);
  c.set("pubs", pubs);
  c.set("pub", pubs.find((p) => p.id === chosen) ?? pubs[0] ?? null);
  if (!c.get("pub") && !c.req.path.startsWith("/admin/settings") && c.req.path !== "/admin/logout") return c.redirect("/admin/settings", 303);
  await next();
});

admin.onError((err, c) => {
  if (err instanceof AppError) {
    const ref = c.req.header("referer");
    const path = ref ? new URL(ref).pathname.replace(/^\/admin/, "") || "" : "";
    return back(c as C, path, { err: err.message });
  }
  console.error(err);
  return c.text("Internal error", 500);
});

admin.post("/logout", (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.redirect("/admin/login", 303);
});

admin.post("/switch", async (c) => {
  const form = await c.req.parseBody();
  setCookie(c, "pf_pub", String(form.pub ?? ""), { path: "/admin", sameSite: "Lax", httpOnly: true });
  return c.redirect("/admin", 303);
});

const P = (c: C) => c.get("pub")!;

// ---------- overview ----------

admin.get("/", async (c) => {
  const ctx = c.get("ctx");
  const p = P(c);
  const s = await subscriberStats(ctx, p.id);
  const recent = await listCampaigns(ctx, p.id, { limit: 5 });
  const max = Math.max(1, ...s.growthByWeek.map((w) => w.confirmed));
  const activity = await ctx.db.select().from(auditLog).where(eq(auditLog.publicationId, p.id)).orderBy(desc(auditLog.at)).limit(12).all();
  const base = await getBaseUrl(ctx);
  return shell(
    c,
    "Overview",
    "home",
    html`${pageHeader(p.name, {
      description: html`Archive: <a href="${base}/p/${p.slug}">${base.replace(/^https?:\/\//, "")}/p/${p.slug}</a>`,
      actions: linkButton("/admin/campaigns/new", "New campaign", { variant: "solid", icon: "plus" }),
    })}
<div class="pf-stats">${(["active", "pending", "unsubscribed", "bounced", "complained"] as const).map((k) =>
      stat(html`<span class="pf-stat-label">${k}</span>`, (s.byStatus[k] ?? 0).toLocaleString("en"), k === "active" ? "good" : undefined),
    )}</div>
<div class="pf-two">
${card({
  title: "New confirmed subscribers",
  description: "Last 12 weeks, Monday to Sunday (UTC).",
  body: html`<div class="pf-bars" role="img" aria-label="Confirmed subscribers per week">${s.growthByWeek.map(
    (w) => html`<div class="b" title="${w.weekStart}: +${w.confirmed} / -${w.lost}"><span>${w.confirmed || ""}</span><i style="height:${Math.round((w.confirmed / max) * 100)}px"></i></div>`,
  )}</div>`,
})}
${card({
  title: "Recent campaigns",
  action: linkButton("/admin/campaigns", "All", { variant: "ghost", size: "sm" }),
  flush: true,
  body: recent.length
    ? table(
        ["Subject", "Status"],
        recent.map((r) => html`<tr><td><a href="/admin/campaigns/${r.id}">${r.subject}</a></td><td>${statusBadge(r.status)}</td></tr>`),
      )
    : html`<div style="padding:0 20px 20px">${empty({ icon: "send", title: "No campaigns yet", body: "Write one, send yourself a test, then schedule it." })}</div>`,
})}
</div>
${card({
  title: "Activity",
  description: "Who changed what, from the dashboard, the API and the MCP server.",
  flush: true,
  body: table(
    ["When", "Who", "What"],
    activity.map(
      (a) => html`<tr><td class="pf-small pf-muted" style="white-space:nowrap">${fmtDate(a.at)}</td><td class="pf-mono pf-small">${a.actor}</td><td>${a.action} <span class="pf-muted pf-small">${a.target ?? ""}</span></td></tr>`,
    ),
    "Nothing yet.",
  ),
})}`,
  );
});

// ---------- subscribers ----------

admin.get("/subscribers", async (c) => {
  const ctx = c.get("ctx");
  const p = P(c);
  const status = c.req.query("status") || null;
  const q = c.req.query("q") || null;
  const r = await listSubscribers(ctx, p.id, { status, q, cursor: c.req.query("cursor"), limit: 50 });
  const qs = (extra: Record<string, string>) => new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}), ...extra }).toString();
  const statusOpts = ["active", "pending", "unsubscribed", "bounced", "complained"];
  return shell(
    c,
    "Subscribers",
    "subs",
    html`${pageHeader("Subscribers", {
      description: `Everyone on ${p.name}, newest first.`,
      actions: linkButton("/admin/subscribers/export.csv", "Export CSV", { icon: "download" }),
    })}
${card({
  flush: true,
  body: html`<form class="pf-row" method="get" style="padding:16px 20px;border-bottom:1px solid var(--ui-border)">
${input({ type: "search", name: "q", value: q ?? "", placeholder: "Search email", "aria-label": "Search email", style: "max-width:280px" })}
${select({ name: "status", "aria-label": "Status" }, [{ value: "", label: "All statuses" }, ...statusOpts.map((x) => ({ value: x, selected: x === status }))])}
${button("Filter")}${q || status ? linkButton("/admin/subscribers", "Clear", { variant: "ghost" }) : ""}</form>
${table(
  ["Email", "Status", "Source", "Tags", "Joined", ""],
  r.data.map(
    (s) => html`<tr><td><a href="/admin/subscribers/${s.id}">${s.email}</a></td><td>${statusBadge(s.status)}</td><td class="pf-small pf-muted">${s.source ?? ""}</td><td class="pf-small">${s.tags.join(", ")}</td><td class="pf-small pf-muted" style="white-space:nowrap">${fmtDate(s.createdAt)}</td>
<td class="pf-num">${linkButton(`/admin/subscribers/${s.id}`, "Open", { variant: "ghost", size: "sm" })}</td></tr>`,
  ),
  q || status ? "No subscribers match." : "No subscribers yet. Add one below, import a CSV, or put the form on your site.",
)}`,
})}
${r.nextCursor ? html`<div class="pf-row">${linkButton(`/admin/subscribers?${qs({ cursor: r.nextCursor })}`, "Next page")}</div>` : ""}
<div class="pf-two">
${card({
  title: "Add one subscriber",
  description: p.doubleOptIn ? "They get a confirmation email first." : "They're added as active right away.",
  body: html`<form class="pf-form" method="post" action="/admin/subscribers/add">${field("Email", input({ type: "email", name: "email", required: true }))}
${field("Tags", input({ name: "tags" }), "Comma-separated")}
<div>${button(html`Add${p.doubleOptIn ? " and send confirmation" : ""}`, { variant: "solid", icon: "plus" })}</div></form>`,
})}
${card({
  title: "Import CSV",
  description: "Imported addresses become active right away. Suppressed and existing addresses are skipped, and the import is recorded in the audit log.",
  body: html`<form class="pf-form" method="post" action="/admin/subscribers/import" enctype="multipart/form-data">
${field("File", input({ type: "file", name: "file", accept: ".csv,text/csv", required: true }), html`Needs an <code>email</code> column. Optional <code>tags</code> (separate with ;). Other columns become fields.`)}
${check({ name: "opted_in", value: "1", required: true }, html`Everyone on this list opted in to receive ${p.name}.`)}
<div>${button("Import", { variant: "solid" })}</div></form>`,
})}
</div>`,
  );
});

admin.post("/subscribers/add", async (c) => {
  const f = await c.req.parseBody();
  const r = await addSubscriber(c.get("ctx"), P(c).id, { email: f.email, source: "dashboard", tags: String(f.tags ?? "").split(",") });
  return back(c, "/subscribers", { ok: `Saved: ${r.status}.` });
});

admin.post("/subscribers/import", async (c) => {
  const f = await c.req.parseBody();
  const file = f.file;
  if (!(file instanceof File)) return back(c, "/subscribers", { err: "Choose a CSV file." });
  const r = await importSubscribersCsv(c.get("ctx"), P(c).id, await file.text(), { optedIn: f.opted_in === "1", source: `import:${file.name}`.slice(0, 80) });
  return back(c, "/subscribers", {
    ok: `Imported ${r.imported}. Skipped ${r.skippedExisting} existing, ${r.skippedSuppressed} suppressed, ${r.invalid} invalid.`,
  });
});

admin.get("/subscribers/export.csv", async (c) => {
  const csv = await exportSubscribersCsv(c.get("ctx"), P(c).id);
  return c.body(csv, 200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${P(c).slug}-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
});

admin.get("/subscribers/:id", async (c) => {
  const ctx = c.get("ctx");
  const s = await getSubscriber(ctx, P(c).id, c.req.param("id")).catch(() => null);
  if (!s) return back(c, "/subscribers", { err: "Subscriber not found." });
  const evs = await ctx.db.select().from(events).where(eq(events.subscriberId, s.id)).orderBy(desc(events.at)).limit(50).all();
  return shell(
    c,
    s.email,
    "subs",
    html`${pageHeader(s.email, {
      back: { href: "/admin/subscribers", label: "Subscribers" },
      description: html`<span class="pf-row" style="gap:8px">${statusBadge(s.status)}<span class="pf-small">Source ${s.source ?? "—"} · joined ${fmtDate(s.createdAt)} · confirmed ${fmtDate(s.confirmedAt)}</span></span>`,
      actions: html`${s.status !== "unsubscribed" ? actionButton(`/admin/subscribers/${s.id}/unsubscribe`, "Unsubscribe") : ""}
${actionButton(`/admin/subscribers/${s.id}/erase`, "Erase (GDPR)", { variant: "destructive-soft", confirm: "Erase this person permanently? Only a hashed suppression is kept." })}`,
    })}
<div class="pf-two">
${card({ title: "Fields", body: html`<pre class="pf-code">${JSON.stringify(s.fields, null, 2)}</pre><p class="pf-small"><span class="pf-muted">Tags:</span> ${s.tags.join(", ") || "—"}</p>` })}
${card({
  title: "History",
  flush: true,
  body: table(
    ["When", "Event"],
    evs.map((e) => html`<tr><td class="pf-small pf-muted" style="white-space:nowrap">${fmtDate(e.at)}</td><td>${e.type}</td></tr>`),
    "No events yet.",
  ),
})}
</div>`,
  );
});

admin.post("/subscribers/:id/unsubscribe", async (c) => {
  const s = await getSubscriber(c.get("ctx"), P(c).id, c.req.param("id"));
  await unsubscribe(c.get("ctx"), s.id, { method: "dashboard" });
  return back(c, `/subscribers/${s.id}`, { ok: "Unsubscribed." });
});

admin.post("/subscribers/:id/erase", async (c) => {
  await eraseSubscriber(c.get("ctx"), P(c).id, c.req.param("id"));
  return back(c, "/subscribers", { ok: "Erased. A hashed suppression keeps them from being re-added." });
});

// ---------- campaigns ----------

admin.get("/campaigns", async (c) => {
  const ctx = c.get("ctx");
  const rows = await listCampaigns(ctx, P(c).id, { limit: 200 });
  return shell(
    c,
    "Campaigns",
    "campaigns",
    html`${pageHeader("Campaigns", { description: "Drafts, scheduled sends and everything already sent.", actions: linkButton("/admin/campaigns/new", "New campaign", { variant: "solid", icon: "plus" }) })}
${
  rows.length
    ? card({
        flush: true,
        body: table(
          ["Subject", "Status", "When", "By"],
          rows.map(
            (r) => html`<tr><td><a href="/admin/campaigns/${r.id}">${r.subject}</a></td><td>${statusBadge(r.status)}</td>
<td class="pf-small pf-muted" style="white-space:nowrap">${r.status === "sent" ? fmtDate(r.sentAt) : r.scheduledAt ? fmtDate(r.scheduledAt) : fmtDate(r.createdAt)}</td><td class="pf-mono pf-small">${r.createdBy}</td></tr>`,
          ),
        ),
      })
    : card({ body: empty({ icon: "send", title: "No campaigns yet", body: "Write the first issue in Markdown. You can send yourself a test before it goes to anyone.", actions: linkButton("/admin/campaigns/new", "New campaign", { variant: "solid", icon: "plus" }) }) })
}`,
  );
});

function campaignForm(action: string, cmp?: Campaign) {
  return html`<form class="pf-form" method="post" action="${action}">
${field("Subject", input({ name: "subject", value: cmp?.subject ?? "", required: true, maxlength: 200 }))}
${field("Preheader", input({ name: "preheader", value: cmp?.preheader ?? "", maxlength: 200 }), "The preview text inboxes show after the subject.")}
${field("Body (Markdown)", textarea({ name: "markdown", required: true, class: "pf-editor" }, cmp?.markdown ?? (cmp ? cmp.html : "")), html`Images: <code>![alt](https://…)</code>. Raw HTML is allowed.`)}
<div class="pf-two">${field("Archive slug", input({ name: "slug", value: cmp?.slug ?? "" }), "Optional")}
${field("Only send to tags", input({ name: "tags", value: cmp?.segment?.tags?.join(", ") ?? "" }), "Optional, comma-separated. Empty means every active subscriber.")}</div>
<div>${button("Save draft", { variant: "solid" })}</div></form>`;
}

const tagsFrom = (v: unknown) => {
  const tags = String(v ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return tags.length ? { tags } : null;
};

admin.get("/campaigns/new", (c) =>
  shell(
    c,
    "New campaign",
    "campaigns",
    html`${pageHeader("New campaign", { back: { href: "/admin/campaigns", label: "Campaigns" }, description: "Saved as a draft. Nothing is sent until you schedule it." })}${card({ body: campaignForm("/admin/campaigns/new") })}`,
  ),
);

admin.post("/campaigns/new", async (c) => {
  const f = await c.req.parseBody();
  const cmp = await createCampaign(c.get("ctx"), P(c).id, { subject: f.subject, preheader: f.preheader, markdown: f.markdown, slug: f.slug || undefined, segment: tagsFrom(f.tags) });
  return back(c, `/campaigns/${cmp.id}`, { ok: "Draft saved." });
});

admin.get("/campaigns/:id", async (c) => {
  const ctx = c.get("ctx");
  const p = P(c);
  const cmp = await getCampaign(ctx, p.id, c.req.param("id")).catch(() => null);
  if (!cmp) return back(c, "/campaigns", { err: "Campaign not found." });
  const counts = await campaignCounts(ctx, cmp.id);
  const preview = fillPlaceholders(renderCampaignDocument(p, cmp), { unsubscribeUrl: "#", archiveUrl: "#" });
  const arch = await archiveUrl(ctx, p.slug, cmp.slug);
  const editable = cmp.status === "draft";
  const tomorrow8 = (() => {
    // Next morning 09:00 Malaysia time (UTC+8) as a sensible default.
    const d = new Date(Date.now() + 8 * 3600_000);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 1, 0)).toISOString().slice(0, 16);
  })();
  const scheduling = editable || cmp.status === "scheduled";
  return shell(
    c,
    cmp.subject,
    "campaigns",
    html`${pageHeader(cmp.subject, {
      back: { href: "/admin/campaigns", label: "Campaigns" },
      description: html`<span class="pf-row" style="gap:8px">${statusBadge(cmp.status)}<span class="pf-small">By <span class="pf-mono">${cmp.createdBy}</span> · ${
        cmp.status === "scheduled" ? `scheduled for ${fmtDate(cmp.scheduledAt)}` : cmp.status === "sent" ? `sent ${fmtDate(cmp.sentAt)}` : `updated ${fmtDate(cmp.updatedAt)}`
      }${cmp.status === "sent" ? html` · <a href="${arch}">archive page</a>` : ""}</span></span>`,
      actions: html`${cmp.status === "paused" ? actionButton(`/admin/campaigns/${cmp.id}/resume`, "Resume sending", { variant: "solid" }) : ""}
${["scheduled", "sending", "paused"].includes(cmp.status) ? actionButton(`/admin/campaigns/${cmp.id}/cancel`, "Cancel campaign", { variant: "destructive-soft", confirm: "Cancel this campaign?" }) : ""}
${editable ? actionButton(`/admin/campaigns/${cmp.id}/delete`, "Delete draft", { variant: "destructive-soft", confirm: "Delete this draft?" }) : ""}`,
    })}
${cmp.pausedReason ? alert("destructive", "Check your list, then resume or cancel.", html`Paused automatically: ${cmp.pausedReason}`) : ""}
${
  counts.total
    ? html`<div class="pf-stats">${(["queued", "sent", "failed", "bounced", "complained"] as const).map((k) =>
        stat(html`<span class="pf-stat-label">${k}</span>`, counts[k].toLocaleString("en"), k === "sent" ? "good" : (k === "bounced" || k === "complained" || k === "failed") && counts[k] ? "bad" : undefined),
      )}</div>`
    : ""
}
<div class="pf-split">
<div class="pf-stack">
${card({
  title: "Send a test",
  description: "Goes to one address with a dummy unsubscribe link. Doesn't count toward stats.",
  body: html`<form class="pf-inline" method="post" action="/admin/campaigns/${cmp.id}/test">${input({ type: "email", name: "to", value: c.get("email"), required: true, "aria-label": "Test recipient" })}${button("Send test", { icon: "mail" })}</form>`,
})}
${
  scheduling
    ? card({
        title: "Schedule",
        description: `Emails every active subscriber${cmp.segment?.tags?.length ? ` tagged ${cmp.segment.tags.join(", ")}` : ""}. Times are UTC (09:00 Malaysia is 01:00 UTC).`,
        body: html`<div class="pf-stack"><form class="pf-inline" method="post" action="/admin/campaigns/${cmp.id}/schedule">${input({ type: "datetime-local", name: "at", value: tomorrow8, required: true, "aria-label": "Send at (UTC)" })}${button("Schedule", { variant: "solid" })}</form>
<div class="pf-row">${actionButton(`/admin/campaigns/${cmp.id}/send-now`, "Send now", { confirm: "Send to all subscribers now?", icon: "send" })}
${cmp.status === "scheduled" ? actionButton(`/admin/campaigns/${cmp.id}/unschedule`, "Back to draft", { variant: "ghost" }) : ""}</div></div>`,
      })
    : ""
}
${editable ? card({ title: "Edit", body: campaignForm(`/admin/campaigns/${cmp.id}`, cmp) }) : ""}
</div>
<iframe class="pf-preview" sandbox="" title="Email preview" srcdoc="${preview}"></iframe>
</div>`,
  );
});

admin.post("/campaigns/:id", async (c) => {
  const f = await c.req.parseBody();
  const id = c.req.param("id");
  await updateCampaign(c.get("ctx"), P(c).id, id, { subject: f.subject, preheader: f.preheader, markdown: f.markdown, slug: f.slug || undefined, segment: tagsFrom(f.tags) });
  return back(c, `/campaigns/${id}`, { ok: "Saved." });
});

admin.post("/campaigns/:id/test", async (c) => {
  const f = await c.req.parseBody();
  const id = c.req.param("id");
  const r = await sendTest(c.get("ctx"), P(c).id, id, f.to);
  return back(c, `/campaigns/${id}`, { ok: `Test sent to ${r.to}.` });
});

admin.post("/campaigns/:id/schedule", async (c) => {
  const f = await c.req.parseBody();
  const id = c.req.param("id");
  const at = String(f.at ?? "");
  await scheduleCampaign(c.get("ctx"), P(c).id, id, { at: /Z|[+-]\d\d:\d\d$/.test(at) ? at : `${at}:00Z` });
  return back(c, `/campaigns/${id}`, { ok: "Scheduled." });
});

admin.post("/campaigns/:id/send-now", async (c) => {
  const id = c.req.param("id");
  await scheduleCampaign(c.get("ctx"), P(c).id, id, { now: true });
  return back(c, `/campaigns/${id}`, { ok: "Sending started." });
});

for (const [action, fn, msg] of [
  ["cancel", cancelCampaign, "Cancelled."],
  ["resume", resumeCampaign, "Resumed."],
  ["unschedule", unscheduleCampaign, "Back to draft."],
] as const) {
  admin.post(`/campaigns/:id/${action}`, async (c) => {
    const id = c.req.param("id");
    await fn(c.get("ctx"), P(c).id, id);
    return back(c, `/campaigns/${id}`, { ok: msg });
  });
}

admin.post("/campaigns/:id/delete", async (c) => {
  await deleteDraft(c.get("ctx"), P(c).id, c.req.param("id"));
  return back(c, "/campaigns", { ok: "Draft deleted." });
});

// ---------- API keys ----------

admin.get("/keys", async (c) => {
  const ctx = c.get("ctx");
  const p = P(c);
  const keys = await listApiKeys(ctx, p.id);
  const base = await getBaseUrl(ctx);
  return shell(
    c,
    "API keys",
    "keys",
    html`${pageHeader("API keys", { description: html`Keys belong to <strong>${p.name}</strong>. Use them for <code>/v1</code> and the MCP server at <code>${base}/mcp</code>.` })}
${card({
  flush: true,
  body: table(
    ["Name", "Key", "Scopes", "Last used", ""],
    keys.map(
      (k) => html`<tr><td>${k.name}</td><td class="pf-mono pf-small">${k.prefix}…</td><td class="pf-small">${k.scopes.join(", ")}</td><td class="pf-small pf-muted">${k.revokedAt ? statusBadge("revoked") : fmtDate(k.lastUsedAt)}</td>
<td class="pf-num">${k.revokedAt ? "" : actionButton(`/admin/keys/${k.id}/revoke`, "Revoke", { variant: "destructive-soft", size: "sm", confirm: "Revoke this key? Anything using it stops working." })}</td></tr>`,
    ),
    "No keys yet.",
  ),
})}
${card({
  title: "Create a key",
  description: html`Shows up as <code>api:&lt;name&gt;</code> in the audit log.`,
  attrs: { style: "max-width:560px" },
  body: html`<form class="pf-form" method="post" action="/admin/keys">${field("Name", input({ name: "name", required: true, placeholder: "aigamevault" }))}
<div class="pf-stack" style="gap:10px"><span data-slot="field-label">Scopes</span>${SCOPES.map((s) => check({ name: "scopes", value: s, checked: true }, html`<code>${s}</code>`))}</div>
<div>${button("Create key", { variant: "solid", icon: "key" })}</div></form>`,
})}`,
  );
});

admin.post("/keys", async (c) => {
  const f = await c.req.parseBody({ all: true });
  const scopes = ([] as unknown[]).concat(f.scopes ?? []).map(String);
  const ctx = c.get("ctx");
  const { key, apiKey } = await createApiKey(ctx, P(c).id, String(f.name ?? ""), scopes);
  const base = await getBaseUrl(ctx);
  return shell(
    c,
    "Key created",
    "keys",
    html`${pageHeader("Key created", { back: { href: "/admin/keys", label: "API keys" }, description: html`${apiKey.name}: ${apiKey.scopes.join(", ")}` })}
${alert("warning", "Copy it now. It won't be shown again.", "This is the only time you'll see this key")}
<div class="pf-secret">${key}</div>
${card({
  title: "Use it",
  body: html`<div class="pf-stack"><p class="pf-small pf-muted">REST</p><pre class="pf-code">curl ${base}/v1/stats -H "Authorization: Bearer ${key}"</pre>
<p class="pf-small pf-muted">Claude Code (MCP)</p><pre class="pf-code">claude mcp add --transport http pigeonflare ${base}/mcp --header "Authorization: Bearer ${key}"</pre></div>`,
})}
<div class="pf-row">${linkButton("/admin/keys", "Done", { variant: "solid" })}</div>`,
  );
});

admin.post("/keys/:id/revoke", async (c) => {
  await revokeApiKey(c.get("ctx"), P(c).id, c.req.param("id"));
  return back(c, "/keys", { ok: "Key revoked." });
});

// ---------- settings ----------

function fromField(p: Publication | null | undefined, domains: SendingDomain[]) {
  const ready = domains.filter((d) => d.enabled);
  if (ready.length === 0) {
    return field(
      "From email",
      input({ type: "email", name: "from_email", value: p?.fromEmail ?? "", required: true }),
      html`On a domain onboarded to Email Service, e.g. hello@news.example.com. <a href="/admin/cloudflare">Connect Cloudflare</a> to pick from your domains.`,
    );
  }
  const [local, dom] = (p?.fromEmail ?? "hello@").split("@");
  const known = ready.some((d) => d.name === dom);
  return html`<div data-slot="field"><span data-slot="field-label">From email</span>
<span class="pf-at">${input({ name: "from_local", value: local || "hello", required: true, "aria-label": "Address before the @" })}<span class="pf-muted">@</span>
${select({ name: "from_domain", "aria-label": "Sending domain" }, [
  ...ready.map((d) => ({ value: d.name, selected: d.name === dom })),
  ...(dom && !known ? [{ value: dom, label: `${dom} (not onboarded)`, selected: true }] : []),
])}</span><span data-slot="field-description">Your onboarded Email Service domains.</span></div>`;
}

function pubForm(action: string, p?: Publication | null, domains: SendingDomain[] = []) {
  const v = (x: string | null | undefined) => x ?? "";
  return html`<form class="pf-form" method="post" action="${action}">
<div class="pf-two">${field("Name", input({ name: "name", value: v(p?.name), required: true }))}${field("Slug", input({ name: "slug", value: v(p?.slug) }), "Used in /p/<slug>")}</div>
${field("Description", input({ name: "description", value: v(p?.description) }), "Shown on the archive page.")}
<div class="pf-two">${field("From name", input({ name: "from_name", value: v(p?.fromName) }))}${fromField(p, domains)}</div>
<div class="pf-two">${field("Reply-to", input({ type: "email", name: "reply_to", value: v(p?.replyTo) }), "Optional")}
${field("Website", input({ type: "url", name: "website_url", value: v(p?.websiteUrl), placeholder: "https://" }))}</div>
${field("Postal address for the footer", input({ name: "footer_address", value: v(p?.footerAddress), required: true }), "Required before sending.")}
${field("Allowed form origins", textarea({ name: "allowed_origins" }, (p?.allowedOrigins ?? []).join("\n")), "One per line, e.g. https://aigamevault.com. Browsers on other sites can't post to the public form.")}
${field("Outgoing webhook URL", input({ type: "url", name: "webhook_url", value: v(p?.webhookUrl), placeholder: "https://" }), "Optional. subscriber.confirmed, subscriber.unsubscribed, campaign.sent; signed with X-Pigeonflare-Signature.")}
<div class="pf-two">${field(
    "Sender",
    select({ name: "sender" }, [
      { value: "cloudflare", label: "Cloudflare Email Service", selected: p?.sender !== "ses" },
      { value: "ses", label: "Amazon SES (v1.1)", selected: p?.sender === "ses" },
    ]),
  )}
<div style="align-self:end;padding-bottom:6px">${check({ name: "double_opt_in", value: "1", checked: p?.doubleOptIn !== false }, "Confirmed opt-in", "Recommended. New subscribers confirm by email first.")}</div></div>
<div>${button(p ? "Save settings" : "Create publication", { variant: "solid" })}</div></form>`;
}

function pubInput(f: Record<string, unknown>) {
  return {
    name: String(f.name ?? ""),
    slug: String(f.slug ?? "") || undefined,
    description: String(f.description ?? ""),
    fromName: String(f.from_name ?? ""),
    fromEmail: f.from_domain ? `${String(f.from_local ?? "").trim()}@${String(f.from_domain)}` : String(f.from_email ?? ""),
    replyTo: String(f.reply_to ?? "") || null,
    websiteUrl: String(f.website_url ?? "") || null,
    footerAddress: String(f.footer_address ?? ""),
    allowedOrigins: String(f.allowed_origins ?? "").split(/\s+/).filter(Boolean),
    webhookUrl: String(f.webhook_url ?? "") || null,
    sender: (f.sender === "ses" ? "ses" : "cloudflare") as "ses" | "cloudflare",
    doubleOptIn: f.double_opt_in === "1",
  };
}

admin.get("/settings", async (c) => {
  const p = c.get("pub");
  const ctx = c.get("ctx");
  const base = await getBaseUrl(ctx);
  const { domains } = await cachedSendingDomains(ctx);
  if (!p) {
    return shell(
      c,
      "Set up",
      "settings",
      html`${pageHeader("Create your newsletter", { description: "One publication is one newsletter. You can add more later." })}${card({ body: pubForm("/admin/settings/create", null, domains) })}`,
    );
  }
  const snippet = `<form data-pigeonflare method="post" action="${base}/public/${p.slug}/subscribe">
  <input type="email" name="email" placeholder="you@example.com" required>
  <input type="hidden" name="source" value="footer">
  <div style="position:absolute;left:-10000px" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>
  <button type="submit">Subscribe</button>
  <p data-pf-message></p>
</form>
<script src="${base}/embed.js" defer></script>`;
  return shell(
    c,
    "Settings",
    "settings",
    html`${pageHeader("Settings", { description: html`Everything about <strong>${p.name}</strong>: who it's from, the footer, and where the signup form may live.` })}
${card({ body: pubForm("/admin/settings", p, domains) })}
${card({ title: "Embeddable form", description: "Paste into any page on an allowed origin. Works without JavaScript too.", body: html`<pre class="pf-code">${snippet}</pre>` })}
<details data-slot="card"><summary>Create another newsletter</summary>${pubForm("/admin/settings/create", null, domains)}</details>`,
  );
});

admin.post("/settings", async (c) => {
  const f = await c.req.parseBody();
  await updatePublication(c.get("ctx"), P(c).id, pubInput(f));
  return back(c, "/settings", { ok: "Settings saved." });
});

admin.post("/settings/create", async (c) => {
  const f = await c.req.parseBody();
  const p = await createPublication(c.get("ctx"), pubInput(f));
  setCookie(c, "pf_pub", p.id, { path: "/admin", sameSite: "Lax", httpOnly: true });
  return c.redirect(`/admin?ok=${encodeURIComponent(`Created ${p.name}.`)}`, 303);
});

cloudflareRoutes(admin, shell, back);
