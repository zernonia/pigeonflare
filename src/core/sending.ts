import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { campaigns, sends, subscribers, suppressions } from "../db/schema";
import { getSender, SendError } from "../senders";
import { now } from "../lib/util";
import { audit, logEvent, type Ctx } from "./context";
import { archiveUrl, unsubscribeUrl } from "./links";
import { getPublication, type Publication } from "./publications";
import { fillPlaceholders, htmlToText, renderCampaignDocument } from "./render";
import { fireWebhook } from "./webhooks";
import { applyCfSuppression, pullCfSuppressions } from "./cloudflare";
import type { Campaign } from "./campaigns";

// Sending pipeline (slow on purpose):
//   campaign -> `sending` -> fan-out pages write one `sends` row per active subscriber (status queued)
//   and enqueue SEND messages of SEND_BATCH_SIZE send ids -> the consumer claims each row
//   (queued -> sending) before calling the provider, so a crash or retry never delivers twice.

export type QueueMessage =
  | { type: "fanout"; campaignId: string; after?: string | null }
  | { type: "send"; campaignId: string; sendIds: string[] }
  | { type: "cf_suppression"; op: "add" | "remove"; email: string; domain: string; why: string };

const FANOUT_PAGE = 500;
const STALE_CLAIM_MS = 15 * 60_000;
const MIN_SAMPLE_FOR_PAUSE = 100;
const QUEUE_MAX_DELAY_S = 12 * 3600;

const batchSize = (ctx: Ctx) => Math.min(Math.max(Number(ctx.env.SEND_BATCH_SIZE) || 10, 1), 50);

export async function enqueueFanout(ctx: Ctx, campaignId: string, after: string | null = null) {
  await ctx.env.SEND.send({ type: "fanout", campaignId, after });
}

async function enqueueSends(ctx: Ctx, campaignId: string, sendIds: string[]) {
  const size = batchSize(ctx);
  const msgs: { body: QueueMessage }[] = [];
  for (let i = 0; i < sendIds.length; i += size) msgs.push({ body: { type: "send", campaignId, sendIds: sendIds.slice(i, i + size) } });
  for (let i = 0; i < msgs.length; i += 100) await ctx.env.SEND.sendBatch(msgs.slice(i, i + 100));
}

async function loadCampaign(ctx: Ctx, id: string) {
  return ctx.db.select().from(campaigns).where(eq(campaigns.id, id)).get();
}

function segmentSql(c: Campaign) {
  const tags = c.segment?.tags;
  if (!tags?.length) return sql``;
  return sql` AND EXISTS (SELECT 1 FROM json_each(s.tags) WHERE json_each.value IN (${sql.join(
    tags.map((t) => sql`${t}`),
    sql`, `,
  )}))`;
}

/** One page of fan-out. Idempotent: re-running a page re-enqueues the same queued rows (claims make that harmless). */
export async function fanoutPage(ctx: Ctx, campaignId: string, after: string | null) {
  const c = await loadCampaign(ctx, campaignId);
  if (!c || c.status === "cancelled" || c.status === "sent" || c.status === "draft" || c.status === "scheduled") return;

  const from = after ?? "";
  const filter = sql`s.publication_id = ${c.publicationId} AND s.status = 'active'
    AND s.email NOT IN (SELECT email FROM ${suppressions} WHERE publication_id = ${c.publicationId})${segmentSql(c)}`;

  const page = await ctx.db.all<{ id: string }>(
    sql`SELECT s.id FROM ${subscribers} s WHERE ${filter} AND s.id > ${from} ORDER BY s.id LIMIT ${FANOUT_PAGE}`,
  );
  if (page.length === 0) {
    await ctx.db.update(campaigns).set({ fanoutComplete: true }).where(eq(campaigns.id, campaignId));
    await maybeFinalize(ctx, campaignId);
    return;
  }
  const to = page[page.length - 1]!.id;

  await ctx.db.run(sql`INSERT OR IGNORE INTO ${sends} (id, campaign_id, subscriber_id, status, attempts)
    SELECT 'snd_' || lower(hex(randomblob(10))), ${campaignId}, s.id, 'queued', 0
    FROM ${subscribers} s WHERE ${filter} AND s.id > ${from} AND s.id <= ${to}`);

  const queued = await ctx.db.all<{ id: string }>(
    sql`SELECT id FROM ${sends} WHERE campaign_id = ${campaignId} AND status = 'queued'
        AND subscriber_id > ${from} AND subscriber_id <= ${to} ORDER BY subscriber_id`,
  );
  await enqueueSends(
    ctx,
    campaignId,
    queued.map((r) => r.id),
  );

  if (page.length < FANOUT_PAGE) {
    await ctx.db.update(campaigns).set({ fanoutComplete: true }).where(eq(campaigns.id, campaignId));
    await maybeFinalize(ctx, campaignId);
  } else {
    await enqueueFanout(ctx, campaignId, to);
  }
}

/** Re-enqueue every still-queued row (after a pause). */
export async function resumeQueuedSends(ctx: Ctx, campaignId: string) {
  let after = "";
  for (;;) {
    const rows = await ctx.db.all<{ id: string }>(
      sql`SELECT id FROM ${sends} WHERE campaign_id = ${campaignId} AND status = 'queued' AND id > ${after} ORDER BY id LIMIT 1000`,
    );
    if (!rows.length) break;
    await enqueueSends(
      ctx,
      campaignId,
      rows.map((r) => r.id),
    );
    after = rows[rows.length - 1]!.id;
  }
}

export function buildHeaders(pub: Publication, unsubUrl: string, sendId: string): Record<string, string> {
  const domain = pub.fromEmail.split("@")[1] ?? "pigeonflare.local";
  const headers: Record<string, string> = {
    "List-Id": `${pub.name.replace(/[<>"\r\n]/g, "")} <${pub.slug}.${domain}>`,
    Precedence: "bulk",
    "X-Pigeonflare-Send": sendId,
  };
  // RFC 8058 one-click needs an https URI; plain http (local dev) is rejected by Email Service.
  if (unsubUrl.startsWith("https://")) {
    headers["List-Unsubscribe"] = `<${unsubUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  return headers;
}

function retryDelaySeconds(err: SendError, attempts: number): number {
  if (err.kind === "daily_limit") {
    const t = new Date();
    const nextUtcDay = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1, 0, 5);
    return Math.min(Math.ceil((nextUtcDay - t.getTime()) / 1000), QUEUE_MAX_DELAY_S);
  }
  if (err.kind === "rate_limited") return Math.min(30 * 2 ** Math.min(attempts, 7), 3600);
  return Math.min(60 * attempts, 1800);
}

export interface SendResult {
  sent: number;
  failed: number;
  skipped: number;
  retryAfterSeconds?: number;
}

/** Process one SEND message. Returns a delay when the whole message should be retried later. */
export async function processSendMessage(ctx: Ctx, msg: Extract<QueueMessage, { type: "send" }>, attempts = 1): Promise<SendResult> {
  const result: SendResult = { sent: 0, failed: 0, skipped: 0 };
  const c = await loadCampaign(ctx, msg.campaignId);
  if (!c || c.status !== "sending") return result; // paused / cancelled: leave rows queued, ack the message
  const pub = await getPublication(ctx, c.publicationId);
  const sender = getSender(ctx.env, pub.sender);
  const doc = renderCampaignDocument(pub, c);
  const archive = await archiveUrl(ctx, pub.slug, c.slug);

  const rows = await ctx.db
    .select({ send: sends, sub: subscribers })
    .from(sends)
    .innerJoin(subscribers, eq(subscribers.id, sends.subscriberId))
    .where(and(eq(sends.campaignId, c.id), inArray(sends.id, msg.sendIds)))
    .all();

  for (const { send, sub } of rows) {
    // Claim: only one worker, once, ever moves a row out of `queued`.
    const claim = await ctx.db
      .update(sends)
      .set({ status: "sending", claimedAt: now(), attempts: sql`${sends.attempts} + 1` })
      .where(and(eq(sends.id, send.id), eq(sends.status, "queued")))
      .run();
    if (!claim.meta.changes) continue;

    // Re-check at send time: never mail anyone who left, bounced, complained or was suppressed meanwhile.
    const suppressed = await ctx.db
      .select({ e: suppressions.email })
      .from(suppressions)
      .where(and(eq(suppressions.publicationId, pub.id), eq(suppressions.email, sub.email)))
      .get();
    if (sub.status !== "active" || suppressed) {
      await ctx.db.update(sends).set({ status: "failed", error: `skipped: ${suppressed ? "suppressed" : sub.status}` }).where(eq(sends.id, send.id));
      result.skipped++;
      continue;
    }

    const unsub = await unsubscribeUrl(ctx, sub.id, c.id);
    const html = fillPlaceholders(doc, { unsubscribeUrl: unsub, archiveUrl: archive });
    let providerId: string;
    try {
      const res = await sender.send({
        to: sub.email,
        from: pub.fromEmail,
        fromName: pub.fromName,
        replyTo: pub.replyTo ?? undefined,
        subject: c.subject,
        html,
        text: htmlToText(html),
        headers: buildHeaders(pub, unsub, send.id),
      });
      providerId = res.id;
    } catch (err) {
      // Unknown errors are ambiguous (the provider may have accepted the mail), so they are not retried.
      const e = err instanceof SendError ? err : new SendError("E_UNKNOWN", String(err), "permanent");
      if (e.kind === "permanent") {
        await ctx.db.update(sends).set({ status: "failed", error: `${e.code}: ${e.message}`.slice(0, 500) }).where(eq(sends.id, send.id));
        result.failed++;
        continue;
      }
      // Provider said "not now": nothing was sent, so release the claim and retry the message later.
      await ctx.db.update(sends).set({ status: "queued", claimedAt: null, error: e.code }).where(eq(sends.id, send.id));
      result.retryAfterSeconds = retryDelaySeconds(e, attempts);
      console.warn(`send ${send.id}: ${e.code}, retrying message in ${result.retryAfterSeconds}s`);
      break;
    }
    // Outside the try on purpose: if this write fails, the row stays claimed (`sending`) and is never resent.
    await ctx.db.update(sends).set({ status: "sent", providerMessageId: providerId, sentAt: now(), error: null }).where(eq(sends.id, send.id));
    result.sent++;
  }

  await checkSafetyRails(ctx, c.id);
  if (!result.retryAfterSeconds) await maybeFinalize(ctx, c.id);
  return result;
}

export async function railCounts(ctx: Ctx, campaignId: string) {
  const r = await ctx.db.get<{ delivered: number; bounced: number; complained: number }>(
    sql`SELECT
          sum(CASE WHEN status IN ('sent','bounced','complained') THEN 1 ELSE 0 END) AS delivered,
          sum(CASE WHEN status = 'bounced' THEN 1 ELSE 0 END) AS bounced,
          sum(CASE WHEN status = 'complained' THEN 1 ELSE 0 END) AS complained
        FROM ${sends} WHERE campaign_id = ${campaignId}`,
  );
  return { delivered: Number(r?.delivered ?? 0), bounced: Number(r?.bounced ?? 0), complained: Number(r?.complained ?? 0) };
}

/** Pause automatically when bounces pass 5% or complaints pass 0.1% during a send (since the last resume). */
export async function checkSafetyRails(ctx: Ctx, campaignId: string) {
  const c = await loadCampaign(ctx, campaignId);
  if (!c || c.status !== "sending") return;
  const now_ = await railCounts(ctx, campaignId);
  const base = c.railsBaseline ?? { delivered: 0, bounced: 0, complained: 0 };
  const delivered = now_.delivered - base.delivered;
  if (delivered < MIN_SAMPLE_FOR_PAUSE) return;
  const bounceRate = (now_.bounced - base.bounced) / delivered;
  const complaintRate = (now_.complained - base.complained) / delivered;
  const maxBounce = Number(ctx.env.PAUSE_BOUNCE_RATE ?? 0.05);
  const maxComplaint = Number(ctx.env.PAUSE_COMPLAINT_RATE ?? 0.001);
  let reason: string | null = null;
  if (bounceRate > maxBounce) reason = `bounce rate ${(bounceRate * 100).toFixed(1)}% passed ${(maxBounce * 100).toFixed(1)}%`;
  else if (complaintRate > maxComplaint) reason = `complaint rate ${(complaintRate * 100).toFixed(2)}% passed ${(maxComplaint * 100).toFixed(2)}%`;
  if (!reason) return;
  const res = await ctx.db
    .update(campaigns)
    .set({ status: "paused", pausedReason: reason, updatedAt: now() })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "sending")))
    .run();
  if (res.meta.changes) await audit({ ...ctx, actor: "system" }, c.publicationId, "campaign.auto_pause", `${campaignId}: ${reason}`);
}

/** When fan-out is done and nothing is queued or in flight, the campaign is sent. Fires once. */
export async function maybeFinalize(ctx: Ctx, campaignId: string) {
  const c = await loadCampaign(ctx, campaignId);
  if (!c || c.status !== "sending" || !c.fanoutComplete) return false;
  const open = await ctx.db.get<{ n: number }>(
    sql`SELECT count(*) AS n FROM ${sends} WHERE campaign_id = ${campaignId} AND status IN ('queued','sending')`,
  );
  if (Number(open?.n ?? 0) > 0) return false;
  const res = await ctx.db
    .update(campaigns)
    .set({ status: "sent", sentAt: now(), updatedAt: now() })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "sending")))
    .run();
  if (!res.meta.changes) return false;
  const pub = await getPublication(ctx, c.publicationId);
  const sys = { ...ctx, actor: "system" };
  await audit(sys, pub.id, "campaign.sent", campaignId);
  await logEvent(sys, pub.id, null, "campaign_sent", { campaignId });
  const counts = await ctx.db.all<{ status: string; n: number }>(
    sql`SELECT status, count(*) AS n FROM ${sends} WHERE campaign_id = ${campaignId} GROUP BY status`,
  );
  await fireWebhook(pub, "campaign.sent", {
    id: campaignId,
    slug: c.slug,
    subject: c.subject,
    counts: Object.fromEntries(counts.map((r) => [r.status, Number(r.n)])),
  });
  return true;
}

/** Cron, every minute: start due campaigns, release stale claims, finish campaigns. */
export async function runScheduler(ctx: Ctx) {
  const due = await ctx.db
    .select({ id: campaigns.id, publicationId: campaigns.publicationId })
    .from(campaigns)
    .where(and(eq(campaigns.status, "scheduled"), lt(campaigns.scheduledAt, now() + 1)))
    .all();
  for (const c of due) {
    const res = await ctx.db
      .update(campaigns)
      .set({ status: "sending", updatedAt: now() })
      .where(and(eq(campaigns.id, c.id), eq(campaigns.status, "scheduled")))
      .run();
    if (res.meta.changes) {
      await audit({ ...ctx, actor: "system" }, c.publicationId, "campaign.start", c.id);
      await enqueueFanout(ctx, c.id);
    }
  }

  // A row claimed but never resolved means the worker died mid-send. We can't know whether the
  // provider accepted it, so it's marked failed instead of retried: no one gets two copies.
  await ctx.db
    .update(sends)
    .set({ status: "failed", error: "interrupted: delivery outcome unknown, not retried to avoid duplicates" })
    .where(and(eq(sends.status, "sending"), lt(sends.claimedAt, now() - STALE_CLAIM_MS)));

  const sending = await ctx.db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.status, "sending")).all();
  for (const c of sending) await maybeFinalize(ctx, c.id);

  await ctx.env.DB.prepare("DELETE FROM login_codes WHERE expires_at < ?").bind(now()).run();

  // Hourly: pull Cloudflare's own suppression list (no-op when Cloudflare isn't connected).
  if (new Date().getUTCMinutes() === 17) {
    await pullCfSuppressions(ctx).catch((e) => console.warn("cloudflare suppression sync failed", e));
  }
  return { started: due.length };
}

export async function handleQueueMessage(ctx: Ctx, body: QueueMessage, attempts: number): Promise<number | undefined> {
  if (body.type === "cf_suppression") {
    await applyCfSuppression(ctx, body);
    return undefined;
  }
  if (body.type === "fanout") {
    await fanoutPage(ctx, body.campaignId, body.after ?? null);
    return undefined;
  }
  const r = await processSendMessage(ctx, body, attempts);
  return r.retryAfterSeconds;
}
