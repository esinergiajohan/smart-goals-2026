CREATE TABLE `ticket_watch_prefs` (
	`ticket_key` text PRIMARY KEY NOT NULL,
	`rank` integer,
	`dismissed_at_updated` text
);
