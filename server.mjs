// Auto sort (module id "categorizer", formerly "LLM API"; since 0.17.0 also what the Import module, id "downloads",
// did): Ledger loads this file at startup and calls register(ctx).
// The module API is described in Ledger's docs/MODULE_LLM_CONTEXT.md. AI goes
// through Ledger's LLM API (ctx.llm, Settings → LLM API); options are the
// manifest's settings form (ctx.settings, the module's tab under Settings).
//
// Flow: upload a statement -> transactions are staged in this module's tables
// -> a background job asks the AI for an account per transaction -> you
// review on the module's page -> posting creates one journal entry per
// transaction through ctx.ledger.createJournalEntry and teaches a payee rule.
//
// Bills (lib/bill-routes.mjs): uploaded or sent by other modules, read by the
// LLM; transactions that pay them are matched before the LLM is asked.
// Journal matches (lib/journal-matches.mjs): staged rows, bills and receipts
// found in the journal, and the Auto sort button that asks the LLM.
// Linked payments (Ledger 0.33.0): the entry that pays a bill's entry is linked to it in Ledger
// (ctx.ledger.linkPayment), which shows the payments there and keeps the tag unpaid, partially_paid
// or paid on the bill's entry; the bill's status follows that tag. No line of an entry is moved.
// Tags (lib/tags.mjs, Ledger 0.23.0): a bill's entry carries vendor, paid and overdue; "paid" set by
// another module or a person makes the bill paid; rows are offered the tagged entries they could pay.
// Transfers (lib/transfer-sync.mjs): the two rows of a transfer between your
// own accounts are linked and posted as one entry.
//
// Files (Ledger 0.27.0): the module keeps none of its own. Every file, of any type, is one of
// Ledger's Documents (ctx.documents; lib/files.mjs) and tables keep its id. What a file is (posted,
// paid, overdue) is said with Ledger's tags on files (lib/doc-tags.mjs), and what was read out of
// it is kept with it by Ledger, so it is read once (lib/extraction.mjs).
// Inbox (lib/inbox.mjs, the Import module's part): files from the browser extension, email
// (lib/mail.mjs), a network scanner (lib/scanner-routes.mjs), a phone and uploads wait there until
// a person makes them a statement, a bill or a receipt, or sends them on.
// Hand-over (lib/adopt.mjs): the Import module's data, taken over once an admin says so.

import { createHash } from "node:crypto";
import { registerBills } from "./lib/bill-routes.mjs";
import { registerVendorStatements } from "./lib/vendor-statement-routes.mjs";
import { billInfoOf } from "./lib/bills.mjs";
import { registerRoot } from "./lib/root-routes.mjs";
import { moduleFiles } from "./lib/files.mjs";
import { markAmended, renameAccountCode } from "./lib/ledger-sync.mjs";
import { dashboard } from "./lib/dashboard.mjs";
import { registerTransfers } from "./lib/transfer-sync.mjs";
import { registerReceivedFiles } from "./lib/received-files.mjs";
import { registerDuplicates } from "./lib/duplicate-routes.mjs";
import { registerJournalMatches } from "./lib/journal-matches.mjs";
import { entryTags } from "./lib/tags.mjs";
import { documentTags } from "./lib/doc-tags.mjs";
import { MODULE_KEY, billInfoData, flippedData, parsedFromExtraction, statementData } from "./lib/extraction.mjs";
import { registerInbox } from "./lib/inbox.mjs";
import { registerScanner } from "./lib/scanner-routes.mjs";
import { registerAdoption } from "./lib/adopt.mjs";
import { registerTaxes } from "./lib/taxes.mjs";
import { shareOfLines } from "./lib/bills.mjs";
import { bankFirst, candidateAccounts, examplesFromEntries, pickable, proposeCode, suggest } from "./lib/categorize.mjs";
import { ParseError, parseAmount, parseDate, parseStatement, payeeKey } from "./lib/parse.mjs";

const MAX_CONTENT_CHARS = 1_000_000;
const DATE_ORDERS = ["auto", "mdy", "dmy"];
/** Settings this module kept in its own table before Ledger 0.10.0 (copied to ctx.settings once, then deleted). */
const OLD_SETTINGS = ["batch_size", "review_threshold", "ap_account"];

/** @param {import("../../backend/src/module-host.ts").ModuleContext} ctx */
export default async function register(ctx) {
	const T = (name) => `${ctx.schema}.${name}`;
	const q = (sql, params) => ctx.db.query(sql, params);
	const bad = (msg) => new ctx.HttpError(422, msg);
	const dash = dashboard(ctx);
	const files = moduleFiles(ctx, { q, T });
	// Ledger's shared tags on journal entries (0.23.0); does nothing on an older Ledger.
	const tags = entryTags(ctx, { q, T });
	// Ledger's tags on files (0.27.0): a bill's document is posted, paid or overdue as the bill is.
	const dtags = documentTags(ctx, { q, T });
	{
		// Wherever a bill's entry tags are brought in line, so are the tags on its document.
		const entrySync = tags.syncBill;
		tags.syncBill = async (b, user) => {
			const became = await entrySync(b, user);
			const also = await dtags.syncBill(became ? { ...b, status: became } : b, user).catch((err) => void ctx.log.warn("document tags not synced", { bill: String(b.id), err: String(err?.message || err) }));
			// Its document was tagged "paid" by someone else meanwhile: the bill is paid by tag, and so is its entry.
			if (also === "paid" && !became) await tags.paidByTag(b, user);
			return became ?? also ?? null;
		};
	}

	// -----------------------------------------------------------------------
	// Settings
	// -----------------------------------------------------------------------

	/** The options that matter for categorising, from the module's settings. */
	async function readSettings() {
		const v = await ctx.settings.get();
		const t = Number(v.review_threshold);
		const b = Number(v.batch_size);
		return {
			review_threshold: Number.isFinite(t) ? Math.min(Math.max(t, 0), 1) : 0.75,
			batch_size: Number.isFinite(b) ? Math.min(Math.max(Math.round(b), 1), 200) : 40,
		};
	}

	/** Ledger's LLM API for this module: a JSON call, and whether the connection for images reads PDFs and pictures. */
	async function ai() {
		const st = await ctx.llm.status();
		// PDFs and pictures go to Ledger's LLM connection for images. Any provider can be behind it
		// (Ledger 0.18.2): go by what status() says it reads, never by its name.
		return { llm: (req) => ctx.llm.json(req), readsPdf: st.readsPdf === true, readsImages: st.images?.configured === true, status: st };
	}

	// Journal entries link back to what they came from (Ledger 0.11.2), shown on the entry in Ledger.
	const txLink = (id, statementId, filename, description) => ({
		ref: `tx:${id}`,
		label: `${filename} · ${description}`.replace(/\s+/g, " ").trim().slice(0, 200),
		href: `/apps/${ctx.id}?statement=${statementId}`,
	});
	async function linkEntry(entryId, link, user) {
		try {
			await ctx.ledger.linkJournalEntry(entryId, link, user);
		} catch (err) {
			ctx.log.warn("journal entry link failed", { entry: String(entryId), ref: link.ref, err: String(err?.message || err) });
		}
	}

	/**
	 * Before Ledger 0.10.0 this module kept its options (and its own AI key and
	 * mail credentials) in mod_categorizer.settings. Copy the options that still
	 * exist to the module's settings (ctx.settings) once, and delete everything else there, keys included.
	 */
	async function migrateOldSettings() {
		const { rows } = await q(`SELECT key, value FROM ${T("settings")} WHERE key <> 'mail_state'`);
		if (rows.length === 0) return;
		const old = Object.fromEntries(rows.map((r) => [r.key, r.value]));
		const numbers = ["batch_size", "review_threshold"];
		const values = {};
		for (const k of OLD_SETTINGS) {
			if (old[k] === undefined) continue;
			values[k] = numbers.includes(k) ? Number(old[k]) : old[k];
		}
		for (const [k, v] of Object.entries(values)) {
			try {
				await ctx.settings.set({ [k]: v });
			} catch (err) {
				ctx.log.warn("old setting not copied", { key: k, err: String(err?.message || err) });
			}
		}
		await q(`DELETE FROM ${T("settings")} WHERE key <> 'mail_state'`);
		ctx.log.info("settings moved to the module's settings", { copied: Object.keys(values).join(","), removed: rows.length });
	}

	// -----------------------------------------------------------------------
	// Accounts and examples
	// -----------------------------------------------------------------------

	async function statementAccount(code) {
		const accounts = await ctx.ledger.listAccounts({ includeInactive: true });
		const account = accounts.find((a) => a.code === code);
		if (!account) throw bad(`no account with code ${JSON.stringify(code)}`);
		return { account, accounts };
	}

	async function loadRules() {
		const { rows } = await q(`SELECT payee_key, account_code, example, hits FROM ${T("rules")} ORDER BY updated_at DESC`);
		return rows;
	}

	async function examplesFor(account, candidates, rules) {
		const allowed = new Set(candidates.map((a) => a.code));
		const fromRules = rules.filter((r) => allowed.has(r.account_code)).slice(0, 30).map((r) => ({ description: r.example, account_code: r.account_code }));
		const entries = await ctx.ledger.listJournalEntries({ accountCode: account.code, limit: 300 });
		const seen = new Set(fromRules.map((e) => payeeKey(e.description)));
		const fromBooks = examplesFromEntries(entries, account.code, allowed).filter((e) => !seen.has(payeeKey(e.description)));
		return [...fromRules, ...fromBooks];
	}

	/** A dashboard notification per statement with transactions waiting to be posted; removed once none are left. */
	async function syncStatementNotice(id) {
		const key = `statement-${id}`;
		const { review_threshold } = await readSettings();
		const { rows } = await q(
			`SELECT s.filename, s.account_code, s.status, s.error,
			        count(t.id) FILTER (WHERE t.status = 'new')::int AS open,
			        count(t.id) FILTER (WHERE t.status = 'new' AND (COALESCE(t.chosen_code, t.suggested_code) IS NULL
			                            OR (t.chosen_code IS NULL AND COALESCE(t.confidence, 0) < $2)))::int AS review
			   FROM ${T("statements")} s LEFT JOIN ${T("transactions")} t ON t.statement_id = s.id
			  WHERE s.id = $1 GROUP BY s.id`,
			[id, review_threshold],
		);
		const s = rows[0];
		if (!s || (s.open === 0 && s.status !== "error")) return dash.remove(key, "notification");
		if (s.status === "error") {
			return dash.notify({ key, title: `${s.filename}: suggestions failed`.slice(0, 200), body: `${s.error ?? ""}\nRe-run them on the Statements tab.`.trim(), level: "danger", link: dash.link });
		}
		if (s.status === "needs_account") {
			return dash.notify({ key, title: `${s.filename}: choose its account`.slice(0, 200), body: `${s.open} transaction${s.open === 1 ? "" : "s"} from a statement are waiting. Choose which account the statement is for on the Statements tab.`, level: "warning", link: dash.link });
		}
		if (s.status === "queued" || s.status === "categorizing") return;
		await dash.notify({
			key,
			title: `${s.filename}: ${s.open} transaction${s.open === 1 ? "" : "s"} to post`.slice(0, 200),
			body: `${s.review > 0 ? `${s.review} need${s.review === 1 ? "s" : ""} review.` : "Every suggestion is confident."} Account ${s.account_code}.`,
			level: s.review > 0 ? "warning" : "info",
			link: dash.link,
		});
	}

	// -----------------------------------------------------------------------
	// Background categorisation (one statement at a time)
	// -----------------------------------------------------------------------

	let queue = Promise.resolve();
	const enqueue = (statementId, opts = {}) => {
		queue = queue
			.then(() => categorizeStatement(statementId, opts))
			.catch((err) => ctx.log.error("categorize failed", { statement: String(statementId), err: String(err?.message || err) }));
	};

	async function categorizeStatement(id, { all = false } = {}) {
		const { rows } = await q(`UPDATE ${T("statements")} SET status = 'categorizing', error = NULL WHERE id = $1 RETURNING account_code`, [id]);
		if (rows.length === 0) return;
		try {
			// Payments of known bills don't need the model.
			await bills.autoMatch();
			// Nor do deposits and payments of what another module tagged as owed (billed, overdue, a vendor's).
			await tags.matchPayables().catch((err) => ctx.log.warn("matching rows to tagged entries failed", { err: String(err?.message || err) }));
			const cfg = await readSettings();
			const { llm } = await ai();
			const { account, accounts } = await statementAccount(rows[0].account_code);
			const candidates = candidateAccounts(accounts, account);
			const rules = await loadRules();
			const examples = await examplesFor(account, candidates, rules);
			const { rows: txs } = await q(
				`SELECT id, tx_date::text AS date, description, memo, amount_cents FROM ${T("transactions")}
				  WHERE statement_id = $1 AND status = 'new' AND bill_id IS NULL AND pays_entry_id IS NULL AND transfer_tx_id IS NULL AND transfer_entry_id IS NULL
				    AND ($2 OR suggested_code IS NULL OR source = 'error')
				  ORDER BY line_no`,
				[id, all],
			);
			const started = Date.now();
			const out = await suggest({
				llm,
				statementAccount: account,
				candidates,
				examples,
				rules: new Map(rules.map((r) => [r.payee_key, r])),
				transactions: txs,
				batchSize: cfg.batch_size,
			});
			const ids = [...out.keys()].map(String);
			const v = [...out.values()];
			const proposals = proposedAccounts(v, accounts, account.currency);
			await q(
				`UPDATE ${T("transactions")} t
				    SET suggested_code = u.code, confidence = u.confidence, reason = u.reason, source = u.source, error = NULL,
				        new_account = u.new_account::jsonb
				   FROM unnest($1::bigint[], $2::text[], $3::real[], $4::text[], $5::text[], $6::text[]) AS u(id, code, confidence, reason, source, new_account)
				  WHERE t.id = u.id AND t.status = 'new'`,
				[ids, v.map((s) => proposals.codeFor(s)), v.map((s) => s.confidence), v.map((s) => s.reason), v.map((s) => s.source), v.map((s) => proposals.jsonFor(s))],
			);
			// Rows that are one side of a transfer between your own accounts.
			await transfers.matchTransfers();
			// The same transactions uploaded twice, or already in the journal.
			await duplicates.refresh().catch((err) => ctx.log.warn("duplicate check failed", { err: String(err?.message || err) }));
			const failed = v.filter((s) => s.source === "error");
			const error = failed.length > 0 ? `${failed.length} of ${v.length} transactions could not be categorised: ${failed[0].reason}` : null;
			await q(`UPDATE ${T("statements")} SET status = 'ready', error = $2, categorized_at = now() WHERE id = $1`, [id, error]);
			await syncStatementNotice(id);
			ctx.log.info("statement categorized", { statement: String(id), transactions: txs.length, failed: failed.length, ms: Date.now() - started });
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			await q(`UPDATE ${T("statements")} SET status = 'error', error = $2 WHERE id = $1`, [id, msg]);
			await syncStatementNotice(id);
			throw err;
		}
	}

	/**
	 * Accounts the model proposed creating. A proposal named like an existing account uses that account;
	 * the same name in one run gets one code; codes follow the chart's numbering (proposeCode).
	 */
	function proposedAccounts(results, accounts, currency) {
		const byName = new Map(accounts.filter((a) => a.is_active && a.currency === currency).map((a) => [a.name.trim().toLowerCase(), a]));
		const planned = new Map();
		const taken = new Set();
		const plan = (s) => {
			if (!s.newAccount) return null;
			const key = s.newAccount.name.toLowerCase();
			if (byName.has(key)) return { existing: byName.get(key).code };
			if (!planned.has(key)) {
				const code = proposeCode(accounts, s.newAccount.type, taken);
				taken.add(code);
				planned.set(key, { code, name: s.newAccount.name, type: s.newAccount.type, currency });
			}
			return planned.get(key);
		};
		return {
			codeFor: (s) => plan(s)?.existing ?? s.code,
			jsonFor: (s) => {
				const p = plan(s);
				return p && !p.existing ? JSON.stringify(p) : null;
			},
		};
	}

	/** Fingerprints identify a transaction across overlapping uploads (per account). */
	function fingerprintsOf(txs) {
		const occurrences = new Map();
		return txs.map((t) => {
			if (t.fitid) return createHash("sha256").update(`fitid|${t.fitid}`).digest("hex");
			const base = `${t.date}|${t.amount_cents}|${t.description.toUpperCase().replace(/\s+/g, " ")}`;
			const n = (occurrences.get(base) ?? 0) + 1;
			occurrences.set(base, n);
			return createHash("sha256").update(`${base}|${n}`).digest("hex");
		});
	}

	/**
	 * Read once (Ledger 0.27.0): the statement a file is, from what Ledger already keeps of the
	 * document (its extracted data: parsed here before, read by the AI and approved, or read by
	 * another module), else by parsing its text. text: the file's text, a function giving it, or null
	 * when it can't be parsed (a PDF). → parsed (fromExtraction: true when nothing was parsed), or
	 * null when there is nothing to go by. A file that isn't a statement answers 422.
	 */
	async function readStatement({ documentId = null, filename = "", dateOrder = "auto", text = null }) {
		if (documentId !== null && documentId !== undefined) {
			const x = await files.extractedOf(documentId);
			const p = parsedFromExtraction(x?.data);
			// A date order the person names now, other than the one it was parsed with, means: read it again.
			const usedOrder = x?.data?.[MODULE_KEY]?.date_order;
			if (p && (dateOrder === "auto" || !usedOrder || usedOrder === dateOrder)) return { ...p, fromExtraction: true, extracted: x.data };
		}
		if (text === null) return null;
		const content = typeof text === "function" ? await text() : text;
		try {
			return { ...parseStatement(content, { filename, dateOrder }), dateOrder };
		} catch (err) {
			if (err instanceof ParseError) throw bad(err.message);
			throw err;
		}
	}

	/**
	 * Saves what was read with the statement's document, for every module: what a parser read
	 * (CSV, OFX, QFX) straight away; what the AI read only once a person approved it (elsewhere).
	 * Read from the document's own extracted data, only the person's "flip signs" choice is noted.
	 */
	async function rememberStatement(documentId, parsed, { flip = false, account = null, hint = "", user } = {}) {
		if (documentId === null || documentId === undefined) return;
		if (parsed.fromExtraction) {
			const turned = flippedData(parsed.extracted, flip === true);
			if (turned) await files.saveExtracted(documentId, { data: turned }, user);
			return;
		}
		if (parsed.format === "pdf") return;
		const data = statementData(parsed, { flipped: flip === true, currency: account?.currency ?? "", accountHint: hint });
		data[MODULE_KEY].date_order = parsed.dateOrder ?? "auto";
		await files.saveExtracted(documentId, { data }, user);
	}

	/**
	 * A person approved a statement the AI read, or has dealt with every one of its lines (posted or
	 * skipped each): its reading is saved with the document. While lines are still waiting, nobody
	 * has looked at all of it, so it stays the AI's suggestion (opts.whenAllDealtWith).
	 */
	async function approveAiReading(statementId, user, opts = {}) {
		if (opts.whenAllDealtWith) {
			const { rows: open } = await q(`SELECT 1 FROM ${T("transactions")} WHERE statement_id = $1 AND status IN ('new', 'posting') LIMIT 1`, [String(statementId)]);
			if (open[0]) return false;
		}
		const { rows } = await q(
			`SELECT s.ai_reading, f.document_id FROM ${T("statements")} s LEFT JOIN ${T("statement_files")} f ON f.statement_id = s.id WHERE s.id = $1 AND s.ai_reading IS NOT NULL`,
			[String(statementId)],
		);
		if (!rows[0]) return false;
		if (rows[0].document_id == null || !(await files.saveExtracted(rows[0].document_id, { data: rows[0].ai_reading }, user))) return false;
		await q(`UPDATE ${T("statements")} SET ai_reading = NULL WHERE id = $1`, [String(statementId)]);
		return true;
	}

	/**
	 * Stages a parsed statement's transactions (from an upload or another module) and starts the
	 * suggestions. account: the statement account, or null when it isn't known yet (the statement
	 * then waits as 'needs_account' until someone chooses). Transactions already staged for the
	 * account are skipped. Returns { id, transactions, duplicates }; with no new transactions the
	 * statement isn't kept (id null).
	 */
	/**
	 * Transactions of a file that are already here on that account, for a person to confirm before
	 * staging it (the inbox): the same line uploaded before (its fingerprint), or another line with
	 * the same date and amount. { count, same, similar, total, statements: [{id, filename, n}],
	 * examples: [{ incoming, existing, same }] (at most 10) }.
	 */
	async function similarStatementRows(parsed, account, flip = false) {
		const txs = parsed.transactions.map((t) => ({ ...t, amount_cents: flip ? -BigInt(t.amount_cents) : BigInt(t.amount_cents) }));
		const empty = { count: 0, same: 0, similar: 0, total: txs.length, statements: [], examples: [] };
		if (txs.length === 0) return empty;
		const fps = fingerprintsOf(txs);
		const { rows } = await q(
			`SELECT t.id, t.statement_id, s.filename, t.tx_date::text AS date, t.description, t.amount_cents, t.status, t.fingerprint
			   FROM ${T("transactions")} t JOIN ${T("statements")} s ON s.id = t.statement_id
			  WHERE t.account_code = $1
			    AND (t.fingerprint = ANY($2::text[])
			         OR (t.tx_date, t.amount_cents) IN (SELECT d, a FROM unnest($3::date[], $4::bigint[]) AS u(d, a)))`,
			[account.code, fps, txs.map((t) => t.date), txs.map((t) => t.amount_cents.toString())],
		);
		if (rows.length === 0) return empty;
		const byFp = new Map(rows.map((r) => [r.fingerprint, r]));
		const byDateAmount = Map.groupBy(rows, (r) => `${r.date}|${r.amount_cents}`);
		const used = new Set();
		const found = [];
		txs.forEach((t, i) => {
			let existing = byFp.get(fps[i]);
			const same = !!existing;
			if (!existing) existing = (byDateAmount.get(`${t.date}|${t.amount_cents}`) ?? []).find((r) => !used.has(String(r.id)));
			if (!existing) return;
			used.add(String(existing.id));
			found.push({ same, incoming: { date: t.date, description: t.description, amount_cents: t.amount_cents.toString() }, existing: { id: existing.id, statement_id: existing.statement_id, filename: existing.filename, date: existing.date, description: existing.description, amount_cents: String(existing.amount_cents), status: existing.status } });
		});
		const statements = [...Map.groupBy(found, (x) => String(x.existing.statement_id))].map(([id, list]) => ({ id, filename: list[0].existing.filename, n: list.length })).sort((a, b) => b.n - a.n);
		const same = found.filter((x) => x.same).length;
		return { count: found.length, same, similar: found.length - same, total: txs.length, statements, examples: found.slice(0, 10) };
	}

	async function stageStatement(parsed, { filename, account, flip = false, uploadedBy, user, mail = null, source = mail ? "email" : "upload", guess = null, document = null, billInfo = null, aiReading = null, hint = "" }) {
		const txs = parsed.transactions.map((t) => ({ ...t, amount_cents: flip ? -t.amount_cents : t.amount_cents }));
		const code = account?.code ?? "";
		// What the statement says is owed, when the file or its reading already told (Create bill then needs no LLM).
		// An OFX balance is kept with the same signs as the transactions.
		const info =
			billInfo ??
			(parsed.balance ? billInfoOf({ balance_cents: flip ? -parsed.balance.amount_cents : parsed.balance.amount_cents, balance_date: parsed.balance.date }, parsed.format === "pdf" ? "pdf" : "ofx") : null);
		const { rows } = await q(
			`INSERT INTO ${T("statements")} (filename, account_code, format, uploaded_by, status, source, message_id, mail_from, mail_subject, source_key, account_guess, bill_info, ai_reading)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
			[
				(filename || `statement.${parsed.format}`).slice(0, 200),
				code,
				parsed.format,
				uploadedBy,
				account ? "queued" : "needs_account",
				source,
				mail?.messageId ?? null,
				(mail?.from ?? "").slice(0, 300),
				(mail?.subject ?? "").slice(0, 500),
				mail?.sourceKey ?? null,
				account ? null : guess,
				info ? JSON.stringify(info) : null,
				aiReading ? JSON.stringify(aiReading) : null,
			],
		);
		const id = rows[0].id;
		// The file itself is one of Ledger's Documents, whatever its type (under its account when that's
		// known, never a guess): document.documentId when it is one already (the inbox, another module),
		// else its bytes are filed now. statement_files keeps the document's id.
		let fileRef = { document_id: null, added: false };
		if (document) {
			const name = (filename || `statement.${parsed.format}`).slice(0, 200);
			try {
				fileRef = await files.saveStatementFile(
					id,
					document.documentId != null ? { filename: name, contentType: document.type, size: document.size, documentId: document.documentId } : { filename: name, contentType: document.type, data: document.data },
					{ account_code: code },
					user,
				);
			} catch (err) {
				await q(`DELETE FROM ${T("statements")} WHERE id = $1`, [id]);
				throw err;
			}
		}
		const { rowCount } = await q(
			`INSERT INTO ${T("transactions")} (statement_id, line_no, account_code, fingerprint, tx_date, description, memo, amount_cents, fitid)
			 SELECT $1, u.line_no, $2, u.fp, u.d, u.description, u.memo, u.amount, u.fitid
			   FROM unnest($3::int[], $4::text[], $5::date[], $6::text[], $7::text[], $8::bigint[], $9::text[])
			        AS u(line_no, fp, d, description, memo, amount, fitid)
			 ON CONFLICT (account_code, fingerprint) DO NOTHING`,
			[
				id,
				code,
				txs.map((t) => t.line),
				fingerprintsOf(txs),
				txs.map((t) => t.date),
				txs.map((t) => t.description.slice(0, 500)),
				txs.map((t) => (t.memo ?? "").slice(0, 500)),
				txs.map((t) => t.amount_cents.toString()),
				txs.map((t) => (t.fitid ?? "").slice(0, 100)),
			],
		);
		const duplicates = txs.length - rowCount;
		if (rowCount === 0) {
			await q(`DELETE FROM ${T("statements")} WHERE id = $1`, [id]);
			// Nothing new in it: a document filed just now for it goes again, unless something else here uses it.
			if (fileRef.added && (await files.removeDocumentIfUnused(fileRef.document_id))) return { id: null, transactions: 0, duplicates, document_id: null };
			await rememberStatement(fileRef.document_id, parsed, { flip, account, hint, user });
			return { id: null, transactions: 0, duplicates, document_id: fileRef.document_id };
		}
		await q(`UPDATE ${T("statements")} SET duplicates = $2 WHERE id = $1`, [id, duplicates]);
		// What was read is kept with the document, so no module reads the file again.
		await rememberStatement(fileRef.document_id, parsed, { flip, account, hint, user });
		// What the sending module said is owed isn't the AI's reading: it is kept with the document too.
		if (billInfo?.from === "module" && fileRef.document_id !== null) {
			const owed = billInfoData(billInfo);
			const have = (await files.extractedOf(fileRef.document_id))?.data?.[MODULE_KEY];
			if (owed) await files.saveExtracted(fileRef.document_id, { data: { ...owed.data, [MODULE_KEY]: { ...(have && typeof have === "object" ? have : {}), ...owed.mine } } }, user);
		}
		// A statement whose account is known is filed as that account's statement, where Reconcile picks it up.
		if (account && fileRef.document_id !== null) await files.updateDocument(fileRef.document_id, { kind: "statement", account_code: code }, { onlyOwn: false });
		if (account) enqueue(id);
		else await syncStatementNotice(id);
		ctx.log.info("statement staged", { statement: String(id), account: code || "(to choose)", source, transactions: rowCount, duplicates, by: uploadedBy, document: fileRef.document_id === null ? undefined : String(fileRef.document_id), read: parsed.fromExtraction ? "extracted data" : parsed.format });
		return { id, transactions: rowCount, duplicates, document_id: fileRef.document_id, from_extraction: parsed.fromExtraction === true };
	}

	/**
	 * Once per organization: the documents of bills and statements from before 0.17.0 get Ledger's
	 * file tags (posted, paid, overdue), as new ones do when they change. module_state remembers.
	 */
	async function tagOldDocuments() {
		if (!dtags.on) return 0;
		const { rows: done } = await q(`SELECT 1 FROM ${T("module_state")} WHERE key = 'file_tags_backfilled'`);
		if (done.length > 0) return 0;
		const { rows: billRows } = await q(
			`SELECT b.id, b.kind, b.status, b.due_date::text AS due_date, b.journal_entry_id, b.paid_entry_id, d.document_id
			   FROM ${T("bills")} b JOIN ${T("bill_documents")} d ON d.bill_id = b.id
			  WHERE d.document_id IS NOT NULL AND (b.status IN ('open', 'paid') OR COALESCE(b.journal_entry_id, b.paid_entry_id) IS NOT NULL) ORDER BY b.id`,
		);
		for (const b of billRows) await dtags.syncBill(b);
		const { rows: stRows } = await q(
			`SELECT f.statement_id FROM ${T("statement_files")} f WHERE f.document_id IS NOT NULL
			    AND EXISTS (SELECT 1 FROM ${T("transactions")} t WHERE t.statement_id = f.statement_id AND t.status = 'posted') ORDER BY f.statement_id`,
		);
		for (const r of stRows) await dtags.syncStatement(r.statement_id);
		await q(`INSERT INTO ${T("module_state")} (key, value) VALUES ('file_tags_backfilled', $1::jsonb) ON CONFLICT (key) DO NOTHING`, [JSON.stringify({ at: new Date().toISOString(), bills: billRows.length, statements: stRows.length })]);
		return billRows.length + stRows.length;
	}

	const requeue = async (ids) => {
		for (const sid of ids) {
			const { rowCount } = await q(`UPDATE ${T("statements")} SET status = 'queued' WHERE id = $1 AND status IN ('ready', 'error')`, [sid]);
			if (rowCount > 0) enqueue(sid);
		}
	};
	const taxes = registerTaxes(ctx, { q, T, bad });
	const billHelpers = { q, T, bad, ai, requeue, stageStatement, readStatement, settleFile: null, rowsChanged: null, txLink, files, tags, dtags, taxes };
	const bills = registerBills(ctx, billHelpers);
	// Vendors' statements of account (0.31.0): kept as what they are and reconciled in Ledger, never posted.
	billHelpers.vendorStatements = registerVendorStatements(ctx, billHelpers, bills);
	const transfers = registerTransfers(ctx, { q, T, bad, requeue });
	const duplicates = registerDuplicates(ctx, { q, T, bad, bills, transfers, syncStatementNotice, requeue, txLink, linkEntry });
	const journal = registerJournalMatches(ctx, { q, T, bad, ai, bills, duplicates, transfers, syncStatementNotice });
	registerRoot(ctx, { q, T, dash, syncStatementNotice, syncTodo: () => journal.syncTodo(), dtags, tags, bills });
	// A statement row was settled by a bill's entry, or released from it (the stand-in, lib/bill-routes.mjs):
	// the statement's notice, its document's "posted" tag and the matches still to review follow.
	billHelpers.rowsChanged = async (statementIds, user) => {
		for (const sid of new Set(statementIds.map(String))) {
			await syncStatementNotice(sid);
			await dtags.syncStatement(sid, user).catch((err) => ctx.log.warn("document tags not synced", { statement: sid, err: String(err?.message || err) }));
		}
		// The row's other side of a transfer was freed, or the row is back: transfers are looked at again.
		await transfers.matchTransfers().catch((err) => ctx.log.warn("transfers not matched", { err: String(err?.message || err) }));
		await journal.syncTodo().catch(() => {});
	};

	// A person renumbered an account (Ledger 0.19.3): Ledger has rewritten the columns it recognises; these follow.
	// It runs in that person's organization.
	if (typeof ctx.ledger.onAccountCodeChanged === "function") {
		ctx.ledger.onAccountCodeChanged((change) => renameAccountCode(q, T, change));
	}

	await migrateOldSettings().catch((err) => ctx.log.error("moving old settings failed", { err: String(err?.message || err) }));
	// Files an older version kept in the module's own storage (CSV and OFX statements, some pictures)
	// are filed in Ledger's Documents, in every organization, in the background: the module keeps no
	// files of its own (Ledger 0.27.0). Safe to run again; a file that can't be moved is tried next start.
	ctx.orgs
		.forEach(async (org) => {
			try {
				const r = await files.moveStorageToDocuments();
				if (r.moved || r.missing) ctx.log.info("files moved from the module's storage to Documents", { organization: org.id, ...r });
			} catch (err) {
				ctx.log.warn("moving files to Documents failed", { organization: org.id, err: String(err?.message || err) });
			}
			try {
				const n = await tagOldDocuments();
				if (n) ctx.log.info("documents of earlier bills and statements tagged", { organization: org.id, documents: n });
			} catch (err) {
				ctx.log.warn("tagging earlier documents failed", { organization: org.id, err: String(err?.message || err) });
			}
		})
		.catch((err) => ctx.log.warn("moving files to Documents failed", { err: String(err?.message || err) }));
	// The email checker is gone (0.6.0): forget its state and its error notice in every organization.
	await ctx.orgs
		.forEach(async () => {
			await q(`DELETE FROM ${T("settings")} WHERE key = 'mail_state'`);
			await dash.remove("mail-error", "notification");
			await bills.syncBillTodos();
		})
		.catch((err) => ctx.log.warn("email checker cleanup failed", { err: String(err?.message || err) }));

	// Bills approved before tags existed (Ledger 0.23.0) get theirs, once, in every organization; not awaited.
	if (tags.on) {
		ctx.orgs
			.forEach(async (org) => {
				const n = await tags.backfill();
				if (n) ctx.log.info("bill entries tagged", { organization: org.id, bills: n });
				const p = await tags.backfillPaymentVendors();
				if (p) ctx.log.info("bill payments tagged with their vendor", { organization: org.id, entries: p });
				// Payments recorded before 0.30.0 (or on a Ledger before 0.33.0) are linked to their bills'
				// entries in Ledger, once; nothing is posted, reversed or moved. The bills then follow Ledger's tag.
				const linked = await tags.backfillPayments();
				if (linked.bills || linked.payments) {
					ctx.log.info("earlier payments linked to their bills' entries in Ledger", { organization: org.id, ...linked });
					await bills.syncBillTodos();
				}
			})
			.catch((err) => ctx.log.warn("tagging bill entries failed", { err: String(err?.message || err) }));
	}

	// Resume work interrupted by a restart, in every organization's books (startup runs in the main
	// books otherwise). The categorising itself isn't awaited: register must finish quickly.
	let resumed = 0;
	await ctx.orgs.forEach(async () => {
		const { rows: unfinished } = await q(`SELECT id FROM ${T("statements")} WHERE status IN ('queued', 'categorizing') ORDER BY id`);
		for (const r of unfinished) enqueue(r.id);
		resumed += unfinished.length;
		await q(
			`UPDATE ${T("transactions")} SET status = 'new', error = 'interrupted while posting; check the journal for this transaction before posting it again'
			  WHERE status = 'posting'`,
		);
	});
	const received = registerReceivedFiles(ctx, { q, T, bills, approveAiReading });
	// Approving a bill, posting from a statement or discarding it settles the file it came from.
	bills.settleFile = billHelpers.settleFile = received.settle;

	// -----------------------------------------------------------------------
	// Routes: settings
	// -----------------------------------------------------------------------

	// GET /status: whether Ledger's LLM API is available to this module, for the page.
	// GET /counts: the numbers on the tabs. review: unposted statement lines that need a look (no
	// account, or a suggestion below the review threshold) and statements waiting for their account;
	// bills / receipts: ones still to review (status new); overdue: unpaid bills past their due date.
	ctx.route("GET", "/counts", async () => {
		const { review_threshold } = await readSettings();
		const { rows } = await q(
			`SELECT (SELECT count(*) FROM ${T("transactions")} t JOIN ${T("statements")} st ON st.id = t.statement_id AND st.status <> 'needs_account'
			          WHERE t.status = 'new' AND (COALESCE(t.chosen_code, t.suggested_code) IS NULL
			                 OR (t.chosen_code IS NULL AND COALESCE(t.confidence, 0) < $1)))::int
			      + (SELECT count(*) FROM ${T("statements")} s WHERE s.status IN ('needs_account', 'error'))::int AS review,
			        (SELECT count(*) FROM ${T("bills")} WHERE kind = 'bill' AND status = 'new')::int AS bills,
			        (SELECT count(*) FROM ${T("bills")} WHERE kind = 'receipt' AND status = 'new')::int AS receipts,
			        (SELECT count(*) FROM ${T("bills")} WHERE kind = 'bill' AND status IN ('new', 'open') AND due_date < current_date)::int AS overdue`,
			[review_threshold],
		);
		return rows[0];
	});

	ctx.route("GET", "/status", async (req) => {
		const [llm, cfg] = await Promise.all([ctx.llm.status(), readSettings()]);
		let { ap_account } = await ctx.settings.get();
		const chart = await ctx.ledger.listAccounts();
		// Vendors' own accounts (Ledger 0.31.0): a bill posted to the account tagged "Accounts payable" sits in its
		// vendor's account under it. An account chosen under Settings that isn't tagged keeps the bills itself.
		const chosen = String(ap_account ?? "").trim();
		// statement_bills: how Create bill on a statement posts: "standin" (Dr accounts payable as a stand-in / Cr
		// the vendor's own account; needs Ledger 0.32.0), else "clearing" (the module's clearing account).
		// statement_bill_links: how the payment on that account's statement is linked to such a bill: "entry" (the
		// row is posted as its own entry and linked; Ledger 0.33.0) or "move" (the stand-in line is moved; 0.32.x).
		// linked_payments: payments are linked to bills' entries in Ledger, which keeps unpaid / partially_paid / paid.
		// ledger_bills: approved bills are entered on Ledger's Bills page (Ledger 0.39.0, ctx.bills).
		const payables = { own_accounts: tags.ownAccounts, kept_in_chosen: tags.ownAccounts && chosen !== "" && chart.find((a) => a.code === chosen)?.kind !== "payable", statement_bills: bills.standinOn ? "standin" : "clearing", statement_bill_links: bills.standinOn ? bills.standinMode : null, linked_payments: tags.paymentsOn, ledger_bills: bills.ledgerBills };
		// None chosen: the accounts Ledger has tagged "Accounts payable" are used (Ledger 0.30.0).
		if (!chosen) ap_account = chart.filter((a) => a.kind === "payable").map((a) => a.code).join(", ");
		// Organizations (separate books): which one this request works in; the full list only for admins.
		const organization = await ctx.orgs.current();
		const organizations = req.user.role === "admin" ? await ctx.orgs.list() : [];
		const files_for_documents = await files.pendingInStorage();
		return { name: ctx.name, id: ctx.id, files_for_documents, llm, settings: { ...cfg, ap_account: String(ap_account ?? "") }, payables, role: req.user.role, username: req.user.username, root: req.user.root === true, ledger: ctx.ledgerVersion, version: ctx.version, organization, organizations };
	});

	// POST /documents/move: file what is still in the module's old storage in Ledger's Documents now
	// (it also happens by itself each time Ledger starts).
	ctx.route("POST", "/documents/move", async (req) => {
		const r = await files.moveStorageToDocuments(req.user);
		ctx.log.info("files moved to Documents", { ...r, by: req.user.username });
		return r;
	});

	// POST /sort-now: match bills, receipts and transfers to the statement transactions waiting to be
	// posted, and look for staged rows, bills and receipts already in the journal (no AI).
	ctx.route("POST", "/sort-now", async () => {
		const billMatches = await bills.autoMatch();
		const transferLinks = await transfers.matchTransfers();
		const found = await journal.refresh();
		// Rows that pay an entry another module tagged as owed (Ledger 0.23.0).
		const tagMatches = await tags.matchPayables();
		ctx.log.info("sort now", { bill_matches: billMatches, transfer_links: transferLinks, journal_matches: found, tag_matches: tagMatches });
		return { bill_matches: billMatches, transfer_links: transferLinks, journal_matches: found, tag_matches: tagMatches };
	});

	/**
	 * The debit lines for paying a split bill or receipt from this row: its lines, when the row books
	 * to the bill's own account (not payables). A row that pays only part of it books that share of
	 * each line, so that the bill's payments together book every line in full. Else null.
	 */
	async function splitLinesFor(billId, code, abs, txId) {
		const bill = await bills.getBill(String(billId)).catch(() => null);
		if (!bill || bill.ap_account || bill.journal_entry_id || code !== bill.account_code || bill.amount_cents == null) return null;
		const lines = await bills.linesOf(bill.id);
		const total = BigInt(bill.amount_cents);
		if (lines.length < 1 || total <= 0n || lines.reduce((s, l) => s + BigInt(l.amount_cents), 0n) !== total) return null;
		const before = (await bills.paidOf(bill.id, txId)).posted;
		const parts = shareOfLines(lines.map((l) => BigInt(l.amount_cents)), total, before, before + abs);
		if (!parts) return null;
		return lines
			.map((l, i) => ({ account_code: l.account_code, debit_cents: parts[i], credit_cents: 0n, memo: l.description.slice(0, 500) }))
			.filter((l) => l.debit_cents > 0n);
	}

	// POST /statements/:id/bill-draft {reread?}: what the statement says is owed, to edit and create as
	// a bill (no bill is saved here). Taken from what was already read (the PDF's reading, the OFX
	// balance, the sending module, an earlier draft) without the LLM; the LLM reads the statement only
	// when nothing was, or with reread: true.
	ctx.route("POST", "/statements/:id/bill-draft", async (req) => {
		const statement = await getStatement(req.params.id);
		const reread = req.body?.reread;
		if (reread !== undefined && typeof reread !== "boolean") throw bad("reread must be true or false");
		const { rows } = await q(`SELECT id FROM ${T("bills")} WHERE statement_id = $1 AND status <> 'ignored'`, [statement.id]);
		if (rows.length > 0) throw new ctx.HttpError(409, `this statement already has bill #${rows[0].id}`);
		return bills.statementBillDraft(statement, { reread: reread === true });
	});

	// -----------------------------------------------------------------------
	// Routes: accounts, rules
	// -----------------------------------------------------------------------

	ctx.route("GET", "/accounts", async () => {
		// Bank and credit card accounts first, then the rest in Ledger's order.
		const accounts = bankFirst((await ctx.ledger.listAccounts()).filter(pickable));
		return { data: accounts.map((a) => ({ code: a.code, name: a.name, type: a.type, currency: a.currency, kind: a.kind ?? null, parent_code: a.parent_code ?? null })) };
	});

	/**
	 * A bank or card account to create for a statement whose account isn't in the chart yet: named
	 * after the sender (or file) and the account number's last digits, a card if it says so.
	 */
	async function suggestStatementAccount(statement) {
		const accounts = await ctx.ledger.listAccounts({ includeInactive: true });
		const hint = String(statement.source_key ?? "").split("|")[1] ?? "";
		const display = /^\s*"?([^"<]+?)"?\s*</.exec(statement.mail_from ?? "")?.[1]?.trim();
		const domain = /@([a-z0-9-]+)\./i.exec(statement.mail_from ?? "")?.[1];
		const sender = String(statement.mail_from ?? "").startsWith("module:") ? "" : display || (domain ? domain.toUpperCase() : "");
		const base = sender || statement.filename.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").trim() || "Bank account";
		const card = /visa|master ?card|amex|american express|credit|card/i.test(`${statement.filename} ${statement.mail_subject ?? ""} ${statement.mail_from ?? ""}`);
		const type = card ? "liability" : "asset";
		const name = `${base}${card && !/card|visa|master|amex/i.test(base) ? " card" : ""}${hint && hint !== "-" ? ` ••${hint}` : ""}`.slice(0, 100);
		return { code: proposeCode(accounts, type), name, type, currency: "CAD" };
	}

	// POST /accounts {code, name, type, currency?, description?, transaction_ids?, proposal?}: creates an
	// account in Ledger (a suggested one, as edited), then books the given rows, or every unposted row
	// the AI proposed it for (proposal: the proposed name), to it.
	ctx.route("POST", "/accounts", async (req) => {
		const b = req.body ?? {};
		const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
		const code = str(b.code, 32);
		const name = str(b.name, 100);
		if (!code) throw bad("code is required");
		if (!name) throw bad("name is required");
		if (!["asset", "liability", "equity", "revenue", "expense"].includes(b.type)) throw bad("type must be asset, liability, equity, revenue or expense");
		const ids = Array.isArray(b.transaction_ids) ? b.transaction_ids.map(String) : [];
		if (ids.some((x) => !/^\d+$/.test(x)) || ids.length > 1000) throw bad("transaction_ids must be up to 1000 transaction ids");
		const proposal = str(b.proposal, 100);
		let currency = b.currency;
		if (currency === undefined && ids.length > 0) {
			const { rows } = await q(`SELECT account_code FROM ${T("transactions")} WHERE id = $1`, [ids[0]]);
			if (rows[0]?.account_code) currency = (await ctx.ledger.getAccount(rows[0].account_code).catch(() => null))?.currency;
		}
		currency ??= "CAD";
		if (!["CAD", "USD"].includes(currency)) throw bad("currency must be CAD or USD");
		if ((await ctx.ledger.listAccounts({ includeInactive: true })).some((a) => a.code === code)) throw new ctx.HttpError(409, `account ${code} already exists; choose another code`);
		const account = await ctx.ledger.createAccount({ code, name, type: b.type, currency, description: str(b.description, 500) });
		let assigned = 0;
		if (ids.length > 0 || proposal) {
			const { rowCount } = await q(
				`UPDATE ${T("transactions")} t SET chosen_code = $1, new_account = NULL
				  WHERE t.status = 'new' AND t.account_code <> $1
				    AND (t.id = ANY($2::bigint[]) OR ($3 <> '' AND lower(t.new_account->>'name') = lower($3) AND t.chosen_code IS NULL))`,
				[code, ids, proposal],
			);
			assigned = rowCount;
		}
		ctx.log.info("account created", { code, name, type: b.type, assigned, by: req.user.username });
		return ctx.response(201, { account: { code: account.code, name: account.name, type: account.type, currency: account.currency }, assigned });
	});

	ctx.route("GET", "/rules", async () => ({ data: await q(`SELECT payee_key, account_code, example, hits, updated_by, updated_at FROM ${T("rules")} ORDER BY payee_key`).then((r) => r.rows) }));

	ctx.route("DELETE", "/rules/:key", async (req) => {
		const { rowCount } = await q(`DELETE FROM ${T("rules")} WHERE payee_key = $1`, [req.params.key]);
		if (rowCount === 0) throw new ctx.HttpError(404, "no such rule");
	});

	// -----------------------------------------------------------------------
	// Routes: statements
	// -----------------------------------------------------------------------

	const STATEMENT_SELECT = `
		SELECT s.id, s.filename, s.account_code, s.format, s.status, s.error, s.duplicates, s.uploaded_by, s.created_at, s.categorized_at,
		       s.source, s.mail_from, s.mail_subject, s.source_key, s.account_guess,
		       count(t.id)::int AS total,
		       count(t.id) FILTER (WHERE t.status = 'posted')::int AS posted,
		       count(t.id) FILTER (WHERE t.status = 'skipped')::int AS skipped,
		       min(t.tx_date)::text AS first_date, max(t.tx_date)::text AS last_date
		  FROM ${T("statements")} s LEFT JOIN ${T("transactions")} t ON t.statement_id = s.id`;

	// GET /statements: what the Statements tab lists, in one answer. data: the statements of bank, card
	// and loan accounts (as before); vendor_statements: suppliers' statements of account (0.32.0; they
	// are kept with the bills, lib/vendor-statement-routes.mjs), each with the state of its
	// reconciliation read from Ledger; reconcile: whether this Ledger can reconcile one.
	ctx.route("GET", "/statements", async () => {
		const { rows } = await q(`${STATEMENT_SELECT} GROUP BY s.id ORDER BY s.id DESC LIMIT 200`);
		const vs = billHelpers.vendorStatements;
		return { data: rows, vendor_statements: await vs.list(), reconcile: vs.can() };
	});

	ctx.route("POST", "/statements", async (req) => {
		const b = req.body ?? {};
		const filename = typeof b.filename === "string" ? b.filename.trim().slice(0, 200) : "";
		if (typeof b.content !== "string" || b.content.trim() === "") throw bad("content (the statement file's text) is required");
		if (b.content.length > MAX_CONTENT_CHARS) throw bad("the file is too large; split it into smaller statements");
		if (typeof b.account_code !== "string" || b.account_code === "") throw bad("account_code (the bank or card account) is required");
		if (b.date_order !== undefined && !DATE_ORDERS.includes(b.date_order)) throw bad("date_order must be auto, mdy or dmy");
		if (b.flip_signs !== undefined && typeof b.flip_signs !== "boolean") throw bad("flip_signs must be true or false");
		const dateOrder = b.date_order ?? "auto";
		const { account } = await statementAccount(b.account_code);
		if (!account.is_active) throw bad(`account ${account.code} is inactive`);
		if (!pickable(account)) throw bad(account.entity ? `account ${account.code} is ${account.entity.name}'s own account; choose a bank or card account` : `account ${account.code} is a hidden or clearing account; choose a bank or card account`);

		// The file goes in Ledger's Documents first (any type since Ledger 0.27.0), as this account's
		// statement; what Ledger already keeps of it is used instead of parsing it again.
		const data = Buffer.from(b.content, "utf8");
		const name = filename || "statement.csv";
		const type = /\.(ofx|qfx|qbo)$/i.test(name) || /<OFX>|OFXHEADER/i.test(b.content.slice(0, 2000)) ? "application/x-ofx" : "text/csv";
		const doc = await files.fileDocument({ kind: "statement", filename: name, data, content_type: type, account_code: account.code }, req.user);
		let parsed;
		try {
			parsed = await readStatement({ documentId: doc.id, filename, dateOrder, text: b.content });
		} catch (err) {
			if (doc.added) await files.removeDocumentIfUnused(doc.id);
			throw err;
		}
		const r = await stageStatement(parsed, {
			filename: name,
			account,
			flip: b.flip_signs === true,
			uploadedBy: req.user.username,
			user: req.user,
			document: { documentId: doc.id, type, size: data.length },
		});
		if (r.transactions === 0) {
			if (doc.added) await files.removeDocumentIfUnused(doc.id);
			throw new ctx.HttpError(409, `all ${r.duplicates} transactions in this file were uploaded before`);
		}
		return ctx.response(201, { id: r.id, transactions: r.transactions, duplicates: r.duplicates, document_id: r.document_id, warnings: parsed.warnings.slice(0, 50) });
	});

	async function statementReconciled(id) {
		const { rows } = await q(`SELECT document_id FROM ${T("statement_files")} WHERE statement_id = $1 AND document_id IS NOT NULL`, [id]);
		if (!rows.length || typeof ctx.documents?.get !== "function") return false;
		try {
			return (await ctx.documents.get(rows[0].document_id))?.reconciled === true;
		} catch {
			return false; // gone from Documents (or a restore left it out)
		}
	}

	async function getStatement(id) {
		if (!/^\d+$/.test(id)) throw new ctx.HttpError(404, "no such statement");
		const { rows } = await q(`${STATEMENT_SELECT} WHERE s.id = $1 GROUP BY s.id`, [id]);
		if (rows.length === 0) throw new ctx.HttpError(404, "no such statement");
		return rows[0];
	}

	ctx.route("GET", "/statements/:id", async (req) => {
		const statement = await getStatement(req.params.id);
		const { rows } = await q(
			`SELECT t.id, t.line_no, t.tx_date::text AS date, t.description, t.memo, t.amount_cents, t.fitid, t.suggested_code, t.confidence, t.reason, t.source,
			        t.chosen_code, COALESCE(t.chosen_code, t.suggested_code) AS account_code, t.status, t.journal_entry_id, t.error, t.posted_by, t.posted_at,
			        t.new_account, t.duplicate_of, t.duplicate_entry_id, t.pays_entry_id,
			        t.bill_id, b.vendor AS bill_vendor, b.status AS bill_status,
			        COALESCE(t.standin_bill_id, (SELECT sb.id FROM ${T("bills")} sb WHERE sb.standin_tx_id = t.id LIMIT 1)) AS standin_bill_id, (t.standin_bill_id IS NOT NULL) AS standin_own_entry,
			        t.transfer_tx_id, t.transfer_entry_id, o.account_code AS transfer_account, o.tx_date::text AS transfer_date,
			        o.description AS transfer_description, o.status AS transfer_status, o.statement_id AS transfer_statement_id
			   FROM ${T("transactions")} t LEFT JOIN ${T("bills")} b ON b.id = t.bill_id
			   LEFT JOIN ${T("transactions")} o ON o.id = t.transfer_tx_id
			  WHERE t.statement_id = $1 ORDER BY t.line_no, t.id`,
			[statement.id],
		);
		const { review_threshold } = await readSettings();
		// Card exports that show purchases as positive: offered as "flip signs" when choosing a card account.
		const flip_hint = statement.format === "csv" && rows.length > 0 && rows.filter((t) => t.amount_cents > 0n).length / rows.length > 0.6;
		const suggested_account = statement.status === "needs_account" ? await suggestStatementAccount(statement) : null;
		const { rows: made } = await q(`SELECT id, status FROM ${T("bills")} WHERE statement_id = $1 AND status <> 'ignored' ORDER BY id LIMIT 1`, [statement.id]);
		statement.bill_id = made[0]?.id ?? null;
		const { rows: docs } = await q(`SELECT document_id FROM ${T("statement_files")} WHERE statement_id = $1`, [statement.id]);
		statement.has_document = docs.length > 0;
		// The file in Ledger's Documents: where it opens, and Ledger's tags on it (posted, extracted, …).
		statement.document_id = docs[0]?.document_id ?? null;
		statement.document_url = await files.statementFileUrl(statement.id);
		statement.document_tags = statement.document_id === null ? [] : ((await dtags.of(statement.document_id)) ?? []).map((t) => ({ tag: t.tag, note: t.note, module_id: t.module_id, set_by: t.set_by }));
		// Ledger 0.19.4: a statement filed in Documents says whether an account has been reconciled against it.
		statement.reconciled = await statementReconciled(statement.id);
		// Ledger 0.19.5: a person may have changed a posted entry's amounts since; show both, overwrite neither.
		await markAmended(ctx, rows, statement.account_code);
		// A row that pays an invoice or a bill is booked to the customer's or vendor's own account
		// (Ledger 0.31.0). Those aren't in the account pickers, so the page gets their names here.
		const used = new Set(rows.map((t) => t.account_code).filter(Boolean));
		const own_accounts = used.size === 0 ? [] : (await ctx.ledger.listAccounts({ includeInactive: true })).filter((a) => a.entity && used.has(a.code)).map((a) => ({ code: a.code, name: a.name, type: a.type, currency: a.currency }));
		return { statement, transactions: rows, review_threshold, flip_hint, suggested_account, own_accounts };
	});

	ctx.route("POST", "/statements/:id/categorize", async (req) => {
		const statement = await getStatement(req.params.id);
		if (statement.status === "categorizing" || statement.status === "queued") throw new ctx.HttpError(409, "this statement is already being categorised");
		if (statement.status === "needs_account") throw new ctx.HttpError(409, "choose the statement's account first");
		await q(`UPDATE ${T("statements")} SET status = 'queued' WHERE id = $1`, [statement.id]);
		enqueue(statement.id, { all: req.body?.all === true });
		return ctx.response(202, { id: statement.id, status: "queued" });
	});

	// POST /statements/:id/account {account_code, flip_signs?}: choose (or change) the account of a
	// statement with nothing posted yet. For a statement from another module (or, before 0.6.0, email), the choice is remembered for
	// that sender and account number, so its next statements go there by themselves.
	ctx.route("POST", "/statements/:id/account", async (req) => {
		const statement = await getStatement(req.params.id);
		const b = req.body ?? {};
		if (typeof b.account_code !== "string" || b.account_code === "") throw bad("account_code is required");
		if (b.flip_signs !== undefined && typeof b.flip_signs !== "boolean") throw bad("flip_signs must be true or false");
		if (statement.posted > 0) throw new ctx.HttpError(409, "some transactions are already posted; the account can't change now");
		if (statement.status === "categorizing" || statement.status === "queued") throw new ctx.HttpError(409, "wait until the suggestions are done");
		const { account } = await statementAccount(b.account_code);
		if (!account.is_active || !["asset", "liability"].includes(account.type)) throw bad("choose an active bank (asset) or card (liability) account");
		if (!pickable(account)) throw bad(account.entity ? `account ${account.code} is ${account.entity.name}'s own account; choose a bank or card account` : `account ${account.code} is a hidden or clearing account; choose a bank or card account`);
		const flip = b.flip_signs === true;
		// Rows this account already has (from an earlier upload) are dropped, as at upload.
		const { rows: dupes } = await q(
			`DELETE FROM ${T("transactions")} t WHERE t.statement_id = $1 AND t.status <> 'posted'
			    AND EXISTS (SELECT 1 FROM ${T("transactions")} o WHERE o.account_code = $2 AND o.fingerprint = t.fingerprint AND o.id <> t.id)
			  RETURNING t.id`,
			[statement.id, account.code],
		);
		await q(
			`UPDATE ${T("transactions")} SET account_code = $2, amount_cents = CASE WHEN $3 THEN -amount_cents ELSE amount_cents END,
			        suggested_code = NULL, confidence = NULL, reason = '', source = '', bill_id = NULL, split_cents = NULL, split_account_code = NULL, pays_entry_id = NULL, transfer_tx_id = NULL, transfer_entry_id = NULL, error = NULL
			  WHERE statement_id = $1 AND status <> 'posted'`,
			[statement.id, account.code, flip],
		);
		const { rows } = await q(
			`UPDATE ${T("statements")} SET account_code = $2, status = 'queued', error = NULL, duplicates = duplicates + $3 WHERE id = $1 RETURNING source_key`,
			[statement.id, account.code, dupes.length],
		);
		if (rows[0]?.source_key) {
			await q(
				`INSERT INTO ${T("statement_sources")} (source_key, account_code, flip_signs, updated_by) VALUES ($1, $2, $3, $4)
				 ON CONFLICT (source_key) DO UPDATE SET account_code = EXCLUDED.account_code, flip_signs = EXCLUDED.flip_signs, updated_by = EXCLUDED.updated_by, updated_at = now()`,
				[rows[0].source_key, account.code, flip, req.user.username],
			);
		}
		// The statement's document follows: it is this account's statement, and "flip signs" turns round what is kept of it.
		const docId = await files.statementDocumentId(statement.id);
		if (docId !== null) {
			await files.updateDocument(docId, { kind: "statement", account_code: account.code }, { onlyOwn: false });
			if (flip) {
				const x = await files.extractedOf(docId);
				const turned = x?.data ? flippedData(x.data, x.data[MODULE_KEY]?.flipped !== true) : null;
				if (turned) await files.saveExtracted(docId, { data: turned }, req.user);
			}
		}
		if (flip) {
			const { rows: kept } = await q(`SELECT ai_reading FROM ${T("statements")} WHERE id = $1 AND ai_reading IS NOT NULL`, [statement.id]);
			const turned = kept[0] ? flippedData(kept[0].ai_reading, kept[0].ai_reading[MODULE_KEY]?.flipped !== true) : null;
			if (turned) await q(`UPDATE ${T("statements")} SET ai_reading = $2 WHERE id = $1`, [statement.id, JSON.stringify({ ...kept[0].ai_reading, ...turned })]);
		}
		const { rows: left } = await q(`SELECT count(*)::int AS n FROM ${T("transactions")} WHERE statement_id = $1`, [statement.id]);
		if (left[0].n === 0) {
			await q(`DELETE FROM ${T("statements")} WHERE id = $1`, [statement.id]);
			await syncStatementNotice(statement.id);
			return { id: statement.id, removed: true, duplicates: dupes.length };
		}
		enqueue(statement.id);
		return { id: statement.id, account_code: account.code, duplicates: dupes.length };
	});

	ctx.route("DELETE", "/statements/:id", async (req) => {
		const statement = await getStatement(req.params.id);
		// Posted rows stay so their fingerprints keep blocking duplicate uploads.
		await q(`DELETE FROM ${T("transactions")} WHERE statement_id = $1 AND status <> 'posted'`, [statement.id]);
		if (statement.posted === 0) await bills.settleFile?.({ statementId: statement.id }, "rejected", `discarded in ${ctx.name} by ${req.user.username}`, req.user.username);
		const { rows: left } = await q(`SELECT 1 FROM ${T("transactions")} WHERE statement_id = $1 LIMIT 1`, [statement.id]);
		if (left.length === 0) {
			// The statement goes (nothing of it was posted): so does its file.
			await files.removeStatementFile(statement.id);
			await q(`DELETE FROM ${T("statements")} WHERE id = $1`, [statement.id]);
		} else await dtags.syncStatement(statement.id, req.user); // what is left of it is posted
		await syncStatementNotice(statement.id);
		// Auto sort's matches for the rows that went are no longer to review.
		await journal.syncTodo();
	});

	/** Why a staged statement can't become a vendor's statement of account (it posted, merged or linked something). null: it can. */
	async function notAVendorStatementWhy(statement) {
		if (statement.status === "categorizing" || statement.status === "queued") return "wait until the suggestions are done";
		const n = (k, one, many) => `${k} of its transactions ${k === 1 ? one : many}`;
		const { rows } = await q(
			`SELECT count(*) FILTER (WHERE t.status IN ('posting', 'posted'))::int AS posted,
			        count(*) FILTER (WHERE t.status = 'merged')::int AS merged,
			        (SELECT count(*)::int FROM ${T("transactions")} o WHERE o.statement_id <> $1 AND o.duplicate_of IN (SELECT id FROM ${T("transactions")} WHERE statement_id = $1)) AS merged_in,
			        min(t.line_no) FILTER (WHERE t.bill_id IS NOT NULL AND t.chosen_code IS NOT NULL) AS linked_line,
			        min(t.bill_id) FILTER (WHERE t.bill_id IS NOT NULL AND t.chosen_code IS NOT NULL) AS linked_bill,
			        min(t.line_no) FILTER (WHERE EXISTS (SELECT 1 FROM ${T("transaction_splits")} x WHERE x.transaction_id = t.id)) AS split_line
			   FROM ${T("transactions")} t WHERE t.statement_id = $1`,
			[statement.id],
		);
		const c = rows[0];
		if (c.posted > 0) return `${n(c.posted, "is", "are")} posted${statement.account_code ? ` to ${statement.account_code}` : ""}; a statement that has posted something stays that account's statement`;
		if (c.merged > 0) return `${n(c.merged, "is", "are")} merged as ${c.merged === 1 ? "a duplicate" : "duplicates"}; unmerge ${c.merged === 1 ? "it" : "them"} first (Show: Merged duplicates)`;
		if (c.merged_in > 0) return `${c.merged_in} transaction${c.merged_in === 1 ? "" : "s"} of another statement ${c.merged_in === 1 ? "is" : "are"} merged into this one as ${c.merged_in === 1 ? "a duplicate" : "duplicates"}; unmerge ${c.merged_in === 1 ? "it" : "them"} first`;
		if (c.linked_line != null) return `line ${c.linked_line} is linked to bill #${c.linked_bill} as its payment; unlink it first (Not this one)`;
		if (c.split_line != null) return `line ${c.split_line} is split between a bill and other accounts; unlink it from the bill first`;
		const { rows: made } = await q(`SELECT id FROM ${T("bills")} WHERE statement_id = $1 AND status <> 'ignored' ORDER BY id LIMIT 1`, [statement.id]);
		if (made.length > 0) return `bill #${made[0].id} was made from this statement (Create bill); delete that bill first`;
		return null;
	}

	// POST /statements/:id/vendor-statement {vendor, currency?}: a person says a statement staged for a
	// bank or card account is really a vendor's statement of account (0.32.0). Only while nothing of it
	// is posted, merged or linked by hand (409 with the reason). Its rows become the vendor statement's
	// lines, its document goes with it, the staged statement is removed (as Discard does: what was only
	// offered for its rows is free again), and nothing is posted. Answers like GET /vendor-statements/:id.
	ctx.route("POST", "/statements/:id/vendor-statement", async (req) => {
		const statement = await getStatement(req.params.id);
		const b = req.body ?? {};
		if (typeof b.vendor !== "string" || b.vendor.trim() === "" || b.vendor.length > 200) throw bad("vendor (whose statement of account this is) is required, at most 200 characters");
		if (b.currency !== undefined && !["CAD", "USD"].includes(b.currency)) throw bad("currency must be CAD or USD");
		const why = await notAVendorStatementWhy(statement);
		if (why) throw new ctx.HttpError(409, `This statement can't become a vendor's statement: ${why}.`);
		const vs = billHelpers.vendorStatements;
		const account = statement.account_code ? (await ctx.ledger.listAccounts({ includeInactive: true })).find((a) => a.code === statement.account_code) : null;
		const { rows: txs } = await q(
			`SELECT tx_date::text AS date, CASE WHEN memo <> '' AND memo <> description THEN description || ' ' || memo ELSE description END AS description, amount_cents
			   FROM ${T("transactions")} WHERE statement_id = $1 ORDER BY line_no, id`,
			[statement.id],
		);
		const { rows: file } = await q(`SELECT document_id, file_name, content_type, size_bytes FROM ${T("statement_files")} WHERE statement_id = $1`, [statement.id]);
		const id = await vs.fromStatement(
			{ vendor: b.vendor.trim(), currency: b.currency ?? account?.currency, source: statement.source, mail_from: statement.mail_from, mail_subject: statement.mail_subject, filename: statement.filename, account_label: account ? `${account.code} ${account.name}` : "" },
			txs,
			file[0] ?? null,
			req.user,
		);
		// What pointed at the staged statement points at what it is now: the inbox file, a file another module sent.
		await q(`UPDATE ${T("inbox_files")} SET statement_id = NULL, bill_id = $2, sent_to = $3, sent_link = $4, updated_at = now() WHERE statement_id = $1`, [
			statement.id,
			id,
			`Vendor statement #${id} (${b.vendor.trim()})`.slice(0, 200),
			`/apps/${ctx.id}?bill=${id}`,
		]);
		await q(`UPDATE ${T("received_files")} SET statement_id = NULL, bill_id = $2, outcome = 'vendor_statement' WHERE statement_id = $1`, [statement.id, id]);
		// The staged statement goes, with its rows (none posted) and what was offered for them; its document stays, with the vendor statement.
		await q(`DELETE FROM ${T("statements")} WHERE id = $1`, [statement.id]);
		await syncStatementNotice(statement.id);
		await transfers.matchTransfers().catch((err) => ctx.log.warn("transfers not matched", { err: String(err?.message || err) }));
		await bills.autoMatch().catch((err) => ctx.log.warn("bills not matched", { err: String(err?.message || err) }));
		await journal.syncTodo().catch(() => {});
		ctx.log.info("statement made a vendor statement", { statement: String(statement.id), vendor_statement: String(id), lines: txs.length, by: req.user.username });
		return vs.detail(id);
	});

	// -----------------------------------------------------------------------
	// Routes: reviewing transactions
	// -----------------------------------------------------------------------

	async function updateTransactions(ids, b) {
		if (!Array.isArray(ids) || ids.length === 0 || ids.length > 5000 || !ids.every((x) => /^\d+$/.test(String(x)))) throw bad("ids must be a list of transaction ids");
		const sets = [];
		const params = [ids.map(String)];
		if (b.account_code !== undefined) {
			if (b.account_code !== null && typeof b.account_code !== "string") throw bad("account_code must be a string or null");
			if (b.account_code) {
				const accounts = (await ctx.ledger.listAccounts()).filter(pickable);
				if (!accounts.some((a) => a.code === b.account_code)) throw bad(`no active account with code ${JSON.stringify(b.account_code)} to choose`);
				const { rows: own } = await q(`SELECT 1 FROM ${T("transactions")} WHERE id = ANY($1::bigint[]) AND account_code = $2 LIMIT 1`, [ids.map(String), b.account_code]);
				if (own.length > 0) throw bad(`${b.account_code} is the statement's own account; choose the account on the other side`);
			}
			params.push(b.account_code || null);
			sets.push(`chosen_code = $${params.length}`);
		}
		if (b.status !== undefined) {
			if (b.status !== "new" && b.status !== "skipped") throw bad('status must be "new" or "skipped"');
			params.push(b.status);
			sets.push(`status = $${params.length}`);
		}
		if (sets.length === 0) throw bad("nothing to change: give account_code and/or status");
		const { rows, rowCount } = await q(
			`UPDATE ${T("transactions")} SET ${sets.join(", ")}, error = NULL WHERE id = ANY($1::bigint[]) AND status IN ('new', 'skipped') RETURNING statement_id`,
			params,
		);
		if (b.account_code !== undefined || b.status !== undefined) await transfers.matchTransfers();
		for (const sid of new Set(rows.map((r) => r.statement_id))) await syncStatementNotice(sid);
		if (b.status !== undefined) await journal.syncTodo();
		return { updated: rowCount };
	}

	// POST /transactions/:id/not-paying: the row doesn't pay the tagged entry it was offered (not offered again).
	ctx.route("POST", "/transactions/:id/not-paying", async (req) => {
		if (!/^\d+$/.test(req.params.id)) throw new ctx.HttpError(404, "no such transaction");
		const statementId = await tags.forget(req.params.id, { rejected: true });
		if (statementId === null) throw new ctx.HttpError(409, "this row isn't matched to an entry it pays");
		await requeue([statementId]);
		await syncStatementNotice(statementId);
		return { id: req.params.id, pays_entry_id: null };
	});

	ctx.route("PATCH", "/transactions/:id", async (req) => updateTransactions([req.params.id], req.body ?? {}));
	ctx.route("POST", "/transactions/bulk", async (req) => updateTransactions(req.body?.ids, req.body ?? {}));

	// -----------------------------------------------------------------------
	// Routes: posting to the journal
	// -----------------------------------------------------------------------

	async function learn(description, code, username) {
		const key = payeeKey(description);
		if (key === "") return;
		await q(
			`INSERT INTO ${T("rules")} (payee_key, account_code, example, hits, updated_by) VALUES ($1, $2, $3, 1, $4)
			 ON CONFLICT (payee_key) DO UPDATE
			    SET hits = CASE WHEN ${T("rules")}.account_code = EXCLUDED.account_code THEN ${T("rules")}.hits + 1 ELSE 1 END,
			        account_code = EXCLUDED.account_code, example = EXCLUDED.example, updated_by = EXCLUDED.updated_by, updated_at = now()`,
			[key, code, description.slice(0, 200), username],
		);
	}

	ctx.route("POST", "/statements/:id/post", async (req) => {
		const statement = await getStatement(req.params.id);
		const only = req.body?.ids;
		if (only !== undefined && (!Array.isArray(only) || !only.every((x) => /^\d+$/.test(String(x))))) throw bad("ids must be a list of transaction ids");
		const { rows } = await q(
			`SELECT id FROM ${T("transactions")}
			  WHERE statement_id = $1 AND status = 'new' AND COALESCE(chosen_code, suggested_code) IS NOT NULL
			    AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))
			  ORDER BY tx_date, line_no`,
			[statement.id, only === undefined ? null : only.map(String)],
		);
		const results = { posted: 0, already_recorded: 0, failed: [] };
		const otherStatements = new Set();
		for (const { id } of rows) {
			// Claim the row so a double click cannot post it twice.
			const claim = await q(
				`UPDATE ${T("transactions")} SET status = 'posting' WHERE id = $1 AND status = 'new'
				 RETURNING tx_date::text AS date, description, memo, amount_cents, fitid, account_code, COALESCE(chosen_code, suggested_code) AS code, bill_id, statement_id,
				           transfer_tx_id, transfer_entry_id, pays_entry_id,
				           split_cents, split_account_code, split_memo`,
				[id],
			);
			if (claim.rowCount === 0) continue;
			const t = claim.rows[0];
			const amt = t.amount_cents;
			const abs = amt < 0n ? -amt : amt;
			const markPosted = (entryId) =>
				q(`UPDATE ${T("transactions")} SET status = 'posted', journal_entry_id = $2, posted_by = $3, posted_at = now(), error = NULL WHERE id = $1`, [
					id,
					entryId,
					req.user.username,
				]);
			try {
				// One side of a transfer that is already in the journal: nothing new to post.
				let existing = null;
				if (t.transfer_entry_id !== null) {
					const e = await ctx.ledger.getJournalEntry(t.transfer_entry_id);
					if (e.reversed_by_id) throw new Error(`the linked journal entry #${e.id} was reversed; use "Not a transfer" and post this again`);
					existing = e.id;
				} else if (t.transfer_tx_id !== null) {
					const { rows: o } = await q(`SELECT status, journal_entry_id FROM ${T("transactions")} WHERE id = $1`, [t.transfer_tx_id]);
					if (o[0]?.status === "posted" && o[0].journal_entry_id !== null) existing = o[0].journal_entry_id;
				}
				const link = txLink(id, statement.id, statement.filename, t.description);
				if (existing !== null) {
					await markPosted(existing);
					await linkEntry(existing, link, req.user);
					results.posted++;
					results.already_recorded++;
					continue;
				}
				// A row that pays a bill in part: the bill's share pays it, the rest goes to the account chosen for it.
				const rest = t.bill_id !== null && amt < 0n && t.split_cents != null && t.split_account_code && BigInt(t.split_cents) < abs ? BigInt(t.split_cents) : 0n;
				const billAbs = abs - rest;
				// The rest's lines (several accounts); a row split before 0.24.0 has one, on the row itself.
				let restLines = [];
				if (rest > 0n) {
					const { rows: parts } = await q(`SELECT amount_cents, account_code, memo FROM ${T("transaction_splits")} WHERE transaction_id = $1 ORDER BY line_no`, [id]);
					restLines = parts.length > 0 && parts.reduce((s, p) => s + BigInt(p.amount_cents), 0n) === rest
						? parts.map((p) => ({ account_code: p.account_code, debit_cents: BigInt(p.amount_cents), credit_cents: 0n, memo: (p.memo || "Rest of the payment").slice(0, 500) }))
						: [{ account_code: t.split_account_code, debit_cents: rest, credit_cents: 0n, memo: (t.split_memo || "Rest of the payment").slice(0, 500) }];
				}
				// A split receipt (or a bill not posted to payables) books each of its lines.
				const split = t.bill_id !== null && amt < 0n ? await splitLinesFor(t.bill_id, t.code, billAbs, id) : null;
				// Paying a bill: the entry is with its vendor (Ledger's list of customers and vendors).
				const vendorEntity = t.bill_id !== null ? await bills.vendorOf(t.bill_id).catch(() => null) : null;
				// The row pays an entry another module tagged as owed (Ledger 0.23.0), if it still books to that
				// entry's receivable or payable and the entry isn't paid or reversed since.
				const pays = t.bill_id === null && t.pays_entry_id != null ? await tags.payableFor(t) : null;
				// The payment of a bill posted to payables debits the account the bill's line sits in: its
				// vendor's own account since Ledger 0.31.0, read from the bill's entry, not from a setting.
				const payable = t.bill_id !== null && amt < 0n && !split ? await bills.paymentAccount(t.bill_id, t.code) : null;
				// The other side: that account, the line of the entry the row pays (a customer's own account
				// for an invoice), else the account chosen or suggested for the row.
				const otherCode = payable ?? pays?.account_code ?? t.code;
				const entry = await ctx.ledger.createJournalEntry(
					{
						entry_date: t.date,
						description: t.description.trim().slice(0, 500) || "Bank transaction",
						reference: (t.fitid || `categorizer ${statement.id}/${id}`).slice(0, 100),
						lines: [
							{ account_code: t.account_code, debit_cents: amt > 0n ? abs : 0n, credit_cents: amt < 0n ? abs : 0n, memo: t.memo.slice(0, 500) },
							...(split ?? [{ account_code: otherCode, debit_cents: amt < 0n ? billAbs : 0n, credit_cents: amt > 0n ? abs : 0n, memo: "" }]),
							...restLines,
						],
						links: [link],
						...(vendorEntity ? { entity_id: Number(vendorEntity) } : {}),
					},
					req.user,
				);
				await markPosted(entry.id);
				// The other side of a transfer is recorded by this same entry.
				if (t.transfer_tx_id !== null) {
					const { rows: other } = await q(
						`UPDATE ${T("transactions")} SET status = 'posted', journal_entry_id = $2, posted_by = $3, posted_at = now(), error = NULL, reason = $4
						  WHERE id = $1 AND status = 'new' AND COALESCE(chosen_code, suggested_code) = $5
						  RETURNING statement_id, description, (SELECT filename FROM ${T("statements")} s WHERE s.id = statement_id) AS filename`,
						[t.transfer_tx_id, entry.id, req.user.username, `recorded with the transfer from ${t.account_code} (entry #${entry.id})`, t.account_code],
					);
					for (const r of other) {
						otherStatements.add(r.statement_id);
						await linkEntry(entry.id, txLink(t.transfer_tx_id, r.statement_id, r.filename, r.description), req.user);
					}
				}
				// A bill payment marks the bill paid; it isn't a payee rule (it books to payables).
				const paidBill = t.bill_id !== null && (await bills.onPosted(id, t.code, entry.id, req.user, { payable: payable !== null, share: billAbs }));
				if (paidBill) await linkEntry(entry.id, await bills.linkFor(t.bill_id), req.user);
				// The payment's entry is with the bill's vendor: tagged, unless its line in the vendor's own
				// account already says so (Ledger 0.31.0).
				if (vendorEntity) await tags.tagWho(entry, "vendor", vendorEntity, req.user);
				// A person posted the money for what another module tagged as owed: the new entry is linked to
				// it as its payment (Ledger 0.33.0, which tags it paid); before, it is tagged "paid" here.
				if (pays) await tags.paidBy(pays, entry, req.user, abs);
				else if (t.pays_entry_id != null) await q(`UPDATE ${T("transactions")} SET pays_entry_id = NULL WHERE id = $1`, [id]);
				if (!paidBill && !split && !pays) await learn(t.description, t.code, req.user.username);
				results.posted++;
			} catch (err) {
				const msg = String(err?.message || err).slice(0, 500);
				// Only a row that isn't in the journal yet goes back to be posted again.
				const { rowCount } = await q(`UPDATE ${T("transactions")} SET status = 'new', error = $2 WHERE id = $1 AND status = 'posting'`, [id, msg]);
				if (rowCount > 0) results.failed.push({ id, error: msg });
				else {
					// Its entry is posted and a later step failed (marking a bill paid, learning the payee): the row stays posted.
					results.posted++;
					ctx.log.warn("posted, but a follow-up step failed", { transaction: String(id), err: msg });
				}
			}
		}
		await syncStatementNotice(statement.id);
		for (const sid of otherStatements) if (String(sid) !== String(statement.id)) await syncStatementNotice(sid);
		// New entries can be the recorded side of transfers still waiting on other statements.
		if (results.posted > 0) await transfers.matchTransfers();
		if (results.posted > 0) await journal.syncTodo();
		// Someone posted from it: the file it came from (if another module sent it) is done.
		if (results.posted > 0) await bills.settleFile?.({ statementId: statement.id }, "done", `${results.posted} transaction${results.posted === 1 ? "" : "s"} posted by ${req.user.username}`, req.user.username);
		if (results.posted > 0) {
			// A person posted from what the AI read (a PDF statement): that reading is now kept with the document.
			await approveAiReading(statement.id, req.user, { whenAllDealtWith: true }).catch((err) => ctx.log.warn("the AI's reading was not saved with the document", { statement: String(statement.id), err: String(err?.message || err) }));
			// Its document is "posted" once every line is dealt with (Ledger's tags on files).
			await dtags.syncStatement(statement.id, req.user).catch((err) => ctx.log.warn("document tags not synced", { statement: String(statement.id), err: String(err?.message || err) }));
			for (const sid of otherStatements) if (String(sid) !== String(statement.id)) await dtags.syncStatement(sid, req.user).catch(() => {});
		}
		ctx.log.info("transactions posted", { statement: String(statement.id), posted: results.posted, failed: results.failed.length, by: req.user.username });
		return results;
	});

	// -----------------------------------------------------------------------
	// Route: suggestions without staging (for scripts and other modules)
	// -----------------------------------------------------------------------

	// POST /suggest {"account_code": "1000", "transactions": [{"date": "2026-03-01", "description": "SHELL", "amount": "-45.10"}]}
	ctx.route("POST", "/suggest", async (req) => {
		const b = req.body ?? {};
		if (!Array.isArray(b.transactions) || b.transactions.length === 0 || b.transactions.length > 500) throw bad("transactions must be a list of 1-500 items");
		const { account, accounts } = await statementAccount(String(b.account_code ?? ""));
		const txs = b.transactions.map((t, i) => {
			const amount = typeof t?.amount === "number" ? parseAmount(t.amount.toFixed(2)) : parseAmount(t?.amount);
			const date = parseDate(t?.date ?? "", "mdy");
			if (amount === null || !date || typeof t.description !== "string") throw bad(`transactions[${i}] needs date, description and amount`);
			return { id: i, date, description: t.description.slice(0, 500), memo: typeof t.memo === "string" ? t.memo.slice(0, 500) : "", amount_cents: amount };
		});
		const cfg = await readSettings();
		const { llm } = await ai();
		const candidates = candidateAccounts(accounts, account);
		const rules = await loadRules();
		const out = await suggest({
			llm,
			statementAccount: account,
			candidates,
			examples: await examplesFor(account, candidates, rules),
			rules: new Map(rules.map((r) => [r.payee_key, r])),
			transactions: txs,
			batchSize: cfg.batch_size,
		});
		return {
			data: txs.map((t) => {
				const s = out.get(t.id);
				return {
					index: t.id,
					account_code: s.code,
					confidence: s.confidence,
					reason: s.reason,
					source: s.source,
					new_account: s.newAccount ?? null,
					needs_review: s.code === null || s.confidence < cfg.review_threshold,
				};
			}),
		};
	});

	// -----------------------------------------------------------------------
	// Ledger's search bar: bills, statements and transactions
	// -----------------------------------------------------------------------

	const like = (s) => `%${s.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
	const money = (cents, cur) => `${(Number(cents) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur ?? ""}`.trim();
	ctx.search.provide(async (query, { limit }) => {
		const term = String(query ?? "").trim();
		if (term.length < 2) return [];
		const n = Math.min(limit, 20);
		const [b, st, tx, inboxFiles] = await Promise.all([
			q(
				`SELECT id, kind, vendor, invoice_number, bill_date::text AS bill_date, due_date::text AS due_date, amount_cents, currency, status FROM ${T("bills")}
				  WHERE vendor ILIKE $1 OR invoice_number ILIKE $1 OR mail_subject ILIKE $1 ORDER BY id DESC LIMIT $2`,
				[like(term), n],
			),
			q(`SELECT id, filename, account_code FROM ${T("statements")} WHERE filename ILIKE $1 ORDER BY id DESC LIMIT $2`, [like(term), n]),
			q(
				`SELECT t.id, t.statement_id, t.tx_date::text AS date, t.description, t.amount_cents, t.account_code, t.status FROM ${T("transactions")} t
				  WHERE t.description ILIKE $1 OR t.memo ILIKE $1 ORDER BY t.tx_date DESC LIMIT $2`,
				[like(term), n],
			),
			q(
				`SELECT id, name, status, size_bytes, received_at FROM ${T("inbox_files")}
				  WHERE status <> 'uploading' AND (name ILIKE $1 OR source_url ILIKE $1 OR note ILIKE $1 OR origin_detail ILIKE $1) ORDER BY received_at DESC LIMIT $2`,
				[like(term), n],
			),
		]);
		return [
			...b.rows.map((r) => (r.kind === "vendor_statement" ? { title: `Vendor statement: ${r.vendor || "unknown vendor"}`, subtitle: r.bill_date ? `dated ${r.bill_date}` : "", href: `/apps/${ctx.id}?vendor_statement=${r.id}` } : {
				title: `Bill: ${r.vendor || "unknown vendor"}${r.invoice_number ? ` #${r.invoice_number}` : ""}`,
				subtitle: [r.amount_cents === null ? "" : money(r.amount_cents, r.currency), r.due_date ? `due ${r.due_date}` : "", r.status].filter(Boolean).join(" · "),
				href: `/apps/${ctx.id}?bill=${r.id}`,
			})),
			...st.rows.map((r) => ({ title: `Statement: ${r.filename}`, subtitle: `account ${r.account_code}`, href: `/apps/${ctx.id}?statement=${r.id}` })),
			...tx.rows.map((r) => ({
				title: r.description,
				subtitle: `${r.date} · ${money(r.amount_cents)} · account ${r.account_code} · ${r.status === "new" ? "to post" : r.status}`,
				href: `/apps/${ctx.id}?statement=${r.statement_id}`,
			})),
			...inboxFiles.rows.map((r) => ({
				title: `File: ${r.name}`,
				subtitle: `${r.status === "new" ? "in the inbox" : r.status} · ${(Number(r.size_bytes) / 1024).toFixed(0)} KB · ${new Date(r.received_at).toISOString().slice(0, 10)}`,
				href: `/apps/${ctx.id}?file=${r.id}`,
			})),
		].slice(0, limit);
	});

	// -----------------------------------------------------------------------
	// The inbox (files from the browser extension, email, the scanner, a phone, uploads), the
	// scanner, and the hand-over of the Import module's data
	// -----------------------------------------------------------------------

	const adoption = registerAdoption(ctx, { q, T, bad, files });
	const inbox = registerInbox(ctx, { q, T, bad, ai, files, dtags, bills, stageStatement, similarStatementRows, readStatement, statementAccount, mailHold: adoption.mailHold });
	registerScanner(ctx, { q, T, bad, saveFile: inbox.saveFile, options: inbox.options, syncNotice: inbox.syncNotice });
	adoption.onAdopted(() => inbox.syncNotice());

	ctx.log.info("module ready", { resumed });
}
