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
import { actionButton, alert, badge, button, card, check, input, pageHeader, statusBadge, table } from "../views/ui";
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
        html`${pageHeader("Connect Cloudflare", {
          description: "Pigeonflare works without this. Connecting lets it pick your sending domains, set up bounce handling, sync suppressions and protect the dashboard with Cloudflare Access, all from here.",
        })}
<div class="pf-two">
${card({
  title: "Sign in with Cloudflare",
  description: oauthConfigured(ctx)
    ? "You'll approve exactly what Pigeonflare can do on Cloudflare's consent screen, and can revoke it any time under Profile → Connected Applications."
    : html`OAuth isn't set up on this install. Set <code>CF_OAUTH_CLIENT_ID</code> (see the README), or use an API token.`,
  body: oauthConfigured(ctx) ? html`<div>${actionButton("/admin/cloudflare/connect", "Connect with Cloudflare", { variant: "solid", icon: "cloud" })}</div>` : undefined,
})}
${card({
  title: "Or paste an API token",
  description: html`Create one at <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener">dash.cloudflare.com → My Profile → API Tokens</a>. It's stored encrypted in D1 with a key derived from APP_SECRET.`,
  body: html`<div class="pf-stack"><ul class="pf-list pf-small">${TOKEN_PERMISSIONS.map((p) => html`<li>${p}</li>`)}</ul>
<form class="pf-inline" method="post" action="/admin/cloudflare/token">${input({ name: "token", placeholder: "API token", autocomplete: "off", required: true, "aria-label": "API token", class: "pf-mono" })}${button("Connect")}</form></div>`,
})}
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
        html`${pageHeader("Which account?", { description: "This connection can see several Cloudflare accounts. Pick the one Pigeonflare runs in." })}
${card({
  attrs: { style: "max-width:560px" },
  body: html`<form class="pf-form" method="post" action="/admin/cloudflare/account">${accounts.map((a, i) =>
    check({ type: "radio", name: "account", value: a.id, checked: i === 0 }, a.name, html`<span class="pf-mono">${a.id}</span>`),
  )}<div>${button("Use this account", { variant: "solid" })}</div></form>`,
})}`,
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

    const workersDev = host.endsWith(".workers.dev");
    return shell(
      c,
      "Cloudflare",
      "cloudflare",
      html`${pageHeader("Cloudflare", {
        description: html`Connected to <strong>${conn.accountName ?? conn.accountId}</strong> by ${conn.method === "oauth" ? "OAuth" : "API token"} · ${conn.connectedBy.replace("user:", "")} · ${ago(conn.connectedAt)}`,
        actions: html`${
          conn.method === "oauth" && oauthConfigured(ctx)
            ? actionButton("/admin/cloudflare/connect", "Reconnect", { icon: "refresh", attrs: { title: "Approve again, for example after the OAuth client's scopes changed" } })
            : ""
        }${actionButton("/admin/cloudflare/disconnect", "Disconnect", { variant: "ghost", confirm: "Disconnect Cloudflare? Pigeonflare keeps working; these automations stop." })}`,
      })}
${pubDomains.filter((d) => !domains.some((x) => x.name === d)).map((d) =>
  alert("destructive", "Sends from it will fail until it's onboarded in this account.", html`${d} is used as a from-address but isn't an onboarded sending domain`),
)}
${subsError ? alert("destructive", html`Give the connection Queues access, or run: <code>${bounceCommand(ctx, "<ZONE_ID>", "<domain>")}</code>`, html`Couldn't read event subscriptions (${subsError})`) : ""}
${card({
  title: "Sending domains",
  description: html`Checked ${ago(fetchedAt)}. Bounce and complaint events go to the <code>${EVENTS_QUEUE(ctx)}</code> queue, which marks those subscribers.`,
  action: actionButton("/admin/cloudflare/domains/refresh", "Refresh", { variant: "ghost", size: "sm", icon: "refresh" }),
  flush: true,
  body: html`${table(
    ["Domain", "Status", "Used by", "Bounce & complaint events"],
    domains.map((d) => {
      const users = pubs.filter((p) => domainOf(p.fromEmail) === d.name);
      const sub = subs.get(d.name);
      return html`<tr><td class="pf-mono">${d.name}</td><td>${statusBadge(d.enabled ? "ready" : "not enabled")}</td>
<td class="pf-small">${users.map((u) => u.name).join(", ") || html`<span class="pf-muted">—</span>`}</td>
<td>${
        sub
          ? statusBadge("connected")
          : d.enabled
            ? actionButton("/admin/cloudflare/bounces", "Connect events", { size: "sm", hidden: { domain: d.name } })
            : html`<span class="pf-muted">—</span>`
      }</td></tr>`;
    }),
    html`No onboarded sending domains. Add one in <a href="https://dash.cloudflare.com/?to=/:account/email-service/sending" target="_blank" rel="noopener">Email Service → Email Sending</a>, then refresh.`,
  )}${errors.length ? html`<p class="pf-small pf-muted" style="padding:12px 20px">Some zones couldn't be read: ${errors.join("; ")}</p>` : ""}`,
})}
<div class="pf-two">
${card({
  title: "Suppression sync",
  description: "Unsubscribes are added to Cloudflare's suppression list, so no other tool on this account can email those people either. Every hour, Cloudflare's own bounce, complaint and manual suppressions are pulled into Pigeonflare.",
  body: html`<div class="pf-stack"><p class="pf-small pf-muted">Last pull: ${sync ? html`${ago(sync.at)} · ${sync.checked} entries checked, ${sync.added} new, ${sync.statusChanged} subscribers marked` : "not yet"}.</p>
<div>${actionButton("/admin/cloudflare/suppressions/sync", "Sync now", { icon: "refresh" })}</div></div>`,
})}
${card({
  title: "Dashboard sign-in",
  action: access ? badge("Access on", "success") : badge("Emailed codes", "outline"),
  description: access
    ? html`Cloudflare Access protects <code>${access.hostname}/admin</code> via <code>${access.teamDomain}</code>. Only ${adminEmails(ctx).join(", ")} can get past it.`
    : html`Protect <code>${host}/admin</code> with Cloudflare Access instead of emailed codes. Pigeonflare creates an Access application and a policy allowing ${adminEmails(ctx).join(", ")}.`,
  body: access
    ? html`<p class="pf-small pf-muted">Emailed codes still work as a fallback, for example on the workers.dev address. Edit the policy in Zero Trust → Access → Applications.</p>`
    : html`<div class="pf-stack">${workersDev ? alert("info", "Add one to the Worker (Settings → Domains & Routes), then open the dashboard there.", "Access needs a custom domain") : ""}
<div>${actionButton("/admin/cloudflare/access", "Set up Cloudflare Access", { variant: "solid", icon: "shield", attrs: { disabled: workersDev } })}</div></div>`,
})}
</div>
<p class="pf-small pf-muted">Callback for OAuth clients: <code>${origin}/admin/cloudflare/callback</code></p>`,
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
