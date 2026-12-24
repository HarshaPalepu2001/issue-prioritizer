// Forge backend client for Geoapify's Route Matrix API: one road distance
// outside India, for Start trip (lib/road-route.js). Same key and host as
// geocoding (geo.js).

import api from '@forge/api';
import { isTooFarToDrive, parseRouteMatrix, routeMatrixBody } from './lib/geoapify-route.js';
import { requestWithDeadline } from './lib/request.js';

const ROUTE_MATRIX_URL = 'https://api.geoapify.com/v1/routematrix';

// One attempt (a POST is not replayed), short enough to leave the 22 s
// request budget room for the Jira reads before and the writes after.
const REQUEST_POLICY = { timeoutMs: 12000, totalTimeoutMs: 12000 };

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
    response = await requestWithDeadline(api.fetch.bind(api), `${ROUTE_MATRIX_URL}?apiKey=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(routeMatrixBody(from, to))
    }, REQUEST_POLICY);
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
