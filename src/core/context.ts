import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import type { Env } from "../env";
import { newId, now } from "../lib/util";

export type Db = DrizzleD1Database<typeof schema>;

/** Everything a core function needs. API, MCP, dashboard and queue handlers all build one. */
export interface Ctx {
  env: Env;
  db: Db;
  /** `api:<key name>` | `mcp:<key name>` | `user:<email>` | `system` | `public` */
  actor: string;
}

export function makeCtx(env: Env, actor: string): Ctx {
  return { env, db: drizzle(env.DB, { schema }), actor };
}

export async function audit(ctx: Ctx, publicationId: string | null, action: string, target?: string | null) {
  await ctx.db.insert(schema.auditLog).values({
    id: newId("aud"),
    publicationId,
    actor: ctx.actor,
    action,
    target: target ?? null,
    at: now(),
  });
}

export async function logEvent(
  ctx: Ctx,
  publicationId: string,
  subscriberId: string | null,
  type: string,
  data: Record<string, unknown> = {},
) {
  await ctx.db.insert(schema.events).values({ id: newId("evt"), publicationId, subscriberId, type, data, at: now() });
}

/** Public origin used in links inside emails. Env var wins; otherwise the origin learned from traffic. */
export async function getBaseUrl(ctx: Ctx): Promise<string> {
  if (ctx.env.PUBLIC_URL) return ctx.env.PUBLIC_URL.replace(/\/+$/, "");
  const row = await ctx.db.select().from(schema.settings).where(eq(schema.settings.key, "base_url")).get();
  return row?.value ?? "http://localhost:8787";
}

let learnedBaseUrl: string | null = null;
export async function rememberBaseUrl(env: Env, origin: string) {
  if (env.PUBLIC_URL || learnedBaseUrl === origin) return;
  if (origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1")) {
    // fine for local dev, but never overwrite a real origin with a local one
    const existing = await env.DB.prepare("SELECT value FROM settings WHERE key = 'base_url'").first<{ value: string }>();
    if (existing && !existing.value.startsWith("http://localhost")) return;
  }
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('base_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(origin)
    .run();
  learnedBaseUrl = origin;
}
