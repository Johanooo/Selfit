ALTER TABLE `batches` ADD `received_at` text;
--> statement-breakpoint
ALTER TABLE `batches` ADD `receipt_id` text;
--> statement-breakpoint
CREATE INDEX `batches_variant_idx` ON `batches` (`variant_id`,`warehouse_id`);
