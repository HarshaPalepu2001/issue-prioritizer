// Technician sessions, on-duty status, live position and location trail,
// stored in Forge KVS.
//
// Storage keys:
//   session:<sha256 of token>  → { accountId, displayName, cloudId, siteUrl,
//                                  expiresAt, checkedAt }     (expires by TTL)
//   sessioncheck:<sha256>      → { checkedAt }  last time Atlassian confirmed
//                                  the session. Kept apart from the session so
//                                  writing it can never bring a signed-out
//                                  session back; it means nothing on its own.
//   techduty:<accountId>       → { accountId, displayName, onDuty,
//                                    dayStartedAt, dayEndedAt }
//                                  written only by start/end of day
//   techpos:<accountId>        → { latitude, longitude, accuracy,
//                                    recordedAt, receivedAt }
//                                  live position, written only by uploads
//                                  and arrivals, removed at end of day
//   techloc:<accountId>        → { accountId, displayName, nextJob,
//                                    currentJob, openJobs, doneToday }
//                                  job progress; doneToday is
//                                  [{ key, summary, doneAt }]
//   trail:<accountId>:<time>:<random> → { points: [...] }  one uploaded
//                                  batch, kept TRAIL_RETENTION_DAYS for audit
//
// Duty, position and job progress are separate records so that a write to
// one can never undo another: a location upload finishing at the same moment
// as "end my day" cannot put the technician back on duty or re-share their
// position. lib/technician-status.js combines them.
//
// A session is created after "Sign in with Atlassian" succeeds. The browser
// keeps the raw token and sends it as `Authorization: Bearer <token>`; only
// its hash is stored here.

import { randomUUID } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import { createToken, hashToken } from './lib/tokens.js';
import { SESSION_TTL_DAYS, TRAFFIC_SETTINGS, TRAIL_RETENTION_DAYS } from './config.js';
import { addDone, combineStatus } from './lib/technician-status.js';

// "Today" for jobs done today is the day where the technicians work.
const TIME_ZONE = TRAFFIC_SETTINGS.timeZone;

// Status records not updated for this long are removed automatically.
const STATUS_TTL_DAYS = 30;

/** Create a session for a signed-in technician and return the raw token. */
export async function createSession({ accountId, displayName, cloudId, siteUrl }) {
  const token = createToken();

  await kvs.set(
    `session:${hashToken(token)}`,
    {
      accountId,
      displayName,
      cloudId,
      siteUrl,
      expiresAt: Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
      // When Atlassian last confirmed this user's access (see SESSION_RECHECK_MINUTES).
      checkedAt: Date.now()
    },
    { ttl: { value: SESSION_TTL_DAYS, unit: 'DAYS' } }
  );

  return token;
}

/** Look up a session by raw token. Null when unknown or expired. */
export async function getSession(token) {
  if (!token) return null;

  const hash = hashToken(token);
  const [session, check] = await Promise.all([
    kvs.get(`session:${hash}`),
    kvs.get(`sessioncheck:${hash}`)
  ]);

  // KVS TTL deletion is not instant, so also check the stored expiry time.
  if (!session || session.expiresAt < Date.now()) {
    return null;
  }

  // checkedAt starts at sign-in and moves forward with each successful check.
  if (Number.isFinite(check?.checkedAt) && !(check.checkedAt < session.checkedAt)) {
    return { ...session, checkedAt: check.checkedAt };
  }

  return session;
}

/** Record that Atlassian just confirmed this session's access. */
export async function markSessionChecked(token, session) {
  const secondsLeft = Math.ceil((session.expiresAt - Date.now()) / 1000);
  if (secondsLeft <= 0) return;

  // Written to its own key, never to the session itself, so a sign-out that
  // happens at the same moment cannot be undone by this write.
  await kvs.set(
    `sessioncheck:${hashToken(token)}`,
    { checkedAt: Date.now() },
    { ttl: { value: secondsLeft, unit: 'SECONDS' } }
  );
}

/** Sign this device out. */
export async function deleteSession(token) {
  if (!token) return;
  const hash = hashToken(token);
  await Promise.all([kvs.delete(`session:${hash}`), kvs.delete(`sessioncheck:${hash}`)]);
}

const STATUS_TTL = { ttl: { value: STATUS_TTL_DAYS, unit: 'DAYS' } };

/** Whether the technician is on duty, read fresh. Null when never set. */
export async function getDuty(accountId) {
  return (await kvs.get(`techduty:${accountId}`)) || null;
}

/** Current status of one technician (duty, live position, job progress). */
export async function getTechnicianStatus(accountId) {
  const [duty, position, jobs] = await Promise.all([
    getDuty(accountId),
    kvs.get(`techpos:${accountId}`),
    kvs.get(`techloc:${accountId}`)
  ]);

  return combineStatus({
    accountId,
    displayName: duty?.displayName || jobs?.displayName || null,
    duty,
    position,
    jobs,
    timeZone: TIME_ZONE
  });
}

/**
 * Start or end the technician's day. Either way the current and next job are
 * cleared (the page reloads them when the day starts); ending the day also
 * removes the live position.
 */
export async function setDuty(session, onDuty) {
  const now = new Date().toISOString();
  const previous = await getDuty(session.accountId);

  const duty = {
    accountId: session.accountId,
    displayName: session.displayName,
    onDuty,
    dayStartedAt: onDuty ? now : previous?.dayStartedAt || null,
    dayEndedAt: onDuty ? null : now
  };

  await kvs.set(`techduty:${session.accountId}`, duty, STATUS_TTL);

  await Promise.all([
    onDuty ? null : kvs.delete(`techpos:${session.accountId}`),
    updateTechnicianStatus(session, { nextJob: null, currentJob: null })
  ]);

  return duty;
}

/** Merge changes into the technician's job progress (next/current job). */
export async function updateTechnicianStatus(session, changes) {
  const current = (await kvs.get(`techloc:${session.accountId}`)) || {};
  const record = {
    nextJob: current.nextJob ?? null,
    currentJob: current.currentJob ?? null,
    openJobs: current.openJobs ?? null,
    doneToday: current.doneToday ?? [],
    ...changes,
    accountId: session.accountId,
    displayName: session.displayName
  };

  await kvs.set(`techloc:${session.accountId}`, record, STATUS_TTL);
  return record;
}

/** Remember that the technician closed `job` ({ key, summary }) just now. */
export async function recordJobDone(session, job) {
  const current = (await kvs.get(`techloc:${session.accountId}`)) || {};
  const doneToday = addDone(current.doneToday, { ...job, doneAt: new Date().toISOString() }, TIME_ZONE);
  return updateTechnicianStatus(session, { doneToday });
}

/**
 * Save one batch of points to the audit trail. With `updatePosition`, the
 * newest point also becomes the technician's live position; callers pass it
 * only after checking the technician is on duty.
 */
export async function savePoints(session, points, { updatePosition }) {
  const receivedAt = new Date().toISOString();
  const latest = points[points.length - 1];

  const writes = [
    kvs.set(
      // The random part keeps two batches received in the same millisecond
      // (an arrival and an upload, say) from overwriting each other.
      `trail:${session.accountId}:${receivedAt}:${randomUUID().slice(0, 8)}`,
      { points },
      { ttl: { value: TRAIL_RETENTION_DAYS, unit: 'DAYS' } }
    )
  ];

  if (updatePosition) writes.push(savePosition(session, latest, receivedAt));

  await Promise.all(writes);
}

/**
 * Record `point` ({ latitude, longitude, accuracy?, recordedAt? }) as the
 * technician's live position: the one dispatchers see and measure distances
 * from. Callers check that the technician is on duty.
 */
export async function savePosition(session, point, receivedAt = new Date().toISOString()) {
  await kvs.set(
    `techpos:${session.accountId}`,
    {
      latitude: point.latitude,
      longitude: point.longitude,
      accuracy: point.accuracy ?? null,
      recordedAt: point.recordedAt || receivedAt,
      receivedAt
    },
    STATUS_TTL
  );
}

/** Every value stored under a key prefix, by account id. */
async function readAll(prefix) {
  const byAccount = new Map();
  let cursor;

  // KVS returns results in pages; keep asking until there is no next page.
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);

    const page = await query.getMany();
    for (const result of page.results) byAccount.set(result.key.slice(prefix.length), result.value);
    cursor = page.nextCursor;
  } while (cursor);

  return byAccount;
}

/** Status of every technician who has used the app (most recently seen first). */
export async function listTechnicianLocations() {
  const [duties, positions, jobs] = await Promise.all([
    readAll('techduty:'),
    readAll('techpos:'),
    readAll('techloc:')
  ]);

  const accountIds = new Set([...duties.keys(), ...jobs.keys()]);

  return [...accountIds]
    .map((accountId) =>
      combineStatus({
        accountId,
        displayName: duties.get(accountId)?.displayName || jobs.get(accountId)?.displayName || null,
        duty: duties.get(accountId),
        position: positions.get(accountId),
        jobs: jobs.get(accountId),
        timeZone: TIME_ZONE
      })
    )
    .sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
}
