// Forge backend client for Geoapify's Route Matrix API: road distances
// outside India, one for Start trip and many for dispatch and a technician's
// list (src/route-matrix.js). Same key and host as geocoding (geo.js).

import api from '@forge/api';
import { isTooFarToDrive, legRequests, legsBody, NO_ROAD, parseLegs, parseRouteMatrix, routeMatrixBody } from './lib/geoapify-route.js';
import { pairKey } from './lib/ola-maps.js';
import { requestWithDeadline } from './lib/request.js';

const ROUTE_MATRIX_URL = 'https://api.geoapify.com/v1/routematrix';

// One attempt (a POST is not replayed), short enough to leave the 22 s
// request budget room for the Jira reads before and the writes after.
const REQUEST_POLICY = { timeoutMs: 12000, totalTimeoutMs: 12000 };

// Requests for many legs running at the same time, as for Ola Maps.
const PARALLEL_REQUESTS = 3;

const post = (apiKey, body) => requestWithDeadline(api.fetch.bind(api), `${ROUTE_MATRIX_URL}?apiKey=${encodeURIComponent(apiKey)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
}, REQUEST_POLICY);

/**
 * Road distance between two points and when it was asked: one pair, one
 * request (1 credit, plus 1 per 500 km). Returns { distanceKm, askedAt }, or
 * null when there is no road between them (or they are over 10,000 km
 * apart, Geoapify's limit); throws when Geoapify can't be
 * reached, refuses or answers something else.
 */
export async function fetchRoadDistance(from, to) {
  const apiKey = process.env.GEOAPIFY_API_KEY;
  if (!apiKey) throw new Error('GEOAPIFY_API_KEY is not set.');

  const askedAt = new Date().toISOString();
  let response;
  try {
    response = await post(apiKey, routeMatrixBody(from, to));
  } catch (error) {
    if (['RATE_LIMITED', 'UPSTREAM_TIMEOUT'].includes(error?.code)) throw error;
    // Not the error itself: the request URL carries the API key.
    throw new Error('Geoapify could not be reached.');
  }
  if (response.status === 400 && isTooFarToDrive(400, await response.json().catch(() => null))) return null;
  if (!response.ok) throw Object.assign(new Error(`Geoapify Route Matrix returned ${response.status}.`), { status: response.status });

  const distanceKm = parseRouteMatrix(await response.json());
  return distanceKm === null ? null : { distanceKm, askedAt };
}

/** The legs of one request, or none when it fails: those pairs stay unmeasured. */
async function requestLegs(apiKey, request) {
  try {
    const response = await post(apiKey, legsBody(request));
    if (!response.ok) {
      console.error(`Geoapify Route Matrix returned ${response.status}.`);
      return new Map();
    }
    return parseLegs(await response.json(), request);
  } catch (error) {
    // Not the error itself: the request URL carries the API key.
    console.error('Geoapify Route Matrix request failed:', error?.code || error?.name || 'Error');
    return new Map();
  }
}

/**
 * Road legs for `[{ from, to }]` outside India: a Map as
 * lib/geoapify-route.js parseLegs, or null when nothing was measured.
 * Cost: 1 credit per pair, plus 1 per 500 km; one request for destinations
 * with the same starting points.
 */
export async function fetchLegs(pairs) {
  const apiKey = process.env.GEOAPIFY_API_KEY;
  if (!apiKey || !pairs.length) return null;

  const { requests, tooFar } = legRequests(pairs);
  const legs = new Map(tooFar.map(({ from, to }) => [pairKey(from, to), NO_ROAD]));
  for (let i = 0; i < requests.length; i += PARALLEL_REQUESTS) {
    const answers = await Promise.all(requests.slice(i, i + PARALLEL_REQUESTS).map((request) => requestLegs(apiKey, request)));
    for (const [key, leg] of answers.flatMap((answer) => [...answer])) legs.set(key, leg);
  }
  return legs.size ? legs : null;
}
