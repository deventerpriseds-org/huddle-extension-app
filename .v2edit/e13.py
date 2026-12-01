p='scripts/trinnex-memory-v2.test.ts'
s=open(p).read()
s += '''
// ── G (ingest half). A RESUMED run never re-embeds a stored passage nor re-extracts a done one (AC-W38) ─────
t("W38-ingest an interrupted ingest resumes: P passages, no duplicates, no passage embedded or extracted twice", async () => {
  const st = withStore();
  withFacts();
  const recs = ai.actionRecordsFor(MID, QUEUE, "Test");
  const P = FX.M1_SEGMENTS.length;
  let steps = 0;
  const cutAfter = (n: number) => () => {
    if (++steps >= n) throw new Error("invocation cut off");
  };
  // Run 1 (a new generation: deletes first) is cut off after its 3rd durable step (3 passages stored).
  await expect(fullIngest({ onProgress: cutAfter(3) })).rejects.toThrow("cut off");
  expect(st.of(SRC_M1, "transcript").length).toBe(3);
  // Run 2 resumes and is cut off during the facts phase.
  steps = 0;
  await expect(fullIngest({ resume: true, onProgress: cutAfter(4) })).rejects.toThrow("cut off");
  // Run 3 resumes and finishes.
  const extractedBefore = extractCalls.length;
  const r = await fullIngest({ resume: true });
  expect(r.chunks).toBe(P);
  expect(r.digests).toBe(1);
  expect(st.of(SRC_M1, "transcript").length).toBe(P);
  expect(st.of(SRC_M1, "digest").length).toBe(1);
  expect(st.of(SRC_M1, "action_item").length).toBe(recs.length);
  const passageEmbeds = embedCalls.filter((t) => FX.M1_SEGMENTS.some((x: any) => x.text === t));
  expect(passageEmbeds.length).toBe(P); // never embedded twice
  const perPassage = new Map<string, number>();
  for (const c of extractCalls) perPassage.set(c.text, (perPassage.get(c.text) ?? 0) + 1);
  expect([...perPassage.values()].every((n) => n <= 2)).toBe(true); // at most the one interrupted mid-extraction
  expect(extractCalls.length - extractedBefore).toBeLessThan(P);
  expect(st.facts.length).toBe(2); // dedup: no duplicate facts
});

t("W38-ingest a NON-resume run (a new save) still replaces the source first", async () => {
  const st = withStore();
  withFacts();
  await fullIngest();
  embedCalls = [];
  await fullIngest();
  expect(embedCalls.length).toBe(FX.M1_SEGMENTS.length + 1 + 4);
  expect(st.of(SRC_M1, "transcript").length).toBe(FX.M1_SEGMENTS.length);
});
'''
open(p,'w').write(s)
