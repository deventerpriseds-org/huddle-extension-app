TAG = "c6"
T = "bun test scripts/trinnex-memory-v2.test.ts"
MI = "src/features/huddle/lib/trinnex/meeting-ingest.server.ts"
MS = "src/features/huddle/lib/trinnex/memory.server.ts"
M = [
 ("m49", MI, "    console.error(`[trinnex-meeting-ingest] run failed meeting=${m.meetingId} kind=${kind}`);",
  "    console.error(`[trinnex-meeting-ingest] run failed meeting=${m.meetingId} kind=${kind} msg=${(e as Error)?.message}`);",
  "W49 a marker in a transcript line, an action title and a speaker name never reaches a log line"),
 ("m50", MS, "      maxToolHops: 0,\n      signal,", "      maxToolHops: 0,\n      tools: [],\n      signal,",
  "W51 no request made during ingest carries tools: the work extractor body and the digest call"),
 ("m51", MI, "  if (typeof k === \"string\" && /^[a-z0-9_ ]{1,64}$/i.test(k)) return k;", "  if (typeof k === \"string\") return k;\n  if (e instanceof Error) return e.message;",
  "W49 a marker in a transcript line, an action title and a speaker name never reaches a log line"),
]
