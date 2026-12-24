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
//   pintrip:<issueId>                  where a trip goes, frozen (src/trip-destination.js)
//
// Issue properties (visible to Jira, the Visit panel and Rovo):
//   fieldtrip.capture.start|end        raw reading of each trip (forensics)
//   fieldtrip.refusals                 { count, entries } refused trip taps, newest 20

import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { failureLabel } from './lib/safe-error.js';
import { kvs } from '@forge/kvs';
import { randomUUID } from 'node:crypto';
import { captureKey, visitFieldsToRead, visitSettingsKey, visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import {
  appendRefusal,
  createTripCapture,
  createTripRecovery,
  panelSiteLocked,
  panelSitePrecision,
  siteCoordinateFieldIds,
  siteCoordinatesUpdate,
  sitePrecision
} from './lib/trip-capture.js';
import { assigneeToRestore, assignmentFields, currentAssignment } from './lib/assignment.js';
import { fieldToRestore, pinIsOpen } from './lib/address-lock.js';
import { changesOf, fieldText } from './lib/pin-publish.js';
import { ensurePinFieldLock } from './pin-field-lock.js';
import { getAppAccountId } from './app-account.js';
import { proofStamp, stampsProofAt } from './lib/proof-stamp.js';
import { effectiveSettings } from './lib/workflow-validator.js';
import { createRouteLookup } from './lib/road-route.js';
import { parseCoordinates } from './lib/coordinates.js';
import { fetchRoadDistance } from './ola-maps.js';
import { fetchRoadDistance as fetchGeoapifyDistance } from './geoapify-route.js';
import { ensureOk } from './jira.js';
import { refreshJob } from './jobs.js';
import { WAITING } from './geo.js';
import { pinRolloutIsOn, readPin, withCurrentPin } from './visit-destination.js';
import { dropTrip, readTripPin, saveTrip } from './trip-destination.js';
import { noteFacts } from './pin-metrics.js';
import { viewerPinRights } from './pin-permissions.js';
import { panelText } from './lib/pin-text.js';
import { destinationPrecision } from './lib/visit-destination.js';

// Attachments are only needed by Complete visit, not by the trips.
const tripFields = (visitSpaces) => [...visitFieldsToRead(visitSpaces).filter((id) => id !== 'attachment'), 'creator'].join(',');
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
 * Road route from the technician to the site: Ola Maps in India, Geoapify
 * elsewhere (lib/road-route.js). Null when there is no driving route; throws
 * when the route service can't answer, so the phone can retry.
 */
async function getRoute(from, to) {
  return createRouteLookup({ ola: fetchRoadDistance, geoapify: fetchGeoapifyDistance })(from, to);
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

/**
 * Site Address and Site Coordinates are fixed from Start trip on
 * (lib/address-lock.js): when an event says either changed on a started
 * visit, put back the value it had at Start trip. Both in one write when
 * both changed. Cost: nothing unless the event's changelog has one of the
 * two fields; then one history read, and one write only when one differs.
 * Never throws: a failure is logged and the next such event repairs it.
 */
export async function lockSite(event, spaces) {
  const issueKey = event?.issue?.key;
  const items = event?.changelog?.items;
  if (!issueKey || event.eventType !== 'avi:jira:updated:issue' || !Array.isArray(items)) return;
  const projectId = event.issue.fields?.project?.id;
  const lockedFields = (space) => [space.addressField, space.visit?.fields?.siteCoordinates].filter(Boolean);
  const candidates = Object.values(spaces || {}).filter((space) =>
    space?.visit?.trips?.start?.toStatus &&
    (!projectId || String(space.id) === String(projectId)) &&
    items.some((item) => lockedFields(space).includes(item.fieldId)));
  // Without the project in the event, a field shared by two spaces cannot say which.
  if (candidates.length !== 1) return;
  const [space] = candidates;
  const changed = lockedFields(space).filter((fieldId) => items.some((item) => item.fieldId === fieldId));

  try {
    const histories = await getHistories(issueKey);
    const fields = {};
    for (const fieldId of changed) {
      const restore = fieldToRestore({ histories, fieldId, startStatusId: space.visit.trips.start.toStatus });
      if (restore) fields[fieldId] = restore.value;
    }
    if (!Object.keys(fields).length) return;
    // REST v2 takes plain text for both single- and multi-line text fields.
    const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/2/issue/${issueKey}?overrideScreenSecurity=true`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields })
    });
    await ensureOk(response, `Putting the site back on ${issueKey}`);
    const which = Object.keys(fields).map((fieldId) => (fieldId === space.addressField ? 'Site Address' : 'Site Coordinates'));
    console.warn('Site changed after Start trip; the value the trip started with was put back', { issueKey, fields: which });
  } catch (error) {
    // Jira's answer can repeat the address or the point it refused.
    console.error(`Keeping the site of ${issueKey} failed:`, failureLabel(error));
  }
}

// What stampProof reads: the status, the assignee and the on-site photos,
// the arrival time and the stamp itself, for every visit space (Jira
// ignores ids that don't apply).
const proofFields = (visitSpaces) => {
  const ids = new Set(['project', 'status', 'assignee', 'attachment']);
  for (const space of Object.values(visitSpaces)) {
    if (space.fields?.tripEndedAt) ids.add(space.fields.tripEndedAt);
    if (space.fields?.proofSubmittedAt) ids.add(space.fields.proofSubmittedAt);
  }
  return [...ids].join(',');
};

/** Forms on the issue ([{ id, name, submitted, updated, … }]); [] when none (404). */
async function getIssueForms(issueKey) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/forms/issue/${issueKey}/form`, {
    headers: { Accept: 'application/json', 'X-ExperimentalApi': 'opt-in' }
  });
  if (response.status === 404) return [];
  await ensureOk(response, `Reading the forms on ${issueKey}`);
  return response.json();
}

/**
 * Stamp Proof Submitted At on a visit at Visit Complete or Closed that has
 * none (lib/proof-stamp.js). Cost: nothing when the event shows another
 * status; else one issue read, and while the stamp is missing one forms
 * read, one storage read and one write, once per visit. Never throws: a
 * failure is logged and the next event on the visit tries again.
 */
export async function stampProof(event, spaces) {
  const issueKey = event?.issue?.key;
  if (!issueKey || !ASSIGNMENT_EVENTS.has(event.eventType)) return;
  const visitSpaces = visitSpacesFrom(spaces);
  if (!Object.keys(visitSpaces).length) return;
  const projectId = event.issue.fields?.project?.id;
  const known = projectId ? visitSpaceFor(projectId, visitSpaces) : null;
  if (projectId && !known?.fields?.proofSubmittedAt) return;
  // The event says where the visit is: skip any other status. With no
  // status in the event, read the issue rather than guess.
  const eventStatus = event.issue.fields?.status?.id;
  if (known && eventStatus != null && !stampsProofAt(known, eventStatus)) return;

  try {
    const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}?fields=${proofFields(visitSpaces)}`, {
      headers: { Accept: 'application/json' }
    });
    if (response.status === 404) return;
    await ensureOk(response, `Loading ${issueKey}`);
    const { fields = {} } = await response.json();
    const space = visitSpaceFor(fields.project?.id, visitSpaces);
    if (!space?.fields?.proofSubmittedAt || fields[space.fields.proofSubmittedAt] || !stampsProofAt(space, fields.status?.id)) return;

    const [forms, saved] = await Promise.all([getIssueForms(issueKey), kvs.get(visitSettingsKey(space.id))]);
    const writes = proofStamp({ fields, forms: Array.isArray(forms) ? forms : [], settings: effectiveSettings(space.settings, saved), space });
    if (Object.keys(writes).length > 0) await updateVisitFields(issueKey, writes);
  } catch (error) {
    console.error(`Stamping Proof Submitted At on ${issueKey} failed:`, error?.message || error, error?.details || '');
  }
}

const tripDeps = {
  getIssue: getVisitIssue,
  getSettings: async (projectId) => (await kvs.get(visitSettingsKey(projectId))) ?? null,
  getSitePin: async (issueKey) => (await kvs.get(siteKey(issueKey))) ?? null,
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
  refreshPin: (issueKey, spaces) => refreshJob(issueKey, spaces, { isAddressEdit: true }),
  pinsAreOn: () => pinRolloutIsOn(),
  getPin: ({ issueId, created, action }) => readTripPin({ issueId, created, withTrip: action === 'end' }),
  withCurrentPin: (visit, work) => withCurrentPin(visit, work),
  saveTrip: (trip) => saveTrip(trip),
  dropTrip: (issueId) => dropTrip(issueId),
  noteFacts: (issueId, factsOf) => noteFacts(issueId, factsOf),
  newId: () => randomUUID(),
  now: () => Date.now(),
  log: console
};

/** Start/End trip from the technician web app. */
export const captureTrip = createTripCapture(tripDeps);

/** The answer to a Start/End trip whose reply was lost, on a visit under the two-map check. */
export const recoverTrip = createTripRecovery(tripDeps);

/**
 * How exact a visit's Site Coordinates pin is, for the Field Trip panel on
 * the issue: { precision, locked }. precision: 'exact', 'street', 'area',
 * 'uncertain', or null (no pin, or not a field visit); locked: the pin is
 * fixed since Start trip. Read as the viewer, so only someone who can see the
 * visit learns it; Jira's 404 for an issue they cannot see is null.
 * A visit under the two-map check has the precision of its published pin;
 * what else stands in the field is unverified, so it has none. Until Start
 * trip it also comes with `pin`, what the panel shows and offers:
 *   { revision, runId, text, isWarning, canRetry }
 * Only an outage needs a permission read for Retry. Edits go through Jira.
 */
export async function readSitePrecision(issueKey, spaces) {
  const visitSpaces = visitSpacesFrom(spaces);
  const fieldIds = siteCoordinateFieldIds(visitSpaces);
  const starts = Object.values(visitSpaces).map(space => space.fields.tripStartedAt).filter(Boolean);
  if (fieldIds.length === 0) return { precision: null, locked: false };
  const [response, marker] = await Promise.all([
    requestJiraWithDeadline(api.asUser(), route`/rest/api/3/issue/${issueKey}?fields=${['project', 'issuetype', 'status', 'created', ...fieldIds, ...starts].join(',')}&expand=editmeta`, {
      headers: { Accept: 'application/json' }
    }),
    kvs.get(siteKey(issueKey))
  ]);
  if (response.status === 404) return { precision: null, locked: false };
  await ensureOk(response, `Loading ${issueKey}`);
  const issue = await response.json();
  const visit = visitSpaceFor(issue.fields.project?.id, visitSpaces);
  const isVisit = Boolean(visit);
  // Existing trips may have no issue event after an upgrade. Use only the
  // project and type Jira returned for this viewer, never client input.
  if (isVisit && issue.fields.issuetype?.id) await ensurePinFieldLock({ issue }, spaces);
  const { policy, destination, runId } = isVisit ? await readPin({ issueId: issue.id, created: issue.fields.created }) : { policy: 'legacy' };
  const locked = panelSiteLocked({ fields: issue.fields, visitSpaces });
  if (policy === 'legacy') return { precision: panelSitePrecision({ fields: issue.fields, visitSpaces, marker }), locked };
  const precision = destinationPrecision(destination);
  if (locked) return { precision, locked };

  const canRetry = destination.state === 'unavailable' && (await viewerPinRights(issue.id)).canDispatch;
  return {
    precision,
    locked,
    pin: {
      revision: destination.revision,
      runId,
      ...panelText(destination),
      ...(visit && issue.editmeta?.fields && !issue.editmeta.fields[visit.fields.siteCoordinates]
        ? { editorHelp: 'Cannot edit Site Coordinates? Ask a Jira admin to check your edit permission and the visit’s Edit screen.' }
        : {}),
      canRetry
    }
  };
}

/**
 * "Site located": keep Site Coordinates in step with each visit's geocoded
 * address (lib/trip-capture.js siteCoordinatesUpdate). Takes tickets from
 * locateTickets and returns them with `siteCoordinates` as now stored and
 * `sitePrecision` (how exact that pin is: 'exact', 'street', 'area',
 * 'uncertain', or null). A failure on one visit is logged and leaves that
 * visit as it was. A visit under the two-map check is returned as it is, as
 * is one nobody has told apart yet: its pin is published elsewhere
 * (src/visit-destination.js).
 *
 * Cost: one storage read per visit ticket (also from Start trip on, to say
 * how exact the locked pin is), a Jira write only when the value changes
 * and a storage write only when the record changes, so a quiet day costs no
 * writes.
 */
export async function syncSiteCoordinates(tickets, spaces) {
  const visitSpaces = visitSpacesFrom(spaces);
  const isOlder = (ticket) => (ticket.pinPolicy ? ticket.pinPolicy === 'legacy' : !pinRolloutIsOn());
  return Promise.all(
    tickets.map(async (ticket) => {
      const space = visitSpaceFor(ticket.projectId, visitSpaces);
      if (!space || !isOlder(ticket)) return ticket;

      try {
        const current = ticket.siteCoordinatesText || null;
        let marker = (await kvs.get(siteKey(ticket.key))) ?? null;
        if (!pinIsOpen(ticket, space)) return { ...ticket, sitePrecision: sitePrecision({ current, marker }) };

        // A successful Jira write can outlive a failed marker save. On a
        // discrepancy, check the actual editor before inferring a manual pin.
        if (current && current !== marker?.coordinates) {
          const [last] = changesOf(await getHistories(ticket.key), space.fields.siteCoordinates);
          if (last && fieldText(last.to) !== fieldText(current)) return ticket;
          if (last?.editor === 'app' && last.by === await getAppAccountId()) {
            marker = { address: marker?.address ?? null, coordinates: current };
          } else if (last?.editor === 'person') {
            marker = { address: ticket.address, coordinates: current, byHand: true };
            await kvs.set(siteKey(ticket.key), marker);
          }
        }

        const update = siteCoordinatesUpdate({
          address: ticket.address,
          geocode: ticket.bestPoint ?? null,
          lookupPending: ticket.locationStatus === WAITING,
          current,
          marker
        });
        if (!update) return { ...ticket, sitePrecision: sitePrecision({ current, marker }) };

        if (update.write) await updateVisitFields(ticket.key, { [space.fields.siteCoordinates]: update.value });
        await (update.marker ? kvs.set(siteKey(ticket.key), update.marker) : kvs.delete(siteKey(ticket.key)));

        return {
          ...ticket,
          siteCoordinatesText: update.value,
          siteCoordinates: parseCoordinates(update.value),
          sitePrecision: sitePrecision({ current: update.value, marker: update.marker })
        };
      } catch (error) {
        console.error(`Updating Site Coordinates on ${ticket.key} failed:`, failureLabel(error));
        return ticket;
      }
    })
  );
}
