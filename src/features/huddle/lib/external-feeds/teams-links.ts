// WHAT:       Pure: the attachments and web links of ONE Teams message (the Graph "List messages in a chat" shape the
//             Power Automate flow writes), as a de-duplicated list the Trinnex Library shows under "From Teams".
// WHY:        Owner 2026-12-01: "I need all links and attachments from the teams chat file to be available in the
//             trinnex library view" (option A: links + file cards that open in Teams/SharePoint). Until now
//             teams-log.ts rewrote every URL to "[link]" and never kept `attachments`, so none of them reached the app
//             (azure-pg-query run 46544097255: 814 stored Teams messages, 26 with "[link]", 25 with no text).
//             The message TEXT keeps its "[link]" rule (question detection depends on it); links are extracted
//             SEPARATELY here and never enter the content hash.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   scripts/teams-links.test.ts; .claude/actions.md ACT:teams-links-to-library.
//
// Accepted spellings (Graph chatMessage):
//   attachments[]: {contentType:"reference", contentUrl, name}  -> file   (a shared file)
//                  any other contentType with an http(s) contentUrl  -> file
//                  "messageReference" (a quoted reply), cards with no contentUrl, hostedContents -> skipped
//   body: HTML (<a href="...">text</a>, bare URLs in the text) or plain text (bare URLs). Quoted history
//         (<blockquote>) is skipped: those links belong to the earlier message and are listed with it.
import type { TeamsLink } from "../correspondence/source-item";

/** Per-message cap: a pasted link dump cannot flood the Library. */
export const MAX_LINKS_PER_MESSAGE = 25;
const MAX_URL = 2048;
const MAX_NAME = 200;

const FILE_EXT = /\.(pdf|docx?|xlsx?|xlsm|pptx?|csv|txt|md|rtf|zip|vsdx?|one|png|jpe?g|gif|mp4|vtt|srt)$/i;
/** SharePoint/OneDrive "share" links: /:w:/ Word, /:x:/ Excel, /:p:/ PowerPoint, /:b:/ PDF, /:t:/ text, /:i:/ image, /:v:/ video, /:u:/ other, /:f:/ folder. */
const SHARE_LINK = /\/:[wxpbtivuf]:\//i;

const decodeEntities = (s: string): string =>
  s
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d) <= 0x10ffff ? Number(d) : 0xfffd))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) <= 0x10ffff ? parseInt(h, 16) : 0xfffd))
    .replace(/&amp;/gi, "&");

/** Pure: a usable http(s) URL, or null. Trailing sentence punctuation from a bare URL is trimmed. */
export function cleanUrl(raw: unknown, bare = false): string | null {
  if (typeof raw !== "string") return null;
  let u = decodeEntities(raw).trim();
  if (bare) u = trimBareUrl(u);
  // Verifier loop 1 (D3): a SharePoint contentUrl can carry raw spaces ("/Shared Documents/Q3 deck.pptx"); keep it,
  // encoded, instead of dropping the attachment. Only after the scheme+host check, so a space can't forge a host.
  if (!/^https?:\/\/[^\s/?#]+/i.test(u)) return null;
  u = u.replace(/\s/g, "%20");
  if (u.length > MAX_URL) return null;
  return u;
}

/** Pure (verifier loop 1, D4): strip sentence punctuation after a bare URL, but keep a closing ")" or "]" that closes
 *  one opened inside the URL (Wikipedia-style ".../Foo_(bar)"). */
function trimBareUrl(u: string): string {
  const count = (c: string) => u.split(c).length - 1;
  while (u && /[)\].,;:!?'"]$/.test(u)) {
    const last = u[u.length - 1];
    if (last === ")" && count("(") >= count(")")) break;
    if (last === "]" && count("[") >= count("]")) break;
    u = u.slice(0, -1);
  }
  return u;
}

/** Pure: is this URL a file rather than a web page? */
export function looksLikeFile(url: string): boolean {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* keep the raw string */
  }
  return FILE_EXT.test(path) || SHARE_LINK.test(url);
}

const cleanName = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = decodeEntities(v.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return s || null;
};

function bodyOf(m: Record<string, unknown>): { html: boolean; content: string } {
  const b = m.body;
  if (typeof b === "string") return { html: false, content: b };
  if (b && typeof b === "object") {
    const o = b as Record<string, unknown>;
    const content = typeof o.content === "string" ? o.content : "";
    return { html: String(o.contentType ?? "").toLowerCase() === "html", content };
  }
  return { html: false, content: "" };
}

const BARE_URL = /\bhttps?:\/\/[^\s<>"']+/gi;
/** One tag's attribute run: anything but ">" outside quotes (verifier loop 1, A17: `title="a > b"`). */
const ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*)`;
const ANCHOR_OPEN = new RegExp(`<a\\b${ATTRS}>`, "gi");
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const ANCHOR_WITH_HREF = new RegExp(`<a\\b(?:[^>"']|"[^"]*"|'[^']*')*?\\bhref\\s*=(?:[^>"']|"[^"]*"|'[^']*')*>[\\s\\S]*?(?:<\\/a\\s*>|(?=<a\\b)|$)`, "gi");
const TAG = new RegExp(`<\\/?[a-z][a-z0-9-]*${ATTRS}>`, "gi");

/** Pure (verifier loop 1, D5): remove quoted history, innermost <blockquote> first, so a nested quote cannot leave
 *  the outer quote's links behind. An unclosed <blockquote> hides everything after it (it is all quote). */
function stripQuoted(html: string): string {
  let s = html;
  for (let i = 0; i < 50; i++) {
    const next = s.replace(/<blockquote\b[^>]*>(?:(?!<blockquote\b)[\s\S])*?<\/blockquote\s*>/gi, " ");
    if (next === s) break;
    s = next;
  }
  return s.replace(/<blockquote\b[\s\S]*$/i, " ");
}

/** Pure: the message's attachments and body links, de-duplicated by URL (an attachment wins over the same URL as a
 *  body link), attachments first, then body links in reading order, capped at MAX_LINKS_PER_MESSAGE. */
export function extractTeamsLinks(m: Record<string, unknown>): TeamsLink[] {
  const out = new Map<string, TeamsLink>();
  const add = (l: TeamsLink) => {
    if (out.size >= MAX_LINKS_PER_MESSAGE || out.has(l.url)) return;
    out.set(l.url, l);
  };

  if (Array.isArray(m.attachments)) {
    for (const a of m.attachments) {
      if (!a || typeof a !== "object") continue;
      const o = a as Record<string, unknown>;
      if (String(o.contentType ?? "").toLowerCase() === "messagereference") continue; // a quoted reply, not a file
      const url = cleanUrl(o.contentUrl);
      if (!url) continue;
      add({ url, kind: "file", name: cleanName(o.name) });
    }
  }

  const { html, content } = bodyOf(m);
  if (content) {
    if (html) {
      const own = stripQuoted(content);
      // Verifier loop 1 (D6): attributes may hold ">" inside quotes, href may be unquoted, and an <a> may be unclosed.
      for (const mm of own.matchAll(ANCHOR_OPEN)) {
        const href = HREF.exec(mm[1]);
        if (!href) continue; // an <a> with no href: its text is read by the visible-text pass below
        const url = cleanUrl(href[1] ?? href[2] ?? href[3]);
        if (!url) continue;
        const after = own.slice((mm.index ?? 0) + mm[0].length);
        const end = after.search(/<\/a\s*>|<a\b/i);
        const text = cleanName(end < 0 ? after : after.slice(0, end));
        add({ url, kind: looksLikeFile(url) ? "file" : "link", name: text && text !== url ? text : null });
      }
      // Bare URLs in the visible text, with every href-carrying anchor removed (its text was handled above) and all
      // other tags removed, so attribute values never match.
      const visible = decodeEntities(own.replace(ANCHOR_WITH_HREF, " ").replace(TAG, " "));
      for (const mm of visible.matchAll(BARE_URL)) {
        const url = cleanUrl(mm[0], true);
        if (url) add({ url, kind: looksLikeFile(url) ? "file" : "link", name: null });
      }
    } else {
      for (const mm of content.matchAll(BARE_URL)) {
        const url = cleanUrl(mm[0], true);
        if (url) add({ url, kind: looksLikeFile(url) ? "file" : "link", name: null });
      }
    }
  }
  return [...out.values()];
}
