// WHAT:       Offline tests (synthetic data only) for the Actions view's Tier 1 rules: the classifier ADMISSION guard
//             (a quote must be verbatim or nothing is shown), the section mapping, the since-Monday window, the
//             UNINVOLVED-CHAT spelling table S-1..S-15 (through the ONE rule, chatInvolvement, and the Actions units),
//             the heartbeat classify pass (no second call for a judged version, cap, failures store nothing, hidden
//             chats never reach the model, meeting items owner's-or-unassigned), THE SELECTION (resolved exclusion,
//             counts reconcile, What-shows hides are counted), and the Wrong? correction write / undo / new version.
// WHY:        AC docs/qc-evidence/AC-actions-view-modules.md sections C, D, E, E-U, H, I-8.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   docs/qc-evidence/BUILD-actions-view.md.
// Run: bun scripts/actions-view.test.ts
import {
  ACTION_SCHEMA,
  CLASSIFIER_INPUT_VERSION,
  STEP2_INSTRUCTIONS,
  STEP3_INSTRUCTIONS,
  TEAMS_INSTRUCTIONS,
  actionSectionFor,
  admitActionVerdict,
  canonQuote,
  COMMON,
  DROP_REASON_TEXT,
  isMomentaryQuote,
  MEETING_ASK_RULE,
  MOMENTARY_PHRASES,
  MOMENTARY_RULE,
  STEP2_ATTENDING_RULE,
  emailQuoteHaystack,
  quoteIsVerbatim,
  teamsQuoteHaystack,
  type ActionVerdict,
} from "../src/features/huddle/lib/correspondence/action-classify";
import { assembleLedgerPlan, chatInvolvement, type LedgerReportRow } from "../src/features/huddle/lib/correspondence/report-from-ledger";
import { parseFeedsConfig } from "../src/features/huddle/lib/external-feeds/onedrive-feed";
import type { EmailContent, TeamsContent, TranscriptContent } from "../src/features/huddle/lib/correspondence/source-item";
import { teamsSourceItemId } from "../src/features/huddle/lib/correspondence/source-item";
import {
  ACTIONS_RANGE_LABEL,
  ACTIONS_SETTINGS_DEFAULT,
  actionsWindowStartMs,
  bellTargetsFor,
  capNotice,
  chatIdOfTeamsItem,
  classifyEnabled,
  DAILY_CAP_DEFAULT,
  DAILY_CAP_SETTING_PATH,
  HIDEABLE_CATEGORIES,
  HIDEABLE_CATEGORY_LABEL,
  localMidnightMs,
  correctionFor,
  correctionHides,
  correctionsOf,
  makeCorrection,
  withItemCorrection,
  withItemUndo,
  resolveActionsSettings,
  selectActionItems,
  sinceMondayMs,
  filterRows,
  plainPreview,
  PREVIEW_MAX,
  tabAfterRangeChange,
  tabCounts,
  type ActionCandidate,
  type ActionsSettings,
} from "../src/features/huddle/lib/actions/actions";
import { buildCandidates, classifyCallsLeft, currentlyJudgedKeys, runClassify, threadUnits, type ClassifyDeps } from "../src/features/huddle/lib/actions/pipeline";
import { meetingItemIsOwnersOrUnassigned, splitActionItems } from "../src/features/huddle/lib/proposals/meeting-triage";
import { titleKey } from "../src/features/huddle/lib/proposals/proposals";

let fail = 0;
let pass = 0;
const t = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`}`);
};

const MAILBOX = "owner@work.example";
const OWNER_ID = "owner-guid-0001";
const NOW = "2026-11-12T15:00:00Z"; // a Thursday
const SINCE = Date.parse("2026-11-09T05:00:00Z"); // Monday 00:00 ET

// ── A. ADMISSION GUARD (AC-E-2..E-5) ─────────────────────────────────────────────────────────────────
const HAY = "Hi, could you confirm the venue hold by Thursday? Thanks.";
const good = { open_item: true, kind: "reply", todo: "Confirm the venue hold", due: "Thursday", quote: "could you confirm the venue hold by Thursday?", confidence: "high", reason: "Asked directly.", category: "person_request" };
const adm = (raw: unknown, hay = HAY, settled = false) => admitActionVerdict(raw, hay, { key: "k|1", settled, nowIso: NOW });
t("A-1 GUARD: open + verbatim quote -> open", adm(good).status, "open");
t("A-2 GUARD: quote not in the message -> not_checked (quote_not_found), never open", [adm({ ...good, quote: "please confirm the venue by Friday" }).status, adm({ ...good, quote: "please confirm the venue by Friday" }).notCheckedReason], ["not_checked", "quote_not_found"]);
t("A-3 GUARD: null quote on an open item -> not_checked", adm({ ...good, quote: null }).status, "not_checked");
t("A-4 GUARD: quote under 8 characters -> not_checked", adm({ ...good, quote: "confirm" }).status, "not_checked");
t("A-5 typographic quotes / whitespace fold", quoteIsVerbatim("could  you confirm the  venue hold", "Hi, could you confirm the venue hold"), true);
t("A-6 open_item false -> none; settled -> answeredByReply", [adm({ ...good, open_item: false }).status, adm({ ...good, open_item: false }, HAY, true).answeredByReply], ["none", true]);
t("A-7 bad shapes -> not_checked (bad_shape)", [null, [], "x", { ...good, open_item: "yes" }, { ...good, kind: "maybe" }, { ...good, category: "spam" }].map((r) => adm(r).notCheckedReason), ["bad_shape", "bad_shape", "bad_shape", "bad_shape", "bad_shape", "bad_shape"]);
t("A-8 open_item true with kind none -> not_checked", adm({ ...good, kind: "none" }).status, "not_checked");
// Loop-2 D1 (VERIFY-actions-view-2 Q15 / Q21): a quote stitched across two pieces must NOT pass.
const STITCH_CHAT = { messages: [{ speaker: "OTHER", text: "ok see you there" }, { speaker: "OWNER", text: "x" }, { speaker: "OTHER", text: "please send the deck" }] } as never;
t("A-9 GUARD: teams quote stitched across two OTHER messages -> not_checked", [quoteIsVerbatim("see you there please send the deck", teamsQuoteHaystack(STITCH_CHAT)), adm({ ...good, quote: "see you there please send the deck" }, teamsQuoteHaystack(STITCH_CHAT) as never).status], [false, "not_checked"]);
const FW_FACTS = { latestOther: { id: "feed:m2", text: "Pat here, see below" } } as never;
const FW_MAP = new Map([["feed:m2", "From: someone\n\nplease send the signed form by Friday"]]);
t("A-10 GUARD: email quote stitched across the body and its forwarded part -> not_checked", [quoteIsVerbatim("see below from: someone", emailQuoteHaystack(FW_FACTS, FW_MAP)), adm({ ...good, quote: "see below From: someone" }, emailQuoteHaystack(FW_FACTS, FW_MAP) as never).status], [false, "not_checked"]);
t("A-11 quote inside ONE piece still admits (teams 2nd message; email body; email forwarded part)", [adm({ ...good, quote: "please send the deck" }, teamsQuoteHaystack(STITCH_CHAT) as never).status, adm({ ...good, quote: "Pat here, see below" }, emailQuoteHaystack(FW_FACTS, FW_MAP) as never).status, adm({ ...good, quote: "send the signed form by Friday" }, emailQuoteHaystack(FW_FACTS, FW_MAP) as never).status], ["open", "open", "open"]);

// ── F1. QUOTE MADE OF VERBATIM FRAGMENTS, IN ORDER (AC-actions-safety-and-invites.md F1) ────────────────
{
  const MSG = "Hi Sam. Here's the outline of topics I want from you each week. The room is booked. Please send your first notes by Monday.";
  const st = (quote: unknown, hay: string | readonly string[] = MSG) => {
    const v = admitActionVerdict({ ...good, quote }, hay as never, { key: "k|1", settled: false, nowIso: NOW });
    return v.notCheckedReason ? `${v.status}/${v.notCheckedReason}` : v.status;
  };
  t("F1-1 GUARD: two verbatim sentences with one left out between them -> open (whole-quote alone would refuse)", [MSG.toLowerCase().includes("here's the outline of topics i want from you each week. please send your first notes by monday."), st("Here's the outline of topics I want from you each week. Please send your first notes by Monday.")], [false, "open"]);
  t("F1-2 GUARD: the same two sentences out of order -> not_checked / quote_not_found", st("Please send your first notes by Monday. Here's the outline of topics I want from you each week."), "not_checked/quote_not_found");
  const CHAT = teamsQuoteHaystack({ messages: [{ speaker: "OTHER", text: "Here's the outline of topics I want from you each week." }, { speaker: "OWNER", text: "ok" }, { speaker: "OTHER", text: "Please send your first notes by Monday." }] } as never);
  const FWH = emailQuoteHaystack({ latestOther: { id: "feed:f1", text: "Here's the outline of topics I want from you each week." } } as never, new Map([["feed:f1", "Please send your first notes by Monday. Thanks."]]));
  t("F1-3 GUARD: fragments from two Teams OTHER messages, or from the email body + its forward -> quote_not_found", [st("Here's the outline of topics I want from you each week. Please send your first notes by Monday.", CHAT), st("Here's the outline of topics I want from you each week. Please send your first notes by Monday.", FWH)], ["not_checked/quote_not_found", "not_checked/quote_not_found"]);
  t("F1-4 one paraphrased fragment -> quote_not_found", st("Here's the outline of topics I want from you each week. Please send your notes by Monday."), "not_checked/quote_not_found");
  const TWICE = "Please confirm the venue. The caterer called. Please confirm the venue.";
  t("F1-5 GUARD: a repeat needs a repeat occurrence ('Thanks. ... Thanks.' vs one Thanks -> refused); two real occurrences -> open", [quoteIsVerbatim("Thanks. ... Thanks.", "Hi. Thanks. See below.") ? "verbatim" : "not_checked/quote_not_found", st("Please confirm the venue. ... Please confirm the venue.", TWICE), st("Please confirm the venue. ... Please confirm the venue.", "Please confirm the venue. The caterer called.")], ["not_checked/quote_not_found", "open", "not_checked/quote_not_found"]);
  t("F1-7 null / empty / under 8 folded chars -> quote_not_found as today", [st(null), st(""), st("by Mon.")], ["not_checked/quote_not_found", "not_checked/quote_not_found", "not_checked/quote_not_found"]);
  const SEVEN = "Alpha one here. Bravo two here. Charlie three. Delta four here. Echo five here. Foxtrot six. Golf seven here.";
  t("F1-8 seven one-sentence fragments, all present in order -> quote_not_found (rule 6); six -> open", [st("Alpha one here. Bravo two here. ... Delta four here. Echo five here. Foxtrot six. Golf seven here. Charlie three.", SEVEN), st("Alpha one here. Bravo two here. Charlie three. ... Echo five here. Foxtrot six. Golf seven here.", SEVEN), st("Alpha one here. Bravo two here. Charlie three. ... Echo five here. Foxtrot six. ... Golf seven here. Alpha one here.", SEVEN)], ["not_checked/quote_not_found", "open", "not_checked/quote_not_found"]);
  t("F1-9 a zero-width space inside the message text is folded away -> open", st("review the deck by Friday", "Could you re​view the deck by Friday?"), "open");
  t("F1-12 performance: 1,000 checks of a 6-fragment quote on a 16k-char text, each well under 5 ms", (() => {
    const big = `${"Lorem ipsum dolor sit amet. ".repeat(580)}Here's the outline. The room is booked. Bring the slides. Send the notes. Book the venue. Call the caterer.`;
    const q = "Here's the outline. ... Bring the slides. ... Book the venue. Call the caterer. Send the notes. The room is booked.";
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) quoteIsVerbatim(i % 2 ? q : "Here's the outline. ... Bring the slides. Send the notes. ... Call the caterer.", [big]);
    return [big.length > 16_000, (performance.now() - t0) / 1000 < 5];
  })(), [true, true]);
  // The F1 spelling table (S1-*), haystack H with a curly apostrophe and a U+2026 ellipsis.
  const H = "Hi Sam. Here’s the outline of topics I want from you each week. The room is booked… Please send your first notes by Monday. Thanks.";
  const H2 = "Hi Sam. Here’s the outline of topics I want from you each week. Café notes are due too. Cafés notes are due Friday.";
  const SPELL: [string, unknown, string | readonly string[], string][] = [
    ["S1-1", "Please send your first notes by Monday.", H, "open"],
    ["S1-2", "Here's the outline of topics I want from you each week. Please send your first notes by Monday.", H, "open"],
    ["S1-3", "Here's the outline of topics I want from you each week ... Please send your first notes by Monday", H, "open"],
    ["S1-4a", "The room is booked… Please send your first notes by Monday.", H, "open"],
    ["S1-4b", "The room is booked... Please send your first notes by Monday.", H, "open"],
    ["S1-5", "Here’s the outline   of topics\nI want from you each week.", H, "open"],
    ["S1-6", "PLEASE SEND YOUR FIRST NOTES BY MONDAY.", H, "open"],
    ["S1-7", "Please send your first notes by Monday. Here's the outline of topics I want from you each week.", H, "not_checked/quote_not_found"],
    ["S1-8", "Please send your notes by Monday.", H, "not_checked/quote_not_found"],
    ["S1-9", "Here's the outline. Please send the final contract by Monday.", H, "not_checked/quote_not_found"],
    ["S1-10", "Hi Sam. Thanks.", H, "not_checked/quote_not_found"],
    // S1-11: the quote rule refuses it (F1-5 pins quoteIsVerbatim = false); since F3 the momentary backstop drops a
    // "Thanks. Thanks." verdict to none before the quote check. 2026-11-18 red-team RT-7: the backstop FAILS OPEN and
    // drops only when the momentary line is the WHOLE latest message; H holds a real ask, so it is not dropped and the
    // quote rule holds it (not_checked, the held group), never open.
    ["S1-11", "Thanks. Thanks.", H, "not_checked/quote_not_found"],
    ["S1-12", "ere's the outline of topics I want from you each week. lease send your first notes", H, "not_checked/quote_not_found"],
    ["S1-13", "end your first notes by Monday", H, "open"],
    // S1-14 / S1-14b / S1-x1: 2026-11-18 red-team RT-1, AC S1-14 tightened (owner-approved safe default): an ellipsis
    // may only stand for skipped WHOLE sentences. These elide words inside a sentence, so they are held, not admitted.
    ["S1-14", "Here's the outline [...] by Monday.", H, "not_checked/quote_not_found"],
    ["S1-14b", "Here's the outline […] by Monday.", H, "not_checked/quote_not_found"],
    ["S1-14c", "Here's the outline of topics I want from you each week. [...] Please send your first notes by Monday.", H, "open"],
    ["S1-15", "Here's the outline. Please. Send. Your. First. Notes. By Monday.", H, "not_checked/quote_not_found"],
    ["S1-16", "Here's the outline of topics I want from you each week. Please send your first notes by Monday.", CHAT, "not_checked/quote_not_found"],
    ["S1-17", "Here's the outline of topics I want from you each week. Please send your first notes by Monday.", FWH, "not_checked/quote_not_found"],
    ["S1-18", "Please send your first notes by Monday. ... Thanks.", FWH, "open"],
    ["S1-19", "Please send your first notes by Monday.", teamsQuoteHaystack({ messages: [{ speaker: "OWNER", text: H }, { speaker: "OTHER", text: "ok" }] } as never), "not_checked/quote_not_found"],
    // S1-20 (AC wording): "Café notes are due Friday" vs "Cafés notes are due Friday". As written in the AC the
    // whole quote is NOT a span either (the "s" sits between é and the space), so both paths refuse it; the
    // Unicode-boundary behaviour itself is pinned by S1-20b, where only the boundary separates admit from refuse.
    ["S1-20", "Café notes are due Friday", "Cafés notes are due Friday", "not_checked/quote_not_found"],
    ["S1-20b", "Here's the outline of topics I want from you each week. ... Notes are due Friday. ... Bring the café", H2.replace("Cafés notes are due Friday.", "Notes are due Friday. Bring the cafés list."), "not_checked/quote_not_found"],
    ["S1-21a", "review the​ deck by Friday", "Could you review the deck by Friday?", "open"],
    ["S1-21b", "review the deck by Friday", "Could you review the​ deck by Fri­day?", "open"],
    ["S1-22a", "“Please send your first notes by Monday.”", H, "open"],
    ["S1-22b", '"Please send your first notes by Monday."', H, "open"],
    ["S1-23a", "…", H, "not_checked/quote_not_found"],
    ["S1-23b", "... ... ... ...", H, "not_checked/quote_not_found"],
    ["S1-x1", "Please send your first notes...", H, "not_checked/quote_not_found"],
    ["S1-x2", "Please send your first notes by Monday. ...", H, "open"],
    ["S1-x3", "Hi Sam. ... The room is booked… ...", H, "open"],
  ];
  t("F1 spelling table S1-1..S1-23 (each row: id -> verdict)", SPELL.map(([id, q, hay]) => `${id}:${st(q, hay)}`), SPELL.map(([id, , , want]) => `${id}:${want}`));
  t("F1-10 de-dup still keys on canonQuote of the WHOLE stored quote: two different fragment quotes fold to different keys", [canonQuote("Here's the outline. ... Please send your first notes by Monday.") === canonQuote("Here's the outline. ... The room is booked."), canonQuote("Re​view THE  deck") === "review the deck"], [false, true]);
  t("F1-11 the legacy judgeConversation check is the SAME function (needs-you imports quoteIsVerbatim; no second verbatim rule)", (await import("node:fs")).readFileSync("src/features/huddle/lib/correspondence/needs-you.ts", "utf8").includes("quoteIsVerbatim(ask.quote"), true);
  t("F1-12b quote text is never compiled into a RegExp in the guard", /new RegExp\(/.test((await import("node:fs")).readFileSync("src/features/huddle/lib/correspondence/action-classify.ts", "utf8")), false);
}

// ── B. SECTIONS (AC-E-6) ─────────────────────────────────────────────────────────────────────────────
t(
  "B-1 sections: email reply/both -> needs_reply; action on To -> todo; action CC/list -> fyi; teams action -> todo",
  [actionSectionFor("email", "reply", "cc_only"), actionSectionFor("email", "both", "direct"), actionSectionFor("email", "action", "group"), actionSectionFor("email", "action", "unknown"), actionSectionFor("email", "action", "cc_only"), actionSectionFor("email", "action", "none"), actionSectionFor("teams", "action"), actionSectionFor("teams", "reply"), actionSectionFor("email", "none", "direct")],
  ["needs_reply", "needs_reply", "todo", "todo", "fyi", "fyi", "todo", "needs_reply", null],
);

// ── C. WINDOW (AC-E-9) ───────────────────────────────────────────────────────────────────────────────
const TZ = "America/New_York";
t("C-1 Thursday -> that week's Monday 00:00 ET", new Date(sinceMondayMs(Date.parse(NOW), TZ)).toISOString(), "2026-11-09T05:00:00.000Z");
t("C-2 on Monday 08:00 ET -> that same day's 00:00", new Date(sinceMondayMs(Date.parse("2026-11-16T13:00:00Z"), TZ)).toISOString(), "2026-11-16T05:00:00.000Z");
t("C-3 Sunday 23:30 ET -> the Monday before", new Date(sinceMondayMs(Date.parse("2026-11-16T04:30:00Z"), TZ)).toISOString(), "2026-11-09T05:00:00.000Z");
t("C-4 across the DST change (Mon 2026-11-02 was EST; Sun 11-01 EDT->EST)", new Date(sinceMondayMs(Date.parse("2026-11-04T12:00:00Z"), TZ)).toISOString(), "2026-11-02T05:00:00.000Z");
t("C-5 a summer week (EDT, -4h)", new Date(sinceMondayMs(Date.parse("2026-07-16T12:00:00Z"), TZ)).toISOString(), "2026-07-13T04:00:00.000Z");

// ── D. UNINVOLVED-CHAT SPELLING TABLE (AC-EU-1) -- the ONE rule ──────────────────────────────────────
const AT = "@";
const msg = (o: Partial<TeamsContent> = {}): TeamsContent => ({ kind: "teams", chatId: "c", chatName: "Synthetic chat", messageId: "1", at: "2026-11-10T15:00:00Z", sender: { id: "other-guid", name: "Pat Example", isApp: false }, fromOwner: false, text: "Can someone look at the synthetic draft?", webUrl: null, mentionedUserIds: [], ownerUserId: OWNER_ID, ...o });
const hide = (id: string, ms: TeamsContent[], cfgIds: string[] = []) => chatInvolvement(id, ms, cfgIds).hide;
const G = `19:abc${AT}thread.v2`;
t("S-1 1:1 shows", hide(`19:a_b${AT}unq.gbl.spaces`, [msg()]), false);
t("S-2 group, owner known, never wrote, mention arrays present and empty -> HIDE", hide(G, [msg(), msg({ messageId: "2" })]), true);
t("S-3 meeting chat -> HIDE", hide(`19:meeting_xyz${AT}thread.v2`, [msg()]), true);
t("S-4 channel (thread.tacv2) -> HIDE like a group", hide(`19:abc${AT}thread.tacv2`, [msg()]), true);
t("S-5 upper-case id -> same as S-2", hide(`19:ABC${AT}THREAD.V2`, [msg()]), true);
t("S-6 owner wrote (fromOwner true) -> show", hide(G, [msg(), msg({ fromOwner: true })]), false);
t("S-7 sender id is the owner's in other case -> show", hide(G, [msg({ sender: { id: OWNER_ID.toUpperCase(), name: "x", isApp: false } })]), false);
t("S-8 owner @mentioned -> show", hide(G, [msg({ mentionedUserIds: [OWNER_ID] })]), false);
t("S-9 only a team/tag mention (no user id) -> HIDE (not the owner)", hide(G, [msg({ mentionedUserIds: [] })]), true);
t("S-10 one message has no mention data -> show (fail open)", hide(G, [msg(), msg({ mentionedUserIds: undefined })]), false);
t("S-11 no owner id anywhere -> show (fail open)", hide(G, [msg({ ownerUserId: undefined })]), false);
t("S-12 fromOwner null -> show (fail open)", hide(G, [msg({ fromOwner: null })]), false);
t("S-13 unknown id suffix -> show", hide(`19:abc${AT}foo`, [msg()]), false);
t("S-14 owner wrote only BEFORE the window -> show (any stored message counts)", hide(G, [msg({ at: "2026-11-01T10:00:00Z", fromOwner: true }), msg()]), false);

// Ledger fixtures for the pipeline.
const cfg = parseFeedsConfig(JSON.stringify({ enabled: true, synthetic: false, driveUser: MAILBOX, mailbox: MAILBOX, ownerLogins: ["owner@huddle.example"], teams: { ownerSenderIds: [OWNER_ID] }, correspondence: { ownerNames: ["Owen Example"] } }))!;
const trow = (chatId: string, id: string, at: string, o: Partial<TeamsContent> = {}): LedgerReportRow => ({ source: "teams", sourceItemId: teamsSourceItemId(chatId, id), threadId: chatId, at, content: { ...msg({ chatId, messageId: id, at }), ...o } });
const erow = (id: string, conv: string, at: string, o: Partial<EmailContent> = {}): LedgerReportRow => ({
  source: "email",
  sourceItemId: `${MAILBOX}:${id}`,
  threadId: conv,
  at,
  content: { kind: "email", subject: "Synthetic subject", from: { name: "Pat Example", address: "pat@partner.example" }, to: [MAILBOX], cc: [], receivedAt: at, conversationId: conv, internetMessageId: null, bodyText: HAY, isForward: false, ...o },
});
const UNINV = `19:grp${AT}thread.v2`;
const ONE = `19:x_y${AT}unq.gbl.spaces`;
const rows: LedgerReportRow[] = [
  erow("m1", "conv-1", "2026-11-10T14:00:00Z"),
  erow("m2", "conv-2", "2026-11-11T14:00:00Z", { to: ["list@work.example"], cc: [], from: { name: "Ops List", address: "ops-list@work.example" } }),
  erow("old", "conv-old", "2026-11-02T14:00:00Z"),
  trow(UNINV, "1", "2026-11-10T16:00:00Z"),
  trow(ONE, "1", "2026-11-10T17:00:00Z", { text: "Are you OK with me sending the draft to legal today?" }),
  { source: "transcript", sourceItemId: "mtg-1", threadId: null, at: "2026-11-10T18:00:00Z", content: { kind: "transcript", title: "Synthetic sync", meetingAt: "2026-11-10T18:00:00Z", summary: { action_items: "**Owen Example**\nShare the updated wireframes (01:00)\n**Pat Example**\nBook the room (02:00)\nUnassigned line with no heading change" } } as unknown as LedgerReportRow["content"] } as LedgerReportRow,
];
const data = { rows, proposals: [], bell: [] };
const asm = assembleLedgerPlan(data, cfg, SINCE);
const S = (o: Partial<ActionsSettings> = {}) => ({ ...ACTIONS_SETTINGS_DEFAULT, ...o });
{
  const on = threadUnits(asm, S());
  const off = threadUnits(asm, S({ hideUninvolvedChats: false }));
  t("S-15 switch OFF: the uninvolved chat becomes a unit (classified like any other); ON: it does not", [on.units.some((u) => u.teams?.chatId === UNINV), off.units.some((u) => u.teams?.chatId === UNINV && u.uninvolved)], [false, true]);
  t("D-1 window: an email conversation before Monday is not a unit", on.units.some((u) => u.email?.key.includes("conv-old")), false);
}

// ── Owner decision 2026-11-17, through the Actions classifier path (threadUnits reuses chatInvolvement): a group chat
//    whose only mention is a team / tag / channel mention never becomes a unit (so it can never reach the model);
//    @Everyone and an old row without kind flags still do. Spelling table: docs/qc-evidence/BUILD-actions-cap-tag-rule.md.
{
  const TAGC = `19:tagonly${AT}thread.v2`;
  const EVC = `19:everyone${AT}thread.v2`;
  const OLDC = `19:oldrow${AT}thread.v2`;
  const groupOnly = { unresolvedMention: true, groupMentionOnly: true, chatWideMention: false };
  const mkRows: LedgerReportRow[] = [
    trow(TAGC, "1", "2026-11-10T16:00:00Z", groupOnly),
    trow(EVC, "1", "2026-11-10T16:00:00Z", { unresolvedMention: true, groupMentionOnly: false, chatWideMention: true }),
    trow(OLDC, "1", "2026-11-10T16:00:00Z", { unresolvedMention: true }),
    trow(ONE, "1", "2026-11-10T17:00:00Z", groupOnly),
  ];
  const mkAsm = assembleLedgerPlan({ rows: mkRows, proposals: [], bell: [] }, cfg, SINCE);
  const on = threadUnits(mkAsm, S());
  const off = threadUnits(mkAsm, S({ hideUninvolvedChats: false }));
  const has = (u: typeof on, c: string) => u.units.some((x) => x.teams?.chatId === c);
  t("MK-A1 Actions: a tag/team/channel-only group chat is NOT a unit and is counted hidden", [has(on, TAGC), on.uninvolvedHidden], [false, 1]);
  t("MK-A2 Actions: @Everyone and an old row (no kind flags) ARE units; a 1:1 with a tag mention is a unit", [has(on, EVC), has(on, OLDC), has(on, ONE)], [true, true, true]);
  t("MK-A3 Actions: with the switch OFF the tag-only chat is a unit flagged uninvolved", off.units.some((x) => x.teams?.chatId === TAGC && x.uninvolved), true);
}

// ── E. CLASSIFY PASS (AC-E-7, E-8, E-5, EU-2, H-3, meetings) ──────────────────────────────────────────
const stub = (answer: (system: string, input: string) => unknown) => {
  const calls: string[] = [];
  const stored = new Map<string, ActionVerdict>();
  const meeting: string[][] = [];
  const deps: ClassifyDeps = {
    recordCall: async () => {},
    model: async (system, input) => {
      calls.push(input);
      const a = answer(system, input);
      if (a instanceof Error) throw a;
      return a;
    },
    propose: async (u) => ({ id: `prop-${u.refItemId.length.toString(16)}${calls.length}`, onBoard: false }),
    storeVerdict: async (at, v) => void stored.set(`${at.source}\u0000${at.sourceItemId}`, v),
    addMeetingRows: async (_m, items) => (meeting.push(items), items.length),
    nowIso: () => NOW,
  };
  return { deps, calls, stored, meeting };
};
const teamsAnswer = { ...good, quote: "Are you OK with me sending the draft to legal today?" };
// Step 3 (CC / list) answers "action"; step 2 and Teams answer "reply".
const answerFor = (system: string, input: string) => (input.includes("CHAT (oldest first)") ? teamsAnswer : system.includes("NOT on the To line") ? { ...good, kind: "action" } : good);
{
  const s1 = stub(answerFor);
  const r1 = await runClassify(asm, S(), new Set(), 10, s1.deps);
  t("E-1 one call per in-window thread; the uninvolved chat never reaches the model (EU-2)", [r1.calls, r1.uninvolvedSkipped, s1.calls.some((c) => c.includes("Can someone look"))], [3, 1, false]);
  t("E-2 three verdicts stored on the latest message rows", s1.stored.size, 3);
  const judged = new Set([...s1.stored.values()].map((v) => v.key));
  const s2 = stub(answerFor);
  const r2 = await runClassify(asm, S(), judged, 10, s2.deps);
  t("E-3 GUARD: a judged version is never sent again (AC-E-7)", [r2.calls, r2.alreadyJudged], [0, 3]);
  const s3 = stub(answerFor);
  const r3 = await runClassify(asm, S(), new Set(), 1, s3.deps);
  t("E-4 GUARD: daily cap -> at most N calls, the rest counted over_cap (AC-E-8)", [r3.calls, r3.overCap], [1, 2]);
  const s4 = stub(() => new Error("boom"));
  const r4 = await runClassify(asm, S(), new Set(), 10, s4.deps);
  t("E-5 GUARD: a model failure stores nothing (retried next pass)", [r4.failures, s4.stored.size], [3, 0]);
  const s5 = stub(answerFor);
  await runClassify(asm, S({ hideUninvolvedChats: false }), new Set(), 10, s5.deps);
  t("E-6 switch OFF: the uninvolved chat IS classified", s5.calls.length, 4);
  // The third line sits under the second heading (Pat), so it is Pat's, not unassigned.
  t("E-7 meetings: only the owner's (and unassigned) items become triage rows", s1.meeting, [["Share the updated wireframes"]]);
  const s6 = stub(answerFor);
  const r6 = await runClassify(asm, S({ sources: { email: false, teams: true, meeting: false } }), new Set(), 10, s6.deps);
  t("E-8 a source switched off is not classified", [r6.calls, s6.meeting.length], [1, 0]);
  const s7 = stub(answerFor);
  await runClassify(asm, S(), new Set(), 10, { ...s7.deps, nowMs: () => 100, deadlineMs: 50 });
  t("E-9 no model call starts after the pass deadline", s7.calls.length, 0);
}

// ── D2 (loop 2): EVERY model call attempt counts toward the daily cap at the moment it is made ────────
// The server's own formula: attempts recorded since local midnight -> classifyCallsLeft(used, cap) per pass.
{
  const day = (iso: string) => new Date(localMidnightMs(Date.parse(iso), "America/New_York")).toISOString();
  const passAt = (i: number) => `2026-11-16T${String(15 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}:00.000Z`;
  /** 10 passes, 10 minutes apart, one day; the failure mode is injected; attempts live in an in-memory "ledger". */
  const tenPasses = async (failure: "model" | "timeout" | "propose" | "store", cap = 5, recordFails = false) => {
    const attempts: string[] = [];
    let modelCalls = 0;
    for (let i = 0; i < 10; i++) {
      const now = passAt(i);
      const used = attempts.filter((a) => a >= day(now)).length;
      const s = stub(answerFor);
      await runClassify(asm, S(), new Set(), classifyCallsLeft(used, cap), {
        ...s.deps,
        nowIso: () => now,
        recordCall: async () => {
          if (recordFails) throw new Error("db down");
          attempts.push(now);
        },
        model: async (system, input) => {
          modelCalls++;
          if (failure === "model") throw new Error("429");
          if (failure === "timeout") throw new Error("classify_timeout");
          return answerFor(system, input);
        },
        propose: async (u) => {
          if (failure === "propose") throw new Error("propose failed");
          return { id: `prop-${u.refItemId.length}`, onBoard: false };
        },
        storeVerdict: async () => {
          if (failure === "store") throw new Error("write failed");
        },
      });
    }
    return { modelCalls, attempts: attempts.length };
  };
  const failing = await tenPasses("model");
  t("D2-1 GUARD: cap 5, model failing, 10 passes -> at most 5 model calls (verifier probe A gave 50)", [failing.modelCalls <= 5, failing.modelCalls, failing.attempts], [true, 5, 5]);
  t("D2-2 GUARD: timeouts / failed proposal writes / failed verdict writes each count too", [(await tenPasses("timeout")).modelCalls, (await tenPasses("propose")).modelCalls, (await tenPasses("store")).modelCalls], [5, 5, 5]);
  t("D2-3 GUARD: when the attempt cannot be recorded, NO model call is made", (await tenPasses("model", 5, true)).modelCalls, 0);
  t("D2-4 classifyCallsLeft: per-pass 6, cap reached, over cap, junk count fails closed", [classifyCallsLeft(0, 150), classifyCallsLeft(147, 150), classifyCallsLeft(150, 150), classifyCallsLeft(400, 150), classifyCallsLeft(Number.NaN, 150)], [6, 3, 0, 0, 0]);
  // The next local day starts fresh (owner zone): attempts at 23:50 ET do not count after 00:00 ET.
  t("D2-5 the count is per local day", [day("2026-11-17T04:50:00.000Z") === day("2026-11-16T15:00:00.000Z"), day("2026-11-17T05:10:00.000Z") > "2026-11-17T04:50:00.000Z"], [true, true]);
  // D3 (accepted, measured): two instances that start a pass at the same instant both read the same count.
  const shared: string[] = [];
  let concurrent = 0;
  const one = () => {
    const s = stub(answerFor);
    const used = 3; // read by both before either records
    return runClassify(asm, S(), new Set(), classifyCallsLeft(used, 5), { ...s.deps, recordCall: async () => void shared.push("x"), model: async (sy, inp) => (concurrent++, answerFor(sy, inp)) });
  };
  await Promise.all([one(), one()]);
  t("D3-MEASURE two simultaneous instances, cap 5, 3 used: 4 calls -> 7 for the day (overrun = 2 = (instances-1) x left)", [concurrent, 3 + shared.length], [4, 7]);
}

// Meeting headings.
t("M-1 splitter keeps the heading each item sat under", splitActionItems("**Owen Example**\nShare it (01:00)\n**Pat Example**\nBook it").headings, ["Owen Example", "Pat Example"]);
t("M-2 owner's or unassigned", [meetingItemIsOwnersOrUnassigned(null, ["Owen Example"]), meetingItemIsOwnersOrUnassigned("Owen", ["Owen Example"]), meetingItemIsOwnersOrUnassigned("owen example", ["Owen Example"]), meetingItemIsOwnersOrUnassigned("Pat Example", ["Owen Example"]), meetingItemIsOwnersOrUnassigned("Everyone", ["Owen Example"])], [true, true, true, false, true]);

// ── F. SELECTION (Tier 1: resolved exclusion, counts, hides) ─────────────────────────────────────────
const disp = { title: "t", who: "w", sourceLabel: "Email", reasonLine: null, quote: null, due: null, reply: null, replyAsk: null, teamsLink: null, meetingTitle: null, assignee: null };
const cand = (o: Partial<ActionCandidate>): ActionCandidate => ({ proposalId: `prop-${Math.random().toString(16).slice(2, 10)}`, proposalState: "proposed", source: "email", status: "open", answeredByReply: false, onBoard: false, section: "needs_reply", category: "person_request", kind: "reply", itemKey: "k|1", correction: null, listSender: null, uninvolved: false, at: "2026-11-10T10:00:00Z", display: disp, ...o });
{
  const cs: ActionCandidate[] = [
    cand({}),
    cand({ source: "teams", section: "todo", kind: "action" }),
    cand({ source: "meeting", section: "meetings", proposalState: "untriaged", category: null }),
    cand({ section: "fyi", kind: "action", listSender: "ops-list@work.example" }),
    cand({ proposalState: "approved" }), // resolved
    cand({ proposalState: "dismissed" }), // resolved
    cand({ proposalState: "completed" }), // resolved
    cand({ proposalState: "delegated" }), // resolved
    cand({ onBoard: true }), // already on the board
    cand({ status: "not_checked" }),
    cand({ proposalId: null }), // admitted but nothing backs it
    cand({ status: "none", answeredByReply: true }),
    cand({ status: "none" }),
    cand({ category: "meeting_invite" }),
    cand({ category: "timekeeping" }),
    cand({ category: "verification_code" }),
  ];
  const sel = selectActionItems(cs, S());
  t("F-1 GUARD: decided proposals / on-board items are not listed (AC-E-13)", sel.rows.every((r) => r.state === "proposed" || r.state === "untriaged"), true);
  // AC-actions-no-orphans AC-12 (2026-11-18): the admitted-but-unbacked item is now HELD, not "not checked".
  t("F-2 rows / answered / not checked / held / hidden", [sel.rows.length, sel.answered.length, sel.notChecked, sel.held.length, sel.hidden.total], [4, 1, 1, 1, 3]);
  t("F-3 RECONCILE: email + teams + meetings = all = sum of sections (AC-D-2)", [sel.counts.email + sel.counts.teams + sel.counts.meeting === sel.counts.all, Object.values(sel.sectionCounts).reduce((a, b) => a + b, 0) === sel.counts.all], [true, true]);
  t("F-4 section order", sel.rows.map((r) => r.section), ["needs_reply", "todo", "fyi", "meetings"]);
  const shown = selectActionItems(cs, S({ hideCategories: [] }));
  t("F-5 a category switched off shows its items at once (no reclassify, AC-D-6)", [shown.rows.length, shown.hidden.total], [7, 0]);
  const noTeams = selectActionItems(cs, S({ sources: { email: true, teams: false, meeting: true } }));
  t("F-6 source off -> hidden and counted", [noTeams.counts.teams, noTeams.hidden.sources], [0, 1]);
  const stopped = selectActionItems(cs, S({ hiddenSenders: ["ops-list@work.example"] }));
  t("F-7 stopped list -> hidden and counted, never silently dropped", [stopped.rows.some((r) => r.listSender), stopped.hidden.senders], [false, 1]);
}

// ── G. CORRECTIONS (Wrong?) AC-C-17..C-19, E-14 ──────────────────────────────────────────────────────
{
  const made = makeCorrection({ reason: "not_mine", text: "  Pat owns it now  ", itemKey: "k|1" }, null, NOW);
  t("G-1 a correction is validated and its text trimmed", made.ok && [made.correction.reason, made.correction.text, made.correction.itemKey], ["not_mine", "Pat owns it now", "k|1"]);
  t("G-2 unknown reason refused", makeCorrection({ reason: "rude", itemKey: "k|1" }, null, NOW).ok, false);
  t("G-3 text bounded to 500", made.ok && makeCorrection({ reason: "not_mine", text: "x".repeat(900), itemKey: "k|1" }, null, NOW).ok && (makeCorrection({ reason: "not_mine", text: "x".repeat(900), itemKey: "k|1" }, null, NOW) as { correction: { text: string } }).correction.text.length, 500);
  const c = made.ok ? made.correction : null;
  t("G-4 GUARD: hides the SAME version only", [correctionHides(c, "k|1"), correctionHides(c, "k|2"), correctionHides(null, "k|1")], [true, false, false]);
  t("G-5 GUARD: Undo (withdrawn) shows it again", correctionHides(c ? { ...c, withdrawnAt: NOW } : null, "k|1"), false);
  const again = makeCorrection({ reason: "wrong_section", itemKey: "k|2" }, c ? { ...c, withdrawnAt: NOW } : null, NOW);
  t("G-6 history kept on a second correction", again.ok && again.correction.history?.length, 1);
  const sel = selectActionItems([cand({ correction: c }), cand({ correction: c, itemKey: "k|2" })], S());
  t("G-7 selection: corrected version -> Corrected list (not counted); a newer version is listed", [sel.corrected.length, sel.rows.length, sel.counts.all], [1, 1, 1]);
}

// ── H. Bell targets (X-6, AC-I-8) + settings + candidates ────────────────────────────────────────────
t("H-1 bell targets from refs: email -> feed id; teams -> decoded chat id; meetings none", bellTargetsFor([{ source: "email", sourceItemId: `${MAILBOX}:m1` }, { source: "teams", sourceItemId: teamsSourceItemId(ONE, "1") }, { source: "transcript", sourceItemId: "mtg-1" }]), { emailGraphIds: [`feed:${MAILBOX}:m1`], chatIds: [ONE] });
t("H-2 chat id decoded from a ledger id", chatIdOfTeamsItem(teamsSourceItemId(UNINV, "17")), UNINV);
t("H-3 settings defaults: four noise categories (app_invite added 2026-11-17), uninvolved ON, all sources, cap 500 (owner 2026-11-17, was 150)", [resolveActionsSettings(null).hideCategories, resolveActionsSettings(null).hideUninvolvedChats, resolveActionsSettings(null).dailyCap], [["meeting_invite", "timekeeping", "verification_code", "app_invite"], true, 500]);

// ── Owner 2026-11-17: the daily-cap notice. Same count and same condition as the heartbeat's cap (classifyCallsLeft).
t("CAP-1 default cap is 500; an explicitly stored 150 is the owner's value and is kept", [DAILY_CAP_DEFAULT, resolveActionsSettings({}).dailyCap, resolveActionsSettings({ dailyCap: 150 }).dailyCap], [500, 500, 150]);
t(
  "CAP-2 at the cap: the exact notice, naming where to change it",
  capNotice(500, 500, true),
  "Daily AI check limit reached (500 of 500 used today). Remaining items wait until tomorrow. To change the limit, open What shows → Sorting → Daily limit on this page.",
);
t(
  "CAP-3 below the cap / sorting off / count unreadable -> no notice; over the cap (limit lowered) -> notice with the real count",
  [capNotice(499, 500, true), capNotice(500, 500, false), capNotice(null, 500, true), capNotice(Number.NaN, 500, true), capNotice(undefined, 500, true), capNotice(520, 500, true)?.includes("(520 of 500 used today)")],
  [null, null, null, null, null, true],
);
{
  const pairs: [number, number][] = [];
  for (const cap of [0, 1, 5, 150, 500, 2000]) for (const used of [0, cap - 1, cap, cap + 1, cap + 50]) if (used >= 0) pairs.push([used, cap]);
  t("CAP-4 GUARD: notice shown EXACTLY when the heartbeat has no calls left (classifyCallsLeft = 0)", pairs.filter(([u, c]) => (capNotice(u, c, true) !== null) !== (classifyCallsLeft(u, c) === 0)), []);
}
{
  const { readFileSync } = await import("node:fs");
  const view = readFileSync(new URL("../src/features/huddle/components/ActionsView.tsx", import.meta.url), "utf8");
  const [panel, heading, field] = DAILY_CAP_SETTING_PATH.split(" → ");
  t(
    "CAP-5 GUARD: the place the notice names exists in the Actions view (What shows button, Sorting heading, Daily limit field) and the notice is rendered",
    [view.includes(`\`${panel}\${ok.hidden.total`), view.includes(`>${heading}</p>`), view.includes(`${field}\n`), view.includes("ok?.capNotice") && view.includes('data-testid="actions-cap-notice"')],
    [true, true, true, true],
  );
}
// 2026-11-17: a list saved before knownHideCategories existed also gets app_invite (a category added after he saved
// takes its default, hidden) -- see section AI below.
t("H-4 settings: junk falls back field by field; cap clamped", [resolveActionsSettings({ hideCategories: ["spam", "timekeeping"], dailyCap: 99999, timeZone: "Mars/Base" }).hideCategories, resolveActionsSettings({ dailyCap: 99999 }).dailyCap, resolveActionsSettings({ timeZone: "Mars/Base" }).timeZone], [["timekeeping", "app_invite"], 2000, "America/New_York"]);
// ── RANGE (owner 2026-11-17: "an option for all time vs this week") ─────────────────────────────────
t("RANGE-1 default range is this week; junk falls back to week; 'all' is kept", [ACTIONS_SETTINGS_DEFAULT.range, resolveActionsSettings(null).range, resolveActionsSettings({ range: "forever" }).range, resolveActionsSettings({ range: "all" }).range], ["week", "week", "week", "all"]);
t("RANGE-2 week window = since Monday 00:00 (unchanged behaviour)", actionsWindowStartMs(Date.parse(NOW), S()), SINCE);
{
  const earliest = Math.min(...rows.map((r) => Date.parse(r.at)));
  const allStart = actionsWindowStartMs(Date.parse(NOW), S({ range: "all" }));
  t("RANGE-3 all-time window starts at or before the earliest stored item", allStart <= earliest, true);
  const convs = (start: number) => assembleLedgerPlan(data, cfg, start).plan.email.scan.map((f) => f.conversationId).sort();
  t("RANGE-4 the pre-Monday email is out of the week window and in the all-time window", [convs(actionsWindowStartMs(Date.parse(NOW), S())).includes("conv-old"), convs(allStart).includes("conv-old")], [false, true]);
}
{
  // RANGE-5 GUARD: the page read and the heartbeat classify pass take their window from the SAME function and the SAME
  // settings object, so what is listed and what is judged can never differ (and "All time" reaches the classifier).
  const { readFileSync } = await import("node:fs");
  const srv = readFileSync(new URL("../src/features/huddle/lib/actions/actions.server.ts", import.meta.url), "utf8");
  const body = (start: string) => {
    const i = srv.indexOf(start);
    const j = srv.indexOf("\nexport ", i + start.length);
    return i < 0 ? "" : srv.slice(i, j < 0 ? undefined : j);
  };
  const classify = body("export function runActionsClassify(");
  const pageRead = body("export async function getActionsPage(");
  t(
    "RANGE-5 GUARD: page read and classify pass both window with actionsWindowStartMs(now, s), neither with a bare sinceMondayMs",
    // F4 (2026-11-18): both calls also pass the resolved "Names that are you" (s.ownNames) as the 4th argument.
    [classify.includes("assembleLedgerPlan(data, cfg, actionsWindowStartMs(now, s), s.ownNames)"), pageRead.includes("const sinceMs = actionsWindowStartMs(now, s);") && pageRead.includes("assembleLedgerPlan(data, cfg, sinceMs, s.ownNames)"), /sinceMondayMs\(/.test(srv)],
    [true, true, false],
  );
  const view = readFileSync(new URL("../src/features/huddle/components/ActionsView.tsx", import.meta.url), "utf8");
  t("RANGE-6 the view has the This week / All time toggle and the header follows the range", [view.includes('data-testid="actions-range"'), view.includes("ACTIONS_RANGES.map"), view.includes("sinceLabel(ok.sinceIso, tz, true, ok.settings.range)"), ACTIONS_RANGE_LABEL.week, ACTIONS_RANGE_LABEL.all], [true, true, true, "This week", "All time"]);
}
t("H-5 classify ON by default for the configured owner only; explicit wins", [classifyEnabled(S(), true), classifyEnabled(S(), false), classifyEnabled(S({ classify: false }), true)], [true, false, false]);
{
  const s1 = stub(answerFor);
  await runClassify(asm, S(), new Set(), 10, s1.deps);
  const props = new Map([...s1.stored.values()].filter((v) => v.proposalId).map((v) => [v.proposalId!, { id: v.proposalId!, state: "proposed", title: v.todo ?? "", assignee: null, correction: null }]));
  const meetingProposals = [{ id: "prop-aa", state: "untriaged", title: "Share the updated wireframes", assignee: null, correction: null, meetingId: "mtg-1", normTitle: titleKey("Share the updated wireframes") }, { id: "prop-bb", state: "untriaged", title: "Book the room", assignee: null, correction: null, meetingId: "mtg-1", normTitle: titleKey("Book the room") }];
  const b = buildCandidates({ assembled: asm, rows, settings: S(), verdicts: s1.stored, proposals: props, meetingProposals, replies: [], isDraftable: () => false });
  const sel = selectActionItems(b.candidates, S());
  t("H-6 end to end: 2 email + 1 Teams 1:1 + 1 meeting (owner's) listed; the 2 items under another attendee's heading not", [sel.counts.email, sel.counts.teams, sel.counts.meeting, b.meetingOthersHidden], [2, 1, 1, 2]);
  t("H-7 the CC/list email lands in FYI and carries its list sender", sel.rows.filter((r) => r.section === "fyi").map((r) => r.listSender), ["ops-list@work.example"]);
}

// ── D4 (loop 2, Tier 1): corrections are kept PER ITEM VERSION; two threads sharing ONE proposal never affect
//    each other (VERIFY-actions-view-2 D4: Wrong? on B used to overwrite A's single correction and bring A back) ──
{
  const A = "teams:chatA|msgA1";
  const B = "teams:chatB|msgB1";
  const hides = (stored: unknown, k: string) => correctionHides(correctionFor(stored, k), k);
  const w1 = withItemCorrection(null, { reason: "not_mine", itemKey: A }, "2026-11-16T10:00:00Z");
  const w2 = w1.ok ? withItemCorrection(w1.stored, { reason: "not_mine", itemKey: B }, "2026-11-16T10:05:00Z") : null;
  const s2 = w2 && w2.ok ? w2.stored : null;
  t("D4-1 GUARD: verifier repro -- Wrong? on A, then Wrong? on B: A stays hidden AND B is hidden", [hides(s2, A), hides(s2, B)], [true, true]);
  const u = withItemUndo(s2, B, "2026-11-16T10:06:00Z");
  t("D4-2 GUARD: Undo on B shows B again and leaves A's correction byte-identical", [hides(u.stored, A), hides(u.stored, B), JSON.stringify(correctionFor(u.stored, A)) === JSON.stringify(correctionFor(s2, A))], [true, false, true]);
  t("D4-3 Undo on an item with no correction (or already withdrawn) changes nothing", [withItemUndo(w1.ok ? w1.stored : null, B, NOW).changed, withItemUndo(u.stored, B, NOW).changed], [false, false]);
  const legacy = w1.ok ? w1.correction : null; // the pre-D4 single-object column value
  t("D4-4 the pre-D4 single shape is read as its one item (still hides A, not B)", [hides(legacy, A), hides(legacy, B)], [true, false]);
  const fromLegacy = withItemCorrection(legacy, { reason: "wrong_section", itemKey: B }, NOW);
  t("D4-5 a correction on B over a pre-D4 value keeps A", fromLegacy.ok && [hides(fromLegacy.stored, A), hides(fromLegacy.stored, B)], [true, true]);
  t("D4-6 a newer version of A (new key) is judged again", hides(s2, "teams:chatA|msgA2"), false);
  t("D4-7 malformed column values and entries filed under the wrong key are ignored (never hide)", [correctionsOf("junk").size, correctionsOf({ v: 2, items: { X: { ...(legacy ?? {}), itemKey: "Y" } } }).size, correctionsOf({ v: 2, items: null }).size], [0, 0, 0]);
  t("D4-8 history is per item: B's second correction keeps B's history only", (() => {
    const again = s2 ? withItemCorrection(s2, { reason: "wrong_section", itemKey: B }, NOW) : null;
    return again && again.ok ? [again.correction.history?.length ?? 0, correctionFor(again.stored, A)?.history?.length ?? 0] : null;
  })(), [1, 0]);
  // End to end through buildCandidates + the selection: two threads whose verdicts point at ONE shared proposal.
  const s = stub(answerFor);
  await runClassify(asm, S(), new Set(), 10, s.deps);
  const open = [...s.stored.entries()].filter(([, v]) => v.status === "open" && v.proposalId).slice(0, 2);
  const shared = new Map(s.stored);
  for (const [k, v] of open) shared.set(k, { ...v, proposalId: "prop-shared" });
  const [ka, kb] = open.map(([, v]) => v.key);
  const listed = (stored: unknown) => {
    const props = new Map([...shared.values()].filter((v) => v.proposalId).map((v) => [v.proposalId!, { id: v.proposalId!, state: "proposed", title: v.todo ?? "", assignee: null, correction: v.proposalId === "prop-shared" ? stored : null }]));
    const sel = selectActionItems(buildCandidates({ assembled: asm, rows, settings: S(), verdicts: shared, proposals: props, meetingProposals: [], replies: [], isDraftable: () => false }).candidates, S());
    return { rows: sel.rows.map((r) => r.itemKey).filter((k) => k === ka || k === kb).sort(), corrected: sel.corrected.map((r) => r.itemKey).sort() };
  };
  const e1 = withItemCorrection(null, { reason: "not_mine", itemKey: ka }, "2026-11-16T10:00:00Z");
  const e2 = e1.ok ? withItemCorrection(e1.stored, { reason: "not_mine", itemKey: kb }, "2026-11-16T10:05:00Z") : null;
  const st2 = e2 && e2.ok ? e2.stored : null;
  t("D4-E1 two threads share one proposal (setup)", [open.length, !!ka && !!kb && ka !== kb, listed(null).rows.length], [2, true, 2]);
  t("D4-E2 GUARD: Wrong? on thread A then thread B -> BOTH in Corrected, neither listed", listed(st2), { rows: [], corrected: [ka, kb].sort() });
  t("D4-E3 GUARD: Undo on B -> B listed again, A stays in Corrected", listed(withItemUndo(st2, kb, NOW).stored), { rows: [kb], corrected: [ka] });
}

// ── UNCHECKED (owner 2026-11-17: "All time" showed only "120 not checked yet"; tabs/counts did not change) ──────
{
  const at = (d: number) => `2026-11-${String(d).padStart(2, "0")}T10:00:00Z`;
  const nc = (o: Partial<ActionCandidate>) => cand({ status: "not_checked", proposalId: null, proposalState: null, section: null, category: null, kind: null, ...o });
  const cs: ActionCandidate[] = [
    cand({ itemKey: "judged|1" }),
    nc({ itemKey: "u-email-old", at: at(2) }),
    nc({ itemKey: "u-teams-new", source: "teams", at: at(11) }),
    cand({ itemKey: "u-nobacking", proposalId: null, at: at(5) }), // admitted, nothing backs it
    nc({ itemKey: "u-uninv", source: "teams", uninvolved: true, at: at(6) }),
    nc({ itemKey: "u-list", listSender: "ops-list@work.example", at: at(7) }),
  ];
  const listedKeys = (sel: ReturnType<typeof selectActionItems>) => sel.unchecked.map((r) => r.itemKey);
  const allOn = selectActionItems(cs, S({ hideUninvolvedChats: false }));
  // AC-actions-no-orphans AC-12: u-nobacking (open, nothing backs it) moved from unchecked to held.
  t("U-1 GUARD: not-checked items are LISTED, not only counted (notChecked === unchecked.length), newest first", [allOn.notChecked, allOn.unchecked.length, listedKeys(allOn), allOn.held.map((r) => r.itemKey)], [4, 4, ["u-teams-new", "u-list", "u-uninv", "u-email-old"], ["u-nobacking"]]);
  t("U-2 per-source unchecked counts reconcile with the list", [allOn.uncheckedCounts, allOn.uncheckedCounts.email + allOn.uncheckedCounts.teams + allOn.uncheckedCounts.meeting === allOn.uncheckedCounts.all], [{ all: 4, email: 2, teams: 2, meeting: 0 }, true]);
  const uninvHidden = selectActionItems(cs, S({ hideUninvolvedChats: true }));
  t("U-3 GUARD: hide uninvolved chats hides a not-checked uninvolved chat too (counted in hidden, not listed)", [listedKeys(uninvHidden).includes("u-uninv"), uninvHidden.hidden.uninvolved, uninvHidden.notChecked], [false, 1, 3]);
  const teamsOff = selectActionItems(cs, S({ hideUninvolvedChats: false, sources: { email: true, teams: false, meeting: true } }));
  t("U-4 GUARD: a source switched off hides its not-checked items (counted in hidden.sources)", [teamsOff.unchecked.some((r) => r.source === "teams"), teamsOff.hidden.sources, teamsOff.uncheckedCounts.teams], [false, 2, 0]);
  const senderOff = selectActionItems(cs, S({ hideUninvolvedChats: false, hiddenSenders: ["ops-list@work.example"] }));
  t("U-5 GUARD: a stopped list sender hides its not-checked email (counted in hidden.senders)", [listedKeys(senderOff).includes("u-list"), senderOff.hidden.senders], [false, 1]);
  t("U-6 judged rows are unaffected by the unchecked list (still counted only from rows)", [allOn.rows.map((r) => r.itemKey), allOn.counts.all], [["judged|1"], 1]);
  const tc = tabCounts(allOn.rows, allOn.unchecked, allOn.held);
  t("U-7 GUARD: the type tabs count the not-checked items too (a tab never reads 0 over a listed item)", tc, { all: 6, email: 4, teams: 2, meeting: 0 });
  t("U-8 a tab filter lists only that type's not-checked items", filterRows(allOn.unchecked, "teams").map((r) => r.itemKey), ["u-teams-new", "u-uninv"]);
  t("U-9 GUARD: changing the range resets the tab to All; the same range keeps it", [tabAfterRangeChange("teams", "week", "all"), tabAfterRangeChange("email", "all", "week"), tabAfterRangeChange("teams", "all", "all"), tabAfterRangeChange("all", "week", "all")], ["all", "all", "teams", "all"]);
  t("U-10 the preview is plain text: tags dropped, whitespace collapsed, bounded", [plainPreview("<p>Hi  <b>there</b></p>\n\nthanks"), plainPreview("   "), plainPreview(null), (plainPreview("x".repeat(400)) ?? "").length], ["Hi there thanks", null, null, PREVIEW_MAX]);
  // End to end: nothing judged yet (the All time backlog). Every in-scope thread is LISTED, with a preview.
  const b = buildCandidates({ assembled: asm, rows, settings: S(), verdicts: new Map(), proposals: new Map(), meetingProposals: [], replies: [], isDraftable: () => false });
  const sel = selectActionItems(b.candidates, S());
  const units = threadUnits(asm, S()).units.length;
  t("U-11 PARITY: with no verdicts, every in-scope thread is listed as not checked, each with a preview", [sel.notChecked === units, sel.unchecked.length === units, units > 0, sel.unchecked.every((r) => typeof r.preview === "string" && r.preview.length > 0), sel.rows.length], [true, true, true, true, 0]);
  // runClassify's concurrency option (kept for the daily-report path) still never starts more calls than allowed.
  const sc = stub(answerFor);
  const rc = await runClassify(asm, S({ hideUninvolvedChats: false }), new Set(), 2, { ...sc.deps, concurrency: 5 });
  t("U-12 GUARD: runClassify with concurrency 5 and 2 calls left starts exactly 2 calls", [rc.calls, rc.overCap > 0], [2, true]);
  const { readFileSync } = await import("node:fs");
  const view = readFileSync(new URL("../src/features/huddle/components/ActionsView.tsx", import.meta.url), "utf8");
  t(
    "U-13 the view lists the not-checked items (read-only rows), feeds unchecked into the tab counts, and resets the tab on a range change",
    // F5 (2026-11-18): the tabs also count the held items (3rd argument).
    [view.includes('data-testid="actions-not-checked-row"'), view.includes("tabCounts(openRows, unchecked, held)"), view.includes("setFilter((f) => tabAfterRangeChange(f, ok.settings.range, r))"), (/function UncheckedRowItem\([\s\S]*?\n}\n/.exec(view)?.[0] ?? "act(").match(/act\(|Add as task|Dismiss|Wrong\?|actOnProposalFn|correctActionFn/)?.[0] ?? null],
    [true, true, true, null],
  );
  const pipe = readFileSync(new URL("../src/features/huddle/lib/actions/pipeline.ts", import.meta.url), "utf8");
  t("U-14 the heartbeat backlog sizing is NOT on this branch (another branch owns AI-call volume)", ["heartbeatPassShape", "HEARTBEAT_BACKLOG_PER_PASS", "CATCHUP_", "catchUpStopReason", "catchUpContinue"].filter((n) => pipe.includes(n)), []);
}

// ── AI. APP AND WORKSPACE INVITATIONS (owner-approved option A, 2026-11-17; BUILD-actions-app-invite.md) ──────────
// THE SPELLING TABLE. Synthetic subjects / bodies only. Tests cannot call the model, so each row carries the answer
// the changed instructions ask for (category + open / none + a verbatim quote) and runs it through the REAL
// admission guard (admitActionVerdict) and the REAL selection (selectActionItems) at default settings.
//   expect: "gone"   = never shown (status none: no row, not counted hidden)
//           "hidden" = admitted, hidden by a default What-shows switch, counted in hidden.categories[cat]
//           "listed" = shown as a row
{
  type Spell = { id: string; source: "email" | "teams"; subject: string; body: string; open: boolean; kind: "reply" | "action" | "both" | "none"; category: string; quote: string | null; expect: "gone" | "hidden" | "listed" };
  const P = (id: string, subject: string, body: string, category = "app_invite", source: "email" | "teams" = "email"): Spell => ({ id, source, subject, body, open: false, kind: "none", category, quote: null, expect: "gone" });
  const TEAM_COPY = (n: number) => P(`P3-copy-${n}`, "Pat Example has invited you to join the team Synthetic Squad", `Pat Example has invited you to join the team Synthetic Squad in Example Design. Open the app to accept. (${n})`);
  const TABLE: Spell[] = [
    // ── Positives: the owner's six shapes. Per the new instructions an app_invite has NO open item.
    P("P1-new-org", "Check out your new organization", "Welcome! Check out your new organization, Synthetic Studio, in Example Design."),
    P("P2-access-org", "You can access organization Example Org", "You can now access organization Example Org. Sign in to Example Design to get started."),
    TEAM_COPY(1), TEAM_COPY(2), TEAM_COPY(3), TEAM_COPY(4), TEAM_COPY(5),
    P("P4-devops", "You've been invited to Example DevOps", "You've been invited to Example DevOps by an administrator. Join the project to see its boards."),
    P("P5-sheet", "Pat Example has invited you to edit the following spreadsheet", "Pat Example has invited you to edit the following spreadsheet: Synthetic Budget. Open in Example Docs."),
    P("P5-teams-bot", "Teams", "Example Design bot: you were added to the workspace Synthetic Squad.", "app_invite", "teams"),
    // A workflow mailer's approval request about SOMEONE ELSE's timecard: timekeeping, hidden by the existing switch
    // even when the model calls it an action.
    { id: "P6-timecard", source: "email", subject: "Timecard approval needed", body: "Please click one of the following choices to approve the timecard for Sam Example for the week ending Friday.", open: true, kind: "action", category: "timekeeping", quote: "Please click one of the following choices to approve the timecard for Sam Example", expect: "hidden" },
    // Travel-security poll: governed by the EXISTING "mail from systems has no open item" rule (automated_notice).
    P("P7-poll", "Travel safety check", "Are you safe? Please select from the responses below so the travel desk knows your status.", "automated_notice"),
    // ── Negatives that MUST stay visible.
    { id: "N1-deliverable", source: "email", subject: "Budget deck", body: "Hi, could you send me the synthetic budget deck by Friday? Thanks.", open: true, kind: "both", category: "person_request", quote: "could you send me the synthetic budget deck by Friday?", expect: "listed" },
    { id: "N2-training", source: "email", subject: "Required: annual security training", body: "All staff must complete the annual security awareness training by December 1.", open: true, kind: "action", category: "automated_notice", quote: "All staff must complete the annual security awareness training by December 1.", expect: "listed" },
    { id: "N3-payroll", source: "email", subject: "Register for payroll self-service", body: "Please register for the payroll self-service portal by Friday to receive your pay statements.", open: true, kind: "action", category: "automated_notice", quote: "Please register for the payroll self-service portal by Friday", expect: "listed" },
    { id: "N3b-password-manager", source: "email", subject: "Set up your company password manager", body: "Your employer requires every employee to finish setting up the company password manager account by Monday.", open: true, kind: "action", category: "automated_notice", quote: "finish setting up the company password manager account by Monday", expect: "listed" },
    { id: "N4-manager", source: "email", subject: "Onboarding plan", body: "Please review the synthetic onboarding plan and send me your comments by Wednesday.", open: true, kind: "both", category: "person_request", quote: "Please review the synthetic onboarding plan and send me your comments by Wednesday.", expect: "listed" },
    // ── Over-match negative: a PERSON's own email that mentions an invite in passing stays a person_request.
    { id: "O1-passing", source: "email", subject: "Yesterday", body: "Thanks for joining the call yesterday. I sent the workspace invite to the new hire as well. Can you share your notes from the session?", open: true, kind: "reply", category: "person_request", quote: "Can you share your notes from the session?", expect: "listed" },
    { id: "O2-passing-teams", source: "teams", subject: "Teams", body: "I invited the whole team to the shared folder last week. Could you check the synthetic draft before Thursday?", open: true, kind: "both", category: "person_request", quote: "Could you check the synthetic draft before Thursday?", expect: "listed" },
  ];
  const verdictFor = (r: Spell) => admitActionVerdict({ open_item: r.open, kind: r.kind, todo: r.open ? "Synthetic to-do" : null, due: null, quote: r.quote, confidence: "high", reason: "Synthetic.", category: r.category }, [r.body], { key: `${r.id}|1`, settled: false, nowIso: NOW, inputVersion: CLASSIFIER_INPUT_VERSION[r.source] });
  const candFor = (r: Spell, over: Partial<{ open: boolean; kind: Spell["kind"]; quote: string | null }> = {}): ActionCandidate => {
    const v = verdictFor({ ...r, ...over });
    return cand({ source: r.source, status: v.status, category: v.category, kind: v.kind, section: v.status === "open" ? actionSectionFor(r.source, v.kind, "direct") : null, itemKey: v.key, proposalId: v.status === "open" ? `prop-${r.id}` : null, display: { ...disp, title: r.id } });
  };
  const outcome = (sel: ReturnType<typeof selectActionItems>, id: string, cat: string | null) =>
    sel.rows.some((x) => x.title === id) ? "listed" : sel.unchecked.some((x) => x.title === id) ? "unchecked" : sel.answered.some((x) => x.title === id) ? "answered" : cat && (sel.hidden.categories as Record<string, number>)[cat] ? "hidden" : "gone";
  for (const r of TABLE) {
    const v = verdictFor(r);
    t(`AI-T ${r.id}: model answer ${r.category}/${r.open ? r.kind : "none"} is admitted (never bad_shape) and ends ${r.expect}`, [v.category, v.notCheckedReason ?? null, outcome(selectActionItems([candFor(r)], S()), r.id, r.category)], [r.category, null, r.expect]);
  }
  // Belt and braces: even when the model (wrongly) still calls an app invite an open item, the default switch hides
  // it and counts it. The five near-identical team invites count 5.
  const appRows = TABLE.filter((r) => r.category === "app_invite");
  const driftCands = appRows.map((r) => candFor(r, { open: true, kind: "action", quote: r.body.slice(0, 40) }));
  const drift = selectActionItems(driftCands, S());
  t("AI-1 GUARD: app_invite is a hideable category, labelled for What shows", [HIDEABLE_CATEGORIES.includes("app_invite"), HIDEABLE_CATEGORY_LABEL.app_invite], [true, "App and workspace invitations"]);
  t("AI-2 GUARD: hidden by DEFAULT -- an app invite the model still marked open is never a row, and is counted hidden", [drift.rows.length, drift.counts.all, drift.hidden.categories.app_invite, drift.hidden.total], [0, 0, appRows.length, appRows.length]);
  t("AI-3 the five near-identical team invites are each counted (5), never silently dropped", selectActionItems(driftCands.filter((c) => c.display.title.startsWith("P3-copy")), S()).hidden.categories.app_invite, 5);
  const on = selectActionItems(driftCands, S({ hideCategories: ["meeting_invite", "timekeeping", "verification_code"] }));
  t("AI-4 the switch: turning it off in What shows lists them at once (no re-judge), hidden count 0", [on.rows.length, on.hidden.categories.app_invite ?? 0], [appRows.length, 0]);
  const notChecked = selectActionItems([cand({ status: "not_checked", category: "app_invite", proposalId: null, section: null, itemKey: "nc|1" })], S());
  t("AI-5 a not-checked item already labelled app_invite is hidden by the same switch (counted, not listed)", [notChecked.unchecked.length, notChecked.hidden.categories.app_invite], [0, 1]);
  // Stored settings: a list saved BEFORE app_invite existed takes the new default (hidden); one saved after keeps the
  // owner's choice; a round trip through resolve keeps it.
  const legacy = resolveActionsSettings({ hideCategories: ["meeting_invite", "timekeeping", "verification_code"], dailyCap: 300 });
  const chosen = resolveActionsSettings({ ...legacy, hideCategories: legacy.hideCategories.filter((c) => c !== "app_invite") });
  t("AI-6 GUARD: settings saved before app_invite existed hide it by default (and keep the rest of the saved choice)", [legacy.hideCategories.includes("app_invite"), legacy.dailyCap, legacy.knownHideCategories.length], [true, 300, HIDEABLE_CATEGORIES.length]);
  t("AI-7 GUARD: the owner switching it ON (unhidden) after it existed is kept, also across a second save", [chosen.hideCategories.includes("app_invite"), resolveActionsSettings(chosen).hideCategories.includes("app_invite"), resolveActionsSettings(JSON.parse(JSON.stringify(chosen))).hideCategories], [false, false, ["meeting_invite", "timekeeping", "verification_code"]]);
  t("AI-8 an old saved list that had switched timekeeping OFF stays off; only the NEW category takes its default", resolveActionsSettings({ hideCategories: ["meeting_invite"] }).hideCategories, ["meeting_invite", "app_invite"]);
  // The instruction text: app_invite defined in every block; the step-2 contradiction gone; the courtesy rule kept.
  t("AI-9 GUARD: app_invite is in the strict schema enum (else every app_invite answer is bad_shape)", (ACTION_SCHEMA.properties.category.enum as readonly string[]).includes("app_invite"), true);
  t("AI-10 GUARD: app_invite defined in step 2, step 3 and Teams; employer-required accounts excluded in each", [STEP2_INSTRUCTIONS, STEP3_INSTRUCTIONS, TEAMS_INSTRUCTIONS].map((x) => [x.includes("app_invite (an app or platform notifying him"), x.includes("his EMPLOYER requires is automated_notice, never app_invite")]), [[true, true], [true, true], [true, true]]);
  t("AI-11 GUARD: step 2 no longer makes an invited account an open item; an EMPLOYER-required one still is", [STEP2_INSTRUCTIONS.includes("setting up an account or access he was invited to"), STEP2_INSTRUCTIONS.includes("access his EMPLOYER requires (payroll self-service, the company password manager, required training, a performance review)"), STEP2_INSTRUCTIONS.includes("(category app_invite) has no open item")], [false, true, true]);
  t("AI-15 GUARD: a share notice carrying the person's OWN request is never app_invite (email category, step 2, Teams)", [...[STEP2_INSTRUCTIONS, STEP3_INSTRUCTIONS, TEAMS_INSTRUCTIONS].map((x) => x.includes("sharing person's OWN note asking him to do")), STEP2_INSTRUCTIONS.includes("is shared_with_you or person_request with that open item")], [true, true, true, true]);
  t("AI-12 the PERSON courtesy-reply rule is kept in step 2", [STEP2_INSTRUCTIONS.includes("A REPLY IS AN OPEN ITEM EVEN WITH NO TASK: when a PERSON (not a system) writes to him personally"), STEP2_INSTRUCTIONS.includes("a PERSON writing to him personally is still owed the courteous reply above")], [true, true]);
  t("AI-13 someone else's timecard approval is timekeeping, in the email and the Teams blocks", [STEP2_INSTRUCTIONS.includes("approval requests about someone else's timecard or timesheet"), TEAMS_INSTRUCTIONS.includes("approval requests about someone else's timecard or timesheet")], [true, true]);
  // The version bump forces a re-judge: verdicts stored at the old versions are not "judged", the new ones are.
  const store = new Map<string, ActionVerdict>([
    ["email\u0000old-none", { ...verdictFor(TABLE[0]), key: "e-old|1", inputVersion: undefined }],
    ["email\u0000old-1", { ...verdictFor(TABLE[0]), key: "e-v1|1", inputVersion: 1 }],
    ["teams\u0000old-2", { ...verdictFor(TABLE[0]), key: "t-v2|1", inputVersion: 2 }],
    // X-1 / X-2 (AC-actions-safety-and-invites.md): the previous versions (email 2, teams 3) are no longer current.
    ["email\u0000old-2", { ...verdictFor(TABLE[0]), key: "e-v2|1", inputVersion: 2 }],
    ["teams\u0000old-3", { ...verdictFor(TABLE[0]), key: "t-v3|1", inputVersion: 3 }],
    ["email\u0000cur", { ...verdictFor(TABLE[0]), key: "e-cur|1" }],
    ["teams\u0000cur", { ...verdictFor(TABLE[0]), key: "t-cur|1", inputVersion: CLASSIFIER_INPUT_VERSION.teams }],
  ]);
  t("AI-14 / X-1 GUARD: CLASSIFIER_INPUT_VERSION is exactly { email: 3, teams: 4 }; older versions (email < 3, teams < 4) are not current", [CLASSIFIER_INPUT_VERSION, [...currentlyJudgedKeys(store)].sort()], [{ email: 3, teams: 4 }, ["e-cur|1", "t-cur|1"]]);
}

// ── F2. MEETING INVITES THAT CARRY A REAL ASK (AC-actions-safety-and-invites.md F2) ──────────────────
{
  t("F2-1 GUARD: the meeting_invite carve-out is ONE constant inside the email (COMMON, so steps 2 + 3) and the Teams definitions", [COMMON.includes(MEETING_ASK_RULE), STEP2_INSTRUCTIONS.includes(MEETING_ASK_RULE), STEP3_INSTRUCTIONS.includes(MEETING_ASK_RULE), TEAMS_INSTRUCTIONS.includes(MEETING_ASK_RULE), MEETING_ASK_RULE.includes("SPECIFIC named thing beyond attending") && MEETING_ASK_RULE.includes("never meeting_invite")], [true, true, true, true, true]);
  t("F2-2 GUARD: step 2 no longer makes attending alone an open item; preparing a SPECIFIC thing still is", [STEP2_INSTRUCTIONS.includes("attending or preparing for something"), STEP2_INSTRUCTIONS.includes(STEP2_ATTENDING_RULE), STEP2_ATTENDING_RULE.includes("attending a meeting is not an open item by itself")], [false, true, true]);
  const INVITE = "Weekly sync. Join on the meeting link. Here's the outline of topics I want from you each week. Please bring your first draft to Thursday's call.";
  const raw = (category: string, kind: string, quote = "Please bring your first draft to Thursday's call.") => ({ open_item: true, kind, todo: "Bring the first draft", due: "Thursday", quote, confidence: "high", reason: "Asked.", category });
  const admitI = (r: unknown, settled = false) => admitActionVerdict(r, [INVITE], { key: "inv|1", settled, nowIso: NOW, inputVersion: CLASSIFIER_INPUT_VERSION.email });
  const candOf = (v: ActionVerdict) => cand({ status: v.status, kind: v.kind, category: v.category, answeredByReply: v.answeredByReply, section: v.status === "open" ? actionSectionFor("email", v.kind, "direct") : null, itemKey: v.key, proposalId: v.status === "open" ? "prop-0f2a" : null });
  const ask = admitI(raw("person_request", "both"));
  const sel3 = selectActionItems([candOf(ask)], ACTIONS_SETTINGS_DEFAULT);
  t("F2-3 an invite carrying a specific deliverable, judged person_request -> listed (needs_reply / todo), not counted as a hidden meeting invite", [ask.status, sel3.rows.length, sel3.rows[0]?.section, sel3.hidden.categories.meeting_invite ?? 0], ["open", 1, "needs_reply", 0]);
  const bare = admitActionVerdict({ ...raw("meeting_invite", "action", "Weekly sync. Join on the meeting link."), todo: "Attend the weekly sync" }, ["Weekly sync. Join on the meeting link."], { key: "bare|1", settled: false, nowIso: NOW });
  const sel4 = selectActionItems([candOf(bare)], ACTIONS_SETTINGS_DEFAULT);
  t("F2-4 a bare invite (meeting_invite) with default settings -> not a row, not unchecked, hidden.categories.meeting_invite = 1", [sel4.rows.length, sel4.unchecked.length, sel4.hidden.categories.meeting_invite], [0, 0, 1]);
  const SHOW_INVITES: ActionsSettings = { ...ACTIONS_SETTINGS_DEFAULT, hideCategories: ACTIONS_SETTINGS_DEFAULT.hideCategories.filter((c) => c !== "meeting_invite") };
  const dinner = admitActionVerdict({ open_item: false, kind: "none", todo: null, due: null, quote: null, confidence: "high", reason: "Just an invitation.", category: "meeting_invite" }, ["Dinner Friday at 7, hope you can make it!"], { key: "din|1", settled: false, nowIso: NOW });
  const sel5 = selectActionItems([candOf(dinner)], SHOW_INVITES);
  t("F2-5 invites un-hidden + a bare dinner invite judged meeting_invite / open_item false -> no row, not in Answered", [dinner.status, sel5.rows.length, sel5.answered.length, sel5.unchecked.length], ["none", 0, 0, 0]);
  const DIN = "Dinner Friday at 7, hope you can make it!";
  const dReply = admitActionVerdict(raw("meeting_invite", "reply", DIN), [DIN], { key: "din|2", settled: false, nowIso: NOW });
  const dAction = admitActionVerdict(raw("meeting_invite", "action", DIN), [DIN], { key: "din|3", settled: false, nowIso: NOW });
  const dBoth = admitActionVerdict(raw("meeting_invite", "both", DIN), [DIN], { key: "din|4", settled: false, nowIso: NOW });
  const sel6 = selectActionItems([candOf(dReply)], SHOW_INVITES);
  t("F2-6 GUARD: meeting_invite + kind reply is never listed (code: status none, fixed reason); action / both keep today's path", [dReply.status, dReply.dropReason, dReply.reason, dReply.answeredByReply, sel6.rows.length, sel6.answered.length, dAction.status, dBoth.status], ["none", "meeting_invite_reply", DROP_REASON_TEXT.meeting_invite_reply, false, 0, 0, "open", "open"]);
  t("F2-6b a person_request of kind reply inside an invite is NOT touched by that rule", admitI(raw("person_request", "reply")).status, "open");
  t("F2-10 the hide switch constants are unchanged (no new hideable category, no migration)", [HIDEABLE_CATEGORIES, HIDEABLE_CATEGORY_LABEL.meeting_invite], [["meeting_invite", "timekeeping", "verification_code", "app_invite"], "Meeting invites and calendar replies"]);
}

// ── F3. MOMENTARY CHAT COORDINATION IS NOT AN OPEN ITEM (AC-actions-safety-and-invites.md F3) ────────
{
  t("F3-1 GUARD: MOMENTARY_RULE is one constant in the email (COMMON, steps 2 + 3) and Teams instructions", [COMMON.includes(MOMENTARY_RULE), STEP2_INSTRUCTIONS.includes(MOMENTARY_RULE), STEP3_INSTRUCTIONS.includes(MOMENTARY_RULE), TEAMS_INSTRUCTIONS.includes(MOMENTARY_RULE), MOMENTARY_RULE.includes("names something to DELIVER or DO later")], [true, true, true, true, true]);
  const teamsAdm = (quote: string, texts: string[], o: Record<string, unknown> = {}) => admitActionVerdict({ open_item: true, kind: "reply", todo: "Synthetic to-do", due: null, quote, confidence: "high", reason: "Synthetic.", category: "person_request", ...o }, teamsQuoteHaystack({ messages: texts.map((text, i) => ({ speaker: i % 2 ? "OWNER" : "OTHER", text })) } as never), { key: "tm|1", settled: false, nowIso: NOW, inputVersion: CLASSIFIER_INPUT_VERSION.teams });
  const m2 = teamsAdm("See you this afternoon!", ["See you this afternoon!"]);
  const sel2 = selectActionItems([cand({ source: "teams", status: m2.status, kind: m2.kind, section: null, proposalId: null, itemKey: m2.key })], ACTIONS_SETTINGS_DEFAULT);
  t("F3-2 GUARD: 'See you this afternoon!' quoted as an open reply -> none (momentary), in neither rows nor unchecked", [m2.status, m2.dropReason, m2.reason, sel2.rows.length, sel2.unchecked.length], ["none", "momentary", DROP_REASON_TEXT.momentary, 0, 0]);
  const m3 = teamsAdm("Can you send me the deck tomorrow?", ["Can you send me the deck tomorrow?", "Be right there. I'll send you the deck tomorrow."]);
  const m3b = teamsAdm("Thanks! Can you send me the deck tomorrow?", ["Thanks! Can you send me the deck tomorrow?", "Be right there."]);
  t("F3-3 GUARD: a real deliverable ask (owner answered 'Be right there. I'll send ...'), also one opening with 'Thanks!', stays open", [m3.status, m3.dropReason ?? null, m3b.status, m3b.dropReason ?? null], ["open", null, "open", null]);
  t("F3-4 'No worries, thank you!' -> none / momentary", teamsAdm("No worries, thank you!", ["No worries, thank you!"]).dropReason, "momentary");
  t("F3-5 'on my way, see you soon' (two entries, comma) -> none", teamsAdm("on my way, see you soon", ["on my way, see you soon"]).status, "none");
  const Q6 = "Running late, can you start the review without me and send notes after?";
  t("F3-6 GUARD: a list phrase plus more is NOT dropped (exact match only) -> still open", [isMomentaryQuote(Q6), teamsAdm(Q6, [Q6]).status], [false, "open"]);
  t("F3-7 a dropped verdict carries only the code reason (never model text) and the code drop reason", [m2.reason === DROP_REASON_TEXT.momentary, m2.todo, JSON.stringify(m2).includes("Synthetic.")], [true, "Synthetic to-do", false]);
  const em = admitActionVerdict({ open_item: true, kind: "reply", todo: "Reply", due: null, quote: "Thanks, see you there!", confidence: "low", reason: "x", category: "person_request" }, emailQuoteHaystack({ latestOther: { id: "feed:e3", text: "Thanks, see you there!" } } as never, new Map()), { key: "e3|1", settled: false, nowIso: NOW, latestMessages: [] });
  // 2026-11-18 verifier loops 3/4: the code backstop is TEAMS-ONLY; runClassify passes [] for email, so email is never
  // dropped by code (MOMENTARY_RULE in the instructions still applies there). Fails toward showing an item.
  t("F3-9 (amended) email gets no code backstop: what runClassify passes ([]) never drops an email pleasantry", [em.status, em.dropReason ?? null], ["open", null]);
  // F3 spelling table (S3-*): the backstop verdict per quote spelling. false rows are NOT matched (left to the prompt).
  const SP: [string, string, boolean][] = [
    ["S3-1", "Be right there", true],
    ["S3-2", "be right there!!", true],
    ["S3-3", "BRT", false],
    ["S3-4", "On my way \u{1F642}", true],
    ["S3-5", "See you this afternoon!", true],
    ["S3-6a", "See you soon", true],
    ["S3-6b", "See you there", true],
    ["S3-6c", "See you tomorrow", true],
    ["S3-7", "No worries, thank you!", true],
    ["S3-8a", "Thanks!", true],
    ["S3-8b", "Thank you so much", true],
    ["S3-8c", "Sounds good", true],
    ["S3-8d", "\u{1F44D}", true],
    ["S3-9", "Running 5 minutes late", true],
    ["S3-9b", "Running 123 minutes late", false],
    ["S3-10", "I'll send you the deck tomorrow", false],
    ["S3-11", "Be right there, and I'll bring the signed contract", false],
    ["S3-12", "See you this afternoon. Please have the budget ready.", false],
    ["S3-13", "Thanks, can you review this by Friday?", false],
    ["S3-14", "See you at the review. Bring the Q3 slides.", false],
    ["S3-15", "on my way to drop off the keys you asked for", false],
    ["S3-16", "Thank you for the intro, let's set up a call next week", false],
    ["S3-17a", "be  right  there", true],
    ["S3-17b", "Be right there.", true],
    ["S3-18", "Can you join now?", true],
    ["S3-x1", "I'll be right there with the deck tomorrow", false],
    ["S3-x2", "", false],
    ["S3-x3", "...", false],
  ];
  t("F3 spelling table S3-1..S3-18 (isMomentaryQuote; true = dropped by the backstop)", SP.map(([id, q]) => `${id}:${isMomentaryQuote(q)}`), SP.map(([id, , w]) => `${id}:${w}`));
  t("F3 the phrase list is short, folded, and no entry names a deliverable", [MOMENTARY_PHRASES.length <= 30, MOMENTARY_PHRASES.every((p) => p === canonQuote(p)), MOMENTARY_PHRASES.some((p) => /send|share|review|bring|deck|call back/.test(p))], [true, true, false]);
  t("F3-11 settled path unchanged: open_item false 'Answered by your reply' on a settled chat -> none, answeredByReply", (() => {
    const v = admitActionVerdict({ open_item: false, kind: "none", todo: null, due: null, quote: null, confidence: "high", reason: "Answered by your reply.", category: "person_request" }, ["Are you joining?"], { key: "s|1", settled: true, nowIso: NOW });
    return [v.status, v.answeredByReply, v.dropReason ?? null];
  })(), ["none", true, null]);
}

// ── F4 (AC-actions-safety-and-invites): "Names that are you" -- the owner's other name / account is the OWNER ─────
// Synthetic owner "Sam Okafor" (configured) whose second Teams account shows "Samuel Okafor". "Sam Rivera" is a
// made-up namesake sharing only the first name.
{
  const { ownerTeamsIdsAcross, teamsChatsFromLedger, foldPersonName } = await import("../src/features/huddle/lib/correspondence/report-from-ledger");
  const { ownerFullNames } = await import("../src/features/huddle/lib/correspondence/needs-you");
  const { cleanOwnNames, OWN_NAMES_MAX, OWN_NAME_CHARS, OWN_NAMES_NOTE } = await import("../src/features/huddle/lib/actions/actions");
  const A = "@";
  const C1 = `19:f4a_one${A}unq.gbl.spaces`;
  const C2 = `19:f4b_two${A}unq.gbl.spaces`;
  const C3 = `19:f4c_three${A}unq.gbl.spaces`;
  const ID_A = "f4-main-account";
  const ID_B = "f4-second-account";
  const tm = (o: Partial<TeamsContent>): LedgerReportRow => {
    const c: TeamsContent = { kind: "teams", chatId: C3, chatName: null, messageId: "1", at: "2026-11-16T15:00:00Z", sender: { id: "f4-pat", name: "Pat Example", isApp: false }, fromOwner: null, text: "Synthetic text", webUrl: null, mentionedUserIds: [], ...o };
    return { source: "teams", sourceItemId: teamsSourceItemId(c.chatId, c.messageId), threadId: c.chatId, at: c.at, content: c };
  };
  // The main account's id is known from 2+ chats (loop-2 D-4), so ids WERE found before any name is consulted.
  const known = [
    tm({ chatId: C1, messageId: "a1", at: "2026-11-12T10:00:00Z", sender: { id: ID_A, name: "Sam Okafor", isApp: false }, ownerUserId: ID_A }),
    tm({ chatId: C2, messageId: "a2", at: "2026-11-12T11:00:00Z", sender: { id: ID_A, name: "Sam Okafor", isApp: false }, ownerUserId: ID_A }),
  ];
  const ask = tm({ messageId: "p1", at: "2026-11-16T12:00:00Z", text: "Synthetic: can you send the deck?" });
  const second = tm({ messageId: "b1", at: "2026-11-16T12:30:00Z", sender: { id: ID_B, name: "Samuel Okafor", isApp: false }, text: "Synthetic: on it, sending today." });
  const rows = [...known, ask, second];
  const speakers = (rs: LedgerReportRow[], names: string[]) => teamsChatsFromLedger(rs, [], names).find((c) => c.chatId === C3)!.messages.map((m) => m.speaker);
  t("F4-1 GUARD: main id known (2+ chats) AND ownNames ['Samuel Okafor'] -> the result holds BOTH ids, and id-B's message is OWNER", [ownerTeamsIdsAcross(rows, [], ["Samuel Okafor"]).sort(), speakers(rows, ["Samuel Okafor"])], [[ID_A, ID_B].sort(), ["OTHER", "OWNER"]]);
  t("F4-2 GUARD: a saved EMPTY list is respected (not re-seeded): resolve keeps [], and id-B stays OTHER", [resolveActionsSettings({ ownNames: [] }, ["Samuel Okafor"]).ownNames, ownerTeamsIdsAcross(rows, [], resolveActionsSettings({ ownNames: [] }, ["Samuel Okafor"]).ownNames), speakers(rows, resolveActionsSettings({ ownNames: [] }, ["Samuel Okafor"]).ownNames)], [[], [ID_A], ["OTHER", "OTHER"]]);
  const cfgF4 = (names: string[], login = "sokafor@huddle.example") =>
    ({ mailbox: "sokafor@work.example", ownerLogins: [login], correspondence: { ownerNames: names } }) as Parameters<typeof ownerFullNames>[0];
  t(
    "F4-3 seed: no stored field -> ownNames = configured full names; config 'Sam' only + login sokafor@ -> []",
    [resolveActionsSettings({ dailyCap: 9 }, ownerFullNames(cfgF4(["Sam Okafor", "Samuel Okafor"]))).ownNames, resolveActionsSettings(null, ownerFullNames(cfgF4(["Sam"]))).ownNames, resolveActionsSettings({}, ["Sam Okafor"]).ownNames],
    [["Sam Okafor", "Samuel Okafor"], [], ["Sam Okafor"]],
  );
  const rivera = tm({ messageId: "r1", at: "2026-11-16T12:45:00Z", sender: { id: "f4-rivera", name: "Sam Rivera", isApp: false }, text: "Synthetic: can you review this?" });
  // Mutation-proof note: "Sam Rivera" alone cannot prove the 2-word rule (it never folds equal to "sam"); a sender whose
  // Teams display name is only "Sam" is the case the rule protects.
  const bareSam = tm({ messageId: "r2", at: "2026-11-16T12:50:00Z", sender: { id: "f4-bare", name: "Sam", isApp: false }, text: "Synthetic: can you look at this?" });
  t("F4-4 GUARD: namesakes are OTHER even with ['Sam Okafor','Sam'] listed: 'Sam Rivera' (first name only shared) and a sender shown only as 'Sam' (one-word names never match)", [speakers([...known, ask, rivera, bareSam], ["Sam Okafor", "Sam"]), ownerTeamsIdsAcross([...known, ask, rivera, bareSam], [], ["Sam Okafor", "Sam"])], [["OTHER", "OTHER", "OTHER"], [ID_A]]);
  const commaB = tm({ messageId: "b2", at: "2026-11-16T12:30:00Z", sender: { id: ID_B, name: "Okafor, Samuel", isApp: false } });
  t("F4-5 'Okafor, Samuel' against ['Samuel Okafor'] is the OWNER (Last, First fold)", speakers([...known, ask, commaB], ["Samuel Okafor"]), ["OTHER", "OWNER"]);
  const appB = tm({ messageId: "b3", at: "2026-11-16T12:30:00Z", sender: { id: "f4-app", name: "Samuel Okafor", isApp: true } });
  t("F4-6 an app sender named 'Samuel Okafor' is never added", [ownerTeamsIdsAcross([...known, ask, appB], [], ["Samuel Okafor"]), speakers([...known, ask, appB], ["Samuel Okafor"])], [[ID_A], ["OTHER", "OTHER"]]);
  // F4-7: the only message after the latest true OTHER message is from id-B -> settled (the owner wrote after it).
  const chatSettled = teamsChatsFromLedger(rows, [], ["Samuel Okafor"]).find((c) => c.chatId === C3)!;
  const chatUnsettled = teamsChatsFromLedger(rows, [], []).find((c) => c.chatId === C3)!;
  const vSettled = admitActionVerdict({ open_item: false, kind: "none", todo: null, due: null, quote: null, confidence: "high", reason: "Answered by your reply", category: "person_request" }, teamsQuoteHaystack(chatSettled), { key: "f4|b1", settled: chatSettled.settled, nowIso: NOW });
  t("F4-7 settled: id-B wrote after the latest OTHER -> settled true, latest OTHER is the real other person, answered by reply (no 'Reply to <his name>' item)", [chatSettled.settled, chatSettled.latestOther?.id, chatUnsettled.settled, chatUnsettled.latestOther?.id, vSettled.status, vSettled.answeredByReply], [true, ask.sourceItemId, false, second.sourceItemId, "none", true]);
  const many = Array.from({ length: 12 }, (_, i) => `Synthetic Name${String.fromCharCode(65 + i)} Example`);
  const resolved = resolveActionsSettings({ ownNames: [...many, "x".repeat(120) + " Long", "   ", "", "sam okafor", "Sam  Okafor", 7, null] }).ownNames;
  t("F4-8 bounds: at most 10, each trimmed to 80, no blanks, no duplicates by folded form", [resolved.length, resolved.every((n) => n.length <= OWN_NAME_CHARS && !!n.trim()), OWN_NAMES_MAX, cleanOwnNames(["sam okafor", "Sam  Okafor", "Okafor, Sam", " ", "Pat Example"]), cleanOwnNames(["y".repeat(120)])[0].length], [10, true, 10, ["sam okafor", "Pat Example"], 80]);
  // F4-9 / X-6: ONE resolver. All three passes (heartbeat, page read, report) hand the resolved s.ownNames to the ONE
  // assembly, which uses it for Teams identity AND the model's owner-name context.
  const { readFileSync } = await import("node:fs");
  const srvF4 = readFileSync(new URL("../src/features/huddle/lib/actions/actions.server.ts", import.meta.url), "utf8");
  const cfgSam = parseFeedsConfig(JSON.stringify({ enabled: true, synthetic: false, driveUser: "sokafor@work.example", mailbox: "sokafor@work.example", ownerLogins: ["sokafor@huddle.example"], teams: {}, correspondence: { ownerNames: ["Sam Okafor"] } }))!;
  const asmSeed = assembleLedgerPlan({ rows, proposals: [], bell: [] }, cfgSam, Date.parse("2026-11-09T05:00:00Z"));
  const asmOwn = assembleLedgerPlan({ rows, proposals: [], bell: [] }, cfgSam, Date.parse("2026-11-09T05:00:00Z"), ["Sam Okafor", "Samuel Okafor"]);
  const spk = (a: typeof asmOwn) => a.plan.teams.scan.concat(a.plan.teams.resolved.map((r) => r.c)).find((c) => c.chatId === C3)?.messages.map((m) => m.speaker) ?? null;
  t(
    "F4-9 GUARD (X-6): heartbeat, page read, report (and the F5 held action) all pass s.ownNames into assembleLedgerPlan; with it id-B is OWNER, the seed alone keeps it OTHER; names reach the model context",
    [
      (srvF4.match(/assembleLedgerPlan\(data, cfg, .*, s\.ownNames\);/g) ?? []).length,
      (srvF4.match(/assembleLedgerPlan\(/g) ?? []).length,
      spk(asmSeed),
      spk(asmOwn),
      asmOwn.ctx.ownerNames.includes("Samuel Okafor"),
      asmOwn.ctx.ownerFullNames,
      asmSeed.ctx.ownerFullNames,
    ],
    [4, 4, ["OTHER", "OTHER"], ["OTHER", "OWNER"], true, ["Sam Okafor", "Samuel Okafor"], ["Sam Okafor"]],
  );
  const viewF4 = readFileSync(new URL("../src/features/huddle/components/ActionsView.tsx", import.meta.url), "utf8");
  t("F4-10 / F4-13 the What shows panel has the 'Names that are you' field (resolved list, saved through onChange) and says when it applies", [viewF4.includes("Names that are you"), viewF4.includes('data-testid="actions-own-names"'), viewF4.includes("defaultValue={settings.ownNames.join(\"\\n\")}"), viewF4.includes("onChange({ ...settings, ownNames: next })"), viewF4.includes("{OWN_NAMES_NOTE}"), OWN_NAMES_NOTE], [true, true, true, true, true, "Applies to new messages and the next re-check."]);
  // F4 spelling table S4-1..S4-16 (sender display-name spellings against ownNames ["Samuel Okafor", "Sam Okafor"]).
  const OWN = ["Samuel Okafor", "Sam Okafor"];
  const S4: [string, string, unknown, boolean, "OWNER" | "OTHER"][] = [
    ["S4-1", "exact", "Samuel Okafor", false, "OWNER"],
    ["S4-2", "case + spaces", "samuel  OKAFOR", false, "OWNER"],
    ["S4-3", "Last, First", "Okafor, Samuel", false, "OWNER"],
    ["S4-4", "trim", " Sam Okafor ", false, "OWNER"],
    ["S4-5", "bare first name", "Sam", false, "OTHER"],
    ["S4-6", "bare first name", "Samuel", false, "OTHER"],
    ["S4-7", "first-name namesake", "Sam Rivera", false, "OTHER"],
    ["S4-8", "prefix", "Samuel Okafor-Diaz", false, "OTHER"],
    ["S4-9", "middle initial not folded", "Samuel J. Okafor", false, "OTHER"],
    ["S4-10", "suffix not stripped", "Samuel Okafor (External)", false, "OTHER"],
    ["S4-11", "no comma, no swap", "Okafor Samuel", false, "OTHER"],
    ["S4-12", "accents not stripped", "Sámuel Okafor", false, "OTHER"],
    ["S4-13", "two commas", "Okafor, Samuel, Jr", false, "OTHER"],
    ["S4-14", "app sender", "Samuel Okafor", true, "OTHER"],
    ["S4-15", "exact full-name namesake (accepted risk)", "Samuel Okafor", false, "OWNER"],
    ["S4-16", "empty / missing name", "", false, "OTHER"],
  ];
  const s4got: string[] = [];
  const s4want: string[] = [];
  for (const [id, , name, isApp] of S4) {
    const r = tm({ messageId: `s4-${id}`, at: "2026-11-16T12:30:00Z", sender: { id: `f4-${id.toLowerCase()}`, name: name as string, isApp } });
    s4got.push(`${id}:${speakers([...known, ask, r], OWN)[1]}`);
  }
  for (const [id, , , , want] of S4) s4want.push(`${id}:${want}`);
  const missingName = tm({ messageId: "s4-missing", at: "2026-11-16T12:30:00Z", sender: { id: "f4-missing", isApp: false } as never });
  t("F4 spelling table S4-1..S4-16 (Teams sender names vs ['Samuel Okafor','Sam Okafor'])", [s4got, speakers([...known, ask, missingName], OWN)[1], foldPersonName("Okafor, Samuel, Jr")], [s4want, "OTHER", "okafor, samuel, jr"]);
}

// ── F5 (AC-actions-safety-and-invites): items HELD by the safety check, their own group, Add as task / Dismiss ──────
{
  const { HELD_REASON_TEXT, HELD_GROUP_LABEL, HELD_QUOTE_LABEL, isHeldCandidate } = await import("../src/features/huddle/lib/actions/actions");
  const { actOnHeldItem, heldProposalCandidates, isHeldVerdict, HELD_ACTION_ERROR } = await import("../src/features/huddle/lib/actions/pipeline");
  const held = (o: Partial<ActionCandidate> = {}) => cand({ status: "not_checked", notCheckedReason: "quote_not_found", proposalId: null, proposalState: null, section: "todo", kind: "action", itemKey: "h|1", display: { ...disp, title: "Test-Send the weekly notes", quote: "Test-invented quote", reasonLine: "Model text that must not be the held reason." }, ...o });
  const sel1 = selectActionItems([held()], S());
  t("F5-1 GUARD: a current quote_not_found verdict is HELD: in held (1), not unchecked, not rows; heldCounts.all 1", [sel1.held.length, sel1.unchecked.length, sel1.rows.length, sel1.heldCounts.all, sel1.notChecked], [1, 0, 0, 1, 0]);
  const sel2 = selectActionItems([held({ notCheckedReason: "bad_shape", itemKey: "b|1" }), cand({ status: "not_checked", proposalId: null, section: null, itemKey: "n|1" })], S());
  t("F5-2 GUARD: bad_shape and never-judged stay in unchecked, never held", [sel2.held.length, sel2.unchecked.map((r) => r.itemKey).sort(), isHeldCandidate({ status: "not_checked", notCheckedReason: "bad_shape" }), isHeldCandidate({ status: "open", notCheckedReason: "quote_not_found" })], [0, ["b|1", "n|1"], false, false]);
  const inv = held({ category: "meeting_invite", itemKey: "mi|1" });
  const hid = selectActionItems([inv], S());
  const shown = selectActionItems([inv], S({ hideCategories: [] }));
  const teamsOff = selectActionItems([held({ source: "teams", itemKey: "t|1" })], S({ sources: { email: true, teams: false, meeting: true } }));
  t("F5-9 the What-shows switches apply to held items: meeting_invite hidden by default (counted), shown when switched off; a source switch hides too", [hid.held.length, hid.hidden.categories.meeting_invite, shown.held.length, teamsOff.held.length, teamsOff.hidden.sources], [0, 1, 1, 0, 1]);
  const mix = [
    cand({ itemKey: "o|1" }),
    cand({ itemKey: "o|2" }),
    held({ source: "teams", itemKey: "h|t" }),
    cand({ status: "not_checked", proposalId: null, section: null, itemKey: "n|1" }),
    cand({ status: "not_checked", proposalId: null, section: null, itemKey: "n|2" }),
    cand({ status: "not_checked", proposalId: null, section: null, itemKey: "n|3" }),
  ];
  const selM = selectActionItems(mix, S());
  t("F5-10 GUARD: tabs count open + held + not-checked (All 6, Email 5, Teams 1); notChecked === unchecked.length and excludes held", [tabCounts(selM.rows, selM.unchecked, selM.held), selM.notChecked, selM.unchecked.length, selM.heldCounts], [{ all: 6, email: 5, teams: 1, meeting: 0 }, 3, 3, { all: 1, email: 0, teams: 1, meeting: 0 }]);
  t("F5-11 the Teams tab lists only Teams held items", filterRows(selectActionItems([held({ itemKey: "he|1" }), held({ source: "teams", itemKey: "ht|1" })], S()).held, "teams").map((r) => r.itemKey), ["ht|1"]);
  t("F5-12 the held reason is the FIXED code sentence, never the model's reason", [sel1.held[0].heldReason, sel1.held[0].heldReason === sel1.held[0].reasonLine, HELD_REASON_TEXT.quote_not_found], [HELD_REASON_TEXT.quote_not_found, false, "Held back: the AI's supporting quote didn't match the message word for word, so it wasn't added automatically."]);
  const decided = selectActionItems([held({ proposalId: "prop-aa01", proposalState: "approved", itemKey: "d|1" }), held({ proposalId: "prop-aa02", proposalState: "dismissed", itemKey: "d|2" }), held({ onBoard: true, itemKey: "d|3" }), held({ proposalId: "prop-aa03", proposalState: "proposed", itemKey: "d|4" })], S());
  t("F5-5/F5-8 selection: a held item whose rescue proposal was decided (approved / dismissed) or is on the board is gone; one still 'proposed' stays held with that id", [decided.held.map((r) => [r.itemKey, r.id]), decided.unchecked.length, decided.rows.length], [[["d|4", "prop-aa03"]], 0, 0]);

  // The rescue path through the real plan (a synthetic 1:1 Teams chat) with an in-memory thread store.
  const HC = `19:f5_held${"@"}unq.gbl.spaces`;
  const ASKH = "Hi Sam. Here is the outline of topics I want from you each week. Please send your first notes by Monday.";
  const hRow: LedgerReportRow = { source: "teams", sourceItemId: teamsSourceItemId(HC, "1"), threadId: HC, at: "2026-11-16T12:00:00Z", content: { kind: "teams", chatId: HC, chatName: null, messageId: "1", at: "2026-11-16T12:00:00Z", sender: { id: "f5-pat", name: "Pat Example", isApp: false }, fromOwner: false, text: ASKH, webUrl: null, mentionedUserIds: [], ownerUserId: "f5-owner" } as TeamsContent };
  const hAsm = assembleLedgerPlan({ rows: [hRow], proposals: [], bell: [] }, cfg, SINCE);
  const hU = threadUnits(hAsm, S()).units.find((x) => x.teams?.chatId === HC)!;
  const heldV = admitActionVerdict({ open_item: true, kind: "action", todo: "Test-Send your first notes by Monday", due: "Monday", quote: "Please send your weekly notes by Monday", confidence: "high", reason: "Asked.", category: "person_request" }, teamsQuoteHaystack(hU.teams!), { key: hU.itemKey, settled: false, nowIso: NOW, inputVersion: CLASSIFIER_INPUT_VERSION.teams });
  t("F5 setup: the paraphrased quote is HELD (not_checked / quote_not_found) and isHeldVerdict says so", [heldV.status, heldV.notCheckedReason, isHeldVerdict(heldV, hU)], ["not_checked", "quote_not_found", true]);
  const storeKey = `${hU.storeAt.source}\u0000${hU.storeAt.sourceItemId}`;
  const mkWorld = (opts: { proposeThrows?: boolean; actFails?: boolean } = {}) => {
    const store = new Map<string, ActionVerdict>([[storeKey, { ...heldV }]]);
    const proposals = new Map<string, { id: string; state: string; title: string; assignee: null; correction: null }>();
    const calls = { propose: 0, act: [] as string[] };
    let chain = Promise.resolve();
    const deps = {
      lockThread: <T,>(u: typeof hU, fn: (tx: { current(): Promise<ActionVerdict | null>; store(v: ActionVerdict): Promise<void> }) => Promise<T>): Promise<T> => {
        const k = `${u.storeAt.source}\u0000${u.storeAt.sourceItemId}`;
        const run = chain.then(async () => {
          const snapshot = store.get(k) ?? null;
          let pending: ActionVerdict | null = null;
          const out = await fn({ current: async () => store.get(k) ?? null, store: async (v) => void (pending = v) });
          if (pending) store.set(k, pending); // commit only when fn returned (a throw rolls back)
          void snapshot;
          return out;
        });
        chain = run.then(() => undefined, () => undefined);
        return run;
      },
      propose: async (_u: typeof hU, cands: readonly { task: string; evidence: string }[], text: string) => {
        calls.propose++;
        if (opts.proposeThrows) throw new Error("proposals:store_failed");
        if (!cands.length || !cands.every((c) => text.includes(c.evidence))) return { id: null, onBoard: false };
        const id = "prop-f5000001";
        proposals.set(id, { id, state: "proposed", title: cands[0].task, assignee: null, correction: null });
        return { id, onBoard: false };
      },
      act: async (id: string, action: "approve" | "dismiss") => {
        calls.act.push(`${action}:${id}`);
        if (opts.actFails) return { ok: false, error: "Couldn't add that task to your board." };
        const p = proposals.get(id);
        if (p) p.state = action === "approve" ? "approved" : "dismissed";
        return { ok: true };
      },
    };
    const page = () => selectActionItems(buildCandidates({ assembled: hAsm, rows: [hRow], settings: S(), verdicts: store, proposals, meetingProposals: [], replies: [], isDraftable: () => false }).candidates, S());
    return { store, proposals, calls, deps, page };
  };
  const w = mkWorld();
  const before = w.page();
  const add = await actOnHeldItem(hU, "approve", w.deps);
  const after = w.page();
  t(
    "F5-5 GUARD: Add as task -> ONE proposal via propose, approved via act, its id written back on the stored verdict (still not_checked); next read: in none of held / unchecked / rows",
    [before.held.length, add.ok, w.calls.propose, w.calls.act, w.store.get(storeKey)?.proposalId, w.store.get(storeKey)?.status, w.store.get(storeKey)?.notCheckedReason, after.held.length, after.unchecked.length, after.rows.length],
    [1, true, 1, ["approve:prop-f5000001"], "prop-f5000001", "not_checked", "quote_not_found", 0, 0, 0],
  );
  const wd = mkWorld();
  const dis = await actOnHeldItem(hU, "dismiss", wd.deps);
  t("F5-6 Dismiss -> a proposal is created and dismissed; the item is gone on the next read", [dis.ok, wd.calls.act, wd.proposals.get("prop-f5000001")?.state, wd.page().held.length], [true, ["dismiss:prop-f5000001"], "dismissed", 0]);
  const wc = mkWorld();
  const [c1, c2] = await Promise.all([actOnHeldItem(hU, "approve", wc.deps), actOnHeldItem(hU, "approve", wc.deps)]);
  t("F5-7 a double click (two at once): ONE propose, the second click re-uses the first proposal's id", [c1.ok, c2.ok, wc.calls.propose, c1.ok && c2.ok && c1.proposalId === c2.proposalId, wc.proposals.size], [true, true, 1, true, 1]);
  const wt = mkWorld({ proposeThrows: true });
  const thr = await actOnHeldItem(hU, "approve", wt.deps);
  t("F5-8 propose fails -> plain error, verdict unchanged (no proposalId), item still held", [thr, wt.store.get(storeKey)?.proposalId, wt.page().held.length], [{ ok: false, error: HELD_ACTION_ERROR }, null, 1]);
  // 2026-11-18 red-team untested finding: the written-back rescue proposal was DELETED from the store. The held action
  // must make a fresh proposal (and write its id back), never retry the missing id forever.
  const wg = mkWorld();
  wg.store.set(storeKey, { ...(wg.store.get(storeKey) as ActionVerdict), proposalId: "prop-gone0001" });
  (wg.deps as Record<string, unknown>).proposalExists = async (id: string) => wg.proposals.has(id);
  const gone = await actOnHeldItem(hU, "approve", wg.deps);
  t("F5-DEL GUARD: a held item whose written-back proposal no longer exists -> ONE fresh proposal, acted on, its id written back", [gone.ok, wg.calls.propose, wg.calls.act, wg.store.get(storeKey)?.proposalId], [true, 1, ["approve:prop-f5000001"], "prop-f5000001"]);
  const wex = mkWorld();
  wex.store.set(storeKey, { ...(wex.store.get(storeKey) as ActionVerdict), proposalId: "prop-f5000001" });
  wex.proposals.set("prop-f5000001", { id: "prop-f5000001", state: "proposed", title: "Synthetic", assignee: null, correction: null });
  (wex.deps as Record<string, unknown>).proposalExists = async (id: string) => wex.proposals.has(id);
  const exKept = await actOnHeldItem(hU, "approve", wex.deps);
  t("F5-DEL-b an existing written-back proposal is still re-used (0 propose)", [exKept.ok, wex.calls.propose, wex.calls.act], [true, 0, ["approve:prop-f5000001"]]);
  const wf = mkWorld({ actFails: true });
  const f1 = await actOnHeldItem(hU, "approve", wf.deps);
  const stillHeld = wf.page().held;
  wf.deps.act = async (id: string, action: "approve" | "dismiss") => {
    wf.calls.act.push(`${action}:${id}`);
    const p = wf.proposals.get(id);
    if (p) p.state = "approved";
    return { ok: true };
  };
  const f2 = await actOnHeldItem(hU, "approve", wf.deps);
  t("F5-8 the action fails after the proposal was created -> row stays held WITH that id; the next click re-uses it (no 2nd propose)", [f1.ok, stillHeld.map((r) => r.id), f2.ok, wf.calls.propose, wf.calls.act, wf.page().held.length], [false, ["prop-f5000001"], true, 1, ["approve:prop-f5000001", "approve:prop-f5000001"], 0]);
  const wn = mkWorld();
  // AC-actions-no-orphans (2026-11-18): open with NO id is now held (AC-12); an open verdict WITH a live id is a row.
  wn.store.set(storeKey, { ...heldV, status: "open", notCheckedReason: undefined, proposalId: "prop-live0001" });
  t("F5 a verdict that is not held (open, with a proposal) is refused: no propose, no act", [await actOnHeldItem(hU, "approve", wn.deps), wn.calls.propose, wn.calls.act.length], [{ ok: false, error: "That item isn't in your list." }, 0, 0]);

  // F5-14: re-judged at a new version and now admitted -> open, KEEPS the rescue proposal (runClassify keepId), moves
  // from held to rows, never both.
  const wr = mkWorld({ actFails: true });
  await actOnHeldItem(hU, "approve", wr.deps); // rescue proposal created, still 'proposed'
  wr.store.set(storeKey, { ...wr.store.get(storeKey)!, inputVersion: 1 }); // judged at an OLDER version
  let proposed = 0;
  const rj = await runClassify(hAsm, S(), currentlyJudgedKeys(wr.store), 5, {
    recordCall: async () => {},
    model: async () => ({ open_item: true, kind: "action", todo: "Test-Send your first notes by Monday", due: "Monday", quote: "Please send your first notes by Monday.", confidence: "high", reason: "Asked.", category: "person_request" }),
    propose: async () => (proposed++, { id: "prop-f5ffffff", onBoard: false }),
    storeVerdict: async () => {},
    addMeetingRows: async () => 0,
    nowIso: () => NOW,
    lockThread: wr.deps.lockThread as never,
  });
  const reSel = wr.page();
  t("F5-14 re-judged into open: keeps the rescue proposal (0 new proposals), listed in rows, not in held", [rj.open, proposed, wr.store.get(storeKey)?.status, wr.store.get(storeKey)?.proposalId, reSel.rows.length, reSel.held.length], [1, 0, "open", "prop-f5000001", 1, 0]);

  // X-5 follow-up (coordinator 2026-11-18): part A's re-judge keeps the earlier proposal id WHATEVER the new status, so
  // a not-checked or held verdict can carry a proposal the owner already decided.
  const DECIDED = ["approved", "completed", "dismissed", "delegated", "corrected"];
  const ncWith = (state: string, i: number) => cand({ status: "not_checked", notCheckedReason: "bad_shape", proposalId: `prop-dd0${i}`, proposalState: state, section: null, itemKey: `nc-${state}|1` });
  const selNc = selectActionItems([...DECIDED.map(ncWith), ncWith("proposed", 9)], S());
  const selHd = selectActionItems([...DECIDED.map((st, i) => held({ proposalId: `prop-ee0${i}`, proposalState: st, itemKey: `hd-${st}|1` })), held({ proposalId: "prop-ee09", proposalState: "proposed", itemKey: "hd-proposed|1" })], S());
  t("XF-1 GUARD: a NOT-CHECKED item whose kept proposal the owner already decided (approved/completed/dismissed/delegated/corrected) is not listed; one still 'proposed' is", [selNc.unchecked.map((r) => r.itemKey), selNc.notChecked, selNc.rows.length], [["nc-proposed|1"], 1, 0]);
  t("XF-2 a HELD item whose kept proposal was decided is not listed; one still 'proposed' stays held with that id", [selHd.held.map((r) => [r.itemKey, r.id]), selHd.unchecked.length], [[["hd-proposed|1", "prop-ee09"]], 0]);
  const wrongC = { reason: "not_an_action" as const, text: null, itemKey: "hw|1", at: NOW, withdrawnAt: null };
  const selW = selectActionItems([held({ proposalId: "prop-ff01", proposalState: "proposed", itemKey: "hw|1", correction: wrongC }), cand({ status: "not_checked", proposalId: "prop-ff02", proposalState: "proposed", section: null, itemKey: "nw|1", correction: { ...wrongC, itemKey: "nw|1" } })], S());
  t("XF-3 a Wrong? on the same item version keeps a held / not-checked item in Corrected (with Undo), never listed", [selW.corrected.map((r) => r.itemKey).sort(), selW.held.length, selW.unchecked.length], [["hw|1", "nw|1"], 0, 0]);
  const wk = mkWorld();
  wk.store.set(storeKey, { ...heldV, proposalId: "prop-cafe0001" });
  const kept = await actOnHeldItem(hU, "dismiss", wk.deps);
  t("XF-4 GUARD: a held verdict that already carries a proposal (kept by the re-judge) re-uses it at Add / Dismiss: 0 new proposals, the action runs on that id", [kept, wk.calls.propose, wk.calls.act, wk.store.get(storeKey)?.proposalId], [{ ok: true, proposalId: "prop-cafe0001" }, 0, ["dismiss:prop-cafe0001"], "prop-cafe0001"]);

  const hc = heldProposalCandidates("Test-Send your first notes by Monday", "Please send your weekly notes by Monday", ASKH);
  t("F5 heldProposalCandidates: every evidence is verbatim from the message (never the AI's quote); the to-do first; a grounded fallback sentence last", [hc.every((c) => ASKH.includes(c.evidence)), hc.some((c) => c.evidence.includes("weekly notes")), hc[0].task, hc[hc.length - 1], heldProposalCandidates(null, null, ""), heldProposalCandidates("x", null, null)], [true, false, "Test-Send your first notes by Monday", { task: "Please send your first notes by Monday.", evidence: "Please send your first notes by Monday." }, [], []]);

  const { readFileSync } = await import("node:fs");
  const viewF5 = readFileSync(new URL("../src/features/huddle/components/ActionsView.tsx", import.meta.url), "utf8");
  t(
    "F5-3/F5-4 the view renders the held group expanded (no CollapsibleSection), with the fixed reason, the labelled quote, Add as task and Dismiss, only when non-empty, before Not checked yet",
    [
      viewF5.includes("const heldGroup = held.length ? ("),
      /heldGroup = held\.length \? \(\s*<section/.test(viewF5),
      viewF5.includes("{HELD_GROUP_LABEL}"),
      viewF5.includes("{row.heldReason}"),
      viewF5.includes("{row.heldQuoteLabel ?? HELD_QUOTE_LABEL}"),
      viewF5.includes('data-testid="actions-held-add"') && viewF5.includes("Add as task"),
      viewF5.includes('data-testid="actions-held-dismiss"'),
      viewF5.indexOf("{heldGroup}") > 0 && viewF5.indexOf("{heldGroup}") < viewF5.lastIndexOf("{notChecked}"),
      viewF5.includes("tabCounts(openRows, unchecked, held)"),
      HELD_GROUP_LABEL,
      HELD_QUOTE_LABEL,
    ],
    [true, true, true, true, true, true, true, true, true, "Held by the safety check", "AI's quote (not found in the message)"],
  );
  const srvF5 = readFileSync(new URL("../src/features/huddle/lib/actions/actions.server.ts", import.meta.url), "utf8");
  const heldFn = srvF5.slice(srvF5.indexOf("export async function actOnHeldItemFor("), srvF5.indexOf("/** X-6: the bell rows"));
  t("F5-13 the held action logs only the action, the source and ok (no to-do, quote, name or id)", [(heldFn.match(/console\.(log|error|warn)\(/g) ?? []).length, heldFn.includes("console.log(`[actions] held ${input.action} source=${u.source} ok=${r.ok}`)")], [1, true]);
}

// ── RED-TEAM pre-pass 2026-11-18 (docs/qc-evidence/REDTEAM-actions-safety-invites.md): F5 held group + actOnHeldItem.
// A row that FAILS is an attack that SUCCEEDED (correct behaviour asserted, source NOT fixed). Synthetic data only. ──
{
  const { actOnHeldItem } = await import("../src/features/huddle/lib/actions/pipeline");
  const { isHeldCandidate } = await import("../src/features/huddle/lib/actions/actions");
  const { CLASSIFIER_INPUT_VERSION } = await import("../src/features/huddle/lib/correspondence/action-classify");
  const KEY = "email:rt-thread|rt-msg";
  const unit = { source: "email", itemKey: KEY, storeAt: { source: "email", sourceItemId: "rt-msg" }, refItemId: "rt-msg", at: null, uninvolved: false, email: { messages: [{ text: "Synthetic: please send the weekly notes by Monday to the team." }], latestOther: { id: "rt-msg", text: "Synthetic: please send the weekly notes by Monday to the team." } } } as never;
  const heldV = (o: Record<string, unknown> = {}) => ({ v: 1, key: KEY, inputVersion: CLASSIFIER_INPUT_VERSION.email, status: "not_checked", notCheckedReason: "quote_not_found", kind: "action", category: "person_request", confidence: "high", todo: "Send the weekly notes", due: null, quote: "Invented quote words here", reason: null, answeredByReply: false, proposalId: null, at: "2026-11-18T10:00:00Z", ...o });
  const run = async (cur: Record<string, unknown> | null, action: "approve" | "dismiss" = "approve") => {
    const log = { propose: 0, act: [] as string[], stored: [] as unknown[] };
    const r = await actOnHeldItem(unit, action, {
      lockThread: async (_u, fn) => fn({ current: async () => cur as never, store: async (v) => void log.stored.push(v) }),
      propose: async () => (log.propose++, { id: "prop-0000aaaa", onBoard: false }),
      act: async (id) => (log.act.push(id), { ok: true }),
    });
    return { r, log };
  };
  const decided = await run(heldV({ proposalId: "prop-decided01" }), "dismiss");
  t("RT-21 F5-7 a held item whose rescue proposal already exists: 0 new proposals, the action runs on THAT id", [decided.log.propose, decided.log.act, decided.log.stored.length], [0, ["prop-decided01"], 0]);
  const bad = await run(heldV({ notCheckedReason: "bad_shape" }));
  t("RT-22 F5 D5 gate: a bad_shape not_checked item is NOT actionable (0 propose, 0 act)", [bad.r.ok, bad.log.propose, bad.log.act.length], [false, 0, 0]);
  const stale = await run(heldV({ inputVersion: 1 }));
  t("RT-23 F5 D5 gate: a held verdict from an OLDER classifier version is not actionable", [stale.r.ok, stale.log.propose, stale.log.act.length], [false, 0, 0]);
  const other = await run(heldV({ key: "email:someone-else|m9" }));
  t("RT-24 F5 a verdict for a DIFFERENT item key (another thread) is not actionable through this item", [other.r.ok, other.log.propose, other.log.act.length], [false, 0, 0]);
  // AC-actions-no-orphans (2026-11-18): an open verdict with NO id is held now (AC-12/AC-22); with a live id it is not.
  const openV = await run(heldV({ status: "open", notCheckedReason: undefined, proposalId: "prop-live0002" }));
  t("RT-25 F5 D5 gate: an OPEN verdict with a proposal is not acted on as held", [openV.r.ok, openV.log.propose], [false, 0]);
  const fresh = await run(heldV());
  t("RT-26 F5-5 a fresh held item: exactly 1 proposal, id written back with status still not_checked", [fresh.log.propose, fresh.log.act, (fresh.log.stored[0] as { proposalId?: string; status?: string })?.proposalId, (fresh.log.stored[0] as { status?: string })?.status], [1, ["prop-0000aaaa"], "prop-0000aaaa", "not_checked"]);
  // Selection
  t("RT-27 F5 isHeldCandidate: only not_checked + quote_not_found", [isHeldCandidate({ status: "not_checked", notCheckedReason: "quote_not_found" }), isHeldCandidate({ status: "not_checked", notCheckedReason: "bad_shape" }), isHeldCandidate({ status: "not_checked", notCheckedReason: null }), isHeldCandidate({ status: "none", notCheckedReason: "quote_not_found" } as never), isHeldCandidate({ status: "open", notCheckedReason: "quote_not_found" } as never)], [true, false, false, false, false]);
  const hc = (o: Partial<ActionCandidate>) => cand({ status: "not_checked", notCheckedReason: "quote_not_found", proposalId: null, proposalState: null, ...o } as Partial<ActionCandidate>);
  const sel = selectActionItems([hc({ itemKey: "h|1" }), hc({ itemKey: "h|2", proposalId: "prop-dismissed1", proposalState: "dismissed" }), hc({ itemKey: "h|3", proposalId: "prop-approved1", proposalState: "approved" }), hc({ itemKey: "h|4", onBoard: true }), hc({ itemKey: "h|5", source: "teams", proposalId: "prop-retry0001", proposalState: "proposed" })], S());
  t("RT-28 F5 decided / on-board held items leave the page; an undecided rescue stays held; none leak into unchecked or rows", [sel.held.map((r) => r.itemKey).sort(), sel.unchecked.length, sel.rows.length], [["h|1", "h|5"], 0, 0]);
  t("RT-29 F5-10 counts: heldCounts match the held rows; tabCounts include held; notChecked excludes held", [sel.held.length, sel.heldCounts.all, sel.heldCounts.email, sel.heldCounts.teams, sel.notChecked, tabCounts(sel.rows, sel.unchecked, sel.held).all], [2, 2, 1, 1, 0, 2]);
  const hiddenMeet = selectActionItems([hc({ itemKey: "h|m", category: "meeting_invite" })], S());
  t("RT-30 F5-9 a held meeting_invite is hidden by the default switch, counted, not held", [hiddenMeet.held.length, hiddenMeet.hidden.categories.meeting_invite ?? 0], [0, 1]);
}

// ── AC-actions-no-orphans (Tier 1, owner-approved 2026-11-18): no Actions item is ever left with no home. ─────────
// docs/qc-evidence/AC-actions-no-orphans.md. Synthetic data only. Test ids are "NO-<AC>".
{
  const P = await import("../src/features/huddle/lib/actions/pipeline");
  const A = await import("../src/features/huddle/lib/actions/actions");
  const { CLASSIFIER_INPUT_VERSION } = await import("../src/features/huddle/lib/correspondence/action-classify");
  const homeless = (v: ActionVerdict) => v.status === "open" && !v.proposalId && v.onBoard !== true;
  const noProp = (o: Partial<{ rejectedKinds: string[] }> = {}) => async () => ({ id: null, onBoard: false, ...o });

  // ── A. write time ──
  const sA = stub(answerFor);
  const rA = await runClassify(asm, S(), new Set(), 10, { ...sA.deps, propose: noProp({ rejectedKinds: ["task_not_grounded"] }) });
  const stA = [...sA.stored.values()];
  t("NO-AC1 GUARD: an open verdict whose propose gives no id and no board -> stored not_checked / no_task_record, notChecked counted (not open)", [stA.length, stA.every((v) => v.status === "not_checked" && v.notCheckedReason === "no_task_record" && v.proposalId === null && v.onBoard === undefined), rA.notChecked, rA.open], [3, true, 3, 0]);
  const sB = stub(answerFor);
  await runClassify(asm, S(), new Set(), 10, sB.deps);
  const strip = (v: ActionVerdict | undefined, ks: string[]) => Object.fromEntries(Object.entries(v ?? {}).filter(([k]) => !ks.includes(k)));
  const k0 = [...sB.stored.keys()].sort();
  t("NO-AC2 GUARD: the held verdict keeps todo / quote / kind / category / due / key / inputVersion; only status, reason and kinds differ", k0.map((k) => JSON.stringify(strip(sA.stored.get(k), ["status", "notCheckedReason", "noTaskRecordKinds", "proposalId"])) === JSON.stringify(strip(sB.stored.get(k), ["status", "proposalId"]))), [true, true, true]);

  // AC-3 / P-1..P-16: every propose outcome, through the adapter AND the stored-verdict rule.
  const vOpen = { ...(stA[0] ?? {}), status: "open", notCheckedReason: undefined, noTaskRecordKinds: undefined, proposalId: null } as unknown as ActionVerdict;
  delete (vOpen as Record<string, unknown>).notCheckedReason;
  delete (vOpen as Record<string, unknown>).noTaskRecordKinds;
  const tr = (o: Partial<import("../src/features/huddle/lib/actions/pipeline").ProposeTry>) => ({ ids: [], onBoard: 0, suppressed: 0, rejected: {}, ...o });
  const table: [string, ReturnType<typeof tr>[], string][] = [
    ["P-1 created", [tr({ ids: ["prop-p1"] })], "open:prop-p1"],
    ["P-2 attached", [tr({ ids: ["prop-p2"] })], "open:prop-p2"],
    ["P-3 seen", [tr({ ids: ["prop-p3"] })], "open:prop-p3"],
    ["P-6 on board", [tr({ onBoard: 1 })], "board"],
    ["P-7 reworded", [tr({ suppressed: 1, suppressedBy: [{ id: "prop-prior7", reason: "reworded" }] })], "open:prop-prior7"],
    ["P-8 dismissed elsewhere", [tr({ suppressed: 1, suppressedBy: [{ id: "prop-dis8", reason: "dismissed" }] })], "board:dismissed"],
    ["P-8b suppressed, no reason given", [tr({ suppressed: 1 })], "board"],
    ["P-9 evidence gaps", [tr({ rejected: { evidence_not_in_source: 1 } }), tr({ rejected: { evidence_not_in_source: 1 } })], "held:evidence_not_in_source"],
    ["P-10 not grounded", [tr({ rejected: { task_not_grounded: 1 } }), tr({ rejected: { evidence_too_short: 1 } })], "held:evidence_too_short,task_not_grounded"],
    ["P-11 other kind", [tr({ rejected: { over_cap: 2 } }), tr({ rejected: {} })], "held:over_cap"],
    ["P-12 rejected then created", [tr({ rejected: { task_not_grounded: 1 } }), tr({ ids: ["prop-p12"] })], "open:prop-p12"],
    ["P-13a rejected then on board", [tr({ rejected: { task_not_grounded: 1 } }), tr({ onBoard: 1 })], "board"],
    ["P-13b rejected then reworded", [tr({ rejected: { task_not_grounded: 1 } }), tr({ suppressed: 1, suppressedBy: [{ id: "prop-p13", reason: "reworded" }] })], "open:prop-p13"],
    ["P-13c rejected then dismissed", [tr({ rejected: { task_not_grounded: 1 } }), tr({ suppressed: 1, suppressedBy: [{ id: "prop-x", reason: "dismissed" }] })], "board:dismissed"],
    ["P-1b empty-string id", [tr({ ids: [""] }), tr({ rejected: { task_missing: 1 } })], "held:task_missing"],
  ];
  const shapeOf = (v: ActionVerdict) => (v.status === "open" ? (v.onBoard ? `board${v.suppressedBy ? `:${v.suppressedBy}` : ""}` : `open:${v.proposalId}`) : `held:${(v.noTaskRecordKinds ?? []).join(",")}`);
  const got: string[] = [];
  let homelessN = 0;
  for (const [, tries] of table) {
    let i = 0;
    const out = await P.proposeOpenVerdict({ todo: "Test-a to-do", quote: "Test-a quote" }, async () => tries[Math.min(i++, tries.length - 1)]);
    const sv = P.verdictAfterPropose(vOpen, out);
    if (homeless(sv)) homelessN++;
    got.push(shapeOf(sv));
  }
  t("NO-AC3 GUARD: P-1..P-13 table -- each outcome stores its expected shape, and NONE is open with no home", [got, homelessN], [table.map((r) => r[2]), 0]);
  const p14 = P.verdictAfterPropose(vOpen, await P.proposeOpenVerdict({ todo: null, quote: null }, async () => { throw new Error("must not be called"); }));
  t("NO-AC3b P-14 no try possible -> held no_task_record with kinds []", [p14.status, p14.notCheckedReason, p14.noTaskRecordKinds], ["not_checked", "no_task_record", []]);
  const pEmpty = P.verdictAfterPropose(vOpen, { id: "", onBoard: false });
  t("NO-AC3c GUARD: an empty-string id from the propose step is NOT a home (S-3): stored held, never open", [pEmpty.status, pEmpty.notCheckedReason, homeless(pEmpty)], ["not_checked", "no_task_record", false]);
  const p12 = P.verdictAfterPropose(vOpen, { id: "prop-p12", onBoard: false });
  t("NO-AC5 GUARD: rejected-then-created stores open with the id and NO kinds / reason", [p12.status, p12.proposalId, "noTaskRecordKinds" in p12, "notCheckedReason" in p12], ["open", "prop-p12", false, false]);
  const secret = "Zebrafinchsynth";
  const v6 = { ...vOpen, todo: `Test-${secret} to-do`, quote: `Test-${secret} quote` } as ActionVerdict;
  const s6 = P.verdictAfterPropose(v6, { id: null, onBoard: false, rejectedKinds: ["task_not_grounded", `${secret} text`, "evidence_not_in_source", "task_not_grounded", "__proto__"] });
  const json6 = JSON.stringify(s6);
  t("NO-AC6 GUARD: stored kinds are RejectReason members only, unique, sorted; the to-do's words appear only inside todo / quote", [s6.noTaskRecordKinds, json6.split(secret).length - 1, json6.replace(s6.todo!, "").replace(s6.quote!, "").includes(secret)], [["evidence_not_in_source", "task_not_grounded"], 2, false]);
  const sE = stub(answerFor);
  const rE = await runClassify(asm, S(), new Set(), 10, { ...sE.deps, propose: async () => { throw new Error("proposals:store_failed"); } });
  t("NO-AC8 GUARD: a propose throw (store failure) stores NOTHING and counts a failure (retried next pass)", [sE.stored.size, rE.failures, rE.notChecked, P.pendingUnitCount(asm, S(), new Set())], [0, 3, 0, 3]);
  const sF = stub(answerFor);
  await runClassify(asm, S(), new Set(), 10, { ...sF.deps, propose: async () => P.proposeOpenVerdict({ todo: "x", quote: "y" }, async () => tr({ suppressed: 1, suppressedBy: [{ id: "prop-prior9", reason: "reworded" }] })) });
  t("NO-AC9 GUARD (offline): a reworded suppression links the prior same-item proposal id (open, not onBoard, not held)", [...sF.stored.values()].map((v) => [v.status, v.proposalId, v.onBoard ?? false]), [["open", "prop-prior9", false], ["open", "prop-prior9", false], ["open", "prop-prior9", false]]);
  const sG = stub(answerFor);
  await runClassify(asm, S(), new Set(), 10, { ...sG.deps, propose: async () => P.proposeOpenVerdict({ todo: "x", quote: "y" }, async () => tr({ suppressed: 1, suppressedBy: [{ id: "prop-d", reason: "dismissed" }] })) });
  const selG = selectActionItems(buildCandidates({ assembled: asm, rows, settings: S(), verdicts: sG.stored, proposals: new Map(), meetingProposals: [], replies: [], isDraftable: () => false }).candidates, S());
  const sGkeys = new Set([...sG.stored.values()].map((v) => v.key));
  const inAny = (sel: ReturnType<typeof selectActionItems>, k: string) => [sel.rows, sel.unchecked, sel.held, sel.corrected, sel.answered].some((g) => g.some((r) => r.itemKey === k));
  t("NO-AC10 GUARD (offline): a dismissed-elsewhere suppression is stored onBoard + suppressedBy and is in NO group", [[...sG.stored.values()].every((v) => v.onBoard === true && v.suppressedBy === "dismissed"), [...sGkeys].some((k) => inAny(selG, k))], [true, false]);
  const jA = P.currentlyJudgedKeys(sA.stored);
  const sH = stub(answerFor);
  const rH = await runClassify(asm, S(), jA, 10, sH.deps);
  t("NO-AC11 a stored no_task_record verdict counts as judged: the next pass makes 0 calls for it", [jA.size, rH.calls, sH.calls.length], [3, 0, 0]);
  const shared = await import("node:fs");
  const srv = shared.readFileSync(new URL("../src/features/huddle/lib/actions/actions.server.ts", import.meta.url), "utf8");
  t("NO-AC7 the heartbeat log line is counts only (no to-do / quote / sender / subject interpolated)", (srv.match(/console\.log\(\s*`\[actions\] classify[^`]*`/)?.[0] ?? "").match(/\$\{([^}]*)\}/g)?.every((x) => /res\.|used|s\.dailyCap/.test(x)) ?? false, true);

  // ── B. selection ──
  const op = (o: Partial<ActionCandidate>) => cand({ status: "open", proposalId: null, proposalState: null, section: "todo", kind: "action", ...o });
  const selB = selectActionItems([op({ itemKey: "nb|1" }), cand({ status: "not_checked", notCheckedReason: "no_task_record", proposalId: null, proposalState: null, itemKey: "nb|2" }), cand({ status: "not_checked", notCheckedReason: "quote_not_found", proposalId: null, proposalState: null, itemKey: "nb|3" })], S());
  const byKey = (sel: ReturnType<typeof selectActionItems>) => Object.fromEntries(sel.held.map((r) => [r.itemKey, [r.heldReason, r.heldQuoteLabel]]));
  t("NO-AC12 GUARD: a current open verdict with no proposal (the legacy rows) is HELD with the no_task_record sentence, not unchecked", [byKey(selB)["nb|1"], selB.unchecked.length, selB.notChecked], [[A.HELD_REASON_TEXT.no_task_record, "AI's quote"], 0, 0]);
  t("NO-AC13 GUARD: a not_checked / no_task_record verdict is HELD with the same sentence", byKey(selB)["nb|2"], [A.HELD_REASON_TEXT.no_task_record, "AI's quote"]);
  t("NO-AC14 labels per reason: only quote_not_found says the quote was not found; texts are the fixed constants", [byKey(selB)["nb|3"], A.HELD_REASON_TEXT.no_task_record, Object.entries(A.HELD_QUOTE_LABELS).filter(([, l]) => l.includes("not found")).map(([k]) => k)], [[A.HELD_REASON_TEXT.quote_not_found, A.HELD_QUOTE_LABEL], "Held back: the AI's to-do couldn't be matched to the message closely enough to add it automatically.", ["quote_not_found"]]);
  const sw = (sel: ReturnType<typeof selectActionItems>) => [sel.held.length, sel.hidden.total];
  t("NO-AC15 the What-shows switches hide a new-kind held item (uninvolved, source off, category, list sender), counted in hidden", [sw(selectActionItems([op({ uninvolved: true, source: "teams" })], S({ hideUninvolvedChats: true }))), sw(selectActionItems([op({ source: "teams" })], S({ sources: { email: true, teams: false, meeting: true } }))), sw(selectActionItems([op({ category: "meeting_invite" })], S())), sw(selectActionItems([op({ listSender: "ops-list@work.example" })], S({ hiddenSenders: ["ops-list@work.example"] })))], [[0, 1], [0, 1], [0, 1], [0, 1]]);
  // Spelling table S-1..S-16 at the selection AND the click check (the same rules).
  const KEY = "email:no-thread|no-msg";
  const unit = { source: "email", itemKey: KEY, storeAt: { source: "email", sourceItemId: "no-msg" }, refItemId: "no-msg", at: null, uninvolved: false, email: { ownerPosition: "direct", messages: [{ text: "Synthetic: please send the weekly notes by Monday to the team." }], latestOther: { id: "no-msg", text: "Synthetic: please send the weekly notes by Monday to the team." } } } as never;
  const sv = (o: Record<string, unknown>) => ({ v: 1, key: KEY, inputVersion: CLASSIFIER_INPUT_VERSION.email, status: "open", kind: "action", category: "person_request", confidence: "high", todo: "Test-Send the weekly notes", due: null, quote: "please send the weekly notes by Monday", reason: null, answeredByReply: false, proposalId: null, at: "2026-11-18T10:00:00Z", ...o }) as unknown as ActionVerdict;
  const spell: [string, ActionVerdict, string, boolean][] = [
    ["S-1", sv({ proposalId: null }), "held", true],
    ["S-2", (() => { const x = sv({}) as unknown as Record<string, unknown>; delete x.proposalId; return x as unknown as ActionVerdict; })(), "held", true],
    ["S-3", sv({ proposalId: "" }), "held", true],
    ["S-4", sv({ onBoard: false }), "held", true],
    ["S-5", sv({ onBoard: true }), "none", false],
    ["S-6", sv({ onBoard: "true" }), "held", true],
    ["S-7", sv({ proposalId: "prop-s7" }), "rows", false],
    ["S-8", sv({ status: "not_checked", notCheckedReason: "no_task_record" }), "held", true],
    ["S-9", sv({ status: "not_checked", notCheckedReason: "no_task_record", proposalId: "prop-s9" }), "held", true],
    ["S-10", sv({ status: "not_checked", notCheckedReason: "quote_not_found" }), "held", true],
    ["S-11", sv({ status: "not_checked", notCheckedReason: "bad_shape" }), "unchecked", false],
    ["S-12", sv({ status: "not_checked" }), "unchecked", false],
    ["S-13a", sv({ status: "not_checked", notCheckedReason: "No_Task_Record" }), "unchecked", false],
    ["S-13b", sv({ status: "not_checked", notCheckedReason: "no_task_record " }), "unchecked", false],
    ["S-13c", sv({ status: "not_checked", notCheckedReason: "no-task-record" }), "unchecked", false],
    ["S-14", sv({ notCheckedReason: "no_task_record", proposalId: "prop-s14" }), "rows", false],
    ["S-15", sv({ status: "none", notCheckedReason: "no_task_record" }), "none", false],
    ["S-16a", sv({ inputVersion: 1 }), "unchecked", false],
    ["S-16b", sv({ status: "not_checked", notCheckedReason: "no_task_record", key: "email:no-thread|older" }), "unchecked", false],
    ["G4-b", sv({ proposalId: "prop-g4b", kind: "none" }), "held", true],
  ];
  // The candidate the builder would make from this stored verdict (the SAME mapping as buildCandidates).
  const toCand = (v: ActionVerdict): ActionCandidate => {
    const cur = P.verdictIsCurrent(v, KEY, "email") ? v : null;
    return cand({ itemKey: KEY, status: cur?.status ?? "not_checked", notCheckedReason: cur?.status === "not_checked" ? (cur.notCheckedReason as never) ?? null : null, onBoard: cur?.onBoard === true, proposalId: cur?.proposalId || null, proposalState: cur?.proposalId ? "proposed" : null, kind: cur?.kind ?? null, section: cur ? (cur.kind === "none" ? null : "todo") : null });
  };
  const groupOf = (sel: ReturnType<typeof selectActionItems>) => (sel.held.length ? "held" : sel.rows.length ? "rows" : sel.unchecked.length ? "unchecked" : "none");
  const spellGot = spell.map(([id, v]) => [id, groupOf(selectActionItems([toCand(v)], S())), P.isHeldVerdict(v, unit)]);
  t("NO-S GUARD: spelling table S-1..S-16 + G4-b -- selection group and the click check agree on every stored shape", spellGot, spell.map(([id, , g, h]) => [id, g, h]));

  // AC-16 reconciliation over a mix of every shape: one group per item, counts reconcile.
  const mixN = [
    ...spell.map(([id, v]) => ({ ...toCand(v), itemKey: `mix|${id}` })),
    op({ itemKey: "mix|dec", proposalId: "prop-dec", proposalState: "approved" }),
    op({ itemKey: "mix|g4a", proposalMissing: true }),
    op({ itemKey: "mix|cor", proposalId: "prop-cor", proposalState: "proposed", correction: { reason: "not_mine", text: null, itemKey: "mix|cor", at: NOW, withdrawnAt: null } as never }),
    cand({ itemKey: "mix|ans", status: "none", answeredByReply: true }),
  ];
  const selX = selectActionItems(mixN, S());
  const groups = [selX.rows, selX.unchecked, selX.held, selX.answered, selX.corrected].flatMap((g) => g.map((r) => r.itemKey));
  const tc = tabCounts(selX.rows, selX.unchecked, selX.held);
  t("NO-AC16 GUARD: every item in at most ONE group; tabs = rows + unchecked + held; heldCounts.all = held; notChecked = unchecked", [groups.length === new Set(groups).size, tc.all === selX.rows.length + selX.unchecked.length + selX.held.length, selX.heldCounts.all === selX.held.length, selX.notChecked === selX.unchecked.length, selX.held.length > 0 && selX.unchecked.length > 0 && selX.rows.length > 0], [true, true, true, true, true]);
  const hk = (sel: ReturnType<typeof selectActionItems>) => [sel.held.length, sel.corrected.map((r) => r.itemKey), sel.rows.length, sel.unchecked.length];
  t("NO-AC17 GUARD: a held item (any reason) whose id is decided is in no group; corrected on this version -> only Corrected", [...["approved", "dismissed", "completed", "delegated"].map((st) => hk(selectActionItems([op({ proposalId: "prop-d", proposalState: st, section: null, kind: "none" }), cand({ status: "not_checked", notCheckedReason: "no_task_record", proposalId: "prop-e", proposalState: st })], S()))), hk(selectActionItems([op({ itemKey: "c|1", proposalId: "prop-c", proposalState: "proposed", section: null, kind: "none", correction: { reason: "not_mine", text: null, itemKey: "c|1", at: NOW, withdrawnAt: null } as never })], S()))], [[0, [], 0, 0], [0, [], 0, 0], [0, [], 0, 0], [0, [], 0, 0], [0, ["c|1"], 0, 0]]);
  t("NO-AC18 GUARD: open + onBoard:true + no id is in no group and no count", hk(selectActionItems([op({ onBoard: true })], S())), [0, [], 0, 0]);
  t("NO-AC19 GUARD: bad_shape / no reason / never judged stay unchecked, not held", hk(selectActionItems([cand({ status: "not_checked", notCheckedReason: "bad_shape", proposalId: null }), cand({ status: "not_checked", notCheckedReason: null, proposalId: null }), cand({ status: "not_checked", proposalId: null, section: null })], S())), [0, [], 0, 3]);
  const g4aSel = selectActionItems([op({ itemKey: "g4a|1", proposalMissing: true })], S());
  t("NO-G4a-1 GUARD: an open item whose proposal row is gone is HELD with its own sentence (not unchecked, not dropped)", [g4aSel.held.map((r) => [r.itemKey, r.heldReason]), g4aSel.unchecked.length, g4aSel.heldCounts.all], [[["g4a|1", A.HELD_REASON_TEXT.proposal_gone]], 0, 1]);
  const g4bSel = selectActionItems([op({ itemKey: "g4b|1", proposalId: "prop-g4b", proposalState: "proposed", section: null, kind: "none" })], S());
  t("NO-G4b-1 GUARD: an open item with a live proposal but no section is HELD (row id = that proposal), not unchecked", [g4bSel.held.map((r) => [r.itemKey, r.id, r.heldReason]), g4bSel.unchecked.length], [[["g4b|1", "prop-g4b", A.HELD_REASON_TEXT.no_section]], 0]);

  // ── C. the held click ──
  const world = (cur: ActionVerdict | null, o: { exists?: (id: string) => Promise<boolean>; state?: (id: string) => Promise<string | null>; correction?: (id: string) => Promise<unknown>; propose?: () => Promise<{ id: string | null; onBoard: boolean }> } = {}) => {
    const log = { propose: 0, act: [] as string[], stored: [] as ActionVerdict[] };
    const deps = {
      lockThread: async <T,>(_u: unknown, fn: (tx: import("../src/features/huddle/lib/actions/pipeline").ThreadTx) => Promise<T>) => fn({ current: async () => cur, store: async (v: ActionVerdict) => void log.stored.push(v) }),
      propose: async () => (log.propose++, o.propose ? o.propose() : { id: "prop-fresh001", onBoard: false }),
      act: async (id: string, a: string) => (log.act.push(`${a}:${id}`), { ok: true }),
      ...(o.exists ? { proposalExists: o.exists } : {}),
      ...(o.state ? { proposalState: o.state } : {}),
      ...(o.correction ? { proposalCorrection: o.correction } : {}),
    };
    return { log, deps };
  };
  const leg = world(sv({ proposalId: null }));
  const rLeg = await P.actOnHeldItem(unit, "dismiss", leg.deps as never);
  t("NO-AC22 GUARD (offline): a legacy held item (open, no id): ONE proposal, id written back with status still open, action applied", [rLeg, leg.log.propose, leg.log.stored.map((v) => [v.status, v.proposalId]), leg.log.act], [{ ok: true, proposalId: "prop-fresh001" }, 1, [["open", "prop-fresh001"]], ["dismiss:prop-fresh001"]]);
  const ntr = world(sv({ status: "not_checked", notCheckedReason: "no_task_record" }));
  await P.actOnHeldItem(unit, "approve", ntr.deps as never);
  t("NO-AC21 (offline) a no_task_record item: ONE proposal, id written back, status / reason unchanged", [ntr.log.propose, ntr.log.stored.map((v) => [v.status, v.notCheckedReason, v.proposalId]), ntr.log.act], [1, [["not_checked", "no_task_record", "prop-fresh001"]], ["approve:prop-fresh001"]]);
  const refused: [string, ActionVerdict | null][] = [["bad_shape", sv({ status: "not_checked", notCheckedReason: "bad_shape" })], ["open+id", sv({ proposalId: "prop-live" })], ["open+onBoard", sv({ onBoard: true })], ["none", sv({ status: "none" })], ["stale", sv({ inputVersion: 1 })], ["other key", sv({ key: "email:other|m" })], ["no verdict", null]];
  const refGot = [];
  for (const [id, v] of refused) {
    const w = world(v, { exists: async () => true });
    refGot.push([id, await P.actOnHeldItem(unit, "approve", w.deps as never), w.log.propose, w.log.stored.length, w.log.act.length]);
  }
  t("NO-AC24 GUARD: every NOT-held shape is refused: no proposal, nothing written, no action", refGot, refused.map(([id]) => [id, { ok: false, error: "That item isn't in your list." }, 0, 0, 0]));
  const again = world(sv({ status: "not_checked", notCheckedReason: "no_task_record", proposalId: "prop-made01" }), { exists: async () => true });
  await P.actOnHeldItem(unit, "approve", again.deps as never);
  t("NO-AC23 a second click re-uses the written-back id (0 new proposals)", [again.log.propose, again.log.act], [0, ["approve:prop-made01"]]);
  const rej = world(sv({ status: "not_checked", notCheckedReason: "no_task_record" }), { propose: async () => ({ id: null, onBoard: false }) });
  const brd = world(sv({ proposalId: null }), { propose: async () => ({ id: null, onBoard: true }) });
  t("NO-AC26 every candidate rejected again -> fixed error, nothing stored; all onBoard -> 'already on your board'", [await P.actOnHeldItem(unit, "approve", rej.deps as never), rej.log.stored.length, await P.actOnHeldItem(unit, "approve", brd.deps as never), brd.log.stored.map((v) => v.onBoard)], [{ ok: false, error: P.HELD_ACTION_ERROR }, 0, { ok: true, proposalId: null, note: "It was already on your board." }, [true]]);
  const g4a = world(sv({ proposalId: "prop-deleted" }), { exists: async (id) => id !== "prop-deleted" });
  const rG4a = await P.actOnHeldItem(unit, "dismiss", g4a.deps as never);
  t("NO-G4a-2 GUARD: open + an id whose proposal is DELETED -> accepted, a fresh proposal replaces the id (status open), action applied", [rG4a, g4a.log.propose, g4a.log.stored.map((v) => [v.status, v.proposalId]), g4a.log.act], [{ ok: true, proposalId: "prop-fresh001" }, 1, [["open", "prop-fresh001"]], ["dismiss:prop-fresh001"]]);
  const g4aLive = world(sv({ proposalId: "prop-live" }), { exists: async () => true });
  const g4aNoDep = world(sv({ proposalId: "prop-live" }));
  const g4aThrow = world(sv({ proposalId: "prop-live" }), { exists: async () => { throw new Error("read failed"); } });
  t("NO-G4a-3 GUARD: a LIVE id is refused; no existence check -> refused; a failing check -> the fixed error, nothing stored", [await P.actOnHeldItem(unit, "dismiss", g4aLive.deps as never), g4aLive.log.propose, await P.actOnHeldItem(unit, "dismiss", g4aNoDep.deps as never), await P.actOnHeldItem(unit, "dismiss", g4aThrow.deps as never), g4aThrow.log.stored.length], [{ ok: false, error: "That item isn't in your list." }, 0, { ok: false, error: "That item isn't in your list." }, { ok: false, error: P.HELD_ACTION_ERROR }, 0]);
  const g4b = world(sv({ proposalId: "prop-g4b", kind: "none" }), { exists: async () => true });
  const rG4b = await P.actOnHeldItem(unit, "approve", g4b.deps as never);
  t("NO-G4b-2 GUARD: open + live id + no section -> accepted, the existing proposal is re-used (0 new), action applied to it", [rG4b, g4b.log.propose, g4b.log.stored.length, g4b.log.act], [{ ok: true, proposalId: "prop-g4b" }, 0, 0, ["approve:prop-g4b"]]);

  // ── RED-TEAM pre-pass (docs/qc-evidence/REDTEAM-actions-no-orphans.md). Ids "NORT-<n>". Synthetic data only. ──
  // NORT-1: the held click on a non-string / mis-spelled reason (S-13) is refused, and the selection keeps it unchecked.
  const rt1: [string, unknown][] = [["case", "No_Task_Record"], ["space", "no_task_record "], ["dash", "no-task-record"], ["array", ["no_task_record"]], ["bool", true], ["object", { r: "no_task_record" }]];
  const rt1Got = [];
  for (const [id, reason] of rt1) {
    const w = world(sv({ status: "not_checked", notCheckedReason: reason }), { exists: async () => true });
    const sel = selectActionItems([cand({ itemKey: `rt1|${id}`, status: "not_checked", notCheckedReason: reason as never, proposalId: null })], S());
    rt1Got.push([id, await P.actOnHeldItem(unit, "approve", w.deps as never), w.log.propose, sel.held.length, sel.unchecked.length]);
  }
  t("NORT-1 held: mis-spelled / non-string notCheckedReason -> click refused, 0 proposals; selection unchecked, not held", rt1Got, rt1.map(([id]) => [id, { ok: false, error: "That item isn't in your list." }, 0, 0, 1]));
  // NORT-2: S-6 a STRING onBoard is NOT on the board, in all three places (selection via the builder, click, write).
  const rt2 = world(sv({ onBoard: "true" }));
  t("NORT-2 held: onBoard:\"true\" (string) on an open no-id verdict is held and the click is accepted (=== true everywhere)", [P.isHeldVerdict(sv({ onBoard: "true" }), unit), (await P.actOnHeldItem(unit, "approve", rt2.deps as never)).ok, rt2.log.propose], [true, true, 1]);
  // NORT-3: the rejection-kind filter drops prototype keys, wrong case and non-strings (AC-6).
  t("NORT-3 held: storedRejectKinds keeps only exact RejectReason members", P.storedRejectKinds(["__proto__", "constructor", "toString", "EVIDENCE_NOT_IN_SOURCE", 5, null, "evidence_not_in_source", "evidence_not_in_source"] as never), ["evidence_not_in_source"]);
  // NORT-4: try 1 rejected, try 2 suppressed-dismissed -> hidden with the marker and NO kinds (P-13); a suppression with
  // no named proposal stays hidden WITHOUT the dismissed marker (the marker never claims a dismissal it did not see).
  const tries = (rs: unknown[]) => { let i = 0; return async () => rs[i++] as never; };
  const rt4a = await P.proposeOpenVerdict({ todo: "Test-a", quote: "b" }, tries([{ ids: [], onBoard: 0, suppressed: 0, rejected: { task_not_grounded: 1 } }, { ids: [], onBoard: 0, suppressed: 1, rejected: {}, suppressedBy: [{ id: "prop-dis", reason: "dismissed" }] }]));
  const rt4b = await P.proposeOpenVerdict({ todo: "Test-a", quote: "b" }, tries([{ ids: [], onBoard: 0, suppressed: 1, rejected: {} }]));
  const rt4c = await P.proposeOpenVerdict({ todo: "Test-a", quote: "b" }, tries([{ ids: [], onBoard: 0, suppressed: 1, rejected: {}, suppressedBy: [{ id: "", reason: "reworded" }] }]));
  t("NORT-4 held: rejected-then-dismissed -> onBoard + marker, no kinds; unnamed / empty-id suppressions -> onBoard, NO marker", [rt4a, rt4b, rt4c], [{ id: null, onBoard: true, suppressedBy: "dismissed" }, { id: null, onBoard: true }, { id: null, onBoard: true }]);
  // NORT-5: a non-string id from the propose step is not a home; an id AND onBoard -> the id wins (a row, not hidden).
  const vO = sv({});
  const r5a = P.verdictAfterPropose(vO, { id: 123 as never, onBoard: false });
  const r5b = P.verdictAfterPropose(vO, { id: "prop-rt5", onBoard: true, suppressedBy: "dismissed" });
  t("NORT-5 held: numeric id -> held no_task_record; id + onBoard -> open with the id, no onBoard, no dismissed marker", [r5a.status, r5a.notCheckedReason, r5b.status, r5b.proposalId, r5b.onBoard ?? false, (r5b as { suppressedBy?: string }).suppressedBy ?? null], ["not_checked", "no_task_record", "open", "prop-rt5", false, null]);
  // NORT-6: the store write of a held no_task_record verdict FAILS -> nothing counted as notChecked, a failure counted,
  // and the item is still pending (a passing error never becomes permanent).
  const s6f = stub(answerFor);
  const r6f = await runClassify(asm, S(), new Set(), 10, { ...s6f.deps, propose: noProp({ rejectedKinds: ["task_not_grounded"] }), storeVerdict: async () => { throw new Error("store down"); } });
  t("NORT-6 held: a failing store of the held verdict -> failures counted, notChecked 0, still pending", [r6f.failures, r6f.notChecked, P.pendingUnitCount(asm, S(), new Set()) > 0], [3, 0, true]);
  // NORT-7 (G4-b): an open + id + no-section verdict whose proposal is DECIDED is in no group on the page (NO-AC17), so a
  // held click on its key must be refused like every other not-listed item (AC-24), not routed to act() on the decided
  // proposal. The held check has no proposal-state input, so it accepts it today.
  // FIX (FIX-redteam-actions-no-orphans.md): the red-team world gave the click no proposal-state input, so "DECIDED"
  // lived only in the id string. The premise is now stated through the click's proposalState dependency.
  const rt7 = world(sv({ proposalId: "prop-decided", kind: "none" }), { exists: async () => true, state: async () => "dismissed" });
  const rt7r = await P.actOnHeldItem(unit, "approve", rt7.deps as never);
  t("NORT-7 GUARD: G4-b with a DECIDED proposal: not listed, so the held click is refused (no act on the decided id)", [rt7r, rt7.log.act, rt7.log.propose, rt7.log.stored.length], [{ ok: false, error: "That item isn't in your list." }, [], 0, 0]);
  // NORT-7b: every decided state refused, on G4-b AND on a stored held verdict with a decided written-back id (the
  // pre-existing shape, row 7); the listed states (proposed, untriaged) still accepted; a failing state read -> fixed error.
  const rt7b: [string, ActionVerdict, string | null][] = [];
  for (const st of ["dismissed", "completed", "approved", "delegated", "Proposed", null]) {
    rt7b.push([`g4b:${st}`, sv({ proposalId: "prop-k", kind: "none" }), st]);
    rt7b.push([`ntr:${st}`, sv({ status: "not_checked", notCheckedReason: "no_task_record", proposalId: "prop-k" }), st]);
  }
  const rt7bGot = [];
  for (const [id, v, st] of rt7b) {
    const w = world(v, { exists: async () => true, state: async () => st });
    rt7bGot.push([id, await P.actOnHeldItem(unit, "approve", w.deps as never), w.log.act.length, w.log.stored.length]);
  }
  t("NORT-7b GUARD: a kept id in any non-listed state (decided, wrong case, no row) is refused, no act, nothing stored", rt7bGot, rt7b.map(([id]) => [id, { ok: false, error: "That item isn't in your list." }, 0, 0]));
  const rt7l = [];
  for (const st of ["proposed", "untriaged"]) {
    const w = world(sv({ proposalId: "prop-k", kind: "none" }), { exists: async () => true, state: async () => st });
    rt7l.push([st, await P.actOnHeldItem(unit, "approve", w.deps as never), w.log.act]);
  }
  const rt7t = world(sv({ proposalId: "prop-k", kind: "none" }), { exists: async () => true, state: async () => { throw new Error("read failed"); } });
  t("NORT-7c GUARD: listed states (proposed, untriaged) are re-used and acted on; a failing state read -> the fixed error, no act", [rt7l, await P.actOnHeldItem(unit, "approve", rt7t.deps as never), rt7t.log.act], [[["proposed", { ok: true, proposalId: "prop-k" }, ["approve:prop-k"]], ["untriaged", { ok: true, proposalId: "prop-k" }, ["approve:prop-k"]]], { ok: false, error: P.HELD_ACTION_ERROR }, []]);
  // FIX verify-1 (VERIFY-actions-no-orphans-1 FIX FIRST 2): a kept proposal still `proposed` but corrected with Wrong? on
  // THIS item version is listed only under Corrected, so the held click refuses it (no act, nothing stored). The same
  // rule as ownerDecided: a withdrawn correction, or one made on ANOTHER item version, does not hide it (still acted on).
  const corr = (itemKey: string, withdrawnAt: string | null = null) => ({ v: 2, items: { [itemKey]: { reason: "not_mine", text: null, itemKey, at: NOW, withdrawnAt } } });
  const wc: [string, unknown, boolean][] = [["this version", corr(KEY), true], ["pre-D4 single shape", { reason: "not_mine", text: null, itemKey: KEY, at: NOW, withdrawnAt: null }, true], ["withdrawn", corr(KEY, NOW), false], ["other version", corr(`${KEY}-older`), false], ["none", null, false]];
  const wcGot = [];
  for (const [id, stored] of wc) {
    for (const v of [sv({ proposalId: "prop-k", kind: "none" }), sv({ status: "not_checked", notCheckedReason: "no_task_record", proposalId: "prop-k" })]) {
      const w = world(v, { exists: async () => true, state: async () => "proposed", correction: async () => stored });
      const r = await P.actOnHeldItem(unit, "approve", w.deps as never);
      wcGot.push([id, v.status, r, w.log.act, w.log.propose, w.log.stored.length]);
    }
  }
  const wcWant = wc.flatMap(([id, , refusedWant]) => ["open", "not_checked"].map((st) => [id, st, refusedWant ? { ok: false, error: "That item isn't in your list." } : { ok: true, proposalId: "prop-k" }, refusedWant ? [] : ["approve:prop-k"], 0, 0]));
  t("NO-CORR-1 GUARD: a kept proposal corrected with Wrong? on THIS item version -> held click refused (no act, nothing stored); withdrawn / other version / none -> acted on", wcGot, wcWant);
  const wcT = world(sv({ proposalId: "prop-k", kind: "none" }), { exists: async () => true, state: async () => "proposed", correction: async () => { throw new Error("read failed"); } });
  t("NO-CORR-2 a failing correction read -> the fixed error, no act, nothing stored", [await P.actOnHeldItem(unit, "approve", wcT.deps as never), wcT.log.act, wcT.log.stored.length], [{ ok: false, error: P.HELD_ACTION_ERROR }, [], 0]);
  // NORT-8: one item, one group, across the new shapes mixed with the onBoard / proposalMissing flags.
  const rt8 = selectActionItems([
    op({ itemKey: "rt8|a", proposalMissing: true, onBoard: true }),
    cand({ itemKey: "rt8|b", status: "not_checked", notCheckedReason: "no_task_record", proposalId: null, proposalMissing: true }),
    op({ itemKey: "rt8|c", proposalId: "prop-c8", proposalState: "dismissed", section: null, kind: "none" }),
    op({ itemKey: "rt8|d", proposalId: "", proposalState: null }),
    cand({ itemKey: "rt8|e", status: "none", proposalId: null, answeredByReply: true }),
  ], S());
  const rt8Groups = [rt8.rows, rt8.unchecked, rt8.held, rt8.corrected, rt8.answered].map((g) => g.map((r) => r.itemKey));
  t("NORT-8 held: onBoard wins over proposalMissing; a deleted rescue stays held (no_task_record); decided no-section hidden; '' id held; none answered", [rt8Groups, rt8.held.map((r) => r.heldReason)], [[[], [], ["rt8|b", "rt8|d"].sort(), [], ["rt8|e"]], [A.HELD_REASON_TEXT.no_task_record, A.HELD_REASON_TEXT.no_task_record]]);
}

console.log("LBL. OUTLOOK LABEL -> TASK: matcher spelling table S-1..S-27, the setting (AC-actions-label-autotask 3a, 5)");
{
  const LB = await import("../src/features/huddle/lib/correspondence/email-labels");
  const AA = await import("../src/features/huddle/lib/actions/actions");
  const seed = [...LB.AUTO_TASK_LABELS_DEFAULT];
  // The stored shape as the ingest produces it (pre-step + normalizeCategories), then the matcher.
  const verdict = (cats: unknown, labels: readonly string[] = seed, present = true) => {
    const stored = LB.emailCategories(present ? { categories: cats } : {});
    return LB.matchedAutoTaskLabel(stored ?? undefined, labels) !== null;
  };
  const S: [string, unknown, readonly string[] | null, boolean][] = [
    ["S-1", ["Action Needed"], null, true],
    ["S-2", ["action needed"], null, true],
    ["S-3", [" Action Needed "], null, true],
    ["S-4", ["ACTION NEEDED"], null, true],
    ["S-5a", ["Action  Needed"], null, true],
    ["S-5b", ["Action Needed"], null, true],
    ["S-6", "Action Needed", null, true],
    ["S-7", "Blue category; Action Needed", null, true],
    ["S-8a", [{ displayName: "Action Needed" }], null, true],
    ["S-8b", { displayName: "Action Needed" }, null, true],
    ["S-9", ["Blue category", "Action Needed"], null, true],
    ["S-10", ["Action Needed"], ["action needed "], true],
    ["S-11", ["Needs Action"], null, false],
    ["S-12", ["Needs Action"], ["Action Needed", "Needs Action"], true],
    ["S-13", ["Action Needed - urgent"], null, false],
    ["S-14a", ["No Action Needed"], null, false],
    ["S-14b", ["Action Needed?"], null, false],
    ["S-14c", ["ActionNeeded"], null, false],
    ["S-15/16/17", [], null, false],
    ["S-18a", [""], null, false],
    ["S-18b", ["   "], null, false],
    ["S-18c", "", null, false],
    ["S-18d", ";;", null, false],
    ["S-19", [""], [""], false],
    ["S-19b", [""], ["  "], false],
    ["S-20", ["Action Needed"], [], false],
    ["S-21a", null, null, false],
    ["S-21b", 42, null, false],
    ["S-21c", true, null, false],
    ["S-21d", {}, null, false],
    ["S-21e", [42, null], null, false],
    ["S-24", ["Action​Needed"], null, false],
    ["S-26", [{ displayName: "Action Needed - urgent" }], null, false],
    ["S-27", "Action Needed, Blue category", null, false],
  ];
  t("LBL-S GUARD: every spelling-table row gives its expected verdict", S.map(([id, c, l]) => [id, verdict(c, l ?? seed)]), S.map(([id, , , want]) => [id, want]));
  t("LBL-S-22 key absent -> no match; S-23 'Categories' (capital C) is not read", [verdict(undefined, seed, false), LB.matchedAutoTaskLabel(LB.emailCategories({ Categories: ["Action Needed"] }) ?? undefined, seed)], [false, null]);
  // S-15 / S-16 / S-17: the matcher takes ONLY categories, so a subject / body / status saying "Action Needed" is not read.
  t("LBL-S-15..17 only categories are read: the matcher's one input is the categories value", LB.matchedAutoTaskLabel.length, 2);
  t("LBL-S the matched label is returned trimmed, as the email spells it", LB.matchedAutoTaskLabel([" action needed "], seed), "action needed");
  // 3a: the setting
  t("LBL-AC-3.1 GUARD: no stored field -> the seed ['Action Needed']; default carries it", [AA.resolveActionsSettings({}).autoTaskLabels, AA.ACTIONS_SETTINGS_DEFAULT.autoTaskLabels], [["Action Needed"], ["Action Needed"]]);
  t("LBL-AC-3.2 GUARD: a stored [] is kept (never re-seeded); a non-array -> the seed", [AA.resolveActionsSettings({ autoTaskLabels: [] }).autoTaskLabels, AA.resolveActionsSettings({ autoTaskLabels: "x" }).autoTaskLabels], [[], ["Action Needed"]]);
  t("LBL-AC-3.3 cleaned: non-strings / blanks dropped, case+space duplicates collapsed, bounded 20 x 100", (() => {
    const r = AA.resolveActionsSettings({ autoTaskLabels: [42, null, "", "  ", " Action Needed ", "action  needed", "Follow up", "x".repeat(150), ...Array.from({ length: 30 }, (_, i) => `L${i}`)] }).autoTaskLabels;
    return [r.slice(0, 3), r[2].length, r.length, r.every((x) => x.length <= 100)];
  })(), [["Action Needed", "Follow up", "x".repeat(100)], 100, 20, true]);
  t("LBL-AC-3.4 GUARD: a save payload lacking the list keeps the stored one; a payload with a list (even []) is used", [
    AA.resolveActionsSettings(AA.keepStoredAutoTaskLabels({ dailyCap: 9 }, { autoTaskLabels: ["Follow up"] })).autoTaskLabels,
    AA.resolveActionsSettings(AA.keepStoredAutoTaskLabels({ autoTaskLabels: [] }, { autoTaskLabels: ["Follow up"] })).autoTaskLabels,
    AA.resolveActionsSettings(AA.keepStoredAutoTaskLabels({ dailyCap: 9 }, null)).autoTaskLabels,
    AA.payloadLacksAutoTaskLabels({ dailyCap: 1 }), AA.payloadLacksAutoTaskLabels({ autoTaskLabels: [] }),
  ], [["Follow up"], [], ["Action Needed"], true, false]);
  // 3b: the title
  t("LBL-AC-3.9 an open verdict's non-blank to-do is the title", LB.labelTaskTitle("RE: Synthetic order", "Send the synthetic quote"), "Send the synthetic quote");
  t("LBL-AC-3.10 no to-do -> stripped subject; empty -> the fixed safe title (never empty)", [LB.labelTaskTitle("RE: FW: Quarterly widget order", ""), LB.labelTaskTitle("FW: Synthetic invoice 42", null), LB.labelTaskTitle("RE:  ", "  "), LB.labelTaskTitle(null)], ["Quarterly widget order", "Synthetic invoice 42", LB.LABEL_TASK_FALLBACK_TITLE, LB.LABEL_TASK_FALLBACK_TITLE]);
}

// ── LAT. OUTLOOK LABEL -> AUTO TASK: the pass (AC-actions-label-autotask 3b-3e, 4, 6; outcome table O-1..O-13) ──
console.log("LAT. OUTLOOK LABEL AUTO-TASK: create once, decided, retry cap, fail closed, display");
{
  const LT = await import("../src/features/huddle/lib/actions/label-autotask");
  const PR = await import("../src/features/huddle/lib/proposals/proposals");
  type LRow = import("../src/features/huddle/lib/actions/label-autotask").LabelEmailRow;
  type Rec = import("../src/features/huddle/lib/actions/label-autotask").AutoTaskRecord;
  type Row = import("../src/features/huddle/lib/proposals/proposals").ProposalRow & { lease: number };
  type Store = import("../src/features/huddle/lib/proposals/proposals").ProposalStore;
  const OWN = "owner@huddle.example";
  const OWNS = [OWN];
  const SEED = ["Action Needed"];
  // In-memory ProposalStore with the SAME semantics the task-proposals suite pins for the pg store.
  const memStore = () => {
    const rows = new Map<string, Row>();
    const refs = new Map<string, string>();
    const out = (r?: Row) => (r ? (({ lease: _l, ...x }) => structuredClone(x))(r) : null);
    const s: Store & { rows: typeof rows } = {
      rows,
      async upsert(p) {
        const rk = [p.owner, p.ref.source, p.ref.sourceItemId, p.normTitle].join("|");
        if (refs.has(rk)) return { kind: "seen", id: refs.get(rk)! };
        const active = [...rows.values()].find((r) => r.normTitle === p.normTitle && r.state === "proposed");
        if (active) {
          refs.set(rk, active.id);
          active.sources.push({ ...p.ref, context: p.ref.context ?? null });
          return { kind: "attached", id: active.id };
        }
        rows.set(p.id, { id: p.id, owner: p.owner, state: "proposed", title: p.title, originalTitle: p.title, normTitle: p.normTitle, edited: false, evidence: p.evidence, assignee: null, dueText: null, dueDate: null, sources: [{ ...p.ref, context: p.ref.context ?? null }], taskId: null, createdAt: "2026-11-28T00:00:00Z", decidedAt: null, lease: 0 });
        refs.set(rk, p.id);
        return { kind: "created", id: p.id };
      },
      async priorRelated(_o, ref, norm) {
        const same = (r: Row) => r.sources.some((x) => x.source === ref.source && x.sourceItemId === ref.sourceItemId);
        return [...rows.values()].filter((r) => same(r) || (r.normTitle === norm && r.state === "dismissed")).map((r) => ({ id: r.id, normTitle: r.normTitle, state: r.state, sameItem: same(r) }));
      },
      async listActive() {
        return [...rows.values()].filter((r) => r.state === "proposed").map((r) => out(r)!);
      },
      async getMany(_o, ids) {
        return ids.map((i) => rows.get(i)).filter(Boolean).map((r) => out(r)!);
      },
      async claimApprove(_o, id) {
        const r = rows.get(id);
        if (!r) return { claimed: false, row: null };
        if (r.state !== "proposed" || r.lease) return { claimed: false, row: out(r) };
        r.lease = 1;
        return { claimed: true, row: out(r) };
      },
      async finishApprove(id, taskId) {
        const r = rows.get(id);
        if (!r || r.state !== "proposed") return null;
        Object.assign(r, { state: "approved", taskId, lease: 0 });
        return out(r);
      },
      async releaseApprove(id) {
        const r = rows.get(id);
        if (r) r.lease = 0;
      },
      async decide(_o, id, state) {
        const r = rows.get(id)!;
        r.state = state;
        return { applied: true, row: out(r) };
      },
      async edit(_o, id, title) {
        const r = rows.get(id)!;
        Object.assign(r, { title, edited: true });
        return { applied: true, row: out(r) };
      },
    };
    return s;
  };
  // The persisted record store (the ledger's result_ids.autotask): survives a "restart" (a fresh deps object).
  const records = () => new Map<string, Rec>();
  const world = (o: { boardFails?: boolean; createFails?: boolean; board?: { id: string; title: string }[]; recs?: Map<string, Rec>; store?: ReturnType<typeof memStore> } = {}) => {
    const store = o.store ?? memStore();
    const recs = o.recs ?? records();
    const board = o.board ?? [];
    const calls = { create: 0, board: 0 };
    const logs: string[] = [];
    const deps = {
      store,
      openTasks: async () => {
        calls.board++;
        if (o.boardFails) throw new Error("board");
        return board;
      },
      createTask: async (title: string) => {
        calls.create++;
        await Promise.resolve();
        if (o.createFails) return { ok: false as const, error: "Couldn't add that task to your board." };
        board.push({ id: `task-${calls.create}`, title });
        return { ok: true as const, taskId: `task-${calls.create}` };
      },
      saveRecord: async (id: string, r: Rec) => void recs.set(id, structuredClone(r)),
    };
    const pass = async (rs: readonly LRow[], labels: readonly string[] = SEED) => {
      const r = await LT.runLabelAutoTask(OWN, OWNS, rs.map((x) => ({ ...x, record: recs.get(x.sourceItemId) ?? x.record })), labels, deps);
      logs.push(JSON.stringify(r));
      return r;
    };
    return { store, recs, board, calls, deps, pass, logs };
  };
  const er = (id: string, o: Partial<LRow> & { status?: unknown } = {}): LRow => ({ sourceItemId: `mb:${id}`, subject: "RE: Synthetic widget order", at: "2026-11-27T10:00:00Z", categories: ["Action Needed"], record: null, ...o });
  const newP = (id: string, title: string, sid: string) => ({ id, owner: OWN, title, normTitle: PR.titleKey(title), evidence: "q", assignee: null, dueText: null, dueDate: null, ref: { source: "email" as const, sourceItemId: sid, at: null } });

  // O-1 / AC-3.7 / AC-3.8 / AC-3.16 / AC-3.18-3.20
  {
    const w = world();
    const r = await w.pass([er("a")]);
    const rows = [...w.store.rows.values()];
    t("LAT-AC-3.7 GUARD: one labelled email -> 1 proposal, ref (email, its id), approved, task id set, createTask x1", [rows.length, rows[0]?.sources[0]?.source, rows[0]?.sources[0]?.sourceItemId, rows[0]?.state, !!rows[0]?.taskId, w.calls.create, r.created], [1, "email", "mb:a", "approved", true, 1, 1]);
    t("LAT-AC-3.8 no model dependency exists (no extract dep) and the board is read once", [Object.keys(w.deps).includes("extract"), w.calls.board], [false, 1]);
    t("LAT-AC-3.16 origin marker: evidence 'Outlook label: <label>'; title the stripped subject", [rows[0]?.evidence, rows[0]?.title], ["Outlook label: Action Needed", "Synthetic widget order"]);
    await w.pass([er("a")]);
    await w.pass([er("a")]);
    const w2 = world({ recs: w.recs, store: w.store, board: w.board });
    await w2.pass([er("a")]);
    t("LAT-AC-3.18 GUARD: 3 more passes and a restart -> 1 proposal, createTask total 1, record done", [w.store.rows.size, w.calls.create + w2.calls.create, w.recs.get("mb:a")?.done, w.recs.get("mb:a")?.outcome], [1, 1, true, "created"]);
    const snap = JSON.stringify([...w.store.rows.values()]);
    await w2.pass([er("a", { categories: [] })]);
    const removedSame = JSON.stringify([...w.store.rows.values()]) === snap;
    await w2.pass([er("a")]);
    t("LAT-AC-3.19/3.20 label removed -> proposal/task unchanged; re-added -> still 1, no create", [removedSame, w.store.rows.size, w2.calls.create], [true, 1, 0]);
  }
  // AC-3.11 / AC-3.9
  {
    const w = world();
    // P's own title differs from the verdict's to-do (the owner edited it / the quote was the title), so only the
    // verdict link -- not the store's same-title attach -- can find it (mutation M06 was INERT with equal titles).
    await w.store.upsert(newP("prop-ai1", "Send the synthetic quote by Friday", "mb:z"));
    await w.pass([er("b", { thread: { conversationKey: "conv:b", verdict: { status: "open", todo: "Send the synthetic quote", proposalId: "prop-ai1", onBoard: false } } })]);
    t("LAT-AC-3.11 GUARD: the verdict's proposed proposal P is approved itself -> 1 proposal, P approved", [w.store.rows.size, w.store.rows.get("prop-ai1")?.state, w.calls.create], [1, "approved", 1]);
    const w2 = world();
    await w2.pass([er("c", { thread: { conversationKey: "conv:c", verdict: { status: "open", todo: "Book the synthetic venue", proposalId: null, onBoard: false } } })]);
    t("LAT-AC-3.9 an open verdict's to-do is the title", [...w2.store.rows.values()][0]?.title, "Book the synthetic venue");
  }
  // AC-3.13 / O-2
  {
    const w = world({ board: [{ id: "t-9", title: "Synthetic widget order" }] });
    const r = await w.pass([er("d")]);
    const p = [...w.store.rows.values()][0];
    t("LAT-AC-3.13 same title open on the board -> approved, linked to it, createTask 0", [p?.state, p?.taskId, w.calls.create, r.onBoard], ["approved", "t-9", 0, 1]);
  }
  // AC-3.21 / O-4 / O-5
  for (const state of ["dismissed", "completed", "approved", "delegated"] as const) {
    const w = world();
    await w.store.upsert(newP(`prop-ai-${state}`, "Some differently worded AI to-do", "mb:e"));
    w.store.rows.get(`prop-ai-${state}`)!.state = state;
    await w.pass([er("e")]);
    t(`LAT-AC-3.21 GUARD: a ${state} AI-title proposal for this email -> no new proposal, createTask 0`, [w.store.rows.size, w.calls.create, w.recs.get("mb:e")?.outcome], [1, 0, "decided"]);
  }
  {
    const w = world();
    await w.store.upsert(newP("prop-conv", "Judge worded to-do", "conv:f"));
    w.store.rows.get("prop-conv")!.state = "dismissed";
    await w.pass([er("f", { thread: { conversationKey: "conv:f", verdict: null } })]);
    t("LAT-AC-3.21 a dismissed needs-you proposal on the CONVERSATION ref also stops it", [w.store.rows.size, w.calls.create], [1, 0]);
    const w3 = world();
    await w3.store.upsert(newP("prop-v", "x y z", "mb:other"));
    w3.store.rows.get("prop-v")!.state = "dismissed";
    await w3.pass([er("g", { thread: { conversationKey: null, verdict: { status: "open", todo: "x y z", proposalId: "prop-v", onBoard: false } } })]);
    t("LAT-AC-3.21 the thread verdict's own proposal dismissed -> no create", [w3.store.rows.size, w3.calls.create], [1, 0]);
  }
  // AC-3.26 / AC-3.27
  {
    const recs = records();
    const store = memStore();
    let creates = 0;
    for (let i = 0; i < 7; i++) {
      const w = world({ createFails: true, recs, store }); // a fresh deps object every pass = a restart
      await w.pass([er("h")]);
      creates += w.calls.create;
    }
    const p = [...store.rows.values()][0];
    t("LAT-AC-3.27 GUARD: createTask always fails -> 5 attempts then stop over 7 passes with restarts; stays proposed", [creates, recs.get("mb:h")?.attempts, recs.get("mb:h")?.gaveUp, p?.state, store.rows.size], [5, 5, true, "proposed", 1]);
  }
  {
    const w = world({ createFails: true });
    await w.pass([er("i")]);
    const p = [...w.store.rows.values()][0];
    t("LAT-AC-3.26 a failed create -> stays proposed, lease released, attempt 1 persisted, not done", [p?.state, p?.lease, w.recs.get("mb:i")?.attempts, w.recs.get("mb:i")?.done], ["proposed", 0, 1, false]);
  }
  // AC-3.28 / O-9
  {
    const w = world({ boardFails: true });
    const r = await w.pass([er("j")]);
    t("LAT-AC-3.28 GUARD: board read fails -> createTask 0, proposal proposed, attempt counted, kind code only", [w.calls.create, [...w.store.rows.values()][0]?.state, w.recs.get("mb:j")?.attempts, r.kinds], [0, "proposed", 1, { "autotask:board_read_failed": 1 }]);
  }
  // AC-3.15 / O-10
  {
    const w = world();
    const r = await LT.runLabelAutoTask(OWN, OWNS, [er("k")], SEED, { ...w.deps, metaGuard: () => ({ reason: "synthetic owner" }) as never });
    t("LAT-AC-3.15 meta guard -> no task, proposal stays proposed (listed), terminal", [w.calls.create, [...w.store.rows.values()][0]?.state, w.recs.get("mb:k")?.done, w.recs.get("mb:k")?.outcome, r.metaGuard], [0, "proposed", true, "meta_guard", 1]);
  }
  // O-11
  {
    const w = world();
    w.store.upsert = async () => Promise.reject(new Error("db"));
    const r = await w.pass([er("l")]);
    t("LAT-O-11 store write fails -> no proposal, createTask 0, attempt counted", [w.calls.create, w.recs.get("mb:l")?.attempts, r.kinds["autotask:store_failed"]], [0, 1, 1]);
  }
  // AC-3.2 / AC-6.5 / AC-6.6 / O-12
  {
    const w = world();
    await w.pass([er("m"), er("n"), er("o")], []);
    t("LAT-AC-3.2 GUARD: setting [] -> 0 proposals, 0 board tasks over 3 labelled emails", [w.store.rows.size, w.calls.create, w.calls.board], [0, 0, 0]);
    await w.pass([er("m"), er("n"), er("o")], ["Follow up"]);
    t("LAT-AC-6.6 setting changed to another label -> 'Action Needed' emails are not tasked", [w.store.rows.size, w.calls.create], [0, 0]);
    await w.pass([er("m", { subject: "Synthetic m" }), er("n", { subject: "Synthetic n" })]);
    await w.pass([er("m", { subject: "Synthetic m" }), er("n", { subject: "Synthetic n" }), er("o", { subject: "Synthetic o" })]);
    t("LAT-AC-6.5 restored -> each labelled email tasked once (no duplicate for the earlier ones)", [w.store.rows.size, w.calls.create], [3, 3]);
  }
  // Section 4
  {
    const outcome = async (status: unknown) => {
      const w = world();
      await w.pass([er("p", status === undefined ? {} : { status })]);
      return [w.store.rows.size, w.calls.create, [...w.store.rows.values()][0]?.title];
    };
    const want = [1, 1, "Synthetic widget order"];
    t("LAT-AC-4.1 GUARD: status pending / done / 'Action Needed' / absent -> identical outcomes", [await outcome("pending"), await outcome("done"), await outcome("Action Needed"), await outcome(undefined)], [want, want, want, want]);
    const w = world();
    await w.pass([er("q", { categories: [], status: "Action Needed" })]);
    t("LAT-AC-4.2 status 'Action Needed' with categories [] -> no task", [w.store.rows.size, w.calls.create], [0, 0]);
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/features/huddle/lib/actions/label-autotask.ts", "utf8");
    const srv = readFileSync("src/features/huddle/lib/actions/actions.server.ts", "utf8");
    t("LAT-AC-4.3/4.4 the auto path reads no content.status and has no Graph / drive write", [/content\.status|\.status\b(?!\s*===\s*"open")/.test(src.replace(/v\.status === "open"|v && v\.status === "open"/g, "")), /graph\.microsoft|\/messages\/|drive\/items|"PATCH"|"PUT"/.test(src), /content->>'status'/.test(srv)], [false, false, false]);
    t("LAT-AC-3.14 one task writer: the auto path calls approveProposal, never quick_create_task / invokeJourneyTool", [src.includes("approveProposal("), /quick_create_task|invokeJourneyTool/.test(src), srv.includes("approveDepsFor({ entra_email: cfg.owner })")], [true, false, true]);
  }
  // Section 6
  {
    const w = world();
    const th = { conversationKey: "conv:abc", verdict: null };
    await w.pass([er("A", { thread: th }), er("B", { categories: [], thread: th }), er("C", { categories: undefined, thread: th })]);
    const p = [...w.store.rows.values()];
    t("LAT-AC-6.2 GUARD: one of three labelled -> exactly 1 task, ref = A, B and C none", [p.length, p[0]?.sources.map((s) => s.sourceItemId), w.calls.create], [1, ["mb:A"], 1]);
    const w2 = world();
    await w2.pass([er("X", { subject: "RE: Synthetic same" }), er("Y", { subject: "FW: Synthetic same" })]);
    t("LAT-AC-6.3 two labelled emails, same stripped subject -> 1 board task (the 2nd links)", [w2.calls.create, w2.recs.get("mb:X")?.outcome, w2.recs.get("mb:Y")?.outcome], [1, "created", "on_board"]);
    const w3 = world();
    await w3.pass([er("X", { subject: "Synthetic one" }), er("Y", { subject: "Synthetic two" })]);
    t("LAT-AC-6.3 different titles, NOT the same conversation -> 2 tasks (2026-11-28 V-1: one conversation -> 1, see LAT-V1)", w3.calls.create, 2);
    const w4 = world();
    await w4.pass([er("fw", { subject: "FW: Synthetic invoice 42" })]);
    const f = [...w4.store.rows.values()][0];
    t("LAT-AC-6.4 labelled forward -> title stripped, ref is the forward's own id", [f?.title, f?.sources[0]?.sourceItemId], ["Synthetic invoice 42", "mb:fw"]);
    const { readFileSync } = await import("node:fs");
    const srv = readFileSync("src/features/huddle/lib/actions/actions.server.ts", "utf8");
    const body = srv.slice(srv.indexOf("export async function loadLabelRows("), srv.indexOf("/** Persist one email's auto-task record"));
    t("LAT-AC-6.1/3.24 the loader reads source 'email' only, unpurged content only", [body.includes("source = 'email'"), body.includes("content IS NOT NULL AND content_purged_at IS NULL"), /'teams'|'sent'/.test(body)], [true, true, false]);
  }
  // AC-P2
  {
    const w = world();
    const r = await w.pass(Array.from({ length: 25 }, (_, i) => er(`many${i}`, { subject: `Synthetic item ${i}` })));
    t("LAT-AC-P2 at most 10 creates per pass, the rest deferred, one board read", [w.calls.create, r.deferred, w.calls.board], [10, 15, 1]);
  }
  // AC-3.30
  {
    const w = world({ createFails: true });
    await w.pass([er("s", { subject: "Synthetic SECRET-SUBJECT" })]);
    t("LAT-AC-3.30 the pass result carries no subject / label / id text", w.logs.some((l) => /SECRET-SUBJECT|Action Needed|mb:s/.test(l)), false);
  }
  // AC-3.23
  {
    const store = memStore();
    const recs = records();
    const board: { id: string; title: string }[] = [];
    const a = world({ store, recs, board });
    const b = world({ store, recs, board });
    await Promise.all([a.pass([er("u")]), b.pass([er("u")])]);
    t("LAT-AC-3.23 two concurrent passes -> 1 task, no failure recorded", [a.calls.create + b.calls.create, store.rows.size, recs.get("mb:u")?.attempts, recs.get("mb:u")?.done], [1, 1, 0, true]);
  }
  // AC-3.12 (classify side) + AC-3.32 (display)
  {
    const u0 = threadUnits(asm, S()).units.find((u) => u.email?.key.includes("conv-1"))!;
    let proposeCalls = 0;
    const stored = new Map<string, import("../src/features/huddle/lib/correspondence/action-classify").ActionVerdict>();
    const deps: ClassifyDeps = {
      recordCall: async () => {},
      model: async (sys, inp) => answerFor(sys, inp),
      propose: async () => (proposeCalls++, { id: "prop-judge", onBoard: false }),
      storeVerdict: async (at, v) => void stored.set(`${at.source}\u0000${at.sourceItemId}`, v),
      addMeetingRows: async () => 0,
      nowIso: () => "2026-11-12T00:00:00Z",
      labelProposalFor: async (u) => (u.itemKey === u0.itemKey ? "prop-label" : null),
    };
    await runClassify(asm, S(), new Set(), 10, deps);
    const v = stored.get(`${u0.storeAt.source}\u0000${u0.storeAt.sourceItemId}`);
    t("LAT-AC-3.12 GUARD: a judge's open verdict for a label-tasked thread links the label proposal (no 2nd proposal)", [v?.status, v?.proposalId], ["open", "prop-label"]);
    const autoTasked = new Map([[u0.refItemId, "prop-label"]]);
    const props = new Map([["prop-label", { id: "prop-label", state: "approved", title: "Synthetic widget order", assignee: null, correction: null }]]);
    const sel = selectActionItems(buildCandidates({ assembled: asm, rows, settings: S(), verdicts: new Map(), proposals: props, autoTasked, meetingProposals: [], replies: [], isDraftable: () => false }).candidates, S());
    const row = sel.rows.find((r) => r.id === "prop-label");
    t("LAT-AC-3.32 GUARD: an auto-added task (no verdict yet) is a CLOSED row (approved), not 'Not checked', not counted", [row?.state, row?.title, sel.unchecked.some((r) => r.itemKey === u0.itemKey), sel.counts.all - sel.rows.filter((r) => r.state !== "approved").length], ["approved", "Synthetic widget order", false, 0]);
    const selJ = selectActionItems(buildCandidates({ assembled: asm, rows, settings: S(), verdicts: stored, proposals: props, autoTasked, meetingProposals: [], replies: [], isDraftable: () => false }).candidates, S());
    t("LAT-AC-3.32 with the judge's verdict linked -> still ONE closed row for the thread", selJ.rows.filter((r) => r.itemKey === u0.itemKey).map((r) => r.state), ["approved"]);
    const view = (await import("node:fs")).readFileSync("src/features/huddle/components/ActionsView.tsx", "utf8");
    t("LAT-AC-3.33 the card labels approved 'Added to board' and only proposed rows can act", [view.includes('approved: "Added to board"'), view.includes('const open = state === "proposed";'), view.includes("const canAct = (open || triaging)")], [true, true, true]);
    const sel2 = selectActionItems(buildCandidates({ assembled: asm, rows, settings: S(), verdicts: new Map(), proposals: new Map([["prop-label", { ...props.get("prop-label")!, state: "proposed" }]]), autoTasked, meetingProposals: [], replies: [], isDraftable: () => false }).candidates, S());
    t("LAT-AC-3.27 a label proposal still proposed (gave up) stays LISTED for a manual Add as task", sel2.rows.some((r) => r.id === "prop-label" && r.state === "proposed"), true);
  }
  // ── RT. RED-TEAM PRE-PASS (docs/qc-evidence/REDTEAM-actions-label-autotask.md). A PASS = the code held; a FAIL =
  //    the attack succeeded and the assertion states the CORRECT behaviour. Synthetic data only.
  {
    const LB = await import("../src/features/huddle/lib/correspondence/email-labels");
    const AA = await import("../src/features/huddle/lib/actions/actions");
    // RTL-1 look-alike / near-miss labels never match the seed; true whitespace variants and case do.
    const near = ["Аction Needed", "Ａction Needed", "Action​Needed", "Action Needed!", "Needs Action", "Action Needed (old)", "Action", "Not Action Needed", "ACTİON NEEDED"];
    t("RTL-1 look-alike / substring / reordered labels -> no match", near.map((c) => LB.matchedAutoTaskLabel([c], ["Action Needed"])), near.map(() => null));
    t("RTL-1b whitespace/case variants of the SAME label do match", ["ACTION NEEDED", "action needed", " Action  Needed "].map((c) => !!LB.matchedAutoTaskLabel([c], ["Action Needed"])), [true, true, true]);
    // RTL-2 an emptied / blank-only setting turns the auto path off (no label survives cleaning).
    t("RTL-2 setting of blanks / NBSP only -> []", AA.resolveActionsSettings({ autoTaskLabels: ["", "   ", " ", "\t\n"] }).autoTaskLabels, []);
    // RTL-3 a persisted record at the cap without the gaveUp flag (older writer / partial record) is NOT retried.
    {
      const w = world({ createFails: true });
      w.recs.set("mb:cap", { proposalId: null, attempts: LT.AUTO_TASK_MAX_ATTEMPTS, done: false, outcome: "create_failed" });
      await w.pass([er("cap")]);
      t("RTL-3 attempts already at the cap (no gaveUp flag) -> 0 createTask calls", w.calls.create, 0);
      t("RTL-3b wouldAutoTaskCount: a record at the cap (no gaveUp flag) is not counted", LT.wouldAutoTaskCount([{ categories: ["Action Needed"], record: { proposalId: null, attempts: LT.AUTO_TASK_MAX_ATTEMPTS, done: false, outcome: "create_failed" } }, { categories: ["Action Needed"], record: { proposalId: null, attempts: LT.AUTO_TASK_MAX_ATTEMPTS - 1, done: false, outcome: "create_failed" } }], ["Action Needed"]), 1);
    }
    // RTL-4 record write ALWAYS fails, create ALWAYS fails: the cap must still bound createTask calls.
    {
      const w = world({ createFails: true });
      w.deps.saveRecord = async () => {
        throw new Error("ledger down");
      };
      for (let i = 0; i < 8; i++) await w.pass([er("nosave")]);
      t("RTL-4 create + record write both failing over 8 passes -> createTask at most 5", [w.calls.create <= LT.AUTO_TASK_MAX_ATTEMPTS, w.calls.create], [true, Math.min(w.calls.create, LT.AUTO_TASK_MAX_ATTEMPTS)]);
    }
    // RTL-4b record-then-act: only the write AFTER a failed create fails; the attempt written BEFORE it still counts.
    {
      const w = world({ createFails: true });
      const ok = w.deps.saveRecord;
      w.deps.saveRecord = async (id, r) => {
        if (r.outcome !== "attempting") throw new Error("ledger down after create");
        return ok(id, r);
      };
      for (let i = 0; i < 8; i++) await w.pass([er("half")]);
      t("RTL-4b the post-create write fails, the pre-create attempt record holds -> exactly 5 creates", [w.calls.create, w.recs.get("mb:half")?.attempts], [LT.AUTO_TASK_MAX_ATTEMPTS, LT.AUTO_TASK_MAX_ATTEMPTS]);
    }
    // RTL-5 record write fails AFTER a successful create: later passes must not create a 2nd task.
    //      (2026-11-28 FIX RTL-4: the attempt is now recorded BEFORE the create, so "the ledger is always down" creates
    //      nothing at all -- RTL-5b. RTL-5 now fails every write made after the first create, which is the scenario its
    //      name states; the expectation, 1 task across 3 passes, is unchanged.)
    {
      const w = world();
      const ok = w.deps.saveRecord;
      w.deps.saveRecord = async (id, r) => {
        if (w.calls.create > 0) throw new Error("ledger down");
        return ok(id, r);
      };
      for (let i = 0; i < 3; i++) await w.pass([er("lost")]);
      t("RTL-5 created, record never persisted, 3 passes -> createTask total 1", [w.calls.create, w.store.rows.size], [1, 1]);
    }
    {
      const w = world();
      w.deps.saveRecord = async () => {
        throw new Error("ledger down");
      };
      for (let i = 0; i < 3; i++) await w.pass([er("lost")]);
      t("RTL-5b the ledger write always fails -> no create at all (record-then-act), the proposal stays proposed", [w.calls.create, w.store.rows.size, [...w.store.rows.values()][0]?.state], [0, 1, "proposed"]);
    }
    // RTL-6 two emails in ONE conversation, across passes: A tasked, owner completes it (gone from the open board), then
    //      reply B arrives with the label and the same stripped subject. No verdict (AI off). Expected: no 2nd task.
    {
      const w = world();
      const th = { conversationKey: "conv:rt6", verdict: null };
      await w.pass([er("A6", { subject: "Synthetic shipment", thread: th })]);
      w.board.length = 0; // completed on the board
      await w.pass([er("A6", { subject: "Synthetic shipment", thread: th }), er("B6", { subject: "RE: Synthetic shipment", thread: th })]);
      t("RTL-6 same conversation, same title, first task completed -> createTask total 1", w.calls.create, 1);
    }
    // RTL-6b once per conversation, ANY title, every decided state; a still-proposed sibling or another conversation does
    //       not block (no over-match).
    {
      const out: Record<string, number> = {};
      for (const st of ["approved", "completed", "dismissed", "delegated", "proposed"]) {
        for (const ck of ["conv:rt6b", "conv:other"]) {
          const w = world();
          await w.store.upsert(newP("prop-sib", "Synthetic unrelated title", "mb:S6"));
          w.store.rows.get("prop-sib")!.state = st as Row["state"];
          w.recs.set("mb:S6", { proposalId: "prop-sib", attempts: 0, done: true, outcome: "created" });
          await w.pass([er("S6", { subject: "Synthetic unrelated title", thread: { conversationKey: "conv:rt6b", verdict: null } }), er("B6b", { subject: "RE: Synthetic brand new ask", thread: { conversationKey: ck, verdict: null } })]);
          out[`${st}@${ck === "conv:rt6b" ? "same" : "other"}`] = w.calls.create;
        }
      }
      t("RTL-6b sibling decided under another title -> 0 creates; proposed sibling or other conversation -> 1", out, { "approved@same": 0, "approved@other": 1, "completed@same": 0, "completed@other": 1, "dismissed@same": 0, "dismissed@other": 1, "delegated@same": 0, "delegated@other": 1, "proposed@same": 1, "proposed@other": 1 });
    }
    // RTL-7 board read fails while the thread's verdict points at a PROPOSED proposal -> nothing created.
    {
      const w = world({ boardFails: true });
      await w.store.upsert(newP("prop-rt7", "Synthetic venue", "conv:rt7"));
      await w.pass([er("rt7", { thread: { conversationKey: "conv:rt7", verdict: { status: "open", todo: "Synthetic venue", proposalId: "prop-rt7", onBoard: false } } })]);
      t("RTL-7 board read fails with a reusable verdict proposal -> createTask 0, still proposed", [w.calls.create, w.store.rows.get("prop-rt7")?.state], [0, "proposed"]);
    }
    // RTL-8 a stale (non-open) verdict to-do is never used as the title.
    t("RTL-8 a closed verdict's to-do is not the title", LT.rowTaskTitle({ subject: "RE: Synthetic subject", thread: { conversationKey: null, verdict: { status: "none", todo: "Stale to-do", proposalId: null, onBoard: false } } }), "Synthetic subject");
    // RTL-9 the thread verdict's proposal was dismissed under ANOTHER title, on a sibling email -> stops the auto path.
    {
      const w = world();
      await w.store.upsert(newP("prop-rt9", "Some other wording", "mb:sib9"));
      await w.store.decide(OWNS, "prop-rt9", "dismissed");
      await w.pass([er("rt9", { subject: "Synthetic thing", thread: { conversationKey: "conv:rt9", verdict: { status: "open", todo: "", proposalId: "prop-rt9", onBoard: false } } })]);
      t("RTL-9 thread verdict proposal dismissed under another title -> createTask 0", w.calls.create, 0);
    }
    // RTL-10 status is never read: categories decide alone, regardless of a status that LOOKS like an instruction.
    {
      const w = world();
      await w.pass([er("st", { categories: [], status: "Action Needed" } as Partial<LRow>), er("st2", { categories: ["Done"], status: "needs action" } as Partial<LRow>)]);
      t("RTL-10 status 'Action Needed' / 'needs action' with non-matching categories -> 0 tasks", w.calls.create, 0);
    }
    // RTL-11 no text is logged: no console call in the label modules; the server pass log interpolates counts only.
    {
      const { readFileSync } = await import("node:fs");
      const a = readFileSync("src/features/huddle/lib/actions/label-autotask.ts", "utf8");
      const b = readFileSync("src/features/huddle/lib/correspondence/email-labels.ts", "utf8");
      const srv = readFileSync("src/features/huddle/lib/actions/actions.server.ts", "utf8");
      const pass = srv.slice(srv.indexOf("export async function runLabelAutoTaskPass("), srv.indexOf("// ── AC8 (verifier"));
      const logs = pass.match(/console\.\w+\([\s\S]*?\);/g) ?? [];
      const interps = logs.flatMap((l) => [...l.matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]));
      t("RTL-11 no console in label modules; the pass log interpolates only res.* counts / kinds", [/console\./.test(a), /console\./.test(b), logs.length > 0, interps.every((x) => /^(res\.|Object\.|`|k|n|\s)/.test(x.trim()) && !/subject|categories|title|sourceItemId|cfg\./.test(x))], [false, false, true, true]);
    }
    // RTL-12 the back-fill label block reads only (no INSERT / UPDATE / DELETE / observe / storeContent in it).
    {
      const { readFileSync } = await import("node:fs");
      const bf = readFileSync("scripts/correspondence-backfill.ts", "utf8");
      const blk = bf.slice(bf.indexOf("// Outlook labels (AC-actions-label-autotask"), bf.indexOf("// Fireflies: every meeting"));
      t("RTL-12 the back-fill label block writes nothing", [blk.length > 100, /\b(INSERT|UPDATE|DELETE)\b|observe\(|storeContent\(|saveAutoTaskRecord|runLabelAutoTask/.test(blk)], [true, false]);
    }
    // RTL-13 the content-only refresh writes ONLY categories / status, and an absent incoming key never clears.
    {
      const { readFileSync } = await import("node:fs");
      const led = readFileSync("src/features/huddle/lib/correspondence/ledger.server.ts", "utf8");
      const m = led.match(/WHEN \$\{LABEL_REFRESH_SQL\} THEN l\.content \|\| jsonb_strip_nulls\(jsonb_build_object\(([\s\S]*?)\)\)/);
      const keys = m ? [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]).filter((k) => k !== "categories" && k !== "status") : ["NO-MATCH"];
      t("RTL-13 refresh merges only categories/status via strip_nulls, each guarded by `? key`", [keys, led.includes("${n} ? 'categories'"), led.includes("${n} ? 'status'")], [[], true, true]);
    }
    // ── VERIFY-actions-label-autotask-1 fixes (docs/qc-evidence/FIX-verify1-actions-label-autotask.md) ──
    // LAT-V1 (verifier V-1): once per conversation WITHIN one pass, any title; keyed on thread_id or the plan key.
    {
      const w = world();
      const r = await w.pass([er("V1a", { subject: "Synthetic budget", threadId: "cid-v1" }), er("V1b", { subject: "RE: Synthetic budget revised figures", threadId: "cid-v1" })]);
      const pa = w.recs.get("mb:V1a")?.proposalId;
      t("LAT-V1 GUARD: same pass, same conversation (thread_id), different titles -> createTask 1, the 2nd decided on the 1st's proposal", [w.calls.create, w.recs.get("mb:V1a")?.outcome, w.recs.get("mb:V1b")?.outcome, w.recs.get("mb:V1b")?.proposalId === pa && !!pa, w.recs.get("mb:V1b")?.done, r.decided], [1, "created", "decided", true, true, 1]);
      const w2 = world();
      const th = { conversationKey: "mb:conv:plan-v1", verdict: null };
      await w2.pass([er("V1c", { subject: "Synthetic alpha", thread: th }), er("V1d", { subject: "RE: Synthetic beta", thread: th })]);
      const w3 = world();
      await w3.pass([er("V1e", { subject: "Synthetic alpha", threadId: "cid-v1-x" }), er("V1f", { subject: "RE: Synthetic beta", threadId: "cid-v1-y" })]);
      t("LAT-V1 plan-key only -> 1; two different conversations, different titles -> 2 (no over-match)", [w2.calls.create, w3.calls.create], [1, 2]);
      const w4 = world();
      const r4 = await LT.runLabelAutoTask(OWN, OWNS, [er("V1g", { subject: "Synthetic gamma", threadId: "cid-v1-m" }), er("V1h", { subject: "RE: Synthetic delta", threadId: "cid-v1-m" })], SEED, { ...w4.deps, metaGuard: ((title: string) => (title === "Synthetic gamma" ? { reason: "synthetic owner" } : null)) as never });
      t("LAT-V1 a meta-guarded sibling does not close the conversation (nothing was added)", [w4.calls.create, r4.metaGuard], [1, 1]);
      t("LAT-V1 rowConversationKey: thread_id first, else the plan key, else none", [LT.rowConversationKey({ threadId: "c1", thread: { conversationKey: "k", verdict: null } }), LT.rowConversationKey({ threadId: null, thread: { conversationKey: "k", verdict: null } }), LT.rowConversationKey({})], ["conv:c1", "k", null]);
    }
    // LAT-V2 (verifier V-2): A tasked, then A's label removed (A no longer a labelled row), then a labelled reply B with
    // another title. The conversation map comes from EVERY recorded row (priorConversations, keyed on thread_id).
    {
      const recs = records();
      const store = memStore();
      const w1 = world({ recs, store });
      await w1.pass([er("V2a", { subject: "Synthetic venue booking", threadId: "cid-v2" })]);
      const prior = [{ threadId: "cid-v2", proposalId: recs.get("mb:V2a")!.proposalId! }];
      const w2 = world({ recs, store });
      const rows2 = [er("V2b", { subject: "RE: Synthetic catering numbers", threadId: "cid-v2" })];
      await LT.runLabelAutoTask(OWN, OWNS, rows2, SEED, { ...w2.deps, priorConversations: prior });
      t("LAT-V2 GUARD: label removed from the first email, labelled reply, another title -> createTask total 1, reply decided", [w1.calls.create + w2.calls.create, recs.get("mb:V2b")?.outcome, recs.get("mb:V2b")?.proposalId], [1, "decided", prior[0].proposalId]);
      const w3 = world({ recs: records(), store });
      await LT.runLabelAutoTask(OWN, OWNS, [er("V2c", { subject: "RE: Synthetic other thread ask", threadId: "cid-v2-other" })], SEED, { ...w3.deps, priorConversations: prior });
      t("LAT-V2 another conversation is not blocked by the prior map (no over-match)", w3.calls.create, 1);
    }
    // LAT-DL (verifier F-6): the pass deadline. No new create starts after it; the rest are DEFERRED (no attempt used).
    {
      let clock = 0;
      const w = world();
      const create0 = w.deps.createTask;
      const deps = { ...w.deps, createTask: async (title: string) => { const out = await create0(title); clock += 60; return out; }, nowMs: () => clock, deadlineMs: 100 };
      const rows = Array.from({ length: 5 }, (_, i) => er(`dl${i}`, { subject: `Synthetic deadline item ${i}` }));
      const r = await LT.runLabelAutoTask(OWN, OWNS, rows, SEED, deps);
      t("LAT-DL GUARD: creates at t=0 and t=60, deadline 100 -> 2 created, 3 deferred, 0 failed, deferred emails have no record", [w.calls.create, r.created, r.deferred, r.failed, rows.slice(2).map((x) => w.recs.has(x.sourceItemId))], [2, 2, 3, 0, [false, false, false]]);
      const w2 = world();
      const r2 = await LT.runLabelAutoTask(OWN, OWNS, rows, SEED, { ...w2.deps, nowMs: () => 500, deadlineMs: 100 });
      t("LAT-DL deadline already passed -> 0 creates, all deferred, nothing recorded", [w2.calls.create, r2.deferred, r2.failed, w2.recs.size], [0, 5, 0, 0]);
      let c2 = 0;
      const w3 = world();
      const slowStore = Object.assign(Object.create(Object.getPrototypeOf(w3.store)), w3.store, { priorRelated: async (...a: Parameters<typeof w3.store.priorRelated>) => { c2 += 200; return w3.store.priorRelated(...a); } });
      const r3 = await LT.runLabelAutoTask(OWN, OWNS, [er("dlx")], SEED, { ...w3.deps, store: slowStore as typeof w3.store, nowMs: () => c2, deadlineMs: 100 });
      t("LAT-DL the deadline is re-checked right before the create (slow lookups) -> 0 creates, deferred, no attempt", [w3.calls.create, r3.deferred, w3.recs.get("mb:dlx")?.attempts ?? 0], [0, 1, 0]);
    }
  }
  // ── LTD. AC-actions-label-task-details: wait for the AI's to-do (section 3), attach the email details (section 4),
  // back-fill the labelled created tasks (section 5), public-safe logs (section 6). Synthetic data only.
  console.log("LTD. LABEL AUTO-TASK: wait for the AI, email details block, back-fill");
  {
    const DB = await import("../src/features/huddle/lib/actions/email-details-block");
    const AS = await import("../src/features/huddle/lib/actions/actions.server");
    const AX = await import("../src/features/huddle/lib/actions/actions");
    const CT = await import("../src/features/huddle/lib/tasks/create-task-core");
    const { readFileSync } = await import("node:fs");
    type V = NonNullable<NonNullable<LRow["thread"]>["verdict"]>;
    const TZ = "America/New_York";
    const NOWMS = Date.parse("2026-11-30T15:00:00Z");
    const ago = (min: number) => new Date(NOWMS - min * 60_000).toISOString();
    const WAIT = { aiOn: true, capLeft: true, graceMinutes: 60, nowMs: NOWMS };
    const FROM = { name: "Pat Example", address: "pat@example.test" };
    const lr = (id: string, o: Partial<LRow> = {}): LRow => er(id, { subject: "RE: Q4 widget order", at: ago(5), from: FROM, receivedAt: "2026-11-30T14:05:00Z", inPlan: true, ...o });
    const open = (o: Partial<V> = {}): V => ({ status: "open", todo: "Send the Q4 widget order", proposalId: null, onBoard: false, reason: "The sender asks you to confirm the order quantity by Friday.", ...o });
    const thr = (verdict: V | null, conversationKey: string | null = null) => ({ conversationKey, verdict });
    const EXAMPLE = [
      "From email (Outlook label: Action Needed)",
      "Sender: Pat Example <pat@example.test>",
      "Subject: RE: Q4 widget order",
      "Received: Mon, Nov 30, 2026, 9:05 AM (America/New_York)",
      "AI note: The sender asks you to confirm the order quantity by Friday.",
    ].join("\n");
    const blk = (o: Partial<import("../src/features/huddle/lib/actions/email-details-block").EmailDetailsInput> = {}) =>
      DB.buildEmailDetailsBlock({ label: "Action Needed", from: FROM, subject: "RE: Q4 widget order", receivedAt: "2026-11-30T14:05:00Z", itemAt: null, timeZone: TZ, aiNote: null, ...o });
    const line = (b: string, head: string) => b.split("\n").find((l) => l.startsWith(head)) ?? null;

    // A world with the details writer: a call log, an update that can fail / throw, a board that can carry descriptions.
    // VERIFY-1 #2 / #3: `journey` is the CANONICAL description per task id (what readTaskDescription returns); `board` is
    // the MIRROR read. They start equal (seeded from the board) unless `journey` is given; `readFails` makes the read
    // return null (or throw); `noReader` drops the reader dep.
    const dw = (o: { board?: { id: string; title: string; description?: string | null }[]; boardFails?: boolean; updFails?: boolean | "throw"; recs?: Map<string, Rec>; store?: ReturnType<typeof memStore>; createTaskId?: string | null | "default"; saveThrowsOn?: (r: Rec) => boolean; aiWait?: typeof WAIT | null; mirrorLag?: boolean; journeyLag?: boolean; journey?: Map<string, string | null>; readFails?: boolean | "throw"; noReader?: boolean; parserText?: string | null } = {}) => {
      const store = o.store ?? memStore();
      const recs = o.recs ?? records();
      const board = o.board ?? [];
      const journey = o.journey ?? new Map(board.map((x) => [x.id, x.description ?? null] as [string, string | null]));
      const parserText = o.parserText === undefined ? "parser text" : o.parserText;
      const reads: { taskId: string; title: string }[] = [];
      const calls = { create: 0, board: 0, save: 0 };
      const upd: { taskId: string; description: string }[] = [];
      const deps: import("../src/features/huddle/lib/actions/label-autotask").LabelAutoTaskDeps = {
        store,
        openTasks: async () => {
          calls.board++;
          if (o.boardFails) throw new Error("board");
          return board.map((x) => ({ ...x }));
        },
        createTask: async (title: string) => {
          calls.create++;
          const id = o.createTaskId === undefined || o.createTaskId === "default" ? `task-${calls.create}` : o.createTaskId;
          board.push({ id: id ?? `x-${calls.create}`, title, description: parserText });
          if (id) journey.set(id, parserText);
          return { ok: true as const, taskId: id };
        },
        saveRecord: async (id: string, r: Rec) => {
          calls.save++;
          if (o.saveThrowsOn?.(r)) throw new Error("save");
          recs.set(id, structuredClone(r));
        },
        updateTaskDescription: async (taskId: string, description: string) => {
          upd.push({ taskId, description });
          if (o.updFails === "throw") throw new Error("journey");
          if (o.updFails) return false;
          const t0 = board.find((x) => x.id === taskId);
          if (t0 && !o.mirrorLag) t0.description = description;
          if (!o.journeyLag) journey.set(taskId, description);
          return true;
        },
        ...(o.noReader
          ? {}
          : {
              readTaskDescription: async (taskId: string, title: string) => {
                reads.push({ taskId, title });
                if (o.readFails === "throw") throw new Error("journey read");
                if (o.readFails) return null;
                return journey.has(taskId) ? { description: journey.get(taskId) ?? null } : null;
              },
            }),
        timeZone: TZ,
        ...(o.aiWait === null ? {} : { aiWait: o.aiWait ?? WAIT }),
      };
      const withRec = (x: LRow) => ({ ...x, record: recs.get(x.sourceItemId) ?? x.record });
      const pass = (rs: readonly LRow[], extra: Partial<typeof deps> & { labels?: readonly string[] } = {}) =>
        LT.runLabelAutoTask(OWN, OWNS, rs.map(withRec), extra.labels ?? SEED, { ...deps, ...extra, detailsRows: (extra.detailsRows ?? []).map(withRec) });
      return { store, recs, board, calls, upd, deps, pass, withRec, journey, reads };
    };
    // A created record from BEFORE the details step existed (the pre-existing tasks, section 5).
    const oldRec = (pid: string): Rec => ({ proposalId: pid, attempts: 0, done: true, outcome: "created" });
    const seedApproved = async (store: ReturnType<typeof memStore>, pid: string, title: string, sid: string, taskId: string | null) => {
      await store.upsert(newP(pid, title, sid));
      await store.claimApprove(OWNS, pid);
      await store.finishApprove(pid, taskId);
    };

    // ── 8b. Block rendering spelling R-1..R-19 + the 4a example ──
    t("LTD-4a the synthetic example block, byte for byte", blk({ aiNote: "The sender asks you to confirm the order quantity by Friday." }), EXAMPLE);
    t("LTD-R-1..R-5 Sender line shapes", [DB.detailsSender(FROM), DB.detailsSender({ name: null, address: "pat@example.test" }), DB.detailsSender({ name: "Pat Example", address: null }), DB.detailsSender({ name: null, address: null }), DB.detailsSender(null), DB.detailsSender({ name: "Example, Pat", address: "pat@example.test" })], ["Pat Example <pat@example.test>", "pat@example.test", "Pat Example", "(unknown sender)", "(unknown sender)", "Example, Pat <pat@example.test>"]);
    {
      const b6 = blk({ subject: "Line one\r\nLine two\tend\nSender: Forged <x@example.test>" });
      t("LTD-R-6 CR/LF/tab fold into the Subject line: still 4 lines, one Sender line", [line(b6, "Subject: "), b6.split("\n").length, b6.split("\n").filter((l) => l.startsWith("Sender: ")).length], ["Subject: Line one Line two end Sender: Forged <x@example.test>", 4, 1]);
    }
    t("LTD-R-7 reply prefixes are KEPT on the Subject line", line(blk({ subject: "RE: FW: Q4 order" }), "Subject: "), "Subject: RE: FW: Q4 order");
    {
      const b8 = blk({ subject: "x".repeat(5000), aiNote: "y".repeat(5000), from: { name: "n".repeat(500), address: "a".repeat(500) }, label: "L".repeat(500) });
      const sub = line(b8, "Subject: ")!.slice("Subject: ".length);
      t("LTD-R-8 subject capped at 200 ending '...'; every field at max -> block <= 1000", [sub.length, sub.endsWith("..."), b8.length <= 1000, line(b8, "Sender: ")!.length <= 8 + 100 + 2 + 254 + 1], [200, true, true, true]);
    }
    t("LTD-R-9 blank / null subject -> (none)", [line(blk({ subject: "   " }), "Subject: "), line(blk({ subject: null }), "Subject: ")], ["Subject: (none)", "Subject: (none)"]);
    t("LTD-R-10 emoji, RTL text and a zero-width space are kept as stored", line(blk({ subject: "Order \u{1F4E6} שלום a​b" }), "Subject: "), "Subject: Order \u{1F4E6} שלום a​b");
    {
      const b11 = blk({ subject: "From email (Outlook label: X)" });
      t("LTD-R-11 a marker-looking subject stays on the Subject line; line 1 is the real marker", [b11.split("\n")[0], line(b11, "Subject: "), DB.startsWithEmailDetails("Subject: From email (Outlook label: X)"), DB.startsWithEmailDetails(b11)], ["From email (Outlook label: Action Needed)", "Subject: From email (Outlook label: X)", false, true]);
    }
    t("LTD-R-12 / R-13 Received in the owner's zone (incl. the US DST change day)", [DB.detailsReceived("2026-11-30T14:05:00Z", null, TZ), DB.detailsReceived("2026-03-08T07:30:00Z", null, TZ), DB.detailsReceived("2026-03-08T06:30:00Z", null, TZ)], ["Mon, Nov 30, 2026, 9:05 AM (America/New_York)", "Sun, Mar 8, 2026, 3:30 AM (America/New_York)", "Sun, Mar 8, 2026, 1:30 AM (America/New_York)"]);
    t("LTD-R-14 / R-15 receivedAt null -> item_at; unparseable and null -> (unknown)", [DB.detailsReceived(null, "2026-11-30T14:05:00Z", TZ), DB.detailsReceived("not a date", null, TZ), DB.detailsReceived(null, null, TZ)], ["Mon, Nov 30, 2026, 9:05 AM (America/New_York)", "(unknown)", "(unknown)"]);
    t("LTD-R-16 blank reason -> no AI note line (not blank, not 'none')", [blk({ aiNote: "  " }).split("\n").length, blk({ aiNote: "  " }).includes("AI note")], [4, false]);
    {
      const n17 = line(blk({ aiNote: `${"word ".repeat(150)}\nsecond line\r\nthird` }), "AI note: ")!;
      t("LTD-R-17 a 900-char multi-line reason -> one line, 300 chars, '...'", [n17.slice("AI note: ".length).length, n17.endsWith("..."), blk({ aiNote: "a\nb" }).split("\n").length], [300, true, 5]);
    }
    t("LTD-R-18 the label is the EMAIL's spelling (as matchedAutoTaskLabel returns it)", blk({ label: (await import("../src/features/huddle/lib/correspondence/email-labels")).matchedAutoTaskLabel([" action needed "], ["Action Needed"])! }).split("\n")[0], "From email (Outlook label: action needed)");
    t("LTD-R-19 (documented limit) a reason that copies quote text is kept, capped", line(blk({ aiNote: "Quote says ZZQUOTESENTINEL" }), "AI note: "), "AI note: Quote says ZZQUOTESENTINEL");
    t("LTD strip: block alone -> ''; block + blank line + text -> the text; no marker -> unchanged; CRLF blank line too", [DB.stripEmailDetailsBlock(EXAMPLE), DB.stripEmailDetailsBlock(`${EXAMPLE}\n\ncall first`), DB.stripEmailDetailsBlock("call first"), DB.stripEmailDetailsBlock(`${EXAMPLE}\r\n\r\nkeep me`)], ["", "call first", "call first", "keep me"]);
    t("LTD-AC-B.12 detailsDescription (CHANGED by VERIFY-1 #2, Q-2 always keep): ANY pass -> block + blank line + journey's text byte-for-byte; blank / none -> block", [DB.detailsDescription("B", "parser text"), DB.detailsDescription("B", "  call first\t"), DB.detailsDescription("B", "   "), DB.detailsDescription("B", null)], ["B\n\nparser text", "B\n\n  call first\t", "B", "B"]);

    // ── 3a. The wait predicate, decision table E-1..E-11 (unit) ──
    const W = (r: Partial<LRow>, w: Partial<typeof WAIT> = {}) => LT.labelWaitsForAi(lr("w", r), { ...WAIT, ...w });
    t("LTD-E-1 GUARD: no verdict, in plan, AI on, cap left, 5 min old -> WAIT", W({}), true);
    t("LTD-E-2 61 min old (grace 60) -> act; 59 min -> wait; exactly 60 -> act", [W({ at: ago(61) }), W({ at: ago(59) }), W({ at: ago(60) })], [false, true, false]);
    t("LTD-E-3 grace 0 -> act at once (today's behaviour)", W({}, { graceMinutes: 0 }), false);
    t("LTD-E-4 / E-5 AI off -> act; daily cap reached -> act", [W({}, { aiOn: false }), W({}, { capLeft: false })], [false, false]);
    t("LTD-E-7..E-9 not in the classifier's plan -> act", W({ inPlan: false }), false);
    t("LTD-E-10 / E-11 item_at null -> act; 2 days in the future -> act; unparseable -> act", [W({ at: null }), W({ at: new Date(NOWMS + 2 * 86400_000).toISOString() }), W({ at: "nope" })], [false, false, false]);
    t("LTD-AC-A.5 a CURRENT verdict of any status -> act (never wait)", [W({ thread: thr(open()) }), W({ thread: thr({ status: "none", todo: null, proposalId: null }) }), W({ thread: thr({ status: "not_checked", todo: "x", proposalId: null }) })], [false, false, false]);
    {
      const s0 = S({ dailyCap: 20 });
      t("LTD-E-6 / AC-P.3 aiWaitFor: used = cap-1 -> cap left (the per-pass limit is not the cap); used = cap -> none; unread -> none", [AS.aiWaitFor(s0, 19, NOWMS).capLeft, AS.aiWaitFor(s0, 20, NOWMS).capLeft, AS.aiWaitFor(s0, null, NOWMS).capLeft, AS.aiWaitFor(S({ classify: false }), 0, NOWMS).aiOn, AS.aiWaitFor(S({ labelAiWaitMinutes: 15 }), 0, NOWMS).graceMinutes], [true, false, false, false, 15]);
    }

    // ── 3a inPlan + stale verdicts through the REAL attachThreads (M-2 / M-3) ──
    {
      const ownerSent = erow("own1", "conv-own", "2026-11-11T09:00:00Z", { subject: "Note to self", from: { name: "Owen Example", address: MAILBOX }, to: [MAILBOX] });
      const asm2 = assembleLedgerPlan({ rows: [...rows, ownerSent], proposals: [], bell: [] }, cfg, SINCE);
      const id = (x: string) => `${MAILBOX}:${x}`;
      const base = (x: string): Omit<LRow, "thread"> => ({ sourceItemId: id(x), subject: "s", at: "2026-11-11T09:00:00Z", categories: SEED, record: null });
      const real = AS.attachThreads([base("m1"), base("own1"), base("old")], asm2, S(), new Map());
      const off = AS.attachThreads([base("m1")], asm2, S({ sources: { email: false, teams: true, meeting: true } }), new Map());
      t("LTD-AC-A.7(c) GUARD: inPlan = the classifier's own units: in-window thread yes; owner-sent, outside the window, email source OFF -> no", [real.map((r) => r.inPlan), off[0].inPlan, !!off[0].thread], [[true, false, false], false, true]);
      const u0 = threadUnits(asm2, S()).units.find((u) => u.email?.key.includes("conv-1"))!;
      const key = `${u0.storeAt.source}\u0000${u0.storeAt.sourceItemId}`;
      const cur: ActionVerdict = { v: 1, key: u0.itemKey, inputVersion: CLASSIFIER_INPUT_VERSION.email, status: "open", kind: null, category: null, confidence: null, todo: "Stale todo", due: null, quote: null, reason: "r", answeredByReply: false, proposalId: "p-stale", at: "2026-11-11T00:00:00Z" };
      const staleVer = AS.attachThreads([base("m1")], asm2, S(), new Map([[key, { ...cur, inputVersion: CLASSIFIER_INPUT_VERSION.email - 1 }]]));
      const staleKey = AS.attachThreads([base("m1")], asm2, S(), new Map([[key, { ...cur, key: `${u0.itemKey}-older-latest` }]]));
      const current = AS.attachThreads([base("m1")], asm2, S(), new Map([[key, cur]]));
      t("LTD-E-20 / E-21 / AC-A.10 / AC-A.11 GUARD: an older inputVersion or an older latest-message key reads as NO verdict (waits); the current one is kept", [staleVer[0].thread?.verdict ?? null, staleKey[0].thread?.verdict ?? null, current[0].thread?.verdict?.todo, LT.labelWaitsForAi({ ...staleVer[0], at: ago(5) }, WAIT), LT.labelWaitsForAi({ ...staleKey[0], at: ago(61) }, WAIT)], [null, null, "Stale todo", true, false]);
    }

    // ── 3b. The pass: wait / act ──
    {
      const w = dw();
      const prior: Rec = { proposalId: null, attempts: 1, done: false, outcome: "create_failed" };
      w.recs.set("mb:wait2", structuredClone(prior));
      const r = await w.pass([lr("wait1"), lr("wait2")]);
      t("LTD-AC-A.1 GUARD: waiting -> createTask 0, upsert 0, saveRecord 0, record byte-identical, kind waiting_for_ai", [w.calls.create, w.store.rows.size, w.calls.save, w.recs.has("mb:wait1"), JSON.stringify(w.recs.get("mb:wait2")) === JSON.stringify(prior), r.waiting, r.kinds], [0, 0, 0, false, true, 2, { "autotask:waiting_for_ai": 2 }]);
      t("LTD-AC-A.12 the label pass has no model / extract dependency (waiting or acting)", ["model", "extract"].some((k) => Object.keys(w.deps).includes(k)), false);
      // AC-A.2: the classify pass then stores a CURRENT open verdict backed by proposal P; the next label pass approves P.
      await w.store.upsert(newP("prop-ai", "Send the Q4 widget order", "mb:wait1"));
      const r2 = await w.pass([lr("wait1", { thread: thr(open({ proposalId: "prop-ai" })) })]);
      t("LTD-AC-A.2 GUARD: label -> classify -> label: one task titled P.title, record created on P, no second proposal", [w.calls.create, w.board.at(-1)?.title, w.recs.get("mb:wait1")?.outcome, w.recs.get("mb:wait1")?.proposalId, w.store.rows.size, r2.created], [1, "Send the Q4 widget order", "created", "prop-ai", 1, 1]);
    }
    {
      // AC-A.4: the classifier's call failed for this thread (no verdict stored): wait only while within grace.
      const recs = records();
      const store = memStore();
      const early = await dw({ recs, store, aiWait: { ...WAIT, nowMs: NOWMS } }).pass([lr("a4", { at: ago(30) })]);
      const late = dw({ recs, store, aiWait: { ...WAIT, nowMs: NOWMS + 31 * 60_000 } });
      await late.pass([lr("a4", { at: ago(30) })]);
      t("LTD-AC-A.4 GUARD: no verdict ever -> waits at 30 min, creates with the SUBJECT title once past grace", [early.waiting, late.calls.create, late.board.at(-1)?.title], [1, 1, "Q4 widget order"]);
    }
    {
      // AC-A.5 title rule when acting with a current verdict (E-12..E-19).
      const one = async (v: V, o: { seed?: (s: ReturnType<typeof memStore>) => Promise<void> } = {}) => {
        const w = dw();
        if (o.seed) await o.seed(w.store);
        const r = await w.pass([lr("a5", { thread: thr(v) })]);
        return { create: w.calls.create, title: w.board.at(-1)?.title ?? null, outcome: w.recs.get("mb:a5")?.outcome, upd: w.upd.length, note: w.upd[0]?.description.includes("AI note:") ?? null, r };
      };
      const e12 = await one(open({ proposalId: "p12" }), { seed: async (s) => void (await s.upsert(newP("p12", "Send the order", "mb:a5"))) });
      const e13 = await one(open({ todo: null, proposalId: "p13" }), { seed: async (s) => void (await s.upsert(newP("p13", "Can you send the order?", "mb:a5"))) });
      const e14 = await one(open({ onBoard: true }));
      const e15 = await one(open({ onBoard: true, suppressedBy: "dismissed" } as Partial<V>));
      const e16 = await one(open({ proposalId: "p16" }), { seed: async (s) => { await s.upsert(newP("p16", "Send the order", "mb:a5")); await s.decide(OWNS, "p16", "dismissed"); } });
      const e17 = await one({ status: "none", todo: null, proposalId: null, reason: "Nothing to do here." });
      const e18 = await one({ status: "not_checked", todo: "Pay invoice", proposalId: null, reason: "r" } as V);
      t("LTD-E-12 open + P proposed -> approve P, title = the to-do, AI note", [e12.create, e12.title, e12.outcome, e12.note], [1, "Send the order", "created", true]);
      t("LTD-E-13 open, to-do empty, P titled with the quote -> title = the quote", [e13.create, e13.title], [1, "Can you send the order?"]);
      t("LTD-E-14 / E-15 / AC-B.14 open + onBoard (incl. dismissed elsewhere) -> no task, on_board, no details write", [e14.create, e14.outcome, e14.upd, e15.create, e15.upd], [0, "on_board", 0, 0, 0]);
      t("LTD-E-16 / AC-B.14 open, P dismissed -> no task, decided, no details write", [e16.create, e16.outcome, e16.upd], [0, "decided", 0]);
      t("LTD-E-17 / AC-B.3 none -> subject title, NO AI note line", [e17.create, e17.title, e17.note], [1, "Q4 widget order", false]);
      t("LTD-E-18 / AC-A.5 GUARD: not_checked with a stored to-do -> the SUBJECT title, never the to-do; no AI note", [e18.create, e18.title, e18.note], [1, "Q4 widget order", false]);
      const e19 = await one({ status: "not_checked", todo: null, proposalId: null } as V);
      t("LTD-E-19 not_checked / no_task_record -> subject title", [e19.create, e19.title], [1, "Q4 widget order"]);
      // VERIFY-1 #1: a re-judge that comes back none / not_checked KEEPS the older judgement's proposalId (pipeline.ts
      // X-5 keepId); a stale / absent verdict leaves the older proposal referencing the email. Neither may title the task.
      const OLD = "Old AI to-do from an earlier classifier version";
      const seedOld = (state?: "dismissed") => async (s: ReturnType<typeof memStore>) => {
        await s.upsert(newP("pOld", OLD, "mb:a5"));
        if (state) await s.decide(OWNS, "pOld", state);
      };
      const v1none = await one({ status: "none", todo: null, proposalId: "pOld", reason: "r" } as V, { seed: seedOld() });
      const v1nc = await one({ status: "not_checked", todo: "Pay invoice", proposalId: "pOld", reason: "r" } as V, { seed: seedOld() });
      t("LTD-V1-1a GUARD: none verdict carrying an older PROPOSED proposal -> the SUBJECT title, never the older to-do", [v1none.create, v1none.title, v1none.outcome], [1, "Q4 widget order", "created"]);
      t("LTD-V1-1b GUARD: not_checked verdict carrying an older PROPOSED proposal -> the SUBJECT title", [v1nc.create, v1nc.title], [1, "Q4 widget order"]);
      const v1dec = await one({ status: "none", todo: null, proposalId: "pOld" } as V, { seed: seedOld("dismissed") });
      t("LTD-V1-1d a none verdict whose older proposal is DECIDED still stops creation (decided rule intact)", [v1dec.create, v1dec.outcome], [0, "decided"]);
      {
        // Stale (attachThreads passes null) or absent verdict, past grace: the older proposal still references the email.
        const w = dw();
        await seedOld()(w.store);
        await w.pass([lr("a5", { thread: thr(null), at: ago(61) })]);
        const w2 = dw();
        await seedOld()(w2.store);
        await w2.pass([lr("a5", { at: ago(61) })]);
        t("LTD-V1-1c GUARD: stale / absent verdict + an older PROPOSED proposal of this email -> the SUBJECT title (AC-A.11)", [w.calls.create, w.board.at(-1)?.title, w2.calls.create, w2.board.at(-1)?.title], [1, "Q4 widget order", 1, "Q4 widget order"]);
      }
    }
    {
      // AC-A.7 fallbacks (each creates in the FIRST pass with the subject title) + AC-A.8 + AC-A.15.
      const first = async (r: Partial<LRow>, w0: Partial<typeof WAIT> = {}) => {
        const w = dw({ aiWait: { ...WAIT, ...w0 } });
        await w.pass([lr("f", r)]);
        return [w.calls.create, w.board.at(-1)?.title ?? null];
      };
      t("LTD-AC-A.7 (a) AI off (b) cap reached (c) not in plan (d) past grace (e) item_at null (f) future -> each creates at once, subject title", [await first({}, { aiOn: false }), await first({}, { capLeft: false }), await first({ inPlan: false }), await first({ at: ago(61) }), await first({ at: null }), await first({ at: new Date(NOWMS + 172800_000).toISOString() })], Array(6).fill([1, "Q4 widget order"]));
      const w8 = dw();
      await w8.pass([lr("s1", { inPlan: false, subject: "Note to self A" }), lr("s2", { inPlan: false, subject: "Note to self B" }), lr("s3", { inPlan: false, subject: "Note to self C" })]);
      t("LTD-AC-A.8 three owner-sent labelled emails (never in the plan) -> 3 tasks in ONE pass, subject titles", [w8.calls.create, w8.board.map((x) => x.title)], [3, ["Note to self A", "Note to self B", "Note to self C"]]);
      const w15 = dw();
      await w15.pass([lr("b1", { at: ago(3 * 1440) }), lr("b2", { at: ago(2 * 1440), subject: "Other synthetic order" })]);
      t("LTD-AC-A.15 old labelled emails (back-filled labels) -> acted on in the first pass", w15.calls.create, 2);
    }
    {
      const w = dw();
      const rs = [lr("wt"), ...Array.from({ length: 10 }, (_, i) => lr(`ac${i}`, { at: ago(120), subject: `Synthetic order ${i}` }))];
      const r = await w.pass(rs);
      t("LTD-AC-A.13 1 waiting + 10 acting -> 10 created, the waiting one consumes no approval", [w.calls.create, r.waiting, r.deferred, w.recs.has("mb:wt")], [10, 1, 0, false]);
      const wb = dw({ boardFails: true });
      const rb = await wb.pass([lr("wb")]);
      t("LTD-AC-A.14 board read failed -> a waiting email only waits (no board_read_failed charge, no record)", [rb.kinds, wb.recs.has("mb:wb")], [{ "autotask:waiting_for_ai": 1 }, false]);
    }
    {
      // AC-A.9: the setting.
      const R = (v: unknown) => AX.resolveActionsSettings(v === undefined ? {} : { labelAiWaitMinutes: v }).labelAiWaitMinutes;
      t("LTD-AC-A.9 GUARD: absent -> 60; 0 -> 0; 2.7 -> 2; -5 -> 0; 5000 -> 1440; '30' / null / NaN -> 60", [R(undefined), R(0), R(2.7), R(-5), R(5000), R("30"), R(null), R(Number.NaN), AX.ACTIONS_SETTINGS_DEFAULT.labelAiWaitMinutes], [60, 0, 2, 0, 1440, 60, 60, 60, 60]);
      t("LTD-AC-A.9 stale-client guard: a payload lacking the field keeps the stored value; a payload with it wins; nothing stored -> seed", [AX.resolveActionsSettings(AX.keepStoredLabelAiWait({ dailyCap: 9 }, { labelAiWaitMinutes: 0 })).labelAiWaitMinutes, AX.resolveActionsSettings(AX.keepStoredLabelAiWait({ labelAiWaitMinutes: 15 }, { labelAiWaitMinutes: 0 })).labelAiWaitMinutes, AX.resolveActionsSettings(AX.keepStoredLabelAiWait({ dailyCap: 9 }, null)).labelAiWaitMinutes, AX.payloadLacksLabelAiWait({ labelAiWaitMinutes: 0 })], [0, 15, 60, false]);
      const srv = readFileSync("src/features/huddle/lib/actions/actions.server.ts", "utf8");
      const save = srv.slice(srv.indexOf("export async function saveActionsSettings("), srv.indexOf("/** Wrong? (AC-C-17)"));
      t("LTD-AC-A.9 the save applies the guard, with at most one stored-row read", [save.includes("keepStoredLabelAiWait(keepStoredAutoTaskLabels(raw, stored), stored)"), (save.match(/getActionsSettingsRaw\(cfg\.owner\)/g) ?? []).length, save.includes("(payloadLacksAutoTaskLabels(raw) || payloadLacksLabelAiWait(raw)) && !payloadLacksAlertSkipList(raw)")], [true, 2, true]);
      const view = readFileSync("src/features/huddle/components/ActionsView.tsx", "utf8");
      const fi = view.indexOf('data-testid="actions-label-ai-wait-field"');
      t("LTD-AC-A.9 UI: the minutes field sits right after 'Outlook labels that create a task', edits labelAiWaitMinutes (0..1440)", [fi > view.indexOf('data-testid="actions-autotask-labels-field"'), fi < view.indexOf("<p className={head}>Sources</p>"), view.includes("onChange({ ...settings, labelAiWaitMinutes: Math.max(0, Math.min(LABEL_AI_WAIT_MAX, n)) })"), view.includes("defaultValue={settings.labelAiWaitMinutes}")], [true, true, true, true]);
    }

    // ── 4b. Details on the creating pass ──
    {
      const w = dw();
      const r = await w.pass([lr("b1", { thread: thr(open({ proposalId: "pb1" })) })].map((x) => x), {});
      // (no P in the store -> label proposal with the to-do title, still one create)
      const rec = w.recs.get("mb:b1");
      t("LTD-AC-B.1 GUARD (CHANGED by VERIFY-1 #2, Q-2 always keep): one update_task, block byte-for-byte + blank line + journey's parser text, record created + detailsAttached", [w.calls.create, w.upd.length, w.upd[0]?.taskId, w.upd[0]?.description, rec?.outcome, rec?.done, rec?.detailsAttached, rec?.details, rec?.detailsAttempts, r.detailsAttached], [1, 1, "task-1", `${EXAMPLE}\n\nparser text`, "created", true, true, "attached", 1, 1]);
    }
    {
      // VERIFY-1 #2 (Q-2 always keep): journey's parser text holds the part of a long to-do journey moved OUT of the
      // title (create-task-core.ts:82-88). The creating pass reads it from JOURNEY and keeps it under the block.
      const PARSER = "Send Q4 widget order to the vendor by Friday.";
      const w = dw({ parserText: PARSER });
      await w.pass([lr("v2a", { thread: thr(open({ todo: "Send Q4 widget order" })) })]);
      const desc = w.upd[0]?.description ?? "";
      const k = CT.normalizeTaskTitle;
      t("LTD-V1-2a GUARD: creating pass writes block + blank line + journey's parser text, read from journey for the created id", [w.upd.length, desc, w.reads.length, w.reads[0]?.taskId], [1, `${blk({ aiNote: open().reason })}\n\n${PARSER}`, 1, "task-1"]);
      t("LTD-V1-2a rule 2 still matches a repeat long ask against the written description (P5)", CT.matchOpenTitle(k("Send Q4 widget order to the vendor by Friday"), new Set([k("Send Q4 widget order")]), new Map([[k("Send Q4 widget order"), desc]])), k("Send Q4 widget order"));
    }
    {
      // VERIFY-1 #2: journey's text cannot be read on the creating pass -> NOTHING written (never a block that drops
      // it); the task stays created, one details attempt is spent, and a later pass writes block + parser text.
      const recs = records();
      const store = memStore();
      const board: { id: string; title: string; description?: string | null }[] = [];
      const journey = new Map<string, string | null>();
      const w1 = dw({ recs, store, board, journey, readFails: true });
      const r1 = await w1.pass([lr("v2b", { thread: thr(open()) })]);
      const rec1 = structuredClone(w1.recs.get("mb:v2b"));
      const w2 = dw({ recs, store, board, journey });
      await w2.pass([lr("v2b", { thread: thr(open()) })], { detailsRows: [lr("v2b", { thread: thr(open()) })] });
      t("LTD-V1-2b GUARD: read fails on the creating pass -> 0 update calls, created/done, details failed 1/5, kind details_read_failed; next pass writes block + parser text", [w1.calls.create, w1.upd.length, rec1?.outcome, rec1?.done, rec1?.details, rec1?.detailsAttempts, r1.kinds["autotask:details_read_failed"], w2.calls.create, w2.upd.length, w2.upd[0]?.description.endsWith("\n\nparser text"), w2.recs.get("mb:v2b")?.detailsAttached], [1, 0, "created", true, "failed", 1, 1, 0, 1, true, true]);
      const w3 = dw({ readFails: "throw" });
      await w3.pass([lr("v2c", { thread: thr(open()) })]);
      t("LTD-V1-2c a THROWING read is the same: 0 update calls, details failed, creation kept", [w3.calls.create, w3.upd.length, w3.recs.get("mb:v2c")?.details, w3.recs.get("mb:v2c")?.outcome], [1, 0, "failed", "created"]);
      const w4 = dw({ noReader: true });
      await w4.pass([lr("v2d", { thread: thr(open()) })], { detailsRows: [] });
      t("LTD-V1-2d no journey reader wired -> the details step does not run (0 update calls), creation unchanged", [w4.calls.create, w4.upd.length, w4.recs.get("mb:v2d")?.outcome, w4.recs.get("mb:v2d")?.details ?? null], [1, 0, "created", null]);
    }
    {
      const w = dw();
      await w.pass([lr("b3", { thread: thr({ status: "none", todo: null, proposalId: null, reason: "No ask here." }) })]);
      const d = w.upd[0]?.description ?? "";
      t("LTD-AC-B.3 GUARD: verdict none -> no AI note; the four other lines are present", [d.includes("AI note"), ["From email (Outlook label: ", "Sender: ", "Subject: ", "Received: "].every((h) => d.split("\n").some((l) => l.startsWith(h)))], [false, true]);
      const wa = dw();
      await wa.pass([lr("b3a", { at: ago(120) })]);
      t("LTD-AC-B.3 no verdict (fallback) -> one write, no AI note line", [wa.upd.length, (wa.upd[0]?.description ?? "AI note").includes("AI note")], [1, false]);
    }
    {
      const w = dw();
      const row = { ...lr("b4", { thread: thr(open({ quote: "ZZQUOTESENTINEL" } as Partial<V>)) }), bodyText: "ZZBODYSENTINEL", quote: "ZZQUOTESENTINEL" } as LRow;
      await w.pass([row]);
      const all = JSON.stringify(w.upd);
      t("LTD-AC-B.4 GUARD: neither the body nor the quote reaches the block or any update arg", [w.upd.length, all.includes("ZZBODYSENTINEL"), all.includes("ZZQUOTESENTINEL")], [1, false, false]);
    }
    {
      const w = dw({ createTaskId: null });
      await w.pass([lr("b5", { at: ago(120) })]);
      const rec = w.recs.get("mb:b5");
      await w.pass([], { detailsRows: [lr("b5")] });
      t("LTD-AC-B.5 / E-22 GUARD: taskId null -> 0 update calls, outcome created, terminal no_task_id, never retried", [w.upd.length, rec?.outcome, rec?.details, LT.detailsIsTerminal(rec), w.calls.create], [0, "created", "no_task_id", true, 1]);
    }
    for (const mode of [true, "throw"] as const) {
      const recs = records();
      const store = memStore();
      const board: { id: string; title: string; description?: string | null }[] = [];
      const w1 = dw({ recs, store, board, updFails: mode });
      await w1.pass([lr("b6", { at: ago(120) })]);
      const rec = recs.get("mb:b6");
      const p = [...store.rows.values()][0];
      const w2 = dw({ recs, store, board });
      await w2.pass([lr("b6", { at: ago(120) })], { detailsRows: [lr("b6")] });
      t(`LTD-AC-B.6 / E-23 GUARD: update ${mode === true ? "returns ok:false" : "throws"} -> task kept, proposal approved with its task id, record created/done, 1 details attempt; next pass (restart) retries the details only`, [w1.calls.create + w2.calls.create, p?.state, p?.taskId, rec?.outcome, rec?.done, rec?.detailsAttached ?? false, rec?.detailsAttempts, rec?.details, w2.upd.length, recs.get("mb:b6")?.detailsAttached], [1, "approved", "task-1", "created", true, false, 1, "failed", 1, true]);
    }
    {
      const recs = records();
      const store = memStore();
      const board: { id: string; title: string; description?: string | null }[] = [];
      let updates = 0;
      for (let i = 0; i < 7; i++) {
        const w = dw({ recs, store, board, updFails: true });
        await w.pass([lr("b7", { at: ago(120) })], { detailsRows: [lr("b7")] });
        updates += w.upd.length;
      }
      const rec = recs.get("mb:b7");
      t("LTD-AC-B.7 GUARD: always failing -> 5 details writes over 7 passes (with restarts), then gave up; creation once", [updates, rec?.detailsAttempts, rec?.detailsGaveUp, rec?.details, rec?.outcome, store.rows.size], [5, 5, true, "gave_up", "created", 1]);
    }
    {
      const w = dw({ saveThrowsOn: (r) => r.details === "attempting" });
      const r = await w.pass([lr("b8", { at: ago(120) })]);
      t("LTD-AC-B.8 the details attempt cannot be recorded -> 0 update calls; the record still says created (retryable)", [w.upd.length, w.recs.get("mb:b8")?.outcome, w.recs.get("mb:b8")?.details, r.kinds["autotask:details_record_failed"]], [0, "created", "pending", 1]);
    }

    // ── Retry / back-fill step (AC-B.9..B.12, B.19, B.20, C.2..C.7) ──
    const retryWorld = async (o: { taskId?: string | null; inBoard?: boolean; desc?: string | null; rec?: Rec; boardFails?: boolean; categories?: unknown; purged?: boolean; verdict?: V | null; updFails?: boolean; journeyDesc?: string | null; readFails?: boolean | "throw" } = {}) => {
      const store = memStore();
      const taskId = o.taskId === undefined ? "T1" : o.taskId;
      await seedApproved(store, "pr", "Synthetic widget order", "mb:r", taskId);
      const board = o.inBoard === false ? [] : [{ id: "T1", title: "Synthetic widget order", description: o.desc === undefined ? "" : o.desc }];
      const recs = records();
      recs.set("mb:r", o.rec ?? oldRec("pr"));
      // VERIFY-1 #3: journey (canonical) may differ from the mirror board; by default they agree.
      const journey = new Map<string, string | null>(o.journeyDesc !== undefined ? [["T1", o.journeyDesc]] : board.map((x) => [x.id, x.description ?? null] as [string, string | null]));
      const w = dw({ store, recs, board, boardFails: o.boardFails, updFails: o.updFails, journey, readFails: o.readFails });
      const row = lr("r", { categories: o.categories ?? SEED, purged: o.purged, ...(o.verdict !== undefined ? { thread: thr(o.verdict) } : {}) });
      const r = await w.pass([], { detailsRows: [row] });
      return { w, r, rec: recs.get("mb:r"), row, store };
    };
    {
      const a = await retryWorld({ desc: "" });
      t("LTD-AC-C.2 GUARD: a pre-existing created record, still labelled, T open -> one update (block, no AI note), detailsAttached", [a.w.upd.length, a.w.upd[0]?.taskId, a.w.upd[0]?.description === blk({ receivedAt: "2026-11-30T14:05:00Z" }), a.rec?.detailsAttached, a.rec?.label], [1, "T1", true, true, "Action Needed"]);
      t("LTD-AC-C.3 GUARD: the back-fill creates nothing: createTask 0, no proposal written, proposal unchanged", [a.w.calls.create, a.store.rows.size, [...a.store.rows.values()][0]?.state, [...a.store.rows.values()][0]?.taskId, [...a.store.rows.values()][0]?.title], [0, 1, "approved", "T1", "Synthetic widget order"]);
      const b = await retryWorld({ desc: "call first" });
      t("LTD-AC-B.12 / E-31 GUARD: owner text on the task -> block + blank line + his text byte-for-byte", b.w.upd[0]?.description, `${blk()}\n\ncall first`);
      // VERIFY-1 #3: the mirror missed the owner's newer edit. The write is based on journey's CURRENT text, never the mirror's.
      const m = await retryWorld({ desc: "call first", journeyDesc: "call first, then email Pat" });
      t("LTD-V1-3a GUARD: mirror 'call first', journey 'call first, then email Pat' -> block + journey's text; the read used the task id", [m.w.upd.length, m.w.upd[0]?.description, m.w.reads[0]?.taskId, m.w.reads[0]?.title, m.rec?.detailsAttached], [1, `${blk()}\n\ncall first, then email Pat`, "T1", "Synthetic widget order", true]);
      const rf = await retryWorld({ desc: "call first", readFails: true });
      const rt = await retryWorld({ desc: "call first", readFails: "throw" });
      t("LTD-V1-3b GUARD: journey unreadable this pass -> 0 writes (never the mirror text), kind details_read_failed, one attempt spent, not attached", [rf.w.upd.length, rf.r.kinds["autotask:details_read_failed"], rf.rec?.detailsAttempts, rf.rec?.details, rf.rec?.detailsAttached ?? false, rt.w.upd.length, rt.rec?.details], [0, 1, 1, "failed", false, 0, "failed"]);
      const jm = await retryWorld({ desc: "call first", journeyDesc: `${blk()}\n\ncall first` });
      t("LTD-V1-3c journey's text already starts with the block (mirror lags a successful write) -> 0 writes, recorded attached", [jm.w.upd.length, jm.rec?.detailsAttached, jm.r.kinds["autotask:details_already_attached"]], [0, true, 1]);
      const c = await retryWorld({ inBoard: false });
      t("LTD-AC-B.9 / AC-C.4 / E-28 / E-29 GUARD: T not in the open read -> 0 writes, terminal not_open", [c.w.upd.length, c.rec?.details, LT.detailsIsTerminal(c.rec), c.r.kinds["autotask:details_not_open"]], [0, "not_open", true, 1]);
      // ... and it stays skipped even if the task is reopened later (terminal).
      const reopened = dw({ store: c.store, recs: new Map([["mb:r", c.rec!]]), board: [{ id: "T1", title: "Synthetic widget order", description: "" }] });
      await reopened.pass([], { detailsRows: [c.row] });
      t("LTD-AC-B.9 not_open is for good: the task reopened -> still 0 writes", reopened.upd.length, 0);
      const d = await retryWorld({ boardFails: true });
      t("LTD-AC-B.9 board read failed -> 0 details writes, nothing charged, record untouched", [d.w.upd.length, JSON.stringify(d.rec) === JSON.stringify(oldRec("pr")), d.r.kinds["autotask:details_board_read_failed"]], [0, true, 1]);
      const e = await retryWorld({ desc: `${blk()}\n\nolder text` });
      t("LTD-AC-B.11 / E-32 the description already starts with the marker -> 0 writes, detailsAttached", [e.w.upd.length, e.rec?.detailsAttached, e.rec?.details], [0, true, "attached"]);
      const f = await retryWorld({ taskId: null });
      t("LTD-AC-C.5 the proposal has no task id -> 0 writes, terminal no_task_id (never matched by title)", [f.w.upd.length, f.rec?.details], [0, "no_task_id"]);
      const g = await retryWorld({ purged: true });
      t("LTD-AC-B.20 / E-35 content purged -> 0 writes, terminal unavailable", [g.w.upd.length, g.rec?.details, g.r.kinds["autotask:details_unavailable"]], [0, "unavailable", 1]);
      const h = await retryWorld({ categories: [] });
      t("LTD-SCOPE GUARD (owner 2026-11-30): a pre-existing record whose email no longer carries a configured label -> not touched (0 writes, no record write)", [h.w.upd.length, h.w.calls.save, JSON.stringify(h.rec) === JSON.stringify(oldRec("pr"))], [0, 0, true]);
      const i = await retryWorld({ categories: [], rec: { ...oldRec("pr"), details: "failed", detailsAttempts: 1, label: "Action Needed" } });
      t("LTD-AC-B.19 / E-24 GUARD: a record whose creating pass started the details step -> still attached after the label is removed", [i.w.upd.length, i.rec?.detailsAttached, i.w.upd[0]?.description.split("\n")[0]], [1, true, "From email (Outlook label: Action Needed)"]);
      const j = await retryWorld({ verdict: open() });
      const k = await retryWorld({ verdict: { status: "none", todo: null, proposalId: null, reason: "No ask." } });
      t("LTD-AC-C.7 the back-fill AI note comes from the CURRENT open verdict only", [j.w.upd[0]?.description.includes("AI note: The sender asks"), k.w.upd[0]?.description.includes("AI note")], [true, false]);
      const blocked = await retryWorld({ desc: null });
      t("LTD-E-30 a BLOCKED task is in the open read (includeBlocked) -> written", blocked.w.upd.length, 1);
    }
    {
      // AC-B.10 / E-25: attached -> 3 more passes, a restart, label removed then re-added, re-ingest -> still 1 write.
      const recs = records();
      const store = memStore();
      const board: { id: string; title: string; description?: string | null }[] = [];
      let n = 0;
      for (const cats of [SEED, SEED, [], SEED, SEED]) {
        const w = dw({ recs, store, board, mirrorLag: true });
        await w.pass(cats.length ? [lr("b10", { categories: cats, at: ago(120) })] : [], { detailsRows: [lr("b10", { categories: cats })] });
        n += w.upd.length;
      }
      t("LTD-AC-B.10 GUARD: details written once across passes, a restart and a label remove / re-add, with the board not yet showing the write (mirror lag)", [n, recs.get("mb:b10")?.detailsAttached, store.rows.size], [1, true, 1]);
    }
    {
      // AC-B.14: alreadyOnBoard / meta guard -> no details write.
      const w = dw({ board: [{ id: "t-9", title: "Q4 widget order" }] });
      await w.pass([lr("b14", { at: ago(120) })]);
      const wm = dw();
      await wm.pass([lr("b14m", { at: ago(120) })], { metaGuard: () => ({ owner: "x", ownerName: "X", reason: "synthetic" }) as never });
      t("LTD-AC-B.14 the task was not created by this pass (already on board, meta guard) -> 0 update calls", [w.recs.get("mb:b14")?.outcome, w.upd.length, wm.recs.get("mb:b14m")?.outcome, wm.upd.length], ["on_board", 0, "meta_guard", 0]);
    }
    {
      // E-26 / E-27: one conversation, two labelled emails -> 1 task, ONE details write describing A.
      const w = dw();
      await w.pass([lr("A", { threadId: "c26", subject: "Order A", at: ago(200) }), lr("C", { threadId: "c26", subject: "Reply C", at: ago(100) })]);
      t("LTD-E-26 one conversation, A and C labelled in one pass -> 1 task, C decided, ONE write describing A", [w.calls.create, w.recs.get("mb:C")?.outcome, w.upd.length, line(w.upd[0]?.description ?? "", "Subject: ")], [1, "decided", 1, "Subject: Order A"]);
      const w2 = dw({ recs: w.recs, store: w.store, board: w.board });
      await w2.pass([lr("A", { threadId: "c26" }), lr("C2", { threadId: "c26", subject: "Later reply", at: ago(90) })], { priorConversations: [{ threadId: "c26", proposalId: w.recs.get("mb:A")!.proposalId! }], detailsRows: [lr("A", { threadId: "c26" }), lr("C", { threadId: "c26" })] });
      t("LTD-E-27 a later labelled reply -> decided, 0 writes", [w2.recs.get("mb:C2")?.outcome, w2.upd.length, w2.calls.create], ["decided", 0, 0]);
    }
    {
      // VERIFY-2 #1 (Q-5 / AC-B.14): the loop-1 scope addition that back-filled `decided` emails is WITHDRAWN. A decided
      // record's approved proposal may have LINKED the owner's pre-existing task, which no stored field tells apart from
      // a task the approval created. So a `decided` (or `on_board`) record is never selected, read or written, whatever
      // its proposal's state. Synthetic: 3 emails -> 1 approved proposal -> 1 open journey task.
      const decidedRec = (pid: string, o: Partial<Rec> = {}): Rec => ({ proposalId: pid, attempts: 0, done: true, outcome: "decided", ...o });
      const handWorld = async (o: { state?: "approved" | "dismissed" | "completed" | "delegated"; inBoard?: boolean; recs?: Map<string, Rec>; journeyDesc?: string } = {}) => {
        const store = memStore();
        await seedApproved(store, "pH", "Synthetic hand-approved order", "mb:h1", "TH");
        if (o.state && o.state !== "approved") await store.decide(OWNS, "pH", o.state);
        const board = o.inBoard === false ? [] : [{ id: "TH", title: "Synthetic hand-approved order", description: o.journeyDesc ?? "owner text" }];
        const recs = o.recs ?? new Map<string, Rec>([["mb:h1", decidedRec("pH")], ["mb:h2", decidedRec("pH")], ["mb:h3", decidedRec("pH")]]);
        return { store, board, recs };
      };
      const hrows = () => [
        lr("h1", { subject: "Hand order one", receivedAt: "2026-11-30T14:05:00Z" }),
        lr("h2", { subject: "Hand order two", receivedAt: "2026-11-30T13:00:00Z" }),
        lr("h3", { subject: "Hand order three", receivedAt: "2026-11-30T15:00:00Z" }),
      ];
      {
        const h = await handWorld();
        const before = JSON.stringify([...h.recs.entries()]);
        const w1 = dw({ store: h.store, recs: h.recs, board: h.board });
        await w1.pass([], { detailsRows: hrows() });
        const w2 = dw({ store: h.store, recs: h.recs, board: h.board });
        await w2.pass([], { detailsRows: hrows() });
        t("LTD-V2-1a GUARD: 3 decided emails on an APPROVED proposal with an open task -> 0 writes, 0 journey reads, 0 record writes, over two passes", [w1.upd.length + w2.upd.length, w1.reads.length + w2.reads.length, w1.calls.save + w2.calls.save, JSON.stringify([...h.recs.entries()]) === before], [0, 0, 0, true]);
        t("LTD-V2-1a detailsCandidate: decided (with a proposal, labelled, never started) and on_board are never candidates; created is", [LT.detailsCandidate({ record: decidedRec("pH"), categories: ["Action Needed"] }, SEED), LT.detailsCandidate({ record: { ...decidedRec("pH"), outcome: "on_board" }, categories: ["Action Needed"] }, SEED), LT.detailsCandidate({ record: decidedRec("pH", { details: "failed", detailsAttempts: 1 }), categories: ["Action Needed"] }, SEED), LT.detailsCandidate({ record: oldRec("pH"), categories: ["Action Needed"] }, SEED)], [false, false, false, true]);
      }
      {
        const out: unknown[] = [];
        for (const state of ["dismissed", "completed", "delegated"] as const) {
          const h = await handWorld({ state });
          const w = dw({ store: h.store, recs: h.recs, board: h.board });
          await w.pass([], { detailsRows: hrows() });
          out.push([state, w.upd.length, w.reads.length, w.calls.save]);
        }
        t("LTD-V2-1b decided email whose proposal is dismissed / completed / delegated -> 0 writes, 0 journey reads, 0 record writes", out, [["dismissed", 0, 0, 0], ["completed", 0, 0, 0], ["delegated", 0, 0, 0]]);
      }
      {
        const ob = await handWorld({ recs: new Map([["mb:h1", { proposalId: "pH", attempts: 0, done: true, outcome: "on_board" } as Rec]]) });
        const wob = dw({ store: ob.store, recs: ob.recs, board: ob.board });
        await wob.pass([], { detailsRows: [hrows()[0]] });
        t("LTD-V2-1c on_board (pre-existing task, Q-5) -> never touched", [wob.upd.length, wob.reads.length, wob.calls.save], [0, 0, 0]);
      }
      {
        // A created record and a decided email on the SAME task: only the creating email's record is acted on.
        const h = await handWorld({ recs: new Map<string, Rec>([["mb:h3", { ...oldRec("pH"), details: "failed", detailsAttempts: 1, label: "Action Needed" }], ["mb:h2", decidedRec("pH")]]) });
        const w = dw({ store: h.store, recs: h.recs, board: h.board });
        await w.pass([], { detailsRows: [hrows()[1], hrows()[2]] });
        t("LTD-V2-1d created + decided on one task -> 1 write, describing the email that CREATED it; the decided record untouched", [w.upd.length, line(w.upd[0]?.description ?? "", "Subject: "), JSON.stringify(h.recs.get("mb:h2"))], [1, "Subject: Hand order three", JSON.stringify(decidedRec("pH"))]);
      }
      {
        // Verifier P1 (fully automatic, no hand approval): the owner's OWN task "Invoice question" is on the board.
        // Labelled A and its labelled reply B (same conversation) in ONE pass: A links the owner's task (on_board), B is
        // recorded `decided` on A's proposal, which is `approved` with taskId OWN-1. The next pass must write nothing.
        const board = [{ id: "OWN-1", title: "Invoice question", description: "my own notes" }];
        const w = dw({ board, aiWait: null });
        const A = lr("p1a", { threadId: "c-p1", subject: "Invoice question", at: ago(200), receivedAt: ago(200) });
        const B = lr("p1b", { threadId: "c-p1", subject: "Invoice question", at: ago(100), receivedAt: ago(100) });
        await w.pass([A, B]);
        const pA = w.recs.get("mb:p1a"), pB = w.recs.get("mb:p1b");
        const [prop] = pB?.proposalId ? await w.store.getMany(OWNS, [pB.proposalId]) : [];
        await w.pass([A, B], { detailsRows: [A, B] });
        t("LTD-V2-P1 GUARD: A on_board + reply B decided on the proposal that LINKED the owner's task -> next pass 0 writes, 0 journey reads; OWN-1 keeps its own text", [pA?.outcome, pB?.outcome, prop?.state, prop?.taskId, w.calls.create, w.upd.length, w.reads.length, w.journey.get("OWN-1")], ["on_board", "decided", "approved", "OWN-1", 0, 0, 0, "my own notes"]);
      }
      {
        // Verifier P1b: same, B arrives in a LATER pass (cross-pass sibling).
        const board = [{ id: "OWN-1", title: "Invoice question", description: "my own notes" }];
        const w = dw({ board, aiWait: null });
        const A = lr("q1a", { threadId: "c-p1b", subject: "Invoice question", at: ago(200), receivedAt: ago(200) });
        const B = lr("q1b", { threadId: "c-p1b", subject: "Invoice question", at: ago(100), receivedAt: ago(100) });
        await w.pass([A]);
        await w.pass([A, B]);
        await w.pass([A, B], { detailsRows: [A, B] });
        t("LTD-V2-P1b GUARD: B decided in a later pass on the linked proposal -> 0 writes, 0 journey reads", [w.recs.get("mb:q1a")?.outcome, w.recs.get("mb:q1b")?.outcome, w.upd.length, w.reads.length, w.journey.get("OWN-1")], ["on_board", "decided", 0, 0, "my own notes"]);
      }
      {
        // Verifier P2: hand-approved in Actions while the owner's same-title task OWN-2 was on the board
        // (engine skip -> finishApprove(pid, "OWN-2")); the labelled email is recorded decided.
        const store = memStore();
        await seedApproved(store, "p-hand", "Renew parking permit", "mb:p2h", "OWN-2");
        const recs = new Map<string, Rec>([["mb:p2h", decidedRec("p-hand")]]);
        const w = dw({ store, recs, board: [{ id: "OWN-2", title: "Renew parking permit", description: "owner wrote this" }], aiWait: null });
        const H = lr("p2h", { threadId: "c-p2", subject: "Renew parking permit" });
        await w.pass([H], { detailsRows: [H] });
        t("LTD-V2-P2 GUARD: decided email on a hand-approved proposal that LINKED the owner's task -> 0 writes, 0 journey reads, 0 record writes", [w.upd.length, w.reads.length, w.calls.save, w.journey.get("OWN-2")], [0, 0, 0, "owner wrote this"]);
      }
    }
    {
      // VERIFY-2 #2: ONE block per task, for good. (a) a block ANYWHERE in journey's (or the mirror's) current text stops
      // the write, not only a block on line 1; (b) once ANY record of a task is attached, no other record ever writes
      // into that task again, even after the owner removed the block.
      const B0 = blk();
      t("LTD-V2-2 containsEmailDetails: top / below an owner line / middle / CRLF -> true; none / a marker line without the closing ) -> false", [DB.containsEmailDetails(`${B0}\n\nx`), DB.containsEmailDetails(`Owner line\n${B0}\n\nx`), DB.containsEmailDetails(`a\n\n${B0}\n\nb`), DB.containsEmailDetails(`Owner\r\n${B0.replace(/\n/g, "\r\n")}`), DB.containsEmailDetails("plain owner text"), DB.containsEmailDetails("From email (Outlook label: half"), DB.containsEmailDetails(null)], [true, true, true, true, false, false, false]);
      {
        // (a) journey's text: owner line ABOVE the block; the mirror lags (no block). A retry of the SAME record.
        const store = memStore();
        await seedApproved(store, "pA2", "Ship sample kit", "mb:a2", "TA");
        const recs = new Map<string, Rec>([["mb:a2", { ...oldRec("pA2"), details: "failed", detailsAttempts: 1, label: "Action Needed" }]]);
        const journey = new Map<string, string | null>([["TA", `Owner line on top\n${B0}\n\nparser text`]]);
        const w = dw({ store, recs, board: [{ id: "TA", title: "Ship sample kit", description: "parser text" }], journey });
        await w.pass([], { detailsRows: [lr("a2")] });
        t("LTD-V2-2a GUARD: journey's text holds the block BELOW an owner line -> 0 writes, recorded attached", [w.upd.length, w.recs.get("mb:a2")?.details, w.recs.get("mb:a2")?.detailsAttached], [0, "attached", true]);
        const w2 = dw({ store, recs: new Map<string, Rec>([["mb:a2", { ...oldRec("pA2"), details: "failed", detailsAttempts: 1, label: "Action Needed" }]]), board: [{ id: "TA", title: "Ship sample kit", description: `Owner line on top\n${B0}\n\nparser text` }] });
        await w2.pass([], { detailsRows: [lr("a2")] });
        t("LTD-V2-2a' the MIRROR's text holds the block below an owner line -> 0 writes, 0 journey reads, recorded attached", [w2.upd.length, w2.reads.length, w2.recs.get("mb:a2")?.details], [0, 0, "attached"]);
      }
      // (b) two `created` records on ONE task id: x1 attached, the owner then DELETED the block; x2 never ran its step.
      const twoOnOne = async () => {
        const store = memStore();
        await seedApproved(store, "pX", "Ship sample kit", "mb:x1", "TX");
        await seedApproved(store, "pY", "Ship sample kit again", "mb:x2", "TX");
        const recs = new Map<string, Rec>([
          ["mb:x1", { ...oldRec("pX"), details: "attached", detailsAttached: true, detailsAttempts: 1, label: "Action Needed" }],
          ["mb:x2", oldRec("pY")],
        ]);
        return { store, recs, board: [{ id: "TX", title: "Ship sample kit", description: "parser text" }] };
      };
      {
        const h = await twoOnOne();
        const w = dw(h);
        await w.pass([], { detailsRows: [lr("x2")], attachedProposalIds: ["pX"] });
        const w2 = dw({ ...h });
        await w2.pass([], { detailsRows: [lr("x2")], attachedProposalIds: ["pX"] });
        t("LTD-V2-2b GUARD: the task's block was attached by another record and the owner removed it -> 0 writes, 0 journey reads, terminal task_has_block, never later", [w.upd.length + w2.upd.length, w.reads.length, h.recs.get("mb:x2")?.details, LT.detailsIsTerminal(h.recs.get("mb:x2")), w.journey.get("TX")], [0, 0, "task_has_block", true, "parser text"]);
      }
      {
        const h = await twoOnOne();
        const before = JSON.stringify(h.recs.get("mb:x2"));
        const w = dw(h);
        await w.pass([], { detailsRows: [lr("x2")], attachedProposalIds: null });
        t("LTD-V2-2c GUARD: the attached list could not be read (null) -> 0 writes, 0 journey reads, the record untouched (retried next pass)", [w.upd.length, w.reads.length, JSON.stringify(h.recs.get("mb:x2")) === before], [0, 0, true]);
      }
      {
        // The creating pass: journey hands back the id of a task another record already attached.
        const store = memStore();
        await seedApproved(store, "pX", "Ship sample kit", "mb:x1", "TX");
        const w = dw({ store, board: [{ id: "TX", title: "Ship sample kit", description: "parser text" }], createTaskId: "TX", aiWait: null });
        const r = await w.pass([lr("n1", { subject: "Another synthetic order" })], { attachedProposalIds: ["pX"] });
        t("LTD-V2-2d GUARD: creating pass, the new task id is already attached by another record -> created, 0 writes, terminal task_has_block", [r.created, w.upd.length, w.recs.get("mb:n1")?.outcome, w.recs.get("mb:n1")?.details], [1, 0, "created", "task_has_block"]);
      }
      {
        // Verifier P3 / P4 end to end: A created + attached; the owner writes ABOVE the block (P3) / DELETES it (P4);
        // a labelled reply B arrives; then a details pass over both. Never a second write.
        for (const mode of ["above", "deleted"] as const) {
          const w = dw({ aiWait: null });
          const A = lr(`p3a-${mode}`, { threadId: `c-p3-${mode}`, subject: "Ship sample kit", at: ago(200), receivedAt: ago(200) });
          const B = lr(`p3b-${mode}`, { threadId: `c-p3-${mode}`, subject: "Ship sample kit", at: ago(100), receivedAt: ago(100) });
          await w.pass([A]);
          const tid = w.upd[0]?.taskId ?? "";
          const cur = w.journey.get(tid) ?? "";
          const edited = mode === "above" ? `Owner line on top\n${cur}` : "parser text";
          w.journey.set(tid, edited);
          const bt = w.board.find((x) => x.id === tid);
          if (bt) bt.description = edited;
          await w.pass([A, B]);
          await w.pass([A, B], { detailsRows: [A, B], attachedProposalIds: [w.recs.get(`mb:p3a-${mode}`)?.proposalId ?? ""] });
          const fin = w.journey.get(tid) ?? "";
          t(`LTD-V2-P${mode === "above" ? 3 : 4} GUARD: owner ${mode === "above" ? "wrote above" : "deleted"} the block, labelled reply B -> 1 write in total, ${mode === "above" ? "1 marker line" : "the block stays deleted"}`, [w.upd.length, fin.split("\n").filter((l) => l.startsWith("From email (Outlook label: ")).length], [1, mode === "above" ? 1 : 0]);
        }
      }
    }
    {
      // AC-B.17 / AC-C.6 / AC-P.2: 13 back-fills share the per-pass cap and the ONE board read; the rest next pass.
      const store = memStore();
      const recs = records();
      const board: { id: string; title: string; description?: string | null }[] = [];
      const drows: LRow[] = [];
      for (let i = 0; i < 13; i++) {
        await seedApproved(store, `pc${i}`, `Synthetic order ${i}`, `mb:c${i}`, `TC${i}`);
        board.push({ id: `TC${i}`, title: `Synthetic order ${i}`, description: "parser text" });
        recs.set(`mb:c${i}`, oldRec(`pc${i}`));
        drows.push(lr(`c${i}`));
      }
      const w1 = dw({ store, recs, board });
      const r1 = await w1.pass([lr("new1", { at: ago(120), subject: "Brand new order" })], { detailsRows: drows });
      const w2 = dw({ store, recs, board });
      await w2.pass([], { detailsRows: drows });
      const w3 = dw({ store, recs, board });
      await w3.pass([], { detailsRows: drows });
      const ids = [...w1.upd, ...w2.upd].map((u) => u.taskId);
      t("LTD-AC-C.6 / AC-B.17 GUARD: 1 create + 13 back-fills -> 10 writes in pass 1 (shared cap), the rest in pass 2, no double write", [w1.calls.create, w1.upd.length, w2.upd.length, w3.upd.length, new Set(ids).size, ids.length, r1.kinds["autotask:details_deferred"]], [1, 10, 4, 0, 14, 14, 4]);
      t("LTD-AC-P.2 GUARD: ONE board read per pass, creation and details sharing it", [w1.calls.board, w2.calls.board], [1, 1]);
      t("LTD-AC-C.2 the back-fill keeps journey's existing text below the block", w2.upd.at(-1)?.description.endsWith("\n\nparser text"), true);
      const wd = dw({ store: memStore(), recs: new Map([["mb:c0", oldRec("pc0")]]), board });
      await seedApproved(wd.store, "pc0", "Synthetic order 0", "mb:c0", "TC0");
      const rd = await wd.pass([], { detailsRows: [lr("c0")], nowMs: () => 200, deadlineMs: 100 });
      t("LTD-AC-B.17 past the deadline -> no details write starts; deferred, nothing charged", [wd.upd.length, wd.recs.get("mb:c0")?.detailsAttempts ?? 0, rd.kinds["autotask:details_deferred"]], [0, 0, 1]);
    }
    {
      // AC-B.13: the block never widens what the duplicate screen swallows.
      const k = CT.normalizeTaskTitle;
      const titles = new Set([k("Reply to vendor")]);
      const blockDesc = blk({ from: { name: "Sam Widget", address: "sam@example.test" }, subject: "Reply to vendor about invoice", aiNote: "Reply to vendor Sam about the invoice." });
      const withBlock = new Map([[k("Reply to vendor"), blockDesc]]);
      const empty = new Map([[k("Reply to vendor"), ""]]);
      const decide = (title: string, d: Map<string, string>) => CT.matchOpenTitle(k(title), titles, d);
      t("LTD-AC-B.13 GUARD: a details block in the description decides exactly like an empty one", [decide("Reply to vendor Sam", withBlock), decide("Reply to vendor about invoice", withBlock), decide("Reply to vendor Sam", empty), decide("Reply to vendor", withBlock)], [null, null, null, k("Reply to vendor")]);
      t("LTD-AC-B.13 text after the block's blank line is read as today", decide("Reply to vendor invoice", new Map([[k("Reply to vendor"), `${blockDesc}\n\nAsk about the invoice total`]])), k("Reply to vendor"));
      // VERIFY-1 #4 (report P4): the block is removed WHEREVER it sits; every word of the owner's is kept for rule 2.
      const OWNER = "Ask about the invoice total";
      const top0 = `${blockDesc}\n${OWNER}`; // no blank line after the block
      const above = `${OWNER}\n\n${blockDesc}`; // owner text ABOVE the block
      const middle = `Call first\n\n${blockDesc}\n\n${OWNER}`;
      const noNote = `${blk({ from: { name: "Sam Widget", address: "sam@example.test" }, subject: "Reply to vendor about invoice" })}\n${OWNER}`;
      t("LTD-V1-4a GUARD strip: block at the top with NO blank line, ABOVE-owner, MIDDLE, no-AI-note block -> only the owner's text remains", [DB.stripEmailDetailsBlock(top0), DB.stripEmailDetailsBlock(above), DB.stripEmailDetailsBlock(middle), DB.stripEmailDetailsBlock(noNote)], [OWNER, OWNER, `Call first\n\n${OWNER}`, OWNER]);
      t("LTD-V1-4b strip keeps owner text: a lone marker-looking owner line (no Sender/Subject/Received under it) stays; no block -> byte-for-byte; CRLF block mid-text removed", [DB.stripEmailDetailsBlock("From email (Outlook label: X)\nmy note"), DB.stripEmailDetailsBlock("  call first\t"), DB.stripEmailDetailsBlock(`note\r\n${blockDesc.replace(/\n/g, "\r\n")}\r\nmore`)], ["From email (Outlook label: X)\nmy note", "  call first\t", "note\nmore"]);
      t("LTD-V1-4c GUARD rule 2: owner text ABOVE the block -> block words never swallow a different task (P4c), the owner's words still do", [decide("Reply to vendor Sam Widget invoice", new Map([[k("Reply to vendor"), above]])), decide("Reply to vendor Sam Widget invoice", new Map([[k("Reply to vendor"), OWNER]])), decide("Reply to vendor invoice", new Map([[k("Reply to vendor"), above]]))], [null, null, k("Reply to vendor")]);
      t("LTD-V1-4d GUARD rule 2: owner text directly under the block (no blank line) and in the MIDDLE case is read", [decide("Reply to vendor invoice", new Map([[k("Reply to vendor"), top0]])), decide("Reply to vendor invoice total", new Map([[k("Reply to vendor"), middle]])), decide("Reply to vendor Sam", new Map([[k("Reply to vendor"), middle]]))], [k("Reply to vendor"), k("Reply to vendor"), null]);
    }

    // ── AC-B.2 / B.15 / B.16 / D.3: the one write, its args, its callers (source contract) ──
    {
      const ps = readFileSync("src/features/huddle/lib/proposals/proposals.server.ts", "utf8");
      const writer = ps.slice(ps.indexOf("export function taskDescriptionWriterFor("));
      const approveDeps = ps.slice(ps.indexOf("export function approveDepsFor("), ps.indexOf("/** AC-actions-label-task-details section 4 (AC-B.1"));
      const act = ps.slice(ps.indexOf("export async function actOnProposal("), ps.indexOf("export function approveDepsFor("));
      const eng = readFileSync("src/features/huddle/lib/proposals/engine.ts", "utf8");
      const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      const lt = noComments(readFileSync("src/features/huddle/lib/actions/label-autotask.ts", "utf8"));
      const db = readFileSync("src/features/huddle/lib/actions/email-details-block.ts", "utf8");
      t("LTD-AC-B.1 / AC-B.2 GUARD: the writer sends update_task with EXACTLY {task_id, description}", [writer.includes('toolName: "update_task"'), writer.includes("args: { task_id: taskId, description },"), /status|title|tags|assigned_agent|due_date|priority/.test(writer.slice(writer.indexOf("args:"), writer.indexOf("caller:")))], [true, true, false]);
      t("LTD-AC-B.15 GUARD: manual approve unchanged -- approveDepsFor / actOnProposal / approveProposal make no update_task call", [/update_task|taskDescriptionWriterFor|updateTaskDescription/.test(approveDeps), /taskDescriptionWriterFor|updateTaskDescription/.test(act), /update_task|updateTaskDescription/.test(eng)], [false, false, false]);
      t("LTD-AC-B.16 the pure pass reaches journey only through the injected writer (no invokeJourneyTool, no SQL, no other tool)", [/invokeJourneyTool|quick_create_task|update_task|getSharedPool|INSERT|UPDATE /.test(lt), /import /.test(db)], [false, false]);
      t("LTD-AC-D.3 the writer never returns or logs journey's error / output", [/r\.error|r\.output|console\./.test(writer.slice(0, writer.indexOf("\n}\n")))], [false]);
      // VERIFY-1 #2 / #3: the journey reader (read-only get_tasks title search, never the mirror), kept out of the manual path.
      const reader = ps.slice(ps.indexOf("export function taskDescriptionReaderFor("));
      const readerBody = reader.slice(0, reader.indexOf("\n}\n"));
      t("LTD-V1-2 reader: journey get_tasks with args {query} only, no mirror / SQL read, never logs, not in approveDepsFor / actOnProposal", [readerBody.includes('toolName: "get_tasks"'), readerBody.includes("args: { query: query.slice(0, 160) },"), /getTasksForUser|getSharedPool|journey_tasks|console\./.test(readerBody), /taskDescriptionReaderFor|get_tasks/.test(approveDeps), /taskDescriptionReaderFor|readTaskDescription/.test(act)], [true, true, false, false, false]);
      const PS = await import("../src/features/huddle/lib/proposals/proposals.server");
      const out = JSON.stringify({ tasks: [{ id: "T1", description: "journey text" }, { id: "T2", description: null }, { id: "T3" }], count: 3 });
      t("LTD-V1-2 taskDescriptionFromGetTasks: found -> its text; found with none -> null description; absent id / bad JSON / no tasks -> null (unreadable)", [PS.taskDescriptionFromGetTasks(out, "T1"), PS.taskDescriptionFromGetTasks(out, "T2"), PS.taskDescriptionFromGetTasks(out, "T3"), PS.taskDescriptionFromGetTasks(out, "T9"), PS.taskDescriptionFromGetTasks("not json", "T1"), PS.taskDescriptionFromGetTasks("null", "T1"), PS.taskDescriptionFromGetTasks("{}", "T1")], [{ description: "journey text" }, { description: null }, { description: null }, null, null, null, null]);
      t("LTD-AC-D.4 no console line in the label modules", [/console\./.test(lt), /console\./.test(db)], [false, false]);
      const srv = readFileSync("src/features/huddle/lib/actions/actions.server.ts", "utf8");
      const hb = srv.slice(srv.indexOf("export function runActionsClassify("), srv.indexOf("export async function classifyDepsFor("));
      t("LTD-AC-P.3 one usedTodayFor read per heartbeat, shared by the label pass and the classify pass", [(hb.match(/usedTodayFor\(/g) ?? []).length, hb.includes("{ usedToday: usedRead && \"used\" in usedRead ? usedRead.used : null }"), hb.indexOf("runLabelAutoTaskPass(") < hb.indexOf("runClassify(")], [1, true, true]);
      const pass = srv.slice(srv.indexOf("export async function runLabelAutoTaskPass("), srv.indexOf("// ── AC8 (verifier"));
      t("LTD-AC-B.17 / B.19 the heartbeat binding (CHANGED by VERIFY-1 #6: the details query is isolated; by VERIFY-2 #3: the configured labels are handed to the query): details rows by RECORD (loadDetailsRows), same lock, the writer and the zone handed in", [pass.includes("attachThreads(await (overrides.loadDetailsRows ?? loadDetailsRows)(owners, s.autoTaskLabels), assembled, s, verdicts)"), pass.indexOf("loadDetailsRows") > pass.indexOf("withLabelAutoTaskLock("), pass.includes("updateTaskDescription: taskDescriptionWriterFor({ entra_email: cfg.owner })"), pass.includes("timeZone: s.timeZone")], [true, true, true, true]);
      const ld = srv.slice(srv.indexOf("export async function loadDetailsRows("), srv.indexOf("/** Verifier V-2: EVERY email ledger row"));
      {
        const pass = srv.slice(srv.indexOf("export async function runLabelAutoTaskPass("), srv.indexOf("// ── AC8 (verifier VERIFY-report-saves-verdicts-1)"));
        t("LTD-V2-2e the heartbeat pass reads the attached proposals, hands them to the pure pass, and passes null when the read fails", [/let attachedProposalIds: string\[\] \| null = null;/.test(pass), /attachedProposalIds = await \(overrides\.loadAttachedDetailsProposals \?\? loadAttachedDetailsProposals\)\(owners\)/.test(pass), /\n\s+attachedProposalIds,\n/.test(pass)], [true, true, true]);
      }
      {
        // VERIFY-2 #3: the SQL label keys are a superset of matchedAutoTaskLabel: whenever the pure matcher matches a
        // category, the whitespace-free keys of both are equal.
        const sp = new RegExp(`${LT.DETAILS_LABEL_SPACE_CLASS}+`, "g");
        const cats = ["Action Needed", " action\u00a0NEEDED ", "Action\u2003\u2003Needed", "ACTION\tNEEDED\n", "Action  Needed\ufeff", "ActionNeeded", "Follow up"];
        const keys = LT.detailsLabelKeys(["Action Needed", "  ", "action needed"]);
        const LB = await import("../src/features/huddle/lib/correspondence/email-labels");
        const agree = cats.every((c) => !LB.matchedAutoTaskLabel([c], ["Action Needed"]) || keys.includes(LB.labelKey(c).replace(sp, "")));
        t("LTD-V2-3 detailsLabelKeys: de-duplicated whitespace-free keys, blanks dropped; every category the pure matcher accepts has its key in the list; /\\s/ and the shared class agree on every whitespace code point", [keys, agree, Array.from({ length: 0x3001 }, (_, i) => String.fromCharCode(i)).concat(["\ufeff"]).every((ch) => /\s/.test(ch) === new RegExp(`^${LT.DETAILS_LABEL_SPACE_CLASS}$`).test(ch))], [["actionneeded"], true, true]);
        t("LTD-V2-3 loadDetailsRows SQL: done, not gave up, under the attempt cap, and (step started OR a stored category matches a configured label key)", [ld.includes("result_ids->'autotask'->>'done' = 'true'"), ld.includes("detailsGaveUp"), ld.includes("::numeric < ${DETAILS_MAX_ATTEMPTS}"), ld.includes("result_ids->'autotask'->>'details' IN ('pending', 'attempting', 'failed')"), ld.includes("= ANY($2::text[])"), ld.includes("detailsLabelKeys(labels)"), /loadDetailsRows\)\(owners, s\.autoTaskLabels\)/.test(srv)], [true, true, true, true, true, true, true]);
      }
      t("LTD-V2-1e loadDetailsRows selects ONLY `created` records (never decided / on_board)", [/'decided'/.test(ld), /on_board/.test(ld), ld.includes("result_ids->'autotask'->>'outcome' = 'created'")], [false, false, true]);
      t("LTD-AC-B.19 / B.20 loadDetailsRows selects by record (no categories filter) and keeps purged rows", [ld.includes("result_ids->'autotask'->>'outcome' = 'created'"), /jsonb_array_length\(content->'categories'\)/.test(ld), ld.includes("(content IS NULL OR content_purged_at IS NOT NULL) AS purged")], [true, false, true]);
    }

    // ── AC-D.1 / D.2: everything a pass would log carries counts and kind codes only ──
    {
      const captured: string[] = [];
      const orig = { log: console.log, error: console.error, warn: console.warn };
      console.log = (...a: unknown[]) => void captured.push(a.map(String).join(" "));
      console.error = console.log;
      console.warn = console.log;
      const zz = { subject: "ZZSUBJ", from: { name: "ZZNAME", address: "zzaddr@example.test" }, categories: ["ZZLABEL"] };
      let res: unknown[] = [];
      try {
        const w = dw();
        const r1 = await w.pass([lr("d1", { ...zz, at: ago(120), thread: thr(open({ reason: "ZZREASON" })) }), lr("d2", { ...zz, subject: "ZZSUBJ wait" })], { labels: ["ZZLABEL"] });
        const wf = dw({ updFails: true });
        const r2 = await wf.pass([lr("d3", { ...zz, at: ago(120) })], { labels: ["ZZLABEL"] });
        res = [r1, r2];
      } finally {
        Object.assign(console, orig);
      }
      const blob = JSON.stringify(res) + captured.join("\n");
      t("LTD-AC-D.1 / D.2 GUARD: the pass results and anything logged hold none of the subject / name / address / label / reason", ["ZZSUBJ", "ZZNAME", "zzaddr@example.test", "ZZLABEL", "ZZREASON"].map((x) => blob.includes(x)), [false, false, false, false, false]);
      t("LTD-AC-D.1 the result is counts + kind codes (waiting / details_* present)", [(res[0] as { waiting: number }).waiting, (res[0] as { detailsAttached: number }).detailsAttached, Object.keys((res[1] as { kinds: object }).kinds)], [1, 1, ["autotask:details_failed"]]);
    }

    // ── AC-R.2: old records read safely; new ones round-trip ──
    {
      const old = LT.readAutoTaskRecord({ proposalId: "p", attempts: 0, done: true, outcome: "created" });
      const full = { proposalId: "p", attempts: 1, done: true, outcome: "created", details: "gave_up", detailsAttached: false, detailsAttempts: 5, detailsGaveUp: true, label: "Action Needed" };
      t("LTD-AC-R.2 an OLD record -> no details fields, 0 details attempts, not terminal for details; a new record round-trips", [old, LT.detailsIsTerminal(old), old?.detailsAttempts ?? 0, LT.readAutoTaskRecord(full), LT.readAutoTaskRecord({ ...full, details: "bogus" })?.details ?? null], [{ proposalId: "p", attempts: 0, done: true, outcome: "created" }, false, 0, { proposalId: "p", attempts: 1, done: true, outcome: "created", details: "gave_up", detailsAttempts: 5, detailsGaveUp: true, label: "Action Needed" }, null]);
    }
  }
  t("LAT readAutoTaskRecord malformed -> null / safe defaults",[LT.readAutoTaskRecord(null), LT.readAutoTaskRecord([1]), LT.readAutoTaskRecord({ attempts: -3, done: "yes" })], [null, null, { proposalId: null, attempts: 0, done: false, outcome: "create_failed" }]);
  t("LAT-AC-3.25 wouldAutoTaskCount: labelled and not done", LT.wouldAutoTaskCount([{ categories: ["Action Needed"], record: null }, { categories: ["action needed"], record: { proposalId: "p", attempts: 0, done: true, outcome: "created" } }, { categories: [], record: null }], SEED), 1);
}

// ── LAT-UI. "Outlook labels that create a task" in What shows (AC-actions-label-autotask AC-3.5) ──
{
  const view = (await import("node:fs")).readFileSync("src/features/huddle/components/ActionsView.tsx", "utf8");
  const i = view.indexOf('data-testid="actions-autotask-labels-field"');
  const field = view.slice(i, view.indexOf("</label>", i));
  t("LAT-UI-AC-3.5 the What-shows field is labelled exactly 'Outlook labels that create a task' and edits settings.autoTaskLabels through the cleaner", [i > 0, field.includes(">Outlook labels that create a task<"), field.includes("cleanAutoTaskLabels(e.target.value.split(\"\\n\"))"), field.includes("onChange({ ...settings, autoTaskLabels: next })"), field.includes("defaultValue={settings.autoTaskLabels.join(\"\\n\")}")], [true, true, true, true, true]);
  t("LAT-UI the field sits in the SAME What-shows settings block (saved to actions_settings, no other store)", view.indexOf('data-testid="actions-alert-skip-field"') < i && i < view.indexOf("<p className={head}>Sources</p>"), true);
}

// ── LAT-BF. back-fill categories refill plan + the pre-apply count (AC-1.8 / AC-3.25) ──
{
  const LB2 = await import("../src/features/huddle/lib/correspondence/email-labels");
  const it = (id: string, categories?: unknown, source = "email") => ({ source, sourceItemId: id, content: { kind: source === "sent" ? "sent" : "email", ...(categories === undefined ? {} : { categories }) } });
  const fl = (id: string, o: Partial<import("../src/features/huddle/lib/correspondence/email-labels").StoredLabelFlags> = {}) => ({ sourceItemId: id, hasContent: true, purged: false, categories: null, autotaskSettled: false, ...o });
  // Oldest version first: e1's newest copy is labelled; e2 labelled; e3 []; e4 purged; e5 labelled but settled; s1 Sent.
  const items = [it("e1", []), it("e1", ["Action Needed"]), it("e2", ["Action Needed"]), it("e3", []), it("e4", ["Action Needed"]), it("e5", ["Action Needed"]), it("s1", ["Action Needed"], "sent")];
  const stored = [fl("e1", { categories: [] }), fl("e2"), fl("e3", { categories: [] }), fl("e4", { purged: true, hasContent: false }), fl("e5", { categories: ["Action Needed"], autotaskSettled: true })];
  const p = LB2.planCategoriesRefill(items, stored, ["Action Needed"]);
  t("LAT-BF-AC-1.8 GUARD: refill plan counts (newest copy wins, Sent ignored, purged not refilled)", p, { read: 5, labelled: 4, stored: 5, storedMissing: 1, wouldGain: 2, purged: 1, wouldAutoTask: 2 });
  t("LAT-BF-AC-3.25 the pre-apply count is 0 when the setting is emptied", LB2.planCategoriesRefill(items, stored, []).wouldAutoTask, 0);
  const src = (await import("node:fs")).readFileSync("scripts/correspondence-backfill.ts", "utf8");
  t("LAT-BF the back-fill prints a counts-only categories line + the at-most auto-create count, and reads no status", [src.includes("`categories: read ${plan.read}"), src.includes("would auto-create at most ${plan.wouldAutoTask}"), /content->>'status'|content->'status'/.test(src)], [true, true, false]);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
