// WHAT:       Verifier loop 5 probes for teams-links @ 461812db: C1 timing at the new 1024 ATTRS bound, decode-once on
//             every path, realistic anchors; C4 listTeamsLinks second (override) query semantics.
// WHY:        Loop 4 refuted C1 (G1 2.6 s at 64 KB, G2 double decode) and flagged the newest-5000 Move-to gap.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/VERIFY-teams-links-5.md
// Tests tagged [FINDING if fails] are expected to pass on a correct implementation.
import { describe, expect, mock, test } from "bun:test";

type Q = { sql: string; params: unknown[] };
const queries: Q[] = [];
let windowRows: Record<string, unknown>[] = [];
let ovRows: Record<string, unknown>[] = [];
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

const html = (content: string, extra: Record<string, unknown> = {}) => ({ body: { contentType: "html", content }, ...extra });
const plain = (content: string) => ({ body: { contentType: "text", content } });
const urls = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
const fill = (s: string, n = 64_000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
const timed = (m: Record<string, unknown>) => {
  const s = performance.now();
  extractTeamsLinks(m);
  return performance.now() - s;
};

// ---------------------------------------------------------------------------------------------------------------
describe("C1 timing at 64 KB (every shape < 1000 ms)", () => {
  const shapes: Record<string, string> = {
    "loop4 G1 '<a \"'": fill('<a "'),
    "loop4 G1b '<a '": fill("<a "),
    "'<a' no space": fill("<a"),
    "'<a href='": fill("<a href="),
    "'<a href=\"'": fill('<a href="'),
    "'<a x=\"y\" '": fill('<a x="y" '),
    "'<a \\''": fill("<a '"),
    "'<b \"' (TAG path)": fill('<b "'),
    "'<b ' (TAG path)": fill("<b "),
    "'<a ' + 1023 quoted pieces then '<a'": fill("<a " + '"x"'.repeat(1023)),
    "'<a ' + long quoted 4000": fill('<a "' + "y".repeat(4000) + '" '),
    "'<a' inside quote run": '"' + fill("<a <b "),
    "'<blockquote' flood": fill("<blockquote "),
    "'<!--' flood": fill("<!--"),
    "'<a href=https://x/ >' + '<a ' alternating": fill("<a href=https://x.example/>t</a><a "),
    "bare 'https://' flood": fill("https://"),
    "bare 'https://a(' flood": fill("https://a.example/((((("),
    "bare long URL chain no space": "https://a.example/" + fill("a)", 63_000),
    "'&amp;' flood": fill("&amp;"),
    "'&#' flood": fill("&#1"),
  };
  for (const [name, body] of Object.entries(shapes)) {
    test(`[FINDING if fails] html ${name}`, () => expect(timed(html(body))).toBeLessThan(1000));
    test(`[FINDING if fails] plain ${name}`, () => expect(timed(plain(body))).toBeLessThan(1000));
  }
  test("print timings", () => {
    const out: string[] = [];
    for (const [name, body] of Object.entries(shapes)) out.push(`${name}: html ${timed(html(body)).toFixed(0)} ms, plain ${timed(plain(body)).toFixed(0)} ms`);
    console.log(out.join("\n"));
  });
});

describe("C1 the 1024 bound loses no realistic link", () => {
  test("real Teams-style anchor with many attributes keeps url + name", () => {
    const href = "https://contoso.sharepoint.com/:w:/r/sites/Fin/Shared%20Documents/Q3%20plan.docx?d=w0123456789abcdef&csf=1&web=1&e=AbCdEf";
    const a = `<a href="${href}" rel="noreferrer noopener" target="_blank" title="${href}" itemtype="http://schema.skype.com/HyperLink" itemscope="" itemid="0" data-hyperlink-id="1" aria-label="Q3 plan" class="fui-Link ___1q1shib f2hkw1w f3rmtva f1ewtqcl fyind8e f1k6fduh f1w7gpdv fk6fouc fjoy568 figsok6 f1s184ao f1mk8lai fnbmjn9 f1o700av f13mvf36 f1cmlufx f9n3di6 f1ids18y f1tx3yz7 f1deo86v f1eh06m1 f1iescvh fhgqx19 f1olyrje f1p93eir f1nev41a f1h8hb77 f1lqvz6u f10aw75t fsle3fq f17ae5zn" style="color: rgb(91, 95, 199); text-decoration: underline;">Q3 plan</a>`;
    const got = extractTeamsLinks(html(`<p>see ${a} thanks</p>`));
    expect(got.length).toBe(1);
    expect(got[0].url).toBe(href);
    expect(got[0].name).toBe("Q3 plan");
  });
  test("[obs] boundary: unquoted attribute run of N chars before href -> link still found (as anchor or bare)", () => {
    const res: string[] = [];
    for (const n of [900, 1000, 1023, 1024, 1100, 3000]) {
      const pad = "x ".repeat(n / 2);
      const got = extractTeamsLinks(html(`<a ${pad}href="https://b.example/p">Name</a>`));
      res.push(`${n}: ${got.map((l) => `${l.url}|${l.name}`).join(",") || "NONE"}`);
      expect(got.map((l) => l.url)).toContain("https://b.example/p");
    }
    console.log(res.join("\n"));
  });
});

describe("C1 decode exactly once (html href, html visible text, plain, attachment)", () => {
  // a correct single-pass decoder for the entity set the code supports
  const once = (s: string) =>
    s.replace(/&(quot|#39|apos|lt|gt|nbsp|amp|#\d+|#x[0-9a-f]+);/gi, (all, e: string) => {
      const k = e.toLowerCase();
      if (k === "quot") return '"';
      if (k === "#39" || k === "apos") return "'";
      if (k === "lt") return "<";
      if (k === "gt") return ">";
      if (k === "nbsp") return " ";
      if (k === "amp") return "&";
      const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : Number(k.slice(1));
      return String.fromCodePoint(n <= 0x10ffff ? n : 0xfffd);
    });
  test("href '&amp;#64;' -> '&#64;' (one decode)", () => {
    expect(urls(html(`<a href="https://a.example/?q=&amp;#64;x">t</a>`))).toEqual(["https://a.example/?q=&#64;x"]);
  });
  test("visible text '&amp;#64;' never becomes '@'", () => {
    const u = urls(html(`<p>https://good.example&amp;#64;evil.example/</p>`));
    expect(u.some((x) => x.includes("@"))).toBe(false);
  });
  test("attachment contentUrl '&amp;#64;' -> '&#64;'", () => {
    const u = urls({ attachments: [{ contentType: "reference", contentUrl: "https://a.sharepoint.com/x&amp;#64;y.docx", name: "x" }] });
    expect(u).toEqual(["https://a.sharepoint.com/x&#64;y.docx"]);
  });
  test("plain '&amp;#64;' never becomes '@'", () => {
    expect(urls(plain("https://good.example&amp;#64;evil.example/")).some((x) => x.includes("@"))).toBe(false);
  });
  test("[FINDING if fails] '&#38;amp;' (numeric ampersand + 'amp;') is decoded once -> '&amp;' (href path)", () => {
    expect(urls(html(`<a href="https://a.example/?x=&#38;amp;y=1">t</a>`))).toEqual(["https://a.example/?x=&amp;y=1"]);
  });
  test("[FINDING if fails] '&#x26;amp;' decoded once -> '&amp;' (visible text path)", () => {
    expect(urls(html(`<p>https://a.example/?x=&#x26;amp;y=1 end</p>`))).toEqual(["https://a.example/?x=&amp;y=1"]);
  });
  test("[FINDING if fails] fuzz: cleanUrl(href) equals single-pass decode for 2-3 entity concatenations", () => {
    const parts = ["&amp;", "&#38;", "&#x26;", "amp;", "#64;", "&#64;", "lt;", "&lt;", "quot;", "#x40;", "a"];
    const bad: string[] = [];
    for (const a of parts) for (const b of parts) for (const c of parts) {
      const raw = `https://h.example/p?${a}${b}${c}`;
      const got = cleanUrl(raw);
      const want = cleanUrl(once(raw), false, true);
      if (got !== want) bad.push(`${raw} -> ${got} (want ${want})`);
    }
    if (bad.length) console.log(`decode-once mismatches: ${bad.length}\n` + bad.slice(0, 8).join("\n"));
    expect(bad).toEqual([]);
  });
  test("[obs] can any double decode change the HOST? (fuzz: host differs between got and single-pass)", () => {
    const parts = ["&amp;", "&#38;", "&#x26;", "amp;", "#64;", "&#64;", "#x40;", "#47;", "#35;", "#63;", "a"];
    const bad: string[] = [];
    const host = (u: string | null) => { try { return u ? new URL(u).host : null; } catch { return "INVALID"; } };
    for (const a of parts) for (const b of parts) for (const c of parts) {
      const raw = `https://good.example${a}${b}${c}evil.example/`;
      const got = cleanUrl(raw);
      const want = cleanUrl(once(raw), false, true);
      if (host(got) !== host(want)) bad.push(`${raw} -> ${host(got)} (want ${host(want)})`);
    }
    console.log(`host-changing mismatches: ${bad.length}\n` + bad.slice(0, 8).join("\n"));
    expect(bad).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("C4 listTeamsLinks override query", () => {
  const w = (url: string, sent: string, override: string | null, extra: Record<string, unknown> = {}) => ({
    url, kind: "link", name: "N-" + url, chat_id: "19:c", chat_name: "Chat", sender_name: "S", from_owner: false,
    message_url: "https://teams.microsoft.com/l/message/x", sent_at: sent, category_override: override, ...extra,
  });
  const o = (url: string, sent: string, override: string | null) => ({ url, category_override: override, sent_at: sent });

  test("out-of-window Move-to applies; displayed row stays the newest window row", async () => {
    windowRows = [w("https://u1.example/", "2026-11-30T10:00:00Z", null)];
    ovRows = [o("https://u1.example/", "2025-01-01T00:00:00Z", "cat:Board")];
    const got = await lib.listTeamsLinks(["Owner@X.example"]);
    expect(got.length).toBe(1);
    expect(got[0].override).toBe("cat:Board");
    expect(got[0].sentAt).toBe("2026-11-30T10:00:00.000Z");
    expect(got[0].chatName).toBe("Chat");
    expect(got[0].name).toBe("N-https://u1.example/");
  });
  test("a URL with an override but NO window row is not resurrected", async () => {
    windowRows = [w("https://u1.example/", "2026-11-30T10:00:00Z", null)];
    ovRows = [o("https://gone.example/", "2025-01-01T00:00:00Z", "cat:Board")];
    const got = await lib.listTeamsLinks(["owner@x.example"]);
    expect(got.map((r) => r.url)).toEqual(["https://u1.example/"]);
    expect(got[0].override).toBeNull();
  });
  test("null / empty overrides from the second query are ignored", async () => {
    windowRows = [w("https://u1.example/", "2026-11-30T10:00:00Z", null)];
    ovRows = [o("https://u1.example/", "2025-01-01T00:00:00Z", null), o("https://u1.example/", "2025-01-02T00:00:00Z", "")];
    const got = await lib.listTeamsLinks(["owner@x.example"]);
    expect(got[0].override).toBeNull();
  });
  test("epoch-dated synthetic rows never become the displayed row nor change ordering / limit", async () => {
    windowRows = [w("https://a.example/", "2026-11-30T10:00:00Z", null), w("https://b.example/", "2026-11-29T10:00:00Z", null)];
    ovRows = [o("https://b.example/", "2024-01-01T00:00:00Z", "act:Reply"), o("https://a.example/", "2024-01-01T00:00:00Z", "cat:X")];
    const got = await lib.listTeamsLinks(["owner@x.example"], 1);
    expect(got.length).toBe(1);
    expect(got[0].url).toBe("https://a.example/");
    expect(got[0].override).toBe("cat:X");
    const all = await lib.listTeamsLinks(["owner@x.example"]);
    expect(all.map((r) => [r.url, r.override, r.sentAt.slice(0, 4)])).toEqual([["https://a.example/", "cat:X", "2026"], ["https://b.example/", "act:Reply", "2026"]]);
  });
  test("an in-window override still wins over an out-of-window one (newest non-null)", async () => {
    windowRows = [w("https://u.example/", "2026-11-30T10:00:00Z", null), w("https://u.example/", "2026-10-01T10:00:00Z", "cat:Newer")];
    ovRows = [o("https://u.example/", "2026-10-01T10:00:00Z", "cat:Newer"), o("https://u.example/", "2024-01-01T00:00:00Z", "cat:Old")];
    expect((await lib.listTeamsLinks(["owner@x.example"]))[0].override).toBe("cat:Newer");
  });
  test("[FINDING if fails] two DIFFERENT out-of-window overrides: newest by sent_at wins regardless of row order", async () => {
    windowRows = [w("https://u.example/", "2026-11-30T10:00:00Z", null)];
    const newer = o("https://u.example/", "2025-06-01T00:00:00Z", "cat:Newer");
    const older = o("https://u.example/", "2024-01-01T00:00:00Z", "cat:Older");
    ovRows = [newer, older];
    const r1 = (await lib.listTeamsLinks(["owner@x.example"]))[0].override;
    ovRows = [older, newer];
    const r2 = (await lib.listTeamsLinks(["owner@x.example"]))[0].override;
    console.log(`order [newer,older] -> ${r1}; order [older,newer] -> ${r2}`);
    expect([r1, r2]).toEqual(["cat:Newer", "cat:Newer"]);
  });
  test("both queries scoped to the caller's lower-cased owner set; override query has no owner-free path", async () => {
    queries.length = 0;
    windowRows = []; ovRows = [];
    await lib.listTeamsLinks([" A@X.example ", "b@x.example", "a@x.example"]);
    const sel = queries.filter((q) => /FROM trinnex\.teams_links/.test(q.sql));
    expect(sel.length).toBe(2);
    for (const q of sel) {
      expect(q.sql).toMatch(/WHERE lower\(owner_email\) = ANY\(\$1::text\[\]\)/);
      expect(q.params).toEqual([["a@x.example", "b@x.example"]]);
    }
    expect(await lib.listTeamsLinks(["  "])).toEqual([]);
  });
  test("setTeamsLinkCategory(null) clears every row of the URL for the owner set (no category insert)", async () => {
    queries.length = 0;
    await lib.setTeamsLinkCategory(["A@x.example"], "a@x.example", "https://u.example/", null);
    const upd = queries.filter((q) => /UPDATE trinnex\.teams_links/.test(q.sql));
    expect(upd.length).toBe(1);
    expect(upd[0].sql).toMatch(/SET category_override = \$3/);
    expect(upd[0].sql).not.toMatch(/IS NOT NULL|IS NULL/);
    expect(upd[0].params).toEqual([["a@x.example"], "https://u.example/", null]);
    expect(queries.some((q) => /library_categories/.test(q.sql))).toBe(false);
  });
});
