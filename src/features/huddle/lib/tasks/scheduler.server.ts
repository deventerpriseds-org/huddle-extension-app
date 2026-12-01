// General recurring-job dispatcher, resident in the Huddle app + Azure Huddle PG (NOT supabase). It is
// driven by the SAME every-minute heartbeat that already drains durable turns and fires reminders (the
// run-turn route journey's pg_cron pokes). Each tick it: (1) makes sure every user with an open backlog
// has an auto-groom job, then (2) claims all DUE jobs and fires each in its own request (fire-and-forget
// self-POST, like kickNextChunk) so heavy work never blocks the tick. Adding a new recurring job type =
// one case in fireJob + a row — no new cron, no new secret. next_run_at is DST-correct (evaluated in the
// job's IANA tz), so fixed local times (e.g. 4/8/12/14/18/22 ET) hold year-round.

import {
  claimDueScheduledJobs,
  getUsersWithOpenBacklog,
  retireDuplicateScheduledJobs,
  setScheduledJobNextRun,
  upsertScheduledJob,
  type ScheduledJob,
} from "./tasks.server";
import {
  resolveJobCadence,
  isJobEnabled,
  DEFAULT_TZ,
  type JobCadence,
  type JobTypeKey,
} from "../identity/scheduling-config.server";

// Cadences (which hours, which days) are a user-editable Setting (Settings → Account → Scheduling),
// not a hardcoded constant — see scheduling-config.server.ts. SCHEDULING_DEFAULTS there is what a
// brand-new user starts with; resolveJobCadence() is what actually runs, per-user, live.

/** ms to add to a UTC instant so that formatting it in `tz` yields the same wall-clock — i.e. tz offset. */
function tzOffsetMs(tz: string, date: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(dtf.formatToParts(date).map((x) => [x.type, x.value])) as Record<
    string,
    string
  >;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUTC - date.getTime();
}

/** The UTC instant for local wall-clock `hour`:00 on a given local Y/M/D in `tz` (DST-correct). */
function localWallToUtc(tz: string, year: number, month1: number, day: number, hour: number): Date {
  const guess = Date.UTC(year, month1 - 1, day, hour, 0, 0);
  // Correct the guess by the tz offset in effect at that instant (good enough; DST-boundary hours are
  // not in our schedule and a 1h edge slip is harmless given the change-gate).
  return new Date(guess - tzOffsetMs(tz, new Date(guess)));
}

/** Next UTC instant strictly after `from` whose local (tz) time is one of `hours`:00, optionally
 * restricted to specific local weekdays (`daysOfWeek`, Date.getDay() convention: 0=Sun..6=Sat;
 * omitted/empty = every day). Scans a full 8-day window so a single-day-of-week cadence (e.g.
 * "Monday only") always finds its next occurrence, not just a 3-day lookahead built for daily use. */
export function computeNextRun(
  hours: number[],
  tz: string,
  from: Date,
  daysOfWeek?: number[],
  everyMinutes?: number,
): Date {
  // Sub-hourly: `from + N min` if that instant is still inside an active hour on an allowed day;
  // otherwise the start of the next active hour (the hourly scan below).
  if (everyMinutes && everyMinutes > 0 && everyMinutes < 60) {
    const cand = new Date(from.getTime() + everyMinutes * 60_000);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour: "2-digit",
        hour12: false,
        weekday: "short",
      })
        .formatToParts(cand)
        .map((x) => [x.type, x.value]),
    ) as Record<string, string>;
    const h = +parts.hour % 24;
    const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
    const dayOk = !daysOfWeek?.length || daysOfWeek.includes(dow);
    if (dayOk && hours.includes(h)) return cand;
  }
  return computeHourlyNextRun(hours, tz, from, daysOfWeek);
}

function computeHourlyNextRun(
  hours: number[],
  tz: string,
  from: Date,
  daysOfWeek?: number[],
): Date {
  const slots = [...new Set(hours.filter((h) => Number.isInteger(h) && h >= 0 && h <= 23))].sort(
    (a, b) => a - b,
  );
  if (!slots.length) return new Date(from.getTime() + 3_600_000);
  const dayFilter = daysOfWeek && daysOfWeek.length ? new Set(daysOfWeek) : null;
  // Anchor on the local calendar day of `from`, scan today + next 7 days (a full week, so a
  // single-weekday cadence is guaranteed to find its next slot) for the first future match.
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(from);
  const lp = Object.fromEntries(local.map((x) => [x.type, x.value])) as Record<string, string>;
  let y = +lp.year;
  let m = +lp.month;
  let d = +lp.day;
  for (let dayOffset = 0; dayOffset < 8; dayOffset++) {
    const localNoon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    const localDow = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(
      localNoon,
    );
    const dowIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(localDow);
    if (!dayFilter || dayFilter.has(dowIndex)) {
      for (const h of slots) {
        const cand = localWallToUtc(tz, y, m, d, h);
        if (cand.getTime() > from.getTime()) return cand;
      }
    }
    // advance one local day
    const next = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
    y = next.getUTCFullYear();
    m = next.getUTCMonth() + 1;
    d = next.getUTCDate();
  }
  return new Date(from.getTime() + 3_600_000);
}

/** One row description: the job-type key scheduling-config.server.ts knows it by, the id prefix,
 * and the job_type string stored on the row / matched in fireJob. Adding a new recurring job type is
 * one more entry here + a default in SCHEDULING_DEFAULTS + one more `fireJob` case — no new cron. */
const JOB_ROWS: { key: JobTypeKey; idPrefix: string; jobType: string }[] = [
  { key: "groom", idPrefix: "groom", jobType: "groom" },
  { key: "autowork", idPrefix: "autowork", jobType: "auto-work" },
  { key: "standup", idPrefix: "standup", jobType: "standup-digest" },
  { key: "reviewDigest", idPrefix: "review-digest", jobType: "review-digest" },
  { key: "reviewRecheck", idPrefix: "review-recheck", jobType: "review-recheck" },
  { key: "scheduleBrief", idPrefix: "schedule-brief", jobType: "schedule-brief" },
  { key: "priorityCheck", idPrefix: "priority-check", jobType: "priority-check" },
  { key: "inboundEmail", idPrefix: "inbound-email", jobType: "inbound-email" },
];

/** Reverse lookup: the `job_type` string stored on a row -> the JobTypeKey scheduling-config knows it
 * by, so a claimed job can re-resolve its EFFECTIVE cadence live rather than trusting whatever cadence
 * happens to be stored on the row (see runDueScheduledJobs — that stored value only gets refreshed by
 * ensureGroomJobs, which is gated on the user currently having an open backlog; a user with an empty
 * backlog at every post-config-change tick would otherwise keep firing on a stale cadence forever). */
const JOB_TYPE_KEY: Record<string, JobTypeKey> = Object.fromEntries(
  JOB_ROWS.map((r) => [r.jobType, r.key]),
);

/** The scheduled-job id for one job type and one OWNER. Keyed on the user, never an email: one
 *  person with two sign-in emails is one owner and must get ONE row per job type. Falls back to the
 *  email only when no user id resolves (an unlinked address), which can only ever be one row. */
export function scheduledJobId(idPrefix: string, email: string, userId: string | null): string {
  return userId ? `${idPrefix}-u-${userId}` : `${idPrefix}-${email}`;
}

/** Collapse backlog emails to one entry per OWNER, keeping the first email seen for each user. */
export function oneEmailPerUser(
  entries: { email: string; userId: string | null }[],
): { email: string; userId: string | null }[] {
  const seen = new Set<string>();
  const out: { email: string; userId: string | null }[] = [];
  for (const e of entries) {
    const owner = e.userId ? `u:${e.userId}` : `e:${e.email}`;
    if (seen.has(owner)) continue;
    seen.add(owner);
    out.push(e);
  }
  return out;
}

/**
 * Ensure every user with an open backlog has ONE row for every job type in JOB_ROWS (idempotent;
 * only new rows get a next_run seeded — an existing row's next_run_at is left alone so a pending
 * fire isn't disturbed, but `cadence` DOES refresh every tick, so a live Settings change to
 * hours/days takes effect on that job's next fire without needing to delete/recreate anything).
 * Any older row for the same user + job type (the pre-2026-10-15 per-EMAIL ids) is switched off.
 */
async function ensureGroomJobs(now: Date): Promise<void> {
  const { resolveScopeByEmail } = await import("../identity/identity.server");
  const emails = await getUsersWithOpenBacklog();
  const resolved = await Promise.all(
    emails.map(async (email) => ({ email, userId: (await resolveScopeByEmail(email)).userId })),
  );
  for (const { email, userId } of oneEmailPerUser(resolved)) {
    for (const row of JOB_ROWS) {
      const cadence: JobCadence = await resolveJobCadence(email, row.key);
      const id = scheduledJobId(row.idPrefix, email, userId);
      await upsertScheduledJob({
        id,
        jobType: row.jobType,
        targetEmail: email,
        cadence,
        nextRunAt: computeNextRun(
          cadence.hours,
          cadence.tz,
          now,
          cadence.daysOfWeek,
          cadence.everyMinutes,
        ).toISOString(),
        meta: {},
      });
      if (userId) await retireDuplicateScheduledJobs(row.jobType, userId, id);
    }
  }
}

/** Self-POST base URL + shared token, mirroring kickNextChunk. */
function selfBase(): string {
  const raw =
    (process.env.HUDDLE_APP_URL ?? "").trim() ||
    (process.env.WEBSITE_HOSTNAME ? `https://${process.env.WEBSITE_HOSTNAME}` : "");
  return raw.replace(/\/$/, "");
}

/** Fire one due job in its OWN request (fire-and-forget) so heavy work never blocks the heartbeat tick.
 * `job.cadence` is expected to already be the freshly-resolved value (see runDueScheduledJobs) — only
 * its `tz` is read here, to stamp the outbound timeZone. */
async function fireJob(job: ScheduledJob, slotId: string): Promise<void> {
  const token = (process.env.JOURNEY_PROXY_TOKEN ?? "").trim();
  const base = selfBase();
  if (!token || !base) return;
  const body = JSON.stringify({
    caller: { entra_email: job.target_email },
    timeZone: job.cadence?.tz ?? DEFAULT_TZ,
    runId: slotId,
  });
  const post = (path: string) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": token },
      body,
    }).catch(() => {});
  if (job.job_type === "groom") {
    // No force: a cadence fire respects the change-gate (an unchanged backlog is skipped).
    await post("/api/public/run-grooming");
  } else if (job.job_type === "auto-work") {
    // No force: a cadence fire is a no-op when there's nothing new to research.
    await post("/api/public/run-autowork");
  } else if (job.job_type === "standup-digest") {
    // No force: a cadence fire is a no-op when nothing happened and nothing is blocked.
    await post("/api/public/run-standup");
  } else if (job.job_type === "review-digest") {
    // No force: a cadence fire is a no-op when nothing is waiting in review.
    await post("/api/public/run-review-digest");
  } else if (job.job_type === "review-recheck") {
    // No force: a cadence fire is a no-op when no IN_REVIEW task's 48h ping is due yet.
    await post("/api/public/run-review-recheck");
  } else if (job.job_type === "schedule-brief") {
    // No force, same as every row above: an edition with nothing on it does not send.
    // WHICH EDITION is not in this body and is deliberately not stored on the job row — the route
    // derives it from the local hour (before noon = today's, after = tomorrow's). Storing it would
    // mean a user who edits `scheduleBrief.hours` gets whichever edition was frozen in at write
    // time, which is the stale-cadence trap the JOB_TYPE_KEY comment above already describes.
    await post("/api/public/run-schedule-brief");
  } else if (job.job_type === "priority-check") {
    // No force: an empty priority band sends nothing. The edition (morning/evening) is derived from
    // the local hour in the route, for the same stale-cadence reason as schedule-brief above.
    await post("/api/public/run-priority-check");
  } else if (job.job_type === "inbound-email") {
    // No force: a run with no new email from a person sends nothing, and each message is announced
    // once ever (its turn id), so overlapping fires and the 12h lookback never double-notify.
    await post("/api/public/run-inbound-email");
  }
  // Future: else if (job.job_type === "ceremony") { ... POST run-ceremony ... }
}

/**
 * One heartbeat tick of the scheduler: register groom jobs for active users, claim every due job, set
 * each job's next fire time, and fire it decoupled. Returns how many jobs were dispatched. Safe to call
 * every minute — idle ticks are one small indexed query.
 */
export async function runDueScheduledJobs(): Promise<number> {
  const now = new Date();
  // Fireflies meeting minutes (2026-11-10): the webhook only queues a meeting; this heartbeat emails the
  // minutes and saves the transcript. STARTED here and awaited only at the very end, so it runs ALONGSIDE
  // the existing jobs and a slow Luna call can never delay them. One meeting per tick; never throws.
  // Each heartbeat pass runs as a background AI job (lib/ai-quota, 2026-11-17): a quota error inside it raises the
  // ONE bell + Iris alert, a success clears it. No owner is passed: the alert falls back to the feed owner.
  const asJob = <T,>(job: string, fn: () => Promise<T>): Promise<T> =>
    import("../ai-quota/ai-quota.server").then((q) => q.runAsAiJob(job, null, fn), () => fn());
  const fireflies = asJob("Meeting minutes and triage", () => import("../fireflies/fireflies.server")
    .then((m) => m.processDueFirefliesMeetings(1)))
    .catch(() => 0);
  // Correspondence ingest (2026-11-12): Teams log + email feed -> processing ledger. Same shape as Fireflies:
  // started here, awaited at the end, never throws, OFF (zero work) unless HUDDLE_ONEDRIVE_FEEDS turns it on.
  const correspondence = asJob("Correspondence and Actions classifier", () => import("../correspondence/ingest.server")
    .then((m) => m.runCorrespondenceIngest()))
    .catch(() => null);
  // Task proposals (2026-11-12, AC section 5): Fireflies transcripts -> proposals, and the evening checklist
  // in Iris's 1:1. Same shape again; OFF (zero work) unless correspondence.proposals is literally true.
  const proposals = asJob("Task proposals", () => import("../proposals/proposals.server")
    .then((m) => m.runProposalsPass()))
    .catch(() => undefined);
  // Trinnex Library (2026-11-20): uploaded files -> text -> Trinnex memory. Same shape; one file per tick; never throws.
  const trinnexLibrary = asJob("Trinnex Library", () => import("../trinnex/library.server")
    .then((m) => m.processDueLibraryItems(1)))
    .catch(() => 0);
  // Trinnex meetings (memory v2, 2026-12-01, AC-W37): the QUEUED meeting ingest (one meeting per tick, resumable,
  // its own lease) plus the action-item re-sync. Same shape; off while the Trinnex DB is not configured; never throws.
  const trinnexMeetings = asJob("Trinnex meetings", () => import("../trinnex/meeting-ingest.server")
    .then((m) => m.processDueMeetingIngests(1)))
    .catch(() => 0);
  // Trinnex orphan sweeper (loop-2 backstop, 2026-11-20): deletes Trinnex passages/facts whose source has not been
  // live for 10+ minutes. Same shape; no AI call; throttled to once per 15 min per process; never throws.
  const trinnexSweep = import("../trinnex/memory.server")
    .then((m) => m.sweepTrinnexOrphansIfDue())
    .catch(() => null);
  try {
    await ensureGroomJobs(now);
  } catch {
    /* best-effort registration — never fail the tick on it */
  }
  // Minute-granular confirm-intent delivery: fire each armed ask at ITS jittered instant (random fan-out
  // across the working day) instead of batching to the 3x/day auto-work pass. Arming stays on the
  // auto-work/groom passes (and right after each send); each send is a compare-and-set claim
  // (claimConfirmAskSend) so this never double-sends. Never throws.
  try {
    const { fireDueConfirmAsks } = await import("./autowork.server");
    await asJob("Confirm-intent asks", () => fireDueConfirmAsks(now));
  } catch {
    /* best-effort — a confirm-ask delivery hiccup must never break the heartbeat */
  }
  let claimed: ScheduledJob[] = [];
  try {
    claimed = await claimDueScheduledJobs(20);
  } catch {
    await fireflies;
    await correspondence;
    await proposals;
    await trinnexLibrary;
    await trinnexMeetings;
    await trinnexSweep;
    return 0;
  }
  let fired = 0;
  for (const job of claimed) {
    // Re-resolve the EFFECTIVE cadence live rather than trusting job.cadence as claimed — that stored
    // value only gets refreshed opportunistically by ensureGroomJobs (gated on open-backlog membership),
    // so a user with no open backlog at the ticks since a Settings change would otherwise keep this job
    // firing on its old cadence indefinitely (it reschedules itself from whatever cadence it fired with).
    const key = JOB_TYPE_KEY[job.job_type];
    let cadence = job.cadence;
    if (key) {
      try {
        cadence = await resolveJobCadence(job.target_email, key);
      } catch {
        /* resolveJobCadence already falls back to the default internally; this catch is belt-and-braces */
      }
    }
    const tz = cadence?.tz ?? DEFAULT_TZ;
    const hours = cadence?.hours?.length ? cadence.hours : [8];
    const daysOfWeek = cadence?.daysOfWeek;
    // Advance to the real next slot (claim held it ~90s; overwrite with the true next fire time).
    try {
      await setScheduledJobNextRun(
        job.id,
        computeNextRun(hours, tz, now, daysOfWeek, cadence?.everyMinutes).toISOString(),
        cadence,
      );
    } catch {
      /* if this fails the 90s hold retries the job later — idempotent slot id prevents a double run */
    }
    // Switched off by the user (e.g. Meetings → "Automatic stand-up"): the next run was advanced above,
    // so switching it back on resumes at the next listed hour; nothing fires now. Manual runs never
    // pass through here, so they keep working either way.
    if (!isJobEnabled(cadence)) continue;
    // Stable per-slot id (local hour bucket) so a retry within the same slot can't double-fire the job.
    const slotKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    })
      .format(now)
      .replace(/[^0-9]/g, "");
    void fireJob({ ...job, cadence }, `${job.id}-${slotKey}`);
    fired++;
  }
  await fireflies; // keep the request alive until the minutes pass finishes (it never throws)
  await correspondence; // same for the correspondence pass (never throws; bounded by PASS_BUDGET_MS)
  await proposals; // same for the proposals pass (never throws; transcripts bounded at 25s)
  await trinnexLibrary; // same for the Trinnex Library pass (never throws; one file per tick)
  await trinnexMeetings; // same for the queued Trinnex meeting ingest (never throws; one meeting per tick)
  await trinnexSweep; // same for the Trinnex orphan sweep (never throws; at most once per 15 min)
  return fired;
}
