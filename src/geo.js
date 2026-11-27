// Turning customer addresses into coordinates (geocoding) with Geoapify, and
// caching the results in Forge Key-Value Storage (KVS) so each address is
// only looked up once.
//
// Storage key: `geo:<issueKey>` →
//   { address, status: 'geocoded' | 'no_match', latitude, longitude,
//     formattedAddress, confidence, updatedAt }
// The saved `address` is compared with the ticket's current address, so an
// edited address is geocoded again automatically.
//
// Typical use:
//   const located = await attachLocations(tickets);    // read cache
//   const { tickets: updated } = await geocodePending(located); // fill gaps

import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { GEOCODING_BATCH_SIZE } from './config.js';

export const WAITING = 'Waiting for geocoding';

/** Ask Geoapify for the coordinates of one address. Null when not found. */
async function geocodeAddress(address) {
  // The key is a Forge environment variable:
  //   forge variables set --encrypt GEOAPIFY_API_KEY <key>
  const apiKey = process.env.GEOAPIFY_API_KEY;

  if (!apiKey) {
    throw new Error('GEOAPIFY_API_KEY is missing. Check your Forge environment variables.');
  }

  const url = new URL('https://api.geoapify.com/v1/geocode/search');
  url.searchParams.set('text', address);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  url.searchParams.set('lang', 'en');
  url.searchParams.set('apiKey', apiKey);

  const response = await api.fetch(url.toString());

  if (!response.ok) {
    throw new Error(`Geoapify returned ${response.status}: ${await response.text()}`);
  }

  const data = await response.json();
  const result = data.results?.[0];

  if (!result || !Number.isFinite(Number(result.lat)) || !Number.isFinite(Number(result.lon))) {
    return null;
  }

  return {
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    formattedAddress: result.formatted || address,
    confidence: result.rank?.confidence ?? null
  };
}

/** Copy a saved geocoding record onto a ticket. */
function applySaved(ticket, saved) {
  let locationStatus = WAITING;

  if (!ticket.address) {
    locationStatus = 'No address';
  } else if (saved?.status === 'no_match') {
    locationStatus = 'Address not found';
  } else if (Number.isFinite(saved?.latitude) && Number.isFinite(saved?.longitude)) {
    locationStatus = 'Geocoded';
  }

  return {
    ...ticket,
    latitude: locationStatus === 'Geocoded' ? saved.latitude : null,
    longitude: locationStatus === 'Geocoded' ? saved.longitude : null,
    formattedAddress: locationStatus === 'Geocoded' ? saved.formattedAddress : null,
    locationStatus
  };
}

/**
 * Add the cached coordinates to each ticket: `latitude`, `longitude`,
 * `formattedAddress` and a readable `locationStatus`. Reads run in parallel.
 */
export async function attachLocations(tickets) {
  return Promise.all(
    tickets.map(async (ticket) => {
      const saved = ticket.address ? await kvs.get(`geo:${ticket.key}`) : null;

      // Ignore a cached result for an address that has since been edited.
      return applySaved(ticket, saved && saved.address === ticket.address ? saved : null);
    })
  );
}

/**
 * Geocode up to `batchSize` (default GEOCODING_BATCH_SIZE) tickets that are still waiting (their
 * address is new or changed). Expects tickets from attachLocations().
 * Returns `{ processed, remaining, results, tickets }`, where `tickets` is
 * the input list with the newly geocoded coordinates filled in.
 */
export async function geocodePending(locatedTickets, batchSize = GEOCODING_BATCH_SIZE) {
  const pending = locatedTickets.filter(
    (ticket) => ticket.address && ticket.locationStatus === WAITING
  );
  const batch = pending.slice(0, batchSize);
  const results = [];
  const updatedByKey = new Map();

  // One at a time, to respect Geoapify's rate limit.
  for (const ticket of batch) {
    try {
      const location = await geocodeAddress(ticket.address);
      const record = location
        ? { address: ticket.address, status: 'geocoded', ...location }
        : { address: ticket.address, status: 'no_match' };

      await kvs.set(`geo:${ticket.key}`, { ...record, updatedAt: new Date().toISOString() });
      updatedByKey.set(ticket.key, applySaved(ticket, record));

      results.push(
        location
          ? { issueKey: ticket.key, success: true, ...location }
          : { issueKey: ticket.key, success: false, message: 'No matching address found.' }
      );
    } catch (error) {
      console.error(`Geocoding failed for ${ticket.key}:`, error);
      results.push({ issueKey: ticket.key, success: false, message: error.message });
    }
  }

  return {
    processed: batch.length,
    remaining: Math.max(0, pending.length - batch.length),
    results,
    tickets: locatedTickets.map((ticket) => updatedByKey.get(ticket.key) || ticket)
  };
}

/**
 * Read cached coordinates for tickets and geocode any that are still waiting
 * (up to `batchSize`). Geocoding errors are logged, not thrown, so a
 * Geoapify outage never blocks the job list.
 */
export async function locateTickets(tickets, batchSize = GEOCODING_BATCH_SIZE) {
  const located = await attachLocations(tickets);

  try {
    return (await geocodePending(located, batchSize)).tickets;
  } catch (error) {
    console.error('Geocoding failed:', error);
    return located;
  }
}
