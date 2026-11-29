// Bills paid when their vendor's account is reconciled (0.37.0). Pure helpers; the routes and the
// check that marks such a bill paid are in lib/bill-routes.mjs.

/**
 * The finished reconciliation of the vendor's account that ticked the bill's line, or null.
 * recs: ctx.reconcile.list(code) (newest first); get(id): ctx.reconcile.get(id), or null when it
 * can't be read; entryId: the bill's entry; entryDate: its date (a reconciliation only has lines
 * dated on or before its statement date, so earlier ones aren't read).
 * → { id, statement_date, finished_at, finished_by } or null.
 */
export async function clearingReconciliation(recs, get, entryId, entryDate = null) {
	for (const r of recs ?? []) {
		if (r.status !== "finished" || (entryDate && r.statement_date < entryDate)) continue;
		const d = await get(r.id);
		if ((d?.lines ?? []).some((l) => l.cleared && String(l.journal_entry_id) === String(entryId))) {
			return { id: r.id, statement_date: r.statement_date, finished_at: r.finished_at ?? null, finished_by: r.finished_by ?? null };
		}
	}
	return null;
}
