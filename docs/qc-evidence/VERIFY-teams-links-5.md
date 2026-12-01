# VERIFY teams-links-library, loop 5
# WHAT:       Independent verification (loop 5) of origin/claude/loving-edison-w0ktwb @ 461812db ("fix verifier loop 4 findings").
# WHY:        Loop 4 REFUTED C1 (G1 64 KB timing 2.6 s, G2 double entity decode) and noted the C4 newest-5000 Move-to gap.
# SUPERSEDES: docs/qc-evidence/VERIFY-teams-links-4.md (on origin/claude_verify-teams-links-4) for the state at 461812db.
# SUPERSEDED-BY: nothing -- current.
# EVIDENCE:   scripts/verify-teams-links-attack-5.test.ts (this branch) + prior attack files 1-4 copied from claude_verify-teams-links-4.

## Suite re-run at 461812db (with untracked 5428385d^ parent copies for B1/E1, deleted afterwards)
| suite | expected | observed |
|---|---|---|
| bun test scripts/teams-links.test.ts | 49/49 | 49 pass 0 fail |
| bun test scripts/trinnex-library.test.ts | 23/23 | 23 pass 0 fail |
| bun scripts/correspondence-ingest.test.ts | 201/201 | 201 passed, 0 failed |
| npx tsc --noEmit -p . | 0 | exit 0 |
| attack (loop 1) | 39 pass + C3c/D5 mechanics fails | 39 pass, 2 fail (C3c, D5 -- the known probe-mechanics fails) |
| attack-2 | 16 pass 1 skip | 16 pass 1 skip |
| attack-3 | 10/11 (F5 open) | 10 pass, 1 fail (F5) |
| attack-4 | 15/15 | 15 pass |

## Claim verdicts (appended per claim)
