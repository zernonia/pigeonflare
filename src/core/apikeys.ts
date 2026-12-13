import { and, desc, eq, isNull } from "drizzle-orm";
import { apiKeys } from "../db/schema";
import { AppError, badRequest, newId, notFound, now, randomString, sha256 } from "../lib/util";
import { audit, type Ctx } from "./context";

export const SCOPES = ["subscribers:write", "campaigns:write", "read"] as const;
export type Scope = (typeof SCOPES)[number];

export type ApiKey = typeof apiKeys.$inferSelect;

/** Returns the plaintext key once. Only its sha256 is stored. */
export async function createApiKey(ctx: Ctx, publicationId: string, name: string, scopes: string[]) {
  const clean = [...new Set(scopes)].filter((s): s is Scope => (SCOPES as readonly string[]).includes(s));
  if (!name.trim()) throw badRequest("name is required");
  if (clean.length === 0) throw badRequest(`pick at least one scope: ${SCOPES.join(", ")}`);
  const secret = `pf_${randomString(40)}`;
  const row: ApiKey = {
    id: newId("key"),
    publicationId,
    name: name.trim().slice(0, 60).replace(/[^\w .-]/g, ""),
    prefix: secret.slice(0, 8),
    hash: await sha256(secret),
    scopes: clean,
    createdAt: now(),
    lastUsedAt: null,
    revokedAt: null,
  };
  await ctx.db.insert(apiKeys).values(row);
  await audit(ctx, publicationId, "api_key.create", `${row.id} (${row.name}: ${clean.join(" ")})`);
  return { key: secret, apiKey: row };
}

export async function listApiKeys(ctx: Ctx, publicationId: string) {
  return ctx.db.select().from(apiKeys).where(eq(apiKeys.publicationId, publicationId)).orderBy(desc(apiKeys.createdAt)).all();
}

export async function revokeApiKey(ctx: Ctx, publicationId: string, id: string) {
  const res = await ctx.db
    .update(apiKeys)
    .set({ revokedAt: now() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.publicationId, publicationId), isNull(apiKeys.revokedAt)))
    .run();
  if (!res.meta.changes) throw notFound("active API key");
  await audit(ctx, publicationId, "api_key.revoke", id);
}

export async function authenticateApiKey(ctx: Ctx, header: string | null | undefined): Promise<ApiKey> {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  if (!m) throw new AppError(401, "unauthorized", "Send an API key as `Authorization: Bearer <key>`.");
  const key = await ctx.db.select().from(apiKeys).where(eq(apiKeys.hash, await sha256(m[1]!))).get();
  if (!key || key.revokedAt) throw new AppError(401, "unauthorized", "API key is invalid or revoked.");
  // Touch at most once a minute to keep writes low.
  if (!key.lastUsedAt || now() - key.lastUsedAt > 60_000) {
    await ctx.db.update(apiKeys).set({ lastUsedAt: now() }).where(eq(apiKeys.id, key.id));
  }
  return key;
}

export function requireScope(key: ApiKey, scope: Scope) {
  if (!key.scopes.includes(scope)) throw new AppError(403, "forbidden", `This API key lacks the \`${scope}\` scope.`);
}
