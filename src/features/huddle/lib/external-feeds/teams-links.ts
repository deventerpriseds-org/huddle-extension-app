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

const NAMED: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", amp: "&" };
const codePoint = (n: number): string => String.fromCodePoint(Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? n : 0xfffd);
/** Pure: decode HTML entities in ONE pass (verifier loop 5, N1). The old chain of replaces let one entity's output
 *  form a new entity for a later pass (`&#38;#x40;` -> `&#x40;` -> `@`), which changed a URL's host. One regex now
 *  matches every form; its output is never scanned again. */
const decodeEntities = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(quot|apos|lt|gt|nbsp|amp));/gi, (m, dec, hex, name) =>
    dec !== undefined ? codePoint(Number(dec)) : hex !== undefined ? codePoint(parseInt(hex, 16)) : NAMED[String(name).toLowerCase()] ?? m,
  );

/** Pure: a usable http(s) URL, or null. Trailing sentence punctuation from a bare URL is trimmed. */
export function cleanUrl(raw: unknown, bare = false, alreadyDecoded = false): string | null {
  if (typeof raw !== "string") return null;
  // Decode entities exactly ONCE (verifier loop 4, G2: the visible-text pass had already decoded, so a second decode
  // turned a literal "&amp;#64;" into "@" and the stored URL opened a different host).
  let u = (alreadyDecoded ? raw : decodeEntities(raw)).trim();
  // Verifier loop 2 (R1): the length cap comes FIRST, so no later step ever works on an oversized string.
  if (u.length > MAX_URL) return null;
  if (bare) u = trimBareUrl(u);
  // Verifier loop 2 (R6): a control character (an entity-decoded NUL, ...) makes the URL unusable -- Postgres rejects
  // a NUL in TEXT and would fail the whole batch.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(u)) return null;
  // Scheme + host, and the host must END at "/", "?", "#" or the end (verifier loop 2, R7: no whitespace in a host).
  const head = /^https?:\/\/[^\s/?#\\]+(?=$|[/?#])/i.exec(u);
  if (!head) return null;
  // Verifier loop 1 (D3): a SharePoint contentUrl can carry raw spaces ("/Shared Documents/Q3 deck.pptx"); keep it,
  // encoding whitespace in the path only.
  u = head[0] + u.slice(head[0].length).replace(/\s/g, (c) => encodeURIComponent(c));
  if (u.length > MAX_URL) return null;
  return u;
}

/** Pure (verifier loop 1, D4): strip sentence punctuation after a bare URL, but keep a closing ")" or "]" that closes
 *  one opened inside the URL (Wikipedia-style ".../Foo_(bar)"). */
function trimBareUrl(u: string): string {
  // Linear (verifier loop 2, R1: the old loop re-counted the string per stripped char -> quadratic).
  let open = 0, close = 0, sqOpen = 0, sqClose = 0;
  for (const c of u) {
    if (c === "(") open++;
    else if (c === ")") close++;
    else if (c === "[") sqOpen++;
    else if (c === "]") sqClose++;
  }
  let end = u.length;
  while (end > 0) {
    const last = u[end - 1];
    if (!")].,;:!?'\"".includes(last)) break;
    if (last === ")") {
      if (open >= close) break;
      close--;
    } else if (last === "]") {
      if (sqOpen >= sqClose) break;
      sqClose--;
    }
    end--;
  }
  return u.slice(0, end);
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
  // Verifier loop 3 (F3): control characters (a decoded NUL) are removed -- Postgres TEXT rejects a NUL.
  const s = decodeEntities(v.replace(/<[^>]*>/g, " "))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);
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
// Bounded (verifier loop 2, R2): a quoted value is at most MAX_URL*2 chars and a tag at most 8192 tokens, so an
// unclosed quote cannot make every later "<a" rescan the whole body.
// Verifier loop 4 (G1): 1024 pieces (was 8192) keeps a 64 KB crafted body to ~0.4 s; a real tag is far shorter.
const ATTRS = `((?:[^>"']|"[^"]{0,4096}"|'[^']{0,4096}'){0,1024})`;
const ANCHOR_OPEN = new RegExp(`<a\\b${ATTRS}>`, "gi");
/** One attribute: name, then an optional double-quoted, single-quoted or bare value. */
// Verifier loop 3 (F1): as in HTML5, an UNQUOTED value runs to whitespace or ">" (a quote inside it is just a
// character), and a quote only opens a value right after "=" -- so `title=x"href=https://evil/"` is one attribute.
const ATTR = /([^\s>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
/** Pure (verifier loop 2, R3): the value of the attribute NAMED href -- never text inside another attribute's quotes
 *  (`title="see href=..."`) and never `data-href`. */
function hrefOf(attrs: string): string | null {
  for (const a of attrs.matchAll(ATTR)) if (a[1].toLowerCase() === "href") return a[2] ?? a[3] ?? a[4] ?? "";
  return null;
}
/** Bodies are scanned up to this many characters (a Teams message is at most ~28 KB), which bounds the regex work on
 *  a hostile flood (verifier loop 2, R2). */
export const MAX_BODY_SCAN = 64_000;
// Verifier loop 3 (F2): the tag name must not give characters back to the attribute run (it multiplied backtracking).
const TAG = new RegExp(`<\\/?[a-z][a-z0-9-]*(?![a-z0-9-])${ATTRS}>`, "gi");

/** Pure (verifier loop 1, D5): remove quoted history, innermost <blockquote> first, so a nested quote cannot leave
 *  the outer quote's links behind. An unclosed <blockquote> hides everything after it (it is all quote). */
function stripQuoted(html: string): string {
  // One linear depth scan (verifier loop 2, R8: no level limit). HTML comments go too (R5: never visible).
  const noComments = html.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  let out = "";
  let depth = 0;
  let at = 0;
  for (const m of noComments.matchAll(/<(\/?)blockquote\b[^>]*>/gi)) {
    const i = m.index ?? 0;
    if (depth === 0) out += noComments.slice(at, i) + " ";
    depth = m[1] ? Math.max(0, depth - 1) : depth + 1;
    at = i + m[0].length;
  }
  if (depth === 0) out += noComments.slice(at);
  return out;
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
      const own = stripQuoted(content.slice(0, MAX_BODY_SCAN));
      // Verifier loop 1 (D6): attributes may hold ">" inside quotes, href may be unquoted, and an <a> may be unclosed.
      // Each href anchor's text runs to its </a>; an UNCLOSED anchor (or `<a .../>`) has no text, and only its opening
      // tag is removed from the visible text, so the words after it are still read (verifier loop 2, R4).
      let visibleHtml = "";
      let at = 0;
      for (const mm of own.matchAll(ANCHOR_OPEN)) {
        const raw = hrefOf(mm[1]);
        const start = mm.index ?? 0;
        const openEnd = start + mm[0].length;
        if (raw === null) continue; // an <a> with no href: its text is read by the visible-text pass below
        const rest = own.slice(openEnd);
        // HTML5 ignores "/>" on <a> (verifier loop 3, F4): an anchor is closed only by its own </a>.
        const close = rest.search(/<\/a\s*>|<a\b/i);
        const closed = close >= 0 && /^<\/a/i.test(rest.slice(close));
        const textEnd = closed ? openEnd + close : openEnd;
        visibleHtml += own.slice(at, start) + " ";
        at = closed ? textEnd + (/^<\/a\s*>/i.exec(rest.slice(close))?.[0].length ?? 0) : openEnd;
        const url = cleanUrl(raw);
        if (!url) continue;
        const text = closed ? cleanName(own.slice(openEnd, textEnd)) : null;
        add({ url, kind: looksLikeFile(url) ? "file" : "link", name: text && text !== url ? text : null });
      }
      visibleHtml += own.slice(at);
      // Bare URLs in the visible text: href anchors (and their text) removed above, all other tags removed here, so
      // attribute values never match.
      const visible = decodeEntities(visibleHtml.replace(TAG, " "));
      for (const mm of visible.matchAll(BARE_URL)) {
        const url = cleanUrl(mm[0], true, true);
        if (url) add({ url, kind: looksLikeFile(url) ? "file" : "link", name: null });
      }
    } else {
      for (const mm of content.slice(0, MAX_BODY_SCAN).matchAll(BARE_URL)) {
        const url = cleanUrl(mm[0], true);
        if (url) add({ url, kind: looksLikeFile(url) ? "file" : "link", name: null });
      }
    }
  }
  return [...out.values()];
}
