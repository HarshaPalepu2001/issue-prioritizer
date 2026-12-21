// Turning customer addresses into coordinates (geocoding) with Geoapify, and
// caching the results in Forge Key-Value Storage (KVS) so each address is
// only looked up once.
//
// Storage key: `geo:<issueKey>` →
//   { address, status: 'geocoded' | 'uncertain' | 'no_match', geocoderVersion,
//     updatedAt, and for 'geocoded': source, latitude, longitude,
//     formattedAddress, postcode, confidence, precision; for 'uncertain': pinCode,
//     guessAddress, guessPostcode }
//
// Each address is checked against its PIN code (lib/geocoding.js). Geoapify
// is asked first; Ola Maps too unless Geoapify found the exact building in
// the right PIN code. The most precise match in the PIN code wins. A match
// only in another PIN code is saved as 'uncertain' and its coordinates are
// not used.
//
// The saved point is the customer's location everywhere: distances on the
// queue page and in the technician app, the dispatcher's map link and the
// technician's Navigate button.
// The saved `address` is compared with the ticket's current address, so an
// edited address is geocoded again automatically.
//
// Typical use:
//   const located = await attachLocations(tickets);    // read cache
//   const { tickets: updated } = await geocodePending(located); // fill gaps

import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { requestWithDeadline } from './lib/request.js';
import { GEOCODING_BATCH_SIZE, GEOCODING_COUNTRY } from './config.js';
import { geocodeWithOla } from './ola-maps.js';
import {
  checkHouseNumber,
  checkLandmark,
  chooseLocation,
  extractPinCode,
  parseGeoapifyResult
} from './lib/geocoding.js';

export const WAITING = 'Waiting for geocoding';

// Version of the geocoding rules. Cached results saved under older rules are
// ignored, so those addresses are looked up again. Bump this whenever the
// search changes. 2: search limited to GEOCODING_COUNTRY. 3: match checked
// against the address's PIN code, with Ola Maps as a second opinion. 4: the
// most precise match (building over street over area) in the PIN code wins.
// 5: a building match with a house number the customer did not write is
// street level only. 6: only Ola's top result; landmarks ("Near X") and
// prefixed house numbers ("No.12", "Door No:45") handled. 7: Ola always asked;
// two exact buildings more than 50 m apart → uncertain, no location.
// 8: when the two maps' buildings in the right PIN code disagree, the result
// keeps Geoapify's as a best guess (guessLatitude/Longitude), used as an
// approximate Site Coordinates pin (Harsha, 21 Dec). A match only in another
// PIN code keeps no point. 9: a match nothing checks against a PIN code
// (none on the address or on the match) is precision 'uncertain', an
// approximate pin, never exact (Harsha, 21 Dec).
const GEOCODER_VERSION = 9;

/** Ask Geoapify for an address. Returns its best match (parseGeoapifyResult) or null. */
async function geocodeWithGeoapify(address) {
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
  if (GEOCODING_COUNTRY) {
    url.searchParams.set('filter', `countrycode:${GEOCODING_COUNTRY}`);
  }
  url.searchParams.set('apiKey', apiKey);

  const response = await requestWithDeadline(api.fetch.bind(api), url.toString());

  if (!response.ok) {
    throw new Error(`Geoapify returned ${response.status}: ${await response.text()}`);
  }

  return parseGeoapifyResult(await response.json(), address);
}

/**
 * Find one address, checked against its PIN code (see lib/geocoding.js):
 * Geoapify and Ola Maps both, every time: a PIN-matched exact Geoapify
 * building can still be the wrong building, and only a second map shows it
 * (chooseLocation rule 0). Cost: one Geoapify and one Ola call per new or
 * changed address. Returns the record to save: status
 * 'geocoded', 'uncertain' or 'no_match'.
 */
async function geocodeAddress(address) {
  const pinCode = extractPinCode(address);
  // A "building" match with a house number the customer did not write is
  // the wrong building: it counts as street level only.
  const check = (match) => checkLandmark(address, checkHouseNumber(address, match));
  const geoapify = check(await geocodeWithGeoapify(address));

  const ola = (await geocodeWithOla(address)).map(check);
  return chooseLocation(pinCode, geoapify, ola);
}

function bestPointOf(locationStatus, saved) {
  if (locationStatus === 'Geocoded') {
    return { latitude: saved.latitude, longitude: saved.longitude, precision: saved.precision || 'area' };
  }
  if (saved?.status === 'uncertain' && Number.isFinite(saved.guessLatitude) && Number.isFinite(saved.guessLongitude)) {
    return { latitude: saved.guessLatitude, longitude: saved.guessLongitude, precision: 'uncertain' };
  }
  return null;
}

/** Copy a saved geocoding record onto a ticket. */
function applySaved(ticket, saved) {
  let locationStatus = WAITING;

  if (!ticket.address) {
    locationStatus = 'No address';
  } else if (saved?.status === 'no_match') {
    locationStatus = 'Address not found';
  } else if (saved?.status === 'uncertain' && saved.reason === 'maps-disagree') {
    locationStatus = `Location uncertain: Geoapify and Ola Maps place this address ${saved.apartM} m apart`;
  } else if (saved?.status === 'uncertain') {
    // Found, but only in another PIN code: probably the wrong place, so its
    // coordinates are not used. Say where it landed so someone can fix the
    // address.
    locationStatus = saved.guessPostcode
      ? `Location uncertain: best match is in PIN ${saved.guessPostcode}, not ${saved.pinCode}`
      : `Location uncertain: no match in PIN ${saved.pinCode}`;
  } else if (Number.isFinite(saved?.latitude) && Number.isFinite(saved?.longitude)) {
    locationStatus = 'Geocoded';
  }

  return {
    ...ticket,
    latitude: locationStatus === 'Geocoded' ? saved.latitude : null,
    longitude: locationStatus === 'Geocoded' ? saved.longitude : null,
    formattedAddress: locationStatus === 'Geocoded' ? saved.formattedAddress : null,
    // 'exact', 'street' or 'area': how close the point is to the door.
    locationPrecision: locationStatus === 'Geocoded' ? saved.precision || 'area' : null,
    locationStatus,
    // The best point for Site Coordinates: the geocode, or an uncertain
    // result's best guess (precision 'uncertain'). null when there is none.
    bestPoint: bestPointOf(locationStatus, saved)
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

      // Ignore a cached result for an address that has since been edited, or
      // one saved under older geocoding rules (see GEOCODER_VERSION).
      const current = saved && saved.address === ticket.address && saved.geocoderVersion === GEOCODER_VERSION;
      return applySaved(ticket, current ? saved : null);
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
      const found = await geocodeAddress(ticket.address);
      const record = { address: ticket.address, geocoderVersion: GEOCODER_VERSION, ...found };

      await kvs.set(`geo:${ticket.key}`, { ...record, updatedAt: new Date().toISOString() });
      const updated = applySaved(ticket, record);
      updatedByKey.set(ticket.key, updated);

      results.push(
        found.status === 'geocoded'
          ? {
              issueKey: ticket.key,
              success: true,
              source: found.source,
              latitude: found.latitude,
              longitude: found.longitude,
              formattedAddress: found.formattedAddress,
              confidence: found.confidence,
              precision: found.precision
            }
          : { issueKey: ticket.key, success: false, message: updated.locationStatus }
      );
    } catch (error) {
      console.error(`Geocoding failed for ${ticket.key}:`, error?.message || error);
      results.push({ issueKey: ticket.key, success: false, message: error.message });
      if (error?.code === 'UPSTREAM_TIMEOUT') break;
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
