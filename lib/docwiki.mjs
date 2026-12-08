// DocWiki, the owner's document archive (mastifdogo/DMS), through Ledger's ctx.docwiki (Ledger
// 0.44.0, feature-detected so "ledger" stays lower). A scan or inbox file that isn't for the books
// (a letter, a warranty, a medical form) is sent there and not kept in Ledger: the network scan
// goes straight to DocWiki; a camera scan or an inbox file is sent and then deleted from the inbox
// with its document. A person chooses this each time; nothing is sent because the AI said so.
// If DocWiki can't take the file (away, its NAS away, refused), the file stays in the inbox and
// the person is told: it is never lost.

/** The media types DocWiki takes (Ledger's list when it gives one). */
const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/tiff", "image/heic", "image/heif"];

/** For the page: whether "Send to DocWiki" can be offered, and if not, what to tell the person. */
export async function docwikiState(ctx) {
	if (!ctx.docwiki) return { available: false, why: "Sending files to DocWiki needs Ledger 0.44.0 or newer.", types: TYPES };
	const st = await ctx.docwiki.status();
	const types = Array.isArray(st.types) && st.types.length ? st.types : TYPES;
	if (!st.configured) return { available: false, why: "DocWiki isn't connected: an admin can connect it under Settings → DocWiki.", types };
	if (!st.allowed) return { available: false, why: `To send files to DocWiki, an admin can allow ${ctx.name} under Settings → DocWiki.`, types };
	return { available: true, why: "", types, url: st.url };
}

/** Why a file of this type can't go to DocWiki, or "" when it can. */
export function docwikiTypeWhy(type, types = TYPES) {
	const t = String(type ?? "").toLowerCase().split(";")[0].trim();
	return types.includes(t) ? "" : `DocWiki only takes PDFs and pictures, not ${t || "this kind of file"}`;
}

/**
 * Sends a file → { id, url, duplicate }, or throws an HttpError for the page: 409 / 403 with where
 * to fix it, 422 a type DocWiki doesn't take, 503 try again later, 502 refused.
 */
export async function sendToDocwiki(ctx, { filename, data, content_type }) {
	const st = await docwikiState(ctx);
	if (!st.available) throw new ctx.HttpError(409, st.why);
	const why = docwikiTypeWhy(content_type, st.types);
	if (why) throw new ctx.HttpError(422, why);
	try {
		const r = await ctx.docwiki.send({ filename, data, content_type: String(content_type).split(";")[0].trim() });
		return { id: r.id, url: r.url, duplicate: !!r.duplicate };
	} catch (err) {
		const status = [403, 409, 413, 422, 502, 503].includes(err?.status) ? err.status : 502;
		throw new ctx.HttpError(status, `DocWiki didn't take it: ${String(err?.message || err)}`);
	}
}
