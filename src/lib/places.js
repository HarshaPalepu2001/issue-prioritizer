// A technician's saved locations, and the base a round trip starts from and
// comes back to. Pure functions, no Forge imports, so they can be unit
// tested.
//
// Saved locations: the technician stands somewhere, taps "Save this
// location" and names it (Office, Home, Service center, anything). The page
// reads the GPS once. They can keep up to MAX_LOCATIONS; saving a name they
// already use moves that location to where they are now. The list is kept
// on the technician's own Jira profile, as the user property
// LOCATIONS_PROPERTY (src/saved-locations.js), so Jira holds it.
//
// A round trip's base is one of those locations, or "Current location":
// the point the technician was at when they tapped it, and on each later
// day the first position known that day. Either pick stays until they
// change it.

import { isValidCoordinate } from './distance.js';

/** The Jira user property that holds a technician's saved locations. */
export const LOCATIONS_PROPERTY = 'fieldtrip.savedLocations';

/** Most locations one technician can save. */
export const MAX_LOCATIONS = 20;

/** Longest name a location can have. */
export const MAX_NAME_LENGTH = 40;

/** The base that is the technician's own position when they picked it. */
export const SET_OFF_BASE = 'here';

/** Worst GPS reading a location or base may be saved from, in metres. */
export const MAX_PLACE_ACCURACY_M = 100;

/**
 * Check a point sent to be saved: `{ latitude, longitude, accuracy }`, the
 * accuracy in metres and no worse than MAX_PLACE_ACCURACY_M. Returns
 * `{ ok: true, value }` or `{ ok: false, error }` in words for the page.
 */
export function validatePlacePoint(data) {
  const latitude = Number(data?.latitude);
  const longitude = Number(data?.longitude);
  const accuracy = Number(data?.accuracy);

  if (!isValidCoordinate(latitude, longitude)) {
    return { ok: false, error: 'latitude and longitude must be valid numbers.' };
  }
  if (!Number.isFinite(accuracy) || accuracy < 0) {
    return { ok: false, error: 'accuracy must be given, in metres.' };
  }
  if (accuracy > MAX_PLACE_ACCURACY_M) {
    return {
      ok: false,
      error: `Your GPS reading is ±${Math.round(accuracy)} m; it must be ±${MAX_PLACE_ACCURACY_M} m or better. Step outside or near a window and try again.`
    };
  }
  return { ok: true, value: { latitude, longitude, accuracy: Math.round(accuracy) } };
}

/**
 * Check a location's name: spaces tidied, 1 to MAX_NAME_LENGTH characters,
 * no control characters. Returns `{ ok: true, value }` or `{ ok: false, error }`.
 */
export function validateLocationName(name) {
  const value = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!value) return { ok: false, error: 'Give this location a name, such as Office or Home.' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, error: 'The name has characters that cannot be saved.' };
  if (value.length > MAX_NAME_LENGTH) return { ok: false, error: `Keep the name to ${MAX_NAME_LENGTH} characters.` };
  return { ok: true, value };
}

const sameName = (a, b) => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');

/**
 * The saved locations in `stored` (the user property's value, or anything
 * else) that are usable, as `[{ id, name, latitude, longitude, accuracy,
 * savedAt }]`. Anything malformed is left out.
 */
export function readLocations(stored) {
  const list = Array.isArray(stored?.locations) ? stored.locations : [];
  return list
    .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && isValidCoordinate(item.latitude, item.longitude))
    .slice(0, MAX_LOCATIONS)
    .map(({ id, name, latitude, longitude, accuracy, savedAt }) => ({
      id, name, latitude, longitude, accuracy: Number.isFinite(accuracy) ? accuracy : null, savedAt: savedAt || null
    }));
}

/** The user property's value for a list of locations. */
export function locationsValue(locations) {
  return { version: 1, locations };
}

/**
 * Save a location named `name` at `point`: a name already in the list
 * (whatever its case) is moved here, keeping its id; a new name is added at
 * the end with `newId()`. Returns `{ ok: true, locations, saved }`, or
 * `{ ok: false, error }` when the list is full.
 */
export function upsertLocation(locations, name, point, savedAt, newId) {
  const existing = locations.find((item) => sameName(item.name, name));
  if (!existing && locations.length >= MAX_LOCATIONS) {
    return { ok: false, error: `You can save up to ${MAX_LOCATIONS} locations. Remove one first.` };
  }

  const saved = { id: existing ? existing.id : newId(), name, ...point, savedAt };
  const next = existing
    ? locations.map((item) => (item.id === existing.id ? saved : item))
    : [...locations, saved];
  return { ok: true, locations: next, saved };
}

/** The list without location `id`. */
export function removeLocation(locations, id) {
  return locations.filter((item) => item.id !== id);
}

/** The calendar day of `date` in `timeZone`, as YYYY-MM-DD. */
export function dayIn(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

const SET_OFF_LABEL = 'Current location';

/**
 * The round trip the technician picked, as it stands: `{ id, label }`, or
 * null when none is picked or the location it names was removed. A pick
 * stays until the technician changes it.
 */
export function roundTripChoice(roundTrip, locations) {
  const baseId = roundTrip?.base;
  if (baseId === SET_OFF_BASE) return { id: SET_OFF_BASE, label: SET_OFF_LABEL };
  const location = typeof baseId === 'string' ? (locations || []).find((item) => item.id === baseId) : null;
  return location ? { id: location.id, label: location.name } : null;
}

/**
 * The round trip's base for `now`, ready to plan with:
 * `{ id, label, latitude, longitude, savedAt }`, or null when none is
 * picked or the location it names was removed.
 *
 * "Current location" is the point read when the technician tapped it,
 * and on each later day the first position known that day (`here`): the
 * base then carries `renewed: true`, for the caller to save. On a later day
 * with no position yet it is null until one arrives.
 *
 *   roundTrip  { base: location id | SET_OFF_BASE, point? } as saved
 *   locations  the technician's saved locations (readLocations)
 *   here       the technician's position now ({ latitude, longitude,
 *              accuracy?, recordedAt }), or null
 */
export function roundTripBase(roundTrip, locations, now, timeZone, here = null) {
  const baseId = roundTrip?.base;

  if (baseId === SET_OFF_BASE) {
    const point = roundTrip.point;
    const fromToday = point && isValidCoordinate(point.latitude, point.longitude) && point.savedAt
      && dayIn(new Date(point.savedAt), timeZone) === dayIn(now, timeZone);
    if (fromToday) {
      return { id: SET_OFF_BASE, label: SET_OFF_LABEL, latitude: point.latitude, longitude: point.longitude, savedAt: point.savedAt };
    }
    // Only a position recorded today: a stored one can be from yesterday
    // evening when the day was never ended.
    const hereToday = here && isValidCoordinate(here.latitude, here.longitude) && here.recordedAt
      && dayIn(new Date(here.recordedAt), timeZone) === dayIn(now, timeZone);
    if (!hereToday) return null;
    return {
      id: SET_OFF_BASE,
      label: SET_OFF_LABEL,
      latitude: here.latitude,
      longitude: here.longitude,
      accuracy: Number.isFinite(here.accuracy) ? here.accuracy : null,
      savedAt: new Date(here.recordedAt).toISOString(),
      renewed: true
    };
  }

  const location = typeof baseId === 'string' ? (locations || []).find((item) => item.id === baseId) : null;
  if (!location) return null;
  return { id: location.id, label: location.name, latitude: location.latitude, longitude: location.longitude, savedAt: location.savedAt };
}
