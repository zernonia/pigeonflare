import { and, eq } from "drizzle-orm";
import { publications, sends, subscribers, suppressions } from "../db/schema";
import { now } from "../lib/util";
import { audit, logEvent, type Ctx } from "./context";
import { checkSafetyRails } from "./sending";

// Cloudflare Email Service publishes delivery events to a Queue (event subscriptions, source `email.sending`).
// We act on two of them:
//   cf.email.sending.message.bounced   with payload.bounce.type === "hard"  -> subscriber `bounced` + suppression
//   cf.email.sending.message.complained                                      -> subscriber `complained` + suppression
// Soft bounces (retries exhausted) are logged only. Everything else is ignored.

export interface EmailSendingEvent {
  type: string;
  source?: { type?: string; domain?: string };
  payload?: {
    messageId?: string;
    recipient?: string;
    sender?: string;
    bounce?: { type?: string; classification?: string; reason?: string };
    complaint?: { type?: string };
    delivery?: { status?: string; smtpStatusCode?: string | number; smtpResponse?: string };
  };
}

export function isEmailSendingEvent(body: unknown): body is EmailSendingEvent {
  return !!body && typeof body === "object" && typeof (body as { type?: unknown }).type === "string" &&
    (body as { type: string }).type.startsWith("cf.email.sending.");
}

export async function handleEmailEvent(ctx: Ctx, ev: EmailSendingEvent): Promise<"suppressed" | "logged" | "ignored"> {
  const kind = ev.type.replace("cf.email.sending.", "");
  if (kind !== "message.bounced" && kind !== "message.complained") return "ignored";
  const recipient = ev.payload?.recipient?.toLowerCase();
  const messageId = ev.payload?.messageId;
  if (!recipient) return "ignored";

  // Match the exact send by provider message id; fall back to sender address -> publication.
  let send = messageId ? await ctx.db.select().from(sends).where(eq(sends.providerMessageId, messageId)).get() : undefined;
  let sub = send ? await ctx.db.select().from(subscribers).where(eq(subscribers.id, send.subscriberId)).get() : undefined;
  if (!sub) {
    const sender = ev.payload?.sender?.toLowerCase();
    const pubs = sender
      ? await ctx.db.select().from(publications).where(eq(publications.fromEmail, sender)).all()
      : await ctx.db.select().from(publications).all();
    for (const p of pubs) {
      sub = await ctx.db
        .select()
        .from(subscribers)
        .where(and(eq(subscribers.publicationId, p.id), eq(subscribers.email, recipient)))
        .get();
      if (sub) break;
    }
  }
  if (!sub) return "ignored";

  const sys = { ...ctx, actor: "system" };
  const hard = kind === "message.complained" || ev.payload?.bounce?.type === "hard";
  const data = {
    messageId: messageId ?? null,
    campaignId: send?.campaignId ?? null,
    bounce: ev.payload?.bounce ?? null,
    smtp: ev.payload?.delivery?.smtpStatusCode ?? null,
  };

  if (!hard) {
    await logEvent(sys, sub.publicationId, sub.id, "soft_bounce", data);
    return "logged";
  }

  const status = kind === "message.complained" ? "complained" : "bounced";
  await ctx.db.batch([
    ctx.db.update(subscribers).set({ status }).where(eq(subscribers.id, sub.id)),
    ctx.db
      .insert(suppressions)
      .values({ publicationId: sub.publicationId, email: sub.email, reason: status, at: now() })
      .onConflictDoNothing(),
    ...(send ? [ctx.db.update(sends).set({ status }).where(eq(sends.id, send.id))] : []),
  ]);
  await logEvent(sys, sub.publicationId, sub.id, status === "bounced" ? "bounce" : "complaint", data);
  await audit(sys, sub.publicationId, `subscriber.${status}`, sub.id);
  if (send) await checkSafetyRails(ctx, send.campaignId);
  return "suppressed";
}
