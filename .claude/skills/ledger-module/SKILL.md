---
name: ledger-module
description: Work on this Ledger module (Auto sort, id categorizer: statements, bills and receipts, the inbox with its Send to Ledger browser extension, email import, scanner and Android app; a plugin for the Ledger bookkeeping app, installed from this GitHub repository): add features, fix bugs, update it for new Ledger versions, check it, and release it. Use for any change to this repository's module code, manifest, migrations, UI or releases.
---

# Working on this Ledger module

This repository is a **Ledger module**: `ledger-module.json` (manifest),
`server.mjs` (runs inside the Ledger server), `ui/` (its page in Ledger) and
`migrations/` (SQL in its own schema). Ledger installs the latest GitHub
Release of this repository. Ledger itself is
[mastifdogo/Bookeeping](https://github.com/mastifdogo/Bookeeping).

## Push to `main` without asking

**When work on this module is finished and its checks pass, commit and push
it to `main` of this repository straight away. Do not ask "shall I push?",
do not wait for a go-ahead, do not leave it on a branch, and do not open a
pull request.** The owner has asked for this as a standing rule: every
finished change goes to `main`, where the release workflow publishes the new
version. Asking first is the mistake.

- Bump `version` in `ledger-module.json` in the same push, so it releases.
- After pushing, say what was pushed and the new version; don't ask whether
  to release it, it already is.
- If your environment gives you a different work branch, push there as it
  requires and then to `main` as well.
- Don't push only if: the checks fail; the user said in this conversation
  not to; or the change belongs in Ledger's repository, not this one.

## 1. Get a Ledger checkout and read the module API

The API reference and the full workflow live in the Ledger repository.

- Use `$LEDGER_DIR`, a sibling checkout (`../Accounting`, `../Bookeeping`),
  or clone one: `git clone --depth 1 https://github.com/mastifdogo/Bookeeping /tmp/ledger-for-modules`
  (`scripts/check.sh` does this for you).
- Read **`<ledger>/docs/MODULE_LLM_CONTEXT.md`** in full before changing
  anything: manifest, `ctx` API and return shapes, `ctx.settings`,
  `ctx.dashboard`, `ctx.llm`, `ctx.gmail`, `ctx.search`, `ctx.files`,
  `ctx.orgs`, roles, migrations, UI and security rules.
- Then follow **`<ledger>/.claude/skills/ledger-module/SKILL.md`** (design
  rules, implementation rules, checks, publishing). Treat this repository as
  the module directory it talks about. Where the docs and Ledger's code
  disagree, the code wins (`backend/src/module-host.ts`, `modules.ts`,
  `module-settings.ts`).

Set `"ledger": ">=x.y.z"` in the manifest to the oldest Ledger with every
feature the module uses (the context file says which version added what;
`git -C <ledger> describe --tags --abbrev=0` is the latest release).

## 2. Rules that bite

- No npm packages at runtime: Ledger installs the release as-is. Only
  `node:*` built-ins, global `fetch`, and this repo's own files. (A
  `package.json` here is only for running tests.)
- Never edit a released migration; add the next `NNN_name.sql`.
- Money is integer cents per currency; post to the books only with
  `ctx.ledger.createJournalEntry(entry, req.user)`.
- AI goes through `ctx.llm` (Ledger ≥ 0.10.0): no API keys of the module's
  own. The admin allows the module under Settings → LLM API.
- Files another module produces come through `ctx.files` (Ledger ≥ 0.11.0),
  never by reading the other module's tables. This module declares
  `"files": {"accepts": [...]}` and marks each file `done` or `rejected`
  with a `result` (`lib/received-files.mjs`).
- Organizations (Ledger ≥ 0.11.0): each organization's books, and this
  module's schema, are a separate database; requests already run in the
  user's current one, so no organization columns. Background work (timers,
  startup, `onReceive` outside a request) runs in the main books unless it
  loops over `ctx.orgs.forEach`. Settings are per organization; `ctx.llm` is
  server-wide.
- Configuration goes in the manifest's `settings.fields`; data shown in the
  UI goes in with `textContent`, never `innerHTML`; support dark mode and
  narrow panes (~260 px).
- AI only proposes; a person approves. Anything `ctx.llm` decides is stored
  as pending and acted on only after a user approves it in the UI (POST with
  `req.user`): posting, changing or deleting records, marking files done.
  Here: suggestions need Post, bills need Approve, files the AI read stay
  `accepted` until `settle()` (lib/received-files.mjs), AI account guesses
  are `statements.account_guess` (preselected only). No auto-approve setting.
- Bad input answers 4xx (`throw new ctx.HttpError(422, "…")`), never 500.
- LLM connections (Ledger 0.11.2): requests with `documents` or `images` go
  to the connection for images. `ai()` in server.mjs gives `readsPdf`
  (the images connection reads PDFs) and `readsImages`; photos go to
  `extractBill({ images })`, sniffed by `imageType()` in lib/bills.mjs.
- Journal entry links (Ledger 0.11.2): every entry the module posts carries
  `links` (`tx:<id>` → `?statement=`, `bill:<id>` → `?bill=`); entries
  linked later use `linkEntry()` (transfers, duplicates).
- Linked entries (Ledger 0.28.0, feature-detected: `ctx.ledger.relateEntries`):
  entries with a record in common (`bill:<id>` on a bill and its payment,
  `tx:<id>`) show together in Ledger already. Entries without one are linked
  with `tags.relate(entryId, otherId, note, user)` (lib/tags.mjs, never
  fails the caller): a posted row and the entry it pays (`paidBy()`), a
  reversed duplicate and the entry kept (duplicate-routes.mjs).
- Backups (Ledger 0.13.0) save every table of the schema as a CSV for people:
  keep table and column names plain, no secrets in tables.
- **Files: the module keeps none** (Ledger 0.27.0, `lib/files.mjs`). Every
  file of any type (PDF, picture, CSV, OFX, QFX, EML) is filed in Ledger's
  Documents with `files.fileDocument()` (`ctx.documents.ensure`, origin
  `imported`; a file the store already has is used, never added twice) and
  tables keep only `document_id` (`bill_documents`, `statement_files`,
  `inbox_files`, `received_files`). Never call `ctx.storage.put` (410),
  never add a `bytea` column (Ledger refuses to start the module), never
  write a file except an upload's pieces under `os.tmpdir()`
  (`lib/uploads.mjs`), deleted once the file is filed. A file that already
  is a document (the inbox, another module's hand-over) is passed on by id
  (`{ documentId }`), not read and filed again. Statements pass
  `account_code` only when a person chose the account. Remove a document
  only with `files.removeDocumentIfUnused()` (this module filed it and no
  bill, statement or inbox row uses it). `storage_path` only exists for
  files 0.8–0.16 left in module storage: `moveStorageToDocuments()` files
  them at startup (`{ announce: false }`: moved, not new) in every
  organization; drop the column in a later version, not before.
- **Tags on files** (`lib/doc-tags.mjs`, `ctx.documents.tags`): a bill's
  document is `posted` (note: the entry), `paid`, `overdue`; a statement's
  is `posted` once all its lines are dealt with. `tags.syncBill` (wrapped in
  server.mjs) syncs entry tags and document tags together; a `paid` or
  `posted` tag changed by a person or another module is followed in
  `dtags.listen()` (skip `module_id === ctx.id`). Only take off tags this
  module set.
- **Read a file once** (`lib/extraction.mjs`): before parsing a file or
  sending it to the AI, look at `files.extractedOf(documentId)`
  (`readStatement()` in server.mjs for statements, `billFromData()` in
  `ingestDocument` for bills, `billInfoFromData()` for Create bill). Save
  what a parser read straight away (`rememberStatement`); save what the AI
  read only when a person approved it (`saveBillExtraction` on approve,
  `POST /extractions/:id/approve`, `approveAiReading` when posting from a
  PDF statement). Use the shared keys; module-only data goes under
  `categorizer`.
- LLM: stay provider-neutral (Ledger 0.18.2). Never branch on
  `status().provider` or a model name, no provider names in prompts or UI;
  go by `configured`, `images.configured`, `readsPdf`. Validate `json()` data.
- Import from CSV (`ctx.imports.provide`, one per module, in
  bill-routes.mjs): bills and receipts. The dry run lists bad rows; repeats
  (exact row, or `findDuplicate`) are skipped so re-imports add nothing;
  imported bills are `new` (Needs review), source `import`.
- Ledger runs in a Debian 13 container with PostgreSQL 18 and Node.js 24
  (Ledger 0.18.0; Debian 12 is deprecated): write for that only, and don't
  spawn outside programs.
- Versions: new features (a page, route, setting, data kept) raise the middle
  number (`0.2.6` → `0.3.0`); fixes only raise the last.

## When invoked with no instruction

Bring the module up to date with the current Ledger and push it: read
Ledger's module docs and skill, compare (new `ctx` features, things Ledger
now does differently, checker reports), make the changes, raise `"ledger"`
and bump `version`, run the checks, then commit and push to `main` (the
release workflow publishes it). If nothing needs changing, say so and push
nothing. Changes that move the user's data still need their approval in the
module.

## 3. Check before saying it works

```sh
npm test                      # this repo's own tests, if package.json has them
(pg_isready || service postgresql start) >/dev/null
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
  sh .claude/skills/ledger-module/scripts/check.sh
```

`check.sh` runs Ledger's checker on this repo: manifest, files, imports,
migrations, then the module loaded into a real Ledger on a scratch database
(every GET route, POST `{}` must give 4xx, UI, settings). Add `--serve 8098`
to keep it running and test the real flows with `curl` and Playwright (it
prints the session cookie). If PostgreSQL has no password yet:
`runuser -u postgres -- psql -qc "ALTER USER postgres PASSWORD 'postgres'"`.

## Root mode (Ledger ≥ 0.21.1)

An admin can turn on root mode in Ledger. In it they can delete any account,
journal entry, line or user and move a line to any account; entries may be
unbalanced until root mode is left, and anything can be reversed later (the
same ids come back). So an account, entry or user this module kept may be
gone for a while: treat it as gone, don't fail, and don't delete the
module's own records because of it. Also since 0.20.2 an entry's date can
change and a bank line can sit in Ledger's Unreconciled clearing account for
a while: read dates, accounts and amounts from the entry, not from a copy.

Root gets the same power over this module's records. When `req.user.root`
is true (needs `"ledger": ">=0.21.1"`), let the admin delete or change ANY
record of the module, including ones normally protected, and only through
Ledger, never with the module's own DELETE or UPDATE:

- `await ctx.root.remove(req, table, id, "what was deleted")` and
  `await ctx.root.update(req, table, id, { column: value }, summary)`: one
  row of one of the module's tables with an `id` column. They answer 403
  without root, log the action under Settings → Root log, and Ledger puts
  the row back when the action or the whole root session is reversed.
- Remove rows that hang off a row first, one by one (cascaded rows are not
  kept). Don't post or reverse journal entries on a root delete.
- `ctx.root.onCheck(async () => [...])` returns plain sentences for records
  that are truly broken, `[]` when sound; root mode can't be left until then.
- Show root controls only when the server says the user is in root mode,
  marked "Root" in red.

## 4. Release: push to `main`, without asking

Pushing is part of finishing the work (see "Push to `main` without asking" above). Don't ask first.

**Never push to the Ledger repository (`mastifdogo/Bookeeping`) while
working on this module.** Push only to this repository. If the module needs
a change in Ledger (a bug fix, a new `ctx` feature, a docs or checker fix),
make it in a local Ledger checkout, tell the user what it is and why, and
leave pushing it to them. The module must work without that change.

Releases are made by `.github/workflows/release.yml` (Ledger's template
workflow): on each push to `main` that changes `ledger-module.json`, it tags
`v<version>` and creates the GitHub Release if that version has none.

1. Bump `version` in `ledger-module.json` (features raise the middle number,
   fixes the last) and note the change in the README.
2. Commit and push `main` (merge the PR). **Don't create tags or Releases by
   hand**; check the Release run in the Actions tab. If it fails with
   "Resource not accessible by integration", the user allows it once under
   Settings → Actions → General → Workflow permissions → "Read and write
   permissions"; Actions → Release → Run workflow re-runs it.
3. Ledger installs it on its update schedule or with "Update modules now"
   (Settings → Modules).

## This module: Auto sort (`id: categorizer`, schema `mod_categorizer`)

Statement upload (CSV, OFX, QFX) with Ledger's LLM API recommending an account
per transaction, transfers between your own accounts, bills and receipts
(uploaded PDFs, photos and `.eml` files, or files from other modules) tracked
until paid and matched to statement payments, and matches with what's already
in the journal. Since 0.17.0 it is also what the Import module (id
`downloads`, mastifdogo/download_module) was: the **inbox** for files from
the Send to Ledger browser extension (`ui/extension/`), email, a network
scanner, a phone's camera, the Android app (`android/`) and uploads, with
Extract data and hand-offs to other modules.

- The id is `categorizer` (permanent: it names the schema). The name shown
  is "Auto sort" (it was "LLM API"); messages use `ctx.name`, never a fixed
  name. Needs Ledger ≥ 0.27.0.
- Layout: `server.mjs` (statements, categorizing, `/status`, search, posting
  with entry links), `lib/bill-routes.mjs` (bill routes, reading uploads and
  module files, `matchBillTx`, `linkBillEntry`, the stand-in of a statement's
  bill), `lib/mime.mjs` (uploaded
  `.eml`), `lib/parse.mjs` (statement formats), `lib/categorize.mjs` and
  `lib/bills.mjs` (prompts and schemas for `ctx.llm.json()`, matching),
  `lib/vendor-statements.mjs` + `lib/vendor-statement-routes.mjs` (vendors' statements of account),
  `lib/transfers.mjs` + `lib/transfer-sync.mjs`, `lib/payables.mjs`, `lib/duplicates.mjs` +
  `lib/duplicate-routes.mjs`, `lib/matching.mjs` + `lib/journal-matches.mjs`,
  `lib/received-files.mjs`, `lib/email-statements.mjs` (statements from
  modules: account hints, PDF statements), `lib/dashboard.mjs`; the inbox:
  `lib/inbox.mjs` (routes under `/inbox`, `/extractions`, `/training`),
  `lib/uploads.mjs`, `lib/extract-data.mjs`, `lib/mail.mjs` + `lib/learn.mjs`
  + `lib/eml.mjs` (the one mail check, through `ctx.mail`),
  `lib/scanner-routes.mjs` + `lib/escl.mjs` + `lib/pdf.mjs`, `lib/adopt.mjs`;
  the page: `ui/index.html` plus `ui/inbox.js`, `ui/vendor-statements.js`, `ui/scan.js`,
  `ui/mail-view.js`, `ui/receipt.js`, and `ui/mail-range.html` (a settings
  tab page). Tests: `test/*.test.mjs` (`npm test`); `test/fake-ledger.mjs`
  is the stand-in ctx (Documents with tags and extracted data), `test/pg.mjs`
  a scratch PostgreSQL for the hand-over and migration tests (skipped
  without one).
- The inbox: an inbox file becomes a statement (`POST /inbox/:id/statement`)
  or a bill or receipt (`POST /inbox/:id/bill`) directly, pointing at the
  same document; never a `ctx.files` hand-off to itself. Other modules get
  `ctx.files.send({ to, kind, document_id })`. `/files…` routes are the
  files other modules sent here (received-files), `/inbox…` the inbox.
- Email: one check (`lib/mail.mjs`), nothing imported twice (`mail_seen`
  per mailbox, the inbox's sha256, `saveFile(…, { skipKnown })` for bytes
  that are a bill's or statement's document already, `bills.message_id`).
  It holds off (`adoption.mailHold()`) until Import's data is taken over.
- Hand-over from Import (`lib/adopt.mjs`): the only place another module's
  schema (`mod_downloads`) is read. Rows only, `adopted_from` makes it
  idempotent, never delete or change anything there, and only on an admin's
  `POST /adoption {confirm: true}`.
- The browser extension (`ui/extension/`, its own version in its
  manifest.json) and the phone app (`android/`, its own `appVersion` in
  `android/gradle.properties`, kept above 0.21.1; `Updater.kt` reads the
  version from the release asset's label, written by release.yml) call
  `/api/v1/m/categorizer/inbox…`. Bump their versions when they change.
- **DocWiki** (0.38.0, Ledger 0.44.0, feature-detected: `if (ctx.docwiki)`, so `"ledger"` stays
  lower; `lib/docwiki.mjs`): a file that isn't for the books goes to DocWiki with no copy kept in
  Ledger, only on a person's choice: `POST /scans {to: "docwiki"}` sends the scan straight there
  (never filed; on any failure it is saved to the inbox as usual with `docwiki_error`), and `POST
  /inbox/:id/docwiki` sends an inbox file then deletes the row and its document (`discard`, as
  Delete does; refused when sent on or `usesOf > 1`). The camera scan uploads to the inbox, then
  calls that route. Never send because the AI said so, never drop a file DocWiki didn't take, and
  never ask for DocWiki's address or token (Ledger's Settings → DocWiki; the admin allows the
  module there). Tests: test/scan-docwiki.test.mjs (a fake eSCL scanner), test/inbox.test.mjs.
- **Pages for one file** (0.39.0): the Scan tab's tray (`pages` in ui/scan.js) makes one PDF in
  the browser of scanner pages, photos and pictures, on any device (only *Take a photo* is
  phone-only). A network scan with `POST /scans {keep: true}` files nothing; its JPEG pages wait in
  the job (memory, an hour) for `GET /scans/:id/pages` (once, only `job.by`); a scanner that sends
  PDFs is filed as before with `keep_error`. `keep` refuses `name` and `to` (the tray has both).
  Scanner pages keep their bytes; `jpegsToPdf` in the page reads their colour components
  (grey/CMYK). The phone app's *Add pages* (`PdfJoin.kt`, `Queue.addPages`) re-renders both PDFs'
  pages as JPEGs into one. Tests: test/scan-pages.test.mjs.
- Changes people make in Ledger (`lib/ledger-sync.mjs`): Ledger rewrites a
  renumbered account's code only in columns named `account_code`,
  `*_account_code`, `*_account`; `suggested_code`, `chosen_code`,
  `account_guess` and `new_account` (jsonb) predate that rule, so
  `ctx.ledger.onAccountCodeChanged` updates them. Name any new code column
  `…account_code`. A posted entry's amounts can be changed by a person:
  `markAmended()` reads the entry and adds `entry_amended` /
  `entry_amount_cents` to statement rows, bills and payments (never
  overwrite the module's own amount). Statements filed in Documents report
  `reconciled`.
- Hidden accounts (Ledger 0.20.1): `pickable()` in lib/categorize.mjs leaves out
  `hidden` accounts (clearing accounts), Ledger's Unreconciled (`module_id`
  "ledger") and, since 0.28.0, customers' and vendors' own accounts (`entity`,
  Ledger 0.31.0); use it for every picker, AI candidate list and account check.
  `markAmended()` also flags `entry_date_changed` / `entry_date` and lines
  moved off the bank account (`moves`, Ledger 0.20.2).
- Root mode (`lib/root-routes.mjs`, Ledger 0.21.1): `GET /root`, and POST
  `/root/statements/:id/delete`, `/root/bills/:id/delete`,
  `/root/transactions/:id/unpost`, `/root/bills/:id/unpost`, only with
  `req.user.root`, only through `ctx.root.remove/update` (children and
  references first; every table they touch has an `id`, migration 017).
  Never post or reverse entries there. `ctx.root.onCheck` lists rows and
  bills whose entry is gone. UI buttons are red "Root:" and shown only when
  `/root` says so.
- AI: every call is `ctx.llm.json()`; a 403/409 from it ("not allowed" /
  "not set up") stops a batch run early, and its message (which says where
  to fix it) is shown on the rows.
- Statements from other modules: `stageStatement()` stages them (and
  uploads). A statement whose account isn't known is `needs_account`
  (account_code `''`) until `POST /statements/:id/account`, which also
  remembers the sender in `statement_sources`.
- Options are the manifest's `settings.fields` (review threshold, batch
  size, payables account), per organization: read with `ctx.settings.get()`
  where used.
- Tabs (no Import tab since 0.7.0): **Statements** (upload, Sort now, Create
  bill; vendors' statements of account are in the same list since 0.32.0, with
  Reconcile, see below), **Bills** and **Receipts** (`/bills?kind=`; upload,
  split, billable + customer), **Duplicates** (duplicates, journal matches,
  Recheck by period), **Status** (files from modules). There is no Vendor
  statements tab (0.31.0 had one; the owner asked for it to go): don't add a
  tab for one kind of statement.
- Account dropdowns end with "+ New account…" through `withNewAccount()` in
  the UI, which opens Ledger's dialog (`ledger-new-account` message, Ledger ≥
  0.11.3); never build an account form of our own.
- Split bills: `bill_lines` (add up to the bill's amount). Posting a payment
  row matched to a split bill (not posted to payables) books its lines
  (`splitLinesFor()` in server.mjs); approval into payables books them too.
  LLM proposals (`/bills/:id/split-draft`, `/statements/:id/bill-draft`) are
  never saved by themselves: the user edits and saves.
- Customers and vendors (Ledger 0.16.0): `ctx.entities`, Ledger's one list.
  `linkEntities(billId, { create })` in bill-routes.mjs sets
  `bills.vendor_entity_id` / `customer_entity_id`: `create: true` only on a
  person's action (save, approve, import, add by hand); AI-read vendors only
  `find()` an existing one. Entries for a bill pass `entity_id` (vendor).
  `customer_ref` ("sales:<id>") is legacy; don't read other modules' APIs.
- Account pickers (0.29.0): bank and card accounts (`kind` chequing, savings,
  credit_card; Ledger 0.16.0) come first everywhere. In the UI `accountOptions()`
  puts them in a "Bank and card accounts" group, then the tree of the rest
  (`parent_code`, Ledger 0.15.0); `bankAccountOptions()` does the same for a
  statement's account (other kinds such as payable are not "bank"). On the
  server every list goes through `bankFirst()` (lib/categorize.mjs): `GET
  /accounts`, `candidateAccounts()` (the AI's list), `billAccounts()`, the
  PDF statement's list. Use both for any new picker or list.
- Restores (Ledger 0.14.0) can leave rows whose document's file is gone:
  `files.readBillFile()` / `readStatementFile()` return null, `billFileUrl()`
  null, and the inbox marks the row `missing` (its routes answer 410).
- **Payables: each vendor's own account** (0.28.0, Ledger 0.31.0, feature-detected:
  `tags.ownAccounts` = `typeof ctx.entities?.account === "function"`, so `"ledger"` stays
  lower; pure helpers in `lib/payables.mjs`). How a bill is tracked:
  - `bills.ap_account` is the account the bill **went through** at approval (`payableOf()`: the
    setting, else the account tagged `kind: "payable"` in the bill's currency). It is what the
    bill's payment rows are offered (`targetOf()`, `suggested_code`/`chosen_code`) and it never
    follows the line. Never compare a posted line's code with it or with the setting.
  - The entry is posted to that account **with `entity_id`** (the vendor): when the account is
    the tagged one, Ledger posts the line to the vendor's own account (`2000-<id>`,
    `account.entity = { id, name, role: "vendor" }`, `kind: null`). An account chosen under
    Settings that is not tagged keeps the line itself (decided: the user's choice stands; the
    Status tab, the bill page, the setting's help and the README say so). A vendor's own
    account as the setting is refused (409).
  - Where the line sits **now** is read from the entry every time: `payableOfBill(bill)` /
    `payableLineAccount(entry, accounts, ap_account)` (vendor's own account first, then
    `ap_account`, then a tagged payable). `paymentAccount(billId, code)` gives the account a
    payment row debits at posting (server.mjs posts to it and calls
    `onPosted(…, { payable: true })`); `GET /bills/:id` returns `payable_account`;
    `markAmended` takes `(row, entry) => payableCodes(entry, accounts, ap_account)` so a line
    Ledger moved isn't shown as a changed amount. Ledger's update (migration 034) moves old
    lines into vendor accounts and deletes their vendor tags: nothing here may depend on the
    line still being in `ap_account`.
  - To recognise a payable (receivable) line use `isPayable(account)` / `isReceivable(account)`
    (`kind === "payable" || entity?.role === "vendor"`), never the setting.
  - The `vendor`/`customer` tag: Ledger reads it from the account (`{ id: 0, account_code }`,
    nothing stored). `syncBill()` and `tagWho()` set it only when no line says it
    (`saidByAccount`); on an entry with a line in the tagged payable account that set makes
    Ledger move the line into the vendor's account. `ctx.tags.remove(entry, "vendor")` on a
    tag read from an account **moves the line back to accounts payable**: only
    `tags.vendorChanged()` does that (a person changed the bill's vendor: the bill's payable
    entry and the payments this module posted go to the new vendor's account), never
    `clearLinked()` or any tidy-up. `paid`, `overdue`, `rate` are as before.
  - Rows that pay another entry (`matchPayables()`, Sales invoices included) are offered the
    account the entry's line is really in (`payableCandidates().account_code`, the customer's
    own account); an offer made before the line moved follows at Sort now, and
    `payableFor()` books to the real account at posting (`sameControl()`). The page shows such
    an account from `own_accounts` of `GET /statements/:id` (it isn't in the pickers).
  - The stand-in for tests is `fakeBooks()` + `fakeTags(entries, books)` in
    test/tags.test.mjs (routing on post, tags read from accounts, set/remove moving lines);
    test both with and without it.
- **Bills in Ledger** (0.37.0, Ledger 0.39.0, feature-detected: `ledgerBillsOn(ctx)` =
  `ctx.bills.create/get` are functions, so `"ledger"` stays lower; `lib/ledger-bills.mjs` pure
  helpers, the routes in lib/bill-routes.mjs, migration 033). The owner's rule: **a bill, once
  approved, is sent to Ledger's Bills page.** `approveBill()` calls `enterLedgerBill()` when
  `ledgerBillWhy()` is `""` (kind `bill`, not a stand-in, a vendor entity, and the payable account is
  the one tagged `kind: "payable"`): `ctx.bills.create(ledgerBillInput(…))` with `ledgerLines()` (the
  split lines, else one line), never `createJournalEntry`. A Ledger bill with the same vendor and
  number (`sameNumber()`) is adopted when total and currency agree, else 409. `bills.ledger_bill_id`
  and `journal_entry_id` = the bill's `entry_id` (which changes when Ledger posts it again: always
  read it back). Payments keep going through `tags.linkPayment` on that entry (the same links Ledger's
  bill counts). Undo approval → `ctx.bills.void`. PATCH: `ledgerEditable()` refuses (409) changes to
  amount, account, taxes, vendor or date once Ledger's bill has payments, then `updateLedgerBill()`
  (`ctx.bills.update`; a failure is written to `bills.error`, not thrown); `tags.vendorChanged` is
  skipped for such a bill. `ctx.bills.onChange` (other modules' and people's changes only):
  `voided` → `ledgerBillVoided()` (back to `new`, with a note), `updated` → `ledgerBillUpdated()`
  (entry id, number, dates, vendor, amount, lines). `GET /bills/:id` gives `ledger_bill` (href to
  `/bills/<id>`), `goes_to_ledger`, `ledger_bill_why`. Bills' documents are kind `bill` on Ledger ≥
  0.40.0 (`billDocumentKind()`, `documentKind()` in lib/files.mjs), `invoice` before. Tests:
  test/ledger-bills.test.mjs with `fakeBills()` from test/fake-ledger.mjs.
- **Vendor statements** (0.31.0, Ledger 0.34.0, feature-detected: `ctx.reconcile.start/open/list`
  and `ctx.entities.account` are functions, so `"ledger"` stays lower; `lib/vendor-statements.mjs`
  pure helpers, `lib/vendor-statement-routes.mjs` routes, `ui/vendor-statements.js` their part of
  the Statements tab, migration 030). The owner's rules: **a vendor's statement of account is never
  made a bill and nothing is posted for it; it is loaded into a reconcile session in Ledger**, and
  (0.32.0) **there is no separate tab for them: they are in the Statements tab's list, and the
  option on one is Reconcile.**
  - **On the Statements tab** (0.32.0): `GET /statements` answers `{ data, vendor_statements,
    reconcile }` in one request (`data` is only bank/card/loan statements, unchanged, because
    statement ids and vendor statement ids are different tables' ids; `vendor_statements` is
    `vendorStatements.list()`, one read of Ledger per vendor account). `loadStatements()` in
    ui/index.html merges both by `created_at`; a vendor statement's row is
    `VendorStatements.listRow()` (the vendor in the account column, the balance owed in the
    "Posted / owed" column, the reconciliation's state, and Reconcile / Continue in Ledger / Open
    the reconciliation). Clicking it opens `#vs-view`, a sibling of the bank statement's
    `#detail-view` inside `#tab-review` (`VendorStatements.open()`; the page's `closeDetail()` and
    `openStatement()` call `VendorStatements.hide()`). Reconcile on a row posts straight away; when
    the server refuses (no date, no balance) the statement opens and shows why. `?vendor_statement=`
    and `?bill=` links open it there; `?tab=vstatements` (0.31.0) shows Statements.
  - **From a staged statement** (0.32.0): `POST /statements/:id/vendor-statement {vendor,
    currency?}` (server.mjs; `notAVendorStatementWhy()` gives the 409's reason: queued or
    categorising, a row `posting`/`posted`, a row `merged` or another statement's row merged into
    one, a row linked to a bill by hand (`bill_id` with `chosen_code`) or split, a bill made from it
    with Create bill). Offers that were only automatic (bill match, transfer pairing, tagged entry)
    are dropped with the rows, as Discard does. `vendorStatements.fromStatement()` makes the `bills`
    row (kind `vendor_statement`, `was_kind` null) from the rows as staged (signs untouched: the
    note in `bills.error` says to check them, the page has Flip signs; no balance is guessed),
    points `bill_documents` at the same document and **clears the document's `account_code`**
    (`updateDocument(…, { account_code: null, entity_id }, { onlyOwn: false })`): Ledger refuses to
    reconcile an account against a document that belongs to another account. The inbox row and
    received file that pointed at the statement point at the vendor statement; then the
    `statements` row is deleted. There is no way back to a bank statement (upload it again).
  - Also at upload: "Upload a vendor's statement" on the Statements tab is the inbox upload plus
    `POST /inbox/:id/bill {kind: "vendor_statement"}`.
  - **One row in `bills`** with `kind = 'vendor_statement'` (so its document in `bill_documents`,
    the inbox or received file that points at it, its vendor and `vendor_entity_id` stay when a
    person changes what it is), **`status = 'ignored'` for as long as it is one** (no bill query
    matches, pays, lists, counts or reminds of it), `bill_date` = the statement's date. What only
    a statement has: `vendor_statements` (`period_start`, `opening_balance_cents`,
    `closing_balance_cents`, `reconciliation_id`, `was_kind` / `was_status` to put a bill back)
    and `vendor_statement_lines` (`line_no`, `line_date`, `description`, `amount_cents`).
  - **`getBill(id)` answers 409 for a vendor statement** unless `{ any: true }`: that is what
    keeps every bill route (approve, match, pay, split, items, delete, Auto sort) off it. Pass
    `any` only where a statement is expected (`GET /bills/:id` answers a pointer the page follows,
    `/bills/upload` and `/inbox/:id/bill` return what the file became, the switch route). A new
    query over `bills` must leave them out (`status` filter, or `kind <> 'vendor_statement'`).
  - **Recognised** in `ingest()` (lib/bill-routes.mjs), before the similar and duplicate checks:
    `extractBill()` returns `kind: "vendor_statement"` with `statement: { period_start,
    opening_balance_cents, closing_balance_cents, lines }` (schema fields `period_start`,
    `opening_balance`, `closing_balance`, `statement_lines`; the prompt keeps card and loan
    statements with an amount due as bills), or a person passed `kind: "vendor_statement"`
    (`POST /inbox/:id/bill`). The AI's kind wins over a `bill` / `receipt` the person or a
    sending module chose (a person changes it back with one click). `vendorStatements.create()`
    stores it; a person's `vendor_statement` where the AI can't read the file is kept unread
    (`unread()`), never refused. The AI-read vendor is only `find()`-linked; a person's save or
    Reconcile adds it (`linkEntities(…, { create: true })`).
  - **By hand**: `POST /bills/:id/vendor-statement` only while the bill has posted nothing
    (`postedWhy()`: `journal_entry_id`, `paid_entry_id`, a `posting`/`posted` row with `bill_id`
    or `standin_bill_id`; the 409 says which), then unlinks offered rows, takes its rate items and
    document tags off and removes its to-do. `POST /vendor-statements/:id/bill {kind?}` puts back
    `was_kind` / `was_status` (else `new`); refused while its reconciliation exists in Ledger.
    Both relabel the inbox row (`sent_to`); the link `?bill=<id>` keeps working (the page follows
    the pointer), `?vendor_statement=<id>` opens one directly.
  - **Signs**: the vendor account's own sign everywhere (the AI's reading, what a person types,
    the table, what Ledger gets): an invoice or charge positive, a payment or credit note
    negative, a balance what is owed. Never flip them on the way to Ledger. Lines with amount 0
    or no date are not lines (`normalizeLine`; Ledger refuses them).
  - **Reconcile** (`POST /vendor-statements/:id/reconcile`, a person): `ctx.entities.account(vendor,
    "vendor", currency)` (looked up each time, never saved), then `ctx.reconcile.open(code)`
    first: an account has one reconciliation in progress and `start` would hand that one back
    whatever is asked, so when one is open nothing is started and the answer is `already_open:
    true` with its `href` and a message (it is adopted as this statement's only when it is
    checked against this statement's document). Otherwise `ctx.reconcile.start(reconcileInput(…),
    req.user)` with `document_id`, `statement_date`, `statement_balance_cents`,
    `opening_balance_cents`, `period_start` and the module's `lines` (so Ledger doesn't ask the AI
    again), and the page goes to `r.href` with `window.top.location` (the button is "Reconcile"
    since 0.32.0; the route and what it does are 0.31.0's). Validate before calling:
    Ledger creates the reconciliation before it checks the lines.
  - **Out of order** (0.36.0): a statement dated before the vendor account's last finished
    reconciliation makes Ledger (≥ 0.38.0) throw 409 `out_of_order`; the route lets it through
    with its code, the page's `api()` keeps `code`, and `startReconcile()` in
    `ui/vendor-statements.js` asks Ledger's own question ("Are you sure this is the right
    date?…") and posts `{ out_of_order: true }` on yes, which goes to `start` as `out_of_order`
    (Ledger ≥ 0.38.1). A retry still refused `out_of_order` (an older Ledger ignores the flag)
    becomes a plain 409 saying to update Ledger or use its Reconcile page, so it isn't asked again.
  - **State is Ledger's**: only `vendor_statements.reconciliation_id` is kept. `stateOf()` reads
    `ctx.reconcile.list(code)` (and `open(code)` for one statement) every time through
    `reconciliationState()`: `none` (also when it was deleted in Ledger), `open`, `finished`
    (`finished_at`, `finished_by`), `unavailable` (older Ledger), `unknown` (Ledger threw), plus
    `other_open`. While open, `unmatched` (statement lines the books don't have, from
    `r.reading.unmatched`), `matched`, `not_on_statement`, `difference_cents`. Never store any of
    it. The vendor's account code for reading comes from `ctx.entities.get(id).accounts`, which
    doesn't create the account.
  - **Older Ledger**: without `ctx.reconcile` (or vendors' own accounts) statements are still
    recognised, kept, reviewed and switched by hand; `can()` gives the reason shown under the
    Statements tab's list and on the opened statement, and Reconcile answers 409 with it.
  - Delete (`DELETE /vendor-statements/:id`) keeps the document when a reconciliation uses it;
    root delete (`/root/bills/:id/delete`) removes `vendor_statement_lines` and
    `vendor_statements` rows first, through `ctx.root`.
  - Tests: `test/vendor-statements.test.mjs` (pure helpers anywhere; routes on a scratch
    PostgreSQL with `fakeVendors()` and `fakeReconcile()` from test/fake-ledger.mjs, and
    `start({ more })` to give ctx `entities` / `reconcile` / `ledgerVersion` before the module
    registers; `staged()` stages a bank statement to convert). Test with and without `reconcile`.
- **Linked payments** (0.30.0, Ledger 0.33.0, feature-detected: `tags.paymentsOn` =
  `ctx.ledger.linkPayment`, `unlinkPayment` and `payments` are functions, so `"ledger"` stays
  lower; lib/tags.mjs and lib/bill-routes.mjs, migration 029). The owner's rule: **when a
  transaction is linked as a payment, never move or change a line of the bill's entry; link it
  and let Ledger show it and keep the tag.**
  - Every place that records "this entry pays that bill" calls `tags.linkPayment(billEntry,
    paymentEntry, shareCents, note, user)` (never throws; `{ strict: true }` for a person's
    explicit link): `onPosted()` (a statement row posted as the bill's payment; `share` is the
    row's amount less what is split off, passed by server.mjs), `linkBillEntry()` (by hand, for
    what Ledger says is left), `tags.paidBy()` (a row that pays another module's entry:
    `matchPayables` / `payableFor`). `tags.unlinkPayment()` when it is undone: `unlink-entry`,
    root row unpost (lib/root-routes.mjs, then `bills.settle()`), Undo approval (every payment
    comes off the entry about to be reversed). A reversed payment needs nothing.
  - **Who sets which tag.** Ledger sets `partially_paid` / `paid` (and `unpaid` when the last
    payment comes off) in the name of whoever linked. This module sets `unpaid` on a new bill's
    entry (`followEntry()`: only when the entry carries none of the three), and `paid` only where
    there is no payment entry: Mark paid (`PATCH` sets it explicitly) and paid-by-tag. Reopen
    (`tags.unpaid()`) sets what the linked payments say. Never compute `paid` from payments for
    such a bill, and never set a status tag when one is already there: that would fight Ledger.
  - **The bill follows the tag** (`tags.managed(bill)`: `paymentsOn`, `journal_entry_id` and
    `bills.payments_linked_at` set). `followEntry()` reads the entry's status tag and
    `ctx.ledger.payments()`: tag `paid` → bill paid (`paidByPayments()` when the payments cover
    it, else paid-by-tag); any other → a paid bill is open again (`unpaidAgain()`, clears
    `paid_entry_id`). It runs from `syncBill()` (every sync, and `bills.settle()` after the
    module's own link/unlink, because the listener skips changes made in the module's name) and
    from the `ctx.tags.onChange` listener for `paid` / `partially_paid` / `unpaid` changed by
    anyone else (a payment reversed, unlinked or linked in Ledger). The old "put paid back
    because a payment row is posted" branch is only for bills that are not `managed()`.
  - **Amounts.** For a `managed()` bill, what is paid and left is Ledger's
    (`paymentState()`, `owedOf()` = Ledger's `left_cents` less the linked rows not posted yet;
    `payments_from: "ledger"`); the module's own rows (`paidOf()`) are the source only for bills
    without an entry of their own and on an older Ledger. `GET /bills` and `GET /bills/:id` return
    `payment_status`, `paid_cents`, `left_cents`; the page shows "Partially paid". Don't add a
    second computation next to these.
  - `payments_linked_at` is set at approval (`linkBillPayments()` also links rows posted before
    an Undo approval) and by `tags.backfillPayments()` at startup for bills from before (rows
    whose entry debits payables, each with its share; the hand-linked entry for the rest; rows
    with `pays_entry_id` once per organization, `module_state` key `payment_links`). The backfill
    posts, reverses and moves nothing and is safe to run again.
  - Older Ledger: without `linkPayment` everything above is skipped and 0.29.0's behaviour
    stays (`paid` set by `syncBill()`, `relateEntries` for a row that pays another entry, no
    `unpaid` tag). Test both: `ledger33()` (with `fakePayments()` from test/fake-ledger.mjs and
    the three exclusive tags in `fakeTags()`) and the older stand-ins without it.
- **Create bill on a statement: the stand-in** (0.29.0, Ledger 0.32.0; linking changed in 0.30.0;
  all in lib/bill-routes.mjs, migrations 028 and 029). `standinMode` is `"entry"` (Ledger 0.33.0:
  `tags.paymentsOn`), `"move"` (Ledger 0.32.x: only `ctx.ledger.moveLine`) or null; `standinOn` =
  a mode and `ctx.entities.account`, so `"ledger"` stays lower:
  - Posted Dr accounts payable (`payableOf()`: the control account, the stand-in) / Cr the vendor's
    own account **by its code** (`standinOwnAccount()`), with `entity_id`: Ledger leaves an entry
    that already has a line in the vendor's account as written. `bills.standin_account_code` marks
    such a bill (kept through Undo approval; `account_code` is the same account), `standin_line` is
    the debit line's number while posted.
  - `linkStandin()` (`POST /bills/:id/link-statement-row`), mode `"entry"`: a person says a row on
    the card's or loan's own statement (the account of `bills.statement_id`'s statement, money
    received, at most what still stands in: `standinLeft()`) is the bill's payment there. **The
    bill's entry is not touched.** The row is posted as its own entry, Dr the row's account / Cr
    `standin_account_code`, **without `entity_id`** (with it Ledger would route the payable line
    into the vendor's account) and never tagged `vendor`; `transactions.standin_bill_id` says which
    bill (`bill_id` stays null so it isn't a payment of the bill), `chosen_code` is the stand-in
    account. The two entries are linked with `tags.relate()` (plain `relateEntries` with a note,
    **not** `linkPayment`: the vendor is paid once, by the bank's row). Several rows can clear one
    bill's stand-in. A transfer pairing of the row is undone as in `merge()`.
    `unlinkStandinRows()` (decided: Unlink undoes the link in full) reverses the row's entry,
    takes the entry link off and sets the row back to `new`; Undo approval does that for every
    linked row first.
  - Mode `"move"` (`linkStandinByMove()` / `unlinkStandin()`, 0.29.0's way): `ctx.ledger.moveLine`
    moves the stand-in line to the row's account and the row is `posted` in the bill's entry
    (`bills.standin_tx_id`, whole amount only). Kept for Ledger 0.32.x and for **bills already
    linked that way**: on a newer Ledger they show `standin.linked`, Unlink moves the line back,
    and no migration or startup code rewrites their entries. Don't use `moveLine` for new links
    where `linkPayment` exists.
  - Offered, never automatic: `standinMatches()` under the row for exactly what still stands in
    (`bills` of `GET /statements/:id/journal-matches`; "Not the same" uses `not_duplicates` with the
    bill's entry) and `bill.standin.candidates` on the bill's page (smaller rows too, `partial`).
  - **Never set or remove the `vendor` tag on a stand-in bill's entry while the line is in accounts
    payable**: Ledger would take the stand-in line for the vendor's too (`claimLines`). A changed
    vendor is `standinVendorChanged()` (moveLine on the credit line); `tags.vendorChanged()` only
    gets the payments. `GET /bills/:id` compares the bill's amount with the credited account only.
  - Fallback, and every bill made before 0.29.0: the clearing account `statementBillsAccount()`
    ("Statement bills to clear"): no way to link, no vendor entity, or no tagged payable account.
    Never rewrite those entries. `/status` says which in `payables.statement_bills`, and how rows
    are linked in `payables.statement_bill_links`.
  - Root: `removeTransaction`, row unpost and bill unpost clear `standin_tx_id` /
    `standin_bill_id` through `ctx.root.update`; `onCheck` lists a bill (linked by move) whose
    linked row isn't posted in its entry; `/duplicates/reverse` refuses a row that clears a
    stand-in.
  - Tests: `fakeMoveLine()` and `fakePayments()` in test/fake-ledger.mjs; `cardBooks()` /
    `statementBill()` (Ledger 0.32, the move) and `ledger33()` / `standinBooks()` (own entry, part
    amounts, unlink, undo, a bill linked the 0.29.0 way) in test/tags.test.mjs.
- Tags (`lib/tags.mjs`, Ledger 0.23.0, feature-detected: `if (ctx.tags)`, so
  `"ledger"` stays lower): a bill's entry (`journal_entry_id`, else
  `paid_entry_id`) carries `vendor` (unless its line is in the vendor's own account, above),
  `overdue` (an approved bill, unpaid or partially paid, past due) and one of `unpaid`,
  `partially_paid`, `paid` (Ledger 0.33.0, kept by Ledger: see Linked payments above; before
  that only `paid`, set by `syncBill()`). `syncBill()` sets
  what differs (called by the bill routes and by `syncBillTodos()`, which
  also runs hourly) and `backfill()` once at startup (`bills.tags_synced_at`).
  `ctx.tags.onChange` (own changes skipped): for a bill that isn't `managed()`, `paid` set by
  someone else makes the bill paid (`paid_by_tag`, `paid_tag_by`), removed makes it open again
  unless its payment is in the journal; a `managed()` bill follows whichever of the three tags
  its entry carries; never post in reaction to a tag.
  `matchPayables()` offers rows the entries other modules tagged billed /
  overdue / vendor and not paid (`transactions.pays_entry_id`, source `tag`,
  no AI; a `partially_paid` entry only a row for exactly what is left, `withLeft()`); only
  posting the row (a person) links the payment (or, before Ledger 0.33.0, sets `paid`) on that entry.
- Transfers (`lib/transfer-sync.mjs`): the other side of a transfer already in the journal is
  a bank or card account, never payables, receivables or a customer's or vendor's own account.
- **Linking to an entry for a different amount** (0.34.0, migration 031): the page asks
  `GET /bills/:id/entry-split?entry_id=` before every Link to a journal entry (`linkEntry()` in
  ui/index.html; `entrySplitOf()` in lib/matching.mjs says whether a line or the whole entry is
  exactly what is owed) and opens `entrySplitDialog()` when it differs. An entry for more:
  `link-entry {split: {line_number, bill_account_code, lines}}` (`planEntrySplit()`: a debit line
  larger than what is owed, parts adding up to the rest; a part given the line's own account
  stays). **The linked entry is never changed, reversed or reposted** (Ledger adds no lines to a
  posted entry, and its bank line may be reconciled): `postEntrySplit()` posts a second entry, Dr
  the parts' accounts / Cr the line's account, link ref `bill-split:<id>`, related to the entry
  with `tags.relate()`, kept in `bills.split_entry_id` and reversed by `unlink-entry`. An entry
  for less: `link-entry {partial: true}`, only for a `managed()` bill (`linkPayment` for the
  entry's total; the bill stays open and follows Ledger's tag; it shows under `other_payments`).
- Several rows can pay one bill (0.25.0): `matchBillTx()` adds a row beside the ones linked
  (`owedOf()` = what is still to pay; a row for less is a partial payment, none once covered),
  `onPosted()` marks the bill paid only when its payments cover it (what Ledger's linked payments
  say for a `managed()` bill, else its posted rows reaching its amount, `paidOf()`), and
  `splitLinesFor()` books each payment's share of the bill's lines (`shareOfLines()`).
- Paying a bill from a larger row (0.24.0): `matchBillTx()` takes `split.lines` ([{amount, account_code, memo}], adding up to the rest): kept in
  `transaction_splits`, with `transactions.split_cents` the rest's total (null: not split, any
  rows left are ignored). Posting books the bill's part and each split line. The UI is
  `splitDialog()` (a `<dialog>`; errors show inside it, the toast is behind it).
- Taxes on line items (0.22.0, `lib/taxes.mjs`, table `taxes`, `bill_items.tax_ids`): the module's own
  list (`/taxes` routes; Ledger has none). `linesFromItems()` books one line per tax (rounded once on
  its items together) to the tax's `account_code`, or to the item's category when it has none. Rate
  and account can't change once a line uses the tax (turn it off, add a new one).
  **Several taxes** (0.35.0, migration 032): `bills.tax_ids`, `bill_items.tax_ids` and
  `bill_items.suggested_tax_ids` are `bigint[]` (the single `tax_id` columns are gone; requests may
  still send `tax_id`, read through `taxIdsOf()`). Each tax is worked out on the same amount
  (no tax on tax). `bills.tax_ids` are the whole bill's taxes: an item's unless it has its own
  (non-empty `tax_ids`) or `no_tax`; what the items don't cover includes them all
  (`includedTaxesCents`); `rebook()` rewrites the lines when the bill's amount, account or taxes
  change. "Used" counts `= ANY (tax_ids)`. The AI proposes taxes per item (`taxes` array in the
  item schema of `extractBill`/`readItems`) into `suggested_tax_ids`: preselected in the UI only,
  cleared when a person saves the items; never copy it into `tax_ids` by itself. The page's picker
  is `taxPicker()` in ui/index.html (check boxes in a `<details>`, not inside a `<label>`).
  **Booked by item, items + all their taxes = the bill's total** (0.35.1): `linesFromItems()`
  answers `{ error, mismatch: true }` otherwise (nothing goes to the rest as "other charges"; a tip
  is an item). Only a store's per-line rounding is allowed (≤ ⌈item-tax pairs / 2⌉ cents), put on
  the biggest booked tax line. The whole bill's taxes are "included" only when there are no priced
  items. The page's Line items show the same sum live (`totalLine`).
- Line items (`bill_items`, 0.16.0): `extractBill()` also returns `items`
  (`normalizeItem()` in lib/bills.mjs: description ≤ 100, quantity ≤ 4 decimals, unit word,
  `rate_cents`, `amount_cents`), stored at scan, never billable by themselves. A person ticks
  billable (`PUT /bills/:id/items`); `tags.syncItems()` (called from `syncBill()`, unapprove,
  unlink-entry, delete) puts each billable item on the bill's entry with `ctx.tags.addRate`
  (Ledger 0.25.0, feature-detected: `tags.ratesOn`) and keeps `rate_entry_id`/`rate_tag_id`; a
  rate item someone else changes or removes updates or unticks the item (`itemsFollow`). Root
  delete removes `bill_items` rows first.
- Create bill without the LLM (0.16.0): `statements.bill_info` (jsonb, `billInfoOf()` /
  `draftFromBillInfo()` in lib/bills.mjs) holds what a statement says is owed: from the PDF
  reading (`extractPdfStatement` returns `balance` in the same call), an OFX `LEDGERBAL` (owed
  only on a liability account), the sending module's meta (`amount_due`, `due_date`, …), or the
  last LLM reading. `bill-draft` uses it unless `{reread: true}`; never add a second LLM call for
  data already read.
- Overdue: `syncBillTodos()` titles overdue to-dos "Overdue: …" with level
  `danger`, refreshed hourly in every organization.
- Journal matches (no AI): staged rows in the journal come from
  `duplicate-routes.mjs` (`scan()`, `merge()`); bills in the journal from
  `findBillEntryMatches()` (`GET /journal-matches`). Linking is a person's
  click, never automatic.
- Auto sort (LLM): `matching.mjs` narrows candidates (same amount, close
  dates; entries, other rows, bills), `journal-matches.mjs` asks the LLM and
  stores picks in `match_suggestions` (pending). `POST
  /match-suggestions/:id/approve` carries one out (merge into an entry or a
  row, link a transfer, match a bill, link a bill to an entry); rejected
  picks are never suggested again.
- Organizations: startup resumes interrupted categorising in every
  organization (`ctx.orgs.forEach`). The categorising queue is one promise
  chain; each step keeps the organization it was queued in
  (AsyncLocalStorage follows `.then`).
- Files from other modules: `lib/received-files.mjs` (onReceive queue, a
  sweep of `new`/`accepted` inbox files at startup and every 5 minutes in
  every organization, `received_files` links each file to what it became).
  Statements reuse `stageEmailStatement` with `from: "module:<sender>"`, so
  a chosen account is remembered per sending module and account number.
- New accounts: the categorize schema allows `account_code: "NEW"` with
  `new_account {name, type}`; `proposeCode()` picks the code; rows keep the
  proposal in `transactions.new_account` until `POST /accounts` creates it.
- Duplicates: `lib/duplicates.mjs` (pure scoring and pairing, unit-tested)
  and `lib/duplicate-routes.mjs`. A merged row has status `merged` and is
  never posted; `not_duplicates` remembers dismissed pairs.
- The sidebar icon is drawn (`nav.icon.path`, a robot head).
- Testing the real flows: Ledger reads its AI settings from
  `INTEGRATIONS_DIR` (`llm.json`). Point it at a local stub server, allow `categorizer`, and drive statements, bills,
  transfers and Auto sort through the HTTP API.
