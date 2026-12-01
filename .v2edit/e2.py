p='scripts/trinnex-memory.test.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''let extracted: Array<{ subject: string; predicate: string; object: string; confidence: number }> = [];''',
'''// Memory v2: facts carry a work category (AC-W6) and an object supported by the passage (AC-W10). The object
// "{{passage}}" is replaced by the passage's first word, so a fixture fact is supported by EVERY passage.
let extracted: Array<{ category?: string; subject: string; predicate: string; object: string; confidence: number }> = [];''')
rep('''    extractTriples: async () => ({ triples: extracted, failureKind: null }),''',
'''    extractTriples: async (text: string) => ({
      triples: extracted.map((x) => (x.object === "{{passage}}" ? { ...x, object: text.split(/\\s+/)[0] } : x)),
      failureKind: null,
    }),''')
rep('''    { subject: "vendor review", predicate: "outcome", object: "passed", confidence: 0.9 },
    { subject: "", predicate: "p", object: "o", confidence: 0.9 },
    { subject: "s", predicate: "p", object: "x".repeat(5000), confidence: 0.9 },''',
'''    { category: "project_status", subject: "vendor review", predicate: "outcome", object: "{{passage}}", confidence: 0.9 },
    { category: "project_status", subject: "", predicate: "p", object: "o", confidence: 0.9 },
    { category: "project_status", subject: "s", predicate: "p", object: "x".repeat(5000), confidence: 0.9 },''')
open(p,'w').write(s)
