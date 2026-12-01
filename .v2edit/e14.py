p='scripts/trinnex-memory-v2.test.ts'
s=open(p).read()
s += r'''
// ── G. Queued meeting ingest: the worker (chunk 5) ──────────────────────────────────────────────────
const W = await import(`${SRC}/trinnex/meeting-ingest.server.ts`);
const core = await import(`${SRC}/trinnex/meeting-triage-core.ts`);
const M3_ID = "ff-v2-m3";
const SRC_M3 = `trinnex:meeting:${M3_ID}`;
type Row = {
  exists: boolean; generation: number; started: number | null; attempts: number; lease: number | null;
  state: string; error: string | null; title: string;
  // the MINUTES worker's own lease (AC-W43): must never change
  lease_until: string; minutes_attempts: number; next_attempt_at: string;
};
function harness(opts: { aiMs?: number; cutMs?: number; segments?: any[]; loadThrows?: () => unknown } = {}) {
  const st = createFakeTrinnexStore();
  const segs = opts.segments ?? FX.m3Segments();
  const aiMs = opts.aiMs ?? 3000;
  const cutMs = opts.cutMs ?? 40_000;
  const row: Row = { exists: true, generation: 1, started: null, attempts: 0, lease: null, state: "queued", error: null, title: "Test-Long review",
    lease_until: "MINUTES-LEASE", minutes_attempts: 2, next_attempt_at: "MINUTES-NEXT" };
  let clock = 0;
  let inv = { start: 0, killed: false };
  let kills = 0;
  const hooks: { onProgress?: () => void } = {};
  const guard = () => {
    if (inv.killed) throw new Error("process gone");
    if (clock - inv.start > cutMs) {
      inv.killed = true;
      kills++;
      throw new Error("process gone");
    }
  };
  const tick = (ms: number) => {
    guard();
    clock += ms;
  };
  const guardedPool = { query: async (sql: string, params?: any[]) => { guard(); return st.pool.query(sql, params); } };
  mem.__setTrinnexDepsForTest({
    ...baseDeps(),
    getPool: () => guardedPool,
    embed: async (text: string) => { tick(aiMs); embedCalls.push(text); return [0.1, 0.2, 0.3]; },
    extractTriples: async (text: string, ctx: any) => { tick(aiMs); extractCalls.push({ text, ctx }); return fake(text, ctx); },
    generateDigest: async (instructions: string, input: string) => { tick(aiMs); digestCalls.push({ instructions, input }); return digestFake(input); },
  });
  const claim = (): any => {
    if (row.exists && ["queued", "ingesting"].includes(row.state) && row.attempts >= W.MEETING_INGEST_MAX_ATTEMPTS && (row.lease === null || row.lease < clock)) {
      row.state = "failed";
      if (!row.error?.startsWith("ingest_failed:")) row.error = "ingest_failed:attempts_exhausted";
    }
    if (!row.exists || !["queued", "ingesting"].includes(row.state) || row.attempts >= W.MEETING_INGEST_MAX_ATTEMPTS) return null;
    if (row.lease !== null && row.lease >= clock) return null;
    row.lease = clock + 180_000;
    row.attempts++;
    row.state = "ingesting";
    return { meetingId: M3_ID, ownerEmail: OWNER, generation: row.generation, startedGeneration: row.started };
  };
  const deps: any = {
    load: async () => {
      guard();
      if (opts.loadThrows) throw opts.loadThrows();
      if (!row.exists) return null;
      return { ingest: { ...M1, sourceId: M3_ID, title: row.title, segments: segs, digest: true, actionItems: [] }, actions: [], actionsHash: "0:x" };
    },
    ingest: (input: any) => mem.ingestTrinnexSource({ ...input, onProgress: async () => { hooks.onProgress?.(); await input.onProgress?.(); } }),
    removeMemory: (id: string, owner: string) => mem.deleteTrinnexSource(id, owner),
    isCurrent: async (_id: string, gen: number) => { guard(); return row.exists && row.generation === gen; },
    markStarted: async (_id: string, gen: number) => { guard(); if (row.generation === gen) row.started = gen; },
    progress: async (_id: string, gen: number) => { guard(); if (row.generation === gen && row.lease !== null) { row.attempts = 0; row.lease = clock + 180_000; } },
    finish: async (_id: string, gen: number, state: string, error: string | null) => { guard(); if (row.generation === gen) { row.state = state; row.error = error; } },
    now: () => clock,
  };
  const noRenew = () => () => {};
  /** One heartbeat tick: claim, run, release (a killed process cannot release; its lease expires). */
  const heartbeat = async () => {
    const m = claim();
    if (!m) return false;
    inv = { start: clock, killed: false };
    await W.runMeetingIngest(m, deps, noRenew).catch(() => {});
    if (!inv.killed) row.lease = null;
    inv = { start: clock, killed: false };
    return true;
  };
  const runUntilSettled = async (maxTicks = 400) => {
    for (let i = 0; i < maxTicks && ["queued", "ingesting"].includes(row.state) && row.exists; i++) {
      await heartbeat();
      clock += 60_000; // the next heartbeat a minute later
    }
  };
  /** The owner saves again (a new generation), optionally with a new title. */
  const save = (title?: string) => {
    row.generation++;
    row.attempts = 0;
    row.state = "queued";
    row.error = null;
    if (title) row.title = title;
  };
  const retry = () => {
    if (row.state !== "failed") return false;
    save();
    return true;
  };
  return { st, row, heartbeat, runUntilSettled, save, retry, hooks, segs, get kills() { return kills; }, get clock() { return clock; } };
}

t("W38 a ~60-passage meeting, AI 3 s per call, every invocation cut at 40 s, still ends ingested with P passages", async () => {
  withFacts();
  digestFake = () => ({ text: FX.fakeMinutes({}) });
  const h = harness();
  const P = mem.chunkTrinnexSegments(h.segs).passages.length;
  expect(P).toBeGreaterThanOrEqual(50);
  expect(P).toBeLessThanOrEqual(70);
  await h.runUntilSettled();
  expect(h.row.state).toBe("ingested");
  expect(h.kills).toBeGreaterThan(5); // it really was cut many times
  const passages = h.st.of(SRC_M3, "transcript");
  expect(passages.length).toBe(P);
  expect(new Set(passages.map((c: any) => c.text)).size).toBe(P); // no duplicates
  expect(h.st.of(SRC_M3, "digest").length).toBe(1);
  const passageTexts = new Set(passages.map((c: any) => c.text));
  const passageEmbeds = embedCalls.filter((x) => passageTexts.has(x)).length;
  expect(passageEmbeds).toBeLessThanOrEqual(P + h.kills); // at most one lost in-flight call per cut
});

t("W39 runs that keep failing end in a visible Failed (<kind>), never in progress forever", async () => {
  const err = Object.assign(new Error("boom"), { code: "ECONNRESET" });
  const h = harness({ loadThrows: () => err });
  await h.runUntilSettled();
  expect(h.row.state).toBe("failed");
  expect(h.row.error).toBe("ingest_failed:ECONNRESET");
  expect(core.memoryStateLabel(h.row.state, core.failKindOf(h.row.error))).toBe("Failed (ECONNRESET)");
  expect(core.memoryStateLabel("queued", null)).toBe("Queued for Trinnex memory");
  expect(core.memoryStateLabel("ingesting", null)).toBe("Queued for Trinnex memory");
  expect(core.memoryStateLabel("ingested", null)).toBe("In Trinnex memory");
});

t("W40 Retry on a failed meeting re-queues it with its saved triage and it ends ingested", async () => {
  withFacts();
  digestFake = () => ({ text: FX.fakeMinutes({}) });
  let failing = true;
  const err = Object.assign(new Error("boom"), { code: "57014" });
  const h = harness({ segments: FX.M1_SEGMENTS, loadThrows: undefined });
  const realLoad = (h as any);
  void realLoad;
  // fail 5 times by making the AI key kind fail every embedding, then fix it and Retry
  mem.__setTrinnexDepsForTest({ ...baseDeps(), getPool: () => h.st.pool, embed: async () => { if (failing) throw err; return [0.1, 0.2, 0.3]; } });
  await h.runUntilSettled();
  expect(h.row.state).toBe("failed");
  expect(h.row.title).toBe("Test-Long review"); // triage kept
  failing = false;
  expect(h.retry()).toBe(true);
  await h.runUntilSettled();
  expect(h.row.state).toBe("ingested");
  expect(h.st.of(SRC_M3, "transcript").length).toBe(FX.M1_SEGMENTS.length);
  expect(h.st.of(SRC_M3, "digest").length).toBe(1);
  const src = readFileSync(`${SRC}/trinnex/meetings.server.ts`, "utf8");
  const retrySql = src.slice(src.indexOf("export async function retryMeetingIngest"));
  expect(retrySql).toContain("trinnex_state = 'failed' AND triaged_at IS NOT NULL");
  expect(retrySql).not.toMatch(/display_title|series =|speaker_map|participants =/);
});

t("W41 a second save while a run holds the lease: one ingest at a time, the NEWEST triage ends in memory, one clean set", async () => {
  withFacts();
  digestFake = () => ({ text: FX.fakeMinutes({}) });
  const h = harness({ segments: FX.M1_SEGMENTS, aiMs: 100 });
  let saved = false;
  h.hooks.onProgress = () => {
    if (!saved) {
      saved = true;
      h.save("Test-Renamed review"); // the owner saves again mid-run
    }
  };
  await h.runUntilSettled();
  expect(h.row.state).toBe("ingested");
  const all = h.st.chunks.filter((c: any) => c.source === SRC_M3);
  expect(all.every((c: any) => c.metadata.title === "Test-Renamed review")).toBe(true);
  expect(h.st.of(SRC_M3, "transcript").length).toBe(FX.M1_SEGMENTS.length);
  expect(h.st.of(SRC_M3, "digest").length).toBe(1);
  expect(h.st.facts.length).toBe(2);
});

t("W42 a meeting row deleted while queued or running leaves nothing behind", async () => {
  withFacts();
  digestFake = () => ({ text: FX.fakeMinutes({}) });
  const h = harness({ segments: FX.M1_SEGMENTS, aiMs: 100 });
  let n = 0;
  h.hooks.onProgress = () => {
    if (++n === 2) h.row.exists = false;
  };
  await h.heartbeat();
  expect(h.st.chunks.length).toBe(0);
  expect(h.st.facts.length).toBe(0);
});

t("W43 meeting ingest never touches the MINUTES worker's lease_until / attempts / next_attempt_at", async () => {
  withFacts();
  digestFake = () => ({ text: FX.fakeMinutes({}) });
  const h = harness({ segments: FX.M1_SEGMENTS, aiMs: 100 });
  await h.runUntilSettled();
  expect(h.row.state).toBe("ingested");
  expect([h.row.lease_until, h.row.minutes_attempts, h.row.next_attempt_at]).toEqual(["MINUTES-LEASE", 2, "MINUTES-NEXT"]);
  const src = readFileSync(`${SRC}/trinnex/meeting-ingest.server.ts`, "utf8");
  const sql = (src.match(/`[^`]*(?:UPDATE|SELECT)[^`]*`/g) ?? []).join("\n");
  expect(sql.length).toBeGreaterThan(200);
  expect(sql).not.toMatch(/(?<!trinnex_)\blease_until\b/);
  expect(sql).not.toMatch(/(?<!trinnex_)\battempts\b/);
  expect(sql).not.toMatch(/\bnext_attempt_at\b/);
});

t("W36 the save only enqueues (no ingest call in saveMeeting) and the toast says Queued, never added", () => {
  const src = readFileSync(`${SRC}/trinnex/meetings.server.ts`, "utf8");
  const save = src.slice(src.indexOf("export async function saveMeeting"), src.indexOf("export async function retryMeetingIngest"));
  expect(save).not.toMatch(/ingestTrinnexSource|extractWorkFacts|generateDigest|embed\(/);
  expect(save).toContain("trinnex_generation = CASE WHEN $7 THEN trinnex_generation + 1");
  expect(save).toContain('memory = "queued"');
  expect(core.saveToastHead(true, "queued")).toBe("Saved. Queued for Trinnex memory.");
  expect(core.saveToastHead(true, "not_configured")).toBe("Saved.");
  expect(core.saveToastHead(false, "skipped")).toBe("Saved without adding to memory.");
  const view = readFileSync(`${SRC}/../components/MeetingsView.tsx`, "utf8");
  expect(view).not.toContain("Saved and added to Trinnex memory.");
  expect(view).toContain("saveToastHead(addToMemory, r.memory)");
});

t("W37 one lease-renewal helper (the Library's) and the memory lane's stop check serve both queues", () => {
  const lib = readFileSync(`${SRC}/trinnex/library.server.ts`, "utf8");
  const mi = readFileSync(`${SRC}/trinnex/meeting-ingest.server.ts`, "utf8");
  expect(lib).toContain("const stopRenewing = startLeaseRenewal(item.id, deps.renewLease, deps.every);");
  expect(mi).toContain('const { startLeaseRenewal } = await import("./library.server");');
  expect(mi).toContain("runMeetingIngest(m, deps, startLeaseRenewal)");
  expect(mi).not.toMatch(/setInterval|setTimeout\(/);
  expect(mi).toContain("shouldStop: async () => !(await deps.isCurrent(m.meetingId, m.generation))");
  const sched = readFileSync(`${SRC}/tasks/scheduler.server.ts`, "utf8");
  expect(sched).toContain("m.processDueMeetingIngests(1)");
  expect(sched).toContain("await trinnexMeetings;");
  expect(mi).toContain("await syncChangedMeetingActions();");
});

t("W50 a run failure records its KIND only; notices combine facts / digest / action kinds", () => {
  expect(W.runFailKind(Object.assign(new Error("secret text"), { kind: "429 insufficient_quota" }))).toBe("429 insufficient_quota");
  expect(W.runFailKind(Object.assign(new Error("secret text"), { code: "57014" }))).toBe("57014");
  expect(W.runFailKind(new Error("Test-marker transcript line"))).toBe("error");
  expect(W.memoryNotices({ factsFailure: "500", digestFailure: "timeout", actions: { added: 0, removed: 0, failure: null } })).toBe("facts:500|digest:timeout");
  expect(W.memoryNotices({ factsFailure: null, digestFailure: null })).toBeNull();
});
'''
open(p,'w').write(s)
