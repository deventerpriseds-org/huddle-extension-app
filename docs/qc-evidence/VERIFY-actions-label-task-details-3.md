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

## VERIFY-2 #3 (LIMIT-200 starvation) -- CONFIRMED FIXED, one LOW residual measured
- LAT-PG-V2-3 GUARD read (scripts/actions-view-server.test.ts:768-786): 201 stale + 4 never-actionable rows (purged
  unstarted, attempts 5, gave up, done=false) dated 2020, two qualifying rows dated 2026-11-29 (label `" action NEEDED "`,
  and a started row with no label). Asserts exactly `["lat-dq1","lat-dq2"]`. Passed in all 3 server runs.
- SQL vs `detailsCandidate` read clause by clause: outcome created, done, detailsAttached, detailsGaveUp, attempt cap,
  terminal kinds (now including task_has_block), started kinds `pending/attempting/failed` = the non-terminal entries of
  DETAILS_KINDS. Consistent. Purged STARTED rows are still selected by the `details IN (...)` branch (inference from
  the SQL text; no real-SQL test covers it); purged UNSTARTED rows were never candidates in the pure pass either, so
  AC-B.20 behaviour is unchanged.
- The space class works in PostgreSQL (observed, local PG 16):
  `regexp_replace(E'a b　c﻿d e', <DETAILS_LABEL_SPACE_CLASS>+, '', 'g')` -> `abcde`.
- **LOW residual, mechanism OBSERVED:** the fix log's "lower() vs toLowerCase" note is real and locale-dependent. In
  this sandbox's default-locale cluster (`LANG=` empty -> C ctype, the same way the server suite's initdb runs):
  `lower('ÉTÉ Ä')` -> `ÉtÉ Ä` (ASCII only); with `collate "und-x-icu"` -> `été ä`. JS `labelKey` gives `été ä`. So
  on a C-ctype database the SQL is NOT a superset for non-ASCII letters in a different case: a never-started
  `created` record labelled e.g. `ÉTÉ` while the configured label is `été` is not returned, so not back-filled.
  Direction: a missing back-fill only, never a wrong or second write. Production DB ctype NOT checked (no live DB
  calls this loop). Inference: Azure PG flexible defaults to en_US.utf8, where lower() folds these.
  Fix options (not decided here): `lower(... COLLATE "und-x-icu")`, or drop `lower()` from the SQL and compare with
  `ILIKE`/case-insensitive ICU, or accept and document.

## Mutations (mutate.sh, anchors from files, `bun scripts/actions-view.test.ts`, bare test name)
| id | defect reinstated | must-fail | result |
|---|---|---|---|
| V2-1a | detailsCandidate admits `decided` + proposalId | LTD-V2-P1 GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-2b | `if (false && done.has(taskId))` | LTD-V2-2b GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-2a | journey-text block check back to line-1 only | LTD-V2-2a GUARD | FIRED (control EQUIVALENT), exit 0 |
Each: `restored: ... matches HEAD`, `tree clean`.

## Loop-1 claims, reduced depth (diff 2eeda1c6..9abaf051 read; named tests)
- 1 subject title / 2 block + journey's current text, unreadable -> no write / 3 retries read journey: diff touches
  only the block-presence test (`startsWithEmailDetails` -> `containsEmailDetails`, wider = fewer writes) and adds the
  doneTasks gate before the read. LTD-AC-B.1 GUARD, LTD-AC-B.12, LTD-AC-B.11 PASS. CONFIRMED.
- 4 strip keeps owner lines: email-details-block.ts diff is additive only (new containsEmailDetails). CONFIRMED.
- 5 LAT-PG-F3J GUARD PASS (0 journey calls) x3. CONFIRMED.
- 6 details-query failure does not stop creation: LAT-PG-F3D GUARD PASS; the new attached-list read sits in its own
  try/catch -> null -> 0 details writes, creation untouched (P5b: created, then retried next pass). CONFIRMED.
- (a) bounded wait / (c) manual Add-as-task (F5-5 GUARD PASS) / (d) record-then-act (RTL-5b PASS; P5b saves the
  `pending` record before any write) / (e) public repo (the src+test diff contains no e-mail address at all): CONFIRMED.
- No UI file in the diff (`src/components`, `src/routes` untouched): zero UI claims, so no browser UAT is owed.

## Challenge the radius
- Inside the radius, not in the brief: `loadAttachedDetailsProposals` has no LIMIT and doneTasks calls
  `store.getMany(owners, allAttachedPids)` once per pass that writes. It grows with every attached email forever. Any
  failure there fails CLOSED (0 details writes, LTD-V2-2c), so the risk is a silent stall of ALL details writes once
  that read gets slow or fails, not a wrong write. LOW, inference (not load-tested).
- Test name `LTD-AC-B.19 / B.20 ... keeps purged rows` is a SQL-text check (asserts the `purged` column expression
  exists), not behaviour; the behaviour for purged started rows has no real-SQL test. LOW (coverage gap).

## Verdict: SHIP
All three VERIFY-2 findings re-derived as fixed (probes P1/P1b/P2: 0 writes; P3/P4 and R-variants: 1 write total,
deleted block never re-added; starvation guard real). No HIGH/MEDIUM finding. Three LOW items above, none of which can
write a wrong or second block.
