# 🐦 Pigeonflare

An open-source newsletter app that runs entirely on Cloudflare: Workers, D1, Queues, R2 and Email Service. One Worker per install, near-zero cost, and built to be driven by AI agents through a REST API and an MCP server.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zernonia/pigeonflare)

| Dashboard | Campaign editor with live preview |
| --- | --- |
| ![Dashboard](docs/dashboard.png) | ![Campaign](docs/campaign.png) |

| The email, on a phone | The public archive, on a phone |
| --- | --- |
| <img src="docs/email-mobile.png" width="300"> | <img src="docs/archive-mobile.png" width="300"> |

## What you get

- **Signups**: REST API, an embeddable form (plain HTML plus a 600-byte script), a honeypot field and a per-IP rate limit.
- **Confirmed opt-in**: single-use links. Opening the link shows a button; only the POST confirms, so email scanners that open links don't subscribe people by accident.
- **One-click unsubscribe**: `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058, as Gmail and Yahoo require), plus a footer link.
- **Campaigns** from Markdown or HTML. Markdown renders to email-safe HTML with inline styles, and a plain-text part is generated.
- **Queue-based sending**: one email per subscriber (never BCC), throttled, with retries and backoff for rate and daily limits. Exactly-once is enforced in the database (see [Sending](#sending)).
- **Bounces and complaints** from Email Service events suppress addresses automatically. The campaign pauses itself if bounces pass 5% or complaints pass 0.1%.
- **Public archive** at `/p/<publication>` with per-issue pages, Open Graph tags, RSS and a sitemap.
- **Dashboard**: subscribers (search, CSV import/export, GDPR erase), campaigns, settings, API keys, activity log. Sign-in is by emailed code. There are no passwords.
- **Agent-first**: scoped API keys, `/v1` REST and an MCP server at `/mcp`. The API, MCP and dashboard call the same core functions, and every write lands in `audit_log`.
- **Multi-tenant from day one**: every table carries `publication_id`, so one install can run several newsletters.

Not in v1: paid subscriptions, a drag-and-drop editor, A/B tests, open/click tracking.

## Architecture

```mermaid
flowchart LR
  Readers -->|form / confirm / unsubscribe| W
  Site[Your site's server] -->|REST /v1| W
  Agent[Claude / any MCP client] -->|MCP /mcp| W
  Owner -->|/admin| W
  subgraph CF[Your Cloudflare account]
    W[pigeonflare Worker] --> D1[(D1)]
    W --> R2[(R2 images)]
    W -->|enqueue| Q[[Queue: pigeonflare-send]]
    Q -->|consumer| W
    W -->|send_email binding| ES[Email Service]
    ES -->|bounce / complaint events| EQ[[Queue: pigeonflare-email-events]]
    EQ -->|consumer| W
    Cron[Cron every minute] --> W
  end
  ES --> Inboxes
```

The sender is swappable behind one interface (`src/senders/index.ts`): `CloudflareSender` ships in v1, and the `SesSender` stub becomes a real Amazon SES client in v1.1.

## Zero to first send

You need a Cloudflare account on **Workers Paid** (Email Service sending requires it; 3,000 emails/month are included) and a domain on Cloudflare DNS.

### 1. Onboard a sending domain

Dashboard → **Compute → Email Service → Email Sending → Onboard Domain**. Use a subdomain such as `news.example.com` so newsletter reputation stays apart from your transactional mail. Cloudflare adds the SPF, DKIM and DMARC records for you.

### 2. Deploy

**Button:** click *Deploy to Cloudflare* above. It forks the repo, creates the D1 database, R2 bucket and Queues, asks for the secrets below, runs migrations and deploys.

**CLI:**

```sh
git clone https://github.com/zernonia/pigeonflare && cd pigeonflare
npm install
npx wrangler d1 create pigeonflare          # wrangler adds the binding to wrangler.jsonc if asked
npx wrangler r2 bucket create pigeonflare-images
npx wrangler queues create pigeonflare-send
npx wrangler queues create pigeonflare-email-events
npx wrangler secret put APP_SECRET          # openssl rand -hex 32
npx wrangler secret put ADMIN_EMAILS        # you@example.com
npx wrangler secret put SYSTEM_FROM_EMAIL   # hello@news.example.com
npm run deploy                              # applies migrations, then deploys
```

| Secret | What it's for |
| --- | --- |
| `APP_SECRET` | 32+ random characters. Signs unsubscribe links and admin sessions. Changing it invalidates old unsubscribe links. |
| `ADMIN_EMAILS` | Comma-separated addresses allowed to sign in. Removing an address ends its sessions. |
| `SYSTEM_FROM_EMAIL` | Sends sign-in codes. Must be on your onboarded domain. |

Optional vars in `wrangler.jsonc`: `PUBLIC_URL` (not set by default; add it to pin the origin used in email links, otherwise it's learned from the first request, e.g. your `workers.dev` URL), `SEND_BATCH_SIZE` (emails per queue message, default 10), `PAUSE_BOUNCE_RATE` (0.05), `PAUSE_COMPLAINT_RATE` (0.001).

### 3. Set up the newsletter

Open `https://pigeonflare.<you>.workers.dev/admin`, enter your admin address, type the code from your inbox, and fill in the setup form: name, from address (on the onboarded domain), **postal footer address** (required before anything can be sent) and the origins allowed to post your signup form.

### 4. Bounces and complaints (recommended)

Subscribe the events queue to your sending domain:

```sh
npx wrangler queues subscription create pigeonflare-email-events \
  --source email.sending --events message.bounced,message.complained \
  --zone-id <ZONE_ID> --domain news.example.com
```

Hard bounces and spam complaints then mark the subscriber, add a suppression row, log an event and feed the auto-pause rails. Soft bounces are only logged. (Cloudflare also suppresses these addresses on its own side; Pigeonflare keeps its own list so they're never selected again, even after a re-import.)

### 5. Collect subscribers

Paste the snippet from **Settings → Embeddable form** into your site:

```html
<form data-pigeonflare method="post" action="https://pigeonflare.<you>.workers.dev/public/<slug>/subscribe">
  <input type="email" name="email" required>
  <input type="hidden" name="source" value="footer">
  <div style="position:absolute;left:-10000px" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>
  <button type="submit">Subscribe</button>
  <p data-pf-message></p>
</form>
<script src="https://pigeonflare.<you>.workers.dev/embed.js" defer></script>
```

Or call the API from your server (keeps the key off the browser) — see below. Existing opted-in lists can be imported as CSV from **Subscribers**.

### 6. Send

**Campaigns → New campaign**, write Markdown, **Send test**, then **Schedule** or **Send now**. Or let an agent do it over MCP.

## REST API

Create a key in **API keys**. JSON in and out, `Authorization: Bearer <key>`. Errors look like `{ "error": { "code": "...", "message": "..." } }` with a matching HTTP status.

| Method | Path | Scope | Purpose |
| --- | --- | --- | --- |
| POST | `/v1/subscribers` | `subscribers:write` | `{ email, source?, tags?, fields? }` → `{ id, status }`. Sends the confirmation email. Idempotent per email. |
| GET | `/v1/subscribers?status=&q=&cursor=&limit=` | `read` | List and search, newest first; follow `nextCursor` |
| GET | `/v1/subscribers/:id` | `read` | One subscriber |
| DELETE | `/v1/subscribers/:id` | `subscribers:write` | Unsubscribe (not erase) |
| POST | `/v1/subscribers/:id/erase` | `subscribers:write` | GDPR erase; keeps only a hashed suppression |
| GET | `/v1/campaigns?status=` | `read` | List campaigns (for rendering the archive on your own site) |
| POST | `/v1/campaigns` | `campaigns:write` | Create a draft: `{ subject, preheader?, markdown \| html, slug?, segment?: { tags } }` |
| GET | `/v1/campaigns/:id` | `read` | Status and counts: queued, sent, failed, bounced, complained |
| PATCH | `/v1/campaigns/:id` | `campaigns:write` | Edit a draft |
| POST | `/v1/campaigns/:id/test` | `campaigns:write` | `{ to }`: send one copy |
| POST | `/v1/campaigns/:id/schedule` | `campaigns:write` | `{ at: "<ISO time>" }` or `{ now: true }` |
| POST | `/v1/campaigns/:id/cancel` | `campaigns:write` | Stop a scheduled, sending or paused campaign |
| GET | `/v1/stats` | `read` | Subscribers by status, growth by week |
| POST | `/v1/images` | `campaigns:write` | Raw image bytes with an `image/*` content type → `{ url }` served from R2 |
| POST | `/public/:publication/subscribe` | none | Browser form endpoint: honeypot, rate limit, CORS limited to allowed origins |

```sh
curl https://pigeonflare.<you>.workers.dev/v1/subscribers \
  -H "Authorization: Bearer $PIGEONFLARE_KEY" -H "content-type: application/json" \
  -d '{"email":"reader@example.com","source":"home"}'
```

**Outgoing webhooks** (optional, per publication): `subscriber.confirmed`, `subscriber.unsubscribed`, `campaign.sent`, POSTed as JSON with `X-Pigeonflare-Signature: t=<ms>,v1=<hex HMAC-SHA256 of "t.body">`. The secret is generated per publication (in the `publications.webhook_secret` column).

## MCP server

Streamable HTTP at `/mcp`, same keys and scopes as the API. Tools: `add_subscriber`, `list_subscribers`, `subscriber_stats`, `create_campaign`, `update_campaign`, `send_test`, `schedule_campaign`, `cancel_campaign`, `get_campaign`. A key only sees the tools its scopes allow.

```sh
claude mcp add --transport http pigeonflare https://pigeonflare.<you>.workers.dev/mcp \
  --header "Authorization: Bearer $PIGEONFLARE_KEY"
```

Tool descriptions say plainly that scheduling reaches real people, and `schedule_campaign` refuses to run without `confirm: true`. A sensible agent loop is: `create_campaign` → `send_test` to the owner → `schedule_campaign` for the next morning. The owner then has until the send time to read the test and cancel.

## Sending

Sending is slow on purpose. Email Service starts new accounts on a conservative quota that grows with good sending.

1. When a campaign starts (from **Send now** or the every-minute cron), it becomes `sending` and a fan-out message is queued.
2. Fan-out pages through active, non-suppressed subscribers in the segment, 500 at a time, writing one `sends` row each (`queued`, unique on campaign + subscriber), and enqueues messages of `SEND_BATCH_SIZE` send ids. The consumer runs with batch size 1 and concurrency 1.
3. For each row, the consumer first **claims** it (`queued → sending` in one conditional UPDATE), re-checks that the subscriber is still active and unsuppressed, then sends.
4. On success the row becomes `sent` with the provider message id. On a rate limit, daily limit or temporary error, nothing was sent, so the claim is released and the message is retried with backoff (up to the next UTC day for `E_DAILY_LIMIT_EXCEEDED`). Permanent errors become `failed`.
5. If a worker dies between the provider accepting a message and recording it, the row stays `sending`. After 15 minutes the cron marks it `failed` ("outcome unknown") rather than retrying, so **nobody gets two copies**. Redelivered queue messages are harmless for the same reason.
6. When fan-out is done and nothing is `queued` or `sending`, the campaign becomes `sent` and `campaign.sent` fires.

**Safety rails:** the campaign pauses itself when the bounce rate passes 5% or the complaint rate passes 0.1% (after at least 100 deliveries). **Resume** continues and judges the rails only on what happens next; **Cancel** stops it. Pending, unsubscribed, bounced, complained and suppressed addresses are never sent to, whatever the API asks. CSV imports land as `active` only after the importer confirms the list opted in, and that confirmation is written to the audit log.

**Every email carries** a signed one-click `List-Unsubscribe` header, a footer unsubscribe link, the postal address, a plain-text part, `List-Id`, `Precedence: bulk`, and `X-Pigeonflare-Send` (for tracing). `Message-ID` is set by Cloudflare: Email Service rejects custom values, so delivery events are matched by Cloudflare's message id instead.

## Development

```sh
cp .dev.vars.example .dev.vars   # fill in the three values
npm run dev                      # local D1, R2 and Queues; email is simulated and written to .wrangler/tmp/email
npm run typecheck
npm test                         # Vitest inside the Workers runtime (@cloudflare/vitest-plugin)
```

The cron doesn't fire on its own in `wrangler dev`. Trigger it with `curl "http://localhost:8787/cdn-cgi/handler/scheduled"` (run dev with `--test-scheduled`). Schema changes: edit `src/db/schema.ts`, run `npm run db:generate`, and commit the new file in `migrations/`.

```
src/
  core/        plain functions shared by API, MCP, dashboard and queue (subscribers, campaigns, sending, email-events, auth, …)
  routes/      thin adapters: api.ts (/v1), mcp.ts (/mcp), admin.ts (/admin), public.ts (forms, confirm, unsubscribe, archive)
  senders/     Sender interface, CloudflareSender, SesSender (v1.1)
  db/schema.ts Drizzle schema → migrations/
test/          subscribers, sending (200-address run, crash + resume, limits, bounces), API + MCP, pages + sign-in
```

## Roadmap

- v1.1: Amazon SES adapter (SigV4 via `aws4fetch`) and `/webhooks/ses` for SNS bounce notifications
- Welcome email and simple sequences
- Segments by field
- Imports from beehiiv, Substack, Kit and Mailchimp CSV formats
- Hosted version (waitlist first): sign-up, billing, per-tenant sending caps, abuse review
- Optional open and click tracking, off by default

## Licence

[AGPL-3.0](LICENSE). You can self-host and modify it freely; if you run a modified version as a service, you must publish your changes.
