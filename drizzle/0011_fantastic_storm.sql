CREATE TABLE `email_contacts` (
	`hash` text PRIMARY KEY NOT NULL,
	`last_sent_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `email_corrections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`hash` text NOT NULL,
	`verdict` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_corrections_idx` ON `email_corrections` (`kind`,`hash`);--> statement-breakpoint
CREATE TABLE `email_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`from_name` text,
	`from_address` text NOT NULL,
	`from_domain` text NOT NULL,
	`subject` text NOT NULL,
	`snippet` text NOT NULL,
	`received_at` integer NOT NULL,
	`unread` integer NOT NULL,
	`category` text,
	`school_address` integer DEFAULT false NOT NULL,
	`school_label` integer DEFAULT false NOT NULL,
	`link` text NOT NULL,
	`bucket` text DEFAULT 'other' NOT NULL,
	`reason` text,
	`source` text,
	`project_slug` text,
	`claude_bucket` text,
	`claude_reason` text,
	`claude_confidence` real,
	`classified_at` integer,
	`synced_at` integer NOT NULL,
	FOREIGN KEY (`project_slug`) REFERENCES `projects`(`slug`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `email_messages_received_idx` ON `email_messages` (`received_at`);--> statement-breakpoint
CREATE INDEX `email_messages_from_idx` ON `email_messages` (`from_address`);