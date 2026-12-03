// WHAT:          LIVE eval of the Trinnex meeting digest (AC-W20, AC-W21): fixture M2 (no decisions) 3 times -> the
//                Decisions section must be "None recorded." 3/3; fixture M3 (462 lines, decision planted in the final 5%)
//                -> the planted decision must appear in the digest. Uses the REAL digest call (realGenerateDigest) and
//                the same pure parser ingest uses (buildDigest).
// WHY:           Both rows are model-judged; offline tests only prove the whole transcript is sent and the parser rules.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      NOT RUN by the build (Trinnex memory v2, chunk 3). Budget: 4 digest calls per run.
// Run (needs OPENAI_API_KEY; writes nothing to any database): bun scripts/trinnex-digest-eval.ts --live
// THIS REPO IS PUBLIC: invented fixtures only.
import { M2_SEGMENTS, m3Segments, M3_PLANTED_DECISION } from "./fixtures/trinnex-v2/meetings";
import { buildDigest, digestInstructions, digestUserPrompt, stampIndex } from "../src/features/huddle/lib/trinnex/digest";

async function main() {
  if (!process.argv.includes("--live") || !process.env.OPENAI_API_KEY) {
    console.log("Refusing: pass --live and set OPENAI_API_KEY to make real model calls (4 per run).");
    process.exit(2);
  }
  const { realGenerateDigest } = await import("../src/features/huddle/lib/trinnex/memory.server");
  let failed = 0;
  for (let i = 0; i < 3; i++) {
    const g = await realGenerateDigest(digestInstructions(), digestUserPrompt("Test-Status round", "2026-11-12", M2_SEGMENTS));
    const d = "text" in g ? buildDigest(g.text, stampIndex(M2_SEGMENTS)) : null;
    const ok = !!d && d.decisions === 0 && d.text.includes("## Decisions\nNone recorded.");
    if (!ok) failed++;
    console.log(`W20 run ${i + 1}: ${ok ? "PASS" : "FAIL"} ${"failureKind" in g ? g.failureKind : ""}`);
  }
  const m3 = m3Segments();
  const g = await realGenerateDigest(digestInstructions(), digestUserPrompt("Test-Long review", "2026-11-12", m3));
  const d = "text" in g ? buildDigest(g.text, stampIndex(m3)) : null;
  const ok = !!d && d.text.toLowerCase().includes("second week of march");
  if (!ok) failed++;
  console.log(`W21 planted decision ("${M3_PLANTED_DECISION}"): ${ok ? "PASS" : "FAIL"} ${"failureKind" in g ? g.failureKind : ""}`);
  console.log(failed ? `${failed} FAIL` : "ALL PASS");
  process.exit(failed ? 1 : 0);
}

if (import.meta.main) await main();
