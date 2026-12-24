// Which visits get the address-first destination, and what Navigate may send
// to Google Maps. Pure functions, no Forge imports; no calls, no storage.
//
// A destination is one versioned record per visit:
//   { issueId, revision, address, state, source, point, reason, apartM }
//   address  the Site Address of this request, exactly as extractAddressText
//            reads it: never a map's label, a customer profile or a saved place
//   state    'pending' | 'exact' | 'approximate' | 'unresolved' | 'unavailable'
//   source   'geoapify' | 'ola' (automatic) | 'manual' (a verified person) | null
//   point    { latitude, longitude } numbers, or null: what distances and End
//            trip measure to
//   reason   why, as a code (lib/pin-run.js PIN_RUN_REASONS lists them)
//   apartM   unrounded metres between the two maps' points, or null
//   revision the edit that made the address what it is (latestAddressEdit).
//            Another edit is another revision, even back to the same text.

import { preciseCoordinates } from './coordinates.js';
import { isValidCoordinate } from './distance.js';
import { destinationText, dispatcherText, HELD } from './pin-text.js';

export { destinationText } from './pin-text.js';

// A full instant: date, time and zone. Jira writes "+0530", ISO "+05:30".
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Epoch ms of an instant, or null. Strict, because Date.parse is not: it
 * reads "hello 5" as a day in 2001, a time without a zone as local time and
 * 30 February as 2 March.
 */
function instantMs(value) {
  const match = typeof value === 'string' ? INSTANT.exec(value.trim()) : null;
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Which rules a visit is under:
 *   'v2'       a configured field visit created at or after activation
 *   'legacy'   everything else: older visits, plain jobs, and every visit
 *              while `activatedAt` is absent or malformed (the rollout is off)
 *   'unknown'  a configured visit whose creation time is missing or unreadable:
 *              read it from Jira before touching a pin
 * `created` is Jira's immutable creation time and `activatedAt` the release's
 * activation instant, both as text with a time zone.
 */
export function visitPolicy({ created, activatedAt, configuredVisit }) {
  const activatedMs = instantMs(activatedAt);
  if (!configuredVisit || activatedMs === null) return 'legacy';
  const createdMs = instantMs(created);
  if (createdMs === null) return 'unknown';
  return createdMs >= activatedMs ? 'v2' : 'legacy';
}

/**
 * What Navigate sends to Google Maps for a destination record:
 *   { kind: 'address', value }  an automatic pin: the request's own text
 *   { kind: 'manual', value }   a verified manual pin: "lat, lng"
 *   null                        no directions
 * Null while the pin is unusable (pending, unresolved, unavailable), and for
 * a record that does not add up: no valid point, no known source, no address
 * behind an automatic pin, or a manual pin that is not exact. Whether the
 * record is still the visit's current one is the reader's check, not this one.
 */
export function navigationTarget(destination) {
  const { address, state, source, point } = destination ?? {};
  if (!isValidCoordinate(point?.latitude, point?.longitude)) return null;

  if (source === 'manual') {
    return state === 'exact' ? { kind: 'manual', value: preciseCoordinates(point) } : null;
  }
  if (source !== 'geoapify' && source !== 'ola') return null;
  if (state !== 'exact' && state !== 'approximate') return null;
  if (typeof address !== 'string' || !address.trim()) return null;
  return { kind: 'address', value: address };
}

// ── The rollout ───────────────────────────────────────────────────────────

/** True when an activation instant is set (src/config.js pinRollout). */
export function isActivated({ activatedAt }) {
  return instantMs(activatedAt) !== null;
}

/**
 * visitPolicy for a visit that has no stored policy yet: while the rollout is
 * paused, visits created at or after `pausedAt` stay legacy. A pause that is
 * not a full instant admits nobody. Visits admitted before keep the policy
 * stored for them, so this is never asked about them again.
 */
export function admissionPolicy({ created, activatedAt, pausedAt, configuredVisit }) {
  const policy = visitPolicy({ created, activatedAt, configuredVisit });
  if (policy !== 'v2' || !pausedAt) return policy;
  const pausedMs = instantMs(pausedAt);
  return pausedMs !== null && instantMs(created) < pausedMs ? 'v2' : 'legacy';
}

// ── Which edit of the address ─────────────────────────────────────────────

/**
 * The edit that gave the visit the address it has, from its Jira history:
 *   { revision, revisedAt, editId, isInHistory }
 * `isInHistory` false: no edit among `histories`, so it is as created. The
 * revision comes from Jira's own history id, so everyone who reads the visit
 * gets the same one, and A, then B, then A again gets a third.
 */
export function latestAddressEdit({ histories, addressField, created }) {
  const edits = histories
    .filter((history) => history.items?.some((item) => item.fieldId === addressField))
    .map((history) => ({ editId: Number(history.id), revisedAt: instantMs(history.created) ?? 0 }));
  const latest = edits.reduce((top, edit) => (!top || isLater(edit, top) ? edit : top), null);
  const { editId, revisedAt } = latest ?? { editId: 0, revisedAt: instantMs(created) ?? 0 };
  return { revision: `${addressField.replace(/^customfield_/, '')}-${editId}`, revisedAt, editId, isInHistory: latest !== null };
}

/** Whether one entry of Jira's history came after another; ids break a tie. */
export const isLater = (a, b) => a.revisedAt > b.revisedAt || (a.revisedAt === b.revisedAt && a.editId > b.editId);

/** True when `edit` replaces the one a record is for: a later one, or the visit now has its address in another field. */
export function isNewerEdit(edit, record) {
  return edit.addressField !== record.addressField || isLater(edit, record);
}

// ── What others may see ───────────────────────────────────────────────────

const noPin = (state, reason) => ({ state, source: null, point: null, reason, apartM: null });

/** A destination nobody may travel to: the address is not checked yet, not checkable now, or empty (''). */
export function blockedDestination(issueId, address = null) {
  return { issueId, revision: null, address, ...(address === '' ? noPin('unresolved', 'address-missing') : noPin('pending', 'more-attempts')) };
}

/**
 * A stored record (src/visit-destination.js) as a destination. A decision is
 * usable once it is published: until then a pin that was found is still
 * 'pending', without its point. So is any visit on which someone's change of
 * Site Coordinates waits for a person (lib/pin-publish.js `hold`).
 */
export function reportedDestination(record) {
  const { issueId, revision, address, state, source, point, reason, apartM, published, hold } = record;
  if (!revision) return blockedDestination(issueId);
  if (hold) return { issueId, revision, address, ...noPin('pending', hold.why) };
  const hasPin = state === 'exact' || state === 'approximate';
  return { issueId, revision, address, ...(hasPin && !published ? noPin('pending', 'not-published') : { state, source, point, reason, apartM }) };
}

/**
 * True while the app itself has still to find, publish or judge this pin.
 * False for every answer that stands: a pin, no pin, maps that were down,
 * and a change of the field that waits for a person.
 */
export const isBeingChecked = (destination) => destination?.state === 'pending' && !HELD.has(destination.reason);

/** How exact a destination's pin is, in the words the older code uses: 'exact', 'uncertain' (approximate) or null (none to use). */
export function destinationPrecision(destination) {
  return { exact: 'exact', approximate: 'uncertain' }[destination?.state] ?? null;
}

/** A record as it may be shown: one that claims a pin which does not add up (see navigationTarget) has none. */
function shown(destination) {
  if (!destination) return blockedDestination(null);
  const claimsPin = destinationPrecision(destination) !== null;
  return claimsPin && !navigationTarget(destination) ? { ...destination, ...noPin('unresolved', 'no-match') } : destination;
}

/**
 * What every reader of a visit under the new rules gets of its pin: the
 * technician's card, the queue, the manager page, Rovo.
 *   revision, source     which edit of the address it is for, and who set it
 *   locationPrecision    destinationPrecision; never 'exact' for want of an answer
 *   locationStatus       destinationText, for the technician
 *   latitude, longitude  what distances and End trip measure to, or null. Not
 *                        where directions go (navigationTarget)
 *   canNavigate, canStart  whether there is a pin to travel on. Not whether
 *                        this person may, or the visit is at that step
 */
export function projectDestination(destination) {
  const current = shown(destination);
  const canTravel = navigationTarget(current) !== null;
  return {
    revision: current.revision,
    source: current.source,
    locationPrecision: destinationPrecision(current),
    locationStatus: destinationText(current),
    latitude: canTravel ? current.point.latitude : null,
    longitude: canTravel ? current.point.longitude : null,
    canNavigate: canTravel,
    canStart: canTravel
  };
}

/**
 * A ticket with its policy and, for a visit under the new rules, the
 * projection of its pin in place of every point, label and precision it
 * carried, with `pinNote` (dispatcherText) for the dispatcher's lists. What
 * Jira's Site Coordinates field holds is not used: nobody has verified it. A
 * destination for another address than the ticket shows is not used either,
 * unless the trip has started (`isUnderWay`): from then on the pin no longer
 * follows the address.
 */
export function withDestination(ticket, policy, destination, { isUnderWay = false } = {}) {
  if (policy === 'legacy') return { ...ticket, pinPolicy: policy };
  const isCurrent = isUnderWay || !destination.revision || destination.address === ticket.address;
  const current = shown(isCurrent ? destination : blockedDestination(ticket.id, ticket.address));
  const pin = projectDestination(current);
  return {
    ...ticket,
    pinPolicy: policy,
    destination: current,
    ...pin,
    // From Start trip on the pin is fixed: there is nothing left to do about it.
    pinNote: { ...dispatcherText(current), ...(isUnderWay ? { fix: null } : {}) },
    // The names code from before the new rules looks under.
    formattedAddress: null,
    bestPoint: null,
    siteCoordinates: pin.canStart ? { latitude: pin.latitude, longitude: pin.longitude } : null,
    sitePrecision: pin.locationPrecision
  };
}
