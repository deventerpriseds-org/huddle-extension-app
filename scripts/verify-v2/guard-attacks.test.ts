// WHAT:          Independent verifier (loop 1) reproducers for Trinnex memory v2 (PR #316): NEW invented inputs against
//                the work-fact guard (acceptWorkFact), the digest parser, the digest transcript, and the action-item
//                metadata-line filter. Each test asserts the ACCEPTANCE CRITERION; a failing test is a reproducer.
// WHY:           The red-team's own strings now pass; the verifier must re-attack the same groups with strings the
//                builders never saw (brief step 3).
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      docs/qc-evidence/VERIFY-trinnex-memory-v2-1.md section 3.
// Run: bun test scripts/verify-v2/guard-attacks.test.ts   (NOT in scripts/trinnex-all-suites.sh on purpose: failing
//      rows are open defects, not regressions.)
// THIS REPO IS PUBLIC: every name and sentence here is invented.
import { test, expect } from "bun:test";

const SRC = `${import.meta.dir}/../../src/features/huddle/lib`;
const wf = await import(`${SRC}/trinnex/work-facts.ts`);
const dg = await import(`${SRC}/trinnex/digest.ts`);
const ai = await import(`${SRC}/trinnex/action-items.ts`);

const ctx = (passageText: string, extra: Partial<{ speakerLabel: string | null; guardedNames: string[]; sourceDate: string | null }> = {}) => ({
  passageText,
  speakerLabel: "speakerLabel" in extra ? extra.speakerLabel! : "Speaker 2",
  sourceDate: "sourceDate" in extra ? extra.sourceDate! : "2026-11-12",
  guardedNames: extra.guardedNames ?? ["Robin Vale", "Morgan Tide", "Casey"],
});
const fact = (category: string, subject: string, predicate: string, object: string) => ({ category, subject, predicate, object, confidence: 0.9 });
const dropped = (r: unknown) => typeof r === "string";

// Fix round 2: CTRL, VA1-VA6, VB1-VB8 and VC1-VC10 are fixed and MOVED (assertions unchanged) to
// scripts/trinnex-memory-v2-verify.test.ts. Only the rows still open stay here.

// Fix round 2: VD1-VD4, VE1 and VG1-VG3 are fixed and MOVED (assertions unchanged) to
// scripts/trinnex-memory-v2-verify.test.ts.

// ── F. action-item copy: metadata lines are not action items (AC-W28 / S-24 siblings) ──────────────────────────
const META = [
  "**Discussion timestamp:** (11:02-11:40).",
  "Discussion timestamp (11:02-11:40).",
  "Discussion timestamp: 11:02 to 11:40.",
  "Timestamp - 11:02",
];
META.forEach((line, i) => {
  test(`VF${i + 1} metadata line is never copied as an action item: "${line}"`, () => {
    const recs = ai.actionRecordsFor("m1", [{ id: `p${i}`, meetingId: "m1", state: "proposed", title: line, evidence: line, assignee: null }], "Owner");
    expect(recs.length).toBe(0);
  });
});
