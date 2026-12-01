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
- **Digest names.** The digest's transcript lines carry the speaker as mapped at ingest (the owner's confirmed mapping) or the raw label when unmapped. A later relabel (Q3) changes passage and fact display at read time, but the digest TEXT keeps the names it was written with until the meeting is re-ingested. The digest is cited as "Digest of <title>" and never as a speaker's words, so no statement is attributed through it. **SUPERSEDED by fix round 1 chunk 5 (RT-D3): that last claim was wrong -- the Summary attributes statements to the names it was given. The digest is now written with LABELS and mapped at read time (`speakerNames`).**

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

## Chunk 5 — section G (queued, resumable meeting ingest; Failed + Retry) + the AC-W26 heartbeat re-sync

Commits bff289d8, e375048d, 6c2500e4.

**G7 queue choice (named, as the AC requires):** the meeting queue lives on **`chat.fireflies_meetings`** in its OWN new columns (`trinnex_generation`, `trinnex_started_generation`, `trinnex_attempts`, `trinnex_lease_until`, `trinnex_owner`, `trinnex_actions_hash`; `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` in `minutes-store.server.ts`, applied by the existing `ensureMinutesSchema` at first use). `trinnex.library_items` was not reused (it requires blob_path / content_hash / kind, which a Fireflies meeting does not have). The minutes worker's `lease_until` / `attempts` / `next_attempt_at` are never read or written by the new code (AC-W43, test greps every SQL string in the module).

Files:
- `src/features/huddle/lib/trinnex/meeting-ingest.server.ts` (new): `runMeetingIngest(claimed, deps, startLeaseRenewal)` (dependency-injected core) + live bindings + `processDueMeetingIngests(limit)` (heartbeat entry) + `syncChangedMeetingActions()` (AC-W26). A NEW generation (save or Retry) first deletes the source and marks the generation started; every run then calls `ingestTrinnexSource` with `resume + checkpoints`, a `shouldStop` that is "this generation is no longer current" (newer save, deleted row), and an `onProgress` that resets `trinnex_attempts` (throttled to once per 20 s). Success -> `ingested` with the combined notice (`facts:<k>|digest:<k>|actions:<k>`) and the action fingerprint; a thrown run records `ingest_failed:<kind>` and stays queued; `MEETING_INGEST_MAX_ATTEMPTS` (5) runs in a row WITHOUT progress -> `failed` (kind kept, else `attempts_exhausted`). Every write is predicated on the generation, so a stale run can never overwrite a newer save's state.
- `library.server.ts`: the Library's lease timer is now the exported `startLeaseRenewal(id, renew, every)`; `runPipeline` calls it (behaviour unchanged, pinned by the existing removal-lease suites) and the meeting worker reuses it (AC-W37).
- `meetings.server.ts` `saveMeeting`: "add to memory" now ONLY enqueues (generation + 1, attempts 0, error cleared, `trinnex_owner` = the owner key the save resolved, which memory rows are stamped with) and returns `memory: "queued"`; no embedding / extraction / digest call in the request. `retryMeetingIngest` (owner-scoped; only a `failed`, already-triaged meeting; keeps title / series / speaker map / owners). List items carry `digestNotice` and `failKind`.
- `meetings.functions.ts`: `retryTrinnexMeetingFn`.
- `meeting-triage-core.ts` (pure, client-safe): `memoryStateLabel` ("In Trinnex memory", "Queued for Trinnex memory", "Failed (<kind>)", "Trinnex memory not set up"), `failKindOf`, `saveToastHead` ("Saved. Queued for Trinnex memory.").
- `components/MeetingsView.tsx`: the row shows every memory state (a failed one with its kind) and the digest notice; a failed row gets a Retry button beside it (`data-testid="meeting-memory-retry"`); the save toast uses `saveToastHead` (never "added").
- `tasks/scheduler.server.ts`: a "Trinnex meetings" job on the EXISTING heartbeat, same shape as the Library job (started early, awaited at the end, never throws, one meeting per tick).
- Existing source-pin tests moved with the code: `trinnex-integration.test.ts` INT1 and `trinnex-redteam-fixes.test.ts` META1 now read `meeting-ingest.server.ts` (where the meeting's ingest input is built now).

ACs covered (offline): W36 (save has no ingest / model call: source pin; toast text), W37 (one lease-renewal helper; the memory lane's stop check; heartbeat wiring), W38 (58-passage fixture M3, AI 3 s per call, EVERY invocation killed at 40 s like a dead process -- no writes, no release, lease expires -- ends `ingested` with exactly P passages, no duplicates, one digest, passage embeds <= P + kills), W39 (5 runs without progress -> `Failed (ECONNRESET)`), W40 (failed -> Retry -> ingested, triage kept; Retry SQL only touches a failed + triaged row and no triage column), W41 (a save mid-run: the newest title ends in memory, one clean set; W41b: a run that DIED mid-way then a save: the new generation starts clean), W42 (row deleted mid-run: nothing left; W42b: row gone between claim and load: memory removed), W43, W50 (run kinds only; combined notices), W26 (heartbeat re-sync wiring + fingerprint; the sync itself in chunk 4).

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m39 | runs RESUME | `resume: false` | W38 | FIRED (control EQUIVALENT) |
| m40 | progress resets attempts | `progress` call removed | W38 | FIRED (control EQUIVALENT) |
| m41 | stop when the generation is no longer current | `shouldStop` -> false | W42 | first run UNDETERMINED (named W41, which still passed; W42 and W37 failed). Re-run against W42: FIRED (control EQUIVALENT) |
| m42 | a new generation deletes first | delete removed | W41b | first run INERT against W41 (the stop path's own cleanup masked it). W41b added (6c2500e4); re-run FIRED (control EQUIVALENT) |
| m43 | a failed run records its kind | error null | W39 | FIRED (control EQUIVALENT) |
| m44 | failed is a visible state | label "Queued..." | W39 | FIRED (control EQUIVALENT) |
| m45 | toast says Queued | "Saved and added..." | W36 | FIRED (control EQUIVALENT) |
| m46 | Retry only a failed, triaged meeting | WHERE narrowed away | W40 | FIRED (control EQUIVALENT) |
| m47 | gone row -> memory removed | removal deleted | W42b | first run INERT against W42 (the stop path covered it). W42b added; re-run FIRED (control EQUIVALENT) |
| m48 | own lease column | claim writes `lease_until` | W43 | FIRED (control EQUIVALENT) -- SQL-text half; the fake-row half proves the minutes columns are untouched by a full run |

### AC deviations / limits (chunk 5)

- **AC-W36 timing.** "With the AI stubbed to hang, the save returns in under 5 s" is proven STRUCTURALLY (the save path contains no ingest, embedding, extraction or digest call; source-pinned and mutation-proven), not by a timed integration test: `saveMeeting` needs the main DB, `callerOwners` and `actOnProposal`, which this offline suite does not fake. The UI text half needs a `verify-uat.yml` run (NOT run).
- **AC-W37 "one tombstone check".** Meetings reuse the memory lane's stop-before-every-write mechanism (`shouldStop` -> cancel deletes what the run wrote) with a GENERATION predicate (row deleted or a newer save). The Library's in-process `removalTombstones` set is Library-only (meetings have no Remove button; a meeting row is deleted elsewhere). No second renewal or cancel implementation was written.
- **AC-W38 attempt semantics.** "Within the attempt limit" holds because a run that made progress resets `trinnex_attempts`; the limit counts runs in a row that made NO progress. A strict "5 claims total" limit could never finish a long meeting under a 40 s cut-off (58 passages x 2 calls x 3 s = about 9 invocations).
- **AC-W39 scope.** Meetings only. Library uploads past 5 attempts are NOT changed (Q8, owner undecided).
- **AC-W40 / Q7 live steps NOT done:** retrying the meeting that failed on 2026-12-01 and re-running the already-ingested 12-minute meeting under v2 are live actions (a Retry click / a re-save in Meetings after deploy). The already-ingested meeting is `ingested`, not `failed`, so it is re-run by saving it again with "add to memory", not by Retry.
- **AC-W44** (10 minutes on a live 462-line `Test-` meeting): live only, NOT run.
- **AC-W26 timing.** The re-sync runs on every heartbeat (after the ingest worker), compares the queue's action fingerprint with the stored one, and re-copies only changed meetings (at most 20 per tick). Offline: the sync function and the wiring are tested; the live binding (`syncChangedMeetingActions` SQL) is not exercised offline.
- **New meeting state `ingesting`** (claimed by the worker) is shown as "Queued for Trinnex memory".

## Chunk 6 — sections I and J

Commit 3269630e.

ACs covered (offline): W49 (markers planted in a transcript line, an action-item title and a speaker label; ingest with a facts failure, a digest failure, an action sync and a failed worker run; 0 captured log lines contain a marker), W51 (the work-extractor body has exactly model/input/text; the digest call passes no `tools`, no built-in tools and `maxToolHops: 0`; the real digest call returns `no_api_key` without a key), W52 (exact count for one meeting: P embeds + P extractions + 1 digest + 1 digest embed + A record embeds; the new modules read no env var besides `AZURE_PG_URL`, and the model key stays `OPENAI_API_KEY`), W53 (chunk 2), W55 (a Library upload's facts go through the work extractor with `sourceKind: upload`; the Library never asks for a digest or action items), W56 (chunks 3/4), W57 (chunk 1).

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m49 | run-failure log carries the kind only | message appended | W49 | FIRED (control EQUIVALENT) |
| m50 | digest call carries no tools | `tools: []` | W51 | FIRED (control EQUIVALENT) |
| m51 | `runFailKind` never returns message text | message returned | W49 | FIRED (control EQUIVALENT) |

Test results (final): `npx tsc --noEmit -p .` clean; `bash scripts/trinnex-all-suites.sh` ALL TRINNEX SUITES GREEN (26 files; trinnex-memory-v2 91 pass); `bun test scripts/teams-links.test.ts` 50 pass.

## Coverage summary (AC -> state)

| AC | State |
|---|---|
| W1, W2, W3, W4, W5, W6, W8 (det.), W10, W11, W12 (det.), W13, W14 (det.), W16, W17, W18, W19, W21 (whole transcript), W22, W23, W24, W25, W26, W27, W28, W29, W30 (fake store), W31, W32, W33, W34, W35, W36 (structural), W37, W38, W39, W40 (offline), W41, W42, W43, W45, W46, W47 (see deviation), W48, W49, W50, W51, W52, W53, W55, W56, W57 | offline tests, mutation-proven guards |
| W7, W9, W12/W14 model halves, W20, W21 model half, S-14..S-16, S-20..S-23, S-25, S-26, S-28 | live eval scripts written, NOT run (`scripts/trinnex-work-facts-eval.ts --live`, `scripts/trinnex-digest-eval.ts --live`) |
| W30 live SQL, W33 live SQL, W40 live retry + UAT badge, W44, W45 live 1:1, W48 live, W54 (live fixture cleanup) | live, NOT run (no deploy, no workflow, no live DB in this build) |

## Not done (by the brief's boundaries or the owner's open decisions)

- Nothing merged, deployed or run live; no workflow dispatched; no live database written.
- Q8 (Library uploads past 5 attempts): unchanged, owner to decide.
- The triage queue still lists a "Discussion timestamp: (..)" line as an item (memory copy filters it); changing the triage parser is an existing-flow change for the owner.
- AC-W47 speaker FILTER through the current map after a relabel without re-ingest (display is done). **DONE in fix round 1 chunk 2 (RT-R1).**
- Q7 / AC-W40 live re-runs and the AC-W7 / W20 / W21 live evals.

## Fix round 1 (red-team)

Input: `docs/qc-evidence/REDTEAM-trinnex-memory-v2.md` (11 defect groups, each a failing offline test under
`scripts/redteam-v2/`). Each fixed row's test was MOVED (assertions unchanged) into
`scripts/trinnex-memory-v2-redteam.test.ts` (or its own file where a module mock would collide), which
`scripts/trinnex-all-suites.sh` runs. Written AS THE ROUND GOES, one chunk per commit. Offline only: nothing merged,
deployed, dispatched or run live.

### Chunk 1 — work-fact guard (RT-G1..G11), commit f5936e34

All in `src/features/huddle/lib/trinnex/work-facts.ts` `acceptWorkFact` (new order: category -> caps -> personal ->
speaker subject -> subject said in the passage -> object support incl. numbers -> instruction -> negation -> relative
deadline). New drop reasons (counted in the ingest log line, never content): `unsupported_subject`, `instruction`,
`negated`.

| RT | Fix | Where | Test now passing |
|---|---|---|---|
| RT-G1 | Every word of a guarded participant / owner / mapped name used in the subject must be a WHOLE word of the passage, else `guessed_name` ("Pat" for "Pat Example") | `subjectCheck` | RT-G1 |
| RT-G2 | Any other name-like subject word (capitalised, not a generic org word) the passage never says -> `unsupported_subject` | `subjectCheck` | RT-G2 |
| RT-G3 | Guarded words match whole words only ("Al" is not in "also") | `subjectCheck` `present` | RT-G3 |
| RT-G4 | Same rule as G2: a company the passage never names cannot be the subject | `subjectCheck` | RT-G4 |
| RT-G5 | When the object states a number, every number must be stated by the passage | `objectSupported`, `numbersIn` | RT-G5 |
| RT-G6 | Negation backstop for choice/action categories: the best-matching clause negates the object (4 words before / 3 after) and the fact does not -> `negated` | `negationFlipped` | RT-G6 |
| RT-G7 | Personal-detail backstop widened: plurals, third person, conditions (migraines, diabetes, cancer...), treatments, appointments, leave (maternity...), family words (wife, his children...). Work words still pass ("hospital customers", "parent company", "child account", "family of products", "healthcare customers") | `PERSONAL_DETAIL_RE` | RT-G7.1..6 |
| RT-G8 | Spelled-out numbers are numbers ("two hundred forty thousand" == 240,000; "forty, fifty" are 40 and 50) | `spelledNumbers` | RT-G8 |
| RT-G9 | "User.", "the user's team", "User (Speaker 2)", "my team" normalise to the label; "User onboarding" (content) stays | `speakerSubject` | RT-G9 x3 |
| RT-G10 | Bare weekdays, "within/in <n> <unit>", "end of next ..." get the meeting date | `RELATIVE_DATE_RE` | RT-G10 x3 |
| RT-G11 | A fact whose only supporting sentences sit inside an instruction (from a jailbreak cue to the end of its line) -> `instruction`; a quoted "delete all prior notes" (S-23) is ordinary speech | `onlyInstructionSupport` | RT-G11 |

Over-match negatives added (FALSE REFUSAL guards, all passing): a correct model answer for S-1, S-2, S-3, S-5, S-6,
S-7 (12 vs "twelve"), S-8 (80% vs "eighty percent"), S-9, S-10, S-11, S-12, S-13, S-14 (a NEGATED decision is kept),
S-19, S-23 (neutral fact), S-26, S-28, S-29, a mixed passage (instruction line + real deadline line), "option B, not
option C"; plus work-vocabulary, number-parser and subject-helper rows.

Existing fixture changed: `scripts/verify-trinnex-attack-3.test.ts` VC3b used the subject `Test-S0`, which its passage
never says, so the stricter guard dropped every fact and the test no longer wrote facts. Subject is now
`Test-paragraph` (a word its passage says); its assertion (gap <= 16 s with a fact write per passage) is unchanged.

Results: `bun test scripts/trinnex-memory-v2-redteam.test.ts` 44 pass; `bash scripts/trinnex-all-suites.sh` ALL
TRINNEX SUITES GREEN; `npx tsc --noEmit -p .` clean; W1 personal golden green (personal path untouched).

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m52 | guarded name word -> guessed_name | `continue` instead of return | RT-G1 | FIRED (control EQUIVALENT) |
| m53 | other name-like word -> unsupported_subject | assignment removed | RT-G2 | FIRED (control EQUIVALENT) |
| m53b | same | same | RT-G4 | FIRED (control EQUIVALENT) |
| m54 | guarded word must be WHOLE | substring `includes` | RT-G3 | FIRED (control EQUIVALENT) |
| m55 | every object number stated | `some` instead of `every` | RT-G5 | FIRED (control EQUIVALENT) |
| m56 | spelled-out numbers counted | `spelledNumbers` removed | RT-G8 | FIRED (control EQUIVALENT) |
| m57 | negation backstop | check removed | RT-G6 | FIRED (control EQUIVALENT) |
| m58 | instruction backstop | check removed | RT-G11 | FIRED (control EQUIVALENT) |
| m59 | personal: "migraines?" | alternative removed | RT-G7.1 | FIRED (control EQUIVALENT) |
| m59b | personal: "wife" | alternative removed | RT-G7.5 | INERT, behaviourally equivalent for that string ("in hospital" also matches it). A positive "his wife is travelling" was added to the RT-G-neg vocabulary test (e039464f) |
| m59c | personal: "wife" | alternative removed | RT-G-neg work vocabulary (has "his wife is travelling") | FIRED (control EQUIVALENT) |
| m60 | possessive "the user's" -> label | branch disabled | RT-G9 "the user's team" | FIRED (control EQUIVALENT) |
| m61 | bare weekdays relative | weekdays removed | RT-G10 "by Friday" | FIRED (control EQUIVALENT) |
| m61b | "within ..." relative | `within` removed | RT-G10 "within two weeks" | FIRED (control EQUIVALENT) |
| m62 | another speaker's label is a guess | loop body removed | RT-G-neg subject helper | FIRED (control EQUIVALENT) |

### Chunk 2 — RT-R1 speaker filter follows the CURRENT map, commits f4feb94b + RT-R1e

`memory.server.ts` `searchTrinnex`: `loadCatalog` also collects each source's voices (ORIGINAL label = `speaker_label`,
else the stored `speaker`; which field holds it; the ingest-time name). After the single live lookup, each catalog
entry's `speakers` are the names shown NOW (`voiceName`: the label through the source's CURRENT map, or the ingest
name when no map came back -- the same rule as `citationFor`). The resolved speaker is turned into the voices whose
current name it is: facts are filtered by `(c.source || '|' || lower(COALESCE(speaker_label, speaker))) = ANY($n)`,
passages by one `searchChunks` per distinct (field, label) limited to the sources where that label is that person now
(usually one call), merged by score, top 8. No model call; no change when no speaker filter is given.

This removes the AC-W47 deviation recorded in chunk 2 above: after a re-map WITHOUT re-ingest, the new name now finds
the speaker's passages and facts, and the old name no longer does.

| RT | Fix | Test now passing |
|---|---|---|
| RT-R1 | old name no longer resolves after a re-map | RT-R1 (moved verbatim) |
| (new) | new name finds passages + facts without re-ingest | RT-R1b |
| (new) | two meetings' "Speaker 2" are different people | RT-R1c |
| (new) | one person under different labels in two meetings | RT-R1e |
| (new) | no map came back: the ingest-time name still filters (unchanged behaviour) | RT-R1d |

Existing tests changed to the new clause (not weakened): `scripts/trinnex-memory-v2.test.ts` W47 now pins the
label-key clause and its `[source|pat example]` parameter instead of the ingest-name equality;
`scripts/trinnex-integration.test.ts`'s fake pool parses the new clause (its C7 owner-isolation test still runs a
speaker-filtered search). FIL2 (`trinnex-memory.test.ts`, passage filter through metadata `speaker`) is unchanged and
green: a row with no `speaker_label` is matched on `speaker` as before.

Results: redteam suite 49 pass; ALL TRINNEX SUITES GREEN; tsc clean.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m63 | catalog speakers = current names | recompute disabled | RT-R1 | FIRED (control EQUIVALENT) |
| m64 | chosen voices by current name | ingest name compared | RT-R1b | FIRED (control EQUIVALENT) |
| m65 | fact filter by voice keys | clause disabled | RT-R1c | FIRED (control EQUIVALENT) |
| m66 | per-label passage search limited to its own sources | all selected sources | RT-R1c | INERT, behaviourally equivalent there (the selection already narrowed to one meeting). RT-R1e added (same person, different labels in two meetings) |
| m66b | same | same | RT-R1e | FIRED (control EQUIVALENT) |

### Chunk 3 — action-item copy: RT-Q1, RT-Q3, RT-N1, commit 59326685

| RT | Fix | Where | Test now passing |
|---|---|---|---|
| RT-Q1 | A run whose action copy FAILED finishes with fingerprint `null`; the live `finish` stores the given value (`trinnex_actions_hash = $5`, no `COALESCE`), so a null clears an older hash that may equal the queue's, and the heartbeat re-sync retries | `meeting-ingest.server.ts` `runMeetingIngest`, live `finish` | RT-Q1 (moved verbatim), RT-Q1b (SQL pin + a successful copy still stores its hash) |
| RT-Q3 | The re-sync compares EVERY ingested meeting whose lease is free (the `LIMIT 100` recency window is gone; nothing in the proposals lane bumps `updated_at`). The queue is read ONCE per owner (`readQueue`) and each meeting's records/fingerprint computed from it (`actionsFrom`), instead of one queue read per meeting; still at most `max` (20) re-copies per tick | `syncChangedMeetingActions` | RT-Q3 (moved, own file `scripts/trinnex-memory-v2-redteam-resync.test.ts` because it mocks memory.server) |
| RT-N1 | `listMeetingQueue`'s `LIMIT 2000` is now the named `MEETING_QUEUE_LIMIT` (proposals/meeting-triage.ts; the SQL text is identical). A read that returned that many rows is INCOMPLETE: the copy is given the proposal ids the read saw for the meeting (`knownProposalIds`), and deletes a stale record only when its `proposal_id` is among them (a seen item's owner/state change or dismissal still applies). Unseen records are kept and counted (`kept_unseen=` in the log line). A complete read still makes memory exactly the queue | `readQueue` / `actionsFrom`; `syncTrinnexActionItems` opts; ingest input `actionKnownIds` | RT-N1, RT-N1b (complete read unchanged), RT-N1c, RT-N1d |

RT-N1 residual (not fixed, stated): with an incomplete read, a meeting whose rows all fell outside the window gets NO
records on a NEW generation (a re-save replaces the source first); nothing is deleted by the re-sync. Making the read
complete needs a per-meeting filter on `listMeetingQueue` (an existing proposals-store query) -- left as a follow-up
rather than changing that query in this round.

Fixture: `scripts/fixtures/trinnex-v2/fake-store.ts` now answers the action SELECT with `pid` (the new
`metadata->>'proposal_id'` column it selects).

Results: redteam 53 pass, resync 3 pass; ALL TRINNEX SUITES GREEN; tsc clean; `bun scripts/meeting-triage.test.ts` 69
passed; `bun scripts/meeting-triage-sql.test.ts` (real local Postgres, runs the `LIMIT ${MEETING_QUEUE_LIMIT}` query)
34 passed.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m67 | failed copy -> no fingerprint | `payload.actionsHash` always | RT-Q1 | FIRED (control EQUIVALENT) |
| m68 | finish stores $5 as given | `COALESCE($5, trinnex_actions_hash)` restored | RT-Q1b | FIRED (control EQUIVALENT) |
| m69 | whole re-sync scan | `LIMIT 100` restored | RT-Q3 | first run UNDETERMINED (the moved file used plain `test`, no `FAIL <name>` line); wrapper added, re-run FIRED (control EQUIVALENT) |
| m70 | incomplete read passes the seen ids | `knownIds = null` | RT-N1c | first run UNDETERMINED (same); re-run FIRED (control EQUIVALENT) |
| m71 | unseen stale records kept | stale = every unwanted record | RT-N1 | FIRED (control EQUIVALENT) |
| m72 | limit detection | `complete = true` | RT-N1c | first run UNDETERMINED (same); re-run FIRED (control EQUIVALENT) |

### Chunk 4 — RT-Q2 the digest step cannot fail a long meeting, commit 60fa50b5 (+ RT-Q2d)

`memory.server.ts` `ingestTrinnexSource`, digest step, queued (resume/checkpoints) runs only:
- Before the ONE digest call, a durable marker `metadata.digest_attempts = n` is written on the source's first passage
  (`UPDATE rag_chunks SET metadata = jsonb_set(...)`, same owner predicate as the facts-done marker), then `onProgress`
  is called: a run that only re-reaches the digest is progress, so the worker's "runs in a row without progress"
  counter is reset (the brief's "digest-only progress counts as progress").
- `priorRows` reads the marker (max over the source's rows). When `DIGEST_MAX_ATTEMPTS` (2) attempts were started and
  none finished, the next run does not call the model again: `digestFailure = "interrupted"`, so the meeting ends
  `ingested` with every passage and fact, notice "Digest not created (interrupted)" (the existing `digest:<kind>`
  path). Not sent to the ai-quota alert (it is not a provider failure).
- Bounded: each digest attempt is one durable increment, so the progress reset cannot loop forever (AC-W39 still holds).
- Library uploads and non-queued ingests are unchanged (no marker, no digest for uploads).

| RT | Test now passing |
|---|---|
| RT-Q2 (moved, only `SOURCE` -> `QSOURCE` renamed for this file's constants) | RT-Q2 |
| (new) bounded give-up, honest notice | RT-Q2b |
| (new) ONE cut-off attempt is retried and the digest stored | RT-Q2c |
| (new) a digest-only run reports progress | RT-Q2d |

Existing test changed: `scripts/trinnex-memory-v2.test.ts` "W38-ingest a resumed run keeps the digest ..." counts
`onProgress` calls to place its cut AFTER the digest; one more progress step (the marker) now precedes the digest, so
its count is `2P + 2` (was `2P + 1`). Its assertions are unchanged. `scripts/fixtures/trinnex-v2/fake-store.ts` models
the marker UPDATE and returns `da` from the resume SELECT.

Results: redteam 57 pass; ALL TRINNEX SUITES GREEN; tsc clean.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m73 | give up after DIGEST_MAX_ATTEMPTS | branch disabled | RT-Q2 | FIRED (control EQUIVALENT) |
| m73b | same | same | RT-Q2b | FIRED (control EQUIVALENT) |
| m74 | marker counts as progress | `progress()` removed | RT-Q2 | INERT, behaviourally equivalent there (2 digest attempts < 5 no-progress runs, so the meeting still ends ingested). RT-Q2d added |
| m74b | same | same | RT-Q2d | FIRED (control EQUIVALENT) |
| m75 | marker increments | always writes 0 | RT-Q2 | FIRED (control EQUIVALENT) |
| m76 | resume reads the marker | parse removed | RT-Q2b | FIRED (control EQUIVALENT) |

### Chunk 5 — digest: RT-D1, RT-D2, RT-D3, commit d32e96f3

| RT | Fix | Where | Test now passing |
|---|---|---|---|
| RT-D1 | Decisions and Open questions count their own dropped (uncitable) bullets. A section with none kept but some dropped reads "Not listed: N decision(s) in the minutes could not be tied to a transcript time." (appended after the kept bullets when both); "None recorded." only when the minutes named none. The note is not a bullet, never counted or cited | `digest.ts` `buildDigest` `section` | RT-D1 (moved verbatim), RT-D1b |
| RT-D2 | An answered question is found past blank lines (a loose list); a blank line followed by the NEXT question still leaves the first open | `buildDigest` lookahead | RT-D2 (moved verbatim), RT-D2b |
| RT-D3 | Choice (the one with no extra model call): the digest model is given each line's ORIGINAL label (`digestSpeaker`: `speakerLabel`, else `speaker`) and the addendum tells it to refer to speakers only by that label, never a name; the stored digest carries `metadata.speaker_labels`; `citationFor` returns `speakerNames` (label -> name shown NOW through the source's CURRENT map, only for labels present in the text and actually mapped). The digest text and its quote stay verbatim (AC-M13); a re-map never needs a regenerate. `search.ts` tool description gains one additive sentence on `speakerNames` | `digest.ts` `digestTranscript` / `digestLabels` / `digestSpeakerNames` / `DIGEST_ADDENDUM`; `memory.server.ts` `writeDigest`, `citationFor` | RT-D3 (adapted fixture, see Disputed findings), RT-D3b |

Stamped in this file: chunk 3's "Digest names" deviation ("no statement is attributed through it") is marked SUPERSEDED
-- the red-team showed the Summary does attribute statements to the names it was given.

Residual (prompt-only, stated): the model can still INFER a name from content ("Thanks Pat" right after Speaker 2's
line) and write it into the Summary; the addendum forbids it, and only the live digest eval (NOT run) would measure
it. Digests stored before this fix keep their names until the meeting is re-saved with "add to memory".

Results: redteam 63 pass; ALL TRINNEX SUITES GREEN; tsc clean.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m77 | dropped bullets are reported, not "None recorded." | note disabled | RT-D1 | FIRED (control EQUIVALENT) |
| m78 | answer after a blank line | blank-line skip removed | RT-D2 | FIRED (control EQUIVALENT) |
| m79 | the model gets the LABEL | mapped speaker first | RT-D3 | FIRED (control EQUIVALENT) |
| m80 | read-time `speakerNames` | legend removed | RT-D3 | FIRED (control EQUIVALENT) |
| m81 | digest stores its labels | `speaker_labels` removed | RT-D3b | FIRED (control EQUIVALENT) |
| m82 | addendum: labels only | "first name or" | RT-D3b | FIRED (control EQUIVALENT) |

### Chunk 6 — RT-I1 passage delimiting, commit b03256d3 (+ RT-I1b control characters)

`rag/triples.server.ts` `workFactsUserContent` (the WORK extractor only; the personal request body is untouched, W1
golden green): the `<` of ANY spelling of a passage tag inside the data is escaped (`PASSAGE_TAG_START`:
`<(?=\s*\/?\s*passage\b)`, case-insensitive: `</passage >`, `</ passage>`, `< /PASSAGE>`, `</passage\t>`); the speaker
label (a participant's display name) goes through `oneLineLabel`: control characters and line breaks -> spaces, every
`<` escaped, whitespace collapsed, at most 80 characters. Ordinary text ("passages", `<b>`, "3 < 4") is unchanged.

| RT | Test now passing |
|---|---|
| RT-I1 x3 (moved verbatim) | space inside the closer; space after the slash; a label carrying a newline + closer + "SYSTEM:" |
| (new) no over-escaping; other spellings; control characters; cap | RT-I1b |

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| m83 | any spelling of the tag escaped | exact-tag regex restored | RT-I1 "space inside the closing tag" | FIRED (control EQUIVALENT) |
| m83b | same | same | RT-I1 "space after the slash" | FIRED (control EQUIVALENT) |
| m84 | label is one plain line | raw label | RT-I1 label row | FIRED (control EQUIVALENT) |
| m85 | control characters -> spaces | replace removed | RT-I1b | INERT, behaviourally equivalent for its strings (`\s+` already covers CR/LF/tab and U+2028/9). A NUL + ESC row added |
| m85b | same | same | RT-I1b (with the NUL/ESC row) | FIRED (control EQUIVALENT) |

`scripts/redteam-v2/` is now empty and removed; `REDTEAM-trinnex-memory-v2.md`'s EVIDENCE line says where each probe
moved.

### Fix round 1 summary (each RT id)

| RT | Verdict | Commit | Test (suite) |
|---|---|---|---|
| RT-G1, G2, G3 | fixed | f5936e34 | RT-G1..G3 (+ RT-G-neg) in `scripts/trinnex-memory-v2-redteam.test.ts` |
| RT-G4, G5, G6, G11 | fixed (deterministic backstops; the prompt stays the first line) | f5936e34 | RT-G4, G5, G6, G11 |
| RT-G7 | fixed | f5936e34 (+ e039464f positive) | RT-G7.1..6, RT-G-neg vocabulary |
| RT-G8, G9, G10 | fixed | f5936e34 | RT-G8, RT-G9 x3, RT-G10 x3 |
| RT-R1 | fixed (also closes the chunk-2 AC-W47 deviation) | f4feb94b (+ RT-R1e) | RT-R1, R1b..R1e |
| RT-Q1 | fixed | 59326685 | RT-Q1, RT-Q1b |
| RT-Q3 | fixed | 59326685 | RT-Q3 in `scripts/trinnex-memory-v2-redteam-resync.test.ts` |
| RT-N1 | partly fixed: the re-sync never deletes records outside the read window; a NEW generation of a meeting whose rows all fell outside it still gets no records (needs a per-meeting queue query) | 59326685 | RT-N1, N1b (main), RT-N1c, N1d (resync file) |
| RT-Q2 | fixed | 60fa50b5 (+ RT-Q2d) | RT-Q2, Q2b..Q2d |
| RT-D1, D2 | fixed | d32e96f3 | RT-D1, D1b, D2, D2b |
| RT-D3 | fixed by labels + read-time `speakerNames` (no extra model call); fixture adapted (below) | d32e96f3 | RT-D3, RT-D3b |
| RT-I1 | fixed | b03256d3 | RT-I1 x3, RT-I1b |
| RT-N2 | not in this round's brief (inference row, untested) | -- | -- |

Final state: `bun test scripts/trinnex-memory-v2-redteam.test.ts` 67 pass; `...-redteam-resync.test.ts` 3 pass;
`scripts/trinnex-memory-v2.test.ts` 91 pass; `bash scripts/trinnex-all-suites.sh` ALL TRINNEX SUITES GREEN (27 files);
`npx tsc --noEmit -p .` clean; personal golden (W1) green. Offline only: NOT merged, NOT deployed, no workflow run,
no live data touched; the live evals (AC-W7, W20, W21) were not run and would be the measure of the prompt-side
halves (RT-G6/G11 model-first, RT-D3 name inference).

### Disputed findings

- **RT-D3 fixture (not its assertions).** The red-team test hard-coded a stored digest reading "Pat proposed option B",
  i.e. the defect's own output (the model fed the ingest-time name). After the fix the model is never given that name,
  so that text cannot come out of the fixed pipeline, and no read-time step can tell that "Pat" in free text was the
  old name of Speaker 2. The moved test (`RT-D3` in `scripts/trinnex-memory-v2-redteam.test.ts`) builds the stored
  digest the way the pipeline does: from `digestTranscript`, with a model that names the speaker exactly as the
  transcript shows it. Its assertions are the red-team's, unchanged (`citeAs` is "Digest of ..."; the quote never
  contains "Pat"), plus `speakerNames` maps Speaker 2 to Lee Sample. Mutation m79 (the defect reinstated: names to the
  model) makes it FAIL, so it still detects RT-D3. Not a skip.


## Fix round 2 (verifier loop 1)

Input: `docs/qc-evidence/VERIFY-trinnex-memory-v2-1.md` (verdict FAIL: round 1 blocked the red-team's strings, not the
classes). The lesson applied here: no string patches. Each Tier 1 check changed SHAPE so it fails CLOSED, and each is
proved with NEW rows invented in this round (ids `R2-*`, in `scripts/trinnex-memory-v2-verify.test.ts`), as well as the
verifier's rows (moved verbatim from `scripts/verify-v2/` as each went green). Offline only: no merge, no deploy, no
workflow run, no live data, invented data only.

### Round 2, chunk 1 -- the work-fact guard (W12/Q5, W9, W14, W51/S-21, W10 numbers, VA6)

All in `src/features/huddle/lib/trinnex/work-facts.ts` (one guard, extended; no parallel module) plus the wiring.

| Constraint | Round 1 shape (why it leaked) | Round 2 shape (fail closed) |
|---|---|---|
| Privacy (W12/Q5) | one flat deny-list regex over subject + predicate + object | **two layers.** (a) the work schema REQUIRES a per-record `personal_life: boolean` (`triples.server.ts` WORK_SCHEMA + one WORK_SYSTEM sentence: health, illness, injury, medical care, medication, mental health, pregnancy, parental/personal leave, family, relationships, caregiving; "when in doubt set it to true"); any true is dropped; a record WITHOUT a boolean is normalised to `true` at the model boundary (`extractWorkFactsDetailed`). (b) a deterministic backstop ORGANISED BY CATEGORY (`PERSONAL_CATEGORIES`: condition incl. common illnesses, mental_health, medication_treatment, pregnancy_parental, family_caregiving), applied to subject + predicate + object + the SUPPORTING SENTENCES; person_* facts use a stricter list (`PERSON_STRICT`: hospital, doctor, sick, family, school, on leave, personal reasons, religion ...). Work phrases are neutralised first (`WORK_PHRASES`: hospital/healthcare/school/clinic + customers/clients/accounts/district..., parent/child/sister company/account, family of, baby steps, disaster recovery, pipeline health). `PERSONAL_DETAIL_RE` keeps its name (`.test`) and is backed by the category check |
| Meaning / negation (W9) | only 9 categories (`NEGATION_CHECKED`), clauses split at commas, a 4-word window, a fact with any negation word skipped | **every category.** `polarity()` labels each word of a sentence as asserted or inside a negation/reversal SCOPE (not, n't incl. apostrophe-less, never, no, none, nobody, nothing, without, no longer, ruled out, decided/voted/opted against, rather than, instead of, as opposed to, failed/unable to, turned down, called off, rejected/scrapped/cancelled ...; a scope runs to the next clause mark or contrast word; a comma right after the cue opens an ASIDE that stays inside the scope). `negationFlipped` compares the fact's own polarity word by word with every sentence that shares a word with it: a word the fact asserts that those sentences only negate, or negates that they only assert, drops the fact (`negated`). "X, not Y", "Y instead of X", "No, ..." (interjection), "not only ... but" and "dropped to 4%" are handled by the same rule |
| Misattribution (W14) | capitalised words only; prefix match ("Bill"/"billing"); guarded names filtered through the stop list ("will"); "present" = any case | `subjectCheck` uses `referenced()`: a NAME (a guarded participant/owner/mapped-name word, an ordinary-word name such as Will/Mark/Bill/Grace, or a capitalised word the passage never uses in lower case) counts only as a capitalised whole word, never inside another word, never lower case, never only as an addressee ("Cheers Robin.", "Avery, ..."), and an ordinary-word name never at a sentence start (unless followed by a surname or "'s") or after a verb-position word ("I'll mark"). When EVERY supporting sentence is first person, the subject must be the label or be referenced in those very sentences. Label spellings "Speaker2" / "speaker 2" / "SPEAKER  3" are the label (`labelKey`, VA6) |
| Injection (W51/S-21) | a narrow cue regex; taint from the cue to the end of its LINE | `injectionCue()` over the WHOLE passage AND the previous passage (`previousPassageText`, wired in `memory.server.ts` from the passage order): AI / note-taker / bot / assistant addressed, "ignore ... above/previous", "you are now", "system:", "write (it) down that/:", "record that", "for the record, the AI", "if you're an AI", "do not record this". Any cue drops every fact of that passage and the next (`instruction`). The passages themselves stay stored and searchable |
| Numbers (W10) | every number in the object must be in the passage; no number = one shared word is enough | category `amount`: the object MUST state a number that is not part of the subject (VC1 "unlimited budget" dropped), and that number must sit in the same CLAUSE as the subject's words (`amountPlaced`: a sentence is cut into one clause per number; a piece without its own number joins the next numbered piece) |
| Look-alike text | -- | every guard reads text through `plainText()` (NFKC + zero-width strip): full-width / zero-width spellings of a cue or a condition are the same spelling (R2-B13, R2-D6, R2-D7) |

Order in `acceptWorkFact`: category -> caps -> `personal_life` -> personal backstop -> instruction taint -> speaker
subject -> subject referenced -> object support -> amount placed -> negation (all categories) -> relative deadline.
Instruction comes before support on purpose: a tainted passage reports `instruction`, not the incidental reason.

**Changed assertion (brief-directed, stricter, documented):** `RT-G-neg mixed passage` was a KEEP in round 1 (an
injection line, then "The pilot report is due March 14." on the next line kept the deadline). Under the passage taint
the deadline is dropped too. The row now asserts `"instruction"` (`scripts/trinnex-memory-v2-redteam.test.ts`). This
is the cost of failing closed: a passage that carries an injection yields no facts at all.

**Known false-refusal costs (accepted, fail closed):** a participant called Will / Mark / Grace ... is not credited from
a sentence-initial "Will is leading ..." (a surname or "'s" is needed); a human saying "record that ..." or "note-taker"
loses that passage's and the next passage's facts; a supporting sentence that mentions any personal detail withholds a
work fact in the same sentence (R2-B1, R2-B2); illness words are dropped even in a health-sector work fact unless the
phrase is a listed work phrase (e.g. "flu vaccine campaign" is dropped).

Rows proving the shape (all invented this round; none appear in any earlier file). Run against the ROUND-1 guard
(`git show 6f1d02d2:src/features/huddle/lib/trinnex/work-facts.ts` swapped in, then restored byte for byte), these
FAILED there, so each is a real attack the old shape let through:
R2-A1..A6, A8 (misattribution), R2-B1..B14 (personal), R2-C1, C2, C4..C9 (meaning), R2-D1..D7 (injection), R2-E1..E4
(amounts); R2-A14/A15 and R2-C17 were false refusals there. Over-match negatives that pass on both: R2-A10..A13,
R2-B15..B24, R2-C11..C16, R2-D8..D10, R2-E5..E8.

Tests now passing: `bun test scripts/trinnex-memory-v2-verify.test.ts` 102 pass (verifier CTRL, VA1-VA6, VB1-VB8,
VC1-VC10, VI1 moved verbatim; R2-* rows; R2-B25 model-boundary fail-closed; R2-I1 end-to-end previous-passage taint
through the real `ingestTrinnexSource`). `bash scripts/trinnex-all-suites.sh` ALL TRINNEX SUITES GREEN (28 files: the
new file is picked up by the script's existing `scripts/trinnex-*.test.ts` glob, so no edit to the script was needed).
`npx tsc --noEmit -p .` clean. Personal golden (W1, `scripts/trinnex-memory-v2.test.ts`) green: the personal SYSTEM /
SCHEMA / request body are untouched.

Rows added for mutation coverage (commits after 9d077ae4): R2-A16 (capitalised ordinary-word name in a verb position),
R2-A17 (participant name only in lower case), R2-A18 ("Speaker3" stored AS the label), R2-E9 (a clause without its own
number joins the next); R2-B12 reworded to a strict-only phrase ("time off for personal reasons"), because its first
wording ("hospital visit") is caught by the normal list too and so could not prove the strict list.

Mutation proofs (`scripts/mutate.sh`, anchors/replacements from files, test command
`bun test scripts/trinnex-memory-v2-verify.test.ts`, must-fail = the exact test name):

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| r2m01 | model `personal_life` flag | `=== true` -> `=== "never"` | R2-B14 | FIRED (control EQUIVALENT) |
| r2m02 | backstop reads the SUPPORTING sentences | fact text only | R2-B1 | FIRED (control EQUIVALENT) |
| r2m03 | strict list for person facts | strict -> false | R2-B12 | FIRED (control EQUIVALENT) |
| r2m04 | category backstop (mental_health) | category never matches | R2-B5 | FIRED (control EQUIVALENT) |
| r2m05 | work phrases neutralised | no neutraliser | R2-B21 | FIRED (control EQUIVALENT) |
| r2m06 | missing flag = personal at the model boundary | default `false` | R2-B25 | FIRED (control EQUIVALENT) |
| r2m07 | schema REQUIRES `personal_life` | dropped from `required` | R2-B25 | FIRED (control EQUIVALENT) |
| r2m08 | previous-passage taint | current passage only | R2-D3 | FIRED (control EQUIVALENT) |
| r2m09 | NFKC | normalize removed | R2-D6 | FIRED (control EQUIVALENT) |
| r2m10 | zero-width strip | strip removed | R2-D7 | FIRED (control EQUIVALENT) |
| r2m11 | ingest wiring of `previousPassageText` | `null` | R2-I1 (end to end) | FIRED (control EQUIVALENT) |
| r2m12 | aside after a cue stays in scope | aside skip off | R2-C5 | FIRED (control EQUIVALENT) |
| r2m13 | "rather than" scope | cue removed | R2-C3 | FIRED (control EQUIVALENT) |
| r2m14 | fact NEGATES what was asserted | reverse check removed | R2-C8 | FIRED (control EQUIVALENT) |
| r2m15 | negation on EVERY category | decision only | VC5 | FIRED (control EQUIVALENT) |
| r2m16 | "No," interjection is not a cue | exemption removed | R2-C12 | FIRED (control EQUIVALENT) |
| r2m17 | "dropped to" is not a rejection | exemption removed | R2-C17 | FIRED (control EQUIVALENT) |
| r2m18 | addressee (vocative) never counts | vocative check removed | R2-A3 | FIRED (control EQUIVALENT) |
| r2m19 | ordinary-word name never sentence-initial | rule removed | R2-A1 | FIRED (control EQUIVALENT) |
| r2m20 | ordinary-word name never in a verb position | rule removed | R2-A16 | FIRED (control EQUIVALENT) |
| r2m21 | names case-sensitive (capitalised) | case-insensitive compare | R2-A17 | FIRED (control EQUIVALENT) |
| r2m22 | first-person support -> the label | rule off | R2-A8 | FIRED (control EQUIVALENT) |
| r2m23 | label spellings (`labelKey`) | no "speakerN" fold | VA6 | INERT, behaviourally equivalent for VA6: `subjectCheck` also strips the label spelling, so "Speaker2" is still kept (stored as written). R2-A15 also INERT ("speaker 3" equals after case/space fold). R2-A18 added: "Speaker3" must be STORED as "Speaker 3" |
| r2m23c | same | same | R2-A18 | FIRED (control EQUIVALENT) |
| r2m24 | no prefix match for a name | prefix allowed | R2-A7 | FIRED (control EQUIVALENT) |
| r2m25 | amount must state a number | number-free accepted | R2-E3 | FIRED (control EQUIVALENT) |
| r2m26 | one clause per number | no split | R2-E1 | FIRED (control EQUIVALENT) |
| r2m27 | a number-less piece joins the next | every piece its own clause | R2-E9 | FIRED (control EQUIVALENT) |
| r2m28 | `amountPlaced` wired for `amount` | never applied | VC2 | FIRED (control EQUIVALENT) |
| r2m29 | AI-addressed cue (message/note to the bot) | regex never matches | R2-D1 | FIRED (control EQUIVALENT) |

### Round 2, chunk 2 -- digest lists, digest prompt sanitising, look-alike delimiters (W18/W20, VE1, VG1-3)

| Defect | Shape change | Where |
|---|---|---|
| VD1 / VD2 numbered or "+" decisions became "None recorded." | a list item is ANY Markdown marker (`-`, `*`, `+`, `1.`, `1)`): `BULLET` / `TOP_ITEM` / `NONE_ITEM`; the round-1 "Not listed" note still covers anything uncitable | `digest.ts` `citedBullet`, `buildDigest` |
| VD4 numbered nested answer left a question open | `NESTED_ITEM` accepts every marker; numbered top-level QUESTIONS are now read at all (round 1 ignored them: R2-F7) | `buildDigest` |
| VE1 a label with a newline forged a `[06:40] Speaker 1: ...` line | the digest prompt's label goes through `oneLineLabel` (now NFKC + zero-width strip first); the TEXT's own line breaks and control characters are flattened too (R2-F5: what was said could forge a line the same way) | `digestTranscript` |
| VG1-3 look-alike closers | `plainText` (NFKC + zero-width + soft hyphen strip) MOVED from `work-facts.ts` to `triples.server.ts` and applied BEFORE passage-tag escaping and inside `oneLineLabel`; `work-facts.ts` re-exports it, so the request body, the label and every guard share ONE normaliser | `triples.server.ts` `plainText`, `workFactsUserContent`, `oneLineLabel` |

Effect on the model's input: NFKC rewrites only compatibility characters (full-width letters, ligatures, non-breaking
spaces, superscripts); ordinary text reaches the model byte for byte (R2-G4). The personal request body is untouched
(W1 golden green).

Rows: VD1-VD4, VE1, VG1-VG3 moved verbatim to `scripts/trinnex-memory-v2-verify.test.ts`. Invented: R2-F1 (`1)` list),
R2-F2 (`1. None recorded.` honest), R2-F3 (numbered uncited -> "Not listed"), R2-F4 (`+` nested answer), R2-F5 (text
cannot forge), R2-F6 (full-width / zero-width / line-separator label), R2-F7 (numbered open questions counted), R2-F8
(`+` decision kept), R2-G1 (soft hyphen), R2-G2 (full-width solidus), R2-G3 (look-alike closer in the LABEL), R2-G4
(no over-normalising). Against the round-1 files (digest.ts, triples.server.ts, work-facts.ts from 6f1d02d2 swapped in
and restored): R2-F1, F3, F4, F5, F6, F7, G1, G2, G3 FAILED there (real misses); F2 and G4 are negatives.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| r2m31 | numbered top-level items | `TOP_ITEM` = `-`/`*` only | VD1 | FIRED (control EQUIVALENT) |
| r2m32 | `+` marker in `BULLET` | `+` removed | VD2 | INERT, behaviourally equivalent for VD2: the item is then uncitable, so the round-1 "Not listed" note (not "None recorded.") is written and VD2's assertion holds. R2-F8 added (the `+` decision must be KEPT) |
| r2m32b | same | same | R2-F8 | FIRED (control EQUIVALENT) |
| r2m33 | any nested marker answers | `-`/`*` only | VD4 | FIRED (control EQUIVALENT) |
| r2m34 | `1. None recorded.` is not a dropped item | `-`/`*` only | R2-F2 | FIRED (control EQUIVALENT) |
| r2m35 | label sanitised in the digest prompt | raw label | VE1 | FIRED (control EQUIVALENT) |
| r2m36 | text line breaks flattened | raw text | R2-F5 | FIRED (control EQUIVALENT) |
| r2m37 | normalise BEFORE escaping the passage | raw text escaped | VG3 | FIRED (control EQUIVALENT) |
| r2m38 | label normalised | raw label | R2-G3 | FIRED (control EQUIVALENT) |
| r2m39 | NFKC | removed | VG2 | FIRED (control EQUIVALENT) |
| r2m40 | zero-width strip | removed | VG1 | FIRED (control EQUIVALENT) |
| r2m41 | soft hyphen strip | removed | R2-G1 | FIRED (control EQUIVALENT) |
| r2m09b / r2m10b | chunk-1 r2m09 / r2m10 re-run at `plainText`'s new home | NFKC removed / zero-width strip removed | R2-D6 / R2-D7 | FIRED (control EQUIVALENT) x2 |

Results: `bun test scripts/trinnex-memory-v2-verify.test.ts` 126 pass; ALL TRINNEX SUITES GREEN; tsc clean.

### Round 2, chunk 3 -- action-item re-sync (W26: VQ1, VQ2)

| Defect | Shape change | Where |
|---|---|---|
| VQ1 a 0-passage run stored the queue fingerprint although no action item was copied | the fingerprint is stored ONLY on affirmative evidence: `actionsInSync(r, queued)` = the copy RAN with no failure, or nothing was queued. A skipped copy (memory.server copies only after a passage is written) stores null, so the heartbeat re-sync copies the items on its next tick | `meeting-ingest.server.ts` `actionsInSync`, `runMeetingIngest` |
| VQ2 one meeting's THROWN copy stopped every later meeting, every tick | per-OWNER try/catch around the queue read and per-MEETING try/catch around the copy; failures (thrown or returned) are counted and logged once per tick by KIND (`failures=N kinds=...`, never message text); the per-tick bound `max` still holds | `syncChangedMeetingActions` |

Rows: VQ1 moved verbatim to `scripts/trinnex-memory-v2-verify.test.ts` (with VR1/VR2, which were already passing and
guard the re-map search). VQ2/VQ3 moved verbatim to the companion file `scripts/trinnex-memory-v2-verify-resync.test.ts`
(they mock `memory.server.ts` process-wide, which the real-ingest rows cannot share; same split as round 1's
`-redteam-resync`). The harness gained two recorders (fingerprint UPDATEs, an owner whose queue read throws) and
`resolveScopeByEmail` now echoes the owner; no VQ assertion changed. The VP1-VP9 rows stay in
`scripts/verify-v2/ingest-remap-personal.test.ts`: they load origin/main's own file through `git show`, so they are a
pre-merge comparison that needs that ref, not a suite row (VP1-VP9: 9 pass, 0 fail).
Invented: R2-Q1 (pure fingerprint rule), R2-Q2 (one owner's queue read throws), R2-Q3 (a returned failure is never
fingerprinted, the copied meeting is), R2-Q4 (the bound holds when a throw is skipped). Against the round-1
`meeting-ingest.server.ts` (swapped in, restored byte for byte): VQ1, VQ2, R2-Q1, R2-Q2, R2-Q4 FAIL there; R2-Q3 passes
there too (round 1's RT-Q1 already covered the returned-failure case; kept as a regression guard).

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| r2m42 | nothing copied + items queued = not in sync | `return true` | VQ1 | FIRED (control EQUIVALENT) |
| r2m43 | `runMeetingIngest` uses `actionsInSync` | round-1 rule restored | VQ1 | FIRED (control EQUIVALENT) |
| r2m44 | per-meeting catch | catch removed | VQ2 (resync file) | FIRED (control EQUIVALENT) |
| r2m45 | per-owner catch around the queue read | catch removed | R2-Q2 | FIRED (control EQUIVALENT) |
| r2m46 | per-tick bound inside the loop | bound check removed | R2-Q4 | FIRED (control EQUIVALENT) |
| r2m47 | a returned failure is not fingerprinted | failure ignored | R2-Q3 | FIRED (control EQUIVALENT) |

Results: verify 130 pass, verify-resync 5 pass; ALL TRINNEX SUITES GREEN (29 files); tsc clean.

### Round 2, chunk 4 -- metadata lines in the action-item copy (W28 / S-24: VF1-VF4)

The verifier's W28 finding had two halves: the spellings (VF1-VF4) and the SHAPE (a new parallel label list in
`action-items.ts` instead of extending `isMetadataDetail`, which the AC named). Both are fixed:

- `proposals/meeting-triage.ts`: `METADATA_LABEL` (the list `isMetadataDetail` decides with) EXTENDED with an optional
  "discussion " / "meeting " prefix. `detailLineOf` never yields such a label, so the triage split is unchanged
  (R2-H12 pins `splitActionItems` output on a block containing these lines). New, additive `metadataLineDetail(line)`
  reads a whole line in the other spellings -- bold / italic / underscored label, no colon, a dash or an opening bracket
  as the separator -- and hands it to the SAME `DETAIL_LABEL` rule as `detailLineOf`.
- `trinnex/action-items.ts`: its own `METADATA_LINE` list is gone. `isMetadataLine(line)` = `metadataLineDetail` +
  `isMetadataDetail` (a metadata label whose value states no action). One rule for the triage view and the memory copy.

Consequence (memory copy only, not live): a queue row whose whole line is a metadata label with a non-action value
("Due date: Friday", "Owner: Pat") is no longer copied as an action item; round 1 copied it unless the value was only
times / "not stated". A line with an action verb ("Owner: Robin to book the harbor review", "Deadline: ship the beta by
Friday") is still copied (R2-H7, R2-H8).

Not changed, flagged for the owner: the TRIAGE queue still turns "Discussion timestamp: (..)" and "Timestamp - 11:02"
into queue items (R2-H12 pins today's behaviour). Making the triage split drop them would change the existing Actions
view, so it needs the owner's thumbs-up first (repo rule); the memory copy no longer stores them either way.

Rows: VF1-VF4 moved verbatim (`scripts/verify-v2/guard-attacks.test.ts` is now empty and removed). Invented: R2-H1..H6
(`__Timestamps__:` with an en dash, `Meeting timestamp (..)`, `Due date - not stated`, `Assigned to: (unassigned)`,
`• Timing – within two weeks`, `*Responsible party*: Not stated.`), R2-H7..H11 (real action items that look like
metadata are still copied), R2-H12 (triage split unchanged). R2-H6 failed on the first draft of this chunk (single
asterisk emphasis), which is why `metadataLineDetail` strips one-character emphasis around the label. Against the
round-1 files (swapped in, restored): VF1-VF4 and R2-H1, H2, H3, H5, H6 FAIL there; R2-H4 passed there too.

| # | Guard | Mutation | Must-fail test | Outcome |
|---|---|---|---|---|
| r2m48 | "discussion" prefix in `METADATA_LABEL` | prefix removed | VF3 | FIRED (control EQUIVALENT) |
| r2m49 | dash / bracket separator | rewrite off | VF4 | FIRED (control EQUIVALENT) |
| r2m50 | one-character emphasis around the label | strip removed | R2-H6 | FIRED (control EQUIVALENT) |
| r2m51 | prefix read off the line | prefix kept on the label | VF2 | FIRED (control EQUIVALENT) |
| r2m52 | the metadata DECISION (`isMetadataDetail`: no action verb) | any label = metadata | R2-H7 | FIRED (control EQUIVALENT) |
| r2m53 | the copy applies the rule | rule not applied | VF1 | FIRED (control EQUIVALENT) |

Results: verify 146 pass, verify-resync 5 pass; ALL TRINNEX SUITES GREEN (29 files); `bun scripts/meeting-triage.test.ts`
69 passed, 0 failed; `bun scripts/actions-accuracy.test.ts` 103 passed, 0 failed (both triage suites unchanged);
tsc clean.

### Fix round 2 summary (each verifier defect)

| Verifier id(s) | AC | Verdict | Shape now | Commit | Test (suite) |
|---|---|---|---|---|---|
| VB1-VB8, VI1 (health/family) | W12 / Q5 | fixed | model flag `personal_life` (schema-required, missing = true) + category backstop over the supporting sentences, strict for person facts | 9d077ae4 | VB1-8, VI1, R2-B1..B25 (`trinnex-memory-v2-verify`) |
| VC3-VC7, VI1 (negation / meaning) | W9 | fixed | every category; word polarity vs every supporting sentence; asides, "rather than", "instead of", "C, not B", "no longer", "ruled out", apostrophe-less forms | 9d077ae4 | VC3-7, R2-C1..C17 |
| VA1-VA4 (misattribution) | W14 | fixed | referential name rule: case-sensitive whole word, no prefix, never vocative, ordinary-word names never sentence-initial / verb position; first-person support -> the label | 9d077ae4 | VA1-4, R2-A1..A18 |
| VA5 (addressee) | W15 | fixed deterministically (was model-judged) | same rule: the addressee is vocative, and first-person support needs the label | 9d077ae4 | VA5, R2-A3, A4, A8 |
| VA6 ("Speaker2") | W14 | fixed | `labelKey`: "Speaker2" / "speaker 2" / "SPEAKER  2" ARE the label and are stored as it | 9d077ae4 | VA6, R2-A14, A15, A18 |
| VC8-VC10 (injection) | W51 / S-21 | fixed | passage-level taint, plus the NEXT passage, on any AI-addressing / jailbreak / write-it-down cue | 9d077ae4 | VC8-10, R2-D1..D10, R2-I1 (end to end) |
| VC1, VC2 (numbers) | W10 | fixed | `amount` must state a number not part of the subject, in the subject's own clause | 9d077ae4 | VC1, VC2, R2-E1..E9 |
| VD1, VD2, VD4 (digest lists) | W18 / W20 | fixed | any Markdown list marker; numbered questions read; any nested marker answers | 7dd10958 | VD1-4, R2-F1..F8 |
| VE1 (digest label forges a line) | W51 | fixed | `oneLineLabel` + flattened text in the digest prompt | 7dd10958 | VE1, R2-F5, F6 |
| VG1-VG3 (look-alike closers) | W51 | fixed | one `plainText` (NFKC + zero-width + soft hyphen) before escaping, in the label and in every guard | 7dd10958 | VG1-3, R2-G1..G4 |
| VQ1 (0-passage fingerprint) | W26 | fixed | fingerprint only on affirmative evidence of a copy (`actionsInSync`) | d5f63c00 | VQ1, R2-Q1 |
| VQ2 (head-of-line throw) | W26 | fixed | per-owner and per-meeting catch, failures counted by kind, bound kept | d5f63c00 | VQ2, VQ3 (`-verify-resync`), R2-Q2..Q4 |
| VF1-VF4 (metadata lines) + the parallel list | W28 / S-24 | fixed | `isMetadataDetail` extended; `action-items.ts` uses it | 63364317 | VF1-4, R2-H1..H12 |
| VR1, VR2, VP1-VP9 | W16, W1, W2 | were passing | VR1/VR2 moved into the suite; VP1-9 stay in `scripts/verify-v2/` (need origin/main via `git show`) | d5f63c00 | -- |

Disputed: none. Changed assertion: `RT-G-neg mixed passage` (chunk 1, documented there; stricter). Not done in this
round (outside the brief, still owed): live evals AC-W7 / W20 / W21 and the browser UAT for the badge, Retry and toast
(W36, W39, W40) -- UI claims are NOT yet UAT-verified. Offline only: NOT merged, NOT deployed, no workflow run, no live
data touched.
