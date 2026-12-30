# UI verification harness

Drives the real app (real client build, real Express server, real browser) through its main flows and
asserts on the result — **without ever connecting to production**.

## What it does

1. Builds `server/` and `client/` for real (`npm run build` in each).
2. Starts an in-memory [PGlite](https://pglite.dev/) Postgres database and applies every migration in
   `supabase/migrations/`, in order.
3. Monkey-patches the `pg` module's `Pool` so every query the server makes goes to that in-memory database
   instead of a real connection. `DATABASE_URL` is set to a fake value that is never dialed.
4. Copies the built client into `server/public` (temporarily — deleted when the run ends) and boots the
   real `server/dist/app.js` on a random local port.
5. Drives it with a real, local, headless browser (Microsoft Edge or Google Chrome, via `playwright-core`)
   through the admin and employee flows: creating a client/project/employee, recording a payment, assigning
   work, approving a pending work entry, clocking in/out, saving an estimate and a Client Funds invoice,
   adding a disbursement, previewing PDFs, and switching between the admin and employee roles.
6. Reports which checks passed/failed, a route-by-route table (route, role, result), and any browser
   console errors, then closes everything down and deletes `server/public` again.

**Nothing here ever touches `server/.env` or a real Supabase/Postgres connection.** The database exists only
in this process's memory and is discarded when it exits.

## Running it

From the repo root:

```bash
node server/tools/test-harness/run-ui-verification.cjs
```

Requirements:
- `npm install` already run in both `server/` and `client/` (needs `pg`, `@electric-sql/pglite`, and
  `playwright-core` in `server/node_modules`).
- A local Chromium-based browser: Microsoft Edge or Google Chrome at their default Windows install paths.
  (Edit `EDGE_PATH`/`CHROME_PATH` at the top of the script if yours is installed elsewhere.)

Takes a minute or two: most of that is the two `npm run build` steps.

## Output

- Console: a running log of every check (`PASS`/`FAIL`), the route table, and any console errors, each
  tagged with the route that was open when it fired.
- `screenshots/` (git-ignored): one PNG per step, numbered in order, so a failure can be inspected visually.
- Exit code 0 if every check and every route passed with no console errors; 1 otherwise.

## Extending it

The script seeds only one admin login directly; everything else (clients, projects, employees, estimates,
invoices, work assignments...) is created by driving the real UI, since that's what's actually being
verified. Add new scenarios the same way: navigate with `page.getByRole('link', ...)`, scope a form with the
`cardByHeading()` helper when a page has more than one, assert on the resulting toast or empty-state text,
and call `recordRoute(route, role, ok, detail)` once per route you visit so it shows up in the final table.

## Login token test

`run-jwt-test.cjs` (TECH-09), on the same in-memory database, from the repo root:

```bash
node server/tools/test-harness/run-jwt-test.cjs
```

It logs in for real and checks the token login gives (a JWT signed with HS256 that carries the user, the company,
the role, the session id and the expiry, in the same HttpOnly cookie as before), then sends the server tokens it must
refuse: expired, signed with another secret, with the role or the company changed, signed with another algorithm or
with none, without an expiry, of a session that was logged out, whose password was reset or that never existed, and a
login from before the change. It also checks that roles and the company of a request behave as before, and that in
production the server refuses to start without `JWT_SECRET`. The tokens it forges are signed with a secret made up for
the run.

## Books tests

Books (FEAT-08) has its own scripts, all on the same in-memory database and all sharing `books-harness.cjs`. Each
prints its checks and exits 1 if any fails. Set `BOOKS_TEST_SKIP_BUILD=1` to skip rebuilding the server.

- `run-books-test.cjs`: accounts, categories, postings that always balance, reversals, payments posted at most once, locks, company isolation, roles.
- `run-books-vouchers-test.cjs`: vouchers with both signatures, numbering, PDF, cancel.
- `run-books-statements-test.cjs`: statement upload, column mapping, matching rules, leftovers.
- `run-books-reports-test.cjs`: account statement, profit and loss, trial balance, per project, salaries.
- `run-books-fees-test.cjs`: fees charged on site costs, fee invoices, corrections and undo, duplicates, start date.
- `run-books-import-test.cjs`: the import of the demo's export and its checks, on the invented export built by `make-books-fixture.cjs`.
- `run-books-invoices-test.cjs`: VAT per line, estimate statuses, invoice kinds, paid before and written off, number patterns.
- `run-books-v2-test.cjs`: client money never added to the company's money (overview, dashboard, reports), customers with their own cards and codes, project types.
- `run-books-decisions-test.cjs`: the import's decision files. Of two invoices under one number the admin's choice keeps it and the other gets the next free number with its previous number kept (found by it, never printed); the client map (a client under another spelling is never added twice); project types from the workbook; whatever still waits for the admin stops the real import.
- `run-books-rules-test.cjs`: the admin's rules of 23 December on the invented export with a few lines added: money shown on two accounts (a mirror line) counts once in the lists and in people's totals, a money list comes a page at a time with the totals of every line, the fee summary under money out, salary lines without a name, fee lines with their project, the ledger decisions file (client money booked as income), the dashboard table that adds up with the clients' money worked out from the lines, and money in transit apart on the balance sheet.
- `run-books-ui-test.cjs`: the Books pages in a real browser: Books as a full-screen space (its button in the sidebar footer, its own sidebar of 17 sections with one address each, Back to Control, the wrapping row under 800px), its look (colours on the light and dark setting, the two typefaces served by the app itself, Control's look untouched) and the main jobs.
- `run-books-more-test.cjs`: partners with their own accounts and statements, every report printed from the same rows, the filters of the lists, the dashboard that adds up, monthly providers kept out of salaries.
- `run-books-source-test.cjs`: books that say how they read their own lines show their own figures (money in and out as they counted it, stated client money, month corrections). Edit on a line that came with such an import: the corrected line keeps its type, and the fee the source charged on a site cost is charged once, on the new amount.
- `run-books-words-test.cjs`: the words of the screens come from the data: whose client money an account keeps, the admin's notes, the order of the projects, the calendar, the company details and their original, the statement papers of an account and a partner, the whole-year sheet of an account, the accounts the general ledger offers.
- `run-books-screens-a-test.cjs`: Estimates and Invoices in a real browser: the editor inside Books, the row buttons (Preview, PDF, JPEG, WhatsApp, Edit, Delete, the status picker, Turn into invoice, Record payment), the fee invoice card, and no two invoices with one number.
- `run-books-screens-b-test.cjs`: Receipts, Money in, Money out, Transfers and Statements in a real browser: the forms and their messages, Edit and Delete on a line with or without a receipt, Make receipt (also on a transfer and for several lines), the signature buttons, a saved receipt as PDF, JPEG and WhatsApp, and the server refusing every change dated in a locked period or to a transfer of the imported books.
- `run-books-screens-c-test.cjs`: Customers, Suppliers, Employees (with the monthly providers) and Projects in a real browser: the forms, Edit, Delete, the statements as paper and PDF, Pay salary and Pay this month opening Money out filled in.
- `run-books-site-cost-test.cjs`: a site cost typed in Books: its fee is a line of the month and a new entry of the project, an edit charges the fee again at the project's rate of the day, and an edited or deleted site cost shows as the books stand now on the account, the accounts list and the general ledger.
- `run-books-live-import-test.cjs`: the real import script run as the runbook runs it, on invented data: what it refuses before anything is read, a missing employee with and without `--add-missing-employees`, a supplier under another spelling, an invoice the app already has (one invoice, the books' version; a payment the books do not have is cancelled with its receipt, by the user `--cancelled-by` names, and listed by the dry run first), the demo's receipts and numbering in the same transaction, the read-only server of the figure check, and the backup and restore scripts giving back the database exactly as it was.
- `run-books-divisions-test.cjs` (FEAT-09): construction divisions. The rule on its own (the supplier's service, then the words of the line, then 01; a name that is left "Not assigned"), the two facts the import brings (which project accounts are sorted by division, who is left unassigned) and `import-books --divisions` for books loaded before, the division chosen in Money out and never stored unless chosen, the table of all projects and of one account with their totals and payments, Edit that sets or corrects a division (a line of the closed books included, "None" kept on it), a locked line that stays as it is, and the service of a supplier the app already had: filled from the source when the card says none (by the import, and by `--divisions` with no other table changed), kept when the card says its own. Invented export with the optional division columns added.
- `run-books-divisions-ui-test.cjs` (FEAT-09): the same in a real browser: the two tables (Projects, Accounts) and their click-through, the picker "Division (site costs)" of Money out that fills itself, the message when a site cost has none, Edit on a typed line and on a line of the closed books.
- `run-books-live-copy-test.cjs`: not run with the others. The rehearsal of the real import on a copy of the live database: restores a backup file (given with `--backup`, outside the repo) into the in-memory database, then dry run (without and with `--cancelled-by`), backup, `--apply`, the invoices both have and the payments cancelled, `--check` with the figure comparison, and the undo. See sections 27 and 28 of `docs/books-design.md`.
- `books-figure-check.cjs`: not a test. The comparison of every figure of the demo's screens with Books' own, shared by `run-books-demo-check.cjs` and `import-books --demo-live --check`. The tables of site costs by division (Projects, and each project account) are compared cell by cell with `GET /api/books/reports/divisions`.
- `run-books-demo-check.cjs`: not a test. Compares every figure of every screen of the admin's demo (read from outside the repo) with Books loaded from the same data; then types the same new site cost into both (with the division each form picked by itself, which must be the same), changes its amount, deletes it, and compares every figure again after each step. See 23.4, 26.1 and 29 in `docs/books-design.md`.
- `run-books-parity-check.cjs`: not a test. Reads every control of every screen of the admin's demo and of Books in a browser (both must be running) and writes the table of what Books has, outside the repo. See 25.1 in `docs/books-design.md`.
- The browser tests (`run-books-ui-test.cjs`, the three `run-books-screens-*-test.cjs` and `run-books-divisions-ui-test.cjs`) copy the built client into `server/public` and delete it when they end: run them one after the other, never two at once.
- `run-books-demo.cjs`: not a test. Starts the server on port 4000 on the in-memory database, loads the admin's export (read from outside the repo) and keeps running, to try Books by hand. See "How to try Books" in `docs/books-design.md`.
