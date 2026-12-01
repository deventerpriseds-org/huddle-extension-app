<!--
WHAT:       Independent verification (loop 2) of the Teams-links fix round, commit ccd1a448 on
            origin/claude/loving-edison-w0ktwb, compared with origin/main 0908fe5f.
WHY:        Loop 1 (VERIFY-teams-links-1.md) found 11 defects. This pass checks each fix, confirms defect 1 (the trusted
            caller email) is unchanged, and looks for regressions the new regexes and helpers introduced. Code reading,
            local suites and new probes only: no workflow dispatched, no database touched, no browser run.
SUPERSEDES: nothing. VERIFY-teams-links-1.md stays valid for 0908fe5f.  SUPERSEDED-BY: nothing -- current.
EVIDENCE:   scripts/verify-teams-links-attack-2.test.ts on branch claude_verify-teams-links-2 (17 probes, 10 failing; each
            failure is a finding below). The suite runs are listed below.
-->

# VERIFY teams-links, loop 2

Base: `origin/claude/loving-edison-w0ktwb` ccd1a448, fetched 2026-12-01. Diff vs `origin/main` 0908fe5f: 7 files,
+166/-28.

## Suites run (observed at ccd1a448)

| command | result |
|---|---|
| `bun test scripts/teams-links.test.ts` | 35 pass, 0 fail |
| `bun test scripts/trinnex-library.test.ts` | 23 pass, 0 fail |
| `bun scripts/correspondence-ingest.test.ts` | 201 passed, 0 failed |
| `npx tsc --noEmit -p .` | exit 0 (with the scratch `*.parent.ts` and `*.main.ts` files moved out of `src/`) |
| loop 1 `scripts/verify-teams-links-attack.test.ts`, re-run | 39 pass, 2 fail. Both failures are probe mechanics, explained below |
| `bun test scripts/verify-teams-links-attack-2.test.ts` (new) | 7 pass, 10 fail. Every failure is a regression finding (R1-R8) |

The loop-1 re-run had 2 failures, and both come from how the probes were written:
- C3c waits 300 ms, but the new default timeout is 20 s. Re-run with `saveTeamsLinksTimeoutMs: 150`, the pass
  returned with `linksStatus: "error:timeout"`.
- D5 called `.not.toMatch` on a value that is now `null`. Null means the javascript: webUrl was filtered out.

## Loop-1 defects

I rebuilt the numbering from the loop-1 document and the `D#` labels in the fix commit's comments. Where the two sources
disagree, the finding is named so the row can be matched to it.

| # | defect (loop 1) | verdict | evidence |
|---|---|---|---|
| 1 | Library server functions trust the caller email the browser sends (C7) | **UNCHANGED, as intended. Barely worse** | `library.functions.ts` and `proposals.server.ts` have no diff vs main. One side effect: `listTeamsLinks` now also returns `chatId`, so a forged caller would also receive Teams chat ids. That is minor extra data on the same exposure |
| 2 | Move-to lost when the same URL is re-shared in a newer message (D4) | **FIXED** | Probe D4 runs against an in-memory table that applies the real UPDATE. Board survives a re-share. **Automatic (`setTeamsLinkCategory(null)`) nulls every row of the URL**: the UPDATE has no message_id filter, and every row is null afterwards. The listing then gives `override: null` and `binnedBy` is not "owner". A later Move-to Finance plus a newer re-share keeps Finance on the newest row |
| 3 | attachment contentUrl with raw spaces dropped (A20) | **FIXED** | `.../Shared Documents/Q3 plan.docx` is stored as `Shared%20Documents/Q3%20plan.docx`. Side effect: see R7 |
| 4 | bare Wikipedia URL loses its `)` (A6) | **FIXED** | Loop-1 A6 passes, and A6c (a wrapping paren is still trimmed) passes. Side effect: R1, a new quadratic slowdown |
| 5 | nested `<blockquote>` leaks the outer quote's link (A12) | **FIXED** | Loop-1 A12 passes, and P1 (2-deep) passes. Corner case: R8 (more than 50 levels) |
| 6 | hex entity, unquoted href, `>` in an attribute, unclosed `<a>`, bare URL in an href-less `<a>` (A3/A4/A10/A11/A17) | **FIXED** | All five loop-1 probes pass, and P1 passes. Side effects: R3, R4, R5 |
| 7 | javascript: message webUrl stored unfiltered (D5 probe; D8 in the fix commit) | **FIXED** | `teamsLinkRows` column 9 is `null` for `javascript:`, ` JaVaScRiPt:` and `data:`. An https webUrl is kept |
| 8 | chat affinity keyed by display name (E5) | **FIXED** | Probe E5: two chats both called "Meeting" with ids c1 and c2 no longer pull each other's items, and the same id still does. `listTeamsLinks` now selects `chat_id` |
| 9 | a hung saveTeamsLinks holds the pass (C3c) | **FIXED** | A 150 ms override reported `error:timeout`, and the default is 20 000 ms. Note: the losing save is not cancelled and keeps its pg connection until it settles. That is acceptable for a side view |
| 10 | dedupe by exact URL string / anchor text that shows another URL (A16/A18, logged as observations, not defects) | **NOT CHANGED** | No URL normalisation was added. Loop 1 counted these as observations, so this is not a refutation |
| 11 | a category named `__new` / `__auto` collides with the select sentinels (D11) | **FIXED by reading the code. UI-UNVERIFIED** | Options are now `cat:<name>`, `act:new` and `act:auto`, with `v.startsWith("cat:")` then `slice(4)`. A category literally named `act:new` becomes `cat:act:new` and still works. I did not run this in a browser |

## Regression hunt (ccd1a448 vs 0908fe5f)

Timings and differential results come from scratch scripts that compare origin/main's `teams-links.ts`
(`git show origin/main:...`, NOT committed) with the fix. Bun 1.4.4 (JavaScriptCore), on this container.

### Timing (catastrophic backtracking / quadratic work)

| input | 0908fe5f | ccd1a448 |
|---|---|---|
| T10 bare URL + 20 KB of `)` | 0 ms | **2 588 ms** |
| T10 bare URL + 60 KB of `)` | 1 ms | **21 370 ms** |
| T10 bare URL + 200 KB of `)` | 2 ms | **316 741 ms** |
| T11/T12 bare URL + 20 KB of `]` (text or HTML) | 0-1 ms | 2 572-2 601 ms |
| T9 bare URL + 20 KB of `.` | 0 ms | 2 ms |
| T1 200 KB of `<a title="` (unclosed quote) | 5 603 ms | **12 241 ms** |
| T1 60 KB | 525 ms | 3 367 ms |
| T3 60 KB of `<a href=x ` (no `>`) | 574 ms | 2 521 ms |
| T5 60 KB of `<b title="` | 62 ms | 1 002 ms |
| T7 10k nested blockquotes | 1 ms | 18 ms (but see R8) |
| T16 20 KB of `<a href="x" t="` | 1 768 ms | 1 362 ms |
| T13/T14 unclosed `<blockquote>` repeated | 11-13 ms | 0-4 ms |

There is no exponential blow-up. The worst cases are quadratic.

### Findings

| id | severity | file:line | input | observed | expected |
|---|---|---|---|---|---|
| R1 | **MEDIUM** | `teams-links.ts:55-63` (`trimBareUrl`) | a bare URL followed by a long run of `)` or `]` | Each loop iteration calls `count()`, which splits the whole string twice, so the work is O(n^2): 20 KB takes 2.6 s and 60 KB takes 21 s. The 2048 cap is applied only after the trim (`:44` runs before `:49`). The extractor runs on every message of the Teams file on every pass (`teams-log.ts:327`), so one crafted message from any chat participant stalls each ingest pass | Linear, as main was (2 ms). Cheap fix: check the length first, or keep running counts |
| R2 | LOW | `teams-links.ts:96-100` (`ATTRS`, `ANCHOR_WITH_HREF`, `TAG`) | unclosed-quote / no-`>` tag floods | Quadratic, as on main, but 2-15x slower (table above) | No worse than main |
| R3 | LOW-MEDIUM (link spoof) | `teams-links.ts:98,140` (`HREF.exec(mm[1])`) | `<a title="see href=https://evil.example/" href="https://good.example/">good</a>` | stored `https://evil.example/` named "good" (main stored good) | `https://good.example/`: `HREF` ignores quoting, while `ATTRS` respects it. The pre-existing `data-href=` variant (word boundary at `-`) also still picks the wrong value, on main as well |
| R4 | LOW | `teams-links.ts:99,144-146` | `<p><a href="https://a.example/">a</p><p>also https://b.example/</p>`, and also `<a href="..."/> then https://after.example/` | b.example / after.example are LOST. The unclosed anchor swallows the rest of the message, and its name becomes "a also https://b.example/". Main found b.example / after.example (it lost a.example instead) | both URLs |
| R5 | LOW | `teams-links.ts:100` (`TAG` no longer matches `<!-- -->`) | `<!-- tracking https://hidden.example/pixel --><p>hello</p>` | `https://hidden.example/pixel` listed | nothing, as on main |
| R6 | LOW (pre-existing class, widened) | `teams-links.ts:37` | `<a href="https://ex.example/&#x0;x">` | the URL contains U+0000. Postgres text rejects 0x00 (known PG behaviour; not executed here), which would fail the WHOLE batch INSERT, so `linksStatus=error`, and that holds for every pass while the message is in the file. The decimal `&#0;` path had the same flaw on main | NUL (and control chars) rejected or stripped |
| R7 | LOW | `teams-links.ts:47-48` | href `https://good.example evil.example/`, href `https://exa\nmple.com/x`, attachment `https://good.\texample/x.pdf` | stored `https://good.example%20evil.example/` (unparseable by `new URL`), `https://exa%20mple.com/x` (browsers strip a raw newline, so the real target was example.com) | the space encoding should apply to path/query only. A whitespace inside the authority should drop the URL, as main did. Not a scheme or host bypass: these URLs are broken, not spoofed |
| R8 | LOW (unrealistic depth) | `teams-links.ts:106-111` | 51 nested blockquotes, then `<p>https://own.example/</p>` | own link LOST: after 50 passes the leftover opening tag hits the "unclosed = all quote" rule. Main found it. The intended "unclosed `<blockquote>` hides the rest" also drops a sender link after a stray unclosed quote. That is by design, but a change | own link found |

Checked and found CLOSED (P2, passing). Each of these was tried in quoted href, unquoted href and attachment contentUrl,
and none passes:
- `https:// evil`
- `java&#x73;cript:`
- `https:/\\evil`
- `jav&#x0A;ascript:`
- `&#x6A;avascript:`
- leading-space `javascript:`
- `javascript&#x3a;`
- `data&#x3a;`
- protocol-relative `//evil`

`https://good&#x40;evil` now decodes to a userinfo URL (`good@evil`). The decimal `&#64;` already did that on main, so this
class is pre-existing.

Differential corpus: 42 realistic and edge Teams bodies. 24 are identical. Of the 18 that changed:
- **Improvements (11):** raw-space attachments, the Wikipedia paren, balanced `[1]`, hex `:`, the href-less anchor URL,
  unclosed `<a>`, `<a-chip>`, and similar.
- **Regressions (7):** R3, R4 twice, R5, R7 twice, R8 depth 51.

All realistic shapes are unchanged: a Teams anchor with a title, an auto-linked URL, a mention, a reply blockquote, a list,
a code block, an emoji, Outlook `o:p`/`v:imagedata`, and hosted-content images.

`library.server.ts` `dedupeTeamsLinks`: the override is taken from the newest row whose override is non-null, and
`r.override` truthiness treats `""` as unset. Every UPDATE path writes all rows of a URL, so rows can disagree only after a
newer re-share inserts a null. The probe confirms that **Automatic really clears** the override.

## Verdict

PASS: 9 of defects 2-11 fixed (9 and 11 with notes; 11 is UI-UNVERIFIED). NOT CHANGED: 10 (an observation, not a
defect). Defect 1 unchanged, as intended.
New regressions: 1 MEDIUM (R1), 1 LOW-MEDIUM (R3), 6 LOW.

**Verdict: FIX FIRST.** The fix is small. Bound R1: apply the 2048 cap before `trimBareUrl`, or keep paren and bracket
counts incrementally. Make `HREF` quote-aware for R3, for example by matching href with the same `ATTRS` alternation.
R4-R8 are low and can be logged as rows. If the owner accepts R1 as an unrealistic input, this becomes MERGE-PENDING-UAT,
because the Move-to select change (defect 11) has had no browser run.

## Addendum: 200 KB timing for T10

Observed: bare URL + 200 KB of `)`: 0908fe5f **2 ms**, ccd1a448 **316 741 ms (5 min 17 s)**, one link both. That confirms R1 is quadratic at the size the brief asked for. A Teams message body is capped at roughly 28 KB, which by the measured curve costs about 5 s per crafted message per pass.
