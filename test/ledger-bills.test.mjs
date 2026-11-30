// Bills in Ledger (0.37.0, Ledger 0.39.0): an approved bill is entered on Ledger's Bills page with
// ctx.bills.create instead of the module posting its entry; Undo approval voids it there; a person's
// changes here go there (ctx.bills.update), and a void or change made there comes back
// (ctx.bills.onChange). Receipts, a payable account chosen under Settings that Ledger doesn't tag,
// and a Ledger without ctx.bills keep the module's own posting. The pure parts run anywhere; the
// routes run on a scratch PostgreSQL (test/pg.mjs; skipped without one).

import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast, billDocumentKind, ledgerBillInput, ledgerBillWhy, ledgerLines, sameLines, sameNumber } from "../lib/ledger-bills.mjs";
import { fakeBills, fakeDocuments, fakeVendors, start } from "./fake-ledger.mjs";
import { PDF } from "./helpers.mjs";
import { scratchDatabase } from "./pg.mjs";

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

test("versions: a bill's document is filed as a bill from Ledger 0.40.0, as an invoice before", () => {
	assert.equal(atLeast("0.40.0", "0.40.0"), true);
	assert.equal(atLeast("v0.41.2", "0.40.0"), true);
	assert.equal(atLeast("0.39.9", "0.40.0"), false);
	assert.equal(atLeast("1.0.0-beta", "0.40.0"), true);
	assert.equal(atLeast("", "0.40.0"), false);
	assert.equal(billDocumentKind("0.40.0"), "bill");
	assert.equal(billDocumentKind("0.39.0"), "invoice");
});

test("which approved bills go to Ledger's Bills page, and why not", () => {
	const ap = { code: "2000", kind: "payable", entity: null };
	const bill = { kind: "bill", standin_account_code: null };
	assert.equal(ledgerBillWhy({ on: true, bill, vendorEntity: 7, ap }), "");
	assert.match(ledgerBillWhy({ on: false, bill, vendorEntity: 7, ap }), /0\.39\.0/);
	assert.match(ledgerBillWhy({ on: true, bill: { ...bill, kind: "receipt" }, vendorEntity: 7, ap }), /receipts/);
	assert.match(ledgerBillWhy({ on: true, bill: { ...bill, standin_account_code: "2000" }, vendorEntity: 7, ap }), /statement/);
	assert.match(ledgerBillWhy({ on: true, bill, vendorEntity: null, ap }), /vendor/);
	assert.match(ledgerBillWhy({ on: true, bill, vendorEntity: 7, ap: { code: "2050", kind: null, entity: null } }), /2050/);
});

test("what ctx.bills.create is given: lines, vendor, dates, number, document", () => {
	const bill = { kind: "bill", vendor: "Hydro One", invoice_number: " H-1 ", currency: "CAD", account_code: "5100", amount_cents: 8550n, due_date: "2026-04-15", document_id: 31n };
	assert.deepEqual(ledgerLines(bill), [{ account_code: "5100", amount_cents: 8550n, memo: "" }]);
	const split = [{ account_code: "5100", amount_cents: "8000", description: "Power" }, { account_code: "2200", amount_cents: "550", description: "HST" }];
	assert.deepEqual(ledgerLines(bill, split), [{ account_code: "5100", amount_cents: 8000n, memo: "Power" }, { account_code: "2200", amount_cents: 550n, memo: "HST" }]);
	assert.deepEqual(ledgerBillInput(bill, { vendorEntity: 7n, lines: ledgerLines(bill), date: "2026-03-31" }), {
		entity_id: 7, bill_date: "2026-03-31", due_date: "2026-04-15", number: "H-1", description: "Hydro One invoice H-1", currency: "CAD", document_id: 31, lines: [{ account_code: "5100", amount_cents: 8550n, memo: "" }],
	});
	// A due date before the bill's date (Ledger refuses it) is left out.
	assert.equal("due_date" in ledgerBillInput({ ...bill, due_date: "2026-01-01" }, { vendorEntity: 7, lines: [], date: "2026-03-31" }), false);
	assert.equal("document_id" in ledgerBillInput({ ...bill, document_id: null }, { vendorEntity: 7, lines: [], date: "2026-03-31" }), false);
});

test("a bill Ledger already has with the same number: the same one, another one, or none", () => {
	const found = [{ id: 4, number: "H-1", currency: "CAD", total_cents: 8550n, status: "open" }, { id: 2, number: "H-1", currency: "CAD", total_cents: 1n, status: "void" }];
	assert.equal(sameNumber(found, { number: "h-1", currency: "CAD", amount_cents: 8550n }).same.id, 4);
	assert.equal(sameNumber(found, { number: "H-1", currency: "CAD", amount_cents: 9000n }).other.id, 4);
	assert.equal(sameNumber(found, { number: "H-1", currency: "USD", amount_cents: 8550n }).other.id, 4);
	assert.deepEqual(sameNumber(found, { number: "H-10", currency: "CAD", amount_cents: 8550n }), {});
	assert.deepEqual(sameNumber(found, { number: "", currency: "CAD", amount_cents: 8550n }), {});
	assert.equal(sameLines([{ account_code: "5100", amount_cents: 1n }], [{ account_code: "5100", amount_cents: 1 }]), true);
	assert.equal(sameLines([{ account_code: "5100", amount_cents: 1n }], [{ account_code: "5200", amount_cents: 1n }]), false);
});

// ---------------------------------------------------------------------------
// The routes, on a scratch database
// ---------------------------------------------------------------------------

const CHART = () => [
	{ code: "1000", name: "Chequing", type: "asset", currency: "CAD", is_active: true, kind: "chequing", entity: null },
	{ code: "2000", name: "Accounts payable", type: "liability", currency: "CAD", is_active: true, kind: "payable", entity: null },
	{ code: "2050", name: "Bills to pay", type: "liability", currency: "CAD", is_active: true, kind: null, entity: null },
	{ code: "5100", name: "Utilities", type: "expense", currency: "CAD", is_active: true, kind: null, entity: null },
	{ code: "5200", name: "Office", type: "expense", currency: "CAD", is_active: true, kind: null, entity: null },
];
const READING = { kind: "bill", vendor: "Hydro One", invoice_number: "H-1", bill_date: "2026-03-31", due_date: "2026-04-20", amount_due: "85.50", currency: "CAD", account_code: "5100", confidence: 0.95, summary: "Power for March", items: [] };

async function setup(t, { older = false, ledgerVersion = "0.40.0", settings = {}, reading = READING } = {}) {
	const db = await scratchDatabase();
	if (!db) return t.skip("no PostgreSQL to test with (TEST_DATABASE_URL)"), null;
	t.after(() => db.end());
	const chart = CHART();
	const vendors = fakeVendors(chart);
	const bills = fakeBills(vendors, chart);
	const posted = [];
	const reversed = [];
	const links = [];
	const documents = fakeDocuments();
	const m = await start({
		answers: [[/./, (sql, params) => db.q(sql, params)]],
		documents,
		settings,
		ledger: {
			listAccounts: async () => chart,
			getAccount: async (code) => chart.find((a) => a.code === code) ?? null,
			createJournalEntry: async (e) => (posted.push(e), { id: 500 + posted.length, ...e }),
			reverseJournalEntry: async (id) => (reversed.push(id), { id: 700 + reversed.length }),
			getJournalEntry: async () => null,
			linkJournalEntry: async (id, link) => void links.push([Number(id), link.ref]),
		},
		llm: { status: async () => ({ configured: true, allowed: true, readsPdf: true, images: { configured: true } }), json: async () => ({ data: reading }) },
		more: { ledgerVersion: older ? "0.38.1" : ledgerVersion, entities: vendors.api, ...(older ? {} : { bills: bills.api }) },
	});
	const upload = async () => (await m.call("POST /bills/upload", { body: { filename: "hydro.pdf", content_base64: PDF.toString("base64") } })).body;
	const row = async (id) => (await db.q(`SELECT status, journal_entry_id, ledger_bill_id, ap_account, error, vendor, invoice_number, amount_cents, account_code FROM mod_categorizer.bills WHERE id = $1`, [id])).rows[0];
	return { ...m, db, chart, vendors, bills, posted, reversed, links, upload, row };
}
const status = async (p) => p.then(() => 200, (e) => e.status ?? 500);
const settle = () => new Promise((r) => setTimeout(r, 20));

test("an approved bill is entered on Ledger's Bills page: Ledger posts it; nothing is posted by the module", async (t) => {
	const s = await setup(t);
	if (!s) return;
	const made = await s.upload();
	const id = String(made.id);
	// The document is filed as a bill (Ledger 0.40.0).
	assert.equal(s.documents.docs.get(Number(made.document_id))?.kind ?? [...s.documents.docs.values()][0].kind, "bill");
	const before = (await s.call("GET /bills/:id", { params: { id } })).bill;
	assert.equal(before.goes_to_ledger, true);
	assert.equal(before.ledger_bill, null);

	await s.call("POST /bills/:id/approve", { params: { id } });
	assert.equal(s.posted.length, 0, "the module posts no entry of its own");
	const [[what, input, who]] = s.bills.calls;
	assert.deepEqual([what, who], ["create", "pat"]);
	assert.deepEqual(
		{ ...input, lines: input.lines.map((l) => [l.account_code, l.amount_cents]) },
		{ entity_id: 1, bill_date: "2026-03-31", due_date: "2026-04-20", number: "H-1", description: "Hydro One invoice H-1", currency: "CAD", document_id: Number(made.document_id), lines: [["5100", 8550n]] },
	);
	const r = await s.row(id);
	assert.deepEqual([r.status, r.journal_entry_id, r.ledger_bill_id, r.ap_account], ["open", 901n, 1n, "2000"]);
	assert.deepEqual(s.links, [[901, `bill:${id}`]], "the entry links back to the bill here");
	const page = (await s.call("GET /bills/:id", { params: { id } })).bill;
	assert.deepEqual(page.ledger_bill, { id: 1, href: "/bills/1", status: "open", paid_cents: 0n, left_cents: 8550n, entry_id: 901 });
	assert.equal((await s.call("GET /status")).payables.ledger_bills, true);

	// Undo approval: voided on Ledger's Bills page (its entry reversed there), not reversed here.
	await s.call("POST /bills/:id/unapprove", { params: { id } });
	assert.deepEqual(s.bills.calls.at(-1).slice(0, 2), ["void", 1]);
	assert.equal(s.reversed.length, 0);
	const u = await s.row(id);
	assert.deepEqual([u.status, u.journal_entry_id, u.ledger_bill_id, u.error], ["new", null, null, null], "the module's own void isn't taken for a person's");

	// Approved again: a new bill (the void one doesn't count against its number).
	await s.call("POST /bills/:id/approve", { params: { id } });
	assert.equal((await s.row(id)).ledger_bill_id, 2n);
});

test("a bill a person already entered on Ledger's Bills page is taken as this one, not entered twice; another with the same number is refused", async (t) => {
	const s = await setup(t);
	if (!s) return;
	const vendor = await s.vendors.api.ensure("Hydro One", "vendor");
	await s.bills.entered({ entity_id: vendor.id, bill_date: "2026-03-31", number: "H-1", currency: "CAD", lines: [{ account_code: "5100", amount_cents: 8550n }] });
	const id = String((await s.upload()).id);
	await s.call("POST /bills/:id/approve", { params: { id } });
	assert.equal(s.bills.bills.length, 1);
	assert.deepEqual([(await s.row(id)).ledger_bill_id, (await s.row(id)).journal_entry_id], [1n, 901n]);

	// Another bill here with the same number and vendor but another amount: refused, says which.
	const s2 = await setup(t, { reading: { ...READING, amount_due: "99.00" } });
	if (!s2) return;
	const v2 = await s2.vendors.api.ensure("Hydro One", "vendor");
	await s2.bills.entered({ entity_id: v2.id, bill_date: "2026-03-31", number: "H-1", currency: "CAD", lines: [{ account_code: "5100", amount_cents: 8550n }] });
	const id2 = String((await s2.upload()).id);
	await assert.rejects(s2.call("POST /bills/:id/approve", { params: { id: id2 } }), (e) => e.status === 409 && /already has bill H-1/.test(e.message) && /Ledger bill 1/.test(e.message));
	assert.equal((await s2.row(id2)).status, "new");
});

test("changes go both ways: a person's change here updates Ledger's bill; a void or change on Ledger's Bills page comes back", async (t) => {
	const s = await setup(t);
	if (!s) return;
	const id = String((await s.upload()).id);
	await s.call("POST /bills/:id/approve", { params: { id } });

	// Here: number and due date, then another vendor (Ledger posts the entry again).
	await s.call("PATCH /bills/:id", { params: { id }, body: { invoice_number: "H-1A", due_date: "2026-04-30" } });
	const [, , change] = s.bills.calls.find((c) => c[0] === "update");
	assert.deepEqual([change.number, change.due_date, change.description], ["H-1A", "2026-04-30", "Hydro One invoice H-1A"]);
	assert.equal(s.bills.bills[0].number, "H-1A");
	await s.call("PATCH /bills/:id", { params: { id }, body: { vendor: "Toronto Hydro" } });
	assert.equal(s.bills.bills[0].entity_id, 2);
	assert.equal((await s.row(id)).journal_entry_id, BigInt(s.bills.bills[0].entry_id), "the entry Ledger posted again is the bill's");
	assert.equal((await s.row(id)).error, null);

	// Paid in Ledger: what the books show can't change any more; refused before anything is saved.
	s.bills.paid.set(1, 1000n);
	assert.equal(await status(s.call("PATCH /bills/:id", { params: { id }, body: { vendor: "Someone Else" } })), 409);
	assert.equal((await s.row(id)).vendor, "Toronto Hydro");
	s.bills.paid.delete(1);

	// There: a person changes the lines and the date on Ledger's Bills page.
	await s.bills.byPerson("update", 1, { bill_date: "2026-03-30", lines: [{ account_code: "5100", amount_cents: 8000n, memo: "Power" }, { account_code: "5200", amount_cents: 1000n, memo: "Fee" }] });
	await settle();
	const r = await s.row(id);
	assert.deepEqual([r.amount_cents, r.account_code, r.journal_entry_id], [9000n, "5100", BigInt(s.bills.bills[0].entry_id)]);
	assert.equal((await s.call("GET /bills/:id", { params: { id } })).bill.bill_date, "2026-03-30");
	const lines = (await s.db.q(`SELECT account_code, amount_cents FROM mod_categorizer.bill_lines WHERE bill_id = $1 ORDER BY line_no`, [id])).rows;
	assert.deepEqual(lines.map((l) => [l.account_code, l.amount_cents]), [["5100", 8000n], ["5200", 1000n]]);

	// There: voided. The bill here waits for review again, and says why.
	await s.bills.byPerson("void", 1);
	await settle();
	const v = await s.row(id);
	assert.deepEqual([v.status, v.journal_entry_id, v.ledger_bill_id], ["new", null, null]);
	assert.match(v.error, /Voided on Ledger's Bills page \(sam\)/);
});

test("receipts, a payable account Ledger doesn't tag, and an older Ledger: posted by the module as before", async (t) => {
	// A receipt.
	const r = await setup(t, { reading: { ...READING, kind: "receipt" } });
	if (!r) return;
	const rid = String((await r.upload()).id);
	await r.call("POST /bills/:id/approve", { params: { id: rid } });
	assert.deepEqual([r.bills.calls.length, r.posted.length], [0, 1]);
	assert.equal([...r.documents.docs.values()][0].kind, "receipt");

	// An account chosen under Settings that isn't the tagged one: the user's choice stands.
	const c = await setup(t, { settings: { ap_account: "2050" } });
	if (!c) return;
	const cid = String((await c.upload()).id);
	assert.match((await c.call("GET /bills/:id", { params: { id: cid } })).bill.ledger_bill_why, /2050/);
	await c.call("POST /bills/:id/approve", { params: { id: cid } });
	assert.deepEqual([c.bills.calls.length, c.posted.length, (await c.row(cid)).ap_account], [0, 1, "2050"]);

	// Ledger 0.38: no Bills page; the document is an invoice.
	const o = await setup(t, { older: true });
	if (!o) return;
	const oid = String((await o.upload()).id);
	assert.equal([...o.documents.docs.values()][0].kind, "invoice");
	await o.call("POST /bills/:id/approve", { params: { id: oid } });
	assert.equal(o.posted.length, 1);
	assert.equal((await o.row(oid)).ledger_bill_id, null);
	assert.equal((await o.call("GET /bills/:id", { params: { id: oid } })).bill.ledger_bill, null);
	await o.call("POST /bills/:id/unapprove", { params: { id: oid } });
	assert.equal(o.reversed.length, 1);
});
