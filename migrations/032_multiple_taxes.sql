-- 0.35.0: a bill, a receipt or a line item can have several taxes (GST and PST, say). Each tax is
-- worked out on the same amount and booked on its own line, as one tax was.
--   bills.tax_ids: the taxes on the whole bill (every item has them unless it has its own or
--     no_tax); empty for none.
--   bill_items.tax_ids: the item's own taxes; empty: the bill's (or none, with no_tax).
--   bill_items.suggested_tax_ids: what the AI proposes, until a person saves the items.
-- The single tax columns they replace are copied over and dropped.
ALTER TABLE bills ADD COLUMN tax_ids bigint[] NOT NULL DEFAULT '{}';
UPDATE bills SET tax_ids = ARRAY[tax_id] WHERE tax_id IS NOT NULL;
ALTER TABLE bills DROP COLUMN tax_id;

ALTER TABLE bill_items ADD COLUMN tax_ids bigint[] NOT NULL DEFAULT '{}';
ALTER TABLE bill_items ADD COLUMN suggested_tax_ids bigint[] NOT NULL DEFAULT '{}';
UPDATE bill_items SET tax_ids = ARRAY[tax_id] WHERE tax_id IS NOT NULL;
UPDATE bill_items SET suggested_tax_ids = ARRAY[suggested_tax_id] WHERE suggested_tax_id IS NOT NULL;
ALTER TABLE bill_items DROP COLUMN tax_id;
ALTER TABLE bill_items DROP COLUMN suggested_tax_id;
