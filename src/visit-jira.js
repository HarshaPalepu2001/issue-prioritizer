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
//   visit:site:<issueKey>              { address, coordinates } Site Coordinates the app wrote
//   visit:settings:<projectId>         per-space thresholds (admin page, later)
//
// Issue properties (visible to Jira, the Visit panel and Rovo):
//   fieldtrip.capture.start|end        raw reading of each trip (forensics)
//   fieldtrip.refusals                 { count, entries } refused trip taps, newest 20

import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { captureKey, visitFieldsToRead, visitSettingsKey, visitSpaceFor } from './field-visit-config.js';
import { appendRefusal, createTripCapture, routeFrom, siteCoordinatesUpdate } from './lib/trip-capture.js';
import { isInServiceArea, pairKey } from './lib/ola-maps.js';
import { parseCoordinates } from './lib/coordinates.js';
import { fetchDistanceMatrix } from './ola-maps.js';
import { ensureOk } from './jira.js';
import { refreshJob } from './jobs.js';

// Attachments are only needed by Complete visit, not by the trips.
const TRIP_FIELDS = [...visitFieldsToRead().filter((id) => id !== 'attachment'), 'created'].join(',');
const CAPTURE_TTL = { value: 10, unit: 'MINUTES' };
const LOCK_TTL = { value: 60, unit: 'SECONDS' };

const lockKey = (issueKey) => `visit:lock:${issueKey}`;
const siteKey = (issueKey) => `visit:site:${issueKey}`;

/** The visit with every field the trip rules read, or null when missing. */
async function getVisitIssue(issueKey) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${TRIP_FIELDS}`, {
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
    api.asApp().requestJira(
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
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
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
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
    headers: { Accept: 'application/json' }
  });
  if (response.status === 404) return null;
  await ensureOk(response, `Reading ${propertyKey} on ${issueKey}`);
  return (await response.json()).value ?? null;
}

async function setProperty(issueKey, propertyKey, value) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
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
async function lock(issueKey) {
  try {
    await kvs.set(lockKey(issueKey), { at: Date.now() }, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return true;
  } catch (error) {
    const taken = error?.responseDetails?.status === 409 || /exist|conflict/i.test(String(error?.code || ''));
    if (taken) return false;
    throw error;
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

  const matrix = await fetchDistanceMatrix([from], [to]);
  if (!matrix) throw new Error('The route service did not answer.');
  return routeFrom(matrix.get(pairKey(from, to)));
}

/** Start/End trip from the technician web app. */
export const captureTrip = createTripCapture({
  getIssue: getVisitIssue,
  getSettings: async (projectId) => (await kvs.get(visitSettingsKey(projectId))) ?? null,
  getRoute,
  lock,
  unlock: (issueKey) => kvs.delete(lockKey(issueKey)),
  saveCapture: (issueKey, action, record) => kvs.set(captureKey(issueKey, action), record, { ttl: CAPTURE_TTL }),
  deleteCapture: (issueKey, action) => kvs.delete(captureKey(issueKey, action)),
  updateFields: updateVisitFields,
  transition: transitionAsApp,
  recordRefusal: async (issueKey, entry) =>
    setProperty(issueKey, 'fieldtrip.refusals', appendRefusal(await getProperty(issueKey, 'fieldtrip.refusals'), entry)),
  saveForensics: (issueKey, action, record) => setProperty(issueKey, `fieldtrip.capture.${action}`, record),
  afterTrip: (issueKey) => refreshJob(issueKey),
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
export async function syncSiteCoordinates(tickets) {
  return Promise.all(
    tickets.map(async (ticket) => {
      const space = visitSpaceFor(ticket.projectId);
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
