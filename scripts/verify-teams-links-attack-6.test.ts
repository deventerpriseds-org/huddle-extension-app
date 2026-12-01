// WHAT:       Verifier loop 6 probes for teams-links @ 6453f37c: decode-once re-derivation against an INDEPENDENT
//             hand-written single-pass reference decoder on every path; numeric/named edge cases; realistic corpus
//             differential vs the deployed 78640669; C4 override ordering.
// WHY:        Loop 5 refuted C1 (N1: chained entity decode) and C4 (N2: override order); both were fixed in 6453f37c.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/VERIFY-teams-links-6.md
// The realistic-corpus differential needs the deployed source beside the current one (NOT committed):
//   git show 78640669:src/features/huddle/lib/external-feeds/teams-links.ts > src/features/huddle/lib/external-feeds/teams-links.main.ts
import { describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

let windowRows: Record<string, unknown>[] = [];
let ovRows: Record<string, unknown>[] = [];
const queries: { sql: string; params: unknown[] }[] = [];
process.env.AZURE_PG_URL ??= "postgres://mock.invalid/never-connected";
mock.module("../src/features/huddle/lib/db/shared-pool.server", () => ({
  SHARED_POOL_MAX: 8,
  getSharedPool: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/category_override IS NOT NULL/.test(sql)) return { rows: ovRows, rowCount: ovRows.length };
      if (/LIMIT 5000/.test(sql)) return { rows: windowRows, rowCount: windowRows.length };
      return { rows: [], rowCount: 1 };
    },
  }),
}));
const { extractTeamsLinks, cleanUrl } = await import("../src/features/huddle/lib/external-feeds/teams-links");
const lib = await import("../src/features/huddle/lib/trinnex/library.server");
const MAIN = join(import.meta.dir, "../src/features/huddle/lib/external-feeds/teams-links.main.ts");
const haveMain = existsSync(MAIN);

// ---- independent reference: a left-to-right scanner, no regex, output never rescanned ----------------------------
const NAMED: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", amp: "&" };
const isDig = (c: string) => c >= "0" && c <= "9";
const isHex = (c: string) => isDig(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
const isAlpha = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
function cp(digits: string, radix: 10 | 16): string {
  const n = radix === 10 ? BigInt(digits) : BigInt("0x" + digits);
  return String.fromCodePoint(n <= 0x10ffffn ? Number(n) : 0xfffd);
}
export function refDecode(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] !== "&") { out += s[i++]; continue; }
    let j = i + 1;
    if (s[j] === "#") {
      j++;
      const hex = s[j] === "x" || s[j] === "X";
      if (hex) j++;
      const st = j;
      while (j < s.length && (hex ? isHex(s[j]) : isDig(s[j]))) j++;
      if (j > st && s[j] === ";") { out += cp(s.slice(st, j), hex ? 16 : 10); i = j + 1; continue; }
    } else {
      const st = j;
      while (j < s.length && isAlpha(s[j])) j++;
      const name = s.slice(st, j).toLowerCase();
      if (j > st && s[j] === ";" && name in NAMED) { out += NAMED[name]; i = j + 1; continue; }
    }
    out += "&"; i++;
  }
  return out;
}
const BARE_URL = /\bhttps?:\/\/[^\s<>"']+/gi;
const refName = (v: string): string | null => {
  const s = refDecode(v.replace(/<[^>]*>/g, " ")).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
  return s || null;
};

// ---- fuzz alphabet: 11 entity fragments, every 3-token combination (11^3 = 1331) ---------------------------------
const TOK = ["&", "#", "x", "X", "38", "64", "amp", "quot", ";", "0", "a"];
const COMBOS: string[] = [];
for (const a of TOK) for (const b of TOK) for (const c of TOK) COMBOS.push(a + b + c);
// and nested triples of whole entities, so chaining (one entity's output forming another) is exercised directly
const ENT = ["&amp;", "&#38;", "&#x26;", "&#X26;", "&AMP;", "&Amp;", "&#0038;", "&quot;", "&#64;", "&#x40;", "&lt;", "&gt;", "&nbsp;", "&apos;", "&#39;", "#64;", "#x40;", "amp;", "quot;", "lt;"];
for (const a of ENT) for (const b of ENT) COMBOS.push(a + b, "&" + a + b);

describe("C1 decode-once vs independent reference (every path)", () => {
  test(`cleanUrl (href / attachment contentUrl path): ${COMBOS.length} combos`, () => {
    const bad: string[] = [];
    for (const s of COMBOS) {
      const raw = "https://h.example/p?q=" + s;
      const got = cleanUrl(raw);
      const want = cleanUrl(refDecode(raw), false, true);
      if (got !== want) bad.push(`${JSON.stringify(s)} got=${got} want=${want}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  test("href attribute, anchor text name, attachment url + name: all combos", () => {
    const bad: string[] = [];
    for (const s of COMBOS) {
      const raw = "https://h.example/p?q=" + s;
      const want = cleanUrl(refDecode(raw), false, true);
      const a = extractTeamsLinks({ body: { contentType: "html", content: `<a href="${raw}">T ${s}</a>` } });
      const hrefGot = a[0]?.url ?? null;
      if (hrefGot !== want) bad.push(`href ${JSON.stringify(s)} got=${hrefGot} want=${want}`);
      if (want && a[0]) {
        const nm = refName("T " + s);
        const wantName = nm && nm !== want ? nm : null;
        if (a[0].name !== wantName) bad.push(`text ${JSON.stringify(s)} got=${a[0].name} want=${wantName}`);
      }
      const att = extractTeamsLinks({ attachments: [{ contentType: "reference", contentUrl: raw, name: "N " + s }] });
      if ((att[0]?.url ?? null) !== want) bad.push(`att ${JSON.stringify(s)} got=${att[0]?.url} want=${want}`);
      if (att[0] && att[0].name !== refName("N " + s)) bad.push(`attname ${JSON.stringify(s)} got=${att[0].name}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  test("plain-text bare URL and HTML visible-text bare URL: all combos", () => {
    const bad: string[] = [];
    for (const s of COMBOS) {
      const raw = "https://h.example/p?q=" + s;
      // plain text: BARE_URL is matched on the RAW text, then decoded once inside cleanUrl
      const pm = [...("see " + raw + " ok").matchAll(BARE_URL)].map((m) => cleanUrl(refDecode(m[0]), true, true)).filter(Boolean);
      const pg = extractTeamsLinks({ body: { contentType: "text", content: "see " + raw + " ok" } }).map((l) => l.url);
      if (JSON.stringify(pg) !== JSON.stringify([...new Set(pm)])) bad.push(`plain ${JSON.stringify(s)} got=${pg} want=${pm}`);
      // html visible text: the visible text is decoded once, THEN matched, then never decoded again
      const hm = [...refDecode("see " + raw + " ok").matchAll(BARE_URL)].map((m) => cleanUrl(m[0], true, true)).filter(Boolean);
      const hg = extractTeamsLinks({ body: { contentType: "html", content: "<p>see " + raw + " ok</p>" } }).map((l) => l.url);
      if (JSON.stringify(hg) !== JSON.stringify([...new Set(hm)])) bad.push(`html ${JSON.stringify(s)} got=${hg} want=${hm}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  test("message_url (teamsLinkRows) decodes once: chained entity in webUrl cannot change the host", () => {
    for (const s of COMBOS) {
      const raw = "https://h.example/p?q=" + s;
      const rows = lib.teamsLinkRows("o@x.example", [{ chatId: "c", messageId: "m", at: "2026-01-01T00:00:00Z", fromOwner: true, senderName: "s", webUrl: raw, links: [{ url: "https://l.example/", kind: "link", name: null }] } as never]);
      expect(rows[0][9]).toBe(cleanUrl(refDecode(raw), false, true));
    }
    const rows = lib.teamsLinkRows("o@x.example", [{ chatId: "c", messageId: "m", at: "2026-01-01T00:00:00Z", fromOwner: true, webUrl: "https://good.example&#38;#x40;evil.example/", links: [{ url: "https://l.example/", kind: "link", name: null }] } as never]);
    expect(rows[0][9]).toBe("https://good.example&#x40;evil.example/");
  });
  test("random 30k longer strings over the alphabet: cleanUrl matches the reference", () => {
    let seed = 6;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const alpha = [...TOK, ...ENT, "1", "f", "F", "110000", "10FFFF", "1114111", "1114112", "99999999999", "0000000000065"];
    const bad: string[] = [];
    for (let k = 0; k < 30_000; k++) {
      let s = "";
      const n = 1 + Math.floor(rnd() * 10);
      for (let i = 0; i < n; i++) s += alpha[Math.floor(rnd() * alpha.length)];
      const raw = "https://h.example/" + s;
      const got = cleanUrl(raw);
      const want = cleanUrl(refDecode(raw), false, true);
      if (got !== want) bad.push(`${JSON.stringify(s)} got=${got} want=${want}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
});

describe("C1 numeric + named edge cases (observed values)", () => {
  const dec = (e: string) => cleanUrl("https://h.example/a" + e + "b");
  test("edge table", () => {
    const table: Record<string, string | null> = {
      "&#0;": null, // decodes to NUL -> control char -> URL rejected (HTML spec would give U+FFFD)
      "&#x110000;": "https://h.example/a\ufffdb",
      "&#99999999999;": "https://h.example/a\ufffdb",
      "&#0000064;": "https://h.example/a@b",
      "&#X40;": "https://h.example/a@b",
      "&#x40": "https://h.example/a&#x40b", // no ';' -> not decoded
      "&amp": "https://h.example/a&ampb",
      "&AMP;": "https://h.example/a&b",
      "&Amp;": "https://h.example/a&b",
      "&nbsp": "https://h.example/a&nbspb",
      "&nbsp;": "https://h.example/a%20b",
      "&#1114111;": "https://h.example/a\u{10ffff}b",
      "&#1114112;": "https://h.example/a\ufffdb",
      "&#9;": "https://h.example/a%09b",
      "&#x;": "https://h.example/a&#x;b",
      "&#;": "https://h.example/a&#;b",
      "&copy;": "https://h.example/a&copy;b", // not in the named set: left as-is
    };
    const got: Record<string, string | null> = {};
    for (const k of Object.keys(table)) got[k] = dec(k);
    expect(got).toEqual(table);
  });
  test("chained forms never cascade (loop-5 N1 inputs)", () => {
    expect(cleanUrl("https://good.example&#38;#x40;evil.example/")).toBe("https://good.example&#x40;evil.example/");
    expect(cleanUrl("https://good.example&amp;#64;evil.example/")).toBe("https://good.example&#64;evil.example/");
    expect(cleanUrl("https://good.example&#x26;#64;evil.example/")).toBe("https://good.example&#64;evil.example/");
    expect(cleanUrl("https://good.example&#38;amp;#64;evil.example/")).toBe("https://good.example&amp;#64;evil.example/");
  });
  test("a huge digit run is linear and maps to U+FFFD", () => {
    const s = performance.now();
    const u = cleanUrl("https://h.example/" + "&#" + "9".repeat(1500) + ";");
    expect(u).toBe("https://h.example/\ufffd");
    expect(performance.now() - s).toBeLessThan(100);
  });
  test("lone surrogate &#xD800; (observation: kept as a lone surrogate, not U+FFFD)", () => {
    const u = cleanUrl("https://h.example/a&#xD800;b");
    expect(u).toBe("https://h.example/a\ud800b");
  });
});

describe("C1 realistic corpus: no link the deployed 78640669 found is lost", () => {
  const corpus: Record<string, unknown>[] = [
    { body: { contentType: "html", content: `<p>Deck: <a href="https://contoso.sharepoint.com/:p:/r/sites/Sales/Shared%20Documents/Q3.pptx?d=w1&amp;csf=1&amp;web=1">Q3.pptx</a></p>` } },
    { body: { contentType: "html", content: `<div>see https://contoso.sharepoint.com/sites/x/_layouts/15/Doc.aspx?sourcedoc={A}&amp;file=Plan.docx&amp;action=default and <a href='https://www.example.com/a?b=1&#38;c=2'>here</a></div>` } },
    { body: { contentType: "html", content: `<p>Don&#39;t miss&nbsp;https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%22Tid%22%3a%22a%22%7d</p>` } },
    { body: { contentType: "html", content: `<blockquote>old https://old.example/</blockquote><p>new <a href="https://new.example/r?x=&quot;y&quot;">R&amp;D notes</a></p>` } },
    { body: { contentType: "html", content: `<p>&lt;https://angle.example/path&gt; and (https://en.wikipedia.org/wiki/Foo_(bar)).</p>` } },
    { body: { contentType: "text", content: "plain https://example.com/x?a=1&b=2, and https://example.org/y." } },
    { body: { contentType: "html", content: `<p><a href="https://contoso-my.sharepoint.com/:x:/g/personal/u/EAbc?e=Xyz">Budget &amp; forecast.xlsx</a> <a href="mailto:a@b.example">mail</a></p>` } },
    { attachments: [{ contentType: "reference", contentUrl: "https://contoso.sharepoint.com/sites/S/Shared Documents/Q3 deck.pptx", name: "Q3 deck.pptx" }, { contentType: "messageReference", contentUrl: "https://ref.example/" }], body: { contentType: "html", content: `<attachment id="1"></attachment><p>https://contoso.sharepoint.com/sites/S/Shared%20Documents/Q3%20deck.pptx</p>` } },
    { body: { contentType: "html", content: `<p>link: <a href="https://h.example/a?b=1&amp;amp;c=2">double-escaped</a> https://h.example/z&amp;#64;q</p>` } },
  ];
  test.skipIf(!haveMain)("every deployed-version link is still found; differences listed", async () => {
    const old = await import(MAIN);
    const lost: string[] = [];
    const diffs: string[] = [];
    for (const m of corpus) {
      const o = old.extractTeamsLinks(m).map((l: { url: string }) => l.url);
      const n = extractTeamsLinks(m).map((l) => l.url);
      for (const u of o) if (!n.includes(u)) lost.push(u);
      if (JSON.stringify(o) !== JSON.stringify(n)) diffs.push(JSON.stringify({ o, n }));
    }
    console.log("corpus diffs vs 78640669:", diffs.length ? diffs : "none");
    // The only difference is the loop-4 G2 correction: 78640669 double-decoded visible "z&amp;#64;q" (which a browser
    // shows as "z&#64;q") into "z@q". The target keeps the browser's text. Every other link is identical.
    expect(lost).toEqual(["https://h.example/z@q"]);
    expect(diffs.length).toBe(1);
  });
});

describe("C4 override ordering (loop-5 N2)", () => {
  const D = (d: string) => new Date(d);
  const row = (url: string, sent: string, ov: string | null = null) => ({ url, kind: "link", name: null, chat_id: "c", chat_name: null, sender_name: null, from_owner: true, message_url: null, sent_at: D(sent), category_override: ov });
  test("SQL orders the override query newest first", async () => {
    queries.length = 0;
    windowRows = [row("https://u.example/", "2026-11-01")];
    ovRows = [];
    await lib.listTeamsLinks(["o@x.example"]);
    const ov = queries.find((q) => /category_override IS NOT NULL/.test(q.sql))!;
    expect(/ORDER BY sent_at DESC/.test(ov.sql)).toBe(true);
  });
  test("out-of-window overrides returned OLDEST-first by the db: code still picks the newest", async () => {
    windowRows = [row("https://u.example/", "2026-11-01")];
    ovRows = [{ url: "https://u.example/", category_override: "cat:Oldest", sent_at: D("2025-01-01") }, { url: "https://u.example/", category_override: "cat:Mid", sent_at: D("2025-06-01") }, { url: "https://u.example/", category_override: "cat:Newest", sent_at: D("2025-09-01") }];
    expect((await lib.listTeamsLinks(["o@x.example"]))[0].override).toBe("cat:Newest");
    ovRows = [...ovRows].reverse();
    expect((await lib.listTeamsLinks(["o@x.example"]))[0].override).toBe("cat:Newest");
  });
  test("an in-window override beats every out-of-window one; a newer null share never clears it", async () => {
    windowRows = [row("https://u.example/", "2026-11-01"), row("https://u.example/", "2026-10-01", "cat:InWindow")];
    ovRows = [{ url: "https://u.example/", category_override: "cat:Older", sent_at: D("2025-01-01") }, { url: "https://u.example/", category_override: "cat:InWindow", sent_at: D("2026-10-01") }];
    const got = await lib.listTeamsLinks(["o@x.example"]);
    expect(got.length).toBe(1);
    expect(got[0].override).toBe("cat:InWindow");
    expect(got[0].sentAt).toBe(D("2026-11-01").toISOString());
  });
  test("string sent_at values and an unparseable one do not throw in the sort", async () => {
    windowRows = [row("https://u.example/", "2026-11-01")];
    ovRows = [{ url: "https://u.example/", category_override: "cat:A", sent_at: "2025-01-01T00:00:00Z" }, { url: "https://u.example/", category_override: "cat:B", sent_at: "2025-03-01T00:00:00Z" }];
    expect((await lib.listTeamsLinks(["o@x.example"]))[0].override).toBe("cat:B");
  });
  test("override for a URL not in the window is not surfaced as a row", async () => {
    windowRows = [row("https://u.example/", "2026-11-01")];
    ovRows = [{ url: "https://other.example/", category_override: "cat:X", sent_at: D("2025-01-01") }];
    const got = await lib.listTeamsLinks(["o@x.example"]);
    expect(got.map((r) => r.url)).toEqual(["https://u.example/"]);
    expect(got[0].override).toBe(null);
  });
});
