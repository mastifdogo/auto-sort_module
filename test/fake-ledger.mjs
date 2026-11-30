// A stand-in for Ledger's ctx, for route tests: Ledger's Documents (the one file store, with tags and
// extracted data) as an in-memory list, the old module storage as a map whose put() answers 410 as
// it does for a module built for Ledger 0.27.0, and the database answering from [pattern, answer]
// pairs (anything else finds nothing), so each test states the rows it needs.

import { createHash } from "node:crypto";
import register from "../server.mjs";

export class HttpError extends Error {
	constructor(status, message, code) {
		super(message);
		this.status = status;
		if (code) this.code = code;
	}
}

/**
 * ctx.ledger.moveLine as Ledger 0.32.0 has it: moves one line of a posted entry to another account
 * of the same currency and returns the entry; the move is logged on it (entry.moves). Refused for a
 * line ticked on a reconciliation (a line with `reconciled: true` here) and for an entry that was
 * reversed or is a reversal (409); for no such line or account, another currency, or the account
 * the line is already in (422). entries: Map id -> entry (lines numbered from 1, or by
 * line_number); accounts: () => the chart. calls: every move asked for.
 */
export function fakeMoveLine(entries, accounts, calls = []) {
	return async (entryId, lineNumber, accountCode, opts = {}, user) => {
		calls.push([Number(entryId), Number(lineNumber), String(accountCode), opts?.reason ?? ""]);
		const e = entries.get(Number(entryId));
		if (!e) throw new HttpError(404, "not found");
		const line = (e.lines ?? []).find((l, i) => Number(l.line_number ?? i + 1) === Number(lineNumber));
		if (!line) throw new HttpError(422, `entry ${entryId} has no line ${lineNumber}`);
		if (line.account_code === accountCode) throw new HttpError(422, "nothing was changed");
		if (e.reverses_id != null) throw new HttpError(409, `entry ${entryId} is a reversal; its accounts follow the entry it reverses`);
		if (e.reversed_by_id != null) throw new HttpError(409, `entry ${entryId} was reversed by entry ${e.reversed_by_id}; its accounts can't change any more`);
		const chart = accounts();
		const to = chart.find((a) => a.code === accountCode);
		const from = chart.find((a) => a.code === line.account_code);
		if (!to) throw new HttpError(422, `account ${JSON.stringify(accountCode)} does not exist`);
		if (from && to.currency !== from.currency) throw new HttpError(422, `must be a ${from.currency} account, like the line`);
		if (to.is_active === false) throw new HttpError(422, "that account is inactive");
		if (line.reconciled) throw new HttpError(409, `line ${lineNumber} is ticked on the reconciliation to 2026-03-31; undo that reconciliation before changing its account`);
		e.moves = [...(e.moves ?? []), { line: Number(lineNumber), from: line.account_code, to: accountCode, reason: opts?.reason ?? "", by: user?.username ?? null }];
		line.account_code = accountCode;
		return e;
	};
}

/**
 * The three tags Ledger keeps on an entry that is paid by linked payments (0.33.0): setting one
 * takes the other two off, and "paid" takes "overdue" off too.
 */
export const TAG_CLEARS = { paid: ["overdue", "partially_paid", "unpaid"], partially_paid: ["paid", "unpaid"], unpaid: ["paid", "partially_paid"] };

/**
 * ctx.ledger.linkPayment / unlinkPayment / payments as Ledger 0.33.0 has them. A link says entry
 * `payment` pays entry `bill`, amount_cents of it (left out: the payment's whole total). Neither
 * entry changes. What an entry is owed (due_cents) is its lines in a customer's or vendor's own
 * account, else in accounts receivable or payable, else its total; a reversed payment is listed
 * with counted false. After every change Ledger sets exactly one of unpaid / partially_paid / paid
 * on the entry paid, in the name of whoever made the change (setTag(by, entryId, tag)); "unpaid"
 * when its last payment is taken off. entries: Map id -> entry; accounts: () => the chart.
 * → { api: { linkPayment, unlinkPayment, payments }, links, calls, reversed(paymentId), unlinked(bill, payment) }
 */
export function fakePayments(entries, { accounts = () => [], setTag = async () => {}, self = "categorizer" } = {}) {
	const links = []; // { bill, payment, amount, note, by }
	const calls = [];
	const big = (v) => BigInt(String(v ?? 0));
	const debits = (e) => (e?.lines ?? []).reduce((s, l) => s + big(l.debit_cents), 0n);
	const due = (e) => {
		const chart = new Map(accounts().map((a) => [a.code, a]));
		const lines = e?.lines ?? [];
		const own = lines.filter((l) => chart.get(l.account_code)?.entity);
		const control = lines.filter((l) => ["receivable", "payable"].includes(chart.get(l.account_code)?.kind));
		const pick = own.length ? own : control;
		const net = pick.reduce((s, l) => s + big(l.debit_cents) - big(l.credit_cents), 0n);
		return net !== 0n ? (net < 0n ? -net : net) : debits(e);
	};
	const of = (billId) => {
		const mine = links.filter((l) => l.bill === Number(billId));
		if (mine.length === 0) return null;
		const payments = mine
			.map((l) => {
				const p = entries.get(l.payment);
				return { entry_id: l.payment, entry_date: p?.entry_date ?? "", description: p?.description ?? "", amount_cents: l.amount ?? debits(p), counted: p?.reversed_by_id == null && p?.reverses_id == null, note: l.note };
			})
			.sort((a, b) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : a.entry_id - b.entry_id));
		const owed = due(entries.get(Number(billId)));
		const paid = payments.filter((p) => p.counted).reduce((s, p) => s + p.amount_cents, 0n);
		return { currency: "CAD", due_cents: owed, paid_cents: paid, left_cents: paid >= owed ? 0n : owed - paid, status: paid <= 0n ? "unpaid" : paid >= owed ? "paid" : "partially_paid", payments };
	};
	const sync = async (billId, by, left = false) => {
		const p = of(billId);
		if (!p && !left) return;
		await setTag(by, billId, p?.status ?? "unpaid");
	};
	const unlink = async (billId, paymentId, by) => {
		const i = links.findIndex((l) => l.bill === Number(billId) && l.payment === Number(paymentId));
		if (i < 0) return false;
		links.splice(i, 1);
		await sync(Number(billId), by, true);
		return true;
	};
	return {
		links,
		calls,
		api: {
			linkPayment: async (billId, paymentId, opts = {}, user) => {
				calls.push(["link", Number(billId), Number(paymentId), opts.amount_cents === undefined || opts.amount_cents === null ? null : big(opts.amount_cents), opts.note ?? "", user?.username ?? null]);
				if (Number(billId) === Number(paymentId)) throw new HttpError(422, "an entry can't be linked to itself");
				if (!entries.has(Number(billId))) throw new HttpError(404, "not found");
				if (!entries.has(Number(paymentId))) throw new HttpError(422, `there is no entry ${paymentId}`);
				const amount = opts.amount_cents === undefined || opts.amount_cents === null ? null : big(opts.amount_cents);
				if (amount !== null && amount <= 0n) throw new HttpError(422, "amount_cents must be more than zero");
				const had = links.find((l) => l.bill === Number(billId) && l.payment === Number(paymentId));
				if (had) Object.assign(had, { amount, note: opts.note ?? "" });
				else links.push({ bill: Number(billId), payment: Number(paymentId), amount, note: opts.note ?? "", by: self });
				await sync(Number(billId), self);
				return of(billId);
			},
			unlinkPayment: async (billId, paymentId) => {
				calls.push(["unlink", Number(billId), Number(paymentId)]);
				return unlink(billId, paymentId, self);
			},
			payments: async (entryId) => of(entryId),
		},
		of,
		/** A person reversed a payment's entry in Ledger: it stops counting for the entries it pays. */
		async reversed(paymentId, reversalId = Number(paymentId) + 1000) {
			const p = entries.get(Number(paymentId));
			if (p) p.reversed_by_id = reversalId;
			for (const l of links.filter((x) => x.payment === Number(paymentId))) await sync(l.bill, null);
		},
		/** A person took a payment off an entry on its page in Ledger. */
		unlinked: (billId, paymentId) => unlink(billId, paymentId, null),
		/** A person (or another module) linked a payment in Ledger. */
		async linked(billId, paymentId, amount = null, by = null) {
			links.push({ bill: Number(billId), payment: Number(paymentId), amount: amount === null ? null : big(amount), note: "", by });
			await sync(Number(billId), by);
		},
	};
}

/**
 * ctx.entities for vendors as Ledger 0.31.0 has it: one list (find / list / get / ensure) and each
 * vendor's own account under accounts payable, per currency, made the first time it is asked for
 * (account). chart: the accounts (an array the own accounts are added to; it needs one with
 * kind "payable" in the currency). → { api, entities, chart }
 */
export function fakeVendors(chart = []) {
	const entities = [];
	let next = 0;
	const view = (e) => ({
		id: e.id, name: e.name, is_active: true, roles: [...e.roles],
		accounts: chart.filter((a) => a.entity?.id === e.id).map((a) => ({ role: a.entity.role, code: a.code, currency: a.currency, owed_cents: 0 })),
	});
	const must = (id) => {
		const e = entities.find((x) => x.id === Number(id));
		if (!e) throw new HttpError(404, "no such customer or vendor");
		return e;
	};
	const api = {
		list: async ({ role } = {}) => entities.filter((e) => !role || e.roles.has(role)).map(view),
		get: async (id) => view(must(id)),
		find: async (name) => {
			const e = entities.find((x) => x.name.toLowerCase() === String(name).trim().toLowerCase());
			return e ? view(e) : null;
		},
		ensure: async (name, role) => {
			let e = entities.find((x) => x.name.toLowerCase() === String(name).trim().toLowerCase());
			if (!e) entities.push((e = { id: ++next, name: String(name).trim(), roles: new Set() }));
			e.roles.add(role);
			return view(e);
		},
		account: async (id, role, currency) => {
			const e = must(id);
			const have = chart.find((a) => a.entity?.id === e.id && a.entity.role === role && a.currency === currency);
			if (have) return have;
			const parent = chart.find((a) => a.kind === (role === "vendor" ? "payable" : "receivable") && a.currency === currency && !a.entity);
			if (!parent) throw new HttpError(422, `no accounts ${role === "vendor" ? "payable" : "receivable"} account in ${currency}`);
			const a = { code: `${parent.code}-${e.id}`, name: e.name, type: parent.type, currency, is_active: true, kind: null, parent_code: parent.code, entity: { id: e.id, name: e.name, role } };
			chart.push(a);
			return a;
		},
	};
	return { api, entities, chart };
}

/**
 * ctx.reconcile as Ledger 0.34.0 has it (statement-reading.ts: startReconciliation). start opens a
 * reconciliation of an account against a statement and ticks the account's lines that match the
 * statement lines given (same amount, the journal line up to 60 days before or 5 days after), each
 * once; an account's reconciliation in progress is returned as it is, whatever is asked. open is
 * the one in progress (with href) or null; list the account's reconciliations, the open one first.
 * book: Map account code → [{ transaction_id, entry_date, amount_cents, description }] in the
 * account's own sign (a vendor's bills positive, payments negative); chart: the accounts.
 * → { api, calls, recs, finish(id, by), remove(id) }: finish and remove are what a person does on
 * Ledger's Reconcile page. A statement dated before the account's last finished one answers 409
 * "out_of_order" (Ledger 0.38.0) unless out_of_order is given (0.38.1; outOfOrder: false is a
 * 0.38.0 that doesn't take it from a module).
 */
export function fakeReconcile(book = new Map(), chart = [], { outOfOrder = true } = {}) {
	const recs = []; // { id, account_code, status, statement_date, statement_balance_cents, document_id, created_by, finished_by, finished_at, reading, cleared: Set }
	const calls = [];
	let next = 100;
	const bad = (m) => {
		throw new HttpError(422, m);
	};
	const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
	const days = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
	const row = (r) => {
		const a = chart.find((x) => x.code === r.account_code);
		return {
			id: r.id, account_code: r.account_code, account_name: a?.name ?? "", account_type: a?.type ?? "liability", currency: a?.currency ?? "CAD",
			statement_date: r.statement_date, statement_balance_cents: BigInt(r.statement_balance_cents), status: r.status, created_by: r.created_by, created_at: r.created_at,
			finished_by: r.finished_by, finished_at: r.finished_at, cleared_count: r.cleared.size, document_id: r.document_id, document_title: null, document_url: null, document_type: null,
			entity_role: a?.entity?.role ?? null,
		};
	};
	const detail = (r) => {
		const lines = (book.get(r.account_code) ?? []).map((l) => ({ ...l, amount_cents: BigInt(l.amount_cents), cleared: r.cleared.has(l.transaction_id), tags: [] }));
		const cleared = lines.filter((l) => l.cleared).reduce((s, l) => s + l.amount_cents, 0n);
		return { reconciliation: row(r), opening_balance_cents: 0n, cleared_balance_cents: cleared, difference_cents: BigInt(r.statement_balance_cents) - cleared, lines, reading: r.reading, previous_statement_date: null, gap_days: null, gap_warning: false };
	};
	const sorted = (code) => recs.filter((r) => r.account_code === String(code)).sort((a, b) => (a.status === "open" ? -1 : 0) - (b.status === "open" ? -1 : 0) || (a.statement_date < b.statement_date ? 1 : -1));
	const api = {
		start: async (input, user) => {
			calls.push(["start", structuredClone(input), user?.username ?? null]);
			const o = input ?? {};
			if (typeof o.account_code !== "string" || !chart.some((a) => a.code === o.account_code)) bad(`account ${JSON.stringify(o.account_code)} does not exist`);
			const open = recs.find((r) => r.account_code === o.account_code && r.status === "open");
			if (open) return { ...detail(open), href: `/reconcile/${open.id}` };
			if (!isDate(o.statement_date)) bad("statement_date must be a date (YYYY-MM-DD)");
			if (o.statement_balance_cents === undefined) bad("statement_balance_cents is required");
			const last = recs.filter((r) => r.account_code === o.account_code && r.status === "finished").map((r) => r.statement_date).sort().at(-1);
			if (last && o.statement_date < last && !(outOfOrder && o.out_of_order === true)) {
				throw new HttpError(409, `the statement date ${o.statement_date} is before the last reconciled statement (${last})`, "out_of_order");
			}
			const r = { id: ++next, account_code: o.account_code, status: "open", statement_date: o.statement_date, statement_balance_cents: o.statement_balance_cents, document_id: o.document_id ?? null,
				created_by: user?.username ?? null, created_at: new Date(), finished_by: null, finished_at: null, reading: null, cleared: new Set() };
			recs.push(r);
			if (o.lines === undefined) return { ...detail(r), href: `/reconcile/${r.id}` };
			if (!Array.isArray(o.lines)) bad("lines must be a list");
			o.lines.forEach((l, i) => {
				if (!isDate(l?.date) || !Number.isSafeInteger(l?.amount_cents) || l.amount_cents === 0) bad(`lines[${i}] needs a date (YYYY-MM-DD) and amount_cents (whole cents, not 0)`);
			});
			const matched = [];
			const used = new Set();
			o.lines.forEach((l, i) => {
				const hit = (book.get(r.account_code) ?? [])
					.filter((b) => !used.has(b.transaction_id) && Number(b.amount_cents) === l.amount_cents && days(l.date) - days(b.entry_date) >= -5 && days(l.date) - days(b.entry_date) <= 60)
					.sort((x, y) => Math.abs(days(l.date) - days(x.entry_date)) - Math.abs(days(l.date) - days(y.entry_date)))[0];
				if (!hit) return;
				used.add(hit.transaction_id);
				r.cleared.add(hit.transaction_id);
				matched.push([hit.transaction_id, i]);
			});
			const hit = new Set(matched.map(([, i]) => i));
			r.reading = {
				read_at: new Date().toISOString(), model: "", period_start: o.period_start ?? null, end_date: o.statement_date, opening_balance_cents: o.opening_balance_cents ?? null,
				closing_balance_cents: Number(o.statement_balance_cents), adds_up: null, lines: o.lines.map((l) => ({ date: l.date, description: String(l.description ?? ""), amount_cents: l.amount_cents })),
				matched, unmatched: o.lines.map((_, i) => i).filter((i) => !hit.has(i)),
			};
			return { ...detail(r), href: `/reconcile/${r.id}` };
		},
		open: async (code) => {
			calls.push(["open", String(code)]);
			const r = recs.find((x) => x.account_code === String(code) && x.status === "open");
			return r ? { ...detail(r), href: `/reconcile/${r.id}` } : null;
		},
		list: async (code) => (calls.push(["list", String(code)]), sorted(code).map(row)),
	};
	return {
		api, calls, recs,
		/** A person presses Finish on Ledger's Reconcile page. */
		finish(id, by = "sam") {
			Object.assign(recs.find((r) => r.id === Number(id)), { status: "finished", finished_by: by, finished_at: new Date() });
		},
		/** A person deletes the reconciliation in Ledger. */
		remove(id) {
			recs.splice(recs.findIndex((r) => r.id === Number(id)), 1);
		},
	};
}

/** Ledger's Documents: add / ensure / get / read / update / remove / url, tags, extracted data. */
export function fakeDocuments(self = "categorizer") {
	const docs = new Map(); // id -> { id, kind, filename, data, source, ... }
	const tags = new Map(); // id -> [{ tag, note, module_id, set_by }]
	const extractions = new Map(); // id -> { data, text, module_id }
	const tagListeners = [];
	const calls = [];
	let next = 30;
	const must = (id) => {
		const d = docs.get(Number(id));
		if (!d) throw new HttpError(404, "no such document");
		return d;
	};
	const info = (d) => ({
		id: d.id, kind: d.kind, origin: d.origin, source: d.source, title: d.title ?? d.filename, filename: d.filename, content_type: d.content_type ?? "", size_bytes: d.data.length,
		account_code: d.account_code ?? null, account_name: null, reconciled: false, note: d.note ?? "", url: `/api/v1/documents/${d.id}/file`,
		tags: [...(tags.get(d.id) ?? [])],
		extracted: extractions.has(d.id) ? { module_id: extractions.get(d.id).module_id, keys: Object.keys(extractions.get(d.id).data), has_text: false, url: `/api/v1/documents/${d.id}/extracted` } : null,
	});
	const announce = (c) => {
		for (const fn of tagListeners) fn({ ...c });
	};
	const add = (d, _user, opts) => {
		calls.push(["add", d.filename, opts ?? null]);
		const sha = createHash("sha256").update(d.data).digest("hex");
		const dup = [...docs.values()].find((x) => x.sha === sha);
		if (dup) throw Object.assign(new HttpError(409, `this file is already here as "${dup.filename}" (document ${dup.id})`), { document_id: dup.id });
		const doc = { ...d, id: ++next, sha, source: self, origin: d.origin ?? "created" };
		docs.set(doc.id, doc);
		return info(doc);
	};
	const api = {
		maxBytes: 100 << 20,
		add: async (d, user, opts) => add(d, user, opts),
		ensure: async (d, user, opts) => {
			try {
				return { document: add(d, user, opts), added: true };
			} catch (err) {
				if (err.status !== 409) throw err;
				return { document: info(must(err.document_id)), added: false };
			}
		},
		get: async (id) => info(must(id)),
		read: async (id) => must(id).data,
		update: async (id, change) => (calls.push(["update", Number(id), change]), Object.assign(must(id), change), info(must(id))),
		remove: async (id) => {
			if (must(id).source !== self) throw new HttpError(403, "a module can only delete documents it added itself");
			calls.push(["remove", Number(id)]);
			docs.delete(Number(id));
		},
		url: (id) => `/api/v1/documents/${id}/file`,
		onAdded() {},
		extracted: async (id) => {
			must(id);
			const x = extractions.get(Number(id));
			return x ? { document_id: Number(id), data: structuredClone(x.data), text: x.text ?? null, module_id: x.module_id, keys: Object.keys(x.data) } : null;
		},
		setExtracted: async (id, x) => {
			must(id);
			calls.push(["setExtracted", Number(id), Object.keys(x.data ?? {})]);
			// Through JSON, as Ledger does: bigint cents become numbers, null keys are removed.
			const given = JSON.parse(JSON.stringify(x.data ?? {}, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));
			const data = { ...(x.replace ? {} : (extractions.get(Number(id))?.data ?? {})), ...given };
			for (const k of Object.keys(data)) if (data[k] === null) delete data[k];
			const first = !extractions.has(Number(id));
			extractions.set(Number(id), { data, text: x.text ?? extractions.get(Number(id))?.text ?? null, module_id: self });
			if (first) tags.set(Number(id), [...(tags.get(Number(id)) ?? []), { tag: "extracted", note: "", module_id: self, set_by: null }]);
			return api.extracted(id);
		},
		clearExtracted: async (id) => extractions.delete(Number(id)),
		tags: {
			standard: ["extracted", "posted", "paid", "billed", "overdue"],
			of: async (id) => (must(id), [...(tags.get(Number(id)) ?? [])]),
			set: async (id, tag, opts = {}, user) => {
				must(id);
				if (tag === "extracted") throw new HttpError(422, '"extracted" is set by saving what was read from the file');
				const list = (tags.get(Number(id)) ?? []).filter((t) => t.tag !== tag && !(tag === "paid" && t.tag === "overdue"));
				list.push({ tag, note: opts.note ?? "", module_id: self, set_by: user?.username ?? null });
				tags.set(Number(id), list);
				calls.push(["tag", Number(id), tag, opts.note ?? ""]);
				return list;
			},
			remove: async (id, tag) => {
				must(id);
				calls.push(["untag", Number(id), tag]);
				tags.set(Number(id), (tags.get(Number(id)) ?? []).filter((t) => t.tag !== tag));
				return tags.get(Number(id));
			},
			onChange: (fn) => tagListeners.push(fn),
		},
	};
	return {
		api, docs, tags, extractions, calls,
		/** A person (or another module) sets or removes a tag, as on Ledger's Documents page. */
		async outside(id, action, tag, { module_id = null, set_by = "sam" } = {}) {
			const list = (tags.get(Number(id)) ?? []).filter((t) => t.tag !== tag);
			if (action === "set") list.push({ tag, note: "", module_id, set_by });
			tags.set(Number(id), list);
			for (const fn of tagListeners) await fn({ document_id: Number(id), action, tag, module_id });
		},
		/** A document someone else filed. */
		put(d) {
			const doc = { origin: "imported", ...d, id: ++next, sha: createHash("sha256").update(d.data).digest("hex"), source: d.source ?? "user" };
			docs.set(doc.id, doc);
			return doc.id;
		},
		announce,
	};
}

/** The module's old storage: readable and removable, but put() answers 410 (Ledger 0.27.0). */
export function fakeStorage(initial = {}) {
	const stored = new Map(Object.entries(initial));
	const calls = [];
	return {
		stored, calls,
		api: {
			put: async (p) => {
				calls.push(["put", p]);
				throw new HttpError(410, "storage.put: modules keep no files of their own since Ledger 0.27.0");
			},
			get: async (p) => (stored.has(p) ? { path: p, data: stored.get(p), size: stored.get(p).length } : null),
			stat: async (p) => (stored.has(p) ? { path: p, size: stored.get(p).length } : null),
			list: async () => [...stored.keys()].map((p) => ({ path: p, size: stored.get(p).length })),
			remove: async (p) => (calls.push(["remove", p]), stored.delete(p)),
			url: (p) => `/api/v1/modules/categorizer/storage/${p}`,
		},
	};
}

/**
 * Registers the whole module on a fake ctx. answers: [[RegExp, (sql, params) => rows | { rows, rowCount }]].
 * more: other parts of ctx (entities, reconcile, ledgerVersion…), there from the start as the module
 * feature-detects them when it is registered.
 * → { call(route, { params, body, query, user }), ctx, documents, storage, sql, dashboard }
 */
export async function start({ answers = [], ledger = {}, llm = {}, documents = fakeDocuments(), storage = fakeStorage(), settings = {}, files = {}, more = {} } = {}) {
	const routes = new Map();
	const dashboard = [];
	const sql = [];
	const none = { rows: [], rowCount: 0 };
	const ctx = {
		id: "categorizer",
		name: "Auto sort",
		version: "0.0.0",
		ledgerVersion: "0.27.0",
		schema: "mod_categorizer",
		HttpError,
		response: (status, body) => ({ status, body }),
		log: { info() {}, warn() {}, error() {} },
		route: (method, path, handler) => routes.set(`${method} ${path}`, handler),
		db: {
			async query(text, params = []) {
				sql.push({ text, params });
				for (const [pattern, answer] of answers) {
					if (!pattern.test(text)) continue;
					const r = await answer(text, params);
					return Array.isArray(r) ? { rows: r, rowCount: r.length } : (r ?? none);
				}
				return none;
			},
		},
		settings: { get: async () => ({ ...settings }), set: async (v) => void Object.assign(settings, v), onChange() {} },
		llm: { status: async () => ({ configured: false, allowed: false }), json: async () => { throw new HttpError(409, "not set up"); }, ...llm },
		ledger: { listAccounts: async () => [], ...ledger },
		dashboard: Object.fromEntries(["notify", "todo", "complete", "remove"].map((name) => [name, async (...args) => dashboard.push([name, ...args])])),
		orgs: { forEach: async (fn) => fn({ id: 1 }), current: async () => ({ id: 1, name: "Main", kind: "business" }), list: async () => [] },
		files: { onReceive() {}, inbox: async () => [], outbox: async () => [], targets: () => [], ...files },
		mail: { status: async () => ({ connected: false, kind: null, account: null, canRead: false, canSend: false }) },
		search: { provide() {} },
		documents: documents.api,
		storage: storage.api,
		// Anything else a test's Ledger has (entities, reconcile, a newer ledgerVersion…).
		...more,
	};
	await register(ctx);
	// Startup work that isn't awaited (moving old files, clean-up) settles before the test goes on.
	await new Promise((r) => setTimeout(r, 20));
	const call = (route, { params = {}, body, query = "", user = { username: "pat", role: "bookkeeper" } } = {}) => {
		const handler = routes.get(route);
		if (!handler) throw new Error(`no route ${route}`);
		return handler({ params, body, query: new URLSearchParams(query), user });
	};
	return { call, ctx, documents, storage, sql, dashboard, routes };
}

/**
 * ctx.bills as Ledger 0.39.0 has it (backend/src/bills.ts): a bill is one entry (its lines debited,
 * the vendor's own account credited, made by vendors.account), its number unique per vendor among
 * bills that aren't void, changes to lines, vendor and date refused once something is paid, void
 * refused while payments count. onChange listeners hear every change, with the module that made it.
 * paidCents: Map bill id → cents paid (what linked payments would say). → { api, bills, calls,
 * paid, byPerson(action, id, change) }: byPerson is what a person does on Ledger's Bills page.
 */
export function fakeBills(vendors, chart = []) {
	const bills = [];
	const calls = [];
	const listeners = [];
	const paid = new Map();
	let nextEntry = 900;
	const view = (b) => {
		const total = b.lines.reduce((t, l) => t + BigInt(l.amount_cents), 0n);
		const p = paid.get(b.id) ?? 0n;
		const status = b.void ? "void" : p >= total ? "paid" : p > 0n ? "partially_paid" : "open";
		return {
			id: b.id, vendor: { id: b.entity_id, name: vendors.entities.find((e) => e.id === b.entity_id)?.name ?? "" }, number: b.number, bill_date: b.bill_date, due_date: b.due_date ?? null,
			currency: b.currency, description: b.description, total_cents: total, paid_cents: p, left_cents: status === "void" || p >= total ? 0n : total - p, status, overdue: false,
			entry_id: b.entry_id, void_entry_id: b.void ? b.entry_id + 1000 : null, voided_by: b.voided_by ?? null, document_id: b.document_id ?? null, module_id: b.module_id,
			lines: b.lines.map((l, i) => ({ line_number: i + 1, account_code: l.account_code, account_name: chart.find((a) => a.code === l.account_code)?.name ?? "", amount_cents: BigInt(l.amount_cents), memo: l.memo ?? "" })),
			payments: [], href: `/bills/${b.id}`,
		};
	};
	const must = (id) => {
		const b = bills.find((x) => x.id === Number(id));
		if (!b) throw new HttpError(404, "Not found");
		return b;
	};
	const checkLines = (lines) => {
		if (!Array.isArray(lines) || lines.length === 0) throw new HttpError(422, "give at least one line");
		for (const l of lines) {
			const a = chart.find((x) => x.code === l.account_code);
			if (!a) throw new HttpError(422, `account ${l.account_code} does not exist`);
			if (a.entity || a.kind === "payable") throw new HttpError(422, "choose what the bill is for, not accounts payable or someone's own account");
		}
	};
	const announce = async (change) => {
		for (const fn of listeners) await fn(change);
	};
	const numberFree = (entity_id, number, except = null) => {
		const dup = number && bills.find((x) => !x.void && x.entity_id === entity_id && x.number.toLowerCase() === number.toLowerCase() && x.id !== except);
		if (dup) throw new HttpError(409, `this vendor already has a bill numbered "${number}" (bill ${dup.id})`);
	};
	const by = (module_id) => ({
		create: async (input, user) => {
			calls.push(["create", input, user?.username ?? null]);
			checkLines(input.lines);
			await vendors.api.get(input.entity_id);
			if (input.due_date && input.due_date < input.bill_date) throw new HttpError(422, "due_date must not be before the bill date");
			numberFree(input.entity_id, input.number ?? "");
			await vendors.api.account(input.entity_id, "vendor", input.currency ?? "CAD");
			const b = { ...input, id: bills.length + 1, number: input.number ?? "", currency: input.currency ?? "CAD", entry_id: ++nextEntry, module_id, lines: input.lines.map((l) => ({ ...l, amount_cents: BigInt(l.amount_cents) })) };
			bills.push(b);
			await announce({ bill_id: b.id, action: "created", entry_id: b.entry_id, module_id });
			return view(b);
		},
		get: async (id) => view(must(id)),
		list: async ({ entity_id, q, status = "all" } = {}) =>
			bills.map(view).filter((b) => (!entity_id || b.vendor.id === Number(entity_id)) && (!q || b.number.toLowerCase().includes(String(q).toLowerCase())) && (status === "all" || b.status === status)),
		update: async (id, change, user) => {
			calls.push(["update", Number(id), change, user?.username ?? null]);
			const b = must(id);
			if (b.void) throw new HttpError(409, `bill ${id} is void`);
			const vendorChanges = change.entity_id !== undefined && change.entity_id !== b.entity_id;
			if ((change.lines || vendorChanges || (change.bill_date && change.bill_date !== b.bill_date)) && (paid.get(b.id) ?? 0n) > 0n) throw new HttpError(409, `bill ${id} has payments`);
			if (change.lines) checkLines(change.lines);
			if (change.number !== undefined || vendorChanges) numberFree(change.entity_id ?? b.entity_id, change.number ?? b.number, b.id);
			// Lines added or taken away, or another vendor: Ledger posts the entry again.
			if (vendorChanges || (change.lines && change.lines.length !== b.lines.length)) b.entry_id = ++nextEntry;
			for (const k of ["entity_id", "number", "bill_date", "due_date", "description", "memo", "document_id"]) if (change[k] !== undefined) b[k] = change[k];
			if (change.lines) b.lines = change.lines.map((l) => ({ ...l, amount_cents: BigInt(l.amount_cents) }));
			await announce({ bill_id: b.id, action: "updated", entry_id: b.entry_id, module_id });
			return view(b);
		},
		void: async (id, opts = {}, user) => {
			calls.push(["void", Number(id), opts, user?.username ?? null]);
			const b = must(id);
			if (b.void) throw new HttpError(409, `bill ${id} is already void`);
			if ((paid.get(b.id) ?? 0n) > 0n) throw new HttpError(409, `bill ${id} has payments`);
			Object.assign(b, { void: true, voided_by: user?.username ?? null });
			await announce({ bill_id: b.id, action: "voided", entry_id: b.entry_id + 1000, module_id });
			return view(b);
		},
		pay: async () => {
			throw new HttpError(501, "not in the stand-in");
		},
		removePayment: async () => {
			throw new HttpError(501, "not in the stand-in");
		},
		onChange: (fn) => void listeners.push(fn),
	});
	const person = by(null);
	return {
		api: by("categorizer"),
		bills,
		calls,
		paid,
		/** A person on Ledger's Bills page: "update" (id, change) or "void" (id). */
		byPerson: (action, id, change = {}) => (action === "void" ? person.void(id, change, { username: "sam" }) : person[action](id, change, { username: "sam" })),
		/** A bill a person entered on Ledger's Bills page. */
		entered: (input) => person.create(input, { username: "sam" }),
	};
}
