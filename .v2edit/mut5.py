TAG = "c5b"
T = "bun test scripts/trinnex-memory-v2.test.ts"
MI = "src/features/huddle/lib/trinnex/meeting-ingest.server.ts"
MT = "src/features/huddle/lib/trinnex/meetings.server.ts"
CORE = "src/features/huddle/lib/trinnex/meeting-triage-core.ts"
M = [
 ("m39", MI, "      resume: true,\n", "      resume: false,\n",
  "W38 a ~60-passage meeting, AI 3 s per call, every invocation cut at 40 s, still ends ingested with P passages"),
 ("m40", MI, "        await deps.progress(m.meetingId, m.generation);\n", "",
  "W38 a ~60-passage meeting, AI 3 s per call, every invocation cut at 40 s, still ends ingested with P passages"),
 ("m41", MI, "      shouldStop: async () => !(await deps.isCurrent(m.meetingId, m.generation)),\n", "      shouldStop: async () => false,\n",
  "W42 a meeting row deleted while queued or running leaves nothing behind"),
 ("m42", MI, "    if (m.startedGeneration !== m.generation) {\n      // A NEW generation (a save or a Retry): replace the source, then remember that this generation has started.\n      await deps.removeMemory(m.meetingId, m.ownerEmail);\n",
  "    if (m.startedGeneration !== m.generation) {\n      // A NEW generation (a save or a Retry): replace the source, then remember that this generation has started.\n",
  "W41b a save after a run DIED mid-way starts the new generation clean (no stale passages of the old triage are resumed)"),
 ("m43", MI, '      await deps.finish(m.meetingId, m.generation, "queued", `ingest_failed:${kind}`.slice(0, 80), null);', '      await deps.finish(m.meetingId, m.generation, "queued", null, null);',
  "W39 runs that keep failing end in a visible Failed (<kind>), never in progress forever"),
 ("m44", CORE, '  if (state === "failed") return `Failed (${failKind || "error"})`;', '  if (state === "failed") return "Queued for Trinnex memory";',
  "W39 runs that keep failing end in a visible Failed (<kind>), never in progress forever"),
 ("m45", CORE, '  return memory === "queued" ? "Saved. Queued for Trinnex memory." : "Saved.";', '  return memory === "queued" ? "Saved and added to Trinnex memory." : "Saved.";',
  "W36 the save only enqueues (no ingest call in saveMeeting) and the toast says Queued, never added"),
 ("m46", MT, "      WHERE meeting_id = $1 AND owner_email = ANY($2::text[]) AND trinnex_state = 'failed' AND triaged_at IS NOT NULL", "      WHERE meeting_id = $1 AND owner_email = ANY($2::text[])",
  "W40 Retry on a failed meeting re-queues it with its saved triage and it ends ingested"),
 ("m47", MI, "      await deps.removeMemory(m.meetingId, m.ownerEmail);\n      console.info(`[trinnex-meeting-ingest] gone meeting=${m.meetingId}`);", "      console.info(`[trinnex-meeting-ingest] gone meeting=${m.meetingId}`);",
  "W42b a meeting row gone between claim and load: its memory is removed"),
]
