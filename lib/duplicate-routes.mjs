// The Duplicates tab: likely duplicate transactions (lib/duplicates.mjs), merged into the one kept
// or marked as not duplicates. A merged row is never posted; Unmerge brings it back.

import { findDuplicatePairs, findEntryDuplicates, pairKey } from "./duplicates.mjs";
import { dashboard } from "./dashboard.mjs";

export function registerDuplicates(ctx, { q, T, bad, bills, transfers, syncStatementNotice, requeue: requeueStatements, txLink, linkEntry }) {
	const dash = dashboard(ctx);

	const view = (t) => ({
		journal_entry_id: t.journal_entry_id ?? null,
		id: t.id,
		statement_id: t.statement_id,
		filename: t.filename,
		account_code: t.account_code,
		date: t.date,
		description: t.description,
		memo: t.memo,
		amount_cents: t.amount_cents,
		status: t.status,
		category: t.category,
	});

	/**
	 * Every likely duplicate among staged rows, and staged rows already in the journal. With a range
	 * ({ from, to }, a recheck), every row dated in it, posted ones too: two posted copies of one
	 * payment are found as well.
	 */
	async function scan(range = null) {
		const { rows } = await q(
			`WITH w AS (${
				range
					? `SELECT DISTINCT account_code, $1::date - 3 AS lo, $2::date + 3 AS hi FROM ${T("transactions")} WHERE account_code <> '' AND tx_date BETWEEN $1::date - 3 AND $2::date + 3`
					: `SELECT account_code, min(tx_date) - 3 AS lo, max(tx_date) + 3 AS hi FROM ${T("transactions")} WHERE status = 'new' AND account_code <> '' GROUP BY account_code`
			})
			 SELECT t.id, t.statement_id, s.filename, t.account_code, t.tx_date::text AS date, t.description, t.memo, t.amount_cents, t.status,
			        t.chosen_code, COALESCE(t.chosen_code, t.suggested_code) AS category, t.bill_id, t.transfer_tx_id, t.transfer_entry_id, t.journal_entry_id,
			        w.lo::text AS lo, w.hi::text AS hi
			   FROM ${T("transactions")} t JOIN w ON w.account_code = t.account_code AND t.tx_date BETWEEN w.lo AND w.hi
			   JOIN ${T("statements")} s ON s.id = t.statement_id
			  WHERE t.status IN ('new', 'posted')`,
			range ? [range.from, range.to] : [],
		);
		if (rows.length === 0) return { pairs: [], entries: [] };
		const { rows: dis } = await q(`SELECT tx_id, other_id, entry_id FROM ${T("not_duplicates")}`);
		// Skipped ones are left out like dismissed ones, until the skip is undone.
		const { rows: skips } = await q(`SELECT tx_id, other_id, entry_id FROM ${T("duplicate_skips")} WHERE kind IN ('pair', 'entry')`);
		const all = [...dis, ...skips];
		const dismissedPairs = new Set(all.filter((d) => d.other_id !== null).map((d) => pairKey(d.tx_id, d.other_id)));
		const dismissedEntries = new Set(all.filter((d) => d.entry_id !== null).map((d) => `${d.tx_id}-${d.entry_id}`));
		const inRange = (r) => !range || (r.date >= range.from && r.date <= range.to);
		const pairs = findDuplicatePairs(rows, dismissedPairs, { includePosted: !!range }).filter((p) => inRange(p.keep) || inRange(p.merge));
		const inPair = new Set(pairs.flatMap((p) => [String(p.keep.id), String(p.merge.id)]));

		const entries = [];
		for (const [code, list] of Map.groupBy(rows, (r) => r.account_code)) {
			const open = list.filter((r) => r.status === "new" && !inPair.has(String(r.id)));
			if (open.length === 0) continue;
			let ledger;
			try {
				ledger = await ctx.ledger.accountLedger(code, { from: list[0].lo, to: list[0].hi });
			} catch {
				continue;
			}
			const { rows: claimedRows } = await q(
				`SELECT journal_entry_id AS id FROM ${T("transactions")} WHERE account_code = $1 AND journal_entry_id IS NOT NULL
				 UNION SELECT transfer_entry_id FROM ${T("transactions")} WHERE account_code = $1 AND transfer_entry_id IS NOT NULL
				 UNION SELECT duplicate_entry_id FROM ${T("transactions")} WHERE account_code = $1 AND duplicate_entry_id IS NOT NULL`,
				[code],
			);
			const claimed = new Set(claimedRows.map((r) => String(r.id)));
			for (const p of findEntryDuplicates(open, ledger.lines, claimed, dismissedEntries)) {
				// A reversed entry (or the reversal itself) isn't really in the books.
				const e = await ctx.ledger.getJournalEntry(p.entry.id).catch(() => null);
				if (!e || e.reverses_id != null || e.reversed_by_id != null) continue;
				entries.push({ ...p, entry: { ...p.entry, reference: e.reference ?? "", lines: e.lines.map((l) => l.account_code) } });
			}
		}
		return { pairs, entries };
	}

	async function syncTodo(n) {
		if (n > 0) {
			await dash.todo({
				key: "duplicates",
				title: `${n} possible duplicate transaction${n === 1 ? "" : "s"}`,
				body: `Merge them or mark them as not duplicates on ${ctx.name}'s Duplicates tab before posting.`,
				level: "warning",
				link: `${dash.link}?tab=duplicates`,
			});
		} else await dash.complete("duplicates");
	}

	/** Looks again and updates the dashboard to-do (after statements are categorised). */
	async function refresh() {
		const { pairs, entries } = await scan();
		await syncTodo(pairs.length + entries.length);
		return pairs.length + entries.length;
	}

	const DAYS = { week: 7, month: 31, year: 366, all: 365 * 100 };
	/** The dates a recheck covers ({ from, to }), or null for the rows waiting to be posted. */
	function rangeOf(period) {
		if (period === null || period === undefined || period === "") return null;
		if (!Object.hasOwn(DAYS, period)) throw bad("period must be week, month, year or all");
		return { from: new Date(Date.now() - DAYS[period] * 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) };
	}

	// GET /duplicates?period=week|month|year|all: unposted rows (the default), or a recheck of
	// everything dated in that period, posted rows included.
	ctx.route("GET", "/duplicates", async (req) => {
		const period = req.query.get("period");
		const range = rangeOf(period);
		const { pairs, entries } = await scan(range);
		if (!range) await syncTodo(pairs.length + entries.length);
		return {
			period: period ?? "unposted",
			range,
			pairs: pairs.map((p) => ({ score: p.score, both_posted: !!p.both_posted, keep: view(p.keep), merge: view(p.merge) })),
			entries: entries.map((p) => ({ score: p.score, merge: view(p.merge), entry: p.entry })),
			count: pairs.length + entries.length,
		};
	});

	async function row(id, what) {
		if (typeof id !== "number" && !(typeof id === "string" && /^\d+$/.test(id))) throw bad(`${what} must be a transaction id`);
		const { rows } = await q(
			`SELECT t.id, t.statement_id, t.account_code, t.amount_cents, t.status, t.chosen_code, t.bill_id, t.transfer_tx_id, t.duplicate_entry_id, t.description, s.filename
			   FROM ${T("transactions")} t JOIN ${T("statements")} s ON s.id = t.statement_id WHERE t.id = $1`,
			[String(id)],
		);
		if (rows.length === 0) throw new ctx.HttpError(404, `no transaction ${id}`);
		return rows[0];
	}

	// POST /duplicates/merge {merge_id, keep_id} or {merge_id, entry_id}: merge_id is never posted.
	ctx.route("POST", "/duplicates/merge", async (req) => merge(req.body ?? {}, req.user));

	// POST /duplicates/merge-all {min_score, period?}: merges every pair and every row already in the
	// journal that the list shows at min_score (0.6 to 0.99) or more, the way its Merge button would.
	// Pairs posted twice are left alone (they need a reversal, which a person decides). Looked for
	// again here, so the page's list can't be out of date. Rows that changed meanwhile are skipped.
	ctx.route("POST", "/duplicates/merge-all", async (req) => {
		const b = req.body ?? {};
		const min = b.min_score;
		if (typeof min !== "number" || !Number.isFinite(min) || min < 0.6 || min > 0.99) throw bad("min_score must be a number from 0.6 to 0.99");
		const { pairs, entries } = await scan(rangeOf(b.period));
		const todo = [
			...pairs.filter((p) => !p.both_posted && p.score >= min).map((p) => ({ merge_id: String(p.merge.id), keep_id: String(p.keep.id) })),
			...entries.filter((p) => p.score >= min).map((p) => ({ merge_id: String(p.merge.id), entry_id: Number(p.entry.id) })),
		];
		const after = { requeue: new Set(), statements: new Set() };
		let merged = 0;
		let skipped = 0;
		const done = new Set();
		for (const one of todo) {
			// A row is merged once, even when a pair and an entry both name it.
			if (done.has(String(one.merge_id))) { skipped++; continue; }
			try {
				await merge(one, req.user, after);
				done.add(String(one.merge_id));
				merged++;
			} catch (err) {
				if (err instanceof ctx.HttpError && (err.status === 409 || err.status === 404)) { skipped++; continue; }
				await settle(after);
				throw err;
			}
		}
		await settle(after);
		ctx.log.info("duplicates merged in bulk", { min_score: min, merged, skipped, by: req.user.username });
		return { merged, skipped, left: await refresh() };
	});

	/** What a merge sets off (statements to sort again, matching, notices), once for several merges. */
	async function settle(after) {
		await requeueStatements([...after.requeue]);
		await bills.autoMatch();
		await transfers.matchTransfers();
		for (const sid of after.statements) await syncStatementNotice(sid);
	}

	/**
	 * Merges b.merge_id into the row b.keep_id or the journal entry b.entry_id (also used to approve
	 * matches). With batch ({ requeue, statements }), what follows a merge is left to settle().
	 */
	async function merge(b, user, batch = null) {
		const merge = await row(b.merge_id, "merge_id");
		if (merge.status !== "new") throw new ctx.HttpError(409, `transaction ${merge.id} is ${merge.status}; only unposted rows can be merged`);
		let keep = null;
		let entryId = null;
		if (b.keep_id !== undefined) {
			keep = await row(b.keep_id, "keep_id");
			if (String(keep.id) === String(merge.id)) throw bad("keep_id and merge_id must differ");
			if (!["new", "posted"].includes(keep.status)) throw new ctx.HttpError(409, `transaction ${keep.id} is ${keep.status}`);
			if (keep.account_code !== merge.account_code || BigInt(keep.amount_cents) !== BigInt(merge.amount_cents)) {
				throw bad("only rows on the same account with the same amount can be merged");
			}
		} else if (b.entry_id !== undefined) {
			if (!Number.isSafeInteger(Number(b.entry_id)) || Number(b.entry_id) <= 0) throw bad("entry_id must be a journal entry id");
			const e = await ctx.ledger.getJournalEntry(Number(b.entry_id)).catch(() => null);
			if (!e) throw new ctx.HttpError(404, `no journal entry ${b.entry_id}`);
			if (e.reversed_by_id != null || e.reverses_id != null) throw new ctx.HttpError(409, `entry #${e.id} is reversed or a reversal`);
			if (!e.lines.some((l) => l.account_code === merge.account_code)) throw bad(`entry ${e.id} doesn't touch account ${merge.account_code}`);
			entryId = e.id;
		} else throw bad("keep_id or entry_id is required");

		// The kept row inherits the account you chose for the merged one.
		if (keep && keep.status === "new" && !keep.chosen_code && merge.chosen_code) {
			await q(`UPDATE ${T("transactions")} SET chosen_code = $2 WHERE id = $1 AND status = 'new'`, [keep.id, merge.chosen_code]);
		}
		// Its other side of a transfer goes back to being an ordinary row.
		const requeue = new Set();
		if (merge.transfer_tx_id) {
			const { rows } = await q(
				`UPDATE ${T("transactions")} SET transfer_tx_id = NULL, suggested_code = NULL, source = '', reason = '' WHERE id = $1 AND status = 'new' RETURNING statement_id`,
				[merge.transfer_tx_id],
			);
			for (const r of rows) requeue.add(String(r.statement_id));
		}
		const { rowCount } = await q(
			`UPDATE ${T("transactions")} SET status = 'merged', duplicate_of = $2, duplicate_entry_id = $3, bill_id = NULL, split_cents = NULL, split_account_code = NULL, transfer_tx_id = NULL, transfer_entry_id = NULL
			  WHERE id = $1 AND status = 'new'`,
			[merge.id, keep?.id ?? null, entryId],
		);
		if (rowCount === 0) throw new ctx.HttpError(409, "this row changed; reload");
		// The journal entry it duplicates shows this bank line too.
		if (entryId) await linkEntry(entryId, { ...txLink(merge.id, merge.statement_id, merge.filename, merge.description), label: `${merge.filename} · ${merge.description} (same transaction)`.replace(/\s+/g, " ").slice(0, 200) }, user);
		ctx.log.info("duplicate merged", { tx: String(merge.id), keep: keep ? String(keep.id) : null, entry: entryId, by: user.username });
		const after = batch ?? { requeue: new Set(), statements: new Set() };
		for (const sid of requeue) after.requeue.add(sid);
		for (const sid of [String(merge.statement_id), ...(keep ? [String(keep.statement_id)] : [])]) after.statements.add(sid);
		if (!batch) {
			await settle(after);
			await refresh();
		}
		return { merged: merge.id, keep: keep?.id ?? null, entry_id: entryId };
	}

	// GET /statements/:id/journal-matches: this statement's unposted rows already in the journal.
	ctx.route("GET", "/statements/:id/journal-matches", async (req) => {
		if (!/^\d+$/.test(req.params.id)) throw new ctx.HttpError(404, "no such statement");
		const { entries } = await scan();
		return {
			data: entries
				.filter((p) => String(p.merge.statement_id) === req.params.id)
				.map((p) => ({ transaction_id: p.merge.id, score: p.score, entry: p.entry })),
			// Rows that look like the payment a bill made from this account's statement waits for: linking
			// one moves the bill's stand-in line to this account (POST /bills/:id/link-statement-row).
			bills: await bills.standinMatches(req.params.id),
		};
	});

	// POST /duplicates/dismiss {tx_id, other_id} or {tx_id, entry_id}: they aren't duplicates.
	ctx.route("POST", "/duplicates/dismiss", async (req) => {
		const b = req.body ?? {};
		const tx = await row(b.tx_id, "tx_id");
		if (b.other_id !== undefined) {
			const other = await row(b.other_id, "other_id");
			const [lo, hi] = BigInt(tx.id) < BigInt(other.id) ? [tx.id, other.id] : [other.id, tx.id];
			await q(`INSERT INTO ${T("not_duplicates")} (tx_id, other_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [lo, hi, req.user.username]);
		} else if (b.entry_id !== undefined) {
			if (!Number.isSafeInteger(Number(b.entry_id)) || Number(b.entry_id) <= 0) throw bad("entry_id must be a journal entry id");
			await q(`INSERT INTO ${T("not_duplicates")} (tx_id, entry_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [tx.id, String(b.entry_id), req.user.username]);
		} else throw bad("other_id or entry_id is required");
		await refresh();
	});

	// -----------------------------------------------------------------------
	// Skips: hidden for now (not "not duplicates"), listed and undone on the Duplicates tab.
	// -----------------------------------------------------------------------

	const idOf = (v, what) => {
		if (!(typeof v === "number" && Number.isSafeInteger(v) && v > 0) && !(typeof v === "string" && /^\d+$/.test(v))) throw bad(`${what} must be an id`);
		return String(v);
	};

	// POST /duplicates/skip {kind: "pair", tx_id, other_id} | {kind: "entry", tx_id, entry_id} | {kind: "bill", bill_id, entry_id}
	ctx.route("POST", "/duplicates/skip", async (req) => {
		const b = req.body ?? {};
		let tx = null, other = null, entry = null, bill = null;
		if (b.kind === "pair") {
			const a = await row(b.tx_id, "tx_id");
			const o = await row(b.other_id, "other_id");
			if (String(a.id) === String(o.id)) throw bad("tx_id and other_id must differ");
			[tx, other] = BigInt(a.id) < BigInt(o.id) ? [String(a.id), String(o.id)] : [String(o.id), String(a.id)];
		} else if (b.kind === "entry") {
			tx = String((await row(b.tx_id, "tx_id")).id);
			entry = idOf(b.entry_id, "entry_id");
		} else if (b.kind === "bill") {
			bill = idOf(b.bill_id, "bill_id");
			const { rows } = await q(`SELECT id FROM ${T("bills")} WHERE id = $1`, [bill]);
			if (rows.length === 0) throw new ctx.HttpError(404, `no bill ${bill}`);
			entry = idOf(b.entry_id, "entry_id");
		} else throw bad('kind must be "pair", "entry" or "bill"');
		const { rows } = await q(
			`INSERT INTO ${T("duplicate_skips")} (kind, tx_id, other_id, entry_id, bill_id, created_by) VALUES ($1, $2, $3, $4, $5, $6)
			 ON CONFLICT DO NOTHING RETURNING id`,
			[b.kind, tx, other, entry, bill, req.user.username],
		);
		await refresh();
		return { id: rows[0]?.id ?? null, kind: b.kind };
	});

	// GET /duplicates/skipped: what was skipped, newest first, with enough to recognise it.
	ctx.route("GET", "/duplicates/skipped", async () => {
		const { rows } = await q(
			`SELECT k.id, k.kind, k.entry_id, k.created_by, k.created_at,
			        k.tx_id, t.tx_date::text AS tx_date, t.description AS tx_description, t.amount_cents AS tx_amount_cents, t.status AS tx_status, t.statement_id AS tx_statement_id,
			        k.other_id, o.tx_date::text AS other_date, o.description AS other_description, o.amount_cents AS other_amount_cents, o.status AS other_status,
			        k.bill_id, b.kind AS bill_kind, b.vendor AS bill_vendor, b.invoice_number AS bill_invoice_number, b.amount_cents AS bill_amount_cents,
			        COALESCE(b.due_date, b.bill_date)::text AS bill_date
			   FROM ${T("duplicate_skips")} k
			   LEFT JOIN ${T("transactions")} t ON t.id = k.tx_id
			   LEFT JOIN ${T("transactions")} o ON o.id = k.other_id
			   LEFT JOIN ${T("bills")} b ON b.id = k.bill_id
			  ORDER BY k.created_at DESC, k.id DESC LIMIT 500`,
		);
		const side = (r, p) => (r[`${p}_id`] == null ? null : { id: r[`${p}_id`], date: r[`${p}_date`], description: r[`${p}_description`], amount_cents: r[`${p}_amount_cents`], status: r[`${p}_status`] });
		return {
			data: rows.map((r) => ({
				id: r.id,
				kind: r.kind,
				created_by: r.created_by,
				created_at: r.created_at,
				entry_id: r.entry_id,
				tx: side(r, "tx") && { ...side(r, "tx"), statement_id: r.tx_statement_id },
				other: side(r, "other"),
				bill: r.bill_id == null ? null : { id: r.bill_id, kind: r.bill_kind, vendor: r.bill_vendor, invoice_number: r.bill_invoice_number, amount_cents: r.bill_amount_cents, date: r.bill_date },
			})),
		};
	});

	// POST /duplicates/skipped/:id/restore: it's shown on the Duplicates tab again.
	ctx.route("POST", "/duplicates/skipped/:id/restore", async (req) => {
		if (!/^\d+$/.test(req.params.id)) throw new ctx.HttpError(404, "no such skip");
		const { rowCount } = await q(`DELETE FROM ${T("duplicate_skips")} WHERE id = $1`, [req.params.id]);
		if (rowCount === 0) throw new ctx.HttpError(404, "no such skip");
		await refresh();
		return { restored: req.params.id };
	});

	// POST /duplicates/reverse {merge_id, keep_id}: both copies were posted; reverse the merged one's
	// journal entry (a recheck found it), and keep the other.
	ctx.route("POST", "/duplicates/reverse", async (req) => {
		const b = req.body ?? {};
		const merge = await row(b.merge_id, "merge_id");
		const keep = await row(b.keep_id, "keep_id");
		if (merge.status !== "posted" || keep.status !== "posted") throw new ctx.HttpError(409, "both rows must be posted; merge unposted rows instead");
		if (String(merge.id) === String(keep.id)) throw bad("keep_id and merge_id must differ");
		if (merge.account_code !== keep.account_code || BigInt(merge.amount_cents) !== BigInt(keep.amount_cents)) throw bad("only rows on the same account with the same amount are duplicates");
		const { rows: full } = await q(`SELECT journal_entry_id, bill_id, standin_bill_id FROM ${T("transactions")} WHERE id = $1`, [merge.id]);
		const entryId = full[0].journal_entry_id;
		if (!entryId) throw new ctx.HttpError(409, "this row has no journal entry");
		if (full[0].bill_id) throw new ctx.HttpError(409, "this row paid a bill; reverse its entry in the journal by hand instead");
		const { rows: settles } = await q(`SELECT id FROM ${T("bills")} WHERE standin_tx_id = $1`, [merge.id]);
		if (settles.length > 0) throw new ctx.HttpError(409, `this row is recorded by bill ${settles[0].id}'s entry; unlink it on the bill instead`);
		if (full[0].standin_bill_id != null) throw new ctx.HttpError(409, `this row clears the stand-in of bill ${full[0].standin_bill_id}; unlink it on the bill instead (that reverses its entry)`);
		const { rows: shared } = await q(`SELECT count(*)::int AS n FROM ${T("transactions")} WHERE journal_entry_id = $1 AND id <> $2`, [entryId, merge.id]);
		if (shared[0].n > 0) throw new ctx.HttpError(409, `entry #${entryId} also records another row (a transfer); reverse it in the journal by hand instead`);
		const { rows: k } = await q(`SELECT journal_entry_id FROM ${T("transactions")} WHERE id = $1`, [keep.id]);
		if (String(k[0].journal_entry_id) === String(entryId)) throw bad("both rows are the same journal entry");
		const reversal = await ctx.ledger.reverseJournalEntry(entryId, { description: `Duplicate of entry #${k[0].journal_entry_id} (${ctx.name})`.slice(0, 500) }, req.user);
		await q(`UPDATE ${T("transactions")} SET status = 'merged', duplicate_of = $2 WHERE id = $1 AND status = 'posted'`, [merge.id, keep.id]);
		// The entry kept shows the duplicate that was reversed (Ledger 0.28.0); never undoes the work.
		if (typeof ctx.ledger.relateEntries === "function") {
			await ctx.ledger.relateEntries(k[0].journal_entry_id, entryId, { note: "duplicate, reversed" }, req.user).catch((err) => ctx.log.warn("could not link the duplicate's journal entry", { entry: String(entryId), err: String(err?.message || err) }));
		}
		ctx.log.info("posted duplicate reversed", { tx: String(merge.id), keep: String(keep.id), entry: String(entryId), reversal: String(reversal.id), by: req.user.username });
		await syncStatementNotice(merge.statement_id);
		return { merged: merge.id, keep: keep.id, reversed_entry_id: entryId, reversal_id: reversal.id };
	});

	// POST /transactions/:id/unmerge: a merged row comes back to be reviewed and posted.
	ctx.route("POST", "/transactions/:id/unmerge", async (req) => {
		const tx = await row(req.params.id, "id");
		if (tx.status !== "merged") throw new ctx.HttpError(409, `transaction ${tx.id} isn't merged`);
		const { rows: je } = await q(`SELECT journal_entry_id FROM ${T("transactions")} WHERE id = $1`, [tx.id]);
		if (je[0].journal_entry_id) throw new ctx.HttpError(409, `its journal entry #${je[0].journal_entry_id} was reversed as a duplicate; enter it again in the journal if it wasn't one`);
		await q(`UPDATE ${T("transactions")} SET status = 'new', duplicate_of = NULL, duplicate_entry_id = NULL WHERE id = $1 AND status = 'merged'`, [tx.id]);
		if (tx.duplicate_entry_id) await ctx.ledger.unlinkJournalEntry(tx.duplicate_entry_id, `tx:${tx.id}`).catch(() => false);
		await bills.autoMatch();
		await transfers.matchTransfers();
		await syncStatementNotice(tx.statement_id);
		await refresh();
		return { id: tx.id, status: "new" };
	});

	return { refresh, merge };
}
