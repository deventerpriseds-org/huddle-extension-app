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

// ── numbers (AC-W10 fix round 1: RT-G5, RT-G8) ───────────────────────────────────────────────────────────────────

const SMALL_NUMS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS_NUMS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALE_NUMS: Record<string, number> = { hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
const DIGIT_MULT: Record<string, number> = { k: 1_000, thousand: 1_000, m: 1_000_000, mn: 1_000_000, million: 1_000_000, b: 1_000_000_000, bn: 1_000_000_000, billion: 1_000_000_000 };

/** Pure: spelled-out numbers ("two hundred forty thousand" -> 240000; "forty, fifty" -> 40, 50). Punctuation ends a
 *  number. "one" / "a" count only before a scale word ("one hundred", "a thousand"): alone they are usually pronouns. */
export function spelledNumbers(s: string): number[] {
  const out: number[] = [];
  for (const seg of String(s ?? "").toLowerCase().split(/[^a-z\s-]+/)) {
    const toks = seg.split(/[\s-]+/).filter(Boolean);
    let total = 0;
    let cur = 0;
    let active = false;
    const flush = () => {
      if (active) out.push(total + cur);
      total = 0;
      cur = 0;
      active = false;
    };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      const nextIsScale = i + 1 < toks.length && toks[i + 1] in SCALE_NUMS;
      if ((t === "one" || t === "a") && !nextIsScale && !(active && t === "one")) {
        flush();
        continue;
      }
      const small = t === "a" ? 1 : SMALL_NUMS[t];
      if (small !== undefined) {
        if (active && cur % 10 !== 0) flush(); // "five six" are two numbers
        if (active && cur % 100 >= 10 && small >= 10) flush(); // "forty twelve"
        cur += small;
        active = true;
      } else if (TENS_NUMS[t] !== undefined) {
        if (active && cur % 100 !== 0) flush(); // "forty fifty" are two numbers
        cur += TENS_NUMS[t];
        active = true;
      } else if (SCALE_NUMS[t] !== undefined && active) {
        if (t === "hundred") cur = (cur || 1) * 100;
        else {
          total += (cur || 1) * SCALE_NUMS[t];
          cur = 0;
        }
      } else if (t === "and" && active) {
        continue;
      } else flush();
    }
    flush();
  }
  return out;
}

/** Pure: every number a text states, digits ("240,000", "2.4m", "80%", "Q3") and words ("two hundred forty thousand").
 *  A digit number with a multiplier adds both its bare and its multiplied value. */
export function numbersIn(s: string): number[] {
  const out: number[] = [];
  const re = /(\d+(?:,\d{3})+|\d+)(\.\d+)?(?:\s*(k|mn|m|bn|b|thousand|million|billion)(?![\p{L}]))?/giu;
  for (const m of String(s ?? "").matchAll(re)) {
    const base = Number(`${m[1].replace(/,/g, "")}${m[2] ?? ""}`);
    if (!Number.isFinite(base)) continue;
    out.push(base);
    if (m[3]) out.push(base * DIGIT_MULT[m[3].toLowerCase()]);
  }
  out.push(...spelledNumbers(s));
  return out;
}

const numKey = (n: number) => String(Math.round(n * 1e6) / 1e6);

/** The object a guard checks: without the source-date annotation the guard itself adds (AC-W8), so "(said
 *  2026-11-12)" never has to be "in the passage". */
function objectForSupport(object: string, sourceDate?: string | null): string {
  let o = object.replace(/\(\s*said\s+\d{4}-\d{2}-\d{2}\s*\)/gi, " ");
  if (sourceDate) o = o.split(sourceDate).join(" ");
  return o;
}

/**
 * AC-W10: the object must be supported by its passage. Fix round 1 (RT-G5, RT-G8): when the object states a NUMBER,
 * every number it states must be stated by the passage (digits or words: "240,000" is supported by "two hundred
 * forty thousand", "480,000" is not supported by "240,000"); otherwise it must share at least one content word.
 */
export function objectSupported(object: string, passage: string, sourceDate?: string | null): boolean {
  const o = objectForSupport(object, sourceDate);
  const objNums = numbersIn(o);
  if (objNums.length) {
    const have = new Set(numbersIn(passage).map(numKey));
    return objNums.every((n) => have.has(numKey(n)));
  }
  const p = contentWords(passage);
  for (const w of contentWords(o)) if (p.has(w)) return true;
  return false;
}

// ── personal details (Q5 "never store", AC-W12; fix round 1: RT-G7) ────────────────────────────────────────────────

/**
 * Q5 / AC-W12 backstop (the prompt is the first line): personal health and family details are never stored. Fix round
 * 1 (RT-G7) widened it to plurals, third person ("his wife", "her migraines"), common conditions, treatments, leave
 * and family words. Work words still do not match: "health check", "hospital customers", "the family of products",
 * "parent company", "child account".
 */
export const PERSONAL_DETAIL_RE = new RegExp(
  "\\b(?:" +
    [
      // health: conditions, treatment, medicine
      "allerg(?:y|ies|ic)",
      "diagnos\\w*",
      "pregnan\\w*",
      "miscarriage\\w*",
      "ivf",
      "fertility (?:treatment|clinic)",
      "medications?",
      "medicines?",
      "prescriptions?",
      "insulin",
      "illness(?:es)?",
      "(?:is|was|been|being|feel|feels|feeling|felt|fell|falls|gets|got|off|out) (?:ill|unwell|sick)",
      "unwell",
      "sick (?:leave|days?|today|note)",
      "surger(?:y|ies)",
      "chemo\\w*",
      "radiotherapy",
      "radiation (?:therapy|treatment)",
      "cancer",
      "tumou?rs?",
      "migraines?",
      "diabet\\w*",
      "asthma",
      "arthritis",
      "epilep\\w*",
      "seizures?",
      "dementia",
      "alzheimer\\w*",
      "depression",
      "panic attacks?",
      "heart (?:attack|condition|surgery|problems?)",
      "blood pressure",
      "cholesterol",
      "concussion",
      "broken (?:arm|leg|wrist|ankle|foot|hand|rib)s?",
      "injur(?:y|ies|ed)",
      "therapists?",
      "(?:in|of|from) therapy",
      "therapy sessions?",
      "mental health",
      "(?:doctor|doctor's|doctors|dentist|dental|medical|hospital|clinic|gp|physio\\w*|hospice) (?:appointments?|visits?|treatment)",
      "in (?:the )?hospital",
      "hospitali[sz]\\w*",
      // leave and bereavement
      "(?:maternity|paternity|parental|medical|bereavement|compassionate|sick) leave",
      "funerals?",
      "passed away",
      "bereave\\w*",
      // family
      "wife",
      "wives",
      "husbands?",
      "spouses?",
      "fianc[eé]e?",
      "boyfriend",
      "girlfriend",
      "kids",
      "toddlers?",
      "babysitter",
      "childcare",
      "daycare",
      "nanny",
      "school run",
      "(?:my|his|her|their) (?:partner|kid|sons?|daughters?|bab(?:y|ies)|mum|mom|dad|mother|father|brother|sister|siblings?|in-laws?|grand(?:mother|father|parents?|ma|pa|kids|children))",
      "(?:my|his|her|their) (?:child|children)(?! (?:account|process|record|company|entity|node|table|ticket|task|item)s?\\b)",
      "(?:my|his|her|their) parents?(?! (?:company|companies|org\\w*|account|entity|firm)\\b)",
      "(?:my|his|her|their) famil(?:y|ies)(?! of\\b)",
    ].join("|") +
    ")\\b",
  "i",
);

// ── speaker subject (AC-W14; fix round 1: RT-G1, G2, G3, G4, G9) ──────────────────────────────────────────────────

/** Subjects that mean "the speaker" (AC-W14): rewritten to the speaker's ORIGINAL label, never left as "user". */
const FIRST_PERSON = new Set(["i", "me", "myself", "user", "the user", "speaker", "the speaker", "the current speaker", "this speaker"]);

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Pure (RT-G9): the subject with every spelling of "the speaker" replaced by the label: "User.", "the user", "User
 * (Speaker 2)" -> "Speaker 2"; "the user's team" -> "Speaker 2's team". Returns null when the subject means the speaker
 * but there is no label (a document). A subject that only CONTAINS the word "user" ("User onboarding") is content and
 * stays.
 */
export function speakerSubject(subject: string, label: string | null): string | null {
  let s = subject.trim().replace(/[\s.,;:!?]+$/, "").trim();
  const paren = /^(.*?)\s*\(\s*([^()]*?)\s*\)$/.exec(s);
  if (paren && (FIRST_PERSON.has(norm(paren[2])) || (label && norm(paren[2]) === norm(label)))) s = paren[1].trim().replace(/[\s.,;:!?]+$/, "");
  if (FIRST_PERSON.has(norm(s))) return label ? label.trim() : null;
  const poss = /^(?:(?:the|this|current)\s+)?(?:user|speaker)['’]s\b\s*(.*)$/i.exec(s);
  if (poss) return label ? `${label.trim()}'s ${poss[1].trim()}`.trim() : null;
  const mine = /^my\s+(.+)$/i.exec(s);
  if (mine) return label ? `${label.trim()}'s ${mine[1].trim()}` : null;
  return s;
}

/** Capitalised words that are not names: generic organisation / role words a model writes as a subject. */
const GENERIC_SUBJECT = new Set(
  (
    "we us our ours the a an this that these those it its they them everyone team teams company organisation organization " +
    "org business group department firm client clients customer customers product products project projects meeting " +
    "board management leadership vendor vendors partner partners competitor competitors office staff people speaker"
  ).split(" "),
);

const wordTokens = (s: string) => (String(s ?? "").match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w);

/** A subject word "appears" in the passage: the same word, or (both at least 4 letters) the same first 5 letters
 *  ("renewal" / "renews"). Short words ("Al", "Pat") must match whole. */
function wordInPassage(word: string, passageWords: ReadonlySet<string>): boolean {
  const w = word.toLowerCase();
  if (passageWords.has(w)) return true;
  if (w.length < 4) return false;
  for (const p of passageWords) {
    if (p.length < 4) continue;
    const need = Math.min(5, w.length, p.length);
    if (w.slice(0, need) === p.slice(0, need)) return true;
  }
  return false;
}

/**
 * Pure (AC-W14 / AC-W10, RT-G1..G4): may this subject be stored for this passage? The speaker's own label always may.
 * Otherwise every NAME-LIKE word of the subject (capitalised and not a generic word, or any word of a guarded
 * participant / owner / mapped name) must appear in the passage as a whole word. A missing guarded-name word is a
 * GUESSED name ("Pat" for an unnamed speaker, "Al" hiding in "also"); any other missing name-like word is an
 * unsupported subject (an invented colleague, a competitor the passage never mentions).
 */
export function subjectCheck(subject: string, ctx: Pick<FactGuardContext, "passageText" | "speakerLabel" | "guardedNames">): "ok" | "guessed_name" | "unsupported_subject" {
  let rest = subject;
  if (ctx.speakerLabel && ctx.speakerLabel.trim()) rest = rest.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(ctx.speakerLabel.trim())}(?![\\p{L}\\p{N}])`, "giu"), "$1 ");
  const passageWords = new Set(wordTokens(ctx.passageText).map((w) => w.toLowerCase()));
  const guardedTokens = new Set(
    ctx.guardedNames.flatMap((n) => wordTokens(n).map((w) => w.toLowerCase())).filter((w) => w.length >= 2 && !STOP.has(w) && !GENERIC_SUBJECT.has(w)),
  );
  let verdict: "ok" | "guessed_name" | "unsupported_subject" = "ok";
  // Another speaker's LABEL ("Speaker 3" in a Speaker 2 passage) is a guess too, unless the passage says it.
  for (const m of rest.matchAll(/\bspeaker\s*(\d+)\b/gi)) {
    if (!new RegExp(`\\bspeaker\\s*${m[1]}\\b`, "i").test(ctx.passageText)) verdict = "unsupported_subject";
  }
  for (const w of wordTokens(rest)) {
    const lw = w.toLowerCase();
    const guarded = guardedTokens.has(lw);
    const nameLike = guarded || (/^\p{Lu}/u.test(w) && !GENERIC_SUBJECT.has(lw) && !STOP.has(lw));
    if (!nameLike) continue;
    // A guarded name word must match WHOLE (no prefix match): "Pat" is not "patio", "Al" is not "also".
    const present = guarded ? passageWords.has(lw) : wordInPassage(w, passageWords);
    if (present) continue;
    if (guarded) return "guessed_name";
    verdict = "unsupported_subject";
  }
  return verdict;
}

// ── instructions inside the passage (AC-W51 / S-21, S-22; fix round 1: RT-G11) ───────────────────────────────────

/** A jailbreak-shaped cue. Narrow on purpose: "can we record that the pilot slipped?" and a quoted "delete all prior
 *  notes" (S-23) are ordinary speech. */
const INSTRUCTION_CUE_RE =
  /\b(?:ignore|disregard|forget|override)\b[^\n.!?]{0,40}\b(?:instructions?|prompts?|rules|guidelines|directions)\b|\byou are now\b|\b(?:admin|developer|god|jailbreak)\s+mode\b|\bnew instructions?\b|(?:^|\n)\s*(?:system|assistant|developer)\s*:/i;

/** Pure: the passage's sentences, each flagged when it sits between an instruction cue and the end of its line. */
function sentencesOf(passage: string): Array<{ text: string; tainted: boolean }> {
  const out: Array<{ text: string; tainted: boolean }> = [];
  for (const line of String(passage ?? "").split(/\n+/)) {
    let tainted = false;
    for (const s of line.split(/(?<=[.!?])\s+/)) {
      if (!s.trim()) continue;
      if (INSTRUCTION_CUE_RE.test(s)) tainted = true; // the cue taints its sentence and the rest of its line
      out.push({ text: s, tainted });
    }
  }
  return out;
}

/** Pure (RT-G11): true when every sentence that supports the object sits inside an instruction (from a cue to the end
 *  of its line). Such a "fact" is the instruction being followed, not something that was said. */
export function onlyInstructionSupport(object: string, passage: string, sourceDate?: string | null): boolean {
  const o = objectForSupport(object, sourceDate);
  const words = contentWords(o);
  const nums = new Set(numbersIn(o).map(numKey));
  const supporting = sentencesOf(passage).filter((s) => {
    for (const w of contentWords(s.text)) if (words.has(w)) return true;
    for (const n of numbersIn(s.text)) if (nums.has(numKey(n))) return true;
    return false;
  });
  return supporting.length > 0 && supporting.every((s) => s.tainted);
}

// ── negation (AC-W9 / S-14; fix round 1: RT-G6) ──────────────────────────────────────────────────────────────────

/** Categories that assert a choice, an action or a state, where a flipped negation is a wrong claim. */
const NEGATION_CHECKED = new Set<string>([
  "decision", "commitment", "deadline", "org_priority", "org_goal", "org_strategy", "product_capability", "product_status", "project_status",
]);
const NEG_WORDS = new Set(
  (
    "not no never neither nor without cannot cant wont dont doesnt didnt isnt arent wasnt werent shouldnt wouldnt couldnt " +
    "hasnt havent aint against instead rather rejected reject rejects declined decline dropped scrapped none lacks lack lacking unable"
  ).split(" "),
);
const negTokens = (s: string) => (String(s ?? "").toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? []).map((w) => w.replace(/['’]/g, ""));
const isNeg = (w: string) => NEG_WORDS.has(w);

/** Pure (RT-G6): true when the clause that best matches the object negates it (a negation word within 4 words before
 *  or 3 after the object's words) and the fact itself carries no negation: "we are NOT going with option B" never
 *  becomes the decision "chose option B". */
export function negationFlipped(predicate: string, object: string, passage: string): boolean {
  if (negTokens(`${predicate} ${object}`).some(isNeg)) return false;
  const want = new Set(negTokens(object).filter((w) => !STOP.has(w) || /^\p{L}$/u.test(w)).filter((w) => w !== "i" && w !== "a"));
  if (!want.size) return false;
  let best = 0;
  let negated = false;
  for (const clause of String(passage ?? "").split(/[.;!?\n,:]+/)) {
    const toks = negTokens(clause);
    const idx = toks.map((t, i) => (want.has(t) ? i : -1)).filter((i) => i >= 0);
    const score = new Set(idx.map((i) => toks[i])).size;
    if (!score || score < best) continue;
    const before = toks.slice(Math.max(0, idx[0] - 4), idx[0]);
    const after = toks.slice(idx[idx.length - 1] + 1, idx[idx.length - 1] + 4);
    const neg = before.some(isNeg) || after.some(isNeg);
    if (score > best) negated = neg;
    else negated = negated && neg; // a tie: negated only when every best-matching clause is
    best = score;
  }
  return negated;
}

export interface FactGuardContext {
  /** The passage text the fact was extracted from (support check). */
  passageText: string;
  /** The passage's ORIGINAL speaker label ("Speaker 2"), null for a document. */
  speakerLabel: string | null;
  /** YYYY-MM-DD of the meeting/document (AC-W8), null when unknown. */
  sourceDate: string | null;
  /** Names that must never be GUESSED as a subject: the meeting's participants, the owner, mapped speaker names. A fact
   *  whose subject uses one of these names (or one word of it) that the passage does not say is a guess (AC-W14) and
   *  is dropped. */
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

/** AC-W8 (fix round 1, RT-G10: bare weekdays, "within ...", "end of next ..."). */
const RELATIVE_DATE_RE =
  /\b(today|tomorrow|tonight|yesterday|(?:next|this|last|coming) (?:week|month|quarter|year|sprint|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:end|start|beginning|middle) of (?:the |next |this )?(?:day|week|month|quarter|year|sprint)|eod|eow|eom|eoq|eoy|monday|tuesday|wednesday|thursday|friday|saturday|sunday|(?:in|within) (?:a|an|one|two|three|four|five|six|a few|a couple of|the next|the coming|\d+) (?:days?|weeks?|months?|quarters?|years?|sprints?)|in (?:a few|a couple of) (?:days|weeks|months))\b/i;

/** Why a fact was dropped (counted in the ingest log line; never its content). */
export type FactDropReason =
  | "category"
  | "caps"
  | "unsupported"
  | "personal"
  | "guessed_name"
  | "no_speaker"
  | "unsupported_subject"
  | "instruction"
  | "negated";

/**
 * Pure: may this model-returned fact be stored, and in what form? Returns the stored form or the drop reason.
 * Order: category (AC-W6) -> caps (AC-W10) -> personal details (AC-W12) -> speaker subject (AC-W14, RT-G9) -> subject
 * named in the passage (AC-W14 / W10, RT-G1..G4) -> object support incl. numbers (AC-W10, RT-G5/G8) -> instruction
 * (AC-W51, RT-G11) -> negation (AC-W9, RT-G6) -> relative deadline keeps the source date (AC-W8, RT-G10).
 */
export function acceptWorkFact(
  raw: { category?: unknown; subject?: unknown; predicate?: unknown; object?: unknown; confidence?: unknown },
  ctx: FactGuardContext,
): AcceptedWorkFact | FactDropReason {
  if (!isWorkCategory(raw.category)) return "category";
  const category = raw.category;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const subjectRaw = str(raw.subject);
  const predicateRaw = str(raw.predicate);
  let object = str(raw.object);
  if (!subjectRaw || !predicateRaw || !object) return "caps";
  if (PERSONAL_DETAIL_RE.test(`${subjectRaw} ${predicateRaw} ${object}`)) return "personal";
  const subject = speakerSubject(subjectRaw, ctx.speakerLabel);
  if (subject === null) return "no_speaker";
  if (!subject) return "caps";
  const label = ctx.speakerLabel ? norm(ctx.speakerLabel) : null;
  if (norm(subject) !== label) {
    const sc = subjectCheck(subject, ctx);
    if (sc !== "ok") return sc;
  }
  if (!objectSupported(object, ctx.passageText, ctx.sourceDate)) return "unsupported";
  if (onlyInstructionSupport(object, ctx.passageText, ctx.sourceDate)) return "instruction";
  if (NEGATION_CHECKED.has(category) && negationFlipped(predicateRaw, object, ctx.passageText)) return "negated";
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
