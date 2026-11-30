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

## Finding 2 (MEDIUM): Q-2 replace discarded journey's parser text -> Q-2 ALWAYS KEEP (owner decision)
Observed first (journey-voice checked-out tree, G-1 caveat: may lag origin/main): `quick_create_task` ->
`parseAndCreateTasks` returns `tasks: [{id, title, priority, category, due_date, start_time, is_scheduled}]`, NO
description, so the create response cannot supply journey's text. journey's existing `get_tasks` honours `query` (a
status-agnostic title search, `select('*')`, newest first, limit 50) and returns each row's `description`; Huddle's own
agent prompt already relies on `get_tasks{query}` (huddle.functions.ts:2809).
Change:
- `email-details-block.ts` `detailsDescription(block, existing)`: always `block + "\n\n" + existing` (blank -> block). The
  `creatingPass` parameter is gone.
- `proposals.server.ts`: NEW `taskDescriptionReaderFor(caller)` (journey `get_tasks` with args `{query: title}` through
  `invokeJourneyTool`, read-only, never logs) + pure `taskDescriptionFromGetTasks(output, taskId)` (found -> its text;
  id absent / bad output -> null = unreadable). Kept OUT of `approveDepsFor` (manual path unchanged).
- `label-autotask.ts`: new dep `readTaskDescription`; the details step runs only when BOTH reader and writer are wired
  (`detailsOn`). `writeDetails` persists the attempt (record-then-act), then reads journey's CURRENT text for the created
  task id, then writes `block + that text`. Read null / throws -> NO write, kind `autotask:details_read_failed`, the
  attempt counts toward DETAILS_MAX_ATTEMPTS (so an unreadable task is bounded, not retried forever), retried next pass.
  journey's text already starting with the marker -> recorded attached, no write (AC-B.11 on the canonical text).
- `actions.server.ts`: binds `readTaskDescription: taskDescriptionReaderFor(...)`; the test seam allows overriding it.
- AC file: Decisions section records "Q-2 -> always keep, reason VERIFY-1 #2"; Q-2 row marked decided; notes that this
  supersedes AC-B.12's last sentence and adds one READ-only journey tool to AC-B.16 (the only write stays update_task).
Tests (scripts/actions-view.test.ts):
- CHANGED (name says so): `LTD-AC-B.12 detailsDescription (CHANGED by VERIFY-1 #2 ...)`, `LTD-AC-B.1 GUARD (CHANGED by
  VERIFY-1 #2 ...)` -- expected description is now block + blank line + "parser text".
- NEW `LTD-V1-2a GUARD` creating pass writes block + journey's parser text (the P5 long-to-do case), read from journey
  for the created id; `LTD-V1-2a rule 2 ...` the repeat long ask still matches (P5 now returns the open title, not null).
- NEW `LTD-V1-2b GUARD` read fails on the creating pass -> 0 writes, created/done, details failed 1/5, kind
  details_read_failed; next pass writes block + parser text. `LTD-V1-2c` throwing read, same. `LTD-V1-2d` no reader -> no
  details step at all.
- NEW `LTD-V1-2 reader ...` (source contract: get_tasks, args {query} only, no mirror/SQL/console, not in the manual
  path) and `LTD-V1-2 taskDescriptionFromGetTasks ...` (7 parse cases).
- Harness: `dw()` now keeps a separate CANONICAL `journey` map (what the reader returns) next to the MIRROR `board`.
Mutations:
| id | defect reinstated | named test | result |
|---|---|---|---|
| F2-a | write sends `block` alone (journey text dropped) | LTD-V1-2a GUARD | FIRED (control EQUIVALENT), exit 0 |
| F2-b | unreadable journey text -> write anyway as if empty | LTD-V1-2b GUARD | FIRED (control EQUIVALENT), exit 0 |
| F2-c | details step gated on the writer only (no reader) | LTD-V1-2d | FIRED (control EQUIVALENT), exit 0 |
Suites: tsc exit 0; actions-view 447/0; the ten other suites unchanged counts, 0 failed; bun test x4 161/0.
Residual: the reader finds the task by a TITLE search (newest 50 matches). A task whose title shares no significant word
with the searched title, or is older than 50 newer matches, reads as unreadable -> no write, bounded by 5 attempts, then
`gave_up`. Never a wrong write. journey's `get_tasks` at origin/main was not re-read (G-1: this agent cannot run git in
another repo); the checked-out tree and Huddle's own agent prompt both show `query`.

## Finding 3 (MEDIUM-LOW): retries / back-fill based the write on the MIRROR description
Change (label-autotask.ts): `writeDetails` lost its `mirrorText` parameter; EVERY pass (creating, retry, back-fill) now
reads journey's CURRENT description through `readTaskDescription` (finding 2's reader) and writes `block + that text`.
The mirror (the pass's one board read) still decides "is the task open" (AC-B.9) and its title is the search key for
the journey read; the mirror's description is never written back. The cheap mirror marker check (AC-B.11) stays as a
pre-check (it can only SKIP a write, never cause one); the same marker check now also runs on journey's text.
journey unreadable this pass -> 0 writes, kind `autotask:details_read_failed`, one details attempt spent (bounded by
DETAILS_MAX_ATTEMPTS), retried next pass.
Tests (retryWorld now takes `journeyDesc` / `readFails`; journey defaults to the mirror's text):
- `LTD-V1-3a GUARD` mirror "call first", journey "call first, then email Pat" -> block + journey's text; read by task id.
- `LTD-V1-3b GUARD` journey read returns null / throws -> 0 writes, details_read_failed, 1 attempt, not attached.
- `LTD-V1-3c` journey's text already starts with the block while the mirror lags -> 0 writes, recorded attached.
Mutations:
| id | defect reinstated | named test | result |
|---|---|---|---|
| F3-a | the "journey read" returns the MIRROR's description | LTD-V1-3a GUARD | FIRED (control EQUIVALENT), exit 0 |
| F3-b | unreadable journey text -> write anyway as if empty | LTD-V1-3b GUARD | FIRED (control EQUIVALENT), exit 0 (first try NOT-APPLIED: the anchor's indentation changed with this commit; re-anchored from the file) |
Suites: tsc exit 0; actions-view 450/0; the ten other suites unchanged, 0 failed; bun test x4 161/0.

## Scope addition (coordinator, mid-run): back-fill hand-approved `decided` label emails, once per task
Brief: labelled emails whose autotask outcome is `decided` because the owner approved the proposal by hand in Actions
(measured live by the coordinator: 9 emails -> 6 proposals) also get the block. Same rules as sections 4/5.
Change:
- `label-autotask.ts` `detailsCandidate`: eligible = outcome `created`, OR outcome `decided` with a proposalId (same
  label scope: an unstarted record only while its email is labelled). `on_board` never.
- Retry/back-fill step: proposal lookup now returns `{taskId, state}`; a `decided` record whose proposal is not
  `approved` (dismissed / completed / delegated) -> terminal `not_open`, 0 reads, 0 writes. Created records unchanged.
- ONCE PER TASK: candidates are processed in a deterministic order (records that CREATED their task first, then the
  earliest `receivedAt` (else `item_at`; unparseable last), then the ledger id). The first eligible row of a journey task
  claims it (`claimedTasks`, also filled by the creating pass); later rows of the same task are skipped with kind
  `autotask:details_same_task`, no record write, nothing charged. Next pass they find the block (mirror or journey
  marker check) and are recorded attached with 0 writes.
- `actions.server.ts` `loadDetailsRows`: also selects `decided` records with a proposalId, only while
  `content.categories` is a non-empty array or the record already has a `details` state (so unlabelled decided rows can
  never crowd the LIMIT 200). `on_board` is never selected.
- AC file: Decisions section records the scope addition.
Tests:
- `LTD-SCOPE-D1 GUARD` 3 decided emails -> 1 approved proposal -> exactly 1 write, block of the EARLIEST-received email +
  journey's text; the other two untouched (kind details_same_task = 2); 0 creates, 1 proposal. Next pass: 0 writes, all
  three recorded attached, outcome still decided.
- `LTD-SCOPE-D1b GUARD` same, with the first write visible neither in the mirror nor in journey's read: still 1 write
  (isolates the once-per-task guard from the marker check).
- `LTD-SCOPE-D2 GUARD` proposal dismissed / completed / delegated -> 0 writes, 0 journey reads, terminal not_open.
- `LTD-SCOPE-D3` on_board -> 0 writes, 0 record writes; task not open -> not_open; email no longer labelled -> untouched.
- `LTD-SCOPE-D4` a created record and a decided email on one task -> 1 write, describing the CREATING email.
- `LTD-SCOPE-D5` (source) and `LAT-PG-SCOPE-D` (REAL Postgres, scripts/actions-view-server.test.ts): loadDetailsRows
  returns decided+labelled and decided+started, not decided-unlabelled-unstarted, not on_board, not decided without a
  proposal. The fixture rows are then closed for both steps so the later real-SQL passes are unaffected.
- E-27 (a later labelled reply decided on A's proposal, A already attached) still 0 writes: it now reaches the marker
  check and is recorded attached.
Mutations:
| id | defect reinstated | named test | result |
|---|---|---|---|
| S-a | once-per-task guard off (`if (false && claimedTasks.has(taskId))`) | LTD-SCOPE-D1b GUARD | FIRED (control EQUIVALENT), exit 0 |
| S-b | approved-state gate off for decided records | LTD-SCOPE-D2 GUARD | FIRED (control EQUIVALENT), exit 0 |
| S-c | decided records not eligible (created only) | LTD-SCOPE-D1 GUARD | FIRED (control EQUIVALENT), exit 0 |
| S-d | deterministic order removed (`.sort(() => 0)`) | LTD-SCOPE-D1 GUARD | FIRED (control EQUIVALENT), exit 0 |
Suites: tsc exit 0; actions-view 457/0; actions-view-server 64/0; the nine other suites unchanged, 0 failed; bun test x4
161/0.
Observed while running: `F5-S1 GUARD` (actions-view-server, a pre-existing "Dismiss clicked twice at once" concurrency
test far from this code) failed in 1 confirmed run of 5 (got `false` in its 2nd slot; one more run had an
unidentified 2nd failure while my fixture rows were still leaking into F3H), passed in the last 3. Not
touched by this change; flagged as a flaky pre-existing test, not investigated.
Not measured here: which of the live 9 emails / 6 proposals are labelled now, and how many of the 6 tasks are open
(that is AC-C.1-style live counting, outside this brief). The first deployed pass writes at most one block per task.

## Finding 4 (LOW): strip edges (block not at the top; owner text directly under the block)
Change (email-details-block.ts `stripEmailDetailsBlock`): no longer "leading block only, then everything after its
first blank line". It now removes EVERY details block wherever it sits: a block = a marker line followed by `Sender: `,
`Subject: `, `Received: ` lines (+ an optional `AI note: ` line); the writer's own blank separator after a block is
dropped; blank lines left at either end are dropped; every other line is kept. A lone owner line that only looks like
the marker (no Sender/Subject/Received under it) is kept. No block -> returned byte-for-byte. The stored description is
never changed (the strip only feeds rule 2 of `matchOpenTitle`). create-task-core.ts: comment only.
Tests:
- `LTD-V1-4a GUARD` block at the top with NO blank line, owner text ABOVE the block, block in the MIDDLE, block with no
  AI note -> only the owner's text remains.
- `LTD-V1-4b` lone marker-looking owner line kept; no block -> byte-for-byte; CRLF block mid-text removed.
- `LTD-V1-4c GUARD` (report P4c) owner text above the block: "Reply to vendor Sam Widget invoice" is no longer swallowed
  by "Reply to vendor" (same decision as owner text alone); the owner's own words still match.
- `LTD-V1-4d GUARD` owner text directly under the block (no blank line) and the middle case are read by rule 2; block
  words in the middle case do not match.
- The existing `LTD strip ...` and `LTD-AC-B.13 ...` cases pass unchanged.
Mutations:
| id | defect reinstated | named test | result |
|---|---|---|---|
| F4-a | strip only a block at the very start (`startsWith` instead of `includes`) | LTD-V1-4c GUARD | FIRED (control EQUIVALENT), exit 0 |
| F4-b | everything after the first block dropped (owner text under it ignored) | LTD-V1-4d GUARD | FIRED (control EQUIVALENT), exit 0 |
Suites: tsc exit 0; actions-view 461/0; actions-view-server 64/0; the nine other suites unchanged, 0 failed; bun test x4
161/0.

## Finding 5 (LOW): LAT-PG-F3 called the REAL journey writer
Change (scripts/actions-view-server.test.ts, LAT-PG-F3 block, test only): `f3Deps` now stubs `updateTaskDescription`
AND `readTaskDescription` (the finding 2 reader is a journey call too). For the whole F3 section (F3, F3b, F3L, F3H) the
test configures a SENTINEL journey proxy (`JOURNEY_PROXY_URL=https://journey-sentinel.invalid`, synthetic token, as in
an environment where the proxy is set) and wraps `fetch` to count and refuse (503) any request to it; env and fetch are
restored after F3H.
Test: `LAT-PG-F3J GUARD (VERIFY-1 #5)` -> journey fetches 0, and the stubs were called (the details step really ran).
Mutation:
| id | defect reinstated | named test | result |
|---|---|---|---|
| F5-a | the `updateTaskDescription` stub removed from f3Deps (the real writer is used again) | LAT-PG-F3J GUARD | FIRED (control EQUIVALENT), exit 0 |
Suites: actions-view 461/0; actions-view-server 65/0; others unchanged.

## Finding 6 (LOW): a failing details query stopped creation too
Change (actions.server.ts `runLabelAutoTaskPass`): the `loadDetailsRows` read is wrapped on its own. If it throws, the
pass continues with no retry / back-fill rows (creation runs as before), records kind `autotask:details_load_failed`
in the result (counts-only log line includes it), and the next pass tries again. An empty labelled set plus a failed
details read still produces a result (so the failure is logged), not a silent null. New test seam
`LabelAutoTaskPassOverrides.loadDetailsRows` (test only, like `lockPool`).
Tests:
- `LAT-PG-F3D GUARD (real SQL, VERIFY-1 #6)`: the details query throws -> the pass does not throw, the labelled email is
  created (1), record `created`, kind details_load_failed.
- CHANGED (name says so): `LTD-AC-B.17 / B.19 the heartbeat binding (CHANGED by VERIFY-1 #6 ...)` source string.
Mutation:
| id | defect reinstated | named test | result |
|---|---|---|---|
| F6-a | the isolation removed (details query inline again) | LAT-PG-F3D GUARD | FIRED (control EQUIVALENT), exit 0 |

## Final state (head after this section's commit)
Suites (all run from the worktree): `npx tsc --noEmit -p .` exit 0; actions-view 461 passed 0 failed; actions-accuracy
103; correspondence-ingest 196; meeting-triage 69; needs-you 77; redteam-correspondence 77; report-saves-verdicts 39;
task-proposals 199; actions-view-server 66; correspondence-ledger-sql 87; meeting-triage-server 7 (all 0 failed);
`bun test` raw-create-dedup + inbound-alert-exclusions + timeout-no-rerun + one-request-one-task 161 pass 0 fail.
Mutations: 20 run, 20 FIRED with an EQUIVALENT control (F1-a, F1-b, F2-a..c, F3-a, F3-b, S-a..S-d, F4-a, F4-b, F5-a,
F6-a; F3-b needed one re-anchor after a NOT-APPLIED, reported above).
Not done here (outside this brief): AC-A.9 Playwright, AC-B.1/B.2 live journey check, AC-B.18 reconciliation, AC-P.1 timed
heartbeat, a live count for the scope addition (how many of the 6 hand-approved tasks are open and labelled now), and
a re-read of journey's `get_tasks` at origin/main (G-1). Item 7 of the verify table (info) needs no code.
