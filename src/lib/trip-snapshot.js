// Where a trip goes: the pin of a visit under the two-map check as Start
// trip found it, frozen so that End trip, the workflow validator and the
// recovery of a lost reply all measure to the same point, whatever happens
// to the address or the pin afterwards. Pure functions, no Forge imports;
// src/trip-destination.js stores the record.
//
//   { schema, issueId, issueKey, tripId, accountId, startedAt, status,
//     destination, readings }
//   tripId       the phone's own trip, or one made for a tap in a browser
//   startedAt    epoch ms, the moment in Trip Started At on the visit
//   status       'staged' (stored before Jira moved), 'started' or 'ended'
//   destination  { revision, address, state, source, point, reason, apartM }
//                as published at Start trip (lib/visit-destination.js)
//   readings     { start, end }: the raw readings (trip-capture.js
//                forensicRecord), stored before Jira moves
//
// `status` is a note, not proof: a crash can leave 'staged' on a trip that
// did start. A record counts when Jira agrees with it: the visit's status,
// its technician and its Trip Started At (isTripOf).

import { holdsPoint } from './pin-publish.js';

const SCHEMA = 1;
const MINUTE_MS = 60_000;

/** Whether Jira's date-time is this moment. Jira may keep it to the minute only. */
export function isSameMoment(ms, jiraMs) {
  if (!Number.isFinite(ms) || !Number.isFinite(jiraMs)) return false;
  return ms >= jiraMs && ms - jiraMs < MINUTE_MS;
}

/** The record of a Start trip that is about to be made. */
export function stagedTrip({ issueKey, tripId, accountId, startedAt, destination: { issueId, ...destination } }) {
  return { schema: SCHEMA, issueId, issueKey, tripId, accountId, startedAt, status: 'staged', destination, readings: {} };
}

export const withReading = (trip, action, reading) => ({ ...trip, readings: { ...trip.readings, [action]: reading } });

const DONE = { start: 'started', end: 'ended' };
/** The record once Jira has moved for `action`, and whether it says so already. */
export const markDone = (trip, action) => ({ ...trip, status: DONE[action] });
export const isMarkedDone = (trip, action) => trip.status === DONE[action] || trip.status === DONE.end;

/**
 * Whether a record is of this visit's trip under way. `startedAt` is Trip
 * Started At in Jira, as epoch ms. `accountId` is left out to ask about the
 * trip whoever makes it.
 */
export function isTripOf(trip, { issueId, startedAt, accountId = trip?.accountId }) {
  return Boolean(trip) && trip.issueId === issueId && trip.accountId === accountId && isSameMoment(trip.startedAt, startedAt);
}

/** The frozen pin as a destination, like the visit's own (lib/visit-destination.js). */
export const tripDestination = (trip) => ({ issueId: trip.issueId, ...trip.destination });

/** The same decision about the same address: text, edit, point, who found it and how exact it is. */
export function isSameDestination(a, b) {
  return ['revision', 'address', 'state', 'source'].every((key) => a?.[key] === b?.[key]) &&
    a?.point?.latitude === b?.point?.latitude && a?.point?.longitude === b?.point?.longitude;
}

/**
 * What changed between the first look at a visit and the moment Start trip
 * is recorded: null for nothing, 'visit-changed' (another technician or
 * status) or 'pin-changed'. `now` is the pin record's destination and the
 * visit as Jira has it (jira.js readVisitPin), both read under the pin's
 * lock, and `isContested`: someone's change of the pin that nobody has judged
 * is in its history. That and another edit of the address count even when the
 * text is the same.
 */
export function changedSince(destination, now, { accountId, fromStatus }) {
  const { visit } = now;
  if (!visit || visit.statusId !== fromStatus || visit.assigneeId !== accountId) return 'visit-changed';
  const isCurrent = !now.isContested && isSameDestination(now.destination, destination) && visit.revision === destination.revision &&
    visit.address === destination.address && holdsPoint(visit.coordinates, destination.point);
  return isCurrent ? null : 'pin-changed';
}
