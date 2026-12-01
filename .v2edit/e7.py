p='scripts/trinnex-integration.test.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''    if (/INSERT INTO rag_triples/.test(sql)) return { rows: [{ id: `f-${++seq}` }] };
    if (/DELETE FROM/.test(sql)) return { rows: [] };''','''    if (/INSERT INTO rag_triples/.test(sql)) {
      const id = `f-${++seq}`;
      facts.push({ id, agentId: String(params[1]), subject: String(params[2]), predicate: String(params[3]), object: String(params[4]), chunkId: String(params[6]) });
      return { rows: [{ id }] };
    }
    if (/DELETE FROM/.test(sql)) return { rows: [] };
    // Memory v2 fact search (memory.server searchTrinnexFacts): join each fact to its passage, owner-scoped twice.
    if (/FROM rag_triples t JOIN rag_chunks c/.test(sql)) {
      const words = String(params[1]).toLowerCase().split(" or ");
      const src = /c\\.source = ANY\\(\\$(\\d+)::text\\[\\]\\)/.exec(sql);
      const spk = /lower\\(c\\.metadata->>'speaker'\\) = lower\\(\\$(\\d+)\\)/.exec(sql);
      const out = [];
      for (const f of facts) {
        const c = rows.find((r) => r.id === f.chunkId);
        if (!c || f.agentId !== `${c.source}|${params[2]}`) continue;
        if (String(c.metadata.owner_email ?? "").toLowerCase() !== params[0]) continue;
        if (src && !(params[Number(src[1]) - 1] as string[]).includes(c.source)) continue;
        if (spk && String(c.metadata.speaker ?? "").toLowerCase() !== String(params[Number(spk[1]) - 1]).toLowerCase()) continue;
        const hay = `${f.subject} ${f.predicate} ${f.object}`.toLowerCase();
        if (!words.some((w) => hay.includes(w))) continue;
        out.push({ subject: f.subject, predicate: f.predicate, object: f.object, source: c.source, text: c.text, metadata: c.metadata });
      }
      return { rows: out };
    }''')
rep('''let seq = 0;
const fakePool = {''','''let seq = 0;
const facts: Array<{ id: string; agentId: string; subject: string; predicate: string; object: string; chunkId: string }> = [];
const fakePool = {''')
open(p,'w').write(s)
