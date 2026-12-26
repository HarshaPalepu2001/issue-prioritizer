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
//                                    recordedAt, receivedAt, kind?, issueKey? }
//                                  the last position kept outside trips:
//                                  where the day was started (kind 'day') or
//                                  an arrival on a plain job; removed at end
//                                  of day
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
import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { isOpenJob } from './lib/tickets.js';
import { createToken, hashToken } from './lib/tokens.js';
import { SESSION_TTL_DAYS, TRAIL_RETENTION_DAYS } from './config.js';
import { addDone, combineStatus, lastKnownPosition } from './lib/technician-status.js';
import { endedPosition, lastTrip, positionForIssue, tripView } from './lib/mobile-trips.js';

// "Today" for jobs done today is the day where the technicians work.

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
    return { ...session, checkedAt: check.checkedAt, trackingDeviceId: session.nativeDeviceId || `browser-${hashToken(token)}` };
  }

  return { ...session, trackingDeviceId: session.nativeDeviceId || `browser-${hashToken(token)}` };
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

/** Bind a mobile session to a secret held only in this installation's
 * Keystore. Reading/copying a public device ID cannot reproduce it. */
export async function bindNativeSession(token, installationSecret) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(installationSecret || '')) throw new Error('Invalid Android installation proof.');
  const session = await getSession(token);
  if (!session) throw new Error('Mobile sign-in expired.');
  const nativeDeviceId = hashToken(installationSecret);
  await kvs.set(`session:${hashToken(token)}`, { ...session, nativeDeviceId },
    { ttl: { value: Math.max(1, Math.ceil((session.expiresAt - Date.now()) / 1000)), unit: 'SECONDS' } });
  return nativeDeviceId;
}

const STATUS_TTL = { ttl: { value: STATUS_TTL_DAYS, unit: 'DAYS' } };

/** Whether the technician is on duty, read fresh. Null when never set. */
export async function getDuty(accountId) {
  return (await kvs.get(`techduty:${accountId}`)) || null;
}

const defaultStatusDeps = {
  readDuty: getDuty,
  readPosition: (accountId) => kvs.get(`techpos:${accountId}`),
  readJobs: (accountId) => kvs.get(`techloc:${accountId}`),
  readNativeTrip: (accountId) => kvs.get(`mobiletrip:${accountId}`),
  readAll,
  authorize: authorizedNativePositions
};

/**
 * Current status of one technician (duty, live position, job progress).
 * `timeZone`: the site's (settings), where "today" is counted.
 */
export async function getTechnicianStatus(accountId, timeZone, deps = defaultStatusDeps) {
  const {
    readDuty = defaultStatusDeps.readDuty,
    readPosition = defaultStatusDeps.readPosition,
    readJobs = defaultStatusDeps.readJobs,
    readNativeTrip = defaultStatusDeps.readNativeTrip
  } = deps || defaultStatusDeps;
  const [duty, position, jobs, latest] = await Promise.all([
    readDuty(accountId),
    readPosition(accountId),
    readJobs(accountId),
    readNativeTrip(accountId)
  ]);
  const nativeTrip = lastTrip(latest);

  return combineStatus({
    accountId,
    displayName: duty?.displayName || jobs?.displayName || null,
    duty,
    position: lastKnownPosition(nativeTrip, nativeTrip && nativePosition(nativeTrip), position),
    jobs,
    timeZone
  });
}

/**
 * Start or end the technician's day. Either way the current and next job are
 * cleared (the page reloads them when the day starts). `point`: where they
 * start it, or null when their phone could not say. It is the one position
 * kept outside a trip: jobs are ordered and dispatch measures from it until
 * the first trip. Ending the day removes it.
 */
export async function setDuty(session, onDuty, point = null) {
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
    onDuty ? point && savePosition(session, { ...point, kind: 'day' }, now) : kvs.delete(`techpos:${session.accountId}`),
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
export async function recordJobDone(session, job, timeZone) {
  const current = (await kvs.get(`techloc:${session.accountId}`)) || {};
  const doneToday = addDone(current.doneToday, { ...job, doneAt: new Date().toISOString() }, timeZone);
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
 * Record `point` ({ latitude, longitude, accuracy?, recordedAt?, kind? }) as
 * the technician's last position outside a trip (lib/technician-status.js).
 * Callers check that the technician is on duty.
 */
export async function savePosition(session, point, receivedAt = new Date().toISOString()) {
  await kvs.set(
    `techpos:${session.accountId}`,
    {
      latitude: point.latitude,
      longitude: point.longitude,
      accuracy: point.accuracy ?? null,
      recordedAt: point.recordedAt || receivedAt,
      ...(point.issueKey ? { issueKey: point.issueKey } : {}),
      receivedAt,
      ...(point.kind ? { kind: point.kind } : {})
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

// Duty is per account. Job details and arrival points require a visible,
// still-assigned issue. Old points with no issue key cannot prove either.
function queueRecords(space, { tickets, people }, jobs, positions) {
  const visible = new Map();
  const open = new Map();
  const spaces = { [space.id]: space };
  for (const ticket of tickets) {
    const id = ticket.assignee?.accountId;
    if (!id || !ticket.key || ticket.projectId !== space.id) continue;
    visible.set(ticket.key, ticket);
    if (isOpenJob(ticket, spaces)) open.set(id, (open.get(id) || 0) + 1);
  }

  const team = new Map();
  for (const { accountId, displayName } of people) {
    if (!accountId) continue;
    const assigned = key => visible.get(key)?.assignee.accountId === accountId;
    const record = jobs.get(accountId);
    function openJob(entry) {
      if (!assigned(entry?.key)) return null;
      const ticket = visible.get(entry.key);
      if (!isOpenJob(ticket, spaces)) return null;
      const { arrivedAt, plannedAt, etaMinutes } = entry;
      return { key: ticket.key, summary: ticket.summary, arrivedAt, plannedAt, etaMinutes };
    }
    const doneToday = (record?.doneToday || [])
      .filter(entry => assigned(entry?.key) && !isOpenJob(visible.get(entry.key), spaces))
      .map(({ key, doneAt }) => ({ key, summary: visible.get(key).summary, doneAt }));
    const point = positions.get(accountId);
    team.set(accountId, {
      displayName,
      position: assigned(point?.issueKey) ? point : null,
      jobs: {
        currentJob: openJob(record?.currentJob),
        nextJob: openJob(record?.nextJob),
        doneToday,
        openJobs: open.get(accountId) || 0
      }
    });
  }
  return team;
}

/** Queue results are scoped here. The manager filters its team in dispatch.js. */
export async function listTechnicianLocations({ projectId = null, timeZone, space = null, queue = null } = {}, deps = defaultStatusDeps) {
  const {
    readAll: readAllRecords = defaultStatusDeps.readAll,
    authorize = defaultStatusDeps.authorize
  } = deps || defaultStatusDeps;
  if (!projectId || (queue && space?.id !== projectId)) return [];
  const [duties, positions, jobs, latest] = await Promise.all([
    readAllRecords('techduty:'),
    queue && space.visit ? new Map() : readAllRecords('techpos:'),
    readAllRecords('techloc:'),
    readAllRecords('mobiletrip:')
  ]);
  const nativeTrips = new Map([...latest].map(([accountId, trip]) => [accountId, lastTrip(trip)]));

  const team = queue && queueRecords(space, queue, jobs, positions);
  const authorized = await authorize(nativeTrips, projectId, space);
  const accountIds = new Set([...duties.keys(), ...jobs.keys(), ...authorized.keys()]);

  const result = [];
  for (const accountId of accountIds) {
    const member = team?.get(accountId);
    if (team && !member) continue;
    const duty = duties.get(accountId);
    const progress = member ? member.jobs : jobs.get(accountId);
    const point = member ? member.position : positions.get(accountId);
    const trip = authorized.get(accountId);
    result.push(combineStatus({
      accountId,
      displayName: member?.displayName || duty?.displayName || progress?.displayName || trip?.displayName || null,
      duty,
      position: lastKnownPosition(nativeTrips.get(accountId), trip?.position, point),
      jobs: progress,
      timeZone
    }));
  }
  return result.sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
}

// Null for an open trip whose stream has stopped: an older position would
// wrongly pass for where they are now.
function nativePosition(trip) {
  const view = tripView(trip);
  if (view?.fresh) return { ...view.latest, receivedAt: view.latest.recordedAt, kind: 'gps' };
  return endedPosition(view);
}

// `projectId` is a configured space's id (callers look it up in the
// settings), or null for none.
async function authorizedNativePositions(trips, projectId, space) {
  const positions = new Map();
  if (!projectId) return positions;
  const relevant = [...trips.values()].filter((trip) => trip && String(trip.projectId) === String(projectId) && ['active', 'ended'].includes(trip.phase));
  if (!relevant.length) return positions;
  const batches = [];
  for (let offset = 0; offset < relevant.length; offset += 50) batches.push(relevant.slice(offset, offset + 50));
  // Asked together to save a wait; nothing is used without both permissions.
  const [permission, ...found] = await Promise.all([
    requestJiraWithDeadline(
      api.asUser(),
      route`/rest/api/3/mypermissions?projectId=${String(projectId)}&permissions=BROWSE_PROJECTS,ASSIGN_ISSUES`
    ),
    ...batches.map(visibleTripIssues)
  ]);
  const checks = permission.ok ? (await permission.json()).permissions : {};
  if (!checks?.BROWSE_PROJECTS?.havePermission || !checks?.ASSIGN_ISSUES?.havePermission) return positions;
  for (const [index, batch] of batches.entries()) {
    const visible = new Map(found[index].map((issue) => [issue.key, issue]));
    for (const trip of batch) {
      const issue = visible.get(trip.issueKey);
      const position = positionForIssue(trip, issue, { projectId, canManage: true, enRouteStatus: space.visit?.trips?.start?.toStatus });
      if (position) positions.set(trip.accountId, { position, displayName: issue?.fields?.assignee?.displayName || null });
    }
  }
  return positions;
}

/**
 * The visits of up to 50 trips this viewer can see: issue security filters
 * rows before their positions can influence a map or nearest-tech suggestion.
 */
async function visibleTripIssues(trips) {
  const keys = [...new Set(trips.map((trip) => trip.issueKey).filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/.test(key)))];
  if (!keys.length) return [];
  const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql: `key IN (${keys.join(',')})`, fields: ['project', 'assignee', 'status'], maxResults: 50 })
  });
  return response.ok ? (await response.json()).issues || [] : [];
}
