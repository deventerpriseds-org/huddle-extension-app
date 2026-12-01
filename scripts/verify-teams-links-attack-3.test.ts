// WHAT:       Independent verifier's loop-3 probes for the Teams-links fix round 2 (54b84002 on claude/loving-edison-w0ktwb).
//             Each test asserts the CORRECT behaviour; a failing test here is a FINDING, not a broken build.
// WHY:        Verification pass VERIFY-teams-links-3. Loop 2 (VERIFY-teams-links-2.md) found R1-R8; 54b84002 claims to fix them.
// SUPERSEDES: nothing (loop 2's scripts/verify-teams-links-attack-2.test.ts stays on claude_verify-teams-links-2).
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/VERIFY-teams-links-3.md.
// Run: bun test scripts/verify-teams-links-attack-3.test.ts
import { describe, expect, test } from "bun:test";
import { extractTeamsLinks } from "../src/features/huddle/lib/external-feeds/teams-links";

const html = (content: string) => ({ body: { contentType: "html", content } });
const links = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => [l.url, l.name]);
const urls = (m: Record<string, unknown>) => extractTeamsLinks(m).map((l) => l.url);
const ms = (f: () => unknown) => { const s = performance.now(); f(); return performance.now() - s; };

describe("loop-3 findings (failing = finding)", () => {
  test("F1 a quote inside an UNQUOTED attribute value cannot smuggle an href (HTML5: unquoted value runs to whitespace or '>') [FINDING if fails]", () => {
    expect(urls(html('<a title=x"href=https://evil.example/" href="https://good.example/">good</a>'))).toEqual(["https://good.example/"]);
    expect(urls(html("<a title=x'href=https://evil.example/' href=\"https://good.example/\">good</a>"))).toEqual(["https://good.example/"]);
  });
  test("F2 a single '<' followed by 20KB of letters extracts in under 300ms (main: ~0ms) [FINDING if fails]", () => {
    expect(ms(() => extractTeamsLinks(html("<" + "a".repeat(20_000))))).toBeLessThan(300);
  });
  test("F2b 20KB of '<blockquote ' with no '>' extracts in under 300ms (main: ~20ms) [FINDING if fails]", () => {
    expect(ms(() => extractTeamsLinks(html("<blockquote ".repeat(1700))))).toBeLessThan(300);
  });
  test("F3 a NUL in a link NAME never reaches the row (Postgres TEXT rejects 0x00; pre-existing, same class as R6) [FINDING if fails]", () => {
    for (const l of extractTeamsLinks(html('<a href="https://ok.example/">a&#0;b</a>'))) expect(String(l.name).includes("\u0000")).toBe(false);
    const att = { attachments: [{ contentType: "reference", contentUrl: "https://ok.example/f.pdf", name: "a\u0000b" }] };
    for (const l of extractTeamsLinks(att)) expect(String(l.name).includes("\u0000")).toBe(false);
  });
  test("F4 '<a href=https://x/>Click here</a>': the trailing '/' belongs to the unquoted value, so the name is kept (ccd1a448 kept it) [FINDING if fails]", () => {
    expect(links(html("<a href=https://x.example/>Click here</a>"))).toEqual([["https://x.example/", "Click here"]]);
  });
  test("F5 '<!--' inside an attribute value is not a comment: both links found (ccd1a448 found both) [FINDING if fails]", () => {
    expect(urls(html('<a title="<!--" href="https://a.example/">a</a> x <a title="-->" href="https://b.example/">b</a>'))).toEqual(["https://a.example/", "https://b.example/"]);
  });
});

describe("loop-3 controls (must pass)", () => {
  test("C1 scheme and host bypasses stay closed", () => {
    for (const h of ["https:\\\\evil.example/", "https://good.example\\@evil.example/", "https:/\\evil.example/", "ht&#9;tps://evil.example/",
      "&#x20;javascript:alert(1)", "java&#x73;cript:alert(1)", "data&#x3a;text/html,x", "//evil.example/", "https://good.example&#xA0;evil/",
      "https://ex.example/&#x0;x", "https://good.example evil.example/"]) {
      expect(urls(html(`<a href="${h}">t</a>`))).toEqual([]);
      expect(urls({ attachments: [{ contentType: "reference", contentUrl: h, name: "n" }] })).toEqual([]);
    }
  });
  test("C2 R3 data-href and quoted title cannot replace href", () => {
    expect(urls(html('<a data-href="https://evil.example/" href="https://good.example/">g</a>'))).toEqual(["https://good.example/"]);
    expect(urls(html('<a title="see href=https://evil.example/" href="https://good.example/">g</a>'))).toEqual(["https://good.example/"]);
  });
  test("C3 anchors whose text contains another <a: both links kept", () => {
    expect(urls(html('<a href="https://a.example/">see <a href="https://b.example/">b</a></a>'))).toEqual(["https://a.example/", "https://b.example/"]);
  });
  test("C4 realistic Teams shapes", () => {
    expect(links(html('<p><at id="0">Bob</at> see <a href="https://contoso.sharepoint.com/:w:/r/sites/X/Doc.docx?d=1&amp;csf=1" title="t">Doc.docx</a></p>'))).toEqual([["https://contoso.sharepoint.com/:w:/r/sites/X/Doc.docx?d=1&csf=1", "Doc.docx"]]);
    expect(urls(html('<blockquote itemtype="http://schema.skype.com/Reply"><p>old https://old.example/</p></blockquote><p>Thanks <a href="https://new.example/a">new</a></p>'))).toEqual(["https://new.example/a"]);
    expect(urls(html('<ul><li><a href="https://l1.example/">one</a></li><li>https://l2.example/</li></ul>'))).toEqual(["https://l1.example/", "https://l2.example/"]);
    expect(urls({ body: "see (https://en.wikipedia.org/wiki/Foo_(bar)), ok" })).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  });
  test("C5 R1 bound: bare URL + 200KB of ')' returns in under 50ms", () => {
    expect(ms(() => extractTeamsLinks({ body: "https://a.example/" + ")".repeat(200_000) }))).toBeLessThan(50);
  });
});
