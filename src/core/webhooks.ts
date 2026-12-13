import { hmacHex } from "../lib/util";
import type { Publication } from "./publications";

export type WebhookEvent = "subscriber.confirmed" | "subscriber.unsubscribed" | "campaign.sent";

/**
 * Outgoing webhook, signed like Stripe: `X-Pigeonflare-Signature: t=<unix ms>,v1=<hex hmac of "t.body">`.
 * Best effort with a short timeout; failures never break the write that triggered them.
 */
export async function fireWebhook(pub: Publication, type: WebhookEvent, data: Record<string, unknown>) {
  if (!pub.webhookUrl || !pub.webhookSecret) return;
  const body = JSON.stringify({ type, publication: pub.slug, at: new Date().toISOString(), data });
  const t = Date.now();
  const sig = await hmacHex(pub.webhookSecret, `${t}.${body}`);
  try {
    await fetch(pub.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pigeonflare-signature": `t=${t},v1=${sig}`, "user-agent": "Pigeonflare-Webhook/1" },
      body,
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.warn(`webhook ${type} to ${pub.webhookUrl} failed`, err);
  }
}
