// Coordinates as visit fields store them: the text "lat, lng" with 6
// decimals (about 0.1 m). Pure functions, no Forge imports.

import { isValidCoordinate } from './distance.js';

/**
 * Reads a "lat, lng" field into { latitude, longitude }. Returns null for an
 * empty or malformed value, so "not set" and "garbage" are both "unusable".
 */
export function parseCoordinates(text) {
  if (typeof text !== 'string') return null;
  const parts = text.split(',').map((part) => part.trim());
  if (parts.length !== 2 || parts.some((part) => part === '')) return null;

  const latitude = Number(parts[0]);
  const longitude = Number(parts[1]);
  return isValidCoordinate(latitude, longitude) ? { latitude, longitude } : null;
}

/** Writes { latitude, longitude } as "lat, lng" with 6 decimals. */
export function formatCoordinates({ latitude, longitude }) {
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}

/** Keep the usual six places unless they would move a user's point. */
export function preciseCoordinates(point) {
  const formatted = formatCoordinates(point);
  const rounded = parseCoordinates(formatted);
  if (rounded?.latitude === point.latitude && rounded.longitude === point.longitude) return formatted;
  return [point.latitude, point.longitude].join(', ');
}
