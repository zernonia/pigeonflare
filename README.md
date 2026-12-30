<p align="center"><img src="docs/hero.png" alt="Pigeonflare: the open-source newsletter that runs entirely in your Cloudflare account" width="100%"></p>

# Pigeonflare

An open-source newsletter app that runs entirely on Cloudflare: Workers, D1, Queues, R2 and Email Service. One Worker per install, near-zero cost, and built to be driven by AI agents through a REST API and an MCP server.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zernonia/pigeonflare)

<p align="center"><img src="docs/screens.png" alt="The dashboard in light mode and a sent campaign with its email preview in dark mode" width="100%"></p>

<p align="center"><img src="docs/how.png" alt="How it works: collect signups, write in Markdown, send through a queue, and keep the list clean with bounce events and suppression sync" width="100%"></p>

<p align="center"><img src="docs/phones.png" alt="On a phone: the email, the public archive and an issue page" width="100%"></p>

## What you get

- **Signups**: REST API, an embeddable form (plain HTML plus a 600-byte script), a honeypot field and a per-IP rate limit.
- **Confirmed opt-in**: single-use links. Opening the link shows a button; only the POST confirms, so email scanners that open links don't subscribe people by accident.
- **One-click unsubscribe**: `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058, as Gmail and Yahoo require), plus a footer link.
- **Campaigns** from Markdown or HTML. Markdown renders to email-safe HTML with inline styles, and a plain-text part is generated.
- **Queue-based sending**: one email per subscriber (never BCC), throttled, with retries and backoff for rate and daily limits. Each send is claimed in the database before it goes out, so nobody gets two copies (see [Sending](#sending)).
- **Bounces and complaints** from Email Service events suppress addresses automatically. The campaign pauses itself if bounces pass 5% or complaints pass 0.1%.
- **Public archive** at `/p/<publication>` with per-issue pages, Open Graph tags, RSS and a sitemap. Turn it off per newsletter in Settings: the list redirects to your website, and issue pages stay reachable only by link. Single campaigns can be hidden from it too.
- **Dashboard**: subscribers (search, CSV import/export, GDPR erase), campaigns, settings, API keys, activity log. Sign-in is by emailed code. There are no passwords.
- **Agent-first**: scoped API keys, `/v1` REST and an MCP server at `/mcp`. The API, MCP and dashboard call the same core functions, and every write lands in `audit_log`.
- **Talks to Cloudflare for you**: connect your account (OAuth or an API token) and the dashboard lists your onboarded sending domains, connects bounce and complaint events in one click, syncs suppressions both ways, and can put the dashboard behind Cloudflare Access.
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
npx wrangler secret put ADMIN_EMAILS        # you@example.com
npx wrangler secret put SYSTEM_FROM_EMAIL   # hello@news.example.com
npm run deploy                              # the Worker applies its own D1 migrations on first request
```

| Secret | What it's for |
| --- | --- |
| `APP_SECRET` | Optional. Signs unsubscribe links and admin sessions and encrypts stored Cloudflare tokens. If unset, Pigeonflare generates one on first start and keeps it in D1. Changing it invalidates old unsubscribe links. |
| `ADMIN_EMAILS` | Comma-separated addresses allowed to sign in. Removing an address ends its sessions. |
| `SYSTEM_FROM_EMAIL` | Sends sign-in codes. Must be on your onboarded domain. |

Optional Cloudflare vars: `CF_OAUTH_CLIENT_ID`, `CF_OAUTH_SCOPES`, `CF_OAUTH_REDIRECT_URI`, `CF_OAUTH_CLIENT_SECRET` (secret, only for confidential clients), `OAUTH_RELAY=1` (relay host only), `EVENTS_QUEUE_NAME`. Other optional vars in `wrangler.jsonc`: `PUBLIC_URL` (not set by default; add it to pin the origin used in email links, otherwise it's learned from the first request, e.g. your `workers.dev` URL), `SEND_BATCH_SIZE` (emails per queue message, default 10), `PAUSE_BOUNCE_RATE` (0.05), `PAUSE_COMPLAINT_RATE` (0.001).

### 3. Set up the newsletter

Open `https://pigeonflare.<you>.workers.dev/admin`, enter your admin address, type the code from your inbox, and fill in the setup form: name, from address (on the onboarded domain), **postal footer address** (required before anything can be sent) and the origins allowed to post your signup form.

### 4. Connect Cloudflare (recommended)

Open **Cloudflare** in the dashboard and connect, either with **Connect with Cloudflare** (OAuth, see below) or by pasting an API token with these permissions:

| Scope | Permission | Used for |
| --- | --- | --- |
| Account | Account Settings: Read | finding your account |
| Account | Email Sending: Edit | suppression sync |
| Account | Queues: Edit | bounce/complaint event subscriptions |
| Zone (all zones) | Zone: Read, Email Sending: Read | listing onboarded sending domains |
| Account | Access: Apps and Policies: Edit, Access: Organizations…: Read | only for Access sign-in |

For an OAuth client, these are the scope ids: `account-settings.read email-sending.write queues.write zone.read access.write access-acct.read offline_access`. Careful: the dashboard shows two scopes named "Access: Apps and Policies Write"; Pigeonflare needs the account one, `access.write`, not `zone-access.write`.

The token (or OAuth tokens) is stored in D1, encrypted with a key derived from `APP_SECRET`. Once connected:

- **Sending domains**: Settings offers your onboarded Email Service domains instead of a free-text from-address, and warns when a newsletter sends from a domain that isn't onboarded. Sign-in codes fall back to `login@<your domain>`, so `SYSTEM_FROM_EMAIL` is only needed for the very first sign-in.
- **Bounce and complaint events**: one click per domain creates the `email.sending` event subscription to `pigeonflare-email-events`. Hard bounces and complaints then mark the subscriber, add a suppression and feed the auto-pause rails.
- **Suppression sync**: unsubscribes are added to Cloudflare's suppression list (scoped to the sending domain, noted `pigeonflare: …`); re-subscribing lifts only those entries. Every hour, Cloudflare's own complaint, hard-bounce and manual suppressions are pulled in.
- **Cloudflare Access**: on a custom domain, one click creates an Access application for `/admin` with a policy allowing `ADMIN_EMAILS`. Pigeonflare verifies the `Cf-Access-Jwt-Assertion` signature, audience, issuer and expiry on every request. Emailed codes keep working as a fallback.

#### OAuth

Cloudflare supports third-party OAuth clients (Authorization Code with PKCE). Two ways to use it:

- **Your own client (private):** in the Cloudflare dashboard, **Manage account → OAuth clients → Create**, token auth method `none` (PKCE), redirect URI `https://<your pigeonflare>/admin/cloudflare/callback`, and the scopes matching the table above (`GET https://api.cloudflare.com/client/v4/oauth/scopes` lists the exact names). Then set `CF_OAUTH_CLIENT_ID` and `CF_OAUTH_SCOPES` (space-separated) as vars.
- **One public client for every install (relay):** the project owner registers a public client whose redirect URI is `https://<relay host>/oauth/relay`, and runs a Pigeonflare there with `OAUTH_RELAY=1`. Installs set `CF_OAUTH_CLIENT_ID`, `CF_OAUTH_SCOPES` and `CF_OAUTH_REDIRECT_URI=https://<relay host>/oauth/relay`. The relay only shows "Continue to <your host>" and forwards the code to that install's `/admin/cloudflare/callback`; the code is useless without the install's PKCE verifier, and the relay stores nothing.

Prefer the command line? Subscribe the events queue to your sending domain yourself:

```sh
npx wrangler queues subscription create pigeonflare-email-events \
  --source email.sending --events message.bounced,message.complained \
  --zone-id <ZONE_ID> --domain news.example.com
```

Hard bounces and spam complaints then mark the subscriber, add a suppression row, log an event and feed the auto-pause rails. Soft bounces are only logged. (Cloudflare also suppresses these addresses on its own side; Pigeonflare keeps its own list so they're never selected again, even after a re-import.)

<p align="center"><img src="docs/cloudflare.png" alt="The Cloudflare page: sending domains, bounce and complaint events, suppression sync and dashboard sign-in" width="100%"></p>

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
| GET | `/v1/campaigns?status=` | `read` | List campaigns (for rendering the archive on your own site; skip those with `hidden: true`) |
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

<p align="center"><img src="docs/agents.png" alt="Connect Claude Code with one command; an agent drafts the issue and sends you a test, and scheduling needs confirm: true" width="100%"></p>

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
npm run dev                      # builds the dashboard, then local D1, R2 and Queues; email is simulated
npm run dev:app                  # optional: Vite with hot reload on :5173, proxying /admin/api to :8787
npm run typecheck
npm test                         # Vitest inside the Workers runtime (@cloudflare/vitest-plugin)
# Optional: CF_API_BASE=http://127.0.0.1:<port> in .dev.vars points the Cloudflare client at a local mock API
```

The cron doesn't fire on its own in `wrangler dev`. Trigger it with `curl "http://localhost:8787/cdn-cgi/handler/scheduled"` (run dev with `--test-scheduled`). Schema changes: edit `src/db/schema.ts`, run `npm run db:generate` (writes `migrations/` and embeds them in `src/db/migrations.gen.ts`), and commit both. Deployed Workers apply pending migrations on their own; `wrangler d1 migrations apply` still works and shares the same `d1_migrations` table.

**Mascot.** The envelope pigeon was drawn with the [ip-as-logo](https://github.com/s1dashu/ip-as-logo-skill) skill on GPT Image 2. The source art and its sizes are in `assets/mascot/`; `npm run mascot` embeds the favicon, UI and touch-icon sizes into `src/views/mascot.gen.ts`, served at `/assets/mascot-<size>.<hash>.png`.

**UI.** The dashboard (`/admin`) is a Vue 3 single-page app in `app/`, built with Vite and served from Workers static assets. It talks to a JSON API under `/admin/api` (`src/routes/admin.ts`). Every control comes from [uispace](https://uispace.dev): its Vue components in `app/src/components/uispace/` (copied from the uispace registry; behaviour lives in `@uispace/core`) and UI SDK's primitives from `@ui-sdk/vue`, all styled by `@uispace/theme`. Pages show uispace skeletons while they load. `wrangler deploy` builds the app first (the `build` step in `wrangler.jsonc`), so the Deploy button and Workers Builds need nothing extra. The public pages (archive, issues, confirm, unsubscribe) stay server-rendered HTML with the same theme, since they must work without JavaScript and be indexable. `npm run css` regenerates both theme files from `@uispace/theme`; to build from a uispace checkout instead of the npm release: `UISPACE_THEME=../uispace/packages/theme npm run css`.

```
src/
  core/        plain functions shared by API, MCP, dashboard and queue (subscribers, campaigns, sending, email-events, auth, …)
  core/cloudflare.ts  connection (OAuth/token, encrypted), sending domains, event subscriptions, suppression sync, Access
  cf/api.ts    small typed Cloudflare REST client
  views/       public pages: layout, uispace markup helpers (ui.ts), generated theme CSS
app/           the dashboard SPA (Vue 3 + Vite): pages/, components/uispace/, lib/ (API client, session)
  routes/      thin adapters: api.ts (/v1), mcp.ts (/mcp), admin.ts + admin-cloudflare.ts (/admin), public.ts (forms, confirm, unsubscribe, archive, OAuth relay)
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
