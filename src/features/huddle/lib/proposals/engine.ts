// WHAT:       The TASK-PROPOSAL engine with every I/O dependency injected: the ledger processor that turns one
//             email / Teams item into proposals, the Fireflies MEETING TRIAGE pass (one ping per meeting; it
//             replaced the automatic transcript -> proposals pass, AC-correspondence-redesign R5), Approve / Edit /
//             Mark done / Dismiss / triage, the build_checklist "proposals" result, and the evening delivery.
// WHY:        AC docs/ac/AC-correspondence-checklist.md section 5. Pure so the offline suite runs it against an
//             in-memory store, a stub model and a stub journey (Tier 1: the model is never trusted, and the
//             task writer is the EXISTING create path, screened by create-task-core).
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   scripts/task-proposals.test.ts sections F-K; docs/qc-evidence/IMPL-task-proposals.md.
//
// LOGS ARE PUBLIC-SAFE: counts, states and error CATEGORIES only. No title, evidence, subject or id is logged.

import type { ItemProcessor, LedgerStore, ProcessOutcome, SourceItem } from "../correspondence/source-item";
import { stableHash } from "../correspondence/source-item";
import type { FeedInboundMessage } from "../external-feeds/onedrive-feed";
import {
  conversationFacts,
  doerIsOwner,
  emailConversationKey,
  judgeConversation,
  type ConversationFacts,
  type JudgeCache,
  type JudgeFn,
  type Judgement,
  type NeedsYouContext,
} from "../correspondence/needs-you";
import { normalizeTaskTitle, screenCapabilityMetaTask, screenRawJourneyCreate, type CapabilityDeferral } from "../tasks/create-task-core";
import {
  TRIAGE_CHOICES,
  TRIAGE_TARGET,
  cleanTriageName,
  meetingTriageChecklist,
  meetingTriagePayload,
  meetingTriageTurnId,
  splitActionItems,
  triageRowsFor,
  type TriageChoice,
  type TriageStore,
} from "./meeting-triage";
import {
  EXTRACTION_INSTRUCTIONS,
  PROPOSALS_AGENT,
  PROPOSALS_TITLE,
  TASK_MAX,
  canonicalSpan,
  eveningDeliveryDirective,
  eveningDeliveryDue,
  eveningDeliveryTurnId,
  extractionInput,
  proposalChecklistRow,
  proposalId,
  proposalSourceFromItem,
  similarTitleKeys,
  titleKey,
  validateCandidates,
  type ProposalRow,
  type ProposalSource,
  type ProposalStore,
  type RejectReason,
} from "./proposals";

/** The model call: instructions + input -> parsed JSON (whatever shape it returned). Throws on failure. */
export type ExtractFn = (instructions: string, input: string) => Promise<unknown>;

export interface ProposeDeps {
  store: ProposalStore;
  extract: ExtractFn;
  /** The owner's OPEN board titles, normalized; null when the read failed (then nothing is skipped). */
  openTitles(): Promise<Set<string> | null>;
  tz: string;
}

export interface ProposeResult {
  ids: string[];
  created: number;
  attached: number;
  seen: number;
  onBoard: number;
  /** Not proposed again: a reworded re-extraction of the same item (F14) or a to-do dismissed elsewhere (F15). */
  suppressed: number;
  /** AC-actions-no-orphans G-1 (additive): for each suppressed candidate, WHICH prior proposal suppressed it and why
   *  (reworded = F14, the same source item already has it; dismissed = F15, dismissed from another source). Absent
   *  when nothing was suppressed, so existing callers and fakes are unchanged. Ids only, never text. */
  suppressedBy?: { id: string; reason: "reworded" | "dismissed" }[];
  /** Candidates whose store write failed (the item is retried; the others were still stored). */
  failed: number;
  rejected: Partial<Record<RejectReason, number>>;
}

/** Errors that reach the ledger must be short codes (errorCategory keeps only code-shaped messages). */
const code = (c: string) => new Error(c);

/** One source -> extraction -> validation -> store (AC-5.18 .. 5.21). */
export async function proposeFromSource(owner: string, src: ProposalSource, deps: ProposeDeps): Promise<ProposeResult> {
  const out: ProposeResult = { ids: [], created: 0, attached: 0, seen: 0, onBoard: 0, suppressed: 0, failed: 0, rejected: {} };
  let raw: unknown;
  try {
    raw = await deps.extract(EXTRACTION_INSTRUCTIONS, extractionInput(src));
  } catch {
    // AC-3.3: a failed extraction is NOT processed; the ledger retries it with backoff.
    throw code("proposals:extract_failed");
  }
  const { accepted, rejected } = validateCandidates(raw, src.text, { atIso: src.at, tz: deps.tz });
  out.rejected = rejected;
  if (!accepted.length) return out;
  const openRaw = await deps.openTitles();
  // Red-team F13: board titles go through the same key as proposals (invisible / look-alike chars folded).
  const open = openRaw ? new Set([...openRaw].map(titleKey)) : null;
  for (const c of accepted) {
    // AC-5.21: a to-do already open on the board is not proposed at all.
    if (open?.has(titleKey(c.normTitle))) {
      out.onBoard++;
      continue;
    }
    // Red-team F3: one candidate's failed write must not lose the others. Each write is isolated; a failure
    // is counted and the item is retried after the loop (the refs make the stored ones "seen" on retry).
    try {
      const prior = await deps.store.priorRelated([owner], src, c.normTitle);
      // Red-team F14: the same source item re-extracted (an edited message, a re-processed transcript) and
      // the model words the to-do slightly differently -> the same to-do, whatever its state.
      const reworded = prior.find((p) => p.sameItem && p.normTitle !== c.normTitle && similarTitleKeys(p.normTitle, c.normTitle));
      // Red-team F15 (decision, reversible): a dismissal suppresses the same to-do from ANY source.
      const dismissed = prior.find((p) => p.state === "dismissed" && p.normTitle === c.normTitle && !p.sameItem);
      if (reworded || dismissed) {
        out.suppressed++;
        (out.suppressedBy ??= []).push(reworded ? { id: reworded.id, reason: "reworded" } : { id: dismissed!.id, reason: "dismissed" });
        continue;
      }
      const r = await deps.store.upsert({
        id: proposalId(owner, src, c.normTitle),
        owner,
        title: c.title,
        normTitle: c.normTitle,
        evidence: c.evidence,
        assignee: c.assignee,
        dueText: c.dueText,
        dueDate: c.dueDate,
        ref: { source: src.source, sourceItemId: src.sourceItemId, at: src.at, context: src.context ?? null },
      });
      out[r.kind === "created" ? "created" : r.kind === "attached" ? "attached" : "seen"]++;
      if (!out.ids.includes(r.id)) out.ids.push(r.id);
    } catch {
      out.failed++;
    }
  }
  if (out.failed) throw code("proposals:store_failed");
  return out;
}

/**
 * The ledger processor (the data layer's ItemProcessor seam, name "proposals"). Idempotent per item: a
 * re-run (crash before `processed`, or an edited message) re-extracts, and the refs table makes every
 * already-seen (item, to-do) a no-op, so nothing duplicates and nothing decided reopens (AC-3.4).
 */
export function proposalsProcessor(deps: ProposeDeps & { owner(): string; mailbox(): string; log?: (l: string) => void }): ItemProcessor {
  return {
    name: "proposals",
    async process(item: SourceItem): Promise<ProcessOutcome> {
      const src = proposalSourceFromItem(item, deps.mailbox());
      if ("skip" in src) return { status: "processed", resultIds: {} };
      const r = await proposeFromSource(deps.owner(), src, deps);
      if (deps.log && (r.created || r.attached || r.suppressed || Object.keys(r.rejected).length)) {
        const rej = Object.entries(r.rejected).map(([k, n]) => `${k}=${n}`).join(",");
        deps.log(`[proposals] ${item.source} created=${r.created} attached=${r.attached} seen=${r.seen} on_board=${r.onBoard} suppressed=${r.suppressed}${rej ? ` rejected=${rej}` : ""}`);
      }
      return { status: "processed", resultIds: r.ids.length ? { proposals: r.ids } : {} };
    },
  };
}

// ── Needs-you JUDGE (owner redirect 2026-11-14): the MODEL judges each email conversation; code gives facts ──

export interface JudgeProcessorDeps extends ProposeDeps {
  owner(): string;
  mailbox(): string;
  needsYou(): Promise<NeedsYouContext>;
  judge: JudgeFn;
  cache?: JudgeCache;
  log?: (l: string) => void;
}

/** Categories whose conversations never yield to-dos, whatever the model listed (owner rule: minutes, calendar
 *  items and broadcasts are never to-do sources; meeting action items come only through part B's triage). */
const NO_TODO_CATEGORIES: readonly string[] = ["meeting_minutes", "calendar", "automated_or_broadcast"];

export interface JudgedTodoResult extends ProposeResult {
  assignedToOther: number;
}

/**
 * A judged conversation's owner_todos -> proposals through the EXISTING pipeline. A to-do the model says another
 * person does is dropped first (assigned_to_other); the rest are handed to proposeFromSource through an extract
 * stub that returns exactly them, so the EXISTING Tier 1 validator (verbatim evidence in the thread, title
 * grounding, negation D5/D6, date words) decides what may be stored -- no new validator. The source id is the
 * conversation key (AC-R6.8), so a re-judge after a new message sees/attaches instead of duplicating (AC-R6.9).
 */
export async function proposeJudgedTodos(owner: string, f: ConversationFacts, j: Judgement, ownerNames: readonly string[], deps: ProposeDeps): Promise<JudgedTodoResult | null> {
  if (!j.todos.length || NO_TODO_CATEGORIES.includes(j.category) || j.addressed === "not_addressed") return null;
  const mine = j.todos.filter((t) => doerIsOwner(t.doer, ownerNames));
  const assignedToOther = j.todos.length - mine.length;
  const text = f.messages.map((m) => m.text).filter(Boolean).join("\n\n");
  const empty: JudgedTodoResult = { ids: [], created: 0, attached: 0, seen: 0, onBoard: 0, suppressed: 0, failed: 0, rejected: {}, assignedToOther };
  if (!mine.length || !text) return empty;
  const last = f.messages[f.messages.length - 1];
  const src: ProposalSource = { source: "email", sourceItemId: f.key, at: last?.at ?? null, context: (last?.subject ?? "").slice(0, 160) || null, text };
  const r = await proposeFromSource(owner, src, {
    ...deps,
    // The judge already answered; the "extraction" is its owner_todos, validated by the existing guard.
    extract: async () => ({ tasks: mine.map((t) => ({ task: t.title, evidence: t.quote, assignee: t.doer, due_text: t.dueText })) }),
  });
  return { ...r, assignedToOther };
}

/**
 * The per-CONVERSATION judge processor (flag correspondence.conversations). One judgement per email conversation per
 * pass, however many of its messages are claimed. Settled conversations never reach the model. A model failure
 * THROWS (the ledger's failed_retryable / maxAttempts path); an invalid answer returns needs_context (never "open").
 * Teams items go to the ORIGINAL per-message proposals processor unchanged (owner: Teams out of scope).
 */
export function needsYouJudgeProcessor(deps: JudgeProcessorDeps): ItemProcessor {
  const decided = new Map<string, Promise<ProcessOutcome>>();
  let ctxP: Promise<NeedsYouContext> | null = null;
  const original = proposalsProcessor(deps);
  return {
    name: "proposals",
    async process(item: SourceItem, pctx): Promise<ProcessOutcome> {
      if (item.source !== "email" || !item.email) return original.process(item, pctx);
      ctxP ??= deps.needsYou();
      const ctx = await ctxP;
      const mailbox = deps.mailbox();
      const key = emailConversationKey(mailbox, item.email);
      const prior = decided.get(key);
      if (prior) return prior;
      const run = (async (): Promise<ProcessOutcome> => {
        const batch = (pctx.batch ?? [item]).filter((b) => b.source === "email" && b.email && emailConversationKey(mailbox, b.email) === key).map((b) => b.email as FeedInboundMessage);
        const f = conversationFacts(key, batch.length ? batch : [item.email as FeedInboundMessage], ctx);
        const o = await judgeConversation(f, ctx.ownerNames, deps.judge, deps.cache);
        if (o.status === "needs_context") return { status: "needs_context", missingField: o.reason };
        if (o.status !== "judged") return { status: "processed", resultIds: { needs_you: [o.status] } };
        const r = await proposeJudgedTodos(deps.owner(), f, o.judgement, ctx.ownerNames, deps);
        if (deps.log) {
          const rej = r ? Object.entries(r.rejected).map(([k, n]) => `${k}=${n}`).join(",") : "";
          deps.log(`[needs-you] email judged=${o.judgement.category}${o.judgement.downgraded ? ` downgraded=${o.judgement.downgraded}` : ""}${o.cached ? " cached" : ""} todos created=${r?.created ?? 0} assigned_to_other=${r?.assignedToOther ?? 0}${rej ? ` rejected=${rej}` : ""}`);
        }
        // The verdict NAME is kept in the ledger row's result JSON (no new table): the judged category per item.
        return { status: "processed", resultIds: { needs_you: [o.judgement.category], ...(r?.ids.length ? { proposals: r.ids } : {}) } };
      })();
      decided.set(key, run);
      run.catch(() => decided.delete(key));
      return run;
    },
  };
}

// ── Fireflies meetings: read-only, through the same ledger (AC-5.22 source; AC-R5 triage) ────────────

export interface MeetingRef {
  meetingId: string;
  title: string | null;
  meetingAt: string | null;
  /** The minutes flow's own content hash; a re-processed meeting re-extracts (AC-3.4). */
  contentHash: string | null;
}

/**
 * Meeting triage (AC-correspondence-redesign R5). REPLACES the automatic transcript -> proposals path: the owner
 * rejected automatic to-dos from minutes (AC-R5.3, AC-R9.3). A finished meeting's action items become
 * `untriaged` rows, and ONE ping per meeting asks Mine / For someone / Skip. No model call is made: the items
 * are the minutes' own lines (probe P-4), split, never interpreted.
 */
export interface MeetingTriageDeps {
  store: TriageStore;
  ledger: LedgerStore;
  /** Meetings the minutes flow has FINISHED (nothing pending), newest first. Read-only. */
  listFinishedMeetings(): Promise<MeetingRef[]>;
  /** The meeting's Fireflies `action_items` (string or list), or null when the summary is unavailable. */
  fetchActionItems(meetingId: string): Promise<unknown>;
  /** enqueueTurn: false when this id already exists (ON CONFLICT DO NOTHING) -- the one-ping idempotency. */
  enqueue(turnId: string, payload: Record<string, unknown>): Promise<boolean>;
  run(turnId: string): Promise<void>;
  maxAttempts: number;
  now(): number;
  budgetMs: number;
  tz: string;
  log?: (l: string) => void;
}

export function transcriptSourceItem(m: MeetingRef): SourceItem {
  return {
    source: "transcript",
    sourceItemId: m.meetingId,
    identityBasis: "meeting_id",
    threadId: null,
    at: m.meetingAt,
    contentHash: stableHash([m.meetingId, m.contentHash ?? "", m.title ?? ""]),
    drivePath: null,
    driveItemId: null,
    fileEtag: null,
    internetMessageId: null,
  };
}

export interface MeetingTriageResult {
  observed: number;
  processed: number;
  failed: number;
  needsContext: number;
  pinged: number;
  rowsCreated: number;
}

export async function runMeetingTriage(owner: string, deps: MeetingTriageDeps): Promise<MeetingTriageResult> {
  const res: MeetingTriageResult = { observed: 0, processed: 0, failed: 0, needsContext: 0, pinged: 0, rowsCreated: 0 };
  const start = deps.now();
  const meetings = await deps.listFinishedMeetings();
  if (meetings.length) {
    const o = await deps.ledger.observe(owner, meetings.map(transcriptSourceItem));
    res.observed = o.inserted + o.changed;
  }
  const byId = new Map(meetings.map((m) => [m.meetingId, m]));
  while (deps.now() - start < deps.budgetMs) {
    const claimed = await deps.ledger.claimDue(owner, ["transcript"], 3, deps.maxAttempts);
    if (!claimed.length) break;
    for (const c of claimed) {
      const m = byId.get(c.sourceItemId);
      try {
        const raw = m ? await deps.fetchActionItems(m.meetingId) : null;
        if (!m || raw === null || raw === undefined) {
          if (await deps.ledger.markNeedsContext(c, m ? "transcript_summary" : "source_payload")) res.needsContext++;
          continue;
        }
        const { items } = splitActionItems(raw);
        // AC-R5.12: no action items -> no ping, processed.
        if (!items.length) {
          if (await deps.ledger.markProcessed(c, {})) res.processed++;
          continue;
        }
        // Rows first, ping second: a crash between the two retries the ping (the refs make the rows "existing").
        const added = await deps.store.addTriageRows(triageRowsFor(owner, m, items));
        res.rowsCreated += added.created.length;
        const ids = [...added.created, ...added.existing];
        const turnId = meetingTriageTurnId(owner, m.meetingId);
        const rows = await deps.store.getMany([owner], ids);
        const open = rows.filter((r) => r.state === "untriaged");
        // AC-R5.6 / R5.7 (OQ-9): the turn id is per meeting, so a retry, a re-send or an update NEVER pings
        // twice; an update's new items are new untriaged rows in the queue (shown on request).
        if (open.length && (await deps.enqueue(turnId, meetingTriagePayload(owner, open.length, meetingTriageChecklist(open, m.title), deps.tz)))) {
          res.pinged++;
          // The turn is durable: if running it now fails, the turn runner's heartbeat picks it up.
          await deps.run(turnId).catch(() => deps.log?.("[meeting-triage] ping run deferred"));
        }
        if (await deps.ledger.markProcessed(c, ids.length ? { triage: ids } : {})) res.processed++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "";
        await deps.ledger.markFailed(c, /^[a-z][a-z0-9_:.-]{0,59}$/.test(msg) ? msg : "processor_error", deps.maxAttempts);
        res.failed++;
      }
    }
  }
  return res;
}

/** Owner action (AC-R5.8-R5.11, R5.16, R5.17): Mine / For someone / Skip on an `untriaged` row. */
export async function triageProposal(owners: string[], id: string, choice: TriageChoice, rawName: unknown, store: TriageStore): Promise<ActionResult> {
  if (!TRIAGE_CHOICES.includes(choice)) return { ok: false, error: "Pick Mine, For someone or Skip." };
  let name: string | null = null;
  if (choice === "someone") {
    name = cleanTriageName(rawName);
    // AC-R5.16: an empty name saves nothing; the row stays untriaged.
    if (!name) return { ok: false, error: "Type who it is for, or pick Mine or Skip." };
  }
  const r = await store.triage(owners, id, TRIAGE_TARGET[choice], name);
  if (!r.row) return { ok: false, error: "That item isn't in your list." };
  if (r.applied) {
    if (r.mergedInto) return { ok: true, row: r.mergedInto, note: "It's already in your proposed tasks." };
    return { ok: true, row: r.row };
  }
  return { ok: true, row: r.row, alreadyDone: true };
}

// ── Owner actions (AC-5.3, 5.7-5.13) ────────────────────────────────────────────────────────────────

export type ActionResult =
  | { ok: true; row: ProposalRow; alreadyDone?: boolean; alreadyOnBoard?: boolean; note?: string }
  | { ok: false; error: string; row?: ProposalRow | null };

export interface ApproveDeps {
  store: ProposalStore;
  /** The owner's open board tasks (not DONE, BLOCKED included -- the create-dedup rule). Throws on failure.
   *  `description` rides along for the label auto-task's details step only (AC-actions-label-task-details AC-B.11 /
   *  B.12); approveProposal never reads it. */
  openTasks(): Promise<Array<{ id: string; title: string; description?: string | null }>>;
  /** The EXISTING journey create (quick_create_task through invokeJourneyTool). */
  createTask(title: string, dueDate: string | null): Promise<{ ok: true; taskId: string | null } | { ok: false; error: string }>;
  metaGuard?(title: string): CapabilityDeferral | null;
  leaseSeconds?: number;
}

/**
 * Approve: claim (CAS lease) -> the create-task-core screens (meta-task guard, then the ONE raw-create
 * dedup interception against the owner's open titles) -> journey's own create -> record the task id.
 * A duplicate of an open board task links to it instead of creating a second (AC-5.10). Any failure
 * releases the lease and leaves the row `proposed` (AC-5.3). Tapped twice: the loser gets alreadyDone.
 */
export async function approveProposal(owners: string[], id: string, deps: ApproveDeps): Promise<ActionResult> {
  const claim = await deps.store.claimApprove(owners, id, deps.leaseSeconds ?? 90);
  if (!claim.row) return { ok: false, error: "That proposal isn't in your list." };
  if (!claim.claimed) {
    if (claim.row.state !== "proposed") return { ok: true, row: claim.row, alreadyDone: true };
    return { ok: false, error: "That proposal is already being approved.", row: claim.row };
  }
  const row = claim.row;
  const release = async (error: string): Promise<ActionResult> => {
    await deps.store.releaseApprove(id).catch(() => {});
    return { ok: false, error, row };
  };
  const guard = (deps.metaGuard ?? ((t: string) => screenCapabilityMetaTask(t, PROPOSALS_AGENT)))(row.title);
  if (guard) return release(`Not added: ${guard.reason}. Dismiss it, or ask that agent.`);

  let open: Array<{ id: string; title: string }> = [];
  let unavailable: string | null = null;
  try {
    open = await deps.openTasks();
  } catch {
    unavailable = "open-task read failed"; // fail OPEN but loud, the create-task-core rule (AC-64)
  }
  // Red-team F13: both sides through titleKey (sanitizeTitle + normalizeTaskTitle), so a zero-width or
  // look-alike character in either title cannot defeat the duplicate screen.
  const decision = await screenRawJourneyCreate(
    "quick_create_task",
    // The screen re-normalizes with normalizeTaskTitle, which leaves a titleKey unchanged (idempotent).
    { title: titleKey(row.title) },
    { ledger: new Set<string>(), loadTitles: async () => ({ titles: new Set(open.map((t) => titleKey(t.title))), unavailable }) },
  );
  if (decision.action === "skip") {
    const key = titleKey(row.title);
    const existing = open.find((t) => titleKey(t.title) === key);
    const done = await deps.store.finishApprove(id, existing?.id ?? null);
    if (!done) return release("Couldn't record that approval.");
    return { ok: true, row: done, alreadyOnBoard: true, note: "It was already on your board." };
  }
  let created: Awaited<ReturnType<ApproveDeps["createTask"]>>;
  try {
    created = await deps.createTask(row.title, row.dueDate);
  } catch {
    return release("Couldn't add that task to your board.");
  }
  if (!created.ok) return release(created.error || "Couldn't add that task to your board.");
  // Red-team S4: the task now exists. Record it (one retry), and if that still fails RELEASE the lease at
  // once: an immediate retry by the owner re-reads the board, finds the task just created and links it
  // (alreadyOnBoard), instead of the row sitting leased until a later retry that may hit a failed board read.
  let done: ProposalRow | null = null;
  for (let i = 0; i < 2 && !done; i++) done = await deps.store.finishApprove(id, created.taskId).catch(() => null);
  if (!done) {
    await deps.store.releaseApprove(id).catch(() => {});
    return { ok: false, error: "The task was added, but the proposal could not be marked approved.", row };
  }
  return { ok: true, row: done, ...(unavailable ? { note: "Added (the duplicate check could not run)." } : {}) };
}

export async function decideProposal(owners: string[], id: string, state: "completed" | "dismissed", store: ProposalStore): Promise<ActionResult> {
  const r = await store.decide(owners, id, state);
  if (!r.row) return { ok: false, error: "That proposal isn't in your list." };
  if (r.applied) return { ok: true, row: r.row };
  if (r.row.state !== "proposed") return { ok: true, row: r.row, alreadyDone: true };
  return { ok: false, error: "That proposal is being approved right now.", row: r.row };
}

export async function editProposal(owners: string[], id: string, title: string, store: ProposalStore): Promise<ActionResult> {
  const t = canonicalSpan(title);
  if (!t) return { ok: false, error: "A task needs some text." };
  if (t.length > TASK_MAX) return { ok: false, error: `Keep it under ${TASK_MAX} characters.` };
  const r = await store.edit(owners, id, t);
  if (!r.row) return { ok: false, error: "That proposal isn't in your list." };
  if (r.applied) return { ok: true, row: r.row };
  return { ok: false, error: r.row.state === "proposed" ? "That proposal is being approved right now." : "That proposal was already decided.", row: r.row };
}

// ── The EXISTING checklist, proposals mode (build_checklist proposals:true) ─────────────────────────

export function proposalChecklistPayload(rows: ProposalRow[], title = PROPOSALS_TITLE) {
  return { title, rows: rows.map(proposalChecklistRow) };
}

/** The JSON the build_checklist dispatcher returns for proposals mode (same envelope as task mode). */
export function proposalChecklistResult(rows: ProposalRow[]): string {
  if (!rows.length) {
    return JSON.stringify({
      error: "no_proposals",
      message: "There are no proposed tasks waiting for review right now. Say so in one line.",
    });
  }
  const payload = proposalChecklistPayload(rows);
  return JSON.stringify({
    rendered: true,
    dropped: 0,
    checklist: payload,
    message: `Checklist of ${rows.length} PROPOSED task(s) rendered -- these are suggestions found in email/Teams/meetings, NOT tasks on the board yet. Do not repeat them in your reply.`,
  });
}

// ── Evening delivery (OQ-7: Iris's 1:1, after the 6pm pass, every open proposal) ────────────────────

export interface DeliveryDeps {
  store: ProposalStore;
  /** enqueueTurn: false when this id already exists (ON CONFLICT DO NOTHING) -- the idempotency. */
  enqueue(turnId: string, payload: Record<string, unknown>): Promise<boolean>;
  run(turnId: string): Promise<void>;
  now(): number;
  tz: string;
  deliverAt?: string;
  workPending(): Promise<boolean>;
}

export async function deliverEveningProposals(owner: string, owners: string[], deps: DeliveryDeps): Promise<{ delivered: boolean; reason: string; count?: number }> {
  const active = await deps.store.listActive(owners);
  const nowMs = deps.now();
  const pending = active.length ? await deps.workPending() : false;
  if (!eveningDeliveryDue({ nowMs, tz: deps.tz, deliverAt: deps.deliverAt, workPending: pending, activeCount: active.length })) {
    return { delivered: false, reason: active.length ? "not_due" : "none_active" };
  }
  const turnId = eveningDeliveryTurnId(owner, nowMs, deps.tz);
  const payload = {
    text: eveningDeliveryDirective(active.length),
    huddleId: `dm-${PROPOSALS_AGENT}`,
    scope: "one-to-one",
    members: [PROPOSALS_AGENT],
    targetAgentId: PROPOSALS_AGENT,
    history: [],
    router: { backend: "openai", model: "gpt-4o-mini", soloOnCoverage: true, interjections: false },
    // journey disabled: this turn presents proposals; it must never write the board (AC-5.16).
    agents: { [PROPOSALS_AGENT]: { backend: "openai", journey: { enabled: false } } },
    timeZone: deps.tz,
    caller: { entra_email: owner },
    notify: "push",
    internal: true,
    // Attached to Iris's reply from the payload (like navLink), so the checklist is there whatever the
    // model writes. Every open proposal, not only today's (owner decision).
    checklist: proposalChecklistPayload(active),
  };
  const fresh = await deps.enqueue(turnId, payload);
  if (!fresh) return { delivered: false, reason: "already_delivered", count: active.length };
  await deps.run(turnId);
  return { delivered: true, reason: "delivered", count: active.length };
}
