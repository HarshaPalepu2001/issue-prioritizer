// Pure helpers for Geoapify's Route Matrix API (https://apidocs.geoapify.com/docs/route-matrix/),
// asked for road distances outside India: one for Start trip, many for
// dispatch and for a technician's list. No Forge imports.

import { haversineKm } from './distance.js';
import { coordinateKey, pairKey } from './ola-maps.js';

/**
 * Geoapify routes no two points over 10,000 km apart, and refuses the whole
 * request that holds such a pair. A little under, as its estimate of the
 * straight line can differ from ours by half a percent.
 */
const MAX_KM = 9900;

/**
 * Geoapify takes 1,000 pairs and 300,000 km in all per request. 30 sources of
 * at most MAX_KM each always fit with one target; more targets while both hold.
 */
const MAX_SOURCES = 30;
const MAX_PAIRS_PER_REQUEST = 1000;
const MAX_TOTAL_KM = MAX_SOURCES * MAX_KM;

const at = ({ latitude, longitude }) => ({ location: [longitude, latitude] });

/** The request body for one driving distance, in metres. Geoapify takes longitude first. */
export function routeMatrixBody(from, to) {
  return { mode: 'drive', units: 'metric', sources: [at(from)], targets: [at(to)] };
}

/**
 * The road distance in km from a one-pair answer: 0 is a real distance (the
 * trip starts at the customer), null means Geoapify found no road. Throws
 * when the body is not a route matrix, so a changed or broken answer is
 * never read as "no road".
 */
export function parseRouteMatrix(body) {
  const distance = body?.sources_to_targets?.[0]?.[0]?.distance;
  if (distance === null) return null;
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) {
    throw new Error('Geoapify Route Matrix gave an unexpected answer.');
  }
  return distance / 1000;
}

/**
 * True for Geoapify's 400 when the two points are further apart than it
 * routes (10,000 km, seen 22 Dec for Sydney to London): there is no drive to
 * the customer, and asking again won't help. Any other 400 is a fault.
 */
export function isTooFarToDrive(status, body) {
  return status === 400 && /too long distance/i.test(String(body?.message || ''));
}

/** One request for all of `from` to all of `to`, or several within Geoapify's limits. */
function split({ from, to }) {
  const requests = [];
  for (let i = 0; i < from.length; i += MAX_SOURCES) {
    const sources = from.slice(i, i + MAX_SOURCES);
    let pairs = Infinity;
    let km = 0;
    for (const target of to) {
      const more = sources.reduce((sum, source) => sum + haversineKm(source, target), 0);
      if (pairs + sources.length > MAX_PAIRS_PER_REQUEST || km + more > MAX_TOTAL_KM) {
        requests.push({ from: sources, to: [] });
        pairs = 0;
        km = 0;
      }
      requests.at(-1).to.push(target);
      pairs += sources.length;
      km += more;
    }
  }
  return requests;
}

/**
 * Pairs (`[{ from, to }]`) as requests of many sources to many targets:
 * destinations with the same sources go together, so a small team, or one
 * technician and all their sites, is one request.
 * Returns { requests: [{ from: [], to: [] }], tooFar: [{ from, to }] }; the
 * pairs in `tooFar` have no drive between them and are not to be sent.
 */
export function legRequests(pairs) {
  const tooFar = [];
  const byDestination = new Map();
  for (const pair of pairs) {
    if (haversineKm(pair.from, pair.to) > MAX_KM) {
      tooFar.push(pair);
      continue;
    }
    const key = coordinateKey(pair.to);
    if (!byDestination.has(key)) byDestination.set(key, { to: pair.to, sources: new Map() });
    byDestination.get(key).sources.set(coordinateKey(pair.from), pair.from);
  }
  const bySources = new Map();
  for (const { to, sources } of byDestination.values()) {
    const key = [...sources.keys()].sort().join('|');
    if (!bySources.has(key)) bySources.set(key, { from: [...sources.values()], to: [] });
    bySources.get(key).to.push(to);
  }
  return { requests: [...bySources.values()].flatMap(split), tooFar };
}

/** The request body for one of legRequests. */
export function legsBody({ from, to }) {
  return { mode: 'drive', units: 'metric', sources: from.map(at), targets: to.map(at) };
}

/** A leg nobody can drive: there is no road, or it is further than MAX_KM. */
export const NO_ROAD = { noRoad: true };

/**
 * The answer to one of legRequests: a Map of `pairKey(from, to)` →
 * `{ distanceKm, travelMinutes, source }`, or NO_ROAD. A cell that is
 * neither is left out, so the pair stays unmeasured.
 */
export function parseLegs(body, { from, to }) {
  const legs = new Map();
  const usable = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  from.forEach((source, row) => to.forEach((target, column) => {
    const cell = body?.sources_to_targets?.[row]?.[column];
    if (cell?.distance === null) legs.set(pairKey(source, target), NO_ROAD);
    else if (usable(cell?.distance) && usable(cell?.time)) {
      legs.set(pairKey(source, target), { distanceKm: cell.distance / 1000, travelMinutes: cell.time / 60, source: 'Geoapify' });
    }
  }));
  return legs;
}
