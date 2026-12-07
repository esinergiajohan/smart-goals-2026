ALTER TABLE `ticket_estimates` ADD `block_status` text;--> statement-breakpoint
ALTER TABLE `ticket_estimates` ADD `state` text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_estimates` ADD `state_note` text;--> statement-breakpoint
ALTER TABLE `ticket_estimates` ADD `state_since` text;