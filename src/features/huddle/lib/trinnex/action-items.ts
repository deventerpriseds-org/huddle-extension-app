// WHAT:          Pure rules for the Trinnex memory COPY of a meeting's action items (memory v2, section E): which rows of
//                the EXISTING proposals queue are copied (owner picked, Q4), the owner label, the stored record text
//                (unique per item, so two same-title items never collapse, AC-W27), the metadata-line filter (S-24), and
//                the transcript passage a record's timestamp cites (AC-W29).
// WHY:           Owner-approved Option A (2026-12-01): action items with owners in memory, copied from the queue that
//                is the source of truth (proposals-store listMeetingQueue) -- never model-extracted, never a second list.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/trinnex-memory-v2.test.ts (E rows); docs/qc-evidence/BUILD-trinnex-memory-v2.md chunk 4.
// No I/O.
import { stampSeconds } from "./digest";
import { isMetadataDetail, metadataLineDetail } from "../proposals/meeting-triage";

/** AC-W24 / Q4: copied states. `untriaged` (no owner picked yet) and `dismissed` (Skip) are never copied. */
export const COPY_STATES = ["proposed", "approved", "completed", "delegated"] as const;

export interface QueueRow {
  id: string;
  meetingId: string;
  state: string;
  title: string;
  evidence: string;
  assignee: string | null;
}

export interface ActionRecord {
  proposalId: string;
  title: string;
  state: string;
  ownerLabel: string;
  /** The action line as Fireflies wrote it (the proposal's evidence), verbatim. */
  evidence: string;
  /** The first time the line carries ("(08:44)", "[08:44]", "(08:44-09:19)"), or null. */
  stamp: string | null;
}

/**
 * AC-W28 / S-24: a queue row whose line is pure METADATA (who / when / by when, no action) is not an action item.
 * Fix round 2 (VF1-VF4): no parallel label list here any more -- the line is read by the triage module's own
 * `metadataLineDetail` (every spelling: "**Discussion timestamp:** (..)", "Discussion timestamp (..)", "Timestamp -
 * 11:02", "Timestamp: 11:02 to 11:40") and decided by its `isMetadataDetail` (metadata label, value states no action),
 * so the triage view and the memory copy share ONE rule. Used by the memory copy only; the triage split is unchanged.
 */
export function isMetadataLine(line: string): boolean {
  const d = metadataLineDetail(line);
  return d !== null && isMetadataDetail(d);
}

const STAMP_IN_LINE = /[[(]\s*((?:\d{1,2}:)?\d{1,3}:\d{2})(?:\s*[-–]\s*(?:\d{1,2}:)?\d{1,3}:\d{2})?\s*[\])]/;
export function lineStamp(line: string): string | null {
  return STAMP_IN_LINE.exec(String(line ?? ""))?.[1] ?? null;
}

/** AC-W25: the owner label -- the typed assignee for `delegated`, the owner's display name for the Mine states. Only
 *  called for COPY_STATES rows (actionRecordsFor filters first: ONE state guard, so a mutation of it is never masked). */
export function ownerLabelFor(row: Pick<QueueRow, "state" | "assignee">, ownerName: string): string | null {
  if (row.state === "delegated") return (row.assignee ?? "").trim() || null;
  return ownerName; // MINE_STATES (proposed / approved / completed)
}

/** Pure (AC-W24, W28): the queue rows of ONE meeting -> the records memory must hold. */
export function actionRecordsFor(meetingId: string, rows: readonly QueueRow[], ownerName: string): ActionRecord[] {
  const out: ActionRecord[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.meetingId !== meetingId || seen.has(r.id)) continue;
    if (!(COPY_STATES as readonly string[]).includes(r.state)) continue;
    if (isMetadataLine(r.title) || isMetadataLine(r.evidence)) continue;
    const ownerLabel = ownerLabelFor(r, ownerName);
    if (!ownerLabel) continue; // a delegated row with no name has no owner to state
    seen.add(r.id);
    const evidence = (r.evidence || r.title).trim();
    out.push({ proposalId: r.id, title: r.title.trim(), state: r.state, ownerLabel, evidence, stamp: lineStamp(evidence) });
  }
  return out;
}

/**
 * AC-W27 + AC-W29: the stored text. The Fireflies line VERBATIM first (the citation quote is a substring of it), then
 * the owner, state and item id, so two items with the same line but different owners (or ids) are different rows under
 * the passage dedup key (source + md5(text)), which keeps the FIRST writer's metadata.
 */
export function actionRecordText(r: ActionRecord): string {
  const head = r.title && r.title !== r.evidence ? `${r.evidence}\nAction item: ${r.title}` : r.evidence;
  return `${head}\nOwner: ${r.ownerLabel}. State: ${r.state}. Item: ${r.proposalId}`;
}

/** AC-W29: the transcript passage time a record cites -- the nearest passage `at` at or before the line's stamp. */
export function citedPassageAt(stamp: string | null, passageAts: readonly (string | null)[]): string | null {
  const s = stamp ? stampSeconds(stamp) : null;
  if (s === null) return null;
  let best: { at: string; secs: number } | null = null;
  for (const at of passageAts) {
    const a = at ? stampSeconds(at) : null;
    if (a === null || a > s) continue;
    if (!best || a > best.secs) best = { at: at as string, secs: a };
  }
  return best?.at ?? null;
}

/** Pure: a stable fingerprint of the records (heartbeat re-sync only when it changes, AC-W26). */
export function actionsFingerprint(records: readonly ActionRecord[]): string {
  const s = records
    .map(actionRecordText)
    .sort()
    .join("\u001e");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${records.length}:${(h >>> 0).toString(16)}`;
}
