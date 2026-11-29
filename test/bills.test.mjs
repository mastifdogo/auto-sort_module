import assert from "node:assert/strict";
import { test } from "node:test";
import { assignMatches, billInfoOf, draftFromBillInfo, extractBill, findDuplicate, findSimilarBills, imageType, matchScore, normalizeItem, readItems } from "../lib/bills.mjs";
import { parseOfx } from "../lib/parse.mjs";
import { parseEmail } from "../lib/mime.mjs";
import { sampleEmail } from "./helpers.mjs";

const accounts = [
	{ code: "5300", name: "Phone & Internet", type: "expense" },
	{ code: "5400", name: "Utilities", type: "expense" },
];

const ANSWER = { kind: "bill", vendor: "Rogers", invoice_number: "INV-9", bill_date: "2026-03-03", due_date: "2026-03-20", amount_due: "85.50", currency: "CAD", account_code: "5300", confidence: 0.9, summary: "March phone bill" };

test("extractBill passes the PDF to an AI that reads PDFs and parses the answer", async () => {
	let sent;
	const llm = async (req) => ((sent = req), { data: ANSWER });
	const email = parseEmail(sampleEmail());
	const x = await extractBill({ llm, readsPdf: true, email, pdfs: email.attachments, accounts, examples: [{ vendor: "Rogers", account_code: "5300" }] });
	assert.deepEqual(x, { kind: "bill", vendor: "Rogers", invoice_number: "INV-9", bill_date: "2026-03-03", due_date: "2026-03-20", amount_cents: 8550n, currency: "CAD", account_code: "5300", confidence: 0.9, summary: "March phone bill", items: [] });
	assert.equal(sent.documents.length, 1);
	assert.equal(sent.documents[0].media_type, "application/pdf");
	assert.equal(Buffer.from(sent.documents[0].data, "base64").toString("latin1").slice(0, 8), "%PDF-1.4");
	assert.match(sent.prompt, /"Rogers" -> 5300/);
	assert.match(sent.prompt, /Subject: Your Rogers bill/);
	assert.deepEqual(sent.schema.properties.account_code.enum, ["5300", "5400", ""]);
});

test("an AI that can't read PDFs gets the text and is told about the PDF", async () => {
	let sent;
	const llm = async (req) => ((sent = req), { data: { ...ANSWER, kind: "not_bill", amount_due: "" } });
	const email = parseEmail(sampleEmail());
	const x = await extractBill({ llm, readsPdf: false, email, pdfs: email.attachments, accounts });
	assert.equal(x.kind, "not_bill");
	assert.deepEqual(sent.documents, []);
	assert.match(sent.prompt, /Attached PDFs that you cannot see: Rogers March.pdf/);
});

test("duplicates: same invoice number, or same amount and due date", () => {
	const existing = [{ id: 1, vendor: "Rogers Communications", invoice_number: "INV-9", amount_cents: 8550n, due_date: "2026-03-20", bill_date: null }];
	assert.equal(findDuplicate({ vendor: "Rogers", invoice_number: "INV-9", amount_cents: 1n }, existing)?.id, 1);
	assert.equal(findDuplicate({ vendor: "Rogers", invoice_number: "INV-10", amount_cents: 8550n, due_date: "2026-03-20" }, existing), null);
	assert.equal(findDuplicate({ vendor: "ROGERS", invoice_number: "", amount_cents: 8550n, due_date: "2026-03-20" }, existing)?.id, 1);
	assert.equal(findDuplicate({ vendor: "Bell", invoice_number: "", amount_cents: 8550n, due_date: "2026-03-20" }, existing), null);
});

test("matching: exact amount out, date window, vendor bonus", () => {
	const bill = { id: 1, kind: "bill", vendor: "Rogers", amount_cents: 8550n, bill_date: "2026-03-03", due_date: "2026-03-20" };
	const tx = (date, description, amount) => ({ id: description, date, description, amount_cents: amount });
	assert.equal(matchScore(bill, tx("2026-03-20", "ROGERS WIRELESS PAP", -8550n)), 0.95);
	assert.equal(matchScore(bill, tx("2026-04-10", "PAYMENT 0042", -8550n)), 0.6);
	assert.equal(matchScore(bill, tx("2026-03-20", "ROGERS", 8550n)), 0); // money in
	assert.equal(matchScore(bill, tx("2026-03-20", "ROGERS", -8551n)), 0);
	assert.equal(matchScore(bill, tx("2026-06-01", "ROGERS", -8550n)), 0); // too late
	assert.equal(matchScore({ ...bill, vendor: "Toronto Hydro" }, tx("2026-03-21", "TORONTOHYDRO", -8550n)) > 0.8, true);

	const bills = [bill, { ...bill, id: 2, vendor: "Bell", due_date: "2026-03-25" }];
	const txs = [tx("2026-03-20", "ROGERS", -8550n), tx("2026-03-25", "BELL CANADA", -8550n)];
	const m = assignMatches(bills, txs).map((p) => [p.bill.id, p.tx.id]);
	assert.deepEqual(m.sort(), [[1, "ROGERS"], [2, "BELL CANADA"]]);
	assert.deepEqual(assignMatches(bills, txs, (b, t) => !(b.id === 1 && t.id === "ROGERS")).map((p) => [p.bill.id, p.tx.id]), [[2, "BELL CANADA"]]);
});

test("pictures are recognised by their bytes", () => {
	assert.equal(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])), "image/jpeg");
	assert.equal(imageType(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)])), "image/png");
	assert.equal(imageType(Buffer.from("GIF89a......")), "image/gif");
	assert.equal(imageType(Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ", "latin1")), "image/webp");
	assert.equal(imageType(Buffer.from("%PDF-1.4 not a picture")), null);
	assert.equal(imageType(Buffer.from("tiny")), null);
});

test("photos of a receipt go to Ledger's LLM API as images, when a connection for images exists", async () => {
	const photo = { filename: "receipt.jpg", contentType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9]) };
	const email = { subject: "receipt.jpg", from: "", date: null, text: "", attachments: [photo] };
	const calls = [];
	const llm = async (req) => {
		calls.push(req);
		return { data: { kind: "receipt", vendor: "Cafe", invoice_number: "", bill_date: "2026-04-02", due_date: "", amount_due: "12.40", currency: "CAD", account_code: "", confidence: 0.8, summary: "" } };
	};
	const x = await extractBill({ llm, readsImages: true, email, images: [photo], accounts: [] });
	assert.equal(x.amount_cents, 1240n);
	assert.deepEqual(calls[0].images, [{ media_type: "image/jpeg", data: photo.data.toString("base64") }]);
	assert.match(calls[0].prompt, /Attached pictures .*receipt\.jpg \(included above\)/);
	await extractBill({ llm, readsImages: false, email, images: [photo], accounts: [] });
	assert.equal(calls[1].images, undefined);
	assert.match(calls[1].prompt, /pictures that you cannot see/);
});

test("a receipt's split: lines with amounts and accounts from the list", async () => {
	const { suggestSplit } = await import("../lib/bills.mjs");
	let sent;
	const llm = async (req) => ((sent = req), { data: { lines: [{ description: "Groceries", amount: "40.10", account_code: "5400" }, { description: "Paper towels", amount: "9.90", account_code: "9999" }, { description: "bad", amount: "x", account_code: "5300" }], total: "50.00", confidence: 0.8 } });
	const r = await suggestSplit({ llm, bill: { kind: "receipt", vendor: "Costco", amount_cents: 5000, currency: "CAD" }, document: { text: "MILK 4.10 ..." }, accounts });
	assert.deepEqual(r.lines, [{ description: "Groceries", amount_cents: 4010n, account_code: "5400" }, { description: "Paper towels", amount_cents: 990n, account_code: null }]);
	assert.equal(r.total_cents, 5000n);
	assert.match(sent.prompt, /Receipt from Costco, total 50.00 CAD/);
	assert.deepEqual(sent.schema.properties.lines.items.properties.account_code.enum, ["5300", "5400", ""]);
});

test("a statement's amount owed, never computed from transactions", async () => {
	const { readStatementBill } = await import("../lib/bills.mjs");
	let sent;
	const llm = async (req) => ((sent = req), { data: { vendor: "RBC Visa", statement_date: "2026-03-28", due_date: "2026-04-18", amount_due: "1,234.56", minimum_payment: "10.00", reference: "4411", currency: "CAD", confidence: 0.9, summary: "March" } });
	const r = await readStatementBill({ llm, document: { text: "NEW BALANCE $1,234.56" }, about: ["Statement file: visa.ofx"] });
	assert.equal(r.amount_cents, 123456n);
	assert.equal(r.minimum_cents, 1000n);
	assert.equal(r.due_date, "2026-04-18");
	assert.match(sent.system, /Never compute a balance/);
	assert.match(sent.prompt, /NEW BALANCE/);
});

test("extractBill keeps the line items it reads, cleaned up", async () => {
	const items = [
		{ description: "Copy paper", quantity: "3", unit: "box", unit_price: "8.50", amount: "25.50" },
		{ description: "Toner", quantity: "", unit: "", unit_price: "", amount: "60.00" },
		{ description: "Labour  ", quantity: "2.5", unit: "Hours", unit_price: "", amount: "200.00" },
		{ description: "", quantity: "1", unit: "", unit_price: "1", amount: "1" },
		{ description: "Note", quantity: "", unit: "", unit_price: "", amount: "" },
	];
	const llm = async () => ({ data: { ...ANSWER, items } });
	const x = await extractBill({ llm, email: parseEmail(sampleEmail()), accounts });
	assert.deepEqual(x.items, [
		{ description: "Copy paper", quantity: "3", unit: "box", rate_cents: 850n, amount_cents: 2550n },
		{ description: "Toner", quantity: "1", unit: "", rate_cents: 6000n, amount_cents: 6000n },
		{ description: "Labour", quantity: "2.5", unit: "hours", rate_cents: 8000n, amount_cents: 20000n },
	]);
	const none = await extractBill({ llm: async () => ({ data: { ...ANSWER, kind: "not_bill", items } }), email: parseEmail(sampleEmail()), accounts });
	assert.deepEqual(none.items, []);
});

test("normalizeItem: a price that doesn't divide stays empty, the quantity is kept", () => {
	assert.deepEqual(normalizeItem({ description: "Bolts", quantity: "3", unit: "", unit_price: "", amount: "1.00" }), { description: "Bolts", quantity: "3", unit: "", rate_cents: null, amount_cents: 100n });
	assert.equal(normalizeItem({ description: "Odd unit", quantity: "1", unit: "!!", unit_price: "2", amount: "" }).unit, "");
	assert.equal(normalizeItem({ description: "x".repeat(150), quantity: "1", unit: "", unit_price: "", amount: "" }).description.length, 100);
});

test("readItems asks for the items of the attached document", async () => {
	let sent;
	const llm = async (req) => ((sent = req), { data: { items: [{ description: "Gas", quantity: "40.123", unit: "litres", unit_price: "1.55", amount: "62.19" }] } });
	const items = await readItems({ llm, bill: { kind: "receipt", vendor: "Shell", amount_cents: 6219n, currency: "CAD" }, document: { text: "", pdf: Buffer.from("%PDF-1.4") } });
	assert.deepEqual(items, [{ description: "Gas", quantity: "40.123", unit: "litres", rate_cents: 155n, amount_cents: 6219n }]);
	assert.equal(sent.documents.length, 1);
	assert.match(sent.prompt, /Receipt from Shell, total 62.19 CAD/);
});

test("a statement's balance already read makes a bill draft without the LLM", () => {
	const card = { code: "2100", name: "Visa", type: "liability", currency: "CAD" };
	const info = billInfoOf({ vendor: "RBC Visa", bill_date: "2026-03-05", due_date: "2026-03-28", amount_cents: 123456n, minimum_cents: 1000n, invoice_number: "4411", currency: "CAD" }, "pdf");
	const d = draftFromBillInfo(JSON.parse(JSON.stringify(info)), { account: card, last: "2026-03-04" });
	assert.deepEqual(d, {
		kind: "bill", vendor: "RBC Visa", invoice_number: "4411", bill_date: "2026-03-05", due_date: "2026-03-28", amount_cents: 123456n, minimum_cents: 1000n,
		currency: "CAD", account_code: "2100", confidence: null, summary: "", read_from: "saved", saved_from: "pdf",
	});
	// Nothing read about the amount: the LLM is needed.
	assert.equal(billInfoOf({ vendor: "RBC" }, "pdf"), null);
	assert.equal(draftFromBillInfo(billInfoOf({ due_date: "2026-03-28" }, "pdf"), { account: card }), null);
	assert.equal(draftFromBillInfo(null, { account: card }), null);
});

test("an OFX balance owed on a card is a bill draft; on a bank account it isn't", () => {
	const ofx = "<OFX><CCSTMTRS><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260301<TRNAMT>-12.50<FITID>1<NAME>Coffee</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>-845.20<DTASOF>20260305</LEDGERBAL><AVAILBAL><BALAMT>4000</AVAILBAL></CCSTMTRS></OFX>";
	const p = parseOfx(ofx);
	assert.deepEqual(p.balance, { amount_cents: -84520n, date: "2026-03-05" });
	const info = JSON.parse(JSON.stringify(billInfoOf({ balance_cents: p.balance.amount_cents, balance_date: p.balance.date }, "ofx")));
	const d = draftFromBillInfo(info, { account: { code: "2100", name: "Visa", type: "liability", currency: "CAD" }, last: "2026-03-01" });
	assert.equal(d.amount_cents, 84520n);
	assert.equal(d.bill_date, "2026-03-05");
	assert.equal(d.vendor, "Visa");
	assert.equal(draftFromBillInfo(info, { account: { code: "1000", name: "Chequing", type: "asset", currency: "CAD" } }), null);
	// A card in credit owes nothing.
	assert.equal(draftFromBillInfo({ ...info, balance_cents: "500" }, { account: { code: "2100", type: "liability" } }), null);
});

test("line items with their own category: one line each, the rest on the bill's own account", async () => {
	const { linesFromItems } = await import("../lib/bill-routes.mjs");
	const bill = { kind: "receipt", amount_cents: 11300n, account_code: "6100" };
	const item = (description, amount_cents, account_code = null) => ({ description, amount_cents, account_code });
	assert.deepEqual(linesFromItems(bill, [item("Hammer", 6000n), item("Gas", 3000n)]), { lines: [] }, "no item has its own: the whole receipt is categorized as before");
	assert.deepEqual(linesFromItems(bill, [item("Hammer", 6000n, "6200"), item("Gas", 3000n, "6300"), item("Screws", 2300n)]).lines, [
		{ description: "Hammer", amount: 6000n, account_code: "6200" },
		{ description: "Gas", amount: 3000n, account_code: "6300" },
		{ description: "Other items", amount: 2300n, account_code: "6100" },
	]);
	assert.deepEqual(linesFromItems(bill, [item("All of it", 11300n, "6200")]).lines, [{ description: "All of it", amount: 11300n, account_code: "6200" }]);
	// The items must add up to the total: what isn't an item is refused, not booked as "the rest".
	assert.match(linesFromItems(bill, [item("Too much", 20000n, "6200")]).error, /the items add up to 200\.00, not the receipt's total of 113\.00 \(87\.00 over\)/);
	assert.match(linesFromItems(bill, [item("Hammer", 6000n, "6200"), item("Gas", 3000n)]).error, /add up to 90\.00, not the receipt's total of 113\.00 \(23\.00 short\).*add an item/);
	assert.match(linesFromItems(bill, [item("No amount", null, "6200")]).error, /needs an amount/);
	assert.match(linesFromItems({ ...bill, account_code: null }, [item("Hammer", 6000n, "6200"), item("Gas", 5300n)]).error, /own category too/);
	assert.match(linesFromItems({ ...bill, amount_cents: null }, [item("Hammer", 6000n, "6200")]).error, /amount/);
});

test("the AI proposes taxes per line item (several on one), only from the user's taxes", async () => {
	const taxes = [{ id: "7", name: "GST", rate: "5" }, { id: "8", name: "PST", rate: "7" }];
	const items = [
		{ description: "Hammer", quantity: "1", unit: "", unit_price: "60.00", amount: "60.00", taxes: ["GST", "PST", "gst"] },
		{ description: "Milk", quantity: "1", unit: "", unit_price: "4.00", amount: "4.00", taxes: [] },
		{ description: "Bag", quantity: "1", unit: "", unit_price: "3.00", amount: "3.00", taxes: ["VAT"] },
		{ description: "Nails", quantity: "1", unit: "", unit_price: "2.00", amount: "2.00", tax: "GST" },
	];
	let seen = null;
	const llm = async (req) => { seen = req; return { data: { items } }; };
	const bill = { kind: "receipt", vendor: "Hardware Co", amount_cents: 7000n, currency: "CAD" };
	const read = await readItems({ llm, bill, document: { text: "Hammer 60.00 G\nMilk 4.00\nGST 5% 3.00" }, taxes });
	assert.deepEqual(read.map((it) => it.suggested_tax_ids), [["7", "8"], [], [], ["7"]], "a name not in the list is no suggestion; an answer of one tax is read too");
	assert.equal(seen.schema.properties.items.items.properties.taxes.type, "array");
	assert.deepEqual(seen.schema.properties.items.items.properties.taxes.items.enum, ["GST", "PST"]);
	assert.match(seen.prompt, /GST \| 5%/);
	// No taxes set up: nothing is asked, nothing is proposed.
	const plain = await readItems({ llm, bill, document: { text: "x" } });
	assert.equal(seen.schema.properties.items.items.properties.taxes, undefined);
	assert.ok(!("suggested_tax_ids" in plain[0]));
	assert.doesNotMatch(seen.prompt, /Taxes \(name/);
});

test("line items with a tax: one line per tax on its items together, the rest on the bill's own account", async () => {
	const { linesFromItems } = await import("../lib/bill-routes.mjs");
	const { parseRate, rateText, taxCents } = await import("../lib/taxes.mjs");
	assert.equal(parseRate("5"), 50000n);
	assert.equal(parseRate("9.975 %"), 99750n);
	for (const bad of ["0", "101", "-5", "5.12345", "abc", "", null]) assert.equal(parseRate(bad), null, String(bad));
	assert.equal(rateText("5.0000"), "5");
	assert.equal(rateText("9.9750"), "9.975");
	assert.equal(taxCents(1050n, "5"), 53n, "52.5 rounds half up");
	const gst = { id: "1", name: "GST 5%", rate: "5", account_code: "1300" };
	const pst = { id: "2", name: "PST 7%", rate: "7", account_code: null };
	const bill = { kind: "receipt", amount_cents: 10800n, account_code: "6100" };
	const item = (description, amount_cents, account_code = null, tax = null) => ({ description, amount_cents, account_code, tax });
	// A tax with an account, on items left to the receipt: the tax line and the rest.
	assert.deepEqual(linesFromItems(bill, [item("Hammer", 6000n, null, gst), item("Gas", 4000n, null, gst), item("Bag", 300n)]).lines, [
		{ description: "GST 5% on 100.00 (2 items)", amount: 500n, account_code: "1300" },
		{ description: "Other items", amount: 10300n, account_code: "6100" },
	]);
	// Rounded once per tax, not per line: 3 × 0.33 at 5% is 0.05, not 3 × 0.02.
	assert.equal(linesFromItems({ ...bill, amount_cents: 104n }, [item("a", 33n, null, gst), item("b", 33n, null, gst), item("c", 33n, null, gst)]).lines[0].amount, 5n);
	// A tax without an account goes with the item's own category, and stays in the rest otherwise.
	assert.deepEqual(linesFromItems({ ...bill, amount_cents: 10700n }, [item("Hammer", 6000n, "6200", pst), item("Gas", 4000n, null, pst)]).lines, [
		{ description: "Hammer", amount: 6000n, account_code: "6200" },
		{ description: "PST 7% on 60.00 (1 item)", amount: 420n, account_code: "6200" },
		{ description: "Other items, with their tax", amount: 4280n, account_code: "6100" },
	]);
	assert.deepEqual(linesFromItems(bill, [item("Gas", 4000n, null, pst)]), { lines: [] }, "nothing to book apart");
	// Everything covered: no rest line.
	assert.deepEqual(linesFromItems({ ...bill, amount_cents: 10500n }, [item("All", 10000n, "6200", gst)]).lines, [
		{ description: "All", amount: 10000n, account_code: "6200" },
		{ description: "GST 5% on 100.00 (1 item)", amount: 500n, account_code: "1300" },
	]);
	assert.match(linesFromItems({ ...bill, amount_cents: 10400n }, [item("All", 10000n, "6200", gst)]).error, /the items \(100\.00\) and their taxes \(5\.00\) add up to 105\.00, not the receipt's total of 104\.00 \(1\.00 over\)/);
	assert.match(linesFromItems(bill, [item("No amount", null, null, gst)]).error, /needs an amount above zero to have a tax/);
});

test("a tax for the whole bill or receipt: on every item unless the item says otherwise; without items, included in the total", async () => {
	const { linesFromItems } = await import("../lib/bill-routes.mjs");
	const { includedTaxCents } = await import("../lib/taxes.mjs");
	assert.equal(includedTaxCents(10500n, "5"), 500n);
	assert.equal(includedTaxCents(11300n, "13"), 1300n);
	const gst = { id: "1", name: "GST", rate: "5", account_code: "1300" };
	const pst = { id: "2", name: "PST 7%", rate: "7", account_code: null };
	const bill = { kind: "receipt", amount_cents: 10500n, account_code: "6100", tax: gst };
	const item = (description, amount_cents, extra = {}) => ({ description, amount_cents, account_code: null, tax: null, no_tax: false, ...extra });
	// No items: the total includes the tax.
	assert.deepEqual(linesFromItems(bill, []).lines, [
		{ description: "GST 5% included in 105.00", amount: 500n, account_code: "1300" },
		{ description: "The receipt without tax", amount: 10000n, account_code: "6100" },
	]);
	// Items have it without choosing it; one says "no tax", one has another.
	assert.deepEqual(linesFromItems({ ...bill, amount_cents: 11221n }, [item("Hammer", 6000n, { account_code: "6200" }), item("Milk", 400n, { no_tax: true }), item("Bag", 300n, { tax: pst }), item("Screws", 4000n)]).lines, [
		{ description: "Hammer", amount: 6000n, account_code: "6200" },
		{ description: "GST 5% on 100.00 (2 items)", amount: 500n, account_code: "1300" },
		{ description: "Other items, with their tax", amount: 4721n, account_code: "6100" },
	]);
	// A delivery charge of 10.50 the items don't list: refused until it is an item too.
	assert.match(linesFromItems({ ...bill, amount_cents: 11550n }, [item("Hammer", 10000n)]).error, /add up to 105\.00, not the receipt's total of 115\.50 \(10\.50 short\)/);
	assert.deepEqual(linesFromItems({ ...bill, amount_cents: 11550n }, [item("Hammer", 10000n), item("Delivery", 1000n)]).lines, [
		{ description: "GST 5% on 110.00 (2 items)", amount: 550n, account_code: "1300" },
		{ description: "Other items", amount: 11000n, account_code: "6100" },
	]);
	// A whole-bill tax that isn't claimed back books nothing apart.
	assert.deepEqual(linesFromItems({ ...bill, tax: pst }, [item("Hammer", 6000n)]), { lines: [] });
	assert.match(linesFromItems({ ...bill, amount_cents: null }, []).error, /enter the receipt's amount/);
});

test("a store's per-line tax rounding: a cent or so goes on the biggest tax line; more is refused", async () => {
	const { linesFromItems } = await import("../lib/bill-routes.mjs");
	const gst = { id: "1", name: "GST", rate: "5", account_code: "1300" };
	const qst = { id: "3", name: "QST", rate: "9.975", account_code: "1310" };
	const item = (description, amount_cents) => ({ description, amount_cents, account_code: null, taxes: [], no_tax: false });
	// Three items of 0.33 with GST: 0.05 on them together, 3 × 0.02 = 0.06 as the store printed it.
	const bill = { kind: "receipt", amount_cents: 105n, account_code: "6100", taxes: [gst] };
	assert.deepEqual(linesFromItems(bill, [item("a", 33n), item("b", 33n), item("c", 33n)]).lines, [
		{ description: "GST 5% on 0.99 (3 items)", amount: 6n, account_code: "1300" },
		{ description: "Other items", amount: 99n, account_code: "6100" },
	]);
	// Two taxes on three items: up to 3 cents either way; the biggest tax (QST) takes it.
	const two = { ...bill, taxes: [gst, qst], amount_cents: 1000n + 50n + 100n - 2n };
	const lines = linesFromItems(two, [item("a", 300n), item("b", 300n), item("c", 400n)]).lines;
	assert.deepEqual(lines.map((l) => l.amount), [50n, 98n, 1000n]);
	assert.equal(lines.reduce((t, l) => t + l.amount, 0n), two.amount_cents, "the lines add up to the total");
	assert.match(linesFromItems({ ...two, amount_cents: 1140n }, [item("a", 300n), item("b", 300n), item("c", 400n)]).error, /0\.10 over/);
});

test("several taxes on one item or on the whole bill: each worked out on the same amount, booked on its own line", async () => {
	const { linesFromItems } = await import("../lib/bill-routes.mjs");
	const { includedTaxesCents, taxIdsOf } = await import("../lib/taxes.mjs");
	assert.deepEqual(includedTaxesCents(11200n, ["5", "7"]), [500n, 700n]);
	assert.deepEqual(includedTaxesCents(11498n, ["5", "9.975"]), [500n, 998n]);
	assert.deepEqual(taxIdsOf(["1", 2, "1"]), ["1", "2"]);
	assert.deepEqual(taxIdsOf("3"), ["3"]);
	assert.deepEqual(taxIdsOf(null), []);
	assert.equal(taxIdsOf(["x"]), null);
	const gst = { id: "1", name: "GST", rate: "5", account_code: "1300" };
	const qst = { id: "3", name: "QST", rate: "9.975", account_code: "1310" };
	const pst = { id: "2", name: "PST 7%", rate: "7", account_code: null };
	const item = (description, amount_cents, extra = {}) => ({ description, amount_cents, account_code: null, taxes: [], no_tax: false, ...extra });
	// An item with GST and QST: one line for each.
	assert.deepEqual(linesFromItems({ kind: "receipt", amount_cents: 11498n, account_code: "6100" }, [item("Chair", 10000n, { taxes: [gst, qst] })]).lines, [
		{ description: "GST 5% on 100.00 (1 item)", amount: 500n, account_code: "1300" },
		{ description: "QST 9.975% on 100.00 (1 item)", amount: 998n, account_code: "1310" },
		{ description: "Other items", amount: 10000n, account_code: "6100" },
	]);
	// The whole bill has GST and PST: items have both; PST (not claimed back) stays with the rest.
	const bill = { kind: "bill", amount_cents: 11200n, account_code: "6100", taxes: [gst, pst] };
	assert.deepEqual(linesFromItems(bill, [item("Desk", 10000n)]).lines, [
		{ description: "GST 5% on 100.00 (1 item)", amount: 500n, account_code: "1300" },
		{ description: "Other items, with their tax", amount: 10700n, account_code: "6100" },
	]);
	// No items: both are included in the total, and only GST is booked apart.
	assert.deepEqual(linesFromItems(bill, []).lines, [
		{ description: "GST 5% included in 112.00", amount: 500n, account_code: "1300" },
		{ description: "The bill without tax", amount: 10700n, account_code: "6100" },
	]);
	// An item's own taxes take the place of the bill's; no_tax means none.
	assert.deepEqual(linesFromItems({ ...bill, amount_cents: 20998n }, [item("Desk", 10000n, { taxes: [qst] }), item("Book", 10000n, { no_tax: true })]).lines, [
		{ description: "QST 9.975% on 100.00 (1 item)", amount: 998n, account_code: "1310" },
		{ description: "Other items", amount: 20000n, account_code: "6100" },
	]);
});

test("shareOfLines: payments in parts book every line of the bill exactly once", async () => {
	const { shareOfLines } = await import("../lib/bills.mjs");
	const lines = [6000n, 500n, 4800n];
	assert.deepEqual(shareOfLines(lines, 11300n, 0n, 11300n), lines, "one payment for all of it");
	const first = shareOfLines(lines, 11300n, 0n, 4000n);
	const second = shareOfLines(lines, 11300n, 4000n, 11000n);
	const third = shareOfLines(lines, 11300n, 11000n, 11300n);
	assert.equal(first.reduce((s, x) => s + x, 0n), 4000n);
	assert.deepEqual(lines.map((_, i) => first[i] + second[i] + third[i]), lines);
	assert.equal(shareOfLines(lines, 11300n, 0n, 12000n), null, "more than the bill: not shared out");
});

test("findSimilarBills: the same one, then similar ones, best first", () => {
	const bill = { vendor: "Costco Wholesale", invoice_number: "", bill_date: "2026-11-10", due_date: null, amount_cents: 10000n };
	const existing = [
		{ id: 1, vendor: "Costco", invoice_number: "", bill_date: "2026-11-10", due_date: null, amount_cents: "10000" },
		{ id: 2, vendor: "Hydro", invoice_number: "", bill_date: "2026-11-12", due_date: null, amount_cents: "10000" },
		{ id: 3, vendor: "Costco", invoice_number: "", bill_date: "2026-11-20", due_date: null, amount_cents: "10300" },
		{ id: 4, vendor: "Costco", invoice_number: "", bill_date: "2026-11-20", due_date: null, amount_cents: "20000" },
		{ id: 5, vendor: "Bell", invoice_number: "", bill_date: "2026-01-01", due_date: null, amount_cents: "10000" },
	];
	const r = findSimilarBills(bill, existing);
	assert.deepEqual(r.map((x) => [x.bill.id, x.same]), [[1, true], [2, false], [3, false]]);
	assert.deepEqual(findSimilarBills({ ...bill, vendor: "Nobody", amount_cents: 5n }, existing), []);
});
