// Files from email that lost their file: fetched again from the mailbox (0.41.0).
//
// Every inbox file is one of Ledger's Documents, and the document's file lives on Ledger's data
// share. When a server is moved without that share, or books are restored from an uploaded dump
// file (tables only), the rows are there but the files aren't: the inbox shows them as missing,
// and the bills and statements made from them have no file. A file that came from email still is
// in the mailbox, and the inbox kept which message it came from (mail_folder, mail_uid) and its
// sha256. So the server looks: at startup (when a move or a restore has just happened), once a day
// for files still missing, and when a person asks. For each email file whose document can't be
// read it opens the message, finds the attachment (or the saved email itself) with exactly the
// same bytes, and puts it back:
//
// - Ledger ≥ the release with refillDocument: ctx.documents.ensure() with the same bytes writes
//   the file back into the same document. Same id, tags, read-out data and bill link: nothing
//   else changes.
// - An older Ledger hands back the same document, still without its file. Then a document this
//   module filed is replaced: removed, filed again, and every row here that pointed at the old one
//   (and the Ledger bill it is attached to) points at the new one. Tags on the document come back
//   with the hourly bill sync; read-out data is read again when it is needed. A document a person
//   or another module filed is left alone (a module may not remove it) and the note says so.
//
// Nothing is posted, sent or deleted from the mailbox, and no AI is asked: only bytes that are
// exactly the lost file are put back.

import { createHash } from "node:crypto";
import { fileName, notFound404 } from "./files.mjs";

const PAGE = 100;
const MAX_PER_RUN = 2000;
const RETRY_HOURS = 24;

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const isEml = (f) => /^message\/rfc822\b/i.test(f.content_type || "") || /\.eml$/i.test(f.name || "");
const norm = (s) => String(s ?? "").trim().toLowerCase();

/**
 * The order to try a message's parts in, for the file `f` (pure): the saved email itself first for
 * an .eml, then attachments of the same name, then the same size, then the rest (too large ones
 * left out). → [{ raw: true } | { attachmentId, name }].
 */
export function partsToTry(f, attachments, maxBytes) {
	const list = (attachments ?? [])
		.filter((a) => !(Number(a.size) > maxBytes))
		.map((a) => ({ attachmentId: a.attachmentId, name: String(a.filename ?? ""), size: Number(a.size) || 0 }));
	const score = (a) => (norm(a.name) === norm(f.name) ? 0 : a.size && a.size === Number(f.size_bytes) ? 1 : 2);
	const ordered = list.map((a, i) => ({ a, i })).sort((x, y) => score(x.a) - score(y.a) || x.i - y.i).map((x) => x.a);
	return isEml(f) ? [{ raw: true }, ...ordered] : [...ordered, { raw: true }];
}

/**
 * deps: { ctx, files: { fileDocument }, db, mailbox() }
 *   db.page({ afterId, onlyMissing, limit }) → inbox rows from email (id ascending)
 *   db.mark(id, { missing: boolean, note })
 *   db.remap(oldId, newId) → the Ledger bill ids attached to the document
 *   mailbox() → { folder, maxBytes } or throws an Error saying why mail can't be read
 */
export function refetcher({ ctx, files, db, mailbox }) {
	/** Whether a document's file can be read: → { doc, ok }. doc is null when the document itself is gone. */
	async function present(documentId) {
		let doc = null;
		try {
			doc = await ctx.documents.get(documentId);
		} catch (err) {
			if (!notFound404(err)) throw err;
			return { doc: null, ok: false };
		}
		try {
			const data = await ctx.documents.read(documentId);
			return { doc, ok: Boolean(data?.length) };
		} catch (err) {
			if (!notFound404(err)) throw err;
			return { doc, ok: false };
		}
	}

	/** The bytes of the message part that is exactly this file, or null (note says why). */
	async function findBytes(f, want, mb) {
		if (f.mail_folder && f.mail_folder !== mb.folder) return { data: null, note: "it came from another mailbox than the one Ledger is connected to now" };
		let msg;
		try {
			msg = await ctx.mail.message(f.mail_uid);
		} catch (err) {
			if (notFound404(err)) return { data: null, note: "its email isn't in the mailbox any more" };
			throw err;
		}
		for (const p of partsToTry(f, msg?.attachments, mb.maxBytes)) {
			let data;
			try {
				data = p.raw ? await ctx.mail.raw(f.mail_uid) : await ctx.mail.attachment(f.mail_uid, p.attachmentId);
			} catch (err) {
				if (notFound404(err)) continue;
				throw err;
			}
			if (!data?.length) continue;
			if (want ? sha256(data) === want : p.name && norm(p.name) === norm(f.name) && data.length === Number(f.size_bytes)) return { data, note: "" };
		}
		return { data: null, note: "its email no longer has this file" };
	}

	/** Files the bytes again with the old document's details; details that no longer fit are left out. */
	async function file(f, doc, data, user) {
		const base = { kind: doc?.kind ?? "other", filename: fileName(doc?.filename || f.name, f.content_type), data, content_type: f.content_type || undefined };
		const full = { ...base, title: doc?.title || undefined, doc_date: doc?.doc_date || undefined, entity_id: doc?.entity_id ?? undefined, account_code: doc?.account_code ?? undefined, note: doc?.note || undefined };
		try {
			return await files.fileDocument(full, user, { announce: false });
		} catch (err) {
			if (err?.status !== 422) throw err;
			return files.fileDocument(base, user, { announce: false });
		}
	}

	/** Puts one file back → "restored" | "replaced" | "missing" (with db.mark done). */
	async function one(f, mb, user) {
		const oldId = Number(f.document_id);
		const { doc, ok } = await present(oldId);
		if (ok) {
			if (f.file_missing_since) await db.mark(f.id, { missing: false, note: "" });
			return "present";
		}
		const miss = (note) => db.mark(f.id, { missing: true, note }).then(() => "missing");
		if (mb.error) return miss(mb.error);
		const want = f.sha256 || doc?.sha256 || "";
		const { data, note } = await findBytes(f, want, mb);
		if (!data) return miss(note);

		let got = await file(f, doc, data, user);
		if (got.id === oldId) {
			if ((await present(oldId)).ok) {
				await db.mark(f.id, { missing: false, note: "fetched again from email" });
				return "restored";
			}
			// An older Ledger: the document stays without its file. Replace it, if it is ours to replace.
			if (!doc || doc.source !== ctx.id) return miss("found in the email, but Ledger has to be updated to put it back (the document was filed by someone else)");
			try {
				await ctx.documents.remove(oldId);
			} catch (err) {
				if (!notFound404(err)) return miss(`found in the email, but the old document couldn't be replaced: ${String(err?.message || err)}`);
			}
			got = await file(f, doc, data, user);
		} else if (!(await present(got.id)).ok) {
			return miss("found in the email, but Ledger has to be updated to put it back");
		}
		const billIds = await db.remap(oldId, got.id);
		for (const id of billIds) {
			await ctx.bills.update(id, { document_id: got.id }, user).catch((err) =>
				ctx.log.warn("the bill in Ledger couldn't be given its file again", { bill: String(id), document: String(got.id), err: String(err?.message || err) }));
		}
		await db.mark(f.id, { missing: false, note: "fetched again from email" });
		ctx.log.info("a missing email file was fetched again", { file: String(f.id), old_document: String(oldId), document: String(got.id) });
		return "replaced";
	}

	/**
	 * Looks at the email files (all of them, or only those found missing before and not tried in
	 * the last day), and puts back what it can → { checked, missing, restored, unavailable }.
	 */
	async function run({ all = true, force = false, user = null, onProgress = () => {} } = {}) {
		const r = { checked: 0, present: 0, restored: 0, missing: 0, notes: {} };
		let mb;
		try {
			mb = await mailbox();
		} catch (err) {
			mb = { error: String(err?.message || err) };
		}
		let afterId = 0;
		while (r.checked < MAX_PER_RUN) {
			const rows = await db.page({ afterId, onlyMissing: !all, retryHours: force ? 0 : RETRY_HOURS, limit: PAGE });
			if (rows.length === 0) break;
			for (const f of rows) {
				afterId = Number(f.id);
				r.checked++;
				let how;
				try {
					how = await one(f, mb, user);
				} catch (err) {
					const status = Number(err?.status) || 0;
					// The mailbox or Ledger being away: stop, and try again later.
					if (status >= 500 || /ECONN|ETIMEDOUT|EPIPE|socket|timeout/i.test(String(err?.code ?? err?.message ?? ""))) throw err;
					how = await db.mark(f.id, { missing: true, note: String(err?.message || err).slice(0, 300) }).then(() => "missing");
				}
				if (how === "present") r.present++;
				else if (how === "missing") r.missing++;
				else r.restored++;
				onProgress(r);
			}
		}
		return r;
	}

	return { run, one, present };
}

/** The SQL behind refetcher's db, over the module's tables. */
export function refetchDb({ q, T }) {
	return {
		async page({ afterId, onlyMissing, retryHours, limit }) {
			const { rows } = await q(
				`SELECT id, name, content_type, size_bytes, sha256, document_id, mail_folder, mail_uid, file_missing_since
				   FROM ${T("inbox_files")}
				  WHERE id > $1 AND origin = 'email' AND mail_uid <> '' AND document_id IS NOT NULL AND status <> 'uploading'
				    AND (NOT $2::boolean OR (file_missing_since IS NOT NULL AND (refetch_tried_at IS NULL OR refetch_tried_at < now() - make_interval(hours => $3::int))))
				  ORDER BY id LIMIT $4`,
				[String(afterId), onlyMissing, retryHours, limit],
			);
			return rows;
		},
		async mark(id, { missing, note }) {
			await q(
				`UPDATE ${T("inbox_files")} SET file_missing_since = CASE WHEN $2::boolean THEN COALESCE(file_missing_since, now()) END,
				        refetch_tried_at = now(), refetch_note = $3 WHERE id = $1`,
				[String(id), missing, String(note ?? "").slice(0, 500)],
			);
		},
		/** Every row that pointed at the old document points at the new one → Ledger bill ids to re-attach. */
		async remap(oldId, newId) {
			const p = [String(oldId), String(newId)];
			for (const t of ["inbox_files", "bill_documents", "statement_files", "received_files"]) {
				await q(`UPDATE ${T(t)} SET document_id = $2 WHERE document_id = $1`, p);
			}
			const { rows } = await q(
				`SELECT DISTINCT b.ledger_bill_id FROM ${T("bills")} b JOIN ${T("bill_documents")} d ON d.bill_id = b.id
				  WHERE d.document_id = $1 AND b.ledger_bill_id IS NOT NULL`,
				[String(newId)],
			);
			return rows.map((r) => Number(r.ledger_bill_id));
		},
	};
}
