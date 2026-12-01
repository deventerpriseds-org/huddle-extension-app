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

### C1 extractTeamsLinks -- **REFUTED** (on the ">1 s never" clause only; every functional clause CONFIRMED)

Full re-read of `teams-links.ts` (222 lines). Probe file `scripts/verify-teams-links-attack-4.test.ts`: 9 controls pass, 3
findings fail. Loop-3 F1, F3, F4 controls pass (F1 `title=x"href=evil` -> good only; F4 `<a href=https://x.example/>Click
here</a>` keeps the name; F3 NUL stripped from names). F5 still fails in loop-3's probe -- the only loop-3 extractor
finding still open, as intended.

Functional clauses CONFIRMED by probe: attachment contentUrl taken; `MessageReference` (any case) skipped; attachment wins
the dedupe over the same URL as a body href (contentUrl with raw spaces and href with `%20` collapse to one row, kind
file, attachment name); href only from the attribute NAMED href (`HREF` yes, `data-href` no, `title="href=..."` no);
blockquote depth 3 and `<!-- -->` skipped while later text is kept; cap 25 across attachments + body; cleanUrl rejects
`javascript:`, `data:`, `ftp:`, space in host, NUL, `//x`, `https:\\x`; path whitespace encoded (`a%20b%09c`); plain
text bare URLs.

**Timing (Bun 1.4.4, 4 cores, two runs each, `extractTeamsLinks` on a 64 000-char HTML body, 0 links found):**

| shape (repeated to 64 KB) | run 1 | run 2 | at 28 KB |
|---|---|---|---|
| `<a "` | 2 600 ms | 2 598 ms | 1 095 ms |
| `<a '` | 2 641 ms | 2 581 ms | 1 037 ms |
| `<a\n` | 1 582 ms | 1 500 ms | - |
| `<a ` | 1 558 ms | 1 486 ms | 1 047 ms |
| `<a b="x" ` | 1 434 ms | 1 362 ms | - |
| `<p "` | 1 276 ms | 1 264 ms | - |
| `<a href` | 1 187 ms | 963 ms | - |
| `<a title="` | 1 035 ms | - | - |
| loop-3 F2 shapes (`<`+`a`*n, `<blockquote `) | 0 ms / 417 ms | - | - |

Split for `<a "` at 64 KB: `ANCHOR_OPEN` 1 355 ms + `TAG` 1 244 ms. Both share `ATTRS` (`teams-links.ts:124`, bound
`{0,8192}` tokens; a quoted run `"<a "` is ONE token, so each `<a` start walks the rest of the body). Lowering the bound
(scratch benchmark, not committed): 1024 tokens -> 206 + 194 ms; 256 -> 52 + 48 ms.

New findings:

| id | severity | file:line | input | observed | expected |
|---|---|---|---|---|---|
| G1 | **LOW-MEDIUM (CPU)** | `teams-links.ts:124-125`, `:140` (`ATTRS` `{0,8192}` used by `ANCHOR_OPEN` and `TAG`) | `'<a "'.repeat(16000)` (64 KB HTML body) | **2.5-2.6 s** per message, repeatable; ~1.1 s at 28 KB (the real Teams size ceiling). Not a regression from loop 3 (loop 3 measured T1 at 1 016 ms) -- the claim's own `<=64 KB -> <1 s` bound is what fails | under 1 s. Measured lever: token bound 1024 -> ~0.4 s total |
| G2 | LOW (contrived, userinfo class) | `teams-links.ts:209` decodes the visible text, then `cleanUrl` (`:43`) decodes it AGAIN | `<p>https://good.example&amp;#64;evil.example/x</p>` (the reader sees the literal text `...example&#64;evil...`) | stored `https://good.example@evil.example/x` (host evil.example) | decoded once: the visible text holds `&#64;`, not `@`. Same double decode turns a shown `&amp;#0;` into a dropped link. Plain-text bodies are entity-decoded once though they hold no entities by definition (`:215`) |

Whether Teams/Graph can emit G1's raw `<a "` body from a user (the composer escapes `<` as `&lt;`) is unverified; a
Graph-API sender can.

### C4 library.server.ts storage -- **CONFIRMED**

Read `library.server.ts:76-96` (DDL) and `:731-880`. Probes (`verify-teams-links-attack-4.test.ts`, "C4 controls", 3/3 pass):
- 1000 messages x 25 links through `saveTeamsLinks` with a fake pool: 25 000 rows written in several statements, each
  statement **4 400 params** (400 rows x 11, `LINK_BATCH` `:754`) < 65 535; no statement contains `category_override`;
  every statement is `ON CONFLICT (owner_email, chat_id, message_id, url) DO UPDATE`; no key repeats inside one
  statement. Postgres's "cannot affect row a second time" error cannot arise: `teams-log.ts:328-333` keeps one message
  per (chatId, messageId) (last copy wins) and the extractor keeps one link per URL per message.
- `message_url`: `javascript:` and `data:` webUrl -> null; `https://...` kept (`cleanUrl` at `:771`). Owner lower-cased.
- `dedupeTeamsLinks`: one row per URL, newest first; for a URL re-shared after a Move-to (newest row override null),
  the newest NON-NULL override ("Finance", not the older "Old") is kept -- loop-1 D2 fixed.
- `setTeamsLinkCategory` (`:866-879`): `UPDATE ... WHERE lower(owner_email) = ANY($1) AND url = $2`, so null clears every
  row of the URL in the caller's owner set; `cleanCategory` (`library-core.ts:138`) never returns null (empty ->
  "General"), so a bad name cannot silently clear. `listTeamsLinks` is scoped by the same `ANY($1)`.

Observation (LOW, not a claim failure): `listTeamsLinks` fetches `ORDER BY sent_at DESC LIMIT 5000` BEFORE the dedupe.
Rows inserted after a Move-to carry no override; if an owner passes 5 000 link rows, a URL whose only override-bearing
rows are older than the 5 000th row shows as automatic. Needs >5 000 stored links.

### C7 scoping -- **CONFIRMED** (known caveat unchanged)

`library.functions.ts:37-62`: `listTrinnexLibraryFn` resolves `callerEmail(caller)` (empty -> empty listing), then
`callerOwners(caller)` (`proposals.server.ts:275-280`, `scopeOf(resolved email, [entra_email])`), falling back to
`[email]`, and passes that set to `listTeamsLinks`. `setTeamsLinkCategoryFn` (`:201-216`) does the same and passes the set
to `setTeamsLinkCategory`; zod limits url to 2048 and category to 200. **Caveat state, as instructed (not
re-litigated):** `callerEmail` still trusts `caller.entra_email` as sent by the client (`:15-19`, falls back to it when
`resolveTaskEmail` returns nothing). Unchanged since loop 1; owner decision still pending.

### Reduced-depth re-checks

**Probe-mechanics correction.** Loop 1's `B1` (C2 differential) and `E1` (C5 `suggestCategory` differential) are
`test.skipIf(!haveParents)` and need `*.parent.ts` copies of the pre-PR sources beside the live ones. Without them the
file reports **37 pass, 2 skip, 2 fail** -- the "37/39" baseline counted the two skips as nothing. This loop wrote the
three parents from `5428385d^` (untracked, deleted after, never committed): **39 pass, 0 skip, 2 fail** (C3c, D5 only).
So B1 and E1 actually executed and passed this loop.

| claim | verdict | evidence |
|---|---|---|
| C2 links never change text / hash / stored content | **CONFIRMED** | B1 byte-identical differential vs pre-PR parser + source-item PASSES (with parents). B2 PASSES. `source-item.ts:142-149`: `links` appears only on the type; `teamsContent` / hash never read it. `teams-log.ts:327` extracts separately from `textOut` |
| C3 ingest pass | **CONFIRMED** | `ingest-pass.ts:152` owner = `cfg.ownerLogins[0]`; `:224-230` only `m.links?.length` messages, `withTimeout(..., SAVE_LINKS_TIMEOUT_MS=20_000)` (`:35-41`), any throw -> `linksStatus=error:<category>`, status still ok. Suite TL-P1..P5 pass (TL-P5: a never-settling save -> `ok` + `error:timeout`). Loop-1 C3a, C3b pass; C3c fails only because its bun timeout is 300 ms vs the 20 s guard. **Radius challenge:** the extractor itself runs synchronously in `parseTeamsLog` (`teams-log.ts:327`) BEFORE that guard, so G1's ~2.6 s per crafted message adds to the pass's wall time; it does not change the result |
| C5 binTeamsLinks | **CONFIRMED** | E1 fuzzed differential of `suggestCategory` vs `5428385d^` PASSES (the body was refactored into `normForCategory` / `matchCategoryWords`, so the text differs; behaviour does not). E2 (roster is data), E3 (override wins, even off-roster), E4 (chat affinity needs >=2) pass. Suite 23/23 |
| C6 TrinnexLibraryView | **CONFIRMED by code read; UI-UNVERIFIED** | `TrinnexLibraryView.tsx:499, 529, 532`: all three anchors `target="_blank" rel="noopener noreferrer"`. `:509-526`: select `value=""`, `if (!v) return` (placeholder no-op), `act:auto` -> null, `act:new` -> prompt, `cat:` prefix sliced; category options rendered as `cat:${c}`. `dangerouslySetInnerHTML` count in the file: 0. No browser run this loop (no dispatch allowed) |
| C8 backfill `teams_links_only` | **CONFIRMED** | `correspondence-backfill.ts:54` env flag (workflow input `teams_links_only` -> `BACKFILL_TEAMS_LINKS_ONLY`, `correspondence-backfill.yml:31,146`); `:141-174` the branch only parses Teams versions, calls `saveTeamsLinks` when `apply`, reads `listLibrary` categories, and `process.exit(0)` before the email / Teams-ledger / sent / Fireflies code at `:176+`. Top level before `:141` only imports and checks config. Logs: version timestamp, counts, bin SIZES (no names, no URLs) |

`npx tsc --noEmit -p .` re-run standalone: exit 0.

## Verdict

| # | claim | verdict |
|---|---|---|
| C1 | extractTeamsLinks | **REFUTED** -- functional clauses all hold; the `<=64 KB never >1 s` clause fails (G1: 2.5-2.6 s, repeatable) |
| C2 | links outside text/hash/content | CONFIRMED |
| C3 | ingest pass + 20 s guard | CONFIRMED |
| C4 | storage, dedupe, override | CONFIRMED (LIMIT-5000 observation) |
| C5 | binTeamsLinks | CONFIRMED |
| C6 | Library view | CONFIRMED by code; UI-UNVERIFIED (no browser run) |
| C7 | scoping | CONFIRMED (client-sent email still trusted; owner decision pending) |
| C8 | backfill links-only | CONFIRMED |

Loop-3 F1-F4 are FIXED (controls pass). F5 is the only loop-3 extractor finding still open (backlog by decision).
New: G1 LOW-MEDIUM (CPU), G2 LOW (double decode).

**FIX FIRST** for C1 as claimed. The fix lever is measured: an `ATTRS` token bound of 1024 brings the worst shape to
about 0.4 s. If the owner instead accepts a ~2.6 s worst case on a crafted Graph-API message (and relaxes the claim),
the remaining state is **MERGE-PENDING-UAT**: the code is already merged and deployed, but the From Teams view and its
Move-to select have still had no browser run, so the work is NOT YET UAT-VERIFIED.
