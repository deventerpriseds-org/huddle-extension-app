TAG = "c2"
T = "bun test scripts/trinnex-memory-v2.test.ts"
MS = "src/features/huddle/lib/trinnex/memory.server.ts"
M = [
 ("m12", MS, "      WHERE t.agent_id = c.source || '|' || $3\n", "      WHERE true\n",
  "W45 a stored preference fact is returned with a citation whose quote is verbatim from its passage"),
 ("m13", MS, "    const factHits = factRows.filter((f) => live?.has(f.source));", "    const factHits = factRows;",
  "W46 a fact whose source is not live never answers; with nothing else it is an honest miss"),
 ("m14", MS, '  const shown = nonSpeech ? null : label && speakerMap ? displaySpeaker(label, speakerMap) : s("speaker");',
  '  const shown = nonSpeech ? null : s("speaker");',
  "W16 a re-map shows the new name with the label kept, makes 0 model calls, and clearing it shows the label"),
 ("m15", MS, "          subject: map ? displayFactSubject(f.subject, map) : f.subject,", "          subject: f.subject,",
  "W16 a re-map shows the new name with the label kept, makes 0 model calls, and clearing it shows the label"),
 ("m16", MS, '''    ...(kind === "digest" ? { citeAs: `Digest of ${title ?? "meeting"}` } : kind === "action_item" ? { citeAs: `Action items of ${title ?? "meeting"}` } : {}),''',
  '''    ...(kind === "action_item" ? { citeAs: `Action items of ${title ?? "meeting"}` } : {}),''',
  "W48 a digest record is cited as 'Digest of <meeting>' with its time, never as a speaker's words"),
 ("m17", "src/features/huddle/lib/trinnex/library.server.ts", "        (out.speakerMaps ??= new Map()).set(row.k, clean);", "",
  "H-L the live lookup returns each live source's CURRENT speaker map (strings only); removal rows give none"),
 ("m18", MS, "    where += ` AND lower(c.metadata->>'speaker') = lower($${params.length})`;", "",
  "W47 a speaker filter narrows facts to that speaker's passages; owner scope always applies"),
 ("m19", MS, "    const factRows = await searchTrinnexFacts(pool, owner, query, sourcesFilter, speakerFilter);",
  "    const factRows: FactRow[] = [];",
  "W45 a stored preference fact is returned with a citation whose quote is verbatim from its passage"),
]
