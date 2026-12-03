CREATE TABLE `portfolio_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text,
	`name` text NOT NULL,
	`custom_name` text,
	`cash` real,
	`total_value` real,
	`currency` text DEFAULT 'USD' NOT NULL,
	`as_of` integer,
	`synced_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `portfolio_markers` (
	`hash` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `portfolio_positions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` text NOT NULL,
	`symbol` text,
	`description` text,
	`asset_type` text NOT NULL,
	`quantity` real,
	`price` real,
	`market_value` real,
	`avg_cost` real,
	`currency` text,
	`cash_equivalent` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `portfolio_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portfolio_positions_account_idx` ON `portfolio_positions` (`account_id`);--> statement-breakpoint
CREATE TABLE `portfolio_snapshots` (
	`date` text NOT NULL,
	`account_id` text NOT NULL,
	`total_value` real NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`taken_at` integer NOT NULL,
	`source` text NOT NULL,
	PRIMARY KEY(`date`, `account_id`)
);
