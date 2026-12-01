// WHAT:       Proves the This Week ⋮ menu's reorder step: Move to top jumps a row to first place in
//             one tap, and Move up / Move down behave exactly as they did before the extraction.
// WHY:        Owner, 2026-11-30: "I can only keep clicking move up which is inefficient."
// SUPERSEDES: nothing
// SUPERSEDED-BY: nothing -- current
// EVIDENCE:   src/features/huddle/lib/tasks/band-move.ts
//
// Run:  bun scripts/band-move.test.ts   (npm run test:band-move)

import { readFileSync } from "node:fs";
import { moveInBand } from "../src/features/huddle/lib/tasks/band-move";

let pass = 0, fail = 0;
function check(label: string, cond: boolean, detail: string) {
  console.log(`  ${cond ? "PASS" : "FAIL"} ${label} — ${detail}`);
  cond ? pass++ : fail++;
}
const j = (x: string[] | null) => (x ? x.join(",") : "null");
const band = ["a", "b", "c", "d"];

check("top: last row jumps to first, the rest keep their order", j(moveInBand(band, "d", "top")) === "d,a,b,c", j(moveInBand(band, "d", "top")));
check("top: middle row jumps to first", j(moveInBand(band, "c", "top")) === "c,a,b,d", j(moveInBand(band, "c", "top")));
check("top: already first is a no-op (null, no write)", moveInBand(band, "a", "top") === null, j(moveInBand(band, "a", "top")));
check("top: unknown id is a no-op", moveInBand(band, "zz", "top") === null, j(moveInBand(band, "zz", "top")));
check("up: swaps with the row above (unchanged behaviour)", j(moveInBand(band, "c", -1)) === "a,c,b,d", j(moveInBand(band, "c", -1)));
check("down: swaps with the row below (unchanged behaviour)", j(moveInBand(band, "b", 1)) === "a,c,b,d", j(moveInBand(band, "b", 1)));
check("up at the top edge is a no-op", moveInBand(band, "a", -1) === null, j(moveInBand(band, "a", -1)));
check("down at the bottom edge is a no-op", moveInBand(band, "d", 1) === null, j(moveInBand(band, "d", 1)));
check("bottom: first row drops to last, the rest keep their order", j(moveInBand(band, "a", "bottom")) === "b,c,d,a", j(moveInBand(band, "a", "bottom")));
check("bottom: middle row drops to last", j(moveInBand(band, "b", "bottom")) === "a,c,d,b", j(moveInBand(band, "b", "bottom")));
check("bottom: already last is a no-op (null, no write)", moveInBand(band, "d", "bottom") === null, j(moveInBand(band, "d", "bottom")));
check("bottom: unknown id is a no-op", moveInBand(band, "zz", "bottom") === null, j(moveInBand(band, "zz", "bottom")));
check("never mutates the input", (moveInBand(band, "d", "top"), band.join(",") === "a,b,c,d"), band.join(","));

// The menu item is wired: the label, the "top" move, and the row-index gate all exist in the widget.
const src = readFileSync(new URL("../src/features/huddle/components/JourneyWidgets.tsx", import.meta.url), "utf8");
check("widget offers \"Move to top\" wired to the top move", /label: "Move to top"[^\n]*onMove\(row\.id, "top"\)/.test(src), "PriorityRow menu item");
check("widget shows it from the third row down", /canMoveTop=\{i > 1\}/.test(src), "PrioritiesWidget row prop");

check("widget offers \"Move to bottom\" wired to the bottom move", /label: "Move to bottom"[^\n]*onMove\(row\.id, "bottom"\)/.test(src), "PriorityRow menu item");
check("widget shows it up to the third row from the end", /canMoveBottom=\{i < shown\.length - 2\}/.test(src), "PrioritiesWidget row prop");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
