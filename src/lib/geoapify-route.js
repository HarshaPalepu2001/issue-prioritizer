// Pure helpers for Geoapify's Route Matrix API (https://apidocs.geoapify.com/docs/route-matrix/),
// asked for one road distance outside India. No Forge imports.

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
