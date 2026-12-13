import { and, eq, inArray } from "drizzle-orm";
import { cfConnection, settings, subscribers, suppressions } from "../db/schema";
import { CF_OAUTH, CfApiError, CfClient, type CfSubscription } from "../cf/api";
import { AppError, now, randomString, sha256 } from "../lib/util";
import { audit, logEvent, type Ctx } from "./context";
import { listPublications } from "./publications";

// Everything Pigeonflare does with the Cloudflare API, behind one "connection" (OAuth or API token).
// Without a connection, the app keeps working exactly as before; these are conveniences.

export const EVENTS_QUEUE = (ctx: Ctx) => ctx.env.EVENTS_QUEUE_NAME || "pigeonflare-email-events";
const CALLBACK_PATH = "/admin/cloudflare/callback";
/** CF_API_BASE is for local development against a mock API only. */
const apiBase = (ctx: Ctx) => ctx.env.CF_API_BASE || undefined;

// ---------- settings helpers ----------

export async function getSetting<T>(ctx: Ctx, key: string): Promise<T | null> {
  const row = await ctx.db.select().from(settings).where(eq(settings.key, key)).get();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export async function setSetting(ctx: Ctx, key: string, value: unknown) {
  const v = JSON.stringify(value);
  await ctx.db.insert(settings).values({ key, value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
}

// ---------- encryption at rest (AES-GCM, key derived from APP_SECRET) ----------

async function key(secret: string) {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`pigeonflare:cf:${secret}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function encrypt(secret: string, plain: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(secret), new TextEncoder().encode(plain)));
  return `${b64(iv)}.${b64(ct)}`;
}

export async function decrypt(secret: string, box: string) {
  const [iv, ct] = box.split(".");
  if (!iv || !ct) throw new Error("bad ciphertext");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(secret), unb64(ct));
  return new TextDecoder().decode(pt);
}

// ---------- connection ----------

export type Connection = typeof cfConnection.$inferSelect;

export async function getConnection(ctx: Ctx): Promise<Connection | null> {
  return (await ctx.db.select().from(cfConnection).where(eq(cfConnection.id, "default")).get()) ?? null;
}

export function oauthConfigured(ctx: Ctx) {
  return !!ctx.env.CF_OAUTH_CLIENT_ID;
}

async function saveConnection(ctx: Ctx, c: Omit<Connection, "id" | "connectedAt" | "connectedBy" | "accessToken" | "refreshToken"> & { accessToken: string; refreshToken: string | null }) {
  const row = {
    id: "default",
    method: c.method,
    accountId: c.accountId,
    accountName: c.accountName,
    accessToken: await encrypt(ctx.env.APP_SECRET, c.accessToken),
    refreshToken: c.refreshToken ? await encrypt(ctx.env.APP_SECRET, c.refreshToken) : null,
    expiresAt: c.expiresAt,
    scopes: c.scopes,
    connectedBy: ctx.actor,
    connectedAt: now(),
  };
  await ctx.db.insert(cfConnection).values(row).onConflictDoUpdate({ target: cfConnection.id, set: row });
}

/** An API client for the connected account, refreshing OAuth tokens when they're close to expiry. */
export async function cfClient(ctx: Ctx, fetcher: typeof fetch = fetch): Promise<{ client: CfClient; accountId: string } | null> {
  const conn = await getConnection(ctx);
  if (!conn?.accountId) return null;
  let token = await decrypt(ctx.env.APP_SECRET, conn.accessToken);
  if (conn.method === "oauth" && conn.expiresAt && conn.expiresAt < now() + 60_000 && conn.refreshToken) {
    const t = await tokenRequest(ctx, { grant_type: "refresh_token", refresh_token: await decrypt(ctx.env.APP_SECRET, conn.refreshToken) }, fetcher);
    token = t.access_token;
    await saveConnection(ctx, {
      method: "oauth",
      accountId: conn.accountId,
      accountName: conn.accountName,
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? (await decrypt(ctx.env.APP_SECRET, conn.refreshToken)),
      expiresAt: t.expires_in ? now() + t.expires_in * 1000 : null,
      scopes: t.scope ?? conn.scopes,
    });
  }
  return { client: new CfClient(token, fetcher, apiBase(ctx)), accountId: conn.accountId };
}

export async function disconnect(ctx: Ctx) {
  const conn = await getConnection(ctx);
  if (conn?.method === "oauth") {
    try {
      const body = new URLSearchParams({ token: await decrypt(ctx.env.APP_SECRET, conn.refreshToken ?? conn.accessToken), client_id: ctx.env.CF_OAUTH_CLIENT_ID ?? "" });
      await fetch(CF_OAUTH.revoke, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    } catch {
      /* best effort */
    }
  }
  await ctx.db.delete(cfConnection).where(eq(cfConnection.id, "default"));
  await audit(ctx, null, "cloudflare.disconnect", null);
}

/** Connect with a pasted API token. The token must be able to list accounts. */
export async function connectWithToken(ctx: Ctx, token: string, fetcher: typeof fetch = fetch) {
  const t = token.trim();
  if (!/^[\w-]{20,}$/.test(t)) throw new AppError(400, "invalid_token", "That doesn't look like a Cloudflare API token.");
  const accounts = await new CfClient(t, fetcher, apiBase(ctx)).listAccounts().catch((e: unknown) => {
    throw new AppError(400, "invalid_token", `Cloudflare rejected the token: ${(e as Error).message}`);
  });
  if (accounts.length === 0) throw new AppError(400, "no_accounts", "The token can't see any account. Give it Account Settings: Read.");
  await saveConnection(ctx, {
    method: "token",
    accountId: accounts.length === 1 ? accounts[0]!.id : null,
    accountName: accounts.length === 1 ? accounts[0]!.name : null,
    accessToken: t,
    refreshToken: null,
    expiresAt: null,
    scopes: null,
  });
  await audit(ctx, null, "cloudflare.connect", "token");
  return accounts;
}

export async function chooseAccount(ctx: Ctx, accountId: string, fetcher: typeof fetch = fetch) {
  const conn = await getConnection(ctx);
  if (!conn) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
  const token = await decrypt(ctx.env.APP_SECRET, conn.accessToken);
  const acct = (await new CfClient(token, fetcher, apiBase(ctx)).listAccounts()).find((a) => a.id === accountId);
  if (!acct) throw new AppError(400, "unknown_account", "That account isn't available to this connection.");
  await ctx.db.update(cfConnection).set({ accountId: acct.id, accountName: acct.name }).where(eq(cfConnection.id, "default"));
  await audit(ctx, null, "cloudflare.account", acct.id);
}

// ---------- OAuth (Authorization Code + PKCE, optional relay) ----------

/**
 * Starts OAuth. Returns the URL to redirect to and an encrypted cookie holding the PKCE verifier.
 * With CF_OAUTH_REDIRECT_URI pointing at a relay (another Pigeonflare with OAUTH_RELAY=1), one public
 * OAuth client can serve every install: the relay only forwards the code back to `state.r`, and the code
 * is useless without this install's PKCE verifier.
 */
export async function startOAuth(ctx: Ctx, origin: string) {
  if (!ctx.env.CF_OAUTH_CLIENT_ID) throw new AppError(400, "oauth_not_configured", "Set CF_OAUTH_CLIENT_ID to use OAuth.");
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const nonce = randomString(24);
  const returnTo = `${origin}${CALLBACK_PATH}`;
  const redirectUri = ctx.env.CF_OAUTH_REDIRECT_URI || returnTo;
  const state = b64url(new TextEncoder().encode(JSON.stringify({ n: nonce, r: returnTo })));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: ctx.env.CF_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (ctx.env.CF_OAUTH_SCOPES) params.set("scope", ctx.env.CF_OAUTH_SCOPES);
  const cookie = await encrypt(ctx.env.APP_SECRET, JSON.stringify({ v: verifier, n: nonce, t: now(), ru: redirectUri }));
  return { url: `${CF_OAUTH.authorize}?${params}`, cookie };
}

export function decodeState(state: string | undefined): { n: string; r: string } | null {
  if (!state) return null;
  try {
    const s = JSON.parse(atob(state.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof s?.n === "string" && typeof s?.r === "string" ? s : null;
  } catch {
    return null;
  }
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

async function tokenRequest(ctx: Ctx, params: Record<string, string>, fetcher: typeof fetch = fetch): Promise<TokenResponse> {
  const body = new URLSearchParams({ ...params, client_id: ctx.env.CF_OAUTH_CLIENT_ID ?? "" });
  if (ctx.env.CF_OAUTH_CLIENT_SECRET) body.set("client_secret", ctx.env.CF_OAUTH_CLIENT_SECRET);
  const res = await fetcher(CF_OAUTH.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  const json = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    throw new AppError(400, "oauth_failed", `Cloudflare OAuth failed: ${json.error_description || json.error || res.status}`);
  }
  return json as TokenResponse;
}

export async function finishOAuth(ctx: Ctx, q: { code?: string; state?: string; error?: string }, cookie: string | undefined, fetcher: typeof fetch = fetch) {
  if (q.error) throw new AppError(400, "oauth_denied", `Cloudflare said: ${q.error}`);
  const state = decodeState(q.state);
  if (!q.code || !state || !cookie) throw new AppError(400, "oauth_state", "The sign-in link expired. Try connecting again.");
  const saved = JSON.parse(await decrypt(ctx.env.APP_SECRET, cookie).catch(() => "{}")) as { v?: string; n?: string; t?: number; ru?: string };
  if (!saved.v || saved.n !== state.n || !saved.t || now() - saved.t > 15 * 60_000) {
    throw new AppError(400, "oauth_state", "The sign-in link expired. Try connecting again.");
  }
  const t = await tokenRequest(ctx, { grant_type: "authorization_code", code: q.code, redirect_uri: saved.ru!, code_verifier: saved.v }, fetcher);
  const accounts = await new CfClient(t.access_token, fetcher, apiBase(ctx)).listAccounts();
  await saveConnection(ctx, {
    method: "oauth",
    accountId: accounts.length === 1 ? accounts[0]!.id : null,
    accountName: accounts.length === 1 ? accounts[0]!.name : null,
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? null,
    expiresAt: t.expires_in ? now() + t.expires_in * 1000 : null,
    scopes: t.scope ?? null,
  });
  await audit(ctx, null, "cloudflare.connect", "oauth");
  return accounts;
}

/** Relay target validation: only forward codes to another Pigeonflare's callback over https. */
export function relayTarget(r: string): URL | null {
  try {
    const u = new URL(r);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if ((u.protocol !== "https:" && !(local && u.protocol === "http:")) || u.pathname !== CALLBACK_PATH || u.search || u.username) return null;
    return u;
  } catch {
    return null;
  }
}

// ---------- sending domains ----------

export interface SendingDomain {
  name: string;
  zoneId: string;
  zoneName: string;
  enabled: boolean;
}

export async function refreshSendingDomains(ctx: Ctx, fetcher: typeof fetch = fetch) {
  const c = await cfClient(ctx, fetcher);
  if (!c) return null;
  const zones = await c.client.listZones(c.accountId);
  const domains: SendingDomain[] = [];
  const errors: string[] = [];
  for (const z of zones) {
    try {
      for (const d of await c.client.listSendingDomains(z.id)) domains.push({ name: d.name, zoneId: z.id, zoneName: z.name, enabled: d.enabled });
    } catch (e) {
      // Zones without Email Sending answer with an error; that's normal.
      if (!(e instanceof CfApiError) || e.status >= 500) errors.push(`${z.name}: ${(e as Error).message}`);
    }
  }
  domains.sort((a, b) => a.name.localeCompare(b.name));
  const cache = { domains, errors, fetchedAt: now() };
  await setSetting(ctx, "cf_domains", cache);
  return cache;
}

export async function cachedSendingDomains(ctx: Ctx) {
  return (await getSetting<{ domains: SendingDomain[]; errors: string[]; fetchedAt: number }>(ctx, "cf_domains")) ?? { domains: [], errors: [], fetchedAt: 0 };
}

export const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";

// ---------- one-click bounce & complaint events ----------

export const BOUNCE_EVENTS = ["message.bounced", "message.complained"];

export function bounceCommand(ctx: Ctx, zoneId: string, domain: string) {
  return `npx wrangler queues subscription create ${EVENTS_QUEUE(ctx)} --source email.sending --events ${BOUNCE_EVENTS.join(",")} --zone-id ${zoneId} --domain ${domain}`;
}

export async function bounceStatus(ctx: Ctx, fetcher: typeof fetch = fetch): Promise<Map<string, CfSubscription>> {
  const c = await cfClient(ctx, fetcher);
  if (!c) return new Map();
  const subs = await c.client.listSubscriptions(c.accountId);
  const out = new Map<string, CfSubscription>();
  for (const s of subs) if (s.source?.type === "email.sending" && s.source.domain) out.set(s.source.domain.toLowerCase(), s);
  return out;
}

export async function ensureBounceSubscription(ctx: Ctx, domain: string, fetcher: typeof fetch = fetch) {
  const c = await cfClient(ctx, fetcher);
  if (!c) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
  const d = (await cachedSendingDomains(ctx)).domains.find((x) => x.name === domain) ?? (await refreshSendingDomains(ctx, fetcher))?.domains.find((x) => x.name === domain);
  if (!d) throw new AppError(400, "unknown_domain", `${domain} isn't an onboarded Email Sending domain in this account.`);
  const existing = (await bounceStatus(ctx, fetcher)).get(domain);
  if (existing) return { created: false, subscription: existing };
  const queue = (await c.client.listQueues(c.accountId)).find((q) => q.queue_name === EVENTS_QUEUE(ctx));
  if (!queue) throw new AppError(400, "no_queue", `Queue ${EVENTS_QUEUE(ctx)} doesn't exist in this account. Redeploy Pigeonflare to create it.`);
  try {
    const subscription = await c.client.createSubscription(c.accountId, {
      name: `pigeonflare-${domain}`.replace(/[^a-z0-9-]/gi, "-").slice(0, 60),
      enabled: true,
      events: BOUNCE_EVENTS,
      source: { type: "email.sending", zone_id: d.zoneId, domain },
      destination: { type: "queues.queue", queue_id: queue.queue_id },
    });
    await audit(ctx, null, "cloudflare.bounce_subscription", domain);
    return { created: true, subscription };
  } catch (e) {
    const msg = e instanceof CfApiError ? e.message : String(e);
    throw new AppError(400, "subscription_failed", `Cloudflare didn't accept the subscription (${msg}). Run this instead: ${bounceCommand(ctx, d.zoneId, domain)}`);
  }
}

// ---------- suppression sync ----------

const NOTE = "pigeonflare";

/** Queue a suppression change for Cloudflare. No-op when not connected. */
export async function queueCfSuppression(ctx: Ctx, op: "add" | "remove", email: string, domain: string, why: string) {
  if (!(await getConnection(ctx))?.accountId) return;
  await ctx.env.SEND.send({ type: "cf_suppression", op, email, domain, why });
}

export async function applyCfSuppression(ctx: Ctx, m: { op: "add" | "remove"; email: string; domain: string; why: string }, fetcher: typeof fetch = fetch) {
  const c = await cfClient(ctx, fetcher);
  if (!c) return;
  if (m.op === "add") {
    try {
      await c.client.createSuppression(c.accountId, { email: m.email, note: `${NOTE}: ${m.why}`, scope: { type: "sending_domain", value: m.domain } });
    } catch (e) {
      if (!(e instanceof CfApiError) || e.status !== 409) throw e; // already suppressed is fine
    }
    return;
  }
  // Only lift entries Pigeonflare created; bounces and complaints recorded by Cloudflare stay.
  const entries = await c.client.listSuppressions(c.accountId, { email: m.email });
  for (const s of entries) {
    if (!s.read_only && s.reason === "manual" && (s.note ?? "").startsWith(NOTE)) await c.client.deleteSuppression(c.accountId, s.id);
  }
}

/** Pull Cloudflare's suppressions (bounces, complaints, manual entries) into each publication. */
export async function pullCfSuppressions(ctx: Ctx, fetcher: typeof fetch = fetch) {
  const c = await cfClient(ctx, fetcher);
  if (!c) return null;
  const sys = { ...ctx, actor: "system" };
  const accountWide = await c.client.listSuppressions(c.accountId, { scope_type: "account" });
  const result = { checked: 0, added: 0, statusChanged: 0 };
  for (const pub of await listPublications(ctx)) {
    const domain = domainOf(pub.fromEmail);
    const own = await c.client.listSuppressions(c.accountId, { scope_type: "sending_domain", scope_value: domain });
    const entries = [...own, ...accountWide].filter((s) => s.reason !== "soft_bounce" && !(s.note ?? "").startsWith(NOTE));
    result.checked += entries.length;
    for (let i = 0; i < entries.length; i += 50) {
      const chunk = entries.slice(i, i + 50);
      const emails = chunk.map((s) => s.email.toLowerCase());
      const existing = new Set(
        (await ctx.db.select({ e: suppressions.email }).from(suppressions).where(and(eq(suppressions.publicationId, pub.id), inArray(suppressions.email, emails))).all()).map((r) => r.e),
      );
      for (const s of chunk) {
        const email = s.email.toLowerCase();
        if (existing.has(email)) continue;
        const reason = s.reason === "complaint" ? "complained" : s.reason === "hard_bounce" ? "bounced" : `cloudflare:${s.reason}`;
        await ctx.db.insert(suppressions).values({ publicationId: pub.id, email, reason, at: now() }).onConflictDoNothing();
        result.added++;
        if (s.reason === "complaint" || s.reason === "hard_bounce") {
          const status = s.reason === "complaint" ? "complained" : "bounced";
          const res = await ctx.db
            .update(subscribers)
            .set({ status })
            .where(and(eq(subscribers.publicationId, pub.id), eq(subscribers.email, email), inArray(subscribers.status, ["active", "pending"])))
            .run();
          if (res.meta.changes) {
            result.statusChanged++;
            await logEvent(sys, pub.id, null, status === "bounced" ? "bounce" : "complaint", { email: await sha256(email), source: "cloudflare_suppression_list" });
          }
        }
      }
    }
  }
  await setSetting(ctx, "cf_suppression_sync", { ...result, at: now() });
  return result;
}

// ---------- Cloudflare Access for /admin ----------

export interface AccessConfig {
  teamDomain: string;
  aud: string;
  appId: string;
  hostname: string;
}

export async function setupAccess(ctx: Ctx, hostname: string, admins: string[], fetcher: typeof fetch = fetch) {
  if (hostname.endsWith(".workers.dev")) {
    throw new AppError(400, "needs_custom_domain", "Access protects hostnames on your own zones. Add a custom domain to the Worker first, then open the dashboard there.");
  }
  const c = await cfClient(ctx, fetcher);
  if (!c) throw new AppError(400, "not_connected", "Connect Cloudflare first.");
  let org: { auth_domain: string };
  try {
    org = await c.client.accessOrganization(c.accountId);
  } catch {
    throw new AppError(400, "no_zero_trust", "This account has no Zero Trust organization yet. Open Zero Trust in the Cloudflare dashboard once (the free plan is fine), then try again.");
  }
  let policy: { id: string }, app: { id: string; aud: string };
  try {
    policy = await c.client.createAccessPolicy(c.accountId, "Pigeonflare admins", admins);
    app = await c.client.createAccessApp(c.accountId, {
      name: "Pigeonflare admin",
      type: "self_hosted",
      domain: `${hostname}/admin`,
      session_duration: "24h",
      app_launcher_visible: false,
      policies: [{ id: policy.id, precedence: 1 }],
    });
  } catch (e) {
    if (!(e instanceof CfApiError)) throw e;
    const perm = e.status === 403 || e.codes.includes(10000) || e.codes.includes(9109);
    throw new AppError(
      400,
      "access_setup_failed",
      perm
        ? `Cloudflare refused (${e.message}). The connection needs account-level "Access: Apps and Policies: Edit" (OAuth scope access.write). Grant it, reconnect, and try again.`
        : `Cloudflare couldn't create the Access application: ${e.message}`,
    );
  }
  const cfg: AccessConfig = { teamDomain: org.auth_domain, aud: app.aud, appId: app.id, hostname };
  await setSetting(ctx, "access", cfg);
  await audit(ctx, null, "cloudflare.access_setup", hostname);
  return cfg;
}

let certCache: { teamDomain: string; keys: JsonWebKey[]; at: number } | null = null;

/** Verify the Cf-Access-Jwt-Assertion header Access adds in front of /admin. Returns the signed-in email. */
export async function verifyAccessJwt(ctx: Ctx, jwt: string | undefined, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!jwt) return null;
  const cfg = await getSetting<AccessConfig>(ctx, "access");
  if (!cfg) return null;
  const [h, p, s] = jwt.split(".");
  if (!h || !p || !s) return null;
  const dec = (x: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(x.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  let header: { kid?: string; alg?: string }, payload: { aud?: string | string[]; exp?: number; iss?: string; email?: string };
  try {
    header = dec(h);
    payload = dec(p);
  } catch {
    return null;
  }
  if (header.alg !== "RS256") return null;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(cfg.aud) || !payload.exp || payload.exp * 1000 < now() || payload.iss !== `https://${cfg.teamDomain}`) return null;
  if (!certCache || certCache.teamDomain !== cfg.teamDomain || now() - certCache.at > 3600_000) {
    const r = await fetcher(`https://${cfg.teamDomain}/cdn-cgi/access/certs`);
    const j = (await r.json()) as { keys: JsonWebKey[] };
    certCache = { teamDomain: cfg.teamDomain, keys: j.keys, at: now() };
  }
  const jwk = certCache.keys.find((k) => (k as { kid?: string }).kid === header.kid);
  if (!jwk) return null;
  const k = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const sig = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", k, sig, new TextEncoder().encode(`${h}.${p}`));
  return ok && payload.email ? payload.email.toLowerCase() : null;
}

export function _resetAccessCertCache() {
  certCache = null;
}
