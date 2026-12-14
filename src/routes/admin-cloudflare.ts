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
import { readJson, type AdminEnv } from "./admin";

const OAUTH_COOKIE = "pf_oauth";


const TOKEN_PERMISSIONS = [
  "Account › Account Settings › Read",
  "Account › Email Sending › Edit",
  "Account › Queues › Edit",
  "Account › Access: Apps and Policies › Edit (only for Access sign-in)",
  "Account › Access: Organizations, Identity Providers, and Groups › Read (only for Access sign-in)",
  "Zone › Zone › Read (all zones)",
  "Zone › Email Sending › Read (all zones)",
];

/** JSON for the dashboard's Cloudflare page, under /admin/api/cloudflare. */
export function cloudflareApi(api: Hono<AdminEnv>) {
  api.get("/cloudflare", async (c) => {
    const ctx = c.get("ctx");
    const conn = await getConnection(ctx);
    const url = new URL(c.req.url);
    const base = {
      oauthConfigured: oauthConfigured(ctx),
      tokenPermissions: TOKEN_PERMISSIONS,
      callbackUrl: `${url.origin}/admin/cloudflare/callback`,
      host: url.hostname,
    };
    if (!conn) return c.json({ ...base, state: "disconnected" });

    if (!conn.accountId) {
      const token = await decrypt(ctx.env.APP_SECRET, conn.accessToken);
      const accounts = await new CfClient(token, fetch, ctx.env.CF_API_BASE || undefined).listAccounts();
      return c.json({ ...base, state: "choose_account", accounts: accounts.map((a) => ({ id: a.id, name: a.name })) });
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
    return c.json({
      ...base,
      state: "connected",
      connection: { accountId: conn.accountId, accountName: conn.accountName, method: conn.method, connectedBy: conn.connectedBy.replace("user:", ""), connectedAt: conn.connectedAt },
      domains: domains.map((d) => ({
        name: d.name,
        enabled: d.enabled,
        usedBy: pubs.filter((p) => domainOf(p.fromEmail) === d.name).map((p) => p.name),
        eventsConnected: subs.has(d.name),
      })),
      unknownFromDomains: pubDomains.filter((d) => !domains.some((x) => x.name === d)),
      domainErrors: errors,
      domainsCheckedAt: fetchedAt,
      eventsQueue: EVENTS_QUEUE(ctx),
      eventsError: subsError,
      bounceCommand: subsError ? bounceCommand(ctx, "<ZONE_ID>", "<domain>") : null,
      suppressionSync: sync ?? null,
      access: access ? { hostname: access.hostname, teamDomain: access.teamDomain } : null,
      adminEmails: adminEmails(ctx),
    });
  });

  api.post("/cloudflare/connect", async (c) => {
    const { url, cookie } = await startOAuth(c.get("ctx"), new URL(c.req.url).origin);
    setCookie(c, OAUTH_COOKIE, cookie, { path: "/admin/cloudflare", httpOnly: true, sameSite: "Lax", secure: c.req.url.startsWith("https:"), maxAge: 900 });
    return c.json({ url });
  });

  api.post("/cloudflare/token", async (c) => {
    const f = await readJson(c);
    const ctx = c.get("ctx");
    await connectWithToken(ctx, String(f.token ?? ""));
    await refreshSendingDomains(ctx).catch(() => null);
    return c.json({ ok: true, message: "Cloudflare connected." });
  });

  api.post("/cloudflare/account", async (c) => {
    const f = await readJson(c);
    const ctx = c.get("ctx");
    await chooseAccount(ctx, String(f.account ?? ""));
    await refreshSendingDomains(ctx).catch(() => null);
    return c.json({ ok: true, message: "Account selected." });
  });

  api.post("/cloudflare/disconnect", async (c) => {
    await disconnect(c.get("ctx"));
    return c.json({ ok: true, message: "Disconnected." });
  });

  api.post("/cloudflare/domains/refresh", async (c) => {
    const r = await refreshSendingDomains(c.get("ctx"));
    if (!r) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
    return c.json({ ok: true, message: `Found ${r.domains.length} sending domain${r.domains.length === 1 ? "" : "s"}.` });
  });

  api.post("/cloudflare/bounces", async (c) => {
    const f = await readJson(c);
    const domain = String(f.domain ?? "");
    const r = await ensureBounceSubscription(c.get("ctx"), domain);
    return c.json({ ok: true, message: r.created ? `Bounce and complaint events from ${domain} now reach Pigeonflare.` : `${domain} was already connected.` });
  });

  api.post("/cloudflare/suppressions/sync", async (c) => {
    const r = await pullCfSuppressions(c.get("ctx"));
    if (!r) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
    return c.json({ ok: true, message: `Checked ${r.checked} Cloudflare suppressions: ${r.added} new, ${r.statusChanged} subscribers marked.` });
  });

  api.post("/cloudflare/access", async (c) => {
    const ctx = c.get("ctx");
    const cfg = await setupAccess(ctx, new URL(c.req.url).hostname, adminEmails(ctx));
    return c.json({ ok: true, message: `Cloudflare Access now protects ${cfg.hostname}/admin.` });
  });
}

/** The OAuth redirect back from Cloudflare lands here, then hands over to the SPA. */
export function cloudflareOAuthRoutes(admin: Hono<AdminEnv>) {
  admin.get("/cloudflare/callback", async (c) => {
    const ctx = c.get("ctx");
    try {
      await finishOAuth(ctx, { code: c.req.query("code"), state: c.req.query("state"), error: c.req.query("error") }, getCookie(c, OAUTH_COOKIE));
      await refreshSendingDomains(ctx).catch(() => null);
      return c.redirect(`/admin/cloudflare?ok=${encodeURIComponent("Cloudflare connected.")}`, 303);
    } catch (e) {
      return c.redirect(`/admin/cloudflare?err=${encodeURIComponent(e instanceof AppError ? e.message : "Couldn't finish connecting to Cloudflare.")}`, 303);
    } finally {
      deleteCookie(c, OAUTH_COOKIE, { path: "/admin/cloudflare" });
    }
  });
}
