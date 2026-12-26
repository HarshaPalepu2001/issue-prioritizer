// Road distances and drive times for many legs at once: Ola Maps in India,
// Geoapify everywhere else (lib/road-route.js). Dispatch and the queue page
// ask for pairs, a technician's list for every leg its plan can use.
//
// Storage key:
//   sitelegs:<accountId>  → [[pairKey, leg], …], Geoapify's legs between the
//                           customer sites on this technician's lists, newest
//                           last
//
// Sites do not move, so those are asked once (Harsha, 8 Dec); the legs from
// where the technician is and back to their base are asked every time, so
// nothing kept here says where they were. Ola's times are for traffic right
// now, so none of its legs are kept.

import { kvs } from '@forge/kvs';
import { OLA_MAPS_SETTINGS } from './config.js';
import { fetchLegs } from './geoapify-route.js';
import { isValidCoordinate } from './lib/distance.js';
import { coordinateKey, pairKey } from './lib/ola-maps.js';
import { createLegLookup, isInIndia } from './lib/road-route.js';
import { failureLabel } from './lib/safe-error.js';
import { fetchPairs, fetchRouteMatrix as fetchOlaMatrix } from './ola-maps.js';

// Twice the most one list can use (15 jobs), about 60 KB.
const MOST_KEPT = 500;
const KEPT_FOR = { ttl: { value: 30, unit: 'DAYS' } };

/** Road legs for `[{ from, to }]` pairs: a Map by pairKey, or null when nothing was measured. */
export const fetchRoadLegs = createLegLookup({
  ola: (pairs, notServed) => fetchPairs(pairs, { byDestination: true, notServed }),
  geoapify: fetchLegs
});

/** Legs between customer sites, each asked of Geoapify once. */
async function siteLegs(accountId, pairs) {
  if (!pairs.length) return new Map();
  const key = `sitelegs:${accountId}`;
  const kept = new Map((await kvs.get(key).catch(() => null)) ?? []);
  const missing = pairs.filter(({ from, to }) => !kept.has(pairKey(from, to)));
  const found = missing.length ? await fetchLegs(missing) : null;
  if (!found) return kept;

  const legs = [...kept, ...found];
  await kvs.set(key, legs.slice(-MOST_KEPT), KEPT_FOR).catch((error) => console.error('Keeping site distances failed:', failureLabel(error)));
  return new Map(legs);
}

/**
 * Every leg a technician's plan can use: from `start` to each job, between
 * the jobs, and with `base` (a round trip) back to it. A Map by pairKey, or
 * null when nothing was measured; a leg that is missing is planned with an
 * estimate. Throws only when Ola asks to be left alone or does not answer.
 *
 * Cost abroad: one request (a credit per job; with a base one more, and a
 * credit per job again) and one storage read; when a site is new, one or two
 * requests more (a credit per new pair) and one write.
 */
export async function fetchRouteMatrix(start, jobs, base = null, { accountId, orderedJobs } = {}) {
  const notServed = [];
  const inIndia = await fetchOlaMatrix(start, jobs, base, { orderedJobs, notServed });

  const unique = (points) => [...new Map(points.filter((point) => isValidCoordinate(point?.latitude, point?.longitude)).map((point) => [coordinateKey(point), point])).values()];
  const stops = unique(jobs).slice(0, OLA_MAPS_SETTINGS.maxMatrixPoints);
  const ends = unique([...stops, base]);
  const elsewhere = [start, ...stops].flatMap((from) => ends.map((to) => ({ from, to }))).filter((pair) => !isInIndia(pair)).concat(notServed);

  const sites = new Set(stops.map(coordinateKey));
  const isBetweenSites = ({ from, to }) => sites.has(coordinateKey(from)) && sites.has(coordinateKey(to));
  const [between, theirs] = await Promise.all([
    siteLegs(accountId, elsewhere.filter(isBetweenSites)),
    fetchLegs(elsewhere.filter((pair) => !isBetweenSites(pair)))
  ]);
  const legs = new Map([...(inIndia ?? []), ...between, ...(theirs ?? [])]);
  return legs.size ? legs : null;
}
