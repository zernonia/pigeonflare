import { Hono } from "hono";
import type { Env } from "./env";
import { makeCtx, rememberBaseUrl } from "./core/context";
import { handleEmailEvent, isEmailSendingEvent } from "./core/email-events";
import { handleQueueMessage, runScheduler, type QueueMessage } from "./core/sending";
import { admin } from "./routes/admin";
import { api, errorResponse } from "./routes/api";
import { mcp } from "./routes/mcp";
import { pub } from "./routes/public";
import { html, messagePage, UISPACE_CSS_PATH } from "./views/layout";
import { linkButton } from "./views/ui";
import { UISPACE_CSS } from "./views/uispace.gen";
import { FAVICON_ICO, MASCOT_HASH, MASCOT_PNG } from "./views/mascot.gen";

const bytes = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
import { ensureMigrated } from "./db/migrate";
import { ensureAppSecret } from "./lib/app-secret";

const app = new Hono<{ Bindings: Env }>();

// The mascot: hashed PNGs cached for a year, plus /favicon.ico for browsers that ask for it.
app.get("/assets/:file{mascot-[0-9]+\\.[a-f0-9]+\\.png}", (c) => {
  const [, size, hash] = c.req.param("file").match(/^mascot-(\d+)\.([a-f0-9]+)\.png$/)!;
  const png = MASCOT_PNG[Number(size)];
  if (!png) return c.notFound();
  return c.body(bytes(png), 200, {
    "content-type": "image/png",
    "cache-control": hash === MASCOT_HASH ? "public, max-age=31536000, immutable" : "public, max-age=300",
  });
});
app.get("/favicon.ico", (c) => c.body(bytes(FAVICON_ICO), 200, { "content-type": "image/x-icon", "cache-control": "public, max-age=86400" }));

// The uispace theme, before the DB middleware: it needs nothing but the bundle. The current hash
// is cached for a year; an old hash (a page cached across a deploy) still gets today's CSS.
app.get("/assets/:file{ui\\.[a-f0-9]+\\.css}", (c) =>
  c.body(UISPACE_CSS, 200, {
    "content-type": "text/css; charset=utf-8",
    "cache-control": c.req.path === UISPACE_CSS_PATH ? "public, max-age=31536000, immutable" : "public, max-age=300",
  }),
);

app.use("*", async (c, next) => {
  await ensureMigrated(c.env.DB);
  await ensureAppSecret(c.env);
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
      html`<p>A newsletter that runs on Cloudflare.</p><div class="pf-row">${linkButton("/admin", "Open the dashboard", { variant: "solid" })}</div>
<p class="pf-small pf-muted"><a href="https://github.com/zernonia/pigeonflare">Source (AGPL-3.0)</a></p>`,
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
    await ensureAppSecret(env);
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
    await ensureAppSecret(env);
    await runScheduler(makeCtx(env, "system"));
  },
} satisfies ExportedHandler<Env>;
