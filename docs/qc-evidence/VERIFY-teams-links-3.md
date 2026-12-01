<!--
WHAT:       Independent verification (loop 3) of the Teams-links fix round 2, commit 54b84002 on
            origin/claude/loving-edison-w0ktwb, against loop 2's findings R1-R8.
WHY:        Loop 2 (VERIFY-teams-links-2.md, branch claude_verify-teams-links-2) returned FIX FIRST with R1 (MEDIUM,
            quadratic trim, 316 s at 200 KB) plus R2-R8. This pass checks each fix and looks for regressions in the
            changed code only (teams-links.ts). Code reading, local suites and probes only: no workflow, no DB, no browser.
SUPERSEDES: nothing. VERIFY-teams-links-2.md stays valid for ccd1a448.  SUPERSEDED-BY: nothing -- current.
EVIDENCE:   scripts/verify-teams-links-attack-3.test.ts on branch claude_verify-teams-links-3 (11 tests: 6 failing = findings
            F1-F5, 5 controls passing). Loop 2's probe file re-run: 17/17 pass at 54b84002.
-->

# VERIFY teams-links, loop 3

Base: `origin/claude/loving-edison-w0ktwb` **54b84002** ("Teams links: fix verifier loop 2 regressions"), fetched
2026-12-01. Diff vs ccd1a448: `teams-links.ts` +79/-30 and `scripts/teams-links.test.ts` +51.

## Suites (observed at 54b84002)

| command | result |
|---|---|
| `bun test scripts/teams-links.test.ts` | 43 pass, 0 fail |
| `bun test scripts/trinnex-library.test.ts` | 23 pass, 0 fail |
| `bun scripts/correspondence-ingest.test.ts` | 201 passed, 0 failed |
| `npx tsc --noEmit -p .` | exit 0 |
| loop 2 `scripts/verify-teams-links-attack-2.test.ts` (with origin/main's extractor beside it for R2) | **17 pass, 0 fail** |
| `bun test scripts/verify-teams-links-attack-3.test.ts` (new) | 5 pass, 6 fail. Each failure is a finding below |

## R1-R8

Timings use Bun 1.4.4 on this container. Each `ms/n` is the time and the number of links found.

| id | verdict | evidence |
|---|---|---|
| R1 quadratic `trimBareUrl` | **FIXED** | Bare URL + 200 KB of `)`: 316 741 ms at ccd1a448, now **1 ms**. 60 KB `)` in HTML: 21 856 ms, now 1 ms. 60 KB `]`: 21 362 ms, now 0 ms. `trimBareUrl` is a single count followed by a single backward walk. Side effect: the 2048 cap now runs BEFORE the trim, so a URL followed by more than 2 KB of `)` is dropped (0 links; main found 1). That input is unrealistic. Observation only |
| R2 tag/attr floods slower than main | **PARTIAL** | The loop-2 shapes now beat ccd1a448 and sit closer to main. At 64 KB: T1 `<a title="` main 506, ccd1 3 722, **now 1 016 ms**. T3: 576 / 7 071 / **728**. T16: main **62 562** / 2 967 / **737**. T19: 429 / 2 462 / 759. New shapes the bounded `TAG` regex still handles badly are listed as F2 |
| R3 `title="see href=..."` spoof | **PARTIAL** | The loop-2 probe passes, and `data-href` is now ignored too (an improvement: main picked `data-href`). A quote inside an UNQUOTED value still spoofs (F1) |
| R4 unclosed `<a>` / `<a .../>` swallows later URLs | **FIXED** | Both loop-2 probes pass. `<a href=A>see <a href=B>b</a></a>` keeps A and B. Cost: the name of an unclosed anchor is now null (by design). Also F4 |
| R5 URL in `<!-- -->` listed | **FIXED** | The probe passes. Side effect: comments are stripped without regard to tags (F5) |
| R6 NUL in stored URL | **FIXED for URLs** | `&#x0;` and `&#0;` in an href or contentUrl both return null. C0 controls are rejected. The same NUL in a link NAME still gets through (F3, pre-existing) |
| R7 whitespace inside host encoded as `%20` | **FIXED** | `https://good.example evil.example/`, `https://exa\nmple.com/x` and `https://good.\texample/x.pdf` all return null now. The host may not contain `\s` or a backslash and must end at `/`, `?`, `#` or the end of the string. Path whitespace is still encoded (`/a%20b?c%20d#e%20f` kept) |
| R8 more than 50 nested blockquotes | **FIXED** | 51-deep passes. `stripQuoted` is one linear depth scan, and 10k nesting runs in under 20 ms |

## Hunt results (changed code only)

Scheme and host bypasses, all **CLOSED** (control C1 passes in quoted href and attachment contentUrl):
- `https:\\evil`
- `https://good.example\@evil` (main and ccd1 STORED this one, so this is a new fix)
- `https:/\evil`
- `ht&#9;tps:`
- `&#x20;javascript:`
- `java&#x73;cript:`
- `data&#x3a;`
- `//evil`
- NBSP in the host (ccd1 stored `%20`)
- `&#x0;`
- space in the host

Still stored, unchanged from main: `https://good.example@evil.example/` and `...%5C@evil...`. These are the userinfo class
loop 2 already logged.

Anchor text containing another `<a`: both links kept (C3). `<a href="x"/>`: link kept, name null (see F4).
`</a >` with a space: handled.

Realistic Teams corpus: 47 shapes diffed main / ccd1a448 / 54b84002. All realistic shapes are identical across the three
versions:
- SharePoint anchor with title and `&amp;` query
- mention
- Teams reply blockquote
- Outlook `o:p`
- hosted-content `img`
- code block
- `<attachment>`
- emoji
- list
- multi-line anchor
- Wikipedia paren in text

**No link present at ccd1a448 is lost at 54b84002 on any realistic shape.** Only one shape loses a link: the contrived F5.
Names became null in 5 shapes:
- S2 and S3 (F4)
- S4, S30 and S43 (an unclosed anchor; by design)

### Findings

| id | severity | file:line | input | observed | expected |
|---|---|---|---|---|---|
| F1 | **LOW-MEDIUM (link spoof, R3 sibling)** | `teams-links.ts:122` (`ATTR` unquoted value `[^\s"'>]+`, and the name class skips `"`) | `<a title=x"href=https://evil.example/" href="https://good.example/">good</a>` (also the `'` variant) | stored `https://evil.example/` named "good". main stored good | `https://good.example/`. HTML5 says an unquoted value runs to whitespace or `>`, and a `"` inside it is literal. `ATTRS` (`:119`) has the same mismatch: it treats any `"` as opening a quoted run, so tag boundaries can also differ from a browser. Whether Teams/Graph ever emits an unquoted attribute is unverified. Graph normally serialises with quotes |
| F2 | **LOW-MEDIUM (CPU)** | `teams-links.ts:132` (`TAG = <\/?[a-z][a-z0-9-]*${ATTRS}>`) | `"<" + "a".repeat(20000)`, or `"<blockquote ".repeat(1700)` (20 KB, no `>`) | **1 074 ms / 1 097 ms** per message (main: about 0 ms and 20 ms). The curve is quadratic up to about 9 KB, then levels off at about 1.1 s because of the `{0,8192}` bound. It is the same at 28 KB and 64 KB. Cause: the tag name `[a-z0-9-]*` gives characters back to `ATTRS`, so it backtracks. The extractor runs on every message on every pass, so N crafted messages cost about N x 1.1 s per pass | linear. **Measured fix:** add `(?![a-z0-9-])` after the tag name. N1 goes from 718 ms to 0 ms and N3 from 848 ms to 126 ms, with identical output (scratch benchmark, not committed) |
| F3 | LOW (pre-existing; R6 class) | `teams-links.ts:98-101` (`cleanName`), `library.server.ts:767` | `<a href="https://ok.example/">a&#0;b</a>`, or an attachment `name: "a\u0000b"` | the name holds U+0000. Postgres TEXT rejects 0x00, which fails the whole batch INSERT (known PG behaviour, not executed here). The result is `linksStatus=error` on every pass | strip C0 controls from names as `cleanUrl` now does for URLs |
| F4 | LOW (name only) | `teams-links.ts:187` (`/\/\s*$/.test(mm[1])` treats a trailing `/` as self-closing) | `<a href=https://x.example/>Click here</a>`, or `<a href="https://x.example/"/>text</a>` | link kept, name **null**. ccd1a448 gave "Click here" / "text" | HTML5 ignores `/>` on the non-void `<a>`, and in an unquoted value the `/` belongs to the value. The name should be kept |
| F5 | LOW (contrived) | `teams-links.ts:138` (comment strip ignores tags) | `<a title="<!--" href="https://a.example/">a</a> x <a title="-->" href="https://b.example/">b</a>` | a.example LOST. ccd1a448 found both | both |

Other observations:
- A lone-surrogate entity (`&#xD800;`) in a URL is kept. node-pg encodes it as U+FFFD, so it does not fail.
- ZWSP in a host is kept. UTS46 deletes ZWSP, so the URL goes to the same host and is not a spoof.

## Verdict

R1-R8: 6 FIXED (R1, R4, R5, R6 for URLs, R7, R8) and 2 PARTIAL (R2, R3). The MEDIUM blocker R1 is closed: 316 s
became 1 ms.

New findings: 2 LOW-MEDIUM (F1 a spoof sibling of R3; F2 about 1.1 s CPU per crafted message, bounded) and 3 LOW (F3
pre-existing, F4 and F5 names or contrived).

**Verdict: FIX FIRST**, and the fix is small. The two LOW-MEDIUM items are each a one-line regex change:
- F1: make the unquoted value `[^\s>]+`, and recognise a quote only right after `=`.
- F2: add `(?![a-z0-9-])` after the tag name in `TAG`. This is measured.

F3 (strip C0 controls from names) is a third cheap line. F4 and F5 can be logged as rows.

If the owner accepts F1 and F2, on the grounds that Graph serialises quoted attributes and a crafted message costs at most
about 1 s, this becomes **MERGE-PENDING-UAT**. The Move-to select change (loop 2, defect 11) has still had no browser run.
