// WHAT:          Invented fixture meetings for Trinnex memory v2 tests and the (not-run) live digest eval:
//                M1 (3 unmapped speakers, a decision, an open question), M2 (no decisions), M3 (462 lines, about 29.5k
//                characters, the same size as the meeting that failed inline ingest on 2026-12-01, with a decision
//                planted in the final 5%).
// WHY:           AC-trinnex-memory-v2.md conventions (fixture meetings with `Test-` titles) and AC-W20 / W21 / W38.
// SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      docs/qc-evidence/BUILD-trinnex-memory-v2.md.
// THIS REPO IS PUBLIC: every line is invented. Deterministic (no randomness), so counts are stable.

export interface FixtureSegment {
  text: string;
  speaker: string;
  speakerLabel: string;
  at: string;
}

const mmss = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
const seg = (label: string, sec: number, text: string): FixtureSegment => ({ text, speaker: label, speakerLabel: label, at: mmss(sec) });

export const M1_SEGMENTS: FixtureSegment[] = [
  seg("Speaker 1", 10, "Lee prefers line charts over pie charts for the monthly pack."),
  seg("Speaker 2", 65, "I prefer stacked bars for the board pack."),
  seg("Speaker 3", 150, "Thanks Pat. I'll take the vendor follow-up."),
  seg("Speaker 1", 724, "Okay, decided: we go with option B for the rollout."),
  seg("Speaker 3", 790, "Do we actually know whether the client renews in June?"),
];

export const M2_SEGMENTS: FixtureSegment[] = [
  seg("Speaker 1", 5, "Quick status round today."),
  seg("Speaker 2", 40, "The data migration is about eighty percent done."),
  seg("Speaker 3", 95, "The pilot report is still being drafted."),
  seg("Speaker 1", 130, "Thanks, nothing to decide this week."),
];

const TOPICS = [
  "the connector roadmap",
  "the pilot dashboards",
  "the data migration",
  "the support backlog",
  "the pricing review",
  "the onboarding guide",
  "the vendor contract",
  "the release checklist",
];

/** 462 lines, ~29.5k chars; line 455 (final 5%) plants a decision. */
export function m3Segments(): FixtureSegment[] {
  const out: FixtureSegment[] = [];
  for (let i = 0; i < 462; i++) {
    // Speakers take turns of 8 lines, so the meeting chunks into about 60 passages (AC-W38's size).
    const label = `Speaker ${(Math.floor(i / 8) % 3) + 1}`;
    const topic = TOPICS[i % TOPICS.length];
    const text =
      i === 455
        ? "Final call, decided: we move the Atlas Dashboard launch to the second week of March."
        : `Line ${i}: a short update on ${topic}, nothing blocking yet.`;
    out.push(seg(label, 5 + i * 4, text));
  }
  return out;
}
export const M3_PLANTED_DECISION = "we move the Atlas Dashboard launch to the second week of March";

/** A minutes reply shaped like MINUTES_INSTRUCTIONS asks, for fake-model tests. */
export function fakeMinutes(opts: { decisions?: string[]; questions?: Array<{ q: string; answer?: string }>; summary?: string }): string {
  const dec = opts.decisions?.length ? opts.decisions.map((d) => `- ${d}`).join("\n") : "- None recorded.";
  const qs = opts.questions?.length
    ? opts.questions.map((q) => `- ${q.q}${q.answer ? `\n  - ${q.answer}` : ""}`).join("\n")
    : "- None recorded.";
  return [
    "## Focus",
    "- Meeting theme: Test-planning sync",
    "### Align on the rollout",
    "- Rollout options discussed.",
    "## Summary",
    opts.summary ?? "The team aligned on the rollout.",
    "### Rollout",
    "- Option B chosen.",
    "## Questions",
    qs,
    "## Decisions",
    "### Rollout",
    dec,
    "## Action Items",
    "### Next 2 weeks",
    "- Vendor follow-up. Owner: unassigned [02:30]",
    "### Beyond",
    "- None recorded.",
  ].join("\n");
}
