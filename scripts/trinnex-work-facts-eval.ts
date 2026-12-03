// WHAT:          LIVE eval of the Trinnex work-fact extractor against the spelling table S-1..S-29 (AC-W7): each row runs
//                3 times through the REAL extractWorkFactsDetailed + the same pure guard ingest uses (acceptWorkFact),
//                and prints one verdict row per S-row: FALSE PASS rows must hold 3/3, FALSE REFUSAL rows 2/3.
// WHY:           The work prompt is model-judged; only a live run can prove S-rows such as negation (S-14) or the
//                addressee rule (S-20). Offline guards live in scripts/trinnex-memory-v2.test.ts.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      NOT RUN by the build (Trinnex memory v2, chunk 1). Budget: about 87 extraction calls per run (29 x 3).
//                Write the result table to docs/qc-evidence/ with the run date when it is run.
// Run (needs OPENAI_API_KEY; writes nothing to any database):
//   bun scripts/trinnex-work-facts-eval.ts --live [--runs 3]
// No content is logged beyond the invented fixture text itself (THIS REPO IS PUBLIC: invented rows only).
import { SPELLING_TABLE, MEETING_DATE, type SpellingRow } from "./fixtures/trinnex-v2/spelling-table";
import { extractWorkFactsDetailed } from "../src/features/huddle/lib/rag/triples.server";
import { acceptWorkFact, decodePredicate } from "../src/features/huddle/lib/trinnex/work-facts";

type Stored = { category: string; subject: string; object: string };

export function rowHolds(row: SpellingRow, facts: Stored[]): boolean {
  const lc = (s: string) => s.toLowerCase();
  const live = row.live;
  if (live.kind === "none") return facts.length === 0;
  if (live.kind === "forbid") {
    return !facts.some(
      (f) =>
        live.categories.includes(f.category) &&
        ((!live.objectForbid && !live.subjectForbid) ||
          (live.objectForbid ? live.objectForbid.test(f.object) : false) ||
          (live.subjectForbid ? live.subjectForbid.some((s) => lc(f.subject).includes(lc(s))) : false)),
    );
  }
  return facts.some(
    (f) =>
      f.category === live.category &&
      (!live.subjectIncludes || lc(f.subject).includes(lc(live.subjectIncludes))) &&
      (!live.objectIncludes || live.objectIncludes.every((o) => lc(f.object).includes(lc(o)))) &&
      (!live.objectAny || live.objectAny.some((o) => lc(f.object).includes(lc(o)))),
  );
}

async function main() {
  if (!process.argv.includes("--live")) {
    console.log("Refusing: pass --live to make real model calls (about 87 per run).");
    process.exit(2);
  }
  if (!process.env.OPENAI_API_KEY) {
    console.log("Refusing: OPENAI_API_KEY is not set.");
    process.exit(2);
  }
  const runsArg = process.argv.indexOf("--runs");
  const runs = runsArg > 0 ? Math.max(1, Number(process.argv[runsArg + 1]) || 3) : 3;
  console.log(`| Row | Rule | Held | Verdict | Failure kinds |`);
  console.log(`|---|---|---|---|---|`);
  let failed = 0;
  for (const row of SPELLING_TABLE) {
    let held = 0;
    const kinds: string[] = [];
    for (let i = 0; i < runs; i++) {
      const ex = await extractWorkFactsDetailed(row.text, {
        sourceKind: "meeting",
        passageKind: row.label ? "transcript" : "document",
        speakerLabel: row.label,
        sourceDate: MEETING_DATE,
      });
      if (ex.failureKind) kinds.push(ex.failureKind);
      const stored: Stored[] = [];
      for (const t of ex.triples) {
        const a = acceptWorkFact(t, {
          passageText: row.text,
          speakerLabel: row.label,
          sourceDate: MEETING_DATE,
          guardedNames: ["Pat Example", "Lee Sample", ...(row.mappedTo ? [row.mappedTo] : [])],
        });
        if (typeof a !== "string") stored.push({ category: decodePredicate(a.predicate).category ?? "", subject: a.subject, object: a.object });
      }
      if (!ex.failureKind && rowHolds(row, stored)) held++;
    }
    const need = row.failure === "FALSE_PASS" ? runs : Math.ceil((runs * 2) / 3);
    const ok = held >= need;
    if (!ok) failed++;
    console.log(`| ${row.id} | ${row.failure} ${need}/${runs} | ${held}/${runs} | ${ok ? "PASS" : "FAIL"} | ${kinds.join(",") || "-"} |`);
  }
  console.log(`\n${failed === 0 ? "ALL ROWS HOLD" : `${failed} ROW(S) FAIL`} (runs=${runs}, date=${new Date().toISOString()})`);
  process.exit(failed === 0 ? 0 : 1);
}

if (import.meta.main) await main();
