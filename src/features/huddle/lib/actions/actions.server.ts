// WHAT:          Server side of the Actions view: binds the pure pipeline (pipeline.ts) and selection (actions.ts) to the
//                stored ledger (chat.correspondence_ledger), the proposal store (chat.task_proposals), the bell / reply
//                rows (chat.email_replies) and the per-owner settings row (chat.attention_settings.actions_settings).
//                The heartbeat classify step, the page read, Wrong? / Undo, the settings read/write and the bell settle.
// WHY:           Owner-approved Actions view (2026-11-16). NO new table: every write EXTENDS an existing store.
// SUPERSEDES:    nothing.
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/actions-view.test.ts; docs/qc-evidence/BUILD-actions-view.md.
//
// THIS REPO'S LOGS ARE PUBLIC: one line per classify pass with COUNTS only. No title, quote, subject, sender, chat
// name or id is ever logged; errors are logged by category name only.

import { getSharedPool, SHARED_POOL_MAX } from "../db/shared-pool.server";
import { ACTION_SCHEMA, type ActionVerdict } from "../correspondence/action-classify";
import { assembleLedgerPlan, type AssembledLedgerPlan, type MeetingItems } from "../correspondence/report-from-ledger";
import { ownerFullNames } from "../correspondence/needs-you";
import { FEED_ID_PREFIX, isFeedId, type OneDriveFeedsConfig } from "../external-feeds/onedrive-feed";
import { getFeedsConfig } from "../external-feeds/onedrive-feed.server";
import type { ProposalSourceRef } from "../proposals/proposals";
import {
  bellTargetsFor,
  capNotice,
  classifyEnabled,
  resolveActionsSettings,
  keepStoredAlertSkipSubjects,
  keepStoredAutoTaskLabels,
  keepStoredLabelAiWait,
  payloadLacksAlertSkipList,
  payloadLacksAutoTaskLabels,
  payloadLacksLabelAiWait,
  withItemCorrection,
  withItemUndo,
  selectActionItems,
  actionsWindowStartMs,
  localMidnightMs,
  type ActionsSelection,
  type ActionsSettings,
  type OwnerCorrection,
} from "./actions";
import { buildCandidates, classifyCallsLeft, currentlyJudgedKeys, runClassify, runReportClassify, inMemoryWrites, type ClassifyDeps, type ThreadTx, type ClassifyResult, type MeetingProposalLite, type ProposalLite, type ThreadUnit } from "./pipeline";
import { actOnHeldItem, proposeOpenVerdict, threadUnits, type HeldAction, type HeldActResult, type HeldCandidate } from "./pipeline";
import { verdictIsCurrent } from "./pipeline";
import { DETAILS_LABEL_SPACE_CLASS, DETAILS_MAX_ATTEMPTS, detailsLabelKeys, readAutoTaskRecord, runLabelAutoTask, type AiWaitContext, type AutoTaskRecord, type LabelAutoTaskDeps, type LabelAutoTaskResult, type LabelEmailRow } from "./label-autotask";

/** The feed config when the correspondence ingest is on (the Actions view reads what the ingest stored). */
export function actionsConfig(): (OneDriveFeedsConfig & { owner: string }) | null {
  const cfg = getFeedsConfig();
  if (!cfg || cfg.correspondence.ingest !== true) return null;
  const owner = cfg.ownerLogins[0];
  return owner ? { ...cfg, owner: owner.toLowerCase() } : null;
}

/** F4: the seed of "Names that are you" -- the configured full names (ownerFullNames), used only while the owner has
 *  never saved the field. */
const ownNamesSeed = (cfg: Pick<OneDriveFeedsConfig, "mailbox" | "ownerLogins" | "correspondence">) => ownerFullNames(cfg);

async function settingsFor(cfg: OneDriveFeedsConfig & { owner: string }): Promise<ActionsSettings> {
  return (await settingsRead(cfg)).settings;
}

/** settingsFor, plus whether the stored row could be READ (verify loop 1 C4). Readers may fall back to the defaults;
 *  a WRITER must not, or a single failed read writes the defaults over the owner's saved settings (his alert
 *  exclusion list included). */
async function settingsRead(cfg: OneDriveFeedsConfig & { owner: string }): Promise<{ settings: ActionsSettings; readFailed: boolean }> {
  const { getActionsSettingsRaw } = await import("../email/email-replies.server");
  try {
    return { settings: resolveActionsSettings(await getActionsSettingsRaw(cfg.owner), ownNamesSeed(cfg)), readFailed: false };
  } catch {
    return { settings: resolveActionsSettings(null, ownNamesSeed(cfg)), readFailed: true };
  }
}

const lower = (xs: readonly string[]) => [...new Set(xs.map((x) => String(x ?? "").trim().toLowerCase()).filter(Boolean))];

// ── stored verdicts ──────────────────────────────────────────────────────────────────────────────────

export async function loadVerdicts(owners: readonly string[]): Promise<Map<string, ActionVerdict>> {
  const r = await getSharedPool().query<{ source: string; source_item_id: string; action: ActionVerdict }>(
    `SELECT source, source_item_id, result_ids->'action' AS action FROM chat.correspondence_ledger
      WHERE owner_email = ANY($1::text[]) AND result_ids ? 'action'`,
    [lower(owners)],
  );
  const m = new Map<string, ActionVerdict>();
  for (const x of r.rows) if (x.action && typeof x.action === "object") m.set(`${x.source}\u0000${x.source_item_id}`, x.action);
  return m;
}

async function storeVerdict(owners: readonly string[], at: ThreadUnit["storeAt"], v: ActionVerdict): Promise<void> {
  await getSharedPool().query(
    `UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('action', $3::jsonb)
      WHERE source = $1 AND source_item_id = $2 AND owner_email = ANY($4::text[])`,
    [at.source, at.sourceItemId, JSON.stringify(v), lower(owners)],
  );
}

/** Attempts older than this are pruned from a row's list when a new one is added (only today's count). */
const ACTION_CALLS_KEEP_MS = 48 * 3600_000;

/**
 * Loop-2 D2: record ONE model call attempt on the thread's latest ledger row (`result_ids.action_calls`, a list of
 * ISO instants), BEFORE the call. Atomic append in one UPDATE, so concurrent passes never lose a count. Throws when
 * the row is not there (then the caller makes no call). Exported for the real-PostgreSQL test.
 */
export async function recordActionCall(owners: readonly string[], at: ThreadUnit["storeAt"], nowIso: string): Promise<void> {
  const keepFrom = new Date(Date.parse(nowIso) - ACTION_CALLS_KEEP_MS).toISOString();
  const r = await getSharedPool().query(
    `UPDATE chat.correspondence_ledger
        SET result_ids = jsonb_set(result_ids, '{action_calls}',
              COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements_text(
                          CASE WHEN jsonb_typeof(result_ids->'action_calls') = 'array' THEN result_ids->'action_calls' ELSE '[]'::jsonb END) x
                         WHERE x >= $5), '[]'::jsonb) || to_jsonb($3::text))
      WHERE source = $1 AND source_item_id = $2 AND owner_email = ANY($4::text[])`,
    [at.source, at.sourceItemId, nowIso, lower(owners), keepFrom],
  );
  if ((r.rowCount ?? 0) !== 1) throw new Error("action_call_not_recorded");
}

/**
 * Model calls spent today (AC-H-3): every recorded ATTEMPT since the owner's local midnight (D2), and never fewer
 * than the verdicts stored today (verdicts stored before attempts were recorded, i.e. the deploy day). Exported for
 * the real-PostgreSQL test.
 */
export async function actionCallsToday(owners: readonly string[], dayStartIso: string): Promise<number> {
  const r = await getSharedPool().query<{ calls: number; verdicts: number }>(
    `SELECT
       (SELECT count(*)::int FROM chat.correspondence_ledger l
          CROSS JOIN LATERAL jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(l.result_ids->'action_calls') = 'array' THEN l.result_ids->'action_calls' ELSE '[]'::jsonb END) a(at)
         WHERE l.owner_email = ANY($1::text[]) AND l.result_ids ? 'action_calls' AND a.at >= $2) AS calls,
       (SELECT count(*)::int FROM chat.correspondence_ledger
         WHERE owner_email = ANY($1::text[]) AND result_ids ? 'action' AND (result_ids->'action'->>'at') >= $2) AS verdicts`,
    [lower(owners), dayStartIso],
  );
  return Math.max(Number(r.rows[0]?.calls ?? 0) || 0, Number(r.rows[0]?.verdicts ?? 0) || 0);
}

/** THE "used today" both the heartbeat cap and the page's cap notice read (owner 2026-11-17): the same owners and
 *  the same day boundary (the owner's local midnight), so the notice and the cap can never disagree. */
export function usedTodayFor(ownerLogins: readonly string[], nowMs: number, timeZone: string): Promise<number> {
  return actionCallsToday(lower(ownerLogins), new Date(localMidnightMs(nowMs, timeZone)).toISOString());
}

// ── the model ────────────────────────────────────────────────────────────────────────────────────────

const MODEL_TIMEOUT_MS = 15_000;
/** No model call starts after this much of the pass (worst case ~20s + one 15s call, under the ~45s ceiling). */
const CLASSIFY_BUDGET_MS = 20_000;
async function model(system: string, input: string, schemaName: string): Promise<unknown> {
  const { callOpenAIRouter } = await import("../openai-responses.server");
  const { EXTRACT_MODEL } = await import("../proposals/proposals.server");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      callOpenAIRouter<unknown>({ model: EXTRACT_MODEL, system, prompt: input, schema: ACTION_SCHEMA as unknown as Record<string, unknown>, schemaName }),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => { const e = new Error("classify_timeout"); void import("../ai-quota/hooks").then((q) => q.reportAiFailure(e)).catch(() => {}); rej(e); }, MODEL_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── HEARTBEAT: the classify step ─────────────────────────────────────────────────────────────────────

/** One pass per interval (the per-pass call limit, CLASSIFY_PER_PASS, lives with the pure cap rule in pipeline.ts). */
export { CLASSIFY_PER_PASS } from "./pipeline";
export const CLASSIFY_EVERY_MS = 10 * 60_000;
let lastClassifyMs = 0;
let classifying: Promise<ClassifyResult | null> | null = null;

/** Pure: is a classify pass due (AC-H-2)? */
export const classifyDue = (lastMs: number, nowMs: number) => nowMs - lastMs >= CLASSIFY_EVERY_MS;

/** One heartbeat classify pass. Never throws. Zero work unless the ingest is on, the owner's setting resolves ON and
 *  the interval has passed. */
export function runActionsClassify(): Promise<ClassifyResult | null> {
  if (classifying) return classifying;
  const now = Date.now();
  if (!classifyDue(lastClassifyMs, now) || !process.env.AZURE_PG_URL) return Promise.resolve(null);
  lastClassifyMs = now;
  classifying = (async () => {
    try {
      const cfg = actionsConfig();
      if (!cfg) return null;
      const s = await settingsFor(cfg);
      const owners = lower(cfg.ownerLogins);
      const { loadLedgerReportData } = await import("../correspondence/report-from-ledger.server");
      const data = await loadLedgerReportData(cfg.ownerLogins);
      // F4 / X-6: the resolved "Names that are you" decide Teams owner identity in every pass.
      const assembled = assembleLedgerPlan(data, cfg, actionsWindowStartMs(now, s), s.ownNames);
      const verdicts = await loadVerdicts(owners);
      // AC-actions-label-task-details AC-P.3: "used today" is read ONCE per heartbeat (only when the AI is on), before
      // the label pass, which needs it to know whether the classifier can still judge a labelled email (3a). The
      // classify pass below caps on the SAME number. A failed read: the label pass does not wait (today's behaviour)
      // and the classify pass fails exactly as before.
      const aiOn = classifyEnabled(s, true);
      let usedRead: { used: number } | { error: unknown } | null = null;
      if (aiOn) usedRead = await usedTodayFor(cfg.ownerLogins, now, s.timeZone).then((used) => ({ used }), (error: unknown) => ({ error }));
      // AC-actions-label-autotask: the Outlook-label auto-task runs in the SAME heartbeat pass, BEFORE the classify
      // pass. It makes no model call (AC-3.8); the AI switch and cap decide only whether it WAITS (AC-A.7).
      // Isolated: a throw never stops the classify pass (AC-3.31).
      await runLabelAutoTaskPass(cfg, s, assembled, verdicts, owners, Date.now(), {}, { usedToday: usedRead && "used" in usedRead ? usedRead.used : null }).catch((e) => console.error("[actions] autotask failed", e instanceof Error ? e.name : "error"));
      if (!aiOn) return null;
      // Loop-2 D-1: only verdicts judged at the current classifier-input version are skipped; older ones re-judge.
      const judged = currentlyJudgedKeys(verdicts);
      if (!usedRead || "error" in usedRead) throw usedRead && "error" in usedRead ? usedRead.error : new Error("used_today_unread");
      const used = usedRead.used;
      const left = classifyCallsLeft(used, s.dailyCap);
      const res = await runClassify(assembled, s, judged, left, { ...(await classifyDepsFor(cfg.owner, owners)), nowMs: () => Date.now(), deadlineMs: now + CLASSIFY_BUDGET_MS });
      if (res.calls || res.meetingRows || res.failures)
        console.log(
          `[actions] classify calls=${res.calls} open=${res.open} none=${res.none} not_checked=${res.notChecked} failures=${res.failures} over_cap=${res.overCap} already=${res.alreadyJudged} meeting_rows=${res.meetingRows} uninvolved_skipped=${res.uninvolvedSkipped} used_today=${used + res.calls}/${s.dailyCap}`,
        );
      return res;
    } catch (e) {
      console.error("[actions] classify failed", e instanceof Error ? e.name : "error");
      return null;
    } finally {
      classifying = null;
    }
  })();
  return classifying;
}

/**
 * THE real classify deps (2026-11-17: factored out of runActionsClassify, unchanged, so the action-scan report runs
 * the SAME pass with the SAME writes): attempt record, model, proposal backing through the EXISTING proposeFromSource,
 * verdict store on the ledger, meeting triage rows. The caller adds its own deadline / concurrency.
 */
export async function classifyDepsFor(owner: string, owners: readonly string[]): Promise<ClassifyDeps> {
  const { proposeFromSource } = await import("../proposals/engine");
  const { deps } = await import("../proposals/proposals.server");
  const pd = await deps(owner);
  return {
    recordCall: (at) => recordActionCall(owners, at, new Date().toISOString()),
    model,
    nowIso: () => new Date().toISOString(),
    storeVerdict: (at, v) => storeVerdict(owners, at, v),
    propose: async (u, v, text) => {
      const src = { source: u.source, sourceItemId: u.refItemId, at: u.at, context: (u.email?.latestOther?.subject ?? u.teams?.chatName ?? "").slice(0, 160) || null, text };
      // The admitted to-do through the EXISTING validators; when its wording is not grounded in the quote (a
      // "reply to ..." title), the quote itself is the title (always grounded). Nothing else is invented.
      // AC-actions-no-orphans: proposeOpenVerdict decides the outcome (reworded -> the prior id, dismissed -> hidden with
      // its marker, all rejected -> the rejection kinds, so the pass stores the item HELD instead of homeless).
      return proposeOpenVerdict(v, (title) => proposeFromSource(owner, src, { ...pd, extract: async () => ({ tasks: [{ task: title.slice(0, 200), evidence: v.quote, assignee: null, due_text: v.due }] }) }));
    },
    addMeetingRows: (m, items) => addMeetingRows(owner, m, items),
    lockThread: (u, fn) => withThreadLock(owners, u, fn),
    labelProposalFor: (u) => (u.email ? labelProposalForThread(owners, u.email.messages.map((m) => stripFeedId(m.id))) : Promise.resolve(null)),
  };
}

// ── OUTLOOK-LABEL AUTO-TASK (AC-actions-label-autotask sections 3, 4, 6) ────────────────────────────────────────

const stripFeedId = (id: string) => (id.startsWith(FEED_ID_PREFIX) ? id.slice(FEED_ID_PREFIX.length) : id);

/** AC-3.12: the proposal a label auto-tasked for any of these email ledger ids (result_ids.autotask), or null. */
export async function labelProposalForThread(owners: readonly string[], ledgerIds: readonly string[]): Promise<string | null> {
  if (!ledgerIds.length) return null;
  const r = await getSharedPool().query<{ pid: string | null }>(
    `SELECT result_ids->'autotask'->>'proposalId' AS pid FROM chat.correspondence_ledger
      WHERE owner_email = ANY($1::text[]) AND source = 'email' AND source_item_id = ANY($2::text[])
        AND result_ids ? 'autotask' AND (result_ids->'autotask'->>'proposalId') IS NOT NULL
      ORDER BY item_at NULLS LAST LIMIT 1`,
    [owners, ledgerIds],
  );
  return r.rows[0]?.pid ?? null;
}

/** AC-3.32: every email ledger id -> the proposal its label auto-tasked. */
export async function loadAutoTasked(owners: readonly string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  try {
    const r = await getSharedPool().query<{ id: string; pid: string }>(
      `SELECT source_item_id AS id, result_ids->'autotask'->>'proposalId' AS pid FROM chat.correspondence_ledger
        WHERE owner_email = ANY($1::text[]) AND source = 'email' AND result_ids ? 'autotask'
          AND (result_ids->'autotask'->>'proposalId') IS NOT NULL LIMIT 5000`,
      [owners],
    );
    for (const x of r.rows) if (x.pid) m.set(x.id, x.pid);
  } catch {
    /* unreadable: nothing is shown as auto-added (the rows show as they do today) */
  }
  return m;
}

/** The stored email rows a label pass may act on: source 'email' only (Sent / Teams never, AC-1.9 / AC-6.1), content
 *  not purged (AC-3.24), and a non-empty stored categories list. `status` is not read (AC-4.3). */
export async function loadLabelRows(owners: readonly string[]): Promise<Array<Omit<LabelEmailRow, "thread">>> {
  const r = await getSharedPool().query<LedgerLabelRow>(
    `SELECT source_item_id AS id, item_at, content->>'subject' AS subject, content->'categories' AS categories, result_ids->'autotask' AS autotask,
            thread_id, content->'from' AS from_, content->>'receivedAt' AS received_at, false AS purged
       FROM chat.correspondence_ledger
      WHERE owner_email = ANY($1::text[]) AND source = 'email' AND content IS NOT NULL AND content_purged_at IS NULL
        AND jsonb_typeof(content->'categories') = 'array' AND jsonb_array_length(content->'categories') > 0
      LIMIT 2000`,
    [owners],
  );
  return r.rows.map(labelRowOf);
}

interface LedgerLabelRow {
  id: string;
  item_at: Date | null;
  subject: string | null;
  categories: unknown;
  autotask: unknown;
  thread_id: string | null;
  from_: unknown;
  received_at: string | null;
  purged: boolean;
}

/** Pure: one ledger read row -> a label row (the stored sender is read only to build the details block, AC 4a). */
function labelRowOf(x: LedgerLabelRow): Omit<LabelEmailRow, "thread"> {
  const f = x.from_ && typeof x.from_ === "object" && !Array.isArray(x.from_) ? (x.from_ as Record<string, unknown>) : null;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    sourceItemId: x.id,
    at: x.item_at ? x.item_at.toISOString() : null,
    subject: x.subject,
    categories: x.categories,
    record: readAutoTaskRecord(x.autotask),
    threadId: x.thread_id ?? null,
    from: f ? { name: str(f.name), address: str(f.address) } : null,
    receivedAt: x.received_at ?? null,
    purged: x.purged === true,
  };
}

/** AC-actions-label-task-details sections 4 + 5: the email rows whose RECORD says created and whose details step is
 *  not terminal -- selected by record, NOT by the non-empty-categories filter (AC-B.19, M-9), purged rows included so
 *  they can be closed as unavailable (AC-B.20). The pure detailsCandidate() applies the owner's label scope.
 *  VERIFY-2 #1: ONLY records whose own outcome is `created` (the loop-1 `decided` scope addition is withdrawn: a linked
 *  pre-existing task cannot be told apart from a created one, Q-5). `decided` / `on_board` are never selected.
 *  VERIFY-2 #3 (no starvation of the oldest-200 window): the SQL selects ONLY rows detailsCandidate() can act on --
 *  done, not terminal (attached / gave up / at the attempt cap / a terminal kind), and EITHER the step already started
 *  (details pending / attempting / failed: AC-B.19 keeps going after a label removal) OR a stored category matches a
 *  configured label. The label test is a deliberate SUPERSET of matchedAutoTaskLabel (case-folded, every JS `\s`
 *  character removed on both sides, see detailsLabelKeys); the pure detailsCandidate() stays the authority. A record
 *  whose label was removed before its step started, or whose content was purged before it, is no longer returned. */
export async function loadDetailsRows(owners: readonly string[], labels: readonly string[] = []): Promise<Array<Omit<LabelEmailRow, "thread">>> {
  const r = await getSharedPool().query<LedgerLabelRow>(
    `SELECT source_item_id AS id, item_at, content->>'subject' AS subject, content->'categories' AS categories, result_ids->'autotask' AS autotask,
            thread_id, content->'from' AS from_, content->>'receivedAt' AS received_at,
            (content IS NULL OR content_purged_at IS NOT NULL) AS purged
       FROM chat.correspondence_ledger
      WHERE owner_email = ANY($1::text[]) AND source = 'email' AND result_ids ? 'autotask'
        AND result_ids->'autotask'->>'outcome' = 'created'
        AND result_ids->'autotask'->>'done' = 'true'
        AND COALESCE(result_ids->'autotask'->>'detailsAttached', 'false') <> 'true'
        AND COALESCE(result_ids->'autotask'->>'detailsGaveUp', 'false') <> 'true'
        AND (jsonb_typeof(result_ids->'autotask'->'detailsAttempts') IS DISTINCT FROM 'number'
             OR (result_ids->'autotask'->>'detailsAttempts')::numeric < ${DETAILS_MAX_ATTEMPTS})
        AND COALESCE(result_ids->'autotask'->>'details', '') NOT IN ('attached', 'no_task_id', 'not_open', 'unavailable', 'gave_up', 'task_has_block')
        AND (result_ids->'autotask'->>'details' IN ('pending', 'attempting', 'failed')
             OR (jsonb_typeof(content->'categories') = 'array' AND EXISTS (
                   SELECT 1 FROM jsonb_array_elements(content->'categories') c
                    WHERE jsonb_typeof(c) = 'string'
                      AND lower(regexp_replace(c #>> '{}', '${DETAILS_LABEL_SPACE_CLASS}+', '', 'g')) = ANY($2::text[]))))
      ORDER BY item_at NULLS LAST
      LIMIT 200`,
    [owners, detailsLabelKeys(labels)],
  );
  return r.rows.map(labelRowOf);
}

/** VERIFY-2 #2: the proposal ids of EVERY email record whose details block is attached (any email, any pass). The pass
 *  maps them to journey task ids and never writes another block into those tasks (one block per task, for good). */
export async function loadAttachedDetailsProposals(owners: readonly string[]): Promise<string[]> {
  const r = await getSharedPool().query<{ pid: string }>(
    `SELECT DISTINCT result_ids->'autotask'->>'proposalId' AS pid FROM chat.correspondence_ledger
      WHERE owner_email = ANY($1::text[]) AND source = 'email' AND result_ids ? 'autotask'
        AND result_ids->'autotask'->>'detailsAttached' = 'true' AND (result_ids->'autotask'->>'proposalId') IS NOT NULL`,
    [owners],
  );
  return r.rows.map((x) => x.pid).filter((x): x is string => !!x);
}

/** Verifier V-2: EVERY email ledger row in the owner's scope that carries a result_ids.autotask record with a proposal,
 *  whether or not it is still labelled and whether or not its content was purged, keyed on the ledger's own thread_id
 *  (set at ingest from the Outlook conversationId; a purge never clears it). The once-per-conversation map. */
export async function loadAutoTaskConversations(owners: readonly string[]): Promise<Array<{ threadId: string; proposalId: string }>> {
  const r = await getSharedPool().query<{ thread_id: string; pid: string }>(
    `SELECT thread_id, result_ids->'autotask'->>'proposalId' AS pid FROM chat.correspondence_ledger
      WHERE owner_email = ANY($1::text[]) AND source = 'email' AND thread_id IS NOT NULL AND result_ids ? 'autotask'
        AND (result_ids->'autotask'->>'proposalId') IS NOT NULL`,
    [owners],
  );
  return r.rows.filter((x) => x.thread_id && x.pid).map((x) => ({ threadId: x.thread_id, proposalId: x.pid }));
}

/** Verifier F-6: the label pass's share of the heartbeat, counted from the label pass's own start (not the heartbeat's,
 *  so a slow plan load can never starve it). The classify pass's absolute deadline (heartbeat start + CLASSIFY_BUDGET_MS)
 *  is unchanged, so the label pass's time comes out of the classify share, never on top of it. */
export const LABEL_AUTOTASK_BUDGET_MS = 8_000;

/** Persist one email's auto-task record (result_ids.autotask; markProcessed keeps it). */
export async function saveAutoTaskRecord(owners: readonly string[], sourceItemId: string, rec: AutoTaskRecord): Promise<void> {
  await getSharedPool().query(
    `UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('autotask', $3::jsonb)
      WHERE owner_email = ANY($1::text[]) AND source = 'email' AND source_item_id = $2`,
    [owners, sourceItemId, JSON.stringify(rec)],
  );
}

/** Pure: attach each label row to its thread in the Actions plan (conversation key + CURRENT verdict). */
export function attachThreads(rows: ReadonlyArray<Omit<LabelEmailRow, "thread">>, assembled: AssembledLedgerPlan, s: ActionsSettings, verdicts: ReadonlyMap<string, ActionVerdict>): LabelEmailRow[] {
  const byId = new Map<string, NonNullable<LabelEmailRow["thread"]>>();
  for (const u of threadUnits(assembled, { ...s, sources: { ...s.sources, email: true } }).units) {
    if (!u.email) continue;
    const v = verdicts.get(`${u.storeAt.source}\u0000${u.storeAt.sourceItemId}`);
    const cur = v && verdictIsCurrent(v, u.itemKey, u.source) ? v : null;
    for (const m of u.email.messages) byId.set(stripFeedId(m.id), { conversationKey: u.email.key ?? null, verdict: cur });
  }
  // AC-actions-label-task-details 3a / M-2: "will the classifier judge it?" is decided on the classifier's OWN unit set
  // (threadUnits with the owner's REAL settings, exactly what runClassify iterates) -- never on the email-forced set
  // above, or an email the classifier will never see (email source off, owner-only thread, outside the window) would
  // wait for a judgement that cannot come.
  const inPlan = classifierEmailIds(assembled, s);
  return rows.map((r) => ({ ...r, inPlan: inPlan.has(r.sourceItemId), ...(byId.has(r.sourceItemId) ? { thread: byId.get(r.sourceItemId)! } : {}) }));
}

/** Pure (AC 3a `inPlan`): the email ledger ids of every message of every unit runClassify iterates. */
export function classifierEmailIds(assembled: AssembledLedgerPlan, s: ActionsSettings): Set<string> {
  const out = new Set<string>();
  for (const u of threadUnits(assembled, s).units) if (u.email) for (const m of u.email.messages) out.add(stripFeedId(m.id));
  return out;
}

/** Verifier loop-2 F-3: the advisory-lock key that makes the WHOLE label pass single-flight across server instances. */
export const LABEL_AUTOTASK_LOCK_KEY = "actions-label-autotask";

/** The minimum of a pooled connection the label-pass lock needs (the shared pool satisfies it; a test can inject). */
export interface LabelLockPool {
  connect(): Promise<{ query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>; release(err?: boolean | Error): void }>;
}

/**
 * Verifier loop-2 F-3: run `fn` only while THIS process holds the cross-instance label-pass lock.
 * `pg_try_advisory_lock` (session level, non-blocking) on ONE dedicated pooled connection, the same pool and key hash
 * as withThreadLock. Held elsewhere -> null, nothing runs this tick (the holder is doing the work). The lock query
 * failing -> throws before `fn` runs, so nothing is ever created without the lock. Released in `finally` on the SAME
 * connection; if the unlock itself fails, that connection is destroyed (release(true)) so a held lock never goes back
 * into the pool. Session level, not xact: the pass's writes run on OTHER pooled connections (store, saveRecord).
 */
export async function withLabelAutoTaskLock<T>(fn: () => Promise<T>, pool: LabelLockPool = getSharedPool()): Promise<T | null> {
  const c = await pool.connect();
  let destroy = false;
  try {
    const r = await c.query(`SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS got`, [LABEL_AUTOTASK_LOCK_KEY]);
    if (r.rows[0]?.got !== true) return null;
    try {
      return await fn();
    } finally {
      await c.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [LABEL_AUTOTASK_LOCK_KEY]).catch(() => {
        destroy = true;
      });
    }
  } finally {
    c.release(destroy);
  }
}

/** Test seam only: replaces the journey-facing parts of the pass's deps (the real store / SQL / lock stay). */
export interface LabelAutoTaskPassOverrides {
  deps?: Partial<Pick<LabelAutoTaskDeps, "openTasks" | "createTask" | "metaGuard" | "updateTaskDescription" | "readTaskDescription">>;
  lockPool?: LabelLockPool;
  /** VERIFY-1 #6: replaces the details-row query (to prove a failing one never stops creation). */
  loadDetailsRows?: typeof loadDetailsRows;
  /** VERIFY-2 #2: replaces the attached-proposals query. */
  loadAttachedDetailsProposals?: typeof loadAttachedDetailsProposals;
}

/** AC-actions-label-task-details 3a: the heartbeat's inputs to the AI wait. `usedToday` is the SAME number the classify
 *  pass caps on (read once per heartbeat, AC-P.3); null = it could not be read (then the pass never waits: the
 *  behaviour before this change). */
export interface LabelAutoTaskPassContext {
  usedToday?: number | null;
}

/** Pure (AC 3a): the AI-wait context from the resolved settings + today's used model calls. */
export function aiWaitFor(s: ActionsSettings, usedToday: number | null | undefined, nowMs: number): AiWaitContext {
  const aiOn = classifyEnabled(s, true);
  const capLeft = typeof usedToday === "number" && Number.isFinite(usedToday) && s.dailyCap - usedToday > 0;
  return { aiOn, capLeft, graceMinutes: s.labelAiWaitMinutes, nowMs };
}

/** The heartbeat's label auto-task step. Counts-only log (AC-1.10 / AC-3.30 / AC-D.1). */
export async function runLabelAutoTaskPass(cfg: OneDriveFeedsConfig & { owner: string }, s: ActionsSettings, assembled: AssembledLedgerPlan, verdicts: ReadonlyMap<string, ActionVerdict>, owners: string[], startMs: number = Date.now(), overrides: LabelAutoTaskPassOverrides = {}, ctx: LabelAutoTaskPassContext = {}): Promise<LabelAutoTaskResult | null> {
  if (!s.autoTaskLabels.length) return null;
  // F-3: the row load, the conversation map and every create sit INSIDE the cross-instance lock, so a second instance's
  // next pass reads the first one's records. Lock held elsewhere -> null; lock query fails -> throws, nothing created.
  // AC-B.17: the details step (retries + back-fill) runs inside the SAME lock and deadline.
  const res = await withLabelAutoTaskLock(async () => {
    const rows = attachThreads(await loadLabelRows(owners), assembled, s, verdicts);
    // VERIFY-1 #6: the details rows are a separate, best-effort read. A failing details query never stops creation:
    // this pass then runs no retries / back-fill (counted as autotask:details_load_failed) and the next pass tries again.
    let detailsRows: LabelEmailRow[] = [];
    let detailsLoadFailed = false;
    try {
      detailsRows = attachThreads(await (overrides.loadDetailsRows ?? loadDetailsRows)(owners, s.autoTaskLabels), assembled, s, verdicts);
    } catch {
      detailsLoadFailed = true;
    }
    // VERIFY-2 #2: the attached tasks (one block per task, for good). Unreadable -> null: the details step writes
    // nothing this pass (fail closed), creation is unaffected.
    let attachedProposalIds: string[] | null = null;
    try {
      attachedProposalIds = await (overrides.loadAttachedDetailsProposals ?? loadAttachedDetailsProposals)(owners);
    } catch {
      detailsLoadFailed = true;
    }
    if (!rows.length && !detailsRows.length && !detailsLoadFailed) return null;
    // V-2: an unreadable conversation map throws here, so the pass creates nothing (fail closed, like the board read).
    const priorConversations = await loadAutoTaskConversations(owners);
    const { pgProposalStore } = await import("../proposals/proposals-store.server");
    const { approveDepsFor, taskDescriptionWriterFor, taskDescriptionReaderFor } = await import("../proposals/proposals.server");
    const out = await runLabelAutoTask(cfg.owner, owners, rows, s.autoTaskLabels, {
      store: pgProposalStore,
      ...approveDepsFor({ entra_email: cfg.owner }),
      updateTaskDescription: taskDescriptionWriterFor({ entra_email: cfg.owner }),
      readTaskDescription: taskDescriptionReaderFor({ entra_email: cfg.owner }),
      ...overrides.deps,
      saveRecord: (id, rec) => saveAutoTaskRecord(owners, id, rec),
      priorConversations,
      nowMs: () => Date.now(),
      deadlineMs: startMs + LABEL_AUTOTASK_BUDGET_MS,
      aiWait: aiWaitFor(s, ctx.usedToday ?? null, Date.now()),
      timeZone: s.timeZone,
      detailsRows,
      attachedProposalIds,
    });
    if (detailsLoadFailed) out.kinds["autotask:details_load_failed"] = 1;
    return out;
  }, overrides.lockPool);
  if (!res) return null;
  if (res.matched || res.detailsAttached || res.detailsFailed || res.detailsSkipped || res.kinds["autotask:details_load_failed"])
    console.log(
      `[actions] autotask matched=${res.matched} created=${res.created} on_board=${res.onBoard} decided=${res.decided} meta_guard=${res.metaGuard} failed=${res.failed} gave_up=${res.gaveUp} done=${res.skippedDone} deferred=${res.deferred} waiting=${res.waiting} details_attached=${res.detailsAttached} details_failed=${res.detailsFailed} details_skipped=${res.detailsSkipped}${Object.keys(res.kinds).length ? ` kinds=${Object.entries(res.kinds).map(([k, n]) => `${k}=${n}`).join(",")}` : ""}`,
    );
  return res;
}

// ── AC8 (verifier VERIFY-report-saves-verdicts-1): one proposal per thread when two passes judge it at once ─────
// The heartbeat and the report can both start on a thread that has no verdict yet. Each makes its own model call; if
// the two to-dos are worded differently, proposeFromSource's "reworded" check (a read outside any transaction) cannot
// see the other, and two proposals were created. Now the propose + store step of a thread runs inside a transaction
// holding pg_advisory_xact_lock on the thread's item key, and the stored-verdict check happens INSIDE it: the second
// pass waits, sees the first one's verdict, and writes nothing.

/** At most this many lock-holding transactions at once in this process. Each holds one pooled connection while its
 *  proposal write needs another, so holders must stay below SHARED_POOL_MAX or the pool could deadlock on itself. */
export const THREAD_LOCK_HOLDERS_MAX = Math.max(1, SHARED_POOL_MAX - 3);
let lockHolders = 0;
const lockWaiters: (() => void)[] = [];
async function acquireHolder(): Promise<void> {
  if (lockHolders < THREAD_LOCK_HOLDERS_MAX) {
    lockHolders++;
    return;
  }
  await new Promise<void>((resolve) => lockWaiters.push(resolve)); // the slot is handed over by releaseHolder
}
function releaseHolder(): void {
  const next = lockWaiters.shift();
  if (next) next();
  else lockHolders--;
}

/** Exported for the real-PostgreSQL test (scripts/actions-view-server.test.ts AC8-S*). */
export async function withThreadLock<T>(owners: readonly string[], u: ThreadUnit, fn: (tx: ThreadTx) => Promise<T>): Promise<T> {
  await acquireHolder();
  try {
    const c = await getSharedPool().connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`actions-thread:${u.itemKey}`]);
      const out = await fn({
        current: async () => {
          const r = await c.query<{ action: ActionVerdict | null }>(
            `SELECT result_ids->'action' AS action FROM chat.correspondence_ledger
              WHERE source = $1 AND source_item_id = $2 AND owner_email = ANY($3::text[])`,
            [u.storeAt.source, u.storeAt.sourceItemId, lower(owners)],
          );
          const v = r.rows[0]?.action;
          return v && typeof v === "object" ? v : null;
        },
        store: async (v) => {
          await c.query(
            `UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('action', $3::jsonb)
              WHERE source = $1 AND source_item_id = $2 AND owner_email = ANY($4::text[])`,
            [u.storeAt.source, u.storeAt.sourceItemId, JSON.stringify(v), lower(owners)],
          );
        },
      });
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => null);
      throw e;
    } finally {
      c.release();
    }
  } finally {
    releaseHolder();
  }
}

/**
 * The action-scan REPORT's pass (scripts/action-scan-steps.ts, step=action, source=ledger): the app's own plan over
 * the report's window, the app's own classify pass (runReportClassify -> runClassify), verdicts read back from the
 * store. `save` false = no verdict / proposal / meeting row written (inMemoryWrites; the attempt is still recorded).
 * Report calls are recorded and counted exactly like in-app
 * calls, and the report is bounded by what the owner's daily cap has left. No wall-clock deadline: the report runs
 * in a GitHub job, not under the ~45s server ceiling. COUNTS ONLY are logged by the caller.
 */
export async function runReportPassFor(cfg: OneDriveFeedsConfig, a: { sinceMs: number; maxCalls: number; save: boolean; concurrency?: number }) {
  const owner = String(cfg.ownerLogins[0] ?? "").toLowerCase();
  if (!owner) throw new Error("no_owner_login");
  const owners = lower(cfg.ownerLogins);
  const s = await settingsFor({ ...cfg, owner });
  const { loadLedgerReportData } = await import("../correspondence/report-from-ledger.server");
  const data = await loadLedgerReportData(cfg.ownerLogins);
  const assembled = assembleLedgerPlan(data, cfg, a.sinceMs, s.ownNames);
  const now = Date.now();
  const usedBefore = await usedTodayFor(cfg.ownerLogins, now, s.timeZone);
  const real = await classifyDepsFor(owner, owners);
  const io = a.save ? { deps: real, loadVerdicts: () => loadVerdicts(owners) } : inMemoryWrites(real, () => loadVerdicts(owners));
  const classifyOn = classifyEnabled(s, true);
  const pass = await runReportClassify({ assembled, settings: s, sortingOn: classifyOn, usedToday: usedBefore, maxCalls: a.maxCalls, concurrency: a.concurrency, loadVerdicts: io.loadVerdicts, deps: io.deps });
  return { ...pass, assembled, settings: s, unavailable: data.unavailable, usedBefore, classifyOn };
}

/** Meeting items -> the EXISTING untriaged triage rows (refs make a repeat a no-op). Only items not seen before. */
async function addMeetingRows(owner: string, m: MeetingItems, items: string[]): Promise<number> {
  const { triageRowsFor } = await import("../proposals/meeting-triage");
  const { pgProposalStore } = await import("../proposals/proposals-store.server");
  const rows = triageRowsFor(owner, { meetingId: m.meetingId, title: m.title, meetingAt: m.meetingAt }, items);
  let seen = new Set<string>();
  try {
    const r = await getSharedPool().query<{ norm_title: string }>(
      `SELECT norm_title FROM chat.task_proposal_refs WHERE owner_email = $1 AND source = 'transcript' AND source_item_id = $2`,
      [owner, m.meetingId],
    );
    seen = new Set(r.rows.map((x) => x.norm_title));
  } catch {
    /* table not created yet: addTriageRows bootstraps it */
  }
  const fresh = rows.filter((r) => !seen.has(r.normTitle));
  if (!fresh.length) return 0;
  return (await pgProposalStore.addTriageRows(fresh)).created.length;
}

// ── PAGE READ ────────────────────────────────────────────────────────────────────────────────────────

export type ActionsPage =
  | { status: "signed_out" | "off" | "error"; error?: string }
  | ({
      status: "ok";
      sinceIso: string;
      settings: ActionsSettings;
      /** verify loop 1 C4: the stored settings could not be read, so `settings` are the DEFAULTS. The page must not save
       *  them back (that would overwrite the owner's real settings). */
      settingsUnreadable?: boolean;
      classifyOn: boolean;
      neverClassified: boolean;
      meetingOthersHidden: number;
      /** AI checks used today: the SAME count the heartbeat caps on (actionCallsToday); null when it could not be read. */
      capUsedToday: number | null;
      /** The "Daily AI check limit reached ..." notice (capNotice), or null. */
      capNotice: string | null;
    } & ActionsSelection);

const proposalCols = `id, state, title, assignee, owner_correction`;

/** The proposals named by the stored verdicts. `ok` is false when the read FAILED (table missing, connection error):
 *  an empty map then means "not read", never "every proposal was deleted" (red-team NORT-10b). G4-a reads `ok`. */
async function loadProposalsById(owners: string[], ids: string[]): Promise<{ byId: Map<string, ProposalLite>; ok: boolean }> {
  const m = new Map<string, ProposalLite>();
  if (!ids.length) return { byId: m, ok: true };
  try {
    const r = await getSharedPool().query<{ id: string; state: string; title: string; assignee: string | null; owner_correction: OwnerCorrection | null }>(
      `SELECT ${proposalCols} FROM chat.task_proposals WHERE owner_email = ANY($1::text[]) AND id = ANY($2::text[])`,
      [owners, ids],
    );
    for (const x of r.rows) m.set(x.id, { id: x.id, state: x.state, title: x.title, assignee: x.assignee, correction: x.owner_correction ?? null });
  } catch {
    /* chat.task_proposals not created yet / unreadable: nothing is backed, so nothing is listed (counted not checked) */
    return { byId: new Map(), ok: false };
  }
  return { byId: m, ok: true };
}

async function loadMeetingProposals(owners: string[], meetingIds: string[]): Promise<MeetingProposalLite[]> {
  if (!meetingIds.length) return [];
  try {
    const r = await getSharedPool().query<{ id: string; state: string; title: string; assignee: string | null; owner_correction: OwnerCorrection | null; meeting_id: string; norm_title: string }>(
      `SELECT p.id, p.state, p.title, p.assignee, p.owner_correction, rf.source_item_id AS meeting_id, rf.norm_title
         FROM chat.task_proposal_refs rf JOIN chat.task_proposals p ON p.id = rf.proposal_id
        WHERE rf.owner_email = ANY($1::text[]) AND p.owner_email = ANY($1::text[]) AND rf.source = 'transcript'
          AND rf.source_item_id = ANY($2::text[]) AND p.state IN ('untriaged','proposed')
        LIMIT 2000`,
      [owners, meetingIds],
    );
    return r.rows.map((x) => ({ id: x.id, state: x.state, title: x.title, assignee: x.assignee, correction: x.owner_correction ?? null, meetingId: x.meeting_id, normTitle: x.norm_title }));
  } catch {
    return [];
  }
}

/** Is the caller the configured owner (the only owner whose correspondence is stored in this deployment)? */
async function ownedScope(caller: { entra_object_id?: string; entra_email?: string } | undefined, cfg: { ownerLogins: string[] }): Promise<string[] | null> {
  const { callerOwners } = await import("../proposals/proposals.server");
  const owners = await callerOwners(caller);
  if (!owners) return null;
  const logins = lower(cfg.ownerLogins);
  return owners.some((o) => logins.includes(o)) ? owners : [];
}

export async function getActionsPage(caller: { entra_object_id?: string; entra_email?: string } | undefined): Promise<ActionsPage> {
  if (!caller?.entra_email) return { status: "signed_out" };
  const cfg = actionsConfig();
  if (!cfg) return { status: "off" };
  const owners = await ownedScope(caller, cfg);
  if (!owners) return { status: "signed_out" };
  if (!owners.length) return { status: "off" };
  const now = Date.now();
  const { settings: s, readFailed: settingsUnreadable } = await settingsRead(cfg);
  const sinceMs = actionsWindowStartMs(now, s);
  const { loadLedgerReportData } = await import("../correspondence/report-from-ledger.server");
  const data = await loadLedgerReportData(cfg.ownerLogins);
  const assembled = assembleLedgerPlan(data, cfg, sinceMs, s.ownNames);
  const verdicts = await loadVerdicts(lower(cfg.ownerLogins));
  const autoTasked = await loadAutoTasked(lower(cfg.ownerLogins));
  const proposalIds = [...new Set([...[...verdicts.values()].map((v) => v.proposalId), ...autoTasked.values()].filter((x): x is string => !!x))];
  const { byId: proposals, ok: proposalsRead } = await loadProposalsById(owners, proposalIds);
  const meetingProposals = s.sources.meeting ? await loadMeetingProposals(owners, assembled.plan.meetings.inWindow.map((m) => m.meetingId)) : [];
  const emailFacts = assembled.plan.email.scan;
  const { listEmailRepliesFor } = await import("../email/email-replies.server");
  const replies = await listEmailRepliesFor(
    owners,
    emailFacts.flatMap((f) => f.messages.map((m) => m.id)),
    emailFacts.map((f) => f.conversationId).filter((x): x is string => !!x),
  ).catch(() => []);
  const { candidates, uninvolvedHidden, meetingOthersHidden } = buildCandidates({ assembled, rows: data.rows, settings: s, verdicts, proposals, proposalsRead, meetingProposals, autoTasked, replies, isDraftable: (id) => !isFeedId(id) });
  const sel = selectActionItems(candidates, s);
  sel.hidden.uninvolved += uninvolvedHidden;
  sel.hidden.total += uninvolvedHidden;
  const classifyOn = classifyEnabled(s, true);
  // The heartbeat's own count and day boundary (usedTodayFor, also used by runActionsClassify).
  const capUsedToday = await usedTodayFor(cfg.ownerLogins, now, s.timeZone).catch(() => null);
  return {
    status: "ok",
    sinceIso: new Date(sinceMs).toISOString(),
    settings: s,
    ...(settingsUnreadable ? { settingsUnreadable: true } : {}),
    classifyOn,
    neverClassified: verdicts.size === 0,
    meetingOthersHidden,
    capUsedToday,
    capNotice: capNotice(capUsedToday, s.dailyCap, classifyOn),
    ...sel,
  };
}

// ── WRITES ───────────────────────────────────────────────────────────────────────────────────────────

export async function saveActionsSettings(caller: { entra_object_id?: string; entra_email?: string } | undefined, raw: unknown): Promise<{ ok: boolean; error?: string; settings?: ActionsSettings }> {
  const cfg = actionsConfig();
  if (!cfg) return { ok: false, error: "Actions is not switched on." };
  const owners = await ownedScope(caller, cfg);
  if (!owners?.length) return { ok: false, error: "Sign-in required." };
  const { setActionsSettingsRaw, getActionsSettingsRaw } = await import("../email/email-replies.server");
  // AC-40: a payload without the alert exclusion list keeps the stored one (never reseeds it). RT-6(a): if the stored
  // row cannot be read, REFUSE the save -- carrying on would write the seed over the owner's list.
  let stored: unknown = null;
  if (payloadLacksAlertSkipList(raw)) {
    try {
      stored = await getActionsSettingsRaw(cfg.owner);
    } catch {
      return { ok: false, error: "Couldn't read your saved settings, so nothing was changed. Try again." };
    }
  }
  // 2026-11-28 (AC-3.4): the same carry-over (and the same refuse-on-read-failure) for "Outlook labels that create a
  // task". The stored row is read once: only when the block above did not already read it.
  // 2026-11-30 (AC-actions-label-task-details AC-A.9): the same for the label pass's AI wait (a stale tab that never
  // knew the field must not reseed the owner's saved minutes). Still at most ONE read of the stored row.
  if ((payloadLacksAutoTaskLabels(raw) || payloadLacksLabelAiWait(raw)) && !payloadLacksAlertSkipList(raw)) {
    try {
      stored = await getActionsSettingsRaw(cfg.owner);
    } catch {
      return { ok: false, error: "Couldn't read your saved settings, so nothing was changed. Try again." };
    }
  }
  raw = keepStoredLabelAiWait(keepStoredAutoTaskLabels(raw, stored), stored);
  const s =resolveActionsSettings(keepStoredAlertSkipSubjects(raw, stored), ownNamesSeed(cfg));
  await setActionsSettingsRaw(cfg.owner, s);
  return { ok: true, settings: s };
}

/** Wrong? (AC-C-17): write the correction on the backing proposal (owner-scoped), mirror it on the thread's latest
 *  ledger row, never delete or alter the stored content. "Stop flagging this list" also adds the sender to
 *  What shows' hidden senders. Undo (`undo: true`) marks it withdrawn and keeps the record. */
export async function correctActionItem(
  caller: { entra_object_id?: string; entra_email?: string } | undefined,
  input: { proposalId: string; reason?: unknown; text?: unknown; itemKey?: unknown; undo?: boolean; listSender?: string | null },
): Promise<{ ok: boolean; error?: string }> {
  const cfg = actionsConfig();
  if (!cfg) return { ok: false, error: "Actions is not switched on." };
  const owners = await ownedScope(caller, cfg);
  if (!owners?.length) return { ok: false, error: "Sign-in required." };
  const r = await correctItemFor(owners, lower(cfg.ownerLogins), input, new Date().toISOString());
  if (!r.ok) return r;
  const next = r.correction;
  if (next && next.reason === "stop_list" && input.listSender) {
    // verify loop 1 C4: never write the defaults over the owner's settings after a failed read.
    const { settings: s, readFailed } = await settingsRead(cfg);
    if (readFailed) return { ok: false, error: "Couldn't read your settings, so that list wasn't hidden. Try again." };
    const sender = input.listSender.trim().toLowerCase();
    const hiddenSenders = input.undo ? s.hiddenSenders.filter((x) => x !== sender) : [...new Set([...s.hiddenSenders, sender])];
    const { setActionsSettingsRaw } = await import("../email/email-replies.server");
    await setActionsSettingsRaw(cfg.owner, { ...s, hiddenSenders });
  }
  return { ok: true };
}

/**
 * The owner-scoped core of Wrong? / Undo (exported for the real-PostgreSQL test, scripts/actions-view-server.test.ts).
 * Loop-2 D4 (2026-11-17): the correction is written for ONE item version (`itemKey`) inside the proposal's per-item
 * map, under a row lock, so Wrong? / Undo on one thread never changes another thread that shares the proposal, and
 * two concurrent corrections on two threads both survive.
 */
export async function correctItemFor(
  owners: string[],
  ledgerOwners: string[],
  input: { proposalId: string; reason?: unknown; text?: unknown; itemKey?: unknown; undo?: boolean },
  nowIso: string,
): Promise<{ ok: true; correction: OwnerCorrection | null } | { ok: false; error: string }> {
  const notListed = { ok: false as const, error: "That item isn't in your list." };
  if (typeof input.itemKey !== "string" || !input.itemKey || input.itemKey.length > 600) return notListed;
  const itemKey = input.itemKey;
  // D6: the item must back THIS proposal on the server's own records, and the ledger row comes from that record,
  // never from the client's string.
  const backing = await itemBacking(owners, ledgerOwners, input.proposalId, itemKey);
  if (!backing) return notListed;
  const client = await getSharedPool().connect();
  let correction: OwnerCorrection | null = null;
  try {
    await client.query("BEGIN");
    const cur = await client.query<{ owner_correction: unknown }>(
      `SELECT owner_correction FROM chat.task_proposals WHERE id = $2 AND owner_email = ANY($1::text[]) FOR UPDATE`,
      [owners, input.proposalId],
    );
    if (!cur.rows[0]) {
      await client.query("ROLLBACK");
      return notListed;
    }
    const prev = cur.rows[0].owner_correction ?? null;
    let stored: unknown;
    if (input.undo) {
      const u = withItemUndo(prev, itemKey, nowIso);
      if (!u.changed) {
        await client.query("ROLLBACK");
        return { ok: true, correction: null };
      }
      stored = u.stored;
      correction = u.correction;
    } else {
      const w = withItemCorrection(prev, { reason: input.reason, text: input.text, itemKey }, nowIso);
      if (!w.ok) {
        await client.query("ROLLBACK");
        return w;
      }
      stored = w.stored;
      correction = w.correction;
    }
    await client.query(`UPDATE chat.task_proposals SET owner_correction = $3::jsonb, updated_at = now() WHERE id = $2 AND owner_email = ANY($1::text[])`, [owners, input.proposalId, JSON.stringify(stored)]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => null);
    throw e;
  } finally {
    client.release();
  }
  // The classifier's record: this version's correction on the row its verdict is stored on (best-effort). The ledger
  // row is per version already, so it holds a single correction. Meeting items have no ledger verdict row.
  if (backing.ledger && correction)
    await getSharedPool()
      .query(`UPDATE chat.correspondence_ledger SET owner_correction = $4::jsonb WHERE source = $2 AND source_item_id = $3 AND owner_email = ANY($1::text[])`, [ledgerOwners, backing.ledger.source, backing.ledger.sourceItemId, JSON.stringify(correction)])
      .catch(() => null);
  return { ok: true, correction };
}

/**
 * Loop-2 D6: does `itemKey` back `proposalId`, by the server's own records? A thread item: the stored verdict
 * (result_ids.action) whose key IS `itemKey` and whose proposalId IS this proposal; its row is returned as the ledger
 * row to mirror onto. A meeting item: a transcript ref of THIS proposal whose meeting id + item make `itemKey`.
 * null = not backed (or the read failed): the caller refuses. Exported for the real-PostgreSQL test.
 */
export async function itemBacking(
  owners: string[],
  ledgerOwners: string[],
  proposalId: string,
  itemKey: string,
): Promise<{ ledger: { source: "email" | "teams"; sourceItemId: string } | null } | null> {
  try {
    const pool = getSharedPool();
    if (itemKey.startsWith("meeting:")) {
      const r = await pool.query(
        `SELECT 1 FROM chat.task_proposal_refs rf JOIN chat.task_proposals p ON p.id = rf.proposal_id
          WHERE rf.proposal_id = $1 AND p.owner_email = ANY($2::text[]) AND rf.owner_email = ANY($2::text[])
            AND rf.source = 'transcript' AND ('meeting:' || rf.source_item_id || '|' || rf.norm_title) = $3
          LIMIT 1`,
        [proposalId, owners, itemKey],
      );
      return r.rows.length ? { ledger: null } : null;
    }
    const r = await pool.query<{ source: "email" | "teams"; source_item_id: string }>(
      `SELECT source, source_item_id FROM chat.correspondence_ledger
        WHERE owner_email = ANY($1::text[]) AND source IN ('email','teams') AND result_ids ? 'action'
          AND result_ids->'action'->>'key' = $2 AND result_ids->'action'->>'proposalId' = $3
        LIMIT 1`,
      [ledgerOwners, itemKey, proposalId],
    );
    return r.rows[0] ? { ledger: { source: r.rows[0].source, sourceItemId: r.rows[0].source_item_id } } : null;
  } catch {
    return null; // fail closed: an unverifiable item is not written
  }
}

/**
 * Loop-2 D5: does this proposal back a row the Actions view lists? Yes when one of the owner's stored thread verdicts
 * is `open` and points at it, or when it is a meeting triage row (a transcript ref of its own). Only then does the
 * proposals endpoint honour the client's `from:"actions"` (flag bypass, triage without meetingTriage, bell settle).
 * Owner-scoped; a read error answers false (fail closed). Exported for the real-PostgreSQL test.
 */
export async function proposalBacksActionsRow(owners: string[], ledgerOwners: string[], proposalId: string): Promise<boolean> {
  try {
    const r = await getSharedPool().query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM chat.task_proposals WHERE id = $3 AND owner_email = ANY($1::text[]))
          AND (EXISTS (SELECT 1 FROM chat.correspondence_ledger
                        WHERE owner_email = ANY($2::text[]) AND source IN ('email','teams') AND result_ids ? 'action'
                          AND result_ids->'action'->>'proposalId' = $3
                          AND (result_ids->'action'->>'status' = 'open'
                               -- F5: a HELD item's rescue proposal (written back by actOnHeldItemFor) backs its row too.
                               -- AC-actions-no-orphans AC-25: and a no_task_record one (exact strings; a JSON null is SQL NULL: no match).
                               OR (result_ids->'action'->>'status' = 'not_checked' AND result_ids->'action'->>'notCheckedReason' IN ('quote_not_found', 'no_task_record'))))
               OR EXISTS (SELECT 1 FROM chat.task_proposal_refs
                           WHERE proposal_id = $3 AND owner_email = ANY($1::text[]) AND source = 'transcript')) AS ok`,
      [owners.map((o) => o.toLowerCase()), lower(ledgerOwners), proposalId],
    );
    return r.rows[0]?.ok === true;
  } catch {
    return false;
  }
}

// ── F5: Add as task / Dismiss on a HELD item ────────────────────────────────────────────────────────

/** The EXISTING proposeFromSource with each (task, evidence) candidate in turn (the extraction is the candidate
 *  itself: no model call). The first candidate the validators accept wins. Exported for the real-PostgreSQL test. */
export async function proposeHeldWith(
  owner: string,
  pd: Omit<import("../proposals/engine").ProposeDeps, "extract">,
  u: ThreadUnit,
  cands: readonly HeldCandidate[],
  text: string,
): Promise<{ id: string | null; onBoard: boolean }> {
  const { proposeFromSource } = await import("../proposals/engine");
  const src = { source: u.source, sourceItemId: u.refItemId, at: u.at, context: (u.email?.latestOther?.subject ?? u.teams?.chatName ?? "").slice(0, 160) || null, text };
  let onBoard = false;
  for (const c of cands) {
    const r = await proposeFromSource(owner, src, { ...pd, extract: async () => ({ tasks: [{ task: c.task, evidence: c.evidence, assignee: null, due_text: null }] }) });
    if (r.ids.length) return { id: r.ids[0], onBoard: false };
    if (r.onBoard) onBoard = true;
  }
  return { id: null, onBoard };
}

/** F5: the owner-scoped Add as task / Dismiss on one held item (by its item key, as the page listed it). The item is
 *  found in the SAME plan the page reads; the action goes through the EXISTING actOnProposal with from:"actions".
 *  Logs the outcome code only (X-7 / F5-13). */
export async function actOnHeldItemFor(
  caller: { entra_object_id?: string; entra_email?: string } | undefined,
  input: { itemKey: string; action: HeldAction },
): Promise<HeldActResult> {
  const cfg = actionsConfig();
  if (!cfg) return { ok: false, error: "Actions is not switched on." };
  const owners = await ownedScope(caller, cfg);
  if (!owners?.length) return { ok: false, error: "Sign-in required." };
  const s = await settingsFor(cfg);
  const { loadLedgerReportData } = await import("../correspondence/report-from-ledger.server");
  const data = await loadLedgerReportData(cfg.ownerLogins);
  const assembled = assembleLedgerPlan(data, cfg, actionsWindowStartMs(Date.now(), s), s.ownNames);
  const u = threadUnits(assembled, s).units.find((x) => x.itemKey === input.itemKey);
  if (!u) return { ok: false, error: "That item isn't in your list." };
  const ledgerOwners = lower(cfg.ownerLogins);
  const { deps } = await import("../proposals/proposals.server");
  const pd = await deps(cfg.owner);
  const { actOnProposal } = await import("../proposals/proposals.server");
  // ONE owner-scoped read of a kept proposal's state per id (null = no row), shared by the existence check (G4-a) and
  // the listed-state check (NORT-7). A read error throws: the click fails, nothing stored.
  // FIX verify-1: the same one read also carries owner_correction, for the Wrong?-on-this-version check.
  const rowReads = new Map<string, Promise<{ state: string; correction: unknown } | null>>();
  const proposalRowOf = (id: string) => {
    let p = rowReads.get(id);
    if (!p) {
      p = getSharedPool()
        .query<{ state: string; owner_correction: unknown }>(`SELECT state, owner_correction FROM chat.task_proposals WHERE id = $1 AND owner_email = ANY($2::text[])`, [id, owners.map((o) => o.toLowerCase())])
        .then((r) => (r.rows[0] ? { state: r.rows[0].state, correction: r.rows[0].owner_correction ?? null } : null));
      rowReads.set(id, p);
    }
    return p;
  };
  const proposalStateOf = async (id: string) => (await proposalRowOf(id))?.state ?? null;
  const proposalCorrectionOf = async (id: string) => (await proposalRowOf(id))?.correction ?? null;
  const r = await actOnHeldItem(u, input.action, {
    lockThread: (unit, fn) => withThreadLock(ledgerOwners, unit, fn),
    propose: (unit, cands, text) => proposeHeldWith(cfg.owner, pd, unit, cands, text),
    act: (id, action) => actOnProposal(caller, id, action, undefined, undefined, { from: "actions" }),
    // A deleted rescue proposal is replaced, not retried forever. A read error throws: the click fails, nothing stored.
    proposalExists: async (id) => (await proposalStateOf(id)) !== null,
    proposalState: proposalStateOf,
    proposalCorrection: proposalCorrectionOf,
  });
  console.log(`[actions] held ${input.action} source=${u.source} ok=${r.ok}`);
  return r;
}

/** X-6: the bell rows behind a decided proposal's refs. */
export async function settleBellForProposal(owners: string[], refs: readonly ProposalSourceRef[]): Promise<number> {
  const t = bellTargetsFor(refs);
  const { settleBellRows } = await import("../email/email-replies.server");
  return settleBellRows(owners, t.emailGraphIds, t.chatIds);
}
