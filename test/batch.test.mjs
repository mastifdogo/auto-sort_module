// ui/batch.js: what several ticked items have in common, and running one action over all of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// The page's scripts aren't modules: run it as the browser does and take what it defines.
const Batch0 = vm.runInNewContext(`${readFileSync(new URL("../ui/batch.js", import.meta.url), "utf8")}\n;Batch`, {});
// Its arrays come from another realm: hand them back as plain values to compare.
const plain = (x) => JSON.parse(JSON.stringify(x));
const Batch = { ...Batch0, common: (l) => plain(Batch0.common(l)), run: async (...a) => plain(await Batch0.run(...a)) };

test("common keeps only the choices every list has, in the first list's order", () => {
	const a = [["bill", "Bill"], ["receipt", "Receipt"], ["doc:invoice", "Doc"]];
	const b = [["doc:invoice", "Doc"], ["bill", "Bill"]];
	assert.deepEqual(Batch.common([a, b]), [["bill", "Bill"], ["doc:invoice", "Doc"]]);
	assert.deepEqual(Batch.common([a]), a);
	assert.deepEqual(Batch.common([]), []);
	assert.deepEqual(Batch.common([a, []]), []);
});

test("run does each item in turn, and reports skipped and failed ones without stopping", async () => {
	const seen = [];
	const r = await Batch.run([1, 2, 3, 4], async (n) => {
		seen.push(n);
		if (n === 2) return { skipped: "looks like one already here" };
		if (n === 3) throw new Error("refused");
		return { ok: true };
	});
	assert.deepEqual(seen, [1, 2, 3, 4]);
	assert.deepEqual(r.done, [1, 4]);
	assert.deepEqual(r.skipped, [{ item: 2, why: "looks like one already here" }]);
	assert.deepEqual(r.failed, [{ item: 3, error: "refused" }]);
	const text = Batch.summary(r, { noun: "file", did: "sent", name: (n) => `f${n}` });
	assert.match(text, /^2 files sent\./);
	assert.match(text, /f2 \(looks like one already here\)/);
	assert.match(text, /f3: refused/);
});

test("an error marked stop fails the rest without calling them (the AI isn't set up)", async () => {
	const seen = [];
	const r = await Batch.run(["a", "b", "c"], async (x) => {
		seen.push(x);
		if (x === "a") throw Object.assign(new Error("not allowed"), { stop: true });
	});
	assert.deepEqual(seen, ["a"]);
	assert.equal(r.failed.length, 3);
	assert.equal(r.done.length, 0);
});

test("progress is told each step and the end; one item reads in the singular", async () => {
	const steps = [];
	const r = await Batch.run(["x"], async () => null, (i, n) => steps.push([i, n]));
	assert.deepEqual(steps, [[0, 1], [1, 1]]);
	assert.equal(Batch.summary(r, { noun: "bill", did: "approved" }), "1 bill approved.");
	assert.equal(Batch.summary({ done: [], skipped: [], failed: [] }, { did: "x" }), "Nothing to do.");
});
