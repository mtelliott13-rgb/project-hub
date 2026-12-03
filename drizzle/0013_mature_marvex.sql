CREATE TABLE `portfolio_prices` (
	`date` text NOT NULL,
	`symbol` text NOT NULL,
	`price` real NOT NULL,
	`taken_at` integer NOT NULL,
	PRIMARY KEY(`date`, `symbol`)
);
