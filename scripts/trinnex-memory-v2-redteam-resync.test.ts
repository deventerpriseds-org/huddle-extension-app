// WHAT:          Tier 1 offline guards (moved from scripts/redteam-v2/action-resync-window.test.ts, fix round 1): the AC-W26
//                heartbeat re-sync of copied action items reaches EVERY ingested meeting (RT-Q3), and a proposals-queue
//                read that hit its row limit never deletes the records it could not see (RT-N1).
// WHY:           Red-team row RT-Q3: the re-sync looked only at the 100 most recently UPDATED ingested meetings, and nothing
//                in the proposals lane touches chat.fireflies_meetings.updated_at, so an older meeting never re-synced.
//                Own file because it mocks memory.server / proposals-store, which the main red-team suite imports for real.
// SUPERSEDES:    scripts/redteam-v2/action-resync-window.test.ts (moved here, assertion unchanged).
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      Run: bun test scripts/trinnex-memory-v2-redteam-resync.test.ts. Module mocks only; no DB.
//                docs/qc-evidence/BUILD-trinnex-memory-v2.md "Fix round 1 (red-team)".
// THIS REPO IS PUBLIC: invented names and content only.
import { test as bunTest, expect, mock } from "bun:test";

// Failing tests also print `FAIL <name>` so scripts/mutate.sh can attribute them.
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
const syncOpts: Array<{ id: string; knownProposalIds: readonly string[] | null | undefined }> = [];
// Only the OLD meeting has an item, and it was just re-delegated to a new owner.
let queueRows: Array<Record<string, unknown>> = [{ id: "prop-rt1", meetingId: TARGET, state: "delegated", title: "Send the revised deck", evidence: "Send the revised deck", assignee: "Lee Sample" }];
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
    listMeetingQueue: async () => queueRows,
  },
}));
mock.module(R("trinnex/meetings.server.ts"), () => ({ ownerDisplayName: () => "Test" }));
mock.module(R("trinnex/memory.server.ts"), () => ({
  trinnexConfigured: () => true,
  syncTrinnexActionItems: async (input: { sourceId: string }, _r: unknown, _s: unknown, opts?: { knownProposalIds?: readonly string[] | null }) => {
    synced.push(input.sourceId);
    syncOpts.push({ id: input.sourceId, knownProposalIds: opts?.knownProposalIds });
    return { added: 1, removed: 1, failure: null };
  },
}));

const W = await import(`${SRC}/trinnex/meeting-ingest.server.ts`);

test("RT-Q3 an owner change on an action item of an OLDER ingested meeting still reaches memory (AC-W26)", async () => {
  await W.syncChangedMeetingActions();
  expect(synced).toContain(TARGET);
});

test("RT-N1c a queue read that hit MEETING_QUEUE_LIMIT re-syncs with the ids it SAW (never 'complete'), so nothing unseen is deleted", async () => {
  const { MEETING_QUEUE_LIMIT } = await import(`${SRC}/proposals/meeting-triage.ts`);
  // The limit is filled by OTHER meetings' rows (oldest first): the target meeting's own rows were cut off.
  queueRows = Array.from({ length: MEETING_QUEUE_LIMIT }, (_, i) => ({ id: `prop-other-${i}`, meetingId: "ff-rt-elsewhere", state: "dismissed", title: `Test-item ${i}`, evidence: `Test-item ${i}`, assignee: null }));
  synced.length = 0;
  syncOpts.length = 0;
  await W.syncChangedMeetingActions();
  const target = syncOpts.find((o) => o.id === TARGET);
  expect(target).toBeDefined();
  expect(target!.knownProposalIds).toEqual([]); // a list, not null: the copy keeps every record it did not see
});

test("RT-N1d a COMPLETE read re-syncs with knownProposalIds null (memory becomes exactly the queue)", async () => {
  queueRows = [{ id: "prop-rt1", meetingId: TARGET, state: "proposed", title: "Send the revised deck", evidence: "Send the revised deck", assignee: null }];
  synced.length = 0;
  syncOpts.length = 0;
  await W.syncChangedMeetingActions();
  expect(syncOpts.find((o) => o.id === TARGET)?.knownProposalIds).toBeNull();
});
