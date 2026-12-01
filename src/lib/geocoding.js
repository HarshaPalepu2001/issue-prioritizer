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
// The rules (chooseLocation):
//   1. Geoapify's match is in the address's PIN code → use it.
//   2. Otherwise, an Ola Maps match in that PIN code → use it.
//   3. Otherwise, a match that does not contradict the PIN code (the address
//      has no PIN code, or the match has none) → use it, Geoapify first.
//   4. Otherwise, if there was a match but every one is in another PIN code
//      → "uncertain": no location is used, and the UIs say why.
//   5. No match at all → not found.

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

const isNumber = (value) => Number.isFinite(Number(value)) && value !== null && value !== '';

/**
 * The first result of a Geoapify geocoding response (format=json) as
 * `{ latitude, longitude, formattedAddress, postcode, confidence }`, or null.
 */
export function parseGeoapifyResult(data, address = '') {
  const result = data?.results?.[0];
  if (!result || !isNumber(result.lat) || !isNumber(result.lon)) return null;

  return {
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    formattedAddress: result.formatted || address,
    postcode: digitsOnly(result.postcode),
    confidence: result.rank?.confidence ?? null
  };
}

/**
 * All results of an Ola Maps Forward Geocode response
 * (`/places/v1/geocode`), each as
 * `{ latitude, longitude, formattedAddress, postcode, confidence: null }`.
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
        confidence: null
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
  const candidates = [
    ...(geoapify ? [{ ...geoapify, source: 'geoapify' }] : []),
    ...olaMatches.map((match) => ({ ...match, source: 'ola' }))
  ];

  const confirmed = candidates.find((candidate) => pinStatus(pinCode, candidate) === 'match');
  if (confirmed) return { status: 'geocoded', ...confirmed };

  const notContradicted = candidates.find((candidate) => pinStatus(pinCode, candidate) === 'unknown');
  if (notContradicted) return { status: 'geocoded', ...notContradicted };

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

/**
 * True when Geoapify's match alone is good enough, so Ola Maps need not be
 * asked: it is in the address's PIN code, or the address has no PIN code.
 */
export function geoapifyIsConfirmed(pinCode, geoapify) {
  if (!geoapify) return false;
  return pinCode ? pinStatus(pinCode, geoapify) === 'match' : true;
}
