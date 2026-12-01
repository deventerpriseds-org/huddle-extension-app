p='scripts/trinnex-memory-v2.test.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''      { speaker: "Speaker 1", text: "I'll own the pricing review.", start: 1 },
      { speaker: "Speaker 2", text: "I prefer stacked bars for the board pack.", start: 5 },
      { speaker: "Speaker 3", text: "Same person, other label.", start: 9 },''','''      { speaker: "Speaker 1", text: "I'll own the pricing review.", start: 1 },
      { speaker: "Speaker 3", text: "Same person, other label.", start: 5 },
      { speaker: "Speaker 2", text: "I prefer stacked bars for the board pack.", start: 9 },''')
rep('''    ["Pat Example", "Speaker 1"],
    ["Speaker 2", null],
    ["Pat Example", "Speaker 3"],
  ]);''','''    ["Pat Example", "Speaker 1"],
    ["Pat Example", "Speaker 3"], // two labels mapped to one person stay two turns
    ["Speaker 2", null],
  ]);''')
rep('''  expect(extractCalls.map((c) => c.ctx.speakerLabel)).toEqual(["Speaker 1", "Speaker 2", "Speaker 3"]);
  const md = calls.filter((c) => c.sql.startsWith("INSERT INTO rag_chunks")).map((c) => (c.params![5] as any).speaker_label);
  expect(md).toEqual(["Speaker 1", "Speaker 2", "Speaker 3"]);''','''  expect(extractCalls.map((c) => c.ctx.speakerLabel)).toEqual(["Speaker 1", "Speaker 3", "Speaker 2"]);
  const md = calls.filter((c) => c.sql.startsWith("INSERT INTO rag_chunks")).map((c) => (c.params![5] as any).speaker_label);
  expect(md).toEqual(["Speaker 1", "Speaker 3", "Speaker 2"]);''')
open(p,'w').write(s)
p='.v2edit/mut/run.sh'
s=open(p).read().replace('"FAIL ', '"')
open(p,'w').write(s)
