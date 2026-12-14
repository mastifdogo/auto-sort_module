// Ticking several items in a list (the Inbox, Bills, Receipts) and doing one thing to all of them.
// The page does each item as a person would, one after another, through the same routes as its own
// buttons: the server still decides what each item allows, and what it refuses is reported, not hidden.
"use strict";
const Batch = (() => {
	/** The [value, label] choices every list has, in the first list's order. */
	function common(lists) {
		if (!lists.length) return [];
		const rest = lists.slice(1).map((l) => new Set(l.map(([v]) => v)));
		return lists[0].filter(([v]) => rest.every((s) => s.has(v)));
	}

	/**
	 * Runs fn(item) for each item, one at a time. fn returns "skipped" (with a reason in a thrown or
	 * returned { skipped: reason }) to leave an item as it is; a throw is a failure. Never stops early
	 * unless fn throws an error with stop: true (the AI not set up, say), which fails the rest too.
	 * → { done: [item], skipped: [{ item, why }], failed: [{ item, error }] }
	 */
	async function run(items, fn, progress = () => {}) {
		const out = { done: [], skipped: [], failed: [] };
		let stopped = null;
		for (const [i, item] of items.entries()) {
			progress(i, items.length, item);
			if (stopped) { out.failed.push({ item, error: stopped }); continue; }
			try {
				const r = await fn(item);
				if (r && typeof r === "object" && "skipped" in r) out.skipped.push({ item, why: r.skipped });
				else out.done.push(item);
			} catch (e) {
				const error = e?.message || String(e);
				out.failed.push({ item, error });
				if (e?.stop) stopped = error;
			}
		}
		progress(items.length, items.length, null);
		return out;
	}

	const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

	/** One message for what a run did: "3 bills approved. 1 skipped: … 1 failed: name: why". */
	function summary(r, { noun = "item", nouns, did, name = (x) => String(x) }) {
		const parts = [];
		if (r.done.length) parts.push(`${plural(r.done.length, noun, nouns)} ${did}.`);
		if (r.skipped.length) parts.push(`${r.skipped.length} left as ${r.skipped.length === 1 ? "it was" : "they were"}: ${r.skipped.map((s) => `${name(s.item)} (${s.why})`).join("; ")}.`);
		if (r.failed.length) parts.push(`${r.failed.length} couldn't be done: ${r.failed.map((f) => `${name(f.item)}: ${f.error}`).join("; ")}`);
		return parts.join("\n") || "Nothing to do.";
	}

	return { common, run, summary, plural };
})();
