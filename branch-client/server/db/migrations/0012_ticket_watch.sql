CREATE TABLE `ticket_watch` (
	`ticket_key` text PRIMARY KEY NOT NULL,
	`summary` text NOT NULL,
	`status` text NOT NULL,
	`project_key` text NOT NULL,
	`state` text NOT NULL,
	`reason` text NOT NULL,
	`blockers` text NOT NULL,
	`needs_you` integer DEFAULT false NOT NULL,
	`source` text NOT NULL,
	`sla_text` text,
	`sla_breached` integer DEFAULT false NOT NULL,
	`jira_updated` text NOT NULL,
	`classified_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `release_approvals` ADD `auto` integer DEFAULT false NOT NULL;