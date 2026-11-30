-- 0.37.0: an approved bill is entered on Ledger's Bills page (Ledger 0.39.0, ctx.bills) instead of
-- being posted by this module. ledger_bill_id is that bill in Ledger (its entry is journal_entry_id,
-- as before); NULL for receipts, bills posted by this module, and every bill approved before.
ALTER TABLE bills ADD COLUMN ledger_bill_id bigint;
CREATE UNIQUE INDEX bills_ledger_bill_idx ON bills (ledger_bill_id) WHERE ledger_bill_id IS NOT NULL;
