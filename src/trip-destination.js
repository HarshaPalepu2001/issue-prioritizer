// The frozen destination of each trip (lib/trip-snapshot.js) in Forge
// storage. Only src/visit-jira.js writes it, under the visit's trip lock and
// at Start trip under the pin's lock too. This record is the only authority
// for where a trip under the two-map check goes: issue properties and the
// phone's request are not.
//
// Storage key, no TTL, one per visit, replaced by its next Start trip:
//   pintrip:<issueId>
//
// Cost: one storage call per function, two for readTripPin on a visit under
// the new rules, none while the rollout is off (src/config.js pinRollout).

import { kvs } from '@forge/kvs';
import { readDestination, readPin } from './visit-destination.js';
import { isSameMoment, tripDestination } from './lib/trip-snapshot.js';

const tripKey = (issueId) => `pintrip:${issueId}`;

/** Storage's own words can repeat what was stored, so they go no further. */
async function stored(work) {
  try {
    return await work();
  } catch {
    throw Object.assign(new Error('The saved trip could not be read or written.'), { name: 'TripStorageError', code: 'TRIP_STORAGE' });
  }
}

const readTrip = (issueId) => stored(async () => (await kvs.get(tripKey(issueId))) ?? null);

export async function saveTrip(trip) {
  await stored(() => kvs.set(tripKey(trip.issueId), trip));
}

export async function dropTrip(issueId) {
  await stored(() => kvs.delete(tripKey(issueId)));
}

/**
 * What Start and End trip are checked against: { destination, trip }, the
 * visit's pin now and the frozen trip (null when there is none, or
 * `withTrip` is false). Null for a visit on the older rules. `created` is
 * Jira's creation time. Throws when storage does not answer or nobody can
 * say which rules apply: the caller must then refuse.
 */
export async function readTripPin({ issueId, created, withTrip = true }) {
  const { policy, destination } = await readPin({ issueId, created });
  if (policy === 'legacy') return null;
  if (policy !== 'v2') throw new Error('Jira did not say when the visit was created, so its rules are not known.');
  return { destination, trip: withTrip ? await readTrip(issueId) : null };
}

/**
 * The destination of a visit's trip, or null:
 *   'start'  the published pin of the visit, as src/visit-destination.js
 *            readDestination. Usable only when it is exact or approximate
 *   'end'    the pin frozen at Start trip. Of what the caller knows about
 *            the trip (`tripId`, `accountId`, and `startedAt`, Trip Started
 *            At in Jira as epoch ms), all must match
 * The caller has read the visit from Jira: only its status says that a trip
 * is under way.
 */
export async function readTripDestination({ issueId, action, tripId, accountId, startedAt }) {
  if (action === 'start') return readDestination(issueId);
  const trip = await readTrip(issueId);
  if (!trip || (tripId !== undefined && trip.tripId !== tripId) || (accountId !== undefined && trip.accountId !== accountId)) return null;
  return startedAt === undefined || isSameMoment(trip.startedAt, startedAt) ? tripDestination(trip) : null;
}
