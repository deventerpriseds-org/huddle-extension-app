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

| # | Claim | Method | Result | Evidence |
|---|---|---|---|---|
| C1 | extraction, decode-once on every path, < 1 s at 64 KB | full re-derivation: probe file attack-6 vs an independent hand-written single-pass scanner (no regex) | CONFIRMED | 2131 combos (11^3 = 1331 fragment triples + 800 whole-entity pairs) x every path (cleanUrl, href, anchor-text name, attachment url + name, plain bare, HTML visible bare, message_url) + 30k random strings: 0 mismatches. Edge table (&#0; &#x110000; &#99999999999; &#0000064; &#X40; missing ';' &AMP; &Amp; &nbsp &#1114111/2; &#9; &#x; &#; &copy;) all as tabled. 64 KB entity floods <= 3.6 ms. mutate.sh: old chained decoder reinstated -> FIRED (control EQUIVALENT). |
| C1 corpus | no realistic link lost vs deployed 78640669 | 9-message realistic corpus, deployed vs target | CONFIRMED | exactly 1 diff: visible `z&amp;#64;q` -> deployed `z@q` (double decode, loop-4 G2), target `z&#64;q` (what a browser shows). Intended correction. |
| C2 | links never change text/hash/content | loop-1 B1 differential vs 5428385d^ + ingest suite; fix diff only touches decodeEntities | CONFIRMED (reduced) | B1 pass; 201/201 |
| C3 | ingest save isolation | loop-1 C3a/C3b + ingest suite TL-P*; fix diff does not touch ingest-pass.ts | CONFIRMED (reduced) | pass |
| C4 | storage + override ordering | read 757-895; probe C4 block; loop-5 C4 block | CONFIRMED | SQL has ORDER BY sent_at DESC; db returning overrides oldest-first OR newest-first -> cat:Newest; in-window override beats older ones; newer null share keeps it; out-of-window URL not surfaced. mutate.sh: code sort removed -> FIRED (control EQUIVALENT). INSERT never names category_override; setTeamsLinkCategory UPDATE sets $3 (null) on every row of the url across the owner set. |
| C5 | binTeamsLinks / suggestCategory unchanged | loop-1 E1 fuzzed differential vs 5428385d^ + trinnex-library 23/23 | CONFIRMED (reduced) | pass |
| C6 | From Teams UI rel/target/no innerHTML | loop-1 E2-E4 | CONFIRMED (reduced) | pass |
| C7 | scoping (caller email trusted as sent) | state only | KNOWN, owner decision pending | queries scoped to lower-cased owner set (loop-5 C4 scope test pass) |
| C8 | backfill teams_links_only | loop-1 probes + ingest suite; untouched by fix diff | CONFIRMED (reduced) | pass |

## Observations (low, pre-existing in deployed 78640669; not regressions)
- O1 `&#0;` decodes to NUL, so a URL carrying it is dropped (HTML maps it to U+FFFD). teams-links.ts:30.
- O2 `&#xD800;` (lone surrogate) is kept as a lone surrogate, not U+FFFD. teams-links.ts:30.
- O3 names are matched case-insensitively, so non-HTML `&Amp;` / `&Lt;` decode; legacy no-semicolon `&amp` does not. teams-links.ts:35.

## Radius challenge
Only importers of teams-links.ts: teams-log.ts (extractTeamsLinks) and library.server.ts (cleanUrl -> message_url). Both covered.
Verdict: DONE.
