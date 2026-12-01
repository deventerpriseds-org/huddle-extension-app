p='scripts/trinnex-memory-v2.test.ts'
s=open(p).read()
s += '''
// ── E. Action items copied from the EXISTING proposals queue (chunk 4) ─────────────────────────────
const ai = await import(`${SRC}/trinnex/action-items.ts`);
const { createFakeTrinnexStore } = await import("./fixtures/trinnex-v2/fake-store");
const MID = "ff-v2-m1";
const q = (id: string, state: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  meetingId: MID,
  state,
  title,
  evidence: title,
  assignee: null as string | null,
  ...extra,
});
const QUEUE = [
  q("prop-a1", "proposed", "Send the revised deck (12:30)"),
  q("prop-a2", "delegated", "Book the vendor review (02:40)", { assignee: "Lee Sample" }),
  q("prop-a3", "untriaged", "Draft the pilot report"),
  q("prop-a4", "dismissed", "Order lunch"),
  q("prop-a5", "approved", "Share the pricing sheet"),
  q("prop-a6", "completed", "Confirm the room"),
  q("prop-a7", "proposed", "Discussion timestamp: (08:44-09:19)."),
  q("prop-x1", "proposed", "Another meeting's item", { meetingId: "ff-other" }),
];
const withStore = () => {
  const st = createFakeTrinnexStore();
  mem.__setTrinnexDepsForTest({ ...baseDeps(), getPool: () => st.pool });
  return st;
};

t("W24 memory holds exactly the queue rows of this meeting in proposed/approved/completed/delegated (Q4)", () => {
  const recs = ai.actionRecordsFor(MID, QUEUE, "Test");
  expect(recs.map((r: any) => r.proposalId)).toEqual(["prop-a1", "prop-a2", "prop-a5", "prop-a6"]);
  const fromQueue = QUEUE.filter((x) => x.meetingId === MID && ai.COPY_STATES.includes(x.state as never) && !ai.isMetadataLine(x.title)).map((x) => x.id);
  expect(recs.map((r: any) => r.proposalId)).toEqual(fromQueue);
});

t("W25 a copied record carries id, title, state and owner label, stored as a passage of the meeting", async () => {
  const st = withStore();
  const recs = ai.actionRecordsFor(MID, QUEUE, "Test");
  expect(recs.find((r: any) => r.proposalId === "prop-a2").ownerLabel).toBe("Lee Sample");
  expect(recs.find((r: any) => r.proposalId === "prop-a1").ownerLabel).toBe("Test");
  await mem.ingestTrinnexSource({ ...M1, segments: FX.M1_SEGMENTS, actionItems: recs });
  const rows = st.of(SRC_M1, "action_item");
  expect(rows.length).toBe(4);
  const a2 = rows.find((c: any) => c.metadata.proposal_id === "prop-a2")!;
  expect(a2.metadata).toMatchObject({ owner_label: "Lee Sample", state: "delegated", speaker: null, owner_email: OWNER, title: M1.title });
  expect(a2.text.startsWith("Book the vendor review (02:40)")).toBe(true); // the line verbatim (AC-W29 quote)
});

t("W26 re-sync after an owner or state change: memory follows the queue; a dismissed item is gone; unchanged ones are not re-embedded", async () => {
  const st = withStore();
  await mem.ingestTrinnexSource({ ...M1, segments: FX.M1_SEGMENTS, actionItems: ai.actionRecordsFor(MID, QUEUE, "Test") });
  embedCalls = [];
  const changed = QUEUE.map((x) =>
    x.id === "prop-a2" ? { ...x, assignee: "Pat Example" } : x.id === "prop-a5" ? { ...x, state: "dismissed" } : x,
  );
  const r: any = await mem.syncTrinnexActionItems({ ...M1 }, ai.actionRecordsFor(MID, changed, "Test"));
  expect(r).toEqual({ added: 1, removed: 2, failure: null });
  expect(embedCalls.length).toBe(1);
  const rows = st.of(SRC_M1, "action_item");
  expect(rows.map((c: any) => c.metadata.proposal_id).sort()).toEqual(["prop-a1", "prop-a2", "prop-a6"]);
  expect(rows.find((c: any) => c.metadata.proposal_id === "prop-a2")!.metadata.owner_label).toBe("Pat Example");
  expect(rows.some((c: any) => c.metadata.owner_label === "Lee Sample")).toBe(false);
  expect(ai.actionsFingerprint(ai.actionRecordsFor(MID, changed, "Test"))).not.toBe(ai.actionsFingerprint(ai.actionRecordsFor(MID, QUEUE, "Test")));
});

t("W27 two items with the SAME line and different owners are two records with two owner labels", async () => {
  const st = withStore();
  const same = [
    q("prop-b1", "proposed", "Send the revised deck"),
    q("prop-b2", "delegated", "Send the revised deck", { assignee: "Lee Sample" }),
  ];
  await mem.syncTrinnexActionItems({ ...M1 }, ai.actionRecordsFor(MID, same, "Pat"));
  const rows = st.of(SRC_M1, "action_item");
  expect(rows.length).toBe(2);
  expect(rows.map((c: any) => c.metadata.owner_label).sort()).toEqual(["Lee Sample", "Pat"]);
});

t("W28 / S-24 a Fireflies metadata line is never copied; action records are never fact evidence", async () => {
  expect(ai.isMetadataLine("Discussion timestamp: (08:44-09:19).")).toBe(true);
  expect(ai.isMetadataLine("Responsible person: Not stated.")).toBe(true);
  expect(ai.isMetadataLine("Timing: (01:01-01:32)")).toBe(true);
  expect(ai.isMetadataLine("Send the revised deck (12:30)")).toBe(false);
  expect(ai.isMetadataLine("Owner: Pat to send the pricing")).toBe(false);
  withStore();
  await mem.ingestTrinnexSource({ ...M1, segments: FX.M1_SEGMENTS, actionItems: ai.actionRecordsFor(MID, QUEUE, "Test") });
  expect(extractCalls.length).toBe(FX.M1_SEGMENTS.length);
  expect(extractCalls.some((c) => c.text.includes("Owner: "))).toBe(false);
});

t("W29 a record cites its own line and the transcript passage at or before its stamp, never another meeting", async () => {
  expect(ai.citedPassageAt("12:30", ["00:10", "01:05", "12:04", "13:10"])).toBe("12:04");
  expect(ai.citedPassageAt("00:05", ["00:10"])).toBeNull();
  expect(ai.citedPassageAt(null, ["00:10"])).toBeNull();
  expect(ai.lineStamp("Discussion (08:44-09:19) next")).toBe("08:44");
  const st = withStore();
  await mem.ingestTrinnexSource({ ...M1, segments: FX.M1_SEGMENTS, actionItems: ai.actionRecordsFor(MID, QUEUE, "Test") });
  const a1 = st.of(SRC_M1, "action_item").find((c: any) => c.metadata.proposal_id === "prop-a1")!;
  expect(a1.metadata.at).toBe("12:30");
  expect(a1.metadata.cites_passage_at).toBe("12:04");
  expect(st.chunks.some((c: any) => c.text.includes("Another meeting's item"))).toBe(false);
});

t("W52 (action half) one embedding per copied record; uploads never get action items (W56)", async () => {
  withStore();
  const recs = ai.actionRecordsFor(MID, QUEUE, "Test");
  const r = await mem.ingestTrinnexSource({ ...M1, segments: FX.M1_SEGMENTS, actionItems: recs });
  expect(embedCalls.length).toBe(r.chunks + recs.length);
  embedCalls = [];
  const st2 = withStore();
  await mem.ingestTrinnexSource({ ownerEmail: OWNER, sourceId: "00000000-0000-4000-8000-000000000003", sourceKind: "upload", title: "Test-call.vtt", date: MEETING_DATE, category: "General", participants: [], segments: FX.M1_SEGMENTS, actionItems: recs });
  expect(st2.chunks.filter((c: any) => c.metadata.kind === "action_item").length).toBe(0);
});
'''
open(p,'w').write(s)
