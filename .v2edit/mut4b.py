TAG = "c4b"
T = "bun test scripts/trinnex-memory-v2.test.ts"
MS = "src/features/huddle/lib/trinnex/memory.server.ts"
AI = "src/features/huddle/lib/trinnex/action-items.ts"
M = [
 ("m27b", AI, "  return MINE_STATES.includes(row.state) ? ownerName : null;", "  return ownerName;",
  "W24 memory holds exactly the queue rows of this meeting in proposed/approved/completed/delegated (Q4)"),
 ("m37b", MS, "    if (prior?.hasDigest) digests = 1; // AC-W38: kept from the interrupted run of this generation", "    if (false) digests = 1;",
  "W38-ingest a resumed run keeps the digest the cut-off run already wrote (no second digest call)"),
 ("m38", MS, "      if (!input.resume && !input.checkpoints) return; // only the queued (resumable) path keeps a per-passage marker",
  "      if (!input.resume) return;",
  "W38-ingest a resumed run keeps the digest the cut-off run already wrote (no second digest call)"),
]
