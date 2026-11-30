<!--
WHAT:          Build log for docs/qc-evidence/AC-actions-label-task-details.md (label auto-task waits for the AI verdict,
               then attaches a fixed, model-free email-details block to the journey task it created).
WHY:           Owner request (see the AC file's WHY). This log records changes per AC id, test names and mutation results.
SUPERSEDES:    nothing (a previous attempt was killed before saving anything).
SUPERSEDED-BY: nothing -- current.
EVIDENCE:      branch claude_actions-label-task-details, base 51949575 (AC commit). THIS REPO IS PUBLIC: synthetic data only.
-->

# BUILD: label auto-task details

## Scope as briefed (owner scope update)
- Only emails carrying a configured auto-task label are in scope.
- AC section E (categories back-fill) is DROPPED: no code for it.
- Section C: only back-fill details onto created tasks whose email CURRENTLY carries a configured label.
- Q-1..Q-6 take their written defaults.

## Design (read from code at 51949575, before editing)
- A (wait): a pure predicate `labelWaitsForAi` in label-autotask.ts. The server binding computes, per row, `inPlan`
  from `threadUnits(assembled, s)` with the owner's REAL settings (the classifier's own unit set, M-2), not
  attachThreads' email-forced set. `aiOn` = classifyEnabled(s, true); `capLeft` = dailyCap - usedToday > 0 (daily
  allowance only). `usedToday` is read ONCE per heartbeat, before the label pass, and the classify pass reuses the
  same number (AC-P.3: zero extra reads). Pass ORDER is unchanged (label pass before classify), so AC-A.3 holds in
  its "no later than pass N+1" form and the heartbeat wall-clock budget is unchanged.
- Grace: new `labelAiWaitMinutes` on actions_settings (seed 60, clamp 0..1440, non-number -> 60), stale-client guard
  like keepStoredAutoTaskLabels, number field next to "Outlook labels that create a task".
- B (details): a pure, import-free module `lib/actions/email-details-block.ts` builds the fixed block and strips it.
  The write goes through invokeJourneyTool `update_task` with ONLY {task_id, description} (a new dep
  `updateTaskDescription`, not part of approveDepsFor, so manual approve is untouched, AC-B.15). Details state lives
  on the existing autotask record (detailsAttached / detailsAttempts / detailsGaveUp / details kind).
- C (back-fill) + B retries: a second step of the same pass, same lock, same single board read (now carrying
  `description`), its own selection by RECORD (outcome created, details not terminal). Owner scope: a record with
  NO details state yet (the pre-existing tasks) is back-filled only while its email currently carries a configured
  label; a record whose creation pass already started the details step keeps retrying even if the label was removed
  (AC-B.19 for tasks created by this code).
- AC-B.13: matchOpenTitle strips the block before rule 2 reads a description (one chokepoint for every caller).

## Log
- (start) Read the AC file and the key files. Design above.
- Chunk 1 (implementation, tests next):
  - NEW `src/features/huddle/lib/actions/email-details-block.ts` -- AC 4a / R-1..R-19: buildEmailDetailsBlock,
    foldDetailsField, capDetailsField, detailsSender, detailsReceived, startsWithEmailDetails, stripEmailDetailsBlock,
    detailsDescription. Import-free.
  - `tasks/create-task-core.ts` matchOpenTitle -- AC-B.13: strips a leading details block before rule 2.
  - `actions/actions.ts` -- AC-A.9: `labelAiWaitMinutes` (LABEL_AI_WAIT_DEFAULT 60, MAX 1440, resolveLabelAiWait),
    payloadLacksLabelAiWait / keepStoredLabelAiWait (stale-client guard). `actions.server.ts` saveActionsSettings
    applies it with still at most one stored-row read.
  - `actions/label-autotask.ts` -- AC-A.1/A.7/A.13/A.14 labelWaitsForAi (checked before any record / approval / board
    use); AC-B.1/B.5/B.6/B.7/B.8/B.12/B.17 creating-pass details write (record-then-act, DETAILS_MAX_ATTEMPTS 5,
    DETAILS_PER_PASS 10, deadline); AC-B.9/B.11/B.12/B.19/B.20 + C.2..C.6 retry / back-fill step (detailsCandidate,
    one board read, getMany for the proposal task_id); AC-R.2 readAutoTaskRecord reads the new fields.
  - `actions/actions.server.ts` -- attachThreads sets `inPlan` from classifierEmailIds (threadUnits with the REAL
    settings, M-2); loadLabelRows also reads content.from / receivedAt; NEW loadDetailsRows (by record, purged rows
    included); aiWaitFor; runLabelAutoTaskPass gets usedToday (ctx), detailsRows, timeZone, the description writer;
    runActionsClassify reads usedToday ONCE before the label pass and the classify pass reuses it (AC-P.3); pass
    ORDER unchanged. Log line adds waiting / details_* counts only (AC-D.1).
  - `proposals/proposals.server.ts` -- openTasks carries `description` (M-7); NEW taskDescriptionWriterFor (update_task
    with exactly {task_id, description}; NOT in approveDepsFor, so manual approve is unchanged, AC-B.15).
  - `proposals/engine.ts` -- ApproveDeps.openTasks type allows `description` (approveProposal does not read it).
  - `components/ActionsView.tsx` -- AC-A.9 "Wait for the AI's to-do" minutes field after the labels field.
  - Typecheck (`tsc --noEmit -p .`): clean. `bun scripts/actions-view.test.ts`: 347 passed, 0 failed (no regression).
