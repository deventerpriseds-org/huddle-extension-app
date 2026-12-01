// WHAT:       Verifier loop 4 probes for the Teams-links feature at origin/main 78640669 (PR #312). A FAILING test marked
//             [FINDING] is a finding; every other test is a control that must pass.
// WHY:        Full re-derivation of C1 (extractor) and C4 (storage/dedupe) after the loop-3 fix round.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/VERIFY-teams-links-4.md
// Run: bun test scripts/verify-teams-links-attack-4.test.ts
import { describe, expect, test } from "bun:test";
import { MAX_LINKS_PER_MESSAGE, cleanUrl, extractTeamsLinks } from "../src/features/huddle/lib/external-feeds/teams-links";

const html = (content: string, extra: Record<string, unknown> = {}) => ({ body: { contentType: "html", content }, ...extra });
const urls = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
const timed = (content: string) => {
  const t = performance.now();
  extractTeamsLinks(html(content));
  return performance.now() - t;
};
const fill = (s: string, n = 64_000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);

describe("C1 loop-4 findings (failing = finding)", () => {
  test("G1 [FINDING if fails] '<a \"' flood at 64 KB stays under 1 s", () => {
    expect(timed(fill('<a "'))).toBeLessThan(1000);
  });
  test("G1b [FINDING if fails] '<a ' flood at 64 KB stays under 1 s", () => {
    expect(timed(fill("<a "))).toBeLessThan(1000);
  });
  test("G2 [FINDING if fails] a bare URL shown as text with a literal '&#64;' is not decoded a second time into userinfo", () => {
    // The browser shows the text  https://good.example&#64;evil.example/x  (the &amp; decodes once).
    const got = urls(html("<p>https://good.example&amp;#64;evil.example/x</p>"));
    expect(got.some((u) => /^https:\/\/good\.example@evil\.example/.test(u))).toBe(false);
  });
});

describe("C1 controls (must pass)", () => {
  test("attachment contentUrl taken, messageReference skipped (any case), attachment wins dedupe", () => {
    const u = "https://contoso.example/sites/a/Shared Documents/Q3 deck.pptx";
    const got = extractTeamsLinks(
      html(`<a href="https://contoso.example/sites/a/Shared%20Documents/Q3%20deck.pptx">deck</a>`, {
        attachments: [
          { contentType: "MessageReference", contentUrl: "https://quoted.example/x" },
          { contentType: "reference", contentUrl: u, name: "Q3 deck.pptx" },
        ],
      }),
    );
    expect(got).toEqual([{ url: "https://contoso.example/sites/a/Shared%20Documents/Q3%20deck.pptx", kind: "file", name: "Q3 deck.pptx" }]);
  });
  test("href only from the attribute NAMED href (uppercase ok, data-href no, title text no)", () => {
    expect(urls(html('<a data-href="https://bad.example/" title="href=https://bad2.example/" HREF="https://good.example/">g</a>'))).toEqual([
      "https://good.example/",
    ]);
  });
  test("F1 control: quote inside an unquoted value does not spoof", () => {
    expect(urls(html('<a title=x"href=https://evil.example/" href="https://good.example/">good</a>'))).toEqual(["https://good.example/"]);
  });
  test("F4 control: unquoted href ending in / keeps its name", () => {
    expect(extractTeamsLinks(html("<a href=https://x.example/>Click here</a>"))).toEqual([{ url: "https://x.example/", kind: "link", name: "Click here" }]);
  });
  test("F3 control: NUL in name is stripped", () => {
    expect(extractTeamsLinks(html('<a href="https://ok.example/">a&#0;b</a>'))[0].name).toBe("ab");
  });
  test("quoted history at depth 3 and comments are skipped; text after is kept", () => {
    const b = "<blockquote><blockquote><blockquote>https://q.example/a</blockquote>https://q.example/b</blockquote></blockquote><!-- https://c.example/ -->x https://own.example/";
    expect(urls(html(b))).toEqual(["https://own.example/"]);
  });
  test("cap 25 across attachments + body", () => {
    const atts = Array.from({ length: 20 }, (_, i) => ({ contentType: "reference", contentUrl: `https://f.example/${i}.pdf` }));
    const body = Array.from({ length: 20 }, (_, i) => `https://b.example/${i}`).join(" ");
    expect(extractTeamsLinks(html(body, { attachments: atts })).length).toBe(MAX_LINKS_PER_MESSAGE);
  });
  test("cleanUrl rejects non-http(s), controls, whitespace in host; encodes path whitespace", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x.example/", "https://a b.example/", "https://x.example/\u0000", "//x.example/", "https:\\\\x.example"])
      expect(cleanUrl(bad)).toBeNull();
    expect(cleanUrl("https://x.example/a b\tc")).toBe("https://x.example/a%20b%09c");
  });
  test("plain-text body: bare URLs only", () => {
    expect(urls({ body: { contentType: "text", content: "see https://a.example/x, and <a href=\"https://b.example/\">" } })).toEqual([
      "https://a.example/x",
      "https://b.example/",
    ]);
  });
});

import { dedupeTeamsLinks, saveTeamsLinks, teamsLinkRows, type TeamsLinkRow } from "../src/features/huddle/lib/trinnex/library.server";

describe("C4 controls (must pass)", () => {
  const msg = (i: number, extra: Record<string, unknown> = {}) =>
    ({
      chatId: "19:c@thread.example",
      messageId: `m${i}`,
      at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      senderId: "s",
      senderName: "S",
      fromOwner: false,
      text: "x",
      links: Array.from({ length: 25 }, (_, j) => ({ url: `https://x.example/${i}/${j}`, kind: "link", name: null })),
      ...extra,
    }) as never;

  test("1000 messages x 25 links: every INSERT under 65535 params, never writes category_override, ON CONFLICT upsert", async () => {
    const calls: { sql: string; n: number; keys: Set<string> }[] = [];
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        const keys = new Set<string>();
        for (let i = 0; i < params.length; i += 11) keys.add(params.slice(i, i + 4).join("|"));
        calls.push({ sql, n: params.length, keys });
        return { rowCount: params.length / 11 };
      },
    };
    const n = await saveTeamsLinks("Owner@X.example", Array.from({ length: 1000 }, (_, i) => msg(i)), pool as never);
    expect(n).toBe(25_000);
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      expect(c.n).toBeLessThan(65_535);
      expect(c.sql).not.toMatch(/category_override/);
      expect(c.sql).toMatch(/ON CONFLICT \(owner_email, chat_id, message_id, url\) DO UPDATE/);
      expect(c.keys.size).toBe(c.n / 11); // no repeated key inside one statement
    }
  });
  test("message_url only http(s); owner lower-cased", () => {
    const cases: [string, string | null][] = [
      ["javascript:alert(1)", null],
      ["data:text/html,x", null],
      ["https://teams.example/l/message/1", "https://teams.example/l/message/1"],
    ];
    for (const [webUrl, want] of cases) {
      const r = teamsLinkRows("Owner@X.example", [msg(1, { webUrl })]);
      expect(r[0][0]).toBe("owner@x.example");
      expect(r[0][9]).toBe(want);
    }
  });
  test("dedupe: one row per URL, newest first; newest NON-NULL override survives a re-share", () => {
    const row = (sentAt: string, override: string | null, name: string): TeamsLinkRow => ({
      url: "https://u.example/", kind: "link", name, chatName: null, senderName: null, fromOwner: null, messageUrl: null, sentAt, override,
    });
    const got = dedupeTeamsLinks([
      row("2026-11-03T00:00:00.000Z", null, "newest re-share"),
      row("2026-11-02T00:00:00.000Z", "Finance", "mid"),
      row("2026-11-01T00:00:00.000Z", "Old", "oldest"),
      { ...row("2026-11-04T00:00:00.000Z", null, "other"), url: "https://v.example/" },
    ]);
    expect(got.map((r) => [r.url, r.name, r.override])).toEqual([
      ["https://v.example/", "other", null],
      ["https://u.example/", "newest re-share", "Finance"],
    ]);
  });
});
