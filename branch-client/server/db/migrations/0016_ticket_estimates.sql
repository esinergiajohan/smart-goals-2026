CREATE TABLE `ticket_estimates` (
	`ticket_key` text PRIMARY KEY NOT NULL,
	`summary` text NOT NULL,
	`hours` real NOT NULL,
	`low` real NOT NULL,
	`high` real NOT NULL,
	`includes_backend` integer DEFAULT false NOT NULL,
	`breakdown` text NOT NULL,
	`blockers` text NOT NULL,
	`assumptions` text NOT NULL,
	`comment_url` text,
	`source` text NOT NULL,
	`estimated_at` text NOT NULL,
	`status` text,
	`done` integer DEFAULT false NOT NULL,
	`actual_seconds` integer,
	`actual_synced_at` text
);
