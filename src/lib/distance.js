// Distance helpers used to put the nearest tickets (or technicians) first.
// Pure functions with no Forge imports, so they can be unit tested with Node.

import { pairKey } from './ola-maps.js';
import { ROUTE_SETTINGS } from '../config.js';

const EARTH_RADIUS_KM = 6371;

/** True when the value is a usable latitude/longitude pair. */
export function isValidCoordinate(latitude, longitude) {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/**
 * Straight-line ("as the crow flies") distance in kilometres between two
 * points, using the haversine formula. Road distance will be longer, but the
 * ordering is a good enough guide for picking the next job.
 */
export function haversineKm(from, to) {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;

  const deltaLat = toRadians(to.latitude - from.latitude);
  const deltaLon = toRadians(to.longitude - from.longitude);

  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) *
      Math.cos(toRadians(to.latitude)) *
      Math.sin(deltaLon / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/**
 * Return a new array of tickets, each with a `distanceKm` property, sorted
 * nearest first. Tickets without coordinates get `distanceKm: null` and go to
 * the end, keeping their original order. When `origin` is missing every
 * ticket gets `null` and the order is unchanged.
 */
export function sortByDistance(tickets, origin) {
  const hasOrigin =
    origin && isValidCoordinate(origin.latitude, origin.longitude);

  const withDistance = tickets.map((ticket, index) => {
    const hasTicketLocation = isValidCoordinate(
      ticket.latitude,
      ticket.longitude
    );

    return {
      ticket: {
        ...ticket,
        distanceKm:
          hasOrigin && hasTicketLocation
            ? Math.round(haversineKm(origin, ticket) * 10) / 10
            : null
      },
      index
    };
  });

  withDistance.sort((a, b) => {
    const da = a.ticket.distanceKm;
    const db = b.ticket.distanceKm;

    if (da === null && db === null) return a.index - b.index;
    if (da === null) return 1;
    if (db === null) return -1;
    return da - db || a.index - b.index;
  });

  return withDistance.map((item) => item.ticket);
}

/**
 * The technicians worth asking Ola Maps about for each point: the `perPoint`
 * closest in a straight line. Returns `{ from: technician, to: point }` pairs.
 * Road distance rarely makes a technician who is far away in a straight line
 * the nearest by road, so this keeps Ola Maps requests small without changing
 * the answer in practice.
 */
export function candidatePairs(points, technicians, perPoint) {
  const located = technicians.filter((tech) => isValidCoordinate(tech.latitude, tech.longitude));
  const pairs = [];

  for (const point of points) {
    if (!point || !isValidCoordinate(point.latitude, point.longitude)) continue;

    const closest = located
      .map((tech) => ({ tech, km: haversineKm(tech, point) }))
      .sort((a, b) => a.km - b.km)
      .slice(0, perPoint);

    for (const { tech } of closest) pairs.push({ from: tech, to: point });
  }

  return pairs;
}

/**
 * Distance and drive time from one point to another. Every distance the app
 * shows comes from here, so the queue page and the technician app always give
 * the same numbers for the same two points.
 *
 * Uses the road leg from `travelMatrix` (Ola Maps or Geoapify) when it has
 * one (`byRoad: true`). Otherwise, also where there is no road, an estimate: the straight line stretched by
 * `settings.roadFactor`, driven at `settings.averageSpeedKmh` (`byRoad:
 * false`). Returns unrounded `{ distanceKm, travelMinutes, byRoad }`.
 */
export function travelBetween(from, to, settings = ROUTE_SETTINGS, travelMatrix = null) {
  const roadLeg = travelMatrix?.get(pairKey(from, to)) ?? null;
  if (roadLeg && !roadLeg.noRoad) {
    return { distanceKm: roadLeg.distanceKm, travelMinutes: roadLeg.travelMinutes, byRoad: true };
  }

  const roadKm = haversineKm(from, to) * settings.roadFactor;
  return { distanceKm: roadKm, travelMinutes: (roadKm / settings.averageSpeedKmh) * 60, byRoad: false };
}

/** Round a travelBetween() result for display: 0.1 km and whole minutes. */
export function roundTravel(travel) {
  return {
    distanceKm: Math.round(travel.distanceKm * 10) / 10,
    travelMinutes: Math.round(travel.travelMinutes)
  };
}

/**
 * Find the closest technician to a point. `technicians` is a list of
 * `{ accountId, displayName, latitude, longitude, ... }`.
 *
 * A technician with no road to `point` is left out. When `travelMatrix` has a
 * road leg from at least one technician to `point`, only technicians with a
 * road leg are compared, by road distance. Road and estimated distances are never compared with each
 * other, because the estimate can be shorter and would win unfairly. Without
 * any road leg, the road estimate is used for everyone.
 *
 * Returns `{ ...technician, distanceKm, travelMinutes, byRoad }` (see
 * travelBetween), or null if nobody has a usable location.
 */
export function nearestTechnician(point, technicians, travelMatrix = null, settings = ROUTE_SETTINGS) {
  if (!point || !isValidCoordinate(point.latitude, point.longitude)) {
    return null;
  }

  const candidates = technicians
    .filter((tech) => isValidCoordinate(tech.latitude, tech.longitude) && !travelMatrix?.get(pairKey(tech, point))?.noRoad)
    .map((tech) => ({ tech, travel: travelBetween(tech, point, settings, travelMatrix) }));

  const byRoad = candidates.filter((candidate) => candidate.travel.byRoad);
  const pool = byRoad.length > 0 ? byRoad : candidates;

  let best = null;
  for (const candidate of pool) {
    if (!best || candidate.travel.distanceKm < best.travel.distanceKm) best = candidate;
  }

  return best ? { ...best.tech, ...roundTravel(best.travel), byRoad: best.travel.byRoad } : null;
}
