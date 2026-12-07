CREATE TABLE `portal_ticket_config` (
	`repository_id` integer PRIMARY KEY NOT NULL,
	`application` text NOT NULL,
	`customer_account` text NOT NULL,
	`tempo_account_id` integer NOT NULL,
	`tempo_account_name` text NOT NULL,
	`estimate` text DEFAULT '2h' NOT NULL,
	FOREIGN KEY (`repository_id`) REFERENCES `repositories`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ticket_intake` (
	`ticket_key` text PRIMARY KEY NOT NULL,
	`summary` text NOT NULL,
	`source` text NOT NULL,
	`repository_id` integer,
	`stage` text NOT NULL,
	`response_url` text,
	`report` text,
	`error` text,
	`created_at` text NOT NULL,
	`done_at` text,
	FOREIGN KEY (`repository_id`) REFERENCES `repositories`(`id`) ON UPDATE no action ON DELETE set null
);
