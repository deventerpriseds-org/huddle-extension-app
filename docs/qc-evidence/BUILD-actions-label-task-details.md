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
  - Pushed 54a2dc10. (HEAD had already moved to the coordinator's 005d0a8f through the shared branch ref; the merge
    was a no-op; a stale index entry for .claude/actions.md was restored, not committed.)
- Chunk 2 (tests): section `LTD` inside the LAT block of scripts/actions-view.test.ts, 89 new checks.
  - Rendering R-1..R-19 + the 4a example byte-for-byte; strip; detailsDescription (AC-B.12 unit).
  - Wait decision table E-1..E-11, E-6 (aiWaitFor), E-20/E-21 + AC-A.10/A.11 through the REAL attachThreads,
    AC-A.7(c) inPlan through the REAL attachThreads (owner-sent, outside window, email source off).
  - Pass: AC-A.1, A.2, A.4, A.5 (E-12..E-19), A.7 (a)-(f), A.8, A.12, A.13, A.14, A.15; A.9 resolver + stale-client
    guard + save binding + UI field.
  - Details: AC-B.1, B.3, B.4, B.5/E-22, B.6/E-23 (ok:false and throw), B.7, B.8, B.9 (in / not open / reopened /
    board read failed), B.10/E-25, B.11/E-32, B.12/E-31, B.13 (matchOpenTitle), B.14, B.15, B.16, B.17 (cap +
    deadline), B.19/E-24, B.20/E-35, E-26, E-27, E-28..E-30.
  - Back-fill: AC-C.2, C.3, C.4, C.5, C.6, C.7, and the owner scope (pre-existing record, label gone -> untouched).
  - AC-D.1/D.2 (console captured + results grepped for 5 synthetic sentinels), D.3, D.4; AC-P.2, P.3; AC-R.2.
  - Results: `bun scripts/actions-view.test.ts` 436 passed, 0 failed. Related suites green: actions-accuracy 103,
    correspondence-ingest 196, meeting-triage 69, needs-you 77, redteam-correspondence 77, report-saves-verdicts 39,
    task-proposals 199, actions-view-server 63, correspondence-ledger-sql 87, meeting-triage-server 7; `bun test`
    inbound-alert-exclusions + one-request-one-task + raw-create-dedup + timeout-no-rerun 161 pass. Typecheck clean.
  - Pushed fbd66eca.

## Mutation proofs (`mutate.sh <file> <anchor> <replacement> "bun scripts/actions-view.test.ts" <test name>`)
Every row: exit 0 = FIRED with an EQUIVALENT comment-only control, unless stated. Anchors were files (scratchpad).

| id | defect reinstated | file | named test | result |
|---|---|---|---|---|
| M01 | wait branch removed | label-autotask.ts | LTD-AC-A.1 GUARD | FIRED (control EQUIVALENT) |
| M02 | wait with no grace bound | label-autotask.ts | LTD-AC-A.4 GUARD | FIRED (control EQUIVALENT) |
| M03 | not_checked uses the stored to-do as title | label-autotask.ts | LTD-E-18 / AC-A.5 GUARD | FIRED (control EQUIVALENT) |
| M04 | inPlan from attachThreads' email-forced units | actions.server.ts | LTD-AC-A.7(c) GUARD | FIRED (control EQUIVALENT) |
| M05 | stored grace 0 reseeded to 60 | actions.ts | LTD-AC-A.9 GUARD | FIRED (control EQUIVALENT) |
| M06 | stale verdict used | actions.server.ts | LTD-E-20 / E-21 / AC-A.10 / AC-A.11 GUARD | FIRED (control EQUIVALENT) |
| M07 | creating-pass details write dropped | label-autotask.ts | LTD-AC-B.1 GUARD | FIRED (control EQUIVALENT) |
| M08 | update also sends `status` | proposals.server.ts | LTD-AC-B.1 / AC-B.2 GUARD | FIRED (control EQUIVALENT) |
| M09 | AI note printed for every verdict | label-autotask.ts | LTD-AC-B.3 GUARD | FIRED (control EQUIVALENT) |
| M10 | body text appended to the block | label-autotask.ts | LTD-AC-B.4 GUARD | FIRED (control EQUIVALENT) |
| M11 | null task id looked up by title | label-autotask.ts | LTD-AC-B.5 / E-22 GUARD | FIRED (control EQUIVALENT) |
| M12 | details failure un-does the record / spends a create attempt | label-autotask.ts | LTD-AC-B.6 / E-23 GUARD | FIRED (control EQUIVALENT) |
| M13 | details bound removed (DETAILS_MAX_ATTEMPTS 1000) | label-autotask.ts | LTD-AC-B.7 GUARD | FIRED (control EQUIVALENT) |
| M14 | write made without its record (save error swallowed) | label-autotask.ts | LTD-AC-B.8 | FIRED (control EQUIVALENT) |
| M15 | open check skipped | label-autotask.ts | LTD-AC-B.9 / AC-C.4 / E-28 / E-29 GUARD | FIRED (control EQUIVALENT) |
| M16 | `detailsAttached` dropped from detailsIsTerminal | label-autotask.ts | LTD-AC-B.10 GUARD | **INERT, behaviourally equivalent**: every attached record also carries `details: "attached"`, which is terminal on its own. Not a hole; replaced by M16b |
| M16b | a successful write is not recorded as attached | label-autotask.ts | LTD-AC-B.10 GUARD | FIRED (control EQUIVALENT) (after the B.10 test was given a mirror-lag board, so the marker check cannot mask it) |
| M17 | marker check removed | label-autotask.ts | LTD-AC-B.11 | FIRED (control EQUIVALENT) |
| M18 | retry writes the block alone | label-autotask.ts | LTD-AC-B.12 / E-31 GUARD | FIRED (control EQUIVALENT) |
| M19 | block not stripped before matchOpenTitle rule 2 | create-task-core.ts | LTD-AC-B.13 GUARD | FIRED (control EQUIVALENT) |
| M20 | writer added inside approveDepsFor | proposals.server.ts | LTD-AC-B.15 GUARD | FIRED (control EQUIVALENT) |
| M21 | details writes ignore the deadline | label-autotask.ts | LTD-AC-B.17 past the deadline | FIRED (control EQUIVALENT) |
| M22 | retries selected by label only | label-autotask.ts | LTD-AC-B.19 / E-24 GUARD | FIRED (control EQUIVALENT) |
| M23 | unlabelled pre-existing records back-filled | label-autotask.ts | LTD-SCOPE GUARD | FIRED (control EQUIVALENT) |
| M24 | back-fill step removed | label-autotask.ts | LTD-AC-C.2 GUARD | FIRED (control EQUIVALENT) |
| M25 | back-fill routed through creation | label-autotask.ts | LTD-AC-C.3 GUARD | FIRED (control EQUIVALENT) |
| M26 | per-pass details cap 100 | label-autotask.ts | LTD-AC-C.6 / AC-B.17 GUARD | FIRED (control EQUIVALENT) |
| M27 | block text put in the result kinds | label-autotask.ts | LTD-AC-D.1 / D.2 GUARD | FIRED (control EQUIVALENT) |
| M28 | second board read for the details | label-autotask.ts | LTD-AC-P.2 GUARD | FIRED (control EQUIVALENT) |

## AC status (observed vs not)
- Satisfied offline (tests above): A.1, A.2, A.4, A.5, A.6 (existing), A.7 (a)-(f) [(c) "uninvolved-hidden" applies to
  Teams only; an email row has no such state], A.8, A.10, A.11, A.12, A.13, A.14, A.15; B.1/B.2 (args, offline),
  B.3-B.17 (B.17's two-instance part rests on the existing withLabelAutoTaskLock + LAT-PG-F3 real-PG test: the
  details step runs inside that lock), B.19 (for records created by this code), B.20; C.2-C.7; D.1-D.4; P.2, P.3;
  R.1 (all existing suites green), R.2, R.3 (classify pass untouched; it reuses the same usedToday number).
- AC-A.3: met in its "no later than pass N+1" form. The pass ORDER was deliberately NOT changed (the label pass still
  runs before the classify pass), so the heartbeat budget is unchanged. No heartbeat-level fake-clock test: the
  heartbeat (runActionsClassify) is not offline-testable; LTD-AC-A.2 shows the next label pass creates with P.title.
- AC-A.9 Playwright (`verify-uat.yml`): NOT RUN -- needs a deploy; out of this brief (no merge / deploy).
- AC-B.1 / B.2 live check, AC-B.18 reconciliation, AC-C.1 measurement (the count of writes the first pass will make,
  to be stated to the owner BEFORE deploy): NOT RUN -- live DB / journey reads are outside this brief.
- AC-B.19 vs the owner scope: a record the details step never ran for (the pre-existing created tasks) is back-filled
  only while its email still carries a configured label (owner scope update); a record created by this code keeps
  retrying even if the label is removed. Test LTD-SCOPE + LTD-AC-B.19.
- AC-P.1 (100-email timed heartbeat): no dedicated test; the shared deadline and both per-pass caps are tested.
- Section E (categories back-fill): DROPPED by the owner scope; no code.
- Gap G-2 (journey's own create dedup reading descriptions) was not checked: journey-voice is outside this change.

## AC-C.1 measurement (pre-deploy, 2026-11-30, counts only)
Ledger rows labelled "Action Needed" with autotask outcome created: 10, every one with an approved proposal and a known
journey task id. journey public.tasks for those 10 ids: all open (TODO 5, UP_NEXT 2, BACKLOG 3); 7 already carry a
journey-written description (kept, per Q-2: only the creating pass replaces). First deployed pass edits at most 10 tasks.
