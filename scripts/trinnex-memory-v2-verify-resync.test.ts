// WHAT:          Tier 1 offline guards for the AC-W26 heartbeat re-sync of copied action items (syncChangedMeetingActions):
//                one meeting's (or one owner's) THROWN copy must not stop the others; a RETURNED failure is not fingerprinted.
//                Verifier loop 1 rows VQ2/VQ3 (moved verbatim from scripts/verify-v2/action-resync.test.ts) plus round-2
//                builder rows R2-Q2..Q4.
// WHY:           VQ2: round 1 had one try around the whole loop, so a single persistent throw stopped every later meeting
//                on every tick. A separate file because these rows mock memory.server.ts process-wide, which the real-
//                ingest rows in scripts/trinnex-memory-v2-verify.test.ts cannot share (same split as the round-1
//                -redteam-resync file).
// SUPERSEDES:    scripts/verify-v2/action-resync.test.ts (removed). SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      Run: bun test scripts/trinnex-memory-v2-verify-resync.test.ts (scripts/trinnex-all-suites.sh runs it).
//                docs/qc-evidence/BUILD-trinnex-memory-v2.md "Fix round 2 (verifier loop 1)".
// THIS REPO IS PUBLIC: invented names and content only.
import { test as bunTest, expect, mock } from "bun:test";

const test = (name: string, fn: () => Promise<void> | void) =>
  bunTest(name, async () => {
    try {
      await fn();
    } catch (e) {
      console.log(`FAIL ${name}`);
      throw e;
    }
  });

const SRC = `${import.meta.dir}/../src/features/huddle/lib`;
const R = (p: string) => require.resolve(`${SRC}/${p}`);
const OWNER = "test-verifier@example.com";

// Two ingested meetings, both changed since their last copy. NEWER = most recently updated (first in the scan).
const meetings = [
  { meeting_id: "ff-v-newer", owner: OWNER, trinnex_actions_hash: "stale-a", title: "Test-A", display_title: null, series: null, participants: [], meeting_at: null, title_with_participants: false },
  { meeting_id: "ff-v-older", owner: OWNER, trinnex_actions_hash: "stale-b", title: "Test-B", display_title: null, series: null, participants: [], meeting_at: null, title_with_participants: false },
];
const queueRows = [
  { id: "prop-v1", meetingId: "ff-v-newer", state: "proposed", title: "Test-Send the harbor deck", evidence: "Test-Send the harbor deck", assignee: null },
  { id: "prop-v2", meetingId: "ff-v-older", state: "delegated", title: "Test-Book the quarry review", evidence: "Test-Book the quarry review", assignee: "Casey Fold" },
];
let newerBehaviour: "throw" | "fail" = "throw";
// Round-2 harness additions (VQ2/VQ3 unchanged): fingerprint UPDATEs are recorded; an owner in `queueThrows` has a
// queue read that throws.
const hashUpdates: Array<[string, string]> = [];
const queueThrows = new Set<string>();
const synced: string[] = [];
mock.module(R("db/shared-pool.server.ts"), () => ({
  SHARED_POOL_MAX: 8,
  TRINNEX_POOL_MAX: 2,
  trinnexPgConfigured: () => true,
  getTrinnexPool: () => ({ query: async () => ({ rows: [] }) }),
  getSharedPool: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ");
      if (s.includes("SET trinnex_actions_hash")) hashUpdates.push([String(params[0]), String(params[1])]);
      if (s.includes("FROM chat.fireflies_meetings WHERE trinnex_state = 'ingested'")) return { rows: meetings };
      return { rows: [] };
    },
  }),
}));
mock.module(R("identity/identity.server.ts"), () => ({ resolveScopeByEmail: async (email: string) => ({ emails: [email] }) }));
mock.module(R("proposals/proposals-store.server.ts"), () => ({
  pgProposalStore: {
    listMeetingQueue: async (owners: string[]) => {
      if (owners.some((o) => queueThrows.has(o))) throw Object.assign(new Error("queue read failed"), { code: "08006" });
      return queueRows;
    },
  },
}));
mock.module(R("trinnex/meetings.server.ts"), () => ({ ownerDisplayName: () => "Test" }));
mock.module(R("trinnex/memory.server.ts"), () => ({
  trinnexConfigured: () => true,
  syncTrinnexActionItems: async (input: { sourceId: string }) => {
    if (input.sourceId === "ff-v-newer") {
      // e.g. a transient Trinnex DB error inside writeChunk (writeChunk is not wrapped; only embed is)
      if (newerBehaviour === "throw") throw Object.assign(new Error("connection terminated"), { code: "57P01" });
      return { added: 0, removed: 0, failure: "429 insufficient_quota" };
    }
    synced.push(input.sourceId);
    return { added: 1, removed: 1, failure: null };
  },
}));
const W = await import(`${SRC}/trinnex/meeting-ingest.server.ts`);

test("VQ2 a meeting whose copy THROWS does not stop the next meeting's re-sync (head-of-line)", async () => {
  newerBehaviour = "throw";
  synced.length = 0;
  await W.syncChangedMeetingActions();
  expect(synced).toContain("ff-v-older");
});
test("VQ3 (control) a meeting whose copy RETURNS a failure does not stop the next meeting's re-sync", async () => {
  newerBehaviour = "fail";
  synced.length = 0;
  await W.syncChangedMeetingActions();
  expect(synced).toContain("ff-v-older");
});

// ── Round-2 builder rows (invented) ──
const OTHER = "test-other-owner@example.com";
test("R2-Q2 one OWNER whose queue read throws does not stop another owner's meetings", async () => {
  newerBehaviour = "fail";
  synced.length = 0;
  meetings.unshift({ meeting_id: "ff-v-other", owner: OTHER, trinnex_actions_hash: "stale-o", title: "Test-O", display_title: null, series: null, participants: [], meeting_at: null, title_with_participants: false });
  queueThrows.add(OTHER);
  try {
    await W.syncChangedMeetingActions();
    expect(synced).toContain("ff-v-older");
  } finally {
    meetings.shift();
    queueThrows.clear();
  }
});
test("R2-Q3 a meeting whose copy RETURNS a failure is never fingerprinted; the one that copied is", async () => {
  newerBehaviour = "fail";
  synced.length = 0;
  hashUpdates.length = 0;
  await W.syncChangedMeetingActions();
  expect(hashUpdates.map(([id]) => id)).toEqual(["ff-v-older"]);
});
test("R2-Q4 the per-tick bound still holds when a throw is skipped (max 1 -> one copy)", async () => {
  newerBehaviour = "throw";
  synced.length = 0;
  meetings.push({ meeting_id: "ff-v-oldest", owner: OWNER, trinnex_actions_hash: "stale-c", title: "Test-C", display_title: null, series: null, participants: [], meeting_at: null, title_with_participants: false });
  queueRows.push({ id: "prop-v3", meetingId: "ff-v-oldest", state: "proposed", title: "Test-Chase the harbor invoice", evidence: "Test-Chase the harbor invoice", assignee: null });
  try {
    expect(await W.syncChangedMeetingActions(1)).toBe(1);
    expect(synced).toEqual(["ff-v-older"]);
  } finally {
    meetings.pop();
    queueRows.pop();
  }
});
