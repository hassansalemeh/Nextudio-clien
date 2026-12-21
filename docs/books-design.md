# Books — design (Phase 0)

Status: **draft, not approved**. Written against `origin/main` in the `FEAT-08-books` worktree. No backend/frontend code written yet — this is the design and open-questions document called for by Phase 0.

## 0. Goal and scope

Books is a new, proper double-entry accounting module. It will eventually **replace** Site Accounts as the system of record for company and project money. Per the latest instruction:

- The source of truth for opening/2026 history is the admin's reconciled Excel workbook (`2026-books.xlsx`, kept outside the repo), **not** Site Accounts' own data, which is considered wrong and must not be migrated.
- Site Accounts is **not deleted or broken**. It keeps working exactly as today for any organization with `books_enabled = false` (the default). The moment an organization's `books_enabled` is turned on, that organization's Site Accounts becomes **archived**: hidden from navigation and read-only (writes blocked), but its data and code stay in place, untouched, for reference. No Site Accounts table or route is removed in this branch.
- Everything is per-organization and Admin-only, following the codebase's existing conventions throughout.

## 1. What already exists — and a finding that changes the plan

Research across the codebase turned up two pieces of prior art that are directly relevant and must shape (not be ignored by) this design:

1. **A full double-entry accounting module was already built, then deliberately removed.** Commits `0442360` → `aac0548` → `3500e88` → `18b7b0c` (all ancestors of current `main`) built `accounting_books/accounts/cash_accounts/counterparties/accounting_transactions/accounting_journal_entries(+lines)/accounting_audit_log` (11 tables), a centralized posting service, a reversal-not-edit correction pattern, non-shared per-project ledger accounts, a payable-mapping pattern (Dr cost / Cr payable), opening balances posted against an Opening Balance Equity account (never a raw balance column), a legacy importer, and a full `/accounting` frontend. Commit `18b7b0c` ("Remove the Accounting module") deleted all of it and migration `20261022000000_decommission_accounting.sql` dropped every table in production. **The commit message gives no reason.** This is now open question OQ-1 below — we should not silently repeat whatever made the admin remove it, nor silently assume the removal was unrelated to this new effort.
2. **A lighter single-entry replacement was built two days later, then abandoned.** Migration `20261024000000_money_movements.sql` added `money_locations` (company accounts + one site-fund account per project — i.e. exactly demo feature #1), `categories` (direction in/out, exactly demo feature #3's category concept) and `money_movements` (a flat, non-double-entry ledger linking almost everything). These tables are still in `schema.prisma` and production today, but **dead**: no route/service/repository touches them except a project-delete FK-safety check. The feature that actually shipped as "Site Accounts" (from `20261216000000` on) uses a third, different, simpler schema instead.

**Decision for this design:** build genuinely new tables, prefixed `books_`, rather than reviving `money_movements`/`money_locations`/`categories` (which have no double-entry invariant and no account-code concept) or restoring the deleted `accounting_*` schema verbatim. We do borrow two good patterns from the deleted module: reversal-not-edit corrections, and posting opening balances against an Opening Balance Equity account instead of a raw balance column. This choice is flagged as OQ-2 — it should be confirmed with the admin given OQ-1 is still unanswered.

## 2. Module layout

- Backend: `server/src/modules/books/` — following the standard shape used everywhere else: `*.routes.ts` (`allow(Role.Admin)` + `validate()` Zod schemas, `organizationIdOf(req)`), `*.service.ts`, `*.repository.ts`, `*.schemas.ts`. Since the task requires "every query through Prisma," Books repositories use the Prisma client (`server/src/db/prisma.ts`), making Books the second module to do so after `project-financials`/`projects` reads. The known gotcha from that migration (raw `pg` returns bigint/numeric as strings, Prisma returns native `BigInt`/`Decimal`) applies here too — repository code converts back to strings before returning JSON, to keep response shapes consistent with the rest of the API.
- Frontend: `client/src/features/books/` mirroring `features/site-accounts/` (`api.ts`, `types.ts`, `components/`, `pages/`).
- Feature flag: `organizations.books_enabled Boolean @default(false)`, the exact same pattern as `site_accounts_enabled`. Surfaced on the session the same way (`server/src/modules/auth/auth.service.ts`): `booksEnabled: row.books_enabled === true`. A `requireBooks` gate middleware (mirrors the existing `site_accounts_enabled` gate) protects every Books route.
- Archiving Site Accounts per-org: when `booksEnabled` is true for the session's organization, Site Accounts' own routes continue to serve GET requests (so historical data stays visible / exportable) but reject any write (POST/PUT/PATCH/cancel) with 403, and the frontend hides the Site Accounts nav entry and instead shows a read-only "Archived" link into the old pages. No Site Accounts route, service, repository, or migration is changed to do this — it's a small shared middleware check (`if (req.user?.booksEnabled && isWriteMethod) return 403`) added once, likely in the same place the existing `site_accounts_enabled` gate lives.

## 3. Data model (new tables, proposed)

All new tables: `organization_id BigInt @default(dbgenerated("default_organization_id()"))`, composite `[organization_id, id]` unique + composite FKs to related tables (the `..._same_org` pattern already used throughout `schema.prisma`), `Decimal @db.Decimal(14,2)` for money, soft-cancel/reversal instead of delete or edit, RLS-enabled-but-app-enforced like every other table.

| Table | Purpose |
|---|---|
| `books_accounts` | Chart-of-accounts entries. `code` (Lebanese CoA code, text), `name`, `kind` (`company_cash`, `company_bank`, `company_wallet`, `company_card`, `project`, `income`, `expense`, `equity` — plain string + check constraint, no Postgres enum, matching codebase convention), `project_id` (nullable, set only for `kind='project'`), `is_active`. Company money accounts (safe, Whish, bank, card) and project accounts (client money held for site work, can go negative) both live here, distinguished by `kind`; income/expense/equity accounts exist so every category and the opening-balance entry have somewhere to post against. |
| `books_categories` | One row per money-out (and money-in) category in the demo list (staff salaries & NSSF, partners' salaries/commissions/drawings, rent, utilities, software, IT, cleaning & labour, legal & permits, printing, accounting, petty cash, bank charges, sub-consultants, client costs paid back, site costs, misc, design fee, contracting fee, project management fee, expenses paid back, partner contribution, client site money). Each row maps to a default `books_accounts.id` (the account code it posts to) and a `direction` (`in`/`out`). Editable by the admin, not hardcoded, since real Lebanese CoA codes are the admin's to supply (see OQ-5). |
| `books_journal_entries` | The transaction header: `entry_date`, `description`, `transaction_type` (`money_in`, `money_out`, `transfer`, `fee_from_site`), `source_type`/`source_id` (nullable — set when this entry was auto-posted from an existing `payments`/`invoice_disbursements` row, see §4), `reversal_of_id` (nullable self-FK — set on a reversing entry), `created_by`, `period_id` (FK to `books_periods`, set at posting time from `entry_date`). A **unique index on `(organization_id, source_type, source_id)` where both are not null** is the mechanism that prevents double-posting from the same payment/disbursement. |
| `books_journal_lines` | `entry_id`, `account_id`, `debit`/`credit` (`Decimal(14,2)`, exactly one of the pair non-zero per line — enforced by a check constraint and, defensively, in the service layer). A entry's lines must sum debits = sum credits; enforced in the posting service (one function is the only writer of lines, mirroring the deleted module's "centralized posting service" pattern) and re-verified by a scheduled or on-demand trial-balance check. |
| `books_vouchers` | Payment/receipt vouchers. `voucher_number` (unique per org per type), `voucher_type` (`payment`/`receipt`), `journal_entry_id` (**unique FK**, 1:1 — mirrors the existing `receipts.payment_id` unique-FK-to-`payments` pattern exactly), `counterparty_name`, `photo_capture_used` (bool), `pdf_generated_at`, `shared_via_whatsapp_at`. |
| `books_voucher_items` | Line items on a voucher (description, amount) — same shape as `invoice_items`. |
| `books_voucher_signatures` | `voucher_id`, `party` (`company`/`counterparty`), `signer_name`, `signature_image` (`Bytes`, the live pad capture — new capability, see §7), `signed_at`. |
| `books_bank_statement_imports` | One row per uploaded statement: `account_id`, `file_name`, `column_mapping` (`Jsonb`, remembered per account for reuse next upload), `uploaded_at`, `uploaded_by`. |
| `books_bank_statement_lines` | Parsed rows: `statement_date`, `amount`, `description`, `matched_journal_line_id` (nullable — set once matched), `status` (`unmatched`/`matched`/`added`). Matching rule: same amount, statement date within 3 days of an unmatched journal line's entry date, same account. |
| `books_periods` | `period_month` (first-of-month date), `locked_at`/`locked_by` (nullable — null means open). Posting a journal entry, or editing/cancelling one, checks the entry's (or its target's) period isn't locked; this is the month-close mechanism the demo asks for, and does not exist anywhere in Site Accounts today (confirmed — `month-end.service.ts` there is a read-only review dashboard, not a lock), so this is new, not reused. A single `start_locked_before` date per organization (stored on `organizations` or as a row in `books_periods` with no real transactions) represents "everything before the imported history is locked." |
| `books_import_batches` | Records one run of the opening-balance import script: `source_description` (never the real file name/path — see §8), `imported_at`, `imported_by`, `totals_checksum` (`Jsonb` — per-account imported total, checked against the workbook), `applied` (bool — false for a dry run). |

## 4. How invoices/payments/receipts/disbursements post into the books, without duplicate postings

Two cases, decided by whether the existing `payments` table can represent the money movement:

- **Project-linked, invoice-related money** (design fee, contracting fee, project management fee, expenses paid back, client site money into a project account, and client costs paid back) continues to be entered exactly as today: a `payments` row (`project_id` required, `invoice_id` optional) — nothing changes in the `payments`/`invoices`/`invoice_disbursements` modules. Books adds a listener in its own service, called from the payments service after a successful create/correct/cancel, which posts (or reverses-and-reposts) a `books_journal_entries` row with `source_type='payment'`, `source_id=<payments.id>`. The unique index on `(organization_id, source_type, source_id)` guarantees one payment posts exactly once; a correction reverses the old entry (new entry with `reversal_of_id`) and posts a fresh one, never edits a posted entry in place — matching the existing `payment_revisions`/soft-cancel philosophy already used for `payments` and `receipts`.
- **Everything else** (partner contributions/drawings, staff salaries & NSSF, rent, utilities, software, IT, cleaning, legal, printing, accounting, petty cash, bank charges, sub-consultants, misc., and transfers including "fee taken from site money") has no project requirement and no natural home in `payments` (`payments.project_id` is NOT nullable, confirmed). These are Books-native: a `books_journal_entries` row is created directly by the Books routes, with `source_type/source_id` left null (no payments row exists, nothing to dedupe against).

Receipts already follow a 1:1-with-payment pattern (`receipts.payment_id` unique). `books_vouchers` mirrors that exactly for the new module: a voucher is the paper trail (numbered, signed, exportable) for a journal entry, never a second financial event. Saving a voucher and posting its journal entry happen in one transaction, same as `receipts.service.ts` creating a receipt and its payment together today.

Invoices themselves never post anything — "invoices to collect / paid vs still to collect" is a read query comparing `invoices.total` to the sum of linked, non-cancelled `payments.amount`, the same derivation the invoices module already relies on (there is no `status` column on `invoices` to begin with).

## 5. Demo feature → model/reuse map

| # | Demo feature | Reuse | New |
|---|---|---|---|
| 1 | Company + project accounts | — | `books_accounts` |
| 2 | Money in (fee/expense-back/partner/client site money) | `payments`, `invoices`, `invoice_disbursements`, `projects` | `books_journal_entries/lines` posting hook |
| 3 | Money out by category → account code | — | `books_categories`, `books_accounts` |
| 4 | Transfers, incl. fee-from-site-money | — | `books_journal_entries.transaction_type` |
| 5 | Double-entry display + balanced storage | — | `books_journal_entries/lines` |
| 6 | Vouchers, signatures, PDF, WhatsApp, photo read | PDF: `documents.pdf.ts` (Playwright, reused as-is); WhatsApp: `wa.me` link pattern from `day-off-requests` (reused as-is); photo read: `site-accounts/reader.ts`'s exported `readReceipt()` called directly (not via its Site-Accounts-flag-gated wrapper), with Books' own `knownNames` list | `books_vouchers/items`, and **signature-pad capture — no existing component, net new** (see §7) |
| 7 | Bank/Whish statement upload + matching | — | `books_bank_statement_imports/lines`, **new xlsx/csv parsing dependency** (none exists in the repo today) |
| 8 | Invoices to collect | `invoices`, `payments` (read-only query) | — |
| 9 | Suppliers + employees, "Pay salary" | `suppliers` (Site Accounts' table, reused directly — not duplicated), `employees.monthly_salary` | a "Pay salary" action that posts a `books_journal_entries` row in the salaries category |
| 10 | Statements, P&L, trial balance, per-project earnings | the "round each line before summing" discipline from `project-financials` is reused for trial-balance rounding; the report itself is new | reports built from `books_journal_lines` |
| 11 | Month close / lock | — (Site Accounts has no lock mechanism to mirror) | `books_periods` |

## 6. API endpoints (proposed, Admin only via `allow(Role.Admin)`)

```
GET/POST   /api/books/accounts
GET/PUT    /api/books/accounts/:id
GET/POST   /api/books/categories
GET/POST   /api/books/entries                 (money in / out / transfer / fee-from-site)
GET        /api/books/entries/:id
POST       /api/books/entries/:id/reverse
GET/POST   /api/books/vouchers                 (creates entry + voucher + items in one transaction)
GET        /api/books/vouchers/:id
POST       /api/books/vouchers/:id/signatures
GET        /api/books/vouchers/:id/pdf
POST       /api/books/vouchers/:id/reader       (photo → suggested fields, no save)
GET/POST   /api/books/statements                (upload + column mapping)
GET        /api/books/statements/:id/matches
POST       /api/books/statements/:id/lines/:lineId/add    (one-click "add to books")
GET        /api/books/suppliers                 (thin pass-through to existing suppliers)
POST       /api/employees/:id/pay-salary        (or under /api/books — TBD, see OQ-7)
GET        /api/books/reports/statement/:accountId
GET        /api/books/reports/profit-and-loss
GET        /api/books/reports/trial-balance
GET        /api/books/reports/project/:projectId
GET/POST   /api/books/periods
POST       /api/books/periods/:id/lock
```

## 7. New dependencies / capabilities with no existing precedent

- **Signature pad**: nothing in the codebase captures a live signature today (`document_signers`/`organization_stamps` are pre-stored static images, not per-transaction captures). Needs a small client-side canvas component (e.g. `react-signature-canvas`) plus storing the drawn PNG as `Bytes` on `books_voucher_signatures`. New frontend dependency — flagged for approval.
- **xlsx/csv parsing**: no such library in either `package.json` today. Needs a new dependency (e.g. `xlsx` or `exceljs` + `papaparse`) for statement upload. New dependency — flagged for approval.
- Everything else needed (PDF export, WhatsApp share links, receipt OCR, suppliers, employees, Zod validation, Prisma-on-pg-Pool, the PGlite test harness) already exists and is reused as-is per §5.

## 8. Opening-balance import plan (from the admin's workbook, not Site Accounts)

- **Source**: `C:\Users\Hassan\OneDrive\Desktop\books-import\2026-books.xlsx`, kept outside the repo, never committed, never copied into code/tests/seeds/docs (real names and amounts stay out of the repository entirely). **As of this writing the file does not exist yet at that path** — this blocks finishing the column-mapping part of this plan precisely; see OQ-1 below is unrelated, this is OQ-9.
- **Scope to import**: (a) accounts with their CoA codes and closing balance *at the lock date*, posted as opening journal entries against a `books_accounts` row of `kind='equity'` named "Opening Balance Equity" — never as a raw balance column, so the ledger is balanced from day one; (b) open invoices (not fully collected) with their remaining-to-collect balance, so "invoices to collect" is correct immediately; (c) suppliers and their running balances; (d) employees' monthly salary figures (if the workbook carries these, otherwise left as already configured on `employees`); (e) enough summarized transaction history between the lock date and the import date to make the **2026 locked-period reports** (P&L, trial balance) correct — at category/account granularity if the workbook has no transaction-level detail, not necessarily line-by-line.
- **Boundary with live demo data**: anything entered in the Books demo itself from 2026-12-19 onward is **not** part of this import — it is either already in `books_journal_entries` (if the org had `books_enabled` on) or must be re-entered by the admin. The import script only ever inserts rows dated before the lock date it's given.
- **Verification**: the import script sums, per account, everything it is about to insert and compares that to the workbook's own stated closing balance for that account; any mismatch aborts the whole import (one transaction, nothing partially applied) and prints the discrepancy. After import, a trial balance over everything inserted must sum to zero before the batch is marked `applied`.
- **Script shape**: a CLI script under `server/src/scripts/`, mirroring the existing `import-book-history.ts`/`import-site-history.ts` pattern — dry-run by default, `--apply` to commit, idempotent via the `books_import_batches` label, takes the workbook's file path as a run-time argument (never hardcoded, never committed), and a companion `--check` mode that re-verifies totals without writing.

## 9. Phase 7 — the import script itself, tested safely

Per instruction, the import script and its check script are tested only against the PGlite harness, using a **committed, fully invented** workbook fixture of the same shape (fake company, fake account codes, fake amounts) — never the real file, never the live database. The script never runs `migrate`, `prisma db pull`, or loads `server/.env`; it takes a Prisma client already pointed at whatever database the caller configures (the test harness substitutes PGlite the same way it does for every other test).

## 10. Test plan (Phase 8)

Following the existing `server/tools/test-harness/run-*-test.cjs` HTTP-driven style (not a new test framework):

- Every posted journal entry balances (sum debit = sum credit) — property-checked on every entry-creation code path, including vouchers and the salary shortcut.
- A locked period refuses new entries and refuses edits/cancels/reversals targeting it; unlocking is Admin-only and itself produces an audit trail.
- Organization isolation: an org cannot see or post against another org's accounts/entries/vouchers/periods (composite `_same_org` FKs plus a repository-level test, matching the existing `payments_project_same_org`-style tests elsewhere).
- Role check: every `/api/books/*` route requires `Role.Admin`, and the server's existing startup check (`assertEveryApiRouteDeclaresRoles`) catches any route that forgets `allow(...)`.
- No double-posting: creating/correcting/cancelling the same `payments` row twice posts/reverses exactly once (unique index test), and cancelling a payment's linked voucher cascades the same way cancelling a receipt does today.
- Statement matching: same amount + within 3 days matches; outside 3 days or different amount does not; "on statement not in books" / "in books not on statement" lists are exact complements of the matched set.
- Opening-balance import: against the invented fixture, totals-check catches an induced mismatch and aborts with nothing written; a clean run is idempotent (running `--apply` twice does not double-insert, guarded by the batch label); trial balance is zero after import.
- Full client + server build, and all existing tests, still pass (no change to Site Accounts/payments/receipts/invoices behavior for organizations with `books_enabled = false`).

## 11. Open questions for the admin

1. **Why was the original `accounting_*` double-entry module removed (commit `18b7b0c`)?** No reason is recorded. Before building a second double-entry system we'd like to know what went wrong last time so we don't repeat it.
2. Given OQ-1, do you want this design's approach (fresh `books_*` tables, reversal-not-edit, Opening-Balance-Equity postings — borrowed from the deleted module's good parts, but not its schema) — or something different?
3. The dead `money_movements`/`money_locations`/`categories` tables (still in `schema.prisma`, unused) — leave them alone and unreferenced (this design's assumption), or should they be cleaned up at some point (not in this branch, per your instruction not to delete Site Accounts-era code here)?
4. **Are project accounts a real place money sits (its own bank-like ledger), or a notional sub-ledger tracking how much of the company's own cash is earmarked for a given project's site work?** This changes how "fee taken from site money" should post (whether real cash also moves between real company accounts, or only the attribution changes).
5. Real Lebanese chart-of-accounts codes for every account/category in §3 — this design uses placeholder names only; we need the actual code list from you (and only ever invented demo codes will appear in the repo/tests).
6. What is the exact lock/cut-off date for the 2026 opening import, and is the workbook ready yet? **The file was not found at `C:\Users\Hassan\OneDrive\Desktop\books-import\2026-books.xlsx` as of this writing.**
7. Who are the two signing parties on a voucher by default — always "company rep + counterparty," or sometimes two named company staff? Should the company-side default reuse `document_signers`, with only the counterparty's signature being a fresh live capture?
8. Should bank/Whish statement column mappings be remembered per account (so re-uploading the same bank's monthly statement doesn't need re-mapping), or re-entered every upload? (This design assumes "remembered," via `books_bank_statement_imports.column_mapping`.)
9. The moment an organization's `books_enabled` turns on, should Site Accounts become read-only **immediately**, or only once that organization's opening import is confirmed complete? (This design assumes immediately, since the point of turning the flag on is that Books is now the record of truth — but a short grace period may be safer operationally.)
10. OK to add two new dependencies: a signature-pad library on the client, and an xlsx/csv parser on the server (§7)?

---

Awaiting approval before any schema, migration, or code is written.
