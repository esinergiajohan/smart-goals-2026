ALTER TABLE `agent_tasks` ADD `error` text;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `session_id` text;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `branch` text;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `output_dir` text;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `input_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `output_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `cache_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `cost_usd` real DEFAULT 0 NOT NULL;