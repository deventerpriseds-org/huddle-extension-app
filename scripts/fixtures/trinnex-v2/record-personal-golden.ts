// WHAT:          Records the PERSONAL fact extractor's request bodies (extractTriples / extractTriplesDetailed) as JSON,
//                so scripts/trinnex-work-facts.test.ts can prove the personal path stays byte-identical (AC-W1, S-30).
// WHY:           Trinnex memory v2 adds a WORK extractor next to the personal one; personal memory must not change.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      personal-extract-body.golden.json was recorded with this script from commit 459bb8a8 (src identical
//                to 3f37324d: `git diff --stat 3f37324d 459bb8a8 -- src/` is empty), before any v2 change.
// Run: bun scripts/fixtures/trinnex-v2/record-personal-golden.ts > scripts/fixtures/trinnex-v2/personal-extract-body.golden.json
// No network: fetch is stubbed. Invented sentences only.
export const GOLDEN_INPUTS = ["Dana prefers tea", "Lee prefers line charts over pie charts for the monthly pack."];

export async function capturePersonalBodies(): Promise<unknown[]> {
  const bodies: string[] = [];
  const prevKey = process.env.OPENAI_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "test-key";
  globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ output_text: '{"triples":[]}' }), { status: 200 });
  }) as typeof fetch;
  try {
    const m = await import("../../../src/features/huddle/lib/rag/triples.server.ts");
    await m.extractTriples(GOLDEN_INPUTS[0]);
    await m.extractTriplesDetailed(GOLDEN_INPUTS[1]);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
  }
  return bodies.map((b) => JSON.parse(b));
}

if (import.meta.main) {
  console.log(JSON.stringify(await capturePersonalBodies(), null, 2));
}
