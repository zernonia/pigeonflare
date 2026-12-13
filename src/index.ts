import { Hono } from "hono";
import type { Env } from "./env";
import { makeCtx, rememberBaseUrl } from "./core/context";
import { handleEmailEvent, isEmailSendingEvent } from "./core/email-events";
import { handleQueueMessage, runScheduler, type QueueMessage } from "./core/sending";
import { admin } from "./routes/admin";
import { api, errorResponse } from "./routes/api";
import { mcp } from "./routes/mcp";
import { pub } from "./routes/public";
import { html, messagePage } from "./views/layout";
import { ensureMigrated } from "./db/migrate";

const app = new Hono<{ Bindings: Env }>();

app.use("*", async (c, next) => {
  if (!c.env.APP_SECRET || c.env.APP_SECRET.length < 16) {
    return c.text("Pigeonflare isn't configured: set the APP_SECRET secret (32+ random characters).", 500);
  }
  await ensureMigrated(c.env.DB);
  const origin = new URL(c.req.url).origin;
  c.executionCtx.waitUntil(rememberBaseUrl(c.env, origin).catch(() => {}));
  await next();
});

app.route("/v1", api);
app.route("/mcp", mcp);
app.route("/admin", admin);
app.route("/", pub);

app.get("/", (c) =>
  c.html(
    messagePage(
      "Pigeonflare",
      html`<p>A newsletter that runs on Cloudflare.</p><p><a class="btn" href="/admin">Open the dashboard</a></p>
<p class="small muted"><a href="https://github.com/zernonia/pigeonflare">Source (AGPL-3.0)</a></p>`,
      { noindex: false },
    ),
  ),
);

app.get("/health", (c) => c.json({ ok: true }));

app.onError((err) => errorResponse(err));

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch<unknown>, env: Env) {
    await ensureMigrated(env.DB);
    const ctx = makeCtx(env, "system");
    for (const msg of batch.messages) {
      try {
        if (isEmailSendingEvent(msg.body)) {
          await handleEmailEvent(ctx, msg.body);
          msg.ack();
          continue;
        }
        const delay = await handleQueueMessage(ctx, msg.body as QueueMessage, msg.attempts);
        if (delay) msg.retry({ delaySeconds: delay });
        else msg.ack();
      } catch (err) {
        console.error("queue message failed", err);
        msg.retry({ delaySeconds: Math.min(30 * msg.attempts, 600) });
      }
    }
  },

  async scheduled(_controller: ScheduledController, env: Env) {
    await ensureMigrated(env.DB);
    await runScheduler(makeCtx(env, "system"));
  },
} satisfies ExportedHandler<Env>;
