// WHAT:          The Trinnex memory lane contract (AC doc §10): ingestTrinnexSource, deleteTrinnexSource,
//                trinnexConfigured -- plus searchTrinnex / dispatchTrinnexTool for the search_trinnex tool.
//                Everything runs against the SEPARATE Trinnex database through the SAME store code as personal
//                memory (createRagStore over getTrinnexPool, AC-M3). Nothing here touches the shared pool.
// WHY:           Owner decision "A" (2026-11-20): work material in its own database, searchable only by
//                iris-chase and eli-vaughn, with cited answers. Tier 1: stores model output (facts).
// SUPERSEDES:    the MEETINGS/LIBRARY lanes' local stubs with the same three signatures.
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/trinnex-memory.test.ts; docs/qc-evidence/BUILD-trinnex-memory.md.
//
// LOGGING (AC-C4): ids, counts, step names and error CODES only. Never passage text, titles or names.

import { createRagStore, RagStoreUnavailableError, type PoolLike } from "../rag/azure-pg.server";
import { getTrinnexPool, trinnexPgConfigured } from "../db/shared-pool.server";
import { embed as realEmbed } from "../rag/embed.server";
// Memory v2 (AC-W4): Trinnex facts use the WORK extractor. The personal extractTriples / extractTriplesDetailed are
// never called from this lane, and personal callers never call the work one.
import { extractWorkFactsDetailed as realExtractTriples, type WorkFactContext } from "../rag/triples.server";
import { buildDigest, digestInstructions, digestLabels, digestSpeakerNames, digestUserPrompt, stampIndex } from "./digest";
import { actionRecordText, citedPassageAt, type ActionRecord } from "./action-items";
import { createHash } from "node:crypto";
import { acceptWorkFact, contentWords, decodePredicate, displayFactSubject, displaySpeaker, sourceDay, type FactDropReason } from "./work-facts";
import { chunkText } from "../rag/chunk";
import type { ChunkRow, RagStore } from "../rag/types";
import { AGENT_BY_ID, type AgentId } from "../../data/agents";
import {
  TRINNEX_LIBRARY_HINT,
  TRINNEX_MIN_SCORE,
  TRINNEX_MISS_TEXT,
  agentHasTrinnexAccess,
  recencyFromQuestion,
  selectSources,
  type CatalogEntry,
  type SourceFilters,
} from "./search";

// ── contract types (§10) ─────────────────────────────────────────────────────────────────────────────

export type TrinnexSourceKind = "meeting" | "upload";

export interface TrinnexSegment {
  text: string;
  speaker?: string | null;
  /** AC-M4: the ORIGINAL Fireflies label ("Speaker 1", "Dana Smith") when `speaker` is the mapped person. */
  speakerLabel?: string | null;
  at?: string | null;
  page?: string | null;
}

export interface TrinnexIngestInput {
  sourceId: string;
  sourceKind: TrinnexSourceKind;
  title: string;
  date: string | null;
  series?: string | null;
  category?: string | null;
  /** AC-M4: a meeting's title as Fireflies sent it (`title` is the owner-edited one). Stored as
   *  metadata.fireflies_title so the S-C8 title fallback can match it. */
  firefliesTitle?: string | null;
  participants: string[];
  segments: TrinnexSegment[];
  /** AC-C7: the owner's email, resolved the same way as the library and meetings rows (resolveTaskEmail). Every
   *  passage is stamped with it (metadata.owner_email, lower-cased) and every search filters on it. */
  ownerEmail: string;
  /** VA9 (verifier loop 1): a cancellation check (the Library item was Removed while this ingest ran). It is
   *  called before EVERY write (each passage and each fact batch). When it returns true the ingest writes nothing
   *  more, deletes whatever it already wrote for this source, and returns `cancelled: true`. */
  shouldStop?: () => boolean | Promise<boolean>;
  /** Memory v2 (section D, Q1): build ONE digest passage for this source. Meetings only; ignored for an upload. */
  digest?: boolean;
  /** Memory v2 (section E): the meeting's action items COPIED from the proposals queue (action-items.ts
   *  actionRecordsFor). Meetings only. Written as passages of the same source; never fact evidence. */
  actionItems?: ActionRecord[];
  /** Fix round 1 (RT-N1): when the proposals-queue read hit its row limit, the proposal ids this meeting's read DID
   *  see (any state). The copy then deletes only stale records whose item it saw; null/absent = a complete read. */
  actionKnownIds?: string[] | null;
  /** Memory v2 (AC-W38): RESUME an interrupted ingest of the SAME generation instead of replacing the source: passages
   *  already stored are not embedded again, passages whose facts are done are not extracted again, an existing digest
   *  is kept. A new save is a new generation and never resumes (the worker deletes first). */
  resume?: boolean;
  /** Memory v2 (AC-W38): keep a per-passage "facts done" marker so a LATER resumed run can skip finished passages. The
   *  queue worker sets it on every run of a meeting; a resumed run implies it. */
  checkpoints?: boolean;
  /** Memory v2 (AC-W38): called after every durable step (a passage, a fact batch, the digest), so the queue worker can
   *  count a run that made progress as progress, not as a failed attempt. */
  onProgress?: () => void | Promise<void>;
}

export interface TrinnexIngestResult {
  chunks: number;
  facts: number;
  /** AC-C5: the KIND of the first fact-extraction failure ("429 insufficient_quota", "500", "timeout"), or null.
   *  Passages are stored either way; only the facts are missing. Never message text. */
  factsFailure: string | null;
  /** True when `shouldStop` fired: nothing of this source is left in the Trinnex store. */
  cancelled?: boolean;
  /** Memory v2 (AC-W22): the KIND of a digest failure (model, bad output, or its embedding), or null. Passages and
   *  facts are stored either way; only the digest passage is missing. */
  digestFailure?: string | null;
  /** Memory v2: 1 when a digest passage was written (or kept, on resume), else 0. */
  digests?: number;
  /** Memory v2 (section E): action-item records added / removed by this run, and the KIND of an embedding failure. */
  actions?: { added: number; removed: number; failure: string | null };
}

/** AC-C5 (verifier loop 1): the KIND of an embedding failure -- "no_api_key", "<status> <provider code>",
 *  "<status>", or "embed_error". Read from embed.server's own message shape ("OpenAI embeddings 429: {..."code":
 *  "insufficient_quota"..}"); never returns message text. */
export function embedFailureKind(e: unknown): string {
  const msg = String((e as Error)?.message ?? e ?? "");
  if (/OPENAI_API_KEY not configured/.test(msg)) return "no_api_key";
  const st = /embeddings\s+(\d{3})\b/.exec(msg)?.[1];
  const code = /"code"\s*:\s*"([a-z0-9_]{1,64})"/i.exec(msg)?.[1] ?? /"type"\s*:\s*"([a-z0-9_]{1,64})"/i.exec(msg)?.[1];
  if (st) return code ? `${st} ${code}` : st;
  return "embed_error";
}

/** Thrown by ingest when an embedding call fails. The message is "OpenAI embeddings <kind>" (kind only), so the
 *  Library's ingestFailReason and the ai-quota classifier read the same kind. */
export class TrinnexEmbedError extends Error {
  readonly kind: string;
  constructor(kind: string) {
    super(`OpenAI embeddings ${kind}`);
    this.name = "TrinnexEmbedError";
    this.kind = kind;
  }
}

// AC-C5 wording + quota test live in the pure library-core so the Library and Meetings UIs share them.
import { isQuotaKind, FACTS_QUOTA_TEXT, factsFailReason } from "./library-core";
export { isQuotaKind, FACTS_QUOTA_TEXT, factsFailReason };

const ownerKey = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

// ── dependencies (injectable for tests; no test ever reaches a live DB or model) ─────────────────────

interface Deps {
  getPool: () => PoolLike;
  configured: () => boolean;
  embed: (text: string) => Promise<number[]>;
  /** Memory v2: the WORK extractor (AC-W4). `ctx` carries the passage's ORIGINAL speaker label and the source date
   *  (AC-W13, AC-W8). Each returned fact must carry a `category` from WORK_FACT_CATEGORIES or it is dropped (AC-W6). */
  extractTriples: (text: string, ctx: WorkFactContext) => Promise<TrinnexExtractResult>;
  /** AC-C5: surface a fact-extraction failure through the EXISTING background-AI quota alert (ai-quota: bell row +
   *  Iris notice for a quota kind; kind logged for every other). Never throws. */
  reportFailure: (kind: string, ownerEmail: string) => Promise<void>;
  /** Memory v2 (AC-W18): ONE model call that writes the meeting minutes (MINUTES_INSTRUCTIONS + digest addendum).
   *  Returns the Markdown, or the failure KIND (status + provider code, "timeout"); never message text. */
  generateDigest: (instructions: string, input: string) => Promise<{ text: string } | { failureKind: string }>;
  /** Loop-2 backstop: which of these source keys are LIVE for the owner (main DB, library.server
   *  liveTrinnexSources). Search and the orphan sweeper both read it; one batched lookup per call. */
  liveSources: (ownerEmail: string, keys: string[]) => Promise<LiveSources>;
}
/** What the facts dependency returns: the work extractor's shape (category per fact; a fact without one is dropped). */
export interface TrinnexExtractResult {
  /** `personal_life` (round 2, AC-W12): the model's own mark that a record touches anyone's personal life; true drops it. */
  triples: Array<{ subject: string; predicate: string; object: string; confidence: number; category?: string; personal_life?: boolean }>;
  failureKind: string | null;
}
export interface LiveSources {
  live: Set<string>;
  removingSince: Map<string, number>;
  meetingsChecked: boolean;
  /** Memory v2 (Q3 relabel): each live source's CURRENT speaker map, when the lookup returned one. */
  speakerMaps?: Map<string, Record<string, string>>;
}
/** The error the existing quota alert classifies: "OpenAI <kind>" (status + provider code). Never content. */
export const trinnexAlertError = (kind: string): Error => new Error(`OpenAI ${kind}`);
async function realReportFailure(kind: string, ownerEmail: string): Promise<void> {
  try {
    const q = await import("../ai-quota/ai-quota.server");
    // The message carries the KIND only (status + provider code), never content.
    await q.runAsAiJob("Trinnex memory", ownerEmail, async () => q.noteAiFailure(trinnexAlertError(kind)));
  } catch {
    /* the item's own status still tells the owner */
  }
}
/** The digest call: the same Luna tier and Responses transport as the minutes (fireflies.server callLuna), with a
 *  background-sized budget because it runs in the queued worker, never in a save request. */
export const DIGEST_TIMEOUT_MS = 120_000;
/** Fix round 1 (RT-Q2): queued runs of one generation START the digest at most this many times. The call cannot
 *  resume, so a digest that outlasts every run's time budget is given up (kind "interrupted") instead of failing the
 *  whole meeting after MEETING_INGEST_MAX_ATTEMPTS runs. */
export const DIGEST_MAX_ATTEMPTS = 2;
export async function realGenerateDigest(instructions: string, input: string): Promise<{ text: string } | { failureKind: string }> {
  if (!process.env.OPENAI_API_KEY) return { failureKind: "no_api_key" };
  // AbortSignal.timeout: this module owns no timer of its own (SWEEP6 pins that for the sweep).
  const signal = AbortSignal.timeout(DIGEST_TIMEOUT_MS);
  const { callOpenAIResponses } = await import("../openai-responses.server");
  const { aiFailureKind } = await import("../fallbacks");
  try {
    const r = await callOpenAIResponses({
      model: "gpt-5.6-luna",
      reasoningEffort: "low",
      instructions,
      transcript: [{ role: "user", content: input }],
      maxToolHops: 0,
      signal,
    });
    if (signal.aborted) return { failureKind: "timeout" };
    return { text: String(r.text ?? "") };
  } catch (e) {
    return { failureKind: signal.aborted ? "timeout" : aiFailureKind(e) };
  }
}

const REAL: Deps = {
  getPool: getTrinnexPool,
  configured: trinnexPgConfigured,
  embed: realEmbed,
  extractTriples: realExtractTriples,
  reportFailure: realReportFailure,
  generateDigest: realGenerateDigest,
  liveSources: async (ownerEmail, keys) => (await import("./library.server")).liveTrinnexSources(ownerEmail, keys),
};
/** TEST-ONLY default when a test swaps deps without a liveSources: every key is live, so no test can reach the
 *  REAL main-DB lookup. Production (REAL) fails closed: a lookup error makes search_trinnex "unavailable". */
const allLiveForTests: Deps["liveSources"] = async (_o, keys) => ({ live: new Set(keys), removingSince: new Map(), meetingsChecked: true });
let deps: Deps = REAL;
let _store: RagStore | null = null;

/** TEST ONLY: swap the pool / embed / extract. Pass null to restore the real ones. */
export function __setTrinnexDepsForTest(d: Partial<Deps> | null): void {
  deps = d ? { ...REAL, liveSources: allLiveForTests, ...d } : REAL;
  _store = null;
}

function store(): RagStore {
  if (_store) return _store;
  _store = createRagStore({
    getPool: () => deps.getPool(),
    label: "Trinnex Postgres",
    bootstrap: async () => {
      throw new RagStoreUnavailableError("Trinnex bootstrap runs from bootstrap-trinnex-db.yml, never from the app");
    },
    ping: async () => {
      try {
        const r = await deps.getPool().query("SELECT version() AS v");
        return { ok: true as const, version: String((r.rows[0] as { v?: unknown })?.v ?? ""), extensions: [] };
      } catch (e) {
        return { ok: false as const, error: (e as { code?: string })?.code ?? "query_failed" };
      }
    },
  });
  return _store;
}

export class TrinnexNotConfiguredError extends Error {
  constructor() {
    super("Trinnex memory is not set up yet");
    this.name = "TrinnexNotConfiguredError";
  }
}

/** False while the Trinnex DB connection is absent. Callers then skip ingestion. Never throws. */
export function trinnexConfigured(): boolean {
  try {
    return deps.configured();
  } catch {
    return false;
  }
}

export function trinnexSourceKey(kind: TrinnexSourceKind, sourceId: string): string {
  return `trinnex:${kind}:${sourceId}`;
}

/**
 * RT-I3: the OWNER is part of every Trinnex row's identity, so two owners holding the same source id (a shared
 * Fireflies meeting id) can never merge into, or delete, each other's rows.
 * - passages: `agent_id` = this tag. agent_id is in the rag_chunks dedup key (CHUNK_DEDUP_KEY), so identical
 *   text from two owners is two rows; scope stays 'global', whose search ignores agent_id.
 * - facts: `agent_id` = source + owner tag (the rag_triples dedup key includes agent_id).
 * Every delete is additionally predicated on metadata.owner_email.
 */
export function trinnexOwnerTag(ownerEmail: string): string {
  return `trinnex-owner:${ownerKey(ownerEmail)}`;
}
export function trinnexFactKey(source: string, ownerEmail: string): string {
  return `${source}|${trinnexOwnerTag(ownerEmail)}`;
}

// ── chunking ─────────────────────────────────────────────────────────────────────────────────────────

/** Passage target. Well under the embed cap (embed.server.ts truncates input at 8000 chars, AC-L9). */
export const TRINNEX_PASSAGE_CHARS = 1800;
export const EMBED_INPUT_CAP = 8000;

export interface TrinnexPassage {
  text: string;
  speaker: string | null;
  /** The original Fireflies label of this turn (AC-M4). Null for documents and when none was given. */
  speakerLabel?: string | null;
  at: string | null;
  page: string | null;
}

const clean = (s: string | null | undefined) => {
  const t = (s ?? "").trim();
  return t ? t : null;
};

/**
 * Transcript (any segment has a speaker): consecutive lines by the SAME speaker form one turn and stay
 * together; a passage never mixes two speakers, and carries that speaker and the turn's first `at`. A turn
 * longer than a passage is split (each part keeps speaker + the `at` of the line it starts at).
 * Document: segments are grouped by page and split per page; each passage carries its page.
 */
export function chunkTrinnexSegments(segments: TrinnexSegment[]): { kind: "transcript" | "document"; passages: TrinnexPassage[] } {
  const segs = segments.filter((s) => (s.text ?? "").trim().length > 0);
  const isTranscript = segs.some((s) => clean(s.speaker) !== null);
  const passages: TrinnexPassage[] = [];
  if (isTranscript) {
    // A turn is one (speaker, original label) run: two labels mapped to one person stay separate passages,
    // so each passage's speaker_label is exact and a later re-map can move it.
    let cur: { speaker: string | null; label: string | null; lines: TrinnexSegment[] } | null = null;
    const turns: Array<{ speaker: string | null; label: string | null; lines: TrinnexSegment[] }> = [];
    for (const s of segs) {
      const sp = clean(s.speaker);
      const lb = clean(s.speakerLabel) ?? sp;
      if (cur && cur.speaker === sp && cur.label === lb) cur.lines.push(s);
      else {
        cur = { speaker: sp, label: lb, lines: [s] };
        turns.push(cur);
      }
    }
    for (const turn of turns) {
      let buf = "";
      let bufAt: string | null = null;
      const flush = () => {
        if (buf) passages.push({ text: buf, speaker: turn.speaker, speakerLabel: turn.label, at: bufAt, page: null });
        buf = "";
        bufAt = null;
      };
      for (const line of turn.lines) {
        const text = line.text.trim();
        if (text.length > TRINNEX_PASSAGE_CHARS) {
          flush();
          for (const part of chunkText(text, { maxChars: TRINNEX_PASSAGE_CHARS, overlap: 0 })) {
            passages.push({ text: part, speaker: turn.speaker, speakerLabel: turn.label, at: clean(line.at), page: null });
          }
          continue;
        }
        if (buf && buf.length + 1 + text.length > TRINNEX_PASSAGE_CHARS) flush();
        if (!buf) bufAt = clean(line.at);
        buf = buf ? `${buf}\n${text}` : text;
      }
      flush();
    }
    return { kind: "transcript", passages };
  }
  const byPage: Array<{ page: string | null; texts: string[] }> = [];
  for (const s of segs) {
    const pg = clean(s.page);
    const last = byPage[byPage.length - 1];
    if (last && last.page === pg) last.texts.push(s.text.trim());
    else byPage.push({ page: pg, texts: [s.text.trim()] });
  }
  for (const g of byPage) {
    for (const part of chunkText(g.texts.join("\n\n"), { maxChars: TRINNEX_PASSAGE_CHARS, overlap: 0 })) {
      passages.push({ text: part, speaker: null, at: null, page: g.page });
    }
  }
  return { kind: "document", passages };
}

// ── facts (AC-M8) ────────────────────────────────────────────────────────────────────────────────────

/** Caps for a stored Trinnex fact. Model output is DATA: anything empty or oversized is dropped. */
export const FACT_CAPS = { subject: 200, predicate: 200, object: 1000 } as const;

export function validFact(t: { subject?: unknown; predicate?: unknown; object?: unknown }): boolean {
  const ok = (v: unknown, cap: number) => typeof v === "string" && v.trim().length > 0 && v.length <= cap;
  return ok(t.subject, FACT_CAPS.subject) && ok(t.predicate, FACT_CAPS.predicate) && ok(t.object, FACT_CAPS.object);
}

/** "first.last@x" -> "First" (the same rule as meetings.server ownerDisplayName), for the guarded-names list. */
function ownerFirstName(owner: string): string {
  const first = owner.split("@")[0].split(/[._-]/)[0] ?? "";
  return first ? first[0].toUpperCase() + first.slice(1) : "";
}

// ── ingest / delete (§10) ────────────────────────────────────────────────────────────────────────────

/**
 * Idempotent per sourceId: deletes that source's passages AND facts first, so a re-ingest replaces, never
 * duplicates. Supersede is never used (decision Q3: two sources that disagree are both kept and cited).
 * Facts are stored with scope='agent' and agent_id = the passage source, so each source's facts are their
 * own rows in the shared dedup key (a fact asserted by two sources is two rows, and deleting one source
 * cannot take the other's fact with it).
 */
export async function ingestTrinnexSource(input: TrinnexIngestInput): Promise<TrinnexIngestResult> {
  if (!trinnexConfigured()) throw new TrinnexNotConfiguredError();
  if (!input.sourceId?.trim()) throw new Error("sourceId is required");
  const owner = ownerKey(input.ownerEmail);
  if (!owner) throw new Error("ownerEmail is required"); // AC-C7: never an unowned passage
  const source = trinnexSourceKey(input.sourceKind, input.sourceId);
  // Memory v2 (AC-W38): a RESUMED run keeps what the interrupted run of the same generation already stored.
  const prior = input.resume ? await priorRows(source, owner) : null;
  if (!prior) await deleteTrinnexSource(input.sourceId, owner);
  const progress = async () => {
    if (input.onProgress) await input.onProgress();
  };

  const { kind, passages } = chunkTrinnexSegments(input.segments);
  const chunkIds = new Set<string>();
  // Fix round 2 (VC10): each passage keeps the text of the passage before it, so an instruction cue there taints it.
  const written: Array<{ id: string; text: string; speakerLabel: string | null; factsDone?: boolean; prevText: string | null }> = [];
  // VA9: checked before EVERY write. On stop, delete what this run wrote and write nothing more.
  const stopped = async (): Promise<boolean> => (input.shouldStop ? Boolean(await input.shouldStop()) : false);
  const cancel = async (): Promise<TrinnexIngestResult> => {
    await deleteTrinnexSource(input.sourceId, owner);
    console.info(`[trinnex] ingest cancelled source_kind=${input.sourceKind} passages_removed=${chunkIds.size}`);
    return { chunks: 0, facts: 0, factsFailure: null, cancelled: true };
  };
  for (let pi = 0; pi < passages.length; pi++) {
    const p = passages[pi];
    const prevText = pi > 0 ? passages[pi - 1].text : null;
    const already = prior?.passages.get(md5(p.text));
    if (already) {
      if (!chunkIds.has(already.id)) {
        chunkIds.add(already.id);
        written.push({ id: already.id, text: p.text, speakerLabel: kind === "transcript" ? (p.speakerLabel ?? p.speaker) : null, factsDone: already.factsDone, prevText });
      }
      continue;
    }
    let vec: number[];
    try {
      vec = await deps.embed(p.text);
    } catch (e) {
      // AC-C5 (verifier loop 1): an EMBEDDING failure goes through the same alert path as fact extraction
      // (runAsAiJob + noteAiFailure), kind only. The caller (Library / Meetings) fails the item and removes the
      // passages written so far.
      const k = embedFailureKind(e);
      console.warn(`[trinnex] embed failed source_kind=${input.sourceKind} kind=${k}`);
      await deps.reportFailure(k, owner);
      throw new TrinnexEmbedError(k);
    }
    if (await stopped()) return cancel();
    const metadata: Record<string, unknown> = {
      sourceId: input.sourceId,
      owner_email: owner,
      kind,
      sourceKind: input.sourceKind,
      title: input.title,
      date: input.date,
      series: clean(input.series),
      category: clean(input.category),
      participants: input.participants ?? [],
      speaker: p.speaker,
      at: p.at,
      page: p.page,
    };
    if (input.sourceKind === "meeting") {
      // AC-M4 / RT-I4: the Fireflies title (S-C8 fallback) and the speaker's ORIGINAL label (re-mapping).
      metadata.fireflies_title = clean(input.firefliesTitle) ?? input.title;
      metadata.speaker_label = p.speakerLabel ?? p.speaker;
    } else if (p.speakerLabel) {
      // Memory v2 (AC-W57): an uploaded VTT/SRT passage keeps its ORIGINAL label too, so read-time display follows
      // trinnex.library_items.speaker_map.
      metadata.speaker_label = p.speakerLabel;
    }
    const { id } = await store().writeChunk({
      scope: "global",
      agentId: trinnexOwnerTag(owner),
      text: p.text,
      source,
      metadata,
      embedding: vec,
    });
    if (!chunkIds.has(id)) {
      chunkIds.add(id);
      written.push({ id, text: p.text, speakerLabel: kind === "transcript" ? (p.speakerLabel ?? p.speaker) : null, prevText });
    }
    await progress();
  }

  let facts = 0;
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
    if (w.factsDone) continue; // AC-W38: a resumed run never extracts a passage twice
    const ex = await deps.extractTriples(w.text, {
      sourceKind: input.sourceKind,
      passageKind: kind,
      speakerLabel: w.speakerLabel,
      sourceDate: day,
    });
    if (ex.failureKind) {
      // AC-C5: record the KIND, never treat it as "no facts". A quota failure fails every later call the same
      // way, so stop extracting; the passages above stay stored and searchable.
      factsFailure ??= ex.failureKind;
      if (isQuotaKind(ex.failureKind)) break;
      continue;
    }
    // AC-W6 / W10 / W12 / W14 / W8: model output is DATA. Every fact passes the pure guard or is dropped (counted).
    const triples: Array<{ subject: string; predicate: string; object: string; confidence: number }> = [];
    const markDone = async () => {
      if (!input.resume && !input.checkpoints) return; // only the queued (resumable) path keeps a per-passage marker
      if (await stopped()) return;
      await deps.getPool().query(
        `UPDATE rag_chunks SET metadata = metadata || '{"facts_done": true}'::jsonb WHERE id = $1 AND lower(metadata->>'owner_email') = $2`,
        [w.id, owner],
      );
      await progress();
    };
    for (const t of ex.triples) {
      if (!validFact(t)) {
        drops.caps = (drops.caps ?? 0) + 1;
        continue;
      }
      const a = acceptWorkFact(t, { passageText: w.text, previousPassageText: w.prevText, speakerLabel: w.speakerLabel, sourceDate: day, guardedNames });
      if (typeof a === "string") drops[a] = (drops[a] ?? 0) + 1;
      else triples.push(a);
    }
    if (triples.length === 0) {
      await markDone();
      continue;
    }
    if (await stopped()) return cancel();
    const res = await store().writeTriples(
      triples.map((t) => ({
        scope: "agent" as const,
        agentId: trinnexFactKey(source, owner),
        subject: t.subject.trim(),
        predicate: t.predicate.trim(),
        object: t.object.trim(),
        confidence: t.confidence,
        sourceChunkId: w.id,
        supersede: false,
      })),
    );
    facts += res.ids.length;
    await markDone();
  }
  // VA9: a stop that arrived during the LAST extraction still removes everything, so the caller never marks a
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
    const resumable = Boolean(input.resume || input.checkpoints);
    if (prior?.hasDigest) digests = 1; // AC-W38: kept from the interrupted run of this generation
    else if (resumable && (prior?.digestAttempts ?? 0) >= DIGEST_MAX_ATTEMPTS) {
      // Fix round 1 (RT-Q2): the digest is ONE call over the whole transcript and cannot resume. Runs of this generation
      // already started it DIGEST_MAX_ATTEMPTS times and never finished (each was cut off), so stop trying: the meeting
      // ends ingested with every passage and fact, and the notice says the digest was not created.
      digestFailure = "interrupted";
      console.warn(`[trinnex] digest skipped source_kind=${input.sourceKind} kind=interrupted attempts=${prior?.digestAttempts ?? 0}`);
    } else {
      if (resumable) {
        // RT-Q2: a durable marker BEFORE the call (so a cut-off attempt is counted), and it is progress: a run that only
        // re-reaches the digest is not "a run without progress", so a long meeting never ends Failed for this step.
        if (await stopped()) return cancel();
        await deps.getPool().query(
          `UPDATE rag_chunks SET metadata = jsonb_set(metadata, '{digest_attempts}', to_jsonb($3::int)) WHERE id = $1 AND lower(metadata->>'owner_email') = $2`,
          [written[0].id, owner, (prior?.digestAttempts ?? 0) + 1],
        );
        await progress();
      }
      const d = await writeDigest(input, owner, source, stopped);
      if (d === "cancelled") return cancel();
      if (d === "ok") {
        digests = 1;
        await progress();
      } else digestFailure = d;
      if (digestFailure) {
        console.warn(`[trinnex] digest failed source_kind=${input.sourceKind} kind=${digestFailure}`);
        await deps.reportFailure(digestFailure, owner);
      }
    }
  }

  // Memory v2 section E: the meeting's action items, COPIED from the proposals queue (meetings only, AC-W56).
  let actions: TrinnexIngestResult["actions"];
  if (input.actionItems && input.sourceKind === "meeting" && chunkIds.size > 0) {
    const a = await syncTrinnexActionItems({ ...input, ownerEmail: owner }, input.actionItems, stopped, { knownProposalIds: input.actionKnownIds ?? null });
    if (a === "cancelled") return cancel();
    actions = a;
  }
  const dropped = Object.entries(drops).map(([k, v]) => `${k}:${v}`).join(",") || "0";
  console.info(
    `[trinnex] ingest source_kind=${input.sourceKind} passages=${chunkIds.size} facts=${facts} facts_dropped=${dropped} digests=${digests} actions=${actions ? `${actions.added}+/${actions.removed}-` : "0"} resumed=${prior ? 1 : 0}`,
  );
  return { chunks: chunkIds.size, facts, factsFailure, digestFailure, digests, ...(actions ? { actions } : {}) };
}

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** AC-W38: what an interrupted run of this source + owner already stored (passages by text hash, facts-done markers,
 *  whether a digest exists). One query. Null when nothing is stored (then the run starts clean). */
async function priorRows(
  source: string,
  owner: string,
): Promise<{ passages: Map<string, { id: string; factsDone: boolean }>; hasDigest: boolean; digestAttempts: number } | null> {
  const { rows } = await deps.getPool().query(
    `SELECT id, md5(text) AS h, metadata->>'kind' AS kind, metadata->>'facts_done' AS fd, metadata->>'digest_attempts' AS da
       FROM rag_chunks WHERE source = $1 AND lower(metadata->>'owner_email') = $2`,
    [source, owner],
  );
  if (!rows.length) return null;
  const passages = new Map<string, { id: string; factsDone: boolean }>();
  let hasDigest = false;
  let digestAttempts = 0;
  for (const r of rows as Array<{ id: string; h: string; kind: string | null; fd: string | null; da?: string | null }>) {
    if (r.kind === "digest") hasDigest = true;
    else if (r.kind !== "action_item") passages.set(r.h, { id: r.id, factsDone: r.fd === "true" });
    const n = Number(r.da ?? 0);
    if (Number.isFinite(n) && n > digestAttempts) digestAttempts = n;
  }
  return { passages, hasDigest, digestAttempts };
}

/**
 * Memory v2 (AC-W24..W29): make this meeting's action-item records in memory EXACTLY `records` (the owner-picked rows of
 * the proposals queue). Records whose text is unchanged are kept (no embedding); changed or new ones are embedded and
 * written; anything else (a dismissed item, an old owner or state) is deleted, facts pointing at it first. Same source
 * key as the meeting (AC-W33). Owner-scoped. Returns counts and the embedding failure KIND, or "cancelled".
 */
export async function syncTrinnexActionItems(
  input: Pick<TrinnexIngestInput, "sourceId" | "ownerEmail" | "title" | "date" | "series" | "participants" | "firefliesTitle" | "category"> &
    Partial<Pick<TrinnexIngestInput, "sourceKind">>,
  records: readonly ActionRecord[],
  stopped: () => Promise<boolean> = async () => false,
  /** Fix round 1 (RT-N1): null = the queue read was complete (memory becomes EXACTLY `records`). A list = the read
   *  hit its row limit: a stale record is deleted only when its proposal id is in this list (the read saw the item,
   *  so its change or dismissal is real); any other record is KEPT, never deleted for falling outside the window. */
  opts: { knownProposalIds?: readonly string[] | null } = {},
): Promise<{ added: number; removed: number; failure: string | null } | "cancelled"> {
  if (!trinnexConfigured()) throw new TrinnexNotConfiguredError();
  const owner = ownerKey(input.ownerEmail);
  if (!owner) throw new Error("ownerEmail is required");
  const source = trinnexSourceKey("meeting", input.sourceId);
  const pool = deps.getPool();
  const { rows } = await pool.query(
    `SELECT id, text, metadata->>'kind' AS kind, metadata->>'at' AS at, metadata->>'proposal_id' AS pid
       FROM rag_chunks WHERE source = $1 AND lower(metadata->>'owner_email') = $2`,
    [source, owner],
  );
  const all = rows as Array<{ id: string; text: string; kind: string | null; at: string | null; pid?: string | null }>;
  const passageAts = all.filter((r) => r.kind === "transcript").map((r) => r.at);
  const want = new Map(records.map((r) => [actionRecordText(r), r] as const));
  const have = all.filter((r) => r.kind === "action_item");
  const known = opts.knownProposalIds ? new Set(opts.knownProposalIds) : null;
  const stale = have.filter((r) => !want.has(r.text) && (!known || (r.pid != null && known.has(r.pid)))).map((r) => r.id);
  const keptUnseen = known ? have.filter((r) => !want.has(r.text) && !(r.pid != null && known.has(r.pid))).length : 0;
  const keep = new Set(have.filter((r) => want.has(r.text)).map((r) => r.text));
  let removed = 0;
  if (stale.length) {
    if (await stopped()) return "cancelled";
    await pool.query(`DELETE FROM rag_triples WHERE source_chunk_id = ANY($1::uuid[])`, [stale]);
    const d = await pool.query(`DELETE FROM rag_chunks WHERE id = ANY($1::uuid[]) AND lower(metadata->>'owner_email') = $2 RETURNING id`, [stale, owner]);
    removed = d.rows.length;
  }
  let added = 0;
  let failure: string | null = null;
  const base = sourceMetadata({ ...input, sourceKind: "meeting", segments: [] } as TrinnexIngestInput, owner);
  for (const [text, r] of want) {
    if (keep.has(text)) continue;
    let vec: number[];
    try {
      vec = await deps.embed(text);
    } catch (e) {
      failure = embedFailureKind(e);
      await deps.reportFailure(failure, owner);
      break;
    }
    if (await stopped()) return "cancelled";
    await store().writeChunk({
      scope: "global",
      agentId: trinnexOwnerTag(owner),
      text,
      source,
      metadata: {
        ...base,
        kind: "action_item",
        speaker: null,
        speaker_label: null,
        at: r.stamp,
        page: null,
        proposal_id: r.proposalId,
        owner_label: r.ownerLabel,
        state: r.state,
        cites_passage_at: citedPassageAt(r.stamp, passageAts),
      },
      embedding: vec,
    });
    added++;
  }
  console.info(
    `[trinnex] actions synced records=${want.size} added=${added} removed=${removed}${keptUnseen ? ` kept_unseen=${keptUnseen}` : ""}${failure ? ` kind=${failure}` : ""}`,
  );
  return { added, removed, failure };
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
    // RT-D3: the labels the digest was written with, so read time maps them through the CURRENT speaker map.
    metadata: { ...sourceMetadata(input, owner), kind: "digest", speaker: null, speaker_label: null, at: null, page: null, speaker_labels: digestLabels(input.segments) },
    embedding: vec,
  });
  console.info(`[trinnex] digest source_kind=${input.sourceKind} decisions=${built.decisions} open_questions=${built.openQuestions} bullets_dropped=${built.dropped}`);
  return "ok";
}

/**
 * Deletes the source's facts FIRST, explicitly, superseded ones included -- rag_triples.source_chunk_id is
 * ON DELETE SET NULL (azure-pg.server.ts BOOTSTRAP_SQL), so deleting passages alone would ORPHAN the facts
 * and leave them searchable (AC-L7). Then the passages. A failure between the two leaves passages only,
 * and a retry finishes the job (AC-L8).
 */
export async function deleteTrinnexSource(sourceId: string, ownerEmail: string): Promise<{ chunks: number; facts: number }> {
  if (!trinnexConfigured()) throw new TrinnexNotConfiguredError();
  // RT-I3: only the CALLER-OWNER's rows. No owner means no delete at all, never an unscoped one.
  const owner = ownerKey(ownerEmail);
  if (!owner) throw new Error("ownerEmail is required");
  const sources = [trinnexSourceKey("meeting", sourceId), trinnexSourceKey("upload", sourceId)];
  const factKeys = sources.map((s) => trinnexFactKey(s, owner));
  const pool = deps.getPool();
  try {
    // Facts: this owner's fact key, or any fact pointing at one of THIS owner's passages (which also catches
    // facts written before the owner was part of the key, agent_id = bare source).
    const f = await pool.query(
      `DELETE FROM rag_triples
        WHERE agent_id = ANY($3::text[])
           OR source_chunk_id IN (SELECT id FROM rag_chunks WHERE source = ANY($1::text[]) AND lower(metadata->>'owner_email') = $2)
        RETURNING id`,
      [sources, owner, factKeys],
    );
    const c = await pool.query(
      `DELETE FROM rag_chunks WHERE source = ANY($1::text[]) AND lower(metadata->>'owner_email') = $2 RETURNING id`,
      [sources, owner],
    );
    return { chunks: c.rows.length, facts: f.rows.length };
  } catch (err) {
    console.error(`[trinnex] delete failed code=${(err as { code?: string })?.code ?? "unknown"}`);
    throw new RagStoreUnavailableError("Trinnex delete failed", err);
  }
}

// ── search (search_trinnex) ──────────────────────────────────────────────────────────────────────────

export interface TrinnexCitation {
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
  /** Fix round 1 (RT-D3): a digest names speakers by their LABEL; this maps each label in it to the name shown NOW
   *  (through the source's CURRENT speaker map). The quote itself stays verbatim. */
  speakerNames?: Record<string, string>;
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
  | { status: "ok"; results: TrinnexCitation[]; facts?: TrinnexFactResult[] }
  | { status: "miss"; message: string; hint: string }
  | { status: "ambiguous"; field: string; options: string[]; message: string }
  | { status: "unavailable"; message: string };

export const TRINNEX_UNAVAILABLE_TEXT =
  "Trinnex memory is unavailable right now. Say so. Do not answer from general knowledge as if it were sourced, and do not use personal memory instead.";
export const TRINNEX_NOT_SET_UP_TEXT = "Trinnex memory is not set up yet. Say so; do not answer from personal memory instead.";

const QUOTE_CAP = 600;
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
    ...(kind === "digest" ? digestLegend(row.text, m.speaker_labels, speakerMap) : {}),
  };
}

/** RT-D3: `{ speakerNames }` for a digest written with labels, when the current map names any of them. */
function digestLegend(text: string, labels: unknown, speakerMap: Readonly<Record<string, string>> | undefined): { speakerNames?: Record<string, string> } {
  const ls = Array.isArray(labels) ? labels.filter((x): x is string => typeof x === "string") : [];
  const names = digestSpeakerNames(text, ls, speakerMap);
  return names ? { speakerNames: names } : {};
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
  const words = [...contentWords(query)].filter((w) => /^[\p{L}\p{N}]+$/u.test(w)).slice(0, 12);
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
  /** Fix round 1 (RT-R1): "<source>|<lower-case ORIGINAL label>" keys of the voices the speaker filter resolved to
   *  through the CURRENT speaker maps, never the ingest-time name. */
  speakerKeys: string[] | undefined,
): Promise<FactRow[]> {
  const q = factQueryText(query);
  if (!q) return [];
  const params: unknown[] = [owner, q, trinnexOwnerTag(owner), [...NON_SPEECH_KINDS]];
  let where = "";
  if (sources) {
    params.push(sources);
    where += ` AND c.source = ANY($${params.length}::text[])`;
  }
  if (speakerKeys) {
    params.push(speakerKeys);
    where += ` AND (c.source || '|' || lower(COALESCE(c.metadata->>'speaker_label', c.metadata->>'speaker'))) = ANY($${params.length}::text[])`;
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

/** One speaker of a source as stored: its ORIGINAL label (speaker_label, else the stored speaker), which metadata
 *  field holds it, and the name stored at ingest. */
interface Voice {
  label: string;
  field: "speaker_label" | "speaker";
  ingest: string;
}

/** Pure (RT-R1): the name a voice is shown as NOW -- the label through the source's CURRENT map when one came back,
 *  else the name stored at ingest (the same rule as citationFor). */
function voiceName(v: Voice, map: Readonly<Record<string, string>> | undefined): string {
  return map ? (displaySpeaker(v.label, map) ?? v.ingest) : v.ingest;
}

async function loadCatalog(pool: PoolLike, owner: string, voices?: Map<string, Voice[]>): Promise<CatalogEntry[]> {
  const { rows } = await pool.query(
    `SELECT source, metadata FROM rag_chunks WHERE source LIKE 'trinnex:%' AND lower(metadata->>'owner_email') = $1`,
    [owner],
  );
  const by = new Map<string, CatalogEntry>();
  for (const r of rows as Array<{ source: string; metadata: Record<string, unknown> | null }>) {
    const m = r.metadata ?? {};
    let e = by.get(r.source);
    if (!e) {
      e = {
        source: r.source,
        title: typeof m.title === "string" ? m.title : null,
        firefliesTitle: typeof m.fireflies_title === "string" ? m.fireflies_title : null,
        date: typeof m.date === "string" ? m.date : null,
        series: typeof m.series === "string" ? m.series : null,
        participants: Array.isArray(m.participants) ? m.participants.filter((x): x is string => typeof x === "string") : [],
        speakers: [],
      };
      by.set(r.source, e);
    }
    if (typeof m.speaker === "string" && !e.speakers.includes(m.speaker)) e.speakers.push(m.speaker);
    if (voices && typeof m.speaker === "string" && m.speaker.trim()) {
      const hasLabel = typeof m.speaker_label === "string" && m.speaker_label.trim().length > 0;
      const v: Voice = { label: hasLabel ? (m.speaker_label as string) : m.speaker, field: hasLabel ? "speaker_label" : "speaker", ingest: m.speaker };
      const list = voices.get(r.source) ?? [];
      if (!list.some((x) => x.field === v.field && x.label.toLowerCase() === v.label.toLowerCase())) list.push(v);
      voices.set(r.source, list);
    }
  }
  return [...by.values()];
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export async function searchTrinnex(
  args: Record<string, unknown>,
  ownerEmail: string | null | undefined,
  now = new Date(),
  /** The owner's zone (resolveTimeZone) for "last week / last quarter" ranges. */
  timeZone = "UTC",
): Promise<TrinnexSearchResult> {
  if (!trinnexConfigured()) return { status: "unavailable", message: TRINNEX_NOT_SET_UP_TEXT };
  // AC-C7: no resolved owner means no search at all -- never an unscoped read.
  const owner = ownerKey(ownerEmail);
  if (!owner) return { status: "unavailable", message: TRINNEX_UNAVAILABLE_TEXT };
  const query = str(args.query) ?? str(args.question) ?? "";
  if (!query) return { status: "miss", message: TRINNEX_MISS_TEXT, hint: TRINNEX_LIBRARY_HINT };
  try {
    const recency = num(args.most_recent)
      ? { mostRecent: num(args.most_recent), skip: num(args.skip_recent) }
      : recencyFromQuestion(str(args.question), now, timeZone) ?? {};
    const filters: SourceFilters = {
      speaker: str(args.speaker),
      series: str(args.series),
      participants: Array.isArray(args.participants)
        ? args.participants.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : undefined,
      title: str(args.title),
      dateFrom: str(args.date_from) ?? recency.dateFrom,
      dateTo: str(args.date_to) ?? recency.dateTo,
      mostRecent: recency.mostRecent,
      skip: recency.skip,
    };
    const needsCatalogKeys = Object.values(filters).some((v) => v !== undefined && !(Array.isArray(v) && v.length === 0));
    filters.timeZone = timeZone;
    const pool = deps.getPool();
    const needsCatalog = needsCatalogKeys;
    // Loop-2 backstop: ONLY live sources answer. A source is live when its Library row exists and is not being
    // removed, or its meeting row exists, for THIS owner (main DB). One batched lookup per search: over the catalog
    // when one is loaded (its keys cover every hit), otherwise over the hits' own sources.
    let live: Set<string> | null = null;
    let liveInfo: LiveSources | null = null;
    let catalog: CatalogEntry[] = [];
    const voices = new Map<string, Voice[]>();
    if (needsCatalog) {
      catalog = await loadCatalog(pool, owner, voices);
      liveInfo = await deps.liveSources(owner, catalog.map((e) => e.source));
      live = liveInfo.live;
      catalog = catalog.filter((e) => live!.has(e.source));
      // Fix round 1 (RT-R1, AC-W16/W47): a speaker is matched by the name shown NOW (the ORIGINAL label through the
      // source's CURRENT map), never the name stored at ingest -- so after a re-map "what did Pat say" no longer finds
      // the relabelled speaker's words, and the new name finds them without a re-ingest.
      const maps = liveInfo.speakerMaps;
      for (const e of catalog) {
        const vs = voices.get(e.source);
        if (vs) e.speakers = [...new Set(vs.map((v) => voiceName(v, maps?.get(e.source))))];
      }
    }
    const sel = needsCatalog ? selectSources(catalog, filters) : ({ kind: "all" } as const);
    if (sel.kind === "ambiguous") {
      return {
        status: "ambiguous",
        field: sel.field,
        options: sel.options,
        message: `More than one ${sel.field} matches. Ask the owner which one they mean.`,
      };
    }
    if (sel.kind === "none") return { status: "miss", message: TRINNEX_MISS_TEXT, hint: TRINNEX_LIBRARY_HINT };

    const queryVec = await deps.embed(query);
    const sourcesFilter = sel.kind === "sources" ? sel.sources : undefined;
    const speakerFilter = sel.kind === "sources" && sel.speaker ? sel.speaker : undefined;
    // RT-R1: the voices (source + ORIGINAL label) whose CURRENT name is the resolved speaker.
    const chosen: Array<{ source: string; voice: Voice }> = [];
    if (speakerFilter && sourcesFilter) {
      const want = speakerFilter.trim().toLowerCase();
      for (const src of sourcesFilter) {
        for (const v of voices.get(src) ?? []) {
          if (voiceName(v, liveInfo?.speakerMaps?.get(src)).trim().toLowerCase() === want) chosen.push({ source: src, voice: v });
        }
      }
    }
    // Memory v2 (AC-W45): facts too. Additive -- the passage results below are unchanged.
    const factRows = await searchTrinnexFacts(
      pool,
      owner,
      query,
      sourcesFilter,
      speakerFilter ? chosen.map((c) => `${c.source}|${c.voice.label.toLowerCase()}`) : undefined,
    );
    const search = (sources: string[] | undefined, match: Record<string, string>) =>
      store().searchChunks({
        query,
        queryVec,
        k: 8,
        scope: "global",
        withMetadata: true,
        sources,
        // owner_email ALWAYS (AC-C7); the speaker's label (or stored speaker) only when the filter resolved one.
        metadataMatch: { owner_email: owner, ...match },
      });
    let rows: ChunkRow[];
    if (!speakerFilter) rows = await search(sel.kind === "sources" ? sel.sources : undefined, {});
    else {
      // One search per distinct (field, label) -- usually one -- each limited to the sources where that label is the
      // speaker NOW; merged by score.
      const groups = new Map<string, { field: Voice["field"]; label: string; sources: string[] }>();
      for (const c of chosen) {
        const k = `${c.voice.field}|${c.voice.label.toLowerCase()}`;
        const g = groups.get(k) ?? { field: c.voice.field, label: c.voice.label, sources: [] };
        if (!g.sources.includes(c.source)) g.sources.push(c.source);
        groups.set(k, g);
      }
      const seen = new Set<string>();
      rows = [];
      for (const g of groups.values()) {
        for (const r of await search(g.sources, { [g.field]: g.label })) {
          const key = r.id ?? `${r.source}|${r.text}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rows.push(r);
        }
      }
      rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      rows = rows.slice(0, 8);
    }
    const candidates = rows.filter((r) => (r.score ?? 0) >= TRINNEX_MIN_SCORE && (r.source ?? "").startsWith("trinnex:"));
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
    return out;
  } catch (err) {
    console.error(`[trinnex] search failed code=${(err as { code?: string })?.code ?? "unknown"}`);
    return { status: "unavailable", message: TRINNEX_UNAVAILABLE_TEXT };
  }
}

// ── orphan sweeper (loop-2 backstop) ──────────────────────────────────────────────────────────────────

/** A source must have been NOT live for longer than this before the sweeper deletes it, so an in-flight ingest or
 *  removal (whose own cleanup is still running) is never raced. */
export const SWEEP_GRACE_MS = 10 * 60_000;
/** How often one server process runs the sweep from the heartbeat. */
export const SWEEP_EVERY_MS = 15 * 60_000;
const SWEEP_MAX_SOURCES = 50;

/**
 * Pure: may the sweeper delete this source now? Only when it is NOT live and has been not-live for more than
 * SWEEP_GRACE_MS: measured from the LATER of its newest Trinnex write and the moment its Library row entered a
 * removal state (a missing row gives no time, so the newest write stands in for it).
 */
export function sweepEligible(live: boolean, newestWriteMs: number, removingSinceMs: number | undefined, nowMs: number): boolean {
  if (live) return false;
  const since = Math.max(newestWriteMs, removingSinceMs ?? 0);
  return nowMs - since > SWEEP_GRACE_MS;
}

export interface SweepResult {
  /** "ok" | "not_configured" | "error:<code>" -- a KIND, never content. */
  kind: string;
  owners: number;
  sources: number;
  chunks: number;
  facts: number;
}
/** The last run's result in this process (kind + counts only). */
export let lastTrinnexSweep: (SweepResult & { at: string }) | null = null;
let lastSweepAt = 0;

/**
 * Delete Trinnex passages and facts (superseded facts included) whose source is not live for its owner and has not
 * been for more than SWEEP_GRACE_MS. Owner-scoped: every lookup and every delete names the owner. Logs counts and
 * the result kind only. Never throws.
 */
export async function sweepTrinnexOrphans(now = new Date()): Promise<SweepResult> {
  const res: SweepResult = { kind: "ok", owners: 0, sources: 0, chunks: 0, facts: 0 };
  const done = (r: SweepResult) => {
    lastTrinnexSweep = { ...r, at: now.toISOString() };
    console.info(`[trinnex] sweep kind=${r.kind} owners=${r.owners} sources=${r.sources} chunks=${r.chunks} facts=${r.facts}`);
    return r;
  };
  if (!trinnexConfigured()) return done({ ...res, kind: "not_configured" });
  try {
    const { rows } = await deps.getPool().query(
      `SELECT owner, source, max(newest) AS newest FROM (
         SELECT lower(metadata->>'owner_email') AS owner, source, max(created_at) AS newest
           FROM rag_chunks WHERE source LIKE 'trinnex:%' GROUP BY 1, 2
         UNION ALL
         SELECT lower(split_part(agent_id, '|trinnex-owner:', 2)) AS owner, split_part(agent_id, '|trinnex-owner:', 1) AS source,
                max(created_at) AS newest
           FROM rag_triples WHERE agent_id LIKE 'trinnex:%|trinnex-owner:%' GROUP BY 1, 2
       ) x WHERE owner IS NOT NULL AND owner <> '' GROUP BY owner, source`,
    );
    const byOwner = new Map<string, Array<{ source: string; newest: number }>>();
    for (const r of rows as Array<{ owner: string; source: string; newest: Date | string | null }>) {
      const t = r.newest ? new Date(r.newest).getTime() : now.getTime();
      const list = byOwner.get(r.owner) ?? [];
      list.push({ source: r.source, newest: Number.isFinite(t) ? t : now.getTime() });
      byOwner.set(r.owner, list);
    }
    for (const [owner, list] of byOwner) {
      if (res.sources >= SWEEP_MAX_SOURCES) break;
      const ls = await deps.liveSources(owner, list.map((x) => x.source));
      const idOf = (src: string) => /^trinnex:(?:upload|meeting):(.+)$/.exec(src)?.[1] ?? null;
      let touched = false;
      for (const { source, newest } of list) {
        if (res.sources >= SWEEP_MAX_SOURCES) break;
        const id = idOf(source);
        if (!id) continue;
        // deleteTrinnexSource removes BOTH kinds for an id, so either kind being live keeps it.
        const anyLive = ls.live.has(trinnexSourceKey("upload", id)) || ls.live.has(trinnexSourceKey("meeting", id));
        if (source.startsWith("trinnex:meeting:") && !ls.meetingsChecked) continue; // absence not proven
        if (!sweepEligible(anyLive, newest, ls.removingSince.get(source), now.getTime())) continue;
        const d = await deleteTrinnexSource(id, owner);
        res.sources++;
        res.chunks += d.chunks;
        res.facts += d.facts;
        touched = true;
      }
      if (touched) res.owners++;
    }
    return done(res);
  } catch (err) {
    return done({ ...res, kind: `error:${(err as { code?: string })?.code ?? "unknown"}` });
  }
}

/** Heartbeat entry (lib/tasks/scheduler.server.ts): at most once per SWEEP_EVERY_MS per process. Never throws. */
export async function sweepTrinnexOrphansIfDue(now = new Date()): Promise<SweepResult | null> {
  if (now.getTime() - lastSweepAt < SWEEP_EVERY_MS) return null;
  lastSweepAt = now.getTime();
  return sweepTrinnexOrphans(now);
}

/**
 * The search_trinnex executor. Re-checks the data gate itself, so a tool call that reached here for any
 * agent without `trinnexAccess` is refused before the Trinnex pool is ever touched (AC-M7).
 */
export async function dispatchTrinnexTool(
  agentId: string,
  args: Record<string, unknown>,
  ownerEmail: string | null | undefined,
  timeZone = "UTC",
): Promise<string> {
  if (!agentHasTrinnexAccess(AGENT_BY_ID[agentId as AgentId])) {
    return JSON.stringify({ error: "search_trinnex is not available to this agent" });
  }
  return JSON.stringify(await searchTrinnex(args, ownerEmail, new Date(), timeZone));
}
