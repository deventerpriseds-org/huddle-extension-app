# VERIFY teams-links-library, loop 6
# WHAT:       independent verifier loop 6 evidence for the Teams links library (target 6453f37c)
# WHY:        loop 5 found N1 (entity decode chained) and N2 (override order); this loop re-derives both
# SUPERSEDES: nothing (loop 5 evidence is docs/qc-evidence/VERIFY-teams-links-5.md on the target branch)
# SUPERSEDED-BY: nothing -- current
# EVIDENCE:   this file; probe file scripts/verify-teams-links-attack-6.test.ts on this branch

Target: origin/claude/loving-edison-w0ktwb @ 6453f37c. Fix diff `git diff 461812db..6453f37c -- src` touches only
teams-links.ts decodeEntities (+NAMED/codePoint) and library.server.ts listTeamsLinks override ORDER BY + code sort.

## Suite re-run (2026-12-01 ~03:05 UTC)
- bun test scripts/teams-links.test.ts: 50 pass 0 fail
- bun test scripts/verify-teams-links-attack-5.test.ts: 59 pass 0 fail
- bun test scripts/trinnex-library.test.ts: 23 pass 0 fail
- bun scripts/correspondence-ingest.test.ts: 201 passed, 0 failed
- npx tsc --noEmit -p .: exit 0
- loop1 probes (with untracked 5428385d^ parents, B1/E1 ran): 39 pass, 2 fail = C3c + D5 (known probe-mechanics)
- loop2 probes: 16 pass 1 skip 0 fail; loop3: 10 pass 1 fail = F5 (accepted backlog); loop4: 15 pass 0 fail

## Claims
