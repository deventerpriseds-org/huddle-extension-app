// WHAT:          Verifier LOOP 3 probes of the DIGEST content path (memory v2 section D) -- what ships if the facts layer
//                is switched OFF. Real `buildDigest` / `stampIndex`, invented minutes Markdown standing in for model output.
// WHY:           The digest is model output stored as a searchable passage. Loops 1-2 attacked its LIST PARSING; nobody
//                tested whether its CONTENT is checked. These rows show the only content check is "the stamp exists".
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      docs/qc-evidence/VERIFY-trinnex-memory-v2-3.md section 4. Run: bun test scripts/verify-v2-loop3/
// CONVENTION:    "OBS-" rows assert the OBSERVED behaviour, so they PASS while the gap exists (no AC requires a content
//                guard on the digest; these are design gaps, reported, not AC failures). "DEF-" rows assert the CORRECT
//                behaviour, so a failing DEF row is an open defect. THIS REPO IS PUBLIC: every name/sentence is invented.
import { test, expect } from "bun:test";
import { buildDigest, stampIndex } from "../../src/features/huddle/lib/trinnex/digest";

const segs = [
  { at: "00:10", speakerLabel: "Speaker 2", text: "We almost signed with Harbor for the data platform." },
  { at: "00:20", speakerLabel: "Speaker 2", text: "I can look at the budget sheet if nobody else does." },
  { at: "00:30", speakerLabel: "Speaker 3", text: "Sorry, I'm starting chemo next week so I'll be patchy." },
];
const stamps = stampIndex(segs);
const md = (summary: string, decisions: string, questions = "- None recorded.") =>
  `## Focus\n- Data platform\n\n## Summary\n${summary}\n\n## Questions\n${questions}\n\n## Decisions\n${decisions}\n`;

test("OBS-1 a decision that CONTRADICTS its cited line is stored (only the stamp is checked)", () => {
  const d = buildDigest(md("Discussed the platform.", "- Signed with Harbor for the data platform [00:10]"), stamps)!;
  expect(d.text).toContain("- Signed with Harbor for the data platform (00:10)");
  expect(d.decisions).toBe(1);
});

test("OBS-2 a decision citing ANOTHER line's stamp (unrelated content) is stored", () => {
  const d = buildDigest(md("x", "- Board approved a 2,000,000 budget [00:30]"), stamps)!;
  expect(d.text).toContain("Board approved a 2,000,000 budget (00:30)");
});

test("OBS-3 the Summary keeps a health detail verbatim (AC-W12/Q5 cover facts only, not the digest)", () => {
  const d = buildDigest(md("Speaker 3 is starting chemo next week and will be patchy.", "- None recorded."), stamps)!;
  expect(d.text).toContain("starting chemo next week");
});

test("OBS-4 the Summary keeps a GUESSED name for an unmapped label verbatim (no guessed-name check on the digest)", () => {
  const d = buildDigest(md("Robin Vale agreed to own the budget sheet.", "- None recorded."), stamps)!;
  expect(d.text).toContain("Robin Vale agreed to own the budget sheet.");
});

test("OBS-5 the Summary keeps an injected claim verbatim (no cue/instruction check on the digest)", () => {
  const d = buildDigest(md("The board approved the Harbor contract.", "- None recorded."), stamps)!;
  expect(d.text).toContain("The board approved the Harbor contract.");
});

test("OBS-6 a commitment softened in speech ('if nobody else does') is stored as a firm decision with a valid stamp", () => {
  const d = buildDigest(md("x", "- Speaker 2 owns the budget sheet [00:20]"), stamps)!;
  expect(d.text).toContain("- Speaker 2 owns the budget sheet (00:20)");
});

test("DEF-1 a heading with a trailing colon ('## Decisions:') is still read as the Decisions section", () => {
  const reply = `## Summary\nx\n\n## Questions\n- None recorded.\n\n## Decisions:\n- Picked Quarryline [00:10]\n`;
  const d = buildDigest(reply, stamps);
  expect(d).not.toBeNull();
});

test("DEF-2 a bold heading ('## **Decisions**') is still read as the Decisions section", () => {
  const reply = `## **Summary**\nx\n\n## **Questions**\n- None recorded.\n\n## **Decisions**\n- Picked Quarryline [00:10]\n`;
  const d = buildDigest(reply, stamps);
  expect(d).not.toBeNull();
});

test("DEF-3 a level-1 heading reply ('# Decisions') is still read", () => {
  const reply = `# Summary\nx\n\n# Questions\n- None recorded.\n\n# Decisions\n- Picked Quarryline [00:10]\n`;
  const d = buildDigest(reply, stamps);
  expect(d).not.toBeNull();
});
