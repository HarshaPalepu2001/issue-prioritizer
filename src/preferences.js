// Each technician's own settings for the web app, stored in Forge KVS so
// they follow the technician to any phone or browser they sign in on.
//
// Storage key:
//   pref:<accountId>  → { jobOrder, tripMode, roundTrip, updatedAt }
//
//   jobOrder   how the technician wants their job list ordered: best trip,
//              round trip, SLA time left, priority, urgency or due date (see
//              lib/job-order.js). The same order decides which job the
//              dispatcher sees as their "next job".
//   tripMode   the Distance toggle as they last left it ('best' or 'round'),
//              so choosing Distance again brings it back
//   roundTrip  { base: <saved location id> | 'here', point? }: where a round
//              trip starts and comes back to, until they change it; for
//              'here', `point` is where they started today (renewed each
//              day from their first position)
//
// The saved locations themselves are on the technician's Jira profile
// (src/saved-locations.js).

import { kvs } from '@forge/kvs';
import { DEFAULT_JOB_ORDER, isDistanceOrder, isJobOrder, jobOrderFor } from './lib/job-order.js';
import { SET_OFF_BASE } from './lib/places.js';

const prefKey = (accountId) => `pref:${accountId}`;

async function readSaved(accountId) {
  return (await kvs.get(prefKey(accountId))) || {};
}

async function writeSaved(accountId, saved) {
  const updated = { ...saved, updatedAt: new Date().toISOString() };
  await kvs.set(prefKey(accountId), updated);
  return updated;
}

/** The technician's saved settings, with defaults filled in. */
export async function getPreferences(accountId) {
  const saved = await readSaved(accountId);
  const jobOrder = jobOrderFor(saved.jobOrder) || DEFAULT_JOB_ORDER;

  return {
    jobOrder,
    tripMode: isDistanceOrder(saved.tripMode) ? saved.tripMode : isDistanceOrder(jobOrder) ? jobOrder : DEFAULT_JOB_ORDER,
    roundTrip: saved.roundTrip && typeof saved.roundTrip === 'object' ? saved.roundTrip : null
  };
}

/** Save how the technician wants their jobs ordered. `jobOrder` must be valid. */
export async function saveJobOrder(accountId, jobOrder) {
  if (!isJobOrder(jobOrder)) {
    throw new Error(`Unknown job order: ${jobOrder}`);
  }

  const saved = await readSaved(accountId);
  const tripMode = isDistanceOrder(jobOrder) ? jobOrder : saved.tripMode;
  await writeSaved(accountId, { ...saved, jobOrder, ...(tripMode ? { tripMode } : {}) });
  return { jobOrder };
}

/**
 * Pick a round trip's base: a saved location's id (the caller checks it
 * exists), or SET_OFF_BASE with the technician's `point` now (already
 * checked), or null to clear the choice. Returns the saved choice.
 */
export async function saveRoundTripBase(accountId, base, point = null) {
  const roundTrip = base === null ? null
    : base === SET_OFF_BASE ? { base, point: { ...point, savedAt: new Date().toISOString() } }
    : { base };

  const updated = await writeSaved(accountId, { ...(await readSaved(accountId)), roundTrip });
  return updated.roundTrip;
}
