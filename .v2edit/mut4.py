TAG = "c4"
T = "bun test scripts/trinnex-memory-v2.test.ts"
MS = "src/features/huddle/lib/trinnex/memory.server.ts"
AI = "src/features/huddle/lib/trinnex/action-items.ts"
M = [
 ("m27", AI, "    if (!(COPY_STATES as readonly string[]).includes(r.state)) continue;\n", "",
  "W24 memory holds exactly the queue rows of this meeting in proposed/approved/completed/delegated (Q4)"),
 ("m28", AI, '  if (row.state === "delegated") return (row.assignee ?? "").trim() || null;', '  if (row.state === "delegated") return ownerName;',
  "W25 a copied record carries id, title, state and owner label, stored as a passage of the meeting"),
 ("m29", AI, "  return `${head}\\nOwner: ${r.ownerLabel}. State: ${r.state}. Item: ${r.proposalId}`;", "  return head;",
  "W27 two items with the SAME line and different owners are two records with two owner labels"),
 ("m30", AI, "    if (isMetadataLine(r.title) || isMetadataLine(r.evidence)) continue;\n", "",
  "W24 memory holds exactly the queue rows of this meeting in proposed/approved/completed/delegated (Q4)"),
 ("m31", AI, "    if (a === null || a > s) continue;", "    if (a === null) continue;",
  "W29 a record cites its own line and the transcript passage at or before its stamp, never another meeting"),
 ("m32", MS, "  const stale = have.filter((r) => !want.has(r.text)).map((r) => r.id);", "  const stale: string[] = [];",
  "W26 re-sync after an owner or state change: memory follows the queue; a dismissed item is gone; unchanged ones are not re-embedded"),
 ("m33", MS, "    if (keep.has(text)) continue;\n", "",
  "W26 re-sync after an owner or state change: memory follows the queue; a dismissed item is gone; unchanged ones are not re-embedded"),
 ("m34", MS, "    if (w.factsDone) continue; // AC-W38: a resumed run never extracts a passage twice\n", "",
  "W38-ingest an interrupted ingest resumes: P passages, no duplicates, no passage embedded or extracted twice"),
 ("m35", MS, "    const already = prior?.passages.get(md5(p.text));", "    const already = undefined as { id: string; factsDone: boolean } | undefined;",
  "W38-ingest an interrupted ingest resumes: P passages, no duplicates, no passage embedded or extracted twice"),
 ("m36", MS, "  if (input.actionItems && input.sourceKind === \"meeting\" && chunkIds.size > 0) {", "  if (input.actionItems && chunkIds.size > 0) {",
  "W52 (action half) one embedding per copied record; uploads never get action items (W56)"),
 ("m37", MS, "    if (prior?.hasDigest) digests = 1; // AC-W38: kept from the interrupted run of this generation", "    if (false) digests = 1;",
  "W38-ingest an interrupted ingest resumes: P passages, no duplicates, no passage embedded or extracted twice"),
]
