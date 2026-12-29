// Choosing a customer's location from geocoding results, checked against the
// postcode in the address. Pure functions with no Forge imports, so they can
// be unit tested with Node. The API calls themselves are in geo.js (Geoapify)
// and ola-maps.js (Ola Maps).
//
// Why the postcode: geocoders sometimes match an address to a street of the
// same name somewhere else ("100 Feet Road, Indiranagar, Bengaluru 560008"
// matched to "100 Feet Road, Puducherry 605005"). An address almost always
// carries its postcode (in India the 6-digit PIN code), so a match in a
// different postcode is almost certainly the wrong place.
//
// Any country (GW-2, kb5k, 21 Dec: a London address was pinned in Bengaluru
// while the search was India only): Geoapify searches the whole world, the
// space's own country first. The address's postcode is the Indian PIN code
// when there is one, otherwise Geoapify's own reading of the address. A
// match proven in that postcode can be used in any country.
//
// The postcode proves the right area, not the right building: a match can be
// in the right postcode and still be the middle of a long street or of the
// whole locality. So every match also gets a precision:
//   exact   the building, venue or house address itself
//   street  somewhere on the right street
//   area    the locality, postcode or city only
// and 'uncertain' for a best guess nothing confirms (rules 0 and 2).
// The chosen point is used for every distance, the dispatcher's map and the
// technician's Navigate button, so the more exact the better.
//
// The rules (chooseLocation). Exact means within 50 m of the door, so End
// trip's 50 m check is fair; anything less is an approximate pin with no
// distance check; a match not proven in the address's postcode is no pin
// (Harsha, 22 Dec: "less than 50 m mark exact else mark approximate", and
// "Build it" for the rules below, after a live check of 17 addresses).
//   1. Matches in the address's postcode → the most precise one (Geoapify
//      first when equally precise), in any country. A Geoapify building or
//      venue counts as exact only at confidence MIN_EXACT_CONFIDENCE or more
//      (live check: every confidence-1 building was within 47 m; the Empire
//      State Building at 0.675 was 88 m off, Parliament House Canberra at
//      0.7 was 397 m off); below it, it is street level. Ola Maps gives no
//      confidence: in India rule 0 checks it against Geoapify instead.
//   2. The address has no postcode → no pin, "add the postcode" (reason
//      'no-postcode'). Supersedes 21 Dec (TT-5 "Britannia" as an approximate
//      pin): "123 George Street" with no town found a house in Adelaide at
//      confidence 1, 1,154 km from Sydney's.
//   3. A match with no postcode of its own, or only in another postcode →
//      no pin (reasons 'match-no-postcode' and none): the wrong place, not
//      an approximate one (30 Nov, DIST: Bengaluru addresses put in
//      Puducherry and Arkansas; 22 Dec: "Sydney Opera House, Bennelong
//      Point" found only the city, 1,588 m off). The UIs say why.
// Only one Ola result is considered: its highest-ranked one in the postcode. A "building" match is only exact if
// its house number is one the customer wrote (checkHouseNumber) and it is
// not a landmark the customer is merely near (checkLandmark).
//   0. Before all of these: when Geoapify and Ola each give an exact building
//      in the postcode and the two are more than AGREE_WITHIN_M apart, one
//      of them is the wrong building → "uncertain" (reason 'maps-disagree').
//      Geoapify's building is kept as the best guess (guessLatitude/
//      Longitude): an approximate Site Coordinates pin, so End trip has no
//      distance check (Harsha, 21 Dec). TT-1, 20 Dec: Geoapify's
//      PIN-matched building was 863 m off; Ola's was right.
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

/**
 * A postcode as upper-case letters and digits only ("e13 0qu" → "E130QU",
 * "560 008" → "560008"), or null when empty.
 */
export function normalisePostcode(value) {
  const kept = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return kept || null;
}

/**
 * The address's postcode: its Indian PIN code when it has one (the reader
 * proven on Indian addresses), otherwise `parsedPostcode`, Geoapify's own
 * reading of the address (query.parsed.postcode). Normalised, or null.
 */
export function addressPostcode(address, parsedPostcode) {
  return extractPinCode(address) ?? normalisePostcode(parsedPostcode);
}

// A shorter postcode that starts the other one names the same place, if it
// is at least this long: US ZIP+4 "94043-1351" and "94043", UK outward code
// "E13" and "E13 0QU".
const MIN_POSTCODE_PREFIX = 3;

/**
 * Compare a geocoding match with the address's postcode:
 * 'match', 'mismatch', or 'unknown' (no postcode on one side).
 */
export function postcodeStatus(postcode, candidate) {
  const mine = normalisePostcode(postcode);
  const theirs = normalisePostcode(candidate?.postcode);
  if (!mine || !theirs) return 'unknown';
  if (mine === theirs) return 'match';
  const [shorter, longer] = mine.length < theirs.length ? [mine, theirs] : [theirs, mine];
  return shorter.length >= MIN_POSTCODE_PREFIX && longer.startsWith(shorter) ? 'match' : 'mismatch';
}

/**
 * How long to wait for Geoapify: one attempt of up to 18 s, no retry
 * (lib/request.js requestWithDeadline policy). Some addresses take 8-11 s
 * (GW-2, kb5k, 22 Dec: 10.2 and 10.9 s with the US searched first, 8.0 s
 * with no country first), so the default 10 s attempt plus retry never got
 * one; a retry of a slow search is no faster. 18 s stays under the 22 s
 * request budget with room for the Jira read before and the write after.
 */
export const GEOAPIFY_REQUEST_POLICY = Object.freeze({ timeoutMs: 18000, totalTimeoutMs: 18000, retries: 0 });

/**
 * The least Geoapify confidence (rank.confidence, 0..1) at which its
 * building or venue counts as exact: within 50 m in the 22 Dec live check.
 */
export const MIN_EXACT_CONFIDENCE = 0.9;

/** A Geoapify "exact" match below MIN_EXACT_CONFIDENCE (or with none) is street level only. */
function withConfidence(candidate) {
  if (candidate.source !== 'geoapify' || candidate.precision !== 'exact') return candidate;
  const confident = Number.isFinite(candidate.confidence) && candidate.confidence >= MIN_EXACT_CONFIDENCE;
  return confident ? candidate : { ...candidate, precision: 'street' };
}

/** Ola Maps covers India only: ask it for an India space, or a match in India. */
export function shouldAskOla(geoapifyMatch, spaceCountry) {
  return spaceCountry === 'in' || geoapifyMatch?.countryCode === 'in';
}

/**
 * Geoapify's search for one address: the whole world, the space's country
 * first (`bias`, never `filter`). No country → no preference (Geoapify's
 * default would guess one from the caller's IP address). `limit`: how many
 * matches to return; one request whatever the number.
 */
export function buildGeoapifySearchUrl({ address, country, apiKey, limit = 1 }) {
  const url = new URL('https://api.geoapify.com/v1/geocode/search');
  url.searchParams.set('text', address);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('lang', 'en');
  url.searchParams.set('bias', `countrycode:${country || 'none'}`);
  url.searchParams.set('apiKey', apiKey);
  return url.toString();
}

/** Ola Maps' Forward Geocode search for one address (India only). */
export function buildOlaGeocodeUrl({ address, apiKey }) {
  const url = new URL('https://api.olamaps.io/places/v1/geocode');
  url.searchParams.set('address', address);
  url.searchParams.set('language', 'English');
  url.searchParams.set('api_key', apiKey);
  return url.toString();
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

// Words that turn the number before them into a road name in India ("100 Feet
// Road", "12 Main"; abroad "350 Main Street" is a house) and words that make
// the number after them a floor, sector and so on ("Floor 3", "Sector 2").
const NUMBER_NAMES_ROAD = new Set(['feet', 'ft', 'road', 'rd', 'cross', 'main', 'street', 'st', 'lane', 'avenue']);
const NUMBER_IS_NOT_HOUSE = new Set(['floor', 'sector', 'phase', 'stage', 'block', 'tower', 'wing', 'level', 'ward', 'km']);
// "No.12", "H.No.8-2-293", "Door No:45", "Plot No 7", "#12/3" → the number.
const HOUSE_PREFIX = /^(?:h\.?\s*no|door\s*no|plot\s*no|flat\s*no|no|#)[.:#]*/i;

/** The house numbers a customer wrote in their address (normalised). */
function writtenHouseNumbers(address, isAbroad) {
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
      if ((!isAbroad && NUMBER_NAMES_ROAD.has(plainWord(words[i + 1]))) || NUMBER_IS_NOT_HOUSE.has(plainWord(words[i - 1]))) return;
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
  const isAbroad = Boolean(candidate.countryCode) && candidate.countryCode !== 'in';
  return writtenHouseNumbers(address, isAbroad).includes(wanted) ? candidate : { ...candidate, precision: 'street' };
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
    postcode: normalisePostcode(result.postcode),
    countryCode: result.country_code ? String(result.country_code).toLowerCase() : null,
    confidence: result.rank?.confidence ?? null,
    precision: geoapifyPrecision(result),
    houseNumber: result.housenumber ? String(result.housenumber) : null,
    name: result.name || null
  };
}

/**
 * A Geoapify response (format=json): its first match (parseGeoapifyResult)
 * and Geoapify's own reading of the address's postcode.
 */
export function parseGeoapifyResponse(data, address = '') {
  return {
    match: parseGeoapifyResult(data, address),
    parsedPostcode: normalisePostcode(data?.query?.parsed?.postcode)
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
        postcode: normalisePostcode(postal?.long_name ?? postal?.short_name),
        // Ola Maps covers India only.
        countryCode: 'in',
        confidence: null,
        precision: olaPrecision(result),
        houseNumber: leadingHouseNumber(result.formatted_address),
        name: result.name || null
      };
    })
    .filter(Boolean);
}

// ── Fuller evidence, for the Indian two-map check (lib/india-geocoding.js) ──
//
// The parsers above give chooseLocation just enough, and its result is what
// `geo:` records hold, so their shape stays as it is. The two below return
// the same matches with what the maps say about each place added:
//   kind        'building' | 'venue' | 'street' | 'locality' (suburb, village,
//               neighbourhood) | 'city' (a city, town or village the map does
//               not tell apart) | 'area' (postcode, district, state, unknown)
//   street      the road's name, or null
//   localities  suburb, neighbourhood and village names, finest first
//   city, district, state   names, or null

/** The most matches kept from one answer: the worker stores them between attempts. */
export const MAX_EVIDENCE_MATCHES = 5;

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const names = (values) => [...new Set(values.map(text).filter(Boolean))];

function geoapifyKind(result) {
  const type = result?.result_type;
  if (type === 'building') return 'building';
  if (type === 'amenity') return 'venue';
  if (type === 'street') return 'street';
  if (type === 'suburb') return 'locality';
  if (type === 'city') return text(result.village) || text(result.hamlet) ? 'locality' : 'city';
  if (type) return 'area';
  return { exact: 'building', street: 'street' }[geoapifyPrecision(result)] ?? 'area';
}

/**
 * A Geoapify response (format=json) as { matches, parsedPostcode }, each
 * match with the evidence above.
 */
export function parseGeoapifyEvidence(data, address = '') {
  const results = Array.isArray(data?.results) ? data.results.slice(0, MAX_EVIDENCE_MATCHES) : [];
  const matches = results.flatMap((result) => {
    const match = parseGeoapifyResult({ results: [result] }, address);
    if (!match) return [];
    return [{
      ...match,
      kind: geoapifyKind(result),
      street: text(result.street),
      localities: names([result.neighbourhood, result.quarter, result.hamlet, result.village, result.suburb]),
      city: text(result.city) ?? text(result.town),
      district: text(result.state_district) ?? text(result.county),
      state: text(result.state)
    }];
  });
  return { matches, parsedPostcode: parseGeoapifyResponse(data, address).parsedPostcode };
}

const OLA_BUILDING = new Set(['premise', 'subpremise', 'street_address', 'building', 'address']);
const OLA_LOCALITY = /^(?:sublocality(?:_level_\d)?|neighbou?rhood|village|hamlet)$/;

function olaKind(result) {
  const labels = [result?.types, result?.layer].flatMap((list) => (Array.isArray(list) ? list : []))
    .map((label) => String(label).toLowerCase());
  if (labels.some((label) => OLA_BUILDING.has(label))) return 'building';
  if (labels.some((label) => OLA_EXACT.has(label))) return 'venue';
  if (labels.some((label) => OLA_STREET.has(label))) return 'street';
  if (labels.some((label) => OLA_LOCALITY.test(label))) return 'locality';
  if (labels.includes('locality')) return 'city';
  // "Rooftop" alone counts as a building; next to an area label it does not.
  return !labels.length && olaPrecision(result) === 'exact' ? 'building' : 'area';
}

/** An Ola Maps Forward Geocode response as { matches }, each with the evidence above. */
export function parseOlaEvidence(data) {
  const results = Array.isArray(data?.geocodingResults) ? data.geocodingResults.slice(0, MAX_EVIDENCE_MATCHES) : [];
  const matches = results.flatMap((result) => {
    const [match] = parseOlaGeocodeResults({ geocodingResults: [result] });
    if (!match) return [];
    const parts = Array.isArray(result.address_components) ? result.address_components : [];
    const named = (test) => parts
      .filter((part) => Array.isArray(part?.types) && part.types.some((type) => test(String(type).toLowerCase())))
      .map((part) => part.long_name ?? part.short_name);
    const first = (...types) => names(types.flatMap((type) => named((label) => label === type)))[0] ?? null;
    const country = first('country');
    return [{
      ...match,
      // Ola covers India only; believe it when it names another country.
      countryCode: !country || /^(?:in|ind|india|bharat)$/i.test(country) ? 'in' : null,
      kind: olaKind(result),
      street: first('route', 'street'),
      localities: names(named((label) => OLA_LOCALITY.test(label))),
      city: first('locality'),
      district: first('administrative_area_level_2', 'administrative_area_level_3'),
      state: first('administrative_area_level_1')
    }];
  });
  return { matches };
}

/**
 * Apply the rules at the top of this file.
 *   `geoapify`  Geoapify's match (parseGeoapifyResult) or null
 *   `olaMatches` Ola Maps' matches (parseOlaGeocodeResults), may be empty
 * Returns one of:
 *   { status: 'geocoded', source: 'geoapify' | 'ola', latitude, longitude,
 *     formattedAddress, postcode, confidence }
 *   { status: 'uncertain', postcode, guessAddress, guessPostcode }
 *   { status: 'uncertain', reason: 'no-postcode' | 'match-no-postcode', postcode,
 *     guessAddress }
 *   { status: 'no_match' }
 */
export function chooseLocation(postcode, geoapify, olaMatches = []) {
  const status = (candidate) => postcodeStatus(postcode, candidate);
  // One Ola result, by Ola's own ranking: its best in the postcode, else its
  // top one. Lower-ranked results are often nearby landmarks, which must not
  // win just because they are "exact".
  const ola =
    olaMatches.find((match) => status(match) === 'match') ||
    olaMatches.find((match) => status(match) === 'unknown') ||
    olaMatches[0];
  const candidates = [
    ...(geoapify ? [{ ...geoapify, source: 'geoapify' }] : []),
    ...(ola ? [{ ...ola, source: 'ola' }] : [])
  ].map(withConfidence);

  const buildings = candidates.filter((candidate) => candidate.precision === 'exact' && status(candidate) === 'match');
  if (buildings.length === 2 && mapsDisagree(buildings[0], buildings[1])) {
    return {
      status: 'uncertain',
      reason: 'maps-disagree',
      postcode,
      apartM: Math.round(metresBetween(buildings[0], buildings[1])),
      guessAddress: buildings[0].formattedAddress,
      guessPostcode: buildings[0].postcode,
      guessLatitude: buildings[0].latitude,
      guessLongitude: buildings[0].longitude
    };
  }

  const confirmed = mostPrecise(candidates.filter((candidate) => status(candidate) === 'match'));
  if (confirmed) return { status: 'geocoded', ...confirmed };

  if (candidates.length > 0 && !postcode) {
    return { status: 'uncertain', reason: 'no-postcode', postcode: null, guessAddress: candidates[0].formattedAddress };
  }
  const unchecked = candidates.find((candidate) => status(candidate) === 'unknown');
  if (unchecked) {
    return { status: 'uncertain', reason: 'match-no-postcode', postcode, guessAddress: unchecked.formattedAddress };
  }

  if (candidates.length > 0) {
    return {
      status: 'uncertain',
      postcode,
      guessAddress: candidates[0].formattedAddress,
      guessPostcode: candidates[0].postcode
    };
  }

  return { status: 'no_match' };
}

/**
 * Why a saved lookup has no exact location, in words for the queue page,
 * the technician app and the manager page: `saved` is the geo record
 * (chooseLocation's result), `spaceCountry` the space's country. "PIN" in
 * an India space, "postcode" elsewhere. null unless the status is uncertain.
 */
export function locationStatusText(saved, spaceCountry) {
  if (saved?.status !== 'uncertain') return null;
  if (saved.reason === 'maps-disagree') {
    return `Location uncertain: Geoapify and Ola Maps place this address ${saved.apartM} m apart`;
  }
  const word = spaceCountry === 'in' ? 'PIN' : 'postcode';
  if (saved.reason === 'no-postcode') {
    return `Location uncertain: add the ${spaceCountry === 'in' ? 'PIN code' : 'postcode'} to the address`;
  }
  if (saved.reason === 'match-no-postcode') {
    return `Location uncertain: no exact match in ${word} ${saved.postcode}; give the full street address`;
  }
  // Found, but only in another postcode: probably the wrong place, so its
  // coordinates are not used. Say where it landed so someone can fix the
  // address.
  return saved.guessPostcode
    ? `Location uncertain: best match is in ${word} ${saved.guessPostcode}, not ${saved.postcode}`
    : `Location uncertain: no match in ${word} ${saved.postcode}`;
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

/** Great-circle metres between two { latitude, longitude } points, unrounded. */
export function metresBetween(a, b) {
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
