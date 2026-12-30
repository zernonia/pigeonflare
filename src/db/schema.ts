import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from "drizzle-orm/sqlite-core";

// All times are UTC epoch milliseconds. Every tenant-owned table carries publication_id.

export const publications = sqliteTable(
  "publications",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    fromName: text("from_name").notNull(),
    fromEmail: text("from_email").notNull(),
    replyTo: text("reply_to"),
    sender: text("sender", { enum: ["cloudflare", "ses"] }).notNull().default("cloudflare"),
    footerAddress: text("footer_address").notNull().default(""),
    doubleOptIn: integer("double_opt_in", { mode: "boolean" }).notNull().default(true),
    archiveEnabled: integer("archive_enabled", { mode: "boolean" }).notNull().default(true),
    allowedOrigins: text("allowed_origins", { mode: "json" }).$type<string[]>().notNull().default([]),
    websiteUrl: text("website_url"),
    webhookUrl: text("webhook_url"),
    webhookSecret: text("webhook_secret"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("publications_slug_uq").on(t.slug)],
);

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id").notNull(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<string[]>().notNull(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [uniqueIndex("api_keys_hash_uq").on(t.hash), index("api_keys_pub_idx").on(t.publicationId)],
);

export const subscriberStatuses = ["pending", "active", "unsubscribed", "bounced", "complained"] as const;
export type SubscriberStatus = (typeof subscriberStatuses)[number];

export const subscribers = sqliteTable(
  "subscribers",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id").notNull(),
    email: text("email").notNull(),
    status: text("status", { enum: subscriberStatuses }).notNull(),
    source: text("source"),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    fields: text("fields", { mode: "json" }).$type<Record<string, string>>().notNull().default({}),
    confirmTokenHash: text("confirm_token_hash"),
    confirmSentAt: integer("confirm_sent_at"),
    createdAt: integer("created_at").notNull(),
    confirmedAt: integer("confirmed_at"),
    unsubscribedAt: integer("unsubscribed_at"),
  },
  (t) => [
    uniqueIndex("subscribers_pub_email_uq").on(t.publicationId, t.email),
    index("subscribers_pub_status_idx").on(t.publicationId, t.status, t.id),
    index("subscribers_confirm_idx").on(t.confirmTokenHash),
  ],
);

export const campaignStatuses = ["draft", "scheduled", "sending", "paused", "sent", "cancelled"] as const;
export type CampaignStatus = (typeof campaignStatuses)[number];

export const campaigns = sqliteTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id").notNull(),
    slug: text("slug").notNull(),
    subject: text("subject").notNull(),
    preheader: text("preheader").notNull().default(""),
    markdown: text("markdown"),
    html: text("html").notNull(),
    status: text("status", { enum: campaignStatuses }).notNull().default("draft"),
    segment: text("segment", { mode: "json" }).$type<{ tags?: string[] } | null>(),
    scheduledAt: integer("scheduled_at"),
    sentAt: integer("sent_at"),
    // Left out of the public archive list, RSS and sitemap; the issue page still opens by link.
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    fanoutComplete: integer("fanout_complete", { mode: "boolean" }).notNull().default(false),
    pausedReason: text("paused_reason"),
    // Counts at the last resume; safety rails only look at what happened after it.
    railsBaseline: text("rails_baseline", { mode: "json" }).$type<{ delivered: number; bounced: number; complained: number } | null>(),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("campaigns_pub_slug_uq").on(t.publicationId, t.slug),
    index("campaigns_status_sched_idx").on(t.status, t.scheduledAt),
  ],
);

// `sending` is a claim marker: a row is moved queued -> sending before the provider call,
// so a crash can never cause a second delivery (at-most-once).
export const sendStatuses = ["queued", "sending", "sent", "failed", "bounced", "complained"] as const;
export type SendStatus = (typeof sendStatuses)[number];

export const sends = sqliteTable(
  "sends",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    subscriberId: text("subscriber_id").notNull(),
    status: text("status", { enum: sendStatuses }).notNull(),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    claimedAt: integer("claimed_at"),
    sentAt: integer("sent_at"),
  },
  (t) => [
    uniqueIndex("sends_campaign_subscriber_uq").on(t.campaignId, t.subscriberId),
    index("sends_campaign_status_idx").on(t.campaignId, t.status),
    index("sends_provider_msg_idx").on(t.providerMessageId),
  ],
);

export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id").notNull(),
    subscriberId: text("subscriber_id"),
    type: text("type").notNull(),
    data: text("data", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    at: integer("at").notNull(),
  },
  (t) => [index("events_pub_at_idx").on(t.publicationId, t.at), index("events_sub_idx").on(t.subscriberId)],
);

export const suppressions = sqliteTable(
  "suppressions",
  {
    publicationId: text("publication_id").notNull(),
    // Plain lowercase email, or "sha256:<hex>" for erased (GDPR) addresses.
    email: text("email").notNull(),
    reason: text("reason").notNull(),
    at: integer("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.publicationId, t.email] })],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id"),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    at: integer("at").notNull(),
  },
  (t) => [index("audit_pub_at_idx").on(t.publicationId, t.at)],
);

// Admin sign-in codes (hashed, short-lived).
export const loginCodes = sqliteTable("login_codes", {
  email: text("email").primaryKey(),
  codeHash: text("code_hash").notNull(),
  expiresAt: integer("expires_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
});

// Install-wide key/value settings (for example, the public base URL learned on first request).
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// One Cloudflare connection per install (OAuth or API token). Secrets are AES-GCM encrypted with a key derived from APP_SECRET.
export const cfConnection = sqliteTable("cf_connection", {
  id: text("id").primaryKey(), // always "default"
  method: text("method", { enum: ["oauth", "token"] }).notNull(),
  accountId: text("account_id"),
  accountName: text("account_name"),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiresAt: integer("expires_at"),
  scopes: text("scopes"),
  connectedBy: text("connected_by").notNull(),
  connectedAt: integer("connected_at").notNull(),
});
