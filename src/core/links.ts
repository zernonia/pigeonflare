import { hmac, timingSafeEqual } from "../lib/util";
import { getBaseUrl, type Ctx } from "./context";

// Signed, stateless links. The signature binds the subscriber id, so links can't be forged or reused for others.

export async function unsubscribeToken(secret: string, subscriberId: string) {
  return hmac(secret, `unsub:${subscriberId}`);
}

export async function verifyUnsubscribeToken(secret: string, subscriberId: string, token: string) {
  return timingSafeEqual(await unsubscribeToken(secret, subscriberId), token);
}

export async function unsubscribeUrl(ctx: Ctx, subscriberId: string, campaignId?: string) {
  const base = await getBaseUrl(ctx);
  const token = await unsubscribeToken(ctx.env.APP_SECRET, subscriberId);
  return `${base}/u/${subscriberId}/${token}${campaignId ? `?c=${encodeURIComponent(campaignId)}` : ""}`;
}

export async function confirmUrl(ctx: Ctx, token: string) {
  return `${await getBaseUrl(ctx)}/c/${token}`;
}

export async function archiveUrl(ctx: Ctx, pubSlug: string, campaignSlug: string) {
  return `${await getBaseUrl(ctx)}/p/${pubSlug}/${campaignSlug}`;
}
