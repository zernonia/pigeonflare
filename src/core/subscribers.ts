import { and, desc, eq, inArray, like, lt, sql } from "drizzle-orm";
import { events, subscribers, suppressions, subscriberStatuses, type SubscriberStatus } from "../db/schema";
import { getSender } from "../senders";
import { badRequest, newId, normalizeEmail, notFound, now, randomString, sha256 } from "../lib/util";
import { audit, logEvent, type Ctx } from "./context";
import { confirmUrl } from "./links";
import { getPublication, type Publication } from "./publications";
import { simpleEmail } from "./render";
import { fireWebhook } from "./webhooks";
import { applyCfSuppression, domainOf, getConnection, queueCfSuppression } from "./cloudflare";

export type Subscriber = typeof subscribers.$inferSelect;

export interface SubscriberInput {
  email?: unknown;
  source?: unknown;
  tags?: unknown;
  fields?: unknown;
}

const CONFIRM_RESEND_MS = 2 * 60_000;
const CONFIRM_TTL_MS = 7 * 24 * 3600_000;

function cleanTags(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw badRequest("tags must be an array of strings");
  return [...new Set(input.filter((t) => typeof t === "string").map((t) => t.trim().slice(0, 50)).filter(Boolean))].slice(0, 20);
}

function cleanFields(input: unknown): Record<string, string> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) throw badRequest("fields must be an object of strings");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>).slice(0, 20)) {
    if (!/^[a-zA-Z0-9_]{1,40}$/.test(k)) continue;
    if (v === null || v === undefined) continue;
    out[k] = String(v).slice(0, 500);
  }
  return out;
}

function cleanSource(input: unknown): string | null {
  if (typeof input !== "string" || !input.trim()) return null;
  return input.trim().slice(0, 80);
}

export function subscriberView(s: Subscriber) {
  const { confirmTokenHash: _h, confirmSentAt: _c, ...rest } = s;
  return rest;
}

export async function isSuppressed(ctx: Ctx, publicationId: string, email: string): Promise<boolean> {
  const hashed = `sha256:${await sha256(email)}`;
  const row = await ctx.db
    .select({ email: suppressions.email })
    .from(suppressions)
    .where(and(eq(suppressions.publicationId, publicationId), inArray(suppressions.email, [email, hashed])))
    .get();
  return !!row;
}

export async function getSubscriber(ctx: Ctx, publicationId: string, id: string): Promise<Subscriber> {
  const s = await ctx.db
    .select()
    .from(subscribers)
    .where(and(eq(subscribers.id, id), eq(subscribers.publicationId, publicationId)))
    .get();
  if (!s) throw notFound("subscriber");
  return s;
}

/**
 * Add a subscriber. Idempotent per email: an active subscriber stays active, a pending one gets
 * its confirmation re-sent (throttled), an unsubscribed one starts confirmed opt-in again.
 * Bounced, complained and suppressed addresses are never emailed.
 */
export async function addSubscriber(ctx: Ctx, publicationId: string, input: SubscriberInput) {
  const email = normalizeEmail(input.email);
  if (!email) throw badRequest("email is not a valid email address", "invalid_email");
  const pub = await getPublication(ctx, publicationId);
  const tags = cleanTags(input.tags);
  const fields = cleanFields(input.fields);
  const source = cleanSource(input.source);
  const suppressed = await isSuppressed(ctx, publicationId, email);

  const existing = await ctx.db
    .select()
    .from(subscribers)
    .where(and(eq(subscribers.publicationId, publicationId), eq(subscribers.email, email)))
    .get();

  if (existing) {
    // Merge tags/fields either way; they're harmless metadata.
    const mergedTags = [...new Set([...existing.tags, ...tags])].slice(0, 20);
    const mergedFields = { ...existing.fields, ...fields };
    await ctx.db.update(subscribers).set({ tags: mergedTags, fields: mergedFields }).where(eq(subscribers.id, existing.id));

    if (existing.status === "active" || existing.status === "bounced" || existing.status === "complained" || suppressed) {
      return { id: existing.id, status: existing.status, created: false };
    }
    if (existing.status === "unsubscribed") {
      // They opted back in: lift the Cloudflare suppression Pigeonflare added when they left,
      // before sending the confirmation (which Cloudflare would otherwise refuse).
      if ((await getConnection(ctx))?.accountId) {
        await applyCfSuppression(ctx, { op: "remove", email, domain: domainOf(pub.fromEmail), why: "resubscribe" }).catch((e) =>
          console.warn("could not lift Cloudflare suppression", e),
        );
      }
      await ctx.db
        .update(subscribers)
        .set({ status: pub.doubleOptIn ? "pending" : "active", unsubscribedAt: null, confirmedAt: pub.doubleOptIn ? null : now() })
        .where(eq(subscribers.id, existing.id));
      await logEvent(ctx, publicationId, existing.id, "resubscribe", { source });
      await audit(ctx, publicationId, "subscriber.resubscribe", existing.id);
    }
    const fresh = await getSubscriber(ctx, publicationId, existing.id);
    if (fresh.status === "pending") await maybeSendConfirmation(ctx, pub, fresh);
    return { id: fresh.id, status: fresh.status, created: false };
  }

  if (suppressed) {
    // Don't create or email; report as pending so the address can't be probed through public forms.
    return { id: null, status: "pending" as SubscriberStatus, created: false };
  }

  const row: Subscriber = {
    id: newId("sub"),
    publicationId,
    email,
    status: pub.doubleOptIn ? "pending" : "active",
    source,
    tags,
    fields,
    confirmTokenHash: null,
    confirmSentAt: null,
    createdAt: now(),
    confirmedAt: pub.doubleOptIn ? null : now(),
    unsubscribedAt: null,
  };
  try {
    await ctx.db.insert(subscribers).values(row);
  } catch (err) {
    // Lost a race with a concurrent signup for the same address: treat as existing.
    if (String(err).includes("UNIQUE")) return addSubscriber(ctx, publicationId, input);
    throw err;
  }
  await logEvent(ctx, publicationId, row.id, "signup", { source });
  await audit(ctx, publicationId, "subscriber.create", row.id);
  if (row.status === "pending") await maybeSendConfirmation(ctx, pub, row);
  else await fireWebhook(pub, "subscriber.confirmed", { id: row.id, email: row.email, source });
  return { id: row.id, status: row.status, created: true };
}

async function maybeSendConfirmation(ctx: Ctx, pub: Publication, sub: Subscriber) {
  if (sub.confirmSentAt && now() - sub.confirmSentAt < CONFIRM_RESEND_MS) return;
  const token = randomString(40);
  await ctx.db
    .update(subscribers)
    .set({ confirmTokenHash: await sha256(token), confirmSentAt: now() })
    .where(eq(subscribers.id, sub.id));
  const url = await confirmUrl(ctx, token);
  const { html, text } = simpleEmail({
    title: `Confirm your subscription to ${pub.name}`,
    lines: [`Tap the button below to start getting ${pub.name}.`, "If you didn't ask for this, ignore this email and you won't hear from us again."],
    button: { label: "Confirm subscription", url },
    footer: pub.footerAddress,
  });
  await getSender(ctx.env, pub.sender).send({
    to: sub.email,
    from: pub.fromEmail,
    fromName: pub.fromName,
    replyTo: pub.replyTo ?? undefined,
    subject: `Confirm your subscription to ${pub.name}`,
    html,
    text,
    headers: { "X-Pigeonflare-Kind": "confirm" },
  });
  await logEvent(ctx, pub.id, sub.id, "confirm_sent");
}

/** Look up a pending subscriber by raw confirmation token without changing anything (for the GET page). */
export async function findByConfirmToken(ctx: Ctx, token: string) {
  if (!token || token.length > 100) return null;
  const sub = await ctx.db
    .select()
    .from(subscribers)
    .where(eq(subscribers.confirmTokenHash, await sha256(token)))
    .get();
  if (!sub || sub.status !== "pending") return null;
  if (sub.confirmSentAt && now() - sub.confirmSentAt > CONFIRM_TTL_MS) return null;
  return sub;
}

/** Single-use confirmation. Only reachable through POST, so link scanners can't confirm. */
export async function confirmSubscriber(ctx: Ctx, token: string) {
  const sub = await findByConfirmToken(ctx, token);
  if (!sub) return null;
  const res = await ctx.db
    .update(subscribers)
    .set({ status: "active", confirmedAt: now(), confirmTokenHash: null })
    .where(and(eq(subscribers.id, sub.id), eq(subscribers.status, "pending")))
    .run();
  if (!res.meta.changes) return null;
  const pub = await getPublication(ctx, sub.publicationId);
  await logEvent(ctx, sub.publicationId, sub.id, "confirm");
  await audit(ctx, sub.publicationId, "subscriber.confirm", sub.id);
  await fireWebhook(pub, "subscriber.confirmed", { id: sub.id, email: sub.email, source: sub.source });
  return { subscriber: { ...sub, status: "active" as const }, publication: pub };
}

/** Unsubscribe (not erase). Safe to call repeatedly. */
export async function unsubscribe(ctx: Ctx, subscriberId: string, data: { campaignId?: string | null; method: string }) {
  const sub = await ctx.db.select().from(subscribers).where(eq(subscribers.id, subscriberId)).get();
  if (!sub) return null;
  if (sub.status === "unsubscribed") return sub;
  const statusAfter = sub.status === "bounced" || sub.status === "complained" ? sub.status : "unsubscribed";
  await ctx.db
    .update(subscribers)
    .set({ status: statusAfter, unsubscribedAt: now(), confirmTokenHash: null })
    .where(eq(subscribers.id, sub.id));
  await logEvent(ctx, sub.publicationId, sub.id, "unsubscribe", { campaignId: data.campaignId ?? null, method: data.method });
  await audit(ctx, sub.publicationId, "subscriber.unsubscribe", sub.id);
  const pub = await getPublication(ctx, sub.publicationId);
  await queueCfSuppression(ctx, "add", sub.email, domainOf(pub.fromEmail), `unsubscribed (${data.method})`);
  await fireWebhook(pub, "subscriber.unsubscribed", { id: sub.id, email: sub.email, campaignId: data.campaignId ?? null });
  return { ...sub, status: statusAfter };
}

/** GDPR erase: delete the person, keep only a hashed suppression so a re-import can't add them back. */
export async function eraseSubscriber(ctx: Ctx, publicationId: string, id: string) {
  const sub = await getSubscriber(ctx, publicationId, id);
  const hashed = `sha256:${await sha256(sub.email)}`;
  await ctx.db.batch([
    ctx.db
      .insert(suppressions)
      .values({ publicationId, email: hashed, reason: "erased", at: now() })
      .onConflictDoNothing(),
    ctx.db.delete(suppressions).where(and(eq(suppressions.publicationId, publicationId), eq(suppressions.email, sub.email))),
    ctx.db.delete(events).where(eq(events.subscriberId, id)),
    ctx.db.delete(subscribers).where(eq(subscribers.id, id)),
  ]);
  await audit(ctx, publicationId, "subscriber.erase", id);
  const pub = await getPublication(ctx, publicationId);
  await queueCfSuppression(ctx, "remove", sub.email, domainOf(pub.fromEmail), "erased");
  return { id, erased: true };
}

export interface ListOptions {
  status?: string | null;
  /** Exact tag name. */
  tag?: string | null;
  q?: string | null;
  cursor?: string | null;
  limit?: number;
}

/** Newest first, cursor = id of the last row on the previous page (ids sort with creation time via createdAt+id). */
export async function listSubscribers(ctx: Ctx, publicationId: string, opts: ListOptions = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const conds = [eq(subscribers.publicationId, publicationId)];
  if (opts.status) {
    if (!(subscriberStatuses as readonly string[]).includes(opts.status)) throw badRequest("unknown status");
    conds.push(eq(subscribers.status, opts.status as SubscriberStatus));
  }
  if (opts.tag) conds.push(sql`EXISTS (SELECT 1 FROM json_each(${subscribers.tags}) WHERE json_each.value = ${opts.tag})`);
  if (opts.q) conds.push(like(subscribers.email, `%${opts.q.toLowerCase().replace(/[%_]/g, "")}%`));
  if (opts.cursor) {
    const [ts, id] = opts.cursor.split(".");
    if (ts && id) conds.push(sql`(${subscribers.createdAt} < ${Number(ts)} OR (${subscribers.createdAt} = ${Number(ts)} AND ${subscribers.id} < ${id}))`);
  }
  const rows = await ctx.db
    .select()
    .from(subscribers)
    .where(and(...conds))
    .orderBy(desc(subscribers.createdAt), desc(subscribers.id))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    data: page.map(subscriberView),
    nextCursor: rows.length > limit && last ? `${last.createdAt}.${last.id}` : null,
  };
}

/** Every tag in use on the publication's subscribers, A to Z. */
export async function listSubscriberTags(ctx: Ctx, publicationId: string): Promise<string[]> {
  const rows = await ctx.db.all<{ tag: string }>(
    sql`SELECT DISTINCT j.value AS tag FROM subscribers s, json_each(s.tags) j WHERE s.publication_id = ${publicationId} ORDER BY j.value COLLATE NOCASE, j.value`,
  );
  return rows.map((r) => r.tag);
}

// ---------- CSV ----------

export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  // Defuse spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Import a CSV with an `email` column (other columns: tags separated by `;`, and anything else becomes a field).
 * Rows land as active only when the importer confirms the list is opted in. Suppressed and existing addresses are skipped.
 */
export async function importSubscribersCsv(ctx: Ctx, publicationId: string, csv: string, opts: { optedIn: boolean; source?: string }) {
  if (!opts.optedIn) {
    throw badRequest("Confirm that everyone on this list opted in to receive this newsletter before importing.", "opt_in_required");
  }
  await getPublication(ctx, publicationId);
  const rows = parseCsv(csv);
  if (rows.length === 0) throw badRequest("the CSV is empty");
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  let emailCol = header.findIndex((h) => h === "email" || h === "email address" || h === "e-mail");
  let body = rows.slice(1);
  if (emailCol === -1) {
    if (normalizeEmail(rows[0]![0])) {
      emailCol = 0;
      body = rows;
    } else throw badRequest("the CSV needs an `email` column");
  }
  const tagCol = header.findIndex((h) => h === "tags");
  const result = { imported: 0, skippedExisting: 0, skippedSuppressed: 0, invalid: 0 };
  const t = now();
  for (const r of body.slice(0, 50_000)) {
    const email = normalizeEmail(r[emailCol]);
    if (!email) {
      result.invalid++;
      continue;
    }
    if (await isSuppressed(ctx, publicationId, email)) {
      result.skippedSuppressed++;
      continue;
    }
    const fields: Record<string, string> = {};
    header.forEach((h, i) => {
      if (i !== emailCol && i !== tagCol && h && r[i]?.trim()) fields[h.replace(/[^a-z0-9_]/g, "_").slice(0, 40)] = r[i]!.trim().slice(0, 500);
    });
    const tags = tagCol >= 0 && r[tagCol] ? cleanTags(r[tagCol]!.split(/[;|]/)) : [];
    const res = await ctx.db
      .insert(subscribers)
      .values({
        id: newId("sub"),
        publicationId,
        email,
        status: "active",
        source: opts.source ?? "import",
        tags,
        fields: cleanFields(fields),
        createdAt: t,
        confirmedAt: t,
      })
      .onConflictDoNothing()
      .run();
    if (res.meta.changes) result.imported++;
    else result.skippedExisting++;
  }
  await audit(ctx, publicationId, "subscriber.import", `opted_in=true imported=${result.imported} skipped=${result.skippedExisting + result.skippedSuppressed}`);
  return result;
}

export async function exportSubscribersCsv(ctx: Ctx, publicationId: string): Promise<string> {
  const lines = ["email,status,source,tags,created_at,confirmed_at,unsubscribed_at,fields"];
  let cursor: string | null = null;
  let guard = 0;
  do {
    const conds = [eq(subscribers.publicationId, publicationId)];
    if (cursor) conds.push(lt(subscribers.id, cursor));
    const page = await ctx.db.select().from(subscribers).where(and(...conds)).orderBy(desc(subscribers.id)).limit(1000).all();
    for (const s of page) {
      const iso = (t: number | null) => (t ? new Date(t).toISOString() : "");
      lines.push(
        [s.email, s.status, s.source, s.tags.join(";"), iso(s.createdAt), iso(s.confirmedAt), iso(s.unsubscribedAt), JSON.stringify(s.fields)]
          .map(csvCell)
          .join(","),
      );
    }
    cursor = page.length === 1000 ? page[page.length - 1]!.id : null;
  } while (cursor && ++guard < 1000);
  await audit(ctx, publicationId, "subscriber.export", null);
  return lines.join("\n") + "\n";
}
