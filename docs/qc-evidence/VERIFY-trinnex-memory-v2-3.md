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
