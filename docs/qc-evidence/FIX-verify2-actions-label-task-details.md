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
