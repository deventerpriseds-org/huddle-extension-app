<!--
WHAT:       Independent verification (loop 1) of "Teams chat links + attachments in the Trinnex Library" and its
            router-like grouper, claims C1..C7, against origin/main 0908fe5f (squashes 5428385d PR #308, 0908fe5f PR #310).
WHY:        The owner asked for "all links and attachments from the teams chat file available in the trinnex library
            view" and "a router-like grouper to keep the files binned dynamically". This pass tries to disprove the
            builder's claims from scratch. Code reading, local suites and new probes only: no workflow dispatched,
            no database touched, no browser run.
SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
EVIDENCE:   scripts/verify-teams-links-attack.test.ts (41 probes on this branch; failing probes are findings);
            suites run locally at 0908fe5f, listed below.
-->

# VERIFY teams-links, loop 1

Base: `origin/main` 0908fe5f, fetched 2026-12-01, worktree HEAD equal to it.

## Suites run (observed)

| command | result |
|---|---|
| `bun test scripts/teams-links.test.ts` | 27 pass, 0 fail |
| `bun test scripts/trinnex-library.test.ts` | 23 pass, 0 fail |
| `bun scripts/correspondence-ingest.test.ts` | 200 passed, 0 failed (TL-P1..TL-P4 PASS) |
| `npx tsc --noEmit -p .` | exit 0 |
| `bun test scripts/verify-teams-links-attack.test.ts` (new) | 29 pass, 12 fail. Every failure is a finding listed below |

The differential probes (B1, E1) import the pre-PR sources from `git show 5428385d^:...` written beside the current files
as `*.parent.ts`. Those files were NOT committed. B1 was checked to make sure it can fail: putting `m.links` into
`contentHash` made B1 fail (hash `0c5d11b51f6e40` expected, `1d76777bcdfc70` received). The source was restored with
`git checkout`.

## Verdicts

### C1 extractTeamsLinks: UNPROVEN as stated (the core works; 8 adversarial inputs lose or leak links)
What holds (observed): http(s) attachments and anchors are kept. `messageReference` is skipped. Uppercase `<A HREF>`
works (A1). `&amp;` and decimal `&#58;` decode (A2). Nested tags inside `<a>` give the visible text as the name (A5).
Unicode is kept (A7). javascript:, data:, vbscript: and protocol-relative URLs never pass, in any letter case or
entity spelling, in href, attachment or bare text (A8). The 2048 limit holds exactly, and a 100k-character input
finishes in under 2s (A9). Uppercase `<BLOCKQUOTE>` is skipped (A13). The attachment wins and is listed first (A14).
The cap is exactly 25 with attachments first (A15). Odd shapes never throw (A19).
What fails (each is a failing probe):
- A3: a hex entity `https&#x3a;//` is not decoded, so the link is dropped.
- A4: an unquoted `href=https://...` is dropped.
- A6: a bare `https://en.wikipedia.org/wiki/Foo_(bar)` loses its `)`, so the stored URL is broken. An href keeps it (A6b).
- A10: a bare URL inside an `<a>` with no href is dropped. The visible-text pass removes every `<a>...</a>`.
- A11: an unclosed `<a href="...">` is dropped.
- A12: with nested `<blockquote>`, the outer quote's link leaks. The lazy `[\s\S]*?</blockquote>` stops at the inner
  close tag, so it comes through as the message's own link.
- A17: an attribute containing `>` before href (`title="a > b"`) drops the link.
- A20: an attachment `contentUrl` with a raw space (`.../Shared Documents/...`) is dropped, because `/\s/` rejects it.
  Whether the real flow writes raw spaces is UNVERIFIED. I could not reach learn.microsoft.com from this session
  (DNS refused). My recollection of Graph's example responses is that they show raw spaces, but that is inference
  only. The builder's run reports 25 file-only messages and only 27-28 file URLs, which is consistent with either case.
Observations, not counted as defects: de-duplication is by exact string, so host case or a trailing slash makes a
second row (A16). An anchor whose text shows one URL while its href points to another is stored with the text as its
name (A18).

### C2 text / contentHash / stored content unchanged: CONFIRMED
B1 compared the current parser plus `teamsSourceItem` against the pre-PR versions on four messages (three with links,
one without). For every message, `text` is identical, every field except `links` is identical, `contentHash` is
identical, and `JSON.stringify(content)` is identical. `teamsContent` has no `links` key. Code read:
`source-item.ts:212` hashes `[text, senderId, at, chatName]` only. `ledger.server.ts` `row()` stores `i.content`, not
`i.teams`. B2: the `[link]` text rule still applies.

### C3 ingest pass: CONFIRMED (with one observation)
C3a: only m1, m2 and m3 (the messages with links) reach saveTeamsLinks, under `ownerLogins[0]`. C3b: a failure was
compared with a successful run three ways: an async rejection, a synchronous throw from a non-async function, and a
thrown string. In each case the Teams status, `new` count, ledger rows and cursor were identical, and `linksStatus`
was `error:*`.
Observation (C3c, failing probe): a saveTeamsLinks that never settles holds the whole pass, because
`ingest-pass.ts:215` has no timeout. A hung pg query would therefore stall the Teams status record and the processing
loop. The claim was "throwing", so this is a robustness gap, not a refutation.

### C4 storage: REFUTED on "one row per URL" keeping the owner's Move-to (the rest CONFIRMED)
Confirmed with a mocked pool (D1-D3):
- 10,025 rows split into batches, each at or under 65535 params, with placeholders numbered 1..n per batch.
- The conflict key is `(owner_email, chat_id, message_id, url)`.
- The DO UPDATE never touches `category_override`.
- The owner is lower-cased.
- `listTeamsLinks` binds only the lower-cased, de-duplicated owner set.
- `setTeamsLinkCategory` updates `WHERE lower(owner_email) = ANY($1) AND url = $2` with the cleaned category.

REFUTED (D4): when the owner moves a URL and the same URL is later shared in a NEWER message, the daily upsert inserts
a new row (new message_id) with a NULL override. `dedupeTeamsLinks` (`library.server.ts:816`) keeps the newest row, so
the listing returns `override: null` and the owner's bin is silently lost. Observed: expected "Board", received null.

### C5 grouper: CONFIRMED (with one low finding)
- E1: `suggestCategory` was compared against the pre-PR version over 7 rosters x ~3,016 names (fixed edge cases plus
  3,000 seeded random strings). Every result was identical.
- E2: the roster is data, so the same row bins differently with a different roster on each call.
- E3: the override wins even over strong words, and even when it names a category not on the roster.
- E4: one independently binned item does not spread to its chat; two do.
- E6: `matchCategoryWords` is the word step only.

Finding (E5): affinity is keyed by `chatName`, and the rows carry no chat id (`library-core.ts:488-495`). Two
different chats with the same display name (for example "Meeting") therefore pull each other's items.

### C6 view: CONFIRMED by reading the code. The browser behaviour was NOT run: UI-UNVERIFIED by this pass
- Every anchor has `target="_blank" rel="noopener noreferrer"`.
- The file has no `dangerouslySetInnerHTML`, and every value renders as React text.
- `<select value="">` returns on an empty value, and the placeholder cannot fire a change.

javascript: trace: C1 keeps it out of `r.url` (A8). However `r.messageUrl` comes from the Teams file's `webUrl`
(`teams-log.ts:345`) with NO scheme filter. D5 (failing probe) shows `javascript:alert(document.domain)` reaching the
stored message_url, which is rendered at `TrinnexLibraryView.tsx:528`. The only guard is React 19.2.7's own
javascript: blocking. F1 (passing probe) confirms React's server render blocks it.
Low finding: a category literally named `__new` or `__auto` collides with the select's sentinel values (`:513-525`).
The Teams owner's own captures (#310 count-only checks) were run by the builder, not re-run here.

### C7 security scoping: REFUTED against a forged caller (inherited app-wide model)
`listTrinnexLibraryFn` and `setTeamsLinkCategoryFn` scope correctly to `callerOwners(data.caller)`. However
`data.caller.entra_email` is a value the browser sends (`library.functions.ts:15-18`, `proposals.server.ts:275-280`),
and no Entra token is verified. The repo's own `fireflies/minutes.functions.ts:13-14` calls this exact pattern spoofable
and verifies an idToken instead. A POST naming the owner's address therefore reads that owner's Teams links (chat
names, sender names, SharePoint URLs) and can write their overrides. This is the same identity model every Library
function already used. `VERIFY-trinnex-workspace-3.md` names it ("A spoofed CALLER would be a cross-owner read"), so
it predates these PRs, but PR #308 extends it to a new class of data. This conclusion comes from reading the code; I
made no live request, because that would read the owner's real data.
