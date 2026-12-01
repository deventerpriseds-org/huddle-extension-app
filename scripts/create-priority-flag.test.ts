// WHAT:       Proves the optional `priority` flag on create_huddle_task / create_huddle_tasks: when
//             set, every task the create names (created, or matched to an existing open task) is
//             starred in journey through set_priority_rank; when unset, nothing changes.
// WHY:        Owner, 2026-11-30: "the priorities i provided iris in a text this morning didnt take
//             precedence for todays schedule". Iris's only write was create_huddle_tasks, which had no
//             way to star, so ten named priorities landed in Backlog unstarred (journey public.tasks,
//             read 2026-12-01; azure-pg-query run 46552555427 shows the tool calls).
// SUPERSEDES: nothing
// SUPERSEDED-BY: nothing -- current
// EVIDENCE:   src/features/huddle/lib/tasks/create-task-core.ts priorityStarTargets / starTasksAsPriority,
//             src/features/huddle/lib/huddle.functions.ts applyPriorityFlag
//
// Run:  bun scripts/create-priority-flag.test.ts   (npm run test:create-priority-flag)

import { readFileSync } from "node:fs";
import { priorityStarTargets } from "../src/features/huddle/lib/tasks/create-task-core";

let fail = 0;
const check = (n: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${n}${detail ? ` — ${detail}` : ""}`);
  if (!ok) fail++;
};
const j = (x: string[]) => x.join(",");

check("P1 single create names its new task", j(priorityStarTargets({ ok: true, task_id: "t1" })) === "t1");
check("P2 batch create names every created row", j(priorityStarTargets({ ok: true, tasks: [{ id: "a" }, { id: "b" }] })) === "a,b");
check(
  "P3 a duplicate matched to an existing open task is starred too",
  j(priorityStarTargets({ ok: true, tasks: [{ id: "a" }], skipped: [{ title: "x", task_id: "old" }, { title: "y" }] })) === "a,old",
);
check("P4 a failed create names nothing", priorityStarTargets({ ok: false, task_id: "t1" }).length === 0);
check("P5 ids are de-duplicated and blanks ignored", j(priorityStarTargets({ ok: true, task_id: "a", tasks: [{ id: "a" }, { id: "" }, {}] })) === "a");
check("P6 a deduped single create names the open task it matched", j(priorityStarTargets({ ok: true, deduped: true, task_id: "open1" })) === "open1");

const core = readFileSync(new URL("../src/features/huddle/lib/tasks/create-task-core.ts", import.meta.url), "utf8");
const star = core.slice(core.indexOf("export async function starTasksAsPriority("));
check("P7 the star is journey's set_priority_rank at the This Week push rank", /toolName: "set_priority_rank",\s*args: \{ task_id: id, rank: PUSH_RANK \}/.test(star));

const hf = readFileSync(new URL("../src/features/huddle/lib/huddle.functions.ts", import.meta.url), "utf8");
const apply = hf.slice(hf.indexOf("async function applyPriorityFlag("), hf.indexOf("async function createSuggestedTaskFromTool("));
check("P8 no flag = the create result is returned untouched", /if \(args\.priority !== true \|\| result\.ok !== true\) return result;/.test(apply));
check("P9 all four create dispatch sites go through applyPriorityFlag", (hf.match(/applyPriorityFlag\([^)]*, await create(?:Suggested|Batch)Tasks?FromTool\(/g) ?? []).length === 4);
check("P10 both tool schemas (OpenAI) offer the flag", (hf.match(/priority: \{ type: "boolean", description: "Set true ONLY when the user says these are their PRIORITIES/g) ?? []).length === 2);
check("P11 both tool schemas (Lovable) offer the flag", (hf.match(/priority: z\.boolean\(\)\.optional\(\)\.describe\(/g) ?? []).length === 2);
check("P12 a batch duplicate carries the matched task's id", /skipped\.push\(\{ title: entry, reason: "an open task with this title already exists", \.\.\.\(openId \? \{ task_id: openId \} : \{\}\) \}\)/.test(hf));
check("P13 the reply is told how many were starred", /return \{ \.\.\.result, starred: starred\.length/.test(apply));

console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
