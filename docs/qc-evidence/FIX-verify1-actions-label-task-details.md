<!--
WHAT:          Fix log for VERIFY loop 1 of the label auto-task details change (findings 1-6 of
               docs/qc-evidence/VERIFY-actions-label-task-details-1.md section 9): change, test name, mutation result.
WHY:           The verifier returned FIX (one Tier 1 contract violation: a none / not_checked / stale verdict titled the
               task with an older stored to-do) plus five lower findings; the coordinator decided each fix.
SUPERSEDES:    nothing.  SUPERSEDED-BY: nothing -- current.
EVIDENCE:      branch claude_actions-label-task-details, base 3109c181. Contract docs/qc-evidence/AC-actions-label-task-details.md.
               THIS REPO IS PUBLIC: synthetic fixtures only (example.test), counts and kind codes only.
-->

# FIX: VERIFY-1 findings, label auto-task details

Base: 3109c181. One section per finding, appended as each lands (commit + push per finding).

## Finding 1 (HIGH): none / not_checked / stale verdict titled the task with an older proposal's to-do
Change (label-autotask.ts, runLabelAutoTask "Which proposal?" block):
- The CURRENT verdict's `proposalId` is approved (its title reused) only when that verdict is `open`
  (`openVerdict && p && p.state === "proposed"`). A `none` / `not_checked` re-judge keeps an older judgement's id
  (pipeline.ts X-5 keepId), so it is no longer a title source. The DECIDED check on that id is unchanged and runs for
  every status (a decided proposal still stops creation).
- The `priorRelated` reuse (stale / absent verdict, or no proposal on the verdict) now reuses an open proposal of this
  email only when its `normTitle` equals the title this pass would create. Otherwise the pass upserts the label proposal
  with the subject title (once-per-email / once-per-conversation / decided rules untouched).
- "Open with a to-do" is read as `status === "open"`: an open verdict's proposal is titled with its to-do, else its
  quote (M-4), and contract row E-13 (open, empty to-do, quote-titled P -> title = the quote) stays as written.
Tests (scripts/actions-view.test.ts, LTD block after E-19):
- `LTD-V1-1a GUARD` none + older PROPOSED proposal -> subject title.
- `LTD-V1-1b GUARD` not_checked + older PROPOSED proposal -> subject title.
- `LTD-V1-1c GUARD` stale (thread verdict null) and absent (no thread) past grace + older PROPOSED proposal -> subject.
- `LTD-V1-1d` none + older DECIDED proposal -> 0 creates, outcome decided.
Mutations (`mutate.sh`, anchors from files):
| id | defect reinstated | named test | result |
|---|---|---|---|
| F1-a | `if (p && p.state === "proposed") pid = p.id;` (any verdict status) | LTD-V1-1a GUARD | FIRED (control EQUIVALENT), exit 0 |
| F1-b | `prior.find((p) => p.sameItem && p.state === "proposed")` (any title) | LTD-V1-1c GUARD | FIRED (control EQUIVALENT), exit 0 |
Suites: tsc exit 0; actions-view 440/0; actions-accuracy 103, correspondence-ingest 196, meeting-triage 69, needs-you 77,
redteam-correspondence 77, report-saves-verdicts 39, task-proposals 199, actions-view-server 63,
correspondence-ledger-sql 87, meeting-triage-server 7 (all 0 failed); bun test x4 161 pass 0 fail.
Residual (not changed, pre-existing): the older proposal stays `proposed` in the store; whether Actions lists it next to
the new subject-titled task is the existing Actions listing rule, not this pass.

