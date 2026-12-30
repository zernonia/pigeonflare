import { afterEach, describe, expect, it, vi } from "vitest";
import { api, captureEmail, fetchWorker, setupPublication, testEnv } from "./helpers";
import { addSubscriber, importSubscribersCsv, isSuppressed, eraseSubscriber, getSubscriber, exportSubscribersCsv } from "../src/core/subscribers";
import { unsubscribeToken } from "../src/core/links";
import { makeSession } from "../src/core/auth";

afterEach(() => vi.restoreAllMocks());

const linkFrom = (html: string, re: RegExp) => html.match(re)?.[0];

describe("signup and confirmed opt-in", () => {
  it("POST /v1/subscribers creates a pending subscriber and emails a confirmation link", async () => {
    const { key } = await setupPublication();
    const mail = captureEmail();
    const res = await api("/v1/subscribers", key, { method: "POST", body: JSON.stringify({ email: "Ada@Example.com ", source: "home" }) });
    expect(res.status).toBe(201);
    const body = await res.json<{ id: string; status: string }>();
    expect(body.status).toBe("pending");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("ada@example.com");
    expect(linkFrom(mail.sent[0]!.html!, /https:\/\/pigeonflare\.test\/c\/[a-z0-9]+/)).toBeTruthy();
    expect(mail.sent[0]!.text).toContain("/c/");
  });

  it("is idempotent per email and throttles re-sending the confirmation", async () => {
    const { key } = await setupPublication();
    const mail = captureEmail();
    const a = await (await api("/v1/subscribers", key, { method: "POST", body: JSON.stringify({ email: "x@example.com" }) })).json<any>();
    const b = await api("/v1/subscribers", key, { method: "POST", body: JSON.stringify({ email: "X@example.com", tags: ["late"] }) });
    expect(b.status).toBe(200);
    expect((await b.json<any>()).id).toBe(a.id);
    expect(mail.sent).toHaveLength(1);
  });

  it("GET on the confirm link does not confirm (link scanners); POST does, once", async () => {
    const { ctx, pub } = await setupPublication();
    const mail = captureEmail();
    const r = await addSubscriber(ctx, pub.id, { email: "scan@example.com" });
    const url = linkFrom(mail.sent[0]!.html!, /https:\/\/pigeonflare\.test\/c\/[a-z0-9]+/)!;
    const path = new URL(url).pathname;

    const get = await fetchWorker(path);
    expect(get.status).toBe(200);
    expect(await get.text()).toContain("Yes, subscribe me");
    expect((await getSubscriber(ctx, pub.id, r.id!)).status).toBe("pending");

    const post = await fetchWorker(path, { method: "POST" });
    expect(post.status).toBe(200);
    expect((await getSubscriber(ctx, pub.id, r.id!)).status).toBe("active");

    const again = await fetchWorker(path, { method: "POST" });
    expect(again.status).toBe(404);
  });

  it("rejects invalid emails with the documented error shape", async () => {
    const { key } = await setupPublication();
    const res = await api("/v1/subscribers", key, { method: "POST", body: JSON.stringify({ email: "nope" }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: "invalid_email", message: expect.any(String) } });
  });

  it("skips confirmation when double opt-in is off", async () => {
    const { ctx, pub } = await setupPublication({ doubleOptIn: false });
    const mail = captureEmail();
    const r = await addSubscriber(ctx, pub.id, { email: "direct@example.com" });
    expect(r.status).toBe("active");
    expect(mail.sent).toHaveLength(0);
  });
});

describe("public form endpoint", () => {
  it("accepts a form post from an allowed origin and sets CORS", async () => {
    const { pub } = await setupPublication();
    captureEmail();
    const form = new FormData();
    form.set("email", "form@example.com");
    const res = await fetchWorker(`/public/${pub.slug}/subscribe`, {
      method: "POST",
      body: form,
      headers: { origin: "https://aigamevault.com", accept: "application/json" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://aigamevault.com");
  });

  it("refuses other origins", async () => {
    const { pub } = await setupPublication();
    const form = new FormData();
    form.set("email", "evil@example.com");
    const res = await fetchWorker(`/public/${pub.slug}/subscribe`, { method: "POST", body: form, headers: { origin: "https://evil.example", accept: "application/json" } });
    expect(res.status).toBe(403);
  });

  it("silently drops honeypot submissions", async () => {
    const { ctx, pub } = await setupPublication();
    const mail = captureEmail();
    const form = new FormData();
    form.set("email", "bot@example.com");
    form.set("website", "http://spam");
    const res = await fetchWorker(`/public/${pub.slug}/subscribe`, { method: "POST", body: form, headers: { accept: "application/json" } });
    expect(res.status).toBe(200);
    expect(mail.sent).toHaveLength(0);
    const row = await ctx.env.DB.prepare("SELECT count(*) AS n FROM subscribers WHERE email = 'bot@example.com'").first<{ n: number }>();
    expect(row!.n).toBe(0);
  });
});

describe("unsubscribe", () => {
  it("RFC 8058 one-click POST unsubscribes; bad signatures are refused", async () => {
    const { ctx, pub } = await setupPublication({ doubleOptIn: false });
    const r = await addSubscriber(ctx, pub.id, { email: "bye@example.com" });
    const token = await unsubscribeToken(ctx.env.APP_SECRET, r.id!);

    const bad = await fetchWorker(`/u/${r.id}/${token}x`, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(bad.status).toBe(400);

    const get = await fetchWorker(`/u/${r.id}/${token}`);
    expect(await get.text()).toContain("Stop sending emails");
    expect((await getSubscriber(ctx, pub.id, r.id!)).status).toBe("active");

    const ok = await fetchWorker(`/u/${r.id}/${token}?c=cmp_x`, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(ok.status).toBe(200);
    expect((await getSubscriber(ctx, pub.id, r.id!)).status).toBe("unsubscribed");
  });

  it("DELETE /v1/subscribers/:id unsubscribes without erasing", async () => {
    const { ctx, pub, key } = await setupPublication({ doubleOptIn: false });
    const r = await addSubscriber(ctx, pub.id, { email: "api-bye@example.com" });
    const res = await api(`/v1/subscribers/${r.id}`, key, { method: "DELETE" });
    expect((await res.json<any>()).status).toBe("unsubscribed");
    expect((await getSubscriber(ctx, pub.id, r.id!)).email).toBe("api-bye@example.com");
  });
});

describe("CSV import / export / erase", () => {
  it("requires the opt-in confirmation, skips suppressed and existing addresses", async () => {
    const { ctx, pub } = await setupPublication({ doubleOptIn: false });
    await addSubscriber(ctx, pub.id, { email: "exists@example.com" });
    const erased = await addSubscriber(ctx, pub.id, { email: "gone@example.com" });
    await eraseSubscriber(ctx, pub.id, erased.id!);
    expect(await isSuppressed(ctx, pub.id, "gone@example.com")).toBe(true);

    const csv = `Email,first_name,tags\nexists@example.com,A,\nnew@example.com,"Bob, Jr",vip;beta\ngone@example.com,G,\nnot-an-email,,\n`;
    await expect(importSubscribersCsv(ctx, pub.id, csv, { optedIn: false })).rejects.toThrow(/opted in/);
    const r = await importSubscribersCsv(ctx, pub.id, csv, { optedIn: true });
    expect(r).toEqual({ imported: 1, skippedExisting: 1, skippedSuppressed: 1, invalid: 1 });

    const out = await exportSubscribersCsv(ctx, pub.id);
    expect(out).toContain("new@example.com,active,import,vip;beta");
    expect(out).not.toContain("gone@example.com");
    const audit = await ctx.env.DB.prepare("SELECT target FROM audit_log WHERE publication_id = ? AND action = 'subscriber.import'").bind(pub.id).first<{ target: string }>();
    expect(audit!.target).toContain("opted_in=true");
  });

  it("re-signup after erase is not emailed", async () => {
    const { ctx, pub } = await setupPublication();
    const mail = captureEmail();
    const r = await addSubscriber(ctx, pub.id, { email: "erase-me@example.com" });
    await eraseSubscriber(ctx, pub.id, r.id!);
    const again = await addSubscriber(ctx, pub.id, { email: "erase-me@example.com" });
    expect(again.id).toBeNull();
    expect(mail.sent).toHaveLength(1);
  });
});

describe("dashboard tag filter", () => {
  it("lists tags in use and filters by exact tag, alongside status and paging", async () => {
    const { ctx, pub } = await setupPublication({ doubleOptIn: false });
    const other = await setupPublication({ doubleOptIn: false });
    await addSubscriber(ctx, pub.id, { email: "a@example.com", tags: ["bsides", "test"] });
    await addSubscriber(ctx, pub.id, { email: "b@example.com", tags: ["bsides"] });
    await addSubscriber(ctx, pub.id, { email: "c@example.com", tags: ["bsidesldn26", 'q"uote'] });
    await addSubscriber(ctx, pub.id, { email: "d@example.com" });
    await addSubscriber(other.ctx, other.pub.id, { email: "e@example.com", tags: ["elsewhere", "bsides"] });
    const cookie = `pf_session=${await makeSession(testEnv.APP_SECRET, "owner@example.com")}; pf_pub=${pub.id}`;
    const get = async (path: string) => (await (await fetchWorker(`/admin/api/subscribers${path}`, { headers: { cookie } })).json()) as { data: any[]; nextCursor: string | null };
    const emails = async (qs: string) => (await get(`?${qs}`)).data.map((s) => s.email).sort();

    expect((await get("/tags")).data).toEqual(["bsides", "bsidesldn26", 'q"uote', "test"]);
    expect(await emails("tag=bsides")).toEqual(["a@example.com", "b@example.com"]);
    expect(await emails(`tag=${encodeURIComponent('q"uote')}`)).toEqual(["c@example.com"]);
    expect(await emails("tag=bsides&status=pending")).toEqual([]);
    expect(await emails("tag=bsides&q=b@")).toEqual(["b@example.com"]);
    expect(await emails("tag=nope")).toEqual([]);
    expect(await emails("")).toHaveLength(4);

    const first = await get("?tag=bsides&limit=1");
    const second = await get(`?tag=bsides&limit=1&cursor=${first.nextCursor}`);
    expect([...first.data, ...second.data].map((s) => s.email).sort()).toEqual(["a@example.com", "b@example.com"]);
    expect(second.nextCursor).toBeNull();
  });
});
