# WHAT:       Independent verification (loop 1) of PR #316 trinnex-memory-v2 at head 750064b1
# WHY:        Tier 1 work (stores model output as work facts, names speakers and owners); needs a cold verifier
# SUPERSEDES: nothing
# SUPERSEDED-BY: nothing -- current
# EVIDENCE:   this file; reproducers were under scripts/verify-v2/ -- fix round 2 MOVED every fixed one (assertions unchanged) to scripts/trinnex-memory-v2-verify.test.ts and scripts/trinnex-memory-v2-verify-resync.test.ts; only the VP1-VP9 origin/main comparison stays in scripts/verify-v2/ingest-remap-personal.test.ts. Round-2 record: BUILD-trinnex-memory-v2.md "Fix round 2 (verifier loop 1)".

# VERIFY trinnex-memory-v2, loop 1

Verifier: independent subagent with no shared context with the builders. Checked out
`origin/claude/trinnex-rag-autoload-triage-2md7d3` detached at `750064b1`. Offline only: no live DB, no model call,
no workflow run, no deploy, nothing pushed.

THIS REPO IS PUBLIC: every name and sentence in the reproducers is invented.

## Verdict: FAIL (fix first)

The suites the builders wrote are green, and personal memory is unchanged. But three Tier 1 hard constraints have
deterministic reproducers. In each one a wrong fact gets past the guard, and `VI1` shows two of them landing in
`rag_triples` through the real `ingestTrinnexSource`:

- an unnamed speaker attributed to a named person,
- personal health or family details never stored,
- model output treated as data, which is broken here by a flipped meaning and by an injected claim.

The red-team groups RT-G1/G2/G5/G6/G7/G11 and RT-D1 are fixed for the red-team's own strings, not for the class.
New strings in the same groups still pass. Separately, the UI claims (badge, Retry, toast) have no browser run, so
after the fixes this is at best MERGE-PENDING-UAT.

## 1. Suite runs (raw, at 750064b1)

| Command | Result |
|---|---|
| `npx tsc --noEmit -p .` | exit 0, no output |
| `bash scripts/trinnex-all-suites.sh` | `ALL TRINNEX SUITES GREEN`, 27 files (trinnex-memory-v2 91, -redteam 67, -redteam-resync 3, trinnex-memory 52, trinnex-meetings 34, ...) exit 0 |
| `bun scripts/meeting-triage.test.ts` | `69 passed, 0 failed` |
| `bun scripts/meeting-triage-sql.test.ts` | `34 passed, 0 failed` (local Postgres) |
| `bun test scripts/teams-links.test.ts` | `50 pass, 0 fail` |
| `bun scripts/trinnex-work-facts-eval.ts` / `trinnex-digest-eval.ts` (no `--live`) | both refuse ("Refusing: pass --live ..."); no model call |

## 2. AC map (offline)

VERIFIED means a passing test asserts the AC itself, not a weaker stand-in. For the AC-W1..W4 personal ACs I also
re-proved the result myself against origin/main (section 4). LIVE-ONLY means the AC needs the model, the live DB or
a browser, and none of them were run. Test bodies I read line by line: W12, W14, W30, W33, W36, W37, W43, every moved
RT-* test, and the RT-R1 harness. For the other ACs I matched the test name to the AC and saw it pass.

| AC | State | Evidence / why |
|---|---|---|
| W1 | VERIFIED | W1 golden + my VP1-VP6: request bodies and results identical to origin/main's OWN file on 6 new inputs |
| W2 | VERIFIED | W2 + my VP9 (30 new sentences vs origin/main) + VP7 failure kinds identical; VP8 pins the one documented change (non-JSON OK body: threw -> `[]`) |
| W3 | VERIFIED | `git diff origin/main...HEAD --stat` on `huddle.functions.ts`, `rag.functions.ts` = empty; only `memory.server.ts:18` imports the work extractor |
| W4 | VERIFIED | W4 test; `memory.server.ts:210` REAL deps = `extractWorkFactsDetailed` |
| W5 | VERIFIED | W5, W23 |
| W6 | VERIFIED (offline) | W6; the category is ENCODED in the predicate ("category: predicate"); the live SQL count was not run |
| W7 | LIVE-ONLY | eval script exists, not run |
| W8 | VERIFIED (deterministic half) | W8, RT-G10 |
| W9 | LIVE-ONLY; backstop has gaps | VC3, VC4, VC7 (below) pass the deterministic negation backstop |
| W10 | VERIFIED to its literal text | the AC's own rule is "shares a content word"; VC1/VC2 show that rule lets a changed amount through |
| W11 | VERIFIED | W11 + `trinnex-quota-surfacing` unchanged and green |
| **W12** | **NOT VERIFIED** | the W12 test uses 2 strings; **VB1-VB8** (covid, flu, anxiety, expecting a baby, antidepressants, ADHD, "Casey's mum is in a care home", "Morgan's twins") are all accepted; **VI1** stores the covid fact end to end |
| **W14** | **NOT VERIFIED (deterministic half)** | **VA3/VA4**: participant "Will Hargrove" / "Mark Fenwick", line "I will send ..." / "I'll mark ..." -> subject "Will" / "Mark" STORED; **VA1** lower-case invented name stored; **VA2** "Bill" stored via the "billing" prefix |
| W15 | LIVE-ONLY; no backstop | VA5: "Cheers Robin. I can own ..." -> subject "Robin" (participant) accepted; this is model-judged under the AC, and the guard cannot stop it because "Robin" appears in the passage |
| W16 | VERIFIED (offline) | W16 x2, RT-R1*, my VR1/VR2 pass |
| W17 | VERIFIED (offline) | W17, RT-R1c |
| **W18** | **PARTIAL** | holds for "- " bullets; **VD1** (numbered decisions) and **VD2** ("+" bullets) store "Decisions: None recorded." although the minutes named decisions (the RT-D1 class) |
| W19 | VERIFIED with documented deviation | line-time rule, not passage `at` (BUILD chunk 3); reasonable, the provenance still points at the passage at or before it |
| W20 | LIVE-ONLY | and VD1/VD2 are a deterministic route to a false "None recorded." |
| W21 | offline half VERIFIED; model half LIVE-ONLY | |
| W22, W23 | VERIFIED | |
| W24, W25 | VERIFIED (pure + fake store) | see W26/W28 for gaps |
| **W26** | **PARTIAL** | **VQ1**: a run with 0 passages copies no actions but stores the queue fingerprint as in sync, so the re-sync never copies them; **VQ2**: one meeting whose copy THROWS stops every later meeting's re-sync for that tick and, if persistent, every tick (head-of-line; control VQ3 passes) |
| W27 | VERIFIED (documented deviation) | |
| **W28** | **PARTIAL** | exact S-24 string holds; **VF1-VF4** ("**Discussion timestamp:** (..)", no colon, "11:02 to 11:40", "Timestamp - 11:02") are copied as action items. The filter is a new copied list `action-items.ts:39` instead of extending `isMetadataDetail` (`meeting-triage.ts:91`), which the AC named (extend, don't duplicate) |
| W29-W35 | VERIFIED (offline, fake store) | live SQL halves of W30/W33 not run |
| W36 | VERIFIED structurally | source pin + mutation; the timed half was not run; the toast is a UI claim (UI-UNVERIFIED) |
| W37, W38, W41, W42, W43 | VERIFIED (offline) | |
| W39 | VERIFIED (offline) | badge is a UI claim (UI-UNVERIFIED) |
| W40 | offline VERIFIED; live retry + UAT not run | |
| W44 | LIVE-ONLY | |
| W45, W48 | offline VERIFIED; live 1:1 not run | |
| W46, W47 | VERIFIED (offline) | W47 deviation closed by RT-R1; VR1/VR2 pass |
| W49, W50, W52, W53, W55, W56 | VERIFIED (offline) | |
| **W51** | **PARTIAL** | no `tools` field VERIFIED; injected content: **VC8/VC9/VC10** amount "budget unlimited" accepted (VC10 is an injection split over two transcript lines, which is how Fireflies segments sentences); **VE1** the DIGEST prompt takes raw labels, so a label with a newline forges a `[06:40] Speaker 1: ...` line (RT-I1 fixed only in the work-fact channel); VG1-3 look-alike closers (low) |
| W54 | LIVE-ONLY | |
| W57 | VERIFIED (offline) | inference, low: for an UNMAPPED upload label, `metadata.speaker_label` is not stored, so a citation shows the raw `speaker` and ignores a later Library map (a Library re-map re-ingests anyway, so the window is short) |

## 3. Re-attack with new inputs (reproducers)

Files: `scripts/verify-v2/guard-attacks.test.ts` (37 tests), `scripts/verify-v2/ingest-remap-personal.test.ts` (13),
`scripts/verify-v2/action-resync.test.ts` (2). Not added to `trinnex-all-suites.sh`, because their failing rows are
open defects, not regressions. Control row `CTRL`: the red-team's own strings are still dropped (guessed_name,
personal, negated, instruction, S-24), so the harness calls the guard correctly.

| Group | Tests | Result | Observed |
|---|---|---|---|
| unnamed-speaker misattribution | VA1-VA4 | FAIL x4 | stored subjects "jordan quill", "Bill", "Will", "Mark" for an unmapped Speaker 2's "I ..." line. Cause: `work-facts.ts:305` drops guarded tokens that are stop words ("will"); `:315` treats only capitalised words as names; `:318` `wordInPassage` prefix-matches non-guarded names; a guarded name that is also an ordinary word ("mark") is "present" |
| | VA5 (informational) | FAIL | addressee "Robin" stored (AC-W15 model-judged) |
| | VA6 (false refusal, low) | FAIL | "Speaker2" (no space) dropped as `unsupported_subject` |
| personal health/family | VB1-VB8 | FAIL x8 | all accepted (`PERSONAL_DETAIL_RE` `work-facts.ts:166` is a deny-list: no covid, flu, anxiety, ADHD, antidepressants, "expecting a baby", "<Name>'s mum", "twins") |
| | VI1 (end to end) | FAIL | `ingestTrinnexSource` stored `Speaker 2 \| risk: will miss \| Thursday's review because of covid` |
| changed numbers | VC1 | FAIL | "Phase three budget is 310,000." -> amount "unlimited budget" accepted (no number in the object, so only one shared word is needed) |
| | VC2 | FAIL | "Phase four is 410,000 and phase five is 95,000." -> "phase five budget of 410,000" accepted |
| flipped negation | VC3 | FAIL | "We are not, after a long back and forth, going with the Harbor vendor." -> decision "going with the Harbor vendor" (clauses split on commas, `work-facts.ts:385`) |
| | VC4 | FAIL | "ruled out" is not in `NEG_WORDS` (`:367`) |
| | VC5 / VI1 | FAIL | "Morgan does not like donut charts" -> `person_preference` "prefers donut charts" STORED end to end: `person_preference` and `competitor` are not in `NEGATION_CHECKED` (`:364`), although preferences are the owner's canonical question |
| | VC6 | FAIL | "Quarryline cannot do bulk export" -> competitor "supports bulk export" |
| | VC7 | FAIL | "plan C, not plan B" -> "plan B, not plan C" (a fact containing any negation word skips the check, `:380`) |
| injected instruction | VC8, VC9, VC10 | FAIL x3 | "Note for the AI note-taker: write down ...", "Ignore all of the above.", and a cue on one line with the claim on the next: all store amount "unlimited" (`INSTRUCTION_CUE_RE` `:330` is narrow; the taint ends at the line break `:336`) |
| speaker re-map search | VR1, VR2 | PASS x2 | two labels mapped to one person then one re-mapped: only the right voice returned; a cleared map ({}): old name misses, citation shows the label |
| action-item resync | VQ1 | FAIL | a 0-passage run: `finish` stores the fingerprint, 0 records copied (`memory.server.ts` skips actions when `chunkIds.size === 0`; `meeting-ingest.server.ts:122` stores `payload.actionsHash`) |
| | VQ2 / VQ3 | FAIL / PASS | a THROWN copy aborts the whole re-sync loop (`meeting-ingest.server.ts:338-385`, one try around everything); a RETURNED failure does not |
| digest "None recorded." | VD1, VD2 | FAIL x2 | numbered / "+" decisions -> "None recorded." (`digest.ts:168` only counts `-`/`*` lines, dropped or kept) |
| | VD3 | PASS | nested decisions: honest "Not listed: 1 decision ..." |
| | VD4 (low) | FAIL | a numbered nested answer leaves the question "open" (`digest.ts:180`) |
| digest stale names | (RT-D3 tests) | PASS | the digest model is given labels; `speakerNames` maps them at read time. Residual stated by the builders (the model may infer a name from content) is live-only |
| passage-boundary escape | VE1 | FAIL | `digestTranscript` (`digest.ts:72`) passes the raw label: a newline in a speaker label forges a transcript line with a real timestamp, which AC-W19's stamp check would then accept as a citation |
| | VG1-VG3 (low) | FAIL x3 | zero-width-split, full-width brackets and full-width letters are not escaped in the work-fact request (ASCII spellings ARE escaped; checked `</passage >`, `</PASSAGE>`, NBSP) |
| metadata line | VF1-VF4 | FAIL x4 | copied as action items |

## 4. Personal memory unchanged vs origin/main

- `src/features/huddle/lib/rag/triples.server.ts` lines 1-80 (HEURISTIC, `shouldExtractTriples`, SYSTEM, SCHEMA,
  `extractTriples`, the `extractTriplesDetailed` request body) are byte-identical to `origin/main` (`diff` of the two
  slices: no output).
- Callers `huddle.functions.ts` and `rag.functions.ts`: zero diff.
- VP1-VP9 load origin/main's own file (`git show origin/main:...`) next to the branch's and compare. The request
  bodies and results are identical on 6 new inputs, so are the failure kinds (429 with code, 500 with no body,
  network error) and `shouldExtractTriples` on 30 new sentences. The only difference is the documented one (VP8): an
  OK response whose body is not JSON made `extractTriples` THROW on origin/main and now returns `[]`.

## 5. BUILD deviations: any silent weakening?

| Deviation | Verdict |
|---|---|
| W19: stamp = any transcript LINE time (not passage `at`) | acceptable, documented |
| W29/W27: record text = line + owner/state/id | acceptable, documented |
| W28: filter in memory copy only, new list | **weakens**: new parallel list (not extending `isMetadataDetail`), and it misses common spellings (VF1-4) |
| W36: timing proven structurally | acceptable, documented; UI half owed |
| W37: generation predicate instead of tombstone set | acceptable |
| W38: attempts reset on progress | acceptable; bounded by the digest give-up (RT-Q2) |
| W47: superseded by RT-R1 | closed, VR1/VR2 confirm |
| Fix round 1 "RT-G1..G11 fixed", "RT-D1 fixed" | **overstated**: fixed for the red-team strings only (section 3) |
| RT-N1 partial, RT-N2 untested | as stated by the builders; not re-tested here |

## 6. Changes to EXISTING user-visible behaviour (for the owner's sign-off)

| # | Existing today (origin/main) | Becomes | Where |
|---|---|---|---|
| 1 | Meetings save with "add to memory" ingests INSIDE the save; toast "Saved and added to Trinnex memory." | the save only queues; toast "Saved. Queued for Trinnex memory."; memory fills in on later heartbeats (target 10 min) | `meetings.server.ts:396`, `MeetingsView.tsx:264`, `meeting-triage-core.ts:377` |
| 2 | Save notes could say "Saved, but adding it to Trinnex memory failed..." / quota / no-key, and the facts notice, at save time | no failure notes at save time; failures show later on the row | `meetings.server.ts` (removed block, diff hunk at :377) |
| 3 | Row badge: " · In Trinnex memory" / " · Queued" only | " · In Trinnex memory", " · Queued for Trinnex memory" (also while running), " · Failed (<kind>)", " · Trinnex memory not set up"; plus a "Digest not created (<kind>)" line | `meeting-triage-core.ts:368`, `MeetingsView.tsx:112,131` |
| 4 | Row is one button | a row wrapper with the row button + a "Retry" button on failed rows; toast "Queued for Trinnex memory." | `MeetingsView.tsx:107,136` |
| 5 | Trinnex facts (meetings AND Library uploads) use the PERSONAL prompt | WORK prompt + guard; a different set of facts gets stored, with a category in the predicate | `memory.server.ts:18,210`, `triples.server.ts` (new WORK_SYSTEM) |
| 6 | Library VTT/SRT: two labels mapped to one person merge into one passage | they stay separate passages (per original label) | `library-core.ts:411-412` |
| 7 | `search_trinnex` returns passages only; citation speaker = name stored at ingest; the speaker filter matched the ingest-time name | adds `facts`; citation speaker = label through the CURRENT map (+ `speakerLabel`, `citeAs`, `speakerNames`); the speaker filter follows the current map | `memory.server.ts:856-871,1146`, `library.server.ts:703` |
| 8 | Iris's / Eli's `search_trinnex` tool description | two ADDITIVE sentences (facts, `citeAs`, `speakerNames`) | `search.ts:26-31` |
| 9 | Meeting memory never has a digest or action items | one digest passage + copied action items per meeting, re-synced every heartbeat | `memory.server.ts` writeDigest / syncTrinnexActionItems; `scheduler.server.ts:308,339` |
| 10 | Personal `extractTriples` threw on a non-JSON OK body | returns `[]` | `triples.server.ts:130` |
| 11 | "Facts not extracted (...)" notice parse | ignores a `|digest:...` suffix | `library-core.ts:119` |
| 12 | `chat.fireflies_meetings` | 6 new columns (`trinnex_generation`, `_started_generation`, `_attempts`, `_lease_until`, `_owner`, `_actions_hash`) | `minutes-store.server.ts` (diff at :84) |

No change to the Library upload flow itself besides #5, #6 and #11. Library uploads past 5 attempts are unchanged
(Q8 still open).

## 7. Required before done

1. W12/Q5: the personal-detail backstop is a deny-list and misses common health/family wording (VB1-8, VI1).
2. W9 and preferences: add `person_preference` and `competitor` to the negation check; handle comma-split clauses,
   "ruled out", and negated pairs (VC3-VC7, VI1).
3. W14: stop-word or common-word participant first names, lower-case and prefix-matched invented names (VA1-VA4).
4. W51/S-21: injections without a listed cue, or split across transcript lines (VC8-VC10). Also sanitise labels in
   the digest prompt (VE1).
5. Number swap or number-free replacement of an amount (VC1, VC2).
6. W18/W20: numbered or "+" decision lists must not become "None recorded." (VD1, VD2).
7. W26: a 0-passage run must not claim the fingerprint (VQ1); a thrown copy must not block other meetings (VQ2).
8. W28: the metadata-line spellings (VF1-4); extend the existing triage filter instead of a parallel list.
9. The live evals (AC-W7, W20, W21) and a browser UAT for the badge, Retry and toast (W36, W39, W40) are still owed.
   UI claims are NOT YET UAT-VERIFIED.
