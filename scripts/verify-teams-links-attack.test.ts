// WHAT:       Independent verifier's adversarial probes for Teams links -> Trinnex Library (PR #308 / #310).
//             Each test asserts the CLAIMED behaviour; a failing test here is a FINDING, not a broken build.
// WHY:        Verification pass VERIFY-teams-links-1 (claims C1..C7). Written cold, without the builder's context.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/VERIFY-teams-links-1.md.
// Run: bun test scripts/verify-teams-links-attack.test.ts
//   C2/C5 differential probes need the pre-PR sources written beside the current ones (NOT committed):
//     git show 5428385d^:src/features/huddle/lib/external-feeds/teams-log.ts   > src/features/huddle/lib/external-feeds/teams-log.parent.ts
//     git show 5428385d^:src/features/huddle/lib/trinnex/library-core.ts        > src/features/huddle/lib/trinnex/library-core.parent.ts
//     git show 5428385d^:src/features/huddle/lib/correspondence/source-item.ts  > src/features/huddle/lib/correspondence/source-item.parent.ts
//   Without them those probes are skipped.
import { describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TeamsMessage } from "../src/features/huddle/lib/correspondence/source-item";
import type { PassDeps } from "../src/features/huddle/lib/correspondence/ingest-pass";

// The shared pg pool is mocked BEFORE any product module loads (static imports are hoisted, so every product module
// below is imported dynamically). No database is ever reached.
type Q = { sql: string; params: unknown[] };
const queries: Q[] = [];
let nextRows: Record<string, unknown>[] = [];
let nextRowCount = 1;
process.env.AZURE_PG_URL ??= "postgres://mock.invalid/never-connected"; // library.server checks it before the (mocked) pool
mock.module("../src/features/huddle/lib/db/shared-pool.server", () => ({
  SHARED_POOL_MAX: 8,
  getSharedPool: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      return { rows: /^\s*SELECT/i.test(sql) ? nextRows : [], rowCount: nextRowCount };
    },
  }),
}));
const { MAX_LINKS_PER_MESSAGE, extractTeamsLinks } = await import("../src/features/huddle/lib/external-feeds/teams-links");
const { parseTeamsLog } = await import("../src/features/huddle/lib/external-feeds/teams-log");
const { parseFeedsConfig } = await import("../src/features/huddle/lib/external-feeds/onedrive-feed");
const { teamsContent, teamsSourceItem } = await import("../src/features/huddle/lib/correspondence/source-item");
const { binTeamsLinks, matchCategoryWords, suggestCategory } = await import("../src/features/huddle/lib/trinnex/library-core");
const { runIngestPass } = await import("../src/features/huddle/lib/correspondence/ingest-pass");

const html = (content: string, extra: Record<string, unknown> = {}) => ({ body: { contentType: "html", content }, ...extra });
const urls = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
const ROOT = join(import.meta.dir, "..");
const PARENT_LOG = join(ROOT, "src/features/huddle/lib/external-feeds/teams-log.parent.ts");
const PARENT_CORE = join(ROOT, "src/features/huddle/lib/trinnex/library-core.parent.ts");
const PARENT_SRC = join(ROOT, "src/features/huddle/lib/correspondence/source-item.parent.ts");
const haveParents = existsSync(PARENT_LOG) && existsSync(PARENT_CORE) && existsSync(PARENT_SRC);

// ---------------------------------------------------------------------------------------------------------------
describe("C1 extractTeamsLinks adversarial", () => {
  test("A1 uppercase tags and attribute: <A HREF=...> is found", () => {
    expect(urls(html('<P><A HREF="https://x.example/page">Page</A></P>'))).toEqual(["https://x.example/page"]);
  });
  test("A2 entity-encoded href (&amp; and decimal &#58;) decodes", () => {
    expect(urls(html('<a href="https&#58;//x.example/?a=1&amp;b=2">t</a>'))).toEqual(["https://x.example/?a=1&b=2"]);
  });
  test("A3 hex-entity-encoded href (&#x3a;) decodes [FINDING if fails: hex entities not decoded]", () => {
    expect(urls(html('<a href="https&#x3a;//x.example/hex">t</a>'))).toEqual(["https://x.example/hex"]);
  });
  test("A4 unquoted href <a href=https://...> is found [FINDING if fails]", () => {
    expect(urls(html("<a href=https://x.example/unquoted>Unquoted</a>"))).toEqual(["https://x.example/unquoted"]);
  });
  test("A5 nested tags inside <a>: name is the visible text", () => {
    expect(extractTeamsLinks(html('<a href="https://x.example/n"><b>Bold</b> <i>name</i></a>'))).toEqual([
      { url: "https://x.example/n", kind: "link", name: "Bold name" },
    ]);
  });
  test("A6 bare Wikipedia-style URL ending in ')' keeps its closing paren [FINDING if fails]", () => {
    expect(urls({ body: "see https://en.wikipedia.org/wiki/Foo_(bar) today" })).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  });
  test("A6b the same URL as an href keeps its paren", () => {
    expect(urls(html('<a href="https://en.wikipedia.org/wiki/Foo_(bar)">w</a>'))).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  });
  test("A6c a bare URL wrapped in parentheses drops only the wrapping paren", () => {
    expect(urls({ body: "(see https://x.example/a)" })).toEqual(["https://x.example/a"]);
  });
  test("A7 unicode host and path are kept", () => {
    expect(urls({ body: "https://例え.jp/パス/ファイル" })).toEqual(["https://例え.jp/パス/ファイル"]);
  });
  test("A8 javascript:/data:/vbscript: in any case or entity spelling never pass (href, attachment, bare)", () => {
    const evil = [
      '<a href="javascript:alert(1)">x</a>',
      '<a href="JaVaScRiPt:alert(1)">x</a>',
      '<a href=" javascript:alert(1)">x</a>',
      '<a href="java&#115;cript:alert(1)">x</a>',
      '<a href="&#106;avascript:alert(1)">x</a>',
      '<a href="data:text/html,<script>alert(1)</script>">x</a>',
      '<a href="vbscript:msgbox(1)">x</a>',
      '<a href="//evil.example/x">x</a>',
    ];
    for (const e of evil) expect(urls(html(e))).toEqual([]);
    expect(urls({ attachments: [{ contentType: "reference", contentUrl: "JAVASCRIPT:alert(1)" }, { contentType: "file", contentUrl: "data:,x" }] })).toEqual([]);
    expect(urls({ body: "javascript:alert('https://x')" }).every((u) => /^https?:\/\//i.test(u))).toBe(true);
  });
  test("A9 very long URLs: 2048 kept, 2049+ dropped; a 100k URL does not hang", () => {
    const base = "https://x.example/";
    const ok = base + "a".repeat(2048 - base.length);
    const bad = base + "a".repeat(2049 - base.length);
    expect(urls({ body: ok })).toEqual([ok]);
    expect(urls({ body: bad })).toEqual([]);
    const t0 = performance.now();
    extractTeamsLinks(html(`<a href="${base}${"b".repeat(100_000)}">x</a> ${"<a ".repeat(5000)}`));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
  test("A10 <a> with NO href: a bare URL in its text is still listed [FINDING if fails]", () => {
    expect(urls(html('<a name="anchor1">see https://x.example/inside-nohref-anchor</a>'))).toEqual(["https://x.example/inside-nohref-anchor"]);
  });
  test("A11 an unclosed <a href> is still found [FINDING if fails]", () => {
    expect(urls(html('<p><a href="https://x.example/unclosed">text'))).toEqual(["https://x.example/unclosed"]);
  });
  test("A12 nested blockquote: no link from ANY quoted level leaks [FINDING if fails]", () => {
    const body = '<blockquote>outer <blockquote>inner https://q.example/inner</blockquote> https://q.example/outer</blockquote><p>own https://own.example/x</p>';
    expect(urls(html(body))).toEqual(["https://own.example/x"]);
  });
  test("A13 uppercase <BLOCKQUOTE> is skipped", () => {
    expect(urls(html('<BLOCKQUOTE><a href="https://q.example/a">q</a></BLOCKQUOTE><a href="https://own.example/b">b</a>'))).toEqual(["https://own.example/b"]);
  });
  test("A14 attachment wins over the same URL even when the body would list it first; attachments come first", () => {
    const got = extractTeamsLinks(html('<a href="https://s.example/f.docx">Body name</a>', { attachments: [{ contentType: "reference", contentUrl: "https://s.example/f.docx", name: "Att.docx" }] }));
    expect(got).toEqual([{ url: "https://s.example/f.docx", kind: "file", name: "Att.docx" }]);
  });
  test("A15 cap: 30 attachments + body links -> exactly MAX, all attachments first", () => {
    const att = Array.from({ length: 30 }, (_, i) => ({ contentType: "reference", contentUrl: `https://a.example/${i}.pdf`, name: `${i}.pdf` }));
    const got = extractTeamsLinks(html('<a href="https://b.example/x">x</a>', { attachments: att }));
    expect(got.length).toBe(MAX_LINKS_PER_MESSAGE);
    expect(got.every((l) => l.url.startsWith("https://a.example/"))).toBe(true);
  });
  test("A16 de-dup is by exact URL string: a trailing slash or host case makes a second row (observation)", () => {
    expect(urls({ body: "https://X.example/a https://x.example/a https://x.example/a/" }).length).toBe(3);
  });
  test("A17 an attribute containing '>' before href does not lose the link [FINDING if fails]", () => {
    expect(urls(html('<a title="a > b" href="https://x.example/gt">t</a>'))).toEqual(["https://x.example/gt"]);
  });
  test("A18 the anchor TEXT shows a different URL than the href: name is the text (display/target mismatch, observation)", () => {
    expect(extractTeamsLinks(html('<a href="https://evil.example/">https://good.example/</a>'))).toEqual([
      { url: "https://evil.example/", kind: "link", name: "https://good.example/" },
    ]);
  });
  test("A20 an attachment contentUrl with a RAW space (e.g. '/Shared Documents/') is kept [FINDING if fails; whether the real flow writes raw spaces is UNVERIFIED]", () => {
    const u = "https://contoso.example/sites/Team/Shared Documents/General/Q3 deck.pptx";
    expect(urls({ attachments: [{ contentType: "reference", contentUrl: u, name: "Q3 deck.pptx" }] }).length).toBe(1);
  });
  test("A19 non-object / odd shapes never throw", () => {
    for (const m of [{}, { body: null }, { body: 5 }, { body: { content: 7 } }, { attachments: "x" }, { attachments: [null, 1, "s", { contentUrl: 5 }] }])
      expect(() => extractTeamsLinks(m as Record<string, unknown>)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------
const cfgJson = {
  enabled: true,
  ownerLogins: ["Login@EDS.example", "owner@eds.example"],
  driveUser: "owner@eds.example",
  mailbox: "owner@work.example",
  sourceLogin: "login@work.example",
  synthetic: false,
  teams: { path: "/automation/email/huddle-source-log.jsonl", ownerSenderIds: ["USER-OWNER-1"] },
};
const cfg = parseFeedsConfig(JSON.stringify(cfgJson))!;
const linkyMessages = [
  { id: "m1", createdDateTime: "2026-11-30T14:00:00Z", messageType: "message", webUrl: "https://teams.example/l/message/m1", body: { contentType: "html", content: '<p>Deck: <a href="https://s.example/sites/Fin/Shared%20Documents/Q3.pptx">Q3 deck</a> and https://web.example/page.</p>' }, attachments: [{ contentType: "reference", contentUrl: "https://s.example/x.xlsx", name: "x.xlsx" }], from: { user: { id: "USER-OWNER-1", displayName: "Owner" } } },
  { id: "m2", createdDateTime: "2026-11-30T15:00:00Z", messageType: "message", body: { contentType: "text", content: "plain https://plain.example/a?b=1&c=2 end" }, from: { user: { id: "U2", displayName: "Peer" } } },
  { id: "m3", createdDateTime: "2026-11-30T16:00:00Z", messageType: "message", body: { contentType: "html", content: "" }, attachments: [{ contentType: "reference", contentUrl: "https://s.example/only.pdf", name: "only.pdf" }], from: { user: { id: "U2", displayName: "Peer" } } },
  { id: "m4", createdDateTime: "2026-11-30T17:00:00Z", messageType: "message", body: { contentType: "html", content: "<p>no links here</p>" }, from: { user: { id: "U2", displayName: "Peer" } } },
];
const logText = JSON.stringify({ source: "teams", synthetic: false, chatId: "19:c@thread", chatName: "Finance chat", capturedUtc: "2026-11-30T23:00:00Z", messages: linkyMessages }) + "\n";

describe("C2 links never change text / contentHash / stored content", () => {
  test.skipIf(!haveParents)("B1 differential vs the pre-PR parser + source-item: text, hash and stored content are byte-identical", async () => {
    const oldLog = await import(PARENT_LOG);
    const oldSrc = await import(PARENT_SRC);
    const now = parseTeamsLog(logText, cfg);
    const before = oldLog.parseTeamsLog(logText, cfg);
    expect(now.messages.length).toBe(before.messages.length);
    expect(now.messages.filter((m) => m.links?.length).length).toBe(3);
    for (let i = 0; i < now.messages.length; i++) {
      const a = now.messages[i];
      const b = before.messages[i] as TeamsMessage;
      expect(a.text).toBe(b.text);
      const { links: _l, ...rest } = a;
      expect(rest).toEqual(b);
      const fileInfo = { path: "/p", itemId: "i", etag: "e" };
      const itNew = teamsSourceItem(a, fileInfo);
      const itOld = oldSrc.teamsSourceItem(b, fileInfo);
      expect(itNew.contentHash).toBe(itOld.contentHash);
      expect(JSON.stringify(itNew.content)).toBe(JSON.stringify(itOld.content));
      expect(Object.keys(teamsContent(a))).not.toContain("links");
    }
  });
  test("B2 the [link] text rule still applies to the body that now yields links", () => {
    const m = parseTeamsLog(logText, cfg).messages.find((x) => x.messageId === "m2")!;
    expect(m.text).not.toContain("https://");
    expect(m.links?.map((l) => l.url)).toEqual(["https://plain.example/a?b=1&c=2"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
function twin() {
  const ledgerRows = new Map<string, string>();
  const cursor = new Map<string, { etag: string | null; checkedAtMs: number | null }>();
  const ledger: PassDeps["ledger"] = {
    async observe(_o, items) {
      let inserted = 0;
      for (const it of items) if (!ledgerRows.has(it.sourceItemId)) (ledgerRows.set(it.sourceItemId, it.contentHash), inserted++);
      return { inserted, changed: 0, unchanged: items.length - inserted };
    },
    async reopenNeedsContext() { return 0; },
    async hasDue() { return false; },
    async claimDue() { return []; },
    async markProcessed() { return true; },
    async markNeedsContext() { return true; },
    async markFailed() { return true; },
    async health() { return {}; },
  };
  return {
    ledgerRows,
    cursor,
    deps(extra: Partial<PassDeps>): PassDeps {
      return {
        ledger,
        cursor: {
          async get(o, s) { return cursor.get(`${o}|${s}`) ?? null; },
          async set(o, s, etag) { const k = `${o}|${s}`; cursor.set(k, { etag: etag ?? cursor.get(k)?.etag ?? null, checkedAtMs: 1 }); },
        },
        async readTeams() { return { ok: true, changed: true, etag: '"{t},1"', itemId: "it", path: "/automation/email/huddle-source-log.jsonl", text: logText }; },
        async recordTeamsStatus() {},
        async readEmail() { return { ok: false, reason: "off" }; },
        processors: [],
        now: () => Date.parse("2026-11-30T23:30:00Z"),
        log: () => {},
        ...extra,
      };
    },
  };
}
const passCfg = parseFeedsConfig(JSON.stringify({ ...cfgJson, correspondence: { ingest: true, sources: ["teams"] } }))!;

describe("C3 ingest pass", () => {
  test("C3a only messages with links, under ownerLogins[0]", async () => {
    const tw = twin();
    const calls: { owner: string; ids: string[] }[] = [];
    await runIngestPass(passCfg, tw.deps({ async saveTeamsLinks(o, ms) { calls.push({ owner: o, ids: ms.map((m) => m.messageId) }); return 1; } }));
    expect(calls).toEqual([{ owner: passCfg.ownerLogins[0], ids: ["m1", "m2", "m3"] }]);
  });
  for (const [label, impl] of [
    ["async reject", async () => { throw new Error("boom"); }],
    ["sync throw (non-async fn)", (() => { throw new Error("sync"); }) as unknown as () => Promise<number>],
    ["throws a non-Error", async () => { throw "string-thrown"; }],
  ] as const) {
    test(`C3b ${label}: status, ledger rows and cursor equal a successful run`, async () => {
      const good = twin();
      const rGood = await runIngestPass(passCfg, good.deps({ async saveTeamsLinks() { return 3; } }));
      const bad = twin();
      const rBad = await runIngestPass(passCfg, bad.deps({ saveTeamsLinks: impl }));
      expect(rBad.sources.teams?.status).toBe(rGood.sources.teams?.status);
      expect(rBad.sources.teams?.new).toBe(rGood.sources.teams?.new);
      expect([...bad.ledgerRows]).toEqual([...good.ledgerRows]);
      expect([...bad.cursor]).toEqual([...good.cursor]);
      expect(rBad.sources.teams?.linksStatus?.startsWith("error:")).toBe(true);
    });
  }
  test("C3c a saveTeamsLinks that NEVER settles holds the whole pass (observation: no timeout guard)", async () => {
    const tw = twin();
    const p = runIngestPass(passCfg, tw.deps({ saveTeamsLinks: () => new Promise<number>(() => {}) }));
    const raced = await Promise.race([p.then(() => "done"), new Promise((r) => setTimeout(() => r("still-waiting"), 300))]);
    expect(raced).toBe("done");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("C4 storage", () => {
  const msg = (i: number, links: number): TeamsMessage => ({
    chatId: `c${i % 3}`, messageId: `m${i}`, at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(), senderId: "u", senderName: "S", senderIsApp: false, fromOwner: null, text: "t",
    links: Array.from({ length: links }, (_, j) => ({ url: `https://x.example/${i}/${j}`, kind: "link" as const, name: null })),
  });
  test("D1 batches stay under 65535 params, placeholders numbered 1..n per batch, override never written", async () => {
    const lib = await import("../src/features/huddle/lib/trinnex/library.server");
    const pool = { query: async (sql: string, params: unknown[]) => (queries.push({ sql, params }), { rowCount: params.length / 11 }) };
    queries.length = 0;
    const ms = Array.from({ length: 401 }, (_, i) => msg(i, 25)); // 10025 rows
    const n = await lib.saveTeamsLinks("Owner@EDS.example", ms, pool);
    expect(n).toBe(10025);
    for (const q of queries) {
      expect(q.params.length).toBeLessThanOrEqual(65535);
      const nums = [...q.sql.matchAll(/\$(\d+)/g)].map((x) => Number(x[1]));
      expect(Math.max(...nums)).toBe(q.params.length);
      expect(new Set(nums).size).toBe(q.params.length);
      expect(q.sql).toMatch(/ON CONFLICT \(owner_email, chat_id, message_id, url\) DO UPDATE/);
      expect(q.sql.split("DO UPDATE")[1]).not.toContain("category_override");
      expect(q.params[0]).toBe("owner@eds.example");
    }
  });
  test("D2 listTeamsLinks binds the caller's (lower-cased, de-duplicated) owner set, nothing else", async () => {
    const lib = await import("../src/features/huddle/lib/trinnex/library.server");
    queries.length = 0;
    nextRows = [];
    await lib.listTeamsLinks([" Me@EDS.example ", "me@eds.example", "alt@eds.example", ""]);
    const sel = queries.find((q) => /FROM trinnex\.teams_links/.test(q.sql))!;
    expect(sel.sql).toMatch(/WHERE lower\(owner_email\) = ANY\(\$1::text\[\]\)/);
    expect(sel.params).toEqual([["me@eds.example", "alt@eds.example"]]);
  });
  test("D3 setTeamsLinkCategory scopes the UPDATE to the caller's owners and the exact URL", async () => {
    const lib = await import("../src/features/huddle/lib/trinnex/library.server");
    queries.length = 0;
    nextRowCount = 1;
    await lib.setTeamsLinkCategory(["Me@EDS.example"], "me@eds.example", "https://x.example/a", "  Finance  ");
    const upd = queries.find((q) => /UPDATE trinnex\.teams_links/.test(q.sql))!;
    expect(upd.sql).toMatch(/WHERE lower\(owner_email\) = ANY\(\$1::text\[\]\) AND url = \$2/);
    expect(upd.params).toEqual([["me@eds.example"], "https://x.example/a", "Finance"]);
  });
  test("D4 an owner Move-to SURVIVES the same URL being re-shared in a later message [FINDING if fails]", async () => {
    // Sequence the DB would hold: the owner moved the URL (override on the existing row), then a NEWER message shares
    // the same URL: the daily upsert inserts a NEW row (different message_id) with category_override NULL.
    const lib = await import("../src/features/huddle/lib/trinnex/library.server");
    nextRows = [
      { url: "https://x.example/deck", kind: "file", name: "deck", chat_name: "C", sender_name: "S", from_owner: false, message_url: null, sent_at: "2026-11-30T10:00:00Z", category_override: null },
      { url: "https://x.example/deck", kind: "file", name: "deck", chat_name: "C", sender_name: "S", from_owner: false, message_url: null, sent_at: "2026-11-01T10:00:00Z", category_override: "Board" },
    ];
    const rows = await lib.listTeamsLinks(["me@eds.example"]);
    expect(rows.length).toBe(1);
    expect(rows[0].override).toBe("Board");
    const binned = binTeamsLinks(rows, ["Finance", "Board"]);
    expect(binned[0].binnedBy).toBe("owner");
  });
  test("D5 a javascript: message webUrl from the Teams file reaches the stored message_url unfiltered (C6 trace)", async () => {
    const lib = await import("../src/features/huddle/lib/trinnex/library.server");
    const line = JSON.stringify({ source: "teams", synthetic: false, chatId: "19:c@thread", messages: [{ id: "mx", createdDateTime: "2026-11-30T14:00:00Z", webUrl: "javascript:alert(document.domain)", body: { contentType: "text", content: "x https://ok.example/" }, from: { user: { id: "U2" } } }] });
    const m = parseTeamsLog(line, cfg).messages[0];
    const row = lib.teamsLinkRows("me@eds.example", [m])[0];
    expect(row[9]).not.toMatch(/^\s*javascript:/i); // message_url column
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("C5 grouper", () => {
  const r = (url: string, chatName: string | null, name: string | null = null, override: string | null = null) => ({ url, name, chatName, override });
  test.skipIf(!haveParents)("E1 suggestCategory is unchanged vs the pre-PR version (fuzzed differential)", async () => {
    const old = await import(PARENT_CORE);
    const rosters = [[], ["Finance"], ["General", "Board Meetings", "The Plans"], ["and", "the", "ab"], ["Security and compliance"], ["Q3s", "Budgets"], ["finance", "FINANCE"]];
    const names = ["Q3 budget.xlsx", "board-meeting_notes.docx", "plans.pdf", "", "security policy.md", "The.Plans.v2.pptx", "q3s", "budget", "x.y.z", "contract renewal", "roadmap", "  spaced   out  .txt", "AND.the", "FINANCE report", "b0ard.tar.gz", "ünïcode café.docx"];
    let rnd = 7;
    const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const alpha = "abcdefgh _.-QBFINANCEplan";
    for (let i = 0; i < 3000; i++) names.push(Array.from({ length: 1 + Math.floor(rand() * 20) }, () => alpha[Math.floor(rand() * alpha.length)]).join(""));
    for (const roster of rosters) for (const n of names) expect(suggestCategory(n, roster)).toBe(old.suggestCategory(n, roster));
  });
  test("E2 roster is data: same rows, different roster -> different bins, computed per call", () => {
    const rows = [r("https://s.example/sites/Legal/Shared%20Documents/a.docx", "X")];
    expect(binTeamsLinks(rows, [])[0].category).not.toBe("Legal");
    expect(binTeamsLinks(rows, ["Legal"])[0]).toMatchObject({ category: "Legal", binnedBy: "words" });
  });
  test("E3 override wins even when it names a category not on the roster, and over strong words", () => {
    expect(binTeamsLinks([r("https://s.example/sites/Finance/a.xlsx", "Finance", "budget", "Zebra")], ["Finance"])[0]).toMatchObject({ category: "Zebra", binnedBy: "owner" });
  });
  test("E4 chat affinity: 1 independently binned item does not spread; 2 do", () => {
    const one = binTeamsLinks([r("https://s.example/sites/Legal/a", "Chat"), r("https://w.example/z", "Chat")], ["Legal"]);
    expect(one[1].binnedBy).toBe("general");
    const two = binTeamsLinks([r("https://s.example/sites/Legal/a", "Chat"), r("https://s.example/sites/Legal/b", "Chat"), r("https://w.example/z", "Chat")], ["Legal"]);
    expect(two[2]).toMatchObject({ category: "Legal", binnedBy: "chat" });
  });
  test("E5 chat affinity does not cross two DIFFERENT chats that share a display name [FINDING if fails: rows carry no chatId]", () => {
    // Rows reach the grouper without a chat id, so two different chats both named "Meeting" share affinity.
    const rows = [
      { ...r("https://s.example/sites/Legal/a", "Meeting"), chatId: "19:one" },
      { ...r("https://s.example/sites/Legal/b", "Meeting"), chatId: "19:one" },
      { ...r("https://w.example/unrelated", "Meeting"), chatId: "19:two" },
    ];
    expect(binTeamsLinks(rows, ["Legal"])[2].binnedBy).toBe("general");
  });
  test("E6 matchCategoryWords is exactly the old first step of suggestCategory (words only, no hints)", () => {
    expect(matchCategoryWords("budget.xlsx", ["Finance"])).toBeNull();
    expect(suggestCategory("budget.xlsx", ["Finance"])).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("C6 React href handling (React version in this repo)", () => {
  test("F1 React blocks a javascript: href at render (the only guard on message_url)", async () => {
    const { renderToString } = await import("react-dom/server");
    const React = await import("react");
    const out = renderToString(React.createElement("a", { href: "javascript:alert(1)" }, "x"));
    expect(out).not.toContain('href="javascript:alert(1)"');
  });
});
