// The exceptions of one visit, as finished sentences for the Auditor to
// repeat (src/lib/rovo-answers.js trailAnswer). Worked out here, not by
// Rovo: told the rules in words, it still called the distance from an
// approximate pin and proof submitted before completion exceptions (CC-1,
// RST-2, BV-1, 24 Dec 2026). Facts only, never a place or an account id.
// Pure, no Forge imports.

import { clockTime } from './clock-time.js';
import { TEMPLATE_FIELDS } from './fv-template.js';
import { timeOf } from './visit-rules.js';
import { isTime, reachedFields } from './visit-stages.js';
import { PIN_ARRIVAL_RADIUS_M } from '../field-visit-config.js';

const MINUTE_MS = 60_000;
/** The customer was reached and chose not to answer (fv-template.js). */
const DECLINED = 'Declined to give feedback';
/** Why a trip tap was refused (visit-rules.js); any other check by its own name. */
const REFUSED = {
  'too-far': "too far from the customer's pin",
  'weak-gps': "the phone's GPS was not accurate enough",
  'at-site': 'already at the site',
  'no-site': 'the customer location was not set',
  'pin-not-ready': 'the customer location was not ready',
  'pin-changed': 'the customer address or pin had just changed',
  'not-assignee': 'not the assigned technician',
  'other-technician': 'another technician started the trip',
  'capture-stale': 'the location reading was too old',
  'capture-invalid': 'the location could not be read',
  'no-route': 'no driving route was found'
};
const NAMES = { ...Object.fromEntries(TEMPLATE_FIELDS.map(({ key, name }) => [key, name])), closedAt: 'The closed time (Resolved)' };
const nameOf = (field) => NAMES[field] || field;
const says = (value, word) => String(value ?? '').trim().toLowerCase() === word;

function flagLines({ audit }) {
  const flags = [audit.flags].flat().filter(Boolean);
  if (!flags.length) return [];
  const note = audit.notes ? ` Audit note: "${audit.notes}"` : '';
  return [`Audit flag${flags.length > 1 ? 's' : ''}: ${flags.map((flag) => `"${flag}"`).join(', ')}.${note}`];
}

/** An approximate pin's distance is never one: the 50 m rule did not apply (Harsha, 21 and 24 Dec). */
function arrivalLines({ arrivalCheck, trip }) {
  const pin = arrivalCheck ? arrivalCheck.precision : trip.arrivalPin;
  const metres = Number(arrivalCheck?.distanceM ?? trip.arrivalDistanceFromCustomerM ?? NaN);
  if (!(metres > PIN_ARRIVAL_RADIUS_M) || pin === 'approximate') return [];
  const about = pin === 'exact' ? 'The pin was exact.' : "It is not known whether the pin was exact, so Field Trip can't say if the 50 m rule applied.";
  return [`Arrived ${metres} m from the customer's pin, more than ${PIN_ARRIVAL_RADIUS_M} m. ${about}`];
}

/** Compared by the minute: Jira may keep either time only to that. */
function lateProofLines({ timeline }, timeZone) {
  const [proof, completed] = [timeline.proofSubmittedAt, timeline.visitCompletedAt].map(timeOf);
  if (proof === null || completed === null || Math.floor(proof / MINUTE_MS) <= Math.floor(completed / MINUTE_MS)) return [];
  return [`Proof was submitted after the visit was completed: ${clockTime(proof, timeZone)}, against ${clockTime(completed, timeZone)}.`];
}

function refusedLines({ refusedTripTaps: { count, latest } }, timeZone) {
  const lines = latest.map(({ at, trip, failedChecks, distanceFromSiteM }) => {
    const tap = trip === 'start' ? 'Start trip tap' : trip === 'end' ? 'End trip tap' : 'Trip tap';
    const why = failedChecks.map((check) => REFUSED[check] || check).join(', ') || 'the reason was not recorded';
    const away = failedChecks.includes('too-far') && distanceFromSiteM !== null ? ` (${distanceFromSiteM} m away)` : '';
    return `${tap} refused${timeOf(at) === null ? '' : ` on ${clockTime(at, timeZone)}`}: ${why}${away}.`;
  });
  const older = count - latest.length;
  if (older > 0) lines.push(`${older} earlier trip tap${older > 1 ? 's were' : ' was'} also refused; ${older > 1 ? 'their' : 'its'} details are no longer kept.`);
  return lines;
}

function customerLines({ completion, timeline }, customerReached) {
  const lines = [];
  const quote = (field, value) => lines.push(`${nameOf(field)} is "${value}".`);
  if (says(completion.customerSignedOff, 'no')) quote('customerSignedOff', completion.customerSignedOff);
  if (says(completion.revisitRequired, 'yes')) quote('revisitRequired', completion.revisitRequired);
  if (/^\s*[12]\b/.test(String(timeline.customerRating ?? ''))) quote('customerRating', timeline.customerRating);
  const outcome = timeline.feedbackCallOutcome;
  if (outcome && !customerReached && outcome !== DECLINED) quote('feedbackCallOutcome', outcome);
  return lines;
}

function slaLines({ evidence }, timeZone, slaError) {
  const lines = evidence.slaClocks.flatMap(({ name, state, dueAt, ranOut }) => {
    if (state === 'missed') return [`SLA "${name}" was missed.`];
    if (state === 'breached') return [`SLA "${name}" ${dueAt ? `ran out on ${clockTime(dueAt, timeZone)}` : 'has run out'}.`];
    return ranOut ? [`SLA "${name}" has run out; its clock is paused.`] : [];
  });
  // Never "nothing ran out" when they could not all be read.
  if (slaError) lines.push(`Not every SLA clock could be read (${slaError}), so one that ran out may be missing here.`);
  return lines;
}

/** Times missing from the stages the visit has reached. */
function missingLines({ timeline }, stage, isSetUp) {
  return reachedFields(timeline, stage)
    .filter((field) => isTime(field) && !timeline[field] && isSetUp(field))
    .map((field) => (field === 'proofSubmittedAt'
      ? `${nameOf(field)} is empty on a completed visit: the proof is incomplete or was not recorded.`
      : `${nameOf(field)} is empty, though the visit has passed that stage.`));
}

const historyLines = ({ fromTicketHistory: names }) =>
  (names.length ? [`Taken from the ticket's change history, because the field${names.length > 1 ? 's are' : ' is'} empty: ${names.map(nameOf).join(', ')}.`] : []);

/**
 * What to call out on a visit, one sentence each; empty when there is nothing.
 *   trail            the trail as built so far (trailAnswer)
 *   stage            the stage its status stands for: 'assigned', or a value
 *                    of the space's `stages`; null for any other status
 *   isSetUp          (field) => whether the space has it: one it has not is
 *                    unread, not empty
 *   customerReached  whether the feedback call reached the customer
 *   timeZone         the site's, for the times in the sentences
 *   slaError         why Jira's SLA list could not be read, if it could not
 * O(refused taps + SLA clocks), no reads.
 */
export function visitExceptions(trail, { stage = null, isSetUp, customerReached, timeZone, slaError }) {
  return [
    ...flagLines(trail),
    ...arrivalLines(trail),
    ...lateProofLines(trail, timeZone),
    ...refusedLines(trail, timeZone),
    ...customerLines(trail, customerReached),
    ...slaLines(trail, timeZone, slaError),
    ...missingLines(trail, stage, isSetUp),
    ...historyLines(trail)
  ];
}
