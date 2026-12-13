import { Hono, type Context } from "hono";
import type { Env } from "../env";
import { authenticateApiKey, requireScope, type ApiKey, type Scope } from "../core/apikeys";
import {
  campaignView,
  cancelCampaign,
  createCampaign,
  getCampaign,
  listCampaigns,
  scheduleCampaign,
  sendTest,
  updateCampaign,
} from "../core/campaigns";
import { makeCtx, type Ctx } from "../core/context";
import { getPublication, publicationView } from "../core/publications";
import { subscriberStats } from "../core/stats";
import { addSubscriber, eraseSubscriber, getSubscriber, listSubscribers, subscriberView, unsubscribe } from "../core/subscribers";
import { AppError, badRequest, newId } from "../lib/util";

type Vars = { ctx: Ctx; key: ApiKey };
export type ApiEnv = { Bindings: Env; Variables: Vars };

export function errorResponse(err: unknown) {
  if (err instanceof AppError) {
    return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status });
  }
  console.error(err);
  return Response.json({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 });
}

async function body(c: Context): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error();
    return b as Record<string, unknown>;
  } catch {
    throw badRequest("body must be a JSON object");
  }
}

const scope = (s: Scope) => async (c: Context<ApiEnv>, next: () => Promise<void>) => {
  requireScope(c.get("key"), s);
  await next();
};

export const api = new Hono<ApiEnv>();

api.onError((err) => errorResponse(err));
api.notFound(() => errorResponse(new AppError(404, "not_found", "No such endpoint. See /v1 docs in the README.")));

api.use("*", async (c, next) => {
  const ctx = makeCtx(c.env, "api");
  const key = await authenticateApiKey(ctx, c.req.header("authorization"));
  ctx.actor = `api:${key.name}`;
  c.set("ctx", ctx);
  c.set("key", key);
  await next();
});

const pubId = (c: Context<ApiEnv>) => c.get("key").publicationId;

api.get("/", async (c) => {
  const pub = await getPublication(c.get("ctx"), pubId(c));
  return c.json({ publication: publicationView(pub), scopes: c.get("key").scopes });
});

// Subscribers
api.post("/subscribers", scope("subscribers:write"), async (c) => {
  const r = await addSubscriber(c.get("ctx"), pubId(c), await body(c));
  return c.json({ id: r.id, status: r.status }, r.created ? 201 : 200);
});

api.get("/subscribers", scope("read"), async (c) => {
  const r = await listSubscribers(c.get("ctx"), pubId(c), {
    status: c.req.query("status"),
    q: c.req.query("q"),
    cursor: c.req.query("cursor"),
    limit: Number(c.req.query("limit")) || undefined,
  });
  return c.json(r);
});

api.get("/subscribers/:id", scope("read"), async (c) => {
  return c.json(subscriberView(await getSubscriber(c.get("ctx"), pubId(c), c.req.param("id")!)));
});

api.delete("/subscribers/:id", scope("subscribers:write"), async (c) => {
  const sub = await getSubscriber(c.get("ctx"), pubId(c), c.req.param("id")!);
  const r = await unsubscribe(c.get("ctx"), sub.id, { method: "api" });
  return c.json({ id: sub.id, status: r?.status ?? "unsubscribed" });
});

api.post("/subscribers/:id/erase", scope("subscribers:write"), async (c) => {
  return c.json(await eraseSubscriber(c.get("ctx"), pubId(c), c.req.param("id")!));
});

// Campaigns
api.get("/campaigns", scope("read"), async (c) => {
  const ctx = c.get("ctx");
  const rows = await listCampaigns(ctx, pubId(c), { status: c.req.query("status"), limit: Number(c.req.query("limit")) || undefined });
  return c.json({ data: await Promise.all(rows.map((r) => campaignView(ctx, r, false))) });
});

api.post("/campaigns", scope("campaigns:write"), async (c) => {
  const ctx = c.get("ctx");
  return c.json(await campaignView(ctx, await createCampaign(ctx, pubId(c), await body(c))), 201);
});

api.get("/campaigns/:id", scope("read"), async (c) => {
  const ctx = c.get("ctx");
  return c.json(await campaignView(ctx, await getCampaign(ctx, pubId(c), c.req.param("id")!)));
});

api.patch("/campaigns/:id", scope("campaigns:write"), async (c) => {
  const ctx = c.get("ctx");
  return c.json(await campaignView(ctx, await updateCampaign(ctx, pubId(c), c.req.param("id")!, await body(c))));
});

api.post("/campaigns/:id/test", scope("campaigns:write"), async (c) => {
  const b = await body(c);
  return c.json(await sendTest(c.get("ctx"), pubId(c), c.req.param("id")!, b.to ?? b.email));
});

api.post("/campaigns/:id/schedule", scope("campaigns:write"), async (c) => {
  const ctx = c.get("ctx");
  const b = await body(c);
  return c.json(await campaignView(ctx, await scheduleCampaign(ctx, pubId(c), c.req.param("id")!, b)));
});

api.post("/campaigns/:id/cancel", scope("campaigns:write"), async (c) => {
  const ctx = c.get("ctx");
  return c.json(await campaignView(ctx, await cancelCampaign(ctx, pubId(c), c.req.param("id")!)));
});

// Stats
api.get("/stats", scope("read"), async (c) => c.json(await subscriberStats(c.get("ctx"), pubId(c))));

// Images (R2) for campaigns: raw body upload, returns a public URL.
api.post("/images", scope("campaigns:write"), async (c) => {
  const type = c.req.header("content-type") ?? "";
  if (!/^image\/(png|jpe?g|gif|webp|svg\+xml)$/.test(type)) throw badRequest("send the image bytes with an image/* content-type");
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > 5 * 1024 * 1024) throw badRequest("images must be 5 MB or smaller");
  const ext = type.split("/")[1]!.replace("jpeg", "jpg").replace("svg+xml", "svg");
  const key = `${pubId(c)}/${newId("img")}.${ext}`;
  await c.env.IMAGES.put(key, buf, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  return c.json({ key, url: `${new URL(c.req.url).origin}/img/${key}` }, 201);
});
