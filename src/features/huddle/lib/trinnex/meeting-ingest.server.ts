// WHAT:          The QUEUED, resumable Trinnex meeting ingest (memory v2, section G): "Save and add to Trinnex memory" only
//                enqueues (a new generation on the meeting row); the existing once-a-minute heartbeat claims the meeting
//                under its OWN lease, ingests it in resumable steps (passages, work facts, digest, action items), and
//                ends it `ingested` or, after MEETING_INGEST_MAX_ATTEMPTS runs in a row that made no progress, `failed`
//                with a kind and a Retry. The same heartbeat re-syncs a meeting's action items when the queue changed.
// WHY:           A 36-minute, 462-line meeting failed INLINE inside the save request on 2026-12-01 (.claude/memory.md);
//                AC-T16 (queued ingest) was never built. AC-W36..W44, AC-W26, docs/qc-evidence/AC-trinnex-memory-v2.md.
// SUPERSEDES:    the inline ingest in meetings.server.ts saveMeeting (step 4), which now only enqueues.
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/trinnex-memory-v2.test.ts (G rows); docs/qc-evidence/BUILD-trinnex-memory-v2.md chunk 5.
//
// EXTENDS, never duplicates: the lease renewal is library.server startLeaseRenewal (the Library worker's own), the stop
// check is the memory lane's `shouldStop` (checked before every write; a stop deletes what the run wrote), the ingest is
// memory.server ingestTrinnexSource, and the action items come from proposals-store listMeetingQueue.
// LEASE: its OWN columns (trinnex_lease_until, trinnex_attempts). The Fireflies MINUTES worker's lease_until / attempts /
// next_attempt_at are never read or written here (AC-W43).
// LOGGING (AC-C4 / AC-W49): ids, counts, step names and error kinds only.
import type { TrinnexIngestInput, TrinnexIngestResult } from "./memory.server";
import type { ActionRecord } from "./action-items";

/** Runs in a row that made NO progress before a meeting ingest is a visible failure (AC-W39). */
export const MEETING_INGEST_MAX_ATTEMPTS = 5;
/** A run that made progress resets its attempts at most this often (one UPDATE per window, not per passage). */
export const PROGRESS_WRITE_MS = 20_000;

export interface ClaimedMeeting {
  meetingId: string;
  /** The owner key memory rows are stamped with (the one the save resolved; search filters on it). */
  ownerEmail: string;
  generation: number;
  /** The generation whose first run already replaced the source (null = none yet): equal -> RESUME. */
  startedGeneration: number | null;
}

export interface MeetingPayload {
  ingest: Omit<TrinnexIngestInput, "shouldStop" | "onProgress" | "resume" | "checkpoints">;
  actions: ActionRecord[];
  actionsHash: string;
}

export interface MeetingQueueDeps {
  /** Read the meeting and build the ingest input (segments from the CURRENT speaker map, title, owners' queue rows).
   *  Null = the meeting row is gone. */
  load(m: ClaimedMeeting): Promise<MeetingPayload | null>;
  ingest(input: TrinnexIngestInput): Promise<TrinnexIngestResult>;
  removeMemory(meetingId: string, ownerEmail: string): Promise<unknown>;
  /** The meeting row still exists AND its generation is still `generation` (no newer save, not deleted). */
  isCurrent(meetingId: string, generation: number): Promise<boolean>;
  markStarted(meetingId: string, generation: number): Promise<void>;
  /** A run made progress: attempts back to 0 (so a long meeting is never "failed" for being long). */
  progress(meetingId: string, generation: number): Promise<void>;
  /** Terminal write for this generation only (a newer save wins). `actionsHash` is STORED as given: null clears it
   *  (RT-Q1: a failed or not-yet-made copy is never "in sync"). */
  finish(meetingId: string, generation: number, state: "ingested" | "queued", error: string | null, actionsHash: string | null): Promise<void>;
  renewLease?(meetingId: string): Promise<void>;
  every?(ms: number, fn: () => void): () => void;
  now?(): number;
}

export type MeetingRunOutcome = "ingested" | "cancelled" | "gone" | "error";

/** Pure: the stored trinnex_error for a finished ingest ("facts:<kind>|digest:<kind>|actions:<kind>"), or null. */
export function memoryNotices(r: Pick<TrinnexIngestResult, "factsFailure" | "digestFailure" | "actions">): string | null {
  const parts = [
    r.factsFailure ? `facts:${r.factsFailure}` : null,
    r.digestFailure ? `digest:${r.digestFailure}` : null,
    r.actions?.failure ? `actions:${r.actions.failure}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join("|").slice(0, 200) : null;
}

/** Pure (fix round 2, VQ1): may this run's queue fingerprint be stored as "in sync"? Only when the copy RAN without
 *  a failure, or there were no action items to copy. Fail closed: no result = not in sync. */
export function actionsInSync(r: Pick<TrinnexIngestResult, "actions">, queued: number): boolean {
  if (r.actions) return !r.actions.failure;
  return queued === 0;
}

/** Pure: a run's failure KIND (never message text): a TrinnexEmbedError kind, an error code or class, else "error". */
export function runFailKind(e: unknown): string {
  const k = (e as { kind?: unknown })?.kind;
  if (typeof k === "string" && /^[a-z0-9_ ]{1,64}$/i.test(k)) return k;
  const c = (e as { code?: unknown })?.code;
  if (typeof c === "string" && /^[A-Za-z0-9_]{2,32}$/.test(c)) return c;
  const n = (e as { name?: unknown })?.name;
  if (typeof n === "string" && n !== "Error" && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(n)) return n;
  return "error";
}

/**
 * Run ONE claimed meeting (the caller claimed it under the lease and releases it afterwards). A new generation first
 * replaces the source; a later run of the same generation RESUMES (AC-W38). Before every write the memory lane asks
 * whether this generation is still current (a newer save or a deleted row stops it and removes what it wrote,
 * AC-W41/W42). A thrown run records its kind and stays queued; its attempts count toward MEETING_INGEST_MAX_ATTEMPTS
 * unless it made progress.
 */
export async function runMeetingIngest(m: ClaimedMeeting, deps: MeetingQueueDeps, startLeaseRenewal: (id: string, renew: MeetingQueueDeps["renewLease"], every: MeetingQueueDeps["every"]) => () => void): Promise<{ outcome: MeetingRunOutcome; kind?: string }> {
  const stopRenewing = startLeaseRenewal(m.meetingId, deps.renewLease, deps.every);
  const now = deps.now ?? Date.now;
  try {
    const payload = await deps.load(m);
    if (!payload) {
      // The meeting row is gone: nothing of it may stay in memory (the sweeper is the backstop).
      await deps.removeMemory(m.meetingId, m.ownerEmail);
      console.info(`[trinnex-meeting-ingest] gone meeting=${m.meetingId}`);
      return { outcome: "gone" };
    }
    if (!(await deps.isCurrent(m.meetingId, m.generation))) return { outcome: "cancelled" };
    if (m.startedGeneration !== m.generation) {
      // A NEW generation (a save or a Retry): replace the source, then remember that this generation has started.
      await deps.removeMemory(m.meetingId, m.ownerEmail);
      await deps.markStarted(m.meetingId, m.generation);
    }
    let lastProgress = 0;
    const r = await deps.ingest({
      ...payload.ingest,
      resume: true,
      checkpoints: true,
      shouldStop: async () => !(await deps.isCurrent(m.meetingId, m.generation)),
      onProgress: async () => {
        if (now() - lastProgress < PROGRESS_WRITE_MS) return;
        lastProgress = now();
        await deps.progress(m.meetingId, m.generation);
      },
    });
    if (r.cancelled) {
      console.info(`[trinnex-meeting-ingest] cancelled meeting=${m.meetingId}`);
      return { outcome: "cancelled" };
    }
    // Fix round 1 (RT-Q1) + round 2 (VQ1): the queue fingerprint is stored ONLY on affirmative evidence that the copy
    // happened (a result with no failure), or when there was nothing to copy. A run that skipped the copy (0 passages:
    // memory.server copies actions only after a passage is written) or failed it stores null, so the heartbeat re-sync
    // (which skips a meeting whose stored fingerprint equals the queue's) copies them on its next tick.
    await deps.finish(m.meetingId, m.generation, "ingested", memoryNotices(r), actionsInSync(r, payload.actions.length) ? payload.actionsHash : null);
    console.info(
      `[trinnex-meeting-ingest] ingested meeting=${m.meetingId} passages=${r.chunks} facts=${r.facts} digests=${r.digests ?? 0} actions=${payload.actions.length}`,
    );
    return { outcome: "ingested" };
  } catch (e) {
    const kind = runFailKind(e);
    console.error(`[trinnex-meeting-ingest] run failed meeting=${m.meetingId} kind=${kind}`);
    try {
      await deps.finish(m.meetingId, m.generation, "queued", `ingest_failed:${kind}`.slice(0, 80), null);
    } catch {
      /* the attempt is still counted by the claim; the row stays claimable after its lease */
    }
    return { outcome: "error", kind };
  } finally {
    stopRenewing();
  }
}

// ── live bindings (main DB: chat.fireflies_meetings; Trinnex DB through memory.server) ───────────────────────────

/** The columns this queue owns on chat.fireflies_meetings. Added by minutes-store BOOTSTRAP_SQL. */
export const MEETING_QUEUE_COLUMNS = ["trinnex_generation", "trinnex_started_generation", "trinnex_attempts", "trinnex_lease_until", "trinnex_owner", "trinnex_actions_hash"] as const;

async function pool() {
  const { getSharedPool } = await import("../db/shared-pool.server");
  return getSharedPool();
}

/** AC-W39: a queued meeting whose runs keep failing becomes a visible failure (kind kept), never "queued" forever. */
const EXHAUST_SQL = `UPDATE chat.fireflies_meetings
    SET trinnex_state = 'failed',
        trinnex_error = CASE WHEN trinnex_error LIKE 'ingest_failed:%' THEN trinnex_error ELSE 'ingest_failed:attempts_exhausted' END,
        updated_at = now()
  WHERE trinnex_state IN ('queued','ingesting') AND trinnex_attempts >= $1
    AND (trinnex_lease_until IS NULL OR trinnex_lease_until < now())`;

const CLAIM_SQL = `UPDATE chat.fireflies_meetings
    SET trinnex_lease_until = now() + interval '3 minutes', trinnex_attempts = trinnex_attempts + 1,
        trinnex_state = 'ingesting', updated_at = now()
  WHERE meeting_id = (
    SELECT meeting_id FROM chat.fireflies_meetings
     WHERE trinnex_state IN ('queued','ingesting') AND trinnex_attempts < $1
       AND (trinnex_lease_until IS NULL OR trinnex_lease_until < now())
     ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING meeting_id, COALESCE(trinnex_owner, owner_email) AS owner, trinnex_generation, trinnex_started_generation`;

async function claimMeeting(): Promise<ClaimedMeeting | null> {
  const p = await pool();
  await p.query(EXHAUST_SQL, [MEETING_INGEST_MAX_ATTEMPTS]);
  const r = await p.query(CLAIM_SQL, [MEETING_INGEST_MAX_ATTEMPTS]);
  const row = r.rows[0] as { meeting_id: string; owner: string; trinnex_generation: string | number; trinnex_started_generation: string | number | null } | undefined;
  if (!row) return null;
  return {
    meetingId: row.meeting_id,
    ownerEmail: String(row.owner ?? "").toLowerCase(),
    generation: Number(row.trinnex_generation),
    startedGeneration: row.trinnex_started_generation == null ? null : Number(row.trinnex_started_generation),
  };
}

async function ownerAliases(owner: string): Promise<string[]> {
  try {
    const { resolveScopeByEmail } = await import("../identity/identity.server");
    const { emails } = await resolveScopeByEmail(owner);
    return [...new Set([owner, ...emails.map((e) => e.trim().toLowerCase())].filter(Boolean))];
  } catch {
    return [owner];
  }
}

type QueueRows = Awaited<ReturnType<(typeof import("../proposals/proposals-store.server"))["pgProposalStore"]["listMeetingQueue"]>>;
/** One read of the owner's proposals queue. `complete` is false when the read hit MEETING_QUEUE_LIMIT (RT-N1): the
 *  NEWEST meetings' rows may then be missing. */
interface QueueRead {
  rows: QueueRows;
  complete: boolean;
}
async function readQueue(owners: string[]): Promise<QueueRead> {
  const [{ pgProposalStore }, { MEETING_QUEUE_LIMIT }] = await Promise.all([import("../proposals/proposals-store.server"), import("../proposals/meeting-triage")]);
  const rows = await pgProposalStore.listMeetingQueue(owners);
  const complete = rows.length < MEETING_QUEUE_LIMIT;
  if (!complete) console.warn(`[trinnex-meeting-ingest] action queue read hit its limit rows=${rows.length}`);
  return { rows, complete };
}

/** A queue read -> this meeting's action records + fingerprint (action-items.ts, the one copy rule), and, for an
 *  INCOMPLETE read, the proposal ids the read saw for this meeting (RT-N1: the copy deletes nothing else). */
async function actionsFrom(
  meetingId: string,
  q: QueueRead,
  ownerEmail: string,
): Promise<{ actions: ActionRecord[]; actionsHash: string; knownIds: string[] | null }> {
  const [ai, { ownerDisplayName }] = await Promise.all([import("./action-items"), import("./meetings.server")]);
  const actions = ai.actionRecordsFor(meetingId, q.rows, ownerDisplayName(ownerEmail));
  const knownIds = q.complete ? null : q.rows.filter((r) => r.meetingId === meetingId).map((r) => r.id);
  return { actions, actionsHash: ai.actionsFingerprint(actions), knownIds };
}

async function loadMeeting(m: ClaimedMeeting): Promise<MeetingPayload | null> {
  const p = await pool();
  const r = await p.query(
    `SELECT meeting_id, title, display_title, series, participants, speaker_map, meeting_at, title_with_participants
       FROM chat.fireflies_meetings WHERE meeting_id = $1`,
    [m.meetingId],
  );
  const row = r.rows[0] as
    | { title: string | null; display_title: string | null; series: string | null; participants: string[] | null; speaker_map: Record<string, string> | null; meeting_at: Date | string | null; title_with_participants: boolean }
    | undefined;
  if (!row) return null;
  const owners = await ownerAliases(m.ownerEmail);
  const core = await import("./meeting-triage-core");
  const t = await p.query(
    `SELECT content FROM chat.correspondence_ledger WHERE source = 'transcript' AND source_item_id = $1 AND owner_email = ANY($2::text[]) LIMIT 1`,
    [m.meetingId, owners],
  );
  const content = (t.rows[0] as { content?: { sentences?: unknown[] } } | undefined)?.content;
  const sentences = (Array.isArray(content?.sentences) ? content!.sentences : []) as Parameters<typeof core.segmentsFor>[0];
  const map = core.cleanSpeakerMap(row.speaker_map ?? {}, Object.keys(row.speaker_map ?? {}));
  const participants = row.participants ?? [];
  const base = row.display_title || row.title || "Untitled meeting";
  const { actions, actionsHash, knownIds } = await actionsFrom(m.meetingId, await readQueue(owners), m.ownerEmail);
  return {
    ingest: {
      sourceId: m.meetingId,
      sourceKind: "meeting",
      title: core.fullTitle(base, participants, !!row.title_with_participants),
      firefliesTitle: row.title ?? null,
      date: row.meeting_at == null ? null : row.meeting_at instanceof Date ? row.meeting_at.toISOString() : String(row.meeting_at),
      series: row.series,
      participants,
      segments: core.segmentsFor(sentences, map).map((x) => ({ text: x.text, speaker: x.speaker, speakerLabel: x.speakerLabel, at: x.at })),
      ownerEmail: m.ownerEmail,
      digest: true,
      actionItems: actions,
      actionKnownIds: knownIds,
    },
    actions,
    actionsHash,
  };
}

async function liveMeetingDeps(): Promise<MeetingQueueDeps> {
  const mem = await import("./memory.server");
  const p = await pool();
  return {
    load: loadMeeting,
    ingest: (input) => mem.ingestTrinnexSource(input),
    removeMemory: (id, owner) => mem.deleteTrinnexSource(id, owner),
    isCurrent: async (id, gen) => {
      const r = await p.query(`SELECT 1 FROM chat.fireflies_meetings WHERE meeting_id = $1 AND trinnex_generation = $2`, [id, gen]);
      return r.rows.length > 0;
    },
    markStarted: async (id, gen) => {
      await p.query(`UPDATE chat.fireflies_meetings SET trinnex_started_generation = $2 WHERE meeting_id = $1 AND trinnex_generation = $2`, [id, gen]);
    },
    progress: async (id, gen) => {
      await p.query(
        `UPDATE chat.fireflies_meetings SET trinnex_attempts = 0, trinnex_lease_until = now() + interval '3 minutes'
          WHERE meeting_id = $1 AND trinnex_generation = $2 AND trinnex_lease_until IS NOT NULL`,
        [id, gen],
      );
    },
    finish: async (id, gen, state, error, hash) => {
      await p.query(
        `UPDATE chat.fireflies_meetings SET trinnex_state = $3, trinnex_error = $4,
            trinnex_actions_hash = $5, updated_at = now()
          WHERE meeting_id = $1 AND trinnex_generation = $2`,
        [id, gen, state, error, hash],
      );
    },
    renewLease: async (id) => {
      await p.query(`UPDATE chat.fireflies_meetings SET trinnex_lease_until = now() + interval '3 minutes' WHERE meeting_id = $1 AND trinnex_lease_until IS NOT NULL`, [id]);
    },
  };
}

/** Heartbeat entry (scheduler.server): run up to `limit` queued meetings, then re-sync changed action items. Never
 *  throws. Off (zero work) while the Trinnex DB is not configured. */
export async function processDueMeetingIngests(limit = 1): Promise<number> {
  if (!process.env.AZURE_PG_URL) return 0;
  let done = 0;
  try {
    const mem = await import("./memory.server");
    if (!mem.trinnexConfigured()) return 0;
    const { ensureMinutesSchema } = await import("../fireflies/minutes-store.server");
    await ensureMinutesSchema();
    const { startLeaseRenewal } = await import("./library.server");
    const deps = await liveMeetingDeps();
    const p = await pool();
    for (let i = 0; i < limit; i++) {
      const m = await claimMeeting();
      if (!m) break;
      try {
        await runMeetingIngest(m, deps, startLeaseRenewal);
        done++;
      } finally {
        await p.query(`UPDATE chat.fireflies_meetings SET trinnex_lease_until = NULL WHERE meeting_id = $1`, [m.meetingId]).catch(() => {});
      }
    }
    await syncChangedMeetingActions();
  } catch (e) {
    console.error(`[trinnex-meeting-ingest] heartbeat failed kind=${runFailKind(e)}`);
  }
  return done;
}

/**
 * AC-W26: for ingested meetings, re-copy the action items when the proposals queue changed since the last copy (the
 * fingerprint differs). Fix round 1 (RT-Q3): EVERY ingested meeting is compared (nothing in the proposals lane bumps
 * the meeting row's updated_at, so a recency window missed older meetings forever); the comparison is pure, from ONE
 * queue read per owner. Bounded: at most `max` meetings re-copied per tick. Never throws.
 */
export async function syncChangedMeetingActions(max = 20): Promise<number> {
  let synced = 0;
  // Fix round 2 (VQ2): one meeting's (or one owner's) THROWN copy is counted and logged by kind, and the loop moves on;
  // round 1 had one try around the whole loop, so a single persistent throw stopped every later meeting, every tick.
  let failed = 0;
  const failKinds = new Set<string>();
  const noteFailure = (e: unknown) => {
    failed++;
    failKinds.add(runFailKind(e));
  };
  try {
    const p = await pool();
    const r = await p.query(
      `SELECT meeting_id, COALESCE(trinnex_owner, owner_email) AS owner, trinnex_actions_hash, title, display_title, series,
              participants, meeting_at, title_with_participants
         FROM chat.fireflies_meetings
        WHERE trinnex_state = 'ingested' AND (trinnex_lease_until IS NULL OR trinnex_lease_until < now())
        ORDER BY updated_at DESC`,
    );
    const rows = r.rows as Array<{ meeting_id: string; owner: string; trinnex_actions_hash: string | null; title: string | null; display_title: string | null; series: string | null; participants: string[] | null; meeting_at: Date | string | null; title_with_participants: boolean }>;
    if (!rows.length) return 0;
    const mem = await import("./memory.server");
    const core = await import("./meeting-triage-core");
    const byOwner = new Map<string, typeof rows>();
    for (const row of rows) byOwner.set(String(row.owner).toLowerCase(), [...(byOwner.get(String(row.owner).toLowerCase()) ?? []), row]);
    for (const [owner, list] of byOwner) {
      let q: Awaited<ReturnType<typeof readQueue>>;
      try {
        q = await readQueue(await ownerAliases(owner));
      } catch (e) {
        noteFailure(e);
        continue;
      }
      for (const row of list) {
        if (synced >= max) break;
        try {
          const { actions, actionsHash, knownIds } = await actionsFrom(row.meeting_id, q, owner);
          if (actionsHash === row.trinnex_actions_hash) continue;
          const participants = row.participants ?? [];
          const res = await mem.syncTrinnexActionItems(
            {
              sourceId: row.meeting_id,
              ownerEmail: owner,
              title: core.fullTitle(row.display_title || row.title || "Untitled meeting", participants, !!row.title_with_participants),
              firefliesTitle: row.title,
              date: row.meeting_at == null ? null : row.meeting_at instanceof Date ? row.meeting_at.toISOString() : String(row.meeting_at),
              series: row.series,
              participants,
            },
            actions,
            undefined,
            { knownProposalIds: knownIds },
          );
          if (res !== "cancelled" && !res.failure) {
            await p.query(`UPDATE chat.fireflies_meetings SET trinnex_actions_hash = $2 WHERE meeting_id = $1 AND trinnex_state = 'ingested'`, [row.meeting_id, actionsHash]);
            synced++;
          } else if (res !== "cancelled" && res.failure) {
            failed++;
            failKinds.add(res.failure);
          }
        } catch (e) {
          noteFailure(e);
        }
      }
      if (synced >= max) break;
    }
  } catch (e) {
    noteFailure(e);
  }
  if (failed) console.error(`[trinnex-meeting-ingest] action sync failures=${failed} kinds=${[...failKinds].join(",").slice(0, 200)}`);
  return synced;
}
