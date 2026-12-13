import { Hono } from "hono";
import type { Env } from "../env";
import { authenticateApiKey, requireScope, type ApiKey, type Scope } from "../core/apikeys";
import { campaignView, cancelCampaign, createCampaign, getCampaign, listCampaigns, scheduleCampaign, sendTest, updateCampaign } from "../core/campaigns";
import { makeCtx, type Ctx } from "../core/context";
import { getPublication } from "../core/publications";
import { subscriberStats } from "../core/stats";
import { addSubscriber, listSubscribers } from "../core/subscribers";
import { AppError } from "../lib/util";

// MCP over Streamable HTTP (JSON responses, stateless). Same API keys and scopes as /v1.
// Connect from Claude Code:
//   claude mcp add --transport http pigeonflare https://<host>/mcp --header "Authorization: Bearer <key>"

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

interface Tool {
  name: string;
  description: string;
  scope: Scope;
  inputSchema: Record<string, unknown>;
  run: (ctx: Ctx, pubId: string, args: Record<string, any>) => Promise<unknown>;
}

const str = (description: string) => ({ type: "string", description });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const TOOLS: Tool[] = [
  {
    name: "add_subscriber",
    description:
      "Add a subscriber to this newsletter. With confirmed opt-in on (the default), Pigeonflare emails them a confirmation link and they stay `pending` until they click it. Idempotent per email.",
    scope: "subscribers:write",
    inputSchema: obj(
      {
        email: str("Email address"),
        source: str("Where they signed up, e.g. home, footer, tool:<slug>"),
        tags: { type: "array", items: { type: "string" } },
        fields: { type: "object", additionalProperties: { type: "string" } },
      },
      ["email"],
    ),
    run: (ctx, pub, a) => addSubscriber(ctx, pub, a),
  },
  {
    name: "list_subscribers",
    description: "List or search subscribers, newest first. Paginate with the returned nextCursor.",
    scope: "read",
    inputSchema: obj({
      status: { type: "string", enum: ["pending", "active", "unsubscribed", "bounced", "complained"] },
      q: str("Substring of the email address"),
      cursor: str("nextCursor from a previous call"),
      limit: { type: "integer", minimum: 1, maximum: 200 },
    }),
    run: (ctx, pub, a) => listSubscribers(ctx, pub, a),
  },
  {
    name: "subscriber_stats",
    description: "Subscriber counts by status and weekly growth (confirmed vs. lost) for the last 12 weeks.",
    scope: "read",
    inputSchema: obj({}),
    run: (ctx, pub) => subscriberStats(ctx, pub),
  },
  {
    name: "create_campaign",
    description:
      "Create a DRAFT campaign (newsletter issue) from Markdown (preferred) or HTML. Nothing is sent. Images: use absolute https URLs. Returns the campaign id and its public archive URL.",
    scope: "campaigns:write",
    inputSchema: obj(
      {
        subject: str("Email subject line"),
        preheader: str("Inbox preview text shown after the subject"),
        markdown: str("Issue body in Markdown"),
        html: str("Issue body as HTML (use instead of markdown)"),
        slug: str("URL slug for the public archive page; defaults to the subject"),
        segment: obj({ tags: { type: "array", items: { type: "string" }, description: "Only send to subscribers with any of these tags" } }),
      },
      ["subject"],
    ),
    run: async (ctx, pub, a) => campaignView(ctx, await createCampaign(ctx, pub, a), false),
  },
  {
    name: "update_campaign",
    description: "Edit a draft campaign. Only drafts can be edited.",
    scope: "campaigns:write",
    inputSchema: obj(
      { id: str("Campaign id"), subject: str("Subject"), preheader: str("Preheader"), markdown: str("Markdown body"), html: str("HTML body"), slug: str("Slug") },
      ["id"],
    ),
    run: async (ctx, pub, { id, ...rest }) => campaignView(ctx, await updateCampaign(ctx, pub, id, rest), false),
  },
  {
    name: "send_test",
    description: "Send ONE test copy of a campaign to a single address (subject prefixed with [Test]). Safe: does not reach subscribers.",
    scope: "campaigns:write",
    inputSchema: obj({ id: str("Campaign id"), to: str("Address to send the test to") }, ["id", "to"]),
    run: (ctx, pub, a) => sendTest(ctx, pub, a.id, a.to),
  },
  {
    name: "schedule_campaign",
    description:
      "Schedule a campaign for delivery to REAL SUBSCRIBERS. This emails real people and cannot be undone once sending starts. Send a test first. Requires confirm: true. Pass `at` (ISO 8601, e.g. 2026-12-15T01:00:00Z) or now: true. The owner can still cancel before `at`.",
    scope: "campaigns:write",
    inputSchema: obj(
      {
        id: str("Campaign id"),
        at: str("ISO 8601 send time"),
        now: { type: "boolean", description: "Send immediately instead of at a time" },
        confirm: { type: "boolean", description: "Must be true: you understand this emails real subscribers" },
      },
      ["id", "confirm"],
    ),
    run: async (ctx, pub, a) => {
      if (a.confirm !== true) throw new AppError(400, "confirmation_required", "schedule_campaign emails real subscribers; call again with confirm: true.");
      return campaignView(ctx, await scheduleCampaign(ctx, pub, a.id, { at: a.at, now: a.now }));
    },
  },
  {
    name: "cancel_campaign",
    description: "Cancel a scheduled or sending campaign. Emails already sent stay sent; the rest are never sent.",
    scope: "campaigns:write",
    inputSchema: obj({ id: str("Campaign id") }, ["id"]),
    run: async (ctx, pub, a) => campaignView(ctx, await cancelCampaign(ctx, pub, a.id)),
  },
  {
    name: "get_campaign",
    description: "Get a campaign's status and delivery counts (queued, sent, failed, bounced, complained). Omit id to list recent campaigns.",
    scope: "read",
    inputSchema: obj({ id: str("Campaign id; omit to list recent campaigns") }),
    run: async (ctx, pub, a) => {
      if (!a.id) return { data: await Promise.all((await listCampaigns(ctx, pub, { limit: 20 })).map((c) => campaignView(ctx, c, false))) };
      return campaignView(ctx, await getCampaign(ctx, pub, a.id));
    },
  },
];

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

const rpcError = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handle(ctx: Ctx, key: ApiKey, req: RpcRequest): Promise<object | null> {
  const id = req.id;
  const isNotification = id === undefined || id === null;
  switch (req.method) {
    case "initialize": {
      const asked = req.params?.protocolVersion;
      const pub = await getPublication(ctx, key.publicationId);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "pigeonflare", title: "Pigeonflare", version: "1.0.0" },
          instructions: `Newsletter "${pub.name}". Draft with create_campaign, check with send_test, then schedule_campaign (confirm: true) — scheduling reaches real subscribers.`,
        },
      };
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: TOOLS.filter((t) => key.scopes.includes(t.scope)).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: {
              readOnlyHint: t.scope === "read",
              destructiveHint: t.name === "schedule_campaign" || t.name === "cancel_campaign",
              openWorldHint: t.name === "schedule_campaign" || t.name === "send_test" || t.name === "add_subscriber",
            },
          })),
        },
      };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === req.params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${req.params?.name}`);
      try {
        requireScope(key, tool.scope);
        const out = await tool.run(ctx, key.publicationId, req.params?.arguments ?? {});
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false } };
      } catch (err) {
        const message = err instanceof AppError ? `${err.code}: ${err.message}` : "Internal error";
        if (!(err instanceof AppError)) console.error(err);
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: message }], isError: true } };
      }
    }
    default:
      return isNotification ? null : rpcError(id, -32601, `Method not found: ${req.method}`);
  }
}

export const mcp = new Hono<{ Bindings: Env }>();

mcp.post("/", async (c) => {
  const ctx = makeCtx(c.env, "mcp");
  let key: ApiKey;
  try {
    key = await authenticateApiKey(ctx, c.req.header("authorization"));
  } catch (err) {
    return c.json(rpcError(null, -32001, (err as Error).message), 401, { "WWW-Authenticate": 'Bearer realm="pigeonflare"' });
  }
  ctx.actor = `mcp:${key.name}`;
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json(rpcError(null, -32700, "Parse error"), 400);
  }
  const batch = Array.isArray(payload);
  const reqs = (batch ? payload : [payload]) as RpcRequest[];
  const out = (await Promise.all(reqs.map((r) => handle(ctx, key, r)))).filter((r): r is object => r !== null);
  if (out.length === 0) return c.body(null, 202);
  return c.json(batch ? out : out[0]);
});

mcp.get("/", (c) => c.text("This MCP server doesn't open a server-to-client stream. POST JSON-RPC to this URL.", 405, { Allow: "POST" }));
mcp.delete("/", (c) => c.body(null, 204));
