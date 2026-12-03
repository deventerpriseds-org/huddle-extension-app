// WHAT:          Verifier LOOP 2: the AC-W26 heartbeat re-sync under a PERSISTENT per-meeting failure (e.g. embedding quota
//                exhausted): how many copies (each an embed call + a reportFailure) does ONE tick attempt?
// WHY:           Round 2 made failures skip-and-continue (VQ2). The per-tick bound `max` counts only SUCCESSES, so with
//                every copy failing the tick tries every meeting. Measures it; a failing row is an open defect.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      docs/qc-evidence/VERIFY-trinnex-memory-v2-2.md. Run: bun test scripts/verify-v2-loop2/resync-bound-2.test.ts
// THIS REPO IS PUBLIC: invented data only.
import { test, expect, mock } from "bun:test";

const SRC = `${import.meta.dir}/../../src/features/huddle/lib`;
const R = (p: string) => require.resolve(`${SRC}/${p}`);
const OWNER = "test-verifier-loop2@example.com";
const N = 30;
const meetings = Array.from({ length: N }, (_, i) => ({
  meeting_id: `ff-l2-${i}`,
  owner: OWNER,
  trinnex_actions_hash: `stale-${i}`,
  title: `Test-${i}`,
  display_title: null,
  series: null,
  participants: [],
  meeting_at: null,
  title_with_participants: false,
}));
const queueRows = meetings.map((m, i) => ({ id: `prop-l2-${i}`, meetingId: m.meeting_id, state: "proposed", title: `Test-Send item ${i}`, evidence: `Test-Send item ${i}`, assignee: null }));
let attempts = 0;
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
mock.module(R("identity/identity.server.ts"), () => ({ resolveScopeByEmail: async (email: string) => ({ emails: [email] }) }));
mock.module(R("proposals/proposals-store.server.ts"), () => ({ pgProposalStore: { listMeetingQueue: async () => queueRows } }));
mock.module(R("trinnex/meetings.server.ts"), () => ({ ownerDisplayName: () => "Test" }));
mock.module(R("trinnex/memory.server.ts"), () => ({
  trinnexConfigured: () => true,
  // Each attempt = one embed call to a quota-exhausted provider + one reportFailure in the real function.
  syncTrinnexActionItems: async () => {
    attempts++;
    return { added: 0, removed: 0, failure: "429 insufficient_quota" };
  },
}));
const W = await import(`${SRC}/trinnex/meeting-ingest.server.ts`);

test(`L2-Q1 with every copy failing (quota), one tick attempts at most max=20 copies (of ${N} changed meetings)`, async () => {
  attempts = 0;
  await W.syncChangedMeetingActions(20);
  console.log(`L2-Q1\tattempts in one tick = ${attempts}`);
  expect(attempts).toBeLessThanOrEqual(20);
});
