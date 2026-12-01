// WHAT:          Pure rules for Trinnex WORK facts (memory v2): which model-returned fact may be stored (category list,
//                caps, support in the passage, no personal details, no guessed names), how the category is encoded in
//                the stored row, and how a speaker LABEL is shown through the CURRENT speaker map at read time.
// WHY:           Owner, 2026-12-01: facts about people, the business, competitors and products are valuable; model output
//                is DATA, and an unnamed speaker must never be attributed to a named person. AC-W6, W8, W10, W12, W14,
//                W16 in docs/qc-evidence/AC-trinnex-memory-v2.md.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/trinnex-work-facts.test.ts; docs/qc-evidence/BUILD-trinnex-memory-v2.md.
// No I/O here: memory.server.ts (ingest) and the search path call these.
import { WORK_FACT_CATEGORIES, type WorkFactCategory } from "../rag/triples.server";

export { WORK_FACT_CATEGORIES };
export type { WorkFactCategory };

/** Same caps as memory.server FACT_CAPS (AC-W10 keeps them); the predicate cap applies to the STORED (encoded) value. */
const CAPS = { subject: 200, predicate: 200, object: 1000 } as const;

export function isWorkCategory(c: unknown): c is WorkFactCategory {
  return typeof c === "string" && (WORK_FACT_CATEGORIES as readonly string[]).includes(c);
}

/**
 * AC-W6: the category is ENCODED in the stored predicate as "<category>: <predicate>" (rag_triples has no category
 * column, and the shared DDL is not changed for one lane). Readable with one SELECT:
 *   SELECT split_part(predicate, ': ', 1) AS category, count(*) FROM rag_triples WHERE agent_id LIKE 'trinnex:%' GROUP BY 1
 */
export function encodePredicate(category: WorkFactCategory, predicate: string): string {
  return `${category}: ${predicate.trim()}`;
}
export function decodePredicate(stored: string): { category: WorkFactCategory | null; predicate: string } {
  const i = stored.indexOf(": ");
  if (i > 0) {
    const c = stored.slice(0, i);
    if (isWorkCategory(c)) return { category: c, predicate: stored.slice(i + 2) };
  }
  return { category: null, predicate: stored };
}

const STOP = new Set(
  (
    "a an the and or but if of to in on at by for from with as is are was were be been being it its this that these " +
    "those we our us you your i me my he she they them their his her him not no yes do does did done has have had will " +
    "would can could should may might must shall about into over than then so just also very more most some any all " +
    "each per via up out off said says say there here what which who whom whose when where why how"
  ).split(" "),
);

/** Lower-case content words: letters/digits runs, commas inside numbers removed, stop words and 1-char tokens dropped. */
export function contentWords(s: string): Set<string> {
  const out = new Set<string>();
  for (const raw of String(s ?? "").toLowerCase().replace(/(\d),(?=\d{3}\b)/g, "$1").match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (raw.length < 2 && !/\d/.test(raw)) continue;
    if (STOP.has(raw)) continue;
    out.add(raw);
  }
  return out;
}

/** AC-W10: the object must share at least one content word with its passage, or it is not supported by it. */
export function objectSupported(object: string, passage: string): boolean {
  const p = contentWords(passage);
  for (const w of contentWords(object)) if (p.has(w)) return true;
  return false;
}

/** Q5 / AC-W12 backstop (the prompt is the first line): personal health and family details are never stored. Narrow on
 *  purpose: work words such as "health check", "hospital customers" or "family of products" do not match. */
export const PERSONAL_DETAIL_RE =
  /\b(allerg(?:y|ies|ic)|diagnos\w*|pregnan\w*|medication|illness|surgery|chemo\w*|therapist|sick (?:leave|day|today)|my (?:wife|husband|partner|kids?|son|daughter|mum|mom|dad|baby))\b/i;

/** Subjects that mean "the speaker" (AC-W14): rewritten to the speaker's ORIGINAL label, never left as "user". */
const FIRST_PERSON = new Set(["i", "me", "myself", "user", "the user", "speaker", "the speaker"]);

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export interface FactGuardContext {
  /** The passage text the fact was extracted from (support check). */
  passageText: string;
  /** The passage's ORIGINAL speaker label ("Speaker 2"), null for a document. */
  speakerLabel: string | null;
  /** YYYY-MM-DD of the meeting/document (AC-W8), null when unknown. */
  sourceDate: string | null;
  /** Names that must never be GUESSED as a subject: the meeting's participants, the owner, mapped speaker names. A fact
   *  whose subject is one of these but that name is not in the passage text is a guess (AC-W14) and is dropped. */
  guardedNames: readonly string[];
}

export interface AcceptedWorkFact {
  category: WorkFactCategory;
  subject: string;
  /** The STORED predicate: encodePredicate(category, predicate). */
  predicate: string;
  object: string;
  confidence: number;
}

const RELATIVE_DATE_RE =
  /\b(today|tomorrow|tonight|yesterday|(?:next|this|last|coming) (?:week|month|quarter|year|sprint|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|end of (?:the )?(?:day|week|month|quarter|year)|eod|eow|in (?:a|one|two|three|\d+) (?:days?|weeks?|months?))\b/i;

/** Why a fact was dropped (counted in the ingest log line; never its content). */
export type FactDropReason = "category" | "caps" | "unsupported" | "personal" | "guessed_name" | "no_speaker";

/**
 * Pure: may this model-returned fact be stored, and in what form? Returns the stored form or the drop reason.
 * Order: category (AC-W6) -> caps (AC-W10) -> personal details (AC-W12) -> speaker subject (AC-W14) -> guessed name
 * (AC-W14) -> support in the passage (AC-W10) -> relative deadline keeps the source date (AC-W8).
 */
export function acceptWorkFact(
  raw: { category?: unknown; subject?: unknown; predicate?: unknown; object?: unknown; confidence?: unknown },
  ctx: FactGuardContext,
): AcceptedWorkFact | FactDropReason {
  if (!isWorkCategory(raw.category)) return "category";
  const category = raw.category;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  let subject = str(raw.subject);
  const predicateRaw = str(raw.predicate);
  let object = str(raw.object);
  if (!subject || !predicateRaw || !object) return "caps";
  if (PERSONAL_DETAIL_RE.test(`${subject} ${predicateRaw} ${object}`)) return "personal";
  if (FIRST_PERSON.has(norm(subject))) {
    if (!ctx.speakerLabel) return "no_speaker";
    subject = ctx.speakerLabel.trim();
  }
  const subj = norm(subject);
  const label = ctx.speakerLabel ? norm(ctx.speakerLabel) : null;
  if (subj !== label) {
    const passage = norm(ctx.passageText);
    const guessed = ctx.guardedNames.some((n) => {
      const nn = norm(n);
      return nn.length > 0 && subj === nn && !passage.includes(nn);
    });
    if (guessed) return "guessed_name";
  }
  if (!objectSupported(object, ctx.passageText)) return "unsupported";
  if (category === "deadline" && ctx.sourceDate && RELATIVE_DATE_RE.test(object) && !object.includes(ctx.sourceDate)) {
    object = `${object} (said ${ctx.sourceDate})`;
  }
  const predicate = encodePredicate(category, predicateRaw);
  if (subject.length > CAPS.subject || predicate.length > CAPS.predicate || object.length > CAPS.object) return "caps";
  const c = typeof raw.confidence === "number" && Number.isFinite(raw.confidence) ? Math.min(Math.max(raw.confidence, 0), 1) : 0.8;
  return { category, subject, predicate, object, confidence: c };
}

/** YYYY-MM-DD of an ISO date/time, or null (AC-W8 uses the SOURCE date, never today). */
export function sourceDay(date: string | null | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(date ?? "").trim());
  return m ? m[1] : null;
}

// ── read-time speaker display (Q3 relabel, AC-W16) ────────────────────────────────────────────────────────────────

/** Pure: the name shown for an ORIGINAL speaker label through the source's CURRENT map (own keys only, RT-N4). Unmapped
 *  -> the label itself. */
export function displaySpeaker(label: string | null | undefined, speakerMap: Readonly<Record<string, string>> | null | undefined): string | null {
  const l = String(label ?? "").trim();
  if (!l) return null;
  const m = speakerMap && Object.prototype.hasOwnProperty.call(speakerMap, l) ? speakerMap[l] : undefined;
  const name = typeof m === "string" ? m.trim() : "";
  return name || l;
}

/** Pure: a fact subject shown through the map: "Pat Example (Speaker 2)" when the subject IS a mapped label (the label
 *  stays for traceability); unchanged otherwise. */
export function displayFactSubject(subject: string, speakerMap: Readonly<Record<string, string>> | null | undefined): string {
  const shown = displaySpeaker(subject, speakerMap);
  return shown && shown !== subject.trim() ? `${shown} (${subject.trim()})` : subject;
}
