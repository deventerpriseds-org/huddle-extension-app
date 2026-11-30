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

/** Pure (VERIFY-2 #2): does this description hold a details MARKER line ANYWHERE (not only as line 1)? A line that
 *  starts with the marker prefix and ends with ")" counts, even when the owner edited the lines below it or wrote text
 *  above it. Deliberately the WIDE test: it only ever stops a write (a lookalike owner line costs one missing block,
 *  never a second block on the task). */
export function containsEmailDetails(desc: unknown): boolean {
  if (typeof desc !== "string" || !desc.includes(EMAIL_DETAILS_MARKER_PREFIX)) return false;
  return desc.split(/\r?\n/).some((l) => l.startsWith(EMAIL_DETAILS_MARKER_PREFIX) && l.endsWith(")"));
}

/** Pure (AC 4a shape): is line `i` the first line of a details block -- the marker line followed by the Sender,
 *  Subject and Received lines? Returns the block's line count (4, or 5 with an AI note line), else 0. A lone line that
 *  merely looks like the marker (owner text, R-11) is not a block. */
function detailsBlockAt(lines: readonly string[], i: number): number {
  const first = lines[i] ?? "";
  if (!first.startsWith(EMAIL_DETAILS_MARKER_PREFIX) || !first.endsWith(")")) return 0;
  if (!(lines[i + 1] ?? "").startsWith("Sender: ") || !(lines[i + 2] ?? "").startsWith("Subject: ") || !(lines[i + 3] ?? "").startsWith("Received: ")) return 0;
  return (lines[i + 4] ?? "").startsWith("AI note: ") ? 5 : 4;
}

/** Pure (AC-B.13, VERIFY-1 #4): the description with every details block REMOVED wherever it sits (top, middle, below
 *  the owner's text, with or without a blank line after it), keeping ALL other text, so the block's words never feed
 *  rule 2 of the duplicate screen and the owner's words always do. Blank lines left at either end are dropped. A
 *  description with no block is returned unchanged (byte for byte). */
export function stripEmailDetailsBlock(desc: string): string {
  if (typeof desc !== "string" || !desc.includes(EMAIL_DETAILS_MARKER_PREFIX)) return desc;
  const lines = desc.split(/\r?\n/);
  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < lines.length; ) {
    const n = detailsBlockAt(lines, i);
    if (n) {
      removed = true;
      i += n;
      // The writer's own separator: a blank line after the block, when a blank line (or nothing) is already before it.
      if (i < lines.length && !lines[i].trim() && (!kept.length || !kept[kept.length - 1].trim())) i++;
      continue;
    }
    kept.push(lines[i]);
    i++;
  }
  if (!removed) return desc;
  while (kept.length && !kept[0].trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  return kept.join("\n");
}

/** Pure (AC-B.12, Q-2 = ALWAYS KEEP, owner decision after VERIFY-1 #2): the description a details write sends -- the
 *  block, one blank line, then journey's CURRENT description byte-for-byte (blank -> the block alone). journey's own
 *  text (its parser's, on the creating pass; the owner's, later) is never discarded. `existing` must be read from
 *  journey (canonical), never from the mirror (VERIFY-1 #3). */
export function detailsDescription(block: string, existing: string | null | undefined): string {
  if (typeof existing !== "string" || !existing.trim()) return block;
  return `${block}\n\n${existing}`;
}
