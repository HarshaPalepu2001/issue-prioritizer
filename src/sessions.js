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
//   techloc:<accountId>        → technician status for the dispatcher view:
//                                  { accountId, displayName, onDuty,
//                                    dayStartedAt, latitude, longitude,
//                                    accuracy, recordedAt, receivedAt,
//                                    nextJob }
//   trail:<accountId>:<time>   → { points: [...] }  one uploaded batch, kept
//                                  TRAIL_RETENTION_DAYS for audit
//
// A session is created after "Sign in with Atlassian" succeeds. The browser
// keeps the raw token and sends it as `Authorization: Bearer <token>`; only
// its hash is stored here.

import { kvs, WhereConditions } from '@forge/kvs';
import { createToken, hashToken } from './lib/tokens.js';
import { SESSION_TTL_DAYS, TRAIL_RETENTION_DAYS } from './config.js';
import { HIDDEN_POSITION } from './lib/technician-status.js';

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

/** Current status of one technician, or null. */
export async function getTechnicianStatus(accountId) {
  return (await kvs.get(`techloc:${accountId}`)) || null;
}

/**
 * Merge changes into a technician's status record. Pass `current` when it
 * has just been read, to save a second read.
 */
export async function updateTechnicianStatus(session, changes, current) {
  if (current === undefined) current = await getTechnicianStatus(session.accountId);
  const record = {
    ...(current || {}),
    ...changes,
    accountId: session.accountId,
    displayName: session.displayName
  };

  await kvs.set(`techloc:${session.accountId}`, record, {
    ttl: { value: STATUS_TTL_DAYS, unit: 'DAYS' }
  });

  return record;
}

/**
 * Save one uploaded batch of points: the batch goes to the audit trail and,
 * while the technician is on duty, the newest point becomes their live
 * position. Once they are off duty (including the "end my day" call that
 * sends the last points) the live position is cleared instead.
 */
export async function savePoints(session, points, extraStatus = {}, current) {
  const receivedAt = new Date().toISOString();
  const latest = points[points.length - 1];

  if (current === undefined) current = await getTechnicianStatus(session.accountId);
  const onDuty = extraStatus.onDuty ?? current?.onDuty === true;

  await kvs.set(
    `trail:${session.accountId}:${receivedAt}`,
    { points },
    { ttl: { value: TRAIL_RETENTION_DAYS, unit: 'DAYS' } }
  );

  const position = onDuty
    ? {
        latitude: latest.latitude,
        longitude: latest.longitude,
        accuracy: latest.accuracy,
        recordedAt: latest.recordedAt
      }
    : HIDDEN_POSITION;

  return updateTechnicianStatus(session, { ...extraStatus, ...position, receivedAt }, current);
}

/** Status of every technician who has used the app (newest first). */
export async function listTechnicianLocations() {
  const technicians = [];
  let cursor;

  // KVS returns results in pages; keep asking until there is no next page.
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith('techloc:')).limit(100);
    if (cursor) query = query.cursor(cursor);

    const page = await query.getMany();
    technicians.push(...page.results.map((result) => result.value));
    cursor = page.nextCursor;
  } while (cursor);

  return technicians.sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
}
