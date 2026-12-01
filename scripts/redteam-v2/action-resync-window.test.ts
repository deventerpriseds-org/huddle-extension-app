// WHAT:          Red-team probe (FAILING on cb9277fc): the AC-W26 heartbeat re-sync of copied action items only looks at the
//                100 most recently UPDATED ingested meetings (meeting-ingest.server.ts:321-325), and nothing in the
//                proposals lane touches chat.fireflies_meetings.updated_at, so an owner/state change on an older meeting's
//                action item never reaches memory.
// WHY:           Tier 1 pre-PR red-team pass, docs/qc-evidence/REDTEAM-trinnex-memory-v2.md (row RT-Q3).
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      Run: bun test scripts/redteam-v2/action-resync-window.test.ts. Module mocks only; no DB.
// THIS REPO IS PUBLIC: invented names and content only.
import { test, expect, mock } from "bun:test";

const SRC = `${import.meta.dir}/../../src/features/huddle/lib`;
const R = (p: string) => require.resolve(`${SRC}/${p}`);
const OWNER = "test-owner@example.com";
// Every other meeting's stored fingerprint is already in sync (it has no action items), so only the target differs.
const { actionsFingerprint } = await import(`${SRC}/trinnex/action-items.ts`);
const IN_SYNC = actionsFingerprint([]);

// 120 ingested meetings; meeting index 0 is the OLDEST (updated longest ago). Its queue item changed owner.
const meetings = Array.from({ length: 120 }, (_, i) => ({
  meeting_id: `ff-rt-old-${String(i).padStart(3, "0")}`,
  owner: OWNER,
  trinnex_actions_hash: IN_SYNC as string | null,
  title: `Test-Meeting ${i}`,
  display_title: null,
  series: null,
  participants: [],
  meeting_at: null,
  title_with_participants: false,
  updated_at: i, // larger = more recent
}));
const TARGET = meetings[0].meeting_id;
meetings[0].trinnex_actions_hash = "1:copied-before-the-owner-change";

const synced: string[] = [];
mock.module(R("db/shared-pool.server.ts"), () => ({
  SHARED_POOL_MAX: 8,
  TRINNEX_POOL_MAX: 2,
  trinnexPgConfigured: () => true,
  getTrinnexPool: () => ({ query: async () => ({ rows: [] }) }),
  getSharedPool: () => ({
    query: async (sql: string) => {
      const s = sql.replace(/\s+/g, " ");
      if (s.includes("FROM chat.fireflies_meetings WHERE trinnex_state = 'ingested'")) {
        // Model the real SQL: ORDER BY updated_at DESC LIMIT <n>.
        const lim = Number(/LIMIT (\d+)/.exec(s)?.[1] ?? Infinity);
        return { rows: [...meetings].sort((a, b) => b.updated_at - a.updated_at).slice(0, lim) };
      }
      return { rows: [] };
    },
  }),
}));
mock.module(R("identity/identity.server.ts"), () => ({ resolveScopeByEmail: async () => ({ emails: [OWNER] }) }));
mock.module(R("proposals/proposals-store.server.ts"), () => ({
  pgProposalStore: {
    // Only the OLD meeting has an item, and it was just re-delegated to a new owner.
    listMeetingQueue: async () => [{ id: "prop-rt1", meetingId: TARGET, state: "delegated", title: "Send the revised deck", evidence: "Send the revised deck", assignee: "Lee Sample" }],
  },
}));
mock.module(R("trinnex/meetings.server.ts"), () => ({ ownerDisplayName: () => "Test" }));
mock.module(R("trinnex/memory.server.ts"), () => ({
  trinnexConfigured: () => true,
  syncTrinnexActionItems: async (input: { sourceId: string }) => {
    synced.push(input.sourceId);
    return { added: 1, removed: 1, failure: null };
  },
}));

const W = await import(`${SRC}/trinnex/meeting-ingest.server.ts`);

test("RT-Q3 an owner change on an action item of an OLDER ingested meeting still reaches memory (AC-W26)", async () => {
  await W.syncChangedMeetingActions();
  expect(synced).toContain(TARGET);
});
