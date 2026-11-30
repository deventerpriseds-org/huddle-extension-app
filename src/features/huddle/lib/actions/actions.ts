// WHAT:          Pure core of the Actions view: the per-owner "What shows" settings (defaults + resolution), the window
//                start ("since Monday"), the owner's Wrong? correction rule, and THE selection that turns stored
//                candidates into the rows, counts and "N hidden" the page shows. No I/O.
// WHY:           Owner-approved design 2026-11-16 (actions-proto): one page listing, since Monday, the email / Teams /
//                meeting items that need the owner and are not resolved. AC docs/qc-evidence/AC-actions-view-modules.md
//                sections B, D, E (Tier 1: what is listed; counts reconcile; a correction hides only its own version).
// SUPERSEDES:    nothing.
// SUPERSEDED-BY: nothing -- current.
// EVIDENCE:      scripts/actions-view.test.ts; docs/qc-evidence/BUILD-actions-view.md.
//
// THIS REPO IS PUBLIC: no names, ids, addresses or content here. Nothing in this module logs.

import type { ActionCategory, ActionKind, ActionSection } from "../correspondence/action-classify";
import { ACTION_SECTION_ORDER } from "../correspondence/action-classify";
import { foldPersonName } from "../correspondence/report-from-ledger";
import { ALERT_SKIP_SUBJECTS_DEFAULT, cleanAlertSkipSubjects } from "../email/inbound-email";
import { AUTO_TASK_LABELS_DEFAULT, cleanAutoTaskLabels } from "../correspondence/email-labels";

// ── SETTINGS ("What shows") ─────────────────────────────────────────────────────────────────────────

/** The noise categories the owner hides by default (owner 2026-11-15; `app_invite` owner-approved 2026-11-17, option
 *  A). Exact SCHEMA enum values. Every one is hidden by default and switchable in What shows. */
export const HIDEABLE_CATEGORIES = ["meeting_invite", "timekeeping", "verification_code", "app_invite"] as const satisfies readonly ActionCategory[];
export type HideableCategory = (typeof HIDEABLE_CATEGORIES)[number];
export const HIDEABLE_CATEGORY_LABEL: Record<HideableCategory, string> = {
  meeting_invite: "Meeting invites and calendar replies",
  timekeeping: "Timekeeping and timesheet reminders",
  verification_code: "Verification and sign-in codes",
  app_invite: "App and workspace invitations",
};
/** The hideable categories that existed before `knownHideCategories` was stored (2026-11-17). Stored settings without
 *  that field were saved knowing only these, so a category added later takes its DEFAULT (hidden) for them instead of
 *  silently showing because it is missing from an older saved list. */
export const HIDEABLE_CATEGORIES_V1: readonly HideableCategory[] = ["meeting_invite", "timekeeping", "verification_code"];

export type ActionSource = "email" | "teams" | "meeting";
export const ACTION_SOURCES: readonly ActionSource[] = ["email", "teams", "meeting"];

export interface ActionsSettings {
  hideCategories: HideableCategory[];
  /** The hideable categories the owner's saved `hideCategories` was decided against (resolved settings always carry
   *  every current one). A hideable category NOT in this list was added after he saved, so it takes its default
   *  (hidden) rather than reading as "switched on". */
  knownHideCategories: HideableCategory[];
  /** UNINVOLVED_CHAT_RULE switch: hide Teams group / meeting / channel chats the owner never wrote in and was never
   *  @mentioned in. Default ON (owner 2026-11-16). */
  hideUninvolvedChats: boolean;
  sources: Record<ActionSource, boolean>;
  /** "Stop flagging this list": latest-OTHER sender addresses (lower-cased) of CC / list email to hide. */
  hiddenSenders: string[];
  /** Run the classifier on the heartbeat. null = default (ON for the configured owner only). */
  classify: boolean | null;
  /** Most model calls per owner per day. */
  dailyCap: number;
  /** The owner's zone for "since Monday" and the daily cap's day. */
  timeZone: string;
  /** Which correspondence the page lists AND the classifier judges (owner 2026-11-17: "an option for all time vs this
   *  week"). "week" = since Monday 00:00 (the original behaviour, default); "all" = everything still stored. */
  range: ActionsRange;
  /** F4 (AC-actions-safety-and-invites, owner-approved 2026-11-18) "Names that are you": the owner's own display
   *  names. A Teams sender whose folded name is one of these (2+ name words) is the OWNER, even when his ids are
   *  known (his second account). Seeded from the configured full names (ownerFullNames) until he saves the field;
   *  a saved empty list is kept. Takes effect from the next re-check (F4-13). */
  ownNames: string[];
  /** Iris's new-email ALERT exclusion list (owner 2026-11-18: "Meeting minutes should not trigger Iris to send me a
   *  draft in the chat. It should be a part of an exclusion list."). A new email whose ORIGINAL subject contains one
   *  of these phrases gets no Iris alert, no owed row and no draft (inbound-email.ts subjectExcluded). Seeded
   *  ["meeting minutes:"] until he saves the field; a saved [] is kept. Does NOT change what the Actions page lists. */
  alertSkipSubjects: string[];
  /** 2026-11-28 (owner: "tasks from the file that have a category of 'needs action' should automatically be
   *  processed to tasks"; AC-actions-label-autotask 3a): "Outlook labels that create a task". An email whose Outlook
   *  labels include one of these (whole label, case-insensitive) becomes ONE board task automatically, through the
   *  proposal + approve path, with no AI call. Seeded ["Action Needed"] until he saves the field; a saved [] is kept
   *  (nothing auto-creates). */
  autoTaskLabels: string[];
  /** 2026-11-30 (AC-actions-label-task-details AC-A.9, owner default Q-6): how many minutes after an email ARRIVES the
   *  label auto-task waits for the AI's verdict (so the task's title is the AI's to-do), while the classifier can still
   *  judge it. Seeded LABEL_AI_WAIT_DEFAULT until saved; 0 = never wait (the behaviour before this setting). */
  labelAiWaitMinutes: number;
}

/** AC-A.9 (Q-6): the seed of "Wait for the AI's to-do" and its bounds (minutes). */
export const LABEL_AI_WAIT_DEFAULT = 60;
export const LABEL_AI_WAIT_MAX = 1440;

/** F4 bounds: at most this many names, each at most OWN_NAME_CHARS characters after trim. */
export const OWN_NAMES_MAX = 10;
export const OWN_NAME_CHARS = 80;
/** F4-13 (safe default): a change applies from the next re-check, and the panel says so in these words. */
export const OWN_NAMES_NOTE = "Applies to new messages and the next re-check.";

/** Pure (F4 rule 4): trim, bound to OWN_NAME_CHARS, drop blanks and duplicates (by folded form), keep at most
 *  OWN_NAMES_MAX. One-word names are KEPT (display) but never match (ownerTeamsIdsAcross needs 2+ words). */
export function cleanOwnNames(xs: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of xs) {
    if (typeof x !== "string") continue;
    const t = x.trim().replace(/\s+/g, " ").slice(0, OWN_NAME_CHARS).trim();
    const k = foldPersonName(t);
    if (!t || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= OWN_NAMES_MAX) break;
  }
  return out;
}

export type ActionsRange = "week" | "all";
export const ACTIONS_RANGES: readonly ActionsRange[] = ["week", "all"];
export const ACTIONS_RANGE_LABEL: Record<ActionsRange, string> = { week: "This week", all: "All time" };

/** Owner decision 2026-11-17: 150 -> 500 (150 ran out mid-day). The owner changes it in DAILY_CAP_SETTING_PATH. */
export const DAILY_CAP_DEFAULT = 500;
export const DAILY_CAP_MAX = 2000;
/** Where the owner changes the daily limit: the Actions page's "What shows" panel, "Sorting" heading, "Daily limit"
 *  field (WhatShows in ActionsView.tsx). Named in the cap notice, so it must match those labels. */
export const DAILY_CAP_SETTING_PATH = "What shows → Sorting → Daily limit";

/**
 * Pure (owner 2026-11-17): the notice shown at the top of the Actions page when today's AI checks are used up, or
 * null. `usedToday` is the SAME count the heartbeat caps on (actionCallsToday: every recorded attempt since the
 * owner's local midnight, loop-2 D2), and the condition is the one that makes classifyCallsLeft return 0, so the
 * page says "limit reached" exactly when the heartbeat stops calling the model. No notice when sorting is off (the
 * cap is not the reason) or the count could not be read.
 */
export function capNotice(usedToday: number | null | undefined, dailyCap: number, classifyOn: boolean): string | null {
  if (!classifyOn || typeof usedToday !== "number" || !Number.isFinite(usedToday)) return null;
  if (usedToday < dailyCap) return null;
  return `Daily AI check limit reached (${usedToday} of ${dailyCap} used today). Remaining items wait until tomorrow. To change the limit, open ${DAILY_CAP_SETTING_PATH} on this page.`;
}

export const ACTIONS_SETTINGS_DEFAULT: ActionsSettings = {
  hideCategories: [...HIDEABLE_CATEGORIES],
  knownHideCategories: [...HIDEABLE_CATEGORIES],
  hideUninvolvedChats: true,
  sources: { email: true, teams: true, meeting: true },
  hiddenSenders: [],
  classify: null,
  dailyCap: DAILY_CAP_DEFAULT,
  timeZone: "America/New_York",
  range: "week",
  ownNames: [],
  alertSkipSubjects: [...ALERT_SKIP_SUBJECTS_DEFAULT],
  autoTaskLabels: [...AUTO_TASK_LABELS_DEFAULT],
  labelAiWaitMinutes: LABEL_AI_WAIT_DEFAULT,
};

/** Pure (AC-A.9): a stored grace value -> minutes. A number is used (floored, clamped to 0..LABEL_AI_WAIT_MAX, so a
 *  stored 0 stays 0); anything else -> the seed. */
export function resolveLabelAiWait(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return LABEL_AI_WAIT_DEFAULT;
  return Math.max(0, Math.min(LABEL_AI_WAIT_MAX, Math.floor(v)));
}

const isZone = (z: unknown): z is string => {
  if (typeof z !== "string" || !z || z.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

/** Pure: stored JSON (anything) -> complete settings. Unknown / bad fields fall back to the default, field by field.
 *  `seed` (F4): the configured full names, used for `ownNames` ONLY when the stored settings have no such field. */
export function resolveActionsSettings(raw: unknown, seed: readonly string[] = []): ActionsSettings {
  const d = ACTIONS_SETTINGS_DEFAULT;
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const isHideable = (c: unknown): c is HideableCategory => (HIDEABLE_CATEGORIES as readonly string[]).includes(c as string);
  const known = new Set<HideableCategory>(Array.isArray(o.knownHideCategories) ? o.knownHideCategories.filter(isHideable) : HIDEABLE_CATEGORIES_V1);
  const cats = Array.isArray(o.hideCategories)
    ? [...o.hideCategories.filter(isHideable), ...d.hideCategories.filter((c) => !known.has(c))]
    : d.hideCategories;
  const src = o.sources && typeof o.sources === "object" ? (o.sources as Record<string, unknown>) : {};
  const senders = Array.isArray(o.hiddenSenders) ? o.hiddenSenders.filter((s): s is string => typeof s === "string" && !!s.trim()).map((s) => s.trim().toLowerCase().slice(0, 254)).slice(0, 200) : [];
  const cap = typeof o.dailyCap === "number" && Number.isFinite(o.dailyCap) ? Math.max(0, Math.min(DAILY_CAP_MAX, Math.floor(o.dailyCap))) : d.dailyCap;
  return {
    hideCategories: [...new Set(cats)],
    knownHideCategories: [...HIDEABLE_CATEGORIES],
    hideUninvolvedChats: typeof o.hideUninvolvedChats === "boolean" ? o.hideUninvolvedChats : d.hideUninvolvedChats,
    sources: {
      email: typeof src.email === "boolean" ? src.email : true,
      teams: typeof src.teams === "boolean" ? src.teams : true,
      meeting: typeof src.meeting === "boolean" ? src.meeting : true,
    },
    hiddenSenders: [...new Set(senders)],
    classify: typeof o.classify === "boolean" ? o.classify : null,
    dailyCap: cap,
    timeZone: isZone(o.timeZone) ? o.timeZone : d.timeZone,
    range: (ACTIONS_RANGES as readonly unknown[]).includes(o.range) ? (o.range as ActionsRange) : d.range,
    // F4 rule 2: a stored list (even []) is used exactly; no stored field -> the seed.
    ownNames: cleanOwnNames(Array.isArray(o.ownNames) ? o.ownNames : seed),
    // Same rule as ownNames: a stored ARRAY (even []) is used exactly; anything else -> the seed.
    alertSkipSubjects: Array.isArray(o.alertSkipSubjects) ? cleanAlertSkipSubjects(o.alertSkipSubjects) : [...ALERT_SKIP_SUBJECTS_DEFAULT],
    // AC-3.1/3.2: same rule -- a stored ARRAY (even []) is used exactly; anything else -> the seed.
    autoTaskLabels: Array.isArray(o.autoTaskLabels) ? cleanAutoTaskLabels(o.autoTaskLabels) : [...AUTO_TASK_LABELS_DEFAULT],
    labelAiWaitMinutes: resolveLabelAiWait(o.labelAiWaitMinutes),
  };
}

/** Pure (AC-A.9): the same stale-client carry-over for the label pass's AI wait. A save payload without a numeric
 *  `labelAiWaitMinutes` keeps the stored value; with no stored number it is left to resolve to the seed. */
export function payloadLacksLabelAiWait(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as Record<string, unknown>).labelAiWaitMinutes !== "number";
}
export function keepStoredLabelAiWait(raw: unknown, stored: unknown): unknown {
  if (!payloadLacksLabelAiWait(raw)) return raw;
  const st = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : null;
  return st && typeof st.labelAiWaitMinutes === "number" ? { ...(raw as Record<string, unknown>), labelAiWaitMinutes: st.labelAiWaitMinutes } : raw;
}

/** Pure (AC-3.4): the alert-skip carry-over rule, for "Outlook labels that create a task". A save payload without a
 *  usable `autoTaskLabels` array keeps the stored list; with no stored list it is left to resolve to the seed. */
export function payloadLacksAutoTaskLabels(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) && !Array.isArray((raw as Record<string, unknown>).autoTaskLabels);
}
export function keepStoredAutoTaskLabels(raw: unknown, stored: unknown): unknown {
  if (!payloadLacksAutoTaskLabels(raw)) return raw;
  const st = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : null;
  return st && Array.isArray(st.autoTaskLabels) ? { ...(raw as Record<string, unknown>), autoTaskLabels: st.autoTaskLabels } : raw;
}

/** Pure (AC-40): a settings SAVE replaces the whole stored object, so a payload from an older client or a stale open
 *  tab that lacks `alertSkipSubjects` would reset the owner's list to the seed. When the payload has no usable list
 *  (missing, or not an array), the stored list is carried over. Any other payload is returned unchanged. */
export function payloadLacksAlertSkipList(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) && !Array.isArray((raw as Record<string, unknown>).alertSkipSubjects);
}
export function keepStoredAlertSkipSubjects(raw: unknown, stored: unknown): unknown {
  // RT-6(b): a present-but-not-an-array value counts as missing, so it cannot reseed the list either.
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Array.isArray((raw as Record<string, unknown>).alertSkipSubjects)) return raw;
  const st = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : null;
  return st && Array.isArray(st.alertSkipSubjects) ? { ...(raw as Record<string, unknown>), alertSkipSubjects: st.alertSkipSubjects } : raw;
}

/** Pure: does the classifier run for this owner? An explicit setting wins; otherwise ON only for the configured
 *  owner (owner 2026-11-16: "defaults ON for the owner only"). */
export function classifyEnabled(s: ActionsSettings, isConfiguredOwner: boolean): boolean {
  return s.classify ?? isConfiguredOwner;
}

// ── TIME ─────────────────────────────────────────────────────────────────────────────────────────────

/** Pure: wall-clock parts of `ms` in `tz`. */
function partsIn(ms: number, tz: string) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { y: Number(g("year")), mo: Number(g("month")), d: Number(g("day")), h: Number(g("hour")), mi: Number(g("minute")), s: Number(g("second")), wd: g("weekday") };
}

/** Pure: the UTC instant of local midnight (00:00) of the day `ms` falls on in `tz` (DST-safe: the offset is read
 *  at that midnight, not at `ms`). */
export function localMidnightMs(ms: number, tz: string): number {
  const a = partsIn(ms, tz);
  const guess = Date.UTC(a.y, a.mo - 1, a.d, 0, 0, 0);
  // offset at the guess: local(guess) - guess
  const b = partsIn(guess, tz);
  const off = Date.UTC(b.y, b.mo - 1, b.d, b.h, b.mi, b.s) - guess;
  const first = guess - off;
  // One correction round when the offset differs across the boundary.
  const c = partsIn(first, tz);
  const off2 = Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s) - first;
  return guess - off2;
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Pure (AC-E-9): the most recent Monday 00:00 in `tz` at or before `nowMs` (on a Monday, that day's 00:00). */
export function sinceMondayMs(nowMs: number, tz: string): number {
  const wd = WEEKDAY[partsIn(nowMs, tz).wd] ?? 1;
  const back = (wd + 6) % 7; // Mon=0, Tue=1, ..., Sun=6
  // Step back by whole days from local noon, so a DST change never lands on the wrong calendar day.
  const noon = localMidnightMs(nowMs, tz) + 12 * 3600_000;
  return localMidnightMs(noon - back * 86_400_000, tz);
}

/** Pure: the ONE window start that both the page read (getActionsPage) and the heartbeat classify pass
 *  (runActionsClassify) use, so what the owner sees and what gets judged never differ. "week" -> since Monday 00:00 in
 *  the owner's zone; "all" -> 0, i.e. every item still stored (correspondence content is kept 90 days, so this is
 *  "from the earliest stored item"). */
export function actionsWindowStartMs(nowMs: number, s: Pick<ActionsSettings, "range" | "timeZone">): number {
  return s.range === "all" ? 0 : sinceMondayMs(nowMs, s.timeZone);
}

// ── CORRECTIONS (Wrong?) ─────────────────────────────────────────────────────────────────────────────

// 2026-11-17 (owner: "there is no good option for when the information is just ai inaccuracy"): `ai_misread` is
// ADDED for a summary that is wrong, a reversed sender, or an ask that is not in the message. Additive: the earlier
// reasons and their stored values are unchanged; it rides the same store (owner_correction) and ledger mirror.
export const CORRECTION_REASONS = ["not_mine", "already_handled", "not_an_action", "ai_misread", "wrong_section", "stop_list"] as const;
export type CorrectionReason = (typeof CORRECTION_REASONS)[number];
export const CORRECTION_LABEL: Record<CorrectionReason, string> = {
  not_mine: "Not mine to do",
  already_handled: "Already handled",
  not_an_action: "Not an action",
  ai_misread: "AI misread it",
  wrong_section: "Wrong section",
  stop_list: "Stop flagging this list",
};
export const CORRECTION_TEXT_MAX = 500;

/** Stored on chat.task_proposals.owner_correction (and the latest message's ledger row, for the classifier's record).
 *  `history` keeps every earlier correction; Undo sets `withdrawnAt` and keeps the record. */
export interface OwnerCorrection {
  reason: CorrectionReason;
  text: string | null;
  /** The classification key the owner corrected: a newer message (new key) is judged again. */
  itemKey: string;
  at: string;
  withdrawnAt?: string | null;
  history?: Omit<OwnerCorrection, "history">[];
}

/** Pure (Tier 1, AC-E-14 / AC-C-18 / AC-C-19): does this correction hide the item as it is NOW? Only when it is not
 *  withdrawn AND it was made on the same version of the item (same classification key). */
export function correctionHides(c: OwnerCorrection | null | undefined, currentItemKey: string): boolean {
  return !!c && !c.withdrawnAt && c.itemKey === currentItemKey;
}

/**
 * What chat.task_proposals.owner_correction holds (loop-2 D4, 2026-11-17): ONE correction PER ITEM VERSION, keyed by
 * the classification key (thread key + latest message id; meeting id + item). One proposal can back two threads
 * (the store attaches a second source with the same to-do), and the column used to hold ONE correction, so Wrong?
 * on thread B overwrote thread A's and brought A back. Now each item version keeps its own entry; Wrong? / Undo on B
 * never touch A. The pre-D4 single-object shape is read as a map of its one item (no migration needed).
 */
export interface OwnerCorrections {
  v: 2;
  items: Record<string, OwnerCorrection>;
}
/** Bound on entries kept per proposal (oldest dropped first). One proposal backing this many thread versions does
 *  not happen in practice; the bound only keeps a pathological row small. */
export const CORRECTION_ITEMS_MAX = 200;

const isCorrection = (x: unknown): x is OwnerCorrection =>
  !!x && typeof x === "object" && typeof (x as OwnerCorrection).itemKey === "string" && typeof (x as OwnerCorrection).reason === "string";

/** Pure: the stored column (either shape, or anything malformed) -> a Map of item key -> correction. */
export function correctionsOf(stored: unknown): Map<string, OwnerCorrection> {
  const m = new Map<string, OwnerCorrection>();
  if (!stored || typeof stored !== "object") return m;
  const s = stored as { v?: unknown; items?: unknown };
  if (s.v === 2 && s.items && typeof s.items === "object") {
    for (const [k, c] of Object.entries(s.items as Record<string, unknown>)) if (isCorrection(c) && c.itemKey === k) m.set(k, c);
    return m;
  }
  if (isCorrection(stored)) m.set(stored.itemKey, stored); // the pre-D4 single-correction shape
  return m;
}

/** Pure: the correction of THIS item version only (never another thread's that shares the proposal). */
export function correctionFor(stored: unknown, itemKey: string): OwnerCorrection | null {
  return correctionsOf(stored).get(itemKey) ?? null;
}

const toStored = (m: Map<string, OwnerCorrection>): OwnerCorrections => {
  const entries = [...m.entries()].sort((a, b) => String(a[1].at).localeCompare(String(b[1].at))).slice(-CORRECTION_ITEMS_MAX);
  return { v: 2, items: Object.fromEntries(entries) };
};

/** Pure: Wrong? on ONE item version. Every other item's entry is carried over untouched. */
export function withItemCorrection(
  stored: unknown,
  input: { reason: unknown; text?: unknown; itemKey: unknown },
  nowIso: string,
): { ok: true; stored: OwnerCorrections; correction: OwnerCorrection } | { ok: false; error: string } {
  const m = correctionsOf(stored);
  const made = makeCorrection(input, typeof input.itemKey === "string" ? m.get(input.itemKey) ?? null : null, nowIso);
  if (!made.ok) return made;
  m.set(made.correction.itemKey, made.correction);
  return { ok: true, stored: toStored(m), correction: made.correction };
}

/** Pure: Undo on ONE item version (marks it withdrawn, keeps the record). No entry / already withdrawn -> unchanged. */
export function withItemUndo(stored: unknown, itemKey: string, nowIso: string): { changed: boolean; stored: OwnerCorrections; correction: OwnerCorrection | null } {
  const m = correctionsOf(stored);
  const prev = m.get(itemKey) ?? null;
  if (!prev || prev.withdrawnAt) return { changed: false, stored: toStored(m), correction: prev };
  const next = { ...prev, withdrawnAt: nowIso };
  m.set(itemKey, next);
  return { changed: true, stored: toStored(m), correction: next };
}

/** Pure: a validated correction from client input, or an error. Text is data: trimmed, bounded, never interpreted. */
export function makeCorrection(
  input: { reason: unknown; text?: unknown; itemKey: unknown },
  prev: OwnerCorrection | null,
  nowIso: string,
): { ok: true; correction: OwnerCorrection } | { ok: false; error: string } {
  if (!(CORRECTION_REASONS as readonly string[]).includes(input.reason as string)) return { ok: false, error: "Pick a reason." };
  if (typeof input.itemKey !== "string" || !input.itemKey || input.itemKey.length > 600) return { ok: false, error: "That item isn't in your list." };
  const text = typeof input.text === "string" && input.text.trim() ? input.text.trim().slice(0, CORRECTION_TEXT_MAX) : null;
  const history = [...(prev?.history ?? []), ...(prev ? [{ reason: prev.reason, text: prev.text, itemKey: prev.itemKey, at: prev.at, withdrawnAt: prev.withdrawnAt ?? null }] : [])].slice(-20);
  return { ok: true, correction: { reason: input.reason as CorrectionReason, text, itemKey: input.itemKey, at: nowIso, withdrawnAt: null, ...(history.length ? { history } : {}) } };
}

// ── SELECTION ───────────────────────────────────────────────────────────────────────────────────────

/** One thread / meeting item as the server assembled it (verdict + backing proposal + display facts). */
export interface ActionCandidate {
  /** The backing chat.task_proposals id; null when none could be stored. */
  proposalId: string | null;
  /** AC-actions-label-autotask AC-3.32: the backing proposal was AUTO-ADDED to the board from an Outlook label. Listed
   *  as a closed "Added to board" row (never "Add as task" again), not counted as something to act on. */
  autoAdded?: boolean;
  proposalState: string | null;
  source: ActionSource;
  /** open = admitted; none = not open; not_checked = no admitted verdict (unclassified, refused, over cap). */
  status: "open" | "none" | "not_checked";
  /** F5: why a current verdict is not_checked (the stored verdict's notCheckedReason); null / absent otherwise. */
  notCheckedReason?: "quote_not_found" | "bad_shape" | "no_task_record" | null;
  /** G4-a (AC-actions-no-orphans): the current verdict names a proposal id that the proposal read did not return
   *  (the row was deleted). The candidate's proposalId is then null. Optional so older candidates stay valid. */
  proposalMissing?: boolean;
  /** NORT-10b: the current verdict names a proposal id but the proposal read FAILED, so whether that proposal exists
   *  (or was decided) is unknown. The candidate's proposalId is then null. Such an open item is never held. */
  proposalUnread?: boolean;
  answeredByReply: boolean;
  /** Admitted but the to-do is already open on the board. */
  onBoard: boolean;
  section: ActionSection | null;
  category: ActionCategory | null;
  kind: ActionKind | null;
  itemKey: string;
  /** The correction of THIS item version (correctionFor), never another thread's sharing the proposal. */
  correction: OwnerCorrection | null;
  /** Lower-cased latest-OTHER sender address of a CC / list email (Stop flagging this list); null otherwise. */
  listSender: string | null;
  /** UNINVOLVED_CHAT_RULE hid this chat (only present when the rule said hide). */
  uninvolved: boolean;
  at: string | null;
  /** Display payload, passed through untouched. */
  display: ActionDisplay;
}

export interface ActionDisplay {
  title: string;
  who: string;
  sourceLabel: string;
  reasonLine: string | null;
  quote: string | null;
  due: string | null;
  /** Email: the chat.email_replies row behind Draft reply, when there is one. */
  reply: { emailReplyId: string; draftable: boolean; proposedReply: string | null; status: string; webLink: string | null } | null;
  /** Email: what Draft reply asks Iris when there is no reply row. */
  replyAsk: { who: string; subject: string | null } | null;
  /** Teams: the https-only link (safeLink), else null. */
  teamsLink: string | null;
  /** Meeting rows: the meeting title. */
  meetingTitle: string | null;
  assignee: string | null;
  /** 2026-11-17 (owner: "All time ... the tabs aren't unfiltered"): a short PLAIN-TEXT preview of the latest message
   *  from the other person, set only on items with no current verdict (the "Not checked yet" section). Display only;
   *  never logged. Optional so older candidates stay valid. */
  preview?: string | null;
}

export interface ActionRow extends ActionDisplay {
  id: string;
  source: ActionSource;
  section: ActionSection;
  state: string;
  itemKey: string;
  category: ActionCategory | null;
  kind: ActionKind | null;
  at: string | null;
  fromList: boolean;
  listSender: string | null;
  /** F5: on a held row only, the fixed reason sentence (HELD_REASON_TEXT); absent elsewhere. */
  heldReason?: string;
  /** AC-actions-no-orphans AC-14: on a held row only, the label over its quote (HELD_QUOTE_LABELS); absent elsewhere. */
  heldQuoteLabel?: string;
}

export interface ActionsSelection {
  rows: ActionRow[];
  answered: ActionRow[];
  corrected: ActionRow[];
  counts: { all: number; email: number; teams: number; meeting: number };
  sectionCounts: Record<ActionSection, number>;
  hidden: { total: number; categories: Partial<Record<HideableCategory, number>>; uninvolved: number; sources: number; senders: number };
  notChecked: number;
  /** 2026-11-17: the not-checked items themselves (newest first), listed in a collapsed "Not checked yet" section.
   *  notChecked === unchecked.length always. */
  unchecked: ActionRow[];
  /** Per-source counts of `unchecked`; the type tabs show counts.x + uncheckedCounts.x. */
  uncheckedCounts: { all: number; email: number; teams: number; meeting: number };
  /** F5 (AC-actions-safety-and-invites, owner-approved 2026-11-18): items the safety check HELD (the AI said open but
   *  its quote was not found word for word), newest first. Never in `rows`, never in `unchecked`; shown in their own
   *  expanded group with Add as task / Dismiss. Each row's `heldReason` is the fixed code sentence. */
  held: ActionRow[];
  heldCounts: { all: number; email: number; teams: number; meeting: number };
}

/** F5 rule 1: the one reason that makes a not-checked item HELD. bad_shape / over cap / never judged stay "Not checked". */
export const HELD_REASONS = ["quote_not_found", "no_task_record"] as const;
export type HeldReason = (typeof HELD_REASONS)[number];
/** AC-actions-no-orphans: why a HELD row is held. The stored reasons above, plus two read-time ones for an `open`
 *  verdict with no home: its proposal row was deleted (G4-a), or it has a proposal but no section (G4-b). The legacy
 *  open-with-no-proposal rows (AC-12) read as `no_task_record`. */
export type HeldRowReason = HeldReason | "proposal_gone" | "no_section";
/** F5 rule 4 / F5-12: the plain-words reason shown on a held row. Fixed, written in code; never model text. */
export const HELD_REASON_TEXT: Record<HeldRowReason, string> = {
  quote_not_found: "Held back: the AI's supporting quote didn't match the message word for word, so it wasn't added automatically.",
  no_task_record: "Held back: the AI's to-do couldn't be matched to the message closely enough to add it automatically.",
  proposal_gone: "Held back: the suggested task for this item was removed, so it isn't on your list automatically.",
  no_section: "Held back: the AI couldn't tell what kind of item this is, so it wasn't sorted automatically.",
};
/** F5 rule 4: the label over the model's quote on a held row (it never claims the quote is real). */
export const HELD_QUOTE_LABEL = "AI's quote (not found in the message)";
/** AC-14: the label per held reason. Only quote_not_found says the quote was not found: every other held quote WAS
 *  admitted as verbatim. Fixed, in code; never model text. */
export const HELD_QUOTE_LABELS: Record<HeldRowReason, string> = {
  quote_not_found: HELD_QUOTE_LABEL,
  no_task_record: "AI's quote",
  proposal_gone: "AI's quote",
  no_section: "AI's quote",
};
/** F5 rule 6: the group's title. */
export const HELD_GROUP_LABEL = "Held by the safety check";
/** Pure (F5-1 / F5-2): is this candidate HELD (current verdict not_checked for quote_not_found)? */
export function isHeldCandidate(c: Pick<ActionCandidate, "status" | "notCheckedReason">): boolean {
  return c.status === "not_checked" && (HELD_REASONS as readonly string[]).includes(c.notCheckedReason ?? "");
}

const LISTED_STATES = new Set(["proposed", "untriaged"]);
/** Pure: does the page list an item backed by a proposal in this state? (The ONE listed-states rule; the held click
 *  reads it too, NORT-7.) Exact strings; null / absent = no. */
export function proposalStateListed(state: string | null | undefined): boolean {
  return LISTED_STATES.has(state ?? "");
}
const ms = (iso: string | null) => {
  const v = Date.parse(String(iso ?? ""));
  return Number.isFinite(v) ? v : 0;
};

/**
 * Pure, THE SELECTION (Tier 1). In this order, each candidate is:
 *   not_checked (or open with no backing row)            -> hidden by a What-shows switch (the same switches, same
 *                                                           order, as a judged row) -> counted in hidden; otherwise
 *                                                           counted notChecked AND listed in `unchecked` (2026-11-17:
 *                                                           it used to be counted only, so "All time" added nothing
 *                                                           visible while the backlog was being judged);
 *   none + answered by the owner's reply                 -> the "Answered by your reply" group (never counted);
 *   none                                                 -> dropped;
 *   on the board already / backing proposal decided     -> resolved, dropped;
 *   corrected (Wrong?) on this same version              -> the Corrected list (Undo), never counted;
 *   hidden by a What-shows switch                         -> counted in hidden, never listed;
 *   otherwise                                            -> a row.
 * Counts are computed FROM the rows, so Email + Teams + Meetings = All = the sum of the sections (AC-D-2).
 */
/** Which What-shows switch hides a candidate, or null when none does. */
export type WhatShowsHideReason = "uninvolved" | "sources" | "category" | "sender";

/** Pure: THE What-shows rule, in its one order (uninvolved chat, source off, hidden category, hidden list sender).
 *  `selectActionItems` counts with it and `buildCandidates` passes it to the Teams same-ask collapse, so an item the
 *  page will hide never wins a collapse over one it will list (verify-2 orphan fix, 2026-11-18). */
export function whatShowsHideReason(s: ActionsSettings): (c: Pick<ActionCandidate, "uninvolved" | "source" | "category" | "listSender">) => WhatShowsHideReason | null {
  const hiddenCats = new Set<string>(s.hideCategories);
  const hiddenSenders = new Set(s.hiddenSenders);
  return (c) => {
    if (c.uninvolved && s.hideUninvolvedChats) return "uninvolved";
    if (!s.sources[c.source]) return "sources";
    if (c.category && hiddenCats.has(c.category)) return "category";
    if (c.listSender && hiddenSenders.has(c.listSender)) return "sender";
    return null;
  };
}

export function selectActionItems(cands: readonly ActionCandidate[], s: ActionsSettings): ActionsSelection {
  const out: ActionsSelection = {
    rows: [],
    answered: [],
    corrected: [],
    counts: { all: 0, email: 0, teams: 0, meeting: 0 },
    sectionCounts: { needs_reply: 0, todo: 0, fyi: 0, meetings: 0 },
    hidden: { total: 0, categories: {}, uninvolved: 0, sources: 0, senders: 0 },
    notChecked: 0,
    unchecked: [],
    uncheckedCounts: { all: 0, email: 0, teams: 0, meeting: 0 },
    held: [],
    heldCounts: { all: 0, email: 0, teams: 0, meeting: 0 },
  };
  const toRow =(c: ActionCandidate, section: ActionSection): ActionRow => ({
    ...c.display,
    id: c.proposalId ?? "",
    source: c.source,
    section,
    state: c.proposalState ?? "proposed",
    itemKey: c.itemKey,
    category: c.category,
    kind: c.kind,
    at: c.at,
    fromList: !!c.listSender,
    listSender: c.listSender,
  });
  const whatShows = whatShowsHideReason(s);
  /** The What-shows switches, in ONE order for judged and not-checked items alike: a switch that hides an item hides
   *  it whether or not it has been judged yet (2026-11-17). Counts it in `hidden` and returns true when it hides. */
  const hiddenBySettings = (c: ActionCandidate): boolean => {
    const why = whatShows(c);
    if (why === "uninvolved") {
      out.hidden.uninvolved++;
    } else if (why === "sources") {
      out.hidden.sources++;
    } else if (why === "category") {
      const k = c.category as HideableCategory;
      out.hidden.categories[k] = (out.hidden.categories[k] ?? 0) + 1;
    } else if (why === "sender") {
      out.hidden.senders++;
    } else {
      return false;
    }
    out.hidden.total++;
    return true;
  };
  /** X-5 follow-up (2026-11-18): a re-judge keeps the item's earlier proposal id WHATEVER the new status, so a
   *  not-checked or held verdict can carry a proposal the owner already decided. That decision stands: a proposal
   *  that left the listed states (approved / completed / dismissed / delegated / corrected) is resolved, and a Wrong?
   *  on this same item version keeps it in the Corrected list (with Undo). Returns true when the item is not listed. */
  const ownerDecided = (c: ActionCandidate): boolean => {
    if (!c.proposalId) return false;
    if (!proposalStateListed(c.proposalState)) return true;
    if (correctionHides(c.correction, c.itemKey)) {
      out.corrected.push(toRow(c, c.section ?? "needs_reply"));
      return true;
    }
    return false;
  };
  const pushUnchecked = (c: ActionCandidate) => {
    if (ownerDecided(c)) return;
    if (!hiddenBySettings(c)) out.unchecked.push(toRow(c, c.section ?? "needs_reply"));
  };
  /** F5: a HELD item. Resolved once the owner decided it (Add as task / Dismiss wrote a proposal id back and that
   *  proposal left the listed states) or it is already on the board; otherwise the What-shows switches apply (same
   *  order as every item, F5 rule 3) and it is listed in `held`. A rescue proposal still `proposed` (its action failed
   *  after it was created) keeps the row, with that id, so the next click re-uses it (F5-8). */
  const pushHeld = (c: ActionCandidate, reason: HeldRowReason) => {
    if (c.onBoard) return;
    if (ownerDecided(c)) return;
    if (hiddenBySettings(c)) return;
    out.held.push({ ...toRow(c, c.section ?? "needs_reply"), heldReason: HELD_REASON_TEXT[reason], heldQuoteLabel: HELD_QUOTE_LABELS[reason] });
  };
  for (const c of cands) {
    // AC-3.32 / AC-3.33: an auto-added (Outlook label) item is shown CLOSED with its approved state ("Added to board"),
    // so the owner sees what happened; the What-shows switches still apply. Never counted, never offered again.
    if (c.autoAdded && c.proposalId && c.proposalState === "approved") {
      if (!hiddenBySettings(c)) out.rows.push(toRow(c, c.section ?? "todo"));
      continue;
    }
    if (isHeldCandidate(c)) {
      pushHeld(c, c.notCheckedReason as HeldReason);
      continue;
    }
    if (c.status === "not_checked") {
      pushUnchecked(c);
      continue;
    }
    if (c.status === "none") {
      if (c.answeredByReply && c.source === "email" && c.section) out.answered.push(toRow(c, c.section));
      else if (c.answeredByReply) out.answered.push(toRow(c, "needs_reply"));
      continue;
    }
    if (c.onBoard) continue;
    // AC-actions-no-orphans: an open item with no home is HELD (actionable), never read-only "Not checked yet":
    // no proposal (the legacy rows, AC-12; or its proposal was deleted, G4-a), or a proposal but no section (G4-b).
    if (!c.proposalId) {
      // NORT-10b: the proposal read failed, so this item's proposal may be decided: read-only, as before G4-a.
      if (c.proposalUnread) {
        pushUnchecked(c);
        continue;
      }
      pushHeld(c, c.proposalMissing ? "proposal_gone" : "no_task_record");
      continue;
    }
    if (!c.section) {
      pushHeld(c, "no_section");
      continue;
    }
    if (!LISTED_STATES.has(c.proposalState ?? "")) continue;
    if (correctionHides(c.correction, c.itemKey)) {
      out.corrected.push(toRow(c, c.section));
      continue;
    }
    if (hiddenBySettings(c)) continue;
    out.rows.push(toRow(c, c.section));
  }
  const order = new Map(ACTION_SECTION_ORDER.map((x, i) => [x, i]));
  out.rows.sort((a, b) => (order.get(a.section) ?? 9) - (order.get(b.section) ?? 9) || ms(b.at) - ms(a.at));
  out.answered.sort((a, b) => ms(b.at) - ms(a.at));
  out.unchecked.sort((a, b) => ms(b.at) - ms(a.at));
  out.held.sort((a, b) => ms(b.at) - ms(a.at));
  for (const r of out.held) {
    out.heldCounts.all++;
    out.heldCounts[r.source]++;
  }
  for (const r of out.unchecked) {
    out.notChecked++;
    out.uncheckedCounts.all++;
    out.uncheckedCounts[r.source]++;
  }
  for (const r of out.rows) {
    if (r.state === "approved") continue; // AC-3.32: a closed auto-added row is shown, not counted as open work
    out.counts.all++;
    out.counts[r.source]++;
    out.sectionCounts[r.section]++;
  }
  return out;
}

/** Pure (2026-11-17): the type tab after a range change. Changing the range resets it to "All", so the owner is never
 *  left filtered to a tab that is empty in the new range; any other re-render keeps the tab. */
export function tabAfterRangeChange<T extends string>(tab: T | "all", prevRange: ActionsRange, nextRange: ActionsRange): T | "all" {
  return prevRange === nextRange ? tab : "all";
}

/** Pure (2026-11-17): a short plain-text preview of a message (tags dropped, whitespace collapsed, bounded). */
export const PREVIEW_MAX = 280;
export function plainPreview(text: string | null | undefined): string | null {
  const t = String(text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > PREVIEW_MAX ? `${t.slice(0, PREVIEW_MAX - 1).trimEnd()}…` : t;
}

/** Pure (2026-11-17): the type-tab counts. A tab counts the open judged rows AND the not-checked items of that type,
 *  so a tab never reads 0 while the "Not checked yet" section under it lists items. F5-10: and the HELD items. */
export function tabCounts(open: readonly ActionRow[], unchecked: readonly ActionRow[], held: readonly ActionRow[] = []): Record<"all" | ActionSource, number> {
  const c: Record<"all" | ActionSource, number> = { all: 0, email: 0, teams: 0, meeting: 0 };
  for (const r of [...open, ...unchecked, ...held]) {
    c.all++;
    c[r.source]++;
  }
  return c;
}

/** Pure: the counts of the rows a source filter leaves visible (AC-D-1..D-3). */
export function filterRows(rows: readonly ActionRow[], filter: "all" | ActionSource): ActionRow[] {
  return filter === "all" ? [...rows] : rows.filter((r) => r.source === filter);
}

/** Pure (AC-I-8, X-6): the bell (chat.email_replies) rows an Actions Done / Dismiss settles, from the backing
 *  proposal's source refs. Email: the message's feed id; Teams: the chat id. Meetings have no bell row. */
export function bellTargetsFor(refs: readonly { source: string; sourceItemId: string }[]): { emailGraphIds: string[]; chatIds: string[] } {
  const emailGraphIds = new Set<string>();
  const chatIds = new Set<string>();
  for (const r of refs) {
    if (r.source === "email" && r.sourceItemId && !r.sourceItemId.includes(":conv:") && !r.sourceItemId.includes(":msg:")) emailGraphIds.add(`feed:${r.sourceItemId}`);
    if (r.source === "teams" && r.sourceItemId) {
      const chat = chatIdOfTeamsItem(r.sourceItemId);
      if (chat) chatIds.add(chat);
    }
  }
  return { emailGraphIds: [...emailGraphIds], chatIds: [...chatIds] };
}

/** Pure: a Teams ledger source_item_id is `encodeURIComponent(chatId) + ":" + encodeURIComponent(messageId)`
 *  (source-item.ts teamsSourceItemId), so the ONE raw colon separates them; the chat id is decoded back. */
export function chatIdOfTeamsItem(sourceItemId: string): string | null {
  const i = sourceItemId.indexOf(":");
  if (i <= 0) return null;
  try {
    return decodeURIComponent(sourceItemId.slice(0, i));
  } catch {
    return null;
  }
}
