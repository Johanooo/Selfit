-- Rekommendationerna ("Liknande produkter", "Passar ihop med") var förifyllda från prototypen. Butiken väljer själv i Admin.
DELETE FROM `product_relations`;
--> statement-breakpoint
-- Dolda extra kategorier från prototypen (t.ex. PWO+ även under Kosttillskott). Varje produkt ligger nu på ett ställe.
DELETE FROM `product_categories` WHERE `is_primary` = 0;
--> statement-breakpoint
UPDATE `product_families` SET `display` = json_remove(`display`, '$.alsoIn') WHERE json_extract(`display`, '$.alsoIn') IS NOT NULL;
