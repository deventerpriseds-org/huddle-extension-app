p='src/features/huddle/lib/trinnex/memory.server.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)

rep('''export interface TrinnexCitation {
  title: string | null;
  date: string | null;
  speaker: string | null;
  at: string | null;
  page: string | null;
  quote: string;
  sourceId: string | null;
  kind: string | null;
  score: number;
}

export type TrinnexSearchResult =
  | { status: "ok"; results: TrinnexCitation[] }''','''export interface TrinnexCitation {
  title: string | null;
  date: string | null;
  /** The speaker as shown NOW: the ORIGINAL label resolved through the source's CURRENT speaker map (Q3 relabel,
   *  AC-W16); null for a document, a digest or an action-item record. */
  speaker: string | null;
  at: string | null;
  page: string | null;
  quote: string;
  sourceId: string | null;
  kind: string | null;
  score: number;
  /** Memory v2: the ORIGINAL label kept for traceability (AC-W16) when it differs from `speaker`. */
  speakerLabel?: string | null;
  /** Memory v2 (AC-W48): how to cite a record that is not anyone's words: "Digest of <title>", "Action items of <title>". */
  citeAs?: string | null;
}

/** Memory v2 (AC-W45): a stored work fact with the citation of the passage it came from. */
export interface TrinnexFactResult {
  category: string | null;
  /** The subject as shown NOW (a speaker label resolves through the CURRENT map: "Pat Example (Speaker 2)"). */
  subject: string;
  predicate: string;
  object: string;
  citation: TrinnexCitation;
}

export type TrinnexSearchResult =
  | { status: "ok"; results: TrinnexCitation[]; facts?: TrinnexFactResult[] }''')

rep('''const QUOTE_CAP = 600;
''','''const QUOTE_CAP = 600;
/** Memory v2: at most this many fact results per search (AC-W45). */
const FACT_K = 5;

/** Record kinds that are NOT anyone's words (digest, action items): never a speaker filter hit, never fact evidence. */
export const NON_SPEECH_KINDS = ["digest", "action_item"] as const;

/** Pure: the citation of one stored passage row, its speaker shown through the CURRENT map when one is known. */
export function citationFor(
  row: { text: string; metadata: Record<string, unknown> | null; score?: number | null },
  speakerMap: Readonly<Record<string, string>> | undefined,
  focus?: string,
): TrinnexCitation {
  const m = row.metadata ?? {};
  const s = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : null);
  const kind = s("kind");
  const nonSpeech = (NON_SPEECH_KINDS as readonly string[]).includes(kind ?? "");
  const label = s("speaker_label");
  // Q3 relabel: with a current map, the label resolves through it (clearing a mapping shows the label again); with
  // no map (lookup returned none), the name stored at ingest stands.
  const shown = nonSpeech ? null : label && speakerMap ? displaySpeaker(label, speakerMap) : s("speaker");
  const title = s("title");
  return {
    title,
    date: s("date"),
    speaker: shown,
    at: s("at"),
    page: s("page"),
    quote: quoteOf(row.text, focus),
    sourceId: s("sourceId"),
    kind,
    score: row.score ?? 0,
    ...(label && shown && label !== shown ? { speakerLabel: label } : {}),
    ...(kind === "digest" ? { citeAs: `Digest of ${title ?? "meeting"}` } : kind === "action_item" ? { citeAs: `Action items of ${title ?? "meeting"}` } : {}),
  };
}

/** Pure: a VERBATIM window of the stored text (AC-M13), centred on `focus` when it occurs past the first window. */
export function quoteOf(text: string, focus?: string): string {
  if (text.length <= QUOTE_CAP || !focus) return text.slice(0, QUOTE_CAP);
  const i = text.toLowerCase().indexOf(focus.toLowerCase().slice(0, 60));
  if (i < QUOTE_CAP - 100) return text.slice(0, QUOTE_CAP);
  const start = Math.max(0, i - 100);
  return text.slice(start, start + QUOTE_CAP);
}

/** Pure: the OR-query for fact full-text search: the question's content words (stop words dropped), at most 12. */
export function factQueryText(query: string): string | null {
  const words = [...contentWords(query)].filter((w) => /^[\\p{L}\\p{N}]+$/u.test(w)).slice(0, 12);
  return words.length ? words.join(" OR ") : null;
}

interface FactRow {
  subject: string;
  predicate: string;
  object: string;
  source: string;
  text: string;
  metadata: Record<string, unknown> | null;
}

/**
 * Memory v2 (AC-W45..W47): this owner's facts matching the question, each joined to the passage it was extracted from
 * (its citation). Owner scope twice (AC-C7): the fact's agent_id must be the passage's source + this owner's tag, and
 * the passage's owner_email must be this owner. Never a digest or action-item passage. Optional source / speaker
 * filters mirror the passage search.
 */
async function searchTrinnexFacts(
  pool: PoolLike,
  owner: string,
  query: string,
  sources: string[] | undefined,
  speaker: string | undefined,
): Promise<FactRow[]> {
  const q = factQueryText(query);
  if (!q) return [];
  const params: unknown[] = [owner, q, trinnexOwnerTag(owner), [...NON_SPEECH_KINDS]];
  let where = "";
  if (sources) {
    params.push(sources);
    where += ` AND c.source = ANY($${params.length}::text[])`;
  }
  if (speaker) {
    params.push(speaker);
    where += ` AND lower(c.metadata->>'speaker') = lower($${params.length})`;
  }
  params.push(FACT_K);
  const { rows } = await pool.query(
    `SELECT t.subject, t.predicate, t.object, c.source, c.text, c.metadata
       FROM rag_triples t JOIN rag_chunks c ON c.id = t.source_chunk_id
      WHERE t.agent_id = c.source || '|' || $3
        AND c.source LIKE 'trinnex:%'
        AND lower(c.metadata->>'owner_email') = $1
        AND COALESCE(c.metadata->>'kind', '') <> ALL($4::text[])
        AND to_tsvector('english', t.subject || ' ' || t.predicate || ' ' || t.object) @@ websearch_to_tsquery('english', $2)${where}
      ORDER BY ts_rank(to_tsvector('english', t.subject || ' ' || t.predicate || ' ' || t.object), websearch_to_tsquery('english', $2)) DESC,
               t.confidence DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows as FactRow[];
}
''')

rep('''    const queryVec = await deps.embed(query);
    const rows: ChunkRow[] = await store().searchChunks({''','''    const queryVec = await deps.embed(query);
    const sourcesFilter = sel.kind === "sources" ? sel.sources : undefined;
    const speakerFilter = sel.kind === "sources" && sel.speaker ? sel.speaker : undefined;
    // Memory v2 (AC-W45): facts too. Additive -- the passage results below are unchanged.
    const factRows = await searchTrinnexFacts(pool, owner, query, sourcesFilter, speakerFilter);
    const rows: ChunkRow[] = await store().searchChunks({''')

rep('''    const candidates = rows.filter((r) => (r.score ?? 0) >= TRINNEX_MIN_SCORE && (r.source ?? "").startsWith("trinnex:"));
    if (!live && candidates.length) live = (await deps.liveSources(owner, [...new Set(candidates.map((r) => r.source ?? ""))])).live;
    const hits = candidates.filter((r) => live!.has(r.source ?? ""));
    console.info(`[trinnex] search candidates=${rows.length} cited=${hits.length} not_live=${candidates.length - hits.length} filtered=${sel.kind === "sources"}`);
    if (hits.length === 0) return { status: "miss", message: TRINNEX_MISS_TEXT, hint: TRINNEX_LIBRARY_HINT };
    return {
      status: "ok",
      results: hits.map((r) => {
        const m = r.metadata ?? {};
        const s = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : null);
        return {
          title: s("title"),
          date: s("date"),
          speaker: s("speaker"),
          at: s("at"),
          page: s("page"),
          // Verbatim prefix of the stored passage, so the quote is always a substring of it (AC-M13).
          quote: r.text.slice(0, QUOTE_CAP),
          sourceId: s("sourceId"),
          kind: s("kind"),
          score: r.score ?? 0,
        };
      }),
    };''','''    const candidates = rows.filter((r) => (r.score ?? 0) >= TRINNEX_MIN_SCORE && (r.source ?? "").startsWith("trinnex:"));
    // ONE live lookup per search (loop-2): over the catalog when loaded, else over every candidate's AND fact's source.
    let maps = liveInfo?.speakerMaps;
    if (!live && (candidates.length || factRows.length)) {
      const ls = await deps.liveSources(owner, [...new Set([...candidates.map((r) => r.source ?? ""), ...factRows.map((f) => f.source)])]);
      live = ls.live;
      maps = ls.speakerMaps;
    }
    const hits = candidates.filter((r) => live!.has(r.source ?? ""));
    // AC-W46: a fact whose source was deleted or is not live never answers.
    const factHits = factRows.filter((f) => live?.has(f.source));
    console.info(
      `[trinnex] search candidates=${rows.length} cited=${hits.length} not_live=${candidates.length - hits.length} facts=${factHits.length} facts_not_live=${factRows.length - factHits.length} filtered=${sel.kind === "sources"}`,
    );
    if (hits.length === 0 && factHits.length === 0) return { status: "miss", message: TRINNEX_MISS_TEXT, hint: TRINNEX_LIBRARY_HINT };
    const out: TrinnexSearchResult = {
      status: "ok",
      // Verbatim prefix of the stored passage, so the quote is always a substring of it (AC-M13).
      results: hits.map((r) => citationFor({ text: r.text, metadata: r.metadata ?? null, score: r.score }, maps?.get(r.source ?? ""))),
    };
    if (factHits.length) {
      out.facts = factHits.map((f) => {
        const map = maps?.get(f.source);
        const { category, predicate } = decodePredicate(f.predicate);
        return {
          category,
          subject: map ? displayFactSubject(f.subject, map) : f.subject,
          predicate,
          object: f.object,
          citation: citationFor({ text: f.text, metadata: f.metadata, score: null }, map, f.object),
        };
      });
    }
    return out;''')

rep('''    let live: Set<string> | null = null;
    let catalog: CatalogEntry[] = [];
    if (needsCatalog) {
      catalog = await loadCatalog(pool, owner);
      live = (await deps.liveSources(owner, catalog.map((e) => e.source))).live;''','''    let live: Set<string> | null = null;
    let liveInfo: LiveSources | null = null;
    let catalog: CatalogEntry[] = [];
    if (needsCatalog) {
      catalog = await loadCatalog(pool, owner);
      liveInfo = await deps.liveSources(owner, catalog.map((e) => e.source));
      live = liveInfo.live;''')

rep('''import { acceptWorkFact, sourceDay, type FactDropReason } from "./work-facts";''',
'''import { acceptWorkFact, contentWords, decodePredicate, displayFactSubject, displaySpeaker, sourceDay, type FactDropReason } from "./work-facts";''')
open(p,'w').write(s)
