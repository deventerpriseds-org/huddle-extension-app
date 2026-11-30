// WHAT:       Runs the Actions view's REAL server SQL (lib/actions/actions.server.ts, the ledger and the proposal store,
//             unmodified) against a throwaway local PostgreSQL, synthetic data only: Wrong? / Undo per item version
//             (loop-2 D4) including a concurrent write, the itemKey-backs-the-proposal check (D6), the from:"actions"
//             flag-bypass check (D5), and the per-attempt daily call count (D2).
// WHY:        docs/qc-evidence/VERIFY-actions-view-2.md D2 / D4 / D5 / D6. The offline suite (actions-view.test.ts)
//             proves the pure rules; this proves the SQL that applies them.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/BUILD-actions-view.md "Loop-2 fixes".
//
// Run: bun scripts/actions-view-server.test.ts   (needs PostgreSQL 16/17 binaries; SKIPS cleanly without)
import { mock } from "bun:test";
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceItem } from "../src/features/huddle/lib/correspondence/source-item";
import type { NewProposal } from "../src/features/huddle/lib/proposals/proposals";

const BIN = ["/usr/lib/postgresql/16/bin", "/usr/lib/postgresql/17/bin"].find((d) => existsSync(join(d, "initdb")));
if (!BIN) {
  console.log("SKIP: no PostgreSQL binaries found");
  process.exit(0);
}
const PORT = 55000 + Math.floor(Math.random() * 900);
const dir = mkdtempSync(join(tmpdir(), "actions-"));
const asPg = process.getuid?.() === 0 ? ["runuser", "-u", "postgres", "--"] : [];
const run = (cmd: string[]) => {
  const r = spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd.join(" ")} failed: ${r.stderr || r.stdout}`);
};
if (asPg.length) execSync(`chown postgres ${dir}`);
run([...asPg, `${BIN}/initdb`, "-D", `${dir}/data`, "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
execSync(`openssl req -new -x509 -days 1 -nodes -subj /CN=localhost -keyout ${dir}/data/server.key -out ${dir}/data/server.crt 2>/dev/null`);
if (asPg.length) execSync(`chown postgres ${dir}/data/server.key ${dir}/data/server.crt && chmod 600 ${dir}/data/server.key`);
writeFileSync(`${dir}/data/postgresql.auto.conf`, `port=${PORT}\nssl=on\nunix_socket_directories='${dir}'\nlisten_addresses='127.0.0.1'\n`);
if (asPg.length) execSync(`chown postgres ${dir}/data/postgresql.auto.conf`);
run([...asPg, `${BIN}/pg_ctl`, "-D", `${dir}/data`, "-l", `${dir}/log`, "-w", "start"]);
const stop = () => spawnSync(asPg[0] ?? `${BIN}/pg_ctl`, asPg.length ? [...asPg.slice(1), `${BIN}/pg_ctl`, "-D", `${dir}/data`, "-m", "immediate", "stop"] : ["-D", `${dir}/data`, "-m", "immediate", "stop"]);

let fail = 0;
let pass = 0;
const t = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`}`);
};

// Synthetic identities only (this repo is public).
const O = "owner@eds.example";
const OTHER = "someone-else@eds.example";
const LIB = join(import.meta.dir, "../src/features/huddle/lib");
// The caller resolves to O (no journey / identity service in a test).
mock.module(join(LIB, "journey/identity.ts"), () => ({ resolveTaskEmail: async (c: { entra_email?: string }) => c?.entra_email }));
mock.module(join(LIB, "identity/identity.server.ts"), () => ({ resolveScopeByEmail: async (e: string) => ({ emails: [e] }) }));
mock.module(join(LIB, "identity/scheduling-config.server.ts"), () => ({ DEFAULT_TZ: "America/New_York" }));
// The model: every call counted, every call FAILS (a 429 / a timeout that still bills).
const modelCalls = { n: 0 };
mock.module(join(LIB, "openai-responses.server.ts"), () => ({
  callOpenAIRouter: async () => {
    modelCalls.n++;
    throw new Error("429");
  },
}));

const item = (id: string, source: SourceItem["source"] = "teams"): SourceItem => ({
  source,
  sourceItemId: id,
  identityBasis: "provider_id",
  threadId: "chat-1",
  at: "2026-11-16T10:00:00.000Z",
  contentHash: "h1",
  drivePath: "/automation/test-log.jsonl",
  driveItemId: "drive-item-1",
  fileEtag: '"{e1},1"',
  internetMessageId: null,
});

try {
  process.env.AZURE_PG_URL = `postgres://postgres@127.0.0.1:${PORT}/postgres`;
  const { pgLedger: L } = await import("../src/features/huddle/lib/correspondence/ledger.server");
  const { pgProposalStore: P } = await import("../src/features/huddle/lib/proposals/proposals-store.server");
  const { proposalId } = await import("../src/features/huddle/lib/proposals/proposals");
  const A = await import("../src/features/huddle/lib/actions/actions.server");
  const { correctionFor, correctionHides } = await import("../src/features/huddle/lib/actions/actions");
  const { getSharedPool } = await import("../src/features/huddle/lib/db/shared-pool.server");
  const pool = getSharedPool();

  const cand = (title: string, norm: string, source: "email" | "teams" | "transcript", sid: string, owner = O): NewProposal => ({
    id: proposalId(owner, { source, sourceItemId: sid }, norm),
    owner,
    title,
    normTitle: norm,
    evidence: `please ${norm} soon`,
    assignee: null,
    dueText: null,
    dueDate: null,
    ref: { source, sourceItemId: sid, at: "2026-11-16T10:00:00.000Z", context: "Test-context" },
  });
  const verdict = (sid: string, key: string, propId: string | null, source = "teams") =>
    pool.query(`UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('action', $3::jsonb) WHERE source = $1 AND source_item_id = $2`, [
      source,
      sid,
      // A day well before the D2 day below, so these verdicts never count toward that day's cap.
      JSON.stringify({ v: 1, key, status: "open", proposalId: propId, at: "2026-11-09T10:00:00.000Z" }),
    ]);
  const column = async (id: string) => (await pool.query(`SELECT owner_correction c FROM chat.task_proposals WHERE id = $1`, [id])).rows[0]?.c ?? null;
  const ledgerCorr = async (sid: string) => (await pool.query(`SELECT owner_correction c FROM chat.correspondence_ledger WHERE source_item_id = $1`, [sid])).rows[0]?.c ?? null;
  const hides = (stored: unknown, k: string) => correctionHides(correctionFor(stored, k), k);

  // Two Teams chats ask for the same to-do -> the store attaches the second source to ONE proposal.
  await L.observe(O, [item("chatA:m1"), item("chatB:m1"), item("chatC:m1")]);
  const pa = cand("Test-Complete the training", "test-complete the training", "teams", "chatA:m1");
  const pb = cand("Test-Complete the training", "test-complete the training", "teams", "chatB:m1");
  const ra = await P.upsert(pa);
  const rb = await P.upsert(pb);
  const shared = pa.id;
  const KA = "teams:chatA|chatA:m1";
  const KB = "teams:chatB|chatB:m1";
  await verdict("chatA:m1", KA, shared);
  await verdict("chatB:m1", KB, shared);
  t("S-0 setup: two chats, ONE proposal (attached)", [ra.kind, rb.kind, rb.id === shared], ["created", "attached", true]);

  // ── D4: Wrong? / Undo per item version ──────────────────────────────────────────────────────────
  const owners = [O];
  const lo = [O];
  const w1 = await A.correctItemFor(owners, lo, { proposalId: shared, reason: "not_mine", itemKey: KA }, "2026-11-16T10:00:00.000Z");
  const w2 = await A.correctItemFor(owners, lo, { proposalId: shared, reason: "not_mine", itemKey: KB }, "2026-11-16T10:05:00.000Z");
  const c2 = await column(shared);
  t("D4-S1 GUARD (real SQL): Wrong? on chat A then chat B -> both stay hidden", [w1.ok, w2.ok, hides(c2, KA), hides(c2, KB)], [true, true, true, true]);
  const u = await A.correctItemFor(owners, lo, { proposalId: shared, itemKey: KB, undo: true }, "2026-11-16T10:06:00.000Z");
  const c3 = await column(shared);
  t("D4-S2 GUARD (real SQL): Undo on B shows B and leaves A's stored correction byte-identical", [u.ok, hides(c3, KA), hides(c3, KB), JSON.stringify(correctionFor(c3, KA)) === JSON.stringify(correctionFor(c2, KA))], [true, true, false, true]);
  t("D4-S3 the ledger mirror is written per version (A's row holds A's correction, B's row B's withdrawn one)", [(await ledgerCorr("chatA:m1"))?.itemKey, (await ledgerCorr("chatB:m1"))?.itemKey, !!(await ledgerCorr("chatB:m1"))?.withdrawnAt], [KA, KB, true]);
  t("D4-S4 another owner cannot correct this proposal", await A.correctItemFor([OTHER], [OTHER], { proposalId: shared, reason: "not_mine", itemKey: KA }, "2026-11-16T10:07:00.000Z"), { ok: false, error: "That item isn't in your list." });

  // Concurrency, deterministic: X holds the row lock and commits a correction for C while A's Wrong? waits. With the
  // FOR UPDATE, the waiting write re-reads X's committed value and keeps C; without it, it would overwrite C.
  await verdict("chatC:m1", "teams:chatC|chatC:m1", shared);
  const x = await pool.connect();
  await x.query("BEGIN");
  const held = (await x.query(`SELECT owner_correction FROM chat.task_proposals WHERE id = $1 FOR UPDATE`, [shared])).rows[0].owner_correction;
  const pending = A.correctItemFor(owners, lo, { proposalId: shared, reason: "wrong_section", itemKey: KB }, "2026-11-16T10:09:00.000Z");
  await new Promise((r) => setTimeout(r, 300));
  const { withItemCorrection } = await import("../src/features/huddle/lib/actions/actions");
  const withC = withItemCorrection(held, { reason: "not_mine", itemKey: "teams:chatC|chatC:m1" }, "2026-11-16T10:08:00.000Z");
  await x.query(`UPDATE chat.task_proposals SET owner_correction = $2::jsonb WHERE id = $1`, [shared, JSON.stringify(withC.ok ? withC.stored : null)]);
  await x.query("COMMIT");
  x.release();
  await pending;
  const c4 = await column(shared);
  t("D4-S5 GUARD: two concurrent corrections on two chats both survive (row lock, no lost update)", [hides(c4, "teams:chatC|chatC:m1"), hides(c4, KB), hides(c4, KA)], [true, true, true]);

  // ── D6: the itemKey must back THIS proposal on the server's records; the ledger row comes from that record ──
  await L.observe(O, [item("chatD:m1")]);
  const pd = cand("Test-Book the room", "test-book the room", "teams", "chatD:m1");
  await P.upsert(pd);
  const KD = "teams:chatD|chatD:m1";
  await verdict("chatD:m1", KD, pd.id);
  const before = JSON.stringify([await column(shared), await column(pd.id), await ledgerCorr("chatD:m1")]);
  const notListed = { ok: false, error: "That item isn't in your list." };
  t("D6-S1 GUARD: an itemKey that backs ANOTHER proposal is refused", await A.correctItemFor(owners, lo, { proposalId: shared, reason: "not_mine", itemKey: KD }, "2026-11-16T11:00:00.000Z"), notListed);
  t("D6-S2 GUARD: a made-up itemKey ending in a real ledger id (the verifier's stamp-any-row path) is refused", await A.correctItemFor(owners, lo, { proposalId: shared, reason: "not_mine", itemKey: "teams:anything|chatD:m1" }, "2026-11-16T11:00:00.000Z"), notListed);
  t("D6-S3 Undo with an itemKey that does not back the proposal is refused too", await A.correctItemFor(owners, lo, { proposalId: shared, itemKey: KD, undo: true }, "2026-11-16T11:00:00.000Z"), notListed);
  t("D6-S4 GUARD: nothing was written by the refused calls (both proposals and the ledger row unchanged)", JSON.stringify([await column(shared), await column(pd.id), await ledgerCorr("chatD:m1")]) === before, true);
  t("D6-S5 the item's OWN key still works, and its ledger mirror lands on the verdict's row", [(await A.correctItemFor(owners, lo, { proposalId: pd.id, reason: "not_mine", itemKey: KD }, "2026-11-16T11:01:00.000Z")).ok, (await ledgerCorr("chatD:m1"))?.itemKey], [true, KD]);
  const { triageRowsFor } = await import("../src/features/huddle/lib/proposals/meeting-triage");
  const tri = triageRowsFor(O, { meetingId: "mtg-1", title: "Test-Sync", meetingAt: "2026-11-16T09:00:00.000Z" }, ["Test-Share the wireframes", "Test-Book the hall"]);
  await P.addTriageRows(tri);
  const MK = `meeting:mtg-1|${tri[0].normTitle}`;
  t("D6-S6 meeting item: its own key is accepted; another item's key of the same meeting is refused", [(await A.correctItemFor(owners, lo, { proposalId: tri[0].id, reason: "not_mine", itemKey: MK }, "2026-11-16T11:02:00.000Z")).ok, await A.correctItemFor(owners, lo, { proposalId: tri[0].id, reason: "not_mine", itemKey: `meeting:mtg-1|${tri[1].normTitle}` }, "2026-11-16T11:02:00.000Z")], [true, notListed]);
  t("D6-S7 itemBacking is owner-scoped (another owner's scope sees no backing)", [await A.itemBacking([OTHER], [OTHER], pd.id, KD), await A.itemBacking([OTHER], [OTHER], tri[0].id, MK)], [null, null]);

  // ── D5: the client's from:"actions" is honoured only when the server confirms the proposal backs an Actions row ──
  {
    const { teamsSourceItemId } = await import("../src/features/huddle/lib/correspondence/source-item");
    const { actOnProposal } = await import("../src/features/huddle/lib/proposals/proposals.server");
    const { listEmailRepliesFor } = await import("../src/features/huddle/lib/email/email-replies.server");
    await listEmailRepliesFor([O], ["bootstrap"], []); // creates chat.email_replies
    const feeds = (cc: Record<string, unknown>) =>
      JSON.stringify({ enabled: true, synthetic: true, ownerLogins: [O], driveUser: O, mailbox: "owner@work.example", sourceLogin: "login@work.example", subjectPrefix: "HUDDLE-PA-SBX-", teams: { ownerSenderIds: ["owner-guid-0001"] }, correspondence: cc });
    const caller = { entra_email: O };
    const chat = (n: string) => `19:d5${n}_x${"@"}unq.gbl.spaces`;
    const mk = async (n: string, backed: boolean) => {
      const sid = teamsSourceItemId(chat(n), "1");
      await L.observe(O, [item(sid)]);
      const p = cand(`Test-Item ${n}`, `test-item ${n}`, "teams", sid);
      await P.upsert(p);
      if (backed) await verdict(sid, `teams:${chat(n)}|${sid}`, p.id);
      await pool.query(`INSERT INTO chat.email_replies (id, owner_email, mailbox, graph_message_id, conversation_id, status, kind) VALUES ($1, $2, '', $3, $4, 'owed', 'chat')`, [`bell-${n}`, O, `src-${n}`, chat(n)]);
      return p.id;
    };
    const state = async (id: string) => (await pool.query(`SELECT state FROM chat.task_proposals WHERE id = $1`, [id])).rows[0]?.state;
    const bell = async (n: string) => (await pool.query(`SELECT status FROM chat.email_replies WHERE id = $1`, [`bell-${n}`])).rows[0]?.status;
    const unbacked = await mk("u", false);
    const backed = await mk("b", true);
    const unbacked2 = await mk("u2", false);
    t("D5-S0 proposalBacksActionsRow: verdict-backed yes, unbacked no, meeting triage row yes, other owner no", [await A.proposalBacksActionsRow([O], [O], backed), await A.proposalBacksActionsRow([O], [O], unbacked), await A.proposalBacksActionsRow([O], [O], tri[1].id), await A.proposalBacksActionsRow([OTHER], [OTHER], backed)], [true, false, true, false]);
    // Proposals switched OFF, the ingest ON (the Actions view's own switch).
    process.env.HUDDLE_ONEDRIVE_FEEDS = feeds({ ingest: true });
    const r1 = await actOnProposal(caller, unbacked, "dismiss", undefined, undefined, { from: "actions" });
    t("D5-S1 GUARD: flag OFF + from:actions on a proposal that backs NO Actions row -> refused, nothing changes", [r1.ok, r1.ok ? null : r1.error, await state(unbacked), await bell("u")], [false, "Task proposals are not switched on.", "proposed", "owed"]);
    const r2 = await actOnProposal(caller, backed, "dismiss", undefined, undefined, { from: "actions" });
    t("D5-S2 flag OFF + from:actions on a proposal that backs an Actions row -> applied, its bell row settled", [r2.ok, await state(backed), await bell("b")], [true, "dismissed", "dismissed"]);
    const r3 = await actOnProposal(caller, tri[1].id, "triage", undefined, { choice: "skip" }, { from: "actions" });
    t("D5-S3 a meeting triage row from Actions triages with meetingTriage OFF", [r3.ok, await state(tri[1].id)], [true, "dismissed"]);
    // Proposals ON, meeting triage OFF.
    process.env.HUDDLE_ONEDRIVE_FEEDS = feeds({ ingest: true, proposals: true });
    const r4 = await actOnProposal(caller, unbacked2, "triage", undefined, { choice: "skip" }, { from: "actions" });
    t("D5-S4 GUARD: from:actions does NOT unlock triage for a proposal that backs no Actions row", r4.ok ? "ok" : r4.error, "Meeting triage is not switched on.");
    const r5 = await actOnProposal(caller, unbacked2, "dismiss", undefined, undefined, { from: "actions" });
    t("D5-S5 GUARD: flag ON, unbacked + from:actions -> the normal dismiss applies but the bell row is NOT settled", [r5.ok, await state(unbacked2), await bell("u2")], [true, "dismissed", "owed"]);
  }

  // ── D2: every model call ATTEMPT is recorded before the call and counted by the daily cap ─────────
  // Day used here: 2026-11-10 (New York midnight = 05:00Z).
  const D10 = "2026-11-10T05:00:00.000Z";
  await L.observe(O, [item("d2:m1"), item("d2:m2")]);
  const at1 = { source: "teams" as const, sourceItemId: "d2:m1" };
  for (const ts of ["2026-11-10T15:00:00.000Z", "2026-11-10T15:10:00.000Z", "2026-11-10T15:20:00.000Z"]) await A.recordActionCall([O], at1, ts);
  t("D2-S1 GUARD: three recorded attempts (no verdict stored at all) count 3 for the day", await A.actionCallsToday([O], D10), 3);
  const cl = (await L.claimDue(O, ["teams"], 50, 5)).find((c) => c.sourceItemId === "d2:m1");
  t("D2-S2 GUARD: markProcessed keeps the attempt list (the cap is not handed back)", [cl ? await L.markProcessed(cl, { bell: ["b"] }) : "no-claim", await A.actionCallsToday([O], D10)], [true, 3]);
  let threw = false;
  try {
    await A.recordActionCall([O], { source: "teams", sourceItemId: "no-such-row" }, "2026-11-10T15:30:00.000Z");
  } catch {
    threw = true;
  }
  t("D2-S3 recording on a row that is not there throws (so no model call is made)", threw, true);
  t("D2-S4 another owner's attempts are not counted; attempts before midnight are not counted", [await A.actionCallsToday([OTHER], D10), await A.actionCallsToday([O], "2026-11-11T05:00:00.000Z")], [0, 0]);
  await A.recordActionCall([O], at1, "2026-11-13T15:00:00.000Z");
  const kept = (await pool.query(`SELECT result_ids->'action_calls' c FROM chat.correspondence_ledger WHERE source_item_id = 'd2:m1'`)).rows[0].c;
  t("D2-S5 entries older than 48h are pruned when a new one is added", kept, ["2026-11-13T15:00:00.000Z"]);
  await pool.query(`UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('action', '{"v":1,"key":"k","status":"none","at":"2026-11-14T15:00:00.000Z"}'::jsonb) WHERE source_item_id = 'd2:m2'`);
  t("D2-S6 a verdict stored with no recorded attempt (deploy day) still counts: max(attempts, verdicts)", await A.actionCallsToday([O], "2026-11-14T05:00:00.000Z"), 1);

  // ── D2 end to end: the REAL heartbeat pass (runActionsClassify), real SQL, model mocked to FAIL ────
  // Cap 5, 10 passes 10 minutes apart on one day, 8 Teams 1:1 chats waiting -> at most 5 model calls.
  const { setSystemTime } = await import("bun:test");
  const { teamsSourceItemId } = await import("../src/features/huddle/lib/correspondence/source-item");
  process.env.HUDDLE_ONEDRIVE_FEEDS = JSON.stringify({ enabled: true, synthetic: true, ownerLogins: [O], driveUser: O, mailbox: "owner@work.example", sourceLogin: "login@work.example", subjectPrefix: "HUDDLE-PA-SBX-", teams: { ownerSenderIds: ["owner-guid-0001"] }, correspondence: { ingest: true, ownerNames: ["Owen Example"] } });
  const { setActionsSettingsRaw } = await import("../src/features/huddle/lib/email/email-replies.server");
  const { resolveActionsSettings } = await import("../src/features/huddle/lib/actions/actions");
  await setActionsSettingsRaw(O, resolveActionsSettings({ dailyCap: 5 }));
  const chats = Array.from({ length: 8 }, (_, i) => `19:e2e${i}_x${"@"}unq.gbl.spaces`);
  await L.storeContent(
    O,
    chats.map((c) => ({
      ...item(teamsSourceItemId(c, "1")),
      threadId: c,
      at: "2026-11-16T14:00:00.000Z",
      content: { kind: "teams", chatId: c, chatName: null, messageId: "1", at: "2026-11-16T14:00:00.000Z", sender: { id: "other-guid", name: "Pat Example", isApp: false }, fromOwner: false, text: "Could you please send the synthetic deck today?", webUrl: null, mentionedUserIds: [], ownerUserId: "owner-guid-0001" },
    })) as never,
  );
  for (let i = 0; i < 10; i++) {
    setSystemTime(new Date(Date.parse("2026-11-16T15:00:00.000Z") + i * 10 * 60_000 + 1000));
    await A.runActionsClassify();
  }
  t("D2-E1 GUARD (real heartbeat + SQL): cap 5, model failing, 10 passes -> at most 5 model calls", [modelCalls.n <= 5, modelCalls.n, await A.actionCallsToday([O], "2026-11-16T05:00:00.000Z")], [true, 5, 5]);

  // ── Owner 2026-11-17: the page's cap notice reads THE SAME count the heartbeat capped on (usedTodayFor), real SQL.
  const capPage = await A.getActionsPage({ entra_email: O });
  const cp = capPage.status === "ok" ? capPage : null;
  t(
    "CAP-S1 GUARD (real page read + SQL): after the heartbeat spent the cap, the page shows used 5 of 5 and the notice",
    [capPage.status, cp?.capUsedToday, cp?.capNotice, await A.usedTodayFor([O], Date.now(), "America/New_York")],
    ["ok", 5, "Daily AI check limit reached (5 of 5 used today). Remaining items wait until tomorrow. To change the limit, open What shows → Sorting → Daily limit on this page.", 5],
  );
  // 2026-11-17 (owner: All time showed only "N not checked yet"): through the REAL page read, the model-failed chats
  // (no verdict stored) are LISTED in `unchecked`, not only counted, each with a plain preview.
  // The item key is `teams:<chat>|<ledger id of the latest message>` (threadUnits).
  const keyOf = (c: string) => `teams:${c}|${teamsSourceItemId(c, "1")}`;
  const listedKeys = new Set((cp?.unchecked ?? []).map((r) => r.itemKey));
  const mine = (cp?.unchecked ?? []).filter((r) => chats.some((c) => r.itemKey === keyOf(c)));
  t(
    "UNCHECKED-S1 GUARD (real page read + SQL): every unjudged chat is listed, notChecked === unchecked.length, previews present",
    [cp?.notChecked === cp?.unchecked.length, chats.every((c) => listedKeys.has(keyOf(c))), mine.length, mine.every((r) => r.preview === "Could you please send the synthetic deck today?"), (cp?.uncheckedCounts.teams ?? 0) >= chats.length],
    [true, true, chats.length, true, true],
  );
  await setActionsSettingsRaw(O, resolveActionsSettings({ dailyCap: 6 }));
  const capPage2 = await A.getActionsPage({ entra_email: O });
  t("CAP-S2 GUARD: the owner raises the limit to 6 -> no notice, used still 5", capPage2.status === "ok" ? [capPage2.capUsedToday, capPage2.capNotice] : capPage2.status, [5, null]);

  // ── 2026-11-17 app_invite (BUILD-actions-app-invite.md): settings stored BEFORE the category existed (raw JSON with
  // no knownHideCategories) read back through the REAL page read with app_invite hidden; the owner switching it on
  // through the REAL save is kept on the next read.
  await setActionsSettingsRaw(O, { hideCategories: ["meeting_invite", "timekeeping", "verification_code"], dailyCap: 6 });
  const legacyPage = await A.getActionsPage({ entra_email: O });
  const legacyS = legacyPage.status === "ok" ? legacyPage.settings : null;
  t("APPINV-S1 GUARD (real SQL): settings saved before app_invite existed -> hidden by default, saved cap kept", [legacyS?.hideCategories.includes("app_invite"), legacyS?.dailyCap], [true, 6]);
  const saved = legacyS ? await A.saveActionsSettings({ entra_email: O }, { ...legacyS, hideCategories: legacyS.hideCategories.filter((c) => c !== "app_invite") }) : null;
  const afterSave = await A.getActionsPage({ entra_email: O });
  t("APPINV-S2 GUARD (real SQL): the owner switching app invitations ON is kept on the next read", [saved?.ok, afterSave.status === "ok" ? afterSave.settings.hideCategories.includes("app_invite") : afterSave.status], [true, false]);
  setSystemTime();

  // ── AC8 (verifier VERIFY-report-saves-verdicts-1): two passes (heartbeat + report) judge the SAME unjudged thread
  // at the same moment and the model words the to-do differently. Real deps (classifyDepsFor: real attempt record,
  // real proposeFromSource + proposal store, real verdict store, real thread lock), real SQL; only the model is faked,
  // and both answers are released together so both passes reach the propose step at once.
  {
    const { assembleLedgerPlan } = await import("../src/features/huddle/lib/correspondence/report-from-ledger");
    const { loadLedgerReportData } = await import("../src/features/huddle/lib/correspondence/report-from-ledger.server");
    const { parseFeedsConfig } = await import("../src/features/huddle/lib/external-feeds/onedrive-feed");
    const { runClassify, threadUnits } = await import("../src/features/huddle/lib/actions/pipeline");
    const { ACTIONS_SETTINGS_DEFAULT } = await import("../src/features/huddle/lib/actions/actions");
    const ACHAT = `19:ac8_x${"@"}unq.gbl.spaces`;
    const ASK = "Could you please send the synthetic budget sheet by Friday?";
    await L.storeContent(O, [
      {
        ...item(teamsSourceItemId(ACHAT, "1")),
        threadId: ACHAT,
        at: "2026-11-16T16:00:00.000Z",
        content: { kind: "teams", chatId: ACHAT, chatName: null, messageId: "1", at: "2026-11-16T16:00:00.000Z", sender: { id: "other-guid", name: "Pat Example", isApp: false }, fromOwner: false, text: ASK, webUrl: null, mentionedUserIds: [], ownerUserId: "owner-guid-0001" },
      },
    ] as never);
    const asm = assembleLedgerPlan(await loadLedgerReportData([O]), parseFeedsConfig(process.env.HUDDLE_ONEDRIVE_FEEDS)!, Date.parse("2026-11-09T05:00:00.000Z"));
    const S8 = { ...ACTIONS_SETTINGS_DEFAULT, sources: { email: false, teams: true, meeting: false } };
    const units = threadUnits(asm, S8).units;
    const target = units.find((x) => x.teams?.chatId === ACHAT)!;
    // Every OTHER thread counts as judged, so each pass makes exactly one call: this thread.
    const judged = new Set(units.filter((x) => x !== target).map((x) => x.itemKey));
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let arrived = 0;
    const answer = (todo: string) => async () => {
      if (++arrived === 2) release();
      await gate;
      return { open_item: true, kind: "action", todo, due: "Friday", quote: ASK, confidence: "high", reason: "Asked directly.", category: "person_request" };
    };
    const base = await A.classifyDepsFor(O, [O]);
    const [r1, r2] = await Promise.all([
      runClassify(asm, S8, judged, 5, { ...base, model: answer("Test-Send the synthetic budget sheet") }),
      runClassify(asm, S8, judged, 5, { ...base, model: answer("Test-Email Pat the spreadsheet with the numbers") }),
    ]);
    const props = await pool.query<{ proposal_id: string }>(
      `SELECT DISTINCT proposal_id FROM chat.task_proposal_refs WHERE owner_email = $1 AND source = 'teams' AND source_item_id = $2`,
      [O, target.refItemId],
    );
    const stored = await pool.query<{ p: string | null }>(`SELECT result_ids->'action'->>'proposalId' AS p FROM chat.correspondence_ledger WHERE source = 'teams' AND source_item_id = $1`, [target.storeAt.sourceItemId]);
    t(
      "AC8-S1 GUARD (real SQL): two passes at once, same thread, differently worded to-dos -> ONE proposal; the second pass adopts the first's verdict",
      [r1.calls + r2.calls, props.rows.length, r1.open + r2.open, r1.alreadyJudged + r2.alreadyJudged - 2 * judged.size, stored.rows[0]?.p === props.rows[0]?.proposal_id, r1.failures + r2.failures],
      [2, 1, 1, 1, true, 0],
    );
  }

  // ── F5 (AC-actions-safety-and-invites): a HELD item, end to end through the real server path (actOnHeldItemFor:
  // the page's own plan, the real thread lock, the real proposeFromSource + proposal store, the real actOnProposal
  // with from:"actions" and correspondence.proposals OFF). Dismiss only: Add as task reaches journey's create.
  {
    const { assembleLedgerPlan } = await import("../src/features/huddle/lib/correspondence/report-from-ledger");
    const { loadLedgerReportData } = await import("../src/features/huddle/lib/correspondence/report-from-ledger.server");
    const { parseFeedsConfig } = await import("../src/features/huddle/lib/external-feeds/onedrive-feed");
    const { threadUnits } = await import("../src/features/huddle/lib/actions/pipeline");
    const { ACTIONS_SETTINGS_DEFAULT } = await import("../src/features/huddle/lib/actions/actions");
    const { admitActionVerdict, teamsQuoteHaystack, CLASSIFIER_INPUT_VERSION } = await import("../src/features/huddle/lib/correspondence/action-classify");
    const HCHAT = `19:f5_srv${"@"}unq.gbl.spaces`;
    const BCHAT = `19:f5_bad${"@"}unq.gbl.spaces`;
    const ASKH = "Hi Sam. Here is the outline of topics I want from you each week. Please send your first notes by Monday.";
    const at = new Date(Date.now() - 60_000).toISOString(); // inside this week's window, whatever day the suite runs
    const msgRow = (chat: string, text: string) => ({
      ...item(teamsSourceItemId(chat, "1")),
      threadId: chat,
      at,
      content: { kind: "teams", chatId: chat, chatName: null, messageId: "1", at, sender: { id: "f5-pat", name: "Pat Example", isApp: false }, fromOwner: false, text, webUrl: null, mentionedUserIds: [], ownerUserId: "owner-guid-0001" },
    });
    await L.storeContent(O, [msgRow(HCHAT, ASKH), msgRow(BCHAT, "Synthetic: could you please review the attached plan today?")] as never);
    const cfgF = parseFeedsConfig(process.env.HUDDLE_ONEDRIVE_FEEDS)!;
    const asm = assembleLedgerPlan(await loadLedgerReportData([O]), cfgF, 0);
    const units = threadUnits(asm, ACTIONS_SETTINGS_DEFAULT).units;
    const hu = units.find((x) => x.teams?.chatId === HCHAT)!;
    const bu = units.find((x) => x.teams?.chatId === BCHAT)!;
    const heldV = admitActionVerdict({ open_item: true, kind: "action", todo: "Test-Send your first notes by Monday", due: "Monday", quote: "Please send your weekly notes by Monday", confidence: "high", reason: "Asked.", category: "person_request" }, teamsQuoteHaystack(hu.teams!), { key: hu.itemKey, settled: false, nowIso: "2026-11-09T10:00:00.000Z", inputVersion: CLASSIFIER_INPUT_VERSION.teams });
    const putV = (u: typeof hu, v: unknown) => pool.query(`UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('action', $3::jsonb) WHERE source = $1 AND source_item_id = $2`, [u.storeAt.source, u.storeAt.sourceItemId, JSON.stringify(v)]);
    await putV(hu, heldV);
    const page0 = await A.getActionsPage({ entra_email: O });
    const heldKeys = (p: typeof page0) => (p.status === "ok" ? p.held.map((r) => r.itemKey) : [p.status]);
    t("F5-S0 setup (real read): the stored quote_not_found verdict is listed in held, not in unchecked or rows", [heldV.notCheckedReason, heldKeys(page0).includes(hu.itemKey), page0.status === "ok" && page0.unchecked.some((r) => r.itemKey === hu.itemKey), page0.status === "ok" && page0.rows.some((r) => r.itemKey === hu.itemKey)], ["quote_not_found", true, false, false]);
    const [d1, d2] = await Promise.all([A.actOnHeldItemFor({ entra_email: O }, { itemKey: hu.itemKey, action: "dismiss" }), A.actOnHeldItemFor({ entra_email: O }, { itemKey: hu.itemKey, action: "dismiss" })]);
    const refs = await pool.query<{ proposal_id: string }>(`SELECT DISTINCT proposal_id FROM chat.task_proposal_refs WHERE owner_email = $1 AND source = 'teams' AND source_item_id = $2`, [O, hu.refItemId]);
    const sv = (await pool.query<{ a: { status: string; notCheckedReason: string; proposalId: string | null } }>(`SELECT result_ids->'action' a FROM chat.correspondence_ledger WHERE source = 'teams' AND source_item_id = $1`, [hu.storeAt.sourceItemId])).rows[0]?.a;
    const pState = refs.rows[0] ? (await pool.query<{ state: string }>(`SELECT state FROM chat.task_proposals WHERE id = $1`, [refs.rows[0].proposal_id])).rows[0]?.state : null;
    const page1 = await A.getActionsPage({ entra_email: O });
    t(
      "F5-S1 GUARD (real SQL): Dismiss on a held item, clicked twice at once, flag OFF -> ONE proposal (evidence verbatim), dismissed through actOnProposal, its id written back (still not_checked); gone from the page",
      [d1.ok, d2.ok, refs.rows.length, sv?.status, sv?.notCheckedReason, sv?.proposalId === refs.rows[0]?.proposal_id, pState, heldKeys(page1).includes(hu.itemKey), page1.status === "ok" && page1.unchecked.some((r) => r.itemKey === hu.itemKey)],
      [true, true, 1, "not_checked", "quote_not_found", true, "dismissed", false, false],
    );
    // D5 extension pinned: a held verdict backs its proposal; a bad_shape verdict pointing at a proposal does NOT.
    await putV(bu, { v: 1, key: bu.itemKey, inputVersion: CLASSIFIER_INPUT_VERSION.teams, status: "not_checked", notCheckedReason: "bad_shape", kind: null, category: null, confidence: null, todo: null, due: null, quote: null, reason: null, answeredByReply: false, proposalId: refs.rows[0]?.proposal_id ?? null, at: "2026-11-09T10:00:00.000Z" });
    await putV(hu, { ...sv, proposalId: null });
    t("F5-S2 GUARD (real SQL): proposalBacksActionsRow -- a bad_shape verdict never backs an Actions row; a held one does", [await A.proposalBacksActionsRow([O], [O], refs.rows[0]?.proposal_id ?? ""), await (async () => (await putV(hu, sv), A.proposalBacksActionsRow([O], [O], refs.rows[0]?.proposal_id ?? "")))()], [false, true]);
    const nh = await A.actOnHeldItemFor({ entra_email: O }, { itemKey: bu.itemKey, action: "dismiss" });
    t("F5-S3 a non-held (bad_shape) item is refused by the held action", nh, { ok: false, error: "That item isn't in your list." });
  }
  // ── AC-actions-no-orphans (Tier 1, 2026-11-18): real SQL, synthetic data only. Real classifyDepsFor (real
  // proposeFromSource + store + thread lock), real page read, real held click. Only the model is faked. ──
  {
    const { assembleLedgerPlan } = await import("../src/features/huddle/lib/correspondence/report-from-ledger");
    const { loadLedgerReportData } = await import("../src/features/huddle/lib/correspondence/report-from-ledger.server");
    const { parseFeedsConfig } = await import("../src/features/huddle/lib/external-feeds/onedrive-feed");
    const { runClassify, threadUnits } = await import("../src/features/huddle/lib/actions/pipeline");
    const { ACTIONS_SETTINGS_DEFAULT, HELD_REASON_TEXT } = await import("../src/features/huddle/lib/actions/actions");
    const { CLASSIFIER_INPUT_VERSION } = await import("../src/features/huddle/lib/correspondence/action-classify");
    const at = new Date(Date.now() - 60_000).toISOString();
    const ASKN = "Could you please send the synthetic weekly report to Pat by Friday?";
    const chatN = (n: string) => `19:no_${n}${"@"}unq.gbl.spaces`;
    const ASKL = "Synthetic: could you please book the larger meeting room for the review on Thursday?";
    const msgRow = (chat: string, text = ASKN) => ({
      ...item(teamsSourceItemId(chat, "1")),
      threadId: chat,
      at,
      content: { kind: "teams", chatId: chat, chatName: null, messageId: "1", at, sender: { id: "no-pat", name: "Pat Example", isApp: false }, fromOwner: false, text, webUrl: null, mentionedUserIds: [], ownerUserId: "owner-guid-0001" },
    });
    const CR = chatN("reword");
    const CA = chatN("dis_a");
    const CB = chatN("dis_b");
    const CL = chatN("legacy");
    const CS = chatN("d5");
    await L.storeContent(O, [msgRow(CR), msgRow(CA), msgRow(CB), msgRow(CL, ASKL), msgRow(CS, `${ASKL} Thanks.`)] as never);
    const cfgN = parseFeedsConfig(process.env.HUDDLE_ONEDRIVE_FEEDS)!;
    const SN = { ...ACTIONS_SETTINGS_DEFAULT, sources: { email: false, teams: true, meeting: false } };
    const unitsNow = async () => threadUnits(assembleLedgerPlan(await loadLedgerReportData([O]), cfgN, 0), SN);
    // Units are cached per chat: a decided item can leave the plan's units, its ledger row does not move.
    const uCache = new Map<string, Awaited<ReturnType<typeof unitsNow>>["units"][number]>();
    const uOf = async (chat: string) => uCache.get(chat) ?? (uCache.set(chat, (await unitsNow()).units.find((x) => x.teams?.chatId === chat)!), uCache.get(chat)!);
    const asmNow = async () => assembleLedgerPlan(await loadLedgerReportData([O]), cfgN, 0);
    const base = await A.classifyDepsFor(O, [O]);
    const judgeOnly = async (chat: string, todo: string) => {
      const asm = await asmNow();
      const units = threadUnits(asm, SN).units;
      const target = units.find((x) => x.teams?.chatId === chat)!;
      const judged = new Set(units.filter((x) => x !== target).map((x) => x.itemKey));
      return runClassify(asm, SN, judged, 5, { ...base, model: async () => ({ open_item: true, kind: "action", todo, due: "Friday", quote: ASKN, confidence: "high", reason: "Asked directly.", category: "person_request" }) });
    };
    const stored = async (chat: string) => {
      const u = await uOf(chat);
      return (await pool.query<{ a: Record<string, unknown> | null }>(`SELECT result_ids->'action' a FROM chat.correspondence_ledger WHERE source = 'teams' AND source_item_id = $1`, [u.storeAt.sourceItemId])).rows[0]?.a ?? null;
    };
    const putV = async (chat: string, v: unknown) => {
      const u = await uOf(chat);
      await pool.query(`UPDATE chat.correspondence_ledger SET result_ids = result_ids || jsonb_build_object('action', $3::jsonb) WHERE source = $1 AND source_item_id = $2`, [u.storeAt.source, u.storeAt.sourceItemId, JSON.stringify(v)]);
    };
    const dropV = async (chat: string) => {
      const u = await uOf(chat);
      await pool.query(`UPDATE chat.correspondence_ledger SET result_ids = result_ids - 'action' WHERE source = 'teams' AND source_item_id = $1`, [u.storeAt.sourceItemId]);
    };
    const page = async () => {
      const p = await A.getActionsPage({ entra_email: O });
      if (p.status !== "ok") throw new Error(`page ${p.status}`);
      return p;
    };
    const groupsOf = (p: Awaited<ReturnType<typeof page>>, key: string) => (["rows", "unchecked", "held", "corrected", "answered"] as const).filter((g) => p[g].some((r) => r.itemKey === key));

    // AC-9: a REWORDED re-extraction of the SAME item links the earlier proposal instead of being hidden.
    const r1 = await judgeOnly(CR, "Test-Send the synthetic weekly report to Pat");
    const v1 = await stored(CR);
    const X = v1?.proposalId as string;
    await dropV(CR);
    const r2 = await judgeOnly(CR, "Test-Send the synthetic weekly report");
    const v2 = await stored(CR);
    const kR = (await uOf(CR)).itemKey;
    const pR = await page();
    const propsR = await pool.query(`SELECT DISTINCT proposal_id FROM chat.task_proposal_refs WHERE owner_email = $1 AND source = 'teams' AND source_item_id = $2`, [O, (await uOf(CR)).refItemId]);
    t("NO-AC9 GUARD (real SQL): a reworded to-do of the SAME item stores open with the EARLIER proposal id; the page lists ONE row with that id", [r1.open, !!X, r2.open, v2?.status, v2?.proposalId === X, v2?.onBoard ?? false, propsR.rows.length, groupsOf(pR, kR), pR.rows.find((r) => r.itemKey === kR)?.id === X], [1, true, 1, "open", true, false, 1, ["rows"], true]);

    // G4-a: that proposal row is DELETED -> the item is held (not unchecked, not dropped); the click re-proposes.
    await pool.query(`DELETE FROM chat.task_proposal_refs WHERE proposal_id = $1`, [X]);
    await pool.query(`DELETE FROM chat.task_proposals WHERE id = $1`, [X]);
    const before = modelCalls.n;
    const pG = await page();
    const heldG = pG.held.find((r) => r.itemKey === kR);
    t("NO-G4a-S1 GUARD (real page read): an open item whose proposal row was deleted is listed HELD with its own sentence, in no other group, no model call", [groupsOf(pG, kR), heldG?.heldReason, modelCalls.n - before], [["held"], HELD_REASON_TEXT.proposal_gone, 0]);
    const dG = await A.actOnHeldItemFor({ entra_email: O }, { itemKey: kR, action: "dismiss" });
    const vG = await stored(CR);
    const stG = vG?.proposalId ? (await pool.query<{ state: string }>(`SELECT state FROM chat.task_proposals WHERE id = $1`, [vG.proposalId])).rows[0]?.state : null;
    t("NO-G4a-S2 GUARD (real SQL): Dismiss on it -> a proposal exists again, written back (status still open), dismissed; the item leaves the page", [dG.ok, vG?.status, typeof vG?.proposalId === "string", stG, groupsOf(await page(), kR)], [true, "open", true, "dismissed", []]);

    // AC-10: the same to-do DISMISSED from another source stays hidden (onBoard + marker), in no group.
    const rA = await judgeOnly(CA, "Test-Send the synthetic weekly report to Pat");
    const vA = await stored(CA);
    await pool.query(`UPDATE chat.task_proposals SET state = 'dismissed' WHERE id = $1`, [vA?.proposalId]);
    const rB = await judgeOnly(CB, "Test-Send the synthetic weekly report to Pat");
    const vB = await stored(CB);
    const kB = (await uOf(CB)).itemKey;
    t("NO-AC10 GUARD (real SQL): a to-do dismissed from ANOTHER source -> stored onBoard + suppressedBy dismissed, in NO group", [rA.open, rB.open, vB?.onBoard, vB?.suppressedBy, vB?.proposalId ?? null, groupsOf(await page(), kB)], [1, 1, true, "dismissed", null, []]);

    // AC-12 / AC-22: a LEGACY stored row (open, no proposal) is held at once on the page read (no re-judge), then
    // Dismiss works on it through the existing F5 path.
    const uL = await uOf(CL);
    await putV(CL, { v: 1, key: uL.itemKey, inputVersion: CLASSIFIER_INPUT_VERSION.teams, status: "open", kind: "action", category: "person_request", confidence: "high", todo: "Test-Book the larger meeting room for the review", due: "Thursday", quote: ASKL, reason: "Asked.", answeredByReply: false, proposalId: null, at });
    const b2 = modelCalls.n;
    const pL = await page();
    t("NO-AC12 GUARD (real page read): a stored open verdict with no proposal is listed HELD (no_task_record sentence), not unchecked; no model call", [groupsOf(pL, uL.itemKey), pL.held.find((r) => r.itemKey === uL.itemKey)?.heldReason, modelCalls.n - b2], [["held"], HELD_REASON_TEXT.no_task_record, 0]);
    const dL = await A.actOnHeldItemFor({ entra_email: O }, { itemKey: uL.itemKey, action: "dismiss" });
    const vL = await stored(CL);
    t("NO-AC22 GUARD (real SQL): Dismiss on the legacy item -> ONE proposal written back, status still open, dismissed, gone from the page", [dL.ok, vL?.status, typeof vL?.proposalId === "string", groupsOf(await page(), uL.itemKey)], [true, "open", true, []]);

    // AC-25 / S-17: D5 on the stored shapes, real SQL.
    const uS = await uOf(CS);
    const pS = cand("Test-No d5 item", "test-no d5 item", "teams", uS.refItemId);
    await P.upsert(pS);
    const vS = (o: Record<string, unknown>) => ({ v: 1, key: uS.itemKey, inputVersion: CLASSIFIER_INPUT_VERSION.teams, status: "not_checked", kind: "action", category: "person_request", confidence: "high", todo: "x", due: null, quote: "y", reason: null, answeredByReply: false, proposalId: pS.id, at, ...o });
    const d5 = async (o: Record<string, unknown>) => (await putV(CS, vS(o)), A.proposalBacksActionsRow([O], [O], pS.id));
    const nullCheck = (await pool.query<{ isnull: boolean; inlist: boolean | null }>(`SELECT ('{"r":null}'::jsonb->>'r') IS NULL AS isnull, ('{"r":null}'::jsonb->>'r') IN ('quote_not_found','no_task_record') AS inlist`)).rows[0];
    t(
      "NO-AC25 GUARD (real SQL): D5 -- no_task_record backs its row; bad_shape, a JSON-null reason (S-17), case/space/dash spellings (S-13) and another owner do NOT; open still does",
      [await d5({ notCheckedReason: "no_task_record" }), await d5({ notCheckedReason: "bad_shape" }), await d5({ notCheckedReason: null }), await d5({ notCheckedReason: "No_Task_Record" }), await d5({ notCheckedReason: "no_task_record " }), await d5({ notCheckedReason: "no-task-record" }), (await d5({ notCheckedReason: "no_task_record" }), await A.proposalBacksActionsRow([OTHER], [OTHER], pS.id)), await d5({ status: "open" }), await d5({ notCheckedReason: "quote_not_found" })],
      [true, false, false, false, false, false, false, true, true],
    );
    // NORT-9 (red-team): D5 with NON-STRING reasons (JSON true / array / object) and a wrong-case status never backs.
    t("NORT-9 held (real SQL): D5 refuses a JSON true / array / object reason and a 'Not_Checked' status", [await d5({ notCheckedReason: true }), await d5({ notCheckedReason: ["no_task_record"] }), await d5({ notCheckedReason: { r: "no_task_record" } }), await d5({ status: "Not_Checked", notCheckedReason: "no_task_record" })], [false, false, false, false]);
    // NORT-10 (red-team): the page-read fallback. When the proposals read FAILS, loadProposalsById returns an empty map
    // (its catch swallows every error), so a DISMISSED item (uL, dismissed above) looks "deleted" and resurfaces as held
    // proposal_gone. The click must still write nothing (its existence check fails -> the fixed error).
    await pool.query(`ALTER TABLE chat.task_proposals RENAME TO task_proposals_rt`);
    let fbGroups: string[] = [], fbClick: unknown = null;
    const vBefore = JSON.stringify(await stored(CL));
    try {
      fbGroups = groupsOf(await page(), uL.itemKey);
      fbClick = await A.actOnHeldItemFor({ entra_email: O }, { itemKey: uL.itemKey, action: "approve" });
    } finally {
      await pool.query(`ALTER TABLE chat.task_proposals_rt RENAME TO task_proposals`);
    }
    t("NORT-10a held (real SQL): during a proposals read failure the click on the resurfaced item writes nothing", [JSON.stringify(await stored(CL)) === vBefore, (fbClick as { ok?: boolean })?.ok], [true, false]);
    // FIX (FIX-redteam-actions-no-orphans.md): the brief fixes the fallback to the pre-G4-a behaviour, read-only "Not
    // checked yet" (unchecked), never held. Exact value, so held (the defect) or rows still fail. Once the read works
    // again the dismissed item is in no group.
    t("NORT-10b GUARD (real SQL): during a proposals read failure a DISMISSED item is read-only unchecked, never held; after it, in no group", [fbGroups, groupsOf(await page(), uL.itemKey)], [["unchecked"], []]);
    // NORT-7 (real SQL, the server's owner-scoped state read). FIX verify-1: the old fixture dismissed the kept proposal
    // through a ref on the SAME thread, which resolves the thread (RESOLVED_PROPOSAL_STATES), so the unit left the plan
    // and the click was refused at the plan lookup, never at the state check. Now the kept proposal's only ref is on
    // ANOTHER thread (one proposal backing two threads), so the thread stays in the plan; the item is a legitimate G4-b
    // held item (open + live id + kind "none" = no section), shown held while the proposal is `proposed`. Then the
    // proposal is decided elsewhere: the ONLY thing left to refuse the click is the kept-proposal state check.
    const nProps = async () => Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM chat.task_proposals`)).rows[0]?.n);
    const propRow = async (id: string) => (await pool.query<{ state: string; u: string; c: unknown }>(`SELECT state, updated_at::text AS u, owner_correction AS c FROM chat.task_proposals WHERE id = $1`, [id])).rows[0] ?? null;
    const ASK7 = "Synthetic: could you please send the venue shortlist for the offsite by Wednesday?";
    const keptHeld = async (name: string) => {
      const chat = chatN(name);
      const ask = `${ASK7} Ref ${name}.`; // each fixture its own text and to-do (no tie with another thread's)
      await L.storeContent(O, [msgRow(chat, ask)] as never);
      const u = await uOf(chat);
      const p = cand(`Test-No ${name} item`, `test-no ${name} item`, "teams", teamsSourceItemId(chatN(`${name}_other`), "1"));
      await P.upsert(p);
      await putV(chat, { v: 1, key: u.itemKey, inputVersion: CLASSIFIER_INPUT_VERSION.teams, status: "open", kind: "none", category: "person_request", confidence: "high", todo: `Test-Send the venue shortlist ${name}`, due: "Wednesday", quote: ask, reason: "Asked.", answeredByReply: false, proposalId: p.id, at });
      return { chat, u, id: p.id };
    };
    const k7 = await keptHeld("nort7");
    const g7held = groupsOf(await page(), k7.u.itemKey);
    await pool.query(`UPDATE chat.task_proposals SET state = 'dismissed' WHERE id = $1`, [k7.id]);
    const inPlan7 = (await unitsNow()).units.some((x) => x.itemKey === k7.u.itemKey);
    const n7 = await nProps();
    const v7 = JSON.stringify(await stored(k7.chat));
    const r7 = JSON.stringify(await propRow(k7.id));
    const g7 = groupsOf(await page(), k7.u.itemKey);
    const c7 = await A.actOnHeldItemFor({ entra_email: O }, { itemKey: k7.u.itemKey, action: "dismiss" });
    t(
      "NORT-7 GUARD (real SQL): a legitimate G4-b held item (listed held while proposed, still in the plan) whose kept proposal is then DISMISSED -> in no group; the held click is refused, 0 proposals made, nothing written",
      [g7held, inPlan7, g7, c7, (await nProps()) - n7, JSON.stringify(await stored(k7.chat)) === v7, JSON.stringify(await propRow(k7.id)) === r7],
      [["held"], true, [], { ok: false, error: "That item isn't in your list." }, 0, true, true],
    );
    // FIX verify-1 FIX FIRST 2 (real SQL): the same legitimate G4-b held item, its kept proposal still `proposed`, but
    // corrected with Wrong? on THIS item version (the stored per-item map). The page lists it only under Corrected; the
    // held click is refused: 0 proposals made, nothing written (state still proposed, correction kept).
    const k8 = await keptHeld("corr8");
    const g8held = groupsOf(await page(), k8.u.itemKey);
    await pool.query(`UPDATE chat.task_proposals SET owner_correction = $2::jsonb WHERE id = $1`, [k8.id, JSON.stringify({ v: 2, items: { [k8.u.itemKey]: { reason: "not_mine", text: null, itemKey: k8.u.itemKey, at, withdrawnAt: null } } })]);
    const inPlan8 = (await unitsNow()).units.some((x) => x.itemKey === k8.u.itemKey);
    const n8 = await nProps();
    const v8 = JSON.stringify(await stored(k8.chat));
    const r8 = JSON.stringify(await propRow(k8.id));
    const g8 = groupsOf(await page(), k8.u.itemKey);
    const c8 = await A.actOnHeldItemFor({ entra_email: O }, { itemKey: k8.u.itemKey, action: "dismiss" });
    t(
      "NO-CORR-S1 GUARD (real SQL): a held item whose kept proposal (still proposed) was corrected with Wrong? on this item version -> only in Corrected; the held click is refused, 0 proposals made, nothing written",
      [g8held, inPlan8, g8, c8, (await nProps()) - n8, JSON.stringify(await stored(k8.chat)) === v8, JSON.stringify(await propRow(k8.id)) === r8, (await propRow(k8.id))?.state],
      [["held"], true, ["corrected"], { ok: false, error: "That item isn't in your list." }, 0, true, true, "proposed"],
    );
    t("NO-S17 observed (real PostgreSQL): ->> on a JSON null is SQL NULL, and NULL IN (...) is NULL (not true)", [nullCheck?.isnull, nullCheck?.inlist], [true, null]);
    // AC-7: the classify heartbeat line carries counts only.
    const logs: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    try {
      await A.actOnHeldItemFor({ entra_email: O }, { itemKey: uS.itemKey, action: "dismiss" });
    } finally {
      console.log = orig;
    }
    t("NO-AC7 the held-click log line carries no to-do, quote or sender", [logs.length > 0, logs.some((l) => /synthetic|Pat|weekly|Test-/i.test(l))], [true, false]);
  }

  // ── LAT-PG (AC-actions-label-autotask): the label auto-task against the REAL ledger + proposal store SQL ──────
  {
    const LT = await import("../src/features/huddle/lib/actions/label-autotask");
    const em = (id: string, categories: unknown, source: SourceItem["source"] = "email"): SourceItem => ({
      ...item(id, source),
      threadId: `lat-conv-${id}`,
      contentHash: `lat-${id}`,
      content: { kind: source === "sent" ? "sent" : "email", subject: `RE: Test-label item ${id}`, from: { name: "Pat Example", address: "pat@partner.example" }, to: [O], cc: [], receivedAt: "2026-11-27T10:00:00.000Z", conversationId: `lat-conv-${id}`, internetMessageId: null, bodyText: "Synthetic body.", isForward: false, ...(categories === undefined ? {} : { categories }) } as never,
    });
    await L.observe(O, [em("lat-e1", ["Action Needed"]), em("lat-e2", ["Action Needed"]), em("lat-e3", []), em("lat-e4", ["action needed"]), em("lat-t1", undefined, "teams"), em("lat-s1", undefined, "sent")]);
    await pool.query(`UPDATE chat.correspondence_ledger SET content = NULL, content_purged_at = now() WHERE source_item_id = 'lat-e2'`);
    // A Teams / Sent row that somehow carried categories must still never be read (AC-6.1 / AC-1.9).
    await pool.query(`UPDATE chat.correspondence_ledger SET content = content || '{"categories":["Action Needed"]}'::jsonb WHERE source_item_id IN ('lat-t1','lat-s1')`);
    const loaded = (await A.loadLabelRows([O])).filter((r) => r.sourceItemId.startsWith("lat-"));
    t("LAT-PG-1 GUARD (real SQL): the loader returns only unpurged EMAIL rows with a non-empty label list", loaded.map((r) => r.sourceItemId).sort(), ["lat-e1", "lat-e4"]);
    const board: { id: string; title: string }[] = [];
    let creates = 0;
    const deps = (fails = false) => ({
      store: P,
      openTasks: async () => board,
      createTask: async (title: string) => {
        creates++;
        if (fails) return { ok: false as const, error: "Couldn't add that task to your board." };
        board.push({ id: `pg-task-${creates}`, title });
        return { ok: true as const, taskId: `pg-task-${creates}` };
      },
      saveRecord: (id: string, r: import("../src/features/huddle/lib/actions/label-autotask").AutoTaskRecord) => A.saveAutoTaskRecord([O], id, r),
    });
    const only = (id: string) => async () => (await A.loadLabelRows([O])).filter((r) => r.sourceItemId === id);
    const r1 = await LT.runLabelAutoTask(O, [O], await only("lat-e1")(), ["Action Needed"], deps());
    const rec = (await pool.query(`SELECT result_ids->'autotask' a FROM chat.correspondence_ledger WHERE source_item_id = 'lat-e1'`)).rows[0]?.a;
    const prop = (await pool.query(`SELECT state, title, evidence, task_id FROM chat.task_proposals WHERE id = $1`, [rec?.proposalId])).rows[0];
    t("LAT-PG-2 GUARD (real SQL): label -> 1 approved proposal (stripped subject, label evidence, task id) + record done", [r1.created, creates, prop?.state, prop?.title, prop?.evidence, prop?.task_id, rec?.done], [1, 1, "approved", "Test-label item lat-e1", "Outlook label: Action Needed", "pg-task-1", true]);
    // The ledger reprocesses the row (claim + markProcessed): the record must survive.
    await pool.query(`UPDATE chat.correspondence_ledger SET status = 'pending', next_attempt_at = now() - interval '1 minute' WHERE source_item_id = 'lat-e1'`);
    const claimed = (await L.claimDue(O, ["email"], 50, 5)).filter((c) => c.sourceItemId === "lat-e1");
    for (const c of claimed) await L.markProcessed(c, { needs_you: ["x"] });
    const kept = (await pool.query(`SELECT result_ids ? 'autotask' k FROM chat.correspondence_ledger WHERE source_item_id = 'lat-e1'`)).rows[0]?.k;
    t("LAT-PG-3 GUARD (real SQL): markProcessed keeps result_ids.autotask (the once-per-email marker)", [claimed.length, kept], [1, true]);
    const r2 = await LT.runLabelAutoTask(O, [O], await only("lat-e1")(), ["Action Needed"], deps());
    t("LAT-PG-4 (real SQL): a later pass (rows re-read = a restart) creates nothing", [r2.created, r2.skippedDone, creates], [0, 1, 1]);
    t("LAT-PG-5 (real SQL): the thread lookup and the page map find the label proposal", [await A.labelProposalForThread([O], ["lat-e1", "nope"]), (await A.loadAutoTasked([O])).get("lat-e1")], [rec?.proposalId, rec?.proposalId]);
    // AC-3.27 persisted in the real ledger: 7 passes, each re-reading the row, createTask always failing.
    const before = creates;
    for (let i = 0; i < 7; i++) await LT.runLabelAutoTask(O, [O], await only("lat-e4")(), ["Action Needed"], deps(true));
    const rec4 = (await pool.query(`SELECT result_ids->'autotask' a FROM chat.correspondence_ledger WHERE source_item_id = 'lat-e4'`)).rows[0]?.a;
    const p4 = (await pool.query(`SELECT state FROM chat.task_proposals WHERE id = $1`, [rec4?.proposalId])).rows[0];
    t("LAT-PG-6 GUARD (real SQL): the retry cap is persisted in the ledger: 5 create attempts over 7 passes, then gave up, still proposed", [creates - before, rec4?.attempts, rec4?.gaveUp, p4?.state], [5, 5, true, "proposed"]);
    // LAT-PG-V2 (verifier V-2): A tasked; then A's label REMOVED and its content PURGED; then a labelled reply B in the
    // SAME conversation with ANOTHER title. The conversation map is read from the real ledger by thread_id.
    {
      const conv = (id: string, subject: string, categories: unknown): SourceItem => {
        const base = em(id, categories);
        return { ...base, threadId: "lat-conv-v2", content: { ...(base.content as object), subject, conversationId: "lat-conv-v2" } as never };
      };
      await L.observe(O, [conv("lat-v2a", "Test-label venue booking", ["Action Needed"])]);
      const la = (await A.loadLabelRows([O])).filter((r) => r.sourceItemId === "lat-v2a");
      const storedCid = (await pool.query(`SELECT thread_id, content->>'conversationId' c FROM chat.correspondence_ledger WHERE source_item_id = 'lat-v2a'`)).rows[0];
      t("LAT-PG-V2a (real SQL): the loader's thread_id = the stored content.conversationId (the plan's conversation id)", [la[0]?.threadId, storedCid?.thread_id, storedCid?.c], ["lat-conv-v2", "lat-conv-v2", "lat-conv-v2"]);
      const before = creates;
      await LT.runLabelAutoTask(O, [O], la, ["Action Needed"], { ...deps(), priorConversations: await A.loadAutoTaskConversations([O]) });
      // The owner clears the label, then the content is purged (both drop A from the labelled-row loader).
      await pool.query(`UPDATE chat.correspondence_ledger SET content = jsonb_set(content, '{categories}', '[]'::jsonb) WHERE source_item_id = 'lat-v2a'`);
      await pool.query(`UPDATE chat.correspondence_ledger SET content = NULL, content_purged_at = now() WHERE source_item_id = 'lat-v2a'`);
      await L.observe(O, [conv("lat-v2b", "RE: Test-label catering numbers", ["Action Needed"])]);
      const lb = (await A.loadLabelRows([O])).filter((r) => r.sourceItemId.startsWith("lat-v2"));
      const prior = await A.loadAutoTaskConversations([O]);
      await LT.runLabelAutoTask(O, [O], lb, ["Action Needed"], { ...deps(), priorConversations: prior });
      const recA = (await pool.query(`SELECT result_ids->'autotask' a FROM chat.correspondence_ledger WHERE source_item_id = 'lat-v2a'`)).rows[0]?.a;
      const recB = (await pool.query(`SELECT result_ids->'autotask' a FROM chat.correspondence_ledger WHERE source_item_id = 'lat-v2b'`)).rows[0]?.a;
      t("LAT-PG-V2 GUARD (real SQL): label removed + content purged, labelled reply, another title -> createTask total 1, reply decided on A's proposal", [creates - before, lb.map((r) => r.sourceItemId), prior.some((p) => p.threadId === "lat-conv-v2" && p.proposalId === recA?.proposalId), recB?.outcome, recB?.proposalId === recA?.proposalId], [1, ["lat-v2b"], true, "decided", true]);
      const srv = (await import("node:fs")).readFileSync(join(LIB, "actions/actions.server.ts"), "utf8");
      const passBody = srv.slice(srv.indexOf("export async function runLabelAutoTaskPass("), srv.indexOf("// ── AC8 (verifier VERIFY-report-saves-verdicts-1)"));
      t("LAT-PG-V2 the heartbeat pass hands the ledger-wide conversation map + a deadline to the pure pass", [passBody.includes("await loadAutoTaskConversations(owners)"), passBody.includes("priorConversations,"), passBody.includes("deadlineMs: startMs + LABEL_AUTOTASK_BUDGET_MS")], [true, true, true]);
    }
    // LAT-PG-F3 (verifier loop-2 F-3): the REAL heartbeat label pass (runLabelAutoTaskPass: real loader, real
    // conversation map, real proposal store, real pg advisory lock), two passes OVERLAPPING as on two instances. Only
    // the journey-facing board read / create are replaced (a counter). Synthetic data only.
    {
      const { assembleLedgerPlan } = await import("../src/features/huddle/lib/correspondence/report-from-ledger");
      const { loadLedgerReportData } = await import("../src/features/huddle/lib/correspondence/report-from-ledger.server");
      const { parseFeedsConfig } = await import("../src/features/huddle/lib/external-feeds/onedrive-feed");
      const { ACTIONS_SETTINGS_DEFAULT } = await import("../src/features/huddle/lib/actions/actions");
      const conv = (id: string, thread: string, subject: string): SourceItem => {
        const base = em(id, ["Action Needed"]);
        return { ...base, threadId: thread, content: { ...(base.content as object), subject, conversationId: thread } as never };
      };
      await L.observe(O, [conv("lat-f3a", "lat-conv-f3", "Test-label venue walkthrough"), conv("lat-f3b", "lat-conv-f3", "RE: Test-label seating chart")]);
      const parsed = parseFeedsConfig(process.env.HUDDLE_ONEDRIVE_FEEDS);
      const cfgL = { ...parsed!, owner: O };
      const sL = { ...ACTIONS_SETTINGS_DEFAULT, autoTaskLabels: ["Action Needed"] };
      const asmL = async () => assembleLedgerPlan(await loadLedgerReportData([O]), cfgL, 0);
      let f3Creates = 0;
      let firstSeen!: () => void;
      const seen = new Promise<void>((r) => (firstSeen = r));
      let openGate!: () => void;
      const gate = new Promise<void>((r) => (openGate = r));
      // VERIFY-1 #5: the real heartbeat pass below must NEVER reach journey. A sentinel journey proxy is configured (as in
      // an environment with JOURNEY_PROXY_URL / TOKEN set) and every fetch to it is counted and refused; the details
      // writer and reader are stubbed in f3Deps, so the count must stay 0. Synthetic, non-routable host.
      const SENTINEL = "https://journey-sentinel.invalid";
      const envBefore = { url: process.env.JOURNEY_PROXY_URL, token: process.env.JOURNEY_PROXY_TOKEN };
      process.env.JOURNEY_PROXY_URL = SENTINEL;
      process.env.JOURNEY_PROXY_TOKEN = "synthetic-token";
      const realFetch = globalThis.fetch;
      let journeyFetches = 0;
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (u.startsWith(SENTINEL)) {
          journeyFetches++;
          return new Response("refused by test", { status: 503 });
        }
        return realFetch(input, init);
      }) as typeof fetch;
      const f3Details = { updates: 0, reads: 0 };
      const f3Deps = {
        updateTaskDescription: async () => {
          f3Details.updates++;
          return true;
        },
        readTaskDescription: async () => {
          f3Details.reads++;
          return { description: null };
        },
        openTasks: async () => [] as { id: string; title: string }[],
        createTask: async () => {
          f3Creates++;
          const n = f3Creates;
          if (n === 1) {
            firstSeen();
            await gate; // pass 1 is mid-create, still holding the lock, while pass 2 starts
          }
          return { ok: true as const, taskId: `f3-task-${n}` };
        },
      };
      const pass = async () => A.runLabelAutoTaskPass(cfgL, sL, await asmL(), new Map(), [O], Date.now(), { deps: f3Deps });
      const p1 = pass();
      const inCreate = await Promise.race([seen.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 10_000))]);
      let r2: Awaited<ReturnType<typeof pass>> | "threw" = null;
      try {
        r2 = await pass(); // the "other instance": overlaps pass 1, whose create is still in flight
      } catch {
        r2 = "threw";
      }
      openGate();
      const r1 = await p1;
      const recF = async (id: string) => (await pool.query(`SELECT result_ids->'autotask' a FROM chat.correspondence_ledger WHERE source_item_id = $1`, [id])).rows[0]?.a;
      const ra = await recF("lat-f3a");
      const rb = await recF("lat-f3b");
      t(
        "LAT-PG-F3 GUARD (real SQL + real advisory lock): two OVERLAPPING heartbeat label passes, two emails of one conversation, different titles -> createTask total 1",
        [inCreate, f3Creates, r1?.created, r2 === null, [ra?.proposalId, rb?.proposalId].filter(Boolean).length > 0, ra?.proposalId === rb?.proposalId],
        [true, 1, 1, true, true, true],
      );
      const r3 = await pass();
      t("LAT-PG-F3b (real SQL): a later pass after both creates nothing more", [f3Creates, r3?.created ?? 0], [1, 0]);

      // LAT-PG-V2-1 (VERIFY-2 #1, the loop-1 `decided` scope addition withdrawn): loadDetailsRows on the REAL ledger
      // never selects a `decided` or `on_board` record, labelled or not, started or not.
      {
        await L.observe(O, [em("lat-d1", ["Action Needed"]), em("lat-d2", []), em("lat-d3", ["Action Needed"]), em("lat-d4", []), em("lat-d5", ["Action Needed"])]);
        const setRec = (id: string, rec: unknown) => pool.query(`UPDATE chat.correspondence_ledger SET result_ids = COALESCE(result_ids, '{}'::jsonb) || jsonb_build_object('autotask', $2::jsonb) WHERE source_item_id = $1`, [id, JSON.stringify(rec)]);
        await setRec("lat-d1", { proposalId: "lat-pd", attempts: 0, done: true, outcome: "decided" });
        await setRec("lat-d2", { proposalId: "lat-pd", attempts: 0, done: true, outcome: "decided" });
        await setRec("lat-d3", { proposalId: "lat-pd", attempts: 0, done: true, outcome: "on_board" });
        await setRec("lat-d4", { proposalId: "lat-pd", attempts: 0, done: true, outcome: "decided", details: "failed", detailsAttempts: 1 });
        await setRec("lat-d5", { proposalId: null, attempts: 0, done: true, outcome: "decided" });
        const dl = (await A.loadDetailsRows([O])).map((r) => r.sourceItemId).filter((x) => x.startsWith("lat-d")).sort();
        t("LAT-PG-V2-1 GUARD (real SQL): decided (labelled, unlabelled, started, no proposal) and on_board -> none selected", dl, []);
        // LAT-PG-V2-2 (VERIFY-2 #2): the attached-proposals read on the REAL ledger -> exactly the attached records' proposals.
        await setRec("lat-d1", { proposalId: "lat-pa", attempts: 0, done: true, outcome: "created", details: "attached", detailsAttached: true });
        await setRec("lat-d2", { proposalId: "lat-pb", attempts: 0, done: true, outcome: "created", details: "failed", detailsAttempts: 1 });
        const ap = (await A.loadAttachedDetailsProposals([O])).filter((x) => x.startsWith("lat-p")).sort();
        t("LAT-PG-V2-2 (real SQL): loadAttachedDetailsProposals returns the attached record's proposal only", ap, ["lat-pa"]);
        // LAT-PG-V2-3 (VERIFY-2 #3): 205 OLDER rows the pass will never act on (created, unstarted, label removed / another
        // label / purged; at the attempt cap; gave up) no longer fill the oldest-200 window ahead of NEWER qualifying rows.
        {
          const stale = Array.from({ length: 201 }, (_, i) => em(`lat-dst-${String(i).padStart(3, "0")}`, i % 2 ? [] : ["FYI"]));
          await L.observe(O, [...stale, em("lat-dpg", ["Action Needed"]), em("lat-dcap", ["Action Needed"]), em("lat-dgu", ["Action Needed"]), em("lat-dnd", ["Action Needed"]), em("lat-dq1", [" action\u00a0NEEDED "]), em("lat-dq2", [])]);
          const created = JSON.stringify({ proposalId: "lat-pq", attempts: 0, done: true, outcome: "created" });
          await pool.query(`UPDATE chat.correspondence_ledger SET item_at = '2020-01-01T00:00:00Z', result_ids = COALESCE(result_ids, '{}'::jsonb) || jsonb_build_object('autotask', $1::jsonb) WHERE source_item_id LIKE 'lat-dst-%' OR source_item_id IN ('lat-dpg', 'lat-dcap', 'lat-dgu', 'lat-dnd')`, [created]);
          await pool.query(`UPDATE chat.correspondence_ledger SET content = NULL, content_purged_at = now() WHERE source_item_id = 'lat-dpg'`);
          await setRec("lat-dcap", { proposalId: "lat-pq", attempts: 0, done: true, outcome: "created", details: "failed", detailsAttempts: 5 });
          await setRec("lat-dgu", { proposalId: "lat-pq", attempts: 0, done: true, outcome: "created", details: "failed", detailsAttempts: 1, detailsGaveUp: true });
          await setRec("lat-dnd", { proposalId: "lat-pq", attempts: 0, done: false, outcome: "created" });
          await pool.query(`UPDATE chat.correspondence_ledger SET item_at = '2026-11-29T00:00:00Z' WHERE source_item_id IN ('lat-dq1', 'lat-dq2')`);
          await setRec("lat-dq1", { proposalId: "lat-pq", attempts: 0, done: true, outcome: "created" });
          await setRec("lat-dq2", { proposalId: "lat-pq", attempts: 0, done: true, outcome: "created", details: "failed", detailsAttempts: 1, label: "Action Needed" });
          const got = (await A.loadDetailsRows([O], ["Action Needed"])).map((r) => r.sourceItemId).filter((x) => /^lat-d(st|q|pg|cap|gu|nd)/.test(x)).sort();
          t("LAT-PG-V2-3 GUARD (real SQL): 205 older never-actionable rows do not block the newer qualifying ones (label NBSP / case variant, step already started)", got, ["lat-dq1", "lat-dq2"]);
          const rows = await A.loadDetailsRows([O], ["Action Needed"]);
          t("LAT-PG-V2-3 every selected row is one the pure pass acts on (detailsCandidate true)", rows.filter((r) => r.sourceItemId.startsWith("lat-d")).every((r) => LT.detailsCandidate(r, ["Action Needed"])), true);
          t("LAT-PG-V2-3 no configured labels -> only rows whose step already started", (await A.loadDetailsRows([O], [])).map((r) => r.sourceItemId).filter((x) => /^lat-d(st|q|pg|cap|gu|nd)/.test(x)), ["lat-dq2"]);
        }
        // Close these rows for BOTH steps so the passes below neither create for them nor back-fill them.
        await pool.query(`UPDATE chat.correspondence_ledger SET result_ids = result_ids || '{"autotask":{"proposalId":null,"attempts":0,"done":true,"outcome":"decided"}}'::jsonb WHERE source_item_id LIKE 'lat-d%'`);
      }

      // LAT-PG-F3L: the lock query FAILS -> the pass creates nothing (never create without the lock).
      await L.observe(O, [conv("lat-f3c", "lat-conv-f3c", "Test-label badge printing")]);
      const before = f3Creates;
      const brokenPool = {
        connect: async () => ({
          query: async () => {
            throw new Error("synthetic lock query failure");
          },
          release: () => undefined,
        }),
      };
      let lockThrew = false;
      let lockRes: unknown = "unset";
      try {
        lockRes = await A.runLabelAutoTaskPass(cfgL, sL, await asmL(), new Map(), [O], Date.now(), { deps: f3Deps, lockPool: brokenPool });
      } catch {
        lockThrew = true;
      }
      t("LAT-PG-F3L GUARD (real SQL): the lock query fails -> the pass throws before any work and creates nothing, no record written", [lockThrew, lockRes, f3Creates - before, (await recF("lat-f3c")) ?? null], [true, "unset", 0, null]);
      // The real lock held by ANOTHER session (another instance) -> this tick does nothing; once free, the pass runs.
      const other = await pool.connect();
      await other.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [A.LABEL_AUTOTASK_LOCK_KEY]);
      const heldRes = await A.runLabelAutoTaskPass(cfgL, sL, await asmL(), new Map(), [O], Date.now(), { deps: f3Deps });
      const whileHeld = f3Creates - before;
      await other.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [A.LABEL_AUTOTASK_LOCK_KEY]);
      other.release();
      const freeRes = await A.runLabelAutoTaskPass(cfgL, sL, await asmL(), new Map(), [O], Date.now(), { deps: f3Deps });
      const leaked = (await pool.query(`SELECT count(*)::int n FROM pg_locks WHERE locktype = 'advisory' AND granted`)).rows[0]?.n;
      t("LAT-PG-F3H (real SQL): lock held by another session -> null, 0 creates; released -> the pass creates 1; no advisory lock left held", [parsed !== null, heldRes, whileHeld, freeRes?.created, f3Creates - before, leaked], [true, null, 0, 1, 1, 0]);
      // LAT-PG-F3D (VERIFY-1 #6): the details-row query FAILS -> creation still happens; the failure is a counted kind.
      await L.observe(O, [conv("lat-f3d", "lat-conv-f3d", "Test-label catering headcount")]);
      const beforeD = f3Creates;
      let dRes: Awaited<ReturnType<typeof A.runLabelAutoTaskPass>> | "threw" = null;
      try {
        dRes = await A.runLabelAutoTaskPass(cfgL, sL, await asmL(), new Map(), [O], Date.now(), {
          deps: f3Deps,
          loadDetailsRows: async () => {
            throw new Error("synthetic details query failure");
          },
        });
      } catch {
        dRes = "threw";
      }
      const dOk = dRes && dRes !== "threw" ? dRes : null;
      t("LAT-PG-F3D GUARD (real SQL, VERIFY-1 #6): the details query throws -> the pass does not throw, the labelled email is still created (1), kind details_load_failed", [dRes === "threw", f3Creates - beforeD, dOk?.created, dOk?.kinds["autotask:details_load_failed"], (await recF("lat-f3d"))?.outcome], [false, 1, 1, 1, "created"]);
      globalThis.fetch = realFetch;
      for (const [k, v] of [["JOURNEY_PROXY_URL", envBefore.url], ["JOURNEY_PROXY_TOKEN", envBefore.token]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      t("LAT-PG-F3J GUARD (VERIFY-1 #5): with a journey proxy configured, the real heartbeat passes made 0 journey calls; the details step ran through the stubs", [journeyFetches, f3Details.updates > 0, f3Details.reads > 0], [0, true, true]);
    }
  }

} catch (e) {
  fail++;
  console.log(`FAIL harness: ${e instanceof Error ? `${e.name}: ${e.message}` : "error"}`);
} finally {
  try {
    const { getSharedPool } = await import("../src/features/huddle/lib/db/shared-pool.server");
    await getSharedPool().end();
  } catch {
    /* already closed */
  }
  stop();
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
