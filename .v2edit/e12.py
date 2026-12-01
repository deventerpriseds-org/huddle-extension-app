p='scripts/trinnex-memory-v2.test.ts'
s=open(p).read()
s += '''
// ── F. Provenance and deletion (chunk 4, on the stateful fake store) ─────────────────────────────────
const fullIngest = (extra: Record<string, unknown> = {}) =>
  mem.ingestTrinnexSource({ ...M1, segments: FX.M1_SEGMENTS, digest: true, actionItems: ai.actionRecordsFor(MID, QUEUE, "Test"), ...extra });
const withFacts = () => {
  fake = (text) => ({
    triples: text.startsWith("Lee") ? [{ category: "person_preference", subject: "Lee", predicate: "prefers", object: "line charts", confidence: 0.9 }] : text.startsWith("Okay") ? [{ category: "decision", subject: "team", predicate: "chose", object: "option B for the rollout", confidence: 0.9 }] : [],
    failureKind: null,
  });
  digestFake = () => ({ text: FX.fakeMinutes({ decisions: ["Option B for the rollout [12:04]"] }) });
};

t("W30 every Trinnex fact has a source passage with the same source and owner its agent_id encodes", async () => {
  const st = withStore();
  withFacts();
  await fullIngest();
  expect(st.facts.length).toBe(2);
  for (const f of st.facts) {
    expect(f.chunkId).not.toBeNull();
    const c = st.chunks.find((x: any) => x.id === f.chunkId)!;
    expect(f.agentId).toBe(mem.trinnexFactKey(c.source, c.metadata.owner_email));
    expect(["transcript", "document"]).toContain(c.metadata.kind);
  }
});

t("W31 a re-save (re-ingest) leaves exactly one digest, one record per item, and the same counts", async () => {
  const st = withStore();
  withFacts();
  await fullIngest();
  const before = { chunks: st.chunks.length, facts: st.facts.length, digests: st.of(SRC_M1, "digest").length, actions: st.of(SRC_M1, "action_item").length };
  await fullIngest();
  const after = { chunks: st.chunks.length, facts: st.facts.length, digests: st.of(SRC_M1, "digest").length, actions: st.of(SRC_M1, "action_item").length };
  expect(after).toEqual(before);
  expect(after.digests).toBe(1);
  expect(after.actions).toBe(4);
});

t("W32 delete leaves 0 passages, digests, action records and facts for that owner; another owner's rows survive", async () => {
  const st = withStore();
  withFacts();
  await fullIngest();
  await fullIngest({ ownerEmail: "test-other@example.com" });
  const d = await mem.deleteTrinnexSource(MID, OWNER);
  expect(d.chunks).toBe(FX.M1_SEGMENTS.length + 1 + 4);
  expect(st.chunks.filter((c: any) => c.metadata.owner_email === OWNER).length).toBe(0);
  expect(st.facts.filter((f: any) => f.agentId.endsWith(`trinnex-owner:${OWNER}`)).length).toBe(0);
  expect(st.chunks.filter((c: any) => c.metadata.owner_email === "test-other@example.com").length).toBe(FX.M1_SEGMENTS.length + 1 + 4);
  expect(st.facts.length).toBe(2);
});

t("W33 every record type is stored under trinnex:meeting:<id> / trinnex:upload:<id>, so sweeper and live filter see it", async () => {
  const st = withStore();
  withFacts();
  await fullIngest();
  const re = /^trinnex:(?:upload|meeting):(.+)$/;
  expect(st.chunks.every((c: any) => re.test(c.source))).toBe(true);
  expect(new Set(st.chunks.map((c: any) => c.metadata.kind))).toEqual(new Set(["transcript", "digest", "action_item"]));
  // Structural: every writeChunk call under lib/trinnex writes the `source` built by trinnexSourceKey.
  const srcText = readFileSync(`${SRC}/trinnex/memory.server.ts`, "utf8");
  const writes = srcText.match(/writeChunk\\(\\{[\\s\\S]*?\\}\\);/g) ?? [];
  expect(writes.length).toBe(3); // passages, digest, action records
  for (const w of writes) expect(w).toMatch(/\\n\\s+source,\\n/);
  expect((srcText.match(/const source = trinnexSourceKey\\(/g) ?? []).length).toBe(2);
});

t("W34 a removal during the digest step leaves nothing behind", async () => {
  const st = withStore();
  withFacts();
  let stop = false;
  digestFake = () => {
    stop = true; // the item is Removed while the digest call runs
    return { text: FX.fakeMinutes({}) };
  };
  const r = await fullIngest({ shouldStop: () => stop });
  expect(r.cancelled).toBe(true);
  expect(st.chunks.length).toBe(0);
  expect(st.facts.length).toBe(0);
});

t("W35 the orphan sweeper removes a deleted meeting's digest and action records with its passages and facts", async () => {
  const st = withStore();
  withFacts();
  await fullIngest();
  mem.__setTrinnexDepsForTest({
    ...baseDeps(),
    getPool: () => st.pool,
    liveSources: async () => ({ live: new Set<string>(), removingSince: new Map(), meetingsChecked: true }),
  });
  const r = await mem.sweepTrinnexOrphans(new Date(Date.now() + mem.SWEEP_GRACE_MS + 60_000));
  expect(r.kind).toBe("ok");
  expect(st.chunks.length).toBe(0);
  expect(st.facts.length).toBe(0);
});
'''
open(p,'w').write(s)
