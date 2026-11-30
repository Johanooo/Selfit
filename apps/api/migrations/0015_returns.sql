ALTER TABLE `orders` ADD `refunded_ore` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `orders` SET `refunded_ore` = `total_ore` WHERE `payment_status` = 'refunded';
--> statement-breakpoint
CREATE TABLE `returns` (
	`id` text PRIMARY KEY NOT NULL,
	`number` text NOT NULL,
	`order_id` text NOT NULL,
	`lines` text NOT NULL,
	`goods_refund_ore` integer DEFAULT 0 NOT NULL,
	`shipping_refund_ore` integer DEFAULT 0 NOT NULL,
	`refund_ore` integer DEFAULT 0 NOT NULL,
	`reason` text NOT NULL,
	`comment` text,
	`refund_ref` text,
	`actor` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `returns_number_unique` ON `returns` (`number`);
--> statement-breakpoint
CREATE INDEX `returns_order_idx` ON `returns` (`order_id`);
