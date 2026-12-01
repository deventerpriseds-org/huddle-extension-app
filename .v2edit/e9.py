p='scripts/trinnex-memory-v2.test.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''let extractCalls: Array<{ text: string; ctx: any }> = [];
let reported: string[] = [];''','''let extractCalls: Array<{ text: string; ctx: any }> = [];
let reported: string[] = [];
let embedCalls: string[] = [];
let digestCalls: Array<{ instructions: string; input: string }> = [];
let digestFake: (input: string) => { text: string } | { failureKind: string } = () => ({ failureKind: "not_expected" });''')
rep('''  embed: async () => [0.1, 0.2, 0.3],
  extractTriples: async (text: string, ctx: any) => {''','''  embed: async (text: string) => {
    embedCalls.push(text);
    return [0.1, 0.2, 0.3];
  },
  generateDigest: async (instructions: string, input: string) => {
    digestCalls.push({ instructions, input });
    return digestFake(input);
  },
  extractTriples: async (text: string, ctx: any) => {''')
rep('''  calls = [];
  extractCalls = [];
  reported = [];''','''  calls = [];
  extractCalls = [];
  reported = [];
  embedCalls = [];
  digestCalls = [];
  digestFake = () => ({ failureKind: "not_expected" });''')
s += '''
// ── D. Meeting digest (chunk 3) ─────────────────────────────────────────────────────────────────────
const dg = await import(`${SRC}/trinnex/digest.ts`);
const { MINUTES_INSTRUCTIONS } = await import(`${SRC}/fireflies/minutes.ts`);
const FX = await import("./fixtures/trinnex-v2/meetings");
const meetingInput = (segments: any[], extra: Record<string, unknown> = {}) => ({ ...M1, segments, digest: true, ...extra });
const chunkInserts = () => calls.filter((c) => c.sql.startsWith("INSERT INTO rag_chunks"));
const digestInserts = () => chunkInserts().filter((c) => (c.params![5] as any).kind === "digest");

t("W18 one digest passage per meeting: same source and metadata, speaker null, Summary/Decisions/Open questions in order", async () => {
  digestFake = () => ({ text: FX.fakeMinutes({ decisions: ["We go with option B for the rollout [12:04]"], questions: [{ q: "Does the client renew in June? [13:10]" }] }) });
  const r = await mem.ingestTrinnexSource(meetingInput(FX.M1_SEGMENTS));
  expect(r.digests).toBe(1);
  const d = digestInserts();
  expect(d.length).toBe(1);
  expect(d[0].params![3]).toBe(SRC_M1);
  const md = d[0].params![5] as any;
  const firstPassage = chunkInserts()[0].params![5] as any;
  for (const k of ["owner_email", "title", "date", "series", "participants", "sourceId"]) expect(md[k]).toEqual(firstPassage[k]);
  expect(md.speaker).toBeNull();
  const text = d[0].params![2] as string;
  expect(text.indexOf("## Summary")).toBeLessThan(text.indexOf("## Decisions"));
  expect(text.indexOf("## Decisions")).toBeLessThan(text.indexOf("## Open questions"));
  expect(text).toContain("- We go with option B for the rollout (12:04)");
  expect(text).toContain("- Does the client renew in June? (13:10)");
  expect(digestCalls[0].instructions.startsWith(MINUTES_INSTRUCTIONS)).toBe(true); // Q2: the existing prompt, reused
  expect(digestCalls[0].instructions).toContain(dg.DIGEST_ADDENDUM);
});

t("W18b an empty section says None recorded.; an answered question is not open", async () => {
  digestFake = () => ({ text: FX.fakeMinutes({ questions: [{ q: "Is the pilot on track? [01:05]", answer: "Yes." }] }) });
  await mem.ingestTrinnexSource(meetingInput(FX.M1_SEGMENTS));
  const text = digestInserts()[0].params![2] as string;
  expect(text).toContain("## Decisions\\nNone recorded.");
  expect(text).toContain("## Open questions\\nNone recorded.");
});

t("W19 a Decisions/Open-question bullet survives only with a timestamp that is a stored transcript line", () => {
  const idx = dg.stampIndex(FX.M1_SEGMENTS);
  const md = FX.fakeMinutes({ decisions: ["Option B for the rollout [12:04]", "Invented decision (99:99)", "No stamp at all", "Wrong line [12:05]"] });
  const b = dg.buildDigest(md, idx)!;
  expect(b.decisions).toBe(1);
  expect(b.dropped).toBe(3);
  expect(b.text).toContain("- Option B for the rollout (12:04)");
  expect(b.text).not.toContain("99:99");
  expect(b.text).not.toContain("No stamp");
  expect(dg.buildDigest("no sections here", idx)).toBeNull();
  expect(dg.stampSeconds("1:02:03")).toBe(3723);
  expect(dg.stampSeconds("12:60")).toBeNull();
});

t("W21 (offline half) the digest call gets the WHOLE 462-line transcript, final line included", async () => {
  const m3 = FX.m3Segments();
  const chars = m3.reduce((n: number, x: any) => n + x.text.length, 0);
  expect(m3.length).toBe(462);
  expect(chars).toBeGreaterThan(25_000);
  expect(chars).toBeLessThan(35_000);
  digestFake = () => ({ text: FX.fakeMinutes({ decisions: [`${FX.M3_PLANTED_DECISION} [${m3[455].at}]`] }) });
  await mem.ingestTrinnexSource(meetingInput(m3));
  expect(digestCalls.length).toBe(1);
  expect(digestCalls[0].input).toContain(FX.M3_PLANTED_DECISION);
  expect(digestCalls[0].input).toContain(m3[461].text);
  expect(digestCalls[0].input.split("\\n").filter((l: string) => /^\\[/.test(l)).length).toBe(462);
  expect(digestInserts()[0].params![2]).toContain(FX.M3_PLANTED_DECISION);
});

t("W22 a digest failure keeps passages and facts, writes no digest, records the kind and raises the quota alert", async () => {
  fake = (text) => ({ triples: text.startsWith("Lee") ? [{ category: "person_preference", subject: "Lee", predicate: "prefers", object: "line charts", confidence: 0.9 }] : [], failureKind: null });
  digestFake = () => ({ failureKind: "429 insufficient_quota" });
  const r = await mem.ingestTrinnexSource(meetingInput(FX.M1_SEGMENTS));
  expect(r.chunks).toBe(5);
  expect(r.facts).toBe(1);
  expect(r.digestFailure).toBe("429 insufficient_quota");
  expect(digestInserts().length).toBe(0);
  expect(reported).toContain("429 insufficient_quota");
  expect(dg.digestFailureNotice("digest:429 insufficient_quota")).toBe("Digest not created (AI quota exhausted)");
  expect(dg.digestFailureNotice("facts:500|digest:timeout")).toBe("Digest not created (timeout)");
  expect(lc.factsFailureNotice("facts:500|digest:timeout")).toBe("Facts not extracted (500)");
  digestFake = () => ({ text: "not minutes" });
  const r2 = await mem.ingestTrinnexSource(meetingInput(FX.M1_SEGMENTS));
  expect(r2.digestFailure).toBe("bad_output");
});

t("W23 the extractor never receives digest text; facts come only from transcript passages", async () => {
  digestFake = () => ({ text: FX.fakeMinutes({ decisions: ["We go with option B for the rollout [12:04]"] }) });
  await mem.ingestTrinnexSource(meetingInput(FX.M1_SEGMENTS));
  expect(extractCalls.length).toBe(5);
  expect(extractCalls.some((c) => c.text.includes("## Summary"))).toBe(false);
});

t("W52 (digest half) model calls: P embeds + P extractions + 1 digest generation + 1 digest embedding", async () => {
  digestFake = () => ({ text: FX.fakeMinutes({}) });
  const r = await mem.ingestTrinnexSource(meetingInput(FX.M1_SEGMENTS));
  const P = r.chunks;
  expect(embedCalls.length).toBe(P + 1);
  expect(extractCalls.length).toBe(P);
  expect(digestCalls.length).toBe(1);
});

t("W56 an upload never gets a digest (Q1), even if asked", async () => {
  await mem.ingestTrinnexSource({ ownerEmail: OWNER, sourceId: "00000000-0000-4000-8000-000000000002", sourceKind: "upload", title: "Test-call.vtt", date: MEETING_DATE, category: "General", participants: [], segments: FX.M1_SEGMENTS, digest: true });
  expect(digestCalls.length).toBe(0);
  expect(digestInserts().length).toBe(0);
});
'''
open(p,'w').write(s)
