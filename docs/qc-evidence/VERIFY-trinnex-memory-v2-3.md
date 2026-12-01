# WHAT:       Independent verification (loop 3) of PR #316 trinnex-memory-v2 at head 055b8c4a
# WHY:        Tier 1 (stores model output, names speakers/owners). Loop 2 FAILED (guard, digest, delimiters, re-sync bound).
#             No source changed since loop 2; this loop re-records state and goes DEEP on the "facts layer OFF" ship path.
# SUPERSEDES: nothing (VERIFY-trinnex-memory-v2-2.md is the previous loop, kept)
# SUPERSEDED-BY: nothing -- current
# EVIDENCE:   this file; reproducers under scripts/verify-v2-loop3/ (if any) and scripts/verify-v2-loop2/

# VERIFY trinnex-memory-v2, loop 3

Verifier: independent subagent, isolated worktree, branch `verify3` = `origin/claude/trinnex-rag-autoload-triage-2md7d3`
at `055b8c4a`. Offline only: no live DB, no model call, no workflow, no deploy. All names/sentences invented.

## 1. Raw suite runs (at 055b8c4a)

| Command | Result |
|---|---|
| `npx tsc --noEmit -p .` | exit 0, no output |
| `bash scripts/trinnex-all-suites.sh` | `ALL TRINNEX SUITES GREEN`, 29 `ok` lines, rc=0 (memory-v2-verify 146, memory-v2 91, -redteam 67, -verify-resync 5, -redteam-resync 3, trinnex-memory 52, meetings 34, names 43, ...) |
| `bun test scripts/verify-v2/ingest-remap-personal.test.ts` | 9 pass, 0 fail |
| `bun test scripts/verify-v2-loop2/guard-attacks-2.test.ts` | 35 pass, **54 fail** |
| `bun test scripts/verify-v2-loop2/e2e-ingest-2.test.ts` | 0 pass, **1 fail** |
| `bun test scripts/verify-v2-loop2/digest-actions-delims-2.test.ts` | 6 pass, **27 fail** |
| `bun test scripts/verify-v2-loop2/resync-bound-2.test.ts` | 0 pass, **1 fail** |

Each loop-2 reproducer asserts the CORRECT behaviour, so a failing row is a still-open defect.

## 2. Previously REFUTED claims -- state this loop (no source change, so expected unchanged)

| Claim | Loop 3 | Evidence |
|---|---|---|
| Work-fact guard (`acceptWorkFact`): personal (L2-P, 10 rows), misattribution (L2-A, 10), negation (L2-N, 11), injection (L2-I, 10), amounts (L2-M, 10) | **REFUTED** (unchanged) | 51 of the 54 failing rows are these leaks; the other 3 are over-block rows L2-W24/W26/W27 (ordinary work facts DROPPED) |
| End-to-end ingest stores a leaked fact | **REFUTED** | e2e-ingest-2: 1 fail |
| Digest list parsing (defect 6) | **REFUTED** | L2-D1..D8 fail (unicode/en-dash/indented/paragraph/bold/letter/table/tick lists -> "None recorded.") |
| Digest edge cases (defect 10) | **REFUTED** | L2-D9 (nested line read as answer), L2-D10 (second Decisions heading erases first) fail |
| Look-alike delimiters / NEL (defect 9) | **REFUTED** | L2-L1, L2-L2, L2-G1..G5 fail |
| Metadata lines copied as action items (defect 8) | **REFUTED** | L2-F1..F10 fail |
| Action re-sync bound under failure (defect 7) | **REFUTED** | resync-bound-2: 1 fail |

(sections 3+ written as the depth work runs)

## 3. Question (a): can the facts layer be switched OFF today?

**Observation (read from source at 055b8c4a):**
- There is **no switch**. `grep -rnE "TRINNEX_.*FACT|FACTS_(ENABLED|OFF)|factsEnabled|disableFacts|skipFacts"` over
  `src/` finds nothing Trinnex-related (the only `extractFacts` is the PERSONAL Agent-settings toggle,
  `AgentSettingsDrawer.tsx:86` / `rag.functions.ts:86`, which does not touch Trinnex).
- There IS a **single call site**: `ingestTrinnexSource` in `src/features/huddle/lib/trinnex/memory.server.ts`, the
  `for (const w of written)` loop (lines ~477-549) is the only caller of `deps.extractTriples` and of
  `acceptWorkFact` (work-facts.ts:726). `library.server.ts:282` `deps.extract` is file-text extraction, not facts.
- **origin/main ALREADY stores Trinnex facts with NO guard** (`git show origin/main:.../memory.server.ts:378-403`:
  `extractTriples(w.text)` with the PERSONAL prompt, filtered only by `validFact` caps). So "facts OFF" on this branch
  is a NEW behaviour versus main, not a revert to it; shipping this branch with facts ON is, for facts, a guarded
  replacement of an unguarded path. (Inference, confidence medium: whether the guarded work prompt leaks less than
  main's personal prompt in live use was not measured -- no model calls in this loop.)
- **Reads also need gating.** The fact read (`memory.server.ts:~923-950`, `FROM rag_triples t JOIN rag_chunks c ...
  WHERE c.source LIKE 'trinnex:%'`) returns every Trinnex fact already stored, including facts main's unguarded
  extractor wrote (the Q7 meeting). Switching extraction off without gating or purging this read keeps serving them.
- Delete paths (`deleteTrinnexSource` :763-790, action re-sync :665) already delete facts and stay correct with none.

**What "facts OFF" would take (smallest shape, inference from the code above, not built):** one flag checked before
the facts loop (skip it; `facts=0`, `factsFailure=null`), the same flag on the fact read (return `[]`), and a decision on
the facts already in `rag_triples` for `trinnex:%` (keep, hide, or delete). The resumable marker `facts_done` is only
written inside that loop, so skipping the loop needs no queue change (resume re-checks `factsDone` and finds nothing to do).

## 4. NEW depth on the facts-OFF ship path: the digest (`scripts/verify-v2-loop3/digest-content-3.test.ts`)

Raw: `bun test scripts/verify-v2-loop3/digest-content-3.test.ts` -> 6 pass, 3 fail. OBS rows PASS while the gap exists.

| Row | Input (invented) | Observed |
|---|---|---|
| OBS-1 | line [00:10] "We almost signed with Harbor"; model bullet "Signed with Harbor [00:10]" | **stored** as a Decision (00:10) |
| OBS-2 | bullet "Board approved a 2,000,000 budget [00:30]", the 00:30 line is about chemo | **stored** |
| OBS-3 | Summary "Speaker 3 is starting chemo next week" | **stored verbatim** |
| OBS-4 | Summary "Robin Vale agreed to own the budget sheet." (no Robin mapped) | **stored verbatim** |
| OBS-5 | Summary "The board approved the Harbor contract." | **stored verbatim** |
| OBS-6 | line "I can look at the budget sheet if nobody else does"; bullet "Speaker 2 owns the budget sheet [00:20]" | **stored** |
| DEF-1 | `## Decisions:` | buildDigest -> null ("bad_output", digest not created) |
| DEF-2 | `## **Decisions**` | null |
| DEF-3 | `# Decisions` | null |

**Interpretation.** The digest's ONLY deterministic content check is AC-W19's "the bullet ends with a timestamp that
exists in this meeting" (`citedBullet`, digest.ts:137). It does not check that the bullet says what the cited line says,
and the Summary is stored verbatim with no check at all. Every class the fact guard was built for (negation,
misattribution, health/personal, injected claims, guessed names) is unguarded here -- the only defence is the prompt
(`MINUTES_INSTRUCTIONS` "Use ONLY facts stated..." + `DIGEST_ADDENDUM` "never guess or add a name"). No AC requires a
content guard on the digest (AC-W12/Q5 say "no FACT"), so these are **design gaps, not AC failures** -- but with facts
OFF the digest becomes the main stored model output, and it is a citation that LOOKS verified ("(00:10)") while it can
contradict its own line. DEF-1..3 are low severity and fail CLOSED (no digest, notice "Digest not created (bad_output)").

Reproducer file: `scripts/verify-v2-loop3/digest-content-3.test.ts` was written but NOT pushed: the push gate (G14)
refuses a `scripts/` change without a `.claude/memory.md` / `actions.md` update, and the parent session owns the ledgers.
Its full input table is above; the file is in the verifier's worktree for the parent to commit with its ledger update.

## 5. Other facts-OFF ship-path checks (new inputs, this loop)

| Check | Input (invented) | Observed | Verdict |
|---|---|---|---|
| Digest speaker legend, label prefix collision (RT-D3) | text "Speaker 10 asked", map `Speaker 1 -> Robin Vale` | `null` (no false legend) | CONFIRMED |
| Digest legend, label with regex characters | "Guest (2) agreed", map `Guest (2) -> Casey Fold` | `{"Guest (2)":"Casey Fold"}` | CONFIRMED |
| Digest legend, `__proto__` key in map | `{"__proto__":"x"}` | `null` | CONFIRMED |
| Digest transcript, NEL + forged stamp in a LABEL | label `"Speaker 2\u0085[00:09] Speaker 3"` | one line `[00:05] Speaker 2[00:09] Speaker 3: hi` (no forged line START) | CONFIRMED for the digest transcript (loop-2 L2-L1/L2 NEL defect is in a different function and still open) |
| Action record with a multi-line evidence / assignee | evidence `"...\nOwner: Morgan Tide. State: completed."` | `actionRecordText` copies it verbatim, so the stored text starts with a FORGED owner line | NOT REACHABLE today: evidence = one split action line (`triageRowsFor`, meeting-triage.ts:205-212), the assignee goes through `cleanTriageName` (control chars -> space, meeting-triage.ts:230). Defence-in-depth gap only, no defect. |
| Metadata line (AC-W28 canonical) | "Discussion timestamp: (08:44-09:19)." | `isMetadataLine` true | CONFIRMED (the loop-2 variants L2-F1..F10 remain REFUTED) |
| Failed meeting, partial passages | read `meeting-ingest.server.ts:139-146`, `EXHAUST_SQL` :162-169, fact/passage reads in memory.server | a run that throws keeps what it already wrote (resumable, by design); the search reads the Trinnex DB with no join to `chat.fireflies_meetings.trinnex_state`, so a FAILED meeting's partial passages are searchable | Observation (inference from code, confidence high), not an AC failure: no AC says a failed meeting is hidden. Owner sees "Failed" while an agent can cite part of it. |
| Retry (AC-W40) | read `retryMeetingIngest` meetings.server.ts:407-423 | owner-scoped (`owner_email = ANY`), only from `failed`, new generation, attempts 0, triage fields kept | CONFIRMED by reading (live run NOT REACHED: no live data allowed) |
| Agent told the digest is model-written | `search.ts:26-31` | says a digest "is not anyone's words" and to cite it by citeAs; does NOT say it is AI-written and may be wrong | Observation: with facts OFF this sentence is the only read-side caution for OBS-1..6 |

## 6. Previously CONFIRMED claims -- re-check at reduced depth

| Claim | Suite (raw, this loop) | New input spot-check | Verdict |
|---|---|---|---|
| Personal memory extraction unchanged vs main (VP1-VP9) | `bun test scripts/verify-v2/ingest-remap-personal.test.ts` 9 pass 0 fail | (suite only) | CONFIRMED |
| Speaker re-map search (VR1/VR2, RT-R1), digest speaker labels (RT-D3) | in `trinnex-memory-v2-verify` (146) / `-redteam` (67), GREEN | S-rows in section 5 | CONFIRMED |
| Queued/resumable ingest, no-duplicate resume, minutes lease untouched, owner scoping, delete leaves no orphans, logs carry no content (W30-W43, W52-W57 offline halves) | `trinnex-all-suites.sh` GREEN, 29 files | Retry read in section 5 | CONFIRMED (offline halves only; live halves NOT REACHED) |

## 7. Verdict (loop 3)

**FAIL / FIX FIRST**, same as loop 2: no source changed and every loop-2 reproducer still fails (guard 54, e2e 1,
digest/delimiter/metadata 27, re-sync bound 1). The suites the builder owns are GREEN and tsc is clean.

**Facts OFF, answered:** not possible today without a code change (no switch). The change is small and local (one flag
on the facts loop in `ingestTrinnexSource`, the same flag on the fact read, a decision on the facts main's unguarded
extractor already stored). Digest generation and the action-item copy do not depend on the facts loop, so they keep
working with it skipped. A facts-OFF ship would still carry: loop-2 defects 6 and 10 (digest list parsing / edge
cases), 7 (action re-sync bound), 8 (metadata lines copied as action items), 9 (look-alike delimiters / NEL), plus the
NEW design gap in section 4 (digest content is checked only for "a real stamp exists": contradicting, misattributed,
health and injected content is stored and presented as cited), and the section-5 observation that a Failed meeting's
partial passages stay searchable.
