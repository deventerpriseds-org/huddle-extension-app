<!--
WHAT:          Acceptance criteria (cold, adversarial, Tier 1) for: the Outlook-label auto-task (1) waits for the AI
               verdict before it creates, so the title is the AI's to-do, (2) attaches a fixed, model-free email-details
               block to the journey task it created, (3) attaches the same block to the 13 tasks already created, and
               (4) the categories back-fill reaches every stored email row.
WHY:           Owner request (verbatim in the brief): "instead of me having to go to the module to confirm and process
               as a task... The emails that are tagged action needed have the task ai pulled from the email
               automatically created in the backlog with the email details attached so I know which one drive it's
               creation. It should be scheduled and groomed just like any other task from there." Measured from the
               live DB (brief, facts 1-4): the label pass runs BEFORE the classifier in the same heartbeat, so a new
               label is tasked with the subject as its title; 3 self-sent test emails were never classified; created
               tasks carry no email details; 13 tasks were already auto-created.
SUPERSEDES:    nothing. AMENDS docs/qc-evidence/AC-actions-label-autotask.md (O-1, O-3, O-13, AC-3.8, AC-3.10, AC-3.19,
               AC-3.20 -- section 2 below lists every amendment; every other AC and O-row there stands unchanged).
SUPERSEDED-BY: nothing -- current.
EVIDENCE:      this file; base origin/main 58b197e4. THIS REPO IS PUBLIC: every example below is synthetic.
-->

# Acceptance Criteria: label auto-task waits for the AI and attaches the email details

Task: make the Outlook-label auto-task use the AI's to-do as its title (waiting for the verdict while the classifier
can still give one), write a fixed email-details block (source line, sender, subject, received time, AI reason) into
the journey task's description after creation, give the 13 existing auto-created tasks the same block, and make sure
every stored email row whose file copy carries `categories` ends up with `content.categories`.

Tier: **1**. It decides what lands on the owner's board with no human in the loop, it decides the title of that task,
and it admits one model field (the verdict `reason`) into a stored, owner-facing record. The details block renders
free text (subject, sender name, reason) into another system, so a spelling/edge table is required (section 8).

---

## 1. Sources read, observed mechanics, and existing systems extended

Sources read (huddle-extension-app at origin/main 58b197e4, in this worktree):
- `src/features/huddle/lib/actions/label-autotask.ts` (whole file): `runLabelAutoTask`, `rowTaskTitle`, `AutoTaskRecord`,
  `recordIsTerminal`, `readAutoTaskRecord`, `AUTO_TASK_MAX_ATTEMPTS = 5`, `AUTO_TASK_PER_PASS = 10`.
- `src/features/huddle/lib/actions/actions.server.ts` 1-520: `runActionsClassify` (175-213), `classifyDepsFor`,
  `loadLabelRows` (279), `loadAutoTaskConversations`, `saveAutoTaskRecord`, `attachThreads` (320), `withLabelAutoTaskLock`,
  `runLabelAutoTaskPass` (372), `LABEL_AUTOTASK_BUDGET_MS = 8_000`, `CLASSIFY_BUDGET_MS = 20_000`.
- `src/features/huddle/lib/actions/pipeline.ts` 85-260: `verdictIsCurrent`, `currentlyJudgedKeys`, `classifyCallsLeft`,
  `CLASSIFY_PER_PASS = 6`, `proposeOpenVerdict`, `verdictAfterPropose`, `runClassify` (iterates `threadUnits(a, s)`).
- `src/features/huddle/lib/correspondence/action-classify.ts` 374-407: `ActionVerdict` (`status`, `todo`, `quote`,
  `reason`, `proposalId`, `onBoard`, `suppressedBy`, `key`, `inputVersion`, `at`).
- `src/features/huddle/lib/proposals/proposals.server.ts` 280-360: `actOnProposal`, `approveDepsFor` (openTasks maps the
  board to `{id, title}` only; createTask sends only `title` (+`date`) to `quick_create_task`, reads `tasks[0].id`).
- `src/features/huddle/lib/proposals/engine.ts` 370-457: `ApproveDeps`, `approveProposal`.
- `src/features/huddle/lib/proposals/proposals-store.server.ts` (grep): `task_id` column, `finishApprove` writes it.
- `src/features/huddle/lib/correspondence/email-labels.ts` (whole file), `source-item.ts` `EmailContent` (36-63).
- `src/features/huddle/lib/tasks/tasks.server.ts` 590-618: `getTasksForUser` reads the MIRROR `tasks.journey_tasks`,
  excludes DONE / completed, includes BLOCKED with `includeBlocked`, `LIMIT 500`, and returns `description` only then.
- `src/features/huddle/lib/tasks/create-task-core.ts` 40-126: `matchOpenTitle` rule 2 reads open tasks' DESCRIPTIONS.
- `src/features/huddle/lib/journey/proxy.functions.ts` 116-144 (`invokeJourneyTool`), `src/features/huddle/lib/actions/actions.ts`
  (grep: `timeZone` resolved through `isZone`, default `America/New_York`).
- journey-voice (READ FROM THE CHECKED-OUT TREE, NOT origin/main -- see Gaps G-1): `supabase/functions/execute-tool/index.ts`
  `updateTask` (999-1066), `parseAndCreateTasks` (1753-2175), `quickCreateTask` (3312); `supabase/functions/huddle-proxy/index.ts`
  196-229 (`output = JSON.stringify(exec.result)`).
- `docs/qc-evidence/AC-actions-label-autotask.md` (whole file): the contract this change amends.

### Observed mechanics the ACs are written against (read, not inferred)

| # | Mechanic (file:line) | Consequence for this change |
|---|---|---|
| M-1 | `runActionsClassify` calls `runLabelAutoTaskPass` (actions.server.ts:193) BEFORE `runClassify` (:199), with the verdict map loaded BEFORE either (:190). | A label on a never-judged thread is tasked in the same pass, before any verdict exists. Even after reordering, the verdict map is stale unless reloaded after `runClassify`. |
| M-2 | `attachThreads` builds threads from `threadUnits(assembled, {...s, sources: {...s.sources, email: true}})` (:322): email FORCED on. `runClassify` iterates `threadUnits(a, s)` (pipeline.ts:246) with the owner's own switches. | "The classifier will judge it" must be decided on the classifier's OWN unit set, not attachThreads'. Using attachThreads' set would wait for a judgement that will never come (email switched off, uninvolved thread). |
| M-3 | `verdictIsCurrent` = same `key` (thread key + latest message id) AND same `inputVersion` (pipeline.ts:92). `attachThreads` passes `cur = null` for a non-current verdict (:325). | A stale verdict (older classifier version, or a newer reply in the thread) already reads as "absent" to the label pass. A thread that keeps getting replies keeps losing its verdict; only the grace period bounds the wait. |
| M-4 | `verdictAfterPropose` never stores `open` without a home: an open verdict carries `proposalId`, or `onBoard:true`, or is stored `not_checked` / `no_task_record` (pipeline.ts:208-213). `proposeOpenVerdict` titles the proposal with `todo`, else `quote` (:184). | When the verdict is open, the label pass approves the verdict's own proposal P (existing O-3), and the task title is **P.title** (the to-do, or the quote when the to-do was rejected). `rowTaskTitle` only matters when no P exists. |
| M-5 | `approveDepsFor().createTask` sends `{title}` (+`date`) to `quick_create_task` (proposals.server.ts:345-350). journey `quickCreateTask` -> `parseAndCreateTasks` -> `ai-task-parser` with `mode:'multiple'`, writes the parser's own `description` (execute-tool.ts:1893), may create SEVERAL tasks, may skip ALL as duplicates and return `tasks: []` with success (:2014-2021). Huddle reads only `tasks[0].id` (proposals.server.ts:354). | `taskId` is null when journey's dedup skipped the create or the output did not parse. When the parser splits one title into two tasks, Huddle knows only the first id. |
| M-6 | journey `updateTask` accepts `task_id` + `description` alone (execute-tool.ts:1005, 1033), scopes by `user_id`, returns `success:false` "Task not found" for an unknown id (:1048-1054), and does **not** check status: a DONE task's description is updated. | The "do not touch completed tasks" rule cannot be left to journey; Huddle must gate it. |
| M-7 | `approveDepsFor().openTasks` reads the MIRROR via `getTasksForUser(..., {includeBlocked:true})`: not DONE, not completed, BLOCKED included, `LIMIT 500`, eventually consistent (~1-3 s), and maps rows to `{id, title}` -- the `description` the query returns is DROPPED (proposals.server.ts:337). | "Task still open" is answerable by id membership in this read. A task created earlier in the SAME pass is not in the read taken at the pass start. Reading the current description needs the field carried through. |
| M-8 | `matchOpenTitle` rule 2 treats a new long title as a duplicate of an open shorter title when EVERY extra word appears in the open task's DESCRIPTION, unless the description matches `CONTRAST_RE` (`not`, `no`, `own`, `other`, `but`, ...) (create-task-core.ts:96-118). | Writing sender / subject / reason words into a description widens what later creates are silently swallowed as duplicates, or (a contrast word such as "no subject") switches rule 2 off for that task. |
| M-9 | `loadLabelRows` loads only rows with a NON-EMPTY `categories` array and unpurged content (actions.server.ts:284-286). `recordIsTerminal` returns true for every `done` record (label-autotask.ts:121). | A details retry keyed on "still labelled" misses a row whose label was removed after creation; a details retry routed through `runLabelAutoTask`'s selection never runs (every created record is terminal). The details step needs its own selection. |
| M-10 | huddle-proxy returns `output = JSON.stringify(exec.result)` (huddle-proxy/index.ts:226). | `parsed.tasks[0].id` is the real journey id when a task was created. Whether each of the 13 records' proposals holds a non-null `task_id` is a measurement (AC-C.1). |

### Existing systems this extends (none duplicated)

- Waiting: the existing `runActionsClassify` heartbeat, `classifyEnabled`, `classifyCallsLeft` / `usedTodayFor`,
  `threadUnits`, `verdictIsCurrent`. No second classifier, no second scheduler.
- Grace period: a new field on the EXISTING `chat.attention_settings.actions_settings` through `resolveActionsSettings`
  (seed when absent, stored value used exactly, stale-client save guard like `keepStoredAutoTaskLabels`). No new table.
- Details write: journey's EXISTING `update_task` through the EXISTING `invokeJourneyTool` chokepoint (17 existing Huddle
  callers, e.g. `tasks/focus.server.ts:142`). No new journey tool, no direct Supabase write, no new secret.
- Details state: the EXISTING per-email record `chat.correspondence_ledger.result_ids.autotask`. No new column or table.
- Back-fill of the 13: the same details step, run by the same heartbeat pass. No one-off script that writes tasks.
- Categories back-fill: the EXISTING `correspondence-backfill.yml` + `planCategoriesRefill` (email-labels.ts:139).

---

## 2. What this changes in the EXISTING contract (AC-actions-label-autotask.md) -- stated, not implied

Huddle's CLAUDE.md requires every change to existing behaviour to be put to the owner in this shape. The brief asks
for A-C, so these are the changes that request implies; each still needs the owner's thumbs-up as written.

| Existing rule today | What it becomes | Why | Impact on the owner | Reversible? |
|---|---|---|---|---|
| O-1: a newly labelled email is tasked in the FIRST pass that sees it | Deferred while the classifier can still judge it (section 3), then tasked; at most one grace period later (seed 60 min) | Title is the AI's to-do, not the subject (fact 1) | A labelled email can take up to ~60 min (+10 min heartbeat) to appear on the board, instead of ~10 min | Yes: set the grace setting to 0 = today's behaviour |
| AC-3.8: the label path makes no model call AND is not gated by the AI switch or cap | Still makes no model call itself (AC-A.12). The AI switch and cap now decide whether it WAITS, never whether it creates | Waiting for a judgement that cannot come would block the task | None when AI is off or cap reached: it creates at once, as today | Yes |
| AC-3.10: verdict absent -> subject title | Verdict absent -> defer, unless one of the fallback conditions holds (section 3); then subject title, exactly as AC-3.10 | Same as row 1 | Titles mostly become the AI's to-do | Yes |
| O-3: approve the open verdict's proposal P | Unchanged in mechanism; now the COMMON path (the verdict arrives first) | -- | Title = P.title | -- |
| AC-3.19 / O-13: after creation, "no delete, no EDIT, no state change" of the task or proposal | Exactly ONE kind of edit is allowed: the details write to the journey task's `description` (section 4), including after the label is removed. Title, status, schedule, assignee, tags, proposal state stay untouched forever | The owner asked for the details on the task | The task's description changes once, minutes after creation | Yes (the description can be edited or cleared by the owner; Huddle never rewrites it after `detailsAttached`) |
| AC-3.20: label removed then re-added -> still 1 task | Unchanged; the details are written at most once (AC-B.10) | -- | -- | -- |
| (no rule) manual "Add as task" in Actions | UNCHANGED: makes 0 `update_task` calls (AC-B.15). Details on manual approves is a separate owner decision (Q-4) | Changing the manual path is not asked for | None | -- |

Every other AC and outcome row of AC-actions-label-autotask.md (O-2, O-4..O-12, AC-3.1..3.7, 3.9, 3.11..3.18, 3.21..3.35,
4.x, 5.x spelling table, 6.x) stands unchanged and must stay green (regression AC-R.1).

---

## 3. A -- Wait for the AI before creating

### 3a. The rule, stated as a predicate (so every AC below is binary)

For a labelled email row R that the label pass would otherwise act on (not terminal, matched label), let:
- `cur` = R's thread's CURRENT verdict (`verdictIsCurrent`), or none (absent, or stale by key or `inputVersion`).
- `inPlan` = R's message id is a message of a unit in `threadUnits(assembled, s).units` -- the SAME set `runClassify`
  iterates with the owner's REAL settings (M-2), not attachThreads' email-forced set.
- `aiOn` = `classifyEnabled(s, true)`.
- `capLeft` = `s.dailyCap - usedToday > 0` (the DAILY allowance, read through the same `usedTodayFor` the classify pass
  uses; the per-pass limit `CLASSIFY_PER_PASS` is NOT a reason to stop waiting).
- `arrival` = R's ledger `item_at` (the email's received time). `withinGrace` = `arrival` is non-null, not in the future,
  and `now - arrival < graceMinutes` (the setting, AC-A.9).

**WAIT** iff `cur` is none AND `inPlan` AND `aiOn` AND `capLeft` AND `withinGrace`. Otherwise **ACT** (exactly the
existing O-rows, with the title rule of AC-A.5 / A.6).

### 3b. ACs

| # | Given / When / Then | Category | Observed via | Guard |
|---|---|---|---|---|
| AC-A.1 | Given a labelled email, in plan, AI on, cap left, received 5 min ago, NO verdict, when the label pass runs, then `createTask` is called 0 times, `store.upsert` 0 times, `saveRecord` 0 times (no record written, attempts unchanged, `result_ids.autotask` absent or byte-identical before/after), and the result counts it under a waiting count / kind `autotask:waiting_for_ai` | happy (wait) | pass test with fakes: call counts + record snapshot | **MUTATION** (remove the wait branch -> createTask=1 -> fails) |
| AC-A.2 | Given AC-A.1, when the classify pass then stores a CURRENT `open` verdict with to-do "Send the Q4 widget order" and proposal P, and the next label pass runs, then exactly one task is created, its title is P.title ("Send the Q4 widget order"), the label email's record is `created` with `proposalId` = P, and no second proposal exists for the email | happy (AI title) | pass test: label -> classify -> label, store row count = 1 | **MUTATION** |
| AC-A.3 | Latency bound: given a labelled email the classifier judges in heartbeat pass N, then its task exists no later than the end of pass N+1 (at most one `CLASSIFY_EVERY_MS` = 10 min after the verdict is stored). If the implementer runs the label pass AFTER `runClassify` in the same pass, the verdict map it reads is reloaded after `runClassify` (a test where the verdict is stored in pass N shows the task created in pass N) and the heartbeat still finishes inside its wall-clock guard (AC-P.1) | performance | pass test with a fake clock | test |
| AC-A.4 | Given the classifier stores verdicts for some threads but its call FAILED for this thread (no verdict stored), then the email keeps waiting only while `withinGrace`; at `now - arrival >= grace` the next pass creates with the subject title | error (classifier fails) | pass test: model throws for this thread, clock advanced past grace | **MUTATION** (wait without the grace bound -> 0 tasks forever -> fails) |
| AC-A.5 | Title rule when ACTING with a current verdict: `open` with proposal P in state `proposed` -> approve P, title = P.title (O-3); `open` with `onBoard:true` (incl. `suppressedBy:"dismissed"`) -> no task, outcome `on_board` (unchanged); `open` whose P is decided -> no task (O-4/O-5); `none` -> create with the subject title; `not_checked` (any `notCheckedReason`) -> create with the subject title, NEVER the verdict's `todo` even when one is stored (the validators rejected it) | happy / edge | unit on the title choice + pass test per verdict status | **MUTATION** (use `v.todo` for not_checked -> title differs -> fails) |
| AC-A.6 | Title rule when ACTING with NO current verdict (fallback): the subject through `stripReplyPrefixes`, else `"Email: (no subject)"` (AC-3.10 unchanged) | edge | unit | existing |
| AC-A.7 | Fallback conditions, one test each, each creates in the FIRST pass with the subject title: (a) AI switched off (`classifyEnabled` false); (b) daily cap reached (`usedToday >= dailyCap`); (c) not in plan: the owner sent it himself, the thread is outside the Actions window, the email source is switched off in What-shows, the thread is uninvolved-hidden; (d) `now - arrival >= grace`; (e) `item_at` null; (f) `item_at` later than now | edge (fallback) | pass test x 9 fixtures, createTask count = 1 each | **MUTATION** (decide `inPlan` from attachThreads' email-forced units -> (c) waits -> fails) |
| AC-A.8 | Regression on fact 1: given 3 labelled emails sent by the owner to himself (never in the classify plan), when one pass runs, then 3 tasks are created in that pass (no 60-min wait) with subject titles | regression | pass test (synthetic owner-sent fixtures) | test |
| AC-A.9 | Setting: given no stored `labelAiWaitMinutes` (name is the implementer's; observable = a field in `actions_settings`), `resolveActionsSettings` gives 60. Stored 0 -> 0 (never wait: today's behaviour). Stored non-integer / negative / > 1440 -> clamped to 0..1440, non-numbers -> 60. A save payload lacking the field keeps the stored value (stale-client guard, same rule as `keepStoredAutoTaskLabels`). The Actions "What shows" panel shows it next to "Outlook labels that create a task" and a reload shows the saved value | happy / edge | unit + Playwright (`verify-uat.yml`, restore original after) | **MUTATION** (reseed on stored 0 -> waits -> fails) |
| AC-A.10 | Given a thread whose current verdict exists but a NEW reply arrives (new latest message -> new `key`, verdict now stale), then the labelled email waits again only while ITS OWN `withinGrace` holds (grace is measured from the labelled email's `item_at`, never from the reply's) | edge | pass test | test |
| AC-A.11 | Given a stale verdict (stored `inputVersion` older than `CLASSIFIER_INPUT_VERSION.email`), then it is treated exactly as absent (waits while the classifier will re-judge; never uses the stale `todo` or `proposalId` for the title) | edge | pass test | **MUTATION** (use the stale verdict -> stale title -> fails) |
| AC-A.12 | Given any label pass (waiting or acting), then the label pass itself makes 0 model calls and records 0 entries in `result_ids.action_calls`; `actionCallsToday` changes only through the classify pass's own calls | regression (AC-3.8) | fake model throws if the label pass calls it | existing |
| AC-A.13 | Given a waiting email, then it consumes none of `AUTO_TASK_PER_PASS` (10) approvals, writes nothing, and other labelled emails in the same pass proceed normally | edge | pass test: 1 waiting + 10 acting -> 10 created | test |
| AC-A.14 | Given the board read failed this pass, then a waiting email still only waits (no `board_read_failed` attempt is charged to an email that would not have acted) | edge | pass test | test |
| AC-A.15 | Given the 3 rows the categories back-fill labels (section 7) whose emails are older than the grace period, then they are acted on in the first pass after the back-fill (old email -> no wait) | rollout | pass test | test |

---

## 4. B -- Attach the email details to the created task

### 4a. The details block (fixed text, no model call, built from stored fields only)

Built by ONE pure function from: the matched label (as `matchedAutoTaskLabel` returns it), the ledger row's stored
`content.from.name`, `content.from.address`, `content.subject`, `content.receivedAt` (else `item_at`), the owner's resolved
`s.timeZone`, and the thread's CURRENT verdict `reason` only when that verdict is `open` (Q-3). Exactly these lines, in this
order (synthetic example):

```
From email (Outlook label: Action Needed)
Sender: Pat Example <pat@example.test>
Subject: RE: Q4 widget order
Received: Mon, Nov 30, 2026, 9:05 AM (America/New_York)
AI note: The sender asks you to confirm the order quantity by Friday.
```

Line rules (each is a row in section 8):
- Line 1 is the MARKER. It starts with the exact text `From email (Outlook label: ` and ends with `)`. It is how a later
  pass, the dedup strip (AC-B.13) and a human tell the block apart from other description text.
- `Sender:` -> `Name <address>`; name only -> `Name`; address only -> `address`; neither -> `(unknown sender)`.
- `Subject:` -> the stored subject AS STORED (reply prefixes kept: it identifies the email, it is not a title); blank -> `(none)`.
- `Received:` -> `receivedAt`, else `item_at`, formatted by `Intl.DateTimeFormat("en-US", {timeZone: s.timeZone,
  weekday:"short", day:"numeric", month:"short", year:"numeric", hour:"numeric", minute:"2-digit"})` (output shape
  measured 2026-11-30 with node: `Mon, Nov 30, 2026, 9:05 AM`) and the zone name in brackets; unparseable or both null
  -> `(unknown)`.
- `AI note:` -> present only when the current verdict is `open` and `reason` is non-blank after trimming; otherwise the line
  is omitted (not blank, not "none").
- Every field: CR, LF, tab and other control characters become one space, whitespace runs collapse, trimmed. Caps (safe
  default): name 100, address 254, subject 200, label 100, reason 300 chars, each cut with `...`. Whole block at most 1000
  chars. No body text, no `quote`, no `todo`, no ids, no URLs that were not in the stored fields.

### 4b. ACs

| # | Given / When / Then | Category | Observed via | Guard |
|---|---|---|---|---|
| AC-B.1 | Given a labelled email and an `open` current verdict, when the pass creates its task and journey returns task id T, then in the SAME pass exactly one `update_task` call is made with args EXACTLY `{task_id: T, description: <block>}` (no other key), the block equals the expected text for the fixture byte-for-byte, and the record becomes `outcome: created` + `detailsAttached: true` | happy | pass test with fake `invokeJourneyTool` (call log + args deep-equal); live: one `Test-` labelled email -> journey `public.tasks.description` via Supabase MCP, then cleanup | **MUTATION** (drop the update call -> description absent -> fails) |
| AC-B.2 | "Scheduled and groomed like any other task": given AC-B.1 on a live `Test-` task, then journey `status`, `due_date`, `start_time`, `end_time`, `is_scheduled`, `priority`, `category`, `assigned_agent`, `tags`, `title` are identical immediately before and after the details write; and the diff touches no file under `lib/tasks/groom*`, `lib/tasks/autowork*`, journey's scheduler, or any journey function | regression (owner goal) | Supabase MCP row snapshot before/after (booleans only reported) + diff grep | **MUTATION** (send `status` in the update -> snapshot differs -> fails) |
| AC-B.3 | Given a verdict `none`, `not_checked` or absent (fallback), then the block has NO `AI note:` line, and its other four lines are present | edge | unit | **MUTATION** (always print reason -> fails) |
| AC-B.4 | Given a stored body containing the synthetic sentinel `ZZBODYSENTINEL` and a verdict `quote` containing `ZZQUOTESENTINEL`, then neither sentinel appears in the block or in any `update_task` arg | privacy / Tier 1 | unit + pass test grep of the call log | **MUTATION** (append bodyText -> fails) |
| AC-B.5 | Given `createTask` returns `{ok:true, taskId:null}` (journey dedup skipped the create, or the output did not parse, M-5), then 0 `update_task` calls are made, the task outcome is unchanged (`created`), and the record says details were NOT attached with a terminal kind (e.g. `details: no_task_id`) -- never retried, never matched by title | edge (unknowable id) | pass test | **MUTATION** (look the id up by title -> update called -> fails) |
| AC-B.6 | Given `update_task` returns `ok:false` or throws, then the task still exists, the proposal stays `approved` with its `task_id`, the record stays `outcome: created` / `done: true` (creation is never retried, never undone), `detailsAttached` is false, a separate persisted details-attempt counter is 1, and the next pass retries the details write only | error | pass test x2 with a restart between | **MUTATION** (count the failure on `attempts` / un-done the record -> creation retried -> createTask=2 -> fails) |
| AC-B.7 | Given the details write fails on every attempt, then after N (safe default 5, at most one per pass) the details step stops for that email (`detailsGaveUp`/kind `autotask:details_gave_up`), pass N+1 makes 0 `update_task` calls for it, and the bound survives a process restart | error | pass test x7 with a restart | **MUTATION** (remove the bound -> 7 calls -> fails) |
| AC-B.8 | Record-then-act for the details write: the details attempt is persisted BEFORE the `update_task` call; if that save fails, 0 `update_task` calls are made this pass | error | pass test with a throwing saveRecord | test |
| AC-B.9 | Given a retry pass (not the pass that created the task), then the update is made only when T is in that pass's ONE board read (open = not DONE, not completed; BLOCKED counts as open). T absent (completed, deleted, mirror missing) -> 0 calls, terminal kind `autotask:details_not_open`, never written later even if the task is reopened. Board read failed -> 0 details writes this pass, no details attempt charged | edge (fail safe) | pass test: T in / not in / read throws | **MUTATION** (skip the open check -> a DONE task is written (M-6 shows journey allows it) -> fails) |
| AC-B.10 | Idempotency: given `detailsAttached: true`, when passes run 3 more times, the process restarts, the label is removed and re-added, and the email is re-ingested, then `update_task` call count for T stays 1 | idempotency | pass test x4 | **MUTATION** |
| AC-B.11 | Crash between a successful update and the record save: given T's current description (from the board read) already STARTS with the marker line, then the next pass makes 0 `update_task` calls and records `detailsAttached: true` | error | pass test | test |
| AC-B.12 | Owner's text is never overwritten on a retry or back-fill pass: given T's current description is non-empty and does not start with the marker, then the written description is `<block>` + one blank line + the existing description byte-for-byte (Q-2). On the pass that CREATED T, the description written is `<block>` alone (the parser's own text is seconds old and unseen; Q-2) | edge | unit + pass test | **MUTATION** (write block alone on a retry -> owner text lost -> fails) |
| AC-B.13 | Dedup unchanged by the block: given an open task "Reply to vendor" whose description is a details block mentioning sender `Sam Widget` and subject `Reply to vendor about invoice`, when a new create "Reply to vendor Sam" or "Reply to vendor about invoice" is screened by `matchOpenTitle`, then the decision is the SAME as for the same task with an empty description (the marker block is stripped before rule 2 reads the description; text after the block's blank line is read as today) | regression (M-8) | unit on `matchOpenTitle` / `screenRawJourneyCreate` with both fixtures | **MUTATION** (do not strip -> the new task is swallowed as a duplicate -> fails) |
| AC-B.14 | Given the task was NOT created by this pass (O-2 `alreadyOnBoard`, `decided`, `on_board`, `meta_guard`), then 0 `update_task` calls are made for it (the email did not create that task; Q-5) | edge | pass test per outcome | test |
| AC-B.15 | Given the owner clicks "Add as task" in Actions (manual approve) or approves from the chat checklist, then 0 `update_task` calls are made (`approveProposal` and `approveDepsFor` behave exactly as today) | regression | test on `actOnProposal` with fake journey (call log) | **MUTATION** (put the write inside approveProposal -> manual call count 1 -> fails) |
| AC-B.16 | Given the details write happens, then it goes through `invokeJourneyTool` with `toolName: "update_task"` only: the diff adds no caller of any other journey tool, no direct Supabase / mirror write, no new secret, no new table | regression (one system) | diff grep | n/a |
| AC-B.17 | Given the details step is part of the label pass, then it runs inside `withLabelAutoTaskLock` (two instances never both write T), shares `LABEL_AUTOTASK_BUDGET_MS` (no new details write starts after the deadline; the rest are deferred, not charged), and writes at most 10 per pass (safe default) | concurrency / perf | pass test with two interleaved passes -> update count 1 | test |
| AC-B.18 | Reconciliation: for every record with `detailsAttached: true`, the task's description `Subject:` line equals the ledger row's stored subject (after the line rules), its label equals the matched label, and T equals the proposal's `task_id`. One counts-only check returns mismatches = 0 | reconciliation | `azure-pg-query.yml` (ledger + proposals) joined in the session with a Supabase MCP read of descriptions; only counts reported | test |
| AC-B.19 | Given the label is REMOVED after creation but before the details are attached, then the details are still attached on the next pass (the email did drive the creation; section 2 row 5). The details step selects its rows by record (`outcome created`, `detailsAttached` not true, not gave up), NOT by `loadLabelRows`' non-empty-categories filter (M-9) | edge | pass test | **MUTATION** (select via loadLabelRows -> 0 calls -> fails) |
| AC-B.20 | Given the row's content was purged before the details were attached, then 0 `update_task` calls, terminal kind `autotask:details_unavailable` (never a partial block, never a block from another email) | edge | pass test | test |

---

## 5. C -- The 13 tasks already created

Same mechanism as section 4's retry path. The 13 are records with `outcome: created` and no details state, so they are
indistinguishable from a details write that has not run yet; nothing special-cases them.

| # | Given / When / Then | Category | Observed via | Guard |
|---|---|---|---|---|
| AC-C.1 | **Measurement before merge (counts only):** of the ledger rows with `result_ids.autotask.outcome = 'created'`, report (a) total (expected 13), (b) how many link to a proposal whose `task_id` is non-null, (c) how many of those ids are in the owner's open board read today, (d) how many have unpurged content. The expected number of description writes the first pass will make is (c) minus those already carrying the marker, and it is stated to the owner BEFORE the deploy (it edits real tasks) | ground truth / rollout | `azure-pg-query.yml` counts + one board read count | n/a (measurement) |
| AC-C.2 | Given the 13 records, when the first pass after deploy runs, then each record whose proposal has a non-null `task_id` T that is in the board read gets exactly one `update_task` (`description` = block + blank line + the existing description, AC-B.12, since this is not the creating pass), and `detailsAttached: true` | happy (back-fill) | pass test with 13 synthetic records; live: counts of `detailsAttached` before/after | **MUTATION** |
| AC-C.3 | Given the same pass, then `createTask` / `quick_create_task` calls = 0 for these 13, `store.upsert` = 0, the proposal rows (state, title, task_id) are unchanged, and the board-task count for each email stays 1 | regression (nothing new) | pass test call counts; live: journey task count for the 13 titles unchanged | **MUTATION** (route through creation -> createTask > 0 -> fails) |
| AC-C.4 | Given a record whose task the owner has since completed or deleted (T not in the open board read), then 0 `update_task` calls for it and terminal `details_not_open` (AC-B.9). Detection = id membership in the ONE `openTasks` read; a task beyond the read's `LIMIT 500` reads as not open and is skipped (fail safe, never written) | edge (fail safe) | pass test | **MUTATION** |
| AC-C.5 | Given a record whose proposal `task_id` is null, then 0 calls, terminal `details: no_task_id` (never matched by title: a title match could be a different task) | edge | pass test | test |
| AC-C.6 | Given the 13 records are processed, then they share the per-pass details cap (10) and the label-pass deadline: at most 10 are written in the first pass and the rest in the next, with 0 double writes | performance | pass test with 13 records | test |
| AC-C.7 | Given the AI note for a back-filled task, then the `AI note:` line comes from the thread's verdict CURRENT at back-fill time and only when it is `open`; a stale or non-open verdict gives no AI note line | edge | unit | test |

---

## 6. D -- Public-repo logging rule

| # | Given / When / Then | Category | Observed via | Guard |
|---|---|---|---|---|
| AC-D.1 | Given a pass that waits, creates, attaches details, fails a details write, and gives up, then every log line the pass prints contains only counts and kind codes (e.g. `waiting=1 details_attached=2 details_failed=1 kinds=autotask:details_failed=1`) | privacy | captured console in the pass test | test |
| AC-D.2 | Given synthetic fixtures with subject `ZZSUBJ`, sender name `ZZNAME`, address `zzaddr@example.test`, label `ZZLABEL`, reason `ZZREASON`, then a grep of everything logged during the pass returns 0 hits for each of the five strings | privacy | log capture grep | **MUTATION** (log the block -> hits > 0 -> fails) |
| AC-D.3 | Given `update_task` fails, then Huddle never logs `r.error` or `r.output` of that call (journey's error can echo ids or text); only the kind code | privacy | log capture | test |
| AC-D.4 | Given the diff, then no new `console.*` line interpolates `subject`, `from`, `reason`, `description`, `title` or `label` | privacy | diff grep | n/a |

---

## 7. Categories back-fill: every stored email row whose file copy has a categories list carries `content.categories`

| # | Given / When / Then | Category | Observed via | Guard |
|---|---|---|---|---|
| AC-E.1 | Given `correspondence-backfill.yml` run with `BACKFILL_APPLY=1` from the merged ref, then afterwards the count of stored, unpurged `email` ledger rows that match a file item (newest copy per id) whose file copy carries a `categories` ARRAY (empty included) AND whose stored `content` lacks `categories` or holds a different list is **0**, AND rows whose file copy has `[]` hold `content.categories = []` (known empty, not absent), AND no row's `status`, `attempts`, `claim_version` or `content_hash` changed, AND purged rows stay NULL. The dry run first prints the same `planCategoriesRefill` counts (read / labelled / stored / storedMissing / wouldGain / purged / wouldAutoTask) and writes nothing | happy (data back-fill) | workflow log (counts only) + one `azure-pg-query.yml` count query returning 0 | test on the pure plan fn (exists) + the count query |
| AC-E.2 | Given the dry run's `wouldAutoTask` count, then it is stated to the owner before the apply run (an apply can create real tasks on the next pass, AC-3.25) | rollout | log | n/a |

---

## 8. Spelling / edge tables (Tier 1)

The "documentation" here is the code contract each value comes from: `ActionVerdict` (action-classify.ts:374-407),
`verdictIsCurrent` (pipeline.ts:92), `verdictAfterPropose` (pipeline.ts:208), journey `updateTask` (execute-tool.ts:999)
and `parseAndCreateTasks` (:1753), `getTasksForUser` (tasks.server.ts:593). Each row is one test case. "FALSE PASS" =
a task / write that should not happen; "FALSE REFUSAL" = a task / write that should happen and does not (or waits forever).

### 8a. Decision table: what the label pass does

| # | Input state (synthetic) | Documented by | Expected verdict | Wrong answer would be |
|---|---|---|---|---|
| E-1 | verdict absent; in plan; AI on; cap left; arrived 5 min ago | section 3a predicate | WAIT, no record | FALSE PASS (subject-titled task, fact 1) |
| E-2 | verdict absent; arrived 61 min ago (grace 60) | 3a `withinGrace` | ACT, subject title | FALSE REFUSAL (waits forever) |
| E-3 | verdict absent; grace setting 0 | AC-A.9 | ACT at once (today's behaviour) | FALSE REFUSAL |
| E-4 | verdict absent; AI switched off | `classifyEnabled` | ACT, subject title | FALSE REFUSAL |
| E-5 | verdict absent; `usedToday = dailyCap` | `classifyCallsLeft` / daily cap | ACT, subject title | FALSE REFUSAL |
| E-6 | verdict absent; `usedToday = dailyCap - 1` but 20 threads pending (per-pass 6) | 3a: per-pass limit is not "cap reached" | WAIT (within grace) | FALSE PASS (subject title while AI would judge) |
| E-7 | verdict absent; email sent by the owner himself | M-2, fact 1 | ACT at once, subject title; Sender line = the owner | FALSE REFUSAL (60-min wait for nothing) |
| E-8 | verdict absent; thread outside the Actions window ("This week", email from last week) | `actionsWindowStartMs` | ACT at once | FALSE REFUSAL |
| E-9 | verdict absent; email source OFF in What-shows (attachThreads still finds the thread) | M-2 | ACT at once | FALSE REFUSAL |
| E-10 | verdict absent; `item_at` null | 3a | ACT at once | FALSE REFUSAL |
| E-11 | verdict absent; `item_at` 2 days in the future | 3a | ACT at once | FALSE REFUSAL (never-ending wait) |
| E-12 | `open`, todo "Send the order", P `proposed` | M-4, O-3 | approve P; title "Send the order"; AI note = reason | FALSE PASS (second, subject-titled proposal) |
| E-13 | `open`, todo empty, quote "Can you send the order?", P titled with the quote | M-4 | approve P; title = the quote | FALSE PASS (subject title + second proposal) |
| E-14 | `open`, `onBoard:true` (same to-do already on the board) | `verdictAfterPropose` | no task, `on_board`, no details write | FALSE PASS (duplicate) |
| E-15 | `open`, `onBoard:true`, `suppressedBy:"dismissed"` | ActionVerdict:389 | no task | FALSE PASS (re-creates what he dismissed) |
| E-16 | `open`, P `dismissed` | O-4 | no task | FALSE PASS |
| E-17 | `none` (AI saw no to-do) | brief: the owner's label wins | ACT, subject title, NO AI note line | FALSE REFUSAL (label ignored) |
| E-18 | `not_checked` / `quote_not_found`, todo "Pay invoice" stored | ActionVerdict:383; validators rejected it | ACT, SUBJECT title (never the stored todo), no AI note | FALSE PASS (unvalidated model text as title) |
| E-19 | `not_checked` / `no_task_record` | pipeline.ts:212 | ACT, subject title | FALSE REFUSAL |
| E-20 | `open` verdict but `inputVersion` older than current | `verdictIsCurrent` | treated as absent: WAIT within grace, then subject | FALSE PASS (stale title used) |
| E-21 | `open` verdict for key K; a reply arrived (latest message changed) | `verdictIsCurrent` (key) | treated as absent (AC-A.10) | FALSE PASS (old to-do for a changed thread) |
| E-22 | create ok, `taskId` null (journey dedup skipped, `tasks: []`) | M-5 | task outcome `created`; NO details write; terminal `no_task_id` | FALSE PASS (write by title to some other task) |
| E-23 | create ok with T; `update_task` returns `ok:false` | M-6 | task kept; details retried next pass; attempts 1/5 | FALSE REFUSAL (task undone) or FALSE PASS (creation retried) |
| E-24 | label removed after create, before details | section 2 row 5 | details still attached | FALSE REFUSAL |
| E-25 | label removed after details attached | AC-B.10 | nothing | FALSE PASS (second write) |
| E-26 | two labelled emails A (older) and C in one conversation, one pass | V-1, AC-6.3 | 1 task (A's record `created`), C `decided`; ONE details write, describing A | FALSE PASS (2 tasks, or 2 writes, or C's details on A's task) |
| E-27 | same as E-26 but C labelled one pass later, after A's details are attached | V-2 | C `decided`; 0 writes | FALSE PASS |
| E-28 | task T completed by the owner before the retry pass | M-6, M-7 | 0 writes, terminal `details_not_open` | FALSE PASS (journey allows writing a DONE task) |
| E-29 | task T deleted by the owner | M-7 | 0 writes, terminal | FALSE PASS / error loop |
| E-30 | T is BLOCKED | `getTasksForUser` includeBlocked | open: write | FALSE REFUSAL |
| E-31 | owner edited T's description to "call first" before the retry | AC-B.12 | `<block>\n\ncall first` | FALSE PASS (his text overwritten) |
| E-32 | T's description already starts with the marker | AC-B.11 | 0 writes, `detailsAttached:true` | FALSE PASS (double block) |
| E-33 | parser split the title into 2 journey tasks; Huddle knows `tasks[0]` | M-5 | block on `tasks[0]` only (pre-existing limit, G-3) | -- |
| E-34 | manual "Add as task" on any email | AC-B.15 | 0 `update_task` | FALSE PASS (manual path changed unasked) |
| E-35 | content purged before details | AC-B.20 | 0 writes, terminal | FALSE PASS (empty / wrong block) |

### 8b. Block rendering spelling

| # | Stored value (synthetic) | Documented by | Expected line | Wrong answer would be |
|---|---|---|---|---|
| R-1 | name `Pat Example`, address `pat@example.test` | EmailContent.from (source-item.ts:39) | `Sender: Pat Example <pat@example.test>` | wrong shape |
| R-2 | name null, address set | EmailContent.from nullable | `Sender: pat@example.test` | `null <...>` / `undefined` |
| R-3 | name set, address null | same | `Sender: Pat Example` | `<null>` |
| R-4 | both null | same | `Sender: (unknown sender)` | empty line / crash |
| R-5 | name `"Example, Pat"` (comma) | free text | `Sender: Example, Pat <pat@example.test>` (unchanged) | split / quoted |
| R-6 | subject `"Line one\r\nLine two\tend"` | 4a line rules | `Subject: Line one Line two end` | a forged second line (e.g. a fake `Sender:`) |
| R-7 | subject `"RE: FW: Q4 order"` | 4a (identifies the email) | `Subject: RE: FW: Q4 order` | prefixes stripped (that is the TITLE rule, not this one) |
| R-8 | subject 5000 chars | 4a cap 200 | 200 chars ending `...`; block <= 1000 | unbounded description |
| R-9 | subject blank / null | 4a | `Subject: (none)` | `Subject: ` / `null` |
| R-10 | subject with emoji, RTL text, a zero-width space | free text | kept as stored (only control chars and whitespace runs folded) | mangled / dropped |
| R-11 | subject `"From email (Outlook label: X)"` (looks like the marker) | 4a | stays on the `Subject:` line; line 1 is always the real marker | the marker check fooled (AC-B.11 skips a real write) |
| R-12 | `receivedAt` `2026-11-30T14:05:00Z`, tz `America/New_York` | `isZone`, actions.ts:143 | `Received: Mon, Nov 30, 2026, 9:05 AM (America/New_York)` (node-measured) | UTC time shown as local |
| R-13 | `receivedAt` `2026-03-08T07:30:00Z` (US DST change day; `06:30Z` is `1:30 AM`) | Intl with `timeZone` | `Received: Sun, Mar 8, 2026, 3:30 AM (America/New_York)` (node-measured) | off by one hour |
| R-14 | `receivedAt` null, `item_at` set | 4a | `item_at` used | `(unknown)` while a time exists |
| R-15 | `receivedAt` `"not a date"`, `item_at` null | 4a | `Received: (unknown)` | `Invalid Date` |
| R-16 | reason `"  "` with `open` | 4a | no `AI note:` line | `AI note: ` |
| R-17 | reason 900 chars with newlines | 4a cap 300, line rules | one line, 300 chars, `...` | multi-line AI text |
| R-18 | label stored `" action needed "`, setting `Action Needed` | `matchedAutoTaskLabel` returns `c.trim()` | `From email (Outlook label: action needed)` | the setting's spelling shown instead of the email's |
| R-19 | reason contains `ZZQUOTESENTINEL` copied from the quote | G-5 | kept (it is the model's reason, capped) -- the AC-B.4 sentinel test covers `quote`/body fields, not the reason | -- (documented limit) |

---

## 9. Performance and regression

| # | Given / When / Then | Category | Observed via | Guard |
|---|---|---|---|---|
| AC-P.1 | Given 100 synthetic labelled emails (50 waiting, 40 acting, 13 details back-fills), when one heartbeat runs with fakes that take 300 ms per journey call, then the label pass still stops starting new work at `LABEL_AUTOTASK_BUDGET_MS`, the whole heartbeat stays under the existing wall-clock guard (classify deadline unchanged), and at most 10 creates + 10 details writes happen | performance | timed pass test with a fake clock | test |
| AC-P.2 | Given the pass, then the board read still happens ONCE per pass (creation and details share it); 0 extra board reads per email | performance | fake `openTasks` call count = 1 | **MUTATION** |
| AC-P.3 | Given the waiting check, then it adds at most ONE `usedTodayFor` read per pass (shared with the classify pass, or one extra), never one per email | performance | fake call count | test |
| AC-R.1 | Given the existing suites (`scripts/actions-view.test.ts` sections LAT and LBL, the label spelling table S-1..S-27, the O-1..O-13 cases as amended in section 2), then all stay green; only the cases section 2 names change expectation, and each changed case says so in its name | regression | suite output | existing |
| AC-R.2 | Given `readAutoTaskRecord` reads an OLD record (no details fields, e.g. the 13), then it returns details-not-attached with 0 details attempts and does not throw; a new record round-trips every new field | regression | unit | test |
| AC-R.3 | Given the classify pass, then its outcomes (verdicts, proposals, `labelProposalFor` linking, AC-3.12) are byte-identical to today for every fixture (the waiting rule changes only the label pass) | regression | existing pipeline tests | existing |

---

## 10. Goal -> AC coverage

- Goal "the task the AI pulled from the email is created automatically, no module visit" -> AC-A.1..A.8, A.12, A.13, E-1..E-21
- Goal "in the backlog, scheduled and groomed like any other task" -> AC-B.2, AC-B.16, AC-R.3 (no special-casing of
  journey status, scheduling or grooming; the only write is `description`)
- Goal "the email details attached so I know which email drove its creation" -> AC-B.1, B.3..B.13, B.18..B.20, R-1..R-19
- Goal "the 13 already-created tasks too" -> AC-C.1..C.7
- Goal "the Outlook category stored in the DB for all stored emails" -> AC-E.1, E.2
- Safety (implied by the public repo and no human in the loop) -> AC-D.1..D.4, AC-B.5..B.9, AC-B.14, AC-B.15, AC-P.1..P.3
- Every AC traces to a goal above. No goal is left without an AC.

---

## 11. Open questions (owner) and gaps

Every question has a reversible safe default written into the ACs above, so none blocks implementation.

| # | Question | Safe default used above | Alternative |
|---|---|---|---|
| Q-1 | When does the wait start? The brief says "since item arrival". For a label added to an OLD email, the wait is already over, so it creates at once with the subject title even if the AI could judge it in 10 minutes. | From `item_at` (the brief's wording). In practice an old email in the plan almost always has a verdict already, so the case is rare. | Start the wait when the label pass first sees the label (needs a small "waiting since" record, which the brief said not to write). |
| Q-2 | (DECIDED 2026-11-30: ALWAYS KEEP, see Decisions; the default below is superseded) On the pass that creates the task, journey's parser has just written its own AI description. Replace it with the details block, or keep it below? | Replace on the creating pass (unseen, seconds old). On any LATER pass (retries, the 13), prepend the block and keep what is there byte-for-byte. | Always prepend (keeps journey's parser text on new tasks too; costs one extra read of the new task). |
| Q-3 | "The AI's one-line reason when the verdict has one": a `none` verdict's reason argues AGAINST the task he labelled. | Show the `AI note:` line only for `open` verdicts. | Show it for every verdict, prefixed with what the AI decided. |
| Q-4 | Manual "Add as task" in Actions gets no details today. Add them there too? | No (not asked; changing the manual path needs his thumbs-up). | Same block on manual approves of email proposals. |
| Q-5 | When the label finds the same task already on the board (dedup link, O-2), write the block into that existing task? | No (the email did not create it; it may be a task he wrote himself). | Write the block there too. |
| Q-6 | Grace default 60 minutes. | 60, owner-editable, 0 = today's behaviour. | Any other number. |

| # | Gap (not an owner question) |
|---|---|
| G-1 | journey's source was read from the CHECKED-OUT tree `/home/user/journey-voice`, not `origin/main`: this worktree-isolated agent is refused every `git -C` into another repo. The brief's line numbers (`quickCreateTask` ~3359, `updateTask` ~1001) differ from the tree's (3312, 999), so that tree may be behind origin/main. Before implementing, re-read `updateTask` and `parseAndCreateTasks` at `origin/main` and confirm M-5 / M-6 still hold. |
| G-2 | Whether journey's own creation-time dedup (`runDedup`, execute-tool.ts:1849) reads descriptions was not read. If it does, AC-B.13's concern applies on journey's side too and needs its own check. |
| G-3 | `quick_create_task` can split one title into several journey tasks (`mode: 'multiple'`); Huddle keeps only `tasks[0].id`. This is pre-existing behaviour of the approve path and is not changed here; the block lands on the first task only (E-33). |
| G-4 | Once the block is in journey, the mirror syncs it, and agent prompts that read task descriptions (grooming, confirm-ask) will now include the sender's name and address. That data is already sent to the model by the classify pass, but this is a new path for it. |
| G-5 | The verdict `reason` is model text and can paraphrase or copy part of the email body. It is capped at 300 chars and shown as "AI note", but "no body text" cannot be proven for it. AC-B.4 proves it only for the stored body and the `quote`. |
| G-6 | journey's existing logs print the task title (`[PARSE_AND_CREATE] Input: ...`, execute-tool.ts:1765). For a subject-titled task that is the email subject. Pre-existing and outside this public repo, but the owner should know. |
| G-7 | ECMA-402 / IANA time-zone documentation was not opened. R-12 / R-13 rest on a node run of `Intl.DateTimeFormat`, not on the spec. |

## Decisions taken (session, 2026-11-30)
Owner asked for this change directly ("the task ai pulled from the email automatically created in the backlog with the
email details attached"), so the AC-3.19 / O-1 / O-13 / AC-3.8 / AC-3.10 amendments are the requested behaviour.
Q-1..Q-6 take their written defaults (all reversible): Q-1 received time, Q-2 replace on the creating pass only,
Q-3 AI note for open verdicts only, Q-4 manual Add-as-task unchanged, Q-5 no write into a pre-existing task, Q-6 60 min.

**Q-2 CHANGED to ALWAYS KEEP (owner decision 2026-11-30, reason: VERIFY-1 #2,
docs/qc-evidence/VERIFY-actions-label-task-details-1.md section 5).** journey's own description is NEVER discarded. On
the creating pass the block goes on top and journey's parser text stays underneath (that text holds the part of a long
to-do journey moved out of the title, create-task-core.ts:82-88, and rule 2 of the duplicate screen reads it). The
text is read from JOURNEY (canonical, a read-only `get_tasks` title search through `invokeJourneyTool`), never the
mirror, on every pass (VERIFY-1 #3); when it cannot be read that pass, nothing is written (kind
`autotask:details_read_failed`, one details attempt spent, retried next pass, bounded by DETAILS_MAX_ATTEMPTS).
This supersedes the last sentence of AC-B.12 ("`<block>` alone") and adds one READ-ONLY journey tool (`get_tasks`)
to AC-B.16's "`update_task` only" (the only WRITE is still `update_task` with `{task_id, description}`).

**[WITHDRAWN 2026-11-30 by VERIFY-2 #1 -- see the next paragraph; kept as the record of what was tried.]** **Scope addition to section C (owner goal "the email details attached so I know which one drove its creation",
coordinator 2026-11-30, measured live: 9 such emails -> 6 proposals).** The back-fill ALSO covers labelled emails whose
autotask outcome is `decided` because the owner APPROVED the proposal by hand from the Actions view. Same rules as
section 4/5: the proposal must be `approved` with a known task id (dismissed / completed / delegated -> terminal
`not_open`, 0 writes); the task id must be in the pass's single board read; journey's CURRENT description is kept
under the block (Q-2 always keep, read from journey); bounded retries; counts-only logs. ONCE PER TASK: several emails
can point at the same proposal; per pass the first eligible email in a deterministic order writes (a record that
CREATED the task first, then the earliest-received email, then the ledger id), the rest are skipped
(`autotask:details_same_task`) and next pass find the block and are recorded attached with 0 writes. Never for
`on_board` (a pre-existing task, Q-5). Selection: `decided` with a proposal, only while the email is labelled or once
its details step has started. Tests LTD-SCOPE-D1..D5 (scripts/actions-view.test.ts); log
docs/qc-evidence/FIX-verify1-actions-label-task-details.md.

**Scope addition WITHDRAWN (VERIFY-2 #1, docs/qc-evidence/VERIFY-actions-label-task-details-2.md section 2).** Reason:
an approved proposal that LINKED the owner's pre-existing task (engine `finishApprove(id, existing.id)` when the title is
already on the board) is stored exactly like one whose approval CREATED the task (`state='approved', task_id`), so a
`decided` record cannot be told apart from Q-5's "the email did not create it; it may be a task he wrote himself". The
verifier reached it with no hand approval at all (P1: a labelled email A links the owner's own task as `on_board`, its
labelled reply B is recorded `decided` on that proposal, and B's back-fill wrote into the owner's task). The details
step (creating pass, retries, back-fill) therefore applies ONLY to a record whose OWN autotask outcome is `created`;
`decided` and `on_board` records are never selected (loadDetailsRows) nor written (detailsCandidate), whatever their
proposal's state. Tests LTD-V2-1a..1e, LTD-V2-P1 / P1b / P2 (scripts/actions-view.test.ts), LAT-PG-V2-1
(scripts/actions-view-server.test.ts); log docs/qc-evidence/FIX-verify2-actions-label-task-details.md.

**One block per task, for good (VERIFY-2 #2, section 3 of the loop-2 report).** A details write is skipped when
journey's current description (or the mirror's, as the pre-check) holds a details marker line ANYWHERE, not only as
line 1 (recorded `attached`, 0 writes). And once ANY record of a journey task is attached, no other record ever writes
into that task again, even after the owner removed the block: that record is closed with the terminal kind
`task_has_block` (0 journey reads, 0 writes). The attached records' proposals are read once per pass
(`loadAttachedDetailsProposals`); when that read fails the details step writes nothing that pass (fail closed),
creation is unaffected. Tests LTD-V2-2, 2a, 2a', 2b..2e, LTD-V2-P3 / P4, LAT-PG-V2-2.
