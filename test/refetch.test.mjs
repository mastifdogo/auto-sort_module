// Email files whose document lost its file are fetched again from the mailbox (lib/refetch.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { partsToTry, refetcher, sha256 } from "../lib/refetch.mjs";

const PDF = Buffer.from("%PDF-1.4 hydro bill march");
const OTHER = Buffer.from("%PDF-1.4 a logo");
const EML = Buffer.from("From: a@b\r\nSubject: hi\r\n\r\nbody");
const notFound = (m) => Object.assign(new Error(m), { status: 404 });

/** A stand-in Ledger: documents (with or without their file), a mailbox, bills. refill: whether ensure() puts a lost file back (the Ledger fix). */
function fakeLedger({ refill = true } = {}) {
	const docs = new Map(); // id -> { id, sha256, source, kind, filename, file: Buffer|null }
	let next = 100;
	const billUpdates = [];
	const ctx = {
		id: "categorizer",
		log: { info() {}, warn() {}, error() {} },
		documents: {
			async get(id) {
				const d = docs.get(Number(id));
				if (!d) throw notFound("no such document");
				return { ...d };
			},
			async read(id) {
				const d = docs.get(Number(id));
				if (!d?.file) throw notFound("the document's file is missing");
				return d.file;
			},
			async remove(id) {
				const d = docs.get(Number(id));
				if (!d) throw notFound("no");
				if (d.source !== "categorizer") throw Object.assign(new Error("not yours"), { status: 403 });
				docs.delete(Number(id));
			},
		},
		mail: {
			messages: new Map(),
			async message(id) {
				const m = this.messages.get(id);
				if (!m) throw notFound("gone");
				return { attachments: m.attachments.map((a) => ({ attachmentId: a.id, filename: a.name, size: a.data.length })) };
			},
			async attachment(id, aid) {
				return this.messages.get(id).attachments.find((a) => a.id === aid).data;
			},
			async raw(id) {
				return this.messages.get(id).raw;
			},
		},
		bills: { async update(id, change) { billUpdates.push([id, change]); return {}; } },
	};
	const files = {
		async fileDocument(input) {
			const sha = sha256(input.data);
			const dup = [...docs.values()].find((d) => d.sha256 === sha);
			if (dup) {
				if (refill && !dup.file) dup.file = input.data;
				return { id: dup.id, added: false };
			}
			const id = next++;
			docs.set(id, { id, sha256: sha, source: "categorizer", kind: input.kind, filename: input.filename, file: input.data });
			return { id, added: true };
		},
	};
	return { ctx, files, docs, billUpdates };
}

function fakeDb(rows) {
	const marks = new Map();
	const remaps = [];
	return {
		marks, remaps, rows,
		async page({ afterId, onlyMissing, limit }) {
			return rows.filter((r) => Number(r.id) > afterId && (!onlyMissing || r.file_missing_since)).slice(0, limit);
		},
		async mark(id, m) {
			marks.set(Number(id), m);
			const r = rows.find((x) => Number(x.id) === Number(id));
			r.file_missing_since = m.missing ? r.file_missing_since ?? new Date() : null;
		},
		async remap(oldId, newId) {
			remaps.push([oldId, newId]);
			for (const r of rows) if (Number(r.document_id) === oldId) r.document_id = newId;
			return [7];
		},
	};
}

const row = (over = {}) => ({ id: 1, name: "hydro.pdf", content_type: "application/pdf", size_bytes: PDF.length, sha256: sha256(PDF), document_id: 10, mail_folder: "gmail:me@x.ca", mail_uid: "m1", file_missing_since: null, ...over });
const MB = async () => ({ folder: "gmail:me@x.ca", maxBytes: 25 * 1024 * 1024 });

test("the attachment of the same name is tried first, an .eml file's email itself before any", () => {
	const atts = [{ attachmentId: "a", filename: "logo.png", size: 5 }, { attachmentId: "b", filename: "Hydro.pdf", size: 9 }, { attachmentId: "c", filename: "huge.pdf", size: 1e9 }];
	assert.deepEqual(partsToTry({ name: "hydro.pdf", size_bytes: 9 }, atts, 1e6).map((p) => p.attachmentId ?? "raw"), ["b", "a", "raw"]);
	assert.deepEqual(partsToTry({ name: "x.eml", content_type: "message/rfc822" }, atts, 1e6).map((p) => p.attachmentId ?? "raw"), ["raw", "a", "b"]);
});

test("a file present is left alone; a missing one is put back into the same document from its email", async () => {
	const L = fakeLedger();
	L.docs.set(10, { id: 10, sha256: sha256(PDF), source: "categorizer", kind: "bill", filename: "hydro.pdf", file: null });
	L.docs.set(11, { id: 11, sha256: "x", source: "categorizer", kind: "other", filename: "ok.pdf", file: Buffer.from("ok") });
	L.ctx.mail.messages.set("m1", { attachments: [{ id: "a", name: "logo.pdf", data: OTHER }, { id: "b", name: "hydro.pdf", data: PDF }] });
	const db = fakeDb([row(), row({ id: 2, document_id: 11, sha256: "x", mail_uid: "m2" })]);
	const r = await refetcher({ ...L, db, mailbox: MB }).run();
	assert.deepEqual([r.checked, r.present, r.restored, r.missing], [2, 1, 1, 0]);
	assert.equal(L.docs.get(10).file, PDF, "the same document has its file again");
	assert.deepEqual(db.remaps, [], "nothing points elsewhere");
	assert.equal(db.marks.get(1).note, "fetched again from email");
	assert.ok(!db.marks.has(2));
});

test("a saved email (.eml) comes back from the message itself", async () => {
	const L = fakeLedger();
	L.docs.set(10, { id: 10, sha256: sha256(EML), source: "categorizer", kind: "other", filename: "hi.eml", file: null });
	L.ctx.mail.messages.set("m1", { attachments: [], raw: EML });
	const db = fakeDb([row({ name: "hi.eml", content_type: "message/rfc822", sha256: sha256(EML), size_bytes: EML.length })]);
	const r = await refetcher({ ...L, db, mailbox: MB }).run();
	assert.equal(r.restored, 1);
	assert.equal(L.docs.get(10).file, EML);
});

test("only bytes that are exactly the lost file are taken; otherwise it stays missing and says why", async () => {
	const L = fakeLedger();
	L.docs.set(10, { id: 10, sha256: sha256(PDF), source: "categorizer", kind: "bill", filename: "hydro.pdf", file: null });
	L.ctx.mail.messages.set("m1", { attachments: [{ id: "b", name: "hydro.pdf", data: OTHER }], raw: EML });
	const db = fakeDb([row(), row({ id: 2, mail_uid: "gone" }), row({ id: 3, mail_folder: "imap:other@x.ca" })]);
	const r = await refetcher({ ...L, db, mailbox: MB }).run();
	assert.deepEqual([r.restored, r.missing], [0, 3]);
	assert.match(db.marks.get(1).note, /no longer has this file/);
	assert.match(db.marks.get(2).note, /isn't in the mailbox/);
	assert.match(db.marks.get(3).note, /another mailbox/);
	assert.equal(L.docs.get(10).file, null);
});

test("on an older Ledger a document of this module's is replaced and every row and the Ledger bill follow", async () => {
	const L = fakeLedger({ refill: false });
	L.docs.set(10, { id: 10, sha256: sha256(PDF), source: "categorizer", kind: "bill", filename: "hydro.pdf", file: null });
	L.ctx.mail.messages.set("m1", { attachments: [{ id: "b", name: "hydro.pdf", data: PDF }] });
	const db = fakeDb([row()]);
	const r = await refetcher({ ...L, db, mailbox: MB }).run();
	assert.equal(r.restored, 1);
	assert.ok(!L.docs.has(10));
	assert.deepEqual(db.remaps, [[10, 100]]);
	assert.equal(L.docs.get(100).file, PDF);
	assert.deepEqual(L.billUpdates, [[7, { document_id: 100 }]]);
});

test("on an older Ledger a document someone else filed is left alone", async () => {
	const L = fakeLedger({ refill: false });
	L.docs.set(10, { id: 10, sha256: sha256(PDF), source: "user", kind: "bill", filename: "hydro.pdf", file: null });
	L.ctx.mail.messages.set("m1", { attachments: [{ id: "b", name: "hydro.pdf", data: PDF }] });
	const db = fakeDb([row()]);
	const r = await refetcher({ ...L, db, mailbox: MB }).run();
	assert.equal(r.missing, 1);
	assert.match(db.marks.get(1).note, /Ledger has to be updated/);
	assert.ok(L.docs.has(10));
});

test("a document gone altogether is filed again and the rows point at it", async () => {
	const L = fakeLedger();
	L.ctx.mail.messages.set("m1", { attachments: [{ id: "b", name: "hydro.pdf", data: PDF }] });
	const db = fakeDb([row()]);
	const r = await refetcher({ ...L, db, mailbox: MB }).run();
	assert.equal(r.restored, 1);
	assert.deepEqual(db.remaps, [[10, 100]]);
});

test("without a mailbox nothing is fetched; the file is marked missing with the reason", async () => {
	const L = fakeLedger();
	L.docs.set(10, { id: 10, sha256: sha256(PDF), source: "categorizer", kind: "bill", filename: "hydro.pdf", file: null });
	const db = fakeDb([row()]);
	const r = await refetcher({ ...L, db, mailbox: async () => { throw new Error("no mailbox is connected"); } }).run();
	assert.equal(r.missing, 1);
	assert.equal(db.marks.get(1).note, "no mailbox is connected");
	// The daily run looks only at files still missing.
	const again = await refetcher({ ...L, db, mailbox: MB }).run({ all: false });
	assert.equal(again.checked, 1);
});
