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
