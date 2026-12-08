// A network scan that isn't for the books (lib/scanner-routes.mjs, to: "docwiki") goes straight to
// DocWiki through ctx.docwiki and is never filed in Ledger; when DocWiki can't take it, it lands in
// the inbox as any scan does, so it isn't lost. A fake eSCL scanner on 127.0.0.1 answers.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { fakeDocuments, start } from "./fake-ledger.mjs";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n");

async function fakeScanner(t) {
	const caps = `<?xml version="1.0"?><scan:ScannerCapabilities xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
<pwg:MakeAndModel>Test Scanner</pwg:MakeAndModel><scan:Platen><scan:PlatenInputCaps><scan:MaxWidth>2550</scan:MaxWidth><scan:MaxHeight>3508</scan:MaxHeight>
<scan:SettingProfiles><scan:SettingProfile><scan:ColorModes><scan:ColorMode>RGB24</scan:ColorMode></scan:ColorModes>
<scan:DocumentFormats><pwg:DocumentFormat>application/pdf</pwg:DocumentFormat></scan:DocumentFormats>
<scan:SupportedResolutions><scan:DiscreteResolutions><scan:DiscreteResolution><scan:XResolution>300</scan:XResolution><scan:YResolution>300</scan:YResolution></scan:DiscreteResolution></scan:DiscreteResolutions></scan:SupportedResolutions>
</scan:SettingProfile></scan:SettingProfiles></scan:PlatenInputCaps></scan:Platen></scan:ScannerCapabilities>`;
	const server = createServer((req, res) => {
		req.resume();
		req.on("end", () => {
			if (req.url === "/eSCL/ScannerCapabilities") return res.writeHead(200, { "Content-Type": "text/xml" }).end(caps);
			if (req.url === "/eSCL/ScannerStatus") return res.writeHead(200, { "Content-Type": "text/xml" }).end("<scan:ScannerStatus><pwg:State>Idle</pwg:State></scan:ScannerStatus>");
			if (req.method === "POST" && req.url === "/eSCL/ScanJobs") return res.writeHead(201, { Location: "/eSCL/ScanJobs/1" }).end();
			if (req.url === "/eSCL/ScanJobs/1/NextDocument") return res.writeHead(200, { "Content-Type": "application/pdf" }).end(PDF);
			res.writeHead(req.method === "DELETE" ? 200 : 404).end();
		});
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	t.after(() => new Promise((r) => server.close(r)));
	return `http://127.0.0.1:${server.address().port}/eSCL`;
}

function fakeDocwiki({ allowed = true, away = false } = {}) {
	const sent = [];
	return {
		sent,
		api: {
			status: async () => ({ configured: true, allowed, url: "https://dms.lan", types: ["application/pdf", "image/jpeg"] }),
			send: async (f) => {
				if (away) throw Object.assign(new Error("DocWiki can't take files right now"), { status: 503 });
				sent.push(f);
				return { id: 7, duplicate: false, url: "https://dms.lan/documents/7" };
			},
		},
	};
}

async function scanWith(t, dw, body) {
	const url = await fakeScanner(t);
	const documents = fakeDocuments();
	const inboxRows = [];
	const L = await start({
		documents,
		settings: { scanner_url: url },
		more: { docwiki: dw.api },
		answers: [[/^INSERT INTO mod_categorizer\.inbox_files \(name, content_type, size_bytes, sha256/, (_s, p) => (inboxRows.push(p), [{ id: 9n }])]],
	});
	const r = await L.call("POST /scans", { body });
	if (r.status !== 202) return { r, documents, inboxRows };
	let job = r.body;
	for (let i = 0; i < 100 && job.status === "scanning"; i++) {
		await new Promise((res) => setTimeout(res, 50));
		job = await L.call("GET /scans/:id", { params: { id: job.id } });
	}
	return { job, documents, inboxRows };
}

test("a scan for DocWiki goes there and nothing is filed in Ledger", async (t) => {
	const dw = fakeDocwiki();
	const { job, documents, inboxRows } = await scanWith(t, dw, { to: "docwiki", name: "letter.pdf" });
	assert.equal(job.status, "done", job.error ?? "");
	assert.deepEqual([job.docwiki?.id, job.file_id, job.file_name], [7, null, "letter.pdf"]);
	assert.deepEqual([dw.sent.length, dw.sent[0].content_type, dw.sent[0].data.equals(PDF)], [1, "application/pdf", true]);
	assert.deepEqual([documents.docs.size, inboxRows.length], [0, 0], "no document and no inbox row in Ledger");
});

test("a scan DocWiki can't take lands in the inbox, and the page is told why", async (t) => {
	const dw = fakeDocwiki({ away: true });
	const { job, documents, inboxRows } = await scanWith(t, dw, { to: "docwiki", name: "letter.pdf" });
	assert.equal(job.status, "done", job.error ?? "");
	assert.equal(job.file_id, 9n);
	assert.match(job.docwiki_error, /can't take files right now/);
	assert.deepEqual([documents.docs.size, inboxRows.length], [1, 1]);
});

test("a scan for DocWiki is refused before scanning when the module isn't allowed; a plain scan goes to the inbox", async (t) => {
	await assert.rejects(async () => {
		const url = await fakeScanner(t);
		const L = await start({ settings: { scanner_url: url }, more: { docwiki: fakeDocwiki({ allowed: false }).api } });
		await L.call("POST /scans", { body: { to: "docwiki" } });
	}, (e) => e.status === 409 && /Settings → DocWiki/.test(e.message));
	const plain = await scanWith(t, fakeDocwiki(), {});
	assert.deepEqual([plain.job.status, plain.job.file_id, plain.job.docwiki], ["done", 9n, null]);
});
