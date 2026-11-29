ALTER TABLE `orders` ADD `access_token` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `payment_provider` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `shipping_method_name` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `discount_label` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `paid_at` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `shipped_at` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `carrier` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `tracking_number` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `cancelled_at` text;
