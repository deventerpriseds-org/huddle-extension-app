// WHAT:       The Outlook-label AUTO-TASK pass, every I/O injected: a stored email whose `categories` match the owner's
//             "Outlook labels that create a task" list becomes ONE board task with no click and no model call, through
//             the EXISTING proposal store (ProposalStore.upsert / priorRelated) and the EXISTING approveProposal.
// WHY:        Owner request 2026-11-28 ("tasks from the file that have a category of 'needs action' should
//             automatically be processed to tasks without waiting [for] me"). Contract:
//             docs/qc-evidence/AC-actions-label-autotask.md sections 3, 4, 6 (outcome table O-1..O-13).
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/BUILD-actions-label-autotask.md; scripts/actions-view.test.ts section LAT.
//
// LOGS ARE PUBLIC-SAFE: this module never logs text. It returns COUNTS and kind codes (autotask:*) only.
//
// Rules this module holds (each is a test in actions-view.test.ts LAT):
//  - no model call: there is no extract dependency at all (AC-3.8);
//  - creation ONLY through approveProposal, proposals ONLY through ProposalStore.upsert (AC-3.14);
//  - once per email: a persisted record (ledger result_ids.autotask) marks it done; a later label removal or re-add
//    never re-creates, edits or deletes anything (AC-3.18..3.20);
//  - any DECIDED proposal referencing this email (or its thread's verdict proposal), any title, stops it (AC-3.21);
//  - once per CONVERSATION: a decided/approved proposal a sibling email of the same conversation resolved to stops it
//    too, any title (red-team RTL-6, owner default 2026-11-28);
//    the siblings are EVERY recorded email row in scope keyed on the ledger's thread_id (verifier V-2), and the rule
//    also holds WITHIN one pass, any title (verifier V-1, AC-6.3 note 2026-11-28);
//  - a pass deadline: no new create starts after it; the rest are deferred, not failed (verifier F-6);
//  - the board read happens ONCE per pass, and a FAILED board read creates nothing (fail CLOSED, AC-3.28);
//  - at most AUTO_TASK_MAX_ATTEMPTS failed attempts, persisted, then it stops and stays listed (AC-3.27);
//  - `status` is never read (section 4).
// 2026-11-30 (docs/qc-evidence/AC-actions-label-task-details.md, section LTD of the same test file):
//  - WAIT while the classifier can still judge the email (labelWaitsForAi, AC 3a): no record, no attempt;
//  - after an automatic create with a known task id, ONE fixed model-free details block is written to the journey
//    task's description (updateTaskDescription = update_task {task_id, description} only), record-then-act, bounded
//    by DETAILS_MAX_ATTEMPTS; a details failure never re-runs or undoes creation (AC-B.5..B.12);
//  - retries and the back-fill of already-created tasks are selected by RECORD and written only while the task id
//    is in the pass's one board read (AC-B.9, C.2..C.6); a pre-existing record is back-filled only while its email
//    still carries a configured label (owner scope 2026-11-30).
// 2026-11-30 VERIFY-1 fixes (docs/qc-evidence/FIX-verify1-actions-label-task-details.md):
//  - only a CURRENT open verdict's proposal titles the task; none / not_checked / stale -> the subject (#1);
//  - every write is `block + journey's CURRENT description`, read from journey, never the mirror; unreadable -> no
//    write (#2 Q-2 always keep, #3);
//  - (the loop-1 scope addition that back-filled `decided` emails is WITHDRAWN, see below).
// 2026-11-30 VERIFY-2 fixes (docs/qc-evidence/FIX-verify2-actions-label-task-details.md):
//  - #1: the details step acts ONLY on a record whose OWN outcome is `created` (this auto path created that task). A
//    `decided` / `on_board` record is never selected or written: an approved proposal that LINKED the owner's
//    pre-existing task is indistinguishable from one that created it (Q-5, AC-B.14);
//  - #2: ONE block per task for good: no write when journey's current text holds a block ANYWHERE, and none once any
//    record for that task is attached (an owner who deleted the block is never overruled).

import type { ActionVerdict } from "../correspondence/action-classify";
import { labelKey, matchedAutoTaskLabel, labelTaskTitle } from "../correspondence/email-labels";
import { approveProposal, type ApproveDeps } from "../proposals/engine";
import { buildEmailDetailsBlock, containsEmailDetails, detailsDescription } from "./email-details-block";
import { proposalId, sanitizeTitle, titleKey, type ProposalStore, type ProposalState } from "../proposals/proposals";

/** AC-3.27 (safe default): failed auto attempts per email before the auto path stops. Persisted. */
export const AUTO_TASK_MAX_ATTEMPTS = 5;
/** AC-P2 (safe default): at most this many createTask calls (approves) per pass; the rest wait for the next pass. */
export const AUTO_TASK_PER_PASS = 10;
/** AC-3.16: the label proposal's evidence (the origin marker shown to the owner; never presented as an AI quote). */
export const LABEL_EVIDENCE_PREFIX = "Outlook label: ";

/** AC-actions-label-task-details AC-B.7 (safe default): failed details writes per email before the details step stops.
 *  Persisted, at most one per pass. Separate from AUTO_TASK_MAX_ATTEMPTS: a details failure never re-runs creation. */
export const DETAILS_MAX_ATTEMPTS = 5;
/** AC-B.17 / AC-C.6 (safe default): at most this many details writes per pass (creating-pass writes + retries). */
export const DETAILS_PER_PASS = 10;

/** The persisted per-email record (chat.correspondence_ledger.result_ids.autotask). */
export interface AutoTaskRecord {
  /** The proposal this email's label resolved to (created here, or reused). */
  proposalId: string | null;
  /** Failed auto attempts so far (AC-3.26/3.27). */
  attempts: number;
  /** Terminal: the auto path never touches this email again (created, already on board, decided, meta guard). */
  done: boolean;
  /** Terminal after AUTO_TASK_MAX_ATTEMPTS failures (AC-3.27). */
  gaveUp?: boolean;
  /** Kind code of the last outcome (never text). */
  outcome: AutoTaskOutcome;
  // ── AC-actions-label-task-details section 4: the email-details write (only on outcome "created") ──
  /** Kind code of the last details step. Absent = the details step never ran for this record (e.g. the tasks created
   *  before it existed, section 5). */
  details?: DetailsState;
  /** True once the block is on the task (AC-B.10: never written again). */
  detailsAttached?: boolean;
  /** Details writes ATTEMPTED so far (recorded BEFORE each write, AC-B.8). */
  detailsAttempts?: number;
  /** Terminal after DETAILS_MAX_ATTEMPTS failed writes (AC-B.7). */
  detailsGaveUp?: boolean;
  /** The matched label at creation (so a later label removal still names it, AC-B.19). The owner's own label. */
  label?: string;
}

/** Details-step kind codes. Terminal: attached, no_task_id, not_open, unavailable, gave_up, task_has_block.
 *  `task_has_block` (VERIFY-2 #2): ANOTHER record of the same journey task is already attached, so this task is done for
 *  good (the owner may have removed that block; it is never put back). */
export type DetailsState = "pending" | "attempting" | "failed" | "attached" | "no_task_id" | "not_open" | "unavailable" | "gave_up" | "task_has_block";
/** Every details kind, in one place (readAutoTaskRecord's allow-list and the loader's terminal list read it). */
export const DETAILS_KINDS: readonly DetailsState[] = ["pending", "attempting", "failed", "attached", "no_task_id", "not_open", "unavailable", "gave_up", "task_has_block"];
export const DETAILS_TERMINAL_KINDS: readonly DetailsState[] = ["attached", "no_task_id", "not_open", "unavailable", "gave_up", "task_has_block"];
const DETAILS_TERMINAL: ReadonlySet<string> = new Set(DETAILS_TERMINAL_KINDS);

/** Pure (AC-B.5/7/9/10/20): the details step never touches this record again. */
export function detailsIsTerminal(r: AutoTaskRecord | null | undefined): boolean {
  if (!r) return true;
  return r.detailsAttached === true || r.detailsGaveUp === true || DETAILS_TERMINAL.has(String(r.details ?? "")) || (r.detailsAttempts ?? 0) >= DETAILS_MAX_ATTEMPTS;
}

/** Pure (sections 4 + 5, owner scope 2026-11-30): does the details step (retry / back-fill) act on this record? Only a
 *  CREATED record whose details are not terminal. A record the details step never ran for (the tasks created before
 *  it existed) is back-filled ONLY while its email currently carries a configured label; a record whose creating pass
 *  already started the step keeps going even if the label was removed since (AC-B.19). */
export function detailsCandidate(r: Pick<LabelEmailRow, "record" | "categories">, labels: readonly string[]): boolean {
  const rec = r.record;
  // VERIFY-2 #1 (Q-5 / AC-B.14): ONLY a record whose own outcome is `created`. A `decided` record's approved proposal
  // may have LINKED the owner's pre-existing task (finishApprove(id, existing.id)), which no stored field distinguishes
  // from a task the approval created, so `decided` and `on_board` are never eligible, whatever the proposal's state.
  if (!rec || rec.outcome !== "created" || !rec.done || detailsIsTerminal(rec)) return false;
  if (rec.details === undefined) return !!matchedAutoTaskLabel(r.categories, labels);
  return true;
}

/** VERIFY-2 #3: exactly the characters JavaScript's `\s` matches (ECMAScript WhiteSpace + LineTerminator), spelled so the
 *  SAME text is a valid class in a JS RegExp and in a PostgreSQL ARE (loadDetailsRows' label prefilter). */
export const DETAILS_LABEL_SPACE_CLASS = String.raw`[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]`;

/** Pure (VERIFY-2 #3): the keys loadDetailsRows' SQL compares stored categories against -- labelKey() with EVERY
 *  whitespace character removed (the SQL removes the same class and lower()s), so two labels that are equal under
 *  matchedAutoTaskLabel are always equal here: the SQL is a SUPERSET of the pure matcher, never narrower. */
export function detailsLabelKeys(labels: readonly string[]): string[] {
  const sp = new RegExp(`${DETAILS_LABEL_SPACE_CLASS}+`, "g");
  return [...new Set(labels.map((l) => labelKey(String(l)).replace(sp, "")).filter(Boolean))];
}

/** The label pass's AI-wait inputs (AC section 3a), resolved once per pass by the server binding. */
export interface AiWaitContext {
  /** classifyEnabled(s, true). */
  aiOn: boolean;
  /** dailyCap - usedToday > 0 (the DAILY allowance; the per-pass limit is not a reason to stop waiting, E-6). */
  capLeft: boolean;
  /** ActionsSettings.labelAiWaitMinutes (0 = never wait). */
  graceMinutes: number;
  nowMs: number;
}

/** Pure (AC section 3a): WAIT iff no CURRENT verdict AND the classifier's own plan holds the email AND AI is on AND the
 *  daily cap has room AND the email arrived (item_at, not in the future) less than the grace period ago. */
export function labelWaitsForAi(r: Pick<LabelEmailRow, "at" | "thread" | "inPlan">, w: AiWaitContext): boolean {
  if (r.thread?.verdict) return false;
  if (r.inPlan !== true || !w.aiOn || !w.capLeft) return false;
  const graceMs = (Number.isFinite(w.graceMinutes) ? Math.max(0, w.graceMinutes) : 0) * 60_000;
  if (!graceMs) return false;
  const at = typeof r.at === "string" ? Date.parse(r.at) : NaN;
  if (!Number.isFinite(at) || at > w.nowMs) return false;
  return w.nowMs - at < graceMs;
}

export type AutoTaskOutcome =
  | "created"
  | "on_board"
  | "decided"
  | "meta_guard"
  | "create_failed"
  | "board_read_failed"
  | "store_failed"
  | "gave_up"
  /** Written BEFORE the create (record-then-act, RTL-4); a crash mid-create reads as one used attempt. */
  | "attempting";

/** One stored email row the pass may act on (source 'email', content not purged). */
export interface LabelEmailRow {
  sourceItemId: string;
  subject: string | null;
  at: string | null;
  /** content.categories as stored (the matcher reads ONLY this). */
  categories: unknown;
  /** result_ids.autotask as stored, or null. */
  record: AutoTaskRecord | null;
  /** The ledger's own thread_id column (email: the Outlook conversationId). Survives a label removal and a content
   *  purge, so it is the conversation key the once-per-conversation rule uses (verifier V-2). */
  threadId?: string | null;
  /** The thread this email belongs to in the Actions plan, when it is in the window. */
  thread?: {
    /** The conversation key (the needs-you judge's proposal ref). */
    conversationKey: string | null;
    /** The thread's CURRENT stored verdict (verdictIsCurrent), or null. `reason` feeds the AI note only when open. */
    verdict: (Pick<ActionVerdict, "status" | "todo" | "proposalId" | "onBoard"> & Partial<Pick<ActionVerdict, "reason">>) | null;
  };
  /** AC 3a `inPlan`: a message of a unit the CLASSIFIER itself iterates (threadUnits with the owner's real settings). */
  inPlan?: boolean;
  /** AC 4a: the stored sender / received time (content.from, content.receivedAt). Read only to build the block. */
  from?: { name: string | null; address: string | null } | null;
  receivedAt?: string | null;
  /** AC-B.20: the stored content was purged (the details step never builds a block from nothing). */
  purged?: boolean;
}

export interface LabelAutoTaskDeps {
  store: ProposalStore;
  /** The owner's open board tasks (approveProposal's ApproveDeps.openTasks). Throws on failure. Called ONCE per pass. */
  openTasks: ApproveDeps["openTasks"];
  /** The EXISTING journey create (approveProposal's ApproveDeps.createTask). */
  createTask: ApproveDeps["createTask"];
  metaGuard?: ApproveDeps["metaGuard"];
  /** Persist the per-email record (result_ids.autotask). Throws on failure. */
  saveRecord(sourceItemId: string, r: AutoTaskRecord): Promise<void>;
  /** Verifier V-2: EVERY email ledger row in the owner's scope that carries an autotask record with a proposal, labelled
   *  or not, content purged or not, keyed by the ledger's thread_id. Absent = only the rows passed in are used. */
  priorConversations?: ReadonlyArray<{ threadId: string; proposalId: string }>;
  /** Verifier F-6: wall clock + the pass deadline. No new create starts at or after it; the rest are DEFERRED. */
  nowMs?(): number;
  deadlineMs?: number;
  /** AC section 3: the AI-wait inputs. Absent = never wait (the behaviour before AC-actions-label-task-details). */
  aiWait?: AiWaitContext;
  /** AC section 4: write ONLY the description of journey task `taskId` (journey update_task with {task_id,
   *  description}). Resolves true on success, false on a refusal; may throw. Absent = no details step at all. */
  updateTaskDescription?(taskId: string, description: string): Promise<boolean>;
  /** VERIFY-1 #2 / #3: journey's CURRENT (canonical) description of task `taskId`, read from journey (never the mirror)
   *  by a journey title search for `title`. Resolves `{description}` (null = the task has none) when the task was read,
   *  null when it could not be read; may throw. A write is always `block + journey's text`, so without this reader the
   *  details step does not run at all (it may neither drop journey's text nor base a write on the mirror). */
  readTaskDescription?(taskId: string, title: string): Promise<{ description: string | null } | null>;
  /** AC 4a: the owner's resolved zone for the Received line. */
  timeZone?: string;
  /** VERIFY-2 #2: the proposal ids of EVERY record whose details are attached (any email, any pass). Their task ids
   *  are done for good: no record ever writes another block into them. Absent = none known (tests / no ledger);
   *  null = the read failed -> the details step writes nothing this pass (fail closed; creation is unaffected). */
  attachedProposalIds?: readonly string[] | null;
  /** Sections 4 (retries) + 5 (back-fill): the email rows whose RECORD says created and whose details are not yet
   *  terminal, selected by record (not by the labelled-row loader, AC-B.19), threads attached. */
  detailsRows?: readonly LabelEmailRow[];
}

export interface LabelAutoTaskResult {
  matched: number;
  created: number;
  onBoard: number;
  decided: number;
  metaGuard: number;
  failed: number;
  gaveUp: number;
  skippedDone: number;
  deferred: number;
  /** AC-A.1: labelled emails waiting for the AI's verdict this pass (nothing written for them). */
  waiting: number;
  /** AC section 4 counts. */
  detailsAttached: number;
  detailsFailed: number;
  detailsSkipped: number;
  /** Kind codes of failures, e.g. "autotask:board_read_failed" (counts only, never text). */
  kinds: Record<string, number>;
}

const DECIDED: ReadonlySet<ProposalState | string> = new Set(["approved", "completed", "dismissed", "delegated"]);

/** Pure (AC-3.27 + red-team RTL-3): a record the auto path never touches again -- done, gave up, OR already at the
 *  attempt cap (a record written without the gaveUp flag, e.g. by an older writer, still stops at the cap). */
export function recordIsTerminal(r: AutoTaskRecord | null | undefined): boolean {
  return !!r && (r.done || r.gaveUp === true || r.attempts >= AUTO_TASK_MAX_ATTEMPTS);
}

/** Pure (verifier V-2): the conversation key the label pass uses. The ledger's thread_id first ("conv:<thread_id>",
 *  which survives label removal and content purge); else the plan's conversation key; else none (once per email only). */
export function rowConversationKey(r: Pick<LabelEmailRow, "threadId" | "thread">): string | null {
  if (r.threadId) return `conv:${r.threadId}`;
  return r.thread?.conversationKey ?? null;
}

/** Pure: the label task title for a row (AC-3.9 / 3.10): the CURRENT open verdict's to-do, else the stripped subject. */
export function rowTaskTitle(r: Pick<LabelEmailRow, "subject" | "thread">): string {
  const v = r.thread?.verdict;
  const todo = v && v.status === "open" ? v.todo ?? null : null;
  return sanitizeTitle(labelTaskTitle(r.subject, todo)).trim() || labelTaskTitle(null);
}

/**
 * The pass. `labels` = the resolved autoTaskLabels setting ([] = off, AC-3.2). Never throws for one email: each email
 * is isolated (AC-3.31); a failure is counted by kind and retried next pass, bounded by AUTO_TASK_MAX_ATTEMPTS.
 */
export async function runLabelAutoTask(owner: string, owners: string[], rows: readonly LabelEmailRow[], labels: readonly string[], deps: LabelAutoTaskDeps): Promise<LabelAutoTaskResult> {
  const res: LabelAutoTaskResult = { matched: 0, created: 0, onBoard: 0, decided: 0, metaGuard: 0, failed: 0, gaveUp: 0, skippedDone: 0, deferred: 0, waiting: 0, detailsAttached: 0, detailsFailed: 0, detailsSkipped: 0, kinds: {} };
  if (!labels.length) return res;
  const kind = (k: string) => (res.kinds[`autotask:${k}`] = (res.kinds[`autotask:${k}`] ?? 0) + 1);
  const todo: { row: LabelEmailRow; label: string }[] = [];
  for (const row of rows) {
    const label = matchedAutoTaskLabel(row.categories, labels);
    if (!label) continue;
    res.matched++;
    if (recordIsTerminal(row.record)) {
      res.skippedDone++;
      continue;
    }
    // AC-A.1 / A.13 / A.14 (section 3a): the classifier can still judge this email -> WAIT. No record, no attempt, no
    // share of the per-pass approvals, and a failed board read charges it nothing (it would not have acted).
    if (deps.aiWait && labelWaitsForAi(row, deps.aiWait)) {
      res.waiting++;
      kind("waiting_for_ai");
      continue;
    }
    todo.push({ row, label });
  }
  // Sections 4 / 5: the details step's own selection (retries and the back-fill), by RECORD. Never a row this pass
  // just acted on (its record was written above, and the creating pass already did its write).
  // VERIFY-1 #2: the details step runs only with BOTH the writer and the journey reader (a write is block + journey's text).
  const detailsOn = !!(deps.updateTaskDescription && deps.readTaskDescription);
  const detailsTodo = detailsOn ? (deps.detailsRows ?? []).filter((r) => detailsCandidate(r, labels)) : [];
  if (!todo.length && !detailsTodo.length) return res;

  // RTL-6 (owner default 2026-11-28, AC-3.21 note): ONCE PER CONVERSATION. Every proposal a sibling email of the same
  // conversation already resolved to is looked up; any decided/approved one stops this email, any title.
  // Verifier V-2: the siblings come from EVERY recorded email row in scope (deps.priorConversations, keyed on the
  // ledger's thread_id), not only the still-labelled rows passed in, so removing the label from the first email (or
  // its content purge) does not reopen the conversation.
  const convProposals = new Map<string, Set<string>>();
  const addConv = (ck: string | null, pid: string | null | undefined) => {
    if (!ck || !pid) return;
    const set = convProposals.get(ck) ?? new Set<string>();
    set.add(pid);
    convProposals.set(ck, set);
  };
  for (const r of rows) addConv(rowConversationKey(r), r.record?.proposalId);
  for (const c of deps.priorConversations ?? []) addConv(c.threadId ? `conv:${c.threadId}` : null, c.proposalId);
  // Verifier V-1: IN-PASS once per conversation. A conversation that got (or already had) a task earlier in THIS pass
  // -> its proposal id. A later email of it is skipped whatever its title, so the rule never depends on whether the
  // reply landed before or after a heartbeat.
  const convTasked = new Map<string, string | null>();
  const pastDeadline = () => deps.deadlineMs !== undefined && !!deps.nowMs && deps.nowMs() >= deps.deadlineMs;

  // AC-3.28: ONE board read per pass; a failed read creates NOTHING this pass (fail closed: no human in the loop).
  // AC-P.2: the SAME read serves creation and the details step (its `description` feeds AC-B.11 / AC-B.12).
  let board: Array<{ id: string; title: string; description?: string | null }> | null = null;
  try {
    board = await deps.openTasks();
  } catch {
    board = null;
  }

  const save = async (row: LabelEmailRow, r: AutoTaskRecord) => {
    await deps.saveRecord(row.sourceItemId, r).catch(() => {
      res.kinds["autotask:record_failed"] = (res.kinds["autotask:record_failed"] ?? 0) + 1;
    });
  };
  const fail = async (row: LabelEmailRow, kind: AutoTaskOutcome, pid: string | null) => {
    const attempts = (row.record?.attempts ?? 0) + 1;
    const gaveUp = attempts >= AUTO_TASK_MAX_ATTEMPTS;
    res.failed++;
    res.kinds[`autotask:${kind}`] = (res.kinds[`autotask:${kind}`] ?? 0) + 1;
    if (gaveUp) {
      res.gaveUp++;
      res.kinds["autotask:gave_up"] = (res.kinds["autotask:gave_up"] ?? 0) + 1;
    }
    await save(row, { proposalId: pid ?? row.record?.proposalId ?? null, attempts, done: false, ...(gaveUp ? { gaveUp: true } : {}), outcome: gaveUp ? "gave_up" : kind });
  };
  const closeConv = (row: LabelEmailRow, outcome: AutoTaskOutcome, pid: string | null) => {
    // V-1: every terminal "it is (or was) a task" outcome closes the conversation for the rest of this pass. The meta
    // guard does not: nothing was added to the board.
    const ck = rowConversationKey(row);
    if (ck && outcome !== "meta_guard" && !convTasked.has(ck)) convTasked.set(ck, pid);
  };
  const finish = async (row: LabelEmailRow, outcome: AutoTaskOutcome, pid: string | null, extra: Partial<AutoTaskRecord> = {}) => {
    closeConv(row, outcome, pid);
    await save(row, { proposalId: pid, attempts: row.record?.attempts ?? 0, done: true, outcome, ...extra });
  };

  // ── Section 4: the details write (fixed text, no model call), shared by the creating pass and the retry step ──
  let detailsWrites = 0;
  const touched = new Set<string>();
  /** Scope addition: ONE block per journey task per pass. Several emails can point at the same task (hand-approved
   *  proposals shared by a conversation); the first in the deterministic order below writes, the rest wait a pass and
   *  then find the block already there (AC-B.11 marker check -> recorded attached, 0 writes). */
  const claimedTasks = new Set<string>();
  /** VERIFY-2 #2: the task ids of every ATTACHED record (deps.attachedProposalIds -> the proposals' task ids), read at
   *  most once per pass and only when a write is about to happen. null = unknown (fail closed: no write). */
  let doneTasksP: Promise<Set<string> | null> | null = null;
  const doneTasks = () =>
    (doneTasksP ??= (async () => {
      if (deps.attachedProposalIds === null) return null;
      const pids = [...new Set((deps.attachedProposalIds ?? []).filter((x) => typeof x === "string" && !!x))];
      if (!pids.length) return new Set<string>();
      try {
        return new Set((await deps.store.getMany(owners, pids)).map((p) => p.taskId ?? null).filter((x): x is string => !!x));
      } catch {
        return null;
      }
    })());
  const detailsRoom = () => detailsWrites < DETAILS_PER_PASS && !pastDeadline();
  const blockFor = (row: LabelEmailRow, label: string) => {
    const v = row.thread?.verdict ?? null;
    return buildEmailDetailsBlock({
      label,
      from: row.from ?? null,
      subject: row.subject,
      receivedAt: row.receivedAt ?? null,
      itemAt: row.at,
      timeZone: deps.timeZone ?? "America/New_York",
      // Q-3: the AI note only for a CURRENT open verdict (a `none` reason argues against the task he labelled).
      aiNote: v && v.status === "open" ? v.reason ?? null : null,
    });
  };
  const detailsTerminal = async (row: LabelEmailRow, base: AutoTaskRecord, state: Extract<DetailsState, "no_task_id" | "not_open" | "unavailable" | "task_has_block">) => {
    res.detailsSkipped++;
    kind(`details_${state}`);
    await save(row, { ...base, details: state });
  };
  /** Record-then-act (AC-B.8): the attempt is persisted BEFORE the journey read and the write; no record -> neither. A
   *  failure never touches the task, the proposal or `done` (AC-B.6); it only spends one of DETAILS_MAX_ATTEMPTS
   *  (AC-B.7). VERIFY-1 #2 (Q-2 always keep): the written description is `block + journey's CURRENT text`; when that
   *  text cannot be read this attempt, NOTHING is written (kind details_read_failed) and a later pass retries.
   *  VERIFY-1 #3: every pass (creating, retry, back-fill) bases the write on journey's CURRENT text, never the mirror's
   *  (the mirror is eventually consistent and may have missed the owner's newer edit). */
  const writeDetails = async (row: LabelEmailRow, base: AutoTaskRecord, taskId: string, title: string, block: string): Promise<void> => {
    // VERIFY-2 #2: a task another record already attached is done for good (even if the owner removed that block).
    // Unknown (the attached list or its task lookup failed) -> nothing written, nothing charged, retried next pass.
    const done = await doneTasks();
    if (!done) {
      kind("details_lookup_failed");
      if (base.details === "pending") await save(row, base);
      return;
    }
    if (done.has(taskId)) {
      await detailsTerminal(row, base, "task_has_block");
      return;
    }
    const n = (base.detailsAttempts ?? 0) + 1;
    const attempting: AutoTaskRecord = { ...base, details: "attempting", detailsAttempts: n };
    try {
      await deps.saveRecord(row.sourceItemId, attempting);
    } catch {
      res.detailsFailed++;
      kind("details_record_failed");
      // The creating pass's record must still say created (retryable details); best effort, as every other save.
      if (base.details === "pending") await save(row, base);
      return;
    }
    detailsWrites++;
    const failed = async (k: "details_failed" | "details_read_failed") => {
      // AC-D.3: only the kind code; journey's error / output is never read or logged here.
      res.detailsFailed++;
      kind(k);
      const gave = n >= DETAILS_MAX_ATTEMPTS;
      if (gave) kind("details_gave_up");
      await save(row, { ...attempting, details: gave ? "gave_up" : "failed", ...(gave ? { detailsGaveUp: true } : {}) });
    };
    let cur: { description: string | null } | null = null;
    try {
      cur = await deps.readTaskDescription!(taskId, title);
    } catch {
      cur = null;
    }
    if (!cur) {
      await failed("details_read_failed");
      return;
    }
    const existing = typeof cur.description === "string" ? cur.description : null;
    // AC-B.11 on journey's own text: the block is already there (a crash after a successful write) -> record, no write.
    // VERIFY-2 #2: ANYWHERE in the text, not only as line 1 (the owner may have written above it).
    if (containsEmailDetails(existing)) {
      res.detailsAttached++;
      kind("details_already_attached");
      await save(row, { ...attempting, details: "attached", detailsAttached: true });
      return;
    }
    let ok = false;
    try {
      ok = (await deps.updateTaskDescription!(taskId, detailsDescription(block, existing))) === true;
    } catch {
      ok = false;
    }
    if (ok) {
      res.detailsAttached++;
      await save(row, { ...attempting, details: "attached", detailsAttached: true });
      return;
    }
    await failed("details_failed");
  };

  let approvals = 0;
  for (const { row, label } of todo) {
    if (approvals >= AUTO_TASK_PER_PASS || pastDeadline()) {
      res.deferred++;
      continue;
    }
    try {
      const ck = rowConversationKey(row);
      if (ck && convTasked.has(ck)) {
        // V-1: a sibling of this conversation got (or already had) its task earlier in this pass, any title.
        res.decided++;
        await finish(row, "decided", convTasked.get(ck) ?? null);
        continue;
      }
      const title = rowTaskTitle(row);
      const normTitle = titleKey(title);
      const ref = { source: "email" as const, sourceItemId: row.sourceItemId };
      // ── Which proposal? (AC-3.11 reuse, AC-3.21 decided across titles) ──
      let pid: string | null = null;
      const v = row.thread?.verdict ?? null;
      if (v?.onBoard === true) {
        res.onBoard++;
        await finish(row, "on_board", null);
        continue;
      }
      const convIds = ck ? [...(convProposals.get(ck) ?? [])] : [];
      if (convIds.length) {
        const convDecided = (await deps.store.getMany(owners, convIds)).find((p) => DECIDED.has(p.state));
        if (convDecided) {
          res.decided++;
          await finish(row, "decided", convDecided.id);
          continue;
        }
      }
      // VERIFY-1 #1: a stored proposal's TITLE is reused only when the CURRENT verdict is open (its own proposal, M-4).
      // A none / not_checked re-judge keeps an OLDER judgement's proposalId (pipeline.ts X-5 keepId) whose title is
      // that older to-do, so for those (and for a stale / absent verdict) the task gets the subject title (AC-A.5,
      // A.6, A.11). A DECIDED proposal still stops creation whatever the verdict (AC-3.21 / O-4 / O-5).
      const openVerdict = v?.status === "open";
      if (v?.proposalId) {
        const [p] = await deps.store.getMany(owners, [v.proposalId]);
        if (p && DECIDED.has(p.state)) {
          res.decided++;
          await finish(row, "decided", p.id);
          continue;
        }
        if (openVerdict && p && p.state === "proposed") pid = p.id;
      }
      if (!pid) {
        // Every proposal that references THIS email (any title, any origin) -- and the needs-you judge's conversation
        // ref -- plus a dismissal of the same to-do elsewhere (F15). Any decided one stops the auto path.
        const refs = [ref, ...(row.thread?.conversationKey ? [{ source: "email" as const, sourceItemId: row.thread.conversationKey }] : [])];
        const prior = (await Promise.all(refs.map((r) => deps.store.priorRelated(owners, r, normTitle)))).flat();
        const decided = prior.find((p) => DECIDED.has(p.state) && (p.sameItem || p.normTitle === normTitle));
        if (decided) {
          res.decided++;
          await finish(row, "decided", decided.id);
          continue;
        }
        // VERIFY-1 #1: reuse an open proposal of this email only when it carries the title this pass would create;
        // an older proposal (an earlier verdict's to-do) is never the title source here.
        const open = prior.find((p) => p.sameItem && p.state === "proposed" && p.normTitle === normTitle);
        if (open) pid = open.id;
      }
      if (!pid) {
        try {
          const up = await deps.store.upsert({
            id: proposalId(owner, ref, normTitle),
            owner,
            title,
            normTitle,
            evidence: `${LABEL_EVIDENCE_PREFIX}${label}`.slice(0, 400),
            assignee: null,
            dueText: null,
            dueDate: null,
            ref: { ...ref, at: row.at, context: String(row.subject ?? "").slice(0, 160) || null },
          });
          pid = up.id;
        } catch {
          await fail(row, "store_failed", null);
          continue;
        }
      }
      if (!board) {
        await fail(row, "board_read_failed", pid);
        continue;
      }
      // F-6: the deadline is checked again right before the create (the lookups above take time). Deferred, not failed:
      // no record is written, no attempt is used, the next pass picks it up.
      if (pastDeadline()) {
        res.deferred++;
        continue;
      }
      // RTL-4 (record-then-act, the classify pass's recordCall pattern): persist THIS attempt BEFORE the create, so the
      // AUTO_TASK_MAX_ATTEMPTS cap holds even when the create then fails. If the record cannot be written, NO create
      // this pass (never swallow the write error into a create); the email stays retryable and nothing is lost.
      const nextAttempts = (row.record?.attempts ?? 0) + 1;
      try {
        await deps.saveRecord(row.sourceItemId, { proposalId: pid, attempts: nextAttempts, done: false, outcome: "attempting" });
      } catch {
        res.failed++;
        res.kinds["autotask:record_failed"] = (res.kinds["autotask:record_failed"] ?? 0) + 1;
        continue;
      }
      approvals++;
      const cached = board;
      const r = await approveProposal(owners, pid, { store: deps.store, openTasks: async () => cached, createTask: deps.createTask, ...(deps.metaGuard ? { metaGuard: deps.metaGuard } : {}) });
      if (r.ok) {
        if (r.alreadyDone) {
          res.decided++;
          await finish(row, "decided", pid);
        } else if (r.alreadyOnBoard) {
          res.onBoard++;
          await finish(row, "on_board", pid);
        } else {
          res.created++;
          // AC-6.3: a second labelled email in the same pass sees the task just created.
          board.push({ id: r.row.taskId ?? `new:${pid}`, title: r.row.title });
          touched.add(row.sourceItemId);
          if (!detailsOn) {
            await finish(row, "created", pid);
            continue;
          }
          const taskId = r.row.taskId;
          const base: AutoTaskRecord = { proposalId: pid, attempts: row.record?.attempts ?? 0, done: true, outcome: "created", label, details: "pending", detailsAttempts: 0 };
          if (!taskId) {
            // AC-B.5 / E-22: journey's dedup skipped the create (or its output did not parse): the id is unknowable, and
            // a title lookup could hit some other task. Terminal, never retried.
            closeConv(row, "created", pid);
            await detailsTerminal(row, base, "no_task_id");
            continue;
          }
          if (!detailsRoom()) {
            // AC-B.17: past the deadline / per-pass cap -> deferred, not charged; the retry step picks it up next pass.
            await finish(row, "created", pid, { label, details: "pending", detailsAttempts: 0 });
            continue;
          }
          closeConv(row, "created", pid);
          // Q-2 ALWAYS KEEP (VERIFY-1 #2): journey's parser text is read from journey and kept under the block; it holds
          // the part of a long to-do journey moved out of the title. Unreadable now -> nothing written, retried later.
          claimedTasks.add(taskId);
          await writeDetails(row, base, taskId, r.row.title, blockFor(row, label));
        }
        continue;
      }
      if (r.error.startsWith("Not added:")) {
        // AC-3.15: the meta-task guard is terminal; the proposal stays proposed and listed for the owner.
        res.metaGuard++;
        await finish(row, "meta_guard", pid);
        continue;
      }
      if (r.row && r.row.state === "proposed" && /already being approved/.test(r.error)) {
        // AC-3.23: another pass holds the lease; the loser records no failure.
        res.deferred++;
        continue;
      }
      await fail(row, "create_failed", pid);
    } catch {
      await fail(row, "store_failed", row.record?.proposalId ?? null);
    }
  }

  // ── Sections 4 + 5: details retries and the back-fill of already-created tasks. Same lock, same deadline, same ONE
  // board read (AC-P.2). A task is written only while its id is in that read (open = not DONE / completed; BLOCKED
  // counts as open): journey would write a DONE task's description, so the gate is Huddle's (M-6, AC-B.9).
  // Deterministic order: the earliest-received email (content.receivedAt, else item_at; unparseable last), then the
  // ledger id. Every row here is a `created` record (VERIFY-2 #1); the first row of a task writes it.
  const receivedMs = (r: LabelEmailRow) => {
    const ms = Date.parse(String(r.receivedAt ?? r.at ?? ""));
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  };
  const retries = detailsTodo
    .filter((r) => !touched.has(r.sourceItemId))
    .sort((a, b) => receivedMs(a) - receivedMs(b) || (a.sourceItemId < b.sourceItemId ? -1 : a.sourceItemId > b.sourceItemId ? 1 : 0));
  if (retries.length && detailsOn) {
    if (!board) {
      // AC-B.9: board read failed -> 0 details writes, nothing charged.
      res.kinds["autotask:details_board_read_failed"] = retries.length;
      return res;
    }
    const pids = [...new Set(retries.map((r) => r.record?.proposalId).filter((x): x is string => !!x))];
    let propOf: Map<string, { taskId: string | null }>;
    try {
      propOf = new Map((pids.length ? await deps.store.getMany(owners, pids) : []).map((p) => [p.id, { taskId: p.taskId ?? null }]));
    } catch {
      kind("details_lookup_failed");
      return res;
    }
    const openById = new Map(board.map((t) => [t.id, t]));
    for (const row of retries) {
      if (!detailsRoom()) {
        kind("details_deferred");
        continue;
      }
      const rec = row.record!;
      try {
        const prop = rec.proposalId ? propOf.get(rec.proposalId) ?? null : null;
        const taskId = prop?.taskId ?? null;
        // AC-C.5: no recorded task id -> terminal (never matched by title: a title match could be a different task).
        if (!taskId) {
          await detailsTerminal(row, rec, "no_task_id");
          continue;
        }
        // AC-B.20: content purged -> never a partial block, never a block from another email.
        if (row.purged) {
          await detailsTerminal(row, rec, "unavailable");
          continue;
        }
        const task = openById.get(taskId);
        // AC-B.9 / AC-C.4: not in the open read (completed, deleted, beyond the read's limit) -> terminal, never later.
        if (!task) {
          await detailsTerminal(row, rec, "not_open");
          continue;
        }
        // AC-B.11: a crash after a successful write -> the block is already there; record it, write nothing.
        // VERIFY-2 #2: a block ANYWHERE in the mirror's text counts (this pre-check can only skip a write).
        if (containsEmailDetails(task.description)) {
          res.detailsAttached++;
          kind("details_already_attached");
          await save(row, { ...rec, details: "attached", detailsAttached: true });
          continue;
        }
        const label = matchedAutoTaskLabel(row.categories, labels) ?? rec.label ?? null;
        if (!label) {
          await detailsTerminal(row, rec, "unavailable");
          continue;
        }
        // Scope addition: once per TASK. Another email already took this task this pass -> skipped (no record write,
        // nothing charged); next pass it finds the block and is recorded attached.
        if (claimedTasks.has(taskId)) {
          kind("details_same_task");
          continue;
        }
        claimedTasks.add(taskId);
        // AC-B.12 + VERIFY-1 #3: the owner's (or journey's) CURRENT text, read from journey, is kept below the block. The
        // mirror's title is only the search key for that read; the mirror's description is never written back.
        await writeDetails(row, { ...rec, label }, taskId, task.title, blockFor(row, label));
      } catch {
        res.detailsFailed++;
        kind("details_failed");
      }
    }
  }
  return res;
}

/** Pure: a stored result_ids.autotask value -> a record, or null when absent / malformed. */
export function readAutoTaskRecord(raw: unknown): AutoTaskRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  const attempts = count(o.attempts);
  // AC-R.2: an OLD record (no details fields) reads as details-not-attached with 0 details attempts; a new record
  // round-trips every details field. Unknown details kinds are dropped (absent), never guessed.
  return {
    proposalId: typeof o.proposalId === "string" && o.proposalId ? o.proposalId : null,
    attempts,
    done: o.done === true,
    ...(o.gaveUp === true ? { gaveUp: true } : {}),
    outcome: typeof o.outcome === "string" ? (o.outcome as AutoTaskOutcome) : "create_failed",
    ...(typeof o.details === "string" && (DETAILS_KINDS as readonly string[]).includes(o.details) ? { details: o.details as DetailsState } : {}),
    ...(o.detailsAttached === true ? { detailsAttached: true } : {}),
    ...(o.detailsAttempts !== undefined ? { detailsAttempts: count(o.detailsAttempts) } : {}),
    ...(o.detailsGaveUp === true ? { detailsGaveUp: true } : {}),
    ...(typeof o.label === "string" && o.label ? { label: o.label.slice(0, 100) } : {}),
  };
}

/** Pure (AC-3.25): how many stored labelled emails a pass would try to task (no done / gave-up record). */
export function wouldAutoTaskCount(rows: readonly Pick<LabelEmailRow, "categories" | "record">[], labels: readonly string[]): number {
  if (!labels.length) return 0;
  return rows.filter((r) => matchedAutoTaskLabel(r.categories, labels) && !recordIsTerminal(r.record)).length;
}
