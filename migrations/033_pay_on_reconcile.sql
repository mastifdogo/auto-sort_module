-- 0.37.0: a bill can be paid only when its vendor's account is reconciled. Approved, it is posted
-- to the vendor's own account as usual and stays unpaid (statement rows that pay it are booked to
-- that account but don't pay it); it becomes paid when a finished reconciliation of the vendor's
-- account in Ledger ticks its line.
--   pay_on_reconcile: a person chose this for the bill.
--   paid_reconciliation_id: the reconciliation in Ledger that paid it (it is open again if that one
--     is reopened or deleted, or its line is unticked).
ALTER TABLE bills ADD COLUMN pay_on_reconcile boolean NOT NULL DEFAULT false;
ALTER TABLE bills ADD COLUMN paid_reconciliation_id bigint;
