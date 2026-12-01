<!--
WHAT:       Independent verification (loop 4) of the Teams-links feature as merged on origin/main (78640669, PR #312;
            deployed by deploy-swa 46561107542), claims C1-C8.
WHY:        Loop 3 (VERIFY-teams-links-3.md, branch claude_verify-teams-links-3) returned FIX FIRST on F1-F4 (F5 left as
            backlog). This pass re-derives C1 and C4 in full and re-confirms C2, C3, C5, C6, C8 at reduced depth.
            Code reading, local suites and probes only: no product-code edits, no workflow, no DB, no browser.
SUPERSEDES: nothing. VERIFY-teams-links-3.md stays valid for 54b84002.  SUPERSEDED-BY: nothing -- current.
EVIDENCE:   scripts/verify-teams-links-attack-4.test.ts on branch claude_verify-teams-links-4, plus the three prior probe
            files re-run at c6ef8b3e (origin/main, contains 78640669).
-->

# VERIFY teams-links, loop 4

Base: `origin/main` **c6ef8b3e** (ledger commit on top of **78640669**, PR #312). `git merge-base --is-ancestor 78640669
origin/main` = true. Fetched 2026-12-01 02:41 UTC.

## Suites (observed at c6ef8b3e)

| command | result |
|---|---|
| `bun test scripts/teams-links.test.ts` | 47 pass, 0 fail |
| `bun test scripts/trinnex-library.test.ts` | 23 pass, 0 fail |
| `bun scripts/correspondence-ingest.test.ts` | 201 passed, 0 failed |
| `npx tsc --noEmit -p .` | no output (see C-claims for exit code re-check) |
| loop 1 `verify-teams-links-attack.test.ts` | 37 pass, 2 fail: C3c (300 ms probe vs 20 s timeout) and D5 (`.not.toMatch` on null) -- probe mechanics, as expected |
| loop 2 `verify-teams-links-attack-2.test.ts` | 16 pass, 0 fail |
| loop 3 `verify-teams-links-attack-3.test.ts` | 10 pass, 1 fail: F5 (still open, backlog by decision) |

## Claims

