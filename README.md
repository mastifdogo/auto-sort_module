# Auto sort: a Ledger module

A module for [Ledger (Bookeeping)](https://github.com/mastifdogo/Bookeeping) that takes in bank and
card statements, bills and receipts from wherever they arrive, and gets them into your books with
you approving every step. The AI suggests an account for each statement line and reads bills and
receipts; nothing is posted until you say so. It uses Ledger's own LLM API: there's no API key to
set up in the module.

Since 0.17.0 it is also what the **Import** module (`mastifdogo/download_module`) was: the inbox,
the browser extension, email import, the scanner, the phone camera and the Android app are part of
Auto sort now. See [Coming from the Import module](#coming-from-the-import-module).

**Where files come from**

- **Uploads** on the page, of any size the inbox takes (25 MB unless changed).
- **Your browser:** the [Send to Ledger extension](#the-browser-extension) sends a file from a
  bank's or supplier's site without saving it first.
- **Email:** attachments of bill-like emails in Ledger's mailbox, with a check that
  [learns](#what-the-email-check-learns) what you don't want. See [Email](#email).
- **A scanner** on your network, a **phone's camera**, or the **Android app** for receipts. See
  [Scanner](#scanner) and [The phone app](#the-phone-app-android).
- **Other modules**, through Ledger's file exchange. See [Files from other modules](#files-from-other-modules).

Everything lands in the **Inbox**, and every file is kept in **Ledger's Documents**, never by the
module itself. See [Files, tags and reading a file once](#files-tags-and-reading-a-file-once).

**What it does with them**

- **Statements:** CSV exports (columns are found from the header, or guessed from the data when
  there's no header; single amount or debit/credit columns) and **OFX / QFX / QBO**. A PDF or a
  photographed statement is read by the AI in the inbox (**Extract data**); you check and correct
  what it read before it is used.
- **AI:** whichever LLM connection the admin set up under **Settings → LLM API** in Ledger: any
  provider Ledger supports, including a model on your own network so statements stay there.
- **Uses your books:** the prompt includes your chart of accounts and how you booked similar
  transactions from the same bank account before. The model can only answer with one of your real
  account codes (the response is constrained to a JSON schema).
- **Learns:** each posted transaction teaches a payee rule (`SHELL #1234 TORONTO` → `SHELL TORONTO`
  → Fuel). Payees with a rule are categorised without calling the model.
- **Safe to re-upload:** transactions already uploaded for that account are skipped, so overlapping
  statements don't post anything twice. Nothing is posted until you press **Post**.
- Low-confidence suggestions are marked **Needs review**; **Select confident** + **Post selected**
  takes care of the rest.
- **Transfers** between your own accounts are linked and posted once. See [Transfers](#transfers-between-your-accounts).
- **Duplicates:** the same transaction uploaded twice (a CSV and an OFX export of one month, a
  pending and a posted copy), or already entered in the journal, is listed on the **Duplicates** tab
  to merge. See [Duplicates](#duplicates).
- **New accounts:** when none of your accounts fits, the AI suggests one (code, name, type) that you
  can edit before it's created. See [New accounts](#new-accounts).
- **Organizations:** each organization's inbox, statements, bills and rules stay in its own books.
- **Already in the journal?** Staged lines, bills and receipts that are already recorded (entered by
  hand, or by another module) are found and linked instead of being posted twice. See
  [Journal matches and Auto sort](#journal-matches-and-auto-sort).
- **Auto sort button:** on an open statement, the AI looks for the same transaction among unposted
  lines and posted journal entries; you approve each match. On a bill or receipt it asks no AI: it
  searches the journal for similar transactions, by amounts, dates and accounts you can change.
- **Bills and receipts:** a PDF, a photo or a saved email; the AI reads it, you approve it, and it's
  matched to the bank transaction that pays it. See [Bills](#bills).
- **Vendor statements:** a supplier's statement of account is not made a bill: it is listed with
  your other statements, and **Reconcile** checks it against the vendor's account in Ledger. See
  [Vendor statements](#vendor-statements).
- **Sends on:** a file can also be handed to another module, filed in Ledger's Documents as what it
  is, or saved to Ledger's CSV files for the journal import.

## Install

Needs **Ledger 0.35.4 or newer** (its Back button steps through the module's views, one file store for every kind of file, tags on files, and the data
read out of a file kept with it). Some features need a newer Ledger and are left out on an older
one: vendors' own accounts (0.31.0), linked payments (0.33.0), and reconciling a
[vendor statement](#vendor-statements) (0.34.0).

1. In Ledger, open **Settings → Modules**, enter `mastifdogo/auto-sort_module` and press **Add**.
   **Auto sort** appears in the sidebar with a robot icon. You can hide or reorder it under
   Settings → Sidebar. Updates install on Ledger's update schedule, or with **Update modules now**.
2. An admin allows the module under **Settings → LLM API**: set up a connection and tick **Auto
   sort** under the modules allowed to use it. A connection for images reads photos of bills and
   receipts, and PDFs when it can read PDFs (the Status tab says whether it does). Larger
   local models (14B and up) categorise noticeably better than small ones.
3. To import from email, an admin connects a mailbox under **Settings → Mail** and allows **Auto
   sort** to read it. See [Email](#email).
4. Options are under **Settings → Auto sort** (per organization), on five tabs: **Sorting** (review
   threshold, lines per AI request), **Bills** (the accounts payable account), **Inbox** (largest
   file, how long sent and archived entries are kept), **Email** (whether and how often mail is
   read, keywords, and importing a date range) and **Scanner**.
5. The module's **Status** tab shows whether the LLM API is ready, and what's missing if not.

**Updating to 0.17.0** (from 0.16.0 or older):

- Update Ledger to 0.27.0 first; older Ledgers refuse this version and keep the one they have.
- The module no longer keeps any file itself. CSV and OFX statements (and a few pictures) that
  older versions kept in the module's own storage are filed in Ledger's Documents when Ledger
  starts, in every organization, a few at a time; it is safe to restart in the middle. The Status
  tab says if any are left, with a **Move them now** button.
- Migration 020 drops the columns that once held file bytes (before 0.8.0). It refuses to run, and
  changes nothing, if a row still holds bytes: the version you have keeps running and moves them
  out when Ledger starts. Restart Ledger, wait a minute, and update again.
- If the **Import** module is installed, see [Coming from the Import module](#coming-from-the-import-module).
- The old browser extension and the old phone app send to the Import module: get the new ones (see
  [The browser extension](#the-browser-extension) and [The phone app](#the-phone-app-android)).

The module was called "LLM API" before 0.1.2 (and this repository llm-api-module). Its id stays
`categorizer` (its page is `/apps/categorizer` and its data lives in the `mod_categorizer`
schema), so renaming it and updating keep all existing data.

### Accounts it expects

The module creates no accounts. It works with your chart of accounts:

- **Statement accounts:** the bank account (asset) or credit card (liability) each statement
  belongs to, e.g. `1000 Chequing` or `2100 Visa`.
- **Categories:** your expense, revenue and other accounts. The model only suggests active
  accounts in the statement account's currency (CAD or USD).
- **Accounts payable** (liability, e.g. `2000 Accounts payable`): approved bills and receipts are
  posted there. Tag the account "Accounts payable" on Ledger's Accounts page (Ledger 0.30.0 and
  later; one per currency), or choose one under Settings → Auto sort → Bills. A chosen account is
  in one currency: bills in the other currency can't be approved into it. With neither, bills
  and receipts are only tracked.
- **Bank and card accounts first:** every account list on the page (statement account, the
  account of a row, a bill, a split line, an item, a tax, the search) starts with the accounts
  tagged chequing, savings or credit card in Ledger, as a group of their own; the rest follows
  as the usual tree. The lists the AI is given are in the same order.
- **Each vendor's own account** (Ledger 0.31.0 and later): Ledger keeps an account for every
  vendor under accounts payable (and one for every customer under accounts receivable), made the
  first time something is posted for them. A bill or receipt approved into the account tagged
  "Accounts payable" sits in its vendor's account, and so does its payment, so what the vendor
  is owed is that account's balance. Auto sort never offers these accounts as what a cost is
  for, nor as a statement's bank or card account, and the AI isn't shown them.

### On Ledger's dashboard

- A **notification** per statement that has transactions waiting to be posted
  ("march.csv: 12 transactions to post"; a warning when some need review). It goes away once
  everything is posted, skipped or discarded.
- A **to-do** per unpaid bill, with its due date ("Review bill: Rogers 85.50 CAD", then "Pay
  Rogers 85.50 CAD" after approval), opening that bill. It's ticked when the payment is posted, and
  removed when the bill is ignored or deleted. Once a bill is past its due date the to-do reads
  **"Overdue: …"** at the danger level (refreshed hourly); Ledger shows its due date in red. To show
  the whole line in bright red, Ledger's dashboard needs a small change of its own (not part of this
  module).
- A **to-do** while there are possible duplicates, and one while Auto sort has matches to review.
- A **notification** while files wait in the inbox ("3 files waiting in Auto sort's inbox"), and a
  **to-do** while something the AI read from a file waits to be checked.
- A **notification** when the email check fails (no mailbox, not allowed to read it).
- A **to-do** while the Import module's data waits to be taken over.

## Use

The page has these tabs:

- **Inbox:** every file that came in, with where it came from. **Send…** on a file makes it a
  statement, a bill or a receipt, hands it to another module, files it in Ledger's Documents, saves
  it to Ledger's CSV files, or has the AI read its transactions (**Extract data**). Also **Check
  email now**, **What it learned**, and **Get the browser extension**.
- **Statements:** **Upload a statement**, **Sort now**, and each statement to categorise and post,
  with **Auto sort** and **Create bill** (from what a card or loan statement says is owed). A
  supplier's statement of account is in the same list, marked **Vendor statement**: **Reconcile**
  on it compares it with the vendor's account in Ledger, and no bill is made. See
  [Vendor statements](#vendor-statements).
- **Bills** and **Receipts:** **Upload a bill/receipt** (PDF, photo or saved email) or add one by
  hand; approve, match, **Split** and mark billable to a customer.
- **Duplicates:** duplicates and things already in the journal, to merge or link.
- **Learned rules.**
- **Scan:** the network scanner, a phone's camera, the Android app, and plain uploads to the inbox.
- **Status** (also lists files other modules sent).

1. **Upload a statement** (Statements tab): choose the file and the bank or card account it belongs to. For credit-card
   exports that show purchases as positive numbers, tick *flip signs*.
2. Suggestions appear within a few seconds to a minute (40 transactions per request by default).
3. **Review:** change any account in the drop-down (your choice is kept, even if you re-run the
   suggestions), skip rows you don't want to book, then **Post selected**.

Each posted transaction becomes a two-line entry: the statement account on one side, the chosen
account on the other, dated with the transaction date, with the bank's description and its OFX
transaction ID (or `categorizer <statement>/<row>`) as the reference.

Money in → debit the statement account. Money out → credit it. So a purchase on a card
(liability) account credits the card, and a deposit to chequing debits chequing.

## The inbox

Files wait in the inbox until you say what they are. Each row shows the file, where it came from
(a website, an email's sender, the scanner, a phone), Ledger's tags on it, and what it became.

**Send…** opens the file's panel, with a preview and, for a file from email, **View the email**:

- **Statement:** choose the bank or card account (and *flip signs* for a card export that shows
  purchases as positive amounts). A CSV, OFX, QFX or QBO file is parsed and its lines are staged on
  the Statements tab. A PDF or picture can be staged once its transactions have been read (below).
- **Bill** or **Receipt:** a PDF, a photo or a saved email. The AI reads the vendor, amount, dates
  and line items; it lands on the Bills or Receipts tab as **Needs review**.
- **Vendor statement:** a supplier's statement of account (their invoices and your payments, with
  the balance owed). It lands on the Statements tab, marked Vendor statement, to check and
  reconcile; no bill is made. A file sent as a Bill or Receipt that the AI reads as a vendor
  statement lands there too.
- **Extract data:** the AI reads the transactions out of a PDF, a photo or a text file. You get the
  rows to check, correct, add to or remove; nothing is kept until you press **Approve**. Then the
  transactions are saved with the file in Ledger's Documents, and **Statement** stages them as they
  are. **CSV of its transactions** downloads them, and **Ledger's CSV files** sends them to the
  journal import.
- **Another module** that takes that kind of file (Ledger's file exchange). The module is handed
  the document itself; no copy is made. The row then shows what that module did with it.
- **Ledger's Documents:** only say what the file is there (a receipt, a statement of an account,
  an invoice), where Reconcile and other modules pick it up.
- **Ledger's CSV files**, for a CSV.

Inside this module nothing is "sent": the statement or bill simply points at the same document
as the inbox row. **Archive** puts a row aside; **Delete** deletes the file for good: the row and
its document under Ledger's Documents, whoever filed it (also files taken over from the Import
module). The document stays only when the file was sent on or filed (then it is one of the
organization's documents) or a bill or statement here still uses it. A deleted file is not
offered again as one of Import's to take over.

**Several files at once:** tick them (or *Select all*) and a bar above the list sends, archives,
downloads or deletes them together. *Make them* offers only what every ticked file can be (a
statement, a bill, a receipt, a vendor statement, another module, Ledger's Documents, DocWiki);
statements need the bank or card account, the same for all. Each file goes the way its own Send
would, one after another. A file that looks like a statement or bill already here is left ticked
for you to send by itself, where its panel asks what it is; nothing is added twice. *Extract data*
and *Ledger's CSV files* stay one file at a time. Delete asks first; files from email are just
deleted (to teach the email check to skip a sender, delete that file by itself).

Uploads from the page, the extension and the phone app arrive in pieces of 512 KB (Ledger takes
requests up to 1 MB). The pieces wait in temporary files on the server until the last one is in;
then the file is filed in Documents and the temporary files are deleted. An upload that is never
finished is swept away after a day.

## The browser extension

**Send to Ledger** (Chrome, Edge, Brave and Firefox 128+) sends a file from any website straight
to Ledger without saving it to your computer: right-click a download link and choose **Send to
Ledger…**, send the PDF open in a tab, or drop a file on its toolbar button. It can put the file
in the inbox, or make it a statement, a bill or a receipt right away.

Get it with **Get the browser extension** on the Inbox tab, which downloads it as a zip that
already knows this Ledger's address. It is in `ui/extension/` in this repository;
[its README](ui/extension/README.md) has the installation steps, how it signs in and its limits.
The extension from the Import module (0.5.0 or older) sends to the Import module: replace it with
this one (0.6.0), unzipped over the same folder.

## Email

The module has one mail check. It reads the mailbox Ledger is connected to (**Settings → Mail**: an
IMAP account such as Proton Mail Bridge, or Gmail), which an admin must allow Auto sort to read.
On a schedule (every 60 minutes unless changed), and with **Check email now** on the Inbox tab, it
looks at new messages and puts the documents of bill-like emails in the inbox: PDFs, statements
(CSV, OFX, spreadsheets) and photos big enough to be a receipt. With **Save emails without
attachments** on, a matching email with no document is saved itself, as an `.eml` file, which the
Bills tab reads like any bill.

- **Keywords** (Settings → Auto sort → Email) decide which emails are bill-like. Empty: every email.
- **Read email:** *In the main books only* (the default) reads the mailbox in the main books and
  not in other organizations, so one mailbox isn't imported into several books. Choose *Yes* or
  *No* per organization.
- **Nothing is imported twice:** each message is looked at once per mailbox; a file whose bytes are
  already in the inbox, or already a bill's or a statement's document, is left out; and a saved
  email that became a bill before is recognised by its Message-ID. Mail you sent yourself is
  skipped.
- **Import a date range** (Settings → Auto sort → Email) reads the email of some days again, for
  mail from before the module was set up. What is already here is left out.
- **View the email** in a file's Send panel shows the email a file is, or came from, with its other
  attachments, before you decide what the file is. The HTML of an email is never rendered: you see
  its text.

No AI is involved in the email check. Reading mail never marks it read or changes the mailbox.

Before 0.6.0 Auto sort had an email checker of its own; it was removed then, and there is nothing
of it left to migrate (Ledger may still hold its old settings' values until the module is removed;
they are not used). The check described here is the Import module's.

### What the email check learns

Deleting a file that came from email asks: **Delete and learn** (files like this aren't wanted) or
**Just delete** (a duplicate, a one-off). Files you send on (made a statement, a bill or a receipt,
read with Extract data, sent to another module or Ledger's CSV files) count as wanted. Each check then scores every attachment against what
you taught about **its own sender**: the sender and its domain, words in the subject and in the file
name, the file type. It's skipped when it looks like what you deleted (85% sure or more), and only
with a file like the deleted ones (a file name word in common, or an email without attachments),
so deleting one sender's `terms-and-conditions.pdf` skips those, not its invoices; a sender whose
files you deleted three times and never kept is skipped whatever the file. A new sender is never
skipped. No AI is involved: it's word counting over your own choices.

*What it learned* (next to *Check email now*) lists the senders with what you deleted and kept, with
*Forget* for each, and the **skipped emails with the reason** and **Import anyway** (which also
teaches it that such files are wanted). **Download the training file** saves everything learned as
JSON (`"format": "ledger-import-email-training"`, the same as the Import module's, so its training
files load here); **Load a training file** adds one, e.g. in another organization or after a
reinstall; examples it already knows are skipped.

## Scanner

On the **Scan** tab an admin presses **Find scanners** (the Ledger server looks for AirScan scanners
on its network) and **Use** one, or types its address (on the scanner's screen or network settings
page, e.g. `192.168.1.40`). It's saved as *Network scanner* under Settings → Auto sort → Scanner. Then anyone can
scan. Only addresses on your local network are accepted (private, link-local, Tailscale, and the
Ledger machine itself).

- **Find scanners finds nothing:** the Ledger server must be on the scanner's network; in a
  container it may need host networking. Enter the address instead.
- **USB scanners:** a web page can't reach USB, so the computer the scanner is plugged into (your
  PC, or the Ledger server itself) runs the **scan bridge**, which shares it as an AirScan scanner;
  then it scans from the Scan tab on any device. Download it on the Scan tab (*Scanner plugged into a
  computer by USB?*):
  - **Windows:** `ledger-scan-bridge.ps1` uses Windows' own scanner support (WIA), nothing to
    install. Run it once as Administrator (`powershell -ExecutionPolicy Bypass -File
    .\ledger-scan-bridge.ps1` in *Terminal (Admin)*): it reserves port 8090 and opens it in the
    firewall for private networks (if Windows calls your network *Public*, make it *Private*).
  - **Mac and Linux:** `ledger-scan-bridge.py` uses SANE (`brew install sane-backends`, or
    `sudo apt install sane-utils`; version 1.0.28 or newer): `python3 ledger-scan-bridge.py`.
  - It prints the address to enter as the scanner (e.g. `http://192.168.1.25:8090/eSCL`; on the
    Ledger server itself `http://127.0.0.1:8090/eSCL`). Only computers on your local network can
    use it; `-Allow` / `--allow <Ledger server's address>` narrows that. Leave it running.

  Or scan with the scanner's own app and **Upload files**, or use
  [AirSane](https://github.com/SimulPiscator/AirSane), which does the same as the bridge on Linux.
- A scan runs on the server in the background (a feeder of pages takes a while) and becomes a PDF
  with one page per sheet, filed in Documents and listed in the inbox; it must fit the *Largest
  file* setting.

### Several scans, photos or pictures in one file

A bill of three pages on a scanner with only a glass, a receipt and its back, a scan and a photo:
put them together under **Pages for one file** on the Scan tab, on a computer or a phone.

- **From the scanner:** tick **Add to the pages below** and press **Scan a page**. The page joins
  the pages below instead of becoming a file; put the next sheet on the glass and scan again.
- **Photos and pictures:** **Take a photo** (on a phone) or **Choose pictures** (anywhere) adds
  them as pages, after you straighten each one.
- Move pages earlier or later (‹ ›) or remove one (×), give the file a name and a note, then
  **Save to inbox** (or *Send to DocWiki*): all the pages become one PDF. Pages from the scanner
  keep the scanner's resolution.
- A scanner that only sends finished PDFs can't add its pages this way: its scan is saved to the
  inbox as a file of its own, and the page says so.

### Not for the books: straight to DocWiki

A letter, a warranty, a form: anything that isn't a bill, receipt or statement can go to
[DocWiki](https://github.com/mastifdogo/DMS), the document archive, with no copy kept in Ledger.
Tick **Not for the books: send it to DocWiki only** before pressing Scan (or before *Send to DocWiki*
on a phone's camera scan), or choose **DocWiki only** under *Make it* for a file already in the
inbox, which is then deleted from the inbox and from Ledger's Documents.

- You choose it each time; nothing goes to DocWiki because the AI thought so.
- If DocWiki can't take the file (it or its NAS is away, or it refuses), the file is kept in the
  inbox and the page says why, so nothing is lost. Try again from the inbox later.
- A file a bill or statement already uses, or one already made into something, stays in Ledger.
- DocWiki takes PDFs and pictures only.
- Needs Ledger 0.44.0 or newer with DocWiki connected under Settings → DocWiki, and an admin
  allowing Auto sort there (*Modules that may send files*). Until then the option isn't shown.

## The phone app (Android)

**Ledger Import** is a small Android app for receipts, in `android/` of this
repository (it came with the Import module and keeps its name). Each release
of the module carries it as `ledger-import.apk`; the Scan tab has the
download link.

- **Scan:** the camera finds the receipt's edges by itself, takes the
  picture, straightens it and makes a PDF (several pages if you like). This
  is Google's document scanner, so the phone needs Google Play services.
- **Add pages** (app 0.23.0): after a scan, or on a receipt still waiting on
  the phone, *Add pages* scans more pages (or picks pictures) and joins them
  onto the same file, so several scans go to Ledger as one PDF.
- **Account and note:** choose the account the receipt belongs under (the
  list comes from Ledger and is kept on the phone) and add a note, typed or
  spoken. Speech is turned into text by the phone's own speech-to-text;
  nothing is sent to an AI service.
- **Organization:** with more than one organization on the server, Settings
  has *Send receipts to this organization*: the one receipts go to unless
  you choose another for a receipt. Each organization has its own accounts
  and its own inbox.
- **Sending:** the receipt goes to Auto sort's inbox, marked "phone app",
  with the account and the note; made a receipt there, it gets that account. With no connection, or away from the server, it
  stays on the phone and is sent by itself when the server can next be
  reached (or with **Send now**; sending by itself can be turned off).
- **Only on your Wi-Fi:** under Settings, *Only on this Wi-Fi* takes the name
  of the Wi-Fi your server is on (*Use the Wi-Fi this phone is on* fills it
  in). Receipts are then sent by themselves only while the phone is on that
  Wi-Fi, a few minutes after it joins at the latest; **Send now** still
  sends from anywhere. Android gives a Wi-Fi's name only to apps with the
  location permission and with Location turned on, and while the app is
  closed only when location is allowed "all the time" (the app offers
  both; it never reads where the phone is). When Android won't give the
  name, the app tries on whatever Wi-Fi the phone is on, never on mobile
  data.
- **Changing a receipt:** tap a receipt that still waits on the phone to
  change its account, note, name or organization, or to delete it. Once
  sent, change it in Ledger.
- **Setting up:** the server's address, your Ledger username and password.
  The password is kept encrypted on the phone and used to log in again when
  the session runs out. The app needs to reach the server: the same network,
  or a VPN such as Tailscale.
- **Updates:** the app checks this repository's releases
  (`mastifdogo/auto-sort_module`) once a day and when opened, and installs
  a newer version. Android asks once to allow it; from Android 12 later
  updates install without asking. The app has its own version number
  (0.22.0 now), apart from the module's.
- **Coming from the Import module's app (0.21.1 or older):** that app sends
  to the Import module and looks for updates in its repository. Install
  0.22.0 or newer over it (same app, same signing key; nothing on the phone
  is lost): download it from the Scan tab.

**Signing key.** Android only installs an update signed with the same key
as the app it replaces, so releases are signed with one key kept in this
repository's secrets (Settings → Secrets and variables → Actions):
`APP_KEYSTORE_BASE64` (the keystore file, base64) and
`APP_KEYSTORE_PASSWORD`. Keep a copy of the keystore and its password
somewhere safe: if they are lost, phones must uninstall the app and install
it again. This repository must hold the same key the Import module's
repository had, or the app from here can't be installed over the one from
there. Without the secrets a release is published without the app; add
them and run the Release workflow by hand to attach it.

## Files, tags and reading a file once

**The module keeps no files.** Every file it receives or handles, of any type (PDFs and scans, CSV,
OFX and QFX statements, saved emails), is one of **Ledger's Documents** (in the sidebar), the one
file store Ledger and every module share (Ledger 0.27.0). The module's tables hold only the
document's number. You can open, rename, search and tag the files there, and backups carry them.

- A statement is filed under its bank or card account once that is known; a bill as an invoice and
  a receipt as a receipt, with the vendor and date once you approve it.
- A file Ledger already has is used as it is, never stored twice: uploading the same file again
  gives the same document.
- Deleting a bill or a statement removes the document only if this module filed it and nothing
  else here uses it. Deleting an inbox file removes its document whoever filed it, unless it was
  sent on or is used here (0.17.1).

**Tags on files.** Ledger has one tag system for files, shared by every module, and Auto sort keeps
it in line with its own records:

| Tag | On | When |
|---|---|---|
| `posted` | a bill's or receipt's document | it is in the books; the note names the entry ("entry 12", or "entry 12, paid by entry 15") |
| `paid` | a bill's or receipt's document | the bill is paid |
| `overdue` | a bill's document | it is approved and past its due date (checked hourly) |
| `posted` | a statement's document | every one of its lines is dealt with and at least one is posted ("34 entries") |
| `extracted` | any document | set by Ledger while what was read out of the file is kept with it |

A tag belongs to the file, not to who set it. If you (on the Documents page) or another module tag
a bill's document **paid**, the bill becomes paid here too, without anything being posted; take
the tag off and it is unpaid again, unless its payment is in the journal (then the tag goes back).
**posted** taken off a file that is in the books is put back. Tags this module didn't set are
otherwise left alone. The same holds for the tags on journal entries (see [Bills](#bills)); the two
are kept consistent.

**A file is read once.** What is read out of a file is kept with the document in Ledger, for every
module, and Auto sort looks there before parsing a file or sending it to the AI:

- What a parser reads (CSV, OFX, QFX) is saved straight away: the transactions, the period, an
  OFX file's closing balance. Staging the same file again, here or in another module, uses that.
- What the **AI** reads is only a suggestion, and is saved with the document only once you approve
  it: the rows of **Extract data** when you press Approve, a bill's or receipt's details (vendor,
  number, dates, total, line items) when you approve the bill, a PDF statement another module sent
  when you post from it.
- A bill or receipt whose details are already with the document (approved here before, or read by
  another module) is made from them: the AI isn't asked. So is **Create bill** from a statement
  whose document says what is owed.

The data uses the keys Ledger's modules share (`type`, `vendor`, `number`, `date`, `due_date`,
`currency`, `total_cents`, `items`, `period`, `closing_balance_cents`, `transactions`), with money
in integer cents and money out negative. What only Auto sort needs (the parser's format, each
line's bank id and memo, whether the file's signs were flipped) is under `categorizer`.

## Coming from the Import module

The Import module (`mastifdogo/download_module`, id `downloads`) is merged into Auto sort. Its last
version only hands its data over; everything it did is done here.

1. **Update Import** to its last version first (Settings → Modules). It moves every file it holds
   into Ledger's Documents.
2. **Update Auto sort** to 0.17.0 or newer.
3. On Auto sort's **Inbox** tab a notice says what waits (there is also a to-do on the dashboard).
   An **admin** presses **Take it over**. This is asked because it moves your data from one module
   to another; nothing happens before.
4. Then remove the Import module, replace the browser extension, and update the phone app.

What is taken over, per organization: the inbox entries (each with its document, status, where it
came from, the email it came from, where it was sent), what the AI read (and what you approved
there is saved with the original document), the email check's log of messages already looked at,
what it learned, its last-run state, and Import's settings. **Rows only:** no file is copied or
moved, and nothing in Import's own tables is changed or deleted.

- **Safe to do again.** Every row remembers the one it came from, so nothing is taken twice.
  Settings are copied the first time only.
- **Files not in Documents yet** (Import wasn't updated, or a file was lost) are counted and
  reported, not taken; update Import and press the button again.
- **Email isn't read here until then**, so the mail Import already looked at isn't imported a
  second time. An admin who doesn't want Import's data chooses **Don't take it over**.
- Allow **Auto sort** to read mail under Settings → Mail (the permission is per module), and turn
  Import's own email off if it is still running.

## Transfers between your accounts

When money moves between two of your own accounts (chequing to savings, or a bank payment to a
credit card) and you upload both statements, the transfer shows up twice, once on each. The
module links the two rows so the transfer is posted **once**:

- **Both statements uploaded:** a payment out of one account and a deposit of the same amount into
  another account (same currency, at most 4 days apart) are linked as a **Transfer** when one side
  is booked to the other account, a description says transfer or payment (`TRANSFER`, `TFR`,
  `PAYMENT`, `VIREMENT`, ...), or a description names the other account ("VISA" for the Visa
  account). Posting either row creates one entry, and the other row is marked posted with that
  same entry.
- **One side already in the journal** (posted from the other statement earlier, or entered by
  hand): a row whose account has an unclaimed journal entry with the same amount within 4 days,
  against another bank or card account, shows **Already recorded**. Posting it creates nothing
  new.
- **Wrong match:** **Not a transfer** unlinks the rows, asks the model again, and never links that
  pair again. Booking one side to a different account also drops the link.

If you also get the credit card's statement as a bill, ignore it rather than approving it
into payables. The card's own statement already records those charges.

## Photos of bills and receipts

Upload a photo or scan (JPEG, PNG, WebP, GIF) on the Bills or Receipts tab like a PDF; large phone photos are
shrunk in the browser first. Pictures go to Ledger's LLM connection for images (Settings → LLM
API), which can be a different model than
the one for text. Photos inside an uploaded email (with no PDF) and pictures other modules send are
read the same way. The picture is kept with the bill or receipt. Without a connection for images,
enter the details by hand. The Status tab shows which connection reads PDFs and pictures.

## Links in the journal

Every entry Auto sort posts links back to where it came from, shown on the entry in Ledger: the
statement line (*march.csv · SHELL #12*, opening the statement), the bill or receipt for an approved
bill and its payment, both statement lines for a transfer, and the bank line merged into an entry you
entered by hand (removed again on unmerge).

Entries are also linked to each other, so Ledger shows them together (Ledger 0.28.0): a payment
is linked to the bill's or invoice's entry it pays, as its payment and with its amount (Ledger
0.33.0, see "Payments and tags" under "Bills"); the card's side of a bill made from a statement
is linked to that bill's entry with a note; a reversed duplicate is linked to the entry kept.

## The AI only suggests

Following Ledger's rule for modules, nothing the AI decides takes effect until a person approves it:

- Account suggestions for transactions are posted only when you press **Post**.
- Bills and receipts read from uploads or files wait as **Needs review** until you **Approve** them.
- A match **Auto sort** finds is carried out only when you press **Approve**.
- A vendor statement the AI read is only kept for you to check; reconciling it starts when you
  press **Reconcile**, and you finish it in Ledger. Nothing is posted for it.
- A new account the AI suggests is created only when you press **Create account**.
- The bank or card account the AI guesses for a PDF statement is only preselected; you choose it.
- A file another module sent that the AI read is marked done for its sender only when you approve
  it (Status tab), approve the bill it became, or post from the statement it became.

There's no auto-approve setting. Transfers, duplicates and learned rules don't use the AI.

## Duplicates

The **Duplicates** tab lists transactions waiting to be posted that look like one payment:

- **Uploaded twice:** two rows on the same account, from different statements, with exactly the
  same amount within 3 days. Same day and similar payee scores highest; a day apart with a similar
  payee (pending, then posted) next. Rows on one statement are never paired: banks list real repeats.
- **Already in the journal:** an entry on the same account with the same amount within 3 days that
  this module didn't post (e.g. entered by hand). Reversed entries don't count.

**Recheck** with *Last week*, *Last month*, *Last year* or *All time* looks at every transaction
dated in that period, posted ones too. Two **posted** copies of one payment show as *Posted twice?*:
**Reverse the copy** posts a reversing entry for the second one (after you confirm) and keeps the
other. A copy that paid a bill, or an entry shared by both sides of a transfer, is left for you to
reverse in the journal.

**Merge** keeps one and never posts the other (the posted copy, or the one you've worked on, or the
older one is kept; **Merge, keep the other copy** swaps them). The kept row takes the account you
chose for the merged one. **Not duplicates** is remembered. Merged rows show under *Show: Merged
duplicates* on their statement, with **Unmerge**. While there are any, Ledger's dashboard has a
to-do.

**Merge every match at _N_ % or more** (90 % unless changed, 60 to 99) merges, after you confirm,
every *Uploaded twice?* and *Already in the journal?* on the list that is at least that alike, as
their **Merge** buttons would. *Posted twice?* pairs and bills found in the journal are left for
you. The button says how many it will merge; the list is looked at again on the server first, and
a row that changed meanwhile is left alone. Each merged row can still be unmerged.

## New accounts

If none of your accounts fits a transaction, the AI can answer "new account" with a name and type
(e.g. *Pet care*, expense). The module picks a free code next to that type's accounts (5910 after
5900) and shows it under the row. **Create…** opens Ledger's New account dialog with it filled in
(change anything there); every row of the statement it was suggested for then uses it. Every
account list ends with **+ New account…**, which opens the same dialog.

A statement whose account isn't in your chart yet (from another module) offers the same:
a bank or card account named after the sender and the account number's last digits
(e.g. *RBC Visa ••4411*, a liability): **Create and use it…**.

## Files from other modules

Auto sort accepts `statement`, `transaction`, `bill` and `receipt` files through Ledger's file
exchange (`ctx.files`, Ledger 0.11.0). A module offering "send to…" lists it among the targets.

- **Statements and transaction lists** (CSV, OFX, QFX, QBO, or a PDF when the LLM connection reads PDFs) are staged on
  the Statements tab. Put the account in `meta.account_code` (and optionally `meta.flip_signs`,
  `meta.date_order`); without it the statement waits for you to choose, and your choice is
  remembered for that module and account number. What the statement says is owed can come along in
  `meta.amount_due`, `due_date`, `statement_date`, `minimum_payment`, `reference`, `vendor` and
  `currency`, so **Create bill** needs no LLM.
- **Bills and receipts** (a PDF, a picture or a saved `.eml`) go to the Bills or Receipts tab; the
  sender's label decides which.
- A file handed over is a document in Ledger (`summary.document_id`, Ledger 0.27.0): Auto sort
  keeps that id, never a copy, and uses what was already read out of the document instead of
  parsing it or asking the AI again.
- Each file is marked **done** with what it became (e.g. "12 transactions staged") or **rejected**
  with why, which the sender sees. A file the AI read (bills, receipts, PDF statements) stays
  *accepted* until you approve it: **Approve** on the Status tab, approving the bill, or posting from
  the statement; deleting the bill or discarding the statement rejects it. The Status tab lists them under *Files from other modules*, with
  **Try again** for rejected ones. Nothing is posted until you approve it.

## Organizations

With several organizations on one Ledger server, each one's statements, bills, rules and imports
are kept in its own books; the module works in whichever organization you're in, and each has its
own Settings → Auto sort. The LLM API connection is shared by the server. Files from other modules
land in the organization they were sent in.

## Journal matches and Auto sort

**Found in the journal (no AI).** When an unposted statement line has an entry in the journal on
the same account, with the same amount, within 3 days, and Auto sort didn't post it (you entered it
by hand, or another module did), the line shows **In the journal: entry #12 · … [Link] [Not the
same]**. **Link** keeps the line from being posted and links the entry to it (Ledger shows the link
on the entry). Open bills and receipts already in the journal (an entry with a line of exactly the
bill's amount in its date window, vendor words in the description raising the score) show the same
in the bill's view; **Link** counts the bill as paid by that entry and links them (**Unlink** undoes
it). Everything found is also listed on the **Duplicates** tab, and **Sort now** says how many.

**Auto sort on a bill or receipt: a search, no AI (0.19.0).** **Auto sort** searches the journal,
and the statement lines not posted yet, for transactions like the bill or receipt and lists them
under **Similar transactions**, best first (the exact amount, the vendor's name in the description,
the nearest date). It starts from the bill's exact amount and the dates around it (a receipt: 5
days before to 15 after; a bill: 10 days before to 60 after its due date). Change what it looks for
and press **Search** again:

- **Amount from / to:** a range, for a payment with a fee, a tip or a discount;
- **Dated from / to:** up to 800 days;
- **In accounts:** only entries with a line on one of the chosen accounts (none chosen: all).

Entries that are reversed, or already linked to another record of this module, are left out; a
result with another amount than the bill's is marked. **Link** counts the bill as recorded by that
journal entry; **Match** makes a statement line its payment. Nothing is sent to the AI and nothing
changes until you choose one.

**Splitting a payment, skipping duplicates, numbers on the tabs (0.20.0).**

- **Split a payment:** when a statement line you match to a bill or receipt is larger than it (one
  card payment for a receipt and something else), you're offered a split: the bill's amount pays
  it, and the rest goes to an account you choose (with a note). Posting the line books both parts
  in one entry. The bill's view also lists larger unposted payments dated near it, with
  **Split and match…**. A smaller line can still be matched as a partial payment, after a question.
- **Skip on the Duplicates tab:** **Skip** hides an entry for now without marking it "not
  duplicates". **Skipped** lists what was skipped, by whom and when; **Unskip** brings it back.
- **Similar entries before sending from the Inbox:** making an inbox file a bill or receipt, or a
  statement, first looks for what's already here. Bills and receipts: the same one, or one with the
  same amount within 14 days, or the same vendor with an amount within 5% (or the same invoice
  number). Statements: lines uploaded before, or with the same date and amount on that account.
  They are shown side by side with the file, and you choose: **It's this one** (nothing is added;
  the file is marked as that bill, receipt or statement), **Add it** / **Stage it** anyway, or
  Cancel. What the AI read is kept meanwhile, so adding it doesn't ask the AI again. The browser
  extension and the phone app send as before, without asking.
- **Vendor tag on payments (0.20.2):** matching a bill or receipt to a statement line, or linking
  it to a journal entry, links the vendor chosen on it to Ledger's list of customers and vendors
  (adding it if it's new). The payment's entry is then tagged with that vendor when it's posted, the
  same way customers are tagged, also when the entry was posted with the vendor already. Payments
  posted before get their vendor tag once, when Ledger starts the module.
- **Numbers on the tabs:** an amber number (styled like the "Choose account" pills, since 0.20.1) on Statements (lines needing review, statements
  waiting for their account), Bills and Receipts (ones to review), Duplicates and Inbox; a red
  number on Bills for unpaid bills past their due date.

**Auto sort on a statement (LLM).** On an open statement, **Auto sort** looks wider and lets the
LLM judge:

- For each unposted statement line, candidates with the same amount within 10 days: journal entries
  on its account, lines on other statements (the same payment uploaded twice, or the other side of
  a transfer: opposite amount on another account), and open bills and receipts it could pay.

Ledger's LLM API picks the candidate that is the same transaction, or none, by payee names, dates
and references. Each pick shows under the line or in the bill's view as **Auto sort: same as …
· 88% · reason [Approve] [Reject]**. Approve carries it out: a line already in the journal is
linked to that entry and not posted; a duplicate line is merged into the other; two sides of a
transfer are linked and posted once; a payment is matched to its bill. Rejected matches aren't suggested again. Nothing changes before you
approve, and a to-do on Ledger's dashboard counts the matches waiting.

## Bills

Bills and receipts come from the Bills and Receipts tabs (a PDF, a photo or a saved email, `.eml`), from other
modules (Ledger's file exchange), or by hand. Ledger's LLM API reads the vendor, invoice number,
dates, amount and a suggested account (PDFs need a connection for images that reads PDFs; photos any
connection for images). Repeats of a bill that's already listed (same vendor and invoice number, or
same amount and due date) are refused.

**Several at once:** tick bills or receipts (or *Select all*) and approve, mark paid, reopen,
ignore or delete them together. Each button acts only on the ticked ones it would be shown for on
the bill itself (the number in brackets says how many), through the same route, so anything a
bill doesn't allow is refused and named. Approve, Mark paid and Delete ask first.

**Approved bills go to Ledger's Bills page** (Ledger 0.39.0 and later). Approve enters the bill there
(`ctx.bills.create`): Ledger posts it (its lines debited, the vendor's own account under accounts
payable credited), tags it unpaid, files its document as a bill (Documents → Bills, Ledger 0.40.0) and
shows what is paid and left. The payments posted here from statements are linked to it, so Ledger's
bill shows them. A bill Ledger already has with the same vendor and number (entered on its Bills page)
is taken as this one when the amount agrees, and refused (saying which) when it doesn't, so nothing is
entered twice. Changes go both ways: a vendor, number, date or amount changed here changes Ledger's
bill (refused once it has payments, as Ledger refuses it); a bill changed or voided on Ledger's Bills
page is changed here too, and a voided one goes back to Needs review. **Undo approval** voids
Ledger's bill. The bill's page links to it (**Ledger bill N ↗**). Posted by this module as before:
receipts, bills made from a statement (the stand-in), bills without a vendor, bills when the accounts
payable account chosen under Settings isn't the one Ledger tags (the bill's page says why), every bill
approved before 0.37.0, and everything on a Ledger older than 0.39.0.

**Sort now** (Statements tab) matches bills and receipts, and transfers between your accounts, to the
statement transactions waiting to be posted, looks for bills and receipts already in the journal,
and says what it found.

**A bill from a statement:** on a card or loan statement, **Create bill** fills in what the
statement says is owed: the new balance, due date, statement date, minimum payment and reference.
When that is already known, the LLM isn't asked: a PDF statement's balance is read in the same call
that lists its transactions, an OFX/QFX file's ledger balance counts for a card or loan account, a
module that sends a statement can say it in the file's meta (`amount_due`, `due_date`,
`statement_date`, `minimum_payment`, `reference`, `vendor`, `currency`), and an earlier Create bill
reading is kept. Otherwise Ledger's LLM API reads the statement file (a PDF needs a connection that
reads PDFs); **Read again with the LLM** asks it anyway. It never adds up the transactions itself.
You check the form, then **Create bill**; one bill per statement. The bill is unpaid and posted
straight away, and shows on the **Bills** tab (no Approve step, no account to choose). It needs an
accounts payable account (tagged in Ledger, or chosen under Settings → Auto sort → Bills); without
one Create bill says so and makes nothing. Statements uploaded before 0.7.0 have no file kept; the
LLM then only sees the transactions, so type the amount.

*How it is posted (Ledger 0.32.0 and later):* Dr **accounts payable**, as a stand-in for
the card or loan account, Cr **the card company's own vendor account** (the account Ledger keeps
for that vendor under accounts payable). No clearing account is involved. "Accounts payable" is
the account tagged so in Ledger in the bill's currency, or the one chosen under Settings: the
account itself, not a vendor's. **The bill's entry stays as it was posted**: linking a payment
never moves one of its lines (0.30.0, Ledger 0.33.0 and later).

- **The payment on the card's or loan's own statement** (the row "Payment - thank you" on a later
  statement of that account) is linked to the bill: under that row the Statements tab shows
  **Pays the statement's bill … Link** (and **Not the same**), and the bill's page lists the rows
  that fit under **Payment**. Linking posts the row the usual way, as an entry of its own on the
  row's date, booked to accounts payable: Dr card or loan / Cr accounts payable. That clears the
  stand-in, and the row's entry and the bill's entry are linked in Ledger, so opening either
  shows the other (with a note that it is the card's side of the payment). It is a plain link,
  not a payment of the bill: the vendor is paid once, by the bank's payment below, so nothing is
  counted twice. Nothing is linked by itself: a person clicks Link. If the row had been paired
  with the bank's payment as a transfer, linking undoes that pairing, and the bank's row is
  offered the bill.
- **A part of the amount is fine.** A row for less than what stands in clears that much of it;
  the bill's page then says how much still stands in, and the next row (offered under its row
  once it is for exactly the rest) clears more, until nothing is left. A row for more than what
  still stands in is refused. Rows that aren't for the whole remaining amount are offered on the
  bill's page, not under the row.
- **Unlink** (on the row, or on the bill's page) reverses the row's own entry and takes the link
  between the two entries off; the row waits to be posted again. The bill's entry isn't touched.
- **The payment from the bank** is matched to the bill as always and books Dr the vendor's
  account / Cr bank. It is linked to the bill's entry as its payment, and Ledger tags that entry
  partially paid or paid (see **Payments and tags** below).
- **Undo approval** on the Bills tab unlinks the linked rows first (their entries are reversed
  and the rows wait to be posted again), then reverses the bill's entry. A changed vendor moves
  the credit line to the new vendor's account; the bill can't lose its vendor while it is posted.
- *On Ledger 0.32, and for a bill linked by Auto sort 0.29.0:* there the stand-in line of the
  bill's entry was moved from accounts payable to the card or loan account and the row marked
  posted in the bill's entry (only a row for the whole amount). Such a bill keeps working after
  the update: its page shows the row, **Unlink** moves the line back to accounts payable as
  before (Ledger refuses while the line is ticked on a reconciliation), and a row linked after
  that is posted as its own entry. No posted entry is rewritten by the update.

*Where the stand-in can't be used, the clearing account is kept, as in 0.27.0 and 0.28.0:* on a
Ledger older than 0.32.0, when the vendor couldn't be put on Ledger's
list of customers and vendors, or when no account is tagged "Accounts payable" in the bill's
currency to keep the vendor's account under (debit and credit would be the same account). The
bill is then posted Dr **Statement bills to clear**, a clearing account Auto sort makes for
itself (one per currency, hidden in Ledger like every clearing account), Cr accounts payable; its
payment from the bank books Dr payables / Cr bank, and the clearing account is cleared by booking
the payment line on the card's or loan's own statement to **Statement bills to clear** (show the
account under Ledger's Settings → Clearing accounts to pick it).

*Bills created before 0.29.0* were posted to **Statement bills to clear** and stay exactly as they
are: their entries aren't rewritten, the clearing account stays, and they are cleared and paid as
described just above. Only bills created from 0.29.0 on use the stand-in.

**Customers and vendors** (Ledger 0.16.0): a bill's vendor and customer are linked to Ledger's own
list of customers and vendors (**Entities** in Ledger's sidebar), shared with every module, and the
fields offer the names on it. A vendor or customer you type, save, approve or import is added to
the list (or given the role) if it isn't there; a vendor the AI read from a document is only linked
when it's already on the list, and added when you approve the bill. Entries Auto sort posts for a
bill (into payables, and its payment) record the vendor.

**Billable:** a bill or receipt can be marked **Billable to the customer** with a **Customer**. The
list shows them as *billable · Acme Corp*.

**A category per line item (0.18.0):** each line item has its own **category** (account) picker,
next to its amount. Leave it at *Same as the bill* and the item goes with the rest; choose an
account and that item's amount is booked there. Items without their own category, and whatever the
items don't cover (tax, a tip), go to the bill's own **Account**, which still categorizes the whole
bill or receipt in one go when no item is given its own. The result shows as **Booked by item** and
is what the journal entry gets: one line per categorized item and one for the rest. The categorized
items can't add up to more than the total, and the categories are fixed once the bill or its
payment is posted (undo the approval to change them). A split made by hand (below) replaces them.

**Line items:** when a bill or receipt is scanned (PDF, photo or email), the LLM also lists its
individual line items: item, quantity, unit, price per unit and line total. They show under
**Line items** on the bill, where you can edit, add or remove them (**Read items with the LLM** for
bills scanned before 0.16.0). Tick **Billable** on the items you'll bill a customer for: each
billable item is put on the bill's journal entry as one of Ledger's rate items (item, quantity,
rate; Ledger 0.25.0), so an invoice can fill itself in from it. That entry is the payables entry
made on approval, else the entry its payment or receipt is recorded in; until there is one, the
items wait. Unticking or removing an item, undoing the approval or ignoring the bill takes its rate
item off; changing or removing the rate item in Ledger updates or unticks the line item here.

**Split:** a receipt (or bill) for things booked to different accounts, e.g. groceries and
household supplies: **Split into lines…**, then **Suggest lines with the LLM** reads the document's
line items (the PDF or photo through the connection for images, or the email text) and proposes
lines with accounts. Edit them; they must add up to the total; **Save split**. When its payment is
posted, the entry books each line to its account (a bill posted to payables books the lines on
approval). A split can change until it's posted.

**Payments and tags** (Ledger 0.23.0; linked payments Ledger 0.33.0): Ledger keeps tags on
journal entries that every module reads the same way, and since 0.33.0 it shows, on an entry's
page, the payments linked to it (*paid X of Y, Z left*). Auto sort uses both for a bill's entry
(the payables entry made on approval; without a payables account, the entry its payment is
recorded in):
- **A payment is linked, never booked into the bill's entry.** Wherever Auto sort records that a
  journal entry pays a bill or receipt, it links that entry to the bill's entry in Ledger as its
  payment, with the amount that goes to this bill: a bank or card statement row posted as the
  bill's payment (the whole amount or a part; several rows can pay one bill, and a row split
  with other accounts counts for its share), and an entry the bill was linked to by hand (for
  what was still to pay). Neither entry changes. The link comes off when the payment is
  unlinked (**Unlink** of an entry linked by hand), when a posted row is marked not posted in
  root mode, and when the approval is undone; a payment reversed in Ledger simply stops
  counting there.
- **unpaid / partially_paid / paid**: an approved bill's entry is tagged **unpaid** by Auto sort
  (so is the entry of Create bill on a statement). From there **Ledger** keeps exactly one of
  the three on the entry, from the payments linked to it: partially paid after a part payment,
  paid once they cover it, back again when one is unlinked or reversed. Auto sort doesn't work
  out "paid" from payments itself any more. It still sets **paid** itself where there is no
  payment entry to link: **Mark paid**, and bills paid "by tag" (below); **Reopen** sets it back
  to unpaid.
- **The bill follows the tag.** Its status here is what the entry's tag says, also when the
  change came from Ledger: reverse a payment's entry in Ledger, or take a payment off the bill's
  entry there, and the bill is *Partially paid* or unpaid again here; link a payment there and
  it is paid. The Bills tab and the bill's page show **Partially paid** with what is paid and
  what is left, read from the same linked payments Ledger shows, so the two never disagree. A
  payment row whose entry Ledger doesn't count (reversed, or its link taken off) is marked *Not
  counted in Ledger*, and payments linked in Ledger that aren't rows of the bill are listed too.
  **Reopen** is refused while the linked payments cover the bill (take one off instead).
- **vendor**: who the bill is from, set on approval (read from the vendor's own account on
  Ledger 0.31.0 and later).
- **overdue**: an approved bill, unpaid or partially paid, past its due date (checked hourly and
  whenever bills change); taken off when it's paid or no longer due.
- **Undo approval** takes the linked payments and the status tags off the reversed entry.

The tags belong to the entry, so anyone can change them in Ledger, and the bill follows: tag a
bill's entry **paid** (a person, or another module that paid it) and the bill becomes
*Paid (tagged in Ledger)* here, with nothing posted and its statement match dropped; take the tag
off and it is unpaid again (the entry gets the tag its linked payments say: unpaid, partially
paid, or paid again when they cover it). Nothing is ever posted in reaction to a tag, and Auto
sort never sets a tag against the one Ledger keeps. A vendor tagged on the entry of a bill that
has none fills in the bill's vendor.

*Bills from before 0.30.0:* when Ledger 0.33.0 or newer starts with this version, the payments
already posted for each bill are linked to its entry once, with their amounts (statement rows
booked as its payment, and an entry it was linked to by hand). Nothing is posted, reversed or
moved by that; a bill that was partly paid shows as partially paid in Ledger from then on, and
one whose payment had been reversed in Ledger is open again.

*On a Ledger before 0.33.0* nothing is linked and no unpaid or partially_paid tag is set: Auto
sort tags a bill's entry **paid** itself when its posted payments cover it (or on Mark paid, or
when it is linked to an entry that records it), takes it off on Reopen, and shows *Partially
paid* from its own payment rows, as before.

**Paying what other modules posted:** entries another module tagged **billed** or **overdue**
(e.g. a Sales invoice) or with a **vendor**, and not **paid**, are what a statement deposit or
payment may pay. A row with exactly such an entry's amount is offered it (*Pays entry #12*; the
customer's or vendor's name in the description raises the confidence; without the name it's only
offered when nothing else has that amount) and gets the account the entry's receivable or payable
line is really in: the customer's or vendor's own account on Ledger 0.31.0 and later (a customer's
payment of a Sales invoice is booked to that customer's account), followed when Ledger moves the
line after the offer. An entry tagged **partially_paid** is offered a row for exactly what is
left of it.
**Not this one** drops the offer. Posting the row, which only a person does, links the new entry
to that entry as its payment (Ledger then tags it paid, and shows the payment on it; before
Ledger 0.33.0 the entry is tagged **paid** and the two are linked plainly) and tags the new
entry with the customer or vendor. Marking such a row not posted in root mode takes the link
off. No AI is involved.

**Review on the Bills and Receipts tabs:** fix anything that's wrong, then **Approve**.

**Accounting:**
- *With an accounts payable account* (the one chosen under Settings → Auto sort → Bills, else the
  account tagged "Accounts payable" in Ledger in the bill's currency; an active liability
  account): approving a bill or a receipt posts Dr *its account* / Cr *payables* on its date. The
  bank payment later books Dr *payables* / Cr *bank*.
- *Each vendor's own account (Ledger 0.31.0 and later):* when the payables account is the one
  tagged "Accounts payable" in Ledger and the bill has a vendor, Ledger posts the payable side to
  that vendor's own account under it (e.g. `2000-7 Hydro One`): approval is Dr *its account* /
  Cr *the vendor's account*, **Create bill** on a statement Dr *accounts payable as a stand-in* /
  Cr *the vendor's account* (Dr *Statement bills to clear* before Ledger 0.32.0; see above), and the bank or card payment Dr *the vendor's account* / Cr *bank*.
  The payment always goes to the account the bill's line sits in, read from the bill's entry,
  and is linked to that entry in Ledger as its payment (Ledger 0.33.0); the bill's entry itself
  never changes when it is paid.
  What the vendor is owed is that account's balance (Ledger's Customers and vendors page). The
  statement row still shows accounts payable as its account; the bill's page says which account
  its line is in. No "vendor" tag is set on these entries: the account says whose they are, and
  Ledger shows the tag from it.
- *An account chosen under Settings that isn't the tagged one* is kept as chosen: bills and their
  payments are posted to that account itself, not to the vendors' own accounts (Ledger only keeps
  those under the account tagged "Accounts payable"), and the entries carry the "vendor" tag as
  before. The Status tab and the bill's page say so. To have each vendor's balance in Ledger,
  clear the setting, or tag that account "Accounts payable" on Ledger's Accounts page. A vendor's
  own account can't be chosen as the payables account (approving answers with what to change).
- *Bills approved before Ledger 0.31.0:* Ledger's update moves their payable lines, and their
  payments', into the vendors' accounts and drops the "vendor" tags it now reads from the
  accounts. Auto sort follows: nothing is set back, a payment matched before the update is
  posted to the account the bill's line is in now, the move isn't shown as a changed amount, and
  Undo approval reverses the entry where it is.
- *Changing a bill's vendor* moves its entry and the payments Auto sort posted for it to the new
  vendor's account (Ledger logs the move on each entry). Unlinking a bill from an entry it was
  linked to by hand leaves that entry's line in the vendor's account: it is still that vendor's.
- *Mark paid* (no payment in the journal) posts nothing, as before: the vendor's account still
  shows the amount until the payment is posted or linked.
- *Without one:* bills and receipts are only tracked, and the payment books straight to the
  bill's account.
- *Receipts* (already paid, e.g. an online order) go through payables the same way since 0.26.0:
  the matching bank transaction clears them.

**Matching:** when a statement is categorised (or a new bill arrives), each unposted outgoing
transaction with **exactly** a bill's amount, dated from a week before the bill date to 45 days
after the due date (receipts: a few days around the purchase), is linked to it. A matching vendor
name raises the confidence. Matched rows show **Bill nn%**, use the payables (or bill) account,
and aren't sent to the model. Posting a matched row links its entry to the bill's as a payment;
the bill is **paid** once its payments cover it and **partially paid** until then. On a bill, **Not this
one** unlinks a wrong match, **This is the payment** links one by hand, and **Auto sort** asks the
LLM (see above).

## Vendor statements

A **vendor statement** is a statement of account a supplier sends: a list of their invoices, your
payments and their credit notes, and the balance they say you owe. It is not a bill. Nothing new is
owed because of it, so Auto sort makes **no bill** from it and **posts nothing** for it. Instead you
**reconcile** it: Ledger compares it with the vendor's account, so you can make sure every invoice
and payment on it is in your books.

Vendor statements live on the **Statements** tab, in the same list as the statements of your bank,
card and loan accounts. (0.31.0 had a tab of its own for them; that tab is gone.) A vendor
statement's row is marked **Vendor statement** and shows the vendor where a bank statement shows
its account, the period, the balance owed where a bank statement shows how many lines are posted,
and where its reconciliation stands: **Not started**, **In progress** or **Reconciled on** a date.
The row's button is **Reconcile**; once a reconciliation exists it is **Continue in Ledger** or
**Open the reconciliation**. A bank, card or loan statement works as before, Create bill included
(see [Bills](#bills)).

**1. How one gets there.**

- **Upload a vendor's statement** on the Statements tab: a PDF, a photo or a saved email.
- **It is recognised.** A vendor statement also arrives like a bill does (the Bills tab's upload,
  an email, the scanner, the browser extension, another module). When the AI reads a document it
  says what it is: a bill, a receipt, a vendor statement, or none of these. For a vendor statement
  it reads the vendor, the currency, the statement's date, the opening balance and the balance
  owed, and every line: its date, a description with the reference as printed (the invoice, credit
  note or payment number) and its amount. A document read as a vendor statement goes to the
  Statements tab and never to Bills, also when you sent it as a bill or a receipt.
- **In the inbox:** Send… → **Vendor statement**.
- **On a bill or a receipt** (also one the AI read as "not a bill"): **This is a vendor
  statement**. It leaves the Bills tab with its document, its vendor and its date. This only works
  while the bill has posted nothing: a bill that is posted to payables, linked to a journal entry
  as its payment, or paid by a posted statement row stays a bill, and Auto sort says which of
  these is in the way (undo the approval or unlink first).
- **On a statement that was staged for a bank or card account** (someone uploaded a supplier's
  statement as a statement): open it and press **This is a vendor's statement…**, then choose the
  vendor. Its lines stop being that account's transactions to post and become the vendor
  statement's lines, and its file goes along (in Ledger's Documents it becomes the vendor's
  statement, no longer the bank account's). The button is there while nothing of the statement is
  posted. Auto sort refuses, and says why, when one of its lines is posted, merged as a duplicate
  (or has another statement's line merged into it), linked to a bill by hand or split, or when
  Create bill was used on it: undo that first. What was only offered for its lines (a bill's
  payment, a transfer) is simply free again. The amounts are taken as they were staged, so check
  their signs; **Flip signs** turns them all round. The balance owed is not known from such a file:
  enter it.

If the AI can't read an uploaded or sent file (it isn't set up, or its connection doesn't read PDFs
or pictures), the statement is kept all the same, empty, and you type its date, balance and lines.

**Back again:** **This is a bill** / **This is a receipt** on the opened vendor statement. It goes
to the Bills or Receipts tab as it was (Needs review if it never was one). Not while its
reconciliation exists in Ledger: delete that one there first.

**2. You review it.** Click the row: the statement opens inside the Statements tab, where a bank
statement shows its transactions (Ledger's Back button, in its sidebar, goes back to the list). Check and correct what was
read: the vendor (one of Ledger's customers and vendors, or a new name, which is added to that
list when you save), the currency, the statement date, the period's first day, the opening
balance, the balance owed, and the lines (change, add or remove them). The page says whether the
opening balance plus the lines gives the balance. **Save changes** posts nothing.

Amounts are in the vendor's sense, as on the statement: **an invoice or a charge is positive, a
payment or a credit note is negative**, and the balance is what you owe (negative when the vendor
owes you).

**3. Reconcile.** The button (on the row, or on the opened statement, where what you changed is
saved first) opens Ledger's reconciliation for **that vendor's own account** (the account Ledger
keeps for the vendor under accounts payable, in the statement's currency) and takes you to
Ledger's Reconcile page. Ledger shows the statement beside the vendor's bills and payments, ticks
the ones that match a statement line (same amount, near date), and lists the statement lines your
books don't have and the lines in your books the statement doesn't have. You finish it there. Auto
sort hands Ledger the statement's document, its date, its balances and the lines as you reviewed
them, so the AI isn't asked a second time. It needs the vendor, the statement date and the balance
owed (0 when nothing is owed); pressed on a row that lacks one of these, the statement opens and
says which.

An account has one reconciliation in progress at a time. If this vendor's account already has
one, nothing new is started: Auto sort says **a reconciliation of this vendor is already in
progress** and links to it. Finish or delete that one in Ledger first.

A statement dated **before the vendor's last reconciled statement** (one that turned up late) is
asked about first, as on Ledger's own Reconcile page: **Are you sure this is the right date?**
Answer OK and it is reconciled anyway, out of order; Cancel and nothing is started, so you can fix
the date. This needs Ledger 0.38.1 or later; an older Ledger says so, and its own Reconcile page
can still start it with the statement's document.

**4. Afterwards** the row and the opened statement show where it stands: **Not started**, **In
progress** (with **Continue in Ledger**) or **Reconciled on** a date (with **Open the
reconciliation**). This is read from Ledger each time; Auto sort keeps only the reconciliation's
number, so it can't go stale. Undo or delete the reconciliation in Ledger and the statement says
Not started again. While a reconciliation is in progress the opened statement also lists **On the
statement, not in the books**: the lines Ledger found no bill or payment for. That is the useful
finding: a missing bill to find and enter, or a payment that wasn't recorded. (Once it is finished
that list is on Ledger's page only: of a finished reconciliation Ledger tells a module just that
it is finished.)

**What it needs.** Reconciling needs **Ledger 0.34.0 or later** (and vendors' own accounts, Ledger
0.31.0). On an older Ledger a vendor statement is still recognised and kept, and can be reviewed
and changed back by hand, so it isn't taken for a bill; the Statements tab says reconciling it
needs a newer Ledger, and there is no Reconcile button. Viewers can look at vendor statements;
bookkeepers and admins change them and reconcile.

**Deleting** a vendor statement (**Delete** on the opened statement) removes it and its lines
here. A reconciliation in Ledger, and the document it is checked against, stay as they are.

## API

All routes are under `/api/v1/m/categorizer` and use your Ledger login.

| Method | Path | |
|---|---|---|
| `POST` | `/statements` | `{filename, content, account_code, flip_signs?, date_order?: "auto"\|"mdy"\|"dmy"}` files the text as a document, stages the statement and starts categorising it (up to about 1 MB; larger files go through `/inbox`) |
| `GET` | `/statements`, `/statements/:id` | what the Statements tab lists, in one answer: `data` (the statements of bank, card and loan accounts), `vendor_statements` (suppliers' statements of account, as `GET /vendor-statements` gives them, each with `reconciliation` read from Ledger) and `reconcile: {available, reason}`; one statement with its transactions (`own_accounts`: the customers' and vendors' own accounts its rows are booked to, which aren't in `/accounts`) |
| `POST` | `/statements/:id/vendor-statement` | `{vendor, currency?}`: a person says a statement staged for a bank or card account is a vendor's statement of account. Its rows become the vendor statement's lines, its document goes along, the staged statement is removed and nothing is posted → as `GET /vendor-statements/:id`. 409 with the reason when a row is posted, merged, linked to a bill by hand or split, or a bill was made from it |
| `POST` | `/statements/:id/categorize` | `{all?: true}` asks the model again (only unposted rows) |
| `POST` | `/statements/:id/post` | `{ids?: [...]}` posts rows that have an account |
| `POST` | `/statements/:id/account` | `{account_code, flip_signs?}`: choose or change the statement's account while nothing is posted (remembered for the sending module) |
| `GET` | `/statements/:id/journal-matches` | its unposted lines already in the journal (no AI); `bills`: lines that look like the payment a bill made from that account's statement waits for (`[{transaction_id, bill, mode}]`, `bill.left_cents`: what still stands in) |
| `POST` | `/statements/:id/auto-sort` | Auto sort: the LLM looks for its unposted lines elsewhere; stores pending matches |
| `DELETE` | `/statements/:id` | discards unposted rows |
| `PATCH` | `/transactions/:id` | `{account_code?, status?: "new"\|"skipped"}` |
| `POST` | `/transactions/bulk` | the same for `{ids: [...]}` |
| `POST` | `/transactions/:id/not-transfer` | unlink a transfer match (both sides get a fresh suggestion) |
| `POST` | `/transactions/:id/not-paying` | the row doesn't pay the tagged entry it was offered (not offered again) |
| `GET` | `/duplicates` | likely duplicates: `{pairs: [{keep, merge, score}], entries: [{merge, entry, score}], count}` |
| `POST` | `/duplicates/merge` | `{merge_id, keep_id}` or `{merge_id, entry_id}`: the merged row is never posted |
| `POST` | `/duplicates/merge-all` | `{min_score, period?}` (0.6 to 0.99): merge every pair and journal match listed at that score or more (not *Posted twice?*) → `{merged, skipped, left}` |
| `POST` | `/duplicates/dismiss` | `{tx_id, other_id}` or `{tx_id, entry_id}`: not duplicates |
| `POST` | `/transactions/:id/unmerge` | a merged row back to review |
| `POST` | `/accounts` | `{code, name, type, currency?, description?, transaction_ids?, proposal?}`: create an account in Ledger and book those rows (or every row the AI proposed it for) to it |
| `GET` | `/files?limit=` | files other modules sent, with what each became; `POST /files/:id/approve`, `/reject`, `/retry`, `DELETE /files/:id` |
| `POST` | `/inbox` | `{name, content_type, size, source_url?, origin?: "camera"\|"upload"\|"app", note?, account_code?, device?}` starts an upload: `{id, chunk_size, chunks}` |
| `PUT` | `/inbox/:id/chunks/:index` | `{data: base64}`, one piece (each `chunk_size` bytes but the last) |
| `POST` | `/inbox/:id/complete` | puts the pieces together and files the file in Documents: the inbox entry |
| `GET` | `/inbox?status=new\|sent\|archived\|all`, `/inbox/:id` | the inbox, with each file's document (kind, account, tags, whether its data was read) |
| `POST` | `/inbox/:id/statement` | `{account_code, flip_signs?, date_order?}`: stage it as a statement |
| `POST` | `/inbox/:id/bill` | `{kind?: "bill"\|"receipt"\|"vendor_statement"}`: read it as a bill or receipt (what was read before is used). A document read as a vendor's statement of account, or sent as `vendor_statement`, is kept as one (`bill.kind: "vendor_statement"`), not as a bill |
| `POST` | `/inbox/:id/extract` | `{instructions?, reread?}`: the AI reads its transactions; a pending suggestion |
| `GET` | `/extractions?status=`, `/extractions/:id` | what the AI read, to review |
| `POST` | `/extractions/:id/approve`, `/reject` | `{rows?}`: approve (saved with the document) or turn down |
| `GET` | `/inbox/:id/transactions` | the transactions kept with the file, as rows `{date, description, amount, balance}` |
| `POST` | `/inbox/:id/file-as` | `{kind: "receipt"\|"statement"\|"invoice"\|"other", account_code?}`: say what it is in Documents |
| `GET` | `/docwiki` | whether files can be sent to DocWiki: `{available, why, types}` |
| `POST` | `/inbox/:id/docwiki` | sends the file to DocWiki, then deletes it from the inbox and its document from Ledger → `{sent, docwiki: {id, url, duplicate}, deleted, delete_document?}`. 409 when it was made into something, something here uses it, or DocWiki isn't set up or allowed; 422 a type DocWiki doesn't take; 503 DocWiki away (nothing changes) |
| `POST` | `/inbox/:id/handoff` | `{to, kind, account_code?, note?}`: hand it to another module; `GET /targets` lists them |
| `POST` | `/inbox/:id/sent` | `{to, link?}`: the page sent it somewhere itself (Ledger's CSV files) |
| `PATCH`/`DELETE` | `/inbox/:id` | `{status?: "new"\|"archived", note?, name?}`; delete (`?learn=1` also teaches the email check) |
| `GET` | `/inbox/:id/email`, `/inbox/:id/email/attachment?attachment=` | the email a file is or came from |
| `GET`/`POST` | `/mail`, `/mail/check` | the email check's state; check now |
| `GET`/`POST` | `/mail/range` | import a date range `{from, to}`, in the background; its progress |
| `GET`/`POST` | `/mail/message?id=&folder=`, `/mail/message/attachment`, `/mail/message/import` | look at one email, then import what is ticked |
| `GET`/`POST` | `/mail/skipped`, `/mail/skipped/import` | emails the check skipped from what it learned; import one anyway |
| `GET`/`POST`/`DELETE` | `/training`, `/training/file`, `/training/forget`, `/training/:id` | what the email check learned; the training file |
| `GET`/`POST` | `/scanner`, `/scanner/find`, `/scans`, `/scans/:id` | the network scanner (admins set it up); start a scan and follow it. `POST /scans {keep: true}` files nothing: the pages wait for `GET /scans/:id/pages` (once, the person who scanned) to join the Scan tab's pages for one file |
| `GET`/`POST` | `/adoption`, `/adoption/dismiss` | the Import module's data: what waits; `POST /adoption {confirm: true}` takes it over (admins) |
| `GET` | `/app`, `/me`, `/ai` | the phone app's download address; who is asking; whether the AI can read text, pictures and PDFs |
| `POST` | `/documents/move` | file what is still in the module's old storage in Documents now |
| `POST` | `/suggest` | `{account_code, transactions: [{date, description, amount, memo?}]}` returns suggestions without storing anything (for scripts or other modules) |
| `GET`/`DELETE` | `/rules`, `/rules/:key` | learned payee rules |
| `GET` | `/status` | Ledger's LLM API status for this module, the options in effect, `payables` (`own_accounts`: Ledger keeps each vendor's own account; `kept_in_chosen`: the account chosen under Settings isn't the tagged one and keeps the bills itself; `linked_payments`: payments are linked to bills' entries in Ledger, which keeps unpaid / partially_paid / paid; `statement_bills`: `standin` or `clearing`; `statement_bill_links`: `entry` (the card's row is posted as its own entry and linked) or `move` (Ledger 0.32: the stand-in line is moved)), the user's role, the organization |
| `POST` | `/sort-now` | match bills and transfers, count bills already in the journal; returns `{bill_matches, transfer_links, journal_matches, tag_matches}` (rows matched to entries tagged as owed) |
| `GET` | `/journal-matches?bill_id=` | open bills and receipts already in the journal (no AI) |
| `GET` | `/match-suggestions?statement_id=\|bill_id=` | Auto sort's pending matches, with what they point to |
| `POST` | `/match-suggestions/:id/approve`, `/reject` | carry a match out, or turn it down |
| `GET`/`POST` | `/bills?status=unpaid\|new\|open\|paid\|ignored&kind=bill\|receipt`, `/bills` | list (each with `payment_status`: `unpaid`, `partially_paid` or `paid`, and for an unpaid or partly paid one `paid_cents`, `left_cents` and `payments_from`: `ledger` when read from the payments linked in Ledger, `module` from its own payment rows); add by hand `{vendor, amount, due_date, ...}` |
| `POST` | `/bills/upload` | `{filename, content_base64}`: a PDF, a picture or an `.eml` (up to about 700 KB; larger files go through `/inbox`) |
| `GET`/`PATCH`/`DELETE` | `/bills/:id` | one bill with its payments and lines (`payable_account`: where its payable line sits now, `own: true` for the vendor's own account; `payment_status`, `paid_cents`, `left_cents`, `due_cents`, `payments_from` as in the list; `remaining_cents`: what is still to pay after the rows linked to it; each posted payment row has `linked_cents` and `counted`, what Ledger counts of it; `other_payments`: payments linked to its entry in Ledger that aren't its rows); edit fields (incl. `billable`, `customer_name`, `customer_ref`) or `status`; delete |
| `POST` | `/bills/:id/vendor-statement` | a person says it is a vendor's statement of account, not a bill: it leaves the bills (409 with the reason when it has posted something). Every other `/bills/:id` route answers 409 for a vendor statement; `GET /bills/:id` answers `{bill: {id, kind: "vendor_statement", vendor}}` |
| `GET` | `/vendor-statements`, `/vendor-statements/:id` | the vendor statements alone (the page lists them through `GET /statements`), each with `reconciliation` read from Ledger (`state`: `none`, `open`, `finished`, `unavailable` on a Ledger without `ctx.reconcile`, `unknown` when Ledger couldn't say; `id`, `href`, `finished_at`, `other_open`; one statement also with `matched`, `unmatched` lines, `not_on_statement`, `difference_cents` while in progress), and `reconcile: {available, reason}`; one statement with its `lines` and `adds_up` |
| `PATCH` | `/vendor-statements/:id` | `{vendor?, currency?, statement_date?, period_start?, opening_balance?, closing_balance?}` (balances: signed decimals, `""` for not known) |
| `PUT` | `/vendor-statements/:id/lines` | `{lines: [{date, description, amount}]}`: all its lines, in order; an invoice or charge positive, a payment or credit note negative |
| `POST` | `/vendor-statements/:id/reconcile` | starts Ledger's reconciliation of the vendor's own account with the statement's document, date, balances and lines → the statement plus `{href, reconciliation_id, already_open, message}`; when the vendor's account has one in progress, that one is answered (`already_open: true`) and nothing is started |
| `POST` | `/vendor-statements/:id/bill` | `{kind?: "bill"\|"receipt"}`: it is a bill or receipt after all (409 while its reconciliation exists in Ledger) |
| `DELETE` | `/vendor-statements/:id` | removes it and its lines; a reconciliation in Ledger and its document stay |
| `GET` | `/bills/:id/document` | the bill's document, base64 (it also opens at `document_url`, in Ledger's Documents) |
| `POST` | `/bills/:id/approve`, `/unapprove` | approve (posts to payables if configured); undo (reverses that entry) |
| `GET`/`POST` | `/bills/:id/candidates`, `/match {transaction_id}`, `/unmatch` | manual matching |
| `POST` | `/statements/:id/bill-draft` | `{reread?}`: what the statement says is owed (nothing saved), from what was already read, else read by the LLM; create it with `POST /bills {..., statement_id}` |
| `POST` | `/bills/:id/split-draft` | proposed split lines, read by the LLM (nothing saved) |
| `PUT` | `/bills/:id/items` | `{items: [{id?, description, quantity?, unit?, rate?, amount?, billable?}]}`: the line items (billable ones become rate items on the bill's entry) |
| `POST` | `/bills/:id/items-draft` | line items read by the LLM (nothing saved) |
| `PUT`/`DELETE` | `/bills/:id/lines` | `{lines: [{description, amount, account_code}]}`: save a split (adds up to the amount); remove it |
| `GET` | `/customers` | customer names used on bills |
| `GET` | `/duplicates?period=week\|month\|year\|all` | recheck a period, posted rows included (`both_posted` pairs) |
| `POST` | `/duplicates/reverse {merge_id, keep_id}` | reverse the entry of a posted copy |
| `POST` | `/bills/:id/link-entry {entry_id, split?, partial?}`, `/unlink-entry` | it's already in the journal: count it paid by that entry, or undo. `split: {line_number?, bill_account_code?, lines: [{amount, account_code, memo}]}` splits an entry for more (0.34.0); `partial: true` links an entry for less as a part payment |
| `GET` | `/bills/:id/entry-split?entry_id=` | the entry about to be linked, what is still to pay, whether the amounts differ and which lines can be split |
| `POST` | `/bills/:id/link-statement-row {transaction_id}`, `/unlink-statement-row {transaction_id?}` | a bill made with Create bill on a statement (`bill.standin` in `GET /bills/:id`: `mode`, `rows` linked with their entries, `left_cents` still standing in, `candidates`): the payment on the card's or loan's own statement is this bill's. The row is posted as its own entry, Dr that account / Cr accounts payable, and linked to the bill's entry, which isn't changed; a row for part of the amount is fine, one for more than what still stands in is 422. Unlinking reverses the row's entry (one row, or all without `transaction_id`). On Ledger 0.32, and for a bill linked by 0.29.0 (`standin.linked`), the stand-in line is moved to the account and back instead |
| `POST` | `/bills/:id/auto-sort` | Auto sort for a bill or receipt |

Options are Ledger's module settings (`GET`/`PUT /api/v1/modules/categorizer/settings`, admins
only). Viewers can look but not change anything; Ledger enforces that. Ledger's search bar finds
bills, statements, transactions and inbox files; the links open them on the module's page.

## Changes made in Ledger

- **Renumbered accounts** (Ledger 0.19.3): when someone changes an account's code, every account
  Auto sort remembers follows: statements, transactions (suggested and chosen accounts, proposed
  new accounts), bills, split lines, payee rules and the payable account setting.
- **Changed entries** (Ledger 0.19.5): a person can correct the amounts of an entry Auto sort
  posted. The statement row, bill or payment then shows **Changed in Ledger** with the entry's
  amount now, next to Auto sort's own; neither is overwritten.
- **Changed dates and moved lines** (Ledger 0.20.2): an entry's date changed in Ledger shows
  **Dated … in Ledger** beside the row's own date; a bank line a reconciliation moved to Ledger's
  Unreconciled account shows as **Changed in Ledger**.
- **Hidden accounts** (Ledger 0.20.1): clearing accounts and other hidden accounts aren't offered in
  Auto sort's pickers or to the AI, and can't be chosen for a row, bill or statement. Nothing is
  ever posted to Ledger's Unreconciled account.
- **Reconciled statements** (Ledger 0.19.4): a statement filed in Documents shows **Reconciled in
  Ledger** once an account has been reconciled against it.

## Root mode

When an admin turns on Ledger's root mode (Ledger 0.21.1), Auto sort shows red **Root:** buttons:
delete a statement with all its rows (posted ones too), delete a bill or receipt even when approved
or paid, mark a posted row not posted, or take a bill out of its journal entry. Journal entries
and documents are never touched by these. Every change goes through Ledger, so it's in Settings →
Root log and can be put back. Before root mode can be left, Auto sort lists rows and bills that
point at a journal entry that no longer exists, and bills (linked by 0.29.0) that say a statement
row took their stand-in line while that row isn't posted in the bill's entry. Deleting or
un-posting such a row, or taking the bill out of its entry, also makes the bill forget the link;
the entry's line stays where it is (root moves it in Ledger if it should go back). Marking a
posted payment row not posted also takes its entry off the bill's entry (or the entry it paid) as
a linked payment in Ledger, so the bill is partially paid or unpaid again; the entry itself stays
in the journal, as always in root mode.

## Backups and files

Files are in Ledger's Documents (see [Files, tags and reading a file once](#files-tags-and-reading-a-file-once)),
which Ledger's backups carry; the module has no files of its own to back up. After a restore from
a dump file, which brings back only the tables, a row can point at a file that isn't there: the
inbox says so (**The file itself is missing**) and the row can be deleted; a bill or statement
simply has no file to show.

Since Ledger 0.13.0 each backup also saves Auto sort's tables as CSV files you can open in a
spreadsheet: `statements` and `transactions` (what was uploaded and how each line was categorised
and posted), `bills` and `bill_lines`, `rules` (learned payee rules), `statement_sources` (which
account a sender's statements go to), `received_files`, `match_suggestions` and `not_duplicates`.
`bill_documents` and `statement_files` say which document a bill's or statement's file is (its
name, type, size and date). `inbox_files` is the inbox, `inbox_extractions` what the AI read from
files, `mail_seen` the email check's log, `mail_training` what it learned, and `module_state` its
last run and the record of the hand-over from Import. No file bytes and no secrets are kept in any
table.

## Import from CSV

**Settings → Modules → Auto sort → Import from CSV** (Ledger 0.13.2) brings in open bills and
receipts from other bookkeeping software: vendor, amount, due date, bill date, invoice number,
account (code or name), type (bill or receipt), currency, customer and billable. Ledger matches the
file's columns (by name, or with the AI) and shows a preview; Auto sort's check lists rows it can't
take (an unknown account, a type that isn't bill or receipt). Bills already here (the same row
again, or the same vendor and invoice number, or amount and dates) are skipped, so importing a file
twice adds nothing. Imported bills arrive on the Bills and Receipts tabs as **Needs review**; nothing
is posted until you approve them.

## Privacy

With a hosted LLM provider as Ledger's connection, each transaction's date, description, memo and
amount, your account codes, names and descriptions, and descriptions of recent entries on the
statement account are sent to that provider, and so are the bills, receipts and photos you upload. Auto sort sends a
line's or bill's date, description and amount with its candidates (dates, descriptions, amounts and
account codes of matching entries, lines and bills). With a model on your own network,
nothing leaves it. **Extract data** sends the file you chose. The email check and the scanner use
no AI. Files are kept in Ledger's Documents, on your server. The network scanner is reached from
the Ledger server and only at addresses on your local network. The browser extension and the phone
app talk to your Ledger only. Ledger logs each AI call (tokens, not content) under
Settings → LLM API.

## Notes on Ledger's module guidelines

- **No dependencies:** only Node built-ins. `server.mjs` imports its own files from `lib/`, which
  install with the release archive.
- **AI** goes through `ctx.llm` and mail through `ctx.mail`; the module has no key or password of
  its own. Its only outbound calls are to the network scanner you set up (local addresses only).
- **Files** go in `ctx.documents`, all of them; nothing is put in module storage, in tables or on
  disk (an upload's pieces wait in temporary files under the system's temporary folder and are
  deleted once it is filed).
- **AI only proposes:** see [The AI only suggests](#the-ai-only-suggests).
- **Secrets:** none.
- **Layout:** the page works from about 260 px wide (Ledger's side-by-side panes) up to full
  width, in light and dark mode.

## Layout

```
ledger-module.json     manifest
server.mjs             statements: routes, background categorisation, posting; wires the rest
lib/files.mjs          every file is a document in Ledger; moving what old versions kept in storage
lib/extraction.mjs     what was read from a file, in the keys Ledger's modules share (read once)
lib/doc-tags.mjs       Ledger's tags on files: posted, paid, overdue
lib/tags.mjs           Ledger's tags on journal entries, and payments linked to the entries they pay
lib/payables.mjs       payable and receivable lines: the tagged accounts and customers' and vendors' own accounts
lib/inbox.mjs          the inbox: uploads, what a file becomes, Extract data, hand-offs, clean-up
lib/uploads.mjs        an upload's pieces in temporary files until it is complete
lib/extract-data.mjs   Extract data: the prompt and the checks on what the AI read
lib/mail.mjs           the email check, date ranges, viewing an email
lib/learn.mjs          what the email check learns (word statistics, no AI)
lib/eml.mjs            reading a saved email for the viewer
lib/scanner-routes.mjs the network scanner's routes
lib/escl.mjs           the eSCL (AirScan) client and scanner discovery
lib/pdf.mjs            JPEG pages into a PDF
lib/adopt.mjs          the hand-over of the Import module's data
lib/parse.mjs          CSV / OFX parsing, amounts, dates, payee keys
lib/categorize.mjs     prompt, schema, rules, batching
lib/bill-routes.mjs    bill routes, reading uploads and files, matching bills to transactions, linking to entries
lib/bills.mjs          bill extraction prompt, picture types, duplicates, match scoring
lib/vendor-statements.mjs        a vendor's statement of account: its lines, what Ledger's reconciliation is given and says
lib/vendor-statement-routes.mjs  vendor statements: kept, listed with the statements, reviewed, changed by hand, reconciled in Ledger
lib/email-statements.mjs  statements from other modules: account hints, PDF statements, card signs
lib/mime.mjs           email (MIME) parser for bills sent as .eml files
lib/matching.mjs       journal and Auto sort candidates, the AI's match prompt
lib/journal-matches.mjs  bills in the journal, the Auto sort routes, approving matches
lib/dashboard.mjs      notifications and to-dos on Ledger's dashboard
lib/transfers.mjs      transfer scoring and pairing
lib/transfer-sync.mjs  linking transfer rows (and existing journal entries), the unlink route
lib/duplicates.mjs     duplicate scoring and pairing
lib/duplicate-routes.mjs  the Duplicates tab's routes and dashboard to-do
lib/received-files.mjs files from other modules (ctx.files)
lib/root-routes.mjs    root mode
lib/ledger-sync.mjs    renumbered accounts, entries changed in Ledger
ui/index.html          the page shown in Ledger
ui/inbox.js, scan.js   the Inbox and Scan tabs
ui/vendor-statements.js  vendor statements on the Statements tab: their rows, the opened statement, Reconcile
ui/mail-view.js        the email viewer
ui/receipt.js          finding and straightening a receipt in a photo
ui/mail-range.html     Settings → Auto sort → Email: import a date range
ui/extension/          the Send to Ledger browser extension
ui/scan-bridge/        small programs that share a USB scanner on the network
android/               the phone app (Kotlin)
migrations/            the module's tables (schema mod_categorizer)
test/                  tests: npm test (Node 22+)
```

Ledger installs modules without a build step or `npm install`, so the module has no dependencies.


## Development

Use the general `claudeskills:ledger-module` skill together with this module's notes in
`.claude/skills/auto-sort-notes/`. `sh scripts/check.sh` (with `TEST_DATABASE_URL` set) checks the
module against a real Ledger, using Ledger's checker (`<ledger>/tools/modules/check-module.ts`).
`npm test` runs the tests (Node 22+). The tests of the hand-over from Import
and of the migrations run against a real PostgreSQL (`TEST_DATABASE_URL`, default the local one)
with the `pg` driver of a Ledger checkout beside this repository; without either they are
skipped. To try the module without spending API credit, point Ledger's AI (Settings → LLM API,
Server URL) at a local stub server.

**Releasing:** bump `version` in `ledger-module.json` and merge to `main`. The Release workflow
(`.github/workflows/release.yml`) then tags `v<version>` and publishes the GitHub Release that
Ledger installs; it does nothing for a version that's already released. To release the current
version without a change, run it from Actions → Release → Run workflow. If it fails with "Resource
not accessible by integration", allow it under Settings → Actions → General → Workflow permissions
→ "Read and write permissions".

**The phone app** is built, signed and attached to every release as `ledger-import.apk` by the same
workflow, when the repository has the signing key in its secrets (`APP_KEYSTORE_BASE64`,
`APP_KEYSTORE_PASSWORD`). It must be the key the Import module's repository used: Android only
installs an update signed like the app it replaces. The app has its own version, `appVersion` in
`android/gradle.properties` (0.22.0, above the last app released from the Import module); raise it
whenever the app changes. The workflow writes it in the label of the release's app file, where the
app's updater reads it. `.github/workflows/app.yml` builds the app unsigned on every change to
`android/`, to check that it compiles.

**The browser extension** has its own version in `ui/extension/manifest.json` (0.6.0); it ships
inside the module and is downloaded from the Inbox tab.

## Changes

- **0.42.0:** **Merge every duplicate at a chosen % or more.** The Duplicates tab has *Merge every
  match at N % or more* (90 % to start): one click merges all the *Uploaded twice?* and *Already
  in the journal?* matches that alike, after you confirm. *Posted twice?* pairs and bills in the
  journal are still yours to decide one by one. `POST /duplicates/merge-all`.
- **0.41.0:** **Email files that lost their file are fetched again from the mailbox.** After a
  server is moved without Ledger's data share, or books are restored from a dump file (tables
  only), imported emails' files show as missing. At startup, then once a day for those still
  missing, and with *Fetch again from email* on a missing file in the Inbox, the module opens the
  email each file came from, finds the attachment (or the saved email) with exactly the same bytes
  and puts it back; bills and statements made from it get their file again. On a Ledger that can
  put a file back into its document, nothing else changes; on an older one a document this module
  filed is replaced and everything that used it (and the bill on Ledger's Bills page) follows. A
  file that can't be found says why in the Inbox, and the dashboard counts them. Nothing is posted
  and no AI is asked.
- **0.40.0:** **Tick several items and act on them together.** On the Inbox tab, tick files (or
  *Select all*) to send them on (as statements, bills, receipts, vendor statements, to another
  module, to Ledger's Documents or to DocWiki), archive, download or delete them in one go. On the
  Bills and Receipts tabs, tick them to approve, mark paid, reopen, ignore or delete them. Each item
  goes through its own route, one after another; what was refused is listed by name and stays
  ticked. Deleting asks first. Only the page changed (`ui/batch.js`).
- **0.39.0:** **Several scans, photos or pictures in one file.** On the Scan tab, *Pages for one
  file* now works on a computer too and takes pages from the network scanner (*Add to the pages
  below*), photos and pictures in any mix, with pages moved or removed before they are saved as one
  PDF. The phone app (0.23.0) has *Add pages*, which joins more scans onto a receipt's file.
- **0.38.0:** **Not for the books: straight to DocWiki.** A network scan, a phone camera scan or
  an inbox file that isn't a bill, receipt or statement can be sent to DocWiki, the document
  archive, with no copy kept in Ledger. If DocWiki can't take it, it stays in the inbox. Needs
  Ledger 0.44.0 with DocWiki connected and Auto sort allowed under Settings → DocWiki; hidden
  until then.
- **0.37.0:** **Approved bills are entered on Ledger's Bills page** (Ledger 0.39.0): Ledger posts
  them and keeps what is paid and left; Undo approval voids them there; changes made here or on
  Ledger's Bills page (and voids there) follow each other. A bill's document is filed as a bill
  (Documents → Bills) on Ledger 0.40.0. Receipts, statement bills and older Ledgers are posted as
  before. Migration 033 adds `bills.ledger_bill_id`.
- **0.36.0:** **Vendor statements out of order.** Reconciling a vendor statement dated before the
  vendor's last reconciled one asks **Are you sure this is the right date?**, the same popup as
  Ledger's Reconcile page, and reconciles it anyway on OK (needs Ledger 0.38.1; an older Ledger
  says to update or to use its Reconcile page).
- **0.35.1:** **Line items and their taxes must add up to the bill's or receipt's total.** Under
  Line items the page shows "Items … + taxes … = …" against the total as you type, in red when it
  doesn't match. A bill booked by item (own categories, taxes booked apart) is only saved when it
  matches: before, whatever the items didn't cover went quietly to the bill's own account as
  "other charges". Add a tip or a delivery charge as an item of its own. A rounding difference
  from a store that rounds each line's tax (at most half a cent per item and tax) is allowed and
  goes on the biggest tax line, so the lines still add up to the total exactly.

- **0.35.0:** **Several taxes on a bill, a receipt or a line item.** The tax picker is now a list
  of check boxes: tick GST and PST (or GST and QST) together. Each tax is worked out on the item's
  amount and booked on its own line, as one tax was; for the whole bill, what the items don't cover
  is taken as including all of them. On an item, "Same as the bill" and "No tax" are still there,
  and the tax picker next to "Set on all items" gives every item the same taxes. The AI can propose
  several taxes per item too. Taxes chosen before stay as they were (migration 032 turns the one
  tax into a list of one). API: `tax_ids` (a list) on `PATCH /bills/:id` and on each item of
  `PUT /bills/:id/items` (with `no_tax: true` for none); `tax_id` is still read.

- **0.34.0:** **Linking a bill or receipt to a journal entry for a different amount opens a popup
  that shows the entry.** When the entry is for more, split it there: the line that carries the
  payment is divided into the bill's part and the rest, each with its account (a part can stay
  where it is). Ledger adds no lines to a posted entry, so the entry itself stays as posted and a
  second entry, linked to it and dated the same, moves the parts that go to another account;
  Unlink reverses that second entry. With linked payments (Ledger 0.33.0) the entry is linked for
  the bill's share only. An entry for less can be linked as a part payment of a bill approved into
  payables (the bill stays open for the rest), or as paid in full as before. Entries for exactly
  the amount link with one click as before. Migration 031.

- **0.33.0:** **No back buttons: Ledger's Back button steps through the page.** The tab that is
  open, and the statement, vendor statement or bill that is open, are part of the address
  (`#/bills`, `#/bill/31`, `#/statement/12`), so the Back button in Ledger's sidebar goes back
  through them like through Ledger's own pages, and a reload or a restored window opens the same
  view. **← All statements** is gone from statements and vendor statements. Going back from a
  vendor statement with unsaved changes still asks first. Needs Ledger 0.35.4.
- **0.32.0:** **Vendor statements are on the Statements tab; the separate Vendor statements tab
  is gone.** A supplier's statement of account is listed with the bank, card and loan statements,
  marked Vendor statement, with the vendor, the balance owed and where its reconciliation stands.
  **Reconcile** on its row (or on the opened statement) launches the reconciliation of the
  vendor's own account in Ledger, as Start reconcile session did; afterwards the button is
  Continue in Ledger or Open the reconciliation. Clicking the row opens the statement inside the
  Statements tab to check its vendor, currency, date, balances and lines, with This is a bill,
  This is a receipt, Delete and, while in progress, the lines the books don't have. New:
  **Upload a vendor's statement** on the Statements tab; **This is a vendor's statement…** on a
  statement staged for a bank or card account turns it into a vendor statement (choose the
  vendor) while nothing of it is posted, merged or linked, and says why when it can't; **Flip
  signs** on a vendor statement's lines. `GET /statements` now also returns `vendor_statements`
  and `reconcile` (its `data` is unchanged); new `POST /statements/:id/vendor-statement`. Links to
  a vendor statement (`?vendor_statement=`, `?bill=`) open it on the Statements tab. No migration;
  nothing stored changes. See [Vendor statements](#vendor-statements).

- **0.31.0:** **Vendor statements: a supplier's statement of account is reconciled, not turned
  into a bill.** The step that reads bills can now say a document is a vendor statement (a list of
  the supplier's invoices, your payments and credit notes, with the balance owed), and reads its
  vendor, currency, date, balances and lines. Such a document lands on the new **Vendor
  statements** tab; no bill is made and nothing is posted. You can also say it by hand: Send… →
  Vendor statement in the inbox, or **This is a vendor statement** on a bill or receipt that has
  posted nothing (and **This is a bill** / **This is a receipt** to change it back). After you
  check what was read, **Start reconcile session** opens Ledger's reconciliation of the vendor's
  own account with the statement and its lines and takes you there; the statement then shows Not
  started, In progress or Reconciled on a date, read from Ledger, and while in progress the
  statement lines the books don't have. Reconciling needs Ledger 0.34.0 or later; on an older
  Ledger a vendor statement is still recognised and kept. Bills, receipts, bank and card
  statements, Create bill on a statement and payment linking work as before. Migration 030. See
  [Vendor statements](#vendor-statements).

- **0.30.0:** **A payment is linked to the bill's entry, and shown, through Ledger; no line of a
  bill's entry is moved any more** (Ledger 0.33.0 and later). The entry that pays a bill or
  receipt (a statement row posted as its payment, in full or in part, or an entry it was linked
  to by hand) is linked to the bill's entry in Ledger with the amount that pays this bill, so
  Ledger's entry page shows the payments, what is paid and what is left, and Ledger keeps the
  tag **unpaid**, **partially_paid** or **paid** on the bill's entry. Auto sort tags a new
  bill's entry unpaid and no longer works out paid from payments; it sets paid itself only for
  Mark paid and bills paid by tag. The bill follows Ledger's tag (a payment reversed or taken
  off in Ledger makes it partially paid or unpaid here), and the Bills tab and the bill's page
  show **Partially paid** with the amounts Ledger shows. A row that pays another module's entry
  (a customer's deposit for a Sales invoice) is linked to it the same way. **Create bill on a
  statement:** linking the payment on the card's or loan's own statement no longer moves the
  stand-in line: the row is posted as its own entry (Dr card or loan / Cr accounts payable),
  linked to the bill's entry, a part of the amount is fine, and Unlink reverses that entry.
  Bills linked by 0.29.0 keep working and can still be unlinked (their line moves back); on
  Ledger 0.32 the line is still moved, and before 0.33.0 payments and the paid tag work as in
  0.29.0. The payments posted before are linked to their bills' entries once at startup;
  nothing is posted, reversed or moved by that. A bill paid in part by statement rows and for
  the rest by an entry linked by hand can now be unlinked from that entry. Migration 029. See
  "A bill from a statement" and "Payments and tags" under "Bills".

- **0.29.0:** **Create bill on a card or loan statement no longer uses a clearing account**
  (Ledger 0.32.0 and later). The bill is posted Dr accounts payable, as a stand-in, / Cr the card
  company's own vendor account. When the payment on the card's or loan's own statement is linked
  to the bill (**Link** under that row, or on the bill's page; only a row for the whole amount),
  the stand-in line moves to the card or loan account and the row is settled by the bill's entry
  instead of posting one of its own; **Unlink** moves it back, and Undo approval does so before
  reversing. The payment from the bank still books Dr the vendor's account / Cr bank. On an older
  Ledger, or for a bill without a vendor on Ledger's list, "Statement bills to clear" is used as
  before, and bills already posted to it stay as they are (nothing is rewritten). **Bank and
  credit card accounts come first in every account list** (the pickers on the page, `/accounts`,
  and the lists the AI is given). Migration 028. See "A bill from a statement" under "Bills".

- **0.28.0:** **Bills, receipts and their payments are kept in each vendor's own account**
  (Ledger 0.31.0 and later, where every vendor has an account under accounts payable and every
  customer one under accounts receivable). Approving a bill or receipt, Create bill on a
  statement, and the bank or card payment post the payable side to the vendor's account, so
  Ledger shows what each vendor is owed. The "vendor" tag is no longer set on those entries (the
  account says it), bills approved before the update keep working after Ledger moves their
  lines, a changed vendor moves the bill's entries, and a row that pays a customer's invoice or
  another module's bill is booked to the account that entry's line is really in. Customers' and
  vendors' own accounts are never offered as what a cost is for or as a bank account, to people
  or to the AI. An accounts payable account chosen under Settings that isn't the one tagged in
  Ledger keeps the bills itself, as before. On an older Ledger nothing changes. See "Bills".

- **0.27.0:** **Create bill on a statement makes an unpaid bill at once.** It is posted when
  created, Dr "Statement bills to clear" (Auto sort's own clearing account, made on first use)
  / Cr accounts payable, and goes to the Bills tab as an open bill; before, it waited for Approve
  and was booked to an account you chose. It needs an accounts payable account.

- **0.26.0:** **Bills and receipts are posted to accounts payable.** Receipts are posted there on
  approval like bills (before, a receipt only told its bank transaction which account to use),
  and with no account chosen under Settings → Auto sort → Bills the account tagged "Accounts
  payable" in Ledger (0.30.0 and later) is used. The AI no longer suggests payables or
  receivables as the account a bill is for.

- **0.25.0:** **Several transactions can pay one bill or receipt, and a smaller one pays part of
  it.** Linking a transaction no longer replaces the one already linked: each is a payment, and
  the bill or receipt shows what they pay together and what is still to pay. A transaction for
  less than that is a partial payment (0.24.0 refused it); one for more opens the split popup,
  filled in with what is still to pay. "Not this one" unlinks only that transaction. The bill or
  receipt is paid once its posted payments add up to its amount; one booked line by line
  (categories, taxes) has each payment book its share of every line.
- **0.24.0:** **A popup to split a transaction larger than the bill or receipt it pays.** Linking
  a bill or receipt to a larger transaction opens "Split the transaction": the first line is the
  bill or receipt, filled in with its amount, and you say where the rest goes, on one line or
  several (amount, account, what it was for); the lines must add up to the transaction. A
  transaction smaller than the bill or receipt can no longer be matched to it: only one of the
  same amount or more.
- **0.23.0:** **The AI fills in the tax on line items, and a tax for the whole bill or receipt.**
  When the AI reads a document's line items (at scan, or "Read items with the LLM") it also picks,
  from your taxes, the one the document charges on each item. That is a suggestion: the tax picker
  is filled in and a note says so, and nothing is booked with it until you press Save items. Next
  to a bill's or receipt's Account there is now a **Tax** for the whole of it: every line item has
  that tax unless you choose another (or "No tax") on the item, and what the items don't cover
  (all of it, without items) is taken as including the tax.
- **0.22.0:** **A tax on each line item.** Every line item of a bill or receipt has a tax picker
  (and "Tax for all…" sets every line at once). Taxes are a short list you set up under
  "Taxes…" in Line items: a name, a rate in percent, and the account the tax is booked to when
  you claim it back (GST, HST, VAT); a tax without an account (PST) is booked with the item's
  category. Each tax is worked out on its items' amounts together and booked as its own line;
  what the items and their taxes don't cover still goes to the bill's own category. Once a tax is
  on a line its rate and account are fixed: turn it off and add a new one when a rate changes.
  One tax per line; the rate is added to the item's amount (prices before tax).
- **0.21.0:** **Linked entries** (Ledger 0.28.0). Posting a statement line that pays an entry
  another module tagged as owed (an invoice, hours) links the payment's entry to that entry, and
  reversing a posted duplicate links it to the entry kept, so opening either in Ledger shows the
  other. A bill and its payment, and a transfer's two rows, already show together. Does nothing
  on an older Ledger.

- **0.17.0:** **The Import module is merged in.** The **Inbox** and **Scan** tabs, the Send to
  Ledger browser extension (0.6.0), the email check with what it learns, the network scanner, the
  phone camera and the Android app (0.22.0), **Extract data**, sending files on to other modules,
  Ledger's Documents and Ledger's CSV files are part of Auto sort; an inbox file becomes a
  statement, a bill or a receipt directly. Import's data is taken over when an admin presses
  **Take it over** on the Inbox tab. **The module keeps no files of its own** (Ledger 0.27.0):
  every file of any type is one of Ledger's Documents and tables keep its number; files older
  versions kept in module storage move there when Ledger starts. **Tags on files:** a bill's
  document is posted, paid or overdue as the bill is, a statement's document posted when all its
  lines are; tags a person or another module sets are followed. **A file is read once:** what the
  parsers read, and what the AI read once you approved it, is kept with the document for every
  module and used instead of reading again; **Create bill** and re-reading a bill go by it.
  Uploads of any size go in pieces. Settings have five tabs. Needs Ledger 0.27.0. Migrations 020
  (drops the columns that once held file bytes) and 021 (the inbox's tables).

- **0.16.0:** **Create bill** from a statement uses what is already known about it without the
  LLM: a PDF statement's balance (now read in the same call as its transactions), an OFX/QFX
  ledger balance on a card or loan account, what the sending module put in the file's meta, or an
  earlier reading; **Read again with the LLM** asks anyway. Scanned bills and receipts get their
  **line items** (item, quantity, unit, rate, amount); items ticked **Billable** are put on the
  bill's journal entry as Ledger's rate items (Ledger 0.25.0; on an older Ledger they're only kept
  here). Migration 019.

- **0.15.0:** Ledger's shared tags on journal entries (Ledger 0.23.0; on an older Ledger the module
  works as before, without tags). A bill's entry is tagged with its vendor, **paid** and
  **overdue**, kept true as the bill changes, and bills approved earlier get their tags once at
  startup. A bill whose entry is tagged paid in Ledger (by a person or another module) is paid here
  too, with nothing posted: *Paid (tagged in Ledger)*; taking the tag off reopens it. Statement
  rows are offered the entries other modules tagged as owed (billed, overdue, a vendor's) that
  they pay; posting such a row tags that entry paid. Migration 018.

- **0.14.0:** Needs Ledger 0.21.1. Root mode (delete or change any statement, row or bill through
  Ledger's root log, and a check before leaving it); hidden and clearing accounts left out of
  pickers and AI suggestions; changed entry dates and lines moved to Unreconciled shown on posted
  rows. Migration 017 (an id column on four tables, for root mode).

- **0.13.1:** Fixes, no new features and no migration.
  - A statement line was posted twice if something failed right after its entry was made (the
    line went back to "not posted" although the entry was in the journal). It now stays posted.
  - On a bill or receipt, **Save changes** (unless the vendor or customer changed), **Mark paid**,
    **Ignore** and **Reopen** saved but then showed "no such endpoint" and left the page stale;
    **Approve** stopped after saving an edit. They work now.
  - CSV statements: dates with the month written out as *June* or *July* ("5 June 2026") and
    amounts without a leading zero (".50") or with a typographic minus sign were skipped. They are
    read now.
  - The dashboard's "matches from Auto sort to review" to-do no longer counts matches whose
    statement line was posted, skipped or discarded.
  - Refused with a clear message: booking a line against its statement's own account, merging a
    line into a reversed journal entry, and matching a payment to a bill that is paid or ignored.

- **0.13.0:** Needs Ledger 0.19.8. The accounts payable account under Settings → Auto sort → Bills
  is chosen from a list of liability accounts instead of typed as a code.

- **0.12.0:** Needs Ledger 0.19.6. Settings → Auto sort has two tabs, Sorting (review threshold,
  batch size) and Bills (accounts payable account); the Status tab links to each. Settings keep
  their values.

- **0.11.0:** Needs Ledger 0.19.5. Follows renumbered accounts everywhere it keeps a code, shows
  when a person changed a posted entry's amounts in Ledger, and shows statements that have been
  reconciled. No migration.

- **0.10.0:** Needs Ledger 0.19.1. PDFs and scans of bills, receipts and statements are filed in
  Ledger's shared **Documents** instead of the module's own storage; older ones move when you press
  the button on the Status tab. Works with any LLM provider Ledger connects (no provider is named
  or assumed). Migration 016.

- **0.9.0:** Needs Ledger 0.16.0. Bills' vendors and customers are linked to Ledger's shared list
  of customers and vendors (entities), and entries for a bill record its vendor; AI-read vendors are
  added only when a person approves. Account pickers show sub-accounts under their parent, and
  bank and card pickers put accounts tagged chequing, savings or credit card first. A bill whose
  stored file is gone after a restore shows no document. Migration 015.

- **0.8.0:** Needs Ledger 0.13.2. Bill documents and statement files are kept in Ledger's storage
  for modules (carried by every backup) instead of the database; older ones move there after the
  update. **Import from CSV** for bills and receipts under Settings → Modules → Auto sort.
  Migration 014.

- **0.7.2:** `bill_documents` and `statement_files` keep each file's name, size and date in readable
  columns (Ledger 0.13.1 shows only the size of the file itself in backup CSVs). Migration 013.

- **0.7.1:** Readable backup CSVs (Ledger 0.13.0 saves each module table as a CSV): bill documents
  and statement files moved to their own tables (`bill_documents`, `statement_files`), and the old
  email log table (unused since 0.6.0) is removed. Migration 012. Nothing changes on the page.

- **0.7.0:** Needs Ledger 0.11.3. The Import tab is gone: uploads are on the Statements, Bills and
  Receipts tabs, Sort now on Statements, and files from other modules on Status. **Create bill** from
  a statement's amount owed (read by the LLM, edited by you). **Recheck** duplicates over the last
  week, month, year or all time, posted copies included (reverse one with a click). Overdue bills'
  to-dos say **Overdue** at the danger level. Bills and receipts can be **billable** to a
  **customer** (Sales module customers offered). **Split** receipts into lines with accounts, the
  LLM reading the line items; posting books each line. Account lists use Ledger's **New account**
  dialog. Migration 011.

- **0.6.0:** **Auto sort** button on statements, bills and receipts: Ledger's LLM API looks for the
  same transaction among unposted lines and posted journal entries; you approve or reject each
  match. Lines, bills and receipts already in the journal are found without AI and linked with one
  click. The **email checker is removed** (Gmail, IMAP, the email log, and their settings). Migration
  010.

- **0.5.0:** Needs Ledger 0.11.2. Photos and scans of bills and receipts are read through Ledger's
  LLM connection for images (uploads, email attachments, files from other modules). Journal entries
  link back to their statement line, bill or receipt. Ledger's Settings → AI is now Settings → LLM
  API; messages and the Status tab follow.

- **0.4.0:** Follows Ledger's new rule that AI output needs a person's approval: a file another
  module sent that the AI read is marked done only after you approve it (new **Approve** /
  **Reject** on the Import tab, or approving the bill / posting the statement it became), and the
  account the AI guesses for a PDF statement is only preselected. Migration 009.

- **0.3.0:** For Ledger 0.11.1, where module settings are per organization: each organization
  chooses its own email source under Settings → Auto sort, and the new default reads Gmail in the
  main books only. Replaces 0.2.6's "Organization for email" setting (on Ledger 0.11.0, settings
  are still shared, so email goes into the main books).

- **0.2.6:** Needs Ledger 0.11.0. **Duplicates** tab: merge transactions uploaded twice or already in
  the journal. When no account fits, the AI **suggests a new account** you can edit and create (also
  for a statement whose bank or card account isn't in the chart). Accepts statements, transaction
  lists, bills and receipts from **other modules** (`ctx.files`). Works with **organizations**:
  background work runs in every organization's books, and email goes into the one chosen under
  "Organization for email". Migrations 007 and 008.

- **0.2.5:** Email checks no longer import mail you sent (Gmail's Sent folder, drafts, IMAP mail from
  your own address); bills you forward to yourself still come in. New **Import** tab with Check
  email now, Sort now, uploads and a log of what each email became. Bills and Receipts are now
  separate tabs. Migration 006.

- **0.2.0:** **Statements in email** option: bank and card statements found by the email check (CSV, OFX,
  QFX, QBO attachments, or PDFs read by the AI) are staged for review and posted only with your
  approval; their account is remembered per sender and account number. Migration 005.

- **0.1.3:** **Sort now** button on the Bills tab; the page no longer repeats the module's name as a
  heading (Ledger shows it); messages name the module's Settings tab by its current name.
- **0.1.2:** renamed to "Auto sort".

- **0.1.0:** uses Ledger 0.10.0's shared AI (`ctx.llm`) and Gmail (`ctx.gmail`) instead of the
  module's own provider settings and Apps Script bridge. Options moved to Settings → Auto sort, and
  old settings are copied over once. Adds a Status tab, Ledger search results, and a drawn robot
  icon.
- **0.0.2:** Gmail through an Apps Script bridge.
- **0.0.1:** statement categorisation, bills from email, transfer matching, Ledger dashboard items.
