TAG = "c3"
T = "bun test scripts/trinnex-memory-v2.test.ts"
MS = "src/features/huddle/lib/trinnex/memory.server.ts"
DG = "src/features/huddle/lib/trinnex/digest.ts"
M = [
 ("m20", DG, "  const own = validStamps.get(secs);\n  if (!own) return null;", "  const own = validStamps.get(secs) ?? m[1];",
  "W19 a Decisions/Open-question bullet survives only with a timestamp that is a stored transcript line"),
 ("m21", DG, "    if (answered) continue;\n", "",
  "W18b an empty section says None recorded.; an answered question is not open"),
 ("m22", MS, '  if (input.digest && input.sourceKind === "meeting" && kind === "transcript" && chunkIds.size > 0) {',
  '  if (input.digest && kind === "transcript" && chunkIds.size > 0) {',
  "W56 an upload never gets a digest (Q1), even if asked"),
 ("m23", MS, '    metadata: { ...sourceMetadata(input, owner), kind: "digest", speaker: null, speaker_label: null, at: null, page: null },',
  '    metadata: { ...sourceMetadata(input, owner), kind: "digest", speaker: "Speaker 1", speaker_label: null, at: null, page: null },',
  "W18 one digest passage per meeting: same source and metadata, speaker null, Summary/Decisions/Open questions in order"),
 ("m24", MS, "      await deps.reportFailure(digestFailure, owner);\n", "",
  "W22 a digest failure keeps passages and facts, writes no digest, records the kind and raises the quota alert"),
 ("m25", DG, "    summaryText && !/^[-*]?\\s*none recorded\\.?$/i.test(summaryText) ? summaryText : NONE,\n    \"\",\n    \"## Decisions\",\n    dec.length ? dec.join(\"\\n\") : NONE,",
  "    summaryText && !/^[-*]?\\s*none recorded\\.?$/i.test(summaryText) ? summaryText : NONE,\n    \"\",\n    \"## Decisions\",\n    dec.join(\"\\n\"),",
  "W18b an empty section says None recorded.; an answered question is not open"),
 ("m26", "src/features/huddle/lib/trinnex/library-core.ts", '  const kind = stored.slice("facts:".length).split("|")[0];', '  const kind = stored.slice("facts:".length);',
  "W22 a digest failure keeps passages and facts, writes no digest, records the kind and raises the quota alert"),
]
