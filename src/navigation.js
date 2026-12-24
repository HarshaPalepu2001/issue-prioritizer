// Where Navigate goes on a visit under the two-map check
// (lib/visit-destination.js): asked at every tap, never stored on the phone.
//
//   before Start trip   the visit's published pin, when Jira still says what
//                       it was made from: same address edit, same Site
//                       Coordinates, and no change of them in its history
//                       that nobody has judged
//   from Start trip on  the destination frozen for this trip
//                       (src/trip-destination.js), whatever Jira says now.
//                       It stays the answer after End trip, until the visit
//                       leaves the technician's list
//
// Cost per tap: before Start trip two Jira reads (one as the technician, one
// as the app) and two storage reads (the pin, the card); after it one Jira
// read and three storage reads (the trip too). No map calls. A card that is
// behind is refreshed (jobs.js refreshJob), so the reload that follows shows
// where the next tap will go.

import { visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { readVisitPin } from './jira.js';
import { getCachedJob, refreshJob } from './jobs.js';
import { pinIsOpen } from './lib/address-lock.js';
import { NOT_YOUR_JOB } from './lib/http.js';
import { holdsPoint } from './lib/pin-publish.js';
import { failureLabel } from './lib/safe-error.js';
import { destinationText, navigationTarget } from './lib/visit-destination.js';
import { timeOf } from './lib/visit-rules.js';
import { spaceById } from './spaces.js';
import { readTripDestination } from './trip-destination.js';
import { getIssue } from './user-jira.js';
import { isContested, readPin } from './visit-destination.js';

// One safe sentence and a code that does not change. Never an address, a
// coordinate or what a service said.
const refuse = (status, code, error, extra = {}) => ({ status, body: { error, code, ...extra } });
const notYours = () => refuse(404, 'NOT_YOUR_JOB', NOT_YOUR_JOB);
const notApplicable = () => refuse(409, 'NAVIGATION_NOT_APPLICABLE', 'This job has its own Navigate link. Reload the page.');
const pinChanged = () => refuse(409, 'PIN_CHANGED', 'The customer address or pin has just changed. Check it, then tap Navigate again.');
const pinNotReady = (destination) => refuse(409, 'PIN_NOT_READY', destinationText(destination));
const noTripRecord = () => refuse(409, 'NO_TRIP_RECORD', 'This trip has no saved destination. Ask dispatch where to go.');
const unavailable = () => refuse(503, 'NAVIGATION_UNAVAILABLE', 'We could not check where this visit is. Try again.', { retryable: true });

/** Answers the caller gives itself: sign in again, and Jira's "too many requests". */
const isForCaller = (error) => error.needsSignIn || error.status === 429;

/**
 * The answer to one tap: { status, body }. On 200 the body is exactly
 * { revision, kind, value } (lib/visit-destination.js navigationTarget);
 * otherwise { error, code }.
 */
export async function readNavigation({ session, issueKey, spaces }) {
  try {
    return await answer({ session, issueKey, spaces });
  } catch (error) {
    if (isForCaller(error)) throw error;
    console.error(`Checking where ${issueKey} is failed:`, failureLabel(error));
    return unavailable();
  }
}

async function answer({ session, issueKey, spaces }) {
  const visitSpaces = visitSpacesFrom(spaces);
  const issue = await readAsTechnician(session, issueKey, visitSpaces);
  const fields = issue?.fields ?? {};
  if (!spaceById(fields.project?.id, spaces) || fields.assignee?.accountId !== session.accountId) return notYours();
  const space = visitSpaceFor(fields.project.id, visitSpaces);
  if (!space) return notApplicable();

  const { policy, destination, record } = await readPin({ issueId: issue.id, created: fields.created });
  if (policy === 'legacy') return notApplicable();
  if (policy !== 'v2') throw new Error('Jira did not say when the visit was created, so its rules are not known.');

  const isBeforeTrip = pinIsOpen({ created: fields.created, statusId: fields.status?.id, statusCategory: fields.status?.statusCategory?.key, tripStartedAt: fields[space.fields.tripStartedAt] }, space);
  const result = isBeforeTrip
    ? await beforeTrip({ session, issueId: issue.id, spaces, destination, record })
    : await onTrip({ session, issueId: issue.id, startedAt: timeOf(fields[space.fields.tripStartedAt]) });
  await healCard({ session, issueKey, spaces, result });
  return result;
}

/** Whether the cached card would send the technician into the same refusal, or the same "another address", again. */
async function isCardBehind({ session, issueKey, result: { status, body } }) {
  if (body.code === 'PIN_CHANGED') return true;
  if (status !== 200 && body.code !== 'PIN_NOT_READY') return false;
  const card = await getCachedJob(session.accountId, issueKey);
  if (!card) return false;
  return status === 200 ? card.revision !== body.revision : card.canNavigate === true;
}

/** After an answer: the page reloads its list when card and answer do not go together. */
async function healCard({ session, issueKey, spaces, result }) {
  try {
    if (await isCardBehind({ session, issueKey, result })) await refreshJob(issueKey, spaces, { isAddressEdit: true });
  } catch (error) {
    console.error(`Refreshing the card of ${issueKey} failed:`, failureLabel(error));
  }
}

/** The issue with the technician's own sign-in, or null when Jira does not show it to them. */
async function readAsTechnician(session, issueKey, visitSpaces) {
  const startedAtFields = Object.values(visitSpaces).map((space) => space.fields.tripStartedAt).filter(Boolean);
  try {
    return await getIssue(session, issueKey, ['project', 'assignee', 'status', 'created', ...new Set(startedAtFields)]);
  } catch (error) {
    if (error.status === 403 || error.status === 404) return null;
    throw error;
  }
}

async function beforeTrip({ session, issueId, spaces, destination, record }) {
  const visit = await readVisitPin(issueId, spaces);
  if (visit?.assigneeId !== session.accountId) return notYours();

  // The revision, not the text alone: an address changed and changed back
  // reads the same, and its pin is not checked again yet.
  const isSameAddress = visit.isOpen && visit.revision === destination.revision && visit.address === destination.address;
  const isSamePin = !destination.point || holdsPoint(visit.coordinates, destination.point);
  // A dispatcher's correction someone wrote over with the old value: refreshing the card judges it.
  if (isSameAddress && isSamePin && record?.revision && (await isContested(record, visit))) return pinChanged();
  return isSameAddress && isSamePin ? reply(destination) ?? pinNotReady(destination) : pinChanged();
}

async function onTrip({ session, issueId, startedAt }) {
  return reply(await readTripDestination({ issueId, action: 'end', accountId: session.accountId, startedAt })) ?? noTripRecord();
}

function reply(destination) {
  const target = navigationTarget(destination);
  return target && { status: 200, body: { revision: destination.revision, ...target } };
}
