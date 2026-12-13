import type { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { CfClient } from "../cf/api";
import { adminEmails } from "../core/auth";
import {
  bounceCommand,
  bounceStatus,
  cachedSendingDomains,
  chooseAccount,
  connectWithToken,
  decrypt,
  disconnect,
  domainOf,
  ensureBounceSubscription,
  finishOAuth,
  getConnection,
  getSetting,
  oauthConfigured,
  pullCfSuppressions,
  refreshSendingDomains,
  setupAccess,
  startOAuth,
  EVENTS_QUEUE,
  type AccessConfig,
} from "../core/cloudflare";
import { listPublications } from "../core/publications";
import { AppError } from "../lib/util";
import { html, raw, type Raw } from "../views/layout";
import type { AdminEnv, C } from "./admin";

const OAUTH_COOKIE = "pf_oauth";

const ago = (t?: number | null) => {
  if (!t) return "never";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

const TOKEN_PERMISSIONS = [
  "Account › Account Settings › Read",
  "Account › Email Sending › Edit",
  "Account › Queues › Edit",
  "Account › Access: Apps and Policies › Edit (only for Access sign-in)",
  "Account › Access: Organizations, Identity Providers, and Groups › Read (only for Access sign-in)",
  "Zone › Zone › Read (all zones)",
  "Zone › Email Sending › Read (all zones)",
];

export function cloudflareRoutes(
  admin: Hono<AdminEnv>,
  shell: (c: C, title: string, active: string, body: Raw) => Response | Promise<Response>,
  back: (c: C, path: string, msg: { ok?: string; err?: string }) => Response,
) {
  admin.get("/cloudflare", async (c) => {
    const ctx = c.get("ctx");
    const conn = await getConnection(ctx);
    const origin = new URL(c.req.url).origin;

    if (!conn) {
      return shell(
        c,
        "Cloudflare",
        "cloudflare",
        html`<h1>Connect Cloudflare</h1>
<p class="muted">Pigeonflare works without this. Connecting lets it pick your sending domains, set up bounce handling, sync suppressions and protect the dashboard with Cloudflare Access, all from here.</p>
<div class="two" style="margin-top:16px">
<div class="card"><strong>Sign in with Cloudflare</strong>
${
  oauthConfigured(ctx)
    ? html`<p class="small muted">You'll approve exactly what Pigeonflare can do on Cloudflare's consent screen, and can revoke it any time under Profile → Connected Applications.</p>
<form method="post" action="/admin/cloudflare/connect"><button class="btn" type="submit">Connect with Cloudflare</button></form>`
    : html`<p class="small muted">OAuth isn't set up on this install. Set <code>CF_OAUTH_CLIENT_ID</code> (see the README), or use an API token.</p>`
}</div>
<div class="card"><strong>Or paste an API token</strong>
<p class="small muted" style="margin:6px 0">Create a token at <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener">dash.cloudflare.com → My Profile → API Tokens</a> with:</p>
<ul class="small" style="margin:0 0 10px;padding-left:18px">${TOKEN_PERMISSIONS.map((p) => html`<li>${p}</li>`)}</ul>
<form class="stack" method="post" action="/admin/cloudflare/token"><input name="token" placeholder="API token" autocomplete="off" required>
<button class="btn ghost" type="submit">Connect with token</button></form>
<p class="small muted">It's stored encrypted in D1 with a key derived from APP_SECRET.</p></div>
</div>`,
      );
    }

    if (!conn.accountId) {
      const token = await decrypt(ctx.env.APP_SECRET, conn.accessToken);
      const accounts = await new CfClient(token, fetch, ctx.env.CF_API_BASE || undefined).listAccounts();
      return shell(
        c,
        "Choose account",
        "cloudflare",
        html`<h1>Which account?</h1><p class="muted">This connection can see several Cloudflare accounts. Pick the one Pigeonflare runs in.</p>
<form class="stack card" method="post" action="/admin/cloudflare/account" style="max-width:520px;margin-top:14px">
${accounts.map((a, i) => html`<label class="check"><input type="radio" name="account" value="${a.id}" ${i === 0 ? raw("checked") : ""}> ${a.name} <span class="muted small mono">${a.id}</span></label>`)}
<button class="btn" type="submit">Use this account</button></form>`,
      );
    }

    let { domains, errors, fetchedAt } = await cachedSendingDomains(ctx);
    if (!fetchedAt || Date.now() - fetchedAt > 3600_000) {
      const fresh = await refreshSendingDomains(ctx).catch(() => null);
      if (fresh) ({ domains, errors, fetchedAt } = fresh);
    }
    const pubs = await listPublications(ctx);
    let subs = new Map<string, { id: string }>();
    let subsError: string | null = null;
    try {
      subs = await bounceStatus(ctx);
    } catch (e) {
      subsError = (e as Error).message;
    }
    const sync = await getSetting<{ checked: number; added: number; statusChanged: number; at: number }>(ctx, "cf_suppression_sync");
    const access = await getSetting<AccessConfig>(ctx, "access");
    const pubDomains = [...new Set(pubs.map((p) => domainOf(p.fromEmail)))];
    const host = new URL(c.req.url).hostname;

    return shell(
      c,
      "Cloudflare",
      "cloudflare",
      html`<div class="row between"><div><h1>Cloudflare</h1>
<p class="muted">Connected to <strong>${conn.accountName ?? conn.accountId}</strong> by ${conn.method === "oauth" ? "OAuth" : "API token"} · ${conn.connectedBy.replace("user:", "")} · ${ago(conn.connectedAt)}</p></div>
<div class="row">${
        conn.method === "oauth" && oauthConfigured(ctx)
          ? html`<form method="post" action="/admin/cloudflare/connect"><button class="btn ghost" title="Approve again, for example after the OAuth client's scopes changed">Reconnect</button></form>`
          : ""
      }<form method="post" action="/admin/cloudflare/disconnect" onsubmit="return confirm('Disconnect Cloudflare? Pigeonflare keeps working; these automations stop.')"><button class="btn ghost">Disconnect</button></form></div></div>

<h2>Sending domains</h2>
<div class="card" style="padding:0">
<table class="list" style="border:0"><tr><th>Domain</th><th>Status</th><th>Used by</th><th>Bounce &amp; complaint events</th></tr>
${domains.map((d) => {
  const users = pubs.filter((p) => domainOf(p.fromEmail) === d.name);
  const sub = subs.get(d.name);
  return html`<tr><td class="mono">${d.name}</td><td><span class="pill ${d.enabled ? "active" : "pending"}">${d.enabled ? "ready" : "not enabled"}</span></td>
<td class="small">${users.map((u) => u.name).join(", ") || html`<span class="muted">—</span>`}</td>
<td>${
    sub
      ? html`<span class="pill active">connected</span>`
      : d.enabled
        ? html`<form method="post" action="/admin/cloudflare/bounces"><input type="hidden" name="domain" value="${d.name}"><button class="btn ghost" type="submit">Connect events</button></form>`
        : html`<span class="muted small">—</span>`
  }</td></tr>`;
})}
${domains.length === 0 ? html`<tr><td colspan="4" class="muted">No onboarded sending domains. Add one in <a href="https://dash.cloudflare.com/?to=/:account/email-service/sending" target="_blank" rel="noopener">Email Service → Email Sending</a>, then refresh.</td></tr>` : ""}
</table></div>
<div class="row" style="margin-top:10px"><form method="post" action="/admin/cloudflare/domains/refresh"><button class="btn ghost">Refresh</button></form>
<span class="small muted">Checked ${ago(fetchedAt)}. Events go to the <code>${EVENTS_QUEUE(ctx)}</code> queue, which marks bounced and complained subscribers.</span></div>
${pubDomains.filter((d) => !domains.some((x) => x.name === d)).map((d) => html`<div class="notice bad" style="margin-top:10px"><strong>${d}</strong> is used as a from-address but isn't an onboarded sending domain in this account. Sends from it will fail.</div>`)}
${errors.length ? html`<p class="small muted">Some zones couldn't be read: ${errors.join("; ")}</p>` : ""}
${subsError ? html`<div class="notice bad" style="margin-top:10px">Couldn't read event subscriptions (${subsError}). Give the connection Queues access, or run: <code>${bounceCommand(ctx, "<ZONE_ID>", "<domain>")}</code></div>` : ""}

<h2>Suppression sync</h2>
<div class="card"><p style="margin-top:0">Unsubscribes are added to Cloudflare's suppression list, so no other tool on this account can email those people either. Every hour, Cloudflare's own bounce, complaint and manual suppressions are pulled into Pigeonflare.</p>
<p class="small muted">Last pull: ${sync ? html`${ago(sync.at)} · ${sync.checked} entries checked, ${sync.added} new, ${sync.statusChanged} subscribers marked` : "not yet"}.</p>
<form method="post" action="/admin/cloudflare/suppressions/sync"><button class="btn ghost">Sync now</button></form></div>

<h2>Dashboard sign-in</h2>
<div class="card">${
        access
          ? html`<p style="margin-top:0"><span class="pill active">Cloudflare Access is on</span> for <code>${access.hostname}/admin</code> via <code>${access.teamDomain}</code>.</p>
<p class="small muted">Only ${adminEmails(ctx).join(", ")} can get past Access. Emailed codes still work as a fallback, for example on the workers.dev address. Edit the policy in Zero Trust → Access → Applications.</p>`
          : html`<p style="margin-top:0">Protect <code>${host}/admin</code> with Cloudflare Access instead of emailed codes. Pigeonflare creates an Access application and a policy allowing ${adminEmails(ctx).join(", ")}.</p>
${host.endsWith(".workers.dev") ? html`<p class="notice">Access needs a custom domain. Add one to the Worker (Settings → Domains &amp; Routes), then open the dashboard there.</p>` : ""}
<form method="post" action="/admin/cloudflare/access"><button class="btn" ${host.endsWith(".workers.dev") ? raw("disabled") : ""}>Set up Cloudflare Access</button></form>`
      }</div>
<p class="small muted" style="margin-top:20px">Callback for OAuth clients: <code>${origin}/admin/cloudflare/callback</code></p>`,
    );
  });

  admin.post("/cloudflare/connect", async (c) => {
    const { url, cookie } = await startOAuth(c.get("ctx"), new URL(c.req.url).origin);
    setCookie(c, OAUTH_COOKIE, cookie, { path: "/admin/cloudflare", httpOnly: true, sameSite: "Lax", secure: c.req.url.startsWith("https:"), maxAge: 900 });
    return c.redirect(url, 303);
  });

  admin.get("/cloudflare/callback", async (c) => {
    const ctx = c.get("ctx");
    try {
      await finishOAuth(ctx, { code: c.req.query("code"), state: c.req.query("state"), error: c.req.query("error") }, getCookie(c, OAUTH_COOKIE));
    } finally {
      deleteCookie(c, OAUTH_COOKIE, { path: "/admin/cloudflare" });
    }
    await refreshSendingDomains(ctx).catch(() => null);
    return back(c, "/cloudflare", { ok: "Cloudflare connected." });
  });

  admin.post("/cloudflare/token", async (c) => {
    const f = await c.req.parseBody();
    const ctx = c.get("ctx");
    await connectWithToken(ctx, String(f.token ?? ""));
    await refreshSendingDomains(ctx).catch(() => null);
    return back(c, "/cloudflare", { ok: "Cloudflare connected." });
  });

  admin.post("/cloudflare/account", async (c) => {
    const f = await c.req.parseBody();
    const ctx = c.get("ctx");
    await chooseAccount(ctx, String(f.account ?? ""));
    await refreshSendingDomains(ctx).catch(() => null);
    return back(c, "/cloudflare", { ok: "Account selected." });
  });

  admin.post("/cloudflare/disconnect", async (c) => {
    await disconnect(c.get("ctx"));
    return back(c, "/cloudflare", { ok: "Disconnected." });
  });

  admin.post("/cloudflare/domains/refresh", async (c) => {
    const r = await refreshSendingDomains(c.get("ctx"));
    if (!r) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
    return back(c, "/cloudflare", { ok: `Found ${r.domains.length} sending domain${r.domains.length === 1 ? "" : "s"}.` });
  });

  admin.post("/cloudflare/bounces", async (c) => {
    const f = await c.req.parseBody();
    const domain = String(f.domain ?? "");
    const r = await ensureBounceSubscription(c.get("ctx"), domain);
    return back(c, "/cloudflare", { ok: r.created ? `Bounce and complaint events from ${domain} now reach Pigeonflare.` : `${domain} was already connected.` });
  });

  admin.post("/cloudflare/suppressions/sync", async (c) => {
    const r = await pullCfSuppressions(c.get("ctx"));
    if (!r) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
    return back(c, "/cloudflare", { ok: `Checked ${r.checked} Cloudflare suppressions: ${r.added} new, ${r.statusChanged} subscribers marked.` });
  });

  admin.post("/cloudflare/access", async (c) => {
    const ctx = c.get("ctx");
    const cfg = await setupAccess(ctx, new URL(c.req.url).hostname, adminEmails(ctx));
    return back(c, "/cloudflare", { ok: `Cloudflare Access now protects ${cfg.hostname}/admin.` });
  });
}
