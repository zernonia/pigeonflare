CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`hash` text NOT NULL,
	`scopes` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_hash_uq` ON `api_keys` (`hash`);--> statement-breakpoint
CREATE INDEX `api_keys_pub_idx` ON `api_keys` (`publication_id`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`target` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_pub_at_idx` ON `audit_log` (`publication_id`,`at`);--> statement-breakpoint
CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`slug` text NOT NULL,
	`subject` text NOT NULL,
	`preheader` text DEFAULT '' NOT NULL,
	`markdown` text,
	`html` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`segment` text,
	`scheduled_at` integer,
	`sent_at` integer,
	`fanout_complete` integer DEFAULT false NOT NULL,
	`paused_reason` text,
	`rails_baseline` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaigns_pub_slug_uq` ON `campaigns` (`publication_id`,`slug`);--> statement-breakpoint
CREATE INDEX `campaigns_status_sched_idx` ON `campaigns` (`status`,`scheduled_at`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`subscriber_id` text,
	`type` text NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `events_pub_at_idx` ON `events` (`publication_id`,`at`);--> statement-breakpoint
CREATE INDEX `events_sub_idx` ON `events` (`subscriber_id`);--> statement-breakpoint
CREATE TABLE `login_codes` (
	`email` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `publications` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`from_name` text NOT NULL,
	`from_email` text NOT NULL,
	`reply_to` text,
	`sender` text DEFAULT 'cloudflare' NOT NULL,
	`footer_address` text DEFAULT '' NOT NULL,
	`double_opt_in` integer DEFAULT true NOT NULL,
	`allowed_origins` text DEFAULT '[]' NOT NULL,
	`website_url` text,
	`webhook_url` text,
	`webhook_secret` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `publications_slug_uq` ON `publications` (`slug`);--> statement-breakpoint
CREATE TABLE `sends` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`subscriber_id` text NOT NULL,
	`status` text NOT NULL,
	`provider_message_id` text,
	`error` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`claimed_at` integer,
	`sent_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sends_campaign_subscriber_uq` ON `sends` (`campaign_id`,`subscriber_id`);--> statement-breakpoint
CREATE INDEX `sends_campaign_status_idx` ON `sends` (`campaign_id`,`status`);--> statement-breakpoint
CREATE INDEX `sends_provider_msg_idx` ON `sends` (`provider_message_id`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `subscribers` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`email` text NOT NULL,
	`status` text NOT NULL,
	`source` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`fields` text DEFAULT '{}' NOT NULL,
	`confirm_token_hash` text,
	`confirm_sent_at` integer,
	`created_at` integer NOT NULL,
	`confirmed_at` integer,
	`unsubscribed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscribers_pub_email_uq` ON `subscribers` (`publication_id`,`email`);--> statement-breakpoint
CREATE INDEX `subscribers_pub_status_idx` ON `subscribers` (`publication_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `subscribers_confirm_idx` ON `subscribers` (`confirm_token_hash`);--> statement-breakpoint
CREATE TABLE `suppressions` (
	`publication_id` text NOT NULL,
	`email` text NOT NULL,
	`reason` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`publication_id`, `email`)
);
