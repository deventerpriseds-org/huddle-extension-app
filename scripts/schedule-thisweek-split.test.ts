// WHAT:       Proves the Schedule tab's Up next split (option A): "★ This Week" is EXACTLY the
//             Priorities tab's starred list (same rows, same This Week order), and "Due this week"
//             holds only the unstarred tasks due this week, shown with their due day and no star.
// WHY:        Owner, 2026-11-30: "Why are there more priorities in the schedule tab than the
//             priority tab?" -- the Schedule list mixed due-this-week tasks in under one star.
//             Owner picked option A ("go with A").
// SUPERSEDES: nothing
// SUPERSEDED-BY: nothing -- current
// EVIDENCE:   src/features/huddle/lib/tasks/widgets.server.ts buildScheduleSections,
//             src/features/huddle/components/JourneyWidgets.tsx ScheduleWidget
//
// Run:  bun scripts/schedule-thisweek-split.test.ts   (npm run test:schedule-thisweek-split)

import { readFileSync } from "node:fs";
import { buildScheduleSections, buildPrioritiesBand } from "../src/features/huddle/lib/tasks/widgets.server";
import type { BoardTaskRow } from "../src/features/huddle/lib/tasks/tasks.server";

let fail = 0;
const check = (n: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${n}${detail ? ` — ${detail}` : ""}`);
  if (!ok) fail++;
};

const TZ = "America/New_York";
// Tuesday 2026-12-01 15:00 ET. Week = Mon 11-30 .. Sun 12-06.
const NOW = Date.parse("2026-12-01T20:00:00Z");
const row = (id: string, o: Partial<BoardTaskRow> = {}): BoardTaskRow => ({
  id, title: id, status: "BACKLOG", priority: null, category: "JOB", is_priority: false, priority_rank: null,
  due_date: null, completed_at: null, assigned_agent: null, tags: [], definition_of_done: null,
  start_time: null, end_time: null, is_scheduled: false, ...o,
});
const rows: BoardTaskRow[] = [
  row("star-a", { is_priority: true, priority_rank: 2 }),
  row("star-b", { is_priority: true, priority_rank: 1 }),
  row("star-today", { is_priority: true, is_scheduled: true, start_time: "2026-12-01T15:00:00Z", status: "TODO" }),
  row("star-doing", { is_priority: true, status: "DOING" }),
  row("rank-only", { priority_rank: 3 }),
  // due Thu 12-03 23:59 ET == 12-04 04:59Z: the UTC date is the NEXT day; the label must say Thu.
  row("due-thu", { due_date: "2026-12-04T04:59:59Z" }),
  row("due-next-week", { due_date: "2026-12-09T04:59:59Z" }),
  row("star-parked", { is_priority: true, tags: ["parking-lot"] }),
  row("star-done", { is_priority: true, status: "DONE" }),
  row("plain", {}),
];
const order = ["star-a", "star-b"]; // the user put star-a above star-b in This Week

const s = buildScheduleSections(rows, TZ, NOW, order);
const ids = (r?: { id: string }[]) => (r ?? []).map((x) => x.id).join(",");
const band = buildPrioritiesBand(rows, TZ, NOW, order);

check("S1 ★ This Week equals the Priorities tab band, same order", ids(s.thisWeek) === ids(band), `${ids(s.thisWeek)} vs ${ids(band)}`);
check("S2 ★ This Week keeps starred tasks that are also on Today / in Doing", ["star-today", "star-doing"].every((id) => (s.thisWeek ?? []).some((r) => r.id === id)), ids(s.thisWeek));
check("S3 ★ This Week honours the user's This Week order", ids(s.thisWeek).startsWith("star-a,star-b"), ids(s.thisWeek));
check("S4 ★ This Week leaves out parked and done stars", !/star-parked|star-done/.test(ids(s.thisWeek)), ids(s.thisWeek));
check("S5 Due this week holds only unstarred tasks due this week", ids(s.dueThisWeek) === "due-thu", ids(s.dueThisWeek));
check("S6 no starred task lands in Due this week", (s.dueThisWeek ?? []).every((r) => !r.isPriority && r.priorityRank === null), ids(s.dueThisWeek));
const thu = (s.dueThisWeek ?? []).find((r) => r.id === "due-thu");
check("S7 a row's due day is its LOCAL day (12-03), not the UTC date", thu?.dueKey === "2026-12-03", String(thu?.dueKey));
check("S8 upNext is unchanged for older readers (starred + due, de-duped)", ids(s.upNext) === "star-b,star-a,rank-only,due-thu", ids(s.upNext));

// Client wiring (source pins): due rows get no star and a due label; the starred group keeps the unstar button.
const src = readFileSync(new URL("../src/features/huddle/components/JourneyWidgets.tsx", import.meta.url), "utf8");
const sched = src.slice(src.indexOf("export function ScheduleWidget("), src.indexOf("/* ── Live data"));
check("S9 Schedule renders the Due this week group with dueOnly rows", /split\.dueThisWeek\.map\(\(row\) => \(\s*<UpNextRowItem [^>]*dueOnly \/>/.test(sched));
check("S10 the starred group renders without dueOnly", /split\.thisWeek\.map\(\(row\) => \(\s*<UpNextRowItem key=\{row\.id\} row=\{row\} caller=\{caller\} pushCtx=\{pushCtx\} \/>/.test(sched));
check("S11 a dueOnly row shows no star", /\{dueOnly \? null : pushCtx && row\.isPriority \?/.test(src));

// dueDayLabel is exported from the widget file; evaluate it on the same row.
const fnSrc = src.slice(src.indexOf("export function dueDayLabel("), src.indexOf("export function ScheduleWidget("));
check("S12 the due label reads the local day", /row\.dueKey \?\?/.test(fnSrc) && /getUTCDay\(\)/.test(fnSrc));

console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
