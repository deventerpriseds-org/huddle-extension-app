// WHAT:       Offline tests for Teams links + attachments -> Trinnex Library (owner option A, 2026-12-01): the pure
//             extractor (external-feeds/teams-links.ts), its wiring into the Teams log parser, the stored row shape,
//             the batched upsert SQL, the per-URL de-dupe and the Library's label/search helpers.
// WHY:        Owner: "I need all links and attachments from the teams chat file to be available in the trinnex library
//             view". The parser used to drop attachments and turn every URL into "[link]".
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   .claude/actions.md ACT:teams-links-to-library.
// Run: bun test scripts/teams-links.test.ts
import { describe, expect, test } from "bun:test";
import { MAX_LINKS_PER_MESSAGE, cleanUrl, extractTeamsLinks, looksLikeFile } from "../src/features/huddle/lib/external-feeds/teams-links";
import { parseTeamsLog } from "../src/features/huddle/lib/external-feeds/teams-log";
import { teamsSourceItem, type TeamsMessage } from "../src/features/huddle/lib/correspondence/source-item";
import { dedupeTeamsLinks, saveTeamsLinks, teamsLinkRows, type TeamsLinkRow } from "../src/features/huddle/lib/trinnex/library.server";
import { teamsLinkLabel, teamsLinkMatches } from "../src/features/huddle/lib/trinnex/library-core";

const html = (content: string, extra: Record<string, unknown> = {}) => ({ body: { contentType: "html", content }, ...extra });

describe("extractTeamsLinks", () => {
  test("TL1 a shared file (attachment contentType reference) is a file with its name", () => {
    expect(extractTeamsLinks(html("", { attachments: [{ contentType: "reference", contentUrl: "https://contoso.example/sites/x/Shared%20Documents/Q3.pptx", name: "Q3.pptx" }] }))).toEqual([
      { url: "https://contoso.example/sites/x/Shared%20Documents/Q3.pptx", kind: "file", name: "Q3.pptx" },
    ]);
  });

  test("TL2 a quoted reply (messageReference), a card without contentUrl and a non-http URL are skipped", () => {
    const m = html("", {
      attachments: [
        { contentType: "messageReference", contentUrl: "https://teams.example/quoted", content: "{}" },
        { contentType: "application/vnd.microsoft.card.adaptive", content: "{\"body\":[]}" },
        { contentType: "reference", contentUrl: "javascript:alert(1)", name: "x" },
        { contentType: "reference", contentUrl: "file:///etc/passwd", name: "y" },
        null,
        "junk",
      ],
    });
    expect(extractTeamsLinks(m)).toEqual([]);
  });

  test("TL3 an <a href> keeps its visible text as the name, with &amp; decoded in the URL", () => {
    expect(extractTeamsLinks(html('see <a href="https://example.com/doc?a=1&amp;b=2" title="x">the spec</a> please'))).toEqual([
      { url: "https://example.com/doc?a=1&b=2", kind: "link", name: "the spec" },
    ]);
  });

  test("TL4 an anchor whose text IS the URL gets no name; single-quoted href works", () => {
    expect(extractTeamsLinks(html("<a href='https://example.com/x'>https://example.com/x</a>"))).toEqual([{ url: "https://example.com/x", kind: "link", name: null }]);
  });

  test("TL5 links inside quoted history (<blockquote>) belong to the earlier message and are skipped", () => {
    const got = extractTeamsLinks(html('<blockquote>old <a href="https://old.example/a">a</a> https://old.example/b</blockquote><p>new https://new.example/c.</p>'));
    expect(got).toEqual([{ url: "https://new.example/c", kind: "link", name: null }]);
  });

  test("TL6 bare URLs: trailing sentence punctuation trimmed; plain-text body too", () => {
    expect(extractTeamsLinks(html("<p>go to https://example.com/page), then (https://example.com/two!</p>")).map((l) => l.url)).toEqual([
      "https://example.com/page",
      "https://example.com/two",
    ]);
    expect(extractTeamsLinks({ body: "plain https://example.com/p?x=1, ok" })).toEqual([{ url: "https://example.com/p?x=1", kind: "link", name: null }]);
    expect(extractTeamsLinks({ body: { contentType: "text", content: "t http://example.com/q" } })).toEqual([{ url: "http://example.com/q", kind: "link", name: null }]);
  });

  test("TL7 the same URL as an attachment and a body link is ONE row, the attachment (file) wins", () => {
    const u = "https://contoso.example/sites/x/Plan.docx";
    const got = extractTeamsLinks(html(`<a href="${u}">Plan</a> ${u}`, { attachments: [{ contentType: "reference", contentUrl: u, name: "Plan.docx" }] }));
    expect(got).toEqual([{ url: u, kind: "file", name: "Plan.docx" }]);
  });

  test("TL8 Office/PDF body links and SharePoint share links count as files; web pages as links", () => {
    expect(looksLikeFile("https://x.example/a/report.PDF")).toBe(true);
    expect(looksLikeFile("https://tenant.sharepoint.com/:w:/r/sites/a/Doc.aspx?d=1")).toBe(true);
    expect(looksLikeFile("https://tenant.sharepoint.com/:x:/g/personal/abc")).toBe(true);
    expect(looksLikeFile("https://www.example.com/pricing")).toBe(false);
    expect(looksLikeFile("https://www.example.com/pdf-guide")).toBe(false);
  });

  test("TL9 a link dump is capped per message", () => {
    const body = Array.from({ length: 40 }, (_, i) => `https://example.com/p${i}`).join(" ");
    expect(extractTeamsLinks({ body }).length).toBe(MAX_LINKS_PER_MESSAGE);
  });

  test("TL10 mailto/tel/teams-internal hrefs without http(s), hostedContents images and emoji are not links", () => {
    expect(
      extractTeamsLinks(html('<a href="mailto:a@b.example">mail</a><img src="../hostedContents/abc/$value"><emoji alt="x"></emoji><at id="0">Pat</at>')),
    ).toEqual([]);
    // Verifier loop 1 (D3): a raw space is encoded, not a reason to drop the URL (SharePoint paths carry them).
    expect(cleanUrl("https://ok.example/a b")).toBe("https://ok.example/a%20b");
    expect(cleanUrl(`https://ok.example/${"a".repeat(3000)}`)).toBeNull();
  });

  test("TL11 a message with no body and no attachments yields nothing", () => {
    expect(extractTeamsLinks({})).toEqual([]);
    expect(extractTeamsLinks({ body: null, attachments: "x" })).toEqual([]);
  });
});

const CFG = { synthetic: false, subjectPrefix: "", notBeforeUtc: undefined, teams: { source: "teams", ownerSenderIds: ["owner-1"] } } as never;
const line = (messages: unknown[]) => JSON.stringify({ source: "teams", synthetic: false, chatId: "19:c1@thread.example", chatName: "Project chat", capturedUtc: "2026-11-20T23:00:00Z", messages });

describe("parseTeamsLog wiring", () => {
  const msg = {
    id: "m1",
    createdDateTime: "2026-11-20T14:00:00Z",
    body: { contentType: "html", content: '<p>Is <a href="https://example.com/spec">the spec</a> final?</p><attachment id="a1"></attachment>' },
    from: { user: { id: "user-2", displayName: "Pat Example" } },
    webUrl: "https://teams.example/l/message/1",
    attachments: [{ id: "a1", contentType: "reference", contentUrl: "https://contoso.example/Q3.xlsx", name: "Q3.xlsx" }],
  };

  test("TW1 a parsed message carries its links; the TEXT keeps the [link] rule unchanged", () => {
    const p = parseTeamsLog(line([msg]), CFG);
    expect(p.messages.length).toBe(1);
    expect(p.messages[0].links).toEqual([
      { url: "https://contoso.example/Q3.xlsx", kind: "file", name: "Q3.xlsx" },
      { url: "https://example.com/spec", kind: "link", name: "the spec" },
    ]);
    expect(p.messages[0].text).not.toContain("https://");
  });

  test("TW2 a file-only reply (no text) is still kept, with its attachment", () => {
    const p = parseTeamsLog(line([{ ...msg, body: { contentType: "html", content: '<attachment id="a1"></attachment>' } }]), CFG);
    expect(p.messages.length).toBe(1);
    expect(p.messages[0].links?.[0].kind).toBe("file");
  });

  test("TW3 a message without links has NO links key (stored shape unchanged for those)", () => {
    const p = parseTeamsLog(line([{ ...msg, body: { contentType: "text", content: "hello" }, attachments: [] }]), CFG);
    expect("links" in p.messages[0]).toBe(false);
  });

  test("TW4 links never touch the ledger content hash or the stored content (nothing re-processes)", () => {
    const p = parseTeamsLog(line([msg]), CFG);
    const withL = teamsSourceItem(p.messages[0], { path: "/x" });
    const { links: _drop, ...bare } = p.messages[0];
    const without = teamsSourceItem(bare as TeamsMessage, { path: "/x" });
    expect(withL.contentHash).toBe(without.contentHash);
    expect(JSON.stringify(withL.content)).toBe(JSON.stringify(without.content));
    expect(JSON.stringify(withL.content)).not.toContain("Q3.xlsx");
  });
});

const M = (over: Partial<TeamsMessage>): TeamsMessage => ({
  chatId: "19:c1",
  messageId: "m1",
  at: "2026-11-20T14:00:00.000Z",
  senderId: "u2",
  senderName: "Pat Example",
  senderIsApp: false,
  fromOwner: false,
  text: "x",
  chatName: "Project chat",
  webUrl: "https://teams.example/m1",
  ...over,
});

describe("storage", () => {
  test("TS1 one row per link per message, in INSERT column order, owner lower-cased", () => {
    const rows = teamsLinkRows("Dev@EnterpriseDS.io", [
      M({ links: [{ url: "https://a.example/1.pdf", kind: "file", name: "1.pdf" }, { url: "https://a.example/p", kind: "link", name: null }] }),
      M({ messageId: "m2", links: undefined }),
    ]);
    expect(rows).toEqual([
      ["dev@enterpriseds.io", "19:c1", "m1", "https://a.example/1.pdf", "file", "1.pdf", "Project chat", "Pat Example", false, "https://teams.example/m1", "2026-11-20T14:00:00.000Z"],
      ["dev@enterpriseds.io", "19:c1", "m1", "https://a.example/p", "link", null, "Project chat", "Pat Example", false, "https://teams.example/m1", "2026-11-20T14:00:00.000Z"],
    ]);
  });

  test("TS2 saveTeamsLinks: idempotent upsert, batched under the parameter limit, numbered placeholders line up", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const pool = { query: async (sql: string, params: unknown[]) => (calls.push({ sql, params }), { rowCount: params.length / 11, rows: [] }) };
    const msgs = Array.from({ length: 450 }, (_, i) => M({ messageId: `m${i}`, links: [{ url: `https://a.example/${i}`, kind: "link", name: null }] }));
    const n = await saveTeamsLinks("o@x.example", msgs, pool as never);
    expect(n).toBe(450);
    expect(calls.length).toBe(2);
    expect(calls[0].params.length).toBe(400 * 11);
    expect(calls[1].params.length).toBe(50 * 11);
    expect(calls[0].sql).toContain("ON CONFLICT (owner_email, chat_id, message_id, url) DO UPDATE");
    const maxPh = Math.max(...[...calls[1].sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    expect(maxPh).toBe(calls[1].params.length);
    expect(await saveTeamsLinks("o@x.example", [M({})], pool as never)).toBe(0);
    expect(calls.length).toBe(2);
  });

  test("TS3 the Library list is one row per URL (newest share wins), newest first, capped", () => {
    const r = (url: string, sentAt: string, chatName: string): TeamsLinkRow => ({ url, kind: "link", name: null, chatName, senderName: null, fromOwner: null, messageUrl: null, sentAt });
    const got = dedupeTeamsLinks([r("u1", "2026-11-10T00:00:00Z", "old"), r("u2", "2026-11-12T00:00:00Z", "b"), r("u1", "2026-11-15T00:00:00Z", "new")]);
    expect(got.map((x) => [x.url, x.chatName])).toEqual([["u1", "new"], ["u2", "b"]]);
    expect(dedupeTeamsLinks([r("a", "1", ""), r("b", "2", "")], 1).length).toBe(1);
  });
});

describe("Library helpers", () => {
  test("TU1 label: the name when given, else host + decoded last segment, else host", () => {
    expect(teamsLinkLabel("https://x.example/a", "Spec")).toBe("Spec");
    expect(teamsLinkLabel("https://x.example/sites/Shared%20Docs/Q3%20plan.docx", null)).toBe("x.example · Q3 plan.docx");
    expect(teamsLinkLabel("https://x.example/", "  ")).toBe("x.example");
    expect(teamsLinkLabel("https://x.example/bad%E0%A4%A", null)).toBe("x.example · bad%E0%A4%A");
  });

  test("TU2 search matches label, URL, chat and sender, case-insensitive", () => {
    const row = { url: "https://x.example/Q3.xlsx", name: "Budget", chatName: "Finance chat", senderName: "Pat Example" };
    for (const q of ["", "budget", "Q3.XLSX", "finance", "pat"]) expect(teamsLinkMatches(row, q)).toBe(true);
    expect(teamsLinkMatches(row, "nothing")).toBe(false);
  });
});

import { binTeamsLinks, matchCategoryWords, suggestCategory as suggest, teamsBinSignal } from "../src/features/huddle/lib/trinnex/library-core";

describe("router-like grouper (binTeamsLinks)", () => {
  const L = (url: string, chatName: string | null = null, name: string | null = null, override: string | null = null) => ({ url, name, chatName, override });

  test("TB1 the owner's own Move-to always wins over every automatic signal", () => {
    const [r] = binTeamsLinks([L("https://x.example/q3-budget.xlsx", "c", null, "Board pack")], ["Finance"]);
    expect([r.category, r.binnedBy]).toEqual(["Board pack", "owner"]);
  });

  test("TB2 a roster category's words in the SharePoint site/folder path bin it (noise segments ignored)", () => {
    const url = "https://t.sharepoint.com/:w:/r/sites/Apollo/Shared%20Documents/Plan.docx";
    expect(teamsBinSignal({ url, name: null, chatName: null }).trim()).toBe("Apollo Plan.docx");
    const [r] = binTeamsLinks([L(url)], ["Project Apollo", "General"]);
    expect([r.category, r.binnedBy]).toEqual(["Project Apollo", "words"]);
  });

  test("TB3 no roster match: a topic hint opens a NEW bin; nothing at all -> General", () => {
    const got = binTeamsLinks([L("https://x.example/files/vendor-contract.pdf"), L("https://x.example/a")], ["General"]);
    expect(got.map((r) => [r.category, r.binnedBy])).toEqual([["Vendors", "hint"], ["General", "general"]]);
  });

  test("TB4 chat affinity: an unbinned item joins its chat's most common bin; other chats are not touched", () => {
    const got = binTeamsLinks(
      [L("https://x.example/budget.xlsx", "Ops"), L("https://x.example/forecast.xlsx", "Ops"), L("https://x.example/zz", "Ops"), L("https://x.example/yy", "Other")],
      [],
    );
    expect(got.map((r) => [r.category, r.binnedBy])).toEqual([["Finance", "hint"], ["Finance", "hint"], ["Finance", "chat"], ["General", "general"]]);
  });

  test("TB4b ONE hinted item is not enough to pull its whole chat into a bin", () => {
    const got = binTeamsLinks([L("https://x.example/budget.xlsx", "Pat"), L("https://x.example/zz", "Pat"), L("https://x.example/yy", "Pat")], []);
    expect(got.map((r) => r.binnedBy)).toEqual(["hint", "general", "general"]);
  });

  test("TB5 DYNAMIC: a category the owner adds re-bins on the next load with no code change", () => {
    const rows = [L("https://x.example/apollo-kickoff.pptx")];
    expect(binTeamsLinks(rows, ["General"])[0].category).toBe("General");
    expect(binTeamsLinks(rows, ["General", "Apollo"])[0].category).toBe("Apollo");
  });

  test("TB6 the split-out word matcher is the SAME rule suggestCategory uses for uploads", () => {
    expect(matchCategoryWords("Q3 Vendor renewals.docx", ["Vendors", "Finance"])).toBe("Vendors");
    expect(matchCategoryWords("misc.docx", ["Vendors"])).toBeNull();
    expect(suggest("Q3 Vendor renewals.docx", ["Vendors", "Finance"])).toBe("Vendors");
    expect(suggest("misc.docx", ["Vendors"])).toBe("General");
  });
});

// --- Verifier loop 1 fixes (docs: branch claude_verify-teams-links-1, VERIFY-teams-links-1.md) -----------------------
describe("verifier loop 1 regressions", () => {
  const u = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
  const h = (c: string) => ({ body: { contentType: "html", content: c } });

  test("V1 hex entity, unquoted href, '>' inside an attribute, unclosed <a> are all found", () => {
    expect(u(h('<a href="https&#x3a;//x.example/hex">t</a>'))).toEqual(["https://x.example/hex"]);
    expect(u(h("<a href=https://x.example/unquoted>U</a>"))).toEqual(["https://x.example/unquoted"]);
    expect(u(h('<a title="a > b" href="https://x.example/gt">t</a>'))).toEqual(["https://x.example/gt"]);
    expect(u(h('<p><a href="https://x.example/unclosed">text'))).toEqual(["https://x.example/unclosed"]);
    expect(u(h("<a href=javascript:alert(1)>x</a>"))).toEqual([]);
  });

  test("V2 a bare URL inside an <a> with NO href is still listed", () => {
    expect(u(h('<a name="a1">see https://x.example/in</a>'))).toEqual(["https://x.example/in"]);
  });

  test("V3 nested quoted history leaks no link from any level; an unclosed quote hides the rest", () => {
    expect(u(h("<blockquote>o <blockquote>i https://q.example/in</blockquote> https://q.example/out</blockquote><p>own https://own.example/x</p>"))).toEqual(["https://own.example/x"]);
    expect(u(h("<p>own https://own.example/y</p><blockquote>never closed https://q.example/z"))).toEqual(["https://own.example/y"]);
  });

  test("V4 a bare URL keeps a paren it opened; sentence punctuation and wrapping parens still go", () => {
    expect(u({ body: "see https://en.wikipedia.org/wiki/Foo_(bar) and (https://x.example/two)." })).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://x.example/two",
    ]);
  });

  test("V5 an attachment URL with raw spaces is kept, encoded; a space can never fake the host", () => {
    expect(u({ attachments: [{ contentType: "reference", contentUrl: "https://c.example/Shared Documents/Q3 deck.pptx", name: "Q3" }] })).toEqual([
      "https://c.example/Shared%20Documents/Q3%20deck.pptx",
    ]);
    expect(cleanUrl("https:// evil.example/x")).toBeNull();
  });

  test("V6 the owner's Move-to survives the same URL being shared again in a newer message", () => {
    const row = (sentAt: string, override: string | null): TeamsLinkRow => ({ url: "https://x.example/deck", kind: "file", name: "deck", chatName: "C", senderName: null, fromOwner: null, messageUrl: null, sentAt, override });
    const [r] = dedupeTeamsLinks([row("2026-11-30T10:00:00Z", null), row("2026-11-01T10:00:00Z", "Board")]);
    expect([r.sentAt, r.override]).toEqual(["2026-11-30T10:00:00Z", "Board"]);
    expect(binTeamsLinks([r], ["Board"])[0].binnedBy).toBe("owner");
    expect(dedupeTeamsLinks([row("2026-11-30T10:00:00Z", null)])[0].override).toBeNull();
  });

  test("V7 only an http(s) message link is stored (a javascript: webUrl becomes null)", () => {
    const rows = teamsLinkRows("o@x.example", [M({ webUrl: "javascript:alert(document.domain)", links: [{ url: "https://ok.example/", kind: "link", name: null }] })]);
    expect(rows[0][9]).toBeNull();
    expect(teamsLinkRows("o@x.example", [M({ links: [{ url: "https://ok.example/", kind: "link", name: null }] })])[0][9]).toBe("https://teams.example/m1");
  });

  test("V8 chat affinity is per chat ID: two different chats both named 'Meeting' don't share a bin", () => {
    const L2 = (url: string, chatId: string) => ({ url, name: null, chatName: "Meeting", chatId });
    const got = binTeamsLinks([L2("https://s.example/sites/Legal/a", "19:one"), L2("https://s.example/sites/Legal/b", "19:one"), L2("https://w.example/zz", "19:two")], ["Legal"]);
    expect(got.map((r) => r.binnedBy)).toEqual(["words", "words", "general"]);
    const same = binTeamsLinks([L2("https://s.example/sites/Legal/a", "19:one"), L2("https://s.example/sites/Legal/b", "19:one"), L2("https://w.example/zz", "19:one")], ["Legal"]);
    expect(same[2].binnedBy).toBe("chat");
  });
});

// --- Verifier loop 2 regressions (VERIFY-teams-links-2.md, branch claude_verify-teams-links-2) -----------------------
describe("verifier loop 2 regressions", () => {
  const u = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
  const h = (c: string) => ({ body: { contentType: "html", content: c } });
  const ms = (f: () => unknown) => {
    const s = performance.now();
    f();
    return performance.now() - s;
  };

  test("W1 (R1) a bare URL followed by 200 KB of ')' or ']' is linear, not quadratic", () => {
    expect(ms(() => extractTeamsLinks({ body: `https://x.example/a${")".repeat(200_000)}` }))).toBeLessThan(500);
    expect(ms(() => extractTeamsLinks(h(`https://x.example/a${"]".repeat(200_000)}`)))).toBeLessThan(500);
  });

  test("W2 (R2) a 200 KB flood of unclosed-quote tags stays bounded", () => {
    expect(ms(() => extractTeamsLinks(h('<a title="'.repeat(20_000))))).toBeLessThan(4000);
  });

  test("W3 (R3) href is the attribute NAMED href -- never text inside another attribute, never data-href", () => {
    expect(u(h('<a title="see href=https://evil.example/" href="https://good.example/">good</a>'))).toEqual(["https://good.example/"]);
    expect(u(h('<a data-href="https://evil.example/" href="https://good.example/">g</a>'))).toEqual(["https://good.example/"]);
    expect(u(h('<a data-href="https://evil.example/">g</a>'))).toEqual([]);
  });

  test("W4 (R4) an unclosed or self-closing <a href> does not swallow the URL after it", () => {
    expect(u(h('<p><a href="https://x.example/one">one</p><p>then https://x.example/two</p>'))).toEqual(["https://x.example/one", "https://x.example/two"]);
    expect(u(h('<a href="https://x.example/one"/> and https://x.example/two'))).toEqual(["https://x.example/one", "https://x.example/two"]);
  });

  test("W5 (R5) a URL inside an HTML comment is not listed", () => {
    expect(u(h("<!-- https://hidden.example/pixel --><p>https://own.example/v</p>"))).toEqual(["https://own.example/v"]);
  });

  test("W6 (R6) a URL that decodes to a control character (NUL) is dropped, never stored", () => {
    expect(u(h('<a href="https://x.example/a&#x0;b">t</a>'))).toEqual([]);
    expect(cleanUrl("https://x.example/a\u0000b")).toBeNull();
  });

  test("W7 (R7) whitespace inside the host drops the URL; whitespace in the path is encoded", () => {
    expect(cleanUrl("https://good.example evil.example/")).toBeNull();
    expect(cleanUrl("https://exa\nmple.com/x")).toBeNull();
    expect(cleanUrl("https://ok.example/a b\tc")).toBe("https://ok.example/a%20b%09c");
  });

  test("W8 (R8) 60 nested quotes hide every quoted link but not the sender's own", () => {
    const body = `${"<blockquote>".repeat(60)}https://q.example/deep${"</blockquote>".repeat(60)}<p>https://own.example/z</p>`;
    expect(u(h(body))).toEqual(["https://own.example/z"]);
  });
});

// --- Verifier loop 3 regressions (VERIFY-teams-links-3.md, branch claude_verify-teams-links-3) -----------------------
describe("verifier loop 3 regressions", () => {
  const h = (c: string) => ({ body: { contentType: "html", content: c } });
  const u = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
  const ms = (f: () => unknown) => {
    const s = performance.now();
    f();
    return performance.now() - s;
  };

  test("X1 (F1) a quote inside an UNQUOTED attribute value cannot smuggle a second href", () => {
    expect(u(h('<a title=x"href=https://evil.example/" href="https://good.example/">good</a>'))).toEqual(["https://good.example/"]);
    expect(u(h("<a title=x'href=https://evil.example/' href='https://good.example/'>good</a>"))).toEqual(["https://good.example/"]);
    expect(u(h('<a "href=https://evil.example/" href="https://good.example/">g</a>'))).toEqual(["https://good.example/"]);
  });

  test("X2 (F2) a '<' + 20 KB of letters and 20 KB of '<blockquote ' with no '>' stay fast", () => {
    expect(ms(() => extractTeamsLinks(h(`<${"a".repeat(20_000)}`)))).toBeLessThan(300);
    expect(ms(() => extractTeamsLinks(h("<blockquote ".repeat(1_700))))).toBeLessThan(300);
  });

  test("X3 (F3) a NUL in a link name or attachment name is removed", () => {
    expect(extractTeamsLinks(h('<a href="https://ok.example/">a&#0;b</a>'))[0].name).toBe("ab");
    expect(extractTeamsLinks({ attachments: [{ contentType: "reference", contentUrl: "https://ok.example/f.pdf", name: "a\u0000b" }] })[0].name).toBe("ab");
  });

  test("X4 (F4) a trailing '/' (unquoted URL or '/>') does not lose the anchor's name", () => {
    expect(extractTeamsLinks(h("<a href=https://x.example/>Click here</a>"))).toEqual([{ url: "https://x.example/", kind: "link", name: "Click here" }]);
    expect(extractTeamsLinks(h('<a href="https://x.example/y"/>text</a>'))[0].name).toBe("text");
  });
});

// --- Verifier loop 4 (VERIFY-teams-links-4.md, branch claude_verify-teams-links-4) ---------------------------------
describe("verifier loop 4 regressions", () => {
  const h = (c: string) => ({ body: { contentType: "html", content: c } });
  test("Y1 (G1) a 64 KB body of '<a \"' (the worst crafted shape) extracts in under 1 s", () => {
    const body = '<a "'.repeat(16_000);
    const s = performance.now();
    extractTeamsLinks(h(body));
    expect(performance.now() - s).toBeLessThan(1000);
  });
  test("Y2 (G2) entities in visible text are decoded once: '&amp;#64;' never becomes '@' (no host swap)", () => {
    const got = extractTeamsLinks(h("<p>https://good.example&amp;#64;evil.example/x</p>")).map((l) => l.url);
    expect(got.every((x) => !x.includes("@"))).toBe(true);
    expect(extractTeamsLinks(h("<p>https://ok.example/a?b=1&amp;c=2</p>"))[0].url).toBe("https://ok.example/a?b=1&c=2");
  });
});

// --- Verifier loop 5 (VERIFY-teams-links-5.md) ---------------------------------------------------------------------
describe("verifier loop 5 regressions", () => {
  test("Z1 (N1) entities decode in ONE pass on every path: '&#38;#x40;' never becomes '@'", () => {
    const evil = "https://good.example&#38;#x40;evil.example/";
    const paths = [
      { body: { contentType: "html", content: `<a href="${evil}">x</a>` } },
      { body: { contentType: "html", content: `<p>${evil}</p>` } },
      { body: evil },
      { attachments: [{ contentType: "reference", contentUrl: evil, name: "f" }] },
    ];
    for (const m of paths) for (const l of extractTeamsLinks(m)) expect(l.url.includes("@")).toBe(false);
    expect(cleanUrl("https://a.example/?q=&#38;amp;")).toBe("https://a.example/?q=&amp;");
    expect(cleanUrl("https://a.example/?a=1&amp;b=2")).toBe("https://a.example/?a=1&b=2");
    expect(cleanUrl("https&#x3a;//a.example/&#x41;")).toBe("https://a.example/A");
  });
});
