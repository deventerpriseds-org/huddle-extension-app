// WHAT:       Server binding for TASK PROPOSALS: wires the pure engine (engine.ts) to the real config switch,
//             the Azure PG stores (proposal store + the data layer's correspondence ledger), the existing
//             model-call path, the existing journey create, Fireflies (read-only) and the durable-turn queue.
//             Exposes: the ledger processor, the heartbeat pass (transcripts + evening delivery), the
//             build_checklist proposals mode, and the owner actions behind proposals.functions.ts.
// WHY:        AC docs/ac/AC-correspondence-checklist.md section 5 + owner decisions (Iris's 1:1 after the 6pm
//             pass and on request; no bell item for proposals).
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   scripts/task-proposals.test.ts (engine, offline); scripts/task-proposals-sql.test.ts (store SQL);
//             docs/qc-evidence/IMPL-task-proposals.md.
//
// OFF unless HUDDLE_ONEDRIVE_FEEDS.correspondence.proposals is literally true (the data layer's flag): every
// entry point returns before any database, model, Graph, Fireflies or journey call (AC-6.1/6.3).
// Logs carry counts and codes only (AC-3.8).
import { getFeedsConfig } from "../external-feeds/onedrive-feed.server";
import type { OneDriveFeedsConfig } from "../external-feeds/onedrive-feed";
import type { ItemProcessor } from "../correspondence/source-item";
import type { JudgeFn } from "../correspondence/needs-you";
import {
  approveProposal,
  decideProposal,
  deliverEveningProposals,
  editProposal,
  needsYouJudgeProcessor,
  proposalChecklistResult,
  proposalsProcessor,
  runMeetingTriage,
  triageProposal,
  type ActionResult,
  type ExtractFn,
  type MeetingRef,
} from "./engine";
import { EXTRACTION_SCHEMA, EXTRACTION_SCHEMA_NAME, PROPOSALS_AGENT, PROPOSALS_HUDDLE, type ProposalRow } from "./proposals";
import { actionItemsOf, groupMeetingQueue, type MeetingQueueReport, type TriageChoice } from "./meeting-triage";

/** The cheap tier the minutes flow already uses for its Luna summaries. */
export const EXTRACT_MODEL = "gpt-5.6-luna";
const EXTRACT_TIMEOUT_MS = 20_000;
const TRANSCRIPT_BUDGET_MS = 25_000;
/** Meeting triage pings only for meetings this recent: switching triage on must not post a week of pings at
 *  once (decision, reversible; IMPL-meeting-triage.md). */
const TRIAGE_LOOKBACK_DAYS = 2;

/** Meeting triage: proposals ON and correspondence.meetingTriage literally true (AC-R9.1). */
export function meetingTriageOn(cfg: { correspondence: { proposals: boolean; meetingTriage?: boolean } } | null): boolean {
  return !!cfg && cfg.correspondence.proposals === true && cfg.correspondence.meetingTriage === true;
}

/** The config, only when proposals are switched on (literal true) and an owner is bound. */
export function proposalsConfig(): (OneDriveFeedsConfig & { owner: string }) | null {
  const cfg = getFeedsConfig();
  if (!cfg || cfg.correspondence.proposals !== true) return null;
  const owner = cfg.ownerLogins[0];
  return owner ? { ...cfg, owner: owner.toLowerCase() } : null;
}

/** Every email that is the owner (identity scope + configured logins), lower-cased. */
export async function scopeOf(email: string, extra: string[] = []): Promise<string[]> {
  const { resolveScopeByEmail } = await import("../identity/identity.server");
  const { emails } = await resolveScopeByEmail(email).catch(() => ({ emails: [] as string[] }));
  return [...new Set([email, ...emails, ...extra].map((e) => e.trim().toLowerCase()).filter(Boolean))];
}

/** The existing strict-JSON model path (callOpenAIRouter: Responses + json_schema strict), bounded. */
export const extract: ExtractFn = async (instructions, input) => {
  const { callOpenAIRouter } = await import("../openai-responses.server");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      callOpenAIRouter<unknown>({ model: EXTRACT_MODEL, system: instructions, prompt: input, schema: EXTRACTION_SCHEMA as unknown as Record<string, unknown>, schemaName: EXTRACTION_SCHEMA_NAME }),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => { const e = new Error("extract_timeout"); void import("../ai-quota/hooks").then((q) => q.reportAiFailure(e)).catch(() => {}); rej(e); }, EXTRACT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** The needs-you JUDGE call: the SAME client, key, model and timeout as `extract` above, with the judge's strict
 *  schema (lib/correspondence/needs-you.ts). No new provider (owner redirect 2026-11-14). */
export const judge: JudgeFn = async (instructions, input) => {
  const { callOpenAIRouter } = await import("../openai-responses.server");
  const { JUDGE_SCHEMA, JUDGE_SCHEMA_NAME } = await import("../correspondence/needs-you");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      callOpenAIRouter<unknown>({ model: EXTRACT_MODEL, system: instructions, prompt: input, schema: JUDGE_SCHEMA as unknown as Record<string, unknown>, schemaName: JUDGE_SCHEMA_NAME }),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => { const e = new Error("judge_timeout"); void import("../ai-quota/hooks").then((q) => q.reportAiFailure(e)).catch(() => {}); rej(e); }, EXTRACT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** The owner's open board titles via the create path's own reader (fail-open -> null, never "no dupes"). */
function openTitlesFor(owner: string) {
  let cache: { at: number; v: Set<string> | null } | null = null;
  return async (): Promise<Set<string> | null> => {
    if (cache && Date.now() - cache.at < 60_000) return cache.v;
    const { loadOpenTaskTitles } = await import("../tasks/create-task-core");
    const r = await loadOpenTaskTitles({ entra_email: owner });
    cache = { at: Date.now(), v: r.unavailable ? null : r.titles };
    return cache.v;
  };
}

/** The proposal pipeline's deps (store, extraction model, the owner's open titles, zone). Exported for the Actions
 *  classify step, which backs its items through the SAME proposeFromSource. */
export async function deps(owner: string) {
  const { pgProposalStore } = await import("./proposals-store.server");
  const { DEFAULT_TZ } = await import("../identity/scheduling-config.server");
  return { store: pgProposalStore, extract, openTitles: openTitlesFor(owner), tz: DEFAULT_TZ };
}

/** The ledger processor the correspondence ingest runs when correspondence.proposals is on. */
export async function makeProposalsProcessor(): Promise<ItemProcessor | null> {
  const cfg = proposalsConfig();
  if (!cfg) return null;
  const d = await deps(cfg.owner);
  if (cfg.correspondence.conversations === true) {
    // Needs-you judge (owner redirect 2026-11-14, flag correspondence.conversations): the model judges each email
    // conversation; the existing validators decide what is stored. Teams items keep the original processor.
    return needsYouJudgeProcessor({
      ...d,
      judge,
      owner: () => cfg.owner,
      mailbox: () => cfg.mailbox,
      log: (l) => console.log(l),
      needsYou: async () => {
        const { effectiveOwnerNames, ownerAddressSet } = await import("../correspondence/needs-you");
        const { loadFeedSent } = await import("../email/email-replies.server");
        const sent = await loadFeedSent(cfg.owner).catch(() => null);
        return { ownerAddresses: ownerAddressSet(cfg), ownerNames: effectiveOwnerNames(cfg), latestSent: sent ?? new Map(), sentKnown: !!sent && sent.size > 0 };
      },
    });
  }
  return proposalsProcessor({ ...d, owner: () => cfg.owner, mailbox: () => cfg.mailbox, log: (l) => console.log(l) });
}

let running: Promise<void> | null = null;

/**
 * Heartbeat entry (scheduler.server runDueScheduledJobs, started alongside Fireflies and the ingest):
 * Fireflies transcripts -> proposals, then the evening delivery. Never throws; zero work when OFF.
 */
export function runProposalsPass(): Promise<void> {
  const cfg = proposalsConfig();
  if (!cfg) return Promise.resolve();
  if (running) return running;
  running = (async () => {
    try {
      const d = await deps(cfg.owner);
      const { pgLedger } = await import("../correspondence/ledger.server");
      const owners = await scopeOf(cfg.owner, cfg.ownerLogins);
      // AC-R5.3 / AC-R9.3: minutes NEVER become proposals automatically. With meeting triage OFF the Fireflies
      // pass does not run at all (zero Fireflies, ledger and store calls); ON, each finished meeting's action
      // items are offered in ONE triage ping (Mine / For someone / Skip).
      if (meetingTriageOn(cfg) && process.env.FIREFLIES_API_KEY) {
        try {
          const ff = await import("../fireflies/fireflies.server");
          const store = await import("../fireflies/minutes-store.server");
          const mOwner = ff.minutesOwner();
          if (mOwner && owners.includes(mOwner)) {
            const r = await runMeetingTriage(cfg.owner, {
              store: d.store,
              tz: d.tz,
              ledger: pgLedger,
              maxAttempts: cfg.correspondence.maxAttempts,
              now: () => Date.now(),
              budgetMs: TRANSCRIPT_BUDGET_MS,
              // Read-only: meetings the minutes flow has FINISHED; the queue, lease, email and upload are untouched.
              listFinishedMeetings: async (): Promise<MeetingRef[]> => {
                const since = Date.now() - TRIAGE_LOOKBACK_DAYS * 86_400_000;
                return (await store.listRecentMeetings(mOwner, 20))
                  .filter((m) => !m.pending_email && !m.pending_onedrive && Date.parse(m.created_at) >= since)
                  .map((m) => ({ meetingId: m.meeting_id, title: m.title, meetingAt: m.meeting_at, contentHash: m.content_hash }));
              },
              fetchActionItems: async (id) => {
                try {
                  return actionItemsOf((await ff.fetchTranscript(id)).transcript.summary) ?? "";
                } catch {
                  return null; // needs_context: retried when the meeting changes, never a hot loop
                }
              },
              enqueue: async (turnId, payload) => {
                const { enqueueTurn } = await import("../tasks/turns.server");
                return enqueueTurn(turnId, PROPOSALS_HUDDLE, cfg.owner, payload);
              },
              run: async (turnId) => {
                const { runTurnById } = await import("../huddle.functions");
                await runTurnById(turnId);
              },
              log: (l) => console.log(l),
            });
            if (r.processed || r.failed || r.needsContext) {
              console.log(`[meeting-triage] processed=${r.processed} pinged=${r.pinged} rows=${r.rowsCreated} needs_context=${r.needsContext} failed=${r.failed}`);
            }
          }
        } catch (e) {
          console.error("[meeting-triage] pass failed", e instanceof Error ? e.name : "error");
        }
      }
      const out = await deliverEveningProposals(cfg.owner, owners, {
        store: d.store,
        tz: d.tz,
        deliverAt: proposalsDeliverAt(),
        now: () => Date.now(),
        workPending: () => pgLedger.hasDue(cfg.owner, ["email", "teams", "transcript"], cfg.correspondence.maxAttempts),
        enqueue: async (turnId, payload) => {
          const { enqueueTurn } = await import("../tasks/turns.server");
          return enqueueTurn(turnId, PROPOSALS_HUDDLE, cfg.owner, payload);
        },
        run: async (turnId) => {
          const { runTurnById } = await import("../huddle.functions");
          await runTurnById(turnId);
        },
      });
      if (out.delivered) console.log(`[proposals] evening checklist delivered count=${out.count}`);
    } catch (e) {
      console.error("[proposals] pass failed", e instanceof Error ? e.name : "error");
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Optional `correspondence.proposalsDeliverAt` ("HH:MM", owner zone) in the same server-only setting. The
 *  data layer's parser keeps only its own keys, so this one key is read here; anything invalid -> default. */
export function proposalsDeliverAt(raw = process.env.HUDDLE_ONEDRIVE_FEEDS): string | undefined {
  try {
    const v = (JSON.parse(String(raw ?? "")) as { correspondence?: { proposalsDeliverAt?: unknown } })?.correspondence?.proposalsDeliverAt;
    return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

// ── On request (build_checklist proposals:true) and the owner's buttons ─────────────────────────────

/** build_checklist proposals mode. `userEmail` is the caller's resolved journey email. */
export async function proposalChecklistForUser(userEmail: string): Promise<string> {
  const cfg = proposalsConfig();
  if (!cfg) {
    return JSON.stringify({ error: "not_enabled", message: "Task proposals are not switched on. Say so in one line." });
  }
  const owners = await scopeOf(userEmail);
  if (!owners.includes(cfg.owner) && !cfg.ownerLogins.some((l) => owners.includes(l.toLowerCase()))) {
    return proposalChecklistResult([]);
  }
  const { pgProposalStore } = await import("./proposals-store.server");
  const active = await pgProposalStore.listActive(owners);
  // OQ-9: an updated meeting's NEW items never ping again; they wait here, after the proposals, untriaged.
  const untriaged = meetingTriageOn(cfg) ? await pgProposalStore.listUntriaged(owners) : [];
  return proposalChecklistResult([...active, ...untriaged]);
}

/**
 * The meeting action-item queue for the preview report's third list ("Meeting action items for you").
 * `mine` per meeting is what that list shows; `forSomeone` rows are the owner's own tracking (text names only)
 * and are NOT "for you"; untriaged / skipped are counts. Null when triage is off (zero DB calls).
 */
export async function getMeetingActionQueue(ownerEmail: string): Promise<MeetingQueueReport | null> {
  const cfg = proposalsConfig();
  if (!meetingTriageOn(cfg)) return null;
  const owners = await scopeOf(ownerEmail, cfg!.ownerLogins);
  const { pgProposalStore } = await import("./proposals-store.server");
  return groupMeetingQueue(await pgProposalStore.listMeetingQueue(owners));
}

/** The caller's owner scope, or null when signed out. Ownership is enforced by every store query. */
export async function callerOwners(caller: { entra_object_id?: string; entra_email?: string } | undefined): Promise<string[] | null> {
  if (!caller?.entra_email) return null;
  const { resolveTaskEmail } = await import("../journey/identity");
  const email = (await resolveTaskEmail(caller).catch(() => undefined)) ?? caller.entra_email;
  return scopeOf(email, [caller.entra_email]);
}

export async function getProposalRows(caller: { entra_object_id?: string; entra_email?: string } | undefined, ids: string[]): Promise<ProposalRow[]> {
  if (!proposalsConfig()) return [];
  const owners = await callerOwners(caller);
  if (!owners) return [];
  const { pgProposalStore } = await import("./proposals-store.server");
  return pgProposalStore.getMany(owners, ids.slice(0, 500));
}

export async function actOnProposal(
  caller: { entra_object_id?: string; entra_email?: string } | undefined,
  id: string,
  action: "approve" | "complete" | "dismiss" | "edit" | "triage",
  title?: string,
  triage?: { choice: TriageChoice; name?: string },
  opts: { from?: "actions" } = {},
): Promise<ActionResult> {
  // The Actions view (2026-11-16) backs its rows with proposals under its OWN switch (the correspondence ingest +
  // the per-owner classify setting), so a row acted on from Actions does not need correspondence.proposals.
  // Loop-2 D5 (2026-11-17): `from` is CLIENT-supplied, so the bypass (and the bell settle) is honoured only when the
  // SERVER confirms this proposal backs an Actions row (a stored thread verdict points at it, or it is a meeting
  // triage row). Otherwise the call is treated exactly as one without `from`.
  const proposalsCfg = proposalsConfig();
  const actionsMod = opts.from === "actions" ? await import("../actions/actions.server") : null;
  const actionsCfg = actionsMod ? actionsMod.actionsConfig() : null;
  if (!proposalsCfg && !actionsCfg) return { ok: false, error: "Task proposals are not switched on." };
  const owners = await callerOwners(caller);
  if (!owners) return { ok: false, error: "Sign-in required." };
  const fromActions = !!(actionsMod && actionsCfg) && (await actionsMod.proposalBacksActionsRow(owners, actionsCfg.ownerLogins, id));
  const cfg = proposalsCfg ?? (fromActions ? actionsCfg : null);
  if (!cfg) return { ok: false, error: "Task proposals are not switched on." };
  if (action === "triage" && !fromActions && !meetingTriageOn(cfg)) return { ok: false, error: "Meeting triage is not switched on." };
  const { pgProposalStore: store } = await import("./proposals-store.server");
  if (action === "triage") return triageProposal(owners, id, triage?.choice as TriageChoice, triage?.name, store);
  if (action === "complete" || action === "dismiss") {
    const r = await decideProposal(owners, id, action === "complete" ? "completed" : "dismissed", store);
    // X-6 (owner-approved): Done / Dismiss in ACTIONS also settles the bell's row for the same item. The chat
    // checklist path (no `from`) is unchanged. Best-effort: the decision already stands.
    if (fromActions && r.ok && !r.alreadyDone) {
      await (await import("../actions/actions.server")).settleBellForProposal(owners, r.row.sources).catch(() => 0);
    }
    return r;
  }
  if (action === "edit") return editProposal(owners, id, title ?? "", store);
  return approveProposal(owners, id, { store, ...approveDepsFor(caller) });
}

/** The EXISTING approve I/O (board read + journey quick_create_task), factored out 2026-11-28 so the Outlook-label
 *  auto-task (lib/actions/label-autotask.ts) creates through the SAME deps and the SAME approveProposal
 *  (AC-actions-label-autotask AC-3.14: no second task writer). Behaviour unchanged. */
export function approveDepsFor(caller: { entra_object_id?: string; entra_email?: string } | undefined): Pick<import("./engine").ApproveDeps, "openTasks" | "createTask"> {
  return {
    openTasks: async () => {
      const { resolveTaskEmail } = await import("../journey/identity");
      const resolved = (await resolveTaskEmail(caller ?? {})) ?? caller?.entra_email ?? "";
      const { getTasksForUser } = await import("../tasks/tasks.server");
      // `description` (returned by the includeBlocked read) is carried through for the label auto-task's details step
      // (AC-actions-label-task-details M-7); approveProposal ignores it, so the manual approve is unchanged.
      return (await getTasksForUser(resolved, undefined, { includeBlocked: true })).map((t) => ({ id: t.id, title: t.title ?? "", description: typeof (t as { description?: unknown }).description === "string" ? ((t as { description?: string }).description as string) : null }));
    },
    // The EXISTING journey create: quick_create_task through the one journey chokepoint, as the voice and
    // text create paths do. journey owns scheduling and its own dedup; Huddle never inserts a task row.
    createTask: async (title, dueDate) => {
      const { invokeJourneyTool } = await import("../journey/proxy.functions");
      const { normalizeJourneyDate } = await import("../tasks/create-task-core");
      const date = normalizeJourneyDate(dueDate ?? undefined);
      const r = await invokeJourneyTool({
        toolName: "quick_create_task",
        args: date ? { title: title.slice(0, 160), date } : { title: title.slice(0, 160) },
        caller: caller ?? {},
        context: { source: "huddle", huddleId: PROPOSALS_HUDDLE, agentId: PROPOSALS_AGENT },
      });
      if (!r.ok) return { ok: false, error: "Couldn't add that task to your board." };
      try {
        const parsed = JSON.parse(r.output) as { tasks?: Array<{ id?: string }> };
        return { ok: true, taskId: typeof parsed.tasks?.[0]?.id === "string" ? parsed.tasks[0].id : null };
      } catch {
        return { ok: true, taskId: null };
      }
    },
  };
}

/** AC-actions-label-task-details section 4 (AC-B.1 / AC-B.16): the label auto-task's ONE kind of task edit -- journey's
 *  EXISTING update_task through the ONE journey chokepoint, with args EXACTLY {task_id, description} (no status, title,
 *  schedule, assignee or tags, AC-B.2). Kept OUT of approveDepsFor so the manual approve makes 0 update calls
 *  (AC-B.15). Resolves journey's own success flag; journey's error text is never returned or logged (AC-D.3). */
export function taskDescriptionWriterFor(caller: { entra_object_id?: string; entra_email?: string } | undefined): (taskId: string, description: string) => Promise<boolean> {
  return async (taskId, description) => {
    const { invokeJourneyTool } = await import("../journey/proxy.functions");
    const r = await invokeJourneyTool({
      toolName: "update_task",
      args: { task_id: taskId, description },
      caller: caller ?? {},
      context: { source: "huddle", huddleId: PROPOSALS_HUDDLE, agentId: PROPOSALS_AGENT },
    });
    return r.ok === true;
  };
}

/** Pure (VERIFY-1 #2 / #3): journey get_tasks output -> the description of task `taskId`, or null when that task is not
 *  in the output or the output does not parse. `{description: null}` = the task was found and has no description. */
export function taskDescriptionFromGetTasks(output: string, taskId: string): { description: string | null } | null {
  try {
    const parsed = JSON.parse(output) as { tasks?: Array<{ id?: unknown; description?: unknown }> } | null;
    const tasks = Array.isArray(parsed?.tasks) ? parsed!.tasks : [];
    const t = tasks.find((x) => x && x.id === taskId);
    if (!t) return null;
    return { description: typeof t.description === "string" ? t.description : null };
  } catch {
    return null;
  }
}

/** VERIFY-1 #2 / #3 (Q-2 always keep): the label auto-task's read of journey's CURRENT (canonical) description of ONE
 *  task, through journey's EXISTING get_tasks title search (status-agnostic, newest first, 50 rows) and the ONE journey
 *  chokepoint -- never the mirror. null = not readable this pass (call failed, or the id is not in the search result);
 *  the caller then writes nothing. Read-only: no journey state changes. journey's text is never logged. */
export function taskDescriptionReaderFor(caller: { entra_object_id?: string; entra_email?: string } | undefined): (taskId: string, title: string) => Promise<{ description: string | null } | null> {
  return async (taskId, title) => {
    const query = String(title ?? "").trim();
    if (!taskId || !query) return null;
    const { invokeJourneyTool } = await import("../journey/proxy.functions");
    const r = await invokeJourneyTool({
      toolName: "get_tasks",
      args: { query: query.slice(0, 160) },
      caller: caller ?? {},
      context: { source: "huddle", huddleId: PROPOSALS_HUDDLE, agentId: PROPOSALS_AGENT },
    });
    if (r.ok !== true || typeof r.output !== "string") return null;
    return taskDescriptionFromGetTasks(r.output, taskId);
  };
}
