<!--
WHAT:          Independent verification (loop 2) of PR #305, branch claude_actions-label-task-details at 2eeda1c6.
WHY:           Tier 1 change; loop 1 (VERIFY-actions-label-task-details-1.md) returned FIX; FIX-verify1 log claims 6 fixes + a scope addition.
SUPERSEDES:    nothing (loop 1 stays as the record of loop 1). SUPERSEDED-BY: nothing -- current.
EVIDENCE:      this file; contract docs/qc-evidence/AC-actions-label-task-details.md; fix log FIX-verify1-actions-label-task-details.md.
               THIS REPO IS PUBLIC: synthetic data only (example.test), counts only.
-->
# VERIFY: label auto-task details, loop 2

Head verified: 2eeda1c6. Isolated worktree, branch claude_verify-actions-label-task-details-2. No live DB / MCP / journey calls.
Sections are appended as each claim lands.

## 1. Suites (observed, re-run by this verifier)
| suite | result |
|---|---|
| `npx tsc --noEmit -p .` | `tsc exit 0` |
| `bun scripts/actions-view.test.ts` | `461 passed, 0 failed` |
| `bun scripts/actions-view-server.test.ts` (real local PG 16/17, not AZURE) | runs: 66/0, **65 passed, 1 failed**, 66/0, then 66/0 x3. One failure in 6 runs; the failing name was not captured in that run (grep kept only the count line). Six more runs are in progress to name it, see section 6. |
| actions-accuracy / correspondence-ingest / meeting-triage / needs-you / redteam-correspondence | 103 / 196 / 69 / 77 / 77 passed, 0 failed |
| report-saves-verdicts / task-proposals / correspondence-ledger-sql / meeting-triage-server | 39 / 199 / 87 / 7 passed, 0 failed |
| `bun test` raw-create-dedup + inbound-alert-exclusions + timeout-no-rerun + one-request-one-task | `161 pass`, `0 fail` |

## 2. NEW FINDING (HIGH, scope addition): a `decided` email back-fills the owner's PRE-EXISTING task (Q-5 / AC-B.14)
Mechanism (code read):
- `engine.ts:436-440`: approving a proposal whose title is already on the board calls `finishApprove(id, existing.id)`,
  which links the owner's EXISTING task.
- `proposals-store.server.ts:301-311`: `finishApprove` sets `state='approved', task_id=$2` in both cases. No column
  records "linked an existing task" vs "created it".
- `label-autotask.ts:105` makes `decided` + proposalId eligible, and `:621` checks only `prop.state !== "approved"`.
  So an approved proposal that LINKED a pre-existing task is indistinguishable from one that created it.
- Fully automatic route, no hand approval needed: email A's own pass gets `alreadyOnBoard`, so A's outcome is `on_board`
  (correctly never eligible), BUT `finish(row,"on_board",pid)` -> `closeConv` puts pid in `convTasked`, and a labelled
  reply B in the same conversation is recorded `decided` with that pid (`:430-433`, or `:449-453` in a later pass).
  B is then a back-fill candidate.
Probe (synthetic, `docs/qc-evidence/VERIFY-actions-label-task-details-2.probe.ts` (run: `bun <file>`), the real `runLabelAutoTask` with an in-memory store copied from the suite):
| probe | setup | observed |
|---|---|---|
| P1 | owner's own task `OWN-1` "Invoice question" (desc "my own notes"); labelled A + reply B, same conversation, one pass; then a pass with detailsRows [A,B] | pass 1: A `on_board`, B `decided`, proposal `approved` taskId `OWN-1`, 0 creates. pass 2: **1 update_task on `OWN-1`**, starts `From email (Outlook label: ToDo)`, ends `my own notes` |
| P1b | same, B in a later pass | A `on_board`, B `decided`; next pass **1 write on `OWN-1`** |
| P2 | proposal hand-approved while the owner's same-title task `OWN-2` was on the board (`finishApprove(pid,"OWN-2")`), email decided | **1 write on `OWN-2`** |
Contract: Q-5 "No (the email did not create it; it may be a task he wrote himself)"; AC-B.14 "O-2 alreadyOnBoard ...
on_board ... 0 update_task calls". The scope addition text says "Never for on_board (a pre-existing task, Q-5)" -- it
guards the record outcome, but the proposal can carry a pre-existing task without the record saying on_board.
Not covered by any test: LTD-SCOPE-D3 only tests a record whose own outcome is on_board.

## 3. NEW FINDING (MEDIUM, scope addition): "one block per task" holds only while the block is the first line
The cross-email path relies only on `startsWithEmailDetails` (mirror `:643`, journey `:402`). Before the scope
addition one record wrote once and was then terminal; now a DIFFERENT email's record can target a task already written.
| probe | setup | observed |
|---|---|---|
| P3 | A created + attached its block; owner then adds a line ABOVE the block; labelled reply B (decided on A's proposal) | B writes again: 2 update_task calls total, **2 marker lines** in the final description (block on block) |
| P4 | A attached; owner DELETES the block; labelled reply B | B **re-adds** the block (2 writes total); the owner's deletion is undone |
The fix log's "next pass they find the block and are recorded attached with 0 writes" is true only when the block is
still the first line.

## 4. Loop-1 findings, full re-derivation (probe2 = `docs/qc-evidence/VERIFY-actions-label-task-details-2.probe2.ts`)
| # | claim | method | result | evidence |
|---|---|---|---|---|
| 1 | none / not_checked / stale -> subject title, also via priorRelated | code `label-autotask.ts:460-485` + probe2 C1 (older PROPOSED proposal "Send Pat the old draft" on the same email) | CONFIRMED | none, not_checked, stale -> created title "Quarterly numbers" (subject). Open verdict with empty to-do -> the proposal's title (contract E-13 / M-4, by design) |
| 2 | every write = block + blank + journey's CURRENT text; unreadable -> no write; reader cannot return another task's text; idempotent | code `:369-420`, `proposals.server.ts:383-413`; journey `execute-tool/index.ts:621-776` + `huddle-proxy/index.ts:222-226` (checked-out tree, may lag origin, G-1) | CONFIRMED, with section 3's exception | output is `JSON.stringify(exec.result)` = `{tasks:[select('*')]}`, so `.tasks[].description` parses; match is by id only (another task or a same-title task cannot be returned; a different id -> null -> no write). Title search ORs significant tokens via `ilike`, newest 50: a renamed task is found by the retry (mirror title is the key); a title of only stopwords -> 0 rows -> read_failed, bounded at 5. Same record is idempotent (journey marker check `:402`); cross-record is not (section 3) |
| 3 | retries read journey, not the mirror | code `:663` passes only title/taskId; `writeDetails` reads `deps.readTaskDescription` | CONFIRMED | mirror description only used for the pre-check `:643` (can only skip) |
| 4 | strip removes every block wherever it sits, keeps owner lines | probe2 C4 | CONFIRMED | top+blank, top no blank, middle, two blocks, CRLF -> owner lines only; lookalike marker line kept; no block -> byte-for-byte |
| 5 | LAT-PG-F3 never calls the real journey | suite output | CONFIRMED | `LAT-PG-F3J GUARD` passed in 11 of 12 runs; the 12th run's one failure was not named (section 6) |
| 6 | failing details query does not stop creation | suite output | CONFIRMED | `PASS LAT-PG-F3D GUARD ... the labelled email is still created (1), kind details_load_failed` (6 of 6 logged runs) |
| S | scope addition: 3 emails -> 1 proposal -> exactly 1 write; dismissed/completed/delegated/on_board never | probe2 S3 + suite LTD-SCOPE-D1..D5, LAT-PG-SCOPE-D | CONFIRMED for a task the approval CREATED: pass 1 = 1 write (block of X2, the earliest received), `details_same_task` = 2; pass 2 = still 1 write total, all three `attached`, outcomes stay `decided`. **REFUTED for a proposal that LINKED a pre-existing task (section 2)**; one-per-task fails when the block is not the first line (section 3) |

## 5. Previously confirmed, re-checked at reduced depth
| item | method | result |
|---|---|---|
| (a) wait predicate bounded | `git diff 3109c181 2eeda1c6` on label-autotask.ts: no hunk touches `labelWaitsForAi` (`:124-132`) | CONFIRMED unchanged |
| (b) Q-5 no write into an on_board record's task | `detailsCandidate :105` excludes `on_board`; LTD-SCOPE-D3 passes | CONFIRMED for the record itself; **bypassed through a decided sibling, section 2** |
| (c) manual Add-as-task makes no extra journey call | `approveDepsFor` (`proposals.server.ts:331`) returns only openTasks/createTask; reader/writer bound only at `actions.server.ts:490-491` | CONFIRMED |
| (d) record-then-act | probe2 D: the attempt record throws -> journey reads 0, writes 0, record stays `created`/`pending`, kind details_record_failed | CONFIRMED |
| (e) public-repo rule | every e-mail address in the 3109c181..2eeda1c6 diff is `@example.test` (1 distinct); the log line `actions.server.ts:505-508` is counts and kind codes only; no console call in label-autotask.ts / email-details-block.ts | CONFIRMED |

## 6. Mutations (mutate.sh, anchors from files, test `bun scripts/actions-view.test.ts`)
| fixer id | defect | must-fail | result |
|---|---|---|---|
| F1-a | `if (p && p.state === "proposed") pid = p.id;` | LTD-V1-1a GUARD | FIRED (control EQUIVALENT), exit 0 |
| S-a | `if (false && claimedTasks.has(taskId))` | LTD-SCOPE-D1b GUARD | FIRED (control EQUIVALENT), exit 0 |
| F2-a | write sends `block` alone | LTD-V1-2a GUARD | FIRED (control EQUIVALENT), exit 0 |
| F4-a | strip gate `startsWith` instead of `includes` | LTD-V1-4c GUARD | FIRED (control EQUIVALENT), exit 0 |
(A first attempt passed "FAIL <name>" as the pattern and got exit 4, nothing tested; re-run with the bare name.)
Flake: actions-view-server failed 1 of 12 runs (65/1, the name was not captured); the other 11 were 66/0. The fix log
reports F5-S1 flaking 1 in 5; probably the same test, but that is an inference.

## 7. Lower finding (LOW, inference, not measured live)
`loadDetailsRows` (`actions.server.ts:338-356`) is `ORDER BY item_at` oldest first, `LIMIT 200`. Rows the SQL selects
but `detailsCandidate` rejects are never made terminal: a `created` record with no `details` key whose label was
removed, and a `decided` record carrying some OTHER category. They stay in the oldest 200 forever. With 200 or more
such rows, newer retries and back-fills are starved permanently. The live count is unknown.

## 8. Verdict: FIX
1. HIGH, section 2: Q-5 / AC-B.14 is violated through the scope addition. A `decided` email whose proposal LINKED a
   pre-existing owner task gets a details block written into that task. This needs no hand approval (P1: two labelled
   emails in one conversation whose subject matches an existing task). No test covers it.
2. MEDIUM, section 3: one block per task depends on the block staying the first line. Owner text above the block makes
   a second block (P3), and an owner-deleted block is re-added (P4). This is reachable only through the scope
   addition's cross-email path.
3. LOW, section 7: LIMIT-200 starvation (inference).
Everything else (loop-1 #1-#6, (a)-(e), the suites, 4 of 4 mutations) holds.
