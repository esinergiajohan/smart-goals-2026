CREATE TABLE `ticket_estimate_states` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ticket_key` text NOT NULL,
	`state` text NOT NULL,
	`reason` text,
	`note` text,
	`other_ticket` text,
	`started_at` text NOT NULL,
	`ended_at` text,
	FOREIGN KEY (`ticket_key`) REFERENCES `ticket_estimates`(`ticket_key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ticket_estimate_states_ticket_idx` ON `ticket_estimate_states` (`ticket_key`,`started_at`);--> statement-breakpoint
INSERT INTO `ticket_estimate_states` (`ticket_key`, `state`, `reason`, `note`, `started_at`)
SELECT `ticket_key`, `state`, CASE WHEN `state` = 'active' THEN NULL ELSE 'otro' END, `state_note`, COALESCE(`state_since`, `estimated_at`)
FROM `ticket_estimates`;
