// Which service answers Start trip's road route: Ola Maps in India, Geoapify
// everywhere else (Harsha, 12 Dec "Maps outside India": Ola covers India
// only). No Forge imports.

import { isInServiceArea } from './ola-maps.js';

// Ola's answer for a point it does not serve. Its area is checked as a box
// (isInServiceArea), and the box also holds India's neighbours.
const OLA_NOT_SERVED = 422;

/**
 * Builds getRoute(from, to) → { distanceKm, requestId, askedAt, source, site }
 * for the trip record, or null when there is no driving route. Throws when
 * the service can't answer, so the phone can retry; no distance is guessed.
 *
 * `ola` and `geoapify` are (from, to) → { distanceKm, requestId, askedAt } | null.
 * Cost: one route request per Start trip, on one service; two only for a
 * neighbour of India.
 */
export function createRouteLookup({ ola, geoapify }) {
  const record = (road, source, to) => (road ? { ...road, source, site: { latitude: to.latitude, longitude: to.longitude } } : null);

  return async function getRoute(from, to) {
    if (isInServiceArea(from) && isInServiceArea(to)) {
      try {
        return record(await ola(from, to), 'Ola Maps distance matrix', to);
      } catch (error) {
        if (error?.status !== OLA_NOT_SERVED) throw error;
      }
    }
    return record(await geoapify(from, to), 'Geoapify route matrix', to);
  };
}
