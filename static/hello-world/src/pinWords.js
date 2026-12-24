// What the pages in Jira say about a customer's pin, and about a position
// measured from one. Kept apart from React so it is unit tested with plain
// Node (test/pin-readers.test.js, test/pin-arrival.test.js).
//
// A visit under the two-map check comes with its words (`pinNote`,
// src/lib/pin-text.js dispatcherText). Older visits and plain jobs are read
// from their precision, as they always were.

// How close a customer's pin is to the door (see src/lib/geocoding.js).
// Worded as in the technician app (src/technician-page.js PRECISION_TEXT).
export const PRECISION_TEXT = {
  exact: 'exact address',
  street: 'street only, not the building',
  area: 'area only, not the building',
  uncertain: 'approximate, the maps could not confirm it'
};

// How to get an exact pin, shown under any location that is not exact.
export const EXACT_PIN_HINT = 'For an exact pin, add the building or house number to Site Address, or type the exact "lat, lng" in Site Coordinates.';

/**
 * A request's pin on the queue page: { hasPin, text, isWarning, hint }.
 * `hint` is what to do about it, or null.
 */
export function pinWords(ticket) {
  const hasPin = ticket.latitude != null && ticket.longitude != null;
  if (ticket.pinNote) {
    const { text, isWarning, fix } = ticket.pinNote;
    return { hasPin, text, isWarning, hint: fix };
  }
  if (hasPin) {
    const isWarning = Boolean(ticket.locationPrecision) && ticket.locationPrecision !== 'exact';
    return { hasPin, text: PRECISION_TEXT[ticket.locationPrecision] || PRECISION_TEXT.area, isWarning, hint: isWarning ? EXACT_PIN_HINT : null };
  }
  const canFix = Boolean(ticket.address) && ticket.locationStatus !== 'Waiting for geocoding';
  return { hasPin, text: ticket.locationStatus, isWarning: true, hint: canFix ? EXACT_PIN_HINT : null };
}

const FROM_PIN = 'Distances start from the approximate pin.';

/**
 * The button and line for where a technician is, or null without a position.
 * After a trip it opens their last known arrival, which is not live and not
 * where distances are measured from. `timeText` writes a Date as a time.
 */
export function positionWords({ latitude, longitude, accuracy, arrival, positionApproximate }, timeText) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const within = (metres) => (metres != null ? ` · ±${Math.round(metres)} m` : '');
  if (!arrival) return { latitude, longitude, button: `View on map${within(accuracy)}`, note: positionApproximate ? FROM_PIN : null };
  const note = `Last known arrival ${timeText(new Date(arrival.recordedAt))}`;
  return {
    latitude: arrival.latitude, longitude: arrival.longitude, button: `View arrival${within(arrival.accuracy)}`,
    note: positionApproximate ? `${note}. ${FROM_PIN}` : note
  };
}

/** After the nearest technician's distance, when it starts from the approximate pin of the visit they ended last. */
export const nearestWords = (technician) => (technician.fromApproximate ? ' · from an approximate pin' : '');

/** How far an ended trip's arrival was from its pin, and whether that was a rule; null when not known. */
export function arrivalWords({ arrivalDistanceM, isApproximate }) {
  if (!Number.isFinite(arrivalDistanceM)) return null;
  return isApproximate
    ? `${arrivalDistanceM} m from the approximate pin. The 50 m rule did not apply.`
    : `${arrivalDistanceM} m from the customer pin.`;
}

/** Whether a technician's distance is written with "~": not by road, or not from where they are known to be. */
export const isEstimate = ({ byRoad, fromApproximate }) => !byRoad || Boolean(fromApproximate);
