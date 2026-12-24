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
// On a visit under the two-map check (`pin`, src/trip-destination.js) the
// trip goes to its published pin, not to what the field says:
//   - Start trip, once it has the route, takes the pin's lock and looks at
//     pin and visit again. When anything changed it is refused. Otherwise it
//     stores where the trip goes (lib/trip-snapshot.js), and only then moves
//     Jira, still under the lock. The trip lock always comes first, and no
//     map or route is asked while the pin's lock is held;
//   - End trip measures to that stored pin. Without it, it is refused;
//   - when nobody can say whether Jira moved, nothing is put back: the stored
//     trip fits either way, and the next tap or createTripRecovery settles it.
//
// Cost per tap: 1 issue read, 1 settings read, the lock, then on success
// 1 field write + 1 transition (+1 route call for Start trip). Under the
// two-map check Start trip costs 1 issue read and 6 storage calls more, End
// trip 3 storage calls more (4 for the pin, 1 less for the old marker); the
// validator's own are in lib/workflow-validator.js. Nothing grows per tap
// except the refusal list, which is capped. End trip under the two-map check
// also leaves one or two facts for the reliability numbers
// (src/pin-metrics.js): 2 or 3 storage calls beside its other work, waited
// for after the lock, a second at most, and never able to change the answer.
//
// Everything that talks to Forge is passed in as `deps` (src/visit-jira.js),
// so the flow is unit tested with fakes. No coordinates are ever logged.

import { DEFAULT_VISIT_SETTINGS, PIN_ARRIVAL_RADIUS_M, visitSpaceFor, visitSpacesFrom } from '../field-visit-config.js';
import { effectiveSettings } from './workflow-validator.js';
import { metresBetween, PIN_CHANGED, STAGE_RULES, timeOf, weakEndFlag } from './visit-rules.js';
import { formatCoordinates, parseCoordinates } from './coordinates.js';
import { haversineKm, isValidCoordinate } from './distance.js';
import { precisionAtLeast } from '../spaces.js';
import { pinIsOpen } from './address-lock.js';
import { failureLabel } from './safe-error.js';
import { endFacts } from './pin-metrics.js';
import { changedSince, isMarkedDone, isSameMoment, isTripOf, markDone, stagedTrip, withReading } from './trip-snapshot.js';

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
export function buildCapture({ action, issueKey, accountId, now, reading, route = null, operationId = null }) {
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
    route: route ? routeEvidence(route) : null,
    // The phone's id of this tap: the same one again is the same attempt.
    ...(operationId ? { operationId } : {})
  };
}

/**
 * The fields a trip writes, keyed by field id, in the form Jira accepts.
 * Times are server time (the capture time), never the phone's clock.
 * `site`: the point Arrival Distance is measured to, when it is not the one
 * in the field.
 */
export function tripFields(space, capture, issueFields, settings = DEFAULT_VISIT_SETTINGS, site = parseCoordinates(issueFields[space.fields.siteCoordinates])) {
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
    accuracyM: Number.isFinite(capture.accuracy) ? Math.round(capture.accuracy) : null,
    ...(capture.operationId ? { operationId: capture.operationId } : {})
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
    ...(capture.operationId ? { operationId: capture.operationId } : {}),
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

/** A saved reading as the trip record keeps it (lib/mobile-trips.js arrivalView). */
const readingPoint = ({ latitude, longitude, accuracy, capturedAt }) => ({ latitude, longitude, accuracy, recordedAt: capturedAt, isMock: false });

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
    const isUnderPinCheck = ticket.pinPolicy !== undefined && ticket.pinPolicy !== 'legacy';
    return { action: 'end', maxAccuracyM: settings.endMaxAccuracyM, arrivalRadiusM: isUnderPinCheck ? PIN_ARRIVAL_RADIUS_M : settings.arrivalRadiusM };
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
 * A hand-set point belongs to the visit. Only the app's own point
 * moves with the address, including while its replacement is pending.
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

  if (current && marker && (marker.byHand || marker.coordinates !== current)) {
    if (marker.byHand && marker.address === address && marker.coordinates === current) return null;
    return { write: false, value: current, marker: { address, coordinates: current, byHand: true } };
  }
  if (marker && marker.address !== address) return setTo(found);

  if (!current) return found ? setTo(found) : null;

  if (!marker) {
    const byHand = { address, coordinates: current, byHand: true };
    return { write: false, value: current, marker: current === found ? appMarker(current) : byHand };
  }

  if (lookupPending) return null;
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
 * True once the visit's destination has been locked at En Route.
 */
export function panelSiteLocked({ fields, visitSpaces }) {
  const space = visitSpaces?.[String(fields?.project?.id)];
  return Boolean(space && fields?.status?.id) && !pinIsOpen({
    statusId: fields.status.id, created: fields.created, tripStartedAt: fields[space.fields.tripStartedAt]
  }, space);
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
 * After a trip is in Jira: the capture record is used up, the raw reading
 * goes on the visit, the lists hear of it, and `mark` notes it on the frozen
 * trip (when there is one). None of it can undo the trip; a failure is logged.
 */
async function tidyUp(deps, { issueKey, action, accountId, space, spaces, reading, mark }) {
  const after = await Promise.allSettled([
    deps.deleteCapture(issueKey, action),
    deps.saveForensics(issueKey, action, reading),
    deps.afterTrip(issueKey, spaces),
    ...(action === 'end' ? [deps.unregisterEnd(space.id, accountId, issueKey)] : []),
    ...(mark ? [mark()] : [])
  ]);
  for (const result of after) {
    if (result.status === 'rejected') {
      (deps.log ?? console).error('Tidying up after a trip failed', { issueKey, action, error: result.reason?.message });
    }
  }
}

/**
 * Builds captureTrip({ accountId, issueKey, action, reading, device,
 * operationId, tripStartedAt }) → { status, body }: 200 when the trip was
 * recorded, otherwise an HTTP status and { error } the phone shows as is.
 *
 * `spaces` is this site's settings (read once by the caller). `operationId`
 * is the phone's id of this tap, `tripStartedAt` when the trip it means to
 * end started (ISO); both may be left out. Nothing in `reading` or `device`
 * says anything about the pin. `earlierChecks`: how many End taps of this
 * trip the phone's trip record says reached the 50 m check before this one.
 * An answer to one that did has `isDistanceChecked` beside status and body.
 *
 * deps: getIssue(key, visitSpaces) → issue | null, getSettings(projectId),
 *       getRoute(from, to) → { distanceKm, source, requestId, askedAt, site } | null (throws when
 *       the route service can't answer), lock(key) → boolean, unlock(key),
 *       saveCapture(key, action, record), deleteCapture(key, action),
 *       registerStart(projectId, accountId, key), unregisterEnd(projectId, accountId, key),
 *       updateFields(key, fields), transition(key, transitionId),
 *       recordRefusal(key, entry), saveForensics(key, action, record),
 *       afterTrip(key, spaces), now(), log
 *   and for visits under the two-map check:
 *       getPin({ issueId, created, action }) → { destination, trip } | null
 *       on an older visit (src/trip-destination.js readTripPin),
 *       withCurrentPin({ issueId, spaces }, work) (src/visit-destination.js),
 *       refreshPin(key, spaces): Jira is asked again after a Start trip that
 *       was refused because address or pin had moved (src/jobs.js),
 *       saveTrip(trip), dropTrip(issueId), newId(),
 *       noteFacts(issueId, factsOf) (src/pin-metrics.js: never throws, and is
 *       done within a second)
 */
export function createTripCapture(deps) {
  const log = deps.log ?? console;

  /**
   * Leave the facts of an End trip tap whose distance was judged, or needs no
   * judging. Started here, waited for by captureTrip when the lock is free.
   */
  function noteEnd({ issue, capture, pin, earlierChecks, evidence }, outcome) {
    evidence.isDistanceChecked = pin.trip.destination.state === 'exact';
    evidence.saving.push(deps.noteFacts(issue.id, () => endFacts({ trip: pin.trip, reading: capture, earlier: earlierChecks, ...outcome })));
  }

  async function refuse(context, failures) {
    const { issueKey, action, accountId, capture, site, pin } = context;
    const entry = refusalEntry({ action, accountId, now: capture.capturedAt, failures, capture, site });
    log.warn('Trip refused', { issueKey, action, checks: entry.checks });
    // Or the next tap is told the same. Waited for when the lock is free, like the facts.
    if (failures.some(({ check }) => check === PIN_CHANGED.check)) {
      context.evidence.saving.push(deps.refreshPin(issueKey, context.spaces).catch((error) => log.error('Refreshing the pin after a refused Start trip failed', { issueKey, error: failureLabel(error) })));
    }
    // With any other reason beside it, the tap was refused before its distance mattered.
    if (pin && action === 'end' && failures.every(({ check }) => check === 'too-far')) noteEnd(context, { isRefused: true });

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

  /** The fields this trip writes, measured to where it goes. */
  const writesOf = ({ space, settings, issue, site }, capture) => tripFields(space, capture, issue.fields, settings, site);

  /** The rules as the validator will run them: by the app, fields written. */
  function check({ space, settings, issue, pin }, capture, writes) {
    return STAGE_RULES[capture.action]({
      issueId: issue.id,
      issueKey: capture.issueKey,
      executorId: 'app',
      appAccountId: 'app',
      now: capture.capturedAt,
      fields: { ...issue.fields, ...writes },
      capture,
      settings,
      space,
      pin
    });
  }

  /** Whether the visit is at the trip's target status now: 'moved', 'not-moved', or 'unknown' when Jira does not say. */
  async function whereIs(issueKey, trip) {
    try {
      const again = await deps.getIssue(issueKey);
      return String(again?.fields?.status?.id) === trip.toStatus ? 'moved' : 'not-moved';
    } catch {
      return 'unknown';
    }
  }

  /**
   * Write the trip and move the visit. The validator reads the capture
   * record, and the frozen trip, during the transition. Returns null when
   * the trip is recorded, otherwise the answer for the phone.
   */
  async function commit(context, writes) {
    const { issueKey, action, trip, issue, capture, pin, frozen } = context;
    const previous = previousValues(writes, issue.fields);
    let written = false;

    try {
      if (frozen) await deps.saveTrip(frozen);
      await deps.saveCapture(issueKey, action, capture);
      await deps.updateFields(issueKey, writes);
      written = true;
      await deps.transition(issueKey, trip.transitionId);
    } catch (error) {
      const where = await whereIs(issueKey, trip);
      // The transition went through; only its reply was lost.
      if (where === 'moved') return null;
      log.error('Recording the trip failed', { issueKey, action, status: error?.status, error: error?.message });

      // It may still go through. Fields, reading and frozen trip agree with
      // each other, so they are right if it does; the next tap replaces them
      // if it does not.
      if (pin && written && (where === 'unknown' || error?.uncertain)) {
        return reply(503, { error: `Jira did not say whether ${TRIP_LABELS[action]} was recorded. Try again in a moment.` });
      }

      if (written || (pin && error?.uncertain)) {
        try {
          await deps.updateFields(issueKey, previous);
        } catch (rollbackError) {
          // Module 4 flags "Trip data edited outside app" on such a visit.
          log.error('Rolling back trip fields failed', { issueKey, action, error: rollbackError?.message });
        }
      }
      await deps.deleteCapture(issueKey, action).catch(() => {});
      if (frozen && action === 'start') await deps.dropTrip(issue.id).catch(() => {});

      return error?.userMessage
        ? reply(409, { error: error.userMessage, refused: true })
        : reply(502, { error: `Jira could not record ${TRIP_LABELS[action]}; nothing was saved. Try again.` });
    }
    return null;
  }

  /**
   * Start trip under the two-map check: commit while nobody can change the
   * pin, and only if pin and visit still are what the rules and the route
   * were asked about.
   */
  async function commitUnderPin(context, writes) {
    const { issueKey, accountId, trip, issue, spaces, pin } = context;
    let changed;
    let answer;
    try {
      await deps.withCurrentPin({ issueId: issue.id, spaces }, async (now) => {
        changed = changedSince(pin.destination, now, { accountId, fromStatus: trip.fromStatus });
        if (!changed) answer = await commit(context, writes);
      });
    } catch (error) {
      log.error('Checking the pin at Start trip failed', { issueKey, error: failureLabel(error) });
      return reply(503, { error: 'The customer location could not be checked just now; try Start trip again in a moment.' });
    }
    if (!changed) return answer;
    return refuse(context, [changed === 'pin-changed' ? PIN_CHANGED : { check: 'visit-changed', message: 'This visit has just changed. Refresh your jobs and try again.' }]);
  }

  async function record(context) {
    const { issueKey, action, accountId, space, pin } = context;
    let capture = context.capture;

    // Every rule except "a route exists" first, so a refused tap costs no
    // route call.
    const preview = action === 'start' ? { ...capture, route: ANY_ROUTE } : capture;
    const early = check(context, preview, writesOf(context, preview));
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

    const writes = writesOf(context, capture);
    const failures = check(context, capture, writes);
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

    const reading = forensicRecord(capture, context.device);
    context.frozen = pin ? withReading(pin.trip, action, reading) : null;
    const failed = pin && action === 'start' ? await commitUnderPin(context, writes) : await commit(context, writes);
    if (pin && action === 'end') noteEnd(context, { isRecorded: !failed });
    if (failed) return failed;

    const { frozen } = context;
    await tidyUp(deps, { ...context, reading, mark: frozen && (() => deps.saveTrip(markDone(frozen, action))) });

    const f = space.fields;
    return reply(200, {
      recorded: true,
      action,
      issueKey,
      recordedAt: new Date(capture.capturedAt).toISOString(),
      route: capture.route,
      arrivalDistanceM: action === 'end' ? writes[f.arrivalDistance] : null,
      ...(action === 'end' ? { siteExact: capture.siteExact } : {}),
      ...(pin && action === 'end' ? { pinState: pin.trip.destination.state, point: readingPoint(reading) } : {}),
      site: context.site
    });
  }

  async function attempt({ accountId, issueKey, action, reading, device = {}, spaces, operationId = null, tripStartedAt = null, earlierChecks = 0 }, evidence) {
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
      let capture = buildCapture({ action, issueKey, accountId, now: deps.now(), reading, operationId });
      let site = parseCoordinates(issue.fields[space.fields.siteCoordinates]);

      let pin = null;
      let marker;
      try {
        pin = deps.getPin ? await deps.getPin({ issueId: issue.id, created: issue.fields.created, action }) : null;
        if (!pin && action === 'end') marker = await deps.getSitePin(issueKey);
      } catch (error) {
        log.error('Reading the site pin failed', { issueKey, error: error?.message });
        return reply(503, { error: `Could not read the customer location; try ${label} again in a moment.` });
      }

      if (pin && action === 'start') {
        const tripId = device.trackingTripId ?? deps.newId();
        pin = { ...pin, trip: stagedTrip({ issueKey, tripId, accountId, startedAt: capture.capturedAt, destination: { ...pin.destination, issueId: issue.id } }) };
        site = pin.destination.point;
      } else if (pin) {
        if (tripStartedAt && pin.trip && Date.parse(tripStartedAt) !== pin.trip.startedAt) {
          return reply(409, { error: 'That trip is over: this visit has a newer one. Refresh your jobs.' });
        }
        site = pin.trip?.destination.point ?? null;
        capture = { ...capture, siteExact: pin.trip?.destination.state === 'exact' };
      } else if (action === 'end') {
        // End trip measures 50 m only to an exact pin (Harsha, 21 Dec). The
        // pin cannot change from Start trip on, so it is read now and kept in
        // the trip record the validator reads.
        const precision = sitePrecision({ current: issue.fields[space.fields.siteCoordinates] || null, marker: marker ?? null });
        capture = { ...capture, siteExact: precisionAtLeast(precision, space.minSitePrecision) };
      }

      return await record({ issueKey, action, accountId, space, trip, settings, issue, capture, site, device, spaces, pin, earlierChecks, evidence });
    } finally {
      await Promise.resolve(deps.unlock(issueKey)).catch((error) =>
        log.error('Releasing the trip lock failed', { issueKey, error: error?.message })
      );
    }
  }

  return async function captureTrip(tap) {
    const evidence = { isDistanceChecked: false, saving: [] };
    try {
      const answer = await attempt(tap, evidence);
      return evidence.isDistanceChecked ? { ...answer, isDistanceChecked: true } : answer;
    } finally {
      await Promise.all(evidence.saving);
    }
  };
}

/**
 * Builds recoverTrip({ accountId, issueKey, action, trackingTripId, spaces,
 * earlierChecks (as captureTrip) }):
 * the answer to a tap whose reply was lost, for a visit under the two-map
 * check that Jira has already moved. Only the frozen trip counts, and only
 * when the visit agrees with it: status, technician, Trip Started At and,
 * for End trip, Trip Ended At. The arrival is the reading saved at End trip,
 * measured to the frozen pin; not the phone's new reading, nor what Site
 * Coordinates says now. Then it does what the lost call had left to do.
 *
 * Returns { status, body } as captureTrip, with `reconciled` and `point`
 * (that reading; captureTrip has it too, for End trip), or with `adopted`
 * for a trip the same technician started without this phone. Null on an older visit: nothing is known here.
 *
 * deps: of createTripCapture, and pinsAreOn() → boolean.
 * Cost: 1 issue read, 2 storage reads; the tidying up when it was not done,
 * with 5 storage calls to mark the trip under the visit's trip lock; for End
 * trip its facts (src/pin-metrics.js), 1 storage read when they are
 * there, up to 2 writes when the lost call could not leave them.
 */
export function createTripRecovery(deps) {
  const log = deps.log ?? console;

  /**
   * Note on the frozen trip that Jira has moved, under the visit's trip lock
   * and on the record as it is by then: an End trip tap may have added its
   * reading since `trip` was read. While a tap has the visit nothing is
   * written; the next recovery notes it.
   */
  async function markTrip({ issue, issueKey, action, trip }) {
    if (!(await deps.lock(issueKey))) return;
    try {
      const latest = (await deps.getPin({ issueId: issue.id, created: issue.fields.created, action: 'end' }))?.trip;
      const isSameTrip = latest?.tripId === trip.tripId && latest.startedAt === trip.startedAt;
      if (isSameTrip && !isMarkedDone(latest, action)) await deps.saveTrip(markDone(latest, action));
    } finally {
      await Promise.resolve(deps.unlock(issueKey)).catch((error) => log.error('Releasing the trip lock failed', { issueKey, error: error?.message }));
    }
  }

  return async function recoverTrip({ accountId, issueKey, action, trackingTripId, spaces, earlierChecks = 0 }) {
    if (!deps.pinsAreOn()) return null;
    const visitSpaces = visitSpacesFrom(spaces);
    let issue, space, pin;
    try {
      issue = await deps.getIssue(issueKey, visitSpaces);
      space = visitSpaceFor(issue?.fields?.project?.id, visitSpaces);
      pin = space?.trips && (await deps.getPin({ issueId: issue.id, created: issue.fields.created, action: 'end' }));
    } catch (error) {
      log.error('Reading a trip to recover it failed', { issueKey, action, error: failureLabel(error) });
      return reply(503, { error: 'Jira has moved the issue, but its capture evidence is temporarily unavailable. Check this trip again.' });
    }
    if (!pin) return null;

    const { fields } = issue;
    const f = space.fields;
    const { trip } = pin;
    const reading = trip?.readings[action];
    const isThisTrip = Boolean(reading) &&
      String(fields.status?.id) === space.trips[action].toStatus && fields.assignee?.accountId === accountId &&
      isTripOf(trip, { issueId: issue.id, accountId, startedAt: timeOf(fields[f.tripStartedAt]) }) &&
      (action === 'start' || isSameMoment(Date.parse(reading.capturedAt), timeOf(fields[f.tripEndedAt])));
    const isThisPhone = isThisTrip && reading.trackingTripId === trackingTripId;
    if (!isThisPhone && !(isThisTrip && action === 'start')) {
      return reply(409, { error: 'The issue changed outside this trip. Refresh and resolve it.' });
    }

    // The tap that was lost, by its own id and reading, not this retry.
    const noted = action === 'end' ? deps.noteFacts(issue.id, () => endFacts({ trip, reading, isRecorded: true, earlier: earlierChecks })) : null;
    if (!isMarkedDone(trip, action)) await tidyUp(deps, { issueKey, action, accountId, space, spaces, reading, mark: () => markTrip({ issue, issueKey, action, trip }) });
    await noted;
    if (!isThisPhone) return reply(200, { adopted: true, recordedAt: reading.capturedAt });

    const { point: site, state } = trip.destination;
    return reply(200, {
      recorded: true,
      reconciled: true,
      action,
      issueKey,
      recordedAt: reading.capturedAt,
      route: reading.route,
      arrivalDistanceM: action === 'end' ? Math.round(metresBetween(reading, site)) : null,
      ...(action === 'end' ? { siteExact: state === 'exact', pinState: state } : {}),
      site,
      point: readingPoint(reading)
    });
  };
}
