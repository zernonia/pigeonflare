import { asc, eq } from "drizzle-orm";
import { publications } from "../db/schema";
import { AppError, badRequest, conflict, newId, normalizeEmail, notFound, now, randomString, slugify } from "../lib/util";
import { audit, type Ctx } from "./context";

export type Publication = typeof publications.$inferSelect;

export interface PublicationInput {
  name?: string;
  slug?: string;
  description?: string;
  fromName?: string;
  fromEmail?: string;
  replyTo?: string | null;
  sender?: "cloudflare" | "ses";
  footerAddress?: string;
  doubleOptIn?: boolean;
  archiveEnabled?: boolean;
  allowedOrigins?: string[];
  websiteUrl?: string | null;
  webhookUrl?: string | null;
}

function clean(input: PublicationInput) {
  const out: Partial<Publication> = {};
  if (input.name !== undefined) {
    if (!input.name.trim()) throw badRequest("name is required");
    out.name = input.name.trim().slice(0, 120);
  }
  if (input.slug !== undefined) out.slug = slugify(input.slug);
  if (input.description !== undefined) out.description = input.description.slice(0, 500);
  if (input.fromName !== undefined) out.fromName = input.fromName.trim().slice(0, 120);
  if (input.fromEmail !== undefined) {
    const e = normalizeEmail(input.fromEmail);
    if (!e) throw badRequest("from_email is not a valid email address");
    out.fromEmail = e;
  }
  if (input.replyTo !== undefined) {
    if (input.replyTo === null || input.replyTo === "") out.replyTo = null;
    else {
      const e = normalizeEmail(input.replyTo);
      if (!e) throw badRequest("reply_to is not a valid email address");
      out.replyTo = e;
    }
  }
  if (input.sender !== undefined) {
    if (input.sender !== "cloudflare" && input.sender !== "ses") throw badRequest("sender must be cloudflare or ses");
    out.sender = input.sender;
  }
  if (input.footerAddress !== undefined) out.footerAddress = input.footerAddress.trim().slice(0, 300);
  if (input.doubleOptIn !== undefined) out.doubleOptIn = !!input.doubleOptIn;
  if (input.archiveEnabled !== undefined) out.archiveEnabled = !!input.archiveEnabled;
  if (input.allowedOrigins !== undefined) {
    out.allowedOrigins = input.allowedOrigins
      .map((o) => o.trim().replace(/\/+$/, ""))
      .filter((o) => /^https?:\/\/[^/]+$/.test(o));
  }
  if (input.websiteUrl !== undefined) out.websiteUrl = input.websiteUrl?.trim() || null;
  if (input.webhookUrl !== undefined) {
    const u = input.webhookUrl?.trim() || null;
    if (u && !/^https:\/\//.test(u)) throw badRequest("webhook_url must be https");
    out.webhookUrl = u;
  }
  return out;
}

export async function listPublications(ctx: Ctx): Promise<Publication[]> {
  return ctx.db.select().from(publications).orderBy(asc(publications.createdAt)).all();
}

export async function getPublication(ctx: Ctx, id: string): Promise<Publication> {
  const p = await ctx.db.select().from(publications).where(eq(publications.id, id)).get();
  if (!p) throw notFound("publication");
  return p;
}

export async function getPublicationBySlug(ctx: Ctx, slug: string): Promise<Publication> {
  const p = await ctx.db.select().from(publications).where(eq(publications.slug, slug)).get();
  if (!p) throw notFound("publication");
  return p;
}

export async function createPublication(ctx: Ctx, input: PublicationInput): Promise<Publication> {
  if (!input.name || !input.fromEmail) throw badRequest("name and from_email are required");
  const c = clean({ ...input, slug: input.slug || input.name });
  const existing = await ctx.db.select().from(publications).where(eq(publications.slug, c.slug!)).get();
  if (existing) throw conflict(`a publication with slug "${c.slug}" already exists`);
  const row: Publication = {
    id: newId("pub"),
    slug: c.slug!,
    name: c.name!,
    description: c.description ?? "",
    fromName: c.fromName || c.name!,
    fromEmail: c.fromEmail!,
    replyTo: c.replyTo ?? null,
    sender: c.sender ?? "cloudflare",
    footerAddress: c.footerAddress ?? "",
    doubleOptIn: c.doubleOptIn ?? true,
    archiveEnabled: c.archiveEnabled ?? true,
    allowedOrigins: c.allowedOrigins ?? [],
    websiteUrl: c.websiteUrl ?? null,
    webhookUrl: c.webhookUrl ?? null,
    webhookSecret: randomString(32),
    createdAt: now(),
  };
  await ctx.db.insert(publications).values(row);
  await audit(ctx, row.id, "publication.create", row.id);
  return row;
}

export async function updatePublication(ctx: Ctx, id: string, input: PublicationInput): Promise<Publication> {
  await getPublication(ctx, id);
  const c = clean(input);
  if (c.slug) {
    const other = await ctx.db.select().from(publications).where(eq(publications.slug, c.slug)).get();
    if (other && other.id !== id) throw conflict(`slug "${c.slug}" is taken`);
  }
  if (Object.keys(c).length === 0) throw new AppError(400, "invalid_request", "nothing to update");
  await ctx.db.update(publications).set(c).where(eq(publications.id, id));
  await audit(ctx, id, "publication.update", Object.keys(c).join(","));
  return getPublication(ctx, id);
}

/** Public view: never expose webhook secrets. */
export function publicationView(p: Publication) {
  const { webhookSecret: _s, ...rest } = p;
  return rest;
}
