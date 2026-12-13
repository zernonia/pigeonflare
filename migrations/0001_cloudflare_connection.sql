CREATE TABLE `cf_connection` (
	`id` text PRIMARY KEY NOT NULL,
	`method` text NOT NULL,
	`account_id` text,
	`account_name` text,
	`access_token` text NOT NULL,
	`refresh_token` text,
	`expires_at` integer,
	`scopes` text,
	`connected_by` text NOT NULL,
	`connected_at` integer NOT NULL
);
