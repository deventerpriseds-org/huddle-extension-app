// Synthetic probe (verifier loop 2). example.test data only.
const ROOT = `${import.meta.dir}/../../src/features/huddle/lib`;
const LT = await import(`${ROOT}/actions/label-autotask.ts`);
const PR = await import(`${ROOT}/proposals/proposals.ts`);
const OWN = "owner@example.test";
const OWNS = [OWN];
const LABEL = "ToDo";

type Row = any;
const memStore = () => {
  const rows = new Map<string, Row>();
  const refs = new Map<string, string>();
  const out = (r?: Row) => (r ? (({ lease: _l, ...x }) => structuredClone(x))(r) : null);
  const s: any = {
    rows,
    async upsert(p: any) {
      const rk = [p.owner, p.ref.source, p.ref.sourceItemId, p.normTitle].join("|");
      if (refs.has(rk)) return { kind: "seen", id: refs.get(rk)! };
      rows.set(p.id, { id: p.id, owner: p.owner, state: "proposed", title: p.title, originalTitle: p.title, normTitle: p.normTitle, edited: false, evidence: p.evidence, assignee: null, dueText: null, dueDate: null, sources: [{ ...p.ref }], taskId: null, createdAt: "2026-11-28T00:00:00Z", decidedAt: null, lease: 0 });
      refs.set(rk, p.id);
      return { kind: "created", id: p.id };
    },
    async priorRelated(_o: any, ref: any, norm: string) {
      const same = (r: Row) => r.sources.some((x: any) => x.source === ref.source && x.sourceItemId === ref.sourceItemId);
      return [...rows.values()].filter((r) => same(r) || (r.normTitle === norm && r.state === "dismissed")).map((r) => ({ id: r.id, normTitle: r.normTitle, state: r.state, sameItem: same(r) }));
    },
    async listActive() { return []; },
    async getMany(_o: any, ids: string[]) { return ids.map((i) => rows.get(i)).filter(Boolean).map((r) => out(r)!); },
    async claimApprove(_o: any, id: string) {
      const r = rows.get(id);
      if (!r) return { claimed: false, row: null };
      if (r.state !== "proposed" || r.lease) return { claimed: false, row: out(r) };
      r.lease = 1;
      return { claimed: true, row: out(r) };
    },
    async finishApprove(id: string, taskId: string | null) {
      const r = rows.get(id);
      if (!r || r.state !== "proposed") return null;
      Object.assign(r, { state: "approved", taskId, lease: 0 });
      return out(r);
    },
    async releaseApprove(id: string) { const r = rows.get(id); if (r) r.lease = 0; },
    async decide(_o: any, id: string, state: string) { const r = rows.get(id)!; r.state = state; return { applied: true, row: out(r) }; },
    async edit() { return { applied: false, row: null }; },
  };
  return s;
};

const world = (board: { id: string; title: string; description: string | null }[]) => {
  const store = memStore();
  const recs = new Map<string, any>();
  const upd: { taskId: string; description: string }[] = [];
  let creates = 0;
  const deps: any = {
    store,
    openTasks: async () => board.map((x) => ({ ...x })),
    createTask: async (title: string) => { creates++; const id = `new-${creates}`; board.push({ id, title, description: "parser text" }); return { ok: true, taskId: id }; },
    saveRecord: async (id: string, r: any) => { recs.set(id, structuredClone(r)); },
    updateTaskDescription: async (taskId: string, description: string) => { upd.push({ taskId, description }); const t = board.find((x) => x.id === taskId); if (t) t.description = description; return true; },
    readTaskDescription: async (taskId: string) => { const t = board.find((x) => x.id === taskId); return t ? { description: t.description } : null; },
    timeZone: "America/New_York",
  };
  const withRec = (x: any) => ({ ...x, record: recs.get(x.sourceItemId) ?? x.record ?? null });
  const pass = (rows: any[], detailsRows: any[] = []) => LT.runLabelAutoTask(OWN, OWNS, rows.map(withRec), [LABEL], { ...deps, detailsRows: detailsRows.map(withRec) });
  return { store, recs, upd, board, pass, get creates() { return creates; } };
};
const email = (id: string, subject: string, at: string, conv: string) => ({ sourceItemId: id, subject, at, receivedAt: at, categories: [LABEL], threadId: conv, from: { name: "Pat Example", address: "pat@example.test" }, thread: { conversationKey: `conv:${conv}`, verdict: null }, inPlan: false });

const DB = await import(`${ROOT}/actions/email-details-block.ts`);
// Claim 1: older PROPOSED proposal of this email titled with an older to-do; current verdict none / not_checked / stale.
for (const status of ["none", "not_checked", "stale", "open-empty-todo"]) {
  const w = world([]);
  const E = email("E1", "Quarterly numbers", "2026-11-20T10:00:00Z", "C9");
  const oldPid = "p-old";
  await w.store.upsert({ id: oldPid, owner: OWN, title: "Send Pat the old draft", normTitle: PR.titleKey("Send Pat the old draft"), evidence: "q", assignee: null, dueText: null, dueDate: null, ref: { source: "email", sourceItemId: "E1", at: null } });
  const verdict = status === "stale" ? null : status === "open-empty-todo" ? { status: "open", todo: null, proposalId: oldPid, onBoard: false, reason: "r" } : { status, todo: null, proposalId: oldPid, onBoard: false };
  const row = { ...E, thread: { conversationKey: "conv:C9", verdict } };
  await w.pass([row]);
  console.log("C1", status, "created title:", JSON.stringify(w.board[0]?.title), "creates", w.creates);
}
// Claim 4: strip edges
const blk = "From email (Outlook label: ToDo)\nSender: Pat <pat@example.test>\nSubject: S\nReceived: Mon";
const cases: [string, string][] = [
  ["top+blank", `${blk}\n\nowner`],
  ["top no blank", `${blk}\nowner`],
  ["middle", `owner1\n\n${blk}\n\nowner2`],
  ["two blocks", `${blk}\n\n${blk}\n\nowner`],
  ["crlf", `owner\r\n${blk.replace(/\n/g, "\r\n")}\r\n\r\nmore`],
  ["lookalike only", "From email (Outlook label: X)\nnot a block"],
  ["no block", "  plain  text \r\n"],
];
for (const [n, d] of cases) console.log("C4", n, JSON.stringify(DB.stripEmailDetailsBlock(d)));
// Scope: 3 emails -> 1 hand-approved proposal (task created by the approval, NOT pre-existing) -> exactly 1 write.
{
  const w = world([]);
  const pid = "p-3";
  await w.store.upsert({ id: pid, owner: OWN, title: "Order parts", normTitle: PR.titleKey("Order parts"), evidence: "q", assignee: null, dueText: null, dueDate: null, ref: { source: "email", sourceItemId: "X1", at: null } });
  await w.store.claimApprove(OWNS, pid);
  w.board.push({ id: "T3", title: "Order parts", description: "jp" });
  await w.store.finishApprove(pid, "T3");
  const dec = { proposalId: pid, attempts: 0, done: true, outcome: "decided" };
  const X = [["X1", "2026-11-21T09:00:00Z"], ["X2", "2026-11-20T09:00:00Z"], ["X3", "2026-11-22T09:00:00Z"]].map(([id, at]) => ({ ...email(id, `Order parts ${id}`, at, "C10"), record: dec }));
  const r1 = await w.pass([], X);
  console.log("S3 pass1 writes", w.upd.length, "subject line", w.upd[0]?.description.split("\n")[2], "same_task", r1.kinds["autotask:details_same_task"]);
  await w.pass([], X);
  console.log("S3 pass2 writes total", w.upd.length, "details", ["X1", "X2", "X3"].map((i) => w.recs.get(i)?.details).join(","), "outcomes", ["X1", "X2", "X3"].map((i) => w.recs.get(i)?.outcome).join(","));
}
// (d) record-then-act: the attempt record cannot be saved -> no journey read, no write.
{
  const w = world([]);
  let reads = 0;
  const E = email("D1", "Call vendor", "2026-11-21T09:00:00Z", "C11");
  const deps2: any = { store: w.store, openTasks: async () => w.board.map((x) => ({ ...x })), createTask: async (t: string) => { w.board.push({ id: "T9", title: t, description: "pt" }); return { ok: true, taskId: "T9" }; },
    saveRecord: async (id: string, r: any) => { if (r.details === "attempting") throw new Error("x"); w.recs.set(id, r); },
    updateTaskDescription: async () => { w.upd.push({ taskId: "T9", description: "" }); return true; },
    readTaskDescription: async () => { reads++; return { description: "pt" }; }, timeZone: "America/New_York" };
  const r = await LT.runLabelAutoTask(OWN, OWNS, [E], [LABEL], deps2);
  console.log("D record-then-act: reads", reads, "writes", w.upd.length, "rec", w.recs.get("D1")?.outcome, w.recs.get("D1")?.details, JSON.stringify(r.kinds));
}

