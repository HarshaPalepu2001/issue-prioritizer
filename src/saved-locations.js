// A technician's saved locations (Office, Home, Service center, …), kept on
// their own Jira profile as the user property LOCATIONS_PROPERTY
// (lib/places.js), out of sight in Jira's UI.
//
// Who reads and writes it:
//   - Saving and removing go to Jira with the technician's own sign-in:
//     their own record needs no admin rights, and write:jira-work is a
//     scope they already granted.
//   - Reading back needs read:jira-user, which the technicians' sign-in does
//     not ask for (adding it would sign every technician out). So it is read
//     as the app, which has that scope.
//   - A copy is kept in Forge KVS, so planning a round trip needs no Jira
//     call, and the list still works if Jira cannot be read. The copy is
//     refreshed from Jira whenever the technician opens their locations.
//
// Storage key:
//   locations:<accountId>  → { locations, syncedAt }
//
// Coordinates are never logged.

import crypto from 'node:crypto';
import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { kvs } from '@forge/kvs';
import { setUserProperty } from './user-jira.js';
import { LOCATIONS_PROPERTY, locationsValue, readLocations, removeLocation, upsertLocation } from './lib/places.js';

const copyKey = (accountId) => `locations:${accountId}`;

async function readFromJira(accountId) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/user/properties/${LOCATIONS_PROPERTY}?accountId=${accountId}`, {
      headers: { Accept: 'application/json' }
    });

  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Jira returned ${response.status}`);
  return readLocations((await response.json())?.value);
}

async function keepCopy(accountId, locations) {
  await kvs.set(copyKey(accountId), { locations, syncedAt: Date.now() });
}

/**
 * The technician's saved locations. `fresh` reads them from Jira (and
 * refreshes the copy); otherwise, or when Jira cannot be read, the copy.
 */
export async function getSavedLocations(accountId, { fresh = false } = {}) {
  if (fresh) {
    try {
      const locations = await readFromJira(accountId);
      await keepCopy(accountId, locations);
      return locations;
    } catch (error) {
      console.warn('Reading saved locations from Jira failed; using the copy:', error.message);
    }
  }
  return readLocations(await kvs.get(copyKey(accountId)));
}

/**
 * Save the location `name` at `point` ({ latitude, longitude, accuracy },
 * already checked) on the technician's Jira profile. A name they already
 * use is moved here. Returns `{ ok: true, locations, saved }` or
 * `{ ok: false, error }`.
 */
export async function saveLocation(session, name, point) {
  const current = await getSavedLocations(session.accountId, { fresh: true });
  const result = upsertLocation(current, name, point, new Date().toISOString(), () => crypto.randomUUID().slice(0, 8));
  if (!result.ok) return result;

  await setUserProperty(session, LOCATIONS_PROPERTY, locationsValue(result.locations));
  await keepCopy(session.accountId, result.locations);
  return result;
}

/** Remove saved location `id` from the technician's Jira profile. Returns the list left. */
export async function forgetLocation(session, id) {
  const current = await getSavedLocations(session.accountId, { fresh: true });
  const locations = removeLocation(current, id);

  await setUserProperty(session, LOCATIONS_PROPERTY, locationsValue(locations));
  await keepCopy(session.accountId, locations);
  return locations;
}
