// A network scan kept for the Scan tab's page tray (lib/scanner-routes.mjs, keep: true, 0.39.0):
// its pages aren't filed; the page takes them once (GET /scans/:id/pages) and makes one PDF of them
// with other scans, photos and pictures. A scanner that only sends PDFs is filed as before, and the
// page is told why. A fake eSCL scanner on 127.0.0.1 answers.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { fakeDocuments, start } from "./fake-ledger.mjs";

/** The smallest JPEG jpegInfo() reads: SOI, a baseline frame header (w × h, n components), EOI. */
function jpeg(w, h, n = 3) {
	return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 8 + 3 * n, 8, h >> 8, h & 255, w >> 8, w & 255, n, ...Array(3 * n).fill(1), 0xff, 0xd9]);
}
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n");

async function fakeScanner(t, { format = "image/jpeg", page = jpeg(850, 1100) } = {}) {
	const caps = `<?xml version="1.0"?><scan:ScannerCapabilities xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
<pwg:MakeAndModel>Test Scanner</pwg:MakeAndModel><scan:Platen><scan:PlatenInputCaps><scan:MaxWidth>2550</scan:MaxWidth><scan:MaxHeight>3508</scan:MaxHeight>
<scan:SettingProfiles><scan:SettingProfile><scan:ColorModes><scan:ColorMode>RGB24</scan:ColorMode></scan:ColorModes>
<scan:DocumentFormats><pwg:DocumentFormat>${format}</pwg:DocumentFormat></scan:DocumentFormats>
<scan:SupportedResolutions><scan:DiscreteResolutions><scan:DiscreteResolution><scan:XResolution>300</scan:XResolution><scan:YResolution>300</scan:YResolution></scan:DiscreteResolution></scan:DiscreteResolutions></scan:SupportedResolutions>
</scan:SettingProfile></scan:SettingProfiles></scan:PlatenInputCaps></scan:Platen></scan:ScannerCapabilities>`;
	const server = createServer((req, res) => {
		req.resume();
		req.on("end", () => {
			if (req.url === "/eSCL/ScannerCapabilities") return res.writeHead(200, { "Content-Type": "text/xml" }).end(caps);
			if (req.url === "/eSCL/ScannerStatus") return res.writeHead(200, { "Content-Type": "text/xml" }).end("<scan:ScannerStatus><pwg:State>Idle</pwg:State></scan:ScannerStatus>");
			if (req.method === "POST" && req.url === "/eSCL/ScanJobs") return res.writeHead(201, { Location: "/eSCL/ScanJobs/1" }).end();
			if (req.url === "/eSCL/ScanJobs/1/NextDocument") return res.writeHead(200, { "Content-Type": format }).end(page);
			res.writeHead(req.method === "DELETE" ? 200 : 404).end();
		});
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	t.after(() => new Promise((r) => server.close(r)));
	return `http://127.0.0.1:${server.address().port}/eSCL`;
}

async function scanWith(t, scanner, body) {
	const url = await fakeScanner(t, scanner);
	const documents = fakeDocuments();
	const inboxRows = [];
	const L = await start({
		documents,
		settings: { scanner_url: url },
		answers: [[/^INSERT INTO mod_categorizer\.inbox_files \(name, content_type, size_bytes, sha256/, (_s, p) => (inboxRows.push(p), [{ id: 9n }])]],
	});
	let job = (await L.call("POST /scans", { body })).body;
	for (let i = 0; i < 100 && job.status === "scanning"; i++) {
		await new Promise((res) => setTimeout(res, 50));
		job = await L.call("GET /scans/:id", { params: { id: job.id } });
	}
	return { L, job, documents, inboxRows };
}

test("a kept scan isn't filed; its pages are handed to the person who scanned, once", async (t) => {
	const { L, job, documents, inboxRows } = await scanWith(t, {}, { keep: true });
	assert.equal(job.status, "done", job.error ?? "");
	assert.deepEqual([job.keep, job.kept_pages, job.file_id, job.keep_error], [true, 1, null, null]);
	assert.deepEqual([documents.docs.size, inboxRows.length], [0, 0], "nothing filed");
	await assert.rejects(L.call("GET /scans/:id/pages", { params: { id: job.id }, user: { username: "sam", role: "bookkeeper" } }), (e) => e.status === 403);
	const { pages } = await L.call("GET /scans/:id/pages", { params: { id: job.id } });
	assert.equal(pages.length, 1);
	assert.deepEqual([pages[0].content_type, pages[0].width, pages[0].height, pages[0].components], ["image/jpeg", 850, 1100, 3]);
	assert.ok(Buffer.from(pages[0].data, "base64").equals(jpeg(850, 1100)));
	await assert.rejects(L.call("GET /scans/:id/pages", { params: { id: job.id } }), (e) => e.status === 410, "taken once");
});

test("a plain scan has no pages to take", async (t) => {
	const { L, job, inboxRows } = await scanWith(t, {}, {});
	assert.deepEqual([job.status, job.file_id, inboxRows.length], ["done", 9n, 1]);
	await assert.rejects(L.call("GET /scans/:id/pages", { params: { id: job.id } }), (e) => e.status === 409);
});

test("a scanner that sends PDFs is filed on its own even when kept, and says why", async (t) => {
	const { job, inboxRows } = await scanWith(t, { format: "application/pdf", page: PDF }, { keep: true });
	assert.deepEqual([job.status, job.file_id, job.kept_pages, inboxRows.length], ["done", 9n, 0, 1]);
	assert.match(job.keep_error, /finished PDFs/);
});

test("keep is refused with a name, with DocWiki, or when it isn't true or false", async (t) => {
	const url = await fakeScanner(t);
	const L = await start({ settings: { scanner_url: url } });
	for (const body of [{ keep: true, name: "x.pdf" }, { keep: true, to: "docwiki" }, { keep: "yes" }]) {
		await assert.rejects(L.call("POST /scans", { body }), (e) => e.status === 422, JSON.stringify(body));
	}
});
