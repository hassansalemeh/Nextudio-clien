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
- `run-books-demo.cjs`: not a test. Starts the server on port 4000 on the in-memory database, loads the admin's export (read from outside the repo) and keeps running, to try Books by hand. See "How to try Books" in `docs/books-design.md`.
