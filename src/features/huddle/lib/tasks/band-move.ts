// WHAT:       The pure reorder step behind the Priorities widget's This Week ⋮ menu: Move up,
//             Move down, Move to top and Move to bottom. Returns the new id order; the widget sends it to
//             `reorderWidgetBand` exactly as before.
// WHY:        Owner, 2026-11-30: "The priority module doesn't have an option to move a this week
//             started item to the top. I can only keep clicking move up which is inefficient."
//             The swap logic lived inline in JourneyWidgets.tsx, so it was extracted here to add
//             "top" and to make it testable offline (scripts/band-move.test.ts). Owner, 2026-11-30:
//             "there is only a move up button not a move to the top or bottom button" -- "bottom" added.
// SUPERSEDES: the inline swap in PrioritiesWidget's onMove (same behaviour for -1 / 1).
// SUPERSEDED-BY: nothing -- current
// EVIDENCE:   scripts/band-move.test.ts

export type BandMove = -1 | 1 | "top" | "bottom";

/** New order after moving `taskId`, or `null` when the move is impossible (unknown id, already at
 *  the edge). Never mutates `ids`. */
export function moveInBand(ids: readonly string[], taskId: string, move: BandMove): string[] | null {
  const from = ids.indexOf(taskId);
  if (from < 0) return null;
  if (move === "top") {
    if (from === 0) return null;
    return [taskId, ...ids.slice(0, from), ...ids.slice(from + 1)];
  }
  if (move === "bottom") {
    if (from === ids.length - 1) return null;
    return [...ids.slice(0, from), ...ids.slice(from + 1), taskId];
  }
  const to = from + move;
  if (to < 0 || to >= ids.length) return null;
  const out = [...ids];
  [out[from], out[to]] = [out[to], out[from]];
  return out;
}
