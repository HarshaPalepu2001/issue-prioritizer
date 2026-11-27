// Distance helpers used to put the nearest tickets (or technicians) first.
// Pure functions with no Forge imports, so they can be unit tested with Node.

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
 * Find the closest technician to a point. `technicians` is a list of
 * `{ accountId, displayName, latitude, longitude, ... }`. Returns
 * `{ ...technician, distanceKm }` or null if nobody has a usable location.
 */
export function nearestTechnician(point, technicians) {
  if (!point || !isValidCoordinate(point.latitude, point.longitude)) {
    return null;
  }

  let best = null;

  for (const technician of technicians) {
    if (!isValidCoordinate(technician.latitude, technician.longitude)) {
      continue;
    }

    const distanceKm = haversineKm(point, technician);

    if (!best || distanceKm < best.distanceKm) {
      best = { ...technician, distanceKm };
    }
  }

  if (best) {
    best.distanceKm = Math.round(best.distanceKm * 10) / 10;
  }

  return best;
}
