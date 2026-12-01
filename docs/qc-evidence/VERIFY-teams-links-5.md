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
| # | verdict | evidence |
|---|---|---|
| C1 | **REFUTED** (decode-once) | attack-5: G1 timing fixed -- every 64 KB shape (20 shapes x html/plain incl. loop-4 G1/G1b) < 1 s, worst 469 ms ('<a' flood). Realistic 1.1 KB Teams anchor keeps url + name. BUT `&#38;#x40;` (and `&#38;amp;`, `&#x26;amp;`) is decoded TWICE on all 4 paths (href, visible text, plain, attachment contentUrl): `https://good.example&#38;#x40;evil.example/` is stored as `https://good.example@evil.example/` (host evil.example); a single decode gives `...&#x40;evil...`. Fuzz: 66 decode mismatches, 49 host-changing. Cause: teams-links.ts:28-38 decodeEntities is multi-pass (decimal pass then hex pass then &amp; pass), so a decimal `&#38;` re-creates an entity the later hex/amp passes decode. |
| C2 | CONFIRMED (reduced depth) | B1 differential (loop-1 attack, with 5428385d^ copies) passed; fix diff does not touch teams-log.ts parse/hash/source-item. |
| C3 | CONFIRMED (reduced depth) | ingest-pass.ts unchanged by 461812db; SAVE_LINKS_TIMEOUT_MS=20_000 withTimeout at :224-227; correspondence-ingest 201/201; attack C3a/C3b pass (C3c known mechanics fail). |
| C4 | CONFIRMED with LOW finding | attack-5: out-of-window Move-to applies and displayed row stays the newest window row; URL with override but no window row not resurrected; null/'' overrides ignored; epoch rows never shown nor affect limit/order; setTeamsLinkCategory(null) one UPDATE over all rows, params [[owners],url,null]. LOW: two DIFFERENT out-of-window overrides -> result depends on row order ([newer,older] -> cat:Newer, [older,newer] -> cat:Older) because every synthetic row is dated epoch and the override query has no ORDER BY (library.server.ts:850-874). Needs diverging overrides across rows of one URL (only possible if the caller's linked-address set changed between Move-tos). |
| C5 | CONFIRMED (reduced depth) | E1 differential suggestCategory vs 5428385d^ passed; library-core untouched by 461812db. |
| C6 | CONFIRMED (reduced depth) | TrinnexLibraryView.tsx:499,529,532 target=_blank rel="noopener noreferrer"; :511-520 values cat:/act:, empty value returns; no dangerouslySetInnerHTML. |
| C7 | CONFIRMED (state only) | both listTeamsLinks queries `lower(owner_email) = ANY($1)` with the de-duped lower-cased set; blank set -> []. Caller email trusted as sent (owner decision pending). |
| C8 | CONFIRMED (reduced depth) | scripts/correspondence-backfill.ts:141-174 links-only branch logs counts only and exits before the ledger/email path. |

### Observations
- 1024 bound: an anchor with >= ~1023 unquoted attribute chars before href still yields the URL (bare-URL fallback) but loses its name (null). Not realistic for Teams markup.
- cleanUrl(m.webUrl) (library.server.ts:772) shares the same double decode for message_url.
- Push of this branch refused by eds-push-gate G14 (no ledger move); LEDGER_OPT_OUT denied by the permission classifier. Commits are local only.
