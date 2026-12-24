// Field visit settings: the spaces with a `visit` setup (from this site's
// settings, passed in), the default thresholds, and the storage keys shared
// by the trip capture and the workflow validator.
//
// No Forge imports, so the validator rules can be unit tested with Node.

/**
 * Default thresholds for every space. A space can override any of them in
 * its entry (`settings`), and ops can override them per space in storage
 * (see visitSettingsKey) without a deploy.
 */
export const DEFAULT_VISIT_SETTINGS = {
  // Start trip: GPS ±100 m or better. It can be tapped anywhere, even at the
  // customer: it records where the trip began (Harsha, 2026-12-07). A space
  // that wants starts at the site refused sets a minimum distance in metres.
  startMaxAccuracyM: 100,
  startMinDistanceFromSiteM: 0,
  // End trip: within 50 m of the customer. A reading worse than ±50 m is
  // not refused: it is flagged "Low GPS accuracy at End trip" (Harsha,
  // 2026-12-11), unless the space has no such flag option.
  arrivalRadiusM: 50,
  endMaxAccuracyM: 50,
  // A capture record older than this is not accepted.
  captureMaxAgeSeconds: 120,
  // Complete visit: photos the assignee uploaded after arriving.
  minOnSitePhotos: 2,
  // Whoever logs feedback must not be the technician. Off by default.
  requireIndependentFeedback: false,
  // Start/End trip must be run by this app (from the web trigger). Leave
  // on: it is what stops people and the other apps in the add-ons role.
  requireAppExecutor: true,
};

/**
 * End trip of a visit under the two-map check whose pin is exact: within
 * this many metres of it, inclusive. Fixed, so no space's setting and no
 * saved one changes it. Older visits use arrivalRadiusM.
 */
export const PIN_ARRIVAL_RADIUS_M = 50;

/**
 * The field visit spaces: every space in the settings that has a `visit`
 * setup, keyed by project id, flattened to { key, id, addressField, ...visit }
 * so the rules read `space.fields`, `space.stages`, `space.trips` directly.
 */
export function visitSpacesFrom(spaces) {
  const result = {};
  for (const space of Object.values(spaces || {})) {
    if (space.visit) result[space.id] = { id: space.id, key: space.key, addressField: space.addressField ?? null, ...space.visit };
  }
  return result;
}

/** The space for a Jira project id, or null when it isn't configured. */
export function visitSpaceFor(projectId, spaces) {
  return spaces?.[String(projectId)] ?? null;
}

/**
 * Every status id that is a checked stage in some space. Lets the validator
 * pass any other transition without a single API call.
 */
export function checkedStatusIds(spaces) {
  return new Set(Object.values(spaces || {}).flatMap((space) => Object.keys(space.stages)));
}

/**
 * Fields to read from the issue: the project (to find the space), the
 * creation time and each space's address (to check the visit's destination),
 * plus every visit field of every space. One REST call whatever the space;
 * Jira ignores ids that don't apply. Spaces are few, so the list stays short.
 */
export function visitFieldsToRead(spaces) {
  const ids = new Set(['project', 'status', 'assignee', 'attachment', 'created']);
  for (const space of Object.values(spaces || {})) {
    if (space.addressField) ids.add(space.addressField);
    for (const id of Object.values(space.fields)) ids.add(id);
  }
  return [...ids];
}

// Forge storage keys. All start with "visit:" so they never collide with the
// technician web app's own keys (session:, techloc:, geo:, …).

/**
 * Single-use capture record: the contract between the Start/End trip web
 * trigger and the workflow validator.
 *
 * The web trigger first runs the same rules (lib/visit-rules.js) and
 * refuses early. If they pass, it writes the visit fields, then this record
 * under captureKey(issueKey, 'start' | 'end'), then runs the transition as
 * the app. Afterwards it deletes the record (or sets consumedAt). One record
 * per issue and action, overwritten on retry, so storage stays O(open trips).
 *
 *   {
 *     action: 'start' | 'end',
 *     issueKey: 'FV-12',
 *     accountId: '<assignee accountId from the signed token>',
 *     capturedAt: 1764842400000,            // server time, epoch ms
 *     latitude: 12.9716, longitude: 77.5946, // from the phone
 *     accuracy: 18,                         // metres
 *     route: { distanceKm: 6.1 },           // start only; null if none
 *     siteExact: true,                      // end only: the pin was exact
 *     operationId: '<id of this tap>'       // when the phone sent one
 *   }
 *
 * On a visit under the two-map check the record is not believed about the
 * pin: the validator compares it with the frozen trip (lib/trip-snapshot.js).
 *
 * The fields written must match it: Trip Start/End Coordinates =
 * formatCoordinates(record), Field Technician = accountId, Arrival Distance
 * = metres to the site rounded to whole metres (checked to ±1 m).
 */
export function captureKey(issueKey, action) {
  return `visit:capture:${issueKey}:${action}`;
}

/** Threshold overrides ops saved for one space (admin page). */
export function visitSettingsKey(projectId) {
  return `visit:settings:${projectId}`;
}

/** accountId Jira uses for this app when it acts as the app. */
export const APP_ACCOUNT_KEY = 'visit:appAccountId';

/** What a technician sees when the validator itself can't check. */
export const COULD_NOT_CHECK = 'Field Trip could not check this visit, try again.';

/** What anyone sees when the validator sits on a space nobody configured. */
export const SPACE_NOT_SET_UP = 'Field Trip is not set up for this space; ask your Jira admin.';
