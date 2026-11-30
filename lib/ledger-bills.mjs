// Bills in Ledger (Ledger 0.39.0, ctx.bills): Ledger keeps vendors' bills itself, on its Bills
// page. From 0.37.0 an approved bill is entered there (ctx.bills.create) instead of this module
// posting its entry by hand: Ledger posts the entry (the lines debited, the vendor's own account
// credited), tags it unpaid, and shows the bill with what is paid and left. The module keeps its
// own row (what was read, the inbox, the statement rows that pay it) with `ledger_bill_id`.
// Pure helpers here; the routes are in lib/bill-routes.mjs.

/** "0.40.0" ≥ "0.39.0"; a version that can't be read counts as old. */
export function atLeast(version, min) {
	const v = String(version ?? "").replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10));
	const m = String(min).split(".").map(Number);
	if (v.length < 3 || v.slice(0, 3).some((x) => !Number.isFinite(x))) return false;
	for (let i = 0; i < 3; i++) if (v[i] !== m[i]) return v[i] > m[i];
	return true;
}

/** The kind a vendor's bill is filed as in Ledger's Documents: "bill" since Ledger 0.40.0, "invoice" before. */
export const billDocumentKind = (ledgerVersion) => (atLeast(ledgerVersion, "0.40.0") ? "bill" : "invoice");

/** Whether this Ledger keeps bills (0.39.0). */
export const ledgerBillsOn = (ctx) => typeof ctx?.bills?.create === "function" && typeof ctx.bills.get === "function";

/**
 * Whether an approved bill goes to Ledger's Bills (→ "" ) or is posted by the module as before
 * (→ the reason, for /status and the bill's page). Only a bill (not a receipt, not a statement's
 * stand-in) with a vendor on Ledger's list, going through the account Ledger tags accounts payable:
 * Ledger credits the vendor's own account under that one, so an account chosen under Settings that
 * isn't tagged keeps the module's own posting (the user's choice stands).
 */
export function ledgerBillWhy({ on, bill, vendorEntity, ap }) {
	if (!on) return "this Ledger has no Bills page (Ledger 0.39.0)";
	if (bill.kind !== "bill") return "receipts are posted by this module";
	if (bill.standin_account_code) return "a bill made from a statement is posted with its stand-in";
	if (!vendorEntity) return "it has no vendor";
	if (!ap) return "no accounts payable account";
	if (ap.kind !== "payable" || ap.entity) return `the accounts payable account chosen under Settings (${ap.code}) isn't the one Ledger tags accounts payable`;
	return "";
}

/** The bill's lines as Ledger takes them: its split lines, else one line for the whole amount. */
export function ledgerLines(bill, splitLines = []) {
	if (splitLines.length > 0) return splitLines.map((l) => ({ account_code: l.account_code, amount_cents: BigInt(l.amount_cents), memo: String(l.description ?? "").slice(0, 500) }));
	return [{ account_code: bill.account_code, amount_cents: BigInt(bill.amount_cents), memo: "" }];
}

/** The description of a bill's entry, as the module has always written it. */
export function billDescription(bill) {
	const what = bill.kind === "receipt" ? "receipt" : "invoice";
	const number = String(bill.invoice_number ?? "").trim();
	return `${bill.vendor || (bill.kind === "receipt" ? "Receipt" : "Bill")}${number ? ` ${what} ${number}` : ` ${bill.kind}`}`.slice(0, 500);
}

/** What ctx.bills.create is given for a bill a person approved. */
export function ledgerBillInput(bill, { vendorEntity, lines, date }) {
	const due = bill.due_date && String(bill.due_date) >= date ? String(bill.due_date) : null;
	return {
		entity_id: Number(vendorEntity),
		bill_date: date,
		...(due ? { due_date: due } : {}),
		number: String(bill.invoice_number ?? "").trim().slice(0, 100),
		description: billDescription(bill),
		currency: bill.currency,
		...(bill.document_id != null ? { document_id: Number(bill.document_id) } : {}),
		lines,
	};
}

/**
 * A bill Ledger already has with the same vendor and number (not void), from ctx.bills.list →
 * { same: bill } when it is this one (same currency and total: it is taken as this bill's, nothing is
 * entered twice), { other: bill } when it differs, or {} when there is none.
 */
export function sameNumber(found, { number, currency, amount_cents }) {
	const n = String(number ?? "").trim().toLowerCase();
	if (!n) return {};
	const b = (found ?? []).find((x) => x.status !== "void" && String(x.number ?? "").trim().toLowerCase() === n);
	if (!b) return {};
	return String(b.currency).trim() === String(currency).trim() && BigInt(b.total_cents) === BigInt(amount_cents) ? { same: b } : { other: b };
}

/** Lines the same: account and amount, in order. */
export function sameLines(a, b) {
	return a.length === b.length && a.every((l, i) => l.account_code === b[i].account_code && BigInt(l.amount_cents) === BigInt(b[i].amount_cents));
}
