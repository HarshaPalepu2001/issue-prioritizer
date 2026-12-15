// Forge side of the Start/End trip capture (lib/trip-capture.js) and of
// "Site located": the Jira writes made as the app, the trip lock, the
// route call and storage. Kept apart so the tests never import Forge.
//
// The app writes its own visit fields as the app (`asApp()`), not as the
// technician: they are the app's record of what happened, and the trip
// transitions may only be run by the app (the validator checks it).
//
// Storage keys:
//   visit:capture:<issueKey>:<action>  capture record (field-visit-config.js), 10 min TTL
//   visit:lock:<issueKey>              trip lock, 60 s TTL
//   visit:active:<projectId>:<accountId>  issue keys registered before Start trip
//   visit:site:<issueKey>              { address, coordinates } Site Coordinates the app wrote
//   visit:settings:<projectId>         per-space thresholds (admin page, later)
//
// Issue properties (visible to Jira, the Visit panel and Rovo):
//   fieldtrip.capture.start|end        raw reading of each trip (forensics)
//   fieldtrip.refusals                 { count, entries } refused trip taps, newest 20

import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { kvs } from '@forge/kvs';
import { captureKey, visitFieldsToRead, visitSettingsKey, visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { appendRefusal, createTripCapture, siteCoordinatesUpdate } from './lib/trip-capture.js';
import { assigneeToRestore, assignmentFields, currentAssignment } from './lib/assignment.js';
import { isInServiceArea } from './lib/ola-maps.js';
import { parseCoordinates } from './lib/coordinates.js';
import { fetchRoadDistance } from './ola-maps.js';
import { ensureOk } from './jira.js';
import { refreshJob } from './jobs.js';

// Attachments are only needed by Complete visit, not by the trips.
const tripFields = (visitSpaces) => [...visitFieldsToRead(visitSpaces).filter((id) => id !== 'attachment'), 'created', 'creator'].join(',');
const CAPTURE_TTL = { value: 10, unit: 'MINUTES' };
const LOCK_TTL = { value: 60, unit: 'SECONDS' };

const lockKey = (issueKey) => `visit:lock:${issueKey}`;
const siteKey = (issueKey) => `visit:site:${issueKey}`;

/** The visit with every field the trip rules read, or null when missing. */
async function getVisitIssue(issueKey, visitSpaces) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}?fields=${tripFields(visitSpaces)}`, {
    headers: { Accept: 'application/json' }
  });
  if (response.status === 404) return null;
  await ensureOk(response, `Loading ${issueKey}`);
  return response.json();
}

/**
 * Write visit fields as the app. The app's fields are on no edit screen
 * (people must not edit them); if Jira refuses for that reason, the write
 * is repeated with screen security overridden, which apps may do.
 */
export async function updateVisitFields(issueKey, fields) {
  const send = (override) =>
    requestJiraWithDeadline(api.asApp(),
      override
        ? route`/rest/api/3/issue/${issueKey}?overrideScreenSecurity=true`
        : route`/rest/api/3/issue/${issueKey}`,
      {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      }
    );

  let response = await send(false);
  if (response.status === 400) {
    const body = await response.text();
    if (!/appropriate screen|cannot be set/i.test(body)) {
      const error = new Error(`Writing visit fields on ${issueKey} failed: Jira returned 400`);
      error.status = 400;
      error.details = body;
      throw error;
    }
    response = await send(true);
  }
  await ensureOk(response, `Writing visit fields on ${issueKey}`);
}

/**
 * Run a transition as the app. When Jira refuses it (a validator said no),
 * the error carries Jira's first message as `userMessage` for the phone.
 */
async function transitionAsApp(issueKey, transitionId) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}/transitions`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ transition: { id: String(transitionId) } })
  });
  if (response.ok) return;

  const body = await response.text();
  const error = new Error(`Transition ${transitionId} on ${issueKey} failed: Jira returned ${response.status}`);
  error.status = response.status;
  error.details = body;

  if (response.status === 400) {
    try {
      const parsed = JSON.parse(body);
      error.userMessage = parsed.errorMessages?.[0] || Object.values(parsed.errors || {})[0] || null;
    } catch {
      // Not JSON: no message for the phone.
    }
  }
  throw error;
}

async function getProperty(issueKey, propertyKey) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
    headers: { Accept: 'application/json' }
  });
  if (response.status === 404) return null;
  await ensureOk(response, `Reading ${propertyKey} on ${issueKey}`);
  return (await response.json()).value ?? null;
}

async function setProperty(issueKey, propertyKey, value) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(value)
  });
  await ensureOk(response, `Saving ${propertyKey} on ${issueKey}`);
}

/**
 * Take the trip lock. Atomic: storage refuses a second writer while the
 * key exists, and the TTL frees it if this function dies mid-trip.
 */
async function takeLock(key) {
  try {
    await kvs.set(key, { at: Date.now() }, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return true;
  } catch (error) {
    const taken = error?.responseDetails?.status === 409 || /exist|conflict/i.test(String(error?.code || ''));
    if (taken) return false;
    throw error;
  }
}

const activeTripsKey = (projectId, accountId) => `visit:active:${projectId}:${accountId}`;

/** Read by key: KVS get is strongly consistent, unlike the job-cache query. */
export async function readRegisteredTrips(projectId, accountId) {
  return (await kvs.get(activeTripsKey(projectId, accountId))) ?? [];
}

async function updateRegisteredTrips(projectId, accountId, issueKey, starting) {
  const key = activeTripsKey(projectId, accountId);
  const mutex = `${key}:lock`;
  // Two visits for the same technician have different issue locks. Protect
  // this shared list too, so concurrent updates cannot lose a visit key.
  if (!(await takeLock(mutex))) throw new Error('The technician trip list is being updated. Try again.');
  try {
    const visits = await readRegisteredTrips(projectId, accountId);
    if (starting && !visits.includes(issueKey)) await kvs.set(key, [...visits, issueKey]);
    if (!starting && visits.includes(issueKey)) await kvs.set(key, visits.filter((visit) => visit !== issueKey));
  } finally {
    await kvs.delete(mutex).catch((error) => console.error('Releasing the technician trip-list lock failed', error?.message));
  }
}

/**
 * Road route from the technician to the site. Null when there is no
 * driving route (or either point is outside the route service's area);
 * throws when the route service can't answer, so the phone can retry.
 */
async function getRoute(from, to) {
  if (!process.env.OLA_MAPS_API_KEY) throw new Error('OLA_MAPS_API_KEY is not set.');
  if (!isInServiceArea(from) || !isInServiceArea(to)) return null;

  const road = await fetchRoadDistance(from, to);
  if (!road) return null;
  return {
    ...road,
    source: 'Ola Maps distance matrix',
    site: { latitude: to.latitude, longitude: to.longitude }
  };
}

/** Every history entry of an issue (Jira pages them, 100 at a time). */
async function getHistories(issueKey) {
  const histories = [];
  for (let startAt = 0; ; ) {
    const response = await requestJiraWithDeadline(api.asApp(),
      route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=100`,
      { headers: { Accept: 'application/json' } }
    );
    await ensureOk(response, `Reading the history of ${issueKey}`);
    const page = await response.json();
    const values = page.values || [];
    histories.push(...values);
    if (page.isLast !== false || values.length === 0) return histories;
    startAt += values.length;
  }
}

const ASSIGNMENT_EVENTS = new Set(['avi:jira:created:issue', 'avi:jira:updated:issue', 'avi:jira:assigned:issue']);

/**
 * Keep Technician Assigned At and Dispatched By on the current
 * assignment (lib/assignment.js), from a Jira issue event, and keep the
 * technician of a started visit from changing. Reads the history only
 * when the assignee changed or the fields are out of step with it, so an
 * ordinary edit costs one read. Never throws: a failure is logged and
 * the next event repairs it.
 */
export async function stampAssignment(event, spaces) {
  const issueKey = event?.issue?.key;
  if (!issueKey || !ASSIGNMENT_EVENTS.has(event.eventType)) return;
  const visitSpaces = visitSpacesFrom(spaces);
  if (!Object.keys(visitSpaces).length) return;
  const projectId = event.issue.fields?.project?.id;
  if (projectId && !visitSpaceFor(projectId, visitSpaces)) return;

  try {
    const issue = await getVisitIssue(issueKey, visitSpaces);
    const space = issue && visitSpaceFor(issue.fields.project?.id, visitSpaces);
    if (!space?.fields.technicianAssignedAt || !space.assignableStatuses) return;

    const items = event.changelog?.items;
    const assigneeChanged =
      event.eventType !== 'avi:jira:updated:issue' ||
      !Array.isArray(items) ||
      items.some((item) => item.fieldId === 'assignee' || item.field === 'assignee');
    const outOfStep = Boolean(issue.fields.assignee) !== Boolean(issue.fields[space.fields.technicianAssignedAt]);
    if (!assigneeChanged && !outOfStep) return;

    const assignment = currentAssignment({
      histories: await getHistories(issueKey),
      created: issue.fields.created,
      creatorId: issue.fields.creator?.accountId ?? null,
      assigneeId: issue.fields.assignee?.accountId ?? null,
      assignableStatuses: space.assignableStatuses
    });
    const writes = assignmentFields(space, assignment, issue.fields);
    if (Object.keys(writes).length > 0) await updateVisitFields(issueKey, writes);

    // From Start trip on the technician must not change: put theirs back.
    const restore = assigneeToRestore({
      statusId: issue.fields.status?.id,
      assignableStatuses: space.assignableStatuses,
      assigneeId: issue.fields.assignee?.accountId ?? null,
      assignment
    });
    if (restore !== undefined) {
      const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}/assignee`, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: restore })
      });
      await ensureOk(response, `Putting the technician back on ${issueKey}`);
      console.warn('Assignee changed after Start trip; the technician was put back', { issueKey });
    }
  } catch (error) {
    console.error(`Stamping the assignment on ${issueKey} failed:`, error?.message || error, error?.details || '');
  }
}

/** Start/End trip from the technician web app. */
export const captureTrip = createTripCapture({
  getIssue: getVisitIssue,
  getSettings: async (projectId) => (await kvs.get(visitSettingsKey(projectId))) ?? null,
  getRoute,
  lock: (issueKey) => takeLock(lockKey(issueKey)),
  unlock: (issueKey) => kvs.delete(lockKey(issueKey)),
  saveCapture: (issueKey, action, record) => kvs.set(captureKey(issueKey, action), record, { ttl: CAPTURE_TTL }),
  deleteCapture: (issueKey, action) => kvs.delete(captureKey(issueKey, action)),
  updateFields: updateVisitFields,
  transition: transitionAsApp,
  recordRefusal: async (issueKey, entry) =>
    setProperty(issueKey, 'fieldtrip.refusals', appendRefusal(await getProperty(issueKey, 'fieldtrip.refusals'), entry)),
  saveForensics: (issueKey, action, record) => setProperty(issueKey, `fieldtrip.capture.${action}`, record),
  registerStart: (projectId, accountId, issueKey) => updateRegisteredTrips(projectId, accountId, issueKey, true),
  unregisterEnd: (projectId, accountId, issueKey) => updateRegisteredTrips(projectId, accountId, issueKey, false),
  afterTrip: (issueKey, spaces) => refreshJob(issueKey, spaces),
  now: () => Date.now(),
  log: console
});

/**
 * "Site located": keep Site Coordinates in step with each visit's geocoded
 * address (lib/trip-capture.js siteCoordinatesUpdate). Takes tickets from
 * locateTickets and returns them with `siteCoordinates` as now stored.
 * A failure on one visit is logged and leaves that visit as it was.
 *
 * Cost: one storage read per visit ticket, and writes only when the value
 * changes, so a quiet day costs no Jira writes.
 */
export async function syncSiteCoordinates(tickets, spaces) {
  const visitSpaces = visitSpacesFrom(spaces);
  return Promise.all(
    tickets.map(async (ticket) => {
      const space = visitSpaceFor(ticket.projectId, visitSpaces);
      if (!space) return ticket;

      try {
        const geocode =
          ticket.locationStatus === 'Geocoded'
            ? { latitude: ticket.latitude, longitude: ticket.longitude, precision: ticket.locationPrecision }
            : null;
        const update = siteCoordinatesUpdate({
          address: ticket.address,
          geocode,
          current: ticket.siteCoordinatesText || null,
          marker: (await kvs.get(siteKey(ticket.key))) ?? null,
          minPrecision: space.minSitePrecision
        });
        if (!update) return ticket;

        await updateVisitFields(ticket.key, { [space.fields.siteCoordinates]: update.value });
        await (update.marker ? kvs.set(siteKey(ticket.key), update.marker) : kvs.delete(siteKey(ticket.key)));

        return { ...ticket, siteCoordinatesText: update.value, siteCoordinates: parseCoordinates(update.value) };
      } catch (error) {
        console.error(`Updating Site Coordinates on ${ticket.key} failed:`, error.message, error.details || '');
        return ticket;
      }
    })
  );
}
