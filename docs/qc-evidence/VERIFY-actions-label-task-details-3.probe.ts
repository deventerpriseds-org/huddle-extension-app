// WHAT: verifier loop-3 probe. Loop-2 probes P1-P4 kept verbatim (deps WITHOUT attachedProposalIds, the loop-2 shape),
//       plus R-variants that wire attachedProposalIds the way the heartbeat does, plus P5/P6 (task_has_block on the
//       creating record). Synthetic example.test data only.
// EVIDENCE: docs/qc-evidence/VERIFY-actions-label-task-details-3.md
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
  // loop-3: when `real` is set, attachedProposalIds is derived from the saved records exactly as
  // loadAttachedDetailsProposals does (detailsAttached = true AND proposalId set); `attachedOverride` forces a value.
  const st: any = { real: false, attachedOverride: undefined as any };
  const attachedNow = () => [...new Set([...recs.values()].filter((r: any) => r.detailsAttached === true && r.proposalId).map((r: any) => r.proposalId))];
  const pass = (rows: any[], detailsRows: any[] = []) => LT.runLabelAutoTask(OWN, OWNS, rows.map(withRec), [LABEL], { ...deps, detailsRows: detailsRows.map(withRec), ...(st.attachedOverride !== undefined ? { attachedProposalIds: st.attachedOverride } : st.real ? { attachedProposalIds: attachedNow() } : {}) });
  return { store, recs, upd, board, pass, st, deps, get creates() { return creates; } };
};
const email = (id: string, subject: string, at: string, conv: string) => ({ sourceItemId: id, subject, at, receivedAt: at, categories: [LABEL], threadId: conv, from: { name: "Pat Example", address: "pat@example.test" }, thread: { conversationKey: `conv:${conv}`, verdict: null }, inPlan: false });

// P1: fully automated. The owner's OWN pre-existing task has the email's title. Email A links it (on_board);
// its labelled reply B in the same conversation is recorded `decided` on A's proposal. Next pass: back-fill?
{
  const w = world([{ id: "OWN-1", title: "Invoice question", description: "my own notes" }]);
  const A = email("A", "Invoice question", "2026-11-29T10:00:00Z", "C1");
  const B = email("B", "Invoice question", "2026-11-29T11:00:00Z", "C1");
  const r1 = await w.pass([A, B]);
  console.log("P1 pass1 outcomes", w.recs.get("A")?.outcome, w.recs.get("B")?.outcome, "B.pid", w.recs.get("B")?.proposalId, "prop", JSON.stringify([...w.store.rows.values()].map((r: any) => [r.state, r.taskId])), "creates", w.creates, "upd", w.upd.length);
  const r2 = await w.pass([A, B], [A, B]);
  console.log("P1 pass2 upd", JSON.stringify(w.upd.map((u) => [u.taskId, u.description.split("\n")[0], u.description.endsWith("my own notes")])), "kinds", JSON.stringify(r2.kinds));
}
// P1b: same, B arrives in a LATER pass (cross-pass sibling via convProposals).
{
  const w = world([{ id: "OWN-1", title: "Invoice question", description: "my own notes" }]);
  const A = email("A", "Invoice question", "2026-11-29T10:00:00Z", "C1");
  const B = email("B", "Invoice question", "2026-11-29T11:00:00Z", "C1");
  await w.pass([A]);
  await w.pass([A, B]);
  console.log("P1b outcomes", w.recs.get("A")?.outcome, w.recs.get("B")?.outcome);
  const r3 = await w.pass([A, B], [A, B]);
  console.log("P1b pass3 upd", JSON.stringify(w.upd.map((u) => [u.taskId, u.description.split("\n")[0]])), JSON.stringify(r3.kinds));
}
// P2: hand-approved in Actions while the owner's same-title task was on the board (engine skip -> finishApprove(existing.id)).
{
  const w = world([{ id: "OWN-2", title: "Renew parking permit", description: "owner wrote this" }]);
  const pid = "p-hand";
  await w.store.upsert({ id: pid, owner: OWN, title: "Renew parking permit", normTitle: PR.titleKey("Renew parking permit"), evidence: "q", assignee: null, dueText: null, dueDate: null, ref: { source: "email", sourceItemId: "H", at: null } });
  await w.store.claimApprove(OWNS, pid);
  await w.store.finishApprove(pid, "OWN-2");
  const H = { ...email("H", "Renew parking permit", "2026-11-29T09:00:00Z", "C2"), record: { proposalId: pid, attempts: 0, done: true, outcome: "decided" } };
  const r = await w.pass([H], [H]);
  console.log("P2 upd", JSON.stringify(w.upd.map((u) => [u.taskId, u.description.split("\n")[0], u.description.endsWith("owner wrote this")])), JSON.stringify(r.kinds));
}
// P3: block-on-block. A created + attached its block. Owner then put a line ABOVE the block. Labelled reply B (decided
// on A's proposal, a later pass) -> back-fill?
{
  const w = world([]);
  const A = email("A", "Ship sample kit", "2026-11-29T10:00:00Z", "C3");
  await w.pass([A]);
  const t = w.board[0];
  console.log("P3 after A", w.recs.get("A")?.outcome, w.recs.get("A")?.details, "upd", w.upd.length);
  t.description = "Owner line on top\n" + t.description; // owner edit
  const B = email("B", "Ship sample kit", "2026-11-29T12:00:00Z", "C3");
  await w.pass([A, B]);
  console.log("P3 B outcome", w.recs.get("B")?.outcome, w.recs.get("B")?.proposalId === w.recs.get("A")?.proposalId);
  const r = await w.pass([A, B], [A, B]);
  const d = w.board[0].description ?? "";
  console.log("P3 upd total", w.upd.length, "marker lines in final desc", d.split("\n").filter((l) => l.startsWith("From email (Outlook label: ")).length, JSON.stringify(r.kinds));
}
// P4: owner DELETED the block A attached; later labelled reply B re-adds it?
{
  const w = world([]);
  const A = email("A", "Book venue", "2026-11-29T10:00:00Z", "C4");
  await w.pass([A]);
  w.board[0].description = "parser text";
  const B = email("B", "Book venue", "2026-11-29T12:00:00Z", "C4");
  await w.pass([A, B]);
  const r = await w.pass([A, B], [A, B]);
  console.log("P4 upd total", w.upd.length, "final starts with block", (w.board[0].description ?? "").startsWith("From email"), JSON.stringify(r.kinds));
}

// ── loop 3 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const marks = (d: string | null) => (d ?? "").split("\n").filter((l) => l.startsWith("From email (Outlook label: ")).length;
// P3R / P4R: P3 / P4 with the heartbeat's attached list wired.
{
  const w = world([]); w.st.real = true;
  const A = email("A", "Ship sample kit", "2026-11-29T10:00:00Z", "C3");
  await w.pass([A]);
  w.board[0].description = "Owner line on top\n" + w.board[0].description;
  const B = email("B", "Ship sample kit", "2026-11-29T12:00:00Z", "C3");
  await w.pass([A, B]);
  const r = await w.pass([A, B], [A, B]);
  console.log("P3R A", w.recs.get("A")?.outcome, w.recs.get("A")?.details, "B", w.recs.get("B")?.outcome, "upd total", w.upd.length, "marks", marks(w.board[0].description), JSON.stringify(r.kinds));
}
{
  const w = world([]); w.st.real = true;
  const A = email("A", "Book venue", "2026-11-29T10:00:00Z", "C4");
  await w.pass([A]);
  w.board[0].description = "parser text";
  const B = email("B", "Book venue", "2026-11-29T12:00:00Z", "C4");
  await w.pass([A, B]);
  const r = await w.pass([A, B], [A, B]);
  console.log("P4R upd total", w.upd.length, "marks", marks(w.board[0].description), JSON.stringify(r.kinds));
}
// P5a: single new email, real attached list -> must write 1 block, details attached.
{
  const w = world([]); w.st.real = true;
  const A = email("A", "Order toner", "2026-11-29T10:00:00Z", "C5");
  const r = await w.pass([A]);
  console.log("P5a A", w.recs.get("A")?.outcome, w.recs.get("A")?.details, "upd", w.upd.length, "marks", marks(w.board[0]?.description ?? null), JSON.stringify(r.kinds));
}
// P5b: creating pass with an UNREADABLE attached list (null) -> 0 writes, record retryable; next pass (list ok) -> 1.
{
  const w = world([]); w.st.attachedOverride = null;
  const A = email("A", "Call plumber", "2026-11-29T10:00:00Z", "C6");
  const r1 = await w.pass([A]);
  const rec1 = structuredClone(w.recs.get("A"));
  w.st.attachedOverride = undefined; w.st.real = true;
  const r2 = await w.pass([A], [A]);
  console.log("P5b pass1", rec1?.outcome, rec1?.details, "attempts", rec1?.detailsAttempts, JSON.stringify(r1.kinds), "| pass2", w.recs.get("A")?.details, "upd", w.upd.length, JSON.stringify(r2.kinds));
}
// P5c: creating pass while an UNRELATED attached record exists -> still writes its own block.
{
  const w = world([]); w.st.real = true;
  const A = email("A", "Pay invoice 1", "2026-11-29T10:00:00Z", "C7");
  await w.pass([A]);
  const B = email("B", "Renew domain", "2026-11-29T11:00:00Z", "C8");
  const r = await w.pass([A, B]);
  console.log("P5c B", w.recs.get("B")?.outcome, w.recs.get("B")?.details, "upd total", w.upd.length, "marks per task", w.board.map((t) => marks(t.description)).join(","), JSON.stringify(r.kinds));
}
// P5d: journey hands back the SAME task id (createTask dedup) for a second, different email after the first attached
//      -> second is task_has_block (intended one-block-per-task), the first block untouched, 1 marker line.
{
  const w = world([]); w.st.real = true;
  const A = email("A", "Prep board deck", "2026-11-29T10:00:00Z", "C9");
  await w.pass([A]);
  const T = w.board[0];
  w.deps.createTask = async () => ({ ok: true, taskId: T.id });
  const B = email("B", "Prep quarterly numbers", "2026-11-29T11:00:00Z", "C10");
  const r = await w.pass([A, B]);
  console.log("P5d B", w.recs.get("B")?.outcome, w.recs.get("B")?.details, "upd total", w.upd.length, "marks", marks(T.description), JSON.stringify(r.kinds));
}
// P5e: SAME pass, two different emails, journey returns the SAME new id for both (no prior attached) -> 1 write.
{
  const w = world([]); w.st.real = true;
  w.deps.createTask = async (title: string) => { if (!w.board.length) w.board.push({ id: "J-1", title, description: "parser text" }); return { ok: true, taskId: "J-1" }; };
  const A = email("A", "Alpha thing", "2026-11-29T10:00:00Z", "C11");
  const B = email("B", "Beta thing", "2026-11-29T11:00:00Z", "C12");
  const r = await w.pass([A, B]);
  const r2 = await w.pass([A, B], [A, B]);
  console.log("P5e A", w.recs.get("A")?.details, "B", w.recs.get("B")?.details, "upd total", w.upd.length, "marks", marks(w.board[0].description), JSON.stringify(r.kinds), JSON.stringify(r2.kinds));
}
