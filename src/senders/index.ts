import type { Env } from "../env";

export interface OutgoingEmail {
  to: string;
  from: string;
  fromName?: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

/** Keep providers swappable: everything above this line knows nothing about Cloudflare or SES. */
export interface Sender {
  send(msg: OutgoingEmail): Promise<{ id: string }>;
}

/** Normalised provider failure, so the queue consumer can decide: retry later, or give up. */
export class SendError extends Error {
  constructor(
    public code: string,
    message: string,
    public kind: "rate_limited" | "daily_limit" | "temporary" | "permanent",
  ) {
    super(message);
  }
}

const RETRYABLE: Record<string, SendError["kind"]> = {
  E_RATE_LIMIT_EXCEEDED: "rate_limited",
  E_DAILY_LIMIT_EXCEEDED: "daily_limit",
  E_INTERNAL_SERVER_ERROR: "temporary",
  E_EMAIL_SENDING_NOT_READY: "temporary",
};

/** Cloudflare Email Service via the `send_email` binding. */
export class CloudflareSender implements Sender {
  constructor(private binding: SendEmail) {}

  async send(msg: OutgoingEmail): Promise<{ id: string }> {
    try {
      const res = await this.binding.send({
        to: msg.to,
        from: msg.fromName ? { email: msg.from, name: msg.fromName } : msg.from,
        replyTo: msg.replyTo,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        headers: msg.headers,
      });
      return { id: res.messageId };
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const code = e.code ?? (err instanceof TypeError ? "E_VALIDATION_ERROR" : "E_UNKNOWN");
      throw new SendError(code, e.message ?? String(err), RETRYABLE[code] ?? "permanent");
    }
  }
}

/**
 * Amazon SES v2 adapter. The interface ships in v1 so publications can be switched later;
 * the SigV4 client lands in v1.1 (see README roadmap).
 */
export class SesSender implements Sender {
  constructor(private env: Env) {}
  async send(_msg: OutgoingEmail): Promise<{ id: string }> {
    throw new SendError("E_NOT_IMPLEMENTED", "The SES sender ships in v1.1. Set the publication sender to 'cloudflare'.", "permanent");
  }
}

export function getSender(env: Env, provider: "cloudflare" | "ses"): Sender {
  return provider === "ses" ? new SesSender(env) : new CloudflareSender(env.EMAIL);
}
