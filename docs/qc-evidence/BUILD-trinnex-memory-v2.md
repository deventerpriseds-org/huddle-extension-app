# BUILD — Trinnex memory v2 (work facts, retrieval, digest, action items, queued ingest)

<!--
WHAT:          Build log for docs/qc-evidence/AC-trinnex-memory-v2.md (AC-W1..W57, S-1..S-30, decisions section 7):
               which ACs each chunk covers, the test command and its result, mutation-proof outcomes, and AC deviations.
WHY:           Tier 1 build (stores model output as work facts, names owners); written AS THE BUILD GOES so a reclaimed
               container loses at most one chunk.
SUPERSEDES:    nothing.
SUPERSEDED-BY: nothing -- current.
EVIDENCE:      branch claude/trinnex-rag-autoload-triage-2md7d3; commits named per chunk below; offline tests only
               (no live DB, no model call, no workflow run, no deploy).
-->

THIS REPO IS PUBLIC: every name and sentence in the tests and fixtures is invented.

Status: implemented, mechanism verified offline only. NOT merged, NOT deployed, NOT confirmed live.

## Design choices named by the AC

| AC | Choice | Where |
|---|---|---|
| AC-W6 category storage | ENCODED in the stored predicate as `<category>: <predicate>` (rag_triples has no category column; the shared DDL is not changed for one lane). One SELECT: `SELECT split_part(predicate, ': ', 1) AS category, count(*) FROM rag_triples WHERE agent_id LIKE 'trinnex:%' GROUP BY 1` | `trinnex/work-facts.ts` `encodePredicate` / `decodePredicate` |
| AC-W13 / Q3 speaker | The extractor receives the passage's ORIGINAL label (`speaker_label`), never the mapped name; display resolves through the source's CURRENT speaker map at read time (chunk 2) | `memory.server.ts` facts loop; `work-facts.ts` `displaySpeaker` / `displayFactSubject` |
| AC-W4 wiring | `Deps.extractTriples` in memory.server now points at `extractWorkFactsDetailed` (the WORK extractor); the personal `extractTriples*` functions are untouched and never called from the Trinnex lane | `memory.server.ts` REAL deps |

## Chunk 1 — sections A, B, C (work fact profile, personal path pinned, speaker attribution)

Files:
- `src/features/huddle/lib/rag/triples.server.ts` — personal `SYSTEM` / `SCHEMA` / `HEURISTIC` / request body unchanged. The fetch + parse transport moved into `postResponses()` (shared by both extractors). Added `WORK_FACT_CATEGORIES` (the 18), `WORK_SYSTEM`, `workFactsUserContent` (speaker label + source date + `<passage>` delimiters, a passage tag inside the data is escaped), `workFactsRequestBody` (no `tools` field), `extractWorkFactsDetailed`.
- `src/features/huddle/lib/trinnex/work-facts.ts` (new, pure) — `acceptWorkFact` guard: category in the list (W6) -> caps (W10) -> personal health/family regex backstop (W12, Q5) -> first-person subject ("I", "user", "the speaker") rewritten to the ORIGINAL label (W14) -> a participant / mapped-speaker / owner name that does not appear in the passage is a GUESS and is dropped (W14, S-29) -> object must share a content word with the passage (W10) -> a relative `deadline` gets `(said <source date>)` appended when the model left it out (W8). Plus read-time display helpers.
- `src/features/huddle/lib/trinnex/memory.server.ts` — facts loop passes `{sourceKind, passageKind, speakerLabel, sourceDate}` and runs every fact through `acceptWorkFact`; drop reasons are COUNTED in the ingest log line (`facts_dropped=unsupported:1,...`), never content. Upload transcript passages also store `metadata.speaker_label` (W57).
- `src/features/huddle/lib/trinnex/library-core.ts` — `Segment.speakerLabel` (optional); `turnsFromCues` sets it for a MAPPED cue and no longer merges two different labels mapped to one person (W57).
- Tests: `scripts/trinnex-memory-v2.test.ts` (new), `scripts/fixtures/trinnex-v2/spelling-table.ts` (S-1..S-29 as data), `scripts/fixtures/trinnex-v2/personal-extract-body.golden.json` + its recorder `record-personal-golden.ts` (recorded from the UNCHANGED code at 459bb8a8; `git diff --stat 3f37324d 459bb8a8 -- src/` is empty).
- Live eval (NOT RUN): `scripts/trinnex-work-facts-eval.ts --live` runs S-1..S-29 x3 through the real extractor + the same guard, prints the AC-W7 verdict table. Refuses without `--live` and a key (checked: exit 2).
- `scripts/trinnex-all-suites.sh` — runs every trinnex suite with the right runner.

Existing test fixtures updated to the new contract (facts now need a category and an object supported by the passage, AC-W6/W10): `trinnex-memory.test.ts` IN2 (object echoes the passage's last word), `trinnex-redteam-fixes.test.ts` OWN1 (object "ship on Friday", which the passage says), `trinnex-integration.test.ts` C5 and `verify-trinnex-attack-3.test.ts` VC3b (category added). `trinnex-library.test.ts` L5 expects the new `speakerLabel` on a mapped turn. No assertion was weakened: each test still asserts the same counts.

ACs covered (offline): W1, W2, W3, W4, W5 (passage count; digest/action exclusion lands in chunks 3/4), W6, W8 (deterministic half), W10, W11, W12 (deterministic backstop), W13, W14 (deterministic half), W16 (pure display; search wiring in chunk 2), W51 (request shape), W57, spelling-table offline half (29 rows: request carries label + date; 7 rows with a deterministic guard check: S-1, S-11, S-17, S-19, S-27, S-29, plus W10's unsupported product).
Model-judged rows (W7, W9, W12 prompt half, S-14..S-16, S-20..S-23, S-25, S-26, S-28): live eval only, NOT run.

Test results (chunk 1):
- `npx tsc --noEmit -p .` -> clean.
- `bash scripts/trinnex-all-suites.sh` -> ALL TRINNEX SUITES GREEN (25 files; trinnex-memory-v2 44 pass).
- `bun test scripts/teams-links.test.ts` (also imports library-core) -> 50 pass.

Personal-path note (not a request-body change): `extractTriples` used to THROW if an OK response had a non-JSON body (its `res.json()` was outside any try). The shared transport now returns `bad_output`, so `extractTriples` returns `[]` -- which is what its own contract comment ("any failure is an empty list") and AC-W2 require. Pinned by W2.

### Mutation proofs (chunk 1)

Command shape: `mutate.sh <file> <anchor-file> <replacement-file> "bun test scripts/trinnex-memory-v2.test.ts" "<test name>"`.
Anchors and replacements were files (not shell arguments).

| # | Guard (file) | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m1 | personal SYSTEM (triples.server.ts) | one character `.` -> `!` | W1 personal extractor request bodies are byte-identical | FIRED (control EQUIVALENT) |
| m2 | category check (work-facts.ts) | unknown category coerced to `decision` | W6 a fact with an unknown or missing category is dropped | FIRED (control EQUIVALENT) |
| m3 | support check (work-facts.ts) | line deleted | W10 a fact whose object the passage does not support is dropped | FIRED (control EQUIVALENT) |
| m4 | personal-detail backstop (work-facts.ts) | line deleted | W12 personal health and family details are never stored | FIRED (control EQUIVALENT) |
| m5 | first-person -> label (work-facts.ts) | rewrite deleted | W14 a first-person fact is stored against the label | FIRED (control EQUIVALENT) |
| m6 | guessed-name drop (work-facts.ts) | return deleted | W14 a first-person fact is stored against the label | FIRED (control EQUIVALENT) |
| m7 | relative deadline keeps source date (work-facts.ts) | append deleted | W8 a relative deadline keeps the MEETING date | FIRED (control EQUIVALENT) |
| m8 | label passed to extractor (memory.server.ts) | `speakerLabel: null` | W13 the extractor receives the passage's ORIGINAL speaker label | FIRED (control EQUIVALENT) |
| m9 | passage tag escape (triples.server.ts) | escape removed | W51 the passage is delimited as data | FIRED (control EQUIVALENT) |
| m10 | per-label turns (library-core.ts) | `sameLabel` removed | W57 an uploaded VTT keeps the ORIGINAL label | first run INERT (the fixture never put two labels for one person next to each other); test fixed in commit "W57 test puts two labels ... adjacent"; re-run FIRED (control EQUIVALENT) |
| m11 | REAL deps use the work extractor (memory.server.ts) | import swapped to the personal `extractTriplesDetailed` | W4 a Trinnex ingest sends the WORK prompt | FIRED (control EQUIVALENT) |

(An earlier attempt passed `"FAIL <name>"` as the must-fail pattern and got UNDETERMINED for every row; mutate.sh wants the bare test name. Nothing was banked from that attempt.)

## Chunk 2 — section H (retrieval reads the facts) + Q3 read-time relabel

Commit 79634130.

Files:
- `memory.server.ts` — `searchTrinnex` also runs `searchTrinnexFacts`: rag_triples JOIN rag_chunks ON source_chunk_id, owner-scoped twice (`t.agent_id = c.source || '|' || <owner tag>` AND the passage's `owner_email`), never a digest or action-item passage (`NON_SPEECH_KINDS`), the same source / speaker filters as the passage search, full-text match on an OR of the question's content words (`factQueryText`: only letter/digit words reach `websearch_to_tsquery`), top 5 by rank then confidence. Facts from non-live sources are dropped (AC-W46). Still ONE live lookup per search (over passage AND fact sources). Result gains an optional `facts` array (category, subject, predicate, object, citation); `results` (passages) is unchanged. `citationFor` builds every citation: speaker = ORIGINAL label through the source's CURRENT map (falls back to the ingest-time name when no map came back), `speakerLabel` kept when it differs, `citeAs` "Digest of <title>" / "Action items of <title>" for non-speech records with `speaker` null. Quotes are verbatim windows (`quoteOf`).
- `library.server.ts` — `liveTrinnexSources` selects `speaker_map` in the same single statement; `classifyLiveRows` returns `speakerMaps` (string entries only) for LIVE rows. Additive field.
- `search.ts` — tool description: one ADDITIVE sentence telling the agent how to cite `facts` and `citeAs` records (AC-W48).
- `scripts/trinnex-integration.test.ts` — the fake pool now models the fact join (owner-scoped), so the existing C7 owner-isolation test also exercises fact results. (Its old catalog route matched any SQL containing `LIKE 'trinnex:%'`, including the new fact query.)

ACs covered (offline): W45, W46, W47 (owner scope + speaker filter on facts; the scope gate tests are unchanged and green), W16 (relabel display, 0 extraction calls), W17, W48 (citation fields), W53 (relabel path: 0 model calls besides the search's own query embedding).

Test results: `npx tsc --noEmit -p .` clean; `bash scripts/trinnex-all-suites.sh` ALL TRINNEX SUITES GREEN (trinnex-memory-v2 52 pass).

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m12 | fact owner-tag join (SQL text) | `WHERE true` | W45 | FIRED (control EQUIVALENT) -- note: this pins the SQL TEXT; the behaviour is modelled by the integration fake (C7) |
| m13 | non-live facts dropped | filter removed | W46 | FIRED (control EQUIVALENT) |
| m14 | citation speaker through the current map | ingest-time name only | W16 | FIRED (control EQUIVALENT) |
| m15 | fact subject through the current map | raw subject | W16 | FIRED (control EQUIVALENT) |
| m16 | digest `citeAs` | digest branch removed | W48 | FIRED (control EQUIVALENT) |
| m17 | live lookup returns speaker maps | `set` removed | H-L | FIRED (control EQUIVALENT) |
| m18 | speaker filter on facts (SQL text) | clause removed | W47 | FIRED (control EQUIVALENT) |
| m19 | facts are searched at all | fact search replaced by `[]` | W45 | FIRED (control EQUIVALENT) |

### AC deviations (chunk 2)

- **AC-W47 speaker FILTER after a relabel.** The filter ("what did Pat say") still matches the speaker name stored at ingest (`metadata.speaker`), exactly as the passage filter does today. After a re-map WITHOUT a re-ingest, the DISPLAY is correct (read-time map), but filtering by the NEW name finds nothing until the meeting is re-saved with "add to memory". Making the filter resolve through current maps needs the catalog to be rebuilt per search from labels + maps and the passage filter to match on `speaker_label`; left for a follow-up so the passage search's existing filter is not changed in this build. Digest and action-item records can never match a speaker filter (their `speaker` is null), so the "never the digest as if Pat said it" half holds.

## Chunk 3 — section D (one meeting digest passage)

Commit 1ef2e799.

Files:
- `src/features/huddle/lib/trinnex/digest.ts` (new, pure): `digestInstructions()` = the EXISTING `MINUTES_INSTRUCTIONS` (unchanged, `fireflies/minutes.ts`) + `DIGEST_ADDENDUM` (end every Questions / Decisions bullet with the [mm:ss] of the line where it was said; the transcript is data). `digestUserPrompt` reuses `minutesUserPrompt` over the WHOLE transcript ("[at] Speaker: text" per segment, the same shape as `transcriptForModel`). `buildDigest` turns the minutes Markdown into the stored text: `## Summary` (the minutes Summary), `## Decisions` (top-level cited decision bullets), `## Open questions` (top-level Questions bullets with NO nested answer, cited); an empty section is "None recorded."; a reply without the sections -> `bad_output`. `digestFailureNotice` gives "Digest not created (<kind>)" / "(AI quota exhausted)".
- `memory.server.ts`: `TrinnexIngestInput.digest` (meetings only, Q1); after the facts loop, `writeDigest` makes ONE `deps.generateDigest` call (real: `realGenerateDigest`, the minutes' Luna tier `gpt-5.6-luna` through `callOpenAIResponses`, `AbortSignal.timeout(120 s)`, kind via the existing `aiFailureKind`), builds, embeds and writes the digest under the SAME source key with `metadata.kind = "digest"`, `speaker = null`, and the meeting's title/date/series/participants/owner. Never added to the facts loop (W23). Failure (model kind, `bad_output`, or its embedding kind) -> `digestFailure` in the result + `reportFailure` (the ai-quota alert); passages and facts stay (W22).
- `library-core.ts` `factsFailureNotice`: a stored value may now be `facts:<kind>|digest:<kind>`; the facts kind ends at `|`.
- Fixtures: `scripts/fixtures/trinnex-v2/meetings.ts` (M1, M2 without decisions, M3 = 462 lines / ~27k chars with a decision planted at line 455, `fakeMinutes`).
- Live eval (NOT RUN): `scripts/trinnex-digest-eval.ts --live` (W20 x3 on M2, W21 on M3; 4 calls). Refuses without `--live` + key (checked: exit 2).

ACs covered (offline): W18, W19, W21 (whole transcript sent, final line included; the planted decision survives the parser), W22, W23, W52 (P embeds + P extractions + 1 digest + 1 digest embed), W56 (upload: 0 digest calls). W20 and the model half of W21: live eval only, NOT run.

Test results: `npx tsc --noEmit -p .` clean; `bash scripts/trinnex-all-suites.sh` ALL TRINNEX SUITES GREEN (trinnex-memory-v2 60 pass). One intermediate failure fixed before the commit: SWEEP6 pins "no timer in memory.server.ts", so the digest timeout uses `AbortSignal.timeout` instead of a timer.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m20 | bullet stamp must be a stored line time (digest.ts) | any stamp accepted | W19 | FIRED (control EQUIVALENT) |
| m21 | answered question is not open (digest.ts) | `answered` skip removed | W18b | FIRED (control EQUIVALENT) |
| m22 | meetings only (memory.server.ts) | `sourceKind === "meeting"` removed | W56 | FIRED (control EQUIVALENT) |
| m23 | digest speaker null (memory.server.ts) | speaker "Speaker 1" | W18 | FIRED (control EQUIVALENT) |
| m24 | digest failure raises the quota alert (memory.server.ts) | `reportFailure` removed | W22 | FIRED (control EQUIVALENT) |
| m25 | empty Decisions says "None recorded." (digest.ts) | empty join | W18b | FIRED (control EQUIVALENT) |
| m26 | combined stored kinds parse (library-core.ts) | `split("\|")` removed | W22 | FIRED (control EQUIVALENT) |

### AC deviations (chunk 3)

- **AC-W19 "equal to the `at` of a stored transcript passage".** A passage's `at` is the time of its FIRST line, but a decision is usually said mid-passage, so strict equality would delete most real bullets. Built rule: the bullet's time must equal the time of a stored transcript LINE (a segment, every one of which is inside a stored passage); the bullet keeps that line's own stamp. The citation for a bullet resolves to the passage whose `at` is the nearest at or before it (the same rule AC-W29 uses for action items). An invented time ("(99:99)", or any time that is no line's time) is still removed.
- **Digest names.** The digest's transcript lines carry the speaker as mapped at ingest (the owner's confirmed mapping) or the raw label when unmapped. A later relabel (Q3) changes passage and fact display at read time, but the digest TEXT keeps the names it was written with until the meeting is re-ingested. The digest is cited as "Digest of <title>" and never as a speaker's words, so no statement is attributed through it.

## Chunk 4 — section E (action items copied from the proposals queue), section F (provenance), resumable ingest

Commits ce8c50bf, 7a49425f, 7820c600.

Files:
- `src/features/huddle/lib/trinnex/action-items.ts` (new, pure): `COPY_STATES` (proposed, approved, completed, delegated; Q4: never untriaged / dismissed), `actionRecordsFor(meetingId, queueRows, ownerName)` (the ONE state guard, the metadata-line filter, owner label: the typed assignee for delegated, the owner's display name for Mine), `isMetadataLine` (the triage `METADATA_LABEL` list + "discussion timestamp", values that are only times / "not stated"; used ONLY by the copy: the triage queue's own parsing is unchanged), `actionRecordText` (the Fireflies line verbatim, then "Action item: <title>" when the owner edited it, then "Owner: <label>. State: <state>. Item: <proposal id>"), `citedPassageAt` (nearest passage `at` at or before the line's stamp), `actionsFingerprint` (for the heartbeat re-sync in chunk 5).
- `memory.server.ts`: `syncTrinnexActionItems(meeting, records)` makes memory EXACTLY the records: unchanged texts are kept (no embedding), new/changed are embedded and written (`metadata.kind = "action_item"`, `proposal_id`, `owner_label`, `state`, `at` = the line's stamp, `cites_passage_at`, speaker null, the meeting's title/date/series/participants/owner), stale ones are deleted (facts pointing at them first). Ingest calls it when `input.actionItems` is given (meetings only). Resumable ingest: `resume` (keep what an interrupted run of the same generation stored: no re-embed of a stored passage, no re-extraction of a passage marked `facts_done`, keep an existing digest), `checkpoints` (write the `facts_done` marker; the queue worker sets it on every run), `onProgress` (called after every durable step).
- Tests: `scripts/fixtures/trinnex-v2/fake-store.ts` (stateful fake of rag_chunks / rag_triples with the real dedup rules; unknown SQL throws).

ACs covered (offline): W24, W25, W26 (the sync half; the heartbeat trigger is chunk 5), W27, W28 / S-24, W29, W30, W31, W32, W33 (store + structural: the three `writeChunk` calls all write the `source` from `trinnexSourceKey`), W34 (removal during the digest step), W35 (sweeper takes digest + action records), W38 (ingest half: a run cut off twice still ends with P passages, no passage embedded twice, no duplicate facts, the digest kept on resume), W52 (action half), W56 (uploads: no action records).

Test results: `npx tsc --noEmit -p .` clean; `bash scripts/trinnex-all-suites.sh` ALL TRINNEX SUITES GREEN (trinnex-memory-v2 76 pass).

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m27 | copied states (action-items.ts) | `COPY_STATES` filter removed | W24 | first run INERT: `ownerLabelFor` returned null for non-copied states too, so the two guards masked each other (behaviourally equivalent). Fixed in 7820c600 (ONE state guard); re-run FIRED (control EQUIVALENT). m27b (the other half, before the fix) was INERT for the same reason. |
| m28 | delegated owner = assignee | owner name instead | W25 | FIRED (control EQUIVALENT) |
| m29 | record text unique (owner/state/id) | text = line only | W27 | FIRED (control EQUIVALENT) |
| m30 | metadata line never copied | filter removed | W24 | FIRED (control EQUIVALENT) |
| m31 | cited passage at or BEFORE the stamp | `a > s` removed | W29 | FIRED (control EQUIVALENT) |
| m32 | stale records deleted on sync | `stale = []` | W26 | FIRED (control EQUIVALENT) |
| m33 | unchanged records not re-embedded | `keep` skip removed | W26 | FIRED (control EQUIVALENT) |
| m34 | resumed run skips facts-done passages | skip removed | W38-ingest interrupted | FIRED (control EQUIVALENT) |
| m35 | resumed run skips stored passages | lookup disabled | W38-ingest interrupted | FIRED (control EQUIVALENT) |
| m36 | meetings only | `sourceKind` check removed | W52 (action half) / W56 | FIRED (control EQUIVALENT) |
| m37 | resumed run keeps the digest | `prior?.hasDigest` -> false | W38-ingest interrupted | first run INERT (that test's cut never landed after the digest). New test "a resumed run keeps the digest..." added (7a49425f), which also exposed that the FIRST run of a generation wrote no facts-done markers (fixed: `checkpoints`). m37b re-run FIRED (control EQUIVALENT). |
| m38 | first run writes checkpoints | `checkpoints` ignored | W38-ingest keeps the digest | FIRED (control EQUIVALENT) |

### AC deviations (chunk 4)

- **AC-W29 "text = the Fireflies action line verbatim".** The stored text STARTS with the line verbatim (so the citation quote is a verbatim substring) and then carries the owner, state and item id. A record whose text were the line alone would collapse with any other item with the same line under the passage dedup key (AC-W27's own finding), so both ACs cannot hold literally; W27 wins, W29's quote rule still holds.
- **AC-W27 scenario.** In today's queue two items with the SAME title in one meeting get the SAME proposal id (`proposalId(owner, ref, normTitle)`), so the queue itself cannot hold two such rows. The copy still guarantees distinct records whenever the queue has distinct rows (different ids or owners); proven with two ids.
- **AC-W28 filter scope.** The "Discussion timestamp: (..)" line is filtered from the MEMORY copy only. The proposals queue still shows such a line as an item today; changing the triage parser changes an existing flow and needs the owner's thumbs-up (recorded here as a follow-up, not done).
