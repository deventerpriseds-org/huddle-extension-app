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
