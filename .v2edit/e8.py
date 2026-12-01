p='src/features/huddle/lib/trinnex/memory.server.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)

rep('''import { acceptWorkFact, contentWords,''','''import { buildDigest, digestInstructions, digestUserPrompt, stampIndex } from "./digest";
import { acceptWorkFact, contentWords,''')

rep('''  shouldStop?: () => boolean | Promise<boolean>;
}

export interface TrinnexIngestResult {''','''  shouldStop?: () => boolean | Promise<boolean>;
  /** Memory v2 (section D, Q1): build ONE digest passage for this source. Meetings only; ignored for an upload. */
  digest?: boolean;
}

export interface TrinnexIngestResult {''')

rep('''  /** True when `shouldStop` fired: nothing of this source is left in the Trinnex store. */
  cancelled?: boolean;
}''','''  /** True when `shouldStop` fired: nothing of this source is left in the Trinnex store. */
  cancelled?: boolean;
  /** Memory v2 (AC-W22): the KIND of a digest failure (model, bad output, or its embedding), or null. Passages and
   *  facts are stored either way; only the digest passage is missing. */
  digestFailure?: string | null;
  /** Memory v2: 1 when a digest passage was written, else 0. */
  digests?: number;
}''')

rep('''  reportFailure: (kind: string, ownerEmail: string) => Promise<void>;''','''  reportFailure: (kind: string, ownerEmail: string) => Promise<void>;
  /** Memory v2 (AC-W18): ONE model call that writes the meeting minutes (MINUTES_INSTRUCTIONS + digest addendum).
   *  Returns the Markdown, or the failure KIND (status + provider code, "timeout"); never message text. */
  generateDigest: (instructions: string, input: string) => Promise<{ text: string } | { failureKind: string }>;''')

rep('''const REAL: Deps = {
  getPool: getTrinnexPool,
  configured: trinnexPgConfigured,
  embed: realEmbed,
  extractTriples: realExtractTriples,
  reportFailure: realReportFailure,''','''/** The digest call: the same Luna tier and Responses transport as the minutes (fireflies.server callLuna), with a
 *  background-sized budget because it runs in the queued worker, never in a save request. */
export const DIGEST_TIMEOUT_MS = 120_000;
async function realGenerateDigest(instructions: string, input: string): Promise<{ text: string } | { failureKind: string }> {
  if (!process.env.OPENAI_API_KEY) return { failureKind: "no_api_key" };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), DIGEST_TIMEOUT_MS);
  try {
    const { callOpenAIResponses } = await import("../openai-responses.server");
    const { aiFailureKind } = await import("../fallbacks");
    try {
      const r = await callOpenAIResponses({
        model: "gpt-5.6-luna",
        reasoningEffort: "low",
        instructions,
        transcript: [{ role: "user", content: input }],
        maxToolHops: 0,
        signal: ctl.signal,
      });
      if (ctl.signal.aborted) return { failureKind: "timeout" };
      return { text: String(r.text ?? "") };
    } catch (e) {
      return { failureKind: ctl.signal.aborted ? "timeout" : aiFailureKind(e) };
    }
  } finally {
    clearTimeout(timer);
  }
}

const REAL: Deps = {
  getPool: getTrinnexPool,
  configured: trinnexPgConfigured,
  embed: realEmbed,
  extractTriples: realExtractTriples,
  reportFailure: realReportFailure,
  generateDigest: realGenerateDigest,''')

rep('''  // VA9: a stop that arrived during the LAST extraction still removes everything, so the caller never marks a
  // removed item searchable.
  if (await stopped()) return cancel();
  if (factsFailure) {
    console.warn(`[trinnex] facts failed source_kind=${input.sourceKind} kind=${factsFailure}`);
    await deps.reportFailure(factsFailure, owner);
  }''','''  // VA9: a stop that arrived during the LAST extraction still removes everything, so the caller never marks a
  // removed item searchable.
  if (await stopped()) return cancel();
  if (factsFailure) {
    console.warn(`[trinnex] facts failed source_kind=${input.sourceKind} kind=${factsFailure}`);
    await deps.reportFailure(factsFailure, owner);
  }

  // Memory v2 section D: ONE digest passage per MEETING (Q1: never an upload), from the WHOLE transcript (AC-W21).
  // Never fact evidence (it is not in `written`, AC-W23). A failure stores no digest and records the KIND (AC-W22).
  let digestFailure: string | null = null;
  let digests = 0;
  if (input.digest && input.sourceKind === "meeting" && kind === "transcript" && chunkIds.size > 0) {
    const d = await writeDigest(input, owner, source, stopped);
    if (d === "cancelled") return cancel();
    if (typeof d === "string") digestFailure = d;
    else digests = 1;
    if (digestFailure) {
      console.warn(`[trinnex] digest failed source_kind=${input.sourceKind} kind=${digestFailure}`);
      await deps.reportFailure(digestFailure, owner);
    }
  }''')

rep('''  console.info(`[trinnex] ingest source_kind=${input.sourceKind} passages=${chunkIds.size} facts=${facts} facts_dropped=${dropped}`);
  return { chunks: chunkIds.size, facts, factsFailure };
}''','''  console.info(
    `[trinnex] ingest source_kind=${input.sourceKind} passages=${chunkIds.size} facts=${facts} facts_dropped=${dropped} digests=${digests}`,
  );
  return { chunks: chunkIds.size, facts, factsFailure, digestFailure, digests };
}

/** Metadata shared by every passage of a source (title, date, series, participants, owner). */
function sourceMetadata(input: TrinnexIngestInput, owner: string): Record<string, unknown> {
  const md: Record<string, unknown> = {
    sourceId: input.sourceId,
    owner_email: owner,
    sourceKind: input.sourceKind,
    title: input.title,
    date: input.date,
    series: clean(input.series),
    category: clean(input.category),
    participants: input.participants ?? [],
  };
  if (input.sourceKind === "meeting") md.fireflies_title = clean(input.firefliesTitle) ?? input.title;
  return md;
}

/**
 * Memory v2 (AC-W18..W22): one model call (the minutes prompt + digest addendum) over the whole transcript, then the
 * digest passage (Summary / Decisions / Open questions, every kept bullet cited to a transcript line's time) is
 * embedded and written under the SAME source key, so delete, the sweeper and the live filter cover it (AC-W33).
 * Returns "ok", "cancelled", or the failure KIND.
 */
async function writeDigest(
  input: TrinnexIngestInput,
  owner: string,
  source: string,
  stopped: () => Promise<boolean>,
): Promise<"ok" | "cancelled" | string> {
  const gen = await deps.generateDigest(digestInstructions(), digestUserPrompt(input.title, sourceDay(input.date), input.segments));
  if ("failureKind" in gen) return gen.failureKind || "error";
  const built = buildDigest(gen.text, stampIndex(input.segments));
  if (!built) return "bad_output";
  let vec: number[];
  try {
    vec = await deps.embed(built.text);
  } catch (e) {
    return embedFailureKind(e);
  }
  if (await stopped()) return "cancelled";
  await store().writeChunk({
    scope: "global",
    agentId: trinnexOwnerTag(owner),
    text: built.text,
    source,
    metadata: { ...sourceMetadata(input, owner), kind: "digest", speaker: null, speaker_label: null, at: null, page: null },
    embedding: vec,
  });
  console.info(`[trinnex] digest source_kind=${input.sourceKind} decisions=${built.decisions} open_questions=${built.openQuestions} bullets_dropped=${built.dropped}`);
  return "ok";
}''')
open(p,'w').write(s)

p='src/features/huddle/lib/trinnex/library-core.ts'
s=open(p).read()
rep('''  if (!stored || !stored.startsWith("facts:")) return null;
  const kind = stored.slice("facts:".length);''','''  if (!stored || !stored.startsWith("facts:")) return null;
  // Memory v2: a stored value may carry a digest kind too ("facts:<kind>|digest:<kind>").
  const kind = stored.slice("facts:".length).split("|")[0];''')
open(p,'w').write(s)
