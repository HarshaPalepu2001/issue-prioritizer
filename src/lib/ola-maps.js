// Pure helpers for Ola Maps Distance Matrix requests and response parsing.
// No Forge imports, so these functions can be unit tested directly with Node.

import { isValidCoordinate } from './distance.js';

const OLA_DISTANCE_MATRIX_BASE = 'https://api.olamaps.io/routing/v1/distanceMatrix';

// Ola Maps answers at most this many origin–destination pairs in one Distance
// Matrix request (origins × destinations ≤ 50); larger requests are refused.
export const MAX_PAIRS_PER_REQUEST = 50;

// Ola Maps only routes within India, and refuses a whole request if any point
// in it is outside (422 "Location(s) out of serviceable boundary"). Points
// outside this box (India's mainland and islands) are never sent, so one bad
// address cannot stop the other road distances; they use the road estimate
// distance instead.
const SERVICE_AREA = { minLat: 6, maxLat: 37.5, minLon: 68, maxLon: 97.5 };

/** True when a point is a valid coordinate inside Ola Maps' service area. */
export function isInServiceArea(point) {
  return (
    Boolean(point) &&
    isValidCoordinate(point.latitude, point.longitude) &&
    point.latitude >= SERVICE_AREA.minLat &&
    point.latitude <= SERVICE_AREA.maxLat &&
    point.longitude >= SERVICE_AREA.minLon &&
    point.longitude <= SERVICE_AREA.maxLon
  );
}

/**
 * Normalize a coordinate pair to a stable string key (6 decimal places ≈ 0.1 m)
 * so lookups match even when floating-point values are serialized and parsed.
 */
export function coordinateKey(point) {
  return `${Number(point.latitude).toFixed(6)},${Number(point.longitude).toFixed(6)}`;
}

/** Lookup key for a directed leg from one coordinate to another. */
export function pairKey(from, to) {
  return `${coordinateKey(from)}->${coordinateKey(to)}`;
}

/**
 * Format an array of `{ latitude, longitude }` points as the pipe-separated
 * `"lat,lon|lat,lon"` query parameter expected by Ola Maps Distance Matrix.
 */
export function formatCoordinates(points) {
  return points
    .filter((p) => p && isValidCoordinate(p.latitude, p.longitude))
    .map((p) => `${p.latitude},${p.longitude}`)
    .join('|');
}

/**
 * Build the Ola Maps Distance Matrix GET URL.
 *   - `basic: false` → `/distanceMatrix` (road distance + live traffic ETA)
 *   - `basic: true`  → `/distanceMatrix/basic` (road distance + standard ETA)
 */
export function buildDistanceMatrixUrl({ origins, destinations, apiKey, basic = false }) {
  const endpoint = basic ? `${OLA_DISTANCE_MATRIX_BASE}/basic` : OLA_DISTANCE_MATRIX_BASE;
  const url = new URL(endpoint);
  url.searchParams.set('origins', formatCoordinates(origins));
  url.searchParams.set('destinations', formatCoordinates(destinations));
  url.searchParams.set('api_key', apiKey);
  return url.toString();
}

/**
 * Extract a numeric metric from an Ola Maps element field.
 * Ola Maps returns raw numbers (metres for distance, seconds for duration),
 * while some compatible responses wrap them in `{ value: number }`.
 */
function extractMetric(field) {
  if (typeof field === 'number' && Number.isFinite(field)) return field;
  if (field && typeof field.value === 'number' && Number.isFinite(field.value)) return field.value;
  return null;
}

/**
 * Parse an Ola Maps Distance Matrix JSON response into a Map keyed by
 * `pairKey(origin, destination)` → `{ distanceKm, travelMinutes }`.
 *
 * Elements that are missing or do not have status `'OK'` are omitted so
 * callers can fall back to the road estimate (travelBetween) for those legs.
 */
export function parseDistanceMatrixResponse(data, origins, destinations) {
  const matrix = new Map();
  const rows = Array.isArray(data?.rows) ? data.rows : [];

  rows.forEach((row, originIndex) => {
    const origin = origins[originIndex];
    if (!origin || !isValidCoordinate(origin.latitude, origin.longitude)) return;

    const elements = Array.isArray(row?.elements) ? row.elements : [];
    elements.forEach((element, destIndex) => {
      const destination = destinations[destIndex];
      if (!destination || !isValidCoordinate(destination.latitude, destination.longitude)) return;

      if (element?.status && element.status !== 'OK') return;

      const distanceMeters = extractMetric(element?.distance);
      const durationSeconds = extractMetric(element?.duration);

      if (distanceMeters === null || durationSeconds === null) return;

      matrix.set(pairKey(origin, destination), {
        distanceKm: distanceMeters / 1000,
        travelMinutes: durationSeconds / 60
      });
    });
  });

  return matrix;
}

/**
 * Deduplicate coordinates inside Ola Maps' service area (others are dropped)
 * while preserving order, optionally capped at `limit` unique points so the
 * matrix stays bounded.
 */
export function uniqueValidPoints(points, limit = Infinity) {
  const seen = new Set();
  const result = [];

  for (const point of points) {
    if (!isInServiceArea(point)) continue;
    const key = coordinateKey(point);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ latitude: point.latitude, longitude: point.longitude });
    if (result.length >= limit) break;
  }

  return result;
}

/**
 * Split an origins × destinations matrix into requests Ola Maps accepts, each
 * with at most `maxPairs` origin–destination pairs. Returns a list of
 * `{ origins, destinations }`; together they cover every pair exactly once.
 *
 * Example: 16 origins × 15 destinations (240 pairs) becomes 6 requests of
 * 3 origins × 15 destinations (the last one has 1 origin).
 */
export function splitMatrix(origins, destinations, maxPairs = MAX_PAIRS_PER_REQUEST) {
  if (origins.length === 0 || destinations.length === 0) return [];

  // Send as many destinations per request as allowed, then as many origins
  // as still fit alongside them.
  const destinationsPerRequest = Math.min(destinations.length, maxPairs);
  const originsPerRequest = Math.max(1, Math.floor(maxPairs / destinationsPerRequest));
  const requests = [];

  for (let o = 0; o < origins.length; o += originsPerRequest) {
    for (let d = 0; d < destinations.length; d += destinationsPerRequest) {
      requests.push({
        origins: origins.slice(o, o + originsPerRequest),
        destinations: destinations.slice(d, d + destinationsPerRequest)
      });
    }
  }

  return requests;
}

/**
 * Requests for a technician's plan. Search orders need the full matrix;
 * a fixed ticket order consumes only direct labels and consecutive legs.
 * Cover those exact legs with rectangles (at most 7 × 7), choosing fewer
 * HTTP calls first, then fewer pairs. Small lists retain the single full
 * request instead of fanning each sparse leg out into its own call.
 * Point limits match the existing full matrix in either strategy.
 */
export function routeMatrixRequests(origin, jobs, end = null, { orderedJobs = null, maxStops = 15 } = {}) {
  if (!origin || !Array.isArray(jobs) || jobs.length === 0) return [];
  const stops = uniqueValidPoints(jobs, maxStops);
  if (!stops.length) return [];
  const origins = uniqueValidPoints([origin, ...stops], maxStops + 1);
  const destinations = uniqueValidPoints(end ? [...stops, end] : stops, maxStops + 1);
  const full = splitMatrix(origins, destinations);
  if (!Array.isArray(orderedJobs)) return full;

  const fromKeys = new Set(origins.map(coordinateKey));
  const toKeys = new Set(destinations.map(coordinateKey));
  const direct = isInServiceArea(origin) ? splitMatrix([origin], stops) : [];
  const coveredDirect = new Set(stops.map(stop => pairKey(origin, stop)));
  const legs = new Map();
  const add = (from, to) => {
    if (!isInServiceArea(from) || !isInServiceArea(to) || !fromKeys.has(coordinateKey(from)) || !toKeys.has(coordinateKey(to))) return;
    const key = pairKey(from, to);
    if (!direct.length || !coveredDirect.has(key)) legs.set(key, { from, to });
  };
  let previous = origin;
  for (const job of orderedJobs) {
    // A missing pin does not move the travel chain. Outside-area pins do,
    // exactly as travelPlan does, but their unavailable legs stay absent.
    if (!job || !isValidCoordinate(job.latitude, job.longitude)) continue;
    add(previous, job);
    previous = job;
  }
  if (end) add(previous, end);

  const sparse = [...direct], pairs = [...legs.values()];
  const side = Math.floor(Math.sqrt(MAX_PAIRS_PER_REQUEST));
  for (let i = 0; i < pairs.length; i += side) {
    const chunk = pairs.slice(i, i + side);
    sparse.push(...splitMatrix(uniqueValidPoints(chunk.map(p => p.from)), uniqueValidPoints(chunk.map(p => p.to))));
  }
  const pairCount = requests => requests.reduce((sum, r) => sum + r.origins.length * r.destinations.length, 0);
  return sparse.length < full.length || (sparse.length === full.length && pairCount(sparse) < pairCount(full)) ? sparse : full;
}

/**
 * Group `{ from, to }` pairs by their starting point, so each starting point
 * can be sent to Ola Maps as one origin with all its destinations. Pairs with
 * a point outside Ola Maps' service area are skipped and repeated
 * destinations are sent once.
 * Returns a list of `{ origin, destinations }`.
 */
export function groupPairsByOrigin(pairs) {
  const groups = new Map();

  for (const { from, to } of pairs) {
    if (!isInServiceArea(from) || !isInServiceArea(to)) continue;

    const key = coordinateKey(from);
    if (!groups.has(key)) {
      groups.set(key, { origin: { latitude: from.latitude, longitude: from.longitude }, destinations: [] });
    }
    groups.get(key).destinations.push(to);
  }

  return [...groups.values()].map((group) => ({
    origin: group.origin,
    destinations: uniqueValidPoints(group.destinations)
  }));
}

/**
 * Group `{ from, to }` pairs by their end point: one request per
 * destination, every origin bound for it together. Fewer requests than
 * grouping by origin when many technicians are measured to a few visits
 * (the manager page: each visit's nearest technicians). Pairs outside the
 * service area are skipped, as in groupPairsByOrigin.
 */
export function groupPairsByDestination(pairs) {
  const groups = new Map();

  for (const { from, to } of pairs) {
    if (!isInServiceArea(from) || !isInServiceArea(to)) continue;

    const key = coordinateKey(to);
    if (!groups.has(key)) {
      groups.set(key, { destination: { latitude: to.latitude, longitude: to.longitude }, origins: [] });
    }
    groups.get(key).origins.push(from);
  }

  return [...groups.values()].map((group) => ({
    destination: group.destination,
    origins: uniqueValidPoints(group.origins)
  }));
}
