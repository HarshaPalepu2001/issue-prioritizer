// Turning customer addresses into coordinates (geocoding) with Geoapify, and
// caching the results in Forge Key-Value Storage (KVS) so each address is
// only looked up once.
//
// Storage key: `geo:<issueKey>` →
//   { address, status: 'geocoded' | 'uncertain' | 'no_match', geocoderVersion,
//     updatedAt, and for 'geocoded': source, latitude, longitude,
//     formattedAddress, postcode, countryCode, confidence, precision; for
//     'uncertain': postcode, reason, guessAddress, guessPostcode }
//
// Each address is checked against its postcode (lib/geocoding.js). Geoapify
// searches the whole world, the space's country first; Ola Maps (India only)
// is asked too for an India space or a match in India. The most precise
// match in the postcode wins; a Geoapify building is exact only at
// confidence 0.9 or more. An address with no postcode, or a match not in
// its postcode, is saved as 'uncertain' and its coordinates are not used.
//
// The saved point is the customer's location everywhere: distances on the
// queue page and in the technician app, the dispatcher's map link and the
// technician's Navigate button.
// The saved `address` is compared with the ticket's current address, so an
// edited address is geocoded again automatically.
//
// Field visits under the two-map check (src/visit-destination.js) never get
// here: they have their pin, or none yet, from there, and `geo:` is neither
// read nor written for them.
//
// Typical use:
//   const located = await attachLocations(tickets, { spaces }); // read cache
//   const { tickets: updated } = await geocodePending(located); // fill gaps

import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { requestWithDeadline } from './lib/request.js';
import { failureLabel } from './lib/safe-error.js';
import { GEOCODING_BATCH_SIZE } from './config.js';
import { geocodeWithOla } from './ola-maps.js';
import { withDestinations } from './visit-destination.js';
import {
  addressPostcode,
  buildGeoapifySearchUrl,
  checkHouseNumber,
  checkLandmark,
  chooseLocation,
  GEOAPIFY_REQUEST_POLICY,
  locationStatusText,
  parseGeoapifyResponse,
  shouldAskOla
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
// approximate pin, never exact (Harsha, 21 Dec). 10: any country — the
// whole world is searched, the space's country first; postcodes of any
// country are checked; a match with no postcode to check counts only in the
// space's country; Ola only for an India space or a match in India (GW-2,
// Harsha, 22 Dec). 11: exact only for a Geoapify building at confidence 0.9
// or more; no pin without a postcode on both sides (Harsha, 22 Dec, after
// the live check).
const GEOCODER_VERSION = 11;

/**
 * An error the queue page and the log may show: our words only. `retryable`:
 * the address and the set-up are fine, so the next run may succeed.
 */
const lookupError = (message, retryable, extra = {}) => Object.assign(new Error(message), { isLookupError: true, retryable }, extra);

/**
 * Ask Geoapify for an address, the space's `country` first.
 * Returns parseGeoapifyResponse: { match, parsedPostcode }. Its errors never
 * hold Geoapify's answer or the URL (it carries the key and the address).
 */
async function geocodeWithGeoapify(address, country) {
  // The key is a Forge environment variable:
  //   forge variables set --encrypt GEOAPIFY_API_KEY <key>
  const apiKey = process.env.GEOAPIFY_API_KEY;

  if (!apiKey) {
    throw lookupError('GEOAPIFY_API_KEY is missing. Check your Forge environment variables.', false);
  }

  const url = buildGeoapifySearchUrl({ address, country, apiKey });
  let response, data;
  try {
    response = await requestWithDeadline(api.fetch.bind(api), url, {}, GEOAPIFY_REQUEST_POLICY);
    data = response.ok ? await response.json() : null;
  } catch (error) {
    const code = ['RATE_LIMITED', 'UPSTREAM_TIMEOUT'].includes(error?.code) ? error.code : undefined;
    throw lookupError(code === 'UPSTREAM_TIMEOUT' ? 'Geoapify did not answer in time.' : 'Geoapify could not be reached.', true, { code });
  }

  if (!response.ok) {
    throw lookupError(`Geoapify returned ${response.status}.`, response.status >= 500, { status: response.status });
  }

  return parseGeoapifyResponse(data, address);
}

/**
 * Find one address, checked against its postcode (see lib/geocoding.js).
 * `country` is the space's country (ISO alpha-2, lower case) or null.
 * Geoapify always; Ola Maps (India only) for an India space or a match in
 * India: a postcode-matched exact building can still be the wrong building,
 * and only a second map shows it (chooseLocation rule 0). Cost: one Geoapify
 * call per new or changed address, plus one Ola call when India is
 * possible. Returns the record to save: status 'geocoded', 'uncertain' or
 * 'no_match'.
 */
async function geocodeAddress(address, country) {
  // A "building" match with a house number the customer did not write is
  // the wrong building: it counts as street level only.
  const check = (match) => checkLandmark(address, checkHouseNumber(address, match));
  const { match, parsedPostcode } = await geocodeWithGeoapify(address, country);
  const geoapify = check(match);
  const postcode = addressPostcode(address, parsedPostcode);

  const ola = shouldAskOla(match, country) ? (await geocodeWithOla(address)).map(check) : [];
  return chooseLocation(postcode, geoapify, ola);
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
  } else if (saved?.status === 'uncertain') {
    locationStatus = locationStatusText(saved, ticket.country);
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

async function readSaved(issueKey) {
  try {
    return await kvs.get(`geo:${issueKey}`);
  } catch (error) {
    throw lookupError('The saved map pins could not be read.', true, { code: error?.code });
  }
}

/** True for a visit whose pin comes from the two-map check, or that nobody could tell apart yet. */
const hasOwnPin = (ticket) => Boolean(ticket.pinPolicy) && ticket.pinPolicy !== 'legacy';

/**
 * Add the cached coordinates to each ticket: `latitude`, `longitude`,
 * `formattedAddress` and a readable `locationStatus`. Reads run in parallel.
 * `spaces`: this site's settings, to tell field visits from plain jobs;
 * `verify` and `written`: see visit-destination.js withDestinations.
 */
export async function attachLocations(tickets, { spaces, verify, written } = {}) {
  return Promise.all(
    (await withDestinations(tickets, spaces, { verify, written })).map(async (ticket) => {
      if (hasOwnPin(ticket)) return ticket;
      const saved = ticket.address ? await readSaved(ticket.key) : null;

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
 *
 * `processed` counts the addresses really asked about: a timeout ends the
 * run, and the ones after it stay in `remaining`. A failed one has
 * `retryable` in its result: true when the next run may find it.
 */
export async function geocodePending(locatedTickets, batchSize = GEOCODING_BATCH_SIZE) {
  const pending = locatedTickets.filter(
    (ticket) => ticket.address && ticket.locationStatus === WAITING && !hasOwnPin(ticket)
  );
  const batch = pending.slice(0, batchSize);
  const results = [];
  const updatedByKey = new Map();

  // One at a time, to respect Geoapify's rate limit.
  for (const ticket of batch) {
    try {
      const found = await geocodeAddress(ticket.address, ticket.country ?? null);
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
      console.error(`Geocoding failed for ${ticket.key}:`, error?.isLookupError ? error.message : failureLabel(error));
      results.push({
        issueKey: ticket.key,
        success: false,
        message: error?.isLookupError ? error.message : 'The map pin could not be saved.',
        retryable: error?.retryable !== false
      });
      if (error?.code === 'UPSTREAM_TIMEOUT') break;
    }
  }

  return {
    processed: results.length,
    remaining: pending.length - results.length,
    results,
    tickets: locatedTickets.map((ticket) => updatedByKey.get(ticket.key) || ticket)
  };
}

/**
 * Read cached coordinates for tickets and geocode any that are still waiting
 * (up to `batchSize`). Geocoding errors are logged, not thrown, so a
 * Geoapify outage never blocks the job list. `pins`: attachLocations's
 * second argument.
 */
export async function locateTickets(tickets, batchSize = GEOCODING_BATCH_SIZE, pins = {}) {
  const located = await attachLocations(tickets, pins);

  try {
    return (await geocodePending(located, batchSize)).tickets;
  } catch (error) {
    console.error('Geocoding failed:', failureLabel(error));
    return located;
  }
}
