import { afterEach, describe, expect, it, vi } from "vitest";
import { api, captureEmail, captureQueue, fetchWorker, seedActive, setupPublication } from "./helpers";
import { createApiKey, revokeApiKey } from "../src/core/apikeys";
import { handleQueueMessage } from "../src/core/sending";

afterEach(() => vi.restoreAllMocks());

const mcp = (key: string, body: unknown) =>
  fetchWorker("/mcp", { method: "POST", body: JSON.stringify(body), headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" } });

describe("REST /v1", () => {
  it("requires a valid, unrevoked key", async () => {
    const { ctx, pub } = await setupPublication();
    expect((await fetchWorker("/v1/stats")).status).toBe(401);
    expect((await api("/v1/stats", "pf_wrong")).status).toBe(401);
    const { key, apiKey } = await createApiKey(ctx, pub.id, "temp", ["read"]);
    expect((await api("/v1/stats", key)).status).toBe(200);
    await revokeApiKey(ctx, pub.id, apiKey.id);
    expect((await api("/v1/stats", key)).status).toBe(401);
  });

  it("enforces scopes", async () => {
    const { ctx, pub } = await setupPublication();
    const { key } = await createApiKey(ctx, pub.id, "reader", ["read"]);
    const res = await api("/v1/subscribers", key, { method: "POST", body: JSON.stringify({ email: "a@example.com" }) });
    expect(res.status).toBe(403);
    expect((await res.json<any>()).error.code).toBe("forbidden");
  });

  it("keys are tenant-scoped: another publication's data is invisible", async () => {
    const a = await setupPublication({ doubleOptIn: false });
    const b = await setupPublication();
    const created = await (await api("/v1/subscribers", a.key, { method: "POST", body: JSON.stringify({ email: "only-a@example.com" }) })).json<any>();
    expect((await api(`/v1/subscribers/${created.id}`, b.key)).status).toBe(404);
    const list = await (await api("/v1/subscribers?q=only-a", b.key)).json<any>();
    expect(list.data).toHaveLength(0);
  });

  it("campaign lifecycle: create, edit, test, schedule, status, cancel, audit", async () => {
    const { ctx, pub, key } = await setupPublication();
    const mail = captureEmail();
    captureQueue();
    const created = await api("/v1/campaigns", key, { method: "POST", body: JSON.stringify({ subject: "Weekly #1", markdown: "# Hi\n\nBody" }) });
    expect(created.status).toBe(201);
    const c = await created.json<any>();
    expect(c).toMatchObject({ status: "draft", slug: "weekly-1", createdBy: "api:aigamevault" });

    const patched = await (await api(`/v1/campaigns/${c.id}`, key, { method: "PATCH", body: JSON.stringify({ preheader: "New tools" }) })).json<any>();
    expect(patched.preheader).toBe("New tools");

    const test = await api(`/v1/campaigns/${c.id}/test`, key, { method: "POST", body: JSON.stringify({ to: "owner@example.com" }) });
    expect(test.status).toBe(200);
    expect(mail.sent[0]!.subject).toBe("[Test] Weekly #1");

    const at = new Date(Date.now() + 3600_000).toISOString();
    const sched = await (await api(`/v1/campaigns/${c.id}/schedule`, key, { method: "POST", body: JSON.stringify({ at }) })).json<any>();
    expect(sched.status).toBe("scheduled");
    expect(sched.scheduledAt).toBe(at);

    const edit = await api(`/v1/campaigns/${c.id}`, key, { method: "PATCH", body: JSON.stringify({ subject: "x" }) });
    expect(edit.status).toBe(409);

    const got = await (await api(`/v1/campaigns/${c.id}`, key)).json<any>();
    expect(got.counts).toMatchObject({ queued: 0, sent: 0, failed: 0, bounced: 0, complained: 0 });

    const cancelled = await (await api(`/v1/campaigns/${c.id}/cancel`, key, { method: "POST", body: "{}" })).json<any>();
    expect(cancelled.status).toBe("cancelled");

    const actions = await ctx.env.DB.prepare("SELECT action FROM audit_log WHERE publication_id = ? ORDER BY at").bind(pub.id).all<{ action: string }>();
    expect(actions.results.map((r) => r.action)).toEqual(
      expect.arrayContaining(["campaign.create", "campaign.update", "campaign.test", "campaign.schedule", "campaign.cancel"]),
    );
  });

  it("stats report status counts and weekly growth", async () => {
    const { ctx, pub, key } = await setupPublication();
    await seedActive(ctx, pub.id, 5);
    const s = await (await api("/v1/stats", key)).json<any>();
    expect(s.byStatus.active).toBe(5);
    expect(s.growthByWeek).toHaveLength(12);
    expect(s.growthByWeek.at(-1).confirmed).toBe(5);
  });
});

describe("MCP /mcp", () => {
  it("initializes, lists tools, and requires confirm: true to schedule", async () => {
    const { ctx, pub, key } = await setupPublication();
    await seedActive(ctx, pub.id, 3);
    const mail = captureEmail();
    const q = captureQueue();

    const init = await (await mcp(key, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } } })).json<any>();
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("pigeonflare");

    expect((await mcp(key, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

    const tools = await (await mcp(key, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json<any>();
    const names = tools.result.tools.map((t: any) => t.name);
    expect(names).toEqual([
      "add_subscriber",
      "list_subscribers",
      "subscriber_stats",
      "create_campaign",
      "update_campaign",
      "send_test",
      "schedule_campaign",
      "cancel_campaign",
      "get_campaign",
    ]);
    expect(tools.result.tools.find((t: any) => t.name === "schedule_campaign").description).toMatch(/REAL SUBSCRIBERS/);

    const call = (id: number, name: string, args: unknown) => mcp(key, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }).then((r) => r.json<any>());
    const created = await call(3, "create_campaign", { subject: "Digest", markdown: "Hello" });
    expect(created.result.isError).toBe(false);
    const cid = created.result.structuredContent.id;
    expect(created.result.structuredContent.createdBy).toBe("mcp:aigamevault");

    const test = await call(4, "send_test", { id: cid, to: "owner@example.com" });
    expect(test.result.isError).toBe(false);
    expect(mail.sent).toHaveLength(1);

    const noConfirm = await call(5, "schedule_campaign", { id: cid, now: true });
    expect(noConfirm.result.isError).toBe(true);
    expect(noConfirm.result.content[0].text).toMatch(/confirm: true/);
    expect(q).toHaveLength(0);

    const ok = await call(6, "schedule_campaign", { id: cid, now: true, confirm: true });
    expect(ok.result.structuredContent.status).toBe("sending");
    while (q.length) await handleQueueMessage(ctx, q.shift()!, 1);
    const status = await call(7, "get_campaign", { id: cid });
    expect(status.result.structuredContent).toMatchObject({ status: "sent", counts: { sent: 3 } });
  });

  it("returns 401 without a key and hides tools the key can't use", async () => {
    const { ctx, pub } = await setupPublication();
    expect((await fetchWorker("/mcp", { method: "POST", body: "{}" })).status).toBe(401);
    const { key } = await createApiKey(ctx, pub.id, "ro", ["read"]);
    const tools = await (await mcp(key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json<any>();
    expect(tools.result.tools.map((t: any) => t.name)).toEqual(["list_subscribers", "subscriber_stats", "get_campaign"]);
  });
});
