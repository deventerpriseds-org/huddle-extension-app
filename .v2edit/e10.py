p='src/features/huddle/lib/trinnex/memory.server.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)

rep('''import { buildDigest, digestInstructions, digestUserPrompt, stampIndex } from "./digest";''',
'''import { buildDigest, digestInstructions, digestUserPrompt, stampIndex } from "./digest";
import { actionRecordText, citedPassageAt, type ActionRecord } from "./action-items";
import { createHash } from "node:crypto";''')

rep('''  /** Memory v2 (section D, Q1): build ONE digest passage for this source. Meetings only; ignored for an upload. */
  digest?: boolean;
}''','''  /** Memory v2 (section D, Q1): build ONE digest passage for this source. Meetings only; ignored for an upload. */
  digest?: boolean;
  /** Memory v2 (section E): the meeting's action items COPIED from the proposals queue (action-items.ts
   *  actionRecordsFor). Meetings only. Written as passages of the same source; never fact evidence. */
  actionItems?: ActionRecord[];
  /** Memory v2 (AC-W38): RESUME an interrupted ingest of the SAME generation instead of replacing the source: passages
   *  already stored are not embedded again, passages whose facts are done are not extracted again, an existing digest
   *  is kept. A new save is a new generation and never resumes (the worker deletes first). */
  resume?: boolean;
  /** Memory v2 (AC-W38): called after every durable step (a passage, a fact batch, the digest), so the queue worker can
   *  count a run that made progress as progress, not as a failed attempt. */
  onProgress?: () => void | Promise<void>;
}''')

rep('''  /** Memory v2: 1 when a digest passage was written, else 0. */
  digests?: number;
}''','''  /** Memory v2: 1 when a digest passage was written (or kept, on resume), else 0. */
  digests?: number;
  /** Memory v2 (section E): action-item records added / removed by this run, and the KIND of an embedding failure. */
  actions?: { added: number; removed: number; failure: string | null };
}''')

# resume: replace delete-first + passage loop beginning
rep('''  const source = trinnexSourceKey(input.sourceKind, input.sourceId);
  await deleteTrinnexSource(input.sourceId, owner);

  const { kind, passages } = chunkTrinnexSegments(input.segments);
  const chunkIds = new Set<string>();
  const written: Array<{ id: string; text: string; speakerLabel: string | null }> = [];''','''  const source = trinnexSourceKey(input.sourceKind, input.sourceId);
  // Memory v2 (AC-W38): a RESUMED run keeps what the interrupted run of the same generation already stored.
  const prior = input.resume ? await priorRows(source, owner) : null;
  if (!prior) await deleteTrinnexSource(input.sourceId, owner);
  const progress = async () => {
    if (input.onProgress) await input.onProgress();
  };

  const { kind, passages } = chunkTrinnexSegments(input.segments);
  const chunkIds = new Set<string>();
  const written: Array<{ id: string; text: string; speakerLabel: string | null; factsDone?: boolean }> = [];''')

rep('''  for (const p of passages) {
    let vec: number[];
    try {
      vec = await deps.embed(p.text);''','''  for (const p of passages) {
    const already = prior?.passages.get(md5(p.text));
    if (already) {
      if (!chunkIds.has(already.id)) {
        chunkIds.add(already.id);
        written.push({ id: already.id, text: p.text, speakerLabel: kind === "transcript" ? (p.speakerLabel ?? p.speaker) : null, factsDone: already.factsDone });
      }
      continue;
    }
    let vec: number[];
    try {
      vec = await deps.embed(p.text);''')

rep('''      written.push({ id, text: p.text, speakerLabel: kind === "transcript" ? (p.speakerLabel ?? p.speaker) : null });
    }
  }''','''      written.push({ id, text: p.text, speakerLabel: kind === "transcript" ? (p.speakerLabel ?? p.speaker) : null });
    }
    await progress();
  }''')

rep('''  for (const w of written) {
    const ex = await deps.extractTriples(w.text, {''','''  for (const w of written) {
    if (w.factsDone) continue; // AC-W38: a resumed run never extracts a passage twice
    const ex = await deps.extractTriples(w.text, {''')

rep('''    const triples: Array<{ subject: string; predicate: string; object: string; confidence: number }> = [];
    for (const t of ex.triples) {''','''    const triples: Array<{ subject: string; predicate: string; object: string; confidence: number }> = [];
    const markDone = async () => {
      if (!input.resume) return; // only the resumable (queued meeting) path keeps a per-passage marker
      if (await stopped()) return;
      await deps.getPool().query(
        `UPDATE rag_chunks SET metadata = metadata || '{"facts_done": true}'::jsonb WHERE id = $1 AND lower(metadata->>'owner_email') = $2`,
        [w.id, owner],
      );
      await progress();
    };
    for (const t of ex.triples) {''')

rep('''    if (triples.length === 0) continue;
    if (await stopped()) return cancel();''','''    if (triples.length === 0) {
      await markDone();
      continue;
    }
    if (await stopped()) return cancel();''')

rep('''    facts += res.ids.length;
  }''','''    facts += res.ids.length;
    await markDone();
  }''')

rep('''  if (input.digest && input.sourceKind === "meeting" && kind === "transcript" && chunkIds.size > 0) {
    const d = await writeDigest(input, owner, source, stopped);
    if (d === "cancelled") return cancel();
    if (d === "ok") digests = 1;
    else digestFailure = d;
    if (digestFailure) {
      console.warn(`[trinnex] digest failed source_kind=${input.sourceKind} kind=${digestFailure}`);
      await deps.reportFailure(digestFailure, owner);
    }
  }
  const dropped = Object.entries(drops).map(([k, v]) => `${k}:${v}`).join(",") || "0";
  console.info(
    `[trinnex] ingest source_kind=${input.sourceKind} passages=${chunkIds.size} facts=${facts} facts_dropped=${dropped} digests=${digests}`,
  );
  return { chunks: chunkIds.size, facts, factsFailure, digestFailure, digests };
}''','''  if (input.digest && input.sourceKind === "meeting" && kind === "transcript" && chunkIds.size > 0) {
    if (prior?.hasDigest) digests = 1; // AC-W38: kept from the interrupted run of this generation
    else {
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
    const a = await syncTrinnexActionItems({ ...input, ownerEmail: owner }, input.actionItems, stopped);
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
): Promise<{ passages: Map<string, { id: string; factsDone: boolean }>; hasDigest: boolean } | null> {
  const { rows } = await deps.getPool().query(
    `SELECT id, md5(text) AS h, metadata->>'kind' AS kind, metadata->>'facts_done' AS fd
       FROM rag_chunks WHERE source = $1 AND lower(metadata->>'owner_email') = $2`,
    [source, owner],
  );
  if (!rows.length) return null;
  const passages = new Map<string, { id: string; factsDone: boolean }>();
  let hasDigest = false;
  for (const r of rows as Array<{ id: string; h: string; kind: string | null; fd: string | null }>) {
    if (r.kind === "digest") hasDigest = true;
    else if (r.kind !== "action_item") passages.set(r.h, { id: r.id, factsDone: r.fd === "true" });
  }
  return { passages, hasDigest };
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
): Promise<{ added: number; removed: number; failure: string | null } | "cancelled"> {
  if (!trinnexConfigured()) throw new TrinnexNotConfiguredError();
  const owner = ownerKey(input.ownerEmail);
  if (!owner) throw new Error("ownerEmail is required");
  const source = trinnexSourceKey("meeting", input.sourceId);
  const pool = deps.getPool();
  const { rows } = await pool.query(
    `SELECT id, text, metadata->>'kind' AS kind, metadata->>'at' AS at
       FROM rag_chunks WHERE source = $1 AND lower(metadata->>'owner_email') = $2`,
    [source, owner],
  );
  const all = rows as Array<{ id: string; text: string; kind: string | null; at: string | null }>;
  const passageAts = all.filter((r) => r.kind === "transcript").map((r) => r.at);
  const want = new Map(records.map((r) => [actionRecordText(r), r] as const));
  const have = all.filter((r) => r.kind === "action_item");
  const stale = have.filter((r) => !want.has(r.text)).map((r) => r.id);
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
  console.info(`[trinnex] actions synced records=${want.size} added=${added} removed=${removed}${failure ? ` kind=${failure}` : ""}`);
  return { added, removed, failure };
}''')
open(p,'w').write(s)
