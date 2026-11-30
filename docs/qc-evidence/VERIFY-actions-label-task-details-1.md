<!--
WHAT:          Independent verification (loop 1) of PR #305, branch claude_actions-label-task-details at af446164.
WHY:           Tier 1 change (auto-creates owner board tasks, writes model text into journey task descriptions).
SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
EVIDENCE:      this file; contract docs/qc-evidence/AC-actions-label-task-details.md; build log BUILD-actions-label-task-details.md.
               THIS REPO IS PUBLIC: synthetic data only.
-->
# VERIFY: label auto-task details, loop 1

Head verified: af446164 (detached checkout of origin/claude_actions-label-task-details).

(sections appended as each AC group finishes)

## 1. Suites (observed, run by the verifier at af446164)
| suite | result |
|---|---|
| `bun scripts/actions-view.test.ts` | `436 passed, 0 failed`, exit 0 |
| `npx tsc --noEmit -p .` | exit 0, no output |
| actions-accuracy / correspondence-ingest / meeting-triage / needs-you / redteam-correspondence | 103 / 196 / 69 / 77 / 77 passed, 0 failed |
| report-saves-verdicts / task-proposals / actions-view-server / correspondence-ledger-sql / meeting-triage-server | 39 / 199 / 63 / 87 / 7 passed, 0 failed |
| `bun test` raw-create-dedup, inbound-alert-exclusions, timeout-no-rerun, one-request-one-task | `161 pass, 0 fail` |
Matches the BUILD log's numbers exactly.

## 2. Mutations re-run by the verifier (`mutate.sh`, anchors from files, tree clean before and after)
| id | defect reinstated | named test | outcome | exit |
|---|---|---|---|---|
| V-M1 (= builder M01) | wait branch disabled (`if (false && deps.aiWait ...)`), label-autotask.ts:252 | `LTD-AC-A.1 GUARD` | FIRED (control EQUIVALENT) | 0 |
| V-M2 (= M15) | open check skipped (`openById.get(taskId) ?? {id: taskId,...}`), label-autotask.ts:566 | `LTD-AC-B.9 / AC-C.4 / E-28 / E-29 GUARD` | FIRED (control EQUIVALENT) | 0 |
| V-M3 (= M19) | block not stripped before rule 2, create-task-core.ts:109 | `LTD-AC-B.13` | FIRED (control EQUIVALENT) | 0 |
| V-M4 (= M07) | creating-pass write replaced by a record that only CLAIMS attached, label-autotask.ts:508 | `LTD-AC-B.1 GUARD` | FIRED (control EQUIVALENT) | 0 |
`git status --short` after all four: only this report untracked.

## 3. Section A (wait predicate) -- adversarial probes
Probe file (synthetic, not committed): scratchpad `probe.ts`, run with bun against the branch's own modules.
Observed:
- Wait is bounded on every path: `labelWaitsForAi` (label-autotask.ts:114-123) returns false for a current verdict, `inPlan !== true`, AI off, no cap left, grace 0 / NaN, `item_at` null / unparseable / future, and `now - at >= grace`. No input makes it wait past `item_at + grace`.
- `inPlan` is built from `threadUnits(assembled, s)` with the REAL settings (actions.server.ts `classifierEmailIds`); threadUnits drops owner-only threads (`!f.latestOther`, pipeline.ts:63) and email-source-off, so own mail does not wait. V-M-builder M04 covers it.
- Stale classifier version: `currentlyJudgedKeys` skips only current-version verdicts (pipeline.ts:98-105), so a stale one IS re-judged -> waiting for it is correct.
- Cap: `capLeft = dailyCap - usedToday > 0`, usedToday read once per heartbeat (actions.server.ts:198-200); unread -> no wait.
- Grace 0 vs no aiWait at all: identical creates and titles (probe P6: `[1,"Q4 widget order",1,"Q4 widget order"]`). Only the (new, intended) details write differs.
Inferred (not run): an in-plan email whose unit keeps losing the per-pass race (CLASSIFY_PER_PASS=6) waits the full grace, then gets the subject title -- bounded, matches E-6.

## 4. Title choice -- FAILS the brief's target "a none/not_checked verdict must never use a stored to-do"
Observed (probe):
- `P-none created title (contract says 'Q4 widget order'): "Old AI to-do from an earlier classifier version"`
- `P-not_checked created title (contract says 'Q4 widget order'): "Old AI to-do from an earlier classifier version"`
- `P11 stale verdict (absent) past grace -> title (AC-A.11 says subject): "Stale to-do from the older classifier version"`
Mechanism (read): pipeline.ts:302-306 (X-5 `keepId`) keeps the earlier judgement's `proposalId` on a re-judge that comes
back `none` or `not_checked`. label-autotask.ts:410-418 approves `v.proposalId` whenever it is `proposed`, without
checking `v.status`, so the task is titled with that proposal's title = an OLDER verdict's to-do. Same for a stale
(absent) verdict via `priorRelated` (label-autotask.ts:430: any `proposed` proposal referencing this email).
The builder's E-17/E-18 fixtures all use `proposalId: null`, and LTD-E-20/AC-A.11 tests only attachThreads, not the
pass, so none of this is covered.
Open verdict with an EMPTY to-do and no proposal (P3): title = subject, AI note present. Consistent with M-4/Q-3.

## 5. Section B (details write) -- probes
Observed:
- `taskDescriptionWriterFor` sends exactly `{task_id, description}` (proposals.server.ts:369-378); kept out of approveDepsFor (manual path 0 calls; builder M20 + test).
- journey side (CHECKED-OUT tree /home/user/journey-voice, may lag origin/main, G-1): huddle-proxy `ok = !!exec.success`, so a journey "Task not found" refusal returns ok:false (not read as attached). `parseAndCreateTasks` returns `tasks: createdTasks` only (skipped duplicates are not listed), so `tasks[0].id` is always a NEW task: the creating-pass write cannot land on a pre-existing task (Q-5 holds).
- Pre-existing board task with the same title -> `on_board`, 0 writes (probe P10 `[0,0,"on_board"]`).
- Back-fill of an old record (label present, open task, owner text "  owner text\n\nline 2\t"): 1 write, text kept byte-for-byte below the block, second pass 0 writes (probe P9 `[1,true,true]`). Old record whose label was removed: 0 writes (P9b `0`).
- Retry cap: `detailsIsTerminal` also stops at `detailsAttempts >= 5`; persisted before each write (record-then-act).
Findings:
- Q-2 replace on the creating pass (label-autotask.ts:508, `detailsDescription(..., null, true)`) DISCARDS journey's parser description. create-task-core.ts:82-88 records (live 2026-10-30) that journey keeps a SHORT title and moves the rest of a long title into the description. Probe P5: rule 2 matches a repeat long ask against journey's parser text (`"send q4 widget order"`) but returns `null` once the creating pass replaced it with the block; the parser's words are gone (`creating-pass description keeps parser text?: false`). So for any long AI to-do the part journey moved out of the title is lost from the task, and the later-duplicate screen weakens. (Owner decided Q-2 on the premise "seconds old and unseen"; that premise missed what the text contains. Inference on any SPECIFIC title: whether journey shortens it is model-dependent.)
- Retry / back-fill is a read-modify-write across two stores: it reads `description` from the MIRROR (tasks.journey_tasks, eventually consistent, pg_net sync with errors swallowed) and writes journey (canonical). If the mirror missed an edit, the owner's newer journey text is overwritten by `block + stale mirror text` (label-autotask.ts:585). Contract AC-B.12 permits this read; residual risk, not a code deviation.
- Crash-recovery check is marker-only (probe P7: a description starting with ANY block, even one naming another email, is recorded attached, 0 writes). Matches AC-B.11 wording; low.

## 6. Duplicate strip (AC-B.13)
Observed: standard case correct (builder test + V-M3 FIRED). Edges (probe P4):
- Owner text directly under the block with NO blank line: `stripEmailDetailsBlock` returns `""` (email-details-block.ts:104-105), so rule 2 ignores his words (the description is not changed in storage; dedup only reads less).
- Owner text ABOVE the block: no strip; the block's sender/subject words feed rule 2: open "Reply to vendor" swallows new "Reply to vendor Sam Widget invoice" (`P4c ... owner text ABOVE block: "reply to vendor"` vs `empty description: null`).
- Stripping never edits stored text; it cannot remove owner text from the task.

## 7. Public-repo check
Observed: every address added in the diff is `@example.test` (pat, sam, x, zzaddr); names "Pat Example", "Sam Widget", "Owen Example". Log line in runLabelAutoTaskPass prints counts + fixed kind codes only; no new console line interpolates subject/from/reason/description/title/label. `.claude/actions.md` and BUILD/AC docs carry counts only. No leak found.

## 8. Other observations
- scripts/actions-view-server.test.ts:691-703 (LAT-PG-F3): `f3Deps` does not override `updateTaskDescription`, so the real heartbeat pass in that test calls the REAL `taskDescriptionWriterFor` -> `invokeJourneyTool` for task ids `f3-task-N`. Here journey is unconfigured so it throws harmlessly; in an environment with JOURNEY_PROXY_URL/TOKEN set the suite sends a live `update_task`.
- actions.server.ts:465: `loadDetailsRows` now runs before creation inside the same try; if that new query throws, the whole label pass (creation included) stops. New coupling.
- loadDetailsRows `ORDER BY item_at LIMIT 200` returns rows the JS filter never makes terminal (old records with the label removed, purged old rows). Bounded by the ~10-13 old records today, so not reachable as starvation.
- BUILD AC-C.1 counts 10 ledger records; actions.md says 13 auto-created board tasks. 3 tasks will get no block (scope: currently labelled). Owner should hear "10", not "13".
- NOT RUN by anyone: AC-A.9 Playwright (UI field), AC-B.1/B.2 live journey check, AC-B.18 reconciliation, AC-P.1 timed heartbeat. UI-UNVERIFIED.

## 9. Verdict
**FIX.** One Tier 1 contract violation on the exact target the brief named (section 4: none / not_checked / stale
verdict -> the task is titled with an older stored to-do). Everything else in the suites, the wait bound, Q-5,
manual-path isolation, the retry cap and the public-repo rule held under the probes.

| # | severity | finding | where | failing input |
|---|---|---|---|---|
| 1 | High (Tier 1 contract) | none / not_checked / stale verdict titles the task with an older proposal's to-do | label-autotask.ts:410-418, :430; pipeline.ts:302-306 | current verdict `{status:"none", proposalId:"pOld"}`, pOld `proposed` titled "Old AI to-do..." -> task titled "Old AI to-do..." (want subject) |
| 2 | Medium (contract premise, owner-facing) | Q-2 replace discards journey's parser text, which holds the part of a long to-do journey moved out of the title; weakens rule-2 dedup vs today | label-autotask.ts:508 | open "Send Q4 widget order" + parser text "...to the vendor by Friday." -> after the write, repeat ask "Send Q4 widget order to the vendor by Friday" no longer matches (P5) |
| 3 | Medium-Low | retry/back-fill reads the MIRROR description and writes journey: a missed sync overwrites newer owner text | label-autotask.ts:585 | mirror "call first", journey "call first, then email Pat" -> journey becomes block + "call first" |
| 4 | Low | strip edges: text above the block lets block words swallow a different task; text under it without a blank line is ignored by rule 2 | email-details-block.ts:102-106 | P4c: "Reply to vendor Sam Widget invoice" swallowed by "Reply to vendor" |
| 5 | Low | real-PG test calls the real journey writer (unstubbed) | scripts/actions-view-server.test.ts:691-703 | run with JOURNEY_PROXY_URL set |
| 6 | Low | a failing details query stops creation too | actions.server.ts:465 | loadDetailsRows throws -> 0 creates |
| 7 | Info | UI field and live checks not run; 10 vs 13 count | -- | -- |
