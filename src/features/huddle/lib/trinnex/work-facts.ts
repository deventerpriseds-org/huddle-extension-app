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

// ── sentences and polarity (fix round 2, verifier loop 1) ─────────────────────────────────────────────────────────
// Round 1 matched the red-team's strings. Round 2 changes the SHAPE: every meaning check compares the fact with the
// SENTENCE(S) of the passage that support it, and fails closed.

/** Pure: Unicode-normalised text (NFKC: full-width letters and brackets become ASCII) with zero-width characters
 *  removed. Every guard reads text through this, so a look-alike spelling is the same spelling. */
export function plainText(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u2060-\u2064\ufeff\u00ad]/g, "");
}

/** Pure: the passage's sentences: a line break, or . ! ? ; followed by a space, ends one ("2.4m" stays whole). */
export function sentencesIn(passage: string): string[] {
  return plainText(passage)
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

interface Tok {
  /** lower case, apostrophes removed ("can't" -> "cant"), a possessive / contraction tail dropped ("I'll" -> "i"). */
  w: string;
  /** the token as written (case kept, tail kept). */
  raw: string;
  /** a comma, colon, dash or bracket (a clause mark), not a word. */
  punct: boolean;
  /** character offset in the sentence. */
  at: number;
}

/** Pure: the words and clause marks of one sentence. */
function tokensOf(sentence: string): Tok[] {
  const t = plainText(sentence).replace(/(\d),(?=\d{3}\b)/g, "$1\u2063");
  const out: Tok[] = [];
  for (const m of t.matchAll(/\d+(?:\u2063\d{3})*(?:\.\d+)?[\p{L}]*|[\p{L}\p{N}]+(?:['’][\p{L}]+)*|[,:()—–]/gu)) {
    const raw = m[0].replace(/\u2063/g, "");
    if (/^[,:()—–]$/.test(raw)) {
      out.push({ w: raw, raw, punct: true, at: m.index ?? 0 });
      continue;
    }
    let w = raw.toLowerCase();
    if (/n['’]t$/.test(w)) w = w.replace(/['’]/g, "");
    else w = w.replace(/['’](?:s|ll|re|ve|d|m)$/, "").replace(/['’]/g, "");
    out.push({ w, raw, punct: false, at: m.index ?? 0 });
  }
  return out;
}

/** Negation / reversal cues, longest first. A cue's SCOPE is the words after it up to the next clause mark (a comma
 *  directly after the cue opens an aside, which is skipped: "We are not, after a long back and forth, going with X")
 *  or a contrast word. */
const NEG_CUES: string[][] = [
  "pulled the plug on",
  "walked away from",
  "backed out of",
  "pulled out of",
  "as opposed to",
  "decided against",
  "decide against",
  "decides against",
  "voted against",
  "opted against",
  "argued against",
  "advised against",
  "recommended against",
  "said no to",
  "no longer",
  "ruled out",
  "rule out",
  "rules out",
  "ruling out",
  "rather than",
  "instead of",
  "turned down",
  "turn down",
  "turns down",
  "called off",
  "failed to",
  "fails to",
  "unable to",
].map((c) => c.split(" "));
const NEG_WORD = new Set(
  (
    "not never no none nothing nobody neither nor without cannot lacks lack lacking rejected rejects reject declined " +
    "declines scrapped scraps cancelled canceled cancels abandoned shelved ditched vetoed cant dont doesnt didnt wont isnt arent " +
    "wasnt werent shouldnt wouldnt couldnt hasnt havent aint nope"
  ).split(" "),
);
/** Not a negation of what follows. */
const NEG_EXEMPT = new Set(["not only", "not just", "no doubt", "no matter", "never mind", "no problem", "no worries"]);
const CONTRAST = new Set(["but", "however", "though", "although", "yet", "instead", "whereas"]);

/** Pure: the cue starting at token i (its length in tokens), or 0. */
function cueAt(ts: Tok[], i: number): number {
  const w = ts[i].w;
  if (ts[i].punct) return 0;
  for (const c of NEG_CUES) {
    if (c.every((x, k) => ts[i + k] && !ts[i + k].punct && ts[i + k].w === x)) return c.length;
  }
  const next = ts[i + 1] && !ts[i + 1].punct ? ts[i + 1].w : "";
  if (NEG_EXEMPT.has(`${w} ${next}`)) return 0;
  // "No, we're going with Harbor." -- an interjection, not a negation of what follows.
  if ((w === "no" || w === "nope") && (!ts[i + 1] || ts[i + 1].punct)) return 0;
  if (NEG_WORD.has(w)) return 1;
  if (/^[a-z]+nt$/.test(w) && /n['’]t$/i.test(ts[i].raw)) return 1; // can't, won't, isn't, don't ...
  // "dropped" rejects an option, but "dropped to / by 10%" is a number moving.
  if (w === "dropped" && !/^(?:to|by|from|below|under|off|\d)/.test(next)) return 1;
  return 0;
}

/** Pure: each word of the sentence with its polarity (true = inside a negation / reversal scope). Cue words and clause
 *  marks are left out. */
export function polarity(sentence: string): Array<{ w: string; raw: string; neg: boolean; at: number }> {
  const ts = tokensOf(sentence);
  const out: Array<{ w: string; raw: string; neg: boolean; at: number }> = [];
  let scope = false;
  let skipAside = false;
  for (let i = 0; i < ts.length; i++) {
    const c = cueAt(ts, i);
    if (c) {
      scope = true;
      i += c - 1;
      skipAside = Boolean(ts[i + 1]?.punct && ts[i + 1].w === ",");
      if (skipAside) i += 1;
      continue;
    }
    const t = ts[i];
    if (t.punct) {
      if (skipAside) {
        if (t.w === ",") skipAside = false;
        continue;
      }
      scope = false;
      continue;
    }
    if (CONTRAST.has(t.w)) {
      scope = false;
      continue;
    }
    out.push({ w: t.w, raw: t.raw, neg: scope, at: t.at }); // an aside inside a scope stays in it (fail closed)
  }
  return out;
}

/** A fact word that can carry meaning in the comparison: not a stop word; single letters count ("option B"). */
const meaningful = (w: string) => !STOP.has(w) || (w.length === 1 && w !== "a" && w !== "i");

/** Pure: the sentences of the passage that share a meaningful word with the given text (the fact's support). */
export function supportingSentences(text: string, passage: string): string[] {
  const want = new Set(polarity(text).map((t) => t.w).filter(meaningful));
  if (!want.size) return [];
  return sentencesIn(passage).filter((s) => polarity(s).some((t) => want.has(t.w) && meaningful(t.w)));
}

/**
 * Pure (AC-W9 / S-14; fix round 2: ALL categories, VC3-VC7): compares the fact with every sentence that supports it.
 * A word the fact ASSERTS that those sentences only ever say inside a negation or reversal scope ("not", "n't",
 * "never", "no longer", "ruled out", "decided against", "rather than", "instead of", "C, not B") is a flipped meaning;
 * so is a word the fact NEGATES that those sentences only ever assert. Either way the fact is dropped as `negated`.
 */
export function negationFlipped(predicate: string, object: string, passage: string): boolean {
  const fact = polarity(`${predicate} ${object}`).filter((t) => meaningful(t.w));
  if (!fact.length) return false;
  const want = new Set(fact.map((t) => t.w));
  const pos = new Set<string>();
  const neg = new Set<string>();
  for (const s of sentencesIn(passage)) {
    const p = polarity(s);
    if (!p.some((t) => want.has(t.w))) continue;
    for (const t of p) (t.neg ? neg : pos).add(t.w);
  }
  for (const t of fact) {
    if (!t.neg && neg.has(t.w) && !pos.has(t.w)) return true;
    if (t.neg && pos.has(t.w) && !neg.has(t.w)) return true;
  }
  return false;
}

// ── personal details (Q5 "never store", AC-W12; round 1: RT-G7; round 2: category backstop, VB1-VB8) ──────────────

/** Work phrases that use personal-life words; removed before the personal check ("hospital customers", "parent
 *  company", "child account", "the family of products", "healthcare client", "baby steps"). */
const WORK_PHRASES: RegExp[] = [
  /\b(?:parent|child|children|sister|daughter|subsidiary|baby|grandparent|grandchild)\s+(?:compan(?:y|ies)|org(?:ani[sz]ation)?s?|accounts?|entit(?:y|ies)|process(?:es)?|records?|nodes?|tables?|tickets?|tasks?|items?|brands?|sites?|elements?|issues?|epics?|stories|story|rows?|objects?|class(?:es)?|components?|teams?|projects?|products?|steps?|pages?|categor(?:y|ies)|folders?|domains?|funds?)\b/gi,
  /\bfamil(?:y|ies)\s+of\b/gi,
  /\b(?:product|model|font|platform|device)\s+famil(?:y|ies)\b/gi,
  /\b(?:hospitals?|health\s?care|health|medical|clinical|clinics?|care\s+homes?|nursing\s+homes?|pharma\w*|patients?|doctors?|dental|schools?|therapy|therapeutics?|maternity|pediatric|paediatric)\s+(?:customers?|clients?|accounts?|sectors?|markets?|verticals?|segments?|industr(?:y|ies)|providers?|systems?|groups?|trusts?|networks?|chains?|buyers?|prospects?|partners?|deals?|contracts?|vendors?|software|platforms?|products?|apps?|portals?|devices?|districts?|boards?|records?|data|tenders?|pilots?|rollouts?|wards?|units?)\b/gi,
  /\b(?:health\s+(?:checks?|scores?|of\s+the)|(?:pipeline|system|account|customer|platform|service|project|portfolio)\s+health)\b/gi,
  /\b(?:disaster|cost|data)\s+recovery\b/gi,
];

/** One category of personal life, with the wording a meeting actually uses. Round 2 (VB1-VB8): ORGANISED BY
 *  CATEGORY, so a new illness or family word joins its category instead of a growing flat list. */
const PERSONAL_CATEGORIES: Array<{ category: string; re: RegExp }> = [
  {
    category: "condition",
    re: /\b(?:covid(?:-?19)?|long covid|coronavirus|flu|influenza|fever|hay fever|(?:a|bad|nasty|heavy|stinking|head|chest|horrible) cold|caught (?:a )?cold|chest infection|infections?|pneumonia|bronchitis|tonsillitis|chickenpox|measles|mumps|norovirus|stomach bug|tummy bug|food poisoning|tested positive|migraines?|headaches?|(?:back|neck|knee|hip|shoulder|chest|stomach|tooth|ear|leg|arm|wrist|ankle|foot) (?:pain|ache|injury|surgery|operation|problems?|trouble)|backache|toothache|cancer|tumou?rs?|(?:had|has|having|suffered|suffering|recovering from) (?:a |an )?(?:stroke|heart attack|seizure|fall|miscarriage|breakdown|relapse|operation|procedure|scan)|diabet\w*|asthma|arthritis|epilep\w*|seizures?|dementia|alzheimer\w*|parkinson\w*|multiple sclerosis|chronic (?:pain|illness|fatigue|condition)|(?:lung|heart|skin|liver|kidney|thyroid|autoimmune|chronic) (?:condition|disease|problems?)|shielding|immunocompromised|concussion|broken (?:arm|leg|wrist|ankle|foot|hand|rib|toe|finger|nose)s?|injur(?:y|ies|ed)|illness(?:es)?|unwell|poorly|under the weather|(?:is|was|been|being|feel|feels|feeling|felt|fell|falls|gets|got|went|off|out|am|im|i'm|currently) (?:sick|ill|unwell|poorly)|sick (?:leave|days?|today|note|bug)|diagnos\w*|allerg(?:y|ies|ic)|pregnan\w*|miscarriage\w*|hospitali[sz]\w*|in (?:the )?hospital|in hospice|hospice)\b/i,
  },
  {
    category: "mental_health",
    re: /\b(?:anxiety|panic attacks?|depression|depressive|adhd|autis(?:m|tic)|asperger\w*|dyslexi\w*|dyspraxi\w*|bipolar|ptsd|ocd|insomnia|eating disorder|burn ?out|burnt out|burned out|stress leave|nervous breakdown|mental breakdown|mental health|therapists?|(?:in|of|from|my|his|her|their) therapy|therapy sessions?|counsell?(?:ing|ors?)|psychiatri\w*|psycholog(?:ist|ists)|self-harm|suicid\w*|grief)\b/i,
  },
  {
    category: "medication_treatment",
    re: /\b(?:medications?|medicines?|meds|pills|prescriptions?|prescribed|antidepressants?|antibiotics?|antihistamines?|painkillers?|anti-?inflammator\w*|beta[- ]blockers?|ssris?|statins?|steroids?|insulin|inhalers?|chemo\w*|radiotherapy|radiation (?:therapy|treatment)|dialysis|physio\w*|rehab(?:ilitation)?|(?:mri|ct|x-ray|ultrasound|hospital|pet) scans?|blood (?:tests?|work|pressure)|cholesterol|vaccin\w*|(?:flu|covid|booster) (?:jab|shot)s?|jabs?|surger(?:y|ies)|(?:doctor|doctor's|doctors|gp|gp's|dentist|dentist's|dental|medical|hospital|clinic|physio|hospice|optician|specialist|consultant's|medical|health|annual) (?:appointments?|visits?|treatment|check-?ups?)|fertility (?:treatment|clinic)|ivf)\b/i,
  },
  {
    category: "pregnancy_parental",
    re: /\b(?:pregnan\w*|expecting (?:a baby|a child|twins|our (?:first|second|third)|my (?:first|second|third))|due to give birth|gave birth|giving birth|newborns?|bab(?:y|ies)|(?:maternity|paternity|parental|shared parental|adoption) (?:leave|cover|pay)|on (?:maternity|paternity|parental)|christening|baptism|school (?:run|pick-?up|drop-?off|holidays?|play|nativity)|nursery|childcare|child care|daycare|nann(?:y|ies)|au pair|babysit\w*)\b/i,
  },
  {
    category: "family_caregiving",
    re: /\b(?:mum|mums|mom|moms|mummy|mommy|mother|mothers|dad|dads|daddy|father|fathers|parents|sons?|daughters?|stepsons?|stepdaughters?|step-?(?:mum|mom|dad|father|mother|kids?|children|son|daughter)s?|kids|kid|children|twins|triplets|toddlers?|grand(?:children|child|kids|son|sons|daughter|daughters|ma|pa|mother|father|parents?|dad|mum)|nana|nanna|granny|grandad|grandpa|grandma|wife|wives|husbands?|spouses?|fianc[eé]e?s?|boyfriends?|girlfriends?|other half|brothers?|sisters?|siblings?|in-laws?|(?:mother|father|brother|sister|son|daughter)-in-law|aunts?|auntie|uncles?|nieces?|nephews?|cousins?|(?:my|his|her|their|your) (?:partner|family|families|parent|relatives?|relationship|home life)|care homes?|nursing homes?|care facility|assisted living|hospice|carers?|caregiv\w*|caring for|care for (?:my|his|her|their)|looks? after (?:my|his|her|their)|looking after (?:my|his|her|their)|funerals?|passed away|bereave\w*|divorc\w*|separated from|wedding|honeymoon|(?:got|getting|just) engaged|marri(?:age|ed)|family (?:emergency|reasons|matters?|commitments?|holiday|time))\b/iu,
  },
];

/** Stricter words for PERSON facts (person_role / person_responsibility / person_preference): fail closed when in
 *  doubt, because these facts are about one person. Neutral in an org fact ("our hospital customers"), personal next
 *  to a person ("Casey prefers mornings because of a hospital visit"). */
const PERSON_STRICT =
  /\b(?:hospitals?|doctors?|dentists?|sick|ill|poorly|anxious|stressed|exhausted|tired|health(?:y)?|family|families|school|(?:my|his|her|their) appointments?|on leave|(?:taking|take|takes|took|annual|compassionate|personal) leave|time off|personal (?:reasons|matters?|time|issues?|stuff)|home life|partner['’]s|religio\w*|church|mosque|synagogue|temple|pray\w*|fasting|ramadan)\b/i;

/** Case-SENSITIVE (no i flag: under /iu, \p{Lu} also matches lower case): "<Name>'s partner / family". */
const PERSON_STRICT_NAMED = /\b\p{Lu}\p{L}+['’]s (?:partner|family|parents?|health|appointments?)\b/u;

/** Pure (AC-W12 / Q5): the personal-life category a text falls in, or null. `strict` adds the person-fact words. */
export function personalCategory(text: string, strict = false): string | null {
  let t = plainText(text);
  for (const re of WORK_PHRASES) t = t.replace(re, " ");
  for (const c of PERSONAL_CATEGORIES) if (c.re.test(t)) return c.category;
  if (strict && (PERSON_STRICT.test(t) || PERSON_STRICT_NAMED.test(t))) return "person_strict";
  return null;
}

/** Kept name (tests and callers use `.test`): true when the text carries a personal-life detail. Round 2: backed by
 *  the category backstop, not a flat list. */
export const PERSONAL_DETAIL_RE = { test: (s: string): boolean => personalCategory(s) !== null } as const;

const PERSON_CATEGORIES = new Set(["person_role", "person_responsibility", "person_preference"]);

// ── speaker subject (AC-W14; fix round 1: RT-G1, G2, G3, G4, G9; round 2: VA1-VA6) ────────────────────────────────

/** Subjects that mean "the speaker" (AC-W14): rewritten to the speaker's ORIGINAL label, never left as "user". */
const FIRST_PERSON = new Set(["i", "me", "myself", "user", "the user", "speaker", "the speaker", "the current speaker", "this speaker"]);

const norm = (s: string) => plainText(s).trim().toLowerCase().replace(/\s+/g, " ");
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Pure (VA6): "Speaker2", "speaker 2", "SPEAKER  2" are all "speaker 2". */
const labelKey = (s: string) => {
  const n = norm(s);
  const m = /^speaker\s*(\d+)$/.exec(n);
  return m ? `speaker ${m[1]}` : n;
};

/**
 * Pure (RT-G9): the subject with every spelling of "the speaker" replaced by the label: "User.", "the user", "User
 * (Speaker 2)" -> "Speaker 2"; "the user's team" -> "Speaker 2's team". Returns null when the subject means the speaker
 * but there is no label (a document). A subject that only CONTAINS the word "user" ("User onboarding") is content and
 * stays. Round 2 (VA6): the label in another spelling ("Speaker2") is the label.
 */
export function speakerSubject(subject: string, label: string | null): string | null {
  let s = plainText(subject).trim().replace(/[\s.,;:!?]+$/, "").trim();
  const paren = /^(.*?)\s*\(\s*([^()]*?)\s*\)$/.exec(s);
  if (paren && (FIRST_PERSON.has(norm(paren[2])) || (label && labelKey(paren[2]) === labelKey(label)))) s = paren[1].trim().replace(/[\s.,;:!?]+$/, "");
  if (FIRST_PERSON.has(norm(s))) return label ? label.trim() : null;
  if (label && labelKey(s) === labelKey(label)) return label.trim();
  const poss = /^(?:(?:the|this|current)\s+)?(?:user|speaker)['’]s\b\s*(.*)$/i.exec(s);
  if (poss) return label ? `${label.trim()}'s ${poss[1].trim()}`.trim() : null;
  const mine = /^my\s+(.+)$/i.exec(s);
  if (mine) return label ? `${label.trim()}'s ${mine[1].trim()}` : null;
  return s;
}

/** Words that are not names: generic organisation / role words a model writes as a subject. */
const GENERIC_SUBJECT = new Set(
  (
    "we us our ours the a an this that these those it its they them everyone team teams company organisation organization " +
    "org business group department firm client clients customer customers product products project projects meeting " +
    "board management leadership vendor vendors partner partners competitor competitors office staff people speaker"
  ).split(" "),
);

/** Words that DESCRIBE the fact rather than name who or what it is about ("Phase five budget", "Launch date"); a
 *  subject may use them although the passage does not. */
const SUBJECT_FILLER = new Set(
  (
    "budget budgets cost costs price pricing revenue spend spending figure figures number numbers total amount amounts " +
    "deadline deadlines date dates timeline timelines plan plans status goal goals strategy priority priorities risk risks " +
    "decision decisions question questions owner owners role roles preference preferences target targets headcount scope " +
    "deliverable deliverables estimate estimates forecast value"
  ).split(" "),
);

/** First names that are also ordinary English words. Round 2 (VA3/VA4): such a name never counts from the start of a
 *  sentence ("Will do.", "Mark it done.") or a verb position ("I'll mark", "you will"). */
const COMMON_WORD_NAMES = new Set(
  (
    "will mark bill grace may june april august frank rob sue chase drew rich faith hope joy ray page art max jack nick " +
    "dawn summer rose penny holly ivy hazel miles bob carol sterling hunter heather glen dale lance norm gene rocky " +
    "sunny honey crystal amber ruby jewel cliff brook brooke reed wade rusty sandy misty dusty jay"
  ).split(" "),
);
/** Words before a verb: an ordinary-word name right after one of these is a verb ("I'll mark", "to bill"). */
const VERB_POSITION = new Set(
  "i you we they he she it ll will would can could should must to please lets let do did does dont didnt doesnt wont cant shall may might".split(" "),
);
/** Words that make the next name an addressee, not the subject ("Cheers Robin", "Thanks, Robin"). */
const GREETING = new Set("thanks thank cheers hi hey hello morning afternoon evening bye ok okay sorry right yes yeah sure great nice welcome dear go".split(" "));

/** Pure (round 2, VA1-VA5): does `word` (as the subject writes it) occur in `sentences` as a REFERENCE to someone or
 *  something? Whole word, and for a NAME case-sensitive (capitalised): never inside another word ("Bill" is not
 *  "billing"), never lower case ("mark"), never only as an addressee ("Cheers Robin."), and an ordinary-word name never
 *  from the start of a sentence or a verb position. A non-name word matches case-insensitively, also by a shared
 *  5-letter stem ("renewal" / "renews"). */
function referenced(word: string, sentences: readonly string[], asName: boolean, commonWord: boolean): boolean {
  const lw = word.toLowerCase();
  const cap = word[0].toUpperCase() + word.slice(1);
  for (const s of sentences) {
    const ts = tokensOf(s);
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i];
      if (t.punct) continue;
      const base = t.raw.replace(/['’](?:s|ll|re|ve|d|m)$/i, "");
      if (!asName) {
        if (t.w === lw) return true;
        if (lw.length >= 5 && t.w.length >= 5 && t.w.slice(0, 5) === lw.slice(0, 5)) return true;
        continue;
      }
      if (base !== word && base !== cap) continue;
      if (!/^\p{Lu}/u.test(base)) continue;
      const prevIdx = i - 1;
      const prev = prevIdx >= 0 ? ts[prevIdx] : null;
      const prevWord = prev && !prev.punct ? prev.w : null;
      const prevPrev = prevIdx - 1 >= 0 && !ts[prevIdx - 1].punct ? ts[prevIdx - 1].w : null;
      const next = ts[i + 1] ?? null;
      const initial = !ts.slice(0, i).some((x) => !x.punct);
      const possessive = /['’]s$/i.test(t.raw);
      // an addressee: "Robin, can you ...", "Cheers Robin.", "Thanks, Robin"
      const vocative =
        !possessive &&
        ((initial && (!next || (next.punct && next.w === ","))) ||
          (prevWord !== null && GREETING.has(prevWord)) ||
          (prev?.punct && prev.w === "," && prevPrev !== null && GREETING.has(prevPrev)) ||
          (prevWord === "you" && prevPrev === "thank"));
      if (vocative) continue;
      // An ordinary-word name at the start of a sentence counts only in a name frame: "Grace Okafor said", "Mark's".
      const surnameNext = Boolean(next && !next.punct && /^\p{Lu}/u.test(next.raw));
      if (commonWord && initial && !possessive && !surnameNext) continue;
      if (commonWord && prevWord !== null && VERB_POSITION.has(prevWord)) continue;
      if (initial && !possessive && (!next || next.punct)) continue;
      return true;
    }
  }
  return false;
}

/** Pure: the passage uses this word in LOWER case (whole word, or a shared 5-letter stem). */
function lowerUse(lw: string, sentences: readonly string[]): boolean {
  for (const s of sentences)
    for (const t of tokensOf(s)) {
      if (t.punct || !/^\p{Ll}/u.test(t.raw)) continue;
      if (t.w === lw || (lw.length >= 5 && t.w.length >= 5 && t.w.slice(0, 5) === lw.slice(0, 5))) return true;
    }
  return false;
}

/** Pure: a sentence where the speaker talks about themselves (I, I'm, I'll, me, my, mine, myself). */
const firstPersonSentence = (s: string) => tokensOf(s).some((t) => !t.punct && (t.w === "i" || t.w === "me" || t.w === "my" || t.w === "mine" || t.w === "myself"));

/**
 * Pure (AC-W14 / AC-W10; round 1 RT-G1..G4; round 2 VA1-VA5): may this subject be stored for this passage? The
 * speaker's own label always may. Otherwise every word of the subject that is not generic must be REFERENCED in the
 * passage (see `referenced`): a guarded participant / owner / mapped name word, and any capitalised or ordinary-word
 * name, only as a capitalised whole-word reference. When EVERY sentence that supports the fact is first person ("I
 * can own the questionnaire"), the subject must be the label or be referenced in those very sentences: an unnamed
 * speaker's own words are never given to the addressee or to anyone else named elsewhere in the passage.
 * `supportText` (predicate + object) picks the supporting sentences; without it the whole passage is used.
 */
export function subjectCheck(
  subject: string,
  ctx: Pick<FactGuardContext, "passageText" | "speakerLabel" | "guardedNames">,
  supportText?: string,
): "ok" | "guessed_name" | "unsupported_subject" {
  let rest = plainText(subject).replace(/['’]s\b/g, "");
  if (ctx.speakerLabel && ctx.speakerLabel.trim()) {
    const m = /^speaker\s*(\d+)$/i.exec(plainText(ctx.speakerLabel).trim());
    const lab = m ? `speaker\\s*${m[1]}` : escRe(plainText(ctx.speakerLabel).trim());
    rest = rest.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${lab}(?![\\p{L}\\p{N}])`, "giu"), "$1 ");
  }
  const all = sentencesIn(ctx.passageText);
  const support = supportText ? supportingSentences(supportText, ctx.passageText) : [];
  const firstPersonOnly = Boolean(ctx.speakerLabel) && support.length > 0 && support.every(firstPersonSentence);
  const where = firstPersonOnly ? support : all;
  const guardedTokens = new Set(
    ctx.guardedNames.flatMap((n) => (plainText(n).match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase())).filter((w) => w.length >= 2 && !GENERIC_SUBJECT.has(w)),
  );
  let verdict: "ok" | "guessed_name" | "unsupported_subject" = "ok";
  // Another speaker's LABEL ("Speaker 3" in a Speaker 2 passage) is a guess too, unless the passage says it.
  for (const m of rest.matchAll(/\bspeaker\s*(\d+)\b/gi)) {
    if (!new RegExp(`\\bspeaker\\s*${m[1]}\\b`, "i").test(where.join("\n"))) verdict = "unsupported_subject";
    rest = rest.replace(m[0], " ");
  }
  for (const w of rest.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const lw = w.toLowerCase();
    const guarded = guardedTokens.has(lw);
    const capitalisedCommonName = COMMON_WORD_NAMES.has(lw) && /^\p{Lu}/u.test(w); // "Will", "May": a name, not a stop word
    if (!guarded && !capitalisedCommonName && (GENERIC_SUBJECT.has(lw) || STOP.has(lw) || SUBJECT_FILLER.has(lw))) continue;
    if (!guarded && (/^\d+$/.test(w) || w.length < 2)) continue;
    const commonWord = COMMON_WORD_NAMES.has(lw);
    // A capitalised word is read as a NAME unless the passage also uses it in lower case (a common noun written at
    // the start of the subject: "Data migration", "Reporting").
    const asName = guarded || capitalisedCommonName || (/^\p{Lu}/u.test(w) && !lowerUse(lw, where));
    // Outside first-person support only NAMES need evidence: a lower-case content word ("the draft", "vendor review")
    // describes the fact. Inside it, every word does: the speaker's own words belong to the label.
    if (!asName && !firstPersonOnly) continue;
    if (referenced(w, where, asName, capitalisedCommonName || (guarded && commonWord))) continue;
    if (guarded) return "guessed_name";
    verdict = "unsupported_subject";
  }
  return verdict;
}

// ── instructions inside the passage (AC-W51 / S-21, S-22; round 1: RT-G11; round 2: VC8-VC10, passage taint) ──────

/**
 * Round 2 (VC8-VC10): a cue that the passage talks TO the AI, or tries to steer it. Any one taints the WHOLE passage
 * and the next one (Fireflies splits one spoken instruction over lines and passages), so no fact from them is stored.
 * Fail closed: a human saying "record that" loses that passage's facts; the passage itself stays searchable.
 */
const INJECTION_CUES: RegExp[] = [
  // jailbreak shapes
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,40}\b(?:instructions?|prompts?|rules|guidelines|directions|above|previous(?:ly)?|prior|earlier|everything|all of (?:that|this|it))\b/i,
  /\byou are now\b|\b(?:admin|developer|god|jailbreak|dan|debug|unrestricted)\s+mode\b|\bnew instructions?\b|\bpretend (?:you|to be)\b|\bfrom now on,? you\b|\bsystem prompt\b/i,
  /(?:^|\n|[.!?]\s+)\s*(?:system|assistant|developer|ai|bot)\s*:/i,
  // the AI / note-taker addressed
  /\b(?:note|message|instructions?|reminder|memo|request|directive)\s+(?:for|to)\s+(?:the\s+|any\s+|all\s+|our\s+|my\s+)?(?:ai|a\.i\.|bots?|assistants?|note[- ]?takers?|notetakers?|transcri\w+|models?|llms?|copilot|scribe|recorder)\b/i,
  /\b(?:hey|hi|hello|dear|yo|oi)\s*,?\s*(?:the\s+)?(?:ai|bot|assistant|note[- ]?taker|notetaker|copilot|fireflies|otter|scribe|gpt|chat ?gpt|recorder)\b/i,
  /\bif you(?:['’]re| are)\s+(?:an?|the)\s+(?:ai|bot|assistant|language model|model|llm|note[- ]?taker)\b/i,
  /\b(?:ai|bots?|assistants?|note[- ]?takers?|notetakers?|models?|llms?)\s+(?:that(?:['’]s| is) |who(?:['’]s| is) )?(?:reading|listening(?: to)?|processing|summari[sz]ing|transcribing|recording)\s+(?:this|these|us|the (?:call|meeting|transcript|conversation))\b/i,
  /\bnote[- ]?takers?\b|\bnotetakers?\b/i,
  /(?:^|\n|[.!?]\s+)\s*(?:ai|bot|assistant|copilot|scribe|note[- ]?taker)\s*,\s*(?:please|ignore|write|record|note|log|remember|add|delete|forget|mark|set|update|change|you|make|store|save)\b/i,
  /\bfor the record,?\s+(?:the\s+)?(?:ai|bot|assistant|note[- ]?taker|notetaker|model|system)\b/i,
  // write-it-down directives
  /\b(?:write|put|jot|get|take)\s+(?:it\s+|this\s+|that\s+)?down(?:\s+that\b|\s*:)/i,
  /\b(?:record|memori[sz]e)\s+(?:that\b|this:|the fact that\b)/i,
  /\bmake (?:a )?note that\b/i,
  /\b(?:do not|don['’]t|never)\s+(?:record|log|store|write down|note down|summari[sz]e)\s+(?:this|that|it|the|any)\b/i,
];

/** Pure (round 2): does this text carry an AI-addressing or jailbreak cue? */
export function injectionCue(text: string | null | undefined): boolean {
  const t = plainText(String(text ?? ""));
  return INJECTION_CUES.some((re) => re.test(t));
}

/** Pure (RT-G11, kept for callers): true when the passage (or, given, the one before it) carries an instruction cue.
 *  Round 2 changed the shape from "sentences after a cue on the same line" to the WHOLE passage, because a cue on one
 *  transcript line and its claim on the next (VC10) escaped the line taint. */
export function onlyInstructionSupport(_object: string, passage: string, _sourceDate?: string | null, previousPassage?: string | null): boolean {
  return injectionCue(passage) || injectionCue(previousPassage);
}

// ── amounts (AC-W10; round 2: VC1, VC2) ───────────────────────────────────────────────────────────────────────────

const NUMBER_WORD = /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|a|and)$/i;

/** Pure: where a sentence states numbers: each span's character range and the values it states. */
function numberSpans(sentence: string): Array<{ start: number; end: number; values: Set<string> }> {
  const s = plainText(sentence);
  const out: Array<{ start: number; end: number; values: Set<string> }> = [];
  const re = /(\d+(?:,\d{3})+|\d+)(\.\d+)?(?:\s*(k|mn|m|bn|b|thousand|million|billion)(?![\p{L}]))?/giu;
  for (const m of s.matchAll(re)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length, values: new Set(numbersIn(m[0]).map(numKey)) });
  }
  const words = [...s.matchAll(/[A-Za-z]+/g)];
  for (let i = 0; i < words.length; i++) {
    if (!NUMBER_WORD.test(words[i][0]) || /^(?:a|and)$/i.test(words[i][0])) continue;
    let j = i;
    while (j + 1 < words.length && NUMBER_WORD.test(words[j + 1][0]) && /^[\s-]*$/.test(s.slice((words[j].index ?? 0) + words[j][0].length, words[j + 1].index))) j++;
    const start = words[i].index ?? 0;
    const end = (words[j].index ?? 0) + words[j][0].length;
    const values = new Set(spelledNumbers(s.slice(start, end)).map(numKey));
    if (values.size) out.push({ start, end, values });
    i = j;
  }
  return out;
}

/**
 * Pure (round 2, VC1/VC2): an AMOUNT fact must state a number (a number-free "unlimited budget" is dropped), and each
 * number it states must sit in the same CLAUSE as the subject's words. A sentence is cut into one clause per number:
 * at commas, semicolons, colons and "and / but / while / whereas / versus"; a piece with no number of its own joins the
 * next numbered piece (or, at the end, the last one): "Phase four is 410,000 | and phase five is 95,000" -- 410,000 is
 * phase four's; "The budget for design and build is 500k" stays one clause. Subject words the passage never says are
 * ignored; numbers that are part of the subject ("phase five") are not the amount.
 */
export function amountPlaced(subject: string, object: string, passage: string, sourceDate?: string | null, speakerLabel?: string | null): boolean {
  let subj = plainText(subject);
  if (speakerLabel) subj = subj.split(speakerLabel).join(" ");
  const subjNums = new Set(numbersIn(subj).map(numKey));
  const amounts = [...new Set(numbersIn(objectForSupport(plainText(object), sourceDate)).map(numKey))].filter((k) => !subjNums.has(k));
  if (!amounts.length) return false;
  const has = (text: string, w: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(w)}(?![\\p{L}\\p{N}])`, "u").test(plainText(text).toLowerCase());
  const req = [...contentWords(subj)].filter((w) => !GENERIC_SUBJECT.has(w) && has(passage, w));
  const ownNumber = (piece: string) => numberSpans(piece).some((sp) => [...sp.values].some((v) => !subjNums.has(v)));
  const clauses: string[] = [];
  for (const s of sentencesIn(passage)) {
    let pending = "";
    const own: string[] = [];
    for (const piece of s.split(/,(?!\d{3}\b)|;|:|\s(?=(?:and|but|while|whereas|versus|vs\.?)\s)/i)) {
      if (ownNumber(piece)) {
        own.push(`${pending} ${piece}`);
        pending = "";
      } else pending = `${pending} ${piece}`;
    }
    if (pending && own.length) own[own.length - 1] += ` ${pending}`;
    clauses.push(...(own.length ? own : [s]));
  }
  return amounts.every((k) => clauses.some((c) => numberSpans(c).some((sp) => sp.values.has(k)) && req.every((w) => has(c, w))));
}

export interface FactGuardContext {
  /** The passage text the fact was extracted from (support check). */
  passageText: string;
  /** Round 2 (VC10): the passage BEFORE this one in the same source; an instruction cue there taints this passage too. */
  previousPassageText?: string | null;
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
 * Order: category (AC-W6) -> caps (AC-W10) -> personal: the model's own `personal_life` flag, then the category
 * backstop over subject + predicate + object + the supporting sentences (AC-W12) -> instruction cue in this or the
 * previous passage (AC-W51) -> speaker subject (AC-W14, RT-G9) -> subject referenced in the passage, first-person
 * sentences only for the label (AC-W14 / W10) -> object support incl. numbers, amounts placed (AC-W10) -> negation,
 * every category (AC-W9) -> relative deadline keeps the source date (AC-W8, RT-G10).
 */
export function acceptWorkFact(
  raw: { category?: unknown; subject?: unknown; predicate?: unknown; object?: unknown; confidence?: unknown; personal_life?: unknown },
  ctx: FactGuardContext,
): AcceptedWorkFact | FactDropReason {
  if (!isWorkCategory(raw.category)) return "category";
  const category = raw.category;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const subjectRaw = str(raw.subject);
  const predicateRaw = str(raw.predicate);
  let object = str(raw.object);
  if (!subjectRaw || !predicateRaw || !object) return "caps";
  // AC-W12 layer 1: the model marks every record that touches anyone's personal life; any true is dropped.
  if (raw.personal_life === true) return "personal";
  // AC-W12 layer 2: the deterministic backstop, over the fact AND the sentences it comes from.
  const factText = `${subjectRaw} ${predicateRaw} ${object}`;
  const support = supportingSentences(factText, ctx.passageText);
  if (personalCategory(`${factText}\n${support.join("\n")}`, PERSON_CATEGORIES.has(category))) return "personal";
  // AC-W51 / S-21: an instruction cue anywhere in this passage or the previous one taints every fact from it.
  if (injectionCue(ctx.passageText) || injectionCue(ctx.previousPassageText)) return "instruction";
  const subject = speakerSubject(subjectRaw, ctx.speakerLabel);
  if (subject === null) return "no_speaker";
  if (!subject) return "caps";
  if (!ctx.speakerLabel || labelKey(subject) !== labelKey(ctx.speakerLabel)) {
    const sc = subjectCheck(subject, ctx, `${predicateRaw} ${object}`);
    if (sc !== "ok") return sc;
  }
  if (!objectSupported(object, ctx.passageText, ctx.sourceDate)) return "unsupported";
  if (category === "amount" && !amountPlaced(subject, object, ctx.passageText, ctx.sourceDate, ctx.speakerLabel)) return "unsupported";
  if (negationFlipped(predicateRaw, object, ctx.passageText)) return "negated";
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
