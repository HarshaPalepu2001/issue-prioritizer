// Start trip / End trip, recorded from the technician web app.
//
// The technician taps Start trip or End trip; the page reads the phone's GPS
// once and posts it. This flow then:
//   1. reads the visit fresh from Jira (never the cache): right space, right
//      status, and the signed-in technician is the assignee;
//   2. runs the same rules the workflow validator will run
//      (lib/visit-rules.js); Start trip also asks the route service for the
//      driving route. A refusal writes nothing to the visit; it is added to
//      the visit's refusal list (issue property) and the phone is told why;
//   3. takes a short lock on the visit, so a double tap or two phones can't
//      record two trips;
//   4. saves the capture record, writes the trip fields, and runs the
//      transition as the app. The validator checks it all again;
//   5. if the transition fails, puts the fields back as they were, unless
//      the visit did move (the reply was lost on the way back);
//   6. on success, deletes the capture record, keeps the raw reading as an
//      issue property (forensics) and refreshes the technician's job list.
//
// Cost per tap: 1 issue read, 1 settings read, the lock, then on success
// 1 field write + 1 transition (+1 route call for Start trip). Nothing
// grows per tap except the refusal list, which is capped.
//
// Everything that talks to Forge is passed in as `deps` (src/visit-jira.js),
// so the flow is unit tested with fakes. No coordinates are ever logged.

import { DEFAULT_VISIT_SETTINGS, visitSpaceFor, visitSpacesFrom } from '../field-visit-config.js';
import { effectiveSettings } from './workflow-validator.js';
import { STAGE_RULES, weakEndFlag } from './visit-rules.js';
import { formatCoordinates, parseCoordinates } from './coordinates.js';
import { haversineKm, isValidCoordinate } from './distance.js';
import { precisionAtLeast } from '../spaces.js';
import { siteLocked } from './address-lock.js';

export const TRIP_LABELS = { start: 'Start trip', end: 'End trip' };

// Most recent refusals kept per visit (issue property fieldtrip.refusals).
export const MAX_REFUSALS = 20;

// Any route passes the rules' "a route exists" check; used to run every
// other Start trip rule before paying for a route call.
const ANY_ROUTE = { distanceKm: 1 };

// ---------------------------------------------------------------------------
// Values written to Jira
// ---------------------------------------------------------------------------

/** Epoch ms as a Jira date-time, in UTC: "2026-12-04T05:12:00.000+0000". */
export function jiraDateTime(ms) {
  return new Date(ms).toISOString().replace('Z', '+0000');
}

/** A Google Maps link that drops a pin on a point. */
export function mapUrl(point) {
  return `https://www.google.com/maps?q=${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
}

/** Whole minutes from one time to another, never negative; null if unknown. */
function minutesBetween(fromMs, toMs) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  // Whole minutes between the two times as Jira shows them (Jira keeps
  // date-times to the minute), so anyone can check it by subtracting the
  // times on the ticket: 3:20:50 → 3:25:10 is 5, as 3:20 → 3:25 reads.
  return Math.max(0, Math.floor(toMs / 60000) - Math.floor(fromMs / 60000));
}

const round = (value, decimals) => Math.round(value * 10 ** decimals) / 10 ** decimals;

// What proves a road distance: the provider's answer, which service gave
// it, the request id to quote to that service, when it was asked and the
// customer pin it was asked for (Site Coordinates can change later).
const ROUTE_EVIDENCE = ['distanceKm', 'source', 'requestId', 'askedAt', 'site'];

function routeEvidence(route) {
  const evidence = {};
  for (const key of ROUTE_EVIDENCE) if (route[key] !== undefined) evidence[key] = route[key];
  return evidence;
}

/** The capture record (see captureKey in field-visit-config.js). */
export function buildCapture({ action, issueKey, accountId, now, reading, route = null }) {
  return {
    action,
    issueKey,
    accountId,
    capturedAt: now,
    latitude: reading.latitude,
    longitude: reading.longitude,
    accuracy: reading.accuracy,
    // Road distance only: the visit keeps facts, never a predicted drive
    // time (Harsha, 2026-12-07). Kept with what proves it.
    route: route ? routeEvidence(route) : null
  };
}

/**
 * The fields a trip writes, keyed by field id, in the form Jira accepts.
 * Times are server time (the capture time), never the phone's clock.
 */
export function tripFields(space, capture, issueFields, settings = DEFAULT_VISIT_SETTINGS) {
  const f = space.fields;
  const at = jiraDateTime(capture.capturedAt);

  if (capture.action === 'start') {
    return {
      [f.tripStartedAt]: at,
      [f.tripStartCoordinates]: formatCoordinates(capture),
      [f.tripStartMap]: mapUrl(capture),
      [f.tripStartGpsAccuracy]: round(capture.accuracy, 1),
      [f.fieldTechnician]: { accountId: capture.accountId },
      [f.dispatchTime]: minutesBetween(Date.parse(issueFields.created), capture.capturedAt),
      [f.travelDistance]: capture.route ? round(capture.route.distanceKm, 2) : null
    };
  }

  const site = parseCoordinates(issueFields[f.siteCoordinates]);
  const writes = {
    [f.tripEndedAt]: at,
    [f.tripEndCoordinates]: formatCoordinates(capture),
    [f.tripEndGpsAccuracy]: round(capture.accuracy, 1),
    [f.tripEndMap]: mapUrl(capture),
    [f.arrivalDistance]: site ? Math.round(haversineKm(capture, site) * 1000) : null,
    [f.travelTime]: minutesBetween(Date.parse(issueFields[f.tripStartedAt]), capture.capturedAt)
  };
  const flag = weakEndFlag(space, capture, settings);
  if (flag) writes[f.auditFlags] = withAuditFlag(issueFields[f.auditFlags], flag);
  return writes;
}

/**
 * Audit Flags with `option` added: flags are never removed, so every flag
 * already on the visit is kept (by option id, as Jira accepts it back).
 */
export function withAuditFlag(current, option) {
  const kept = (Array.isArray(current) ? current : []).filter((item) => item?.value !== option).map(writableOption);
  return [...kept, { value: option }];
}

function writableOption(item) {
  return item?.id != null ? { id: String(item.id) } : { value: item?.value };
}

/** A field's current value in the form Jira accepts back (for a rollback). */
function writableValue(value) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map(writableOption);
  if (typeof value === 'object' && typeof value.accountId === 'string') return { accountId: value.accountId };
  return value;
}

/** What to write to undo `writes`: each field's value before the trip. */
export function previousValues(writes, issueFields) {
  const previous = {};
  for (const id of Object.keys(writes)) previous[id] = writableValue(issueFields[id]);
  return previous;
}

// ---------------------------------------------------------------------------
// Refusals and forensics (issue properties)
// ---------------------------------------------------------------------------

/**
 * One refusal for the visit's refusal list: when, which trip, who, which
 * checks failed, and how far from the site. Never the coordinates.
 */
export function refusalEntry({ action, accountId, now, failures, capture, site }) {
  return {
    at: new Date(now).toISOString(),
    action,
    accountId,
    checks: failures.map((failure) => failure.check),
    distanceFromSiteM: site ? Math.round(haversineKm(capture, site) * 1000) : null,
    accuracyM: Number.isFinite(capture.accuracy) ? Math.round(capture.accuracy) : null
  };
}

/** The refusal list with one more entry, newest last, capped. */
export function appendRefusal(list, entry, max = MAX_REFUSALS) {
  const entries = Array.isArray(list?.entries) ? list.entries : [];
  return {
    count: (Number.isFinite(list?.count) ? list.count : entries.length) + 1,
    entries: [...entries, entry].slice(-max)
  };
}

/**
 * The raw reading kept on the visit for forensics
 * (issue property fieldtrip.capture.start|end).
 */
export function forensicRecord(capture, device = {}) {
  const number = (value) => (Number.isFinite(value) ? value : null);
  return {
    source: device.captureSource === 'android' ? 'android' : 'web',
    ...(device.trackingTripId ? { trackingTripId: device.trackingTripId } : {}),
    action: capture.action,
    accountId: capture.accountId,
    capturedAt: new Date(capture.capturedAt).toISOString(),
    latitude: capture.latitude,
    longitude: capture.longitude,
    accuracy: capture.accuracy,
    altitude: number(device.altitude),
    altitudeAccuracy: number(device.altitudeAccuracy),
    heading: number(device.heading),
    speed: number(device.speed),
    // The phone's own clock, for comparison with server time.
    deviceTime: Number.isFinite(device.deviceTime) ? new Date(device.deviceTime).toISOString() : null,
    userAgent: typeof device.userAgent === 'string' ? device.userAgent.slice(0, 300) : null,
    route: capture.route,
    // End trip: false when the pin was not exact, so no distance was checked.
    ...(typeof capture.siteExact === 'boolean' ? { siteExact: capture.siteExact } : {})
  };
}

// ---------------------------------------------------------------------------
// Jobs and site location
// ---------------------------------------------------------------------------

/**
 * The trip a technician can record next on a visit, or null: what the
 * phone needs to show the right button and read GPS well enough.
 */
export function tripFor(ticket, spaces) {
  const space = visitSpaceFor(ticket?.projectId, visitSpacesFrom(spaces));
  if (!space?.trips) return null;

  const settings = effectiveSettings(space.settings);
  if (space.trips.start?.fromStatus === ticket.statusId) {
    return { action: 'start', maxAccuracyM: settings.startMaxAccuracyM };
  }
  if (space.trips.end?.fromStatus === ticket.statusId) {
    return { action: 'end', maxAccuracyM: settings.endMaxAccuracyM, arrivalRadiusM: settings.arrivalRadiusM };
  }
  return null;
}

/**
 * Whether to write Site Coordinates, and what. The lookup always aims for
 * the exact building; anything less is still written, as the best point,
 * and marked with how exact it is (Harsha, 21 Dec). The caller runs this
 * only before Start trip (lib/address-lock.js locks it after).
 *
 *   address        the visit's Site Address now
 *   geocode        { latitude, longitude, precision } of that address, or null
 *                  when the lookup found no point. precision: 'exact',
 *                  'street', 'area' or 'uncertain' (a best guess)
 *   lookupPending  true while the lookup has not answered for this address
 *                  (new address, or the map service failed): nothing is known
 *   current        the field's text now
 *   marker         { address, coordinates, precision } the app wrote, or
 *                  { address, coordinates, byHand: true } a person set; the
 *                  address is the one the pin belongs to. null if unknown
 *
 * Rules (Harsha, 21 Dec: the pin follows the address "no matter what"):
 *  - Address edited: the pin becomes the lookup of the new address, a
 *    hand-set pin included; empty while there is no point (or no answer
 *    yet), so arrival is never measured against an old address.
 *  - Same address: the app keeps its own pin equal to the current lookup
 *    (new lookup rules can move, re-mark or clear it); a pin a person set
 *    stays (it is how someone gives a more accurate location).
 *  - A pin with no record is taken as set for the address it has now.
 *
 * Returns null (no change) or { write, value, marker }: `write` says whether
 * Jira's field changes to `value`; `marker` is stored (null: deleted).
 */
export function siteCoordinatesUpdate({ address, geocode, lookupPending = false, current, marker }) {
  const point =
    !lookupPending && isValidCoordinate(geocode?.latitude, geocode?.longitude)
      ? { coordinates: formatCoordinates(geocode), precision: geocode.precision || 'area' }
      : null;
  const found = point?.coordinates ?? null;
  const appMarker = (coordinates) => (coordinates ? { address, coordinates, precision: point.precision } : null);
  const setTo = (value) => ({ write: value !== (current || null), value, marker: appMarker(value) });

  // Address edited: the record moves to the new address even when the field
  // stays as it is, so a pin set by hand afterwards is kept.
  if (marker && marker.address !== address) return setTo(found);

  if (!current) return found ? setTo(found) : null;

  if (!marker || marker.coordinates !== current) {
    const byHand = { address, coordinates: current, byHand: true };
    return { write: false, value: current, marker: current === found ? appMarker(current) : byHand };
  }

  if (marker.byHand || lookupPending) return null;
  if (found === current && marker.precision === point.precision) return null;
  return setTo(found);
}

/**
 * How exact the pin in Site Coordinates is: 'exact', 'street', 'area',
 * 'uncertain', or null when the field is empty. A pin a person set, or one
 * the app has no record of, counts as exact (it is held to the 50 m rule).
 * A record from before precision was kept is exact: only exact pins were
 * written then.
 */
export function sitePrecision({ current, marker }) {
  if (!current) return null;
  if (!marker || marker.coordinates !== current || marker.byHand) return 'exact';
  return marker.precision || 'exact';
}

/**
 * How exact a visit's pin is, for the Field Trip panel on the issue
 * (Harsha, 21 Dec: an approximate pin is shown wherever the location
 * shows). `fields` are the issue's fields with `project`; `visitSpaces` as
 * field-visit-config.js visitSpacesFrom; `marker` the app's pin record.
 * null when the issue is in no field visit space or has no pin.
 */
export function panelSitePrecision({ fields, visitSpaces, marker }) {
  const space = visitSpaces?.[String(fields?.project?.id)];
  const fieldId = space?.fields?.siteCoordinates;
  if (!fieldId) return null;
  return sitePrecision({ current: fields[fieldId] || null, marker: marker ?? null });
}

/**
 * True once the visit's pin is fixed (Start trip and after,
 * lib/address-lock.js siteLocked): the panel then says End trip has no
 * distance check instead of how to fix the pin.
 */
export function panelSiteLocked({ fields, visitSpaces }) {
  const space = visitSpaces?.[String(fields?.project?.id)];
  return Boolean(space) && siteLocked(fields?.status?.id ?? null, space);
}

/** Every visit space's Site Coordinates field id, for one issue read that covers any space. */
export function siteCoordinateFieldIds(visitSpaces) {
  return [...new Set(Object.values(visitSpaces || {}).map((space) => space.fields?.siteCoordinates).filter(Boolean))];
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

const reply = (status, body) => ({ status, body });

/**
 * Builds captureTrip({ accountId, issueKey, action, reading, device }) →
 * { status, body }: 200 when the trip was recorded, otherwise an HTTP
 * status and { error } the phone shows as is.
 *
 * `spaces` is this site's settings (read once by the caller).
 *
 * deps: getIssue(key, visitSpaces) → issue | null, getSettings(projectId),
 *       getRoute(from, to) → { distanceKm, source, requestId, askedAt, site } | null (throws when
 *       the route service can't answer), lock(key) → boolean, unlock(key),
 *       saveCapture(key, action, record), deleteCapture(key, action),
 *       registerStart(projectId, accountId, key), unregisterEnd(projectId, accountId, key),
 *       updateFields(key, fields), transition(key, transitionId),
 *       recordRefusal(key, entry), saveForensics(key, action, record),
 *       afterTrip(key, spaces), now(), log
 */
export function createTripCapture(deps) {
  const log = deps.log ?? console;

  async function refuse(context, failures) {
    const { issueKey, action, accountId, capture, site } = context;
    const entry = refusalEntry({ action, accountId, now: capture.capturedAt, failures, capture, site });
    log.warn('Trip refused', { issueKey, action, checks: entry.checks });

    try {
      await deps.recordRefusal(issueKey, entry);
    } catch (error) {
      log.error('Recording a trip refusal failed', { issueKey, action, error: error?.message });
    }

    return reply(409, {
      error: failures[0].message,
      refused: true,
      checks: entry.checks,
      distanceFromSiteM: entry.distanceFromSiteM
    });
  }

  /** The rules as the validator will run them: by the app, fields written. */
  function check(space, settings, issue, capture, writes) {
    return STAGE_RULES[capture.action]({
      issueKey: capture.issueKey,
      executorId: 'app',
      appAccountId: 'app',
      now: capture.capturedAt,
      fields: { ...issue.fields, ...writes },
      capture,
      settings,
      space
    });
  }

  /** True when the visit has moved to the trip's target status. */
  async function landed(issueKey, trip) {
    try {
      const again = await deps.getIssue(issueKey);
      return String(again?.fields?.status?.id) === trip.toStatus;
    } catch {
      return false;
    }
  }

  async function record(context) {
    const { issueKey, action, accountId, space, trip, settings, issue, spaces } = context;
    let capture = context.capture;

    // Every rule except "a route exists" first, so a refused tap costs no
    // route call.
    const preview = action === 'start' ? { ...capture, route: ANY_ROUTE } : capture;
    const early = check(space, settings, issue, preview, tripFields(space, preview, issue.fields, settings));
    if (early.length) return refuse(context, early);

    if (action === 'start') {
      let route;
      try {
        route = await deps.getRoute(capture, context.site);
      } catch (error) {
        log.error('Route service failed', { issueKey, error: error?.message });
        return reply(503, { error: 'The route service is not answering; try Start trip again in a minute.' });
      }
      capture = { ...capture, route: route ? routeEvidence(route) : null };
      context.capture = capture;
    }

    const writes = tripFields(space, capture, issue.fields, settings);
    const failures = check(space, settings, issue, capture, writes);
    if (failures.length) return refuse(context, failures);

    // Register before Jira can advance. A timeout or failed cache refresh
    // must not hide a trip that Jira accepted. A leftover registration
    // after a refused start is harmless: dispatch confirms Jira status.
    if (action === 'start') {
      try {
        await deps.registerStart(space.id, accountId, issueKey);
      } catch (error) {
        log.error('Registering the trip failed', { issueKey, error: error?.message });
        return reply(503, { error: 'Could not register the trip. Try Start trip again in a moment.' });
      }
    }

    // Commit. The validator reads the capture record during the transition.
    const previous = previousValues(writes, issue.fields);
    let written = false;

    try {
      await deps.saveCapture(issueKey, action, capture);
      await deps.updateFields(issueKey, writes);
      written = true;
      await deps.transition(issueKey, trip.transitionId);
    } catch (error) {
      if (!(await landed(issueKey, trip))) {
        log.error('Recording the trip failed', { issueKey, action, status: error?.status, error: error?.message });

        if (written) {
          try {
            await deps.updateFields(issueKey, previous);
          } catch (rollbackError) {
            // Module 4 flags "Trip data edited outside app" on such a visit.
            log.error('Rolling back trip fields failed', { issueKey, action, error: rollbackError?.message });
          }
        }
        await deps.deleteCapture(issueKey, action).catch(() => {});

        return error?.userMessage
          ? reply(409, { error: error.userMessage, refused: true })
          : reply(502, { error: `Jira could not record ${TRIP_LABELS[action]}; nothing was saved. Try again.` });
      }
      // The transition went through; only its reply was lost.
    }

    const after = await Promise.allSettled([
      deps.deleteCapture(issueKey, action),
      deps.saveForensics(issueKey, action, forensicRecord(capture, context.device)),
      deps.afterTrip(issueKey, spaces),
      ...(action === 'end' ? [deps.unregisterEnd(space.id, accountId, issueKey)] : [])
    ]);
    for (const result of after) {
      if (result.status === 'rejected') {
        log.error('Tidying up after a trip failed', { issueKey, action, error: result.reason?.message });
      }
    }

    const f = space.fields;
    return reply(200, {
      recorded: true,
      action,
      issueKey,
      recordedAt: new Date(capture.capturedAt).toISOString(),
      route: capture.route,
      arrivalDistanceM: action === 'end' ? writes[f.arrivalDistance] : null,
      ...(action === 'end' ? { siteExact: capture.siteExact } : {}),
      site: context.site
    });
  }

  return async function captureTrip({ accountId, issueKey, action, reading, device = {}, spaces }) {
    const label = TRIP_LABELS[action];
    if (!label) return reply(404, { error: 'Not found.' });

    if (!Number.isFinite(reading?.accuracy)) {
      return reply(400, { error: 'Your phone did not say how accurate its location is; try again outdoors.' });
    }

    const visitSpaces = visitSpacesFrom(spaces);
    const issue = await deps.getIssue(issueKey, visitSpaces);
    if (!issue) return reply(404, { error: 'Jira could not find that visit.' });

    const space = visitSpaceFor(issue.fields?.project?.id, visitSpaces);
    const trip = space?.trips?.[action];
    if (!trip) return reply(409, { error: `This job has no ${label} step.` });

    if (issue.fields.assignee?.accountId !== accountId) {
      return reply(403, { error: `Only the assigned technician can do ${label}. Refresh your jobs.` });
    }

    const statusId = String(issue.fields.status?.id);
    if (statusId === trip.toStatus) {
      return reply(409, { error: `${label} is already recorded for this visit.`, alreadyDone: true });
    }
    if (statusId !== trip.fromStatus) {
      return reply(409, {
        error: `This visit is "${issue.fields.status?.name || 'in another status'}", so ${label} is not possible now. Refresh your jobs.`
      });
    }

    const settings = effectiveSettings(space.settings, await deps.getSettings(space.id));

    if (!(await deps.lock(issueKey))) {
      return reply(409, { error: `${label} is already being recorded for this visit; wait a moment.` });
    }

    try {
      let capture = buildCapture({ action, issueKey, accountId, now: deps.now(), reading });
      const site = parseCoordinates(issue.fields[space.fields.siteCoordinates]);

      // End trip measures 50 m only to an exact pin (Harsha, 21 Dec). The
      // pin cannot change from Start trip on, so it is read now and kept in
      // the trip record the validator reads.
      if (action === 'end') {
        let pin;
        try {
          pin = await deps.getSitePin(issueKey);
        } catch (error) {
          log.error('Reading the site pin failed', { issueKey, error: error?.message });
          return reply(503, { error: 'Could not read the customer location; try End trip again in a moment.' });
        }
        const precision = sitePrecision({ current: issue.fields[space.fields.siteCoordinates] || null, marker: pin ?? null });
        capture = { ...capture, siteExact: precisionAtLeast(precision, space.minSitePrecision) };
      }

      return await record({ issueKey, action, accountId, space, trip, settings, issue, capture, site, device, spaces });
    } finally {
      await Promise.resolve(deps.unlock(issueKey)).catch((error) =>
        log.error('Releasing the trip lock failed', { issueKey, error: error?.message })
      );
    }
  };
}
