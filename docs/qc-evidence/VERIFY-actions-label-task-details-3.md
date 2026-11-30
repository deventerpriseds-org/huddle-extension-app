<!--
WHAT:          Verifier loop 3 for PR #305 (label auto-task details block), head 9abaf051.
WHY:           Re-derive the three VERIFY-2 fixes (Q-5 via decided, one block per task, LIMIT-200 starvation) and
               re-confirm loop-1 claims at reduced depth.
SUPERSEDES:    nothing (VERIFY-actions-label-task-details-2.md stays the loop-2 record). SUPERSEDED-BY: nothing -- current.
EVIDENCE:      this file; probe docs/qc-evidence/VERIFY-actions-label-task-details-3.probe.ts. PUBLIC REPO: synthetic only.
-->
# VERIFY loop 3: actions-label-task-details (head 9abaf051)

Started 2026-11-30 12:56 UTC, budget 25 min. Written per claim. No live DB / MCP / journey calls; local PG 16 only.

## Suites (observed)
- `npx tsc --noEmit -p .` exit 0.
- `bun scripts/actions-view.test.ts`: `474 passed, 0 failed`.
- `bun scripts/actions-view-server.test.ts` x3 (local PG 16): `70 passed, 0 failed` x3.
- actions-accuracy 103/0, correspondence-ingest 196/0, meeting-triage 69/0, needs-you 77/0, redteam-correspondence 77/0,
  report-saves-verdicts 39/0, task-proposals 199/0, correspondence-ledger-sql 87/0, meeting-triage-server 7/0.
- `bun test` raw-create-dedup + inbound-alert-exclusions + timeout-no-rerun + one-request-one-task: `161 pass 0 fail`.

## VERIFY-2 #1 (Q-5 via decided) -- CONFIRMED FIXED
Loop-2 probes P1, P1b, P2 re-run verbatim against 9abaf051 (`bun docs/qc-evidence/VERIFY-actions-label-task-details-3.probe.ts`):
```
P1 pass1 outcomes on_board decided ... prop [["approved","OWN-1"]] creates 0 upd 0
P1 pass2 upd [] kinds {}
P1b outcomes on_board decided
P1b pass3 upd [] {}
P2 upd [] {}
```
0 writes into the owner's task in all three (loop 2 observed 1 write each). Code: `detailsCandidate` returns false
unless `rec.outcome === "created"`; loadDetailsRows SQL has `outcome = 'created'` only.

## VERIFY-2 #2 (one block per task) -- CONFIRMED FIXED
Loop-2 P3/P4 verbatim (deps without attachedProposalIds, the loop-2 shape) and R-variants wiring the attached list the
way the heartbeat does:
```
P3 upd total 1 marker lines in final desc 1 {}
P4 upd total 1 final starts with block false {}
P3R A created attached B decided upd total 1 marks 1 {}
P4R upd total 1 marks 0 {}
```
`task_has_block` vs the CREATING record (the brief's question), probes P5a-e:
```
P5a A created attached upd 1 marks 1 {}                                     (fresh task: writes its block)
P5b pass1 created pending attempts 0 {"autotask:details_lookup_failed":1} | pass2 attached upd 1 {}   (null list: deferred, not lost)
P5c B created attached upd total 2 marks per task 1,1 {}                     (unrelated attached record: no interference)
P5d B created task_has_block upd total 1 marks 1 {"autotask:details_task_has_block":1}  (journey returns an already-attached id)
P5e A attached B attached upd total 1 marks 1 {"autotask:details_already_attached":1} {}  (same new id twice in one pass)
```
Observed: the creating record is closed `task_has_block` ONLY when its task id already belongs to an attached record
(P5d), which is the intended one-block-per-task rule. Inferred (from code, not probed exhaustively): a task id enters
doneTasks only via a record with detailsAttached = true, and that flag is set only after a write succeeds or a marker
line was found in the text, so a creating record cannot be closed before ANY block reached its task.
