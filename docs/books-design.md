# Books — design

Status: **approved** (Phase 0), being built on the `FEAT-08-books` branch. The admin's answers are in §11, and the decisions taken during the build without the admin are in §12. Where those two sections differ from the earlier text, they win.

No real company data appears here. Where the admin's files are described, only their **shape** is described (sheet kinds, column headings, how rows are laid out). Names, amounts, account numbers and dates of real entries stay in the admin's files, outside the repo.

## 0. Goal and scope

Books is a proper double-entry accounting module that will **replace** Site Accounts as the company's record of money.

- **Source of truth for 2026** is the admin's reconciled workbook plus the demo export (both kept outside the repo, see §8). Site Accounts' own data is considered wrong and is **not migrated**.
- **Site Accounts is archived, not removed.** For an organization with `books_enabled = false` (the default) nothing changes. When an organization's `books_enabled` is switched on, its Site Accounts pages are hidden from the menu and its Site Accounts API becomes read-only. No Site Accounts table, route or file is deleted in this branch.
- Per organization, Admin only, following the codebase's existing module conventions.
- **Cash basis, double entry.** Every entry is a real money movement and always balances (debits = credits). Invoices and imported open invoices are memo records: they never post. A fee becomes income when the money arrives. This matches how the admin's workbook counts, so imported totals can equal the workbook's totals exactly. Moving to accruals later is possible but out of scope (OQ-11).

## 1. What already exists, and history to be aware of

1. **A full double-entry accounting module was built and then removed** (commits `0442360` → `18b7b0c`; migration `20261022000000_decommission_accounting.sql` dropped its 11 tables). The removal commit gives no reason (OQ-1). Two of its ideas are reused here: corrections are made by reversing an entry, never by editing it; and opening balances post against an Opening Balance Equity account, never into a balance column.
2. **A lighter single-entry attempt was built next and abandoned.** Its tables `money_locations`, `money_movements` and `categories` are still in production, unused: no code reads or writes them, except a safety check before a project is deleted. It also added `projects.nextudio_share_percent` (0–100, default 0), which nothing uses either. Books reuses that column as the project fee rate (§3.2) and leaves the three tables alone (OQ-3).
3. **Site Accounts** (`account_books`, `account_book_entries`, `site_money_entries`, `site_expenses`, `supplier_payments`, `suppliers`, …) is single entry and has no period lock. Its `suppliers` table is reused as-is. So is its receipt reader, `readReceipt()` in `site-accounts/reader.ts`: a pure function that never writes to the database.

## 2. Module layout and switch

- Backend: `server/src/modules/books/` with the standard `*.routes.ts` / `*.service.ts` / `*.repository.ts` / `*.schemas.ts` split. Routes use `allow(Role.Admin)` and Zod `validate()`, and take the organization only from `organizationIdOf(req)`. Every query goes through Prisma (`server/src/db/prisma.ts`, on the same `pg` pool). Repositories turn `BigInt`/`Decimal` back into strings so API responses keep the shape used elsewhere.
- Frontend: `client/src/features/books/` (`api.ts`, `types.ts`, `components/`, `pages/`), matching `features/site-accounts/`.
- Switch: `organizations.books_enabled boolean not null default false`, added to the session in `auth.service.ts` next to `siteAccountsEnabled`. A `requireBooks` middleware guards every Books route.
- Archiving Site Accounts: one small shared check, `if (req.user?.booksEnabled && method is not GET) → 403 "Site Accounts is archived; use Books"`. It sits in the existing Site Accounts gate middleware and changes nothing else about Site Accounts behaviour. The client hides the Site Accounts menu entry when `booksEnabled` and offers a read-only "Site Accounts (archived)" link instead.

## 3. Data model

### 3.1 Conventions for every new table

`organization_id bigint not null default default_organization_id()`; a composite unique `(organization_id, id)`; composite foreign keys named `…_same_org` whenever a table points to another organization-owned table (the pattern already used across `schema.prisma`). Money columns are `numeric(14,2)`, and kinds are text with a `check` constraint (no Postgres enums, as in the rest of the schema). Rows are cancelled or reversed, never deleted. RLS is enabled, as on every table. Migrations are hand-written `.sql` files from `20261225000000` on, mirrored into `deploy/godaddy/`, with `schema.prisma` updated by hand.

### 3.2 Changes to existing tables (additive only)

| Table | Change |
|---|---|
| `organizations` | `books_enabled boolean default false`; `books_locked_through date null`: every date on or before it is locked. The admin's export says the 2026 data is fixed up to a day in mid-December, so the lock is not month-aligned. |
| `projects` | **Fee rate:** reuse the existing, unused `nextudio_share_percent numeric(5,2) default 0, check 0–100` as the project's contracting fee rate. 0 means "no fee rate set" (OQ-4). Project type (design / contracting / project management) already exists as `service_types` + `project_service_types`, so it is reused and no new column is needed. |

### 3.3 New tables

| Table | Purpose and key columns |
|---|---|
| `books_accounts` | The chart of accounts. `code` (Lebanese chart code, text, unique per organization), `name`, `kind`: `money` (safe, Whish, bank, card, site cash box), `project` (client money held for one project), `income`, `expense`, `pass_through` (money received for a third party and paid on), `partners`, `equity`, `clearing` (used only by the import). Also `money_type` (`cash`/`wallet`/`bank`/`card`, for `kind='money'`); `project_id` (set for `project` accounts and for a project's own site cash box); `external_number` (the bank or card number printed on statements, used to recognise an uploaded statement); `currency` default `USD`; `is_active`. |
| `books_categories` | The money-in and money-out choices in the demo list. `name`, `direction` (`in`/`out`/`transfer`), `account_id` (the account it posts to), `report_group` (P&L heading: fees, office costs, sub-consultants, client costs, partners, …; the workbook groups expenses two levels deep), `counts_as_new_money` (false for transfers and fee-from-site), `needs_project` (bool). Seeded with invented demo codes in tests; the real codes come from the admin (OQ-5). |
| `books_entries` | One money event. `entry_date`, `kind` (`money_in`, `money_out`, `transfer`, `fee_from_site`, `opening`), `category_id`, `project_id`, counterparty references (`client_id` / `supplier_id` / `employee_id`, or free-text `counterparty_name`), `description`, `invoice_id` (an app invoice it pays), `open_item_id` (an imported open invoice it pays), `parent_entry_id` + `fee_percent` (a fee-from-site entry calculated from a client site payment at the project's rate, snapshotted), `external_ref` (the source's voucher or journal number), `source_type` + `source_id` (set when the entry was posted from an existing `payments` row), `reversal_of_id`, `import_batch_id` + `import_source` (sheet and row, for traceability), `created_by`, `created_at`. Unique `(organization_id, source_type, source_id)` where `source_type` is set (prevents double posting). Unique `(organization_id, import_batch_id, import_source)` (prevents double import). |
| `books_entry_lines` | `entry_id`, `account_id`, `debit`, `credit` (exactly one of the two above zero, by check constraint), `project_id` (tags income and cost lines, for per-project reports). The posting service is the only code that writes lines, and it refuses an entry whose debits ≠ credits. |
| `books_vouchers` | Payment and receipt vouchers, following the demo export's voucher sheet: `voucher_type` (`payment`/`receipt`), `voucher_number` (unique per organization and type, numbered with the existing `lockForNumberingTx` + `retryOnUniqueViolation` helpers), `entry_id` (**unique**, one voucher per entry, the same pattern as `receipts.payment_id`), `party_name`, `party_phone`, `service`, `photo` (optional; read by `readReceipt()`), `cancelled_at/by/reason`. The amount, date, account and project are read from the entry, never stored twice. |
| `books_voucher_items` | `voucher_id`, `position`, `description`, `amount`. The items must add up to the entry amount. |
| `books_voucher_signatures` | `voucher_id`, `party` (`other_party` / `company`), `signer_name`, `image` (PNG from the signature pad), `signed_at`. |
| `books_open_items` | Open invoices carried in from before Books (the export lists them by external invoice number with only the amount still to collect). `client_id`, `project_id`, `external_ref`, `amount_open`, `as_of`. Memo only, never posted. Collecting one is a normal money-in with `open_item_id` set. |
| `books_statements` | One uploaded bank or Whish statement: `account_id`, `file_name`, `period_from/to`, `uploaded_by/at`. |
| `books_statement_mappings` | The column mapping remembered per account (`account_id` unique, `mapping jsonb`), so next month's upload needs no re-mapping. |
| `books_statement_lines` | `statement_id`, `line_date`, `amount` (signed), `description`, `matched_line_id` (one `books_entry_lines` row on the same money account), `status` (`unmatched`/`matched`/`added`/`ignored`). |
| `books_month_locks` | `month` (first day of the month), `locked_at`, `locked_by`. Used together with `organizations.books_locked_through`. |
| `books_import_batches` | One import run: `label`, `kind` (`workbook`/`demo_export`), `checked_totals jsonb`, `applied_at`, `applied_by`. No file paths or file names are stored. |

### 3.4 How project money is modelled

The workbook holds client site money in three different ways: in a project's own cash box; in a company bank account but owed to one project; and in a project account fed from a company account. The admin's own posting for a fee taken from site money is "Dr client advances (4192) / Cr fee revenue (7061)". From that, the proposal is:

- The **project account** the demo shows is a `kind='project'` account per project (a client-advances sub-account): *client money held for this project*. Its balance, shown as a positive number, is the money left for the site. It goes negative when the company has advanced money for the site.
- **Where the cash physically sits** is a separate `money` account: a company account (safe, Whish, bank, card), or the project's own site cash box (`money` + `project_id`).
- Postings:

| Event | Debit | Credit |
|---|---|---|
| Client site money received | money account (site box or company bank) | project account |
| Site cost paid from site money | project account | money account it was paid from |
| Fee taken from site money | project account | contracting fee income (tagged with the project) |
| … and, if the cash also moved to the company | company money account | site cash box |
| Transfer between money accounts | destination | source |
| Fee / expense paid back / partner money in | money account | income / client-costs / partners account |
| Office expense, salary, sub-consultant, … | expense account (by category) | money account |
| Money for a third party (received, then paid on) | money account / pass-through account | pass-through account / money account |

Site costs therefore never touch the company P&L. They reduce client money held, which fits the demo's P&L headings (fees, office costs, sub-consultants, client costs, partners). The admin should confirm this with the accountant (OQ-6).

## 4. Posting from invoices, payments and receipts without duplicates

- **Project fee money already entered through Payments** (`payments.project_id` is required, `invoice_id` optional) stays in Payments exactly as today. For organizations with Books switched on, the payments service calls one Books function after each create, correct or cancel. On create it posts a `books_entries` row with `source_type='payment'` and `source_id` set to the payment id. The unique index makes a second post impossible. A correction reverses the old entry and posts a new one. A cancellation posts only the reversal. A receipt never posts by itself: it is the paper for its payment (1:1), exactly as today.
- **Everything without a project, and every transfer** (office costs, salaries, partners, bank charges, transfers, fee-from-site, site costs, …) is entered in Books directly. There is no `payments` row and nothing to deduplicate.
- **Money in entered from the Books screen for a project fee** creates the `payments` row through the existing payments service, then posts once through the same hook. There is never a second entry form writing fees past Payments, so the two can't drift apart.
- **Invoices** never post. "Invoices to collect" lists app invoices (`total` minus non-cancelled linked payments) together with `books_open_items` (amount open minus Books entries that reference them).

## 5. Demo feature → existing code / new code

| # | Feature | Reused | New |
|---|---|---|---|
| 1 | Money accounts with codes, project accounts | `projects` | `books_accounts` |
| 2 | Money in, linked to a project, optionally paying an invoice | `payments`, `invoices`, `projects`, `clients` | posting hook, `books_entries` |
| 3 | Money out by category → account code | `suppliers`, `employees` | `books_categories` |
| 4 | Transfers; fee from site money | project fee rate (`nextudio_share_percent`) to suggest the fee | `kind='transfer'/'fee_from_site'` |
| 5 | Balanced double entry shown on every entry | — | `books_entry_lines`, posting service |
| 6 | Vouchers: numbered, items, two signatures, PDF, WhatsApp, photo | PDF via `documents.pdf.ts` (Playwright); `wa.me` link as in `day-off-requests`; `readReceipt()` with Books' own known names; numbering helpers | `books_vouchers*`, signature pad (new client library) |
| 7 | Statement upload, mapping, matching | — | `books_statement*`, an xlsx/csv library (none in the repo today) |
| 8 | Invoices to collect | `invoices`, `payments` | `books_open_items` for carried-in invoices |
| 9 | Suppliers with totals paid; employees with salary, "Pay salary" | `suppliers`, `employees.monthly_salary`; category suggestion from history as in `capture.service.ts` | totals query; "Pay salary" pre-fills a salary money-out |
| 10 | Account statement, P&L, trial balance, per project | rounding of each line before summing, as in `project-financials` | report queries on `books_entry_lines` |
| 11 | Month close; locked start date | — | `books_month_locks`, `books_locked_through` |

**Locks.** An entry may not be created, reversed or cancelled, and a voucher may not change, if the entry's date (or, for a reversal, the original's date) is on or before `books_locked_through` or falls in a locked month. Every write runs this check in the service, inside the same transaction. A month can be locked only when every statement uploaded for that month has no unmatched lines left, or the admin confirms the leftovers. Unlocking a month is Admin only and recorded. `books_locked_through` can only move forward.

**Statement matching.** A statement line matches a line on the same money account with the same amount (to the cent, same sign) and a date within 3 days. Each book line is matched at most once. When several lines could match, the nearest date wins, then the lowest id. The tool lists "on the statement, not in the books" (with one click to add it: a pre-filled entry) and "in the books, not on the statement" for that account and period.

## 6. API and pages

All routes are `allow(Role.Admin)` + `requireBooks`.

```
GET/POST  /api/books/accounts            PUT /api/books/accounts/:id
GET/POST  /api/books/categories          PUT /api/books/categories/:id
GET/POST  /api/books/entries             (money in / out / transfer / fee from site; returns its lines)
GET       /api/books/entries/:id         POST /api/books/entries/:id/reverse
GET       /api/books/entries/fee-suggestion?project_id=&amount=
GET/POST  /api/books/vouchers            (entry + voucher + items in one transaction)
GET       /api/books/vouchers/:id        GET /api/books/vouchers/:id/pdf
POST      /api/books/vouchers/:id/signatures
POST      /api/books/vouchers/:id/cancel
POST      /api/books/reader              (photo → suggested fields, saves nothing)
POST      /api/books/statements          (upload + mapping)   GET /api/books/statements/:id
POST      /api/books/statements/:id/lines/:lineId/add | /ignore
GET       /api/books/to-collect          GET /api/books/suppliers   GET /api/books/employees
POST      /api/books/employees/:id/pay-salary
GET       /api/books/reports/account/:id?from=&to=     (running balance)
GET       /api/books/reports/profit-and-loss?from=&to=
GET       /api/books/reports/trial-balance?at=
GET       /api/books/reports/projects?from=&to=        GET /api/books/reports/projects/:id
GET       /api/books/locks               POST /api/books/locks/:month   DELETE /api/books/locks/:month
```

Pages (one "Books" entry, since section 19 a full-screen space of its own; tabs as in the demo): Overview · Money in · Money out · Transfers · Vouchers · Statements · To collect · Suppliers · Employees · Reports (account statement, P&L, trial balance, projects) · Accounts & categories · Month close.

## 7. New dependencies

- **Signature pad** on the client (for example `signature_pad`): nothing in the repo captures a signature today.
- **Spreadsheet reader/writer** on the server (for example `exceljs`, which reads xlsx, writes xlsx and reads csv). It serves statement upload, the import script, and the test fixture generator. Nothing in the repo parses spreadsheets today.

Both need the admin's approval (OQ-10).

## 8. Import from the admin's files (Phase 7)

### 8.1 What the files look like (shape only)

**Reconciled 2026 workbook (22 sheets).** Sheet kinds, by heading row:

| Kind | Sheets | Layout |
|---|---|---|
| A. Account statement, 9 columns | each company money account (safe, Whish, banks, card) and one project account | title row; header `Date, Description, Who, Project, Category, In, Out, Balance, Note`; first data row is an undated "Opening balance, Jan 1" row with only `Balance`; overhead lines carry an "office" project label |
| B. Project account from the accounting backup, 11 columns | most project accounts | title holds the account code and name; header `Date, JV no., Description, Paid to / received from, Counter account, Cost account no., Cost account, Type, In, Out, Balance`; `JV no.` is a number or a text reference; counter and cost columns carry 8-digit chart codes |
| C. Simple project account, 6 columns | one project account | header `Date, Description, Type, Money in, Money out, Balance`; the opening row is dated |
| D. Totals for checking | Summary, Projects overview, Expenses, Client costs by project, Money in by project, Partners money in, Site accounts summary | report-style sheets: labelled rows and sections, some formulas, two-level expense groups |
| E. Line lists that repeat lines already on A/B/C | Safe money in, Whish money in, Fees from site money, Expenses detail | one row per line, with type, a "counts as new money" flag, a posting text such as "Dr x / Cr y", and statement-match notes |

Other observations: all amounts are in USD. Some amounts carry float noise and must be rounded to cents. A few dates are text ("no date") instead of real dates. Several categories are named after one supplier or project, so categories need mapping rather than matching by name. **One event can appear on two sheets** (a transfer, a fee moved from a site box to the safe, client money that arrived in the bank for a project): those are the two sides of one entry.

**Demo export (11 sheets).** `Entries`, `Receipts`, `Invoices`, `Suppliers`, `Employees` and `Projects` follow the demo's own field lists. Today only `Projects` has rows: a project with client, fee, fee rate %, phone, site flag and type. `Month locks` states the lock date in words. `Fee rates` lists projects with a contracting fee % (some blank). `Fixed 2026 suppliers` gives supplier, what for, paid in 2026. `Fixed 2026 employees` gives employee, paid in 2026, number of payments, last paid; there is no salary column. `Fixed open invoices` gives client/project label, external invoice number, still to collect.

### 8.2 Script

`server/src/scripts/import-books.ts`, in the same shape as the existing `import-book-history.ts`:

```
node dist/scripts/import-books.js --org <id> --workbook <path> --export <path> --map <path> --locked-through <date> [--apply]
node dist/scripts/check-books.js  --org <id> --workbook <path> --export <path> --map <path>
```

- The paths are given at run time. The files are never copied into the repo, and no path or file name is stored in the database.
- **Dry run by default.** `--apply` writes everything in **one transaction**, and only if every check in §8.3 passes. Otherwise nothing is written. Running it twice is refused, because of the batch label and the unique `(import_batch_id, import_source)`.
- **Mapping file** (JSON, kept with the admin's files, never in the repo): which sheet is which account (code, name, kind); category label → Books category; project label → project id; "who" label → client, supplier or employee id; open-invoice label → client and project; dates for undated rows. The dry run prints every label that isn't mapped yet, with likely matches suggested by the existing `names.ts` helpers. `--apply` refuses while anything is unmapped.
- Steps:
  1. Read cached cell values. Any formula without a value stops the import.
  2. Recognise every sheet by its heading row (kinds A–E). An unknown sheet stops the import.
  3. For each A/B/C sheet, post the opening balance as an `opening` entry dated the day before the first line, against Opening Balance Equity, then one entry per line.
  4. A line whose category is a transfer kind (or that appears on two sheets) posts its side against the `clearing` account. Sides are then paired: same amount, dates within 3 days, the expected pair of accounts. Each pair becomes one two-sided entry and the clearing lines are removed. Every unpaired side is listed, and `--apply` refuses while clearing isn't zero.
  5. Demo export: set project fee rates (`nextudio_share_percent`); create the projects added since the lock date through the existing projects service, if they don't exist yet; create `books_open_items`; import `Entries`/`Receipts` dated after the lock date as normal, unlocked entries (none today). Suppliers missing from `suppliers` are created. Employees are **not** created by the script (an employee can carry a login); they are listed for the admin to add.
  6. Set `organizations.books_locked_through`.
- The script only uses the Prisma client it is given. It never runs migrations or `prisma db pull`, and never reads `server/.env` itself. Running it against the live database is the admin's decision and is never done from this branch.

### 8.3 Checks (the import must equal the workbook)

`check-books` runs every check below during the dry run and before `--apply`. It can also run on its own afterwards (read-only).

- For every account sheet, the running balance is recomputed row by row and must equal the `Balance` column (to the cent). The closing balance at the lock date in Books must equal the sheet's last balance.
- The trial balance at the lock date sums to zero. The clearing account is zero. Opening Balance Equity equals the sum of the openings.
- Summary: money-in items, expense groups and the result equal the Books P&L for 2026.
- Expenses: every category and group total equals Books.
- Projects overview / Money in by project: per project, design / contracting / PM fees, expenses paid back, client site money received, and money left in the project account.
- Client costs by project: costs paid for the client, paid back, still to be paid back.
- Site accounts summary: per project, opening, client paid in, fees, site costs, left.
- Line lists (kind E): every row matches exactly one imported line (same date ±3 days, amount, account). Counts and totals are equal. "Counts as new money = No" rows are exactly the transfer / fee-from-site lines.
- Fixed suppliers / employees: total paid in 2026 per supplier and per employee (and the number of payments and last date for employees) equals Books.
- Fixed open invoices: one open item per row, and the total still to collect is equal.
- Output: a table of check, workbook value, Books value and difference. Any difference over half a cent fails the check.

### 8.5 As built: the scripts and the mapping file

The script described here is the first one, which read the admin's workbook. The script as it is now reads the demo's export, or the demo itself: see sections 15, 18 and 27.

```
node dist/scripts/import-books.js --org <company> --workbook <file.xlsx> --map <mapping.json>
     --locked-through <YYYY-MM-DD> [--export <demo-export.xlsx>] [--demo-rows-entered-by-hand] [--apply]
node dist/scripts/check-books.js  (same arguments, reads only)
```

Without `--apply` everything is posted and checked inside a transaction that is rolled back. With it, the load is kept only if every check passes; then the books are locked through the lock date and Site Accounts is archived. The scripts use whatever database the server is configured for, so running them against the live database is the admin's decision alone; they were only ever run on the in-memory test database.

The mapping file is JSON, kept beside the workbook, never in the repository. It is the only place a real name or code appears:

| Key | What it says |
|---|---|
| `label`, `opening_date` | The import's name (a second load with the same name is refused) and the date opening balances are posted on. |
| `equity_account`, `accounts` | Code, name, kind (and money type or profit-and-loss heading) of every account the rules post to. Existing codes are reused, missing ones are created. |
| `categories` | Optional categories to create, so imported lines show a type. |
| `sheets` | Each sheet by name: `{ account }` for a company account, `{ project_id, account, cash_account }` for a project account, `{ check: true }` for a totals sheet, `{ ignore: true }`. A sheet not listed stops the import. |
| `rules` | Each Category or Type label (optionally `"Sheet|label"`): `{ post: code }`, `{ site: true }`, `{ pair: group, fee?: income code, else?: "site" }`, `{ opening: true }`. A label not listed stops the import. |
| `projects`, `who`, `dates` | Project labels → project ids (or null for the office); names → supplier, employee or client; a date for a line the sheet left undated. |
| `export` | For the demo export: fee-rate projects, suppliers (an id, `"create"` or `"skip"`), employees (an id or `"skip"`), open invoices (client and project). |
| `checks` | The workbook's own totals to compare with: labelled amounts on a totals sheet, a per-project table, and line lists. |

When the admin's newest workbook differs (a renamed sheet, a split project, a line moved to another category), only this file changes. The dry run prints every sheet, label, project and name it can't place.

### 8.4 Testing it without the real files

A committed generator (`server/tools/test-harness/make-books-fixture.cjs`) writes an **invented** export (since the final rules: the export only, see 14.2) of exactly the same shape (every sheet kind A–E, the undated row, float noise, a two-sheet transfer, a text reference, a blank fee rate) into a temp folder, with a matching mapping file. Everything in them is made up. `run-books-import-test.cjs` then runs the import and check scripts against PGlite: a clean apply, a re-run refused, a changed amount making the check fail with nothing written, an unmapped label refusing `--apply`, and an unpaired transfer refusing `--apply`.

## 9. Test plan (Phase 8)

Written in the existing `server/tools/test-harness/run-*-test.cjs` style: real HTTP against `dist/app.js` on PGlite.

- **Balance:** every way of creating an entry (money in, out, transfer, fee from site, voucher, pay salary, statement add, payment hook, reversal) produces lines whose debits equal credits. The posting service rejects an unbalanced set.
- **Locks:** create, reverse, cancel and voucher edits on or before `books_locked_through`, or in a locked month, return 409. The lock date can't move backward. Unlocking is Admin only.
- **Organization isolation:** organization B can't read, post to, match or lock organization A's accounts, entries, vouchers or statements, and can't point an entry at A's project, invoice or supplier (blocked by the composite foreign keys and by the service).
- **Roles and switch:** Employee gets 403 on every `/api/books` route. An organization with `books_enabled = false` gets 403. With Books on, Site Accounts GET works and writes return 403. With Books off, Site Accounts is unchanged (the existing Site Accounts tests still pass).
- **No duplicate posting:** a payment posts once; correcting it gives one reversal plus one new entry; cancelling it (or its receipt) gives one reversal; replaying the hook does nothing.
- **Matching:** same amount within 3 days matches; 4 days or one cent off doesn't. A book line is matched at most once. The two "missing" lists are exact complements of the matched set.
- **Reports:** the trial balance is zero; each account's running balance equals the sum of its lines; the P&L puts site costs outside company results; per-project earnings equal fees tagged with the project.
- **Import:** see §8.4.
- Client and server build. All existing harness tests pass.

## 10. Phases after approval

1. Migrations + `schema.prisma` by hand. 2. Accounts, categories, entries, posting service, transfers, locks, payments hook. 3. Vouchers, signatures, PDF, WhatsApp, reader. 4. Statements and matching. 5. Reports. 6. Frontend pages. 7. Import + check scripts with the invented fixture. 8. Tests, builds, all existing tests. Each phase is committed and pushed to `FEAT-08-books` with a short report.

## 11. The admin's answers

1. The earlier accounting tables were abandoned in favour of Site Accounts. There was no other reason.
2. Yes: new `books_*` tables, reversal instead of edit, openings against Opening Balance Equity.
3. The old `money_locations` / `money_movements` / `categories` tables stay untouched.
4. The fee rate reuses `projects.nextudio_share_percent` (0 = no rate). Books only **suggests** the fee (rate × client site payment). The admin confirms it, and it is never posted automatically. **Replaced by §13.1: the fee is charged automatically on every site cost.**
5. The chart of accounts is editable data (a settings page for admins), not code. Tests seed only neutral example codes. The real codes are typed in by the admin or come from the import mapping file.
6. A project account is client money held. Site costs are outside the company's profit and loss.
7. The other party always signs fresh on the pad. The company may use a stored signer from Signatures & Stamps.
8. Open invoices carried in are memo records (`books_open_items`), never made-up invoices.
9. Site Accounts becomes read-only only after the import has been applied **and checked** for that company.
10. Yes to a signature pad and a spreadsheet library, if well maintained and small.
11. Cash basis.
12. The workbook is enough; the old accounting backup is ignored.
13. Missing employees are added by hand before the import.

## 12. Decisions made without the admin

Each was taken as the safest option that can be changed later.

1. **Payments entered outside Books are not posted automatically.** A payment saved on the Payments or Receipts page carries no money account and no category, so Books would have to guess. Instead, such payments are listed under Money in → "Payments not yet in the books", and one click posts each with the account and category the admin picks. A payment already posted that is later corrected or cancelled is reversed automatically, in the same transaction. If its date is locked, the correction or cancellation is refused with a message, because a locked month can't change. A payment entered from Books itself (a fee category that records a payment) is saved through the existing payments service and posted at once.
2. **The archive switch is `organizations.site_accounts_archived_at`.** The import's `--apply` sets it, only after every check passed and was run again on the loaded data in the same transaction. Site Accounts is read-only only while `books_enabled` is on **and** this is set. Clearing the column (by hand, in the database) undoes the archive.
3. **A reversal has the same date as the entry it cancels**, so the reports for that period become right again. It is therefore refused when that date is locked.
4. **One Opening Balance Equity account and one import clearing account per company** (`kind='equity'`, `kind='clearing'`).
5. **The database enforces the important rules itself**, not only the program. Every entry balances (checked at commit); posted entries, lines, voucher items and signatures can't be edited or deleted; nothing can be posted into a locked date. Only the import may load locked history, by setting `books.import_in_progress` for its own transaction.
6. **`employees`, `invoices` and `payments` get a `(organization_id, id)` unique key**, so Books' same-company foreign keys can point to them. `id` was already unique, so no data changes.
7. **Libraries:** `read-excel-file` (server) and `signature_pad` (client). Its sibling `write-excel-file` is a development-only dependency, used only to build the invented test workbook. CSV statements are read by a small parser in Books, rather than adding a third library.
8. **The migration can't be mirrored into `deploy/godaddy/` from the branch**: that folder is gitignored and isn't in the worktree. Copy `supabase/migrations/20261226000000_books.sql` there by hand before deploying.

9. **A project account is created the first time the project is used**, with the code `PRJ-<project id>`. The admin can change the code in Accounts & categories. The import uses the codes of its mapping file instead.
10. **`books_enabled` is switched on per company by hand in the database** (`update organizations set books_enabled = true where id = …`). There is no screen for it, so a company can't switch it on by accident.
11. **Reversing a Books entry never cancels the payment it recorded.** The payment goes back to "Payments not in the books yet". If the money itself was wrong, the payment is cancelled on the Payments page.
12. **Transfers are only between two money accounts, or between two project accounts.** Money moving between the company and a project is client site money, a site cost, or a fee taken from site money, never a plain transfer.
13. **The receipt reader in Books uses the same company consent switch as Site Accounts** (`site_accounts_reader_enabled`). A voucher's photo is saved once, in its own table, and never replaced.
14. **Statements travel as base64 inside JSON, up to 3 MB.** Two statements of the same account can't overlap in dates. Matching by hand waives the 3-day rule only, never the account, the amount or the direction.
15. **Profit and loss "after partners" = result before partners − what was paid to partners.** Money the partners put in is shown beside it and not counted as income.
16. **"Pay salary" refuses a second salary for the same employee and month** unless the admin confirms. Books has its own "add supplier" on the shared `suppliers` table.
17. **The import pairs the two sides of an event in memory** (same amount, at most 3 days apart, different sheets) and posts one entry, instead of passing both through a clearing account. The clearing account kind stays in the chart for a later need.
18. **The import never creates a project, client or employee**, and never loads rows typed into the demo after the lock date. It stops and lists them; the admin enters them in Books by hand and runs again with `--demo-rows-entered-by-hand`.
19. **Imported site costs are charged no fee.** The fees of the locked history are the ones the workbook lists.
20. **A fee invoice is numbered `FEE-0001…` inside Books**, not in the Invoices module (OQ-A5).
21. **Each project says what its fees count as** (design or contracting), default contracting, instead of guessing from the free-text service types (OQ-A4).
22. **The duplicate warning is a question on the page, not a refusal by the server**, so one-click actions (adding a statement line, a voucher) are never blocked by it.
23. **Without an import, the start date can be set, moved back or removed by the admin.** After an import it only moves forward.
24. **A line that recorded a payment can have its text, type and counterparty corrected, not its amount, date or project.** A line with a signed voucher can't be corrected (OQ-A6).

## 13. Admin additions

The admin extended the demo after this design was approved. This section replaces what it contradicts above (answer 4 in §11, the "only moves forward" lock in §3, "reversal is the only way to change a line") and plans the new features. Nothing here uses a real name, code or amount.

### 13.1 Corrected answers (built before the remaining phases)

**Fee rate: charged automatically, collected separately.**

- Every site cost (money out whose category goes to the project account) is charged the project's fee rate at that moment. The rate (`projects.nextudio_share_percent`) is editable per project from Books. The entry keeps the rate and the fee it was charged (`books_entries.fee_percent`, `fee_amount`), so changing the rate later never rewrites past charges.
- The fee is **charged, not collected**: the cash and the client's money held stay in the project account until a "fee taken from site money" moves it.
- **Fee invoice per project**, cumulative:
  1. *Live preview*: every charged site cost of the project not yet on an official fee invoice, with its total.
  2. *Make it official*: freezes those lines under a number (`books_fee_invoices`, `books_fee_invoice_entries`). An optional **discount**, either an amount or "round down to the nearest 5", lowers the fee.
  3. *Pay it*: posts one "fee taken from site money" for the invoice total and marks the invoice paid.
  A fee can still be taken from site money without an invoice; the project's fee panel shows charged, discounted, collected and outstanding.
- **Design or contracting:** each project says what its fees count as (`books_project_settings.fees_count_as`, default contracting). A design-type project's fees taken from site money post to the design fee category. The two categories are picked once in Settings (`books_settings`).
- **When is the fee income?** A company setting, `books_settings.fee_income_timing`:
  - `collected` (default): charging posts nothing. Income is posted when the fee is taken (Dr project account / Cr fee income). A discount simply means less is taken.
  - `charged`: the site cost's entry also posts Dr *fees charged, not collected* (a new account kind, `receivable`) / Cr fee income. Taking the fee then clears the receivable first (Dr project account / Cr receivable) and only the excess is new income. A discount posts Dr fee income / Cr receivable.
  The setting applies to charges made from then on. This is OQ-A1 for the admin's accountant.
- Imported history is never charged a fee: its fees are the ones the workbook itself lists.

**Lock.** Everything before a configurable *start date* is locked (`organizations.books_locked_through` = the day before). The admin sets it on Month close; the page offers "the 1st of this month". Months after it close one by one, with unlock, as before. The start date can move back only while no import has been loaded; after an import it only moves forward.

**Corrections.** A money in or money out line in the open period can be corrected: date, type (category), project, counterparty, amount, description. Never the account, never a transfer, never anything dated before the lock, and the new date must be open too.

- Storage: the original entry is never overwritten. A correction reverses it and posts a replacement, and `books_corrections` links the two with what changed. Balances, fees and reports therefore use the corrected version with no special case.
- The lists show the replacement once, marked **Edited**; the original and its reversal are hidden from the lists but stay in the ledger.
- Month close lists every correction of the month with **Undo**: the replacement is reversed and the original values are posted again.
- Not correctable (reverse and re-enter instead): a line with a signed voucher, a site cost already on an official fee invoice, and a change of amount, date or project on a line that recorded a payment in the Payments module (its description, type and counterparty can be corrected).

**Duplicate warning.** Before saving money in, money out or a transfer, the page asks the server for live entries on the same account with the same amount within 3 days, and shows them with "Save anyway".

### 13.2 New features, as extra phases after phase 8

| Phase | Feature | How it fits |
|---|---|---|
| 9 | **Invoices edited on the page**: lines (description, quantity, price), discount as amount or percent, optional VAT per line (default 11%, after discount; the company VAT number shows only when VAT is used), preview and PDF, "Record payment" on the invoice and "Pays invoice" from Money in, numbering pattern per company with year and editable next number. | Extends the existing `invoices` module: new nullable columns on `invoices` / `invoice_items` and on the company's settings. Existing invoices keep their numbers and totals; an invoice with no VAT renders as today. |
| 10 | **Receipts**: "Make receipt" on any money line without recording the money again; one combined receipt for several money-in lines of the same project and account; the company signature saved once and filled in automatically; design matching the invoice; money out prints as "Payment voucher". | `books_vouchers` gets a link table to entries (a voucher can cover several existing entries) and `books_settings.default_signer_id`. |
| 11 | **Partners, suppliers, employees**: a statement per partner (each partner is one `partners` account with its own code) and a combined one, with PDF; suppliers get a chart code (supplier class), optional email and a statement; employees get a statement; "monthly service providers" kept out of salaries; sort and filter by name, code, amount, project. | Side table `books_supplier_details` so the shared `suppliers` table and Site Accounts are untouched. |
| 12 | **Money lists and accounts**: imported book lines and new entries together with totals; filters by account (or all company accounts), project, type, search, dates; "Paid to" picks from suppliers, employees and partners. Accounts show opening, in, out and closing, statement preview, full-year option, PDF. | Reads only. |
| 13 | **Reports with PDF**: trial balance, profit and loss, balance sheet, cash flow, account balances, general ledger. | Reads only; PDFs through the existing `renderHtmlPdf`. |
| 14 | **Dashboard**: the year at a glance (live), money from the opening to today, money in and out by month, by category for any month; for the company, all projects or one project. | Reads only. |
| 15 | **New project / client form** inside Books. | Calls the existing clients and projects services; no second copy of either. |
| 16 | **Import of past invoices from a Wave export** (lines, payments, terms). | Planned in §13.4. Blocked: the file has not been provided. |

### 13.3 Import: the newest workbook

The workbook will be provided again at import time and may differ slightly (projects split, lines moved between categories or people, an account renamed). Nothing about its content is in the code: sheets are recognised by their heading row, and every name is resolved through the mapping file kept beside the workbook. A renamed sheet, a new label or a split project is one line to change in that file; the dry run lists exactly what is not mapped yet. The checks do not relax: the import and the check script still refuse unless every account sheet's closing balance, the trial balance and the listed totals equal the workbook.

### 13.4 Import of past invoices (Wave export), plan

- Input: the export file(s), kept outside the repository, path given at run time, with a small mapping (customer → client id, optional project id).
- Each past invoice becomes a real invoice in `invoices` with its own number kept as it was (the numbering pattern only applies to new invoices), lines, terms and VAT as exported. Its payments become `payments` rows; payments dated in the locked history are **not** posted to Books again (the workbook already holds that money), so nothing is counted twice.
- The open invoices carried as memo records (`books_open_items`) are replaced by the imported invoices they stand for, matched by number; the check requires the same "still to collect" total before and after.
- Dry run by default, one transaction, refused twice, tested on PGlite with an invented export of the same shape.

### 13.5 Conflicts and questions for the admin

- **OQ-A1 (accountant):** fee income when charged or when collected. Built as a setting, default "when collected".
- **OQ-A2 (blocked):** the Wave export file is needed to build and test phase 16. Its column layout is unknown, so only the plan above exists.
- **OQ-A3:** "when charged" is accrual for that one income line, while the rest of Books is cash basis (answer 11). Kept behind the setting only.
- **OQ-A4:** which projects are design-type. The app's service types are free text per company, so Books asks per project instead of guessing; default contracting.
- **OQ-A5:** the fee invoice is numbered in its own series inside Books. Whether it should instead be a normal invoice in the Invoices module is the admin's call; it can be changed later without touching the entries.
- **OQ-A6:** a line with a signed voucher cannot be corrected, because the signed paper states the old values. Cancel the voucher and enter it again.

## 14. Final rules (23 Dec 2026): the rules summary wins

The admin declared the demo final and gave four files, kept outside the repo in the `books-import` folder: the final workbook, the final export of the demo (`demo-final-export.xlsx`), `accounting-rules-summary.md` and `changelog-since-dec-22.md`. **The rules summary is the authoritative spec: Books must give exactly the same results.** Where it differs from anything above (sections 3.4, 8, 11, 12, 13), this section wins. The files hold real names, codes and amounts, so this document only refers to them by file and section.

### 14.1 What changes in the model

| Rule (rules summary section) | What Books does | What it replaces |
|---|---|---|
| Accounts (1, 2) | **One** "client money held" control account for the company (account kind `project`, no project on the account). Every line on it carries the project, so what is held per project is read from the lines. The spec's "project accounts" are money accounts that belong to a project (`books_accounts.project_id`), each with its own code. | One client-money account per project (section 3.4). |
| Transfers (2) | A transfer posts through the "money in transit" account (kind `clearing`) when the chart has one: two balanced pairs. Balances are the same either way. | Two lines only. |
| Contracting fee (3) | Income **when charged**. A site cost posts its own two lines plus the fee: debit client money held, credit the fee income account (rate x cost, rounded to cents). No setting. The fee is "charged, not collected": the cash stays in the project account. | The `fee_income_timing` setting, the `receivable` account kind and everything that cleared it (13.1). |
| Move earned fees (3) | A new entry kind `fee_move`: a cash-only transfer from the project's account to a company account, carrying the project. "Pay it" on a fee invoice makes this transfer. Fee due = fees charged - discounts - fees moved. | Paying a fee invoice with "fee taken from site money". |
| Fee discount (3) | A negative fee: debit fee income, credit client money held (`fee_adjust`). | Posting against the receivable. |
| Fee taken from site money (2, 3) | Kept for projects without an automatic rate: income at the moment it is taken, as a design fee or a contracting fee per the project's setting. | - |
| Rounding (intro) | One function, `roundCents`: 2 decimals at every step, half away from zero. Used for every Books amount, fee, discount, VAT and split. | `Math.round`, which rounds negative halves the other way. |
| Partners (7) | A `books_partners` table (name, statement code, order), filled by the import or by hand. Partner categories post to their own chart accounts as the spec's table says; **the statement per partner is a view**: a line marked with one partner goes fully to that partner, a line with no partner is split equally, each partner but the last getting the amount divided by the number of partners truncated to cents and the last partner the rest (for two partners: the odd cent goes to the second). No joint account, no combined account. | One chart account per partner chosen at entry (phase 12 as first built). |
| Month close (6) | Reopening a month needs a written reason. Every lock, reopen and change of the start date is written to `books_lock_log`; a database trigger refuses any UPDATE or DELETE on that table, for every caller. Admin only, like all of Books. | Unlock without a reason; the lock rows themselves as the only record. |
| Corrections (6) | Open period: as built (13.1). **Locked month:** the locked line is never touched; "Correction entry" on it posts a new entry in the open month on the same accounts, for the difference (more, or less with the sides swapped), marked with `corrects_entry_id` so both lines show the link. | - |
| Invoices and estimates (4) | The app's existing estimates and invoices modules are extended (14.3). | A Books-only invoice editor. |
| Receipts (5) | Receipt vouchers and payment vouchers are numbered apart, each with a prefix kept per company. A receipt made for a line already in the books points at that entry and posts nothing. A combined receipt covers several money-in lines of one project and one account. | One counter; a voucher always recording its own money. |
| Company details (changelog 13) | Kept per company and printed on every document (14.4). | - |
| Profit and loss (changelog 8) | Inside Reports only (already so). | - |

### 14.2 Import of the locked history (replaces 8.2, 8.3, 8.5 and 13.3)

The export already contains the double-entry postings of every 2026 line (sheet "General ledger"), so the import **does not derive postings any more**. It loads, in one transaction, dry run by default:

1. **Chart of accounts**: every code on the "General ledger" sheet with its name, typed from the export's own sheets: "Money accounts" (company money), "Project accounts" (money accounts of a project, with their fee rate), "Ledger codes" (the control accounts: client money held, money in transit, opening balances, partners, costs paid for clients, the fee income accounts), "Money-in types" and "Money-out categories" (income and cost accounts, and the categories themselves). A code the sheets do not explain stops the import.
2. **Projects and clients** ("Projects and clients", "DB projects"): matched to the app's projects by name; a missing one is listed and stops the import unless `--create-missing-projects` is given.
3. **Suppliers** ("Suppliers 2026", with code, service, email), **service providers** ("Service providers"), **employees** ("Employees 2026", matched by name; a missing employee stops the import, per answer 13), **partners** ("Partner accounts"), **fee rates** ("Fee rates"), **company details** ("Company details").
4. **The postings**: the rows of "General ledger" are grouped into balanced entries. A debit row and a credit row with the same date, amount, description and mirrored account / counter codes make one entry; rows that cannot be paired are grouped per day and per description, and a group that does not balance stops the import. Each entry keeps its date, project, who, type and description, is marked `import_batch_id`, and is written with the lock bypass only for dates up to the locked-through date given on the command line.
5. **Invoices** ("Wave invoices", "Wave invoice lines", "Invoices"): into the existing invoices tables with their lines, discount, VAT ticks, kind, what was paid before and what was written off. Existing live invoices are never renumbered; an invoice whose number already exists is skipped and listed.

**Checks that must pass before anything is written** (and again by the check script afterwards): the number of postings loaded and their total debits and credits equal the sheet's; the balance of every money and project account equals the export's own "balance today" column; what each partner put in and took equals "Partner accounts"; what was paid to each supplier equals "Suppliers 2026" (books + since). **Shown to look at, without refusing the load**: paid per employee ("Employees 2026") and money in / out per month ("Monthly 2026"). Those two are worked out by the demo with presentation rules of its own that the ledger does not carry (see decision 30). Because the checks read the export's own totals, a new version of the export needs no mapping of sheets: the sheet and column names are the contract, a heading is matched by how it starts (so a date inside a heading may change), and a missing sheet or column stops the import with a message naming it.

**As built** (`server/src/modules/books/import/`: `workbook.ts` reads, `plan.ts` decides, `run.ts` loads, `checks.ts` compares; `src/scripts/import-books.ts` and `check-books.ts`):

- `node dist/scripts/import-books.js --org <company> --export <export.xlsx> --locked-through <YYYY-MM-DD> --project-map <project-map.csv> --client-map <client-map.csv> [--invoice-numbers <invoice-numbers.csv>] [--workbook <workbook.xlsx>] [--rename-projects] [--map <names.json>] [--label <name>] [--create-missing-projects] [--apply | --check]` (the project map is section 15). Without `--apply` it is a dry run inside a transaction that is rolled back.
- What a control account is for comes from its key on the "Ledger codes" sheet; accounts of the partners are those sharing the class (first digits) of the partners control code; a money-in type or money-out category marked "site" (or the two site categories the import adds when the export lists none) posts to the project's own account.
- A debit row and a credit row of the ledger make one entry of two lines. Its kind: opening (flagged rows); a fee charged or discounted (client money held against a fee income account); a transfer (both sides money, or read as a transfer by the demo's "2026 book lines" / "DB entries"); a fee taken from site money (a transfer whose company side credits a fee income account); otherwise money in or money out, with the category whose code is the other side. Supplier and employee come from the "who" column by name; any other name is kept as text.
- Partner lines: "Partner lines" says which money lines are on the partners' statements. A line there for one partner is marked with that partner; a line there for both is left shared. A line that is on the statements without being posted to a partners account is flagged (`books_entries.for_partners`).
- The optional map file (kept with the admin's files) only holds names that differ: `{ "projects": { "<export name>": "<app project name>" | null }, "employees": { "<export name>": "<app employee name>" } }`. A project of the export that the app does not have stops the load unless it is mapped (to a project, or to null for "no project") or `--create-missing-projects` is given; an employee the app does not have always stops it.
- Lines dated after `--locked-through` are loaded without the lock bypass, as ordinary open lines.
- Not built yet: the invoices of step 5 (they come with the invoices phase, 14.3).

The scripts are tested only on PGlite, with an invented export of the same shape made by the test fixture. They are never run against the live database from this branch.

### 14.3 Invoices and estimates (extends the existing modules)

- **Lines**: description, quantity, unit price; line amount = quantity x price, rounded. Subtotal = sum of the lines. Discount: an amount, or a percent of the subtotal, rounded.
- **VAT**: ticked per line, fixed rate, after the discount, by the formula in the rules summary section 4. The company's VAT number prints only when the document has VAT.
- **Total** = subtotal - discount + VAT. **Paid** = paid before (import) + every money-in entry linked to the invoice. **Open** = total - paid - written off.
- **Still to collect** = open amounts of normal invoices and retentions. Site-works contracts are listed apart. Estimates never count and never post.
- **Kinds**: normal, retention, site-works contract. **Estimate statuses**: Draft, Sent, Accepted, Declined, Invoiced. "Turn into invoice" opens a new invoice filled from the estimate; saving it marks the estimate Invoiced with the invoice number.
- **Numbers**: a pattern per company and per document type with the two-digit year and a counter (for example `PREFIX_{YY}_{NNN}`), and an editable next number. Existing documents keep their numbers.

**As built** (the existing `estimates` and `invoices` modules, extended in place; nothing new beside them):

- Columns added, all with defaults that leave an existing document exactly as it was: `invoice_items.vat`, `estimate_items.vat` (the tick), `invoices.vat`, `estimates.vat` (the amount), `invoices.is_retention`, `invoices.paid_before`, `invoices.written_off`. The estimate status check also allows `accepted`.
- `computeTotals` (the one place totals are worked out, shared by both modules) now returns the VAT too: ticked lines x (1 - discount / subtotal) x the fixed rate, rounded to cents half away from zero. The client forms only show it; the server decides it.
- Statuses are stored as before and shown as: `draft` Draft, `pending` Sent, `accepted` Accepted, `approved` Invoiced, `rejected` Declined. "Turn into invoice" is the existing approve action (it creates the invoice and its project in one transaction, as it always did).
- Kind is read, not stored twice: a retention is a professional-services invoice with `is_retention`; a site-works contract is the existing `client_funds` invoice; everything else is normal. `PUT /api/invoices/:id/collection` sets the retention mark and the written-off amount.
- Paid = payments recorded in the app + `paid_before`. Open = total - paid - written off, on the invoice page, in Books "To collect" and in the check that refuses a payment larger than what is open.
- Books "To collect": "still to collect" adds normal invoices and retentions (retentions also shown apart); site-works contracts are a separate figure.
- Printed documents: a VAT row, and the company's VAT number from the company details, only when the document has VAT. A document without VAT prints exactly as before.
- Number patterns: table `document_number_patterns` (one row per company and document type: pattern and next number), edited in Books settings (`GET/PUT /api/books/numbering`). Tokens `{YY}`, `{YYYY}`, `{N...}`. A new number is taken inside the creating transaction under the numbering lock, skips any number already used, and moves the counter. Without a pattern the app's own numbering is used, so nothing changes for a company that sets none.
- Import (`import/invoices.ts`): the export's "Invoices" sheet is loaded into `invoices` with the detail of "Wave invoices" and "Wave invoice lines" (lines, discount, VAT, due date, terms, the name billed). Nothing is posted and no payment row is made: what was paid is `paid_before`, because that money is already in the imported ledger. Required checks: the total of each invoice, what is still open on each invoice, and the sum still open; the parser also refuses an export whose "Open invoices" sheet adds up differently from its "Invoices" sheet. This replaces the plan of 13.4 and the memo records for open invoices: imported invoices are real invoices, so nothing is counted twice.
- Tests: `run-books-invoices-test.cjs` (VAT, rounding, statuses, kinds, numbering, isolation, roles) and the invoice part of `run-books-import-test.cjs`.

### 14.4 Company details

Name, address lines, phone, mobile, website, VAT number, footer and bank details, per company, editable by the admin in settings. What the app already stores for the company is reused; only the missing fields are added. The import fills them from the export's "Company details" sheet, so none of it is in the code.

### 14.5 Decisions made without the admin (final rules)

25. **Partners when there are not exactly two**: the 50/50 rule is generalised as described in 14.1 (equal shares, the last partner takes the remainder). With two partners it is exactly the spec.
26. **Imported lines in the open period** (after the locked-through date) are ordinary entries: they can be corrected or reversed like lines typed in Books.
27. **Automatic fee and the start of the open period**: nothing can be entered before the start date, so every site cost typed in Books is charged the fee; the history's fees arrive as postings from the export.
28. **Correction entries for locked lines are not counted in "paid to supplier / employee" totals**, which sum the money-out lines themselves; they do count in every ledger report.
29. **VAT rate**: fixed in the code at the legal rate, not editable, so issued invoices never change.
30. **Checks that are shown but not required.** The demo's monthly money in / out and its per-employee totals apply rules that are not in the rules summary and cannot be read from the ledger (money passed on for a client counted on both sides, refunds netted, one payment covering several employees). Books' own figures differ from them by exactly those lines. They are compared and every difference is printed; the ledger-level checks (postings, balances, suppliers, partners) are exact and required. To be confirmed by the admin on the first dry run.
31. **Money through the "money in transit" account counts as a transfer on the dashboard and the cash flow**, whatever the line was called, so a move between accounts is never income or cost. The line itself keeps its kind (and its supplier), so totals paid per supplier equal the export's.
32. **Transfers of the history are loaded as their two legs** (one entry per account, each against money in transit), as the ledger has them, instead of being merged: the ledger's legs do not always pair one to one.
33. **Projects of the export that the app does not have** are never guessed: map file, "no project", or `--create-missing-projects` (which adds the project with the client the export names).
34. **Company details** live in a new table `books_company_details` (the app stored only the company's name).
35. **Expense groups for the profit and loss** are guessed for imported categories (salary-like names are staff costs, the rest office costs, the control accounts as the export names them); the admin can change any of them in the chart of accounts.
36. **Receipts for money already in the books** ("Make receipt"): stored as a voucher with no entry of its own and a link to its line(s) in `books_voucher_entries`. It posts nothing; cancelling it cancels only the paper; reversing a line voids the receipt made for it; a line with a live receipt cannot be corrected until the receipt is cancelled. A line never has two live papers. The payer's signature is optional on these (it can be signed on the printed paper), because the payer is often not present when a receipt is made afterwards; the company always signs. Vouchers saved together with their money keep both signatures, as before.
37. **The company's signature "saved once"** is a signer of Signatures & Stamps chosen in Books settings (`books_settings.default_signer_id`); it is copied onto each receipt and voucher when it is made.
38. **Receipt design**: the voucher and receipt PDF carry the company block (name, address, phones, website) and footer from the company details, like the invoice. A pixel-identical layout shared with the invoice template is left for the invoices phase.
39. **VAT on lump-sum documents**: a lump-sum estimate or invoice has no priced lines to tick, so it carries no VAT. If the admin needs VAT on a lump sum, a single tick for the whole document can be added later.
40. **One invoice series**: when a company sets an invoice pattern, invoices made from estimates and site-works invoices share it and its counter. Without a pattern each keeps the app's own series, as today.
41. **The year in a number** is the year the document is created in, not the year of the date typed on it.
42. **Status names**: the stored values did not change; "Pending", "Approved" and "Rejected" are now shown as "Sent", "Invoiced" and "Declined", and "Convert to Invoice" reads "Turn into invoice", for every company.
43. **Discount on imported invoices** is stored as an amount, whatever way it was typed in the invoicing tool: the amount is what the export states.
44. **Imported invoices whose lines do not add up** to the invoice's total in the export (or that have no lines) are loaded with one line carrying the total, and the import says how many. The total, paid and open amounts are always the export's.
45. **A number the export uses twice** is loaded with "(2)" after it, and the import says so. The admin can rename it later; nothing refers to an invoice by its number.
46. **An invoice with only a year for a date** takes the date of its detail row, else the first day of that year; with no date at all, the lock date. The import says how many.
47. **Imported invoices and the app's other pages**: the project page and the main dashboard add up payment rows, and imported invoices have none (their money is in the ledger). They show the right paid and open amounts on the invoice page and in Books; the older pages do not count that history as collected. Left as it is, because adding payment rows would count the money twice in Books.
48. **Written off** is set through the API and the import; the Books "To collect" tab has a tick for "Retention" only. A field for writing off on the invoice page can be added when the admin asks.
49. **Clients of imported invoices** are matched by name, else the project's own client is used, and a missing client is added only with `--create-missing-projects`; otherwise the import stops and names it.

50. **New project form** (feature 11, built): `POST /api/books/projects` and the "New project" card on the Books "Accounts & categories" tab make the client (existing or new), the project, its fee rate and, when ticked, the project's own account. It calls the same code as the Clients, Projects and Books pages, one step after the other, after checking everything that can be refused (client choice, account code, rate). It is not one database transaction, because the Clients and Projects modules write through their own connections; a failure after the checks would leave the client or project in place, where the admin can see and reuse it.

51. **Company details on the app's documents**: invoices, estimates, receipts and letters print the company block that is built into the app, the same for every company. Once a company saves its details in Books settings (or the import loads them), those documents print the saved name, address, phones and website instead, the footer under the closing line, and the bank details on invoices. A company that has saved nothing prints exactly as before. The logo is still the built-in one; a logo per company is a later step.

### 14.6 Conflicts and questions for the admin (final rules)

- **C-1 (not built, needs a decision): typing a normal invoice directly.** The rules ask for invoices that are written and edited on the invoice page. In the app a normal (professional services) invoice is only ever made by turning an estimate into it, and it is frozen from then on: its project, its contract page and the estimate all point at it. Letting it be typed or edited directly would change how the existing Invoices module behaves for every company, which the brief forbids. Built instead: site-works invoices are typed and edited directly as before (now with VAT), and a normal invoice comes from an estimate, which has the same lines, discount and VAT. Question: should normal invoices also be created and edited directly, and if so, should an invoice that came from an estimate stay frozen?
- **C-2: "Turn into invoice" opens a draft invoice in the rules; here it creates the invoice at once** (the existing approve action), together with its project. Same question as C-1.
- **Q-1: the fee invoice** of a project is still numbered in its own series inside Books (OQ-A5). The rules list "fee" beside invoices and estimates; moving it into the Invoices module depends on C-1.
- **Q-2: first dry run.** Three checks are shown but not required (per-employee totals, monthly money in, monthly money out) because the demo presents those figures by its own rules. The admin should look at them once on the first dry run.
- OQ-A1 and OQ-A3 are closed by the final rules (fee income when charged). OQ-A2 is closed: the invoices come from the demo export.

## 15. Project names: the project map

The official project names are exactly the names of the "Projects and clients" sheet of the demo's export, spelled the same. Every project in Books and in the app ends up with one of those names, with no duplicates. The admin's files name the same project in several ways, and the app has its own names, so the import goes through one file that says which is which.

**The file.** `project-map.csv`, kept with the admin's files, outside the repository, never committed. One line per distinct project name found anywhere in the two files, plus one line per official project and one per app project that no official name matches. Columns:

| column | meaning |
|---|---|
| `name_in_files` | the name as the files write it |
| `official_name` | the official project it means (a name of the "Projects and clients" sheet) |
| `live_app_project` | the name this project has in the app today, when it is already there |
| `action` | `map` (another spelling of an official project), `rename_live` (the app's project gets the official name), `create` (the official project is not in the app) |
| `confidence` | `high` / `low` |
| `note` | free text; a note that says `ASK` is a question the admin has not answered yet |

**How it was filled: no guessing.** `official_name` is filled only when the name is the official name (capitals and extra spaces apart), or the official name followed by its own client in brackets, exactly as the sheet gives that client. Everything else (a short form, a part of a name, a name that fits two projects, a line naming two projects) is left empty with `ASK` and the candidates. The same rule holds for `live_app_project`. The app's projects were read (id and name only) from the newest file of the backup script, not from a database.

**What the import does with it** (`--project-map`, required for a dry run or a load; `server/src/modules/books/import/projectMap.ts`):

- It refuses to start, before reading anything into the books, while any line says `ASK` or `PENDING`, has no official name or has an unknown action. (A line with the action `by_line` is a name that is no single project: the export puts each of its lines on a project and never uses the name alone, so it needs no official name.) It also refuses an official name that is not on the sheet, an official project given two different app projects (that would make a duplicate), an app project given two official names, a project name of the export that has no line, and a `rename_live` whose app project does not exist.
- Every project name of the export (accounts, ledger lines, invoices) becomes its official project.
- An official project the app does not have is added with its official name and the client the sheet gives it.
- An app project is renamed to its official name **only** with `--rename-projects`. Without it the project is used under its present name, and the import lists each one it would rename.
- At the end it lists any app project that still has no official name.

To leave an app project out of this (an old project that is none of the official ones), delete its line; the import then only lists it.

## 16. How to try Books

Nothing here touches a real database: the server runs on an in-memory database that is gone when the script stops, `server/.env` is not read, and nothing is written to disk.

1. In one terminal, from the repo root: `node server/tools/test-harness/run-books-demo.cjs` (add `--port 4100` when port 4000 is in use). It builds the server, starts it on port 4000, switches Books on for one demo company, loads the admin's books from the folder `books-import` next to the repo folder (or `--files <folder>`), and prints an admin email and password. It keeps running until Ctrl+C. The books come from the admin's demo as it is now when that folder has a `demo-live` folder (section 23), else from the export file.
2. In another terminal: `cd client && npm run dev`.
3. Open http://localhost:5173 and log in with the email and password the script printed.

Notes:

- The script stops at once if `DATABASE_URL` is set in the terminal, and refuses a files folder that is inside the repository.
- While the project map (section 15) still has open lines, the names it has not settled are put on one stand-in project called "Unmapped", in memory only; the script says how many entries are on it. When the map is complete every project shows its official name.
- The lock date is the day before the "open start date" the export's "DB month locks" sheet names; without one, the closing day its "Money accounts" sheet names (or `--locked-through <YYYY-MM-DD>`). See section 22.
- A file `ledger-decisions.csv` in the files folder, when there is one, is applied before the import (section 22.3).
- Employees are added in memory from the export so that salaries link to them. On the real system employees are added by hand before the import. (or by the import, when it is asked to: section 27.1).
- The port must be free: stop the normal dev server first, or give another port with `--port`. The client's dev server is pointed at that port with the variable `BOOKS_API`, for example `BOOKS_API=http://localhost:4100 npx vite --port 5180` from `client/` (without the variable it goes to port 4000 as before).

## 17. Version 2 of the admin's files (23 Dec 2026)

The admin's v2 notes (`answers-and-changes-v2.md`, and "Added in version 2" in the rules summary) change five things. Nothing below copies a name, code or amount from those files.

**17.1 One name per project.** The official names are the 23 names of "Projects and clients", now without the client in brackets. The export uses only those names in its project columns; older spellings are listed on its "Project name map" sheet. `project-map.csv` (section 15) was rebuilt from scratch: an older spelling gets its official name from that sheet, never from a guess. Two things are new in the map:

- A note that says `PENDING` stops the real import exactly like `ASK`. It is for a line the admin has answered "very likely" but not confirmed.
- The action `by_line`, for a name that is no single project (see section 15).

**17.2 What waits for the admin is never decided by the import.** Three kinds of thing can be pending: a line of the project map (`ASK` / `PENDING`), two different invoices that share one number, and a split the owner has not confirmed (carried as a `PENDING` line of the project map under the old combined name). The real import (`import-books.js`) refuses to run with any of them, and renumbers no invoice by itself. Only `run-books-demo.cjs`, on its in-memory database, loads them (`allowPending`, `unmappedProject`): the export is used as it is, a shared invoice number is loaded with "(2)", and the script lists everything that is pending when it starts.

**17.3 Customers.** Customers are the app's clients (`clients`), with their class in the chart kept beside them in the new table `books_customer_details (client_id, organization_id, code)`, the same way `books_supplier_details` sits beside `suppliers`. A client who is also a supplier has one card of each and the two are never merged: nothing in the customers code reads or writes a supplier; the Customers list only says "also a supplier" when a supplier has the same name.

- Import ("Customers" sheet): each customer is matched to a client by name. A client that exists keeps what the app already says and only gets its code and its empty details filled. A customer the app does not have stops the load unless `--create-missing-projects` is given, which adds it. Two customers with one code, or one name twice, are refused.
- The client of a project is the customer whose card names that project, when exactly one card does; otherwise it is the client "Projects and clients" gives.
- Checks: "customers with their code" is required. "invoiced per customer" and "still to pay per customer" are shown to look at, not required: the export works them out from its own invoices list, and an invoice billed under another spelling of the customer's name is only on the right card when its project says so.
- API and page: `GET /api/books/customers` (code, contact, projects, invoiced, paid, written off, still to pay, also a supplier), `PUT /api/books/customers/:id/details` (the code), and a "Customers" tab with search, sort and "only with something still to pay".

**17.4 Project types.** `books_project_settings.project_type`: `design`, `contracting`, `design_build`, `project_management`, or empty (not said). It is set on the project's fee panel and on the "New project" form, the Fees tab can be filtered by it, and `GET /api/books/project-settings` lists it. The import sets it (and the fee rate) for the projects the export gives a type: the ones added in the demo ("DB projects"). The older spelling "Design + contracting" is read as Design & build. The type does not decide by itself what a project's fees count as: that stays its own setting (a new Design project defaults to design fees, every other type to contracting fees).

**17.5 Client money is never added to the company's money.** Every place that showed one figure for all money accounts now shows two, and none adds them:

- Overview: "The company's own money" and "Client money held"; the accounts are listed as two tables with two totals (`company_accounts_total`, `project_accounts_total`; the old `money_total` is gone).
- Dashboard: the client-money views have their own table, "how the project accounts get to today's money": opening + received − paid out − moved to the company + put back = today (`client_money`).
- Account balances: "The company's money accounts" and "Project accounts (client money)" are two sections.
- Cash flow: one cash flow for the company's accounts and one for the project accounts.
- Balance sheet: the two kinds of money are two sections, and the closing table shows each side's parts without a combined figure. It still says whether it balances.

**17.6 Smaller things.** A fee rate written as text in the export ("Project accounts", "DB projects") is read as a number. In the demo, every official project is created even when no line names it.

**17.7 Decisions made without the admin (v2)**

52. **A pending item blocks the real import instead of being loaded "as the file has it".** Safest: nothing unconfirmed enters the locked history. Changed by clearing the note in the project map, or by the admin giving one of the two invoices a new number in the export.
53. **Customers are added only with `--create-missing-projects`**, the switch that already adds missing clients and projects, so a plain run never fills the Clients page.
54. **Customers are matched to the app's clients by exact name** (capitals and spaces apart). A client the app already has under another spelling would be added a second time: before the real import the admin should compare the Clients page with the "Customers" sheet (a customer map like the project map can be added if there are many).
55. **The per-customer amounts are not required checks** (see 17.3).
56. **A project's type does not change what its fees count as** for a project that already exists.

**17.8 Pending, for the admin** (as it stood with version 2; the current list is 18.9)

- The two project-map lines marked `PENDING` (two projects of the app that are "very likely" two official projects).
- The split of one bank withdrawal over two projects (v2 notes, answer b): 4 lines of the export, not confirmed by the owner. Balances and report totals are the same either way.
- Two invoices under one number (v2 notes, "Also worth knowing"): which one gets a new number.
- One official project is named on the cards of two customers: which card its invoices belong to.
- The three checks that were already "to look at" (section 14.6, Q-2).

## 18. The admin's decisions of 23 Dec 2026 (after version 2)

Four decisions, applied as the admin gave them. As everywhere in this document, nothing below copies a name, code or amount from the admin's files: the decisions themselves live in files kept with the admin's files, outside the repository.

**18.1 Two invoices under one number.** The admin decided which invoice keeps the number. The other one gets a new number and keeps the old one as its *previous number*.

- The decision is data, not code: `invoice-numbers.csv`, kept with the admin's files (`--invoice-numbers`). Columns: `invoice_no`, `wave_no` (together they name one invoice of the export's "Invoices" sheet), `action` (`keep` or `renumber`), `previous_number` (what the renumbered invoice keeps as its previous number; the shared number when left empty), `note`.
- The import acts only on a complete answer: every invoice that shares the number has one line, exactly one of them says `keep`, and no line says `ASK` or `PENDING`. Anything less and the real import stops as before; it never renumbers by itself.
- The new number is worked out when the import runs, never written anywhere beforehand: the series is the shared number without the counter at its end, and the new number is the highest counter of that series (among every invoice the company has by then and every number of the export) plus one, with as many digits.
- The previous number is kept in the new column `invoices.previous_number`. It is shown on the invoice page ("Previous number"), under the number on the Invoices list and in Books' "To collect", and in the "Pays invoice" list of Money in ("was ..."). The Invoices list and "To collect" have a search box that finds an invoice by its number, its previous number, its client or its project, so a payment that quotes the old number still leads to the invoice. It is never printed: the printed invoice and its PDF do not read the column.
- The check script finds the renumbered invoice again by its Wave number and its previous number, so "the books equal the export" still holds after the load.

**18.2 Two projects of the app confirmed.** The two `PENDING` lines of the project map that named a project of the app are now plain `rename_live` lines. Nothing in the code changed for this.

**18.3 Project types from the workbook.** The export gives a type only to the projects added in the demo. The other projects get theirs from the "Projects overview" sheet of the admin's workbook (`--workbook`; only the columns "Project" and "Type" are read, and the project name goes through the project map).

- A type is taken only when it is exactly one of the four: Design, Contracting, Design & build, Project management. Anything else leaves the type empty, and the import lists the project with what the sheet says.
- A project that already has a type (set in the app, or by the export) keeps it.
- Rows of the sheet that are not projects, and official projects that end up without a type, are listed too.
- A workbook without the sheet stops the import.

**18.4 Customers and the app's clients: the client map.** Matching a customer to a client by exact name only would add a second client for every customer the app spells differently. The import now goes through `client-map.csv` (`--client-map`, required for a dry run or a load), built the same way as the project map and kept with the admin's files.

| column | meaning |
|---|---|
| `name_in_files` | a client name as the export writes it (a customer card, the client of an invoice, the client of a project) |
| `official_name` | the customer card it means: a name of the export's "Customers" sheet, spelled the same |
| `live_app_client` | the name this client has in the app today, when it is already there |
| `action` | `map` (the name means this customer; with `live_app_client`, that client of the app is this customer), `create` (the customer is not in the app), `project_client` (see 18.5) |
| `confidence` | `high` / `low` |
| `note` | free text; `ASK` or `PENDING` is a question the admin has not answered yet |

- **How it was filled: no guessing.** The app's clients were read from the newest backup file, ids and names only, without connecting to any database. A customer card with a client of the same name (capitals and extra spaces apart) is `map`. A card with a client that only looks like it is `ASK`, with both spellings. Every other spelling of a client in the export (on an invoice, on a project) is `ASK` with the cards it could be. Every client of the app that no card names is `ASK` too: the admin names its card, or deletes the line to leave the client as it is. A card that no client of the app resembles is `create`.
- **What the import does with it** (`server/src/modules/books/import/clientMap.ts`): it refuses to start while any line says `ASK` or `PENDING`, has no official name, names a customer that is not on the sheet, gives one client of the app to two customers, or says `create` for a customer that another line gives a client. Every customer card must have a line. A card is then one client of the app: the one the map names (it keeps its name and what the app says about it, and gets the customer's code), else a client of exactly the card's name, else, with `create`, a new one. A client name on an invoice or a project that the map does not have stops the import: no client is found by a guess or added on the side.
- **Checks.** "customers with their code" (required) now finds a customer by its code, whatever the app calls the client; the per-customer amounts (shown) do the same.
- Without a client map (tests, and the demo when the file is missing) the import matches by exact name as before.

**18.5 A project on the cards of two customers.** Still waiting for the admin. The real import stops and names the project and both cards. The answer is a line of the client map: `name_in_files` = the project, `official_name` = the customer who is its client, `action` = `project_client`. The line is in the map already, marked `PENDING`.

**18.6 Everything open is said at once.** The open lines of the project map, the client map and the invoice numbers file are reported together, before anything is loaded. `import-books.js` prints them before it reads the export or reaches a database.

**18.7 The demo** (`run-books-demo.cjs`, section 16) uses `client-map.csv`, `invoice-numbers.csv` and the workbook when they are in the files folder. Lines that still wait are left out there (the customer is matched by exact name, the project's client comes from "Projects and clients") and listed when the script starts.

**18.8 Decisions made without the admin**

57. **The series of an invoice number is the number without the counter at its end**, and the next free number is the highest counter of that series plus one, with as many digits. The company's own number pattern is not touched: a new invoice already skips a number that is in use.
58. **A client of the app that is mapped to a customer keeps its name.** Only the code and the details the app does not have are filled. Changed by renaming the client on the Clients page.
59. **"Exactly one of the four types" ignores capitals and extra spaces**, like every other exact comparison of the import.
60. **A customer card that no client of the backup resembles is `create`, not `ASK`.** To be safe from the other side, every client of the app without a card of the same name is asked about, so none can be added twice without the admin having seen it.
61. **A search box on the app's Invoices page** (for every company): the only way to find an invoice by its previous number there. Nothing else on that page changed.
62. **`--client-map` is required** for a dry run or a load, like `--project-map`.
63. This section replaces decision 54 (customers matched by exact name only), and the part of decision 52 that left the choice between two invoices to a change of the export.

**18.9 Pending, for the admin** (this list replaces 17.8)

- The split of one bank withdrawal over two projects (4 lines of the export), not confirmed by the owner: the `PENDING` line of the project map.
- The official project named on the cards of two customers (18.5).
- The `ASK` lines of the client map (18.4).
- The three checks that were already "to look at" (section 14.6, Q-2), and the per-customer amounts.

## 19. Books is a full-screen space (23 Dec 2026)

Books is no longer a page inside Control. Like Site Accounts, it is a space of its own.

- **Getting there.** The "Books" link is gone from the Money section of the sidebar. A "Books →" button sits in the sidebar footer, above Site Accounts, only for a company with Books on. It opens `/books` with the same circle transition as Site Accounts.
- **Drawing it.** `App.tsx` returns the Books page on its own, without the sidebar, when the address starts with `/books` (right after the same early return for Site Accounts). The two buttons share one helper, `openSpace(event, to)`.
- **Inside.** The name "Books", a "← Back to Control" button that closes the space with the circle transition (to the dashboard, as Site Accounts does), and the sections. Every section keeps its address, `/books/<tab>`, so refresh and the browser's Back work; the page reads the tab from the address. The first version had these in a bar on top with the app's own look; section 20 replaces that with a left sidebar and the look of the admin's demo.
- **Unchanged.** The server, every tab, and the changes to the existing Invoices and Estimates pages, which stay in Control. Links from Books to a page of Control (an invoice, for example) leave the space as any link does.
- **Test.** `run-books-ui-test.cjs`: the button and its place above Site Accounts, no sidebar inside, the address of a tab through refresh and Back, "Back to Control", the sections on a phone, and no button for a company with Books off.

## 20. The look of the Books space (23 Dec 2026)

The Books space is restyled to look like the admin's demo. Only the Books space changes: everything is in `client/src/features/books` (`Books.module.css` and the pages), the rest of Control keeps its look, and the printed documents (made on the server) are not touched.

### 20.1 Layout

- **Left sidebar** inside Books, in place of the tabs on top: 230px, sticky, the full height of the screen, scrolling by itself if it is taller. On top "← Back to Control" (same circle transition), then the name "Books", then the sections.
- **Under 800px** the sidebar becomes a row at the top of the page that wraps onto as many lines as it needs. Nothing is hidden.
- **Main area** beside it, with the name of the section as its title.

### 20.2 The sections, and the tab behind each

| Section | Address | The tab it was |
|---|---|---|
| Dashboard | `/books/dashboard` (also `/books`) | Dashboard |
| Money in | `/books/money-in` | Money in |
| Money out | `/books/money-out` | Money out |
| Transfers | `/books/transfers` | Transfers |
| Receipts | `/books/vouchers` | Vouchers (receipt vouchers and payment vouchers) |
| Statements | `/books/statements` | Statements |
| Projects | `/books/fees` | Fees (fee rate, fees charged and the fee invoice, per project) |
| Customers | `/books/customers` | Customers |
| Estimates | `/books/estimates` | new: see below |
| Invoices | `/books/to-collect` | To collect |
| Suppliers | `/books/suppliers` | Suppliers |
| Employees | `/books/employees` | Employees |
| Partners | `/books/partners` | Partners |
| Accounts | `/books/accounts` | Accounts |
| Reports | `/books/reports` | Reports |
| Month close | `/books/month-close` | Month close |
| Settings | `/books/settings` | Accounts & categories |

Addresses are unchanged; only the names shown changed. Two things did not fit the 17 names:

- **Overview** is gone (section 24): the demo has one Dashboard and no "Today" view. `/books` and `/books/dashboard` open the Dashboard; `/books/overview` no longer exists.
- **Estimates** had no Books tab, because estimates are written in Control (section 19). The section is a plain list of the open estimates, read from the existing estimates module; opening one, or "New estimate", goes to Control's own pages. Nothing of the estimate editor is duplicated.

### 20.3 Colours, type and components

- **Colours** are set once, as variables on the space, with CSS `light-dark()`, so Books follows the computer's light or dark setting: page, panel, sidebar, ink, muted, lines, highlight, locked rows, and one red for negatives. The bars of the dashboard are ink for money in and grey for money out. The values are the admin's and live only in `Books.module.css`.
- **How the shared pieces follow.** Books pages are built from Control's shared pieces (cards, tables, buttons, fields, dialogs), which read Control's colour variables. Inside the space those variables are pointed at the Books colours, and the sizes are set by rules that all start from the space (`body:has(.space) …`). That form, and not `.space …` alone, is used so that the confirm dialog and the messages, which are drawn outside the space, match it while Books is open. When Books closes, none of it applies.
- **Type.** Inter for text, Space Grotesk for titles and the big numbers. Both are served by the app itself from the `@fontsource/inter` and `@fontsource/space-grotesk` packages (new client dependencies): no request goes to a font service, and the files are only fetched when Books is opened.
- **Components.** Cards without a border; KPI tiles in a grid, the main tile of a page inverted (ink background); tables with a line under each row, a bold total row under a 2px ink line, locked rows on their own background, negatives in red; ink buttons, with a secondary (transparent, line border) and a small size; fields on the page background; pills for the sub-filters inside a page (the reports, the two Dashboard views) and for statuses; a 3px grey outline for keyboard focus.

### 20.4 Decisions made without the admin

64. **Text on ink.** The demo's text on an ink background is white. On the dark theme ink is light, so white text would not be readable there: it is the dark page colour instead.
65. **The red for negatives** is the admin's single value on both themes. On the dark theme it is dim against the dark panels (below the usual contrast for small text). It is one variable (`--books-negative`), easy to change. The two places where it could not be read at all use a lighter red: a negative amount on the inverted tile, and the red status pills on the dark theme.
66. **Which tile is the main one:** "Now" on the Dashboard, "The company's own money" on Today, "Still to collect" on Invoices.
67. **Weights:** titles (h1, h2) in Space Grotesk 700, h3 in 500.
68. **On a phone, tables** keep Control's layout (each row as a small card), with the Books colours.

### 20.5 Test

`run-books-ui-test.cjs` now also checks: the sidebar (230px, sticky, full height, the way back and the name on top, the 17 sections in order); the page title; the colours on the light and the dark setting; cards without a border; the inverted main tile; that the two typefaces load and that the browser asked no other address than the app's; the two views of the Dashboard; the Estimates section; that Control's own font and colours are back once Books is closed; and, under 800px, the sidebar as a wrapping row with every section on the screen (799px is the row, 800px the sidebar).

## 21. The dashboard counts real cash (23 Dec 2026)

The admin's answer on fees: the fee is **calculated** automatically on each site cost, but its cash is moved to the company **by hand** at month end (a transfer to a company account), never automatically. So the dashboard and the profit and loss do not count a fee at the same moment.

- **Dashboard, the company's money in and money out** are real cash into and out of the company's own accounts, as the demo's dashboard counts them:
  - money in and money out entries on the company's accounts, and a fee taken from site money whose cash arrived;
  - cash moved from a project's account into a company account ("Move earned fees", or a transfer): money in;
  - a fee charged on a site cost is **not** money in. It becomes money in on the day its cash is moved.
- **"Fees earned, not yet moved"** is shown apart: fees charged, less discounts, less earned fees moved. A tile on the company's dashboard (`fees_not_moved`), and a line under the client-money table of a project.
- **Profit and loss is unchanged:** a fee is income when it is charged (rules summary, section 3).
- **Nothing moves fee money by itself.** Only three actions do, each one a button pressed by an admin who chooses the accounts and the date: "Move earned fees" (`POST /api/books/fee-moves`), "Pay it" on an official fee invoice (`POST /api/books/fee-invoices/:id/pay`), and a fee taken from site money with its two cash accounts filled in (`POST /api/books/fee-from-site`). A site cost only posts the fee as income against the client money held; "Make it official" posts at most the discount. The import and the payment hook make no fee move. `run-books-fees-test.cjs` checks it.
- The import's shown check "money in per month (dashboard)" follows the same rule.

### 21.1 Decisions made without the admin

69. **Cash put back into a project's account** (a transfer from a company account to a project's account) is neither money in nor money out, as in the demo, which counts only the way in. To be confirmed with the admin.
70. **A plain transfer from a project's account to a company account** counts as money in like "Move earned fees", under the name "Moved from project accounts". It does not lower the fee due: only "Move earned fees" does.
71. **Where the tile is:** after "Now" on the company's dashboard. The "Today" view is unchanged.

## 22. The admin's answers of 23 Dec 2026 (later) and the list fixes

The admin answered the open points of the comparison with their demo. What each answer changed, and the fixes made with them. All of it is checked by `run-books-rules-test.cjs` (invented data), on top of the older tests.

### 22.1 What Books already did

- **A fee is calculated automatically; its cash is moved by hand:** section 21.
- **Costs paid for clients** are money waiting to come back, not a cost of the company: the account's kind is `pass_through`, so it is never in the profit and loss. It is under "Held for others" on the balance sheet.
- **A sixth company account** (petty cash) needs no code: the import creates every account the export's "Money accounts" sheet lists.
- **Another project's money passing through a company account** (imported as two legs against the "money in transit" account, kind `clearing`) was already neither money in nor money out of the company.

### 22.2 Lines shown on two accounts ("mirror" lines)

The export's sheet of book lines marks some lines as shown on another account too: the same payment appears once on the account that really paid and once on a company account it passed through.

- `books_entries.is_mirror` (new column, default false) is set by the import from that mark. Only money in and money out entries can carry it. A reversal copies it.
- A mirror entry is **left out** of the money in, money out and transfer lists, of a supplier's, employee's, client's or partner's statement, and of the "paid" totals per person. So a payment is listed and counted once.
- It is **kept** in an account's own statement and in every balance: the money did pass through that account.
- The plain list `GET /api/books/entries` is unchanged and still returns them.

### 22.3 A decision file for single ledger lines

Some lines of the export are right as cash but wrong as income: money a client's project paid into a company account that belongs to that project, not to the company. The admin's answer is kept in a file next to the other decision files, never in the code:

- `ledger-decisions.csv`, columns `date, account_id, amount, description, decision, note`. The only decision is `client_money`.
- `--ledger-decisions <file>` on `import-books` (dry run and real run), and `ledger-decisions.csv` in the demo's files folder.
- For each line the import finds the **one** line of the "General ledger" sheet that debits that company account on that date for that amount (and description, when given), and posts its other side to the transit account in place of the income account. The cash stays where it is; the company's income, money in and profit no longer count it; the amount shows as the project's money inside the company's accounts (22.5).
- The import refuses, and says why, when a line matches no ledger line or more than one, when the other side is not income, when a column is missing, or when the note says ASK or PENDING.
- Each applied decision is printed with the import's notes.

### 22.4 Import: salary lines without a name, and the project of a fee line

- **A salary line with no "who"** (a money out line on a staff cost account) is given to the employee whose name appears as whole words in its description, when exactly one employee matches. When none or several match, the line stays without a person and the import prints an ASK note naming the ledger row. Nothing is guessed.
- **Income, cost and pass-through lines now carry the entry's project.** Before, only the client-money and project-account lines did, so the "Per project" report showed no fees for imported lines. Money, transit, opening and partner lines carry no project.
- The "Per project" report's fees also count the income of a fee correction (`fee_adjust`).

### 22.5 Clients' money inside the company's accounts is worked out from the lines

No typed figure. `selectMoneyThrough` adds up, per project, the net cash on the company's money accounts of the live entries that go through the transit account (not openings, corrections, or a move that names a project's own account). What is left is that project's money still sitting in a company account. It goes to zero by itself when the admin records the transfer from the company account to the project's account.

- **Overview:** "In the company's accounts", less the clients' money in them, gives "The company's own money". The main tile shows the company's own money.
- **Dashboard (company, year view):** the "Opening" and "Now" tiles show the company's own money, so opening + money in − money out is "Now"; what is in the accounts, with the clients' money, is said under the "Now" figure. Below, a card "How the company gets to today's money": own money at the start, plus money in, less money out, (put back, corrections), gives the company's own money; plus each project's money in the company's accounts gives what is in the accounts now. A line "Other" appears only when something is unexplained, so the card always adds up; `run-books-rules-test.cjs` checks it is zero.
- **Balance sheet:** the transit account is its own section, "Money in transit (not the company's money)", and no longer under the company's accounts.

### 22.6 Lists: every line, pages, and totals over all lines

- `GET /api/books/entries/page` (`offset`, `limit` up to 500, default 100) returns one page with `count`, `lines`, `total` and `mirrors_hidden` worked out by the database over **all** the lines the filters match, not over the page. The screens no longer ask for "the first 1,000".
- The money in, money out and transfer lists use it, with Previous / Next under the table.
- **Quick dates** next to the filters: "This month", "Open books (since the day after the lock)", "All <year>". The Accounts tab has "Open books" too.
- **Fee box under Money out**, when the list is a project's (or all projects') site payments with no category, search or person filter and a fee was charged: payments; fees on them; payments + fees; fees taken directly from site money; total fees charged; fees collected (taken directly, plus earned fees moved, at most the fees charged); fees charged and not collected yet.

### 22.7 The lock date of the import demo

The export names the first open day ("open start date") on its "DB month locks" sheet. The demo script locks through the day before, as the admin's demo does. Before, it locked through the closing day of the "Money accounts" sheet, which closed the days of the open month that were already typed.

### 22.8 Decisions made without the admin

72. **Where a client's money in a company account is posted:** to the transit account, like the money of a project that passes through a company account, and not to "client money held". It keeps one rule for both cases and needs no new account. To be confirmed.
73. **A cash line of another project's money stays in the list of the company account it passed through** (it is real cash on that account), but is in none of the company's totals. To be confirmed: hide it from the list or not.
74. **A supplier paid through a mirror line is counted once.** The admin's demo counts such a payment twice in its suppliers list.
75. **A transfer between a company account and a project's account that goes through the transit account** (the import's shape) lowers that project's money in the company's accounts. A plain two-line transfer typed in Books does not touch it.

### 22.9 Known limits

- Client money typed in Books **straight into a company account** as money in (not through the transit account) still counts as the company's money in. The admin's way is to receive it on the project's account.
- A petty cash account arrives with the books that list it (the demo as it is now does, section 23). Nothing in the code names it.

## 23. Books shows the same figures as the admin's demo (25 Dec 2026)

The admin's rule of 25 Dec 2026: **Books must show the same numbers as the admin's demo on every screen, from the same data. Where the demo and a written rule or an earlier answer of the admin disagree, the demo wins.** This replaces, for every figure it changes, sections 14, 18 and 22 (the rules summary, the decision files and the "worked out from the lines" rules). Those stay in the code and are used when the books are loaded from an export file with the decision files.

### 23.1 Loading from the demo itself

The demo is one HTML page with its saved data beside it (a folder `demo-live` inside the admin's files folder, outside the repository). `server/tools/test-harness/books-demo-live.cjs` opens that page without a browser (jsdom, installed in that folder, never in the repo), gives it its saved data, and asks the page itself for its ledger, accounts, invoices, estimates, receipts, people and settings. Nothing of the page is copied or rebuilt: Books is loaded from what the page computes, with the ordinary import (`runImport`). The same file reads the text of every screen of the page, for the check (23.4).

The loader does not apply `ledger-decisions.csv` or `invoice-numbers.csv` unless asked (`--decisions yes`): the demo wins. The next invoice and estimate numbers are set from the demo's own. Receipts saved in the demo are saved in Books for the same lines, with the demo's numbers.

### 23.2 How the imported books read their own lines

To show the demo's figures, and not figures Books works out with its own rules, an import can now say how the books it comes from counted each line. All of it is optional: an export without it loads as before.

- **General ledger, new optional columns.** `part`: `history` (the locked year), `typed` (entered after the lock) or `calculated` (a fee the source works out and never lists as a line). `counted`: how the source counted the line in its money in and money out (`in`, `out`, `none` on a company account; `opening`, `received`, `paid_out`, `moved`, `put_back` on a project's account). `label`: the name the source shows the line under. `line`: the source's own line id; several entries with one id are one line of the source. `fee of`: the line id of the site cost a fee was charged on. They are kept on the entry (`source_part`, `source_counted`, `source_label`, `source_line`; the fee points to its cost with `parent_entry_id`). A `counted` value the import does not know stops the import.
- **Money accounts, new optional columns.** `client money kept`: clients' money the source states is kept in that company account (`books_accounts.clients_money_kept`). `note`: a few words shown under the account's name (`books_accounts.note`, also on project accounts; the accounts API accepts it, the accounts screen has no field for it yet).
- **New optional sheet "Monthly corrections".** Money in and money out a month's total states on top of its lines (`books_month_corrections`).

What reads them:

- **Dashboard.** A line with `counted` is counted as the source counted it, under the source's label. This is how a client's money that passed through a company account shows as money in and money out (net zero) when the source shows it so. Month corrections show as one row, "Small book corrections". When an account states clients' money kept, the company's own money is the total less that stated amount, and what the lines do not explain is shown as "Difference"; without it the figure is worked out from the lines as before (22.5). The opening is given per account.
- **Projects report.** Each project also shows what the locked history counts for it (`imported`: received, design fees, contracting fees, other fees, paid back), what was entered since (`since_import`), and what its own account holds. A history line the source counted as `none` is left out of these columns.
- **Fees.** "Taken from site money" also counts the history's money-in lines the source labels as a fee taken from site money.
- **Month close.** `GET /api/books/locks` also returns the open months with their number of lines (lines of the source counted once, calculated fees not counted), money in and money out.
- **Account statement.** An opening balance dated inside the period is part of the opening balance, not a line of money in.
- **Trial balance.** An account whose debits and credits cancel out is not listed.
- **Suppliers check of the import.** A payment shown on two accounts (a mirror line, 22.2) counts once, as the demo now does.
- **Entries list.** A site cost carries the fee charged on it (`fee_charged`), wherever the fee is written.

The import still lists, in its notes, every line it counted as the source does and not as Books would, the stated client money and the month corrections, so that none of it is silent.

### 23.3 What follows the demo and not the earlier rules

These are for the admin to see. Each is how the demo shows it today; none is decided by Books.

- A client's money for another party that passes through a company account is counted as money in and as money out (net zero), not left out.
- A fee line the decision file moved to client money stays a design fee, as in the demo's ledger.
- Two invoices that share one number stay as the demo has them; Books cannot hold one number twice, so the second carries "(2)" (see 23.5).
- Clients' money in a company account is the amount the demo states, not the amount its lines give; the gap shows as "Difference".
- Month totals carry the small corrections the demo states for the locked months.
- The short notes the demo prints under some account names are carried as the accounts' notes. Amounts written inside those notes are wording, not figures Books works out.

### 23.4 The check

`node server/tools/test-harness/run-books-demo-check.cjs` (port 4100; `--port`, `--files`, `--demo`, `--out <file outside the repository>`, `--with-decisions`, `--all`). It reads every screen of the demo, loads Books from the same data into the in-memory database, and for **every figure on every screen** asks Books' own API for the same figure: dashboard, money in, money out, transfers, projects, customers, suppliers, employees, partners, accounts (every statement, line by line), reports, month close, invoices, estimates, receipts. Amounts are compared in cents. Cells the demo leaves empty must be empty or zero in Books and are counted apart. Amounts written inside sentences and notes must equal a figure Books has for that screen. A figure the check has no rule for is reported as not agreeing: nothing is skipped silently. It prints "N of N" per screen and in all, lists every figure that does not agree with the reason, and exits with an error while any is left.

It reads the admin's files where they are and writes nothing into the repository. Like every script here it refuses to run when `DATABASE_URL` is set.

`run-books-source-test.cjs` tests the new import columns and the figures built on them with invented data only.

Since section 26 the check goes on after the first comparison: it types the same new site cost into the demo and into Books, then changes its amount in both, then deletes it in both, and compares every figure of every screen after each step (26.1). `--site-cost <amount>` sets the amount (1,000 unless given), `--no-site-cost` leaves these steps out.

Since section 24 the check also reads the demo's five other reports row by row (it asks the demo's own report code for each one: profit and loss, balance sheet, cash flow, account balances, and the general ledger of the account the demo opens on) and the closing balance of every account on the Settings screen. 17 screens are read.

### 23.5 What cannot be the same

- **Two invoices with one number.** Invoice numbers are unique in the database. The second one is shown with "(2)" after its number; its amounts are the same. The admin decides which invoice keeps the number (17.2).
- **A receipt whose line was deleted.** The demo still lists a receipt made for a line that was deleted afterwards. In Books a receipt always stands on a line of the books, so that receipt is not loaded.

### 23.6 Decisions made without the admin

76. **The lines of the locked history keep the source's reading** (`source_counted`) after the import. New entries typed in Books follow Books' own rules. To be confirmed: whether new entries of the same kind should be counted the demo's way too.
77. **Stated client money is a fixed amount.** It is set by the import and does not move when new client money comes in or goes out; there is no screen to change it yet. To be confirmed: who keeps it up to date, or whether it goes back to being worked out from the lines once the admin settles the difference.
78. **Account notes are free text.** Books does not check an amount written in a note against the lines.
79. **The lock and reopen answers** do not carry the list of open months; the list is read again from `GET /api/books/locks`.

## 24. The screens are copied from the admin's demo (25 Dec 2026)

The admin's demo can be opened as a page (`serve-demo.cjs` in the admin's folder, port 4200). Every Books screen was put next to the same demo screen in a browser, and Books was changed until it reads the same: the same sections in the same order, the same titles and wording ("Nextudio", never "the company"), the same tiles, tables, columns, pickers and buttons, green for money in and red for money out. What the demo does not have was taken out. The figures are unchanged (23.4).

### 24.1 The frame

The sidebar shows the logo and "Accounting system", the 17 names, and "Back to Control" at the bottom. Each screen has its own title and one sentence under it; there is no shared heading, no year picker and no "Show" bar. `BooksPage` loads the accounts, the categories and the projects together and hands them to every screen.

### 24.2 Screen by screen

| Screen | What it is now | Taken out |
|---|---|---|
| Dashboard | Tiles, "Nextudio accounts" and "Project accounts" tables, the chart by month (green and red), what is still to collect, money by category | "The year / Today" pills, the year picker, "By category" buttons on month rows, the "By account" table |
| Money in, Money out | The form on top (money in: "Pays invoice" fills it; money out: "Paid to" by group), the filter card with quick ranges, one table with a total line. A row has "Make receipt" or "Receipt", Edit and Delete | Posting buttons, badges, the reference field, the pager, "Correction entry", "Payments not in the books yet" |
| Transfers | One form for the four kinds of move, one table. A move of the imported year's closed books shows "Locked" | The three separate lists, the separate fee-from-site form |
| Receipts | The demo's form with a live preview, then the list | |
| Statements | Upload, then the lines to match | The title row, the date-format and sign pickers, the preview grid |
| Projects | New project form, type pills, one table (the projects the books have money for, and new ones that have a type), fee invoices | The per-project panel, "Fee and voucher settings" |
| Customers | Form, search, one table: code, name, projects, contact, invoiced, paid, still to pay | Sort, "only still to pay", the total row |
| Estimates, Invoices | The lists, as the demo lays them out. Writing one still opens Control's own editor (section 19) | Search, "Open invoices from before Books" card, the retention tick box |
| Suppliers, Employees | Form, table, statement. Monthly providers under Employees | Date range, payment counts, the salary month picker |
| Partners | Sort and project pickers, one table with a total, a statement per partner | Date range, search, the combined statement, add/edit partner |
| Accounts | "Nextudio accounts" and "Project accounts" with balances, then every account's statement | Balances of accounts that hold no money |
| Reports | Six pills in the demo's order, the dates, the account picker (general ledger), one "Save as PDF" button, and the report as a sheet of paper | "Account statement" and "Per project" as reports |
| Month close | The months with their totals, lock and reopen | The "Start date" card |
| Settings | Company details, the accounts with their closing balance, the projects, the money-in types and money-out categories with the account each posts to, where entries are saved | Numbering, add/edit account, chart of accounts, add/edit category |

The files are in `client/src/features/books/components/`; `entryRows.ts` turns entries into the rows of the three money lists (a move the imported books hold as one line is one row, also when Books keeps it as two entries). `OverviewTab`, `NumberingCard`, `PostingLines`, `CorrectionEntryDialog` and `FeeFromSiteForm` are deleted.

### 24.3 The six reports

`reportdocs.layout.ts` builds the six reports in the demo's layout; `reportdocs.service.ts` keeps the statements and turns any document into a PDF. A document's section can now mark its rows (`kinds`: `h` a heading across the table, `t` a total, `s` a quieter row), and the screen (`ReportPaper`) and the PDF draw the same rows.

- **Trial balance**: one row per account with debit and credit, and the totals.
- **Profit and loss**: income (largest first), staff, running costs (largest first), sub-consultants, the result, then what the partners took and put in, and the costs paid for clients.
- **Balance sheet**: what Nextudio has, what it owes, and the difference.
- **Cash flow**: money in and out of Nextudio's own accounts by group: fees received, client costs, running the office, partners, client money passing through, moves between Nextudio's accounts. Reversed lines are left out.
- **Account balances**: opening, in, out and closing of every money account.
- **General ledger**: the lines of one account with the other account of each line.

Three rules come from the demo's own code: a project whose name says "office" is Nextudio itself and is not shown as a project; a line typed into the imported books is named by its type without the words in brackets at its end; an imported line without a description of its own does not repeat its type as a description.

### 24.4 New in the API

- `GET /api/books/reports/money-accounts`: Nextudio's accounts, then the projects' accounts, in the order they were added, with money in and out of the lines made in Books, the closing balance of the imported books (`imported_closing`) and their last day.
- The dashboard also returns `company_accounts` and `project_accounts`.
- `GET /api/books/entries/page` takes `order` and `live_only`; an entry also carries `source_line` and `source_type` (the type the imported books gave the line itself: the money lists show it, the statements show `source_label`).
- Statement lines carry the project, who, the type, the fee charged, the other account of the entry and the imported columns.
- Partners take `project_id` and return the number of lines; suppliers return their projects and notes; customers their address.
- The import puts an expense whose name says "sub-consultant" in its own report group.

### 24.5 What could not be copied

- **The demo's inline editors** for estimates and invoices, and its row buttons there (PDF, JPEG, WhatsApp, Delete, the status picker). Estimates and invoices are written in Control.
- **"Make receipt" on a transfer**, and Edit and Delete on a line that has a receipt (the server refuses to change a line with a signed receipt: the receipt is cancelled first).
- **Dates typed into the demo's wording** ("Since ..." quick range and the day its closed books end). Books uses its own lock date.
- **Data the demo holds and Books does not**: the old invoice number shown under an invoice number, invoice notes, year-only dates on the oldest invoices, what a receipt was called when it was made, a monthly provider's service text, an employee's start date, phone and social security number.
- **A project on two customers' cards.** In Control a project has one client (15, 22.9).
- **Sentences that name real people, projects or amounts** are written without them.

### 24.6 Taken out, and needed again later

These are not on the demo's screens, so they are no longer on Books' screens. Their server side is still there; only the screen is gone. To be decided with the admin before Books is used for a new year:

- **Settings**: add or rename an account or a category, the numbering of vouchers, the chart of accounts.
- **Fees**: the fee categories ("Fee and voucher settings") and the retention tick box on an invoice.
- **Partners**: add or edit a partner.
- **Month close**: the start date of the books.
- **Money lists**: "Correction entry", and "Payments not in the books yet".
- **Dashboard and Month close**: they show the current year. From 1 January of the next year they show the new year, and the year before can only be read in Reports and Accounts (which take dates). A year picker is needed to look back; the "Today" view is gone too.
- **Reports**: "Per project".

### 24.7 Decisions made without the admin

80. **Kept though the demo does not have it**: the picker of Nextudio's signature on receipts (Settings), because a receipt cannot be made without it; "Saved statements" and the buttons to set a statement line aside or undo a match; the account a salary is paid from.
81. **A move of the imported year's closed books shows "Locked"**, as in the demo, even after Books' own lock date. The server would still let it be reversed.
82. **The Projects screen lists** the projects the books have money for and the ones given a type in Books. A project that has neither is not listed there (it is still a project everywhere else).
83. **The stand-in client of the office project** is not listed as a customer.

### 24.8 Test

`run-books-ui-test.cjs` opens every screen in a browser on invented data. Before and after pictures of the 17 screens, next to the demo's, were saved outside the repository.


## 25. Books is the admin's demo, complete (25 Dec 2026)

The last round: every button, action and document of the demo has a working equivalent in Books, the data the demo shows is kept, and the sentences that name people or amounts are built from the data. Nothing of 24.5 is left "not copied". Three rules stay stricter than the demo (25.9); they do not change what the admin sees.

### 25.1 The parity check

`node server/tools/test-harness/run-books-parity-check.cjs --out <file outside the repository>` (`--demo-url`, default http://localhost:4200; `--books-url`, default http://localhost:5180; `--only <screen keys>`). It needs the demo's viewer and Books (the in-memory demo server and the client's dev server, section 16) running.

It opens each of the 17 screens in the demo and in Books, as the screen opens and again after pressing each button that opens something (Edit, Make receipt, Statement, Preview, Record payment, the other reports and so on), and reads every control: headings, buttons, pickers with all their choices in order, fields with their kind, and the column heads of every table. A button the demo's viewer hides (Save as PDF, Save as JPEG) is read too and marked. It writes one table: the control in the demo, how many there are, whether Books has it, and the test file that uses it. Controls that Books has and the demo does not are listed under the table. It exits with an error when a control of the demo is missing in Books.

The table names real people and projects, so it is written outside the repository only.

### 25.2 The statement papers

The demo prints two kinds of statement as a sheet of paper, and Books prints the same sheets:

- **An account** (Accounts, "Preview statement" and its PDF): `statementPapers.service.ts`, `GET /api/books/statement-paper?kind=account&id=&from=&to=&format=json|pdf`. A project account is addressed to the project's client, Nextudio's own accounts to Nextudio. It has the period, the opening and closing balance, one row per line with the balance after it, a row for each fee charged that stays in the account, and the summary.
- **A partner** (Partners, "Statement"): `kind=partner`. Every line the partner took or put in, with the project and the account it was paid from; a line shared between partners says which share it is.
- **A supplier, an employee, a monthly provider, a customer**: `party.service.ts` (25.5).

The screen (`StatementSheet`, `StatementPaper`) and the PDF are drawn from the same rows.

**The whole year of an account.** The admin's workbook has one sheet per account with its whole year as the admin laid it out. The import keeps the sheet as it is (`books_account_sheets`: the rows of cells) when the "Money accounts" sheet names it in its optional column `statement sheet`, and Accounts shows it under "Full <year> statement (locked)". `GET /api/books/reports/account-sheet?account_id=`; `has_sheet` on each account of `GET /api/books/reports/money-accounts`. An account without a sheet does not show the block.

### 25.3 Sentences from the data

No screen holds a name or an amount of its own. What the demo writes as a sentence is put together from the books:

- **Clients' money kept in one of Nextudio's accounts.** A project account can say how much of its money sits in another account and under which short name (`books_accounts.kept_elsewhere`, `kept_in_account_id`, `kept_label`; the import reads the optional columns `kept elsewhere`, `kept in` and `kept label` of "Project accounts"). The Dashboard, Accounts and the account-balances report name each one with its amount ("Less A $X and B $Y kept in the bank").
- **Notes the admin wrote on a screen** (`books_screen_notes`, the optional sheet "Screen notes" with `key` and `text`). Only the keys the screens know are kept: `partners shared lines` and `cash flow accounts`.
- **The reports' notes** (`reportdocs.layout.ts`): the first day a fee was charged, the name of the account in transit, the accounts the cash flow leaves out, and the clients' money inside the bank are read from the lines and the accounts.
- **The Dashboard** names the project accounts that paid Nextudio and the parts of the clients' money from the lines of the year.
- **The general ledger's account picker** lists only the accounts that have a line, each under the name of its latest line (`GET /api/books/reports/ledger-accounts`), as the demo does.

### 25.4 The order of projects, and the pickers

A project has a place in the lists (`books_project_settings.position`): the import gives the projects the order of the "Projects and clients" sheet, and a project added later goes last. `BooksPage` hands the projects to every screen in that order. The pickers of the people screens list, by name, only the projects that have a line with a person (`GET /api/books/projects-with-people`).

Company details keep what the import first wrote (`books_company_details.original`); "Restore the original details" puts them back (`POST /api/books/company/restore`).

### 25.5 Customers, suppliers, employees and projects

- **Suppliers** (`party.service.ts`, `/api/books/people/suppliers`): add (the next free supplier account number), edit (service, phone, email, notes; the name only while nothing in the books is linked to it) and delete (only a supplier added in Books that has no line). The service text of a monthly provider is kept (`books_supplier_details.monthly_service`), with where the card came from (`origin`) and when it was last changed (`edited_at`).
- **Employees** (`/api/books/people/employees`, `books_employee_details`): the code, the status, the start date, the phone and the social security number. Role and status stay empty where the imported books leave them empty. "Add or update an employee": a name already listed updates that employee, a new name adds one. "Pay salary" and "Pay this month" open Money out filled in, as in the demo; nothing is recorded until it is saved there.
- **Customers**: a customer's projects are kept in the order of the customer's card (`books_customer_projects`, with a place per project), so a project can stand on two customers' cards on this screen. The number of customers the imported books brought is kept (`books_settings.wave_customers`) for the sentence above the list.
- **Projects**: the "New project / client" form makes the project, its client and, when ticked, its own account in one step.
- **The statement of a supplier, an employee or a monthly provider** is the demo's paper (`GET /api/books/people/statement`, on the screen and as a PDF).

A supplier, an employee or a customer that came with the imported books, or that has a line, cannot be deleted or renamed; the demo does not offer it either.

### 25.6 Estimates and invoices inside Books

Estimates and invoices are written, shown, printed and sent inside Books (`PaperEditor`, `PaperView`, `papers.service.ts`, `/api/books/papers/...`). Control's own editor is no longer opened from Books. The papers are still Control's `invoices` and `estimates` rows; what only Books shows is kept beside them in `books_paper_details` (one row per paper): the P.O. number, the name of the discount, the notes and the footer, the acceptance page with its four names, the signature, and for an imported paper its previous reference, the note of the list, the date as its source wrote it (a year alone stays a year), the client as written, and whether it is the paper of a fee invoice.

- **The editor**, inline on the screen as in the demo: title, summary, bill to (with "+ New customer"), email, number, P.O./S.O., the two dates, introduction, the project for the books (with "+ New project…"), the items (service, description, quantity, unit price, VAT), a discount in dollars or percent, the totals, the terms, and the acceptance page.
- **The row buttons**: Preview, PDF, JPEG, WhatsApp, Edit, Delete; on an estimate the status picker and "Turn into invoice"; on an invoice "Record payment", which opens Money in filled in. The PDF and the JPEG are made in the browser from the same paper the preview shows (`paperPdf.ts`, with the library `jspdf`).
- **Delete** is offered, as in the demo, only for a paper made in Books that has no payment. Deleting the paper with the last number gives the number back.
- **An imported invoice keeps its own lines**, discount and VAT, also when they do not add up to the total of the books: the list follows the books and the paper follows its lines. Editing it moves the total of the books by the change of the paper's total. (This replaces decision 44.)
- **The fee invoice card** (Projects): the project account, the dates, a discount, "Round down to $5", "Make it official" (the number comes from the invoice series and the invoice is listed among the invoices) and "Pay it", which opens Transfers filled in and moves nothing by itself.

### 25.7 Receipts, Money in, Money out, Transfers and Statements

- **Messages** are written on the screen under the form, as in the demo, not as pop-up notes.
- **Edit and Delete on a line**, with or without a receipt. Edit opens the form on top filled in, with a note and Cancel; saving corrects the line (the old one is reversed, never overwritten) and the line shows "Edited". A receipt made for the line follows it to the corrected line. Delete reverses the line at once and cancels its receipt, which stays listed as cancelled. A line of the imported books asks "Sure? Delete" first and keeps its account. Deleting a line that paid an invoice cancels that payment too, so the invoice is open again.
- **"Make receipt"** on a line of money in, money out or a transfer opens Receipts with the line filled in and fixed; saving only attaches the signed receipt (`POST /api/books/vouchers/for-entries`). Ticked lines can share one combined receipt. A transfer gets a transfer voucher; an edited transfer keeps its voucher (`POST /api/books/entries/:id/replace-move`).
- **The receipt form**: the kind, the project, the type of service (kept on the receipt, `books_vouchers.service`, and it picks the Books category), the lines, a photo of the paper receipt, the two signature pads with "Clear", "Use my saved signature", "Upload signature image" and "Save this as my signature". The saved signature is one per company (`books_settings.saved_signature`, `PUT /api/books/signature`) and is the same one the estimates and invoices use. Only the other party's signature is required. A saved receipt opens with "Save as PDF", "Save as JPEG" and "Send on WhatsApp (JPEG)".
- **The quick dates** of the lists are built from the books: "Since <the day after the imported books end>" and "All <year>", with the sentence that says which lines come from the locked books.
- **A site cost** paid from a project account says what fee it was charged; under the type of the automatic fees each fee is a line of its own that can be taken off alone.
- **Transfers**: the four kinds in one form, "Move to the safe" on a waiting fee, Edit and Delete on a move made in Books. A move of the imported books shows "Locked" and offers only "Make receipt".
- **Statements**: account, file, "Which column is which", "Match with the books", the four tiles, "Add to books" on a line the books do not have (it opens Money in or Money out filled in), and Make receipt and Delete on a line the statement does not have. The last statement matched for the account is checked again when the screen opens.

### 25.8 The year

There is no year picker, as in the demo. The screens show the current year, unless a month of an earlier year is still open: then they show that year (`booksYear` in `format.ts`, from `GET /api/books/calendar`: the lock date, the locked months and the last day of the imported books). So when 2027 starts, the Dashboard, Month close and every "this year" on the other screens keep showing 2026 until December 2026 is locked on Month close; locking it moves every screen to 2027. While an earlier year is shown, "today" on the Dashboard and in Reports is that year's last day.

### 25.9 The three rules kept stricter than the demo

1. **No two invoices have one number.** Of the two invoices the demo holds under one number, the second shows "(2)" after it. At the real import the admin's decision file gives it the next free number (17.2).
2. **No receipt without money behind it.** A receipt is saved with its line or for a line already in the books, and is cancelled when its line is deleted. The one receipt of the demo whose line was deleted there is not loaded.
3. **Nothing dated in a locked period changes**, and the server refuses it: creating, correcting, reversing or replacing a line or a transfer dated on or before the lock date or in a locked month answers 409. A transfer of the imported closed books is refused also when its own date is open.

The parity check counts a control that differs only by the "(2)" of rule 1 as the same control and says so in its table.

### 25.10 New in the API

- `GET /api/books/calendar`, `GET /api/books/project-settings` (with `position`), `GET /api/books/projects-with-people`.
- `GET /api/books/statement-paper`, `GET /api/books/reports/account-sheet`, `GET /api/books/reports/ledger-accounts`; `kept_parts` and `has_sheet` on `GET /api/books/reports/money-accounts`.
- `GET|POST|PUT|DELETE /api/books/people/suppliers`, `GET|POST|DELETE /api/books/people/employees`, `GET /api/books/people/customer-facts`, `GET /api/books/people/statement`.
- `/api/books/papers/...`: `defaults`, `signature`, `invoices` and `estimates` (list, one, add, change, delete), `estimates/:id/status`, `estimates/:id/to-invoice`, `customers`, `fee-card/:id` and `fee-card/:id/official`.
- `POST /api/books/vouchers/for-entries`, `GET /api/books/receipt-form`, `PUT /api/books/signature`, `POST /api/books/entries/:id/replace-move`, `GET /api/books/vouchers/:id/jpeg`, `GET /api/books/vouchers/:id/share`.
- `POST /api/books/company/restore`; `vat_rate` and `original` on the company details.

### 25.11 What this replaces

- **24.5** is settled: the editors, the row buttons, "Make receipt" on a transfer, Edit and Delete on a line with a receipt, the demo's lock wording, the data the demo holds, a project on two customers' cards, and the sentences from the data.
- **Decision 80**: the picker of Nextudio's signature in Settings is gone (the saved signature of the receipt form replaces it), and so are the "Saved statements" card with its buttons and the account a salary is paid from (the salary is saved on Money out).
- **Decision 81**: the server now refuses to reverse a move of the imported closed books.
- **24.6** still stands for what the demo has no screen for (add or rename an account or a category, the numbering of vouchers, the chart of accounts, the fee categories, add or edit a partner, the start date of the books, "Per project"), except the year (25.8).

### 25.12 Decisions made without the admin

84. **An invoice needs a customer.** The demo saves an invoice with an empty "Bill to"; Books refuses it, because an invoice of the app always belongs to a client.
85. **"All N Nextudio accounts"** in the account pickers counts the kinds of account the words name (the safe, the wallets, the banks, the card); the filter itself takes every account of Nextudio, as the demo's does.
86. **A site cost typed in Books** is posted against the client money of the project account, with the fee charged by itself. This is what the demo does with a site cost typed into it, and every figure of every screen is the same (section 26). The forms offer one site-cost category.
87. **A fee taken off a site cost alone** is charged again when that site cost is edited later, as in the demo (section 26.3). Replaces the earlier rule that it stayed off.
88. **"In the books, not on the statement"** lists the lines inside the statement's dates.
89. **The example names in the editors and in the sentence of the Invoices page** are taken from the books (the representative is the last active partner); the demo has them as fixed text.
90. **No screen makes a supplier a monthly provider** any more, as in the demo; the API still can. `/pay-salary` and `/pay-provider` are no longer used by a screen.
91. **Saving an employee** on the Employees screen writes the role, the salary and the status into the app's own employee record.
92. **The photo reader of the receipt form** ("Read it and fill the form") shows only when a photo is attached and the company's reader is switched on.
93. **The types of service of the receipt form** and the Books category each one picks are the demo's own fixed list; a service picks its category only when the books have a category of that name.
94. **A new supplier or employee** takes the number after the highest one in use. While nobody has a number yet, a new one gets none.
95. **The previous number of an invoice renumbered at the import** is no longer shown on the Invoices list of Books (the list shows the older reference the way the demo does); Control's own list and invoice page still show it.
96. **The general ledger opens on Nextudio's first money account** when it has a line, and on all accounts when it has none.

### 25.13 Tests

- `run-books-words-test.cjs`: the words that come from the data (25.2 to 25.4, 25.8's calendar).
- `run-books-screens-a-test.cjs` (Estimates, Invoices, the fee invoice card), `run-books-screens-b-test.cjs` (Receipts, Money in, Money out, Transfers, Statements, and rule 3 on the server) and `run-books-screens-c-test.cjs` (Customers, Suppliers, Employees, Projects): each drives its screens in a real browser on invented data.
- `run-books-ui-test.cjs`: the frame, every section, the Dashboard, Reports, Accounts, Partners, Settings, Month close and the year rule.
- The browser tests copy the built client into `server/public` and delete it when they end: run them one after the other.
- The parity check (25.1) and the figure check (23.4) read the admin's own demo and are run by hand; their results are written outside the repository.

## 26. A site cost typed in Books is the demo's site cost (25 Dec 2026)

A site cost typed on Money out, paid from a project's own account, must do to every screen and every report what the same site cost typed into the admin's demo does: the same postings, the same fee, the same figures on the Dashboard, Money out, Transfers, Projects, Suppliers, Accounts, Invoices (the fee invoice card), the six reports and Month close. And the same when it is edited, and when it is deleted.

### 26.1 The proof: four comparisons in the figure check

`run-books-demo-check.cjs` (23.4) now compares every figure of every screen four times:

1. **As the books are.**
2. **After the same site cost is typed into both.** In the demo the check fills the page's own Money out form and presses Save (the first project account of the "From account" picker, its project, the site-cost type, the first supplier, today, 1,000). In Books it sends what the Money out screen sends for the same choices. It also finds the accounts whose ledger grew in the demo and compares the general ledger of each of them row by row: the two post to the same accounts.
3. **After the amount is changed in both** (Edit, to one and a half times the amount). The fee must follow.
4. **After the site cost is deleted in both.** Every figure must be as it was in the first comparison.

Both lines live in memory only. The check ends with an error while any figure of any of the four differs.

The same site cost was also typed in a real browser into the demo's viewer and into Books' Money out screen, and the text of every screen and of the six reports compared before and after: every line the site cost changes in the demo changes the same way in Books. The screenshots of both are outside the repository.

### 26.2 What was changed in Books

The postings were already the same (the project's account against the client money held, and the fee as income against the client money held, with no cash moved). Three figures and two lists were not:

- **Projects, "New entries".** The fee of a site cost typed in Books sits inside the site cost's own entry; the imported books keep it as a line of its own. The column now counts both.
- **Month close, "Lines".** The fee counts as a line of its own, as in the demo: a site cost with a fee is two lines of the month.
- **An edited or deleted line shows as the books stand now.** Books never overwrites a line: an edit reverses the line and posts the new version, a delete reverses it. The reversed line and its reversal stay in the database, and the list of corrections still has them, but the Accounts screen, the general ledger, the account statements, the whole-year sheet and the cash flow no longer list them, as the demo lists nothing of a line that was changed or deleted. The two sit on the same date and cancel each other, so no balance changes. `GET /api/books/reports/account-statement` takes `live_only=1` for this (the screens send it); without it the statement still lists every line.
- **Accounts, "In" and "Out".** They already left reversed lines out; they now read the same statement as the rest.

### 26.3 The fee when a site cost is edited

In the demo an edited site cost is charged its fee again, at the rate its project account has on the day of the edit. Books now does the same for a site cost typed in Books:

- the rate is the project's rate today, not the rate the line was first charged at;
- a fee that was taken off on its own is charged again by the edit.

Undoing a correction (API only, no screen) still puts the line back as it was, at the rate it had. The fee lines of the imported books are not touched by this: an edited imported site cost keeps the rate of its own fee line, as before.

### 26.4 Found in the demo: its reports go stale after an edit

The demo keeps the ledger it worked out and only works it out again when the number of its lines changes. An edit keeps the number of lines the same, so after an edit the demo's six reports and the "Nextudio fees" tile still show the old amount until another line is added or deleted, or the page is opened again. Its lists, the Accounts screen and the project figures are right at once. Books does not copy this: it always shows the books as they stand. The check makes the demo work its ledger out again after the edit, as opening the page again would, and then every figure agrees. For the admin to know.

### 26.5 Tests

- `run-books-site-cost-test.cjs`: invented data. A site cost typed in Books charges its fee, the fee is a line of the month and a new entry of the project; after an edit the fee follows, also at a rate changed since, and a fee taken off comes back; after an edit and after a delete the account, the accounts list and the general ledger show the books as they stand, and the reversed lines are still kept.
- `run-books-fees-test.cjs`: the corrected site cost is charged at the project's rate of the day.
- The four browser tests now run their browser on the harness's clock (UTC): run just after local midnight, the browser and the harness were on two different days and two checks of dates failed.
- The figure check (26.1) is run by hand against the admin's demo; its result is written outside the repository.

## 27. The real import reads the demo itself, and the STAGE 2 runbook (26 Dec 2026)

Until now the real import script read the export file. The in-memory demo of section 23 reads the admin's demo itself, which is newer and holds more (its receipts, its numbering, Petty cash). The live Books must be loaded from exactly what the in-memory demo loads, so the script now takes the same source.

### 27.1 `import-books --demo-live <folder>`

- **One loader.** The script opens the demo folder with `tools/test-harness/books-demo-live.cjs`, the loader the in-memory demo and the figure check use. It asks the page for the sheets, the saved receipts, the next invoice and estimate numbers, and the lock date (the day before the demo's open books start). `--locked-through` may still give another date. The folder needs jsdom installed inside it (`npm i jsdom@24`), never in the repository; the script refuses a folder inside the repository.
- **One source.** `--export` and `--demo-live` together are refused.
- **Same safety.** Without `--apply` everything is loaded and checked inside one transaction that is rolled back. With `--apply` it is all or nothing. A second load with the same label is refused. `--check` reads only.
- **What only the demo holds is loaded in the same transaction** (`import/extras.ts`): the receipts and payment vouchers saved in the demo, with their own numbers; the series of those numbers; the demo's saved signature; and where the numbers of new invoices and estimates go on. The in-memory demo used to do this after the import, in its own steps; it now calls the same code.
- **Strict, as before.** The project map and the client map are required, and a line that still says ASK or PENDING stops the script before anything is read. The invoice numbers file is applied (no two invoices with one number). The ledger decisions file is not given: the demo wins (section 23).
- **Employees the app does not have** stop the import, as before, unless `--add-missing-employees` is given: then each is added with the role and salary the demo's card says (nothing, for most).
- **Other spellings.** The names file (`--map`) may now name suppliers as well as employees: `{ "employees": { "name in the demo": "name in the app" }, "suppliers": { ... } }`. A supplier named there is the app's supplier, never a second one. Two suppliers of the demo cannot be one supplier of the app, and a name the app does not have stops the import.
- **Books is never switched on by the import.** `--apply` locks the history and sets the archive date of Site Accounts, which only takes effect once `books_enabled` is on (decision 2 of section 12).

### 27.2 The figure check on the company's own Books

`import-books --demo-live <folder> --check` first compares the books with their source (as `--check` always did), then compares every figure on every screen of the demo with Books' own figure: the same comparison as `run-books-demo-check.cjs`, whose core now lives in `tools/test-harness/books-figure-check.cjs`.

- It reads Books through Books' own API, served by a small server inside the script (`import/readOnlyServer.ts`): on 127.0.0.1 only, GET only, no login and no session written, closed when the check ends. It works while Books is still switched off for the company.
- It prints how many figures match per screen and lists every one that does not. `--figures-out <file>` saves the comparison (outside the repository), `--all-figures` prints every figure.
- A dry run cannot be compared this way: its books are rolled back before anything could read them. The comparison belongs to `--check`, after `--apply`. What it will say is known beforehand from the rehearsal (27.4).
- Figures that differ do not change the exit code: on a live company the app's own data is in Books too (27.5). The exit code says whether the books equal their source.
- The site cost steps of section 26 are not run on a real company: they would write.

### 27.3 The backup and restore scripts

The same-day undo is a restore of that day's backup. Rehearsing it showed that `restore` could not load a backup of the current database. Fixed in `server/src/scripts/restore.ts` (a script of the app, not of Books):

- **Tables that point at each other in a circle** (logins, employees and members): the order of loading now puts a table after the tables its required links point to, and fills the optional links afterwards. A link is required when its column cannot be empty or a CHECK rule of its table reads it.
- **Rows the database adds by itself** (the standard site divisions of a new company, the site fund of a new project) were added a second time. The user triggers are off while the rows are loaded and on again before the transaction ends. The same applies to Books' own guards, which would refuse the wipe of locked books.
- **A table without an `id`** stopped the reset of the counters.

With `--wipe` the backup must have the same tables as the database: make the backup after `npm run migrate`, not before.

### 27.4 The rehearsal on a copy of the live database

`run-books-live-copy-test.cjs --backup <file>` restores a backup file into the in-memory database with the real restore script, applies the migrations that database did not have yet, and then runs the real script as the runbook does: dry run, backup, `--apply`, `--check`, and the undo. Nothing real is reached: `server/.env` is not read and a backup inside the repository is refused.

Run on the backup of 25 December with the maps of 27.6:

- **All 18 steps pass.** The dry run changes no row of any table. `--apply` loads the books; a second one is refused. `--check` says the books equal their source and changes no row. No row of the app is gone and no row of Site Accounts is changed. The undo gives back every table exactly as it was.
- **2,887 of 2,913 figures match the demo.** The 26 that do not are all explained by what the app already holds (27.5).

Run again after the admin's answers of 26 December (section 28): all 23 steps pass and 2,898 of 2,909 figures match.

### 27.5 Why the live Books cannot equal the demo in every figure yet

The demo starts from an empty company. The live company already has data of its own, and some of it is the same thing as something in the demo:

| What differs | Figures | Why |
|---|---|---|
| Invoices the app already has | 15 | Three invoices of the demo are already in the app under another number, with their payments. The import cannot know they are the same, so each is in Books twice: still to collect (three places), three customers' invoiced, paid and still to pay, and three open invoices only Books lists. |
| The shared invoice number | 3 | Safety rule: the second invoice of the shared number gets the next free number. The next invoice number is then one higher than the demo's. |
| Monthly salaries | 4 | The app knows the salary of three employees; the demo's cards are empty. What the app says about an employee is never changed. |
| The app's own estimates | 2 | The demo has no estimates. The app's are listed and counted. |
| Number of suppliers | 1 | The app has suppliers the demo does not list. Some are other spellings of a demo supplier (27.6). |
| One receipt | 1 | Safety rule: the demo keeps a receipt whose line was deleted; Books makes no receipt without a line. |

The first row is the one that changes money figures. It needs the admin's decision (which of the two copies stays, and under which number) before the live import; the script does not choose.

The admin has since decided it (section 28): the first row is gone, and 11 figures remain.

### 27.6 The maps for the demo's data

The client map and the project map of section 18 were built on the export, whose customer cards were spelled differently. Both were rebuilt for the demo's customer list (the old ones are kept beside them). They stay outside the repository.

- **Client map:** one line per customer card. A card is the app's client when the admin said so, when the map of 23 December had settled it for the same card code, or when the names are the same; otherwise it is created. The app's clients that have no card are not in the map, so they stay untouched. A client added to the app after the old map was built, which holds a project one card names, is left as an ASK line: the import stops on it until it is answered.
- **A project on two cards** has its `project_client` line with the admin's answer. The import never changes the client of a project the app already has, so for such a project the answer only settles the question; the project stays with the client the app gives it, which is also the one the demo shows.
- **Project map:** the lines the demo's data still uses, the two official projects the files never name, and a project added to the app since. The one line that waited for the admin named a spelling only the export used; it is gone.
- **Names file:** empty until the admin confirms which employees and suppliers the app spells otherwise.
- **Since the admin's answers of 26 December** (section 28) the client map has no open line, the names file names the one employee the app spells otherwise, and no supplier is merged.

### 27.7 Runbook: STAGE 2, on the live database

**This is run by the owner, by hand, on the live database. It is never run by a script, a test or an assistant.** Every command is PowerShell. Two folders are used:

```powershell
$main  = "$env:USERPROFILE\OneDrive\Desktop\Nextudio-client"     # the main folder of the repository
$files = "$env:USERPROFILE\OneDrive\Desktop\books-import"        # the admin's files, outside the repository
```

**Before the day**

1. Every open question is answered (section 28): the client map has no ASK line, the names file names the employee the app spells otherwise, and the invoice numbers file names, in its `app_invoice` column, the app's invoice of each invoice both have.
2. `$files\demo-live` is the demo as it is now. If anything was typed into the demo after the folder was pulled, pull it again (its README says how) and run `npm i jsdom@24` inside it. From the pull on, nobody types into the demo.
3. Nobody enters anything in Control or Site Accounts from step 4 until step 9 is done. The undo of step 10 brings back the backup of step 4: anything entered after it would be lost.

**Step 1. The new code: merge, push, install, build**

```powershell
cd $main
git status                          # must say "On branch main"; note what it lists as changed
git fetch origin
git merge origin/FEAT-08-books      # the new import code
git push origin main
cd $main\server
npm install
npm run build
cd $main\client
npm install
npm run build
```

If `git merge` refuses because of local changes, stop: do not force it.

**Step 2. The migration**

```powershell
cd $main\server
npm run migrate:status              # lists what the live database does not have yet
npm run migrate                     # applies only those
Copy-Item "$main\supabase\migrations\20261226000000_books.sql" "$main\deploy\godaddy\migrations\"
```

The Books migration adds tables and columns and changes no existing row. After it Books is still off for the company.

**Step 3. Optional: the rehearsal on today's data**

In a new terminal that has no `DATABASE_URL` set. It runs in memory and reaches nothing real.

```powershell
cd $main\server
npm run backup -- "$files\rehearsal-backup.json"     # outside the repository: the rehearsal refuses a backup inside it
cd $main
node server/tools/test-harness/run-books-live-copy-test.cjs --backup "$files\rehearsal-backup.json" --add-missing-employees --rename-projects --cancelled-by "<your login email>" --out "$files\rehearsal-figures.json"
```

The backup reads the live database; the rehearsal itself never does. It must end with "All 23 checks passed", and its list of figures that differ is the list to expect in step 7. Its dry run also prints the payments of the app that the import will cancel (28.2): that is the list to expect in step 5.

**Step 4. The backup**

```powershell
cd $main\server
npm run backup                      # after the migration, never before
npm run restore -- "backups\<the file it printed>" --dry-run     # proves the file can be read; changes nothing
```

Write the file name down: it is the undo.

**Step 5. The dry run**

```powershell
cd $main\server
$import = @('--org', 'Nextudio', '--demo-live', "$files\demo-live", '--project-map', "$files\project-map.csv", '--client-map', "$files\client-map.csv", '--invoice-numbers', "$files\invoice-numbers.csv", '--workbook', "$files\nextudio-2026-final.xlsx", '--map', "$files\names.json", '--rename-projects', '--add-missing-employees', '--cancelled-by', '<your login email>')
node dist/scripts/import-books.js @import
```

`--add-missing-employees` adds the employees the app lacks, by name only (the admin's answer). `--cancelled-by` is the login email of the admin in whose name the app's replaced payments are cancelled (28.2): put your own in place of `<your login email>`. The dry run takes minutes: it loads everything, checks it, and rolls it back.

**Safe to apply** looks like this, all of it:

- the first lines say "Trying (nothing will be changed)", the company, the demo folder and the lock date (the last day of the last month the demo has locked);
- every line under "Checks (source / books)" starts with `OK`; there is no `FAIL`;
- there is no "problem(s)" block and no "is not ready";
- "Invoices the app already has" lists each invoice both have, with the number it takes, its total, what was paid and how many of the app's payments stay;
- "Payments of the app that --apply will CANCEL" lists every payment that will be cancelled, each with its date, amount, invoice, client and receipt. **Read this list line by line: it must be exactly the list the admin agreed to.** A payment on it that should stay, or one missing from it, is a reason to stop;
- "Receipts of the demo" says how many were made and how many were not, as in the rehearsal;
- the last line is "Everything checks out. Nothing was changed; run again with --apply to load it."

Read the notes too. Each says something the import decided from the files (a project renamed, an employee added, an invoice renumbered, a receipt not made). Anything surprising there is a reason to stop.

**Not safe:** any problem, any `FAIL`, an error, or a last line "Nothing was changed." Fix the file it names and run the dry run again. Nothing was written.

**Step 6. The import**

```powershell
node dist/scripts/import-books.js @import --apply
```

It prints the same two lists, now saying "Payments of the app CANCELLED", and ends with "Loaded. ... The history is locked and Site Accounts is archived." If it stops for any reason, nothing was kept and no payment was cancelled. Do not run it a second time after it loaded: it would be refused.

**Step 7. The check**

```powershell
node dist/scripts/import-books.js @import --check --figures-out "$files\live-figures.json"
```

It must say "The books equal their source." Then it prints, screen by screen, how many figures match the demo, and lists those that do not. That list must be the list of the rehearsal (28.4). A figure that differs and is not on that list is a reason to undo (step 10).

**Step 8. The new version on the live site, and Books switched on**

1. Put the new version on the live site as `docs/DEPLOY-GODADDY.md` section 6 says (`npm run package` from `$main`, upload, Run NPM Install, Restart). The migration is already applied.
2. Switch Books on, in the Supabase SQL editor:

```sql
select id, name, books_enabled, books_locked_through, site_accounts_archived_at from organizations;
update organizations set books_enabled = true where name = 'Nextudio';
```

From that moment the admins see Books, the Site Accounts pages leave the menu, and the Site Accounts API only reads (it is archived, not removed). Employees see no Books.

**Step 9. Checks on the live site**

Open the demo viewer beside it (`node "$files\demo-live\serve-demo.cjs"`, port 4200).

- Log in as an admin: the Books button is in the sidebar footer, and Books opens on the Dashboard.
- Dashboard: the tiles and the twelve months equal the demo's.
- Money in, Money out, Transfers: December's lines are there; a line dated in a locked month shows "Locked".
- Accounts: the six accounts and the project accounts have the demo's balances.
- Month close: locked through the month the import said.
- Receipts: the demo's receipts, with their numbers.
- Invoices: the next invoice number; each invoice both had is there once, under the number the dry run gave it, with the demo's total and paid amount.
- Control, Payments and Receipts: the payments the import cancelled, and their receipts, show as cancelled with the reason "Replaced by the admin's books". The other payments and receipts are as before.
- Reports: open each of the six.
- Site Accounts: its pages are gone from the menu; nothing can be saved there.
- Log in as an employee: no Books button, and `/books` does not open.
- Control: clients, projects, estimates and invoices open as before. The clients, projects, suppliers and employees the import added are there.

Then people may work again.

**Step 10. Same-day undo**

Two levels. Use the first when something only looks wrong; the second only when the import itself must go.

- **Switch Books off** (nothing is lost, takes effect at once):

```sql
update organizations set books_enabled = false where name = 'Nextudio';
```

Site Accounts is back in the menu and can be written again, because the archive only counts while Books is on. The imported books stay in the database, unused.

- **Restore the backup of step 4** (everything goes back to that moment):

```powershell
cd $main\server
npm run restore -- "backups\<the file of step 4>" --wipe --confirm=YES
npm run check
```

It deletes everything and loads the backup: the imported books, and the clients, projects, suppliers and employees the import added, are gone, and so is anything entered since step 4. The invoices both had are the app's own again, with their old numbers, lines and totals, and the cancelled payments and receipts are active again. Everyone is logged out. Only do it the same day, and only if nothing that must be kept was entered since. It was rehearsed on the copy (27.4): every table came back exactly as it was. Supabase keeps its own daily backups as a second net.

The migration is not undone by either: its tables stay, empty, and do no harm with Books off.

### 27.8 Decisions made without the admin

1. **The figure comparison is part of `--check`, not of the dry run** (27.2). The rehearsal on a copy says beforehand what it will show.
2. **Figures that differ do not fail `--check`.** They are listed and counted. Two differ by rule, and a live company has data of its own.
3. **Receipts made by the import are saved by no user.** The in-memory demo saves them as its seeded admin.
4. **`--add-missing-employees` adds an employee as the demo's card has it**, which for most is a name only: no role, no salary, no login.
5. **The restore script was changed** (27.3). It is the app's script, used for every restore, not only for Books.
6. **The import does not change the client of a project the app already has**, also when the client map says which customer the project belongs to (27.6).
7. **An app client added since the old map was built is asked about**, not matched by its likeness to a card.

### 27.9 Tests

- `run-books-live-import-test.cjs` (new, invented data, 38 checks; 49 since section 28): the script itself, run as the runbook runs it. What it refuses before anything is read; a missing employee with and without `--add-missing-employees`; a supplier under another spelling; the demo's receipts, series, signature and numbering in the same transaction; Books left off; the read-only server; and the backup and restore scripts giving back the database exactly as it was.
- `run-books-live-copy-test.cjs` (new): the rehearsal of 27.4. It needs a backup file and the admin's files, all outside the repository, so it is run by hand.
- `books-figure-check.cjs` (new): the comparison core, shared by `run-books-demo-check.cjs` and the script.

## 28. The admin's answers of 26 December: one invoice where both have it, and the payments the books replace

The rehearsal of 27.4 left five questions. The admin answered them, and the import now carries the answers. The files that hold them stay outside the repository.

### 28.1 The answers

| Question | Answer | Where it is kept |
|---|---|---|
| A client added to the app since the old map | The same client as the customer card | client map: the line is now `map` |
| An employee the app spells otherwise | The same employee | names file, under "employees" |
| Two employees the app does not have | The import adds them, by name only | `--add-missing-employees` |
| Three invoices that are in the app and in the demo | One invoice each; the demo's version wins | invoice numbers file, column `app_invoice` |
| Suppliers of the app the demo does not list | They stay separate suppliers; nothing is merged | names file: "suppliers" stays empty |

### 28.2 An invoice both have (`import/invoices.ts`)

The invoice numbers file has a new, optional column `app_invoice`: on the line of an invoice of the books, the number of the app's own invoice that is the same invoice. The import never pairs two invoices by itself.

- **One invoice, the app's own row.** The app's invoice is not deleted and no second invoice is made. It takes the books' number, date, client, project, lines, discount, VAT, total and notes, and its own number becomes its previous number. Its lines are replaced by the books' lines. Its links in the app stay: the estimate it came from, the project made from it, its payments and its receipts. It gets the same details row beside it as every imported invoice, so Books lists and prints it like the demo.
- **With the shared-number rule.** When the invoice is also the one that does not keep a shared number, it gets the next free number of the series, as the admin decided on 23 December, on the same row.
- **What was paid** is what the books say. The app's payments on the invoice:
  - *add up to no more than the books say was paid:* they stay, with their receipts. They count as that much of what was paid, and only the rest is kept as "paid before the app", so nothing is counted twice.
  - *the books say nothing was paid:* every payment of the app on it is cancelled, never deleted, with the reason "Replaced by the admin's books". A payment with a receipt is cancelled the way the app does it: the receipt first, with the same reason, then the payment. If the payment had an entry in Books, that entry would be reversed in the same step.
  - *add up to more than the books say, and the books do say something was paid:* the import stops. Which payment goes is the admin's decision, made in the app first.
- **Who cancels.** The database does not accept a cancelled payment without the user who cancelled it. `--cancelled-by <login email>` names that user, who must belong to the company. Without it, an import that has a payment to cancel stops, after listing the payments.
- **Listed before anything changes.** The dry run prints "Invoices the app already has", one line each, and "Payments of the app that --apply will CANCEL", one line per payment: its id, date, amount, reason, invoice, client and receipt. `--apply` prints the same list as done.
- **Refused:** an `app_invoice` the app does not have; one invoice of the app named on two lines; a line that names no invoice of the books, or more than one; the number the invoice is to take already used by another invoice of the app.
- **The checks** ("still to collect on each invoice", "still to pay per customer") now count, on such an invoice, the app's payments that were already there at the import. A payment recorded after the import still never makes them differ; cancelling one of the kept payments later does, and should.

### 28.3 What the import still does not touch

- The app's suppliers that the demo does not list: untouched, as the admin answered.
- The app's estimates, and the monthly salary the app knows of an employee: untouched. The import erases nothing of the app.
- The app's payments on an invoice both have, when they agree with the books: untouched.

### 28.4 The rehearsal after the answers

Run on the backup of 25 December, with the admin's files as they are after the answers:

- **All 23 steps pass.** New steps: without `--cancelled-by` the dry run lists the payments, stops and changes nothing; the dry run lists every payment `--apply` will cancel; each invoice both have is one invoice, on the app's own row; `--apply` cancels exactly the listed payments, each with its receipt, with the admin's reason, and deletes none; no other payment or receipt changes. The undo still gives back every table exactly as it was, the cancelled payments and receipts included.
- **2,898 of 2,909 figures match the demo.** The 11 that do not:

| What differs | Figures | Why |
|---|---|---|
| The shared invoice number | 3 | Safety rule: the invoice that does not keep the number has the next free number, and the next invoice number is one higher than the demo's. |
| One receipt | 1 | Safety rule: the demo keeps a receipt whose line was deleted; Books makes no receipt without a line. |
| Number of suppliers | 1 | The admin's answer: the app's own suppliers stay, so Books counts them with the demo's. |
| Monthly salaries | 4 | The app knows the salary of three employees; the demo's cards are empty. The import erases nothing of the app. |
| The app's own estimates | 2 | The demo has no estimates. The app's are listed and counted. |

The last two rows are not safety rules. They could only be made equal by erasing the salaries or the estimates the app holds, which the import does not do; that is the owner's decision.

### 28.5 Tests

- `run-books-live-import-test.cjs` (invented data, 49 checks): an invoice both have with payments that agree, and one with a payment the books do not have and its receipt; the refusals of 28.2; the lists the dry run and `--apply` print.
- `run-books-live-copy-test.cjs`: the five new steps of 28.4. Without `--cancelled-by` it names the first owner of the company in the copy; the real import never picks a user by itself.

## 29. FEAT-09: construction divisions (27 December)

The admin's demo sorts the site costs paid from some project accounts by construction division (the MasterFormat numbers). Books now does the same, the same way.

### 29.1 What the demo does, and Books with it

- **21 divisions**, 01 General requirements to 33 External utilities (`divisions.ts`, the demo's list as it is).
- **Only some project accounts are sorted by division.** The demo names them in its code; there is no rule that tells them from the others.
- **Money out has a picker "Division (site costs)"**, between "Paid to" and the amount, with "None (not a site cost)" first. It fills itself when the account, the category or who is picked: another account or another payee replaces what is shown, another category only fills an empty picker, an answer of "none" never replaces a division, and an account that is not sorted empties it. A site cost from a sorted account is not saved without a division: "Pick the division this payment is for (for example Div 09 Finishes)."
- **A payment nobody gave a division is given one when it is shown, and never stored**: the service on the supplier's card first, then the words of the line (its description, its type, who was paid, the service) against the demo's list of words in the demo's order, then 01. A payment to a main contractor, whose work spans the divisions, is left "Not assigned" instead of 01, unless a word of the line gives a division.
- **Edit sets or corrects the division of a line**, a line of the imported closed books included. On such a line the form opens with the division the line is shown under, and whatever is saved is kept, "None" too (the line is then not worked out again). On a line typed afterwards "None" is the same as never chosen.
- **Two tables.** "Site costs by division, all projects" on Projects: one row per division with one column per sorted account, the number of payments and the total, "Not assigned" last, a total row. "Cost by division · <account>" on Accounts, above a sorted account: the same without the account columns. A division opens on its payments (date, account, paid to · description, amount). Both are of the whole books, whatever dates the screen shows. A payment without a division is listed (as "Not assigned") only when it is a site cost by its type, or was typed under the contractor's name.

### 29.2 Where it is kept

`20261227000000_books_divisions.sql` adds three nullable columns and nothing else, so nothing is imported again:

| Column | Holds |
|---|---|
| `books_entries.division` | null: never chosen (worked out when shown). `''`: "None", saved on a line of the closed books. `'09'`: the division chosen. |
| `books_accounts.by_division` | true on a project's own account whose site costs are sorted by division. |
| `books_settings.division_unassigned` | the names (separated by commas) of who is left "Not assigned". |

**Which accounts are sorted and who is left unassigned are the company's data, not code.** In the demo both are written in the page's code, with the real ids and the real name. The repository holds no real data, and the tests run on invented companies, so Books keeps the two facts in the database and reads them there. The list of divisions, the services and the words are the rule itself and are in `divisions.ts`.

A posted entry is never changed in place (the database refuses it), so a division is written only when a line is posted: when it is typed, or by Edit, which reverses the line and posts the corrected one.

### 29.3 The API

- `GET /api/books/divisions`: the 21 divisions with their labels.
- `GET /api/books/divisions/guess`: what the form shows. With `entry_id`, the division a line is shown under (chosen or worked out). Otherwise the division worked out for the account, category and payee picked.
- `GET /api/books/reports/divisions[?account_id=]`: the table, for every sorted account or for one. Live lines only: an edited or deleted payment is listed as the books stand now.
- `POST /api/books/money-out` and `POST /api/books/entries/:id/correct` take `division`. It is kept only on a payment from a sorted account; a code that is not one of the 21 is refused.

All three are for the admin, as the rest of Books.

### 29.4 The import, and books that are already loaded

The import reads three optional things and the demo loader (`books-demo-live.cjs`) writes them from the running page: the column "by division" of "Project accounts" (the page's own list of sorted accounts), the fact "division unassigned" of "Source facts" (found by asking the page's own rule about every word of those accounts' lines: the one it answers "no division" for, where any other word gets 01), and the column "division" of the "General ledger" (a division somebody chose in the demo).

**Books that were loaded before this exist need these facts once.** After the migration:

```powershell
cd "$main\server"
node dist/scripts/import-books.js --org "<organization>" --demo-live "$files\demo-live" --divisions --map "$files\names.json"           # says what it would write
node dist/scripts/import-books.js --org "<organization>" --demo-live "$files\demo-live" --divisions --map "$files\names.json" --apply   # writes it
```

It writes which accounts are sorted, who is left unassigned, and the service of the supplier cards that say none (29.8), and nothing else: no line of the books is read or written, and run again it has nothing to write. It stops, writing nothing, when the source names a sorted account the books do not have. `--map` is the names file of the import: it says how the app spells a supplier the source spells otherwise. Like the import, this is run by the owner, never by a script, a test or an assistant.

### 29.5 Found on the way: Edit failed on every line that came with the import

Setting a division on a line of the closed books goes through Edit, and Edit answered "Failed to correct the line" for every line whose import says how its books read it (which is every line the demo loader brings). The corrected line carried the type its books gave it in `import_source`, without `import_batch_id`, and the database keeps those two together (`books_entries_import_fields_together`). No test had edited such a line: the invented export of the older tests does not say how its books read their lines.

- `20261226120000_books_corrected_line_type.sql` adds one nullable column, `books_entries.source_type`. The corrected version of an imported line keeps its type there; it is not a row of the import any more, so it has no `import_source`. `sourceTypeOf` (in `books.shared.ts`) is now the one place that reads the type of an imported line, loaded or corrected.
- The same edit would then have charged an imported site cost its fee twice: once inside the corrected entry, at the project's rate of the day, and once more as the fee line of its own that the imported books keep. The corrected site cost is now charged none inside its own entry when it has such a fee line; that line is charged again on the new amount, at its own rate, as 26.3 says.

This fix is a commit of its own, before the divisions.

### 29.6 Where Books cannot follow, or may differ

- **A line of a locked month has the division that is worked out, and cannot be given another.** The demo is the same (it only edits a line dated on or after the first open day), and in Books the database refuses any change in a locked period. To correct the division of such a line the month has to be opened again.
- **The supplier's service is the one on the supplier's card in the app.** A supplier the app already had before the import keeps its own card. Where that card says no service, the source's is written on it (29.8). Where it says another service than the source's, it is kept, so such a payment can land in another division than in the demo; the import and `--divisions` list every such card.
- **A new project account is not sorted by division until somebody says so.** There is no screen for it yet: the demo has none either (the accounts are in its code).

### 29.7 Checks and tests

- The figure check (`books-figure-check.cjs`) reads the two tables of the demo and compares every cell with `GET /api/books/reports/divisions`. `run-books-demo-check.cjs` also types its site cost with the division each form picked by itself, and compares the two.
- `run-books-divisions-test.cjs` (invented data): the rule, the import's facts, `--divisions`, Money out, the two tables, Edit, a locked line, another company, an employee.
- `run-books-divisions-ui-test.cjs` (invented data, a real browser): the two tables with their click-through, the picker and its filling, the message, Edit on a typed line and on a line of the closed books.
- `run-books-source-test.cjs`: Edit on a line that came with the import keeps its type, and its fee is charged once.

### 29.8 The service of a supplier the app already had (27 Dec 2026)

On the live books the first check after `--divisions` showed every account's total equal to the demo's, and site costs in other divisions than the demo's. One cause explained every line: the suppliers the app already had before the books were loaded had no service on their card. The import adds a supplier with the source's service, and leaves the card of a supplier the app already has as it is; of that card it filled the phone and the note when the app had none, and not the service. The rule reads the service first, so those payments went by their words, or to 01.

- **The import** now writes the source's service on a card that says none, as it does for the phone and the note. A service the card already says is never changed.
- **`import-books --divisions`** does the same for books that are already loaded (`fillSupplierServices` in `import/divisions.ts`, used by both). It lists every card it fills, with the service. A card that keeps a service of its own which is not the source's is listed too, and left: it is the admin's to change, on the supplier's card.
- It writes the table of suppliers and no other: no line of the books, no account, no setting. A card is matched by its name, or through the names file for a supplier the app spells otherwise. A supplier of the source that the app does not have is not added.
- Nothing is stored on a line: the division of a payment is still worked out when it is shown, so it follows the card from then on, also when the admin changes the service on the card later. The demo does the same with its own cards.
