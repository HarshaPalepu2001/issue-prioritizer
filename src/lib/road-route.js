// Which service measures a road: Ola Maps in India, Geoapify everywhere else
// (Harsha, 12 Dec "Maps outside India": Ola covers India only). For Start
// trip's one route and for dispatch's many; a technician's list follows the
// same rule in src/route-matrix.js. No Forge imports.

import { isInServiceArea } from './ola-maps.js';

/** True when both ends of a leg are in Ola Maps' area. */
export const isInIndia = ({ from, to }) => isInServiceArea(from) && isInServiceArea(to);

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
    if (isInIndia({ from, to })) {
      try {
        return record(await ola(from, to), 'Ola Maps distance matrix', to);
      } catch (error) {
        if (error?.status !== OLA_NOT_SERVED) throw error;
      }
    }
    return record(await geoapify(from, to), 'Geoapify route matrix', to);
  };
}

/**
 * Builds fetchLegs(pairs) for dispatch (lib/dispatch-grid.js measureByRoad):
 * a Map of road legs for `[{ from, to }]`, or null when nothing came back.
 *
 * `ola` is (pairs, notServed) → Map | null and adds to `notServed` the pairs
 * it does not cover; `geoapify` is (pairs) → Map | null. A failure in India
 * is not replaced: the pair stays unmeasured, to be asked again.
 * Cost: each pair is asked of one service; two only when Ola refuses the
 * place (a neighbour of India).
 */
export function createLegLookup({ ola, geoapify }) {
  return async function fetchLegs(pairs) {
    const inIndia = pairs.filter(isInIndia);
    const elsewhere = pairs.filter((pair) => !isInIndia(pair));
    const notServed = [];
    const answers = await Promise.all([
      inIndia.length ? ola(inIndia, notServed) : null,
      elsewhere.length ? geoapify(elsewhere) : null
    ]);
    if (notServed.length) answers.push(await geoapify(notServed));
    const legs = new Map(answers.flatMap((answer) => [...(answer || [])]));
    return legs.size ? legs : null;
  };
}
