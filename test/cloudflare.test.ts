import { afterEach, describe, expect, it, vi } from "vitest";
import { captureEmail, captureQueue, fetchWorker, setupPublication, testEnv } from "./helpers";
import {
  _resetAccessCertCache,
  applyCfSuppression,
  connectWithToken,
  ensureBounceSubscription,
  finishOAuth,
  getConnection,
  pullCfSuppressions,
  refreshSendingDomains,
  setSetting,
  startOAuth,
  cfClient,
  verifyAccessJwt,
} from "../src/core/cloudflare";
import { addSubscriber, getSubscriber, unsubscribe } from "../src/core/subscribers";
import { makeCtx } from "../src/core/context";
import { makeSession } from "../src/core/auth";
import { handleQueueMessage } from "../src/core/sending";

afterEach(() => {
  vi.restoreAllMocks();
  _resetAccessCertCache();
});

const ACCOUNT = { id: "acc123", name: "Zernonia's Account" };

/** A tiny fake of the Cloudflare API, recording every call. */
function fakeCloudflare(state: { suppressions?: any[]; subscriptions?: any[] } = {}) {
  const calls: { method: string; url: string; body?: any }[] = [];
  const supp = state.suppressions ?? [];
  const subs = state.subscriptions ?? [];
  const ok = (result: unknown, info: Record<string, unknown> = {}) => Response.json({ success: true, errors: [], result, result_info: { page: 1, total_pages: 1, ...info } });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const body = init?.body && typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : init?.body;
    calls.push({ method, url: url.toString(), body });
    const p = url.pathname.replace("/client/v4", "");
    if (url.host === "dash.cloudflare.com" && p === "/oauth2/token") {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") === "authorization_code" && form.get("code") === "good-code" && form.get("code_verifier"))
        return Response.json({ access_token: "oauth-access-1", refresh_token: "oauth-refresh-1", expires_in: 3600, scope: "email-sending.write" });
      if (form.get("grant_type") === "refresh_token") return Response.json({ access_token: "oauth-access-2", expires_in: 3600 });
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (p === "/accounts") return ok([ACCOUNT]);
    if (p === "/zones") return ok([{ id: "zone1", name: "aigamevault.com", status: "active" }, { id: "zone2", name: "other.dev", status: "active" }]);
    if (p === "/zones/zone1/email/sending/subdomains")
      return ok([
        { name: "news.aigamevault.com", tag: "t1", enabled: true },
        { name: "aigamevault.com", tag: "t2", enabled: false },
      ]);
    if (p === "/zones/zone2/email/sending/subdomains") return Response.json({ success: false, errors: [{ code: 10000, message: "not configured" }] }, { status: 404 });
    if (p === `/accounts/${ACCOUNT.id}/queues`) return ok([{ queue_id: "q-send", queue_name: "pigeonflare-send" }, { queue_id: "q-events", queue_name: "pigeonflare-email-events" }]);
    if (p === `/accounts/${ACCOUNT.id}/event_subscriptions/subscriptions`) {
      if (method === "POST") {
        const s = { id: `sub${subs.length + 1}`, ...body };
        subs.push(s);
        return ok(s);
      }
      return ok(subs);
    }
    if (p === `/accounts/${ACCOUNT.id}/email/sending/suppressions`) {
      if (method === "POST") {
        const s = { id: `sp${supp.length + 1}`, reason: "manual", read_only: false, ...body };
        supp.push(s);
        return ok(s);
      }
      const email = url.searchParams.get("email");
      const st = url.searchParams.get("scope_type");
      const sv = url.searchParams.get("scope_value");
      return ok(
        supp.filter((s) => (!email || s.email === email) && (!st || s.scope.type === st) && (!sv || s.scope.value === sv)),
        { next_cursor: null },
      );
    }
    const del = p.match(/^\/accounts\/acc123\/email\/sending\/suppressions\/(.+)$/);
    if (del && method === "DELETE") {
      supp.splice(supp.findIndex((s) => s.id === del[1]), 1);
      return ok(null);
    }
    return Response.json({ success: false, errors: [{ code: 7003, message: `no route ${method} ${p}` }] }, { status: 404 });
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(fetcher as typeof fetch);
  return { calls, supp, subs, fetcher };
}

async function connected() {
  const fake = fakeCloudflare();
  const setup = await setupPublication({ doubleOptIn: false, fromEmail: "digest@news.aigamevault.com" });
  await connectWithToken(setup.ctx, "tok_abcdefghijklmnopqrstuvwxyz0123456789");
  return { ...setup, fake };
}

describe("connecting Cloudflare", () => {
  it("stores the token encrypted and picks the only account", async () => {
    const { ctx } = await connected();
    const conn = await getConnection(ctx);
    expect(conn).toMatchObject({ method: "token", accountId: ACCOUNT.id, accountName: ACCOUNT.name });
    expect(conn!.accessToken).not.toContain("tok_abc");
    const raw = await ctx.env.DB.prepare("SELECT access_token FROM cf_connection").first<{ access_token: string }>();
    expect(raw!.access_token).not.toContain("tok_abc");
  });

  it("OAuth: PKCE start, state check, code exchange, then refresh near expiry", async () => {
    const fake = fakeCloudflare();
    const env = { ...testEnv, CF_OAUTH_CLIENT_ID: "client-xyz", CF_OAUTH_SCOPES: "email-sending.write queues.write offline_access" };
    const ctx = makeCtx(env, "user:owner@example.com");
    const { url, cookie } = await startOAuth(ctx, "https://news.aigamevault.com");
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://dash.cloudflare.com/oauth2/auth");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe("https://news.aigamevault.com/admin/cloudflare/callback");
    expect(u.searchParams.get("scope")).toContain("queues.write");
    const state = u.searchParams.get("state")!;

    await expect(finishOAuth(ctx, { code: "good-code", state: state.slice(0, -2) + "xx" }, cookie)).rejects.toThrow(/expired/);
    await finishOAuth(ctx, { code: "good-code", state }, cookie);
    const tokenCall = fake.calls.find((c) => c.url.includes("oauth2/token"))!;
    expect(String(tokenCall.body)).toContain("code_verifier=");
    expect((await getConnection(ctx))!.method).toBe("oauth");

    await ctx.env.DB.prepare("UPDATE cf_connection SET expires_at = ?").bind(Date.now() + 1000).run();
    await cfClient(ctx);
    expect(fake.calls.filter((c) => c.url.includes("oauth2/token")).map((c) => new URLSearchParams(String(c.body)).get("grant_type"))).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
  });

  it("the OAuth relay only forwards to a Pigeonflare callback and shows where it goes", async () => {
    const env = { ...testEnv, OAUTH_RELAY: "1" };
    const state = (r: string) => btoa(JSON.stringify({ n: "abc", r })).replace(/=+$/, "");
    const { default: worker } = await import("../src/index");
    const ectx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    const call = (s: string) =>
      worker.fetch(new Request(`https://relay.pigeonflare.test/oauth/relay?code=c1&state=${encodeURIComponent(s)}`) as any, env, ectx) as Promise<Response>;
    const evil = await call(state("https://evil.example/steal"));
    expect(evil.status).toBe(400);
    const good = await call(state("https://news.aigamevault.com/admin/cloudflare/callback"));
    expect(good.status).toBe(200);
    const body = await good.text();
    expect(body).toContain("news.aigamevault.com");
    expect(body).toContain("https://news.aigamevault.com/admin/cloudflare/callback?state=");
    expect(body).toContain("code=c1");
    expect((await fetchWorker("/oauth/relay?code=x&state=y")).status).toBe(404); // off by default
  });
});

describe("API client", () => {
  it("calls the real global fetch without an Illegal invocation error", async () => {
    const { CfClient } = await import("../src/cf/api");
    // Default fetcher, real runtime fetch; any network answer is fine, the bug threw before the request.
    const err = await new CfClient("tok", undefined, "http://127.0.0.1:1").listAccounts().catch((e: Error) => e);
    expect(String(err)).not.toMatch(/Illegal invocation/);
  });
});

describe("sending domains", () => {
  it("lists onboarded domains across zones and the settings form offers them", async () => {
    const { ctx, pub } = await connected();
    const r = await refreshSendingDomains(ctx);
    expect(r!.domains.map((d) => [d.name, d.enabled])).toEqual([
      ["aigamevault.com", false],
      ["news.aigamevault.com", true],
    ]);
    const cookie = `pf_session=${await makeSession(testEnv.APP_SECRET, "owner@example.com")}; pf_pub=${pub.id}`;
    const page = await (await fetchWorker("/admin/settings", { headers: { cookie } })).text();
    expect(page).toContain('name="from_domain"');
    expect(page).toMatch(/<option value="news\.aigamevault\.com" selected>news\.aigamevault\.com<\/option>/);
    expect(page).not.toMatch(/<option[^>]*>aigamevault\.com<\/option>/); // not enabled → not offered
  });

  it("sign-in codes fall back to an onboarded domain when SYSTEM_FROM_EMAIL is unset", async () => {
    const fake = fakeCloudflare();
    const ctx = makeCtx({ ...testEnv, SYSTEM_FROM_EMAIL: undefined }, "user:owner@example.com");
    await ctx.env.DB.prepare("DELETE FROM publications").run();
    await connectWithToken(ctx, "tok_abcdefghijklmnopqrstuvwxyz0123456789");
    await refreshSendingDomains(ctx);
    const mail = captureEmail();
    const { requestLoginCode } = await import("../src/core/auth");
    await requestLoginCode(ctx, "owner@example.com");
    expect(mail.sent[0]!.from).toMatchObject({ email: "login@news.aigamevault.com" });
    expect(fake.calls.length).toBeGreaterThan(0);
  });
});

describe("one-click bounce events", () => {
  it("creates the email.sending subscription to the events queue once", async () => {
    const { ctx, fake } = await connected();
    await refreshSendingDomains(ctx);
    const r = await ensureBounceSubscription(ctx, "news.aigamevault.com");
    expect(r.created).toBe(true);
    expect(fake.subs[0]).toMatchObject({
      enabled: true,
      events: ["message.bounced", "message.complained"],
      source: { type: "email.sending", zone_id: "zone1", domain: "news.aigamevault.com" },
      destination: { type: "queues.queue", queue_id: "q-events" },
    });
    expect((await ensureBounceSubscription(ctx, "news.aigamevault.com")).created).toBe(false);
    expect(fake.subs).toHaveLength(1);
    await expect(ensureBounceSubscription(ctx, "nope.example.com")).rejects.toThrow(/isn't an onboarded/);
  });
});

describe("suppression sync", () => {
  it("pushes unsubscribes to Cloudflare and lifts only its own entry on re-subscribe", async () => {
    const { ctx, pub, fake } = await connected();
    const q = captureQueue();
    captureEmail();
    const s = await addSubscriber(ctx, pub.id, { email: "leaver@example.com" });
    await unsubscribe(ctx, s.id!, { method: "one-click" });
    expect(q).toContainEqual(expect.objectContaining({ type: "cf_suppression", op: "add", email: "leaver@example.com", domain: "news.aigamevault.com" }));
    await handleQueueMessage(ctx, q.find((m) => m.type === "cf_suppression")!, 1);
    expect(fake.supp).toEqual([expect.objectContaining({ email: "leaver@example.com", note: "pigeonflare: unsubscribed (one-click)", scope: { type: "sending_domain", value: "news.aigamevault.com" } })]);

    // A Cloudflare-made complaint entry for the same person must survive the lift.
    fake.supp.push({ id: "cf-own", email: "leaver@example.com", reason: "complaint", read_only: true, scope: { type: "account" } });
    await addSubscriber(ctx, pub.id, { email: "leaver@example.com" });
    expect(fake.supp.map((x) => x.id)).toEqual(["cf-own"]);
  });

  it("pulls Cloudflare's complaints and hard bounces into Pigeonflare", async () => {
    const fake = fakeCloudflare({
      suppressions: [
        { id: "a", email: "angry@example.com", reason: "complaint", read_only: true, scope: { type: "sending_domain", value: "news.aigamevault.com" } },
        { id: "b", email: "gone@example.com", reason: "hard_bounce", read_only: true, scope: { type: "account" } },
        { id: "c", email: "later@example.com", reason: "soft_bounce", read_only: true, scope: { type: "account" } },
        { id: "d", email: "mine@example.com", reason: "manual", read_only: false, note: "pigeonflare: unsubscribed", scope: { type: "account" } },
      ],
    });
    const setup = await setupPublication({ doubleOptIn: false, fromEmail: "digest@news.aigamevault.com" });
    const { ctx, pub } = setup;
    await connectWithToken(ctx, "tok_abcdefghijklmnopqrstuvwxyz0123456789");
    const angry = await addSubscriber(ctx, pub.id, { email: "angry@example.com" });
    const later = await addSubscriber(ctx, pub.id, { email: "later@example.com" });
    const r = await pullCfSuppressions(ctx);
    expect(r!.statusChanged).toBeGreaterThanOrEqual(1);
    expect((await getSubscriber(ctx, pub.id, angry.id!)).status).toBe("complained");
    expect((await getSubscriber(ctx, pub.id, later.id!)).status).toBe("active");
    const rows = await ctx.env.DB.prepare("SELECT email, reason FROM suppressions WHERE publication_id = ? ORDER BY email").bind(pub.id).all();
    expect(rows.results).toEqual([
      { email: "angry@example.com", reason: "complained" },
      { email: "gone@example.com", reason: "bounced" },
    ]);
    expect(fake.calls.some((c) => c.url.includes("scope_value=news.aigamevault.com"))).toBe(true);
  });

  it("does nothing when Cloudflare isn't connected", async () => {
    const { ctx, pub } = await setupPublication({ doubleOptIn: false });
    const q = captureQueue();
    await ctx.env.DB.prepare("DELETE FROM cf_connection").run();
    const s = await addSubscriber(ctx, pub.id, { email: "x@example.com" });
    await unsubscribe(ctx, s.id!, { method: "link" });
    expect(q.filter((m) => m.type === "cf_suppression")).toHaveLength(0);
    expect(await pullCfSuppressions(ctx)).toBeNull();
    await applyCfSuppression(ctx, { op: "add", email: "x@example.com", domain: "d", why: "w" }); // no throw
  });
});

describe("Cloudflare Access setup", () => {
  it("turns a Cloudflare permission error into a readable message", async () => {
    const { ctx } = await connected();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u: any) => {
      const p = new URL(String(u)).pathname;
      if (p.endsWith("/accounts")) return Response.json({ success: true, result: [{ id: "acc123", name: "A" }], result_info: { total_pages: 1 } });
      if (p.endsWith("/access/organizations")) return Response.json({ success: true, result: { auth_domain: "z.cloudflareaccess.com" } });
      return Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, { status: 403 });
    });
    const { setupAccess } = await import("../src/core/cloudflare");
    await expect(setupAccess(ctx, "app.pigeonflare.test", ["owner@example.com"])).rejects.toThrow(/access\.write/);
  });
});

describe("Cloudflare Access sign-in", () => {
  async function accessFixture(aud = "aud-123") {
    const kp = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = { ...((await crypto.subtle.exportKey("jwk", kp.publicKey)) as JsonWebKey), kid: "k1" };
    const ctx = makeCtx(testEnv, "system");
    await setSetting(ctx, "access", { teamDomain: "zernonia.cloudflareaccess.com", aud, appId: "app1", hostname: "news.aigamevault.com" });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u: any) =>
      String(u).endsWith("/cdn-cgi/access/certs") ? Response.json({ keys: [jwk] }) : new Response("no", { status: 404 }),
    );
    const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const sign = async (payload: Record<string, unknown>) => {
      const head = `${enc({ alg: "RS256", kid: "k1" })}.${enc(payload)}`;
      const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(head)));
      return `${head}.${btoa(String.fromCharCode(...sig)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}`;
    };
    const base = { aud: [aud], iss: "https://zernonia.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 600 };
    return { ctx, sign, base };
  }

  it("accepts a valid Access JWT for an admin and rejects wrong audience, issuer or expiry", async () => {
    await setupPublication();
    const { ctx, sign, base } = await accessFixture();
    const good = await sign({ ...base, email: "Owner@example.com" });
    expect(await verifyAccessJwt(ctx, good)).toBe("owner@example.com");
    expect(await verifyAccessJwt(ctx, await sign({ ...base, aud: ["other"], email: "owner@example.com" }))).toBeNull();
    expect(await verifyAccessJwt(ctx, await sign({ ...base, iss: "https://evil.cloudflareaccess.com", email: "owner@example.com" }))).toBeNull();
    expect(await verifyAccessJwt(ctx, await sign({ ...base, exp: 1, email: "owner@example.com" }))).toBeNull();
    expect(await verifyAccessJwt(ctx, good.slice(0, -4) + "AAAA")).toBeNull();

    const dash = await fetchWorker("/admin", { headers: { "cf-access-jwt-assertion": good } });
    expect(dash.status).toBe(200);
    const stranger = await fetchWorker("/admin", { headers: { "cf-access-jwt-assertion": await sign({ ...base, email: "stranger@example.com" }) }, redirect: "manual" });
    expect(stranger.status).toBe(303);
  });
});
