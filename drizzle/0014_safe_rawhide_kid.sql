CREATE TABLE `portfolio_flows` (
	`account_id` text NOT NULL,
	`id` text NOT NULL,
	`date` text NOT NULL,
	`kind` text NOT NULL,
	`amount` real NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	PRIMARY KEY(`account_id`, `id`)
);
