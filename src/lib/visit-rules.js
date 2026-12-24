// The rules of a field visit, one function per stage. Shared by:
//   - the workflow validator, which enforces them on the transition, and
//   - the Start/End trip web trigger, which runs the same checks before it
//     writes anything, so it can refuse early and record the refusal.
// One set of rules, so the two can never disagree.
//
// Each stage function takes a "visit" snapshot and returns a list of
// failures; an empty list means the transition may go ahead.
//   visit    { issueId, issueKey, executorId, appAccountId, now, fields,
//              capture, forms, settings, space, pin }
//              (built by lib/workflow-validator.js). `pin`, only for a visit
//              under the two-map check: { destination, trip }, its pin now
//              and the trip as frozen at Start trip (src/trip-destination.js
//              readTripPin). Without it the older rules apply
//   failure  { check, message }
//            check    short code for logs, the Visit panel and audit flags
//            message  one sentence for the technician's phone
// The first failure's message is shown; every check code is logged.
//
// Cost: O(1) per stage, except Complete visit, which is O(attachments).
// No Forge imports, so every rule is unit tested with plain Node.

import { PIN_ARRIVAL_RADIUS_M } from '../field-visit-config.js';
import { extractAddressText } from './address.js';
import { haversineKm, isValidCoordinate } from './distance.js';
import { formatCoordinates, parseCoordinates } from './coordinates.js';
import { holdsPoint } from './pin-publish.js';
import { isSameDestination, isTripOf, tripDestination } from './trip-snapshot.js';
import { destinationText, navigationTarget } from './visit-destination.js';

// A capture time this far in the future is still accepted (clock skew
// between Forge instances); anything later is not trusted.
const CLOCK_SKEW_SECONDS = 5;

// The web trigger writes Arrival Distance rounded to whole metres.
const ARRIVAL_FIELD_TOLERANCE_M = 1;

// ---------------------------------------------------------------------------
// Readers for Jira field values
// ---------------------------------------------------------------------------

/** accountId of a user field value ({ accountId }), or null. */
export function accountIdOf(user) {
  return user && typeof user.accountId === 'string' ? user.accountId : null;
}

/** A Jira date-time ("2026-12-03T23:55:00.000+0530") as epoch ms, or null. */
export function timeOf(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Straight-line metres between two { latitude, longitude } points. */
export function metresBetween(from, to) {
  return haversineKm(from, to) * 1000;
}

/** Form names compared without case or extra spaces. */
function sameName(a, b) {
  const tidy = (text) => String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return tidy(a) === tidy(b);
}

function isOption(value, option) {
  return Boolean(value) && (value.id === option.id || value.value === option.value);
}

// ---------------------------------------------------------------------------
// Shared: the capture record behind Start trip and End trip
// ---------------------------------------------------------------------------

/**
 * Proves a Start/End trip transition came from the capture page: run by
 * this app, backed by a fresh, unused capture record for this issue, this
 * action and the current assignee.
 *
 * This is the tamper guard. Writing the trip fields through the REST API
 * (as happened on FV-1) is no longer enough, because only the web trigger
 * writes capture records and only the app account may run these
 * transitions; the 82 apps in the add-ons role can't either.
 */
export function checkCapture(visit, action) {
  const label = action === 'start' ? 'Start trip' : 'End trip';
  const { capture, settings } = visit;
  const assigneeId = accountIdOf(visit.fields.assignee);

  if (settings.requireAppExecutor && visit.executorId !== visit.appAccountId) {
    return [{ check: 'not-from-page', message: `${label} must be done from the ${label} page, not from the ticket.` }];
  }
  if (!capture) {
    return [{ check: 'no-capture', message: `${label} must be done from the ${label} page so your location is recorded.` }];
  }
  if (capture.issueKey !== visit.issueKey || capture.action !== action) {
    return [{ check: 'capture-mismatch', message: `${label} must be done from the ${label} page for this ticket.` }];
  }
  if (capture.consumedAt) {
    return [{ check: 'capture-used', message: `That ${label} link was already used; tap ${label} again.` }];
  }
  const ageSeconds = (visit.now - capture.capturedAt) / 1000;
  if (!Number.isFinite(ageSeconds) || ageSeconds < -CLOCK_SKEW_SECONDS || ageSeconds > settings.captureMaxAgeSeconds) {
    return [{ check: 'capture-stale', message: `Your location reading is too old; tap ${label} again.` }];
  }
  // Also catches "Technician changed mid-visit": the reading belongs to
  // whoever tapped, and the ticket now belongs to someone else.
  if (!assigneeId || capture.accountId !== assigneeId) {
    return [{ check: 'not-assignee', message: `Only the assigned technician can do ${label}.` }];
  }
  if (!isValidCoordinate(capture.latitude, capture.longitude) || !Number.isFinite(capture.accuracy) || capture.accuracy < 0) {
    return [{ check: 'capture-invalid', message: `${label} could not read your location; turn location on and try again.` }];
  }
  return [];
}

/**
 * The Audit Flags option an End trip reading must carry, or null: set only
 * when the reading is worse than endMaxAccuracyM and the space names the
 * option and the field.
 */
export function weakEndFlag(space, capture, settings) {
  const option = space?.auditFlagOptions?.lowEndAccuracy;
  if (!option || !space.fields?.auditFlags) return null;
  return capture?.action === 'end' && capture.accuracy > settings.endMaxAccuracyM ? option : null;
}

/** True when a multi-select value (Jira options or { value }) holds `option`. */
export function hasAuditFlag(value, option) {
  return Array.isArray(value) && value.some((item) => item?.value === option);
}

// ---------------------------------------------------------------------------
// Shared: where the trip goes, on a visit under the two-map check
// ---------------------------------------------------------------------------

const NO_SITE = 'Customer location is not set; ask the dispatcher.';
export const PIN_CHANGED = { check: 'pin-changed', message: 'The customer address or pin has just changed. Refresh your jobs, then tap Start trip again.' };

/** Start trip: the pin is published, Jira still holds it, and this very tap froze it. */
function checkPinAtStart({ issueId, fields, capture, space, pin: { destination, trip } }) {
  if (!navigationTarget(destination)) {
    const isExplained = destination && !destination.point;
    return [{ check: 'pin-not-ready', message: isExplained ? destinationText(destination) : NO_SITE }];
  }
  if (extractAddressText(fields[space.addressField]) !== destination.address || !holdsPoint(fields[space.fields.siteCoordinates], destination.point)) {
    return [PIN_CHANGED];
  }
  const startedAt = timeOf(fields[space.fields.tripStartedAt]);
  const isThisTap = isTripOf(trip, { issueId, accountId: capture.accountId, startedAt }) && trip.startedAt === capture.capturedAt;
  if (!isThisTap || !isSameDestination(trip.destination, destination)) {
    return [{ check: 'no-trip-record', message: 'Field Trip has no record of this Start trip; tap Start trip again.' }];
  }
  return [];
}

/** End trip: this trip's frozen record is there and says what the capture says. Nothing is guessed without it. */
function checkPinAtEnd({ issueId, fields, capture, space, pin: { trip } }) {
  const startedAt = timeOf(fields[space.fields.tripStartedAt]);
  if (!isTripOf(trip, { issueId, startedAt }) || !navigationTarget(tripDestination(trip))) {
    return [{ check: 'no-trip-record', message: 'Field Trip has no record of where this trip was going, so it cannot end it. Ask dispatch to cancel this visit and book it again.' }];
  }
  if (trip.accountId !== capture.accountId) {
    return [{ check: 'other-technician', message: 'Another technician started this trip, so only they can end it. Ask dispatch.' }];
  }
  if (capture.siteExact !== (trip.destination.state === 'exact')) {
    return [{ check: 'pin-mismatch', message: 'This End trip does not match the pin the trip started with; tap End trip again.' }];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Stage rules
// ---------------------------------------------------------------------------

/** Start trip: genuinely on route. */
export function checkStartTrip(visit) {
  const captureFailures = checkCapture(visit, 'start');
  if (captureFailures.length) return captureFailures;

  const { capture, fields, settings, space, pin } = visit;
  const pinFailures = pin ? checkPinAtStart(visit) : [];
  if (pinFailures.length) return pinFailures;

  const site = pin ? pin.destination.point : parseCoordinates(fields[space.fields.siteCoordinates]);
  if (!site) {
    return [{ check: 'no-site', message: NO_SITE }];
  }

  const failures = [];

  if (capture.accuracy > settings.startMaxAccuracyM) {
    failures.push({
      check: 'weak-gps',
      message: `Start trip needs your location to within ±${settings.startMaxAccuracyM} m (yours was ±${Math.round(capture.accuracy)} m); wait a few seconds and try again.`,
    });
  }

  // Off by default (0): only a space that sets a minimum refuses a start
  // near the site.
  const fromSite = metresBetween(capture, site);
  if (settings.startMinDistanceFromSiteM > 0 && fromSite <= settings.startMinDistanceFromSiteM) {
    failures.push({
      check: 'at-site',
      message: `Start trip must be done away from the customer site; you are already ${Math.round(fromSite)} m from it.`,
    });
  }

  // A route of 0 km is a real answer: the trip started at the customer.
  const route = capture.route;
  if (!route || !(route.distanceKm >= 0)) {
    failures.push({
      check: 'no-route',
      message: 'Start trip needs a driving route to the customer, and none was found from where you are.',
    });
  }

  // The ticket must hold exactly what the page captured.
  if (
    fields[space.fields.tripStartCoordinates] !== formatCoordinates(capture) ||
    accountIdOf(fields[space.fields.fieldTechnician]) !== capture.accountId ||
    timeOf(fields[space.fields.tripStartedAt]) === null
  ) {
    failures.push({
      check: 'fields-mismatch',
      message: 'Trip data on the ticket does not match the Start trip page reading, so Start trip was refused.',
    });
  }

  return failures;
}

/**
 * End trip: within the arrival radius of the customer. On a visit under the
 * two-map check that is 50 m from the frozen pin, and only when it is exact.
 */
export function checkEndTrip(visit) {
  const captureFailures = checkCapture(visit, 'end');
  if (captureFailures.length) return captureFailures;

  const { capture, fields, settings, space, pin } = visit;
  const pinFailures = pin ? checkPinAtEnd(visit) : [];
  if (pinFailures.length) return pinFailures;

  const site = pin ? pin.trip.destination.point : parseCoordinates(fields[space.fields.siteCoordinates]);
  if (!site) {
    return [{ check: 'no-site', message: NO_SITE }];
  }

  const failures = [];

  // A fuzzy reading never blocks the technician (Harsha, 2026-12-11): it is
  // recorded with an audit flag, which must be on the visit. A space with no
  // flag option configured still refuses it.
  if (capture.accuracy > settings.endMaxAccuracyM) {
    const flag = weakEndFlag(space, capture, settings);
    if (!flag) {
      failures.push({
        check: 'weak-gps',
        message: `Your location is only accurate to ±${Math.round(capture.accuracy)} m; it must be ±${settings.endMaxAccuracyM} m or better to end the trip.`,
      });
    } else if (!hasAuditFlag(fields[space.fields.auditFlags], flag)) {
      failures.push({
        check: 'flag-missing',
        message: `The "${flag}" audit flag is missing from the visit, so End trip was refused.`,
      });
    }
  }

  // Recomputed from the capture, never taken from the field. Checked only
  // when the pin was exact at End trip (capture.siteExact, set by the app;
  // a capture without it is checked): a technician must be able to end the
  // trip at the real door when the pin is only approximate (Harsha, 21 Dec).
  // Arrival Distance still records how far apart they were. Unrounded.
  const away = metresBetween(capture, site);
  if (pin && pin.trip.destination.state === 'exact' && away > PIN_ARRIVAL_RADIUS_M) {
    failures.push({
      check: 'too-far',
      message: `You are ${Math.ceil(away)} m from the customer pin and must be within ${PIN_ARRIVAL_RADIUS_M} m to end the trip; Google Maps may lead to a different point than the pin.`,
    });
  }
  if (!pin && capture.siteExact !== false && away > settings.arrivalRadiusM) {
    failures.push({
      check: 'too-far',
      message: `You must be within ${settings.arrivalRadiusM} m of the customer address to end the trip. You are ${Math.ceil(away)} m away.`,
    });
  }

  const arrivalField = Number(fields[space.fields.arrivalDistance]);
  if (
    fields[space.fields.tripEndCoordinates] !== formatCoordinates(capture) ||
    fields[space.fields.arrivalDistance] == null ||
    !Number.isFinite(arrivalField) ||
    Math.abs(arrivalField - away) > ARRIVAL_FIELD_TOLERANCE_M ||
    timeOf(fields[space.fields.tripEndedAt]) === null
  ) {
    failures.push({
      check: 'fields-mismatch',
      message: 'Trip data on the ticket does not match the End trip page reading, so End trip was refused.',
    });
  }

  return failures;
}

/**
 * Where a visit's proof stands, for Complete visit. Shared by the rule
 * below and the technician web app (which shows it before the technician
 * taps Complete), so both count the same way.
 *   { arrivedAt, photoCount, photosNeeded, checklistName, checklist }
 *   checklist  the checklist form on the issue ({ id, name, submitted }),
 *              or null when it is not attached
 * O(attachments + forms).
 */
export function proofStatus(visit) {
  const { forms, settings, space } = visit;
  const { arrivedAt, times } = onSitePhotoTimes(visit);
  const checklist = (forms || []).find((form) => sameName(form?.name, space.checklistForm)) ?? null;
  return { arrivedAt, photoCount: times.length, photosNeeded: settings.minOnSitePhotos, checklistName: space.checklistForm, checklist };
}

/**
 * The photos that count as on-site proof: images the assignee uploaded
 * after arriving (End trip). { arrivedAt, times }: upload times in ms, in
 * attachment order (not sorted). O(attachments).
 */
export function onSitePhotoTimes(visit) {
  const { fields, space } = visit;
  const assigneeId = accountIdOf(fields.assignee);
  const arrivedAt = timeOf(fields[space.fields.tripEndedAt]);
  const times = [];
  if (arrivedAt !== null) {
    for (const file of fields.attachment || []) {
      const created = timeOf(file?.created);
      if (
        typeof file?.mimeType === 'string' &&
        file.mimeType.toLowerCase().startsWith('image/') &&
        accountIdOf(file.author) === assigneeId &&
        created > arrivedAt
      ) {
        times.push(created);
      }
    }
  }
  return { arrivedAt, times };
}

/** Complete visit: proof complete (on-site photos + submitted checklist). */
export function checkCompleteVisit(visit) {
  const { space } = visit;
  const { arrivedAt, photoCount, photosNeeded, checklist } = proofStatus(visit);

  if (arrivedAt === null) {
    return [{ check: 'no-arrival', message: 'End trip was never recorded for this visit, so it cannot be completed yet.' }];
  }

  const photosMissing = photoCount < photosNeeded;
  const checklistMissing = !checklist;
  const checklistOpen = Boolean(checklist) && checklist.submitted !== true;

  if (!photosMissing && !checklistMissing && !checklistOpen) return [];

  // One sentence that names exactly what is missing.
  const parts = [];
  if (photosMissing) parts.push(`upload at least ${photosNeeded} photos taken on site (${photoCount} so far)`);
  if (checklistMissing) parts.push(`attach and submit the ${space.checklistForm}`);
  if (checklistOpen) parts.push(`submit the ${space.checklistForm}`);
  const sentence = `${parts.join(' and ')} before completing the visit.`;

  const checks = [];
  if (photosMissing) checks.push('photos');
  if (checklistMissing) checks.push('checklist-missing');
  if (checklistOpen) checks.push('checklist-not-submitted');

  return [{ check: checks.join(','), message: sentence.charAt(0).toUpperCase() + sentence.slice(1) }];
}

/** Log feedback and close: rating when reached, optional independence. */
export function checkClose(visit) {
  const { fields, settings, space } = visit;
  const failures = [];

  if (isOption(fields[space.fields.feedbackCallOutcome], space.reachedOption) && !fields[space.fields.customerRating]) {
    failures.push({ check: 'rating-missing', message: 'Record the customer rating when the customer was reached.' });
  }

  if (settings.requireIndependentFeedback) {
    const technicians = [
      accountIdOf(fields.assignee),
      accountIdOf(fields[space.fields.fieldTechnician]),
      accountIdOf(fields[space.fields.completedBy]),
    ];
    if (visit.executorId && technicians.includes(visit.executorId)) {
      failures.push({
        check: 'not-independent',
        message: 'Customer feedback must be logged by someone other than the technician who did the visit.',
      });
    }
  }

  return failures;
}

/** Stage name → its rules. */
export const STAGE_RULES = {
  start: checkStartTrip,
  end: checkEndTrip,
  complete: checkCompleteVisit,
  close: checkClose,
};
