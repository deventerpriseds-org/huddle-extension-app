// WHAT:          Independent verifier (loop 1) reproducers for the AC-W26 heartbeat re-sync of copied action items
//                (syncChangedMeetingActions): one meeting whose copy THROWS must not stop every other meeting's re-sync;
//                one whose copy RETURNS a failure must not either (control).
// WHY:           Brief step 3 "action-item resync failure", with new shapes the red-team (RT-Q1/Q3/N1) did not try.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      docs/qc-evidence/VERIFY-trinnex-memory-v2-1.md section 3.
// Run: bun test scripts/verify-v2/action-resync.test.ts   (module mocks only; no DB)
// THIS REPO IS PUBLIC: invented names and content only.
import { test, expect, mock } from "bun:test";

const SRC = `${import.meta.dir}/../../src/features/huddle/lib`;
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
const synced: string[] = [];
mock.module(R("db/shared-pool.server.ts"), () => ({
  SHARED_POOL_MAX: 8,
  TRINNEX_POOL_MAX: 2,
  trinnexPgConfigured: () => true,
  getTrinnexPool: () => ({ query: async () => ({ rows: [] }) }),
  getSharedPool: () => ({
    query: async (sql: string) => {
      const s = sql.replace(/\s+/g, " ");
      if (s.includes("FROM chat.fireflies_meetings WHERE trinnex_state = 'ingested'")) return { rows: meetings };
      return { rows: [] };
    },
  }),
}));
mock.module(R("identity/identity.server.ts"), () => ({ resolveScopeByEmail: async () => ({ emails: [OWNER] }) }));
mock.module(R("proposals/proposals-store.server.ts"), () => ({ pgProposalStore: { listMeetingQueue: async () => queueRows } }));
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
