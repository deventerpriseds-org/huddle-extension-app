// WHAT:          A stateful in-memory fake of the Trinnex Postgres (rag_chunks + rag_triples) that answers exactly the SQL
//                memory.server.ts issues for ingest, resume, action-item sync and delete, with the real dedup rules
//                (passages: agent_id + source + text, first writer's metadata wins; facts: agent_id + subject + predicate
//                + object).
// WHY:           Memory v2 provenance / idempotency / resume ACs (W26, W27, W31, W32, W38) are about what is LEFT in the
//                store, so a call-log fake is not enough.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/trinnex-memory-v2.test.ts. Unknown SQL throws, so a new query can never pass silently.
import { createHash } from "node:crypto";

export interface FakeChunk {
  id: string;
  agentId: string;
  text: string;
  source: string;
  metadata: Record<string, any>;
}
export interface FakeFact {
  id: string;
  agentId: string;
  subject: string;
  predicate: string;
  object: string;
  chunkId: string | null;
}

export function createFakeTrinnexStore() {
  const chunks: FakeChunk[] = [];
  const facts: FakeFact[] = [];
  const log: string[] = [];
  let seq = 0;
  const owner = (c: FakeChunk) => String(c.metadata.owner_email ?? "").toLowerCase();
  const md5 = (s: string) => createHash("md5").update(s).digest("hex");
  const pool = {
    query: async (sql: string, params: any[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim();
      log.push(s.slice(0, 60));
      if (s.startsWith("INSERT INTO rag_chunks")) {
        const md = typeof params[5] === "string" ? JSON.parse(params[5]) : params[5];
        const dup = chunks.find((c) => c.agentId === params[1] && c.source === params[3] && c.text === params[2]);
        if (dup) return { rows: [{ id: dup.id }] };
        const c = { id: `c-${++seq}`, agentId: String(params[1]), text: String(params[2]), source: String(params[3]), metadata: { ...md } };
        chunks.push(c);
        return { rows: [{ id: c.id }] };
      }
      if (s.startsWith("INSERT INTO rag_triples")) {
        const dup = facts.find((f) => f.agentId === params[1] && f.subject.toLowerCase() === String(params[2]).toLowerCase() && f.predicate.toLowerCase() === String(params[3]).toLowerCase() && f.object.toLowerCase() === String(params[4]).toLowerCase());
        if (dup) return { rows: [{ id: dup.id }] };
        const f = { id: `f-${++seq}`, agentId: String(params[1]), subject: String(params[2]), predicate: String(params[3]), object: String(params[4]), chunkId: params[6] ?? null };
        facts.push(f);
        return { rows: [{ id: f.id }] };
      }
      if (s.startsWith("DELETE FROM rag_triples WHERE agent_id = ANY($3::text[])")) {
        const [sources, own, keys] = params as [string[], string, string[]];
        const ids = new Set(chunks.filter((c) => sources.includes(c.source) && owner(c) === own).map((c) => c.id));
        const gone = facts.filter((f) => keys.includes(f.agentId) || (f.chunkId && ids.has(f.chunkId)));
        for (const g of gone) facts.splice(facts.indexOf(g), 1);
        return { rows: gone.map((g) => ({ id: g.id })) };
      }
      if (s.startsWith("DELETE FROM rag_chunks WHERE source = ANY($1::text[])")) {
        const [sources, own] = params as [string[], string];
        const gone = chunks.filter((c) => sources.includes(c.source) && owner(c) === own);
        for (const g of gone) {
          chunks.splice(chunks.indexOf(g), 1);
          for (const f of facts) if (f.chunkId === g.id) f.chunkId = null; // ON DELETE SET NULL
        }
        return { rows: gone.map((g) => ({ id: g.id })) };
      }
      if (s.startsWith("SELECT id, md5(text) AS h")) {
        const [source, own] = params;
        return { rows: chunks.filter((c) => c.source === source && owner(c) === own).map((c) => ({ id: c.id, h: md5(c.text), kind: c.metadata.kind ?? null, fd: c.metadata.facts_done === true ? "true" : null, da: c.metadata.digest_attempts == null ? null : String(c.metadata.digest_attempts) })) };
      }
      if (s.startsWith("UPDATE rag_chunks SET metadata = jsonb_set(metadata, '{digest_attempts}'")) {
        const c = chunks.find((x) => x.id === params[0] && owner(x) === params[1]);
        if (c) c.metadata.digest_attempts = Number(params[2]);
        return { rows: [] };
      }
      if (s.startsWith("UPDATE rag_chunks SET metadata = metadata ||")) {
        const c = chunks.find((x) => x.id === params[0] && owner(x) === params[1]);
        if (c) c.metadata.facts_done = true;
        return { rows: [] };
      }
      if (s.startsWith("SELECT id, text, metadata->>'kind' AS kind, metadata->>'at' AS at")) {
        const [source, own] = params;
        return { rows: chunks.filter((c) => c.source === source && owner(c) === own).map((c) => ({ id: c.id, text: c.text, kind: c.metadata.kind ?? null, at: c.metadata.at ?? null, pid: c.metadata.proposal_id ?? null })) };
      }
      if (s.startsWith("DELETE FROM rag_triples WHERE source_chunk_id = ANY($1::uuid[])")) {
        const ids: string[] = params[0];
        const gone = facts.filter((f) => f.chunkId && ids.includes(f.chunkId));
        for (const g of gone) facts.splice(facts.indexOf(g), 1);
        return { rows: [] };
      }
      if (s.startsWith("DELETE FROM rag_chunks WHERE id = ANY($1::uuid[])")) {
        const [ids, own] = params as [string[], string];
        const gone = chunks.filter((c) => ids.includes(c.id) && owner(c) === own);
        for (const g of gone) chunks.splice(chunks.indexOf(g), 1);
        return { rows: gone.map((g) => ({ id: g.id })) };
      }
      if (s.startsWith("SELECT owner, source, max(newest) AS newest FROM (")) {
        // sweepTrinnexOrphans: newest write per (owner, source), from passages and owner-keyed facts.
        const by = new Map<string, { owner: string; source: string; newest: Date }>();
        for (const c of chunks) if (c.source.startsWith("trinnex:")) by.set(`${owner(c)}|${c.source}`, { owner: owner(c), source: c.source, newest: new Date(0) });
        for (const f of facts) {
          const m = /^(trinnex:.+)\|trinnex-owner:(.+)$/.exec(f.agentId);
          if (m) by.set(`${m[2]}|${m[1]}`, { owner: m[2], source: m[1], newest: new Date(0) });
        }
        return { rows: [...by.values()] };
      }
      throw new Error(`fake store: unexpected SQL: ${s.slice(0, 80)}`);
    },
  };
  return {
    pool,
    chunks,
    facts,
    log,
    of: (source: string, kind?: string) => chunks.filter((c) => c.source === source && (kind === undefined || (c.metadata.kind ?? null) === kind)),
  };
}
