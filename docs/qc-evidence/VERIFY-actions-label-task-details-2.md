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
