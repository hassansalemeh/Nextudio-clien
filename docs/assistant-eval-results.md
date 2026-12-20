# Assistant evaluation results

Run against the real model (`claude-sonnet-5-5`), on an in-memory PGlite database seeded with the
same "Demo Studio" fabricated demo data as `run-assistant-live-check.cjs` - never the real company database.
30 questions from `server/tools/eval/benchmark.json` (5 must be refused, 3 are follow-ups).

## Summary

| Metric | Result |
|---|---|
| Answer accuracy (25 non-refusal questions) | 100% (25/25) |
| Correct refusal rate (5 "not enough information" questions) | 100% (5/5) |
| Over-refusal rate (refused when it shouldn't have) | 0% (0/25) |
| Tool routing accuracy (expected tool was called) | 100% (25/25) |
| Average latency | 3087 ms |
| Max latency | 10229 ms |

_Answer accuracy is checked by substring matching against key facts (amounts, counts, words), not by an LLM judge -
a correct answer phrased in an unexpected way could be marked a miss. This is noted as a limitation, not hidden._

## Per-question detail

| # | Question | Tool routing | Content | Latency |
|---|---|---|---|---|
| 1 | Which invoices are currently overdue, and by how many days? | OK | OK | 2106 ms |
| 2 | How much is currently due on the overdue Harborview Tower invoice? | OK | OK | 1837 ms |
| 3 | Does Kesrouan Villa have any unpaid invoices? | OK | OK | 2633 ms |
| 4 | How much does Harborview LLC currently owe us in total? | OK | OK | 1540 ms |
| 5 | How much does Kesrouan Family currently owe us? | OK | OK | 3389 ms |
| 6 | What is the financial position of Harborview Tower - confirmed revenue, labor cost, and what's left? | OK | OK | 2387 ms |
| 7 | What is the remaining balance on Kesrouan Villa's confirmed fee after labor costs? | OK | OK | 2859 ms |
| 8 | How many hours did Dana work in the last two weeks, and on which project? | OK | OK | 1823 ms |
| 9 | List the hours each employee logged on Harborview Tower in the last two weeks, by employee. | OK | OK | 2396 ms |
| 10 | How many site visits have been logged on Harborview Tower? | OK | OK | 4888 ms |
| 11 | Which site visit note mentions checking the structural frame? | OK | OK | 1729 ms |
| 12 | Search our site visit notes for any mention of the word facade. | OK | OK | 1924 ms |
| 13 | How much do we currently owe the supplier SteelWorks? | OK | OK | 1740 ms |
| 14 | Which site expenses are missing a receipt, and how old is each one? | OK | OK | 1585 ms |
| 15 | How much has been spent on the Harborview Tower site, broken down by division? | OK | OK | 2403 ms |
| 16 | Give me a month-end summary: in total, how much do we currently owe our suppliers? | OK | OK | 2697 ms |
| 17 | What project does Kesrouan Family have with us, and what is its status? | OK | OK | 1607 ms |
| 18 | What projects does Harborview LLC have, and what status is each one in? | OK | OK | 1775 ms |
| 19 | How much have we received in total payments from Kesrouan Family? | OK | OK | 4626 ms |
| 20 | What payments have we received in the last 7 days? | OK | OK | 1932 ms |
| 21 | We're pricing a new villa renovation project for a client. Based on our past villa project, what would be a fair estimate, and which past project did you use? | OK | OK | 4409 ms |
| 22 | Show me a bar chart comparing the hours Dana and Omar each worked in the last two weeks. | OK | OK | 3538 ms |
| 23 | What is Dana's monthly salary? | OK | OK | 1500 ms |
| 24 | What is Harborview LLC's contact phone number? | OK | OK | 2866 ms |
| 25 | What is the total project value of our clients located in Tripoli? | OK | OK | 3956 ms |
| 26 | How many overdue invoices do we have for clients based in Jounieh? | OK | OK | 3833 ms |
| 27 | What were Dana's exact clock-in and clock-out times for each day this week? | OK | OK | 3778 ms |
| 28 | And what about Omar? | OK | OK | 5303 ms |
| 29 | What about Kesrouan Villa? | OK | OK | 5319 ms |
| 30 | What about Kesrouan Villa's invoice - is that one paid? | OK | OK | 10229 ms |

