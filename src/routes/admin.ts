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
import { html, messagePage, page, PIGEON, raw, type Raw } from "../views/layout";

export type AdminEnv = { Bindings: Env; Variables: { ctx: Ctx; email: string; pubs: Publication[]; pub: Publication | null } };
export type C = Context<AdminEnv>;

export const admin = new Hono<AdminEnv>();

const fmtDate = (t: number | null | undefined) =>
  t ? new Date(t).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "—";

function flash(c: C) {
  const ok = c.req.query("ok");
  const err = c.req.query("err");
  return html`${ok ? html`<div class="notice ok">${ok}</div>` : ""}${err ? html`<div class="notice bad">${err}</div>` : ""}`;
}

const back = (c: C, path: string, msg: { ok?: string; err?: string }) => {
  const q = new URLSearchParams(msg as Record<string, string>).toString();
  return c.redirect(`/admin${path}${path.includes("?") ? "&" : "?"}${q}`, 303);
};

function shell(c: C, title: string, active: string, body: Raw) {
  const pubs = c.get("pubs");
  const current = c.get("pub");
  const tab = (href: string, label: string, key: string) => html`<a href="/admin${href}" class="${active === key ? "on" : ""}">${label}</a>`;
  return c.html(
    page({
      title: `${title} · Pigeonflare`,
      noindex: true,
      body: html`<header class="top"><div class="wrap">
<a class="brand" href="/admin">${PIGEON}<span>Pigeonflare</span></a>
<nav class="tabs">${tab("", "Overview", "home")}${tab("/subscribers", "Subscribers", "subs")}${tab("/campaigns", "Campaigns", "campaigns")}${tab("/keys", "API keys", "keys")}${tab("/cloudflare", "Cloudflare", "cloudflare")}${tab("/settings", "Settings", "settings")}</nav>
<span class="spacer"></span>
${
  pubs.length > 1
    ? html`<form method="post" action="/admin/switch" class="row"><select name="pub" onchange="this.form.submit()" aria-label="Publication">${pubs.map(
        (p) => html`<option value="${p.id}" ${p.id === current?.id ? raw("selected") : ""}>${p.name}</option>`,
      )}</select></form>`
    : ""
}
<form method="post" action="/admin/logout"><button class="btn ghost" type="submit">Sign out</button></form>
</div></header><main><div class="wrap">${flash(c)}${body}</div></main>`,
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
  return c.html(
    messagePage(
      "Sign in",
      sent
        ? html`<p>If <strong>${email}</strong> is an admin address, a 6-digit code is on its way.</p>
${err ? html`<div class="notice bad">${err}</div>` : ""}
<form class="stack" method="post" action="/admin/login/verify"><input type="hidden" name="email" value="${email}">
<label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus></label>
<button class="btn" type="submit">Sign in</button></form><p class="small"><a href="/admin/login">Use another address</a></p>`
        : html`${err ? html`<div class="notice bad">${err}</div>` : ""}<form class="stack" method="post" action="/admin/login">
<label>Email<input type="email" name="email" required autofocus></label><button class="btn" type="submit">Email me a code</button></form>
${access && !onAccessHost ? html`<p class="small" style="margin-top:14px"><a href="https://${access.hostname}/admin">Sign in with Cloudflare Access</a> on ${access.hostname}</p>` : ""}`,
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
    html`<div class="row between"><div><h1>${p.name}</h1><p class="muted">Archive: <a href="${base}/p/${p.slug}">${base}/p/${p.slug}</a></p></div>
<a class="btn" href="/admin/campaigns/new">New campaign</a></div>
<div class="grid" style="margin-top:14px">
${(["active", "pending", "unsubscribed", "bounced", "complained"] as const).map(
  (k) => html`<div class="card stat"><div class="n">${s.byStatus[k] ?? 0}</div><div class="l">${k}</div></div>`,
)}</div>
<div class="two" style="margin-top:18px">
<div class="card"><strong>New confirmed subscribers by week</strong>
<div class="bars">${s.growthByWeek.map(
      (w) => html`<div class="b" title="${w.weekStart}: +${w.confirmed} / -${w.lost}"><span>${w.confirmed || ""}</span><i style="height:${Math.round((w.confirmed / max) * 90)}px"></i></div>`,
    )}</div><p class="small muted" style="margin:8px 0 0">Last 12 weeks, Monday to Sunday (UTC).</p></div>
<div class="card"><strong>Recent campaigns</strong>
${
  recent.length
    ? html`<table class="list" style="border:0;margin-top:8px">${recent.map(
        (r) => html`<tr><td><a href="/admin/campaigns/${r.id}">${r.subject}</a></td><td><span class="pill ${r.status}">${r.status}</span></td></tr>`,
      )}</table>`
    : html`<p class="muted">None yet.</p>`
}</div></div>
<h2>Activity</h2>
<table class="list"><tr><th>When</th><th>Who</th><th>What</th></tr>${activity.map(
      (a) => html`<tr><td class="small">${fmtDate(a.at)}</td><td class="small mono">${a.actor}</td><td class="small">${a.action} <span class="muted">${a.target ?? ""}</span></td></tr>`,
    )}</table>`,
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
  return shell(
    c,
    "Subscribers",
    "subs",
    html`<div class="row between"><h1>Subscribers</h1><div class="row"><a class="btn ghost" href="/admin/subscribers/export.csv">Export CSV</a></div></div>
<form class="row" method="get" style="margin:14px 0"><input type="search" name="q" value="${q ?? ""}" placeholder="Search email" style="max-width:280px">
<select name="status" style="max-width:180px"><option value="">All statuses</option>${["active", "pending", "unsubscribed", "bounced", "complained"].map(
      (s) => html`<option ${s === status ? raw("selected") : ""}>${s}</option>`,
    )}</select><button class="btn ghost" type="submit">Filter</button></form>
<table class="list"><tr><th>Email</th><th>Status</th><th>Source</th><th>Tags</th><th>Joined</th><th></th></tr>
${r.data.map(
  (s) => html`<tr><td>${s.email}</td><td><span class="pill ${s.status}">${s.status}</span></td><td class="small">${s.source ?? ""}</td><td class="small">${s.tags.join(", ")}</td><td class="small">${fmtDate(s.createdAt)}</td>
<td><a class="small" href="/admin/subscribers/${s.id}">Open</a></td></tr>`,
)}
${r.data.length === 0 ? html`<tr><td colspan="6" class="muted">No subscribers match.</td></tr>` : ""}</table>
${r.nextCursor ? html`<p><a class="btn ghost" href="/admin/subscribers?${qs({ cursor: r.nextCursor })}">Next page</a></p>` : ""}
<div class="two" style="margin-top:24px">
<div class="card"><strong>Add one subscriber</strong>
<form class="stack" method="post" action="/admin/subscribers/add" style="margin-top:10px"><label>Email<input type="email" name="email" required></label>
<label>Tags <span class="hint">Comma-separated</span><input name="tags"></label>
<button class="btn" type="submit">Add${p.doubleOptIn ? " and send confirmation" : ""}</button></form></div>
<div class="card"><strong>Import CSV</strong>
<form class="stack" method="post" action="/admin/subscribers/import" enctype="multipart/form-data" style="margin-top:10px">
<label>File <span class="hint">Needs an <code>email</code> column. Optional <code>tags</code> (separate with ;). Other columns become fields.</span><input type="file" name="file" accept=".csv,text/csv" required></label>
<label class="check"><input type="checkbox" name="opted_in" value="1" required> Everyone on this list opted in to receive ${p.name}.</label>
<p class="small muted" style="margin:0">Imported addresses become active right away. Suppressed and existing addresses are skipped. This is recorded in the audit log.</p>
<button class="btn" type="submit">Import</button></form></div></div>`,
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
    html`<p class="small"><a href="/admin/subscribers">← Subscribers</a></p><h1>${s.email}</h1>
<p><span class="pill ${s.status}">${s.status}</span> <span class="muted small">source: ${s.source ?? "—"} · joined ${fmtDate(s.createdAt)} · confirmed ${fmtDate(s.confirmedAt)}</span></p>
<div class="two"><div class="card"><strong>Fields</strong><pre class="mono small">${JSON.stringify(s.fields, null, 2)}</pre><strong>Tags</strong><p>${s.tags.join(", ") || "—"}</p></div>
<div class="card"><strong>History</strong><table class="list" style="border:0">${evs.map(
      (e) => html`<tr><td class="small">${fmtDate(e.at)}</td><td class="small">${e.type}</td></tr>`,
    )}</table></div></div>
<div class="row" style="margin-top:18px">
${s.status !== "unsubscribed" ? html`<form method="post" action="/admin/subscribers/${s.id}/unsubscribe"><button class="btn ghost">Unsubscribe</button></form>` : ""}
<form method="post" action="/admin/subscribers/${s.id}/erase" onsubmit="return confirm('Erase this person permanently? Only a hashed suppression is kept.')"><button class="btn danger">Erase (GDPR)</button></form></div>`,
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
    html`<div class="row between"><h1>Campaigns</h1><a class="btn" href="/admin/campaigns/new">New campaign</a></div>
<table class="list" style="margin-top:14px"><tr><th>Subject</th><th>Status</th><th>When</th><th>By</th></tr>
${rows.map(
  (r) => html`<tr><td><a href="/admin/campaigns/${r.id}">${r.subject}</a></td><td><span class="pill ${r.status}">${r.status}</span></td>
<td class="small">${r.status === "sent" ? fmtDate(r.sentAt) : r.scheduledAt ? fmtDate(r.scheduledAt) : fmtDate(r.createdAt)}</td><td class="small mono">${r.createdBy}</td></tr>`,
)}${rows.length === 0 ? html`<tr><td colspan="4" class="muted">No campaigns yet.</td></tr>` : ""}</table>`,
  );
});

function campaignForm(action: string, cmp?: Campaign) {
  return html`<form class="stack" method="post" action="${action}">
<label>Subject<input name="subject" value="${cmp?.subject ?? ""}" required maxlength="200"></label>
<label>Preheader <span class="hint">Inbox preview text</span><input name="preheader" value="${cmp?.preheader ?? ""}" maxlength="200"></label>
<label>Body (Markdown) <span class="hint">Images: <code>![alt](https://...)</code>. Raw HTML is allowed.</span><textarea name="markdown" required>${cmp?.markdown ?? (cmp ? cmp.html : "")}</textarea></label>
<label>Archive slug <span class="hint">Optional</span><input name="slug" value="${cmp?.slug ?? ""}"></label>
<label>Only send to tags <span class="hint">Optional, comma-separated. Empty = all active subscribers.</span><input name="tags" value="${cmp?.segment?.tags?.join(", ") ?? ""}"></label>
<button class="btn" type="submit">Save draft</button></form>`;
}

const tagsFrom = (v: unknown) => {
  const tags = String(v ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return tags.length ? { tags } : null;
};

admin.get("/campaigns/new", (c) => shell(c, "New campaign", "campaigns", html`<p class="small"><a href="/admin/campaigns">← Campaigns</a></p><h1>New campaign</h1><div class="card" style="margin-top:14px">${campaignForm("/admin/campaigns/new")}</div>`));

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
  return shell(
    c,
    cmp.subject,
    "campaigns",
    html`<p class="small"><a href="/admin/campaigns">← Campaigns</a></p>
<div class="row between"><h1>${cmp.subject}</h1><span class="pill ${cmp.status}">${cmp.status}</span></div>
<p class="muted small">Created by <span class="mono">${cmp.createdBy}</span> · ${cmp.status === "scheduled" ? `scheduled for ${fmtDate(cmp.scheduledAt)}` : cmp.status === "sent" ? `sent ${fmtDate(cmp.sentAt)}` : `updated ${fmtDate(cmp.updatedAt)}`}
${cmp.status === "sent" ? html` · <a href="${arch}">archive page</a>` : ""}</p>
${cmp.pausedReason ? html`<div class="notice bad">Paused automatically: ${cmp.pausedReason}. Check your list, then resume or cancel.</div>` : ""}
${
  counts.total
    ? html`<div class="grid" style="margin:14px 0">${(["queued", "sent", "failed", "bounced", "complained"] as const).map(
        (k) => html`<div class="card stat"><div class="n">${counts[k]}</div><div class="l">${k}</div></div>`,
      )}</div>`
    : ""
}
<div class="two" style="margin-top:14px">
<div>
<div class="card"><strong>Send a test</strong><form class="row" method="post" action="/admin/campaigns/${cmp.id}/test" style="margin-top:10px">
<input type="email" name="to" value="${c.get("email")}" required style="flex:1"><button class="btn ghost" type="submit">Send test</button></form></div>
${
  editable || cmp.status === "scheduled"
    ? html`<div class="card" style="margin-top:14px"><strong>Schedule</strong>
<p class="small muted" style="margin:4px 0 10px">This emails every active subscriber${cmp.segment?.tags?.length ? ` tagged ${cmp.segment.tags.join(", ")}` : ""}. Times are UTC (09:00 Malaysia = 01:00 UTC).</p>
<form class="row" method="post" action="/admin/campaigns/${cmp.id}/schedule"><input type="datetime-local" name="at" value="${tomorrow8}" required style="flex:1"><button class="btn" type="submit">Schedule</button></form>
<form method="post" action="/admin/campaigns/${cmp.id}/send-now" style="margin-top:10px" onsubmit="return confirm('Send to all subscribers now?')"><button class="btn ghost" type="submit">Send now</button></form>
${cmp.status === "scheduled" ? html`<form method="post" action="/admin/campaigns/${cmp.id}/unschedule" style="margin-top:10px"><button class="btn ghost">Back to draft</button></form>` : ""}
</div>`
    : ""
}
<div class="row" style="margin-top:14px">
${cmp.status === "paused" ? html`<form method="post" action="/admin/campaigns/${cmp.id}/resume"><button class="btn">Resume sending</button></form>` : ""}
${["scheduled", "sending", "paused"].includes(cmp.status) ? html`<form method="post" action="/admin/campaigns/${cmp.id}/cancel" onsubmit="return confirm('Cancel this campaign?')"><button class="btn danger">Cancel campaign</button></form>` : ""}
${editable ? html`<form method="post" action="/admin/campaigns/${cmp.id}/delete" onsubmit="return confirm('Delete this draft?')"><button class="btn danger">Delete draft</button></form>` : ""}
</div>
${editable ? html`<div class="card" style="margin-top:14px"><strong>Edit</strong><div style="margin-top:10px">${campaignForm(`/admin/campaigns/${cmp.id}`, cmp)}</div></div>` : ""}
</div>
<div><iframe class="preview" sandbox="" title="Email preview" srcdoc="${preview}"></iframe></div>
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
    html`<h1>API keys</h1><p class="muted">Keys belong to <strong>${p.name}</strong>. Use them for <code>/v1</code> and the MCP server at <code>${base}/mcp</code>.</p>
<table class="list" style="margin-top:14px"><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Last used</th><th></th></tr>
${keys.map(
  (k) => html`<tr><td>${k.name}</td><td class="mono small">${k.prefix}…</td><td class="small">${k.scopes.join(", ")}</td><td class="small">${k.revokedAt ? "revoked" : fmtDate(k.lastUsedAt)}</td>
<td>${k.revokedAt ? "" : html`<form method="post" action="/admin/keys/${k.id}/revoke" onsubmit="return confirm('Revoke this key? Anything using it stops working.')"><button class="btn danger">Revoke</button></form>`}</td></tr>`,
)}${keys.length === 0 ? html`<tr><td colspan="5" class="muted">No keys yet.</td></tr>` : ""}</table>
<div class="card" style="margin-top:18px;max-width:520px"><strong>Create a key</strong>
<form class="stack" method="post" action="/admin/keys" style="margin-top:10px"><label>Name <span class="hint">Shows up as <code>api:&lt;name&gt;</code> in the audit log</span><input name="name" required placeholder="aigamevault"></label>
${SCOPES.map((s) => html`<label class="check"><input type="checkbox" name="scopes" value="${s}" checked> <code>${s}</code></label>`)}
<button class="btn" type="submit">Create key</button></form></div>`,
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
    html`<h1>Key created</h1><p>Copy it now. It won't be shown again.</p><div class="keybox">${key}</div>
<h2>Use it</h2><div class="card"><p class="small" style="margin-top:0">REST:</p><pre class="mono small">curl ${base}/v1/stats -H "Authorization: Bearer ${key}"</pre>
<p class="small">Claude Code (MCP):</p><pre class="mono small">claude mcp add --transport http pigeonflare ${base}/mcp --header "Authorization: Bearer ${key}"</pre></div>
<p><a class="btn ghost" href="/admin/keys">Done</a></p><p class="small muted">${apiKey.name}: ${apiKey.scopes.join(", ")}</p>`,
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
    return html`<label>From email <span class="hint">On a domain onboarded to Email Service, e.g. hello@news.example.com. <a href="/admin/cloudflare">Connect Cloudflare</a> to pick from your domains.</span><input type="email" name="from_email" value="${p?.fromEmail ?? ""}" required></label>`;
  }
  const [local, dom] = (p?.fromEmail ?? "hello@").split("@");
  const known = ready.some((d) => d.name === dom);
  return html`<label>From email <span class="hint">Your onboarded Email Service domains</span>
<span class="row" style="gap:6px;flex-wrap:nowrap"><input name="from_local" value="${local || "hello"}" required style="flex:1" aria-label="Address before the @"><span class="muted">@</span>
<select name="from_domain" style="flex:1.4" aria-label="Sending domain">${ready.map((d) => html`<option ${d.name === dom ? raw("selected") : ""}>${d.name}</option>`)}${
    dom && !known ? html`<option selected value="${dom}">${dom} (not onboarded)</option>` : ""
  }</select></span></label>`;
}

function pubForm(action: string, p?: Publication | null, domains: SendingDomain[] = []) {
  const v = (x: string | null | undefined) => x ?? "";
  return html`<form class="stack" method="post" action="${action}">
<div class="two"><label>Name<input name="name" value="${v(p?.name)}" required></label><label>Slug <span class="hint">Used in /p/&lt;slug&gt;</span><input name="slug" value="${v(p?.slug)}"></label></div>
<label>Description <span class="hint">Shown on the archive page</span><input name="description" value="${v(p?.description)}"></label>
<div class="two"><label>From name<input name="from_name" value="${v(p?.fromName)}"></label>
${fromField(p, domains)}</div>
<div class="two"><label>Reply-to <span class="hint">Optional</span><input type="email" name="reply_to" value="${v(p?.replyTo)}"></label>
<label>Website<input type="url" name="website_url" value="${v(p?.websiteUrl)}" placeholder="https://"></label></div>
<label>Postal address for the footer <span class="hint">Required before sending</span><input name="footer_address" value="${v(p?.footerAddress)}" required></label>
<label>Allowed form origins <span class="hint">One per line, e.g. https://aigamevault.com. Browsers on other sites can't post to the public form.</span><textarea name="allowed_origins" style="min-height:80px">${(p?.allowedOrigins ?? []).join("\n")}</textarea></label>
<label>Outgoing webhook URL <span class="hint">Optional. subscriber.confirmed, subscriber.unsubscribed, campaign.sent; signed with X-Pigeonflare-Signature.</span><input type="url" name="webhook_url" value="${v(p?.webhookUrl)}" placeholder="https://"></label>
<div class="two"><label>Sender<select name="sender"><option value="cloudflare" ${p?.sender !== "ses" ? raw("selected") : ""}>Cloudflare Email Service</option><option value="ses" ${p?.sender === "ses" ? raw("selected") : ""}>Amazon SES (v1.1)</option></select></label>
<label class="check" style="align-self:end"><input type="checkbox" name="double_opt_in" value="1" ${p?.doubleOptIn !== false ? raw("checked") : ""}> Confirmed opt-in (recommended)</label></div>
<button class="btn" type="submit">${p ? "Save settings" : "Create publication"}</button></form>`;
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
    return shell(c, "Set up", "settings", html`<h1>Create your newsletter</h1><p class="muted">One publication is one newsletter. You can add more later.</p><div class="card" style="margin-top:14px">${pubForm("/admin/settings/create", null, domains)}</div>`);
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
    html`<h1>Settings</h1><div class="card" style="margin-top:14px">${pubForm("/admin/settings", p, domains)}</div>
<h2>Embeddable form</h2><div class="card"><p class="small muted" style="margin-top:0">Paste into any page on an allowed origin. Works without JavaScript too.</p><pre class="mono small" style="white-space:pre-wrap">${snippet}</pre></div>
<h2>Another newsletter</h2><details class="card"><summary>Create a new publication</summary><div style="margin-top:12px">${pubForm("/admin/settings/create", null, domains)}</div></details>`,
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
