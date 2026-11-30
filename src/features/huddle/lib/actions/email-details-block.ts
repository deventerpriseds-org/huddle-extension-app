// WHAT:       The fixed, model-free EMAIL-DETAILS block the Outlook-label auto-task writes into the journey task it
//             created (source line, sender, subject, received time, and the open verdict's one-line AI note), the
//             marker test, the strip the duplicate screen uses, and the description a write sends.
// WHY:        Owner request 2026-11-30 ("the email details attached so I know which one drove its creation").
//             Contract: docs/qc-evidence/AC-actions-label-task-details.md section 4a (line rules) and 8b (R-1..R-19).
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/BUILD-actions-label-task-details.md; scripts/actions-view.test.ts section LTD.
//
// PURE AND IMPORT-FREE on purpose: create-task-core.ts (the ONE duplicate screen) imports the strip from here, so this
// module must not pull in anything. It never logs. THIS REPO IS PUBLIC: synthetic examples only.

/** Line 1 of every block starts with this text and ends with ")" (AC 4a: the MARKER). */
export const EMAIL_DETAILS_MARKER_PREFIX = "From email (Outlook label: ";
/** AC 4a caps (safe defaults). Each capped field is cut with "..." inside its cap. */
export const DETAILS_CAPS = { name: 100, address: 254, subject: 200, label: 100, reason: 300, block: 1000 } as const;

export interface EmailDetailsInput {
  /** The matched label as matchedAutoTaskLabel returns it (the email's own spelling, trimmed). */
  label: string;
  from: { name: string | null; address: string | null } | null;
  subject: string | null;
  /** content.receivedAt, else the ledger item_at (the first one that parses wins). */
  receivedAt: string | null;
  itemAt: string | null;
  /** The owner's resolved zone (ActionsSettings.timeZone, already validated by isZone). */
  timeZone: string;
  /** The thread's CURRENT verdict reason, ONLY when that verdict is `open` (Q-3); otherwise null. */
  aiNote: string | null;
}

/** Pure (4a): control characters (CR, LF, tab, C0/C1) become one space, every whitespace run one space, trimmed.
 *  Zero-width characters, emoji and RTL text are kept as stored (R-10). */
export function foldDetailsField(s: unknown): string {
  return String(s ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pure: cut to `max` characters, the last three being "..." when cut. */
export function capDetailsField(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

const field = (s: unknown, max: number) => capDetailsField(foldDetailsField(s), max);

/** Pure (R-12..R-15): the Received line's value, or "(unknown)". */
export function detailsReceived(receivedAt: string | null, itemAt: string | null, timeZone: string): string {
  for (const raw of [receivedAt, itemAt]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) continue;
    try {
      const txt = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
      return `${foldDetailsField(txt)} (${foldDetailsField(timeZone)})`;
    } catch {
      return "(unknown)";
    }
  }
  return "(unknown)";
}

/** Pure (4a, R-1..R-4): the Sender line's value. */
export function detailsSender(from: EmailDetailsInput["from"]): string {
  const name = field(from?.name, DETAILS_CAPS.name);
  const address = field(from?.address, DETAILS_CAPS.address);
  if (name && address) return `${name} <${address}>`;
  return name || address || "(unknown sender)";
}

/**
 * Pure (AC 4a): THE block. Exactly these lines, in this order; the AI note line only when non-blank. No body text, no
 * quote, no to-do, no ids. At most DETAILS_CAPS.block characters (only the AI note is shortened to fit; the other four
 * lines are bounded by their own caps well under it).
 */
export function buildEmailDetailsBlock(i: EmailDetailsInput): string {
  const lines = [
    `${EMAIL_DETAILS_MARKER_PREFIX}${field(i.label, DETAILS_CAPS.label)})`,
    `Sender: ${detailsSender(i.from)}`,
    `Subject: ${field(i.subject, DETAILS_CAPS.subject) || "(none)"}`,
    `Received: ${detailsReceived(i.receivedAt, i.itemAt, i.timeZone)}`,
  ];
  let block = lines.join("\n");
  const note = foldDetailsField(i.aiNote);
  if (note) {
    const room = DETAILS_CAPS.block - block.length - "\nAI note: ".length;
    if (room >= 4) block += `\nAI note: ${capDetailsField(note, Math.min(DETAILS_CAPS.reason, room))}`;
  }
  return block.length > DETAILS_CAPS.block ? capDetailsField(block, DETAILS_CAPS.block) : block;
}

/** Pure (AC-B.11, R-11): does this description START with a details block (line 1 is the marker)? */
export function startsWithEmailDetails(desc: unknown): boolean {
  if (typeof desc !== "string" || !desc.startsWith(EMAIL_DETAILS_MARKER_PREFIX)) return false;
  const first = desc.split(/\r?\n/, 1)[0];
  return first.endsWith(")");
}

/** Pure (AC-B.13): the description with a leading details block removed -- the text after the block's first blank
 *  line, or "" when there is none. A description that does not start with the marker is returned unchanged. */
export function stripEmailDetailsBlock(desc: string): string {
  if (!startsWithEmailDetails(desc)) return desc;
  const m = /\r?\n[ \t]*\r?\n/.exec(desc);
  return m ? desc.slice(m.index + m[0].length) : "";
}

/** Pure (AC-B.12, Q-2 = ALWAYS KEEP, owner decision after VERIFY-1 #2): the description a details write sends -- the
 *  block, one blank line, then journey's CURRENT description byte-for-byte (blank -> the block alone). journey's own
 *  text (its parser's, on the creating pass; the owner's, later) is never discarded. `existing` must be read from
 *  journey (canonical), never from the mirror (VERIFY-1 #3). */
export function detailsDescription(block: string, existing: string | null | undefined): string {
  if (typeof existing !== "string" || !existing.trim()) return block;
  return `${block}\n\n${existing}`;
}
