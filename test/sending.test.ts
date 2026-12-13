import { afterEach, describe, expect, it, vi } from "vitest";
import { captureEmail, captureQueue, seedActive, setupPublication } from "./helpers";
import { createCampaign, scheduleCampaign, getCampaign, campaignCounts, cancelCampaign, resumeCampaign } from "../src/core/campaigns";
import { handleQueueMessage, runScheduler, type QueueMessage } from "../src/core/sending";
import { handleEmailEvent } from "../src/core/email-events";
import { addSubscriber, getSubscriber, isSuppressed } from "../src/core/subscribers";
import type { Ctx } from "../src/core/context";

afterEach(() => vi.restoreAllMocks());

/** Drain the captured queue like the real consumer would (one message at a time, FIFO). */
async function drain(ctx: Ctx, q: QueueMessage[], opts: { stopAfter?: number } = {}) {
  let processed = 0;
  const retried: { msg: QueueMessage; delay: number }[] = [];
  while (q.length && (opts.stopAfter === undefined || processed < opts.stopAfter)) {
    const msg = q.shift()!;
    const delay = await handleQueueMessage(ctx, msg, 1);
    if (delay) retried.push({ msg, delay });
    processed++;
  }
  return { processed, retried };
}

const MD = `# This week in AI games\n\n![Hero](https://aigamevault.com/hero.png)\n\nHello **readers**. [Read more](https://aigamevault.com/go/x).\n\n- one\n- two`;

describe("queue sending", () => {
  it("sends to 200 seeded addresses exactly once and marks the campaign sent", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 200);
    const q = captureQueue();
    const mail = captureEmail();

    const c = await createCampaign(ctx, pub.id, { subject: "Issue #1", preheader: "New tools", markdown: MD });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    expect(q).toEqual([{ type: "fanout", campaignId: c.id, after: null }]);

    await drain(ctx, q);
    expect(mail.sent).toHaveLength(200);
    expect(new Set(mail.sent.map((m) => m.to)).size).toBe(200);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("sent");
    expect(await campaignCounts(ctx, c.id)).toMatchObject({ sent: 200, queued: 0, failed: 0 });

    // Every email is one-to-one (never BCC) and carries the compliance bits.
    const m = mail.sent[0]!;
    expect(typeof m.to).toBe("string");
    expect(m.headers!["List-Unsubscribe"]).toMatch(/^<https:\/\/pigeonflare\.test\/u\/sub_[a-z0-9]+\/[\w-]+\?c=cmp_/);
    expect(m.headers!["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(m.headers!["Message-ID"]).toBeUndefined(); // platform-controlled on Cloudflare
    expect(m.html).toContain("J146 LLC, 30 N Gould St");
    expect(m.html).toContain("/u/sub_");
    expect(m.html).not.toContain("{{unsubscribe_url}}");
    expect(m.html).toContain('style="'); // inline styles
    expect(m.text).toContain("Read more (https://aigamevault.com/go/x)");
    expect(m.text).toContain("Unsubscribe (https://pigeonflare.test/u/");
  });

  it("a duplicate delivery of every queue message sends nobody twice", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 60);
    const q = captureQueue();
    const mail = captureEmail();
    const c = await createCampaign(ctx, pub.id, { subject: "Dup test", markdown: "hi" });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    await handleQueueMessage(ctx, q.shift()!, 1); // fan-out
    const copy = [...q, ...q]; // at-least-once queues can redeliver
    await drain(ctx, copy);
    expect(mail.sent).toHaveLength(60);
  });

  it("killing the consumer midway, then resuming, still sends nobody twice", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 200);
    const q = captureQueue();
    const delivered: string[] = [];
    const KILL_AT = 75;
    let killed = false;
    captureEmail((m) => {
      delivered.push(m.to);
      // The provider accepts mail #75, then the worker dies before recording it.
      if (delivered.length === KILL_AT && !killed) {
        killed = true;
        throw new KilledWorker();
      }
    });

    const c = await createCampaign(ctx, pub.id, { subject: "Crash test", markdown: "hello" });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    await handleQueueMessage(ctx, q.shift()!, 1); // fan-out: 20 messages of 10

    // Process messages until the crash. A real crash skips the catch block entirely, so the
    // claimed row is left in `sending`; emulate that by putting it back exactly as a dead worker would.
    let crashedMsg: QueueMessage | null = null;
    while (q.length) {
      const msg = q.shift()!;
      await handleQueueMessage(ctx, msg, 1);
      if (delivered.length >= KILL_AT && !crashedMsg) {
        crashedMsg = msg;
        await ctx.env.DB.prepare("UPDATE sends SET status = 'sending', error = NULL WHERE campaign_id = ? AND status = 'failed' AND error LIKE 'E_UNKNOWN%'")
          .bind(c.id)
          .run();
        break;
      }
    }
    expect(crashedMsg).not.toBeNull();
    const midway = await campaignCounts(ctx, c.id);
    expect(midway.sending).toBe(1);

    // Resume: the queue redelivers the crashed message, then the rest.
    q.unshift(crashedMsg!);
    await drain(ctx, q);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("sending"); // one row's outcome is unknown

    // The scheduler releases the stale claim as failed (never re-sent) and finishes the campaign.
    await ctx.env.DB.prepare("UPDATE sends SET claimed_at = 0 WHERE status = 'sending'").run();
    await runScheduler(ctx);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("sent");

    expect(delivered).toHaveLength(200);
    expect(new Set(delivered).size).toBe(200);
    const counts = await campaignCounts(ctx, c.id);
    expect(counts).toMatchObject({ sent: 199, failed: 1, queued: 0 });
  });

  it("backs off on the daily limit and keeps the rows queued", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 25);
    const q = captureQueue();
    captureEmail((_m, n) => {
      if (n >= 12) throw Object.assign(new Error("daily limit"), { code: "E_DAILY_LIMIT_EXCEEDED" });
    });
    const c = await createCampaign(ctx, pub.id, { subject: "Limits", markdown: "hi" });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    const { retried } = await drain(ctx, q);
    expect(retried.length).toBeGreaterThan(0);
    expect(retried[0]!.delay).toBeGreaterThan(60);
    expect(retried[0]!.delay).toBeLessThanOrEqual(12 * 3600);
    const counts = await campaignCounts(ctx, c.id);
    expect(counts.sent).toBe(12);
    expect(counts.queued).toBe(13);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("sending");
  });

  it("never sends to pending, unsubscribed or suppressed addresses, and respects tag segments", async () => {
    const { ctx, pub } = await setupPublication();
    captureEmail();
    await addSubscriber(ctx, pub.id, { email: "pending@example.com" });
    await seedActive(ctx, pub.id, 3, ["vip"]);
    await ctx.env.DB.prepare("INSERT INTO suppressions (publication_id, email, reason, at) VALUES (?, 'reader0@example.org', 'manual', 0)").bind(pub.id).run();
    vi.restoreAllMocks();
    const q = captureQueue();
    const mail = captureEmail();
    const c = await createCampaign(ctx, pub.id, { subject: "Seg", markdown: "hi", segment: { tags: ["vip"] } });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    await drain(ctx, q);
    expect(mail.sent.map((m) => m.to).sort()).toEqual(["reader1@example.org", "reader2@example.org"]);
  });

  it("scheduled campaigns start from the cron; cancel stops the rest", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 30);
    const q = captureQueue();
    const mail = captureEmail();
    const c = await createCampaign(ctx, pub.id, { subject: "Later", markdown: "hi" });
    await scheduleCampaign(ctx, pub.id, c.id, { at: new Date(Date.now() + 1000).toISOString() });
    expect(q).toHaveLength(0);
    await ctx.env.DB.prepare("UPDATE campaigns SET scheduled_at = ? WHERE id = ?").bind(Date.now() - 1, c.id).run();
    await runScheduler(ctx);
    await drain(ctx, q, { stopAfter: 2 }); // fan-out + first batch of 10
    await cancelCampaign(ctx, pub.id, c.id);
    await drain(ctx, q);
    expect(mail.sent).toHaveLength(10);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("cancelled");
  });

  it("refuses to schedule without a postal footer address", async () => {
    const { ctx, pub } = await setupPublication({ footerAddress: "" });
    const c = await createCampaign(ctx, pub.id, { subject: "x", markdown: "y" });
    await expect(scheduleCampaign(ctx, pub.id, c.id, { now: true })).rejects.toThrow(/footer address/);
  });
});

describe("bounces and complaints (Email Service events)", () => {
  it("a hard bounce suppresses the address and pauses the campaign past 5%", async () => {
    const { ctx, pub } = await setupPublication();
    await seedActive(ctx, pub.id, 120);
    const q = captureQueue();
    const mail = captureEmail();
    const c = await createCampaign(ctx, pub.id, { subject: "Bounce", markdown: "hi" });
    await scheduleCampaign(ctx, pub.id, c.id, { now: true });
    await drain(ctx, q, { stopAfter: 12 }); // fan-out + 110 emails
    expect(mail.sent).toHaveLength(110);

    const sends = await ctx.env.DB.prepare("SELECT s.provider_message_id AS mid, u.email, u.id FROM sends s JOIN subscribers u ON u.id = s.subscriber_id WHERE s.campaign_id = ? AND s.status = 'sent' LIMIT 7")
      .bind(c.id)
      .all<{ mid: string; email: string; id: string }>();
    for (const s of sends.results) {
      const r = await handleEmailEvent(ctx, {
        type: "cf.email.sending.message.bounced",
        source: { type: "email.sending", domain: "news.aigamevault.com" },
        payload: { messageId: s.mid, recipient: s.email, sender: pub.fromEmail, bounce: { type: "hard", classification: "permanent_failure" } },
      });
      expect(r).toBe("suppressed");
    }
    const first = sends.results[0]!;
    expect((await getSubscriber(ctx, pub.id, first.id)).status).toBe("bounced");
    expect(await isSuppressed(ctx, pub.id, first.email)).toBe(true);
    const after = await getCampaign(ctx, pub.id, c.id);
    expect(after.status).toBe("paused");
    expect(after.pausedReason).toMatch(/bounce rate/);

    // Paused: remaining messages are acknowledged without sending.
    await drain(ctx, q);
    expect(mail.sent).toHaveLength(110);

    // Resume re-enqueues the queued rows.
    await resumeCampaign(ctx, pub.id, c.id);
    await drain(ctx, q);
    expect(mail.sent).toHaveLength(120);
    expect((await getCampaign(ctx, pub.id, c.id)).status).toBe("sent");
  });

  it("a complaint marks the subscriber complained; soft bounces are only logged", async () => {
    const { ctx, pub } = await setupPublication({ doubleOptIn: false });
    const a = await addSubscriber(ctx, pub.id, { email: "angry@example.com" });
    const b = await addSubscriber(ctx, pub.id, { email: "full@example.com" });
    expect(
      await handleEmailEvent(ctx, { type: "cf.email.sending.message.complained", payload: { recipient: "angry@example.com", sender: pub.fromEmail, complaint: { type: "abuse" } } }),
    ).toBe("suppressed");
    expect(
      await handleEmailEvent(ctx, { type: "cf.email.sending.message.bounced", payload: { recipient: "full@example.com", sender: pub.fromEmail, bounce: { type: "soft" } } }),
    ).toBe("logged");
    expect((await getSubscriber(ctx, pub.id, a.id!)).status).toBe("complained");
    expect((await getSubscriber(ctx, pub.id, b.id!)).status).toBe("active");
    expect(await handleEmailEvent(ctx, { type: "cf.email.sending.message.delivered", payload: { recipient: "full@example.com" } })).toBe("ignored");
  });
});

class KilledWorker extends Error {}
