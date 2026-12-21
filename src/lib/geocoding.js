// Choosing a customer's location from geocoding results, checked against the
// PIN code in the address. Pure functions with no Forge imports, so they can
// be unit tested with Node. The API calls themselves are in geo.js (Geoapify)
// and ola-maps.js (Ola Maps).
//
// Why the PIN code: geocoders sometimes match an address to a street of the
// same name somewhere else ("100 Feet Road, Indiranagar, Bengaluru 560008"
// matched to "100 Feet Road, Puducherry 605005"). Indian addresses almost
// always end in a 6-digit PIN code, so a match in a different PIN code is
// almost certainly the wrong place.
//
// The PIN code proves the right area, not the right building: a match can be
// in the right PIN code and still be the middle of a long street or of the
// whole locality. So every match also gets a precision:
//   exact   the building, venue or house address itself
//   street  somewhere on the right street
//   area    the locality, PIN code or city only
// and 'uncertain' for a best guess nothing confirms (rules 0 and 2).
// The chosen point is used for every distance, the dispatcher's map and the
// technician's Navigate button, so the more exact the better.
//
// The rules (chooseLocation):
//   1. Matches in the address's PIN code → the most precise one (Geoapify
//      first when equally precise).
//   2. Otherwise, a match that does not contradict the PIN code (the address
//      has no PIN code, or the match has none) → Geoapify's first, as
//      precision 'uncertain' whatever the map said: nothing shows it is in
//      the right town, so it is an approximate pin at best (Harsha, 21 Dec;
//      TT-5 "Britannia" was taken as an exact building).
// Only one Ola result is considered: its highest-ranked one in the PIN code. A "building" match is only exact if
// its house number is one the customer wrote (checkHouseNumber) and it is
// not a landmark the customer is merely near (checkLandmark).
//   0. Before all of these: when Geoapify and Ola each give an exact building
//      not in another PIN code and the two are more than AGREE_WITHIN_M apart,
//      one of them is the wrong building → "uncertain" (reason
//      'maps-disagree'). Geoapify's building is kept as the best guess
//      (guessLatitude/Longitude): an approximate Site Coordinates pin, so
//      End trip has no distance check (Harsha, 21 Dec). TT-1, 20 Dec:
//      Geoapify's PIN-matched building was 863 m off; Ola's was right.
//   3. Otherwise, if there was a match but every one is in another PIN code
//      → "uncertain" with no point at all: that is the wrong place, not an
//      approximate one (30 Nov, DIST: Bengaluru addresses put in Puducherry
//      and Arkansas; Harsha, 21 Dec: "right PIN code"). The UIs say why.
//   4. No match at all → not found.

/**
 * The 6-digit Indian PIN code in an address, or null. When several 6-digit
 * numbers appear, the last one is used, since the PIN code ends the address.
 * PIN codes never start with 0.
 */
export function extractPinCode(address) {
  if (typeof address !== 'string') return null;
  const matches = address.match(/(?<!\d)[1-9]\d{2}\s?\d{3}(?!\d)/g);
  return matches ? matches[matches.length - 1].replace(/\s/g, '') : null;
}

/** A postcode as digits only ("560 008" → "560008"), or null when empty. */
function digitsOnly(postcode) {
  const digits = String(postcode ?? '').replace(/\D/g, '');
  return digits || null;
}

/**
 * Compare a geocoding match with the address's PIN code:
 * 'match', 'mismatch', or 'unknown' (no PIN code on one side).
 */
export function pinStatus(pinCode, candidate) {
  const postcode = digitsOnly(candidate?.postcode);
  if (!pinCode || !postcode) return 'unknown';
  return postcode === pinCode ? 'match' : 'mismatch';
}

/** How precise a match is: 'exact', 'street' or 'area' (see top of file). */
export const PRECISIONS = ['exact', 'street', 'area'];
const PRECISION_RANK = { exact: 0, street: 1, area: 2 };

/**
 * Precision of a Geoapify result, from its `result_type` (building, amenity,
 * street, suburb, postcode, ...) or, when that is missing, `rank.match_type`.
 */
export function geoapifyPrecision(result) {
  const type = result?.result_type;
  if (type === 'building' || type === 'amenity') return 'exact';
  if (type === 'street') return 'street';
  if (type) return 'area';

  const match = result?.rank?.match_type;
  if (match === 'full_match' || match === 'match_by_building') return 'exact';
  if (match === 'match_by_street') return 'street';
  return 'area';
}

const OLA_EXACT = new Set([
  'premise', 'subpremise', 'establishment', 'point_of_interest', 'street_address',
  'building', 'venue', 'address', 'poi'
]);
const OLA_STREET = new Set(['route', 'street']);

/**
 * Precision of an Ola Maps geocoding result, from its `types`, `layer` and
 * `geometry.location_type` (Ola follows Google's geocoding format; values are
 * compared in lower case).
 */
export function olaPrecision(result) {
  const labels = [
    ...(Array.isArray(result?.types) ? result.types : []),
    ...(Array.isArray(result?.layer) ? result.layer : [])
  ].map((label) => String(label).toLowerCase());

  if (String(result?.geometry?.location_type || '').toLowerCase() === 'rooftop') return 'exact';
  if (labels.some((label) => OLA_EXACT.has(label))) return 'exact';
  if (labels.some((label) => OLA_STREET.has(label))) return 'street';
  return 'area';
}

/** A house number reduced to compare: "#481-B" and "481 b" → "481b". */
function normaliseHouseNumber(value) {
  return String(value ?? '').toLowerCase().replace(/[^0-9a-z/]/g, '');
}

/** The leading house number of a formatted address ("#481-B, IV Phase" → "481-B"), or null. */
function leadingHouseNumber(text) {
  const match = String(text ?? '').match(/^\s*(?:no\.?\s*|#)?([A-Za-z]{0,2}-?\d+[A-Za-z]?(?:\s*[-/]\s*\d*[A-Za-z]?)*)\s*,/i);
  if (!match) return null;
  const value = match[1].replace(/\s/g, '');
  // A leading 6-digit PIN code is not a house number.
  return /^[1-9]\d{5}$/.test(value) ? null : value;
}

// Words that turn the number before them into a road name ("100 Feet Road",
// "5th Main") and words that make the number after them a floor, sector and
// so on rather than a house number ("Floor 3", "Sector 2").
const NUMBER_NAMES_ROAD = new Set(['feet', 'ft', 'road', 'rd', 'cross', 'main', 'street', 'st', 'lane', 'avenue']);
const NUMBER_IS_NOT_HOUSE = new Set(['floor', 'sector', 'phase', 'stage', 'block', 'tower', 'wing', 'level', 'ward', 'km']);
// "No.12", "H.No.8-2-293", "Door No:45", "Plot No 7", "#12/3" → the number.
const HOUSE_PREFIX = /^(?:h\.?\s*no|door\s*no|plot\s*no|flat\s*no|no|#)[.:#]*/i;

/** The house numbers a customer wrote in their address (normalised). */
function writtenHouseNumbers(address) {
  const pinCode = extractPinCode(address);
  // A plain word ("Road", "Floor."), lower case; null for anything with
  // digits ("3rd", "1st"), so ordinals are never read as road words.
  const plainWord = (word) => (/^[a-z.]+$/i.test(word || '') ? word.toLowerCase().replace(/\./g, '') : null);
  const numbers = [];

  // Context words are only looked for within the same comma-separated part.
  for (const part of String(address ?? '').split(',')) {
    const words = part.split(/\s+/).filter(Boolean);
    words.forEach((word, i) => {
      const value = normaliseHouseNumber(word.replace(HOUSE_PREFIX, ''));
      if (!/\d/.test(value) || value === pinCode) return;
      if (NUMBER_NAMES_ROAD.has(plainWord(words[i + 1])) || NUMBER_IS_NOT_HOUSE.has(plainWord(words[i - 1]))) return;
      numbers.push(value);
    });
  }

  return numbers;
}

/**
 * A building match is only exact if its house number is one the customer
 * wrote: "773, 100 Feet Road" is the wrong building for "Plot No. 2012, 100
 * Feet Road", though on the right street. Such a match is downgraded to
 * 'street'. Returns the candidate (a copy when changed).
 */
export function checkHouseNumber(address, candidate) {
  if (!candidate || candidate.precision !== 'exact' || !candidate.houseNumber) return candidate;

  const wanted = normaliseHouseNumber(candidate.houseNumber);
  return writtenHouseNumbers(address).includes(wanted) ? candidate : { ...candidate, precision: 'street' };
}

const LANDMARK_WORDS = /\b(?:near|opp\.?|opposite|behind|beside|next\s+to|adjacent\s+to|close\s+to)\b/i;
const squash = (text) => String(text ?? '').toLowerCase().replace(/[^0-9a-z]/g, '');

/**
 * Indian addresses often name a landmark the customer is only near ("Near
 * Forum Mall"). A geocoder may match the landmark itself, which has no house
 * number to check. A match whose name appears in the address only after
 * near/opposite/behind/... is the landmark, not the customer: it is
 * downgraded to 'street'. Returns the candidate (a copy when changed).
 */
export function checkLandmark(address, candidate) {
  if (!candidate || candidate.precision !== 'exact' || !candidate.name) return candidate;

  const name = squash(candidate.name);
  if (!name) return candidate;

  const parts = String(address ?? '').split(',');
  const named = parts.filter((part) => squash(part).includes(name));
  const onlyAsLandmark = named.length > 0 && named.every((part) => LANDMARK_WORDS.test(part));
  return onlyAsLandmark ? { ...candidate, precision: 'street' } : candidate;
}

const isNumber = (value) => Number.isFinite(Number(value)) && value !== null && value !== '';

/**
 * The first result of a Geoapify geocoding response (format=json) as
 * `{ latitude, longitude, formattedAddress, postcode, confidence, precision }`,
 * or null.
 */
export function parseGeoapifyResult(data, address = '') {
  const result = data?.results?.[0];
  if (!result || !isNumber(result.lat) || !isNumber(result.lon)) return null;

  return {
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    formattedAddress: result.formatted || address,
    postcode: digitsOnly(result.postcode),
    confidence: result.rank?.confidence ?? null,
    precision: geoapifyPrecision(result),
    houseNumber: result.housenumber ? String(result.housenumber) : null,
    name: result.name || null
  };
}

/**
 * All results of an Ola Maps Forward Geocode response
 * (`/places/v1/geocode`), each as
 * `{ latitude, longitude, formattedAddress, postcode, confidence: null, precision }`.
 */
export function parseOlaGeocodeResults(data) {
  const results = Array.isArray(data?.geocodingResults) ? data.geocodingResults : [];

  return results
    .map((result) => {
      const location = result?.geometry?.location;
      if (!location || !isNumber(location.lat) || !isNumber(location.lng)) return null;

      const postal = (result.address_components || []).find((component) =>
        Array.isArray(component?.types) && component.types.includes('postal_code')
      );

      return {
        latitude: Number(location.lat),
        longitude: Number(location.lng),
        formattedAddress: result.formatted_address || result.name || '',
        postcode: digitsOnly(postal?.long_name ?? postal?.short_name),
        confidence: null,
        precision: olaPrecision(result),
        houseNumber: leadingHouseNumber(result.formatted_address),
        name: result.name || null
      };
    })
    .filter(Boolean);
}

/**
 * Apply the rules at the top of this file.
 *   `geoapify`  Geoapify's match (parseGeoapifyResult) or null
 *   `olaMatches` Ola Maps' matches (parseOlaGeocodeResults), may be empty
 * Returns one of:
 *   { status: 'geocoded', source: 'geoapify' | 'ola', latitude, longitude,
 *     formattedAddress, postcode, confidence }
 *   { status: 'uncertain', pinCode, guessAddress, guessPostcode }
 *   { status: 'no_match' }
 */
export function chooseLocation(pinCode, geoapify, olaMatches = []) {
  // One Ola result, by Ola's own ranking: its best in the PIN code, else its
  // top one. Lower-ranked results are often nearby landmarks, which must not
  // win just because they are "exact".
  const ola =
    olaMatches.find((match) => pinStatus(pinCode, match) === 'match') ||
    olaMatches.find((match) => pinStatus(pinCode, match) === 'unknown') ||
    olaMatches[0];
  const candidates = [
    ...(geoapify ? [{ ...geoapify, source: 'geoapify' }] : []),
    ...(ola ? [{ ...ola, source: 'ola' }] : [])
  ];

  const buildings = candidates.filter(
    (candidate) => candidate.precision === 'exact' && pinStatus(pinCode, candidate) !== 'mismatch'
  );
  if (buildings.length === 2 && mapsDisagree(buildings[0], buildings[1])) {
    return {
      status: 'uncertain',
      reason: 'maps-disagree',
      pinCode,
      apartM: Math.round(metresBetween(buildings[0], buildings[1])),
      guessAddress: buildings[0].formattedAddress,
      guessPostcode: buildings[0].postcode,
      guessLatitude: buildings[0].latitude,
      guessLongitude: buildings[0].longitude
    };
  }

  const confirmed = mostPrecise(candidates.filter((candidate) => pinStatus(pinCode, candidate) === 'match'));
  if (confirmed) return { status: 'geocoded', ...confirmed };

  // Nothing proves these are in the right town (no PIN code on the address
  // or on the match), so precision does not reorder them: Geoapify first,
  // as before. And the point is never more than a best guess: "Britannia"
  // alone found a Britannia building, but there are many (Harsha, 21 Dec:
  // no PIN code → an approximate pin at best).
  const notContradicted = candidates.find((candidate) => pinStatus(pinCode, candidate) === 'unknown');
  if (notContradicted) {
    return { status: 'geocoded', ...notContradicted, precision: 'uncertain' };
  }

  if (candidates.length > 0) {
    return {
      status: 'uncertain',
      pinCode,
      guessAddress: candidates[0].formattedAddress,
      guessPostcode: candidates[0].postcode
    };
  }

  return { status: 'no_match' };
}

/** The most precise candidate (the earliest one wins a tie), or null. */
function mostPrecise(candidates) {
  let best = null;
  for (const candidate of candidates) {
    const precision = PRECISION_RANK[candidate.precision] === undefined ? 'area' : candidate.precision;
    if (!best || PRECISION_RANK[precision] < PRECISION_RANK[best.precision]) {
      best = { ...candidate, precision };
    }
  }
  return best;
}

/**
 * Two exact buildings this far apart cannot both be the customer's door.
 * The same 50 m as the default End trip arrival radius (visit-rules.js):
 * agreeing within it, either point lets a technician at the door end the trip.
 */
export const AGREE_WITHIN_M = 50;

const isPoint = (p) => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude);

/** Great-circle metres between two { latitude, longitude } points. */
function metresBetween(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** True when both are valid points more than AGREE_WITHIN_M apart. */
export function mapsDisagree(a, b) {
  if (!isPoint(a) || !isPoint(b)) return false;
  return metresBetween(a, b) > AGREE_WITHIN_M;
}
