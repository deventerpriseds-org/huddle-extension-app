// WHAT:       Azure PG storage for Fireflies meeting minutes: (1) the owner's minutes settings (source,
//             recipients, update emails) and (2) a per-meeting processing ledger recording what happened
//             to each meeting -- minutes source, email result, OneDrive result -- which is also the
//             idempotency record that stops a webhook retry from emailing the same minutes twice.
// WHY:        Owner handoff 2026-11-10: "Make the handler idempotent. A webhook retry must not send
//             duplicate meeting-minutes email. Record the event/meeting processing status and email
//             delivery result." Settings follow the config-centric rule (code seeds, owner changes).
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   scripts/fireflies-minutes.test.ts; .claude/actions.md ACT:fireflies-minutes.
//
// Pool/bootstrap pattern copied from email-replies.server.ts. Never stores transcript text or secrets:
// only ids, titles, statuses, short error codes and a content hash.
import type { Pool } from "pg";
import { getSharedPool } from "../db/shared-pool.server";
import { MAX_UNFINISHED_PASSES } from "./minutes";

let _pool: Pool | null = null;
function getPool(): Pool {
  if (_pool) return _pool;
  if (!process.env.AZURE_PG_URL) throw new Error("AZURE_PG_URL not configured");
  _pool = getSharedPool();
  return _pool;
}

const BOOTSTRAP_SQL = `
CREATE SCHEMA IF NOT EXISTS chat;
CREATE TABLE IF NOT EXISTS chat.meeting_minutes_settings (
  owner_email    TEXT PRIMARY KEY,
  minutes_source TEXT NOT NULL DEFAULT 'fireflies',   -- fireflies | luna
  recipients     TEXT[],                               -- NULL = the owner's own linked addresses
  update_emails  BOOLEAN NOT NULL DEFAULT false,       -- email again when Fireflies reprocesses a meeting
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS chat.fireflies_meetings (
  meeting_id      TEXT PRIMARY KEY,
  owner_email     TEXT NOT NULL,
  title           TEXT,
  meeting_at      TIMESTAMPTZ,
  deliveries      INT NOT NULL DEFAULT 0,               -- webhook deliveries seen (retries + resends)
  minutes_source  TEXT,                                 -- the source used for the last email attempt
  summary_kind    TEXT,                                 -- custom | standard | luna
  content_hash    TEXT,                                 -- hash of the minutes last emailed
  email_status    TEXT,                                 -- NULL | sending | sent | failed
  email_recipients TEXT[],
  email_sent_at   TIMESTAMPTZ,
  email_error     TEXT,
  emails_sent     INT NOT NULL DEFAULT 0,
  onedrive_status TEXT,                                 -- saved | failed
  onedrive_path   TEXT,
  onedrive_error  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Work queue (2026-11-10, verify loop 1): the webhook only RECORDS a delivery and answers fast (Fireflies
-- gives an endpoint 30s and does not retry a timed-out request); the existing once-a-minute run-turn
-- heartbeat (scheduler.server runDueScheduledJobs) does the work under a per-meeting LEASE, so two
-- workers can never process one meeting at once and a crashed worker's lease simply expires.
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS pending_email BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS pending_onedrive BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS last_event TEXT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS last_reprocessed_at BIGINT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
-- Verify loop 2 (2026-11-11). D7: a delivery that arrived WHILE a worker held the lease was wiped when the
-- worker cleared the pending flags. queue_version is bumped by every delivery; a worker clears a flag only
-- if the version it claimed is still current, otherwise the meeting is simply worked again. D8: attempts
-- now count FAILED passes only (a "waiting for the summary" poll is not a failure), and running out of
-- attempts records a final, visible failure instead of leaving the row stuck.
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS queue_version BIGINT NOT NULL DEFAULT 0;
-- Verify loop 3 (2026-11-12), D9: a pass the host stops before it finishes never reaches releaseMeeting,
-- so attempts never moved and the meeting was retried every 3 minutes forever. Every claim now adds one
-- unfinished pass and every release resets it; MAX_UNFINISHED_PASSES in a row ends in a visible failure.
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS unfinished_passes INT NOT NULL DEFAULT 0;
-- Trinnex Meetings triage (2026-11-20, AC-trinnex-workspace.md section 1). The Fireflies title column is never written by
-- triage (AC-T1/T2: recordMeetingInfo keeps COALESCE-ing it); the owner's edit lives in display_title. speaker_map is
-- {"Speaker 3": "<person>"}; onedrive_file_name is the owner's chosen transcript name, which the writer uses (AC-T8).
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS display_title TEXT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS series TEXT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS participants TEXT[];
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS speaker_map JSONB;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS triaged_at TIMESTAMPTZ;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS title_with_participants BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS onedrive_file_name TEXT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_state TEXT;   -- NULL | queued | ingested | not_configured | failed
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_error TEXT;
-- Trinnex memory v2 (2026-12-01, AC-W36..W44): QUEUED meeting ingest (trinnex/meeting-ingest.server.ts). Its OWN lease
-- and attempt columns: the minutes worker's lease_until / attempts / next_attempt_at above are never touched by it
-- (AC-W43). generation is bumped by every save-with-memory and Retry; started_generation records that generation's
-- first run replaced the source (later runs of the same generation RESUME). trinnex_owner = the owner key the save
-- resolved (what memory rows are stamped with); trinnex_actions_hash = the last copied action-item fingerprint.
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_generation BIGINT NOT NULL DEFAULT 0;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_started_generation BIGINT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_lease_until TIMESTAMPTZ;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_owner TEXT;
ALTER TABLE chat.fireflies_meetings ADD COLUMN IF NOT EXISTS trinnex_actions_hash TEXT;
-- The owner's people list (AC-T14/T15). The owner himself is never a row: he is pinned first at read time.
CREATE TABLE IF NOT EXISTS chat.trinnex_people (
  owner_email TEXT NOT NULL,
  name_key    TEXT NOT NULL,          -- lower-cased, whitespace-collapsed: case-insensitive dedup
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_email, name_key)
);
CREATE INDEX IF NOT EXISTS fireflies_meetings_due_idx ON chat.fireflies_meetings(next_attempt_at)
  WHERE pending_email OR pending_onedrive;
`;

let bootstrapped: Promise<void> | null = null;
/** Exported for the Trinnex meetings store, which reads/writes the columns this bootstrap adds. */
export async function ensureMinutesSchema(): Promise<void> {
  return ensureBootstrapped();
}
async function ensureBootstrapped() {
  if (bootstrapped) return bootstrapped;
  bootstrapped = (async () => {
    await getPool().query(BOOTSTRAP_SQL);
  })();
  try {
    await bootstrapped;
  } catch (e) {
    bootstrapped = null;
    throw e;
  }
}

export interface MinutesSettingsRow {
  minutes_source: string | null;
  recipients: string[] | null;
  update_emails: boolean | null;
}

export async function getMinutesSettings(owner: string): Promise<MinutesSettingsRow | null> {
  await ensureBootstrapped();
  const r = await getPool().query<MinutesSettingsRow>(
    `SELECT minutes_source, recipients, update_emails FROM chat.meeting_minutes_settings WHERE owner_email = lower($1)`,
    [owner],
  );
  return r.rows[0] ?? null;
}

export async function setMinutesSettings(
  owner: string,
  s: { minutes_source: string; recipients: string[] | null; update_emails: boolean },
): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `INSERT INTO chat.meeting_minutes_settings (owner_email, minutes_source, recipients, update_emails, updated_at)
     VALUES (lower($1), $2, $3, $4, now())
     ON CONFLICT (owner_email) DO UPDATE SET minutes_source = EXCLUDED.minutes_source,
       recipients = EXCLUDED.recipients, update_emails = EXCLUDED.update_emails, updated_at = now()`,
    [owner, s.minutes_source, s.recipients, s.update_emails],
  );
}

export interface MeetingRow {
  meeting_id: string;
  owner_email: string;
  title: string | null;
  meeting_at: string | null;
  deliveries: number;
  minutes_source: string | null;
  summary_kind: string | null;
  content_hash: string | null;
  email_status: string | null; // NULL | sent | failed
  email_recipients: string[] | null;
  email_sent_at: string | null;
  email_error: string | null;
  emails_sent: number;
  onedrive_status: string | null;
  onedrive_path: string | null;
  onedrive_error: string | null;
  pending_email: boolean;
  pending_onedrive: boolean;
  last_event: string | null;
  last_reprocessed_at: string | null;
  attempts: number;
  queue_version: string; // BIGINT comes back as a string from pg
  /** Trinnex AC-T8: the owner's chosen transcript file name (NULL = fireflies-<id>.md). */
  onedrive_file_name?: string | null;
  created_at: string;
  updated_at: string;
}

/** Record one webhook delivery and queue the work it implies. Fast (one statement).
 *  - a first delivery queues OneDrive + email
 *  - a RESEND (reprocessed_at newer than stored) queues OneDrive again, and email again (the worker then
 *    sends only if the owner's update-emails switch is on AND the content really changed)
 *  - a retry / out-of-order copy (reprocessed_at not newer) only bumps the delivery count
 *  - meeting.summarized re-queues the email when no minutes have been sent yet (Fireflies-summary mode
 *    waits for it). */
export async function recordWebhook(
  meetingId: string,
  owner: string,
  event: string,
  reprocessedAt: number | null,
): Promise<{ queued: boolean }> {
  await ensureBootstrapped();
  const r = await getPool().query<{ queued: boolean }>(
    `INSERT INTO chat.fireflies_meetings (meeting_id, owner_email, deliveries, last_event, last_reprocessed_at,
        pending_email, pending_onedrive, next_attempt_at)
     VALUES ($1, lower($2), 1, $3, $4, true, true, now())
     ON CONFLICT (meeting_id) DO UPDATE SET
       deliveries = chat.fireflies_meetings.deliveries + 1,
       last_event = EXCLUDED.last_event,
       last_reprocessed_at = GREATEST(chat.fireflies_meetings.last_reprocessed_at, EXCLUDED.last_reprocessed_at),
       pending_onedrive = chat.fireflies_meetings.pending_onedrive
         OR (EXCLUDED.last_reprocessed_at IS NOT NULL
             AND EXCLUDED.last_reprocessed_at > COALESCE(chat.fireflies_meetings.last_reprocessed_at, 0))
         OR chat.fireflies_meetings.onedrive_status IS DISTINCT FROM 'saved'
         OR EXCLUDED.last_event = 'meeting.summarized',   -- the file gains the summary once it exists
       pending_email = chat.fireflies_meetings.pending_email
         OR (EXCLUDED.last_reprocessed_at IS NOT NULL
             AND EXCLUDED.last_reprocessed_at > COALESCE(chat.fireflies_meetings.last_reprocessed_at, 0))
         OR chat.fireflies_meetings.email_status IS DISTINCT FROM 'sent',
       attempts = 0,
       unfinished_passes = 0,
       queue_version = chat.fireflies_meetings.queue_version + 1,
       next_attempt_at = now(),
       updated_at = now()
     RETURNING (pending_email OR pending_onedrive) AS queued`,
    [meetingId, owner, event, reprocessedAt],
  );
  return { queued: !!r.rows[0]?.queued };
}

/** Lease up to `limit` meetings whose work is due. SKIP LOCKED + the lease mean a meeting is worked by
 *  at most one heartbeat at a time; a crashed worker's lease lapses after 3 minutes. */
export async function claimDueMeetings(
  limit: number,
  maxAttempts = 12,
  maxUnfinished = MAX_UNFINISHED_PASSES,
): Promise<MeetingRow[]> {
  await ensureBootstrapped();
  const pool = getPool();
  // D9: meetings whose last passes were all stopped before finishing (lease lapsed, never released) get a
  // VISIBLE final failure here, since no worker will ever release them. A 'sent' email stays 'sent'.
  await pool.query(
    `UPDATE chat.fireflies_meetings SET
        email_status = CASE WHEN pending_email AND email_status IS DISTINCT FROM 'sent' THEN 'failed' ELSE email_status END,
        email_error = CASE WHEN pending_email THEN 'gave_up:pass_did_not_finish' ELSE email_error END,
        onedrive_status = CASE WHEN pending_onedrive THEN 'failed' ELSE onedrive_status END,
        onedrive_error = CASE WHEN pending_onedrive THEN 'gave_up:pass_did_not_finish' ELSE onedrive_error END,
        pending_email = false, pending_onedrive = false, updated_at = now()
      WHERE (pending_email OR pending_onedrive) AND unfinished_passes >= $1
        AND (lease_until IS NULL OR lease_until < now())`,
    [maxUnfinished],
  );
  const r = await pool.query<MeetingRow>(
    `UPDATE chat.fireflies_meetings m SET lease_until = now() + interval '3 minutes',
        unfinished_passes = m.unfinished_passes + 1, updated_at = now()
      WHERE m.meeting_id IN (
        SELECT meeting_id FROM chat.fireflies_meetings
         WHERE (pending_email OR pending_onedrive) AND next_attempt_at <= now()
           AND (lease_until IS NULL OR lease_until < now()) AND attempts < $2 AND unfinished_passes < $3
         ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING m.*`,
    [limit, maxAttempts, maxUnfinished],
  );
  return r.rows;
}

/** Release the lease. `failed` = this pass hit a failure worth retrying (counts toward the attempt cap);
 *  a pass that is only WAITING for Fireflies (summary not generated yet) passes failed=false. If a new
 *  delivery arrived while the lease was held (queue_version moved), the meeting is due again at once. */
export async function releaseMeeting(
  meetingId: string,
  claimedVersion: string,
  retryInSec: number,
  failed: boolean,
): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `UPDATE chat.fireflies_meetings SET lease_until = NULL, unfinished_passes = 0,
        attempts = attempts + CASE WHEN $4 AND queue_version = $2::bigint THEN 1 ELSE 0 END,
        next_attempt_at = CASE WHEN queue_version = $2::bigint THEN now() + make_interval(secs => $3) ELSE now() END,
        updated_at = now()
      WHERE meeting_id = $1`,
    [meetingId, claimedVersion, retryInSec, failed],
  );
}

/** Out of attempts: stop retrying and leave a VISIBLE final failure (never a silently stuck row). A
 *  delivery that arrived meanwhile reset attempts, so this only fires when nothing new came in. */
export async function giveUpIfExhausted(meetingId: string, maxAttempts = 12): Promise<boolean> {
  await ensureBootstrapped();
  const r = await getPool().query(
    `UPDATE chat.fireflies_meetings SET
        email_status = CASE WHEN pending_email AND email_status IS DISTINCT FROM 'sent' THEN 'failed' ELSE email_status END,
        email_error = CASE WHEN pending_email THEN 'gave_up:' || COALESCE(email_error, 'unknown') ELSE email_error END,
        onedrive_status = CASE WHEN pending_onedrive THEN 'failed' ELSE onedrive_status END,
        onedrive_error = CASE WHEN pending_onedrive THEN 'gave_up:' || COALESCE(onedrive_error, 'unknown') ELSE onedrive_error END,
        pending_email = false, pending_onedrive = false, updated_at = now()
      WHERE meeting_id = $1 AND attempts >= $2 AND (pending_email OR pending_onedrive)
      RETURNING meeting_id`,
    [meetingId, maxAttempts],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function recordMeetingInfo(meetingId: string, title: string | null, meetingAt: string | null): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `UPDATE chat.fireflies_meetings SET title = COALESCE($2, title), meeting_at = COALESCE($3, meeting_at),
        updated_at = now() WHERE meeting_id = $1`,
    [meetingId, title, meetingAt],
  );
}

export async function recordEmailSent(
  meetingId: string,
  claimedVersion: string,
  r: { source: string; kind: string; hash: string; recipients: string[] },
): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `UPDATE chat.fireflies_meetings SET email_status = 'sent',
        pending_email = CASE WHEN queue_version = $6::bigint THEN false ELSE pending_email END, minutes_source = $2,
        summary_kind = $3, content_hash = $4, email_recipients = $5, email_error = NULL, email_sent_at = now(),
        emails_sent = emails_sent + 1, updated_at = now() WHERE meeting_id = $1`,
    [meetingId, r.source, r.kind, r.hash, r.recipients, claimedVersion],
  );
}

/** Nothing to email (a retry of sent minutes, or a resend while update emails are off). */
export async function recordEmailNotNeeded(meetingId: string, claimedVersion: string): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `UPDATE chat.fireflies_meetings SET pending_email = CASE WHEN queue_version = $2::bigint THEN false ELSE pending_email END,
        updated_at = now() WHERE meeting_id = $1`,
    [meetingId, claimedVersion],
  );
}

/** A failed or waiting attempt. `final` = stop trying (visible error stays). A previous successful send is
 *  never overwritten. */
export async function recordEmailProblem(
  meetingId: string,
  claimedVersion: string,
  source: string,
  error: string,
  final: boolean,
): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `UPDATE chat.fireflies_meetings SET minutes_source = $2, email_error = $3,
        pending_email = CASE WHEN $4 AND queue_version = $5::bigint THEN false ELSE pending_email END,
        email_status = CASE WHEN email_status = 'sent' THEN email_status
                            WHEN $4 THEN 'failed' ELSE email_status END,
        updated_at = now() WHERE meeting_id = $1`,
    [meetingId, source, error.slice(0, 200), final, claimedVersion],
  );
}

export async function recordOneDrive(
  meetingId: string,
  claimedVersion: string,
  r: { ok: boolean; path?: string; error?: string },
): Promise<void> {
  await ensureBootstrapped();
  await getPool().query(
    `UPDATE chat.fireflies_meetings SET onedrive_status = $2, onedrive_path = COALESCE($3, onedrive_path),
       onedrive_error = $4,
       pending_onedrive = CASE WHEN $2 = 'saved' AND queue_version = $5::bigint THEN false ELSE pending_onedrive END,
       updated_at = now() WHERE meeting_id = $1`,
    [meetingId, r.ok ? "saved" : "failed", r.path ?? null, r.ok ? null : (r.error ?? "failed").slice(0, 200), claimedVersion],
  );
}

export async function listRecentMeetings(owner: string, limit = 10): Promise<MeetingRow[]> {
  await ensureBootstrapped();
  const r = await getPool().query<MeetingRow>(
    `SELECT * FROM chat.fireflies_meetings WHERE owner_email = lower($1) ORDER BY created_at DESC LIMIT $2`,
    [owner, limit],
  );
  return r.rows;
}
