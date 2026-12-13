import type { Env } from "../env";

// APP_SECRET signs unsubscribe links and admin sessions, and derives the key that encrypts
// Cloudflare tokens. Set it as a secret if you like; otherwise Pigeonflare generates one on first
// start and keeps it in D1 (whoever can read D1 can already read everything it protects).

let cached: string | null = null;

export async function ensureAppSecret(env: Env): Promise<void> {
  if (env.APP_SECRET && env.APP_SECRET.length >= 16) return;
  if (!cached) {
    const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('app_secret', ?)").bind(JSON.stringify(fresh)).run();
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'app_secret'").first<{ value: string }>();
    cached = JSON.parse(row!.value) as string;
  }
  env.APP_SECRET = cached;
}

export function _resetAppSecretCache() {
  cached = null;
}
