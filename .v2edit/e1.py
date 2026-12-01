p='src/features/huddle/lib/trinnex/memory.server.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''import { extractTriplesDetailed as realExtractTriples, type ExtractResult } from "../rag/triples.server";''',
'''// Memory v2 (AC-W4): Trinnex facts use the WORK extractor. The personal extractTriples / extractTriplesDetailed are
// never called from this lane, and personal callers never call the work one.
import { extractWorkFactsDetailed as realExtractTriples, type WorkFactContext } from "../rag/triples.server";
import { acceptWorkFact, sourceDay, type FactDropReason } from "./work-facts";''')
rep('''  extractTriples: (text: string) => Promise<ExtractResult>;''',
'''  /** Memory v2: the WORK extractor (AC-W4). `ctx` carries the passage's ORIGINAL speaker label and the source date
   *  (AC-W13, AC-W8). Each returned fact must carry a `category` from WORK_FACT_CATEGORIES or it is dropped (AC-W6). */
  extractTriples: (text: string, ctx?: WorkFactContext) => Promise<TrinnexExtractResult>;''')
rep('''export interface LiveSources {
  live: Set<string>;''','''/** What the facts dependency returns: the work extractor's shape (category per fact; a fact without one is dropped). */
export interface TrinnexExtractResult {
  triples: Array<{ subject: string; predicate: string; object: string; confidence: number; category?: string }>;
  failureKind: string | null;
}
export interface LiveSources {
  live: Set<string>;''')
rep('''  const written: Array<{ id: string; text: string }> = [];''',
'''  const written: Array<{ id: string; text: string; speakerLabel: string | null }> = [];''')
rep('''    if (input.sourceKind === "meeting") {
      // AC-M4 / RT-I4: the Fireflies title (S-C8 fallback) and the speaker's ORIGINAL label (re-mapping).
      metadata.fireflies_title = clean(input.firefliesTitle) ?? input.title;
      metadata.speaker_label = p.speakerLabel ?? p.speaker;
    }''','''    if (input.sourceKind === "meeting") {
      // AC-M4 / RT-I4: the Fireflies title (S-C8 fallback) and the speaker's ORIGINAL label (re-mapping).
      metadata.fireflies_title = clean(input.firefliesTitle) ?? input.title;
      metadata.speaker_label = p.speakerLabel ?? p.speaker;
    } else if (p.speakerLabel) {
      // Memory v2 (AC-W57): an uploaded VTT/SRT passage keeps its ORIGINAL label too, so read-time display follows
      // trinnex.library_items.speaker_map.
      metadata.speaker_label = p.speakerLabel;
    }''')
rep('''      written.push({ id, text: p.text });''','''      written.push({ id, text: p.text, speakerLabel: kind === "transcript" ? (p.speakerLabel ?? p.speaker) : null });''')
rep('''  let facts = 0;
  let factsFailure: string | null = null;
  for (const w of written) {
    const ex = await deps.extractTriples(w.text);''','''  let facts = 0;
  let factsFailure: string | null = null;
  // Memory v2: names a fact subject must never be GUESSED (AC-W14): participants, mapped speaker names, the owner.
  const guardedNames = [
    ...(input.participants ?? []),
    ...passages.filter((p) => p.speaker && p.speakerLabel && p.speaker !== p.speakerLabel).map((p) => p.speaker as string),
    ownerFirstName(owner),
  ].filter((n) => n.trim().length > 0);
  const day = sourceDay(input.date);
  const drops: Partial<Record<FactDropReason, number>> = {};
  for (const w of written) {
    const ex = await deps.extractTriples(w.text, {
      sourceKind: input.sourceKind,
      passageKind: kind,
      speakerLabel: w.speakerLabel,
      sourceDate: day,
    });''')
rep('''    const triples = ex.triples.filter(validFact);
    if (triples.length === 0) continue;''','''    // AC-W6 / W10 / W12 / W14 / W8: model output is DATA. Every fact passes the pure guard or is dropped (counted).
    const triples: Array<{ subject: string; predicate: string; object: string; confidence: number }> = [];
    for (const t of ex.triples) {
      if (!validFact(t)) {
        drops.caps = (drops.caps ?? 0) + 1;
        continue;
      }
      const a = acceptWorkFact(t, { passageText: w.text, speakerLabel: w.speakerLabel, sourceDate: day, guardedNames });
      if (typeof a === "string") drops[a] = (drops[a] ?? 0) + 1;
      else triples.push(a);
    }
    if (triples.length === 0) continue;''')
rep('''        confidence: typeof t.confidence === "number" ? t.confidence : 0.8,''','''        confidence: t.confidence,''')
rep('''  console.info(`[trinnex] ingest source_kind=${input.sourceKind} passages=${chunkIds.size} facts=${facts}`);''',
'''  const dropped = Object.entries(drops).map(([k, v]) => `${k}:${v}`).join(",") || "0";
  console.info(`[trinnex] ingest source_kind=${input.sourceKind} passages=${chunkIds.size} facts=${facts} facts_dropped=${dropped}`);''')
rep('''// ── ingest / delete (§10) ────''','''/** "first.last@x" -> "First" (the same rule as meetings.server ownerDisplayName), for the guarded-names list. */
function ownerFirstName(owner: string): string {
  const first = owner.split("@")[0].split(/[._-]/)[0] ?? "";
  return first ? first[0].toUpperCase() + first.slice(1) : "";
}

// ── ingest / delete (§10) ────''')
open(p,'w').write(s)
