// WHAT:       Independent verifier's loop-2 probes for the Teams-links fix round (ccd1a448 on claude/loving-edison-w0ktwb).
//             Part 1 re-checks loop-1 defects with corrected probe mechanics. Part 2 hunts regressions the fixes added.
//             Each test asserts the CORRECT behaviour; a failing test here is a FINDING, not a broken build.
// WHY:        Verification pass VERIFY-teams-links-2. Written cold.
// SUPERSEDES: nothing (loop 1's scripts/verify-teams-links-attack.test.ts stays on claude_verify-teams-links-1).
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/VERIFY-teams-links-2.md.
// Run: bun test scripts/verify-teams-links-attack-2.test.ts
//   R-diff probes compare against origin/main's extractor, written beside the current file (NOT committed):
//     git show origin/main:src/features/huddle/lib/external-feeds/teams-links.ts > src/features/huddle/lib/external-feeds/teams-links.main.ts
//   Without it those probes are skipped.
import { describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TeamsMessage } from "../src/features/huddle/lib/correspondence/source-item";
import type { PassDeps } from "../src/features/huddle/lib/correspondence/ingest-pass";

type Q = { sql: string; params: unknown[] };
const queries: Q[] = [];
let nextRows: Record<string, unknown>[] = [];
process.env.AZURE_PG_URL ??= "postgres://mock.invalid/never-connected";
mock.module("../src/features/huddle/lib/db/shared-pool.server", () => ({
  SHARED_POOL_MAX: 8,
  getSharedPool: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      return { rows: /^\s*SELECT/i.test(sql) ? nextRows : [], rowCount: 1 };
    },
  }),
}));
const { extractTeamsLinks } = await import("../src/features/huddle/lib/external-feeds/teams-links");
const { parseFeedsConfig } = await import("../src/features/huddle/lib/external-feeds/onedrive-feed");
const { binTeamsLinks } = await import("../src/features/huddle/lib/trinnex/library-core");
const { runIngestPass } = await import("../src/features/huddle/lib/correspondence/ingest-pass");
const lib = await import("../src/features/huddle/lib/trinnex/library.server");

const ROOT = join(import.meta.dir, "..");
const MAIN_LINKS = join(ROOT, "src/features/huddle/lib/external-feeds/teams-links.main.ts");
const haveMain = existsSync(MAIN_LINKS);
const html = (content: string, extra: Record<string, unknown> = {}) => ({ body: { contentType: "html", content }, ...extra });
const urls = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
const ms = (f: () => unknown) => { const s = performance.now(); f(); return performance.now() - s; };

// ---------------------------------------------------------------------------------------------------------------
describe("Part 1: loop-1 defects, corrected probe mechanics", () => {
  const cfgJson = {
    enabled: true, ownerLogins: ["Login@EDS.example"], driveUser: "owner@eds.example", mailbox: "owner@work.example",
    sourceLogin: "login@work.example", synthetic: false,
    teams: { path: "/automation/email/huddle-source-log.jsonl", ownerSenderIds: ["USER-OWNER-1"] },
  };
  const passCfg = parseFeedsConfig(JSON.stringify({ ...cfgJson, correspondence: { ingest: true, sources: ["teams"] } }))!;
  const logText = JSON.stringify({ source: "teams", synthetic: false, chatId: "19:c@thread", chatName: "Fin", capturedUtc: "2026-11-30T23:00:00Z",
    messages: [{ id: "m1", createdDateTime: "2026-11-30T14:00:00Z", messageType: "message", body: { contentType: "text", content: "x https://a.example/" }, from: { user: { id: "U2", displayName: "P" } } }] }) + "\n";
  function deps(extra: Partial<PassDeps>): PassDeps {
    const rows = new Map<string, string>();
    return {
      ledger: {
        async observe(_o, items) { let inserted = 0; for (const it of items) if (!rows.has(it.sourceItemId)) (rows.set(it.sourceItemId, it.contentHash), inserted++); return { inserted, changed: 0, unchanged: items.length - inserted }; },
        async reopenNeedsContext() { return 0; }, async hasDue() { return false; }, async claimDue() { return []; },
        async markProcessed() { return true; }, async markNeedsContext() { return true; }, async markFailed() { return true; }, async health() { return {}; },
      },
      cursor: { async get() { return null; }, async set() {} },
      async readTeams() { return { ok: true, changed: true, etag: '"{t},1"', itemId: "it", path: "/automation/email/huddle-source-log.jsonl", text: logText }; },
      async recordTeamsStatus() {},
      async readEmail() { return { ok: false, reason: "off" }; },
      processors: [], now: () => Date.parse("2026-11-30T23:30:00Z"), log: () => {},
      ...extra,
    } as PassDeps;
  }
  test("C3c (fix) a never-settling saveTeamsLinks is cut off at saveTeamsLinksTimeoutMs, reported error:timeout", async () => {
    const p = runIngestPass(passCfg, deps({ saveTeamsLinks: () => new Promise<number>(() => {}), saveTeamsLinksTimeoutMs: 150 }));
    const raced = await Promise.race([p.then((r) => r), new Promise((r) => setTimeout(() => r("still-waiting"), 2000))]);
    expect(raced).not.toBe("still-waiting");
    const r = raced as Awaited<typeof p>;
    expect(r.sources.teams?.linksStatus).toBe("error:timeout");
    expect(r.sources.teams?.status).toBeDefined();
  });
  test("C3c (fix) default timeout constant is 20s", async () => {
    const m = await import("../src/features/huddle/lib/correspondence/ingest-pass");
    expect(m.SAVE_LINKS_TIMEOUT_MS).toBe(20_000);
  });
  test("D8 (fix) a javascript:/data: message webUrl is stored as NULL; an https one is kept", () => {
    const mk = (webUrl: string): TeamsMessage => ({ chatId: "c", messageId: "m", at: "2026-11-30T00:00:00Z", senderId: "u", senderName: "S", senderIsApp: false, fromOwner: null, text: "t", webUrl, links: [{ url: "https://ok.example/", kind: "link", name: null }] });
    expect(lib.teamsLinkRows("me@x", [mk("javascript:alert(document.domain)")])[0][9]).toBeNull();
    expect(lib.teamsLinkRows("me@x", [mk(" JaVaScRiPt:alert(1)")])[0][9]).toBeNull();
    expect(lib.teamsLinkRows("me@x", [mk("data:text/html,<script>1</script>")])[0][9]).toBeNull();
    expect(lib.teamsLinkRows("me@x", [mk("https://teams.microsoft.com/l/message/19:x/1?a=b")])[0][9]).toBe("https://teams.microsoft.com/l/message/19:x/1?a=b");
  });
  test("E5 (fix) two chats both named 'Meeting' with different ids do not pull each other; the same id does", () => {
    const rows = [
      { url: "https://a/1", name: "budget q3", chatName: "Meeting", chatId: "c1" },
      { url: "https://a/2", name: "budget q4", chatName: "Meeting", chatId: "c1" },
      { url: "https://a/3", name: "zzz", chatName: "Meeting", chatId: "c2" },
      { url: "https://a/4", name: "zzz", chatName: "Meeting", chatId: "c1" },
    ];
    const b = binTeamsLinks(rows, ["Budget"]);
    expect(b.find((r) => r.url === "https://a/3")!.category).toBe("General");
    expect(b.find((r) => r.url === "https://a/4")!.category).toBe("Budget");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("Part 1: Move-to override semantics (D4) with an in-memory table that applies the real UPDATE", () => {
  // The mock pool stores rows and applies setTeamsLinkCategory's UPDATE (owner set + exact url, every message row).
  const table: Record<string, unknown>[] = [];
  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/^\s*UPDATE trinnex\.teams_links/i.test(sql)) {
        expect(sql).not.toMatch(/message_id/); // the override is per URL, never per message
        const [owners, url, cat] = params as [string[], string, string | null];
        let n = 0;
        for (const r of table) if (owners.includes(String(r.owner_email).toLowerCase()) && r.url === url) (r.category_override = cat, n++);
        return { rows: [], rowCount: n };
      }
      if (/^\s*SELECT/i.test(sql) && /teams_links/.test(sql)) return { rows: table.slice().sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at))), rowCount: table.length };
      return { rows: [], rowCount: 0 };
    },
  };
  const row = (msg: string, at: string, ov: string | null) => ({ owner_email: "me@eds.example", url: "https://x.example/deck", kind: "file", name: "deck", chat_id: "c1", chat_name: "C", sender_name: "S", from_owner: false, message_url: null, message_id: msg, sent_at: at, category_override: ov });
  test("D4 Move-to survives a re-share; Automatic then really clears every row; a second Move-to wins", async () => {
    // Route library.server's pool to the table for this test only.
    const real = nextRows;
    table.push(row("m-old", "2026-11-01T10:00:00Z", "Board"), row("m-new", "2026-11-30T10:00:00Z", null));
    const list = async () => { nextRows = table.slice().sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at))); return lib.listTeamsLinks(["me@eds.example"]); };
    let r = await list();
    expect(r.length).toBe(1);
    expect(r[0].override).toBe("Board");
    expect(binTeamsLinks(r, ["Board", "Finance"])[0].binnedBy).toBe("owner");
    // Automatic: setTeamsLinkCategory(null) -- capture its UPDATE and apply it to the table.
    queries.length = 0;
    await lib.setTeamsLinkCategory(["me@eds.example"], "me@eds.example", "https://x.example/deck", null);
    const upd = queries.find((q) => /UPDATE trinnex\.teams_links/.test(q.sql))!;
    await pool.query(upd.sql, upd.params);
    expect(table.every((t) => t.category_override === null)).toBe(true);
    r = await list();
    expect(r[0].override).toBeNull();
    expect(binTeamsLinks(r, ["Board", "Finance"])[0].binnedBy).not.toBe("owner");
    // Move to Finance, then a newer re-share arrives: Finance must persist.
    queries.length = 0;
    await lib.setTeamsLinkCategory(["me@eds.example"], "me@eds.example", "https://x.example/deck", "Finance");
    const upd2 = queries.find((q) => /UPDATE trinnex\.teams_links/.test(q.sql))!;
    await pool.query(upd2.sql, upd2.params);
    table.push(row("m-newer", "2026-12-01T09:00:00Z", null));
    r = await list();
    expect(r[0].override).toBe("Finance");
    expect(Date.parse(r[0].sentAt)).toBe(Date.parse("2026-12-01T09:00:00Z")); // still the newest message's row
    nextRows = real;
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("Part 2: regressions introduced by ccd1a448 (failing = finding)", () => {
  test("R1 a bare URL followed by 20KB of ')' extracts in under 500ms (was ~1ms at 0908fe5f) [FINDING if fails]", () => {
    const t = ms(() => extractTeamsLinks({ body: "https://a.example/" + ")".repeat(20_000) }));
    expect(t).toBeLessThan(500);
  });
  test("R1b same for ']' inside HTML [FINDING if fails]", () => {
    const t = ms(() => extractTeamsLinks(html("<p>https://a.example/" + "]".repeat(20_000) + "</p>")));
    expect(t).toBeLessThan(500);
  });
  test.skipIf(!haveMain)("R2 20KB of unclosed '<a href=x ' is not more than 3x slower than 0908fe5f [FINDING if fails]", async () => {
    const old = await import(MAIN_LINKS);
    const m = html("<a href=x ".repeat(2000));
    const tOld = ms(() => old.extractTeamsLinks(m));
    const tNew = ms(() => extractTeamsLinks(m));
    expect(tNew).toBeLessThan(3 * tOld + 100);
  });
  test("R3 a quoted title containing 'href=' cannot replace the real href (stored URL = clickable URL) [FINDING if fails]", () => {
    expect(urls(html('<a title="see href=https://evil.example/" href="https://good.example/">good</a>'))).toEqual(["https://good.example/"]);
  });
  test("R4 an unclosed <a> does not swallow a later bare URL in the message [FINDING if fails]", () => {
    expect(urls(html('<p><a href="https://a.example/">a</p><p>also https://b.example/</p>'))).toContain("https://b.example/");
  });
  test("R4b a self-closing <a href/> does not swallow the following bare URL [FINDING if fails]", () => {
    expect(urls(html('<a href="https://sc.example/"/> then https://after.example/'))).toContain("https://after.example/");
  });
  test("R5 a URL inside an HTML comment is not listed (0908fe5f hid it) [FINDING if fails]", () => {
    expect(urls(html("<!-- tracking https://hidden.example/pixel --><p>hello</p>"))).toEqual([]);
  });
  test("R6 hex &#x0; never puts a NUL into a stored URL (Postgres text rejects 0x00 and fails the whole batch) [FINDING if fails]", () => {
    for (const u of urls(html('<a href="https://ex.example/&#x0;x">t</a>'))) expect(u.includes("\u0000")).toBe(false);
  });
  test("R7 every stored URL parses as a URL whose host contains no %20 (space-encoding must not keep a broken host) [FINDING if fails]", () => {
    const inputs = [
      html('<a href="https://good.example evil.example/">t</a>'),
      html('<a href="https://exa\nmple.com/x">t</a>'),
      { attachments: [{ contentType: "reference", contentUrl: "https://good.\texample/x.pdf", name: "x" }] },
    ];
    for (const m of inputs) for (const u of urls(m)) {
      let host = "";
      try { host = new URL(u).host; } catch { host = "UNPARSEABLE"; }
      expect(`${u} -> ${host}`).not.toMatch(/(%20|UNPARSEABLE)$/);
    }
  });
  test("R8 the sender's own link after a 51-deep quote is still found (stripQuoted stops at 50 passes) [FINDING if fails]", () => {
    expect(urls(html("<blockquote>".repeat(51) + "q" + "</blockquote>".repeat(51) + "<p>https://own.example/</p>"))).toEqual(["https://own.example/"]);
  });
  // Positive controls: the fixes did not break realistic Teams HTML.
  test("P1 realistic Teams shapes are unchanged or improved", () => {
    expect(urls(html('<p>Deck: <a href="https://contoso.sharepoint.com/:p:/s/team/EabC?e=1" rel="noreferrer noopener" target="_blank" title="https://contoso.sharepoint.com/:p:/s/team/EabC?e=1">Q3 deck</a></p>'))).toEqual(["https://contoso.sharepoint.com/:p:/s/team/EabC?e=1"]);
    expect(urls(html('<blockquote itemscope="" itemtype="http://schema.skype.com/Reply" itemid="1"><p itemprop="preview">old https://old.example/</p></blockquote><p>new <a href="https://new.example/">here</a></p>'))).toEqual(["https://new.example/"]);
    expect(urls(html('<blockquote><blockquote>inner https://in.example/</blockquote>outer https://out.example/</blockquote><p>mine https://mine.example/</p>'))).toEqual(["https://mine.example/"]);
    expect(urls({ attachments: [{ contentType: "reference", contentUrl: "https://contoso.sharepoint.com/sites/T/Shared Documents/Q3 plan.docx", name: "Q3 plan.docx" }] })).toEqual(["https://contoso.sharepoint.com/sites/T/Shared%20Documents/Q3%20plan.docx"]);
    expect(urls(html('<a href="https&#x3a;//x.example/hex">t</a> <a href=https://x.example/unq>u</a> <a name="n">https://nohref.example/</a>'))).toEqual(["https://x.example/hex", "https://x.example/unq", "https://nohref.example/"]);
  });
  test("P2 scheme bypasses stay closed through the new paths", () => {
    for (const h of ["https:// evil.example/", "java&#x73;cript:alert(1)", "https:/\\\\evil.example/", "jav&#x0A;ascript:alert(1)", "&#x6A;avascript:alert(1)", " javascript:alert(1)", "javascript&#x3a;alert(1)", "data&#x3a;text/html,x", "//evil.example/"]) {
      expect(urls(html(`<a href="${h}">t</a>`))).toEqual([]);
      if (!/\s/.test(h)) expect(urls(html(`<a href=${h}>t</a>`))).toEqual([]); // unquoted path (a space would end it)
      expect(urls({ attachments: [{ contentType: "reference", contentUrl: h, name: "n" }] })).toEqual([]);
    }
  });
});
