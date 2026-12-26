// Forge backend client for Ola Maps: the Distance Matrix API (road distances
// and drive times) and the Forward Geocode API (second opinion on addresses).
//
// Calculates real road distances and (optionally traffic-aware) driving times
// between coordinates. When OLA_MAPS_API_KEY is not configured or Ola Maps
// returns an error, every helper returns `null` so the app falls back cleanly
// to the road estimate (lib/distance.js travelBetween) without blocking
// technicians or dispatchers.
//
// Ola Maps accepts at most 50 origin–destination pairs per request, so larger
// matrices are split (see splitMatrix in lib/ola-maps.js) and the answers
// merged. If some of the requests fail, the pairs that did come back are still
// used; the rest fall back to the road estimate leg by leg.

import crypto from 'node:crypto';
import api from '@forge/api';
import { OLA_MAPS_SETTINGS } from './config.js';
import {
  buildDistanceMatrixUrl,
  groupPairsByDestination,
  groupPairsByOrigin,
  pairKey,
  parseDistanceMatrixResponse,
  routeMatrixRequests,
  splitMatrix,
  uniqueValidPoints
} from './lib/ola-maps.js';
import { buildOlaGeocodeUrl, parseOlaGeocodeResults } from './lib/geocoding.js';
import { requestWithDeadline } from './lib/request.js';

// How many requests to Ola Maps run at the same time. Small, to stay clear of
// Ola's per-minute rate limit.
const PARALLEL_REQUESTS = 3;

// Ola's answer when a place in the request is outside its area.
const NOT_SERVED = 422;

/**
 * Send one Distance Matrix request (at most 50 pairs). Returns a Map of the
 * legs Ola Maps answered (see parseDistanceMatrixResponse), or null on error.
 * With `notServed` (a list), the pairs of a request Ola refuses because a
 * place is outside its area are added to it.
 */
async function requestMatrix({ origins, destinations }, apiKey, basic, { strict = false, notServed = null } = {}) {
  const url = buildDistanceMatrixUrl({ origins, destinations, apiKey, basic });

  try {
    const response = await requestWithDeadline(api.fetch.bind(api), url, {
      method: 'GET',
      headers: {
        'X-Request-Id': crypto.randomUUID()
      }
    });

    if (notServed && response.status === NOT_SERVED) {
      notServed.push(...origins.flatMap((from) => destinations.map((to) => ({ from, to }))));
      return null;
    }
    if (!response.ok) {
      console.error(`Ola Maps Distance Matrix returned ${response.status}.`);
      return null;
    }

    return parseDistanceMatrixResponse(await response.json(), origins, destinations);
  } catch (error) {
    if (strict && ['RATE_LIMITED', 'UPSTREAM_TIMEOUT'].includes(error?.code)) throw error;
    // Provider errors can contain request URLs, coordinates and API keys.
    console.error('Ola Maps Distance Matrix request failed:', error?.code || error?.name || 'Error');
    return null;
  }
}

/**
 * Send a list of `{ origins, destinations }` requests, PARALLEL_REQUESTS at
 * a time, and merge every leg that came back into one Map. Returns null when
 * the API key is missing or no leg came back at all.
 */
async function runRequests(requests, basic = OLA_MAPS_SETTINGS.useBasicMatrix, options = {}) {
  const apiKey = process.env.OLA_MAPS_API_KEY;
  if (!apiKey || requests.length === 0) {
    return null;
  }

  const merged = new Map();

  for (let i = 0; i < requests.length; i += PARALLEL_REQUESTS) {
    const batch = requests.slice(i, i + PARALLEL_REQUESTS);
    const results = await Promise.all(batch.map((request) => requestMatrix(request, apiKey, basic, options)));

    for (const legs of results) {
      if (!legs) continue;
      for (const [key, leg] of legs) merged.set(key, leg);
    }
  }

  return merged.size > 0 ? merged : null;
}

/**
 * Road distance between two points, with what proves it: Ola's request id
 * (Ola can look the request up by it) and when it was asked. One pair, one
 * request. Returns { distanceKm, requestId, askedAt }, or null when Ola
 * found no road route; throws when Ola can't be reached or refuses.
 */
export async function fetchRoadDistance(from, to, options = {}) {
  const apiKey = process.env.OLA_MAPS_API_KEY;
  if (!apiKey) throw new Error('OLA_MAPS_API_KEY is not set.');

  const requestId = crypto.randomUUID();
  const askedAt = new Date().toISOString();
  const url = buildDistanceMatrixUrl({
    origins: [from],
    destinations: [to],
    apiKey,
    basic: options.basic ?? OLA_MAPS_SETTINGS.useBasicMatrix
  });

  let response;
  try {
    response = await requestWithDeadline(api.fetch.bind(api), url, { method: 'GET', headers: { 'X-Request-Id': requestId } });
  } catch (error) {
    if (['RATE_LIMITED', 'UPSTREAM_TIMEOUT'].includes(error?.code)) throw error;
    // Not the error itself: the request URL carries the API key.
    throw new Error('Ola Maps could not be reached.');
  }
  if (!response.ok) throw Object.assign(new Error(`Ola Maps Distance Matrix returned ${response.status}.`), { status: response.status });

  const leg = parseDistanceMatrixResponse(await response.json(), [from], [to]).get(pairKey(from, to));
  return leg ? { distanceKm: leg.distanceKm, requestId, askedAt } : null;
}

/**
 * Road distance and drive time for every origin × destination pair.
 * Returns a Map keyed by `pairKey(from, to)` → `{ distanceKm, travelMinutes }`,
 * or `null` if the API key is missing, there are no valid pairs, or every
 * request failed.
 */
export async function fetchDistanceMatrix(origins, destinations, options = {}) {
  const maxOrigins = options.maxOrigins ?? OLA_MAPS_SETTINGS.maxMatrixPoints;
  const maxDestinations = options.maxDestinations ?? OLA_MAPS_SETTINGS.maxMatrixPoints;
  const validOrigins = uniqueValidPoints(origins, maxOrigins);
  const validDestinations = uniqueValidPoints(destinations, maxDestinations);

  return runRequests(splitMatrix(validOrigins, validDestinations), options.basic);
}

/**
 * Road distance and drive time for a list of `{ from, to }` pairs, when only
 * some combinations matter (for example each ticket's few nearest
 * technicians). Pairs are grouped by starting point so each request has one
 * origin and up to 50 destinations, or with `byDestination` by end point
 * (up to 50 origins each). Returns the same Map as fetchDistanceMatrix, or
 * null. `notServed`: see requestMatrix.
 */
export async function fetchPairs(pairs, options = {}) {
  // byDestination: one request per end point (many origins to one visit),
  // fewer requests when a few visits are measured from many technicians.
  const requests = options.byDestination
    ? groupPairsByDestination(pairs).flatMap(({ destination, origins }) => splitMatrix(origins, [destination]))
    : groupPairsByOrigin(pairs).flatMap(({ origin, destinations }) => splitMatrix([origin], destinations));

  return runRequests(requests, options.basic, { notServed: options.notServed });
}

/**
 * Fetch the travel matrix needed to plan a technician's trip from `origin`
 * across `jobs`. Origins include the start plus each located job so
 * multi-stop legs (origin → job1 → job2 → …) all have road distances and
 * ETAs. With `end` (a round trip's base), the legs from each job back to it
 * are asked too. `notServed`: see requestMatrix. India only: a technician's
 * list goes through src/route-matrix.js.
 */
export async function fetchRouteMatrix(origin, jobs, end = null, options = {}) {
  return runRequests(routeMatrixRequests(origin, jobs, end, {
    orderedJobs: options.orderedJobs,
    maxStops: OLA_MAPS_SETTINGS.maxMatrixPoints
  }), OLA_MAPS_SETTINGS.useBasicMatrix, { strict: true, notServed: options.notServed });
}

/**
 * Ask Ola Maps' Forward Geocode API (`/places/v1/geocode`) for an address.
 * Returns its matches (see parseOlaGeocodeResults), or an empty list when
 * the API key is missing, nothing matched, or the call failed. The second
 * opinion of the older lookup (geo.js); visits under the two-map rules use
 * src/pin-providers.js, which tells those three apart.
 */
export async function geocodeWithOla(address) {
  const apiKey = process.env.OLA_MAPS_API_KEY;
  if (!apiKey || !address) return [];

  try {
    const response = await requestWithDeadline(api.fetch.bind(api), buildOlaGeocodeUrl({ address, apiKey }), {
      method: 'GET',
      headers: { 'X-Request-Id': crypto.randomUUID() }
    });

    if (!response.ok) {
      console.error(`Ola Maps Geocode returned ${response.status}.`);
      return [];
    }

    return parseOlaGeocodeResults(await response.json());
  } catch (error) {
    // Not the error itself: the request URL carries the API key.
    console.error('Ola Maps Geocode request failed:', error?.code || error?.name || 'Error');
    return [];
  }
}
