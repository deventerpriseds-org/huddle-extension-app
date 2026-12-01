// WHAT:          Red-team probes (FAILING on cb9277fc) against the queued, resumable meeting ingest
//                (src/features/huddle/lib/trinnex/meeting-ingest.server.ts + memory.server.ts ingestTrinnexSource).
// WHY:           Tier 1 pre-PR red-team pass, docs/qc-evidence/REDTEAM-trinnex-memory-v2.md (rows RT-Q*).
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      Run: bun test scripts/redteam-v2/queue.test.ts. Fakes only (fake-store.ts, fake clock); no DB, no model.
// THIS REPO IS PUBLIC: invented names and content only.
import { test, expect, mock } from "bun:test";

const SRC = `${import.meta.dir}/../../src/features/huddle/lib`;
mock.module(require.resolve(`${SRC}/db/shared-pool.server.ts`), () => ({
  SHARED_POOL_MAX: 8,
  TRINNEX_POOL_MAX: 2,
  getSharedPool: () => ({ query: async () => ({ rows: [] }) }),
  trinnexPgConfigured: () => true,
  getTrinnexPool: () => {
    throw new Error("real Trinnex pool must never be reached in tests");
  },
}));
process.env.AZURE_PG_URL = "postgresql://fake:fake@localhost:5432/fake";

const mem = await import(`${SRC}/trinnex/memory.server.ts`);
const W = await import(`${SRC}/trinnex/meeting-ingest.server.ts`);
const FX = await import("../fixtures/trinnex-v2/meetings");
const { createFakeTrinnexStore } = await import("../fixtures/trinnex-v2/fake-store");

const OWNER = "test-owner@example.com";
const MID = "ff-rt-q";
const SOURCE = `trinnex:meeting:${MID}`;

// ── RT-Q1 (AC-W24 / AC-W26): an action-item copy that FAILED is recorded as done ──────────────────────────────────
// runMeetingIngest finishes with payload.actionsHash even when r.actions.failure is set (meeting-ingest.server.ts:122),
// and syncChangedMeetingActions skips a meeting whose stored hash equals the queue's (meeting-ingest.server.ts:338).
// So the records that were not written (and the stale ones already deleted) are never re-copied: memory holds fewer
// action items than the queue until the queue happens to change again.
test("RT-Q1 a failed action-item copy does not store the queue fingerprint (so the heartbeat re-syncs it)", async () => {
  const finishes: Array<{ state: string; error: string | null; hash: string | null }> = [];
  const deps: any = {
    load: async () => ({
      ingest: { sourceId: MID, sourceKind: "meeting", title: "Test-Sync", date: null, participants: [], segments: [], ownerEmail: OWNER },
      actions: [{ proposalId: "prop-1" }],
      actionsHash: "1:abc",
    }),
    ingest: async () => ({ chunks: 3, facts: 0, factsFailure: null, digestFailure: null, digests: 1, actions: { added: 0, removed: 2, failure: "429 insufficient_quota" } }),
    removeMemory: async () => {},
    isCurrent: async () => true,
    markStarted: async () => {},
    progress: async () => {},
    finish: async (_id: string, _g: number, state: string, error: string | null, hash: string | null) => {
      finishes.push({ state, error, hash });
    },
  };
  const r = await W.runMeetingIngest({ meetingId: MID, ownerEmail: OWNER, generation: 1, startedGeneration: null }, deps, () => () => {});
  expect(r.outcome).toBe("ingested");
  expect(finishes[0].error).toContain("actions:429 insufficient_quota");
  // The fingerprint must NOT claim the copy is in sync when it failed.
  expect(finishes[0].hash).toBeNull();
});

// ── RT-Q2 (AC-W38 / AC-W44): the digest step is NOT resumable ───────────────────────────────────────────────────────
// Every passage/fact step checkpoints, but the digest is one call over the whole transcript (DIGEST_TIMEOUT_MS = 120 s,
// memory.server.ts:176). A run that only re-reaches the digest makes no progress() call (memory.server.ts:543-552), so
// when the heartbeat's cut-off is shorter than the digest call, every run is killed in the digest step, attempts are
// never reset, and after 5 runs the meeting is Failed although every passage and fact is stored.
test("RT-Q2 a meeting whose digest call outlasts one heartbeat still ends ingested (not Failed)", async () => {
  const st = createFakeTrinnexStore();
  const segs = FX.M1_SEGMENTS;
  const CUT = 40_000;
  const DIGEST_MS = 60_000; // a 462-line minutes call on the Luna tier; the module allows up to 120 s
  let clock = 0;
  let inv = { start: 0, killed: false };
  const guard = () => {
    if (inv.killed) throw new Error("process gone");
    if (clock - inv.start > CUT) {
      inv.killed = true;
      throw new Error("process gone");
    }
  };
  const tick = (ms: number) => {
    guard();
    clock += ms;
  };
  const gp = { query: async (sql: string, p?: any[]) => { guard(); return st.pool.query(sql, p); } };
  mem.__setTrinnexDepsForTest({
    getPool: () => gp,
    configured: () => true,
    embed: async () => { tick(3000); return [0.1, 0.2, 0.3]; },
    extractTriples: async () => { tick(3000); return { triples: [], failureKind: null }; },
    generateDigest: async () => { tick(DIGEST_MS); return { text: FX.fakeMinutes({ decisions: ["Option B for the rollout [12:04]"] }) }; },
    reportFailure: async () => {},
    liveSources: async (_o: string, keys: string[]) => ({ live: new Set(keys), removingSince: new Map(), meetingsChecked: true }),
  });
  const row = { generation: 1, started: null as number | null, attempts: 0, lease: null as number | null, state: "queued", error: null as string | null };
  const claim = () => {
    if (["queued", "ingesting"].includes(row.state) && row.attempts >= W.MEETING_INGEST_MAX_ATTEMPTS && (row.lease === null || row.lease < clock)) {
      row.state = "failed";
      if (!row.error?.startsWith("ingest_failed:")) row.error = "ingest_failed:attempts_exhausted";
    }
    if (!["queued", "ingesting"].includes(row.state) || row.attempts >= W.MEETING_INGEST_MAX_ATTEMPTS) return null;
    if (row.lease !== null && row.lease >= clock) return null;
    row.lease = clock + 180_000;
    row.attempts++;
    row.state = "ingesting";
    return { meetingId: MID, ownerEmail: OWNER, generation: row.generation, startedGeneration: row.started };
  };
  const deps: any = {
    load: async () => { guard(); return { ingest: { sourceId: MID, sourceKind: "meeting", title: "Test-Long", date: "2026-11-12T15:00:00Z", participants: [], segments: segs, ownerEmail: OWNER, digest: true, actionItems: [] }, actions: [], actionsHash: "0:x" }; },
    ingest: (input: any) => mem.ingestTrinnexSource(input),
    removeMemory: (id: string, o: string) => mem.deleteTrinnexSource(id, o),
    isCurrent: async () => { guard(); return true; },
    markStarted: async (_i: string, g: number) => { guard(); row.started = g; },
    progress: async () => { guard(); if (row.lease !== null) { row.attempts = 0; row.lease = clock + 180_000; } },
    finish: async (_i: string, _g: number, state: string, error: string | null) => { guard(); row.state = state; row.error = error; },
    now: () => clock,
  };
  for (let i = 0; i < 60 && ["queued", "ingesting"].includes(row.state); i++) {
    const m = claim();
    if (m) {
      inv = { start: clock, killed: false };
      await W.runMeetingIngest(m, deps, () => () => {}).catch(() => {});
      if (!inv.killed) row.lease = null;
      inv = { start: clock, killed: false };
    }
    clock += 60_000;
  }
  // Every passage IS stored (the passages/facts phase is resumable) ...
  expect(st.of(SOURCE, "transcript").length).toBe(segs.length);
  // ... but the meeting must not end Failed because one single step is longer than a heartbeat.
  expect(row.state).toBe("ingested");
});
