<!--
WHAT:          Fix log for the loop-2 verification findings on PR #305 (label auto-task details block).
WHY:           VERIFY-actions-label-task-details-2.md returned FIX: #1 HIGH (Q-5 broken via the `decided` back-fill),
               #2 MEDIUM (one block per task held only while the block was the first line), #3 LOW (LIMIT-200 starvation).
SUPERSEDES:    nothing (FIX-verify1-actions-label-task-details.md stays the record of loop 1). SUPERSEDED-BY: nothing -- current.
EVIDENCE:      docs/qc-evidence/VERIFY-actions-label-task-details-2.md; commits on claude_actions-label-task-details after 2eeda1c6.
               THIS REPO IS PUBLIC: synthetic fixtures only (example.test), counts only.
-->
# FIX log: VERIFY-2, label auto-task details

Base: 2eeda1c6. Started 2026-11-30 12:37 UTC, budget 40 minutes. Written as each finding lands.

Decided fixes (from the brief):
1. HIGH: withdraw the scope addition. The details back-fill applies ONLY to records whose own outcome is `created`.
2. MEDIUM: a task with a block anywhere in journey's current text, or any record of which is already attached, never
   gets another write.
3. LOW: loadDetailsRows selects only rows the pass will act on.

## Progress
- [x] VERIFY-2 report added at docs/qc-evidence/VERIFY-actions-label-task-details-2.md (first commit).

## Finding 1 (HIGH): Q-5 broken through the `decided` back-fill -> scope addition WITHDRAWN
Change:
- `label-autotask.ts` `detailsCandidate`: eligible ONLY when the record's own outcome is `created` (the decided branch
  is gone). The retry loop's decided/`approved` check and the created-first sort term are removed (dead now).
- `actions.server.ts` `loadDetailsRows`: the SQL selects only `outcome = 'created'` (the decided OR-branch is gone).
- AC Decisions: the scope-addition paragraph is marked WITHDRAWN and a new paragraph states why (linked vs created
  approvals are indistinguishable; the verifier reached it with no hand approval).
Tests (replacing LTD-SCOPE-D1..D5 and LAT-PG-SCOPE-D, which asserted the withdrawn behaviour):
- LTD-V2-1a GUARD: 3 decided records on an APPROVED proposal with an open task -> 0 writes, 0 journey reads, 0 record
  writes over two passes; detailsCandidate false for decided (unstarted and started) and on_board, true for created.
- LTD-V2-1b: proposal dismissed / completed / delegated -> 0 writes, 0 reads, 0 record writes.
- LTD-V2-1c: on_board -> never touched. LTD-V2-1d: created + decided on one task -> 1 write (the creating email), the
  decided record unchanged. LTD-V2-1e: the loader SQL text never names `decided` / `on_board`.
- LTD-V2-P1 GUARD (verifier P1, fully automatic): owner's own task OWN-1, labelled A + reply B one pass -> A on_board,
  B decided, proposal approved taskId OWN-1, then a details pass: 0 writes, 0 reads, OWN-1 keeps "my own notes".
- LTD-V2-P1b GUARD (verifier P1b, B in a later pass): 0 writes, 0 reads.
- LTD-V2-P2 GUARD (verifier P2, hand-approved linked proposal): 0 writes, 0 reads, 0 record writes.
- LAT-PG-V2-1 GUARD (REAL SQL, local PG 16): decided labelled / unlabelled / started / no proposal and on_board -> none
  selected.
Suites: tsc exit 0; actions-view 463/0; actions-view-server 66/0 (local PG 16); actions-accuracy 103, correspondence-
ingest 196, meeting-triage 69, needs-you 77, redteam-correspondence 77, report-saves-verdicts 39, task-proposals 199,
correspondence-ledger-sql 87, meeting-triage-server 7 (all 0 failed); bun test 4 files 161 pass 0 fail.

Mutations (mutate.sh, anchors from files, exit 0 = FIRED with EQUIVALENT control):
| id | defect reinstated | file | must-fail | result |
|---|---|---|---|---|
| V2-1a | detailsCandidate admits `decided` + proposalId again | label-autotask.ts | LTD-V2-P1 GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-1b | loadDetailsRows selects labelled `decided` rows again | actions.server.ts (server suite, local PG 16) | LAT-PG-V2-1 GUARD | FIRED (control EQUIVALENT), exit 0 |
Pushed 7c1c7e18.

## Finding 2 (MEDIUM): one block per task held only while the block was line 1
Change:
- `email-details-block.ts`: NEW `containsEmailDetails` (a marker line `From email (Outlook label: ...)` anywhere,
  CRLF-safe). Wide on purpose: it can only stop a write.
- `label-autotask.ts`: both block checks (journey's read text in writeDetails, the mirror pre-check in the retry loop)
  use `containsEmailDetails` instead of `startsWithEmailDetails`. NEW dep `attachedProposalIds` (null = read failed);
  writeDetails first resolves those proposals' task ids once per pass (`doneTasks`): a task in that set -> terminal
  NEW kind `task_has_block` (0 reads, 0 writes, never later); unknown -> `details_lookup_failed`, nothing written,
  nothing charged (the creating pass keeps its record `created` / `pending` for the next pass).
  `DETAILS_KINDS` / `DETAILS_TERMINAL_KINDS` are now one exported list each (readAutoTaskRecord reads DETAILS_KINDS).
- `actions.server.ts`: NEW `loadAttachedDetailsProposals` (records with detailsAttached = true and a proposal); the
  heartbeat pass reads it best-effort (failure -> null + kind details_load_failed); loadDetailsRows' terminal list adds
  `task_has_block`; test seam `overrides.loadAttachedDetailsProposals`.
- AC Decisions: a paragraph stating the rule.
Why the end-to-end P3/P4 can no longer happen at all: after #1 the second email (B, `decided`) is never a candidate. The
two guards above close the remaining route: two `created` records on one task id (journey handing back an existing id,
or a crash-retry of the same record after the owner wrote above the block).
Tests: LTD-V2-2 (containsEmailDetails table), LTD-V2-2a GUARD (journey text: block below an owner line -> 0 writes,
attached), LTD-V2-2a' (mirror text, 0 journey reads), LTD-V2-2b GUARD (another record attached, owner removed the
block -> 0 writes over two passes, task_has_block, terminal), LTD-V2-2c GUARD (attached list null -> 0 writes, record
untouched), LTD-V2-2d GUARD (creating pass gets an attached task id -> created, 0 writes, task_has_block), LTD-V2-2e
(heartbeat wiring), LTD-V2-P3 / P4 GUARD (verifier P3 / P4 end to end -> 1 write in total; 1 marker line / block stays
deleted), LAT-PG-V2-2 (REAL SQL: the attached-proposals read).
Suites: tsc exit 0; actions-view 472/0; actions-view-server 67/0 (local PG 16); related suites unchanged counts, all 0
failed; bun test 161 pass 0 fail.

Mutations for finding 2 (mutate.sh, `bun scripts/actions-view.test.ts`, exit 0 = FIRED with EQUIVALENT control):
| id | defect reinstated | must-fail | result |
|---|---|---|---|
| V2-2a | writeDetails' journey-text check back to line 1 only | LTD-V2-2a GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-2b | the attached-task (doneTasks) check disabled | LTD-V2-2b GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-2c | an unreadable attached list treated as empty (fail open) | LTD-V2-2c GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-2d | the retry loop's mirror pre-check back to line 1 only | LTD-V2-2a' the MIRROR | FIRED (control EQUIVALENT), exit 0 |
Pushed 43735901.

## Finding 3 (LOW): LIMIT-200 starvation
Change (`actions.server.ts` `loadDetailsRows(owners, labels)`, called with `s.autoTaskLabels`): the SQL now returns
only rows the pure pass can act on: outcome `created`, `done` true, not attached / gave up / at DETAILS_MAX_ATTEMPTS /
a terminal kind, AND either the step already started (details pending / attempting / failed: AC-B.19 keeps going after
a label removal) OR a stored category matches a configured label. The label test is a deliberate SUPERSET of
matchedAutoTaskLabel: NEW pure `detailsLabelKeys` (labelKey with every JS `\s` character removed) compared with
`lower(regexp_replace(category, DETAILS_LABEL_SPACE_CLASS + '+', '', 'g'))`; `DETAILS_LABEL_SPACE_CLASS` is ONE string
(String.raw, `\uXXXX` escapes) valid in both a JS RegExp and a PostgreSQL ARE. detailsCandidate() stays the
authority. No record is marked terminal, so a record whose label is re-added later is still back-filled (the owner's
"only while labelled" scope is unchanged).
Residual (inference, not measured): JS `toLowerCase` and PostgreSQL `lower()` could differ on exotic non-ASCII letters;
then the SQL could miss a row the matcher would accept (that row is not back-filled, never wrongly written).
Tests: LAT-PG-V2-3 GUARD (REAL SQL, local PG 16: 205 OLDER never-actionable rows -- unlabelled / another label /
purged unstarted / at the attempt cap / gave up / not done -- and 2 NEWER qualifying rows, one labelled
`" action<NBSP>NEEDED "`, one started with its label removed -> exactly the 2 newer rows), LAT-PG-V2-3 (every selected
row passes detailsCandidate), LAT-PG-V2-3 (no labels -> only started rows), LTD-V2-3 (detailsLabelKeys table; the
superset property over 7 spellings; the shared class equals JS `/\s/` on every code point 0..0x3000 and U+FEFF),
LTD-V2-3 (SQL text + the heartbeat hands `s.autoTaskLabels`). LTD-AC-B.17 / B.19's literal updated for the new
argument (CHANGED by VERIFY-2 #3 in its name).
Suites: tsc exit 0; actions-view 474/0; actions-view-server 70/0 (local PG 16); actions-accuracy 103, correspondence-
ingest 196, meeting-triage 69, needs-you 77, redteam-correspondence 77, report-saves-verdicts 39, task-proposals 199,
correspondence-ledger-sql 87, meeting-triage-server 7 (all 0 failed); bun test 161 pass 0 fail.

Mutations for finding 3 (mutate.sh, `bun scripts/actions-view-server.test.ts`, local PG 16, exit 0 = FIRED with
EQUIVALENT control):
| id | defect reinstated | must-fail | result |
|---|---|---|---|
| V2-3a | the label / step-started clause made always true (the old "every created record" selection) | LAT-PG-V2-3 GUARD | FIRED (control EQUIVALENT), exit 0 |
| V2-3b | the `done = true` clause removed | LAT-PG-V2-3 GUARD | FIRED (control EQUIVALENT), exit 0 |
Pushed ede9dfaa.

## Final state
All three VERIFY-2 findings fixed, tested and mutation-proved (8 of 8 mutations FIRED with an EQUIVALENT control).
Not done: nothing from the brief. Not run here: no live DB / journey / deploy (out of scope); the actions-view-server
flake the verifier saw (1 failure in 12 runs, unnamed) was not seen in this loop's unmutated runs (66/0, 67/0, 70/0
x2, plus the mutate.sh baselines and controls, which all passed), which is not proof it is gone.
