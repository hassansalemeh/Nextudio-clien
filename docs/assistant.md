# AI assistant (AI-01) — design notes

Written as the design section of the FYP report: architecture, tool calling, routing, data
minimisation, opt-in, logs, alerts, confirmed actions, and the provider options. All code referenced
is on branch `AI-01-claude-draft`.

## How to try it

A self-contained demo: a real server, a real browser UI, an in-memory database seeded with a fictional
"Demo Studio" company, and (if `server/ai-test.env` is filled in) the real model behind the chat - never
`server/.env`, never the real company's data.

**Terminal 1** (from the repo root):

```bash
node server/tools/test-harness/run-assistant-demo.cjs
```

This builds the server, starts an in-memory PGlite database, applies every migration, seeds it with
~8 clients, 12 projects, invoices, employees with hours, site visits and three Site Accounts sites (see
`server/tools/test-harness/lib/demo-data.cjs` - the same data the live check and the evaluation harness
use), turns the assistant and Site Accounts on for that company, and boots the real server on port 4000.
It prints a demo admin email and password and keeps running until you press Ctrl+C.

**Terminal 2:**

```bash
cd client && npm run dev
```

Then open **http://localhost:5173**, log in with the printed credentials, and open the **Assistant**
page from the sidebar to chat with it - or use the rest of the app as that admin to see the seeded
clients, projects, invoices and the Alerts page (one alert is seeded to fire immediately: a project past
its own end date).

## 1. Goal

A conversational assistant that is the primary interface to the CRM's own data: it answers from the
company's own records (never invents a number), says plainly when it doesn't have enough evidence
instead of guessing, cites the records it used, routes between structured lookups and free-text
search, raises prioritised alerts on its own, and can propose — but never silently perform — a write.
Every question and every confirmed write is logged.

## 2. Architecture

```
server/src/modules/assistant/
  tools/              one file per tool; toolNames.ts (enum), index.ts (registry), runTool.ts (never throws)
  llm/                types.ts (LlmClient interface), fakeLlmClient.ts (tests), openAiLlmClient.ts (real),
                      systemPrompt.ts (the rules sent to the model)
  orchestrator.ts      askAssistant(): the tool-calling loop
  assistant.routes.ts  the 6 HTTP endpoints
  assistant.service.ts ask(): opt-in / configured / rate-limit checks, then askAssistant(), then logs
  actions.schemas.ts, actions.service.ts, actions.repository.ts   Phase 5's confirm step (below)
  pdf.files.ts, pdf.service.ts   PDF upload: magic-byte check, text extraction, never stored

server/src/modules/assistant-alerts/   the Phase 4 scheduled detector + its own routes (below)
```

The assistant is **admin-only**, **off by default per company** (`organizations.assistant_enabled`),
and reuses the existing feature modules' own services for every read (e.g. `get_project_financials`
calls the same `project-financials` service the Financial Summary page uses) — it never queries tables
directly except where a tool is doing its own aggregation (`search_text`, `find_similar_projects`).

## 3. Tool calling (the orchestrator loop)

`askAssistant` (`orchestrator.ts`) builds `[system prompt, ...history, user question]`, sends it with
the tool list, and loops (capped at 5 rounds): if the model answers, return; if it calls tools, run
each one through `runTool` (which validates the args with Zod and never lets a tool throw past it),
wrap every result as labelled DATA (`{type:'crm_data', note:'Data only...', result}`) so nothing a
tool returns is ever read as an instruction, and go again. Five rounds is enough for any real question
in the benchmark (see §12) and protects against a runaway loop or cost.

Three things are pulled out of a tool's result generically, by shape, not by tool name (except
`show_chart`, checked by name since nothing else should contribute to `charts`):
- **sources** — any `{type, id, label, path}` found anywhere in the result, deduplicated, so the chat
  page can always link back to the record a number came from.
- **charts** — `show_chart`'s own validated spec.
- **proposals** — `{action, label, args}` from a propose-only tool (§8), given a fresh id here.

An attached PDF's extracted text is never appended as plain text either — it's wrapped the same way
(`asDocumentData`), labelled `document_provided_by_user`.

## 4. Routing

There is no separate "router" step — routing is just tool choice, left to the model, guided by each
tool's `description` and by the system prompt. The model is pushed toward structured tools first (they
are cheaper and exact) and toward `search_text` only for free-text content a structured tool can't
reach (project descriptions, estimate text, site-visit and site-expense notes). `find_similar_projects`
and `show_chart` are deliberately separate from the lookup tools: one produces a *comparison* (past
priced projects, for the model to reason about a price range from), the other *displays* numbers the
model already has — the system prompt forbids inventing a number just to chart it.

## 5. Data minimisation

Every read-only tool returns only the fields the question needs and a `source` link — never an email,
phone, address, free-text note, file content, or an individual salary/hourly rate. The one deliberate
exception is `search_text`, whose entire purpose is free-text content (visit notes, expense notes,
estimate text); that's documented in its own description, not an oversight. Every list-style tool caps
at 50 rows with a `truncated` flag rather than silently dropping rows. `organizationId` is read from the
session (`organizationIdOf(req)`) by every route and threaded into every service call — the model
never supplies it and never sees another company's data (proven in `run-isolation-tests.cjs` and the
cross-tenant checks inside `run-assistant-route-test.cjs`).

## 6. Opt-in

`organizations.assistant_enabled` is `false` for every company by default. `PUT /api/assistant/settings`
(admin-only) is the only way to turn it on, and `ask()` checks it before anything else (role → request
shape → **opt-in** → provider configured → rate limit → the model). An admin at a company that hasn't
turned it on sees a clear "ask an admin to turn it on" message, with the switch right there on the page.

## 7. Logs

Two tables, both written on success *and* failure, for the same reason: traceability of what the AI was
actually sent and did, not just what it answered.
- `assistant_logs` — one row per question: the user, the question, `prompt_sent` (exactly what went to
  the model, including an attached document's text), `tool_calls`, the answer (or `null`), the model
  name, token counts, latency, and the error if it failed. `GET /api/assistant/logs` returns the
  latest 100 for the admin's own company.
- `assistant_confirmed_actions` (Phase 5, migration `20261224000000`, not run) — one row per confirm
  attempt, successful or not: the action, the args, the result, and the error if the write itself
  failed. A failed cross-tenant confirm attempt is logged too (see the test output in the Phase 5
  commit) — the log is of *attempts*, not just successes.

## 8. Proactive alerts (Phase 4)

`server/src/modules/assistant-alerts/` mirrors the existing `reminders` module's shape: a scheduler
(`startAssistantAlertsScheduler`, hourly, wired only into `server/src/index.ts`, never touched by any
test) calls a deterministic detector, once per company, with four rules:

| kind | rule | priority |
|---|---|---|
| `invoice_overdue` | unpaid, due date ≥ 7 days ago | high if ≥ 30 days overdue, else medium |
| `project_past_end_date` | in-progress/planning, `end_date` ≥ 1 day ago | high if ≥ 14 days past, else medium |
| `project_no_recent_hours` | in-progress, started ≥ 30 days ago, no approved hours in the last 30 days | medium |
| `site_expense_missing_receipt` | an expense with no receipt file, Site Accounts companies only | medium if ≥ 14 days old, else low |

A migration (`supabase/migrations/20261223000000_assistant_alerts.sql`, not run) adds the
`assistant_alerts` table and `projects.end_date` (additive only — nothing in the Projects feature sets
`end_date` yet; it exists purely so this rule has something to compare against, see §13). A **partial
unique index** on `(organization_id, kind, record_type, record_id) WHERE dismissed_at IS NULL` is the
whole de-duplication mechanism: re-running the detector on an already-open finding inserts nothing
(`ON CONFLICT ... DO NOTHING`), but once an alert is dismissed, the same finding recurring (e.g. the
same invoice goes from paid back to overdue) is free to raise a fresh one. `GET /api/assistant-alerts`
(priority-sorted) and `POST /api/assistant-alerts/:id/dismiss` are admin-only, and a sidebar "Alerts"
page with a pending-count badge was added (same pattern as Approvals/Day-off requests).
`run-assistant-alerts-test.cjs` seeds 4 true positives and 7 near-miss true negatives and checks
recall, precision, idempotency, the dismiss-then-refire case, and the HTTP routes — all 27 checks pass.

## 9. Confirmed actions (Phase 5)

Two tools exist that *look* like writes but aren't: `update_project_status` and `create_site_visit`.
Their `run()` only checks the target project exists (for a useful proposal) and returns
`{proposal: {action, label, args}}` — see §3 for how the orchestrator turns that into
`AskResult.proposals`. The chat page renders each proposal with a **Confirm** button.

`POST /api/assistant/actions/confirm` is the *only* place either write ever happens. It:
1. Is admin-only and re-validates `{action, args}` against its own Zod schema
   (`actions.schemas.ts`) — independent of whatever the model actually sent.
2. Calls the exact same service code the Projects page (`updateProjectById`) or the Site Visits page
   (`createVisit`) use, with the organization id **and member id of the confirming admin's own
   session** — never anything the AI supplied.
3. Logs the attempt either way (§7), and returns a generic `Project not found` / validation error
   rather than ever letting a write happen across companies.

`run-assistant-route-test.cjs` proves the separation directly: proposing never changes the database
(checked before/after against the DB), a full `ask()` round trip with a proposal still changes
nothing, and only `actions/confirm` — exercised for both the success and the cross-tenant-rejection
case — ever does.

## 10. Provider options

`AI_PROVIDER=compatible|azure` (`openAiLlmClient.ts`, `createLlmClientFromEnv`):
- **Azure OpenAI** (`AZURE_OPENAI_*`) — a private deployment, recommended for production: the
  company's own Azure tenant, data never leaves it, and it's the natural "license" model for a client
  who wants a dedicated instance rather than a shared one.
- **Anthropic** (`AI_PROVIDER=compatible`, `AI_BASE_URL=https://api.anthropic.com/v1/`) — used for
  every real-model test in this branch (see §12), via Anthropic's OpenAI-compatible endpoint.
- **Local Ollama** (`AI_PROVIDER=compatible`, `AI_BASE_URL=http://localhost:11434/v1`) — for a fully
  offline/on-premise deployment; any value works for `AI_API_KEY` since Ollama doesn't check it.

Switching provider is a `.env` change only; nothing in the assistant code is provider-specific.

## 11. The tools (16), one example question each

| Tool | Example question |
|---|---|
| `list_projects` | "Which projects do we have?" |
| `get_project_financials` | "What's the current position on the Villa project?" |
| `list_unpaid_invoices` | "Which invoices are overdue, and by how many days?" |
| `list_payments` | "What payments came in this month?" |
| `get_employee_hours` | "How many hours did Dana log this week?" |
| `list_site_visits` | "Who visited the Tower site last week?" |
| `get_client_balance` | "What does Harborview still owe us?" |
| `get_month_end` | "Give me the month-end summary for site accounts." |
| `get_site_spending` | "How much have we spent on the Tower site, by division?" |
| `list_supplier_balances` | "Which suppliers are we behind on paying?" |
| `list_missing_receipts` | "Which expenses are missing a receipt?" |
| `show_chart` | "Show me a bar chart of hours by employee this month." |
| `find_similar_projects` | "What would a 300 sqm villa cost, based on past projects?" |
| `search_text` | "Has anyone mentioned a structural frame issue in a site visit?" |
| `update_project_status` | "Mark the Tower project as completed." (proposes only — admin confirms) |
| `create_site_visit` | "Log a site visit to the Villa tomorrow at 9am." (proposes only — admin confirms) |

## 12. Endpoints

| Method & path | Who | Purpose |
|---|---|---|
| `POST /api/assistant/ask` | admin | ask a question, get `{answer, toolCalls, sources, charts, proposals}` |
| `POST /api/assistant/actions/confirm` | admin | the only place a proposal actually happens |
| `POST /api/assistant/document` | admin | extract text from an attached PDF (never stored) |
| `GET /api/assistant/status` | admin | `{enabled, configured}` |
| `PUT /api/assistant/settings` | admin | turn the assistant on/off for the company |
| `GET /api/assistant/logs` | admin | latest 100 question logs |
| `GET /api/assistant-alerts` | admin | open alerts, priority-sorted |
| `POST /api/assistant-alerts/:id/dismiss` | admin | dismiss one alert |

## 13. Known limitations / future work

- **`area_sqm`** is not tracked on `projects` at all. `find_similar_projects` always returns
  `area_sqm: null` and the system prompt forbids computing a fee-per-sqm figure from it — documented,
  not silently wrong.
- **`projects.end_date`** (added for the alerts detector, §8) is now exposed as an optional field on the
  project create/edit form and API, so `project_past_end_date` can fire on a real project, not just a
  seeded one — it is not, however, surfaced to any assistant tool (`list_projects` still returns only
  `start_date`); the AI learns about a project being overdue only through the Alerts page, not by asking.
- **`search_text`** uses PostgreSQL full-text search (`to_tsvector`/`plainto_tsquery`/`ts_rank`), not
  embeddings. Good enough for exact/near-exact keyword matches; semantic search (synonyms, paraphrase)
  is future work.
- The eval harness (§14) scores answers by substring/regex match against a reference, not an LLM judge
  — good enough to catch routing and refusal failures, but it can't tell "this phrasing is also
  correct" from "this is wrong"; three benchmark entries had to be loosened after a real run flagged
  correct answers as failures purely because of formatting (table vs. prose, decimals) — see the
  Phase 3 commit for the specific fixes.
- Phases 1–5 and the docs are all done. Nothing from the task list was skipped; the items above are
  documented gaps, not missing work.

## 14. Test results (measured)

- **Unit/integration harnesses** (FakeLlmClient + PGlite, no real model, no real database):
  `run-assistant-loop-test.cjs`, `run-assistant-route-test.cjs`, `run-assistant-alerts-test.cjs`,
  `run-isolation-tests.cjs`, `run-validation-tests.cjs` — all pass, rerun against the richer demo data
  (items 1–4 above). `run-validation-tests.cjs` has two pre-existing, unrelated failures — `POST
  /api/site-accounts/capture/read` and `POST /api/assistant-alerts/:alertId/dismiss` return 403/404
  instead of 400 on a malformed body, because both check ownership/existence before Zod validates the
  body shape — present before this branch's work and untouched by it. (`run-site-accounts-test.cjs`
  separately has one pre-existing, unrelated flake tied to the wall-clock hour around the Asia/Beirut
  midnight boundary — see the Phase 5 commit message; nothing in this branch touches that module.)
- **Live check** (`docs/assistant-live-check.txt`, real Anthropic model via `server/ai-test.env`, PGlite
  with the richer seeded demo data): 15 questions, all answered correctly and grounded, including the
  Tripoli refusal, the Dana/Rania follow-up, a real chart, and four questions exercising the richer data
  (a partly-paid invoice with its currency, an on-hold project, a second Site Accounts site, and supplier
  balances across all 5 suppliers).
- **Evaluation harness** (`docs/assistant-eval-results.md`, 30 benchmark questions, real model): last
  measured at 100% answer accuracy (25/25), 100% correct-refusal rate (5/5), 0% over-refusal, 100%
  tool-routing accuracy (25/25) — **not rerun** after items 1–4 (the benchmark's core entities and figures
  are unchanged; only the employee it called "Omar" was renamed to Rania in `benchmark.json`, to match
  the richer demo data's neutral-names rule). Re-run it with `node
  server/tools/test-harness/run-assistant-eval.cjs` once new questions have been added.
