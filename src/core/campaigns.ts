import { and, desc, eq, sql } from "drizzle-orm";
import { campaigns, sends, campaignStatuses } from "../db/schema";
import { getSender } from "../senders";
import { AppError, badRequest, conflict, newId, normalizeEmail, notFound, now, randomString, slugify } from "../lib/util";
import { audit, getBaseUrl, type Ctx } from "./context";
import { archiveUrl } from "./links";
import { getPublication, type Publication } from "./publications";
import { fillPlaceholders, htmlToText, markdownToHtml, renderCampaignDocument } from "./render";
import { buildHeaders, enqueueFanout, railCounts, resumeQueuedSends } from "./sending";

export type Campaign = typeof campaigns.$inferSelect;

export interface CampaignInput {
  subject?: unknown;
  preheader?: unknown;
  markdown?: unknown;
  html?: unknown;
  slug?: unknown;
  segment?: unknown;
}

function cleanSegment(input: unknown): { tags?: string[] } | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw badRequest("segment must be an object like { tags: [...] }");
  const tags = (input as { tags?: unknown }).tags;
  if (tags === undefined) return null;
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === "string")) throw badRequest("segment.tags must be an array of strings");
  return tags.length ? { tags: tags.slice(0, 20) } : null;
}

function bodyFrom(input: CampaignInput): { markdown: string | null; html: string } | null {
  if (typeof input.markdown === "string" && input.markdown.trim()) {
    return { markdown: input.markdown, html: markdownToHtml(input.markdown) };
  }
  if (typeof input.html === "string" && input.html.trim()) return { markdown: null, html: input.html };
  return null;
}

async function uniqueSlug(ctx: Ctx, publicationId: string, base: string, exceptId?: string) {
  let slug = slugify(base);
  for (let i = 0; i < 20; i++) {
    const taken = await ctx.db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.publicationId, publicationId), eq(campaigns.slug, slug)))
      .get();
    if (!taken || taken.id === exceptId) return slug;
    slug = `${slugify(base).slice(0, 70)}-${randomString(4)}`;
  }
  throw conflict("could not find a free slug");
}

export async function getCampaign(ctx: Ctx, publicationId: string, id: string): Promise<Campaign> {
  const c = await ctx.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, id), eq(campaigns.publicationId, publicationId)))
    .get();
  if (!c) throw notFound("campaign");
  return c;
}

export async function campaignCounts(ctx: Ctx, campaignId: string) {
  const rows = await ctx.db
    .select({ status: sends.status, n: sql<number>`count(*)` })
    .from(sends)
    .where(eq(sends.campaignId, campaignId))
    .groupBy(sends.status)
    .all();
  const counts = { queued: 0, sending: 0, sent: 0, failed: 0, bounced: 0, complained: 0 };
  for (const r of rows) counts[r.status] = Number(r.n);
  return { ...counts, queued: counts.queued + counts.sending, total: rows.reduce((a, r) => a + Number(r.n), 0) };
}

export async function campaignView(ctx: Ctx, c: Campaign, withCounts = true) {
  const pub = await getPublication(ctx, c.publicationId);
  return {
    id: c.id,
    slug: c.slug,
    subject: c.subject,
    preheader: c.preheader,
    status: c.status,
    segment: c.segment,
    markdown: c.markdown,
    html: c.html,
    scheduledAt: c.scheduledAt ? new Date(c.scheduledAt).toISOString() : null,
    sentAt: c.sentAt ? new Date(c.sentAt).toISOString() : null,
    pausedReason: c.pausedReason,
    hidden: c.hidden,
    createdBy: c.createdBy,
    createdAt: new Date(c.createdAt).toISOString(),
    archiveUrl: await archiveUrl(ctx, pub.slug, c.slug),
    counts: withCounts ? await campaignCounts(ctx, c.id) : undefined,
  };
}

export async function listCampaigns(ctx: Ctx, publicationId: string, opts: { status?: string | null; limit?: number } = {}) {
  const conds = [eq(campaigns.publicationId, publicationId)];
  if (opts.status) {
    if (!(campaignStatuses as readonly string[]).includes(opts.status)) throw badRequest("unknown status");
    conds.push(eq(campaigns.status, opts.status as Campaign["status"]));
  }
  return ctx.db
    .select()
    .from(campaigns)
    .where(and(...conds))
    .orderBy(desc(sql`coalesce(${campaigns.sentAt}, ${campaigns.scheduledAt}, ${campaigns.createdAt})`))
    .limit(Math.min(opts.limit ?? 50, 200))
    .all();
}

export async function createCampaign(ctx: Ctx, publicationId: string, input: CampaignInput): Promise<Campaign> {
  await getPublication(ctx, publicationId);
  if (typeof input.subject !== "string" || !input.subject.trim()) throw badRequest("subject is required");
  const body = bodyFrom(input);
  if (!body) throw badRequest("markdown or html is required");
  const subject = input.subject.trim().slice(0, 200);
  const row: Campaign = {
    id: newId("cmp"),
    publicationId,
    slug: await uniqueSlug(ctx, publicationId, typeof input.slug === "string" && input.slug ? input.slug : subject),
    subject,
    preheader: typeof input.preheader === "string" ? input.preheader.slice(0, 200) : "",
    markdown: body.markdown,
    html: body.html,
    status: "draft",
    segment: cleanSegment(input.segment),
    scheduledAt: null,
    sentAt: null,
    hidden: false,
    fanoutComplete: false,
    pausedReason: null,
    railsBaseline: null,
    createdBy: ctx.actor,
    createdAt: now(),
    updatedAt: now(),
  };
  await ctx.db.insert(campaigns).values(row);
  await audit(ctx, publicationId, "campaign.create", row.id);
  return row;
}

export async function updateCampaign(ctx: Ctx, publicationId: string, id: string, input: CampaignInput): Promise<Campaign> {
  const c = await getCampaign(ctx, publicationId, id);
  if (c.status !== "draft") throw conflict(`only drafts can be edited (this campaign is ${c.status}); cancel it first`, "not_draft");
  const patch: Partial<Campaign> = { updatedAt: now() };
  if (input.subject !== undefined) {
    if (typeof input.subject !== "string" || !input.subject.trim()) throw badRequest("subject cannot be empty");
    patch.subject = input.subject.trim().slice(0, 200);
  }
  if (input.preheader !== undefined) patch.preheader = String(input.preheader ?? "").slice(0, 200);
  const body = bodyFrom(input);
  if (body) Object.assign(patch, body);
  if (input.slug !== undefined && typeof input.slug === "string") patch.slug = await uniqueSlug(ctx, publicationId, input.slug, id);
  if (input.segment !== undefined) patch.segment = cleanSegment(input.segment);
  await ctx.db.update(campaigns).set(patch).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, "campaign.update", id);
  return getCampaign(ctx, publicationId, id);
}

export async function sendTest(ctx: Ctx, publicationId: string, id: string, to: unknown) {
  const email = normalizeEmail(to);
  if (!email) throw badRequest("to must be a valid email address");
  const c = await getCampaign(ctx, publicationId, id);
  const pub = await getPublication(ctx, publicationId);
  const base = await getBaseUrl(ctx);
  const doc = fillPlaceholders(renderCampaignDocument(pub, c), {
    unsubscribeUrl: `${base}/u/test`,
    archiveUrl: await archiveUrl(ctx, pub.slug, c.slug),
  });
  const res = await getSender(ctx.env, pub.sender).send({
    to: email,
    from: pub.fromEmail,
    fromName: pub.fromName,
    replyTo: pub.replyTo ?? undefined,
    subject: `[Test] ${c.subject}`,
    html: doc,
    text: htmlToText(doc),
    headers: { ...buildHeaders(pub, `${base}/u/test`, "test"), "X-Pigeonflare-Kind": "test" },
  });
  await audit(ctx, publicationId, "campaign.test", `${id} -> ${email}`);
  return { sent: true, to: email, providerMessageId: res.id };
}

function assertSendable(pub: Publication) {
  if (!pub.footerAddress.trim()) {
    throw new AppError(422, "footer_address_required", "Set the publication's postal footer address before sending (required by anti-spam law).");
  }
}

export async function scheduleCampaign(ctx: Ctx, publicationId: string, id: string, input: { at?: unknown; now?: unknown }) {
  const c = await getCampaign(ctx, publicationId, id);
  const pub = await getPublication(ctx, publicationId);
  assertSendable(pub);
  if (c.status !== "draft" && c.status !== "scheduled") throw conflict(`campaign is ${c.status}`, "not_schedulable");
  // Re-render from Markdown so the latest publication settings are used.
  const html = c.markdown ? markdownToHtml(c.markdown) : c.html;

  if (input.now === true) {
    const res = await ctx.db
      .update(campaigns)
      .set({ status: "sending", scheduledAt: now(), html, updatedAt: now() })
      .where(and(eq(campaigns.id, id), sql`${campaigns.status} IN ('draft','scheduled')`))
      .run();
    if (!res.meta.changes) throw conflict("campaign changed state, try again");
    await audit(ctx, publicationId, "campaign.send_now", id);
    await enqueueFanout(ctx, id);
    return getCampaign(ctx, publicationId, id);
  }

  if (typeof input.at !== "string") throw badRequest("pass { at: ISO time } or { now: true }");
  const at = Date.parse(input.at);
  if (Number.isNaN(at)) throw badRequest("at must be an ISO 8601 time");
  if (at < now() - 60_000) throw badRequest("at is in the past");
  await ctx.db.update(campaigns).set({ status: "scheduled", scheduledAt: at, html, updatedAt: now() }).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, "campaign.schedule", `${id} at ${new Date(at).toISOString()}`);
  return getCampaign(ctx, publicationId, id);
}

/** Stop a scheduled or sending campaign. Emails already sent stay sent; queued ones are never sent. */
export async function cancelCampaign(ctx: Ctx, publicationId: string, id: string) {
  const c = await getCampaign(ctx, publicationId, id);
  if (!["scheduled", "sending", "paused"].includes(c.status)) throw conflict(`campaign is ${c.status}`, "not_cancellable");
  await ctx.db.update(campaigns).set({ status: "cancelled", updatedAt: now() }).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, "campaign.cancel", id);
  return getCampaign(ctx, publicationId, id);
}

/** Back to draft from scheduled (so it can be edited). */
export async function unscheduleCampaign(ctx: Ctx, publicationId: string, id: string) {
  const c = await getCampaign(ctx, publicationId, id);
  if (c.status !== "scheduled") throw conflict(`campaign is ${c.status}`);
  await ctx.db.update(campaigns).set({ status: "draft", scheduledAt: null, updatedAt: now() }).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, "campaign.unschedule", id);
  return getCampaign(ctx, publicationId, id);
}

/** Resume a campaign the safety rails paused. */
export async function resumeCampaign(ctx: Ctx, publicationId: string, id: string) {
  const c = await getCampaign(ctx, publicationId, id);
  if (c.status !== "paused") throw conflict(`campaign is ${c.status}`);
  // The owner looked and decided to continue: count the rails from here.
  const railsBaseline = await railCounts(ctx, id);
  await ctx.db.update(campaigns).set({ status: "sending", pausedReason: null, railsBaseline, updatedAt: now() }).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, "campaign.resume", id);
  // Fan-out keeps running while paused; only the queued sends need re-enqueuing.
  await resumeQueuedSends(ctx, id);
  return getCampaign(ctx, publicationId, id);
}

/** Show or hide a campaign in the public archive. Allowed in any state: it never changes what is sent. */
export async function setCampaignHidden(ctx: Ctx, publicationId: string, id: string, hidden: unknown) {
  if (typeof hidden !== "boolean") throw badRequest("hidden must be true or false");
  const c = await getCampaign(ctx, publicationId, id);
  if (c.hidden === hidden) return c;
  await ctx.db.update(campaigns).set({ hidden, updatedAt: now() }).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, hidden ? "campaign.hide" : "campaign.show", id);
  return getCampaign(ctx, publicationId, id);
}

export async function deleteDraft(ctx: Ctx, publicationId: string, id: string) {
  const c = await getCampaign(ctx, publicationId, id);
  if (c.status !== "draft") throw conflict("only drafts can be deleted");
  await ctx.db.delete(campaigns).where(eq(campaigns.id, id));
  await audit(ctx, publicationId, "campaign.delete", id);
  return { id, deleted: true };
}
