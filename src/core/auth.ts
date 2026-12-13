import { eq, sql } from "drizzle-orm";
import { loginCodes } from "../db/schema";
import { getSender } from "../senders";
import { AppError, hmac, normalizeEmail, now, sha256, timingSafeEqual } from "../lib/util";
import { audit, type Ctx } from "./context";
import { listPublications } from "./publications";
import { simpleEmail } from "./render";
import { cachedSendingDomains } from "./cloudflare";

// Passwordless admin sign-in: a 6-digit code by email, then a signed session cookie.
// Admins are the addresses in the ADMIN_EMAILS secret (comma-separated).

const CODE_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 14 * 24 * 3600_000;
export const SESSION_COOKIE = "pf_session";

export function adminEmails(ctx: Ctx): string[] {
  return (ctx.env.ADMIN_EMAILS ?? "")
    .split(/[,\s]+/)
    .map((e) => normalizeEmail(e))
    .filter((e): e is string => !!e);
}

export async function requestLoginCode(ctx: Ctx, rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  // Same response either way, so the form doesn't reveal who is an admin.
  if (!email || !adminEmails(ctx).includes(email)) return;
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
  await ctx.db
    .insert(loginCodes)
    .values({ email, codeHash: await sha256(`${email}:${code}`), expiresAt: now() + CODE_TTL_MS, attempts: 0 })
    .onConflictDoUpdate({ target: loginCodes.email, set: { codeHash: await sha256(`${email}:${code}`), expiresAt: now() + CODE_TTL_MS, attempts: 0 } });

  const pubs = await listPublications(ctx);
  const cfDomain = (await cachedSendingDomains(ctx)).domains.find((d) => d.enabled)?.name;
  const from = ctx.env.SYSTEM_FROM_EMAIL || pubs[0]?.fromEmail || (cfDomain ? `login@${cfDomain}` : undefined);
  if (!from) {
    throw new AppError(500, "no_sender", "No sender for sign-in codes yet. Set SYSTEM_FROM_EMAIL to an address on a domain onboarded to Email Service.");
  }
  const { html, text } = simpleEmail({
    title: `Your Pigeonflare sign-in code: ${code}`,
    lines: [`Enter ${code} to sign in. It expires in 10 minutes.`, "If you didn't try to sign in, you can ignore this email."],
    footer: "Pigeonflare",
  });
  await getSender(ctx.env, "cloudflare").send({
    to: email,
    from,
    fromName: "Pigeonflare",
    subject: `Pigeonflare sign-in code: ${code}`,
    html,
    text,
    headers: { "X-Pigeonflare-Kind": "login" },
  });
}

export async function verifyLoginCode(ctx: Ctx, rawEmail: string, code: string): Promise<string | null> {
  const email = normalizeEmail(rawEmail);
  if (!email || !/^\d{6}$/.test(code.trim())) return null;
  const row = await ctx.db.select().from(loginCodes).where(eq(loginCodes.email, email)).get();
  if (!row || row.expiresAt < now() || row.attempts >= 5) return null;
  if (!timingSafeEqual(row.codeHash, await sha256(`${email}:${code.trim()}`))) {
    await ctx.db.update(loginCodes).set({ attempts: sql`${loginCodes.attempts} + 1` }).where(eq(loginCodes.email, email));
    return null;
  }
  await ctx.db.delete(loginCodes).where(eq(loginCodes.email, email));
  await audit({ ...ctx, actor: `user:${email}` }, null, "admin.sign_in", email);
  return email;
}

export async function makeSession(secret: string, email: string) {
  const exp = now() + SESSION_TTL_MS;
  const payload = `${email}|${exp}`;
  return `${btoa(payload)}.${await hmac(secret, `session:${payload}`)}`;
}

export async function readSession(ctx: Ctx, cookie: string | undefined): Promise<string | null> {
  if (!cookie) return null;
  const [b64, sig] = cookie.split(".");
  if (!b64 || !sig) return null;
  let payload: string;
  try {
    payload = atob(b64);
  } catch {
    return null;
  }
  if (!timingSafeEqual(await hmac(ctx.env.APP_SECRET, `session:${payload}`), sig)) return null;
  const [email, exp] = payload.split("|");
  if (!email || !exp || Number(exp) < now()) return null;
  // Removing an address from ADMIN_EMAILS ends its sessions.
  return adminEmails(ctx).includes(email) ? email : null;
}
