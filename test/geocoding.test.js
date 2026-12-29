import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseLocation,
  extractPinCode,
  mapsDisagree,
  geoapifyPrecision,
  checkHouseNumber,
  checkLandmark,
  olaPrecision,
  parseGeoapifyResult,
  parseOlaGeocodeResults,
  postcodeStatus,
  normalisePostcode,
  addressPostcode,
  parseGeoapifyResponse,
  buildGeoapifySearchUrl,
  shouldAskOla,
  locationStatusText
} from '../src/lib/geocoding.js';

// Addresses and wrong matches seen on the DIST project.
const indiranagar =
  'CareFirst Family Clinic, No. 12, 1st Floor, 100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560008';
const puducherry = {
  latitude: 11.94, longitude: 79.79, formattedAddress: '12/2, 100 Feet Road, Kaveri Nagar, Oulgaret - 605005, PY, India',
  postcode: '605005', confidence: 0.6
};
const olaIndiranagar = {
  latitude: 12.9719, longitude: 77.6412, formattedAddress: '100 Feet Road, Indiranagar, Bengaluru 560008',
  postcode: '560008', confidence: null
};

test('extractPinCode finds the 6-digit PIN code, ignoring flat and house numbers', () => {
  assert.equal(extractPinCode(indiranagar), '560008');
  assert.equal(extractPinCode('Flat C-1104, Sobha Dream Acres, Bengaluru 560087'), '560087');
  assert.equal(extractPinCode('House No. 118, 4th Cross, Bengaluru - 560 032'), '560032');
  assert.equal(extractPinCode('Plot 123456, Area 560058'), '560058'); // last one wins
  assert.equal(extractPinCode('12 MG Road, Bengaluru'), null);
  assert.equal(extractPinCode('Phone 9876543210'), null); // 10 digits is not a PIN code
  assert.equal(extractPinCode('Code 012345'), null); // PIN codes never start with 0
  assert.equal(extractPinCode(null), null);
});

test('postcodeStatus compares postcodes and treats a missing side as unknown', () => {
  assert.equal(postcodeStatus('560008', { postcode: '560 008' }), 'match');
  assert.equal(postcodeStatus('560008', { postcode: '605005' }), 'mismatch');
  assert.equal(postcodeStatus('560008', { postcode: null }), 'unknown');
  assert.equal(postcodeStatus(null, { postcode: '605005' }), 'unknown');
});

test('an exact Geoapify match in the right PIN code is used when Ola finds nothing', () => {
  const geoapify = { ...olaIndiranagar, confidence: 0.9, precision: 'exact' };
  assert.deepEqual(chooseLocation('560008', geoapify), { status: 'geocoded', source: 'geoapify', ...geoapify });
});

test('a Geoapify match in another PIN code is replaced by Ola\'s match in the right one', () => {
  const chosen = chooseLocation('560008', puducherry, [{ ...puducherry, postcode: '605005' }, olaIndiranagar]);
  assert.equal(chosen.status, 'geocoded');
  assert.equal(chosen.source, 'ola');
  assert.equal(chosen.postcode, '560008');
  assert.equal(chosen.latitude, 12.9719);
});

test('when every match is in another PIN code the location is uncertain', () => {
  const chosen = chooseLocation('560008', puducherry, [{ ...olaIndiranagar, postcode: '560038' }]);
  assert.deepEqual(chosen, {
    status: 'uncertain',
    postcode: '560008',
    guessAddress: puducherry.formattedAddress,
    guessPostcode: '605005'
  });
  // No point: a match only in another PIN code is the wrong place (30 Nov,
  // DIST: Bengaluru addresses put in Puducherry and Arkansas), not an
  // approximate pin (Harsha, 21 Dec: "right PIN code").
  assert.equal(chosen.guessLatitude, undefined);
  assert.equal(chosen.guessLongitude, undefined);
});

test('the two maps\' buildings far apart in the right PIN code keep a best guess; in another PIN code they do not count', () => {
  const inPin = chooseLocation('560093', malnadGeoapify, [malnadOla]);
  assert.equal(inPin.guessLatitude, malnadGeoapify.latitude);
  const elsewhere = chooseLocation('560093', { ...malnadGeoapify, postcode: '605005' }, [{ ...malnadOla, postcode: '605005' }]);
  assert.equal(elsewhere.status, 'uncertain');
  assert.equal(elsewhere.reason, undefined, 'not a disagreement: both are in another PIN code');
  assert.equal(elsewhere.guessLatitude, undefined, 'no pin in another PIN code');
});

test('a match with no postcode is never used: no pin (Harsha, 22 Dec)', () => {
  const noPostcode = { ...olaIndiranagar, postcode: null };
  const chosen = chooseLocation('560008', puducherry, [noPostcode]);
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.latitude, undefined);
  assert.equal(chosen.guessLatitude, undefined);
  assert.equal(chooseLocation(null, puducherry).status, 'uncertain');
});

test('nothing to check the town against: no pin, the address needs its postcode (Harsha, 22 Dec; supersedes 21 Dec)', () => {
  // TT-5 "Britannia": no PIN code. Live check 22 Dec: "123 George Street"
  // with no town found a house in Adelaide at confidence 1, 1,154 km from
  // Sydney's. Nothing shows such a match is the customer's.
  const britannia = { latitude: 12.958811, longitude: 77.650888, postcode: '560017', precision: 'exact', confidence: 1, name: 'Britannia' };
  for (const precision of ['exact', 'street', 'area', undefined]) {
    const chosen = chooseLocation(null, { ...britannia, precision }, [{ ...britannia, latitude: 12.95885 }]);
    assert.equal(chosen.status, 'uncertain', `no PIN code, map said ${precision}`);
    assert.equal(chosen.reason, 'no-postcode');
    assert.equal(chosen.latitude, undefined);
    assert.equal(chosen.guessLatitude, undefined);
  }
  // The address has a PIN code but the map's match has none (Sydney Opera
  // House, Bennelong Point → the city only, 1,588 m off): no pin either.
  const cityOnly = chooseLocation('2000', { latitude: -33.8698, longitude: 151.2083, postcode: null, precision: 'area', confidence: 0.25 }, [], 'au');
  assert.equal(cityOnly.status, 'uncertain');
  assert.equal(cityOnly.reason, 'match-no-postcode');
  assert.equal(cityOnly.latitude, undefined);
  // A match confirmed in the PIN code keeps its own precision.
  assert.equal(chooseLocation('560008', { ...olaIndiranagar, precision: 'exact', confidence: 1 }).precision, 'exact');
});

test('no match anywhere is not found', () => {
  assert.deepEqual(chooseLocation('560008', null, []), { status: 'no_match' });
});

test('parseGeoapifyResult reads the first result', () => {
  const data = {
    results: [{ lat: 12.97, lon: 77.64, formatted: 'Indiranagar', postcode: '560008', rank: { confidence: 0.8 } }]
  };
  assert.deepEqual(parseGeoapifyResult(data), {
    latitude: 12.97, longitude: 77.64, formattedAddress: 'Indiranagar', postcode: '560008', confidence: 0.8,
    countryCode: null, precision: 'area', houseNumber: null, name: null
  });
  assert.equal(parseGeoapifyResult({ results: [] }), null);
  assert.equal(parseGeoapifyResult({ results: [{ lat: null, lon: 77 }] }), null);
});

test('parseOlaGeocodeResults reads location and postal_code from Ola\'s documented shape', () => {
  const data = {
    status: 'ok',
    geocodingResults: [
      {
        formatted_address: 'Mumbai, Mumbai Suburban, Maharashtra, India',
        name: 'Mumbai',
        geometry: { location: { lng: 72.873658, lat: 19.115354 } },
        address_components: [
          { types: ['country'], long_name: 'India' },
          { types: ['postal_code'], short_name: '400059', long_name: '400059' }
        ]
      },
      { formatted_address: 'No geometry' }
    ]
  };

  assert.deepEqual(parseOlaGeocodeResults(data), [
    {
      latitude: 19.115354,
      longitude: 72.873658,
      formattedAddress: 'Mumbai, Mumbai Suburban, Maharashtra, India',
      postcode: '400059',
      countryCode: 'in',
      confidence: null,
      precision: 'area',
      houseNumber: null,
      name: 'Mumbai'
    }
  ]);
  assert.deepEqual(parseOlaGeocodeResults({ status: 'zero_results' }), []);
});

// ── Precision: how close the match is to the customer's door ──────────────

test('geoapifyPrecision reads result_type first, then match_type', () => {
  assert.equal(geoapifyPrecision({ result_type: 'building' }), 'exact');
  assert.equal(geoapifyPrecision({ result_type: 'amenity' }), 'exact');
  assert.equal(geoapifyPrecision({ result_type: 'street', rank: { match_type: 'full_match' } }), 'street');
  assert.equal(geoapifyPrecision({ result_type: 'suburb' }), 'area');
  assert.equal(geoapifyPrecision({ result_type: 'postcode' }), 'area');
  assert.equal(geoapifyPrecision({ rank: { match_type: 'match_by_building' } }), 'exact');
  assert.equal(geoapifyPrecision({ rank: { match_type: 'match_by_street' } }), 'street');
  assert.equal(geoapifyPrecision({ rank: { match_type: 'match_by_postcode' } }), 'area');
  assert.equal(geoapifyPrecision({}), 'area');
});

test('olaPrecision reads types, layer and location_type', () => {
  assert.equal(olaPrecision({ types: ['premise'] }), 'exact');
  assert.equal(olaPrecision({ types: ['establishment', 'point_of_interest'] }), 'exact');
  assert.equal(olaPrecision({ types: ['street_address'] }), 'exact');
  assert.equal(olaPrecision({ geometry: { location_type: 'ROOFTOP' } }), 'exact');
  assert.equal(olaPrecision({ layer: ['venue'] }), 'exact');
  assert.equal(olaPrecision({ types: ['route'] }), 'street');
  assert.equal(olaPrecision({ layer: ['street'] }), 'street');
  assert.equal(olaPrecision({ types: ['sublocality', 'political'] }), 'area');
  assert.equal(olaPrecision({}), 'area');
});

test('parsers attach precision', () => {
  const geo = parseGeoapifyResult({
    results: [{ lat: 12.9, lon: 77.6, postcode: '560102', result_type: 'street', rank: { confidence: 1 } }]
  });
  assert.equal(geo.precision, 'street');

  const [ola] = parseOlaGeocodeResults({
    geocodingResults: [{ types: ['premise'], geometry: { location: { lat: 12.9, lng: 77.6 } } }]
  });
  assert.equal(ola.precision, 'exact');
});

test('chooseLocation prefers the most precise match inside the PIN code', () => {
  const street = { latitude: 12.91, longitude: 77.64, postcode: '560102', formattedAddress: '20th Main Road', precision: 'street' };
  const building = { latitude: 12.912, longitude: 77.641, postcode: '560102', formattedAddress: 'Akarsh Apartment', precision: 'exact' };
  const area = { latitude: 12.90, longitude: 77.65, postcode: '560102', formattedAddress: 'HSR Layout', precision: 'area' };

  const chosen = chooseLocation('560102', street, [building, area]);
  assert.equal(chosen.source, 'ola');
  assert.equal(chosen.precision, 'exact');
  assert.equal(chosen.formattedAddress, 'Akarsh Apartment');

  // Equal precision: Geoapify keeps its place.
  assert.equal(chooseLocation('560102', street, [{ ...street, latitude: 1 }]).source, 'geoapify');
});

test('chooseLocation never trades the PIN code for precision', () => {
  const inPin = { latitude: 12.9, longitude: 77.6, postcode: '560087', precision: 'area' };
  const otherPin = { latitude: 13.0, longitude: 77.7, postcode: '560037', precision: 'exact' };
  const chosen = chooseLocation('560087', inPin, [otherPin]);
  assert.equal(chosen.postcode, '560087');
  assert.equal(chosen.precision, 'area');
});

// Seen 20 Dec on TT-1: Geoapify placed "Malnad Towers, Byrasandra, C.V. Raman
// Nagar, Bengaluru 560093" on a building 863 m from the real one, exact and in
// the PIN code; Ola's building was 39 m from the real one.
const malnadGeoapify = { latitude: 12.9784, longitude: 77.6595, postcode: '560093', formattedAddress: 'Geoapify building', precision: 'exact', confidence: 1 };
const malnadOla = { latitude: 12.9784, longitude: 77.6674, postcode: '560093', formattedAddress: 'Ola building', precision: 'exact' };

test('two exact buildings in the PIN code more than 50 m apart: no location is used', () => {
  const chosen = chooseLocation('560093', malnadGeoapify, [malnadOla]);
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.reason, 'maps-disagree');
  assert.equal(chosen.postcode, '560093');
  assert.ok(chosen.apartM > 800 && chosen.apartM < 900, `apartM ${chosen.apartM}`);
  assert.equal(chosen.latitude, undefined);
  // The best guess is kept as an approximate pin (Harsha, 21 Dec): Geoapify's, as everywhere else.
  assert.equal(chosen.guessLatitude, malnadGeoapify.latitude);
  assert.equal(chosen.guessLongitude, malnadGeoapify.longitude);
});

test('two exact buildings within 50 m agree: Geoapify is used as before', () => {
  const near = { ...malnadOla, latitude: malnadGeoapify.latitude + 0.0003, longitude: malnadGeoapify.longitude }; // ~33 m
  const chosen = chooseLocation('560093', malnadGeoapify, [near]);
  assert.equal(chosen.status, 'geocoded');
  assert.equal(chosen.source, 'geoapify');
});

test('the 50 m boundary: 50 m apart agrees, just over disagrees', () => {
  const at = (metres) => ({ ...malnadOla, latitude: malnadGeoapify.latitude + metres / 111195, longitude: malnadGeoapify.longitude });
  assert.equal(mapsDisagree(malnadGeoapify, at(49.9)), false);
  assert.equal(mapsDisagree(malnadGeoapify, at(50.5)), true);
});

test('disagreement needs two exact buildings, both in the PIN code', () => {
  // A street or area point can be anywhere along the street or locality: no proof of a wrong building.
  assert.equal(chooseLocation('560093', malnadGeoapify, [{ ...malnadOla, precision: 'street' }]).source, 'geoapify');
  assert.equal(chooseLocation('560093', { ...malnadGeoapify, precision: 'street' }, [malnadOla]).source, 'ola');
  // Ola's building in another PIN code does not count against Geoapify's.
  assert.equal(chooseLocation('560093', malnadGeoapify, [{ ...malnadOla, postcode: '560075' }]).source, 'geoapify');
  // Missing or invalid points never count as a disagreement.
  assert.equal(mapsDisagree(malnadGeoapify, null), false);
  assert.equal(mapsDisagree(malnadGeoapify, { ...malnadOla, latitude: NaN }), false);
});

test('without a postcode, two buildings far apart give no pin either', () => {
  const chosen = chooseLocation(null, malnadGeoapify, [{ ...malnadOla, postcode: null }]);
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.guessLatitude, undefined);
});

test('a match with a house number the customer did not write is not exact', () => {
  const dist9 = 'Plot No. 2012, 1st Floor, 100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560038';
  const wrongHouse = { precision: 'exact', houseNumber: '773', formattedAddress: '773, 100 Feet Road, Domlur' };
  assert.equal(checkHouseNumber(dist9, wrongHouse).precision, 'street');

  // The same number written differently still agrees.
  const dist8 = 'No. 481-B, IV Phase, Peenya Industrial Area, Bengaluru, Karnataka 560058';
  assert.equal(checkHouseNumber(dist8, { precision: 'exact', houseNumber: '#481-B' }).precision, 'exact');
  const dist7 = 'Embassy Haven, 400/4, 15th Cross, RT Nagar 2nd Block, Bengaluru 560032';
  assert.equal(checkHouseNumber(dist7, { precision: 'exact', houseNumber: '400/4' }).precision, 'exact');

  // No house number on the match: nothing to contradict.
  assert.equal(checkHouseNumber(dist9, { precision: 'exact', houseNumber: null }).precision, 'exact');
  // Never upgrades, and leaves street/area alone.
  assert.equal(checkHouseNumber(dist9, { precision: 'area', houseNumber: '773' }).precision, 'area');
  assert.equal(checkHouseNumber(dist9, null), null);
});

test('parsers read the match\'s house number', () => {
  const geo = parseGeoapifyResult({ results: [{ lat: 12.9, lon: 77.6, housenumber: '773', result_type: 'building' }] });
  assert.equal(geo.houseNumber, '773');
  const [ola] = parseOlaGeocodeResults({
    geocodingResults: [{ formatted_address: '#481-B, IV Phase, Peenya', geometry: { location: { lat: 13, lng: 77.5 } } }]
  });
  assert.equal(ola.houseNumber, '481-B');
  const [olaNoNumber] = parseOlaGeocodeResults({
    geocodingResults: [{ formatted_address: 'Sobha Dream Acres, Panathur Main Rd', geometry: { location: { lat: 13, lng: 77.5 } } }]
  });
  assert.equal(olaNoNumber.houseNumber, null);
  const olaHouse = (formatted) => parseOlaGeocodeResults({ geocodingResults: [{ formatted_address: formatted, geometry: { location: { lat: 13, lng: 77.5 } } }] })[0].houseNumber;
  assert.equal(olaHouse('C-1104, Prestige Shantiniketan'), 'C-1104');
  assert.equal(olaHouse('560038, Indiranagar'), null);
});

// ── Review fixes ─────────────────────────────────────────────────────────

test('house numbers written with No./H.No./Door No:/Plot No prefixes still agree', () => {
  const ok = (address, houseNumber) => checkHouseNumber(address, { precision: 'exact', houseNumber }).precision;
  assert.equal(ok('No.12, 3rd Cross, Indiranagar, Bengaluru 560038', '12'), 'exact');
  assert.equal(ok('H.No.8-2-293/82/A, Road No. 36, Jubilee Hills, Hyderabad 500033', '8-2-293/82/A'), 'exact');
  assert.equal(ok('Door No:45, Anna Salai, Chennai 600002', '45'), 'exact');
  assert.equal(ok('Plot No. 2012, 1st Floor, 100 Feet Road, Bengaluru 560038', '2012'), 'exact');
  assert.equal(ok('Flat C-1104, Sobha Dream Acres, Bengaluru 560087', 'C-1104'), 'exact');
  assert.equal(ok('#12/3, 5th Main, Bengaluru 560001', '12/3'), 'exact');
});

test('road names, floors, sectors and the PIN code are not house numbers', () => {
  const ok = (address, houseNumber) => checkHouseNumber(address, { precision: 'exact', houseNumber }).precision;
  const dist9 = 'Plot No. 2012, 1st Floor, 100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560038';
  assert.equal(ok(dist9, '100'), 'street');
  assert.equal(ok(dist9, '560038'), 'street');
  assert.equal(ok('Floor 3, Tower B, Sector 2, Noida 201301', '3'), 'street');
  assert.equal(ok('Floor 3, Tower B, Sector 2, Noida 201301', '2'), 'street');
});

test('abroad, a number before Main, Cross, St or Lane is the house number', () => {
  const at = (address, houseNumber, countryCode) => checkHouseNumber(address, { precision: 'exact', houseNumber, countryCode }).precision;
  // SJT-5, 30 Dec: 3 m from Google's pin, yet approximate.
  assert.equal(at('1639A Main North Rd, Salisbury East SA 5109, Australia', '1639A', 'au'), 'exact');
  assert.equal(at('350 Main Street, Springfield, MA 01105, USA', '350', 'us'), 'exact');
  assert.equal(at('100 St Kilda Rd, Southbank VIC 3006, Australia', '100', 'au'), 'exact');
  assert.equal(at('12 Cross Street, London N1 2BA, UK', '12', 'gb'), 'exact');
  assert.equal(at('20 Lane Cove Rd, Ryde NSW 2112, Australia', '20', 'au'), 'exact');
  // Singapore's postcodes look like Indian PIN codes.
  assert.equal(at('10 Cross Street, Singapore 238801', '10', 'sg'), 'exact');

  // Still the wrong building, or a floor.
  assert.equal(at('350 Main Street, Springfield, MA 01105, USA', '352', 'us'), 'street');
  assert.equal(at('Level 5, 100 St Kilda Rd, Southbank VIC 3006, Australia', '5', 'au'), 'street');
  // In India the number names the road.
  assert.equal(at('Plot No. 2012, 100 Feet Road, Bengaluru 560038', '100', 'in'), 'street');
  assert.equal(at('Plot No. 7, 12 Main, Bengaluru 560038', '12', 'in'), 'street');
});

test('a landmark the customer is only near is not their exact address', () => {
  const near = 'No. 5, 2nd Cross, Near Forum Mall, Koramangala, Bengaluru 560095';
  const mall = { precision: 'exact', name: 'Forum Mall', houseNumber: null };
  assert.equal(checkLandmark(near, mall).precision, 'street');
  assert.equal(checkLandmark('Opp. Sony World Signal, Koramangala 560095', { precision: 'exact', name: 'Sony World' }).precision, 'street');

  // The customer's own building is still exact, even if a landmark is also named.
  const own = 'SOBHA Dream Acres, Panathur Main Road, near Balagere Junction, Bengaluru 560087';
  assert.equal(checkLandmark(own, { precision: 'exact', name: 'Sobha Dream Acres' }).precision, 'exact');
  // No landmark words: unchanged.
  assert.equal(checkLandmark('Block D3, Embassy Manyata, Bengaluru 560045', { precision: 'exact', name: "Lola's" }).precision, 'exact');
  assert.equal(checkLandmark(near, null), null);
});

test('only Ola\'s highest-ranked match in the PIN code counts, so a lower-ranked landmark cannot win', () => {
  const street = { latitude: 12.93, longitude: 77.62, postcode: '560095', precision: 'street' };
  const olaTop = { latitude: 12.931, longitude: 77.621, postcode: '560095', precision: 'street' };
  const olaThirdPoi = { latitude: 12.94, longitude: 77.61, postcode: '560095', precision: 'exact' };
  const chosen = chooseLocation('560095', street, [olaTop, { ...olaTop, latitude: 1 }, olaThirdPoi]);
  assert.equal(chosen.source, 'geoapify');
  assert.equal(chosen.precision, 'street');
});

test('without a postcode, neither map\'s match is used', () => {
  const geo = { latitude: 12.9, longitude: 77.6, postcode: null, precision: 'street' };
  const olaElsewhere = { latitude: 19.1, longitude: 72.8, postcode: null, precision: 'exact' };
  const chosen = chooseLocation(null, geo, [olaElsewhere]);
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.latitude, undefined);
});

test('parsers read the match\'s name', () => {
  assert.equal(parseGeoapifyResult({ results: [{ lat: 1, lon: 2, name: 'Forum Mall' }] }).name, 'Forum Mall');
  const [ola] = parseOlaGeocodeResults({ geocodingResults: [{ name: 'Forum Mall', geometry: { location: { lat: 1, lng: 2 } } }] });
  assert.equal(ola.name, 'Forum Mall');
});

// Addresses in any country (GW-2, kb5k, 21 Dec: a London address was pinned
// in Bengaluru because the search was India only).
const london = '245 Plashet Road, London E13 0QU';
const londonBuilding = {
  latitude: 51.536, longitude: 0.04, formattedAddress: '245 Plashet Road, London E13 0QU, United Kingdom',
  postcode: 'E130QU', confidence: 0.9, precision: 'exact', countryCode: 'gb'
};

test('normalisePostcode keeps letters and digits, upper case', () => {
  assert.equal(normalisePostcode('e13 0qu'), 'E130QU');
  assert.equal(normalisePostcode('560 008'), '560008');
  assert.equal(normalisePostcode('94043-1351'), '940431351');
  assert.equal(normalisePostcode(''), null);
  assert.equal(normalisePostcode(null), null);
});

test('postcodeStatus: same postcode however written, ZIP+4 and outward codes match', () => {
  assert.equal(postcodeStatus('E130QU', { postcode: 'E13 0QU' }), 'match');
  assert.equal(postcodeStatus('E130QU', { postcode: 'e13 0qu' }), 'match');
  assert.equal(postcodeStatus('94043', { postcode: '94043-1351' }), 'match');
  assert.equal(postcodeStatus('E13', { postcode: 'E130QU' }), 'match');
  assert.equal(postcodeStatus('E1', { postcode: 'E130QU' }), 'mismatch', 'a prefix shorter than 3 proves nothing');
  assert.equal(postcodeStatus('560008', { postcode: '605005' }), 'mismatch');
  assert.equal(postcodeStatus('E130QU', { postcode: null }), 'unknown');
  assert.equal(postcodeStatus(null, { postcode: 'E130QU' }), 'unknown');
});

test('addressPostcode: the Indian PIN code first, then the map\'s own reading of the address', () => {
  assert.equal(addressPostcode(indiranagar, null), '560008');
  assert.equal(addressPostcode(indiranagar, '999999'), '560008');
  assert.equal(addressPostcode(london, 'e13 0qu'), 'E130QU');
  assert.equal(addressPostcode('Britannia', null), null);
});

test('parseGeoapifyResponse reads the match, its country and Geoapify\'s parse of the postcode', () => {
  const data = {
    query: { text: london, parsed: { housenumber: '245', street: 'plashet road', postcode: 'e13 0qu', city: 'london', expected_type: 'building' } },
    results: [{ lat: 51.536, lon: 0.04, formatted: 'x', postcode: 'E13 0QU', country_code: 'gb', result_type: 'building' }]
  };
  const { match, parsedPostcode } = parseGeoapifyResponse(data, london);
  assert.equal(parsedPostcode, 'E130QU');
  assert.equal(match.countryCode, 'gb');
  assert.equal(match.postcode, 'E130QU');
  assert.deepEqual(parseGeoapifyResponse({ results: [] }, london), { match: null, parsedPostcode: null });
});

test('the search prefers the space\'s country but is never limited to it', () => {
  const url = new URL(buildGeoapifySearchUrl({ address: london, country: 'us', apiKey: 'k' }));
  assert.equal(url.origin + url.pathname, 'https://api.geoapify.com/v1/geocode/search');
  assert.equal(url.searchParams.get('text'), london);
  assert.equal(url.searchParams.get('bias'), 'countrycode:us');
  assert.equal(url.searchParams.get('filter'), null);
  assert.equal(url.searchParams.get('limit'), '1');
  assert.equal(url.searchParams.get('apiKey'), 'k');
  // No country: no preference at all (Geoapify's default guesses from the caller's IP).
  assert.equal(new URL(buildGeoapifySearchUrl({ address: london, country: null, apiKey: 'k' })).searchParams.get('bias'), 'countrycode:none');
});

test('Ola Maps (India only) is asked for an India space, or a match in India', () => {
  assert.equal(shouldAskOla({ countryCode: 'gb' }, 'us'), false);
  assert.equal(shouldAskOla({ countryCode: 'in' }, 'us'), true);
  assert.equal(shouldAskOla(null, 'in'), true);
  assert.equal(shouldAskOla(null, 'us'), false);
  assert.equal(shouldAskOla({ countryCode: 'us' }, 'in'), true, 'an India space always asks Ola, as before');
});

test('GW-2: a London address with its postcode gets the London building, in a US space', () => {
  const chosen = chooseLocation('E130QU', londonBuilding, [], 'us');
  assert.equal(chosen.status, 'geocoded');
  assert.equal(chosen.precision, 'exact');
  assert.equal(chosen.latitude, 51.536);
});

test('a PIN code with a match abroad in another postcode: no point (30 Nov, Bengaluru put in Arkansas)', () => {
  const arkansas = { latitude: 34.74, longitude: -92.28, formattedAddress: '100 Feet Rd, AR', postcode: '72201', precision: 'exact', countryCode: 'us' };
  const chosen = chooseLocation('560008', arkansas, [], 'in');
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.latitude, undefined);
  assert.equal(chosen.guessLatitude, undefined);
});

test('no postcode and a match abroad: no point, and the record says to add the postcode', () => {
  const chosen = chooseLocation(null, { ...londonBuilding, postcode: null }, [], 'in');
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.reason, 'no-postcode');
  assert.equal(chosen.latitude, undefined);
  assert.equal(chosen.guessLatitude, undefined);
});

test('no postcode and a match in the space\'s own country: still no pin (Harsha, 22 Dec)', () => {
  const chosen = chooseLocation(null, { ...londonBuilding, postcode: null, countryCode: 'in' }, [], 'in');
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.reason, 'no-postcode');
});

test('exact only for a confident building: below 0.9 the pin is approximate (live check 22 Dec)', () => {
  // Empire State Building, "20 W 34th St, New York, NY 10001": building,
  // confidence 0.675, 88 m from the building. Parliament House Canberra:
  // venue, 0.7, 397 m. Every confidence-1 building was within 47 m.
  const empire = { latitude: 40.7491205, longitude: -73.986136, postcode: '10001', precision: 'exact', confidence: 0.675, countryCode: 'us' };
  const low = chooseLocation('10001', empire, [], 'us');
  assert.equal(low.status, 'geocoded');
  assert.equal(low.precision, 'street', 'approximate: End trip is not held to 50 m');
  assert.equal(low.latitude, 40.7491205);
  assert.equal(chooseLocation('10001', { ...empire, confidence: 0.9 }, [], 'us').precision, 'exact', '0.9 is enough');
  assert.equal(chooseLocation('10001', { ...empire, confidence: 0.89 }, [], 'us').precision, 'street');
  assert.equal(chooseLocation('10001', { ...empire, confidence: null }, [], 'us').precision, 'street', 'no confidence: not exact (fail closed)');
  assert.equal(chooseLocation('10001', { ...empire, precision: 'street', confidence: 1 }, [], 'us').precision, 'street');
  // Ola Maps gives no confidence; India keeps its two-map check (rule 0).
  assert.equal(chooseLocation('560008', null, [{ ...olaIndiranagar, precision: 'exact' }], 'in').precision, 'exact');
});

test('a low-confidence Geoapify building does not count as a building against Ola\'s', () => {
  // Rule 0 compares two exact buildings; Geoapify's at 0.6 is street level, so Ola's building wins.
  const chosen = chooseLocation('560093', { ...malnadGeoapify, confidence: 0.6 }, [malnadOla], 'in');
  assert.equal(chosen.status, 'geocoded');
  assert.equal(chosen.source, 'ola');
  assert.equal(chosen.precision, 'exact');
});

test('locationStatusText says PIN in India and postcode elsewhere', () => {
  assert.equal(locationStatusText({ status: 'uncertain', postcode: '560008', guessPostcode: '605005' }, 'in'),
    'Location uncertain: best match is in PIN 605005, not 560008');
  assert.equal(locationStatusText({ status: 'uncertain', postcode: 'E130QU', guessPostcode: 'E61AA' }, 'gb'),
    'Location uncertain: best match is in postcode E61AA, not E130QU');
  assert.equal(locationStatusText({ status: 'uncertain', postcode: '560008' }, 'in'),
    'Location uncertain: no match in PIN 560008');
  assert.equal(locationStatusText({ status: 'uncertain', reason: 'maps-disagree', apartM: 120 }, 'in'),
    'Location uncertain: Geoapify and Ola Maps place this address 120 m apart');
  assert.equal(locationStatusText({ status: 'geocoded' }, 'in'), null);
  assert.equal(locationStatusText(null, 'in'), null);
});

test('no pin for want of a postcode: the status says what to add', () => {
  assert.equal(locationStatusText({ status: 'uncertain', reason: 'no-postcode' }, 'in'),
    'Location uncertain: add the PIN code to the address');
  assert.equal(locationStatusText({ status: 'uncertain', reason: 'no-postcode' }, 'au'),
    'Location uncertain: add the postcode to the address');
  assert.equal(locationStatusText({ status: 'uncertain', reason: 'match-no-postcode', postcode: '2000' }, 'au'),
    'Location uncertain: no exact match in postcode 2000; give the full street address');
});

// Geoapify can take 8-11 s on one address (GW-2, kb5k, 22 Dec: 10.2 and
// 10.9 s with the US searched first). One attempt of up to 18 s, no retry.
import { GEOAPIFY_REQUEST_POLICY } from '../src/lib/geocoding.js';
import { requestWithDeadline } from '../src/lib/request.js';

// Let the request start (its timers are set after a few promise steps), then move the fake clock.
async function advance(t, ms) {
  for (let i = 0; i < 50; i++) await Promise.resolve();
  t.mock.timers.tick(ms);
}

function slowGeoapify(t, ms) {
  let calls = 0;
  const fetchFn = () => {
    calls++;
    return new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 200, headers: new Map(), json: async () => ({ results: [] }) }), ms));
  };
  return { fetchFn, calls: () => calls };
}

test('Geoapify: an 11 s answer is used (the default 10 s attempt would give up)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const slow = slowGeoapify(t, 11000);
  const pending = requestWithDeadline(slow.fetchFn, 'https://fixture', {}, GEOAPIFY_REQUEST_POLICY);
  await advance(t, 11000);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(slow.calls(), 1);
});

test('Geoapify: no answer in 18 s fails after one attempt, no retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const slow = slowGeoapify(t, 30000);
  const pending = requestWithDeadline(slow.fetchFn, 'https://fixture', {}, GEOAPIFY_REQUEST_POLICY);
  const outcome = assert.rejects(pending, (error) => error.code === 'UPSTREAM_TIMEOUT');
  await advance(t, 18000);
  await outcome;
  assert.equal(slow.calls(), 1);
});

// ── Fuller evidence for the Indian two-map check ─────────────────────────
import { parseGeoapifyEvidence, parseOlaEvidence, MAX_EVIDENCE_MATCHES } from '../src/lib/geocoding.js';

test('parseGeoapifyEvidence adds street, places and kind to the same match', () => {
  const result = {
    lat: 12.5, lon: 77.5, formatted: 'Sample Residency, 12 Example Road, Demo Nagar, Testpur - 560999', postcode: '560 999', country_code: 'in',
    result_type: 'building', name: 'Sample Residency', housenumber: '12', street: 'Example Road', suburb: 'Demo Nagar', neighbourhood: 'Demo Layout',
    city: 'Testpur', state_district: 'Testing District', county: 'Demo Taluk', state: 'Karnataka', rank: { confidence: 0.95 }
  };
  const data = { query: { parsed: { postcode: '560999' } }, results: [result] };
  const { matches, parsedPostcode } = parseGeoapifyEvidence(data, 'x');
  assert.equal(parsedPostcode, '560999');
  assert.deepEqual(matches, [{
    ...parseGeoapifyResult(data, 'x'),
    kind: 'building', street: 'Example Road', localities: ['Demo Layout', 'Demo Nagar'], city: 'Testpur', district: 'Testing District', state: 'Karnataka'
  }]);
  const kind = (extra) => parseGeoapifyEvidence({ results: [{ lat: 12.5, lon: 77.5, ...extra }] }).matches[0].kind;
  assert.equal(kind({ result_type: 'amenity' }), 'venue');
  assert.equal(kind({ result_type: 'street' }), 'street');
  assert.equal(kind({ result_type: 'suburb' }), 'locality');
  assert.equal(kind({ result_type: 'city', city: 'Testpur' }), 'city');
  assert.equal(kind({ result_type: 'city', village: 'Kallpur' }), 'locality');
  for (const type of ['postcode', 'district', 'county', 'state', 'country', 'unknown']) assert.equal(kind({ result_type: type }), 'area', type);
  assert.equal(kind({ rank: { match_type: 'match_by_building' } }), 'building');
  assert.equal(kind({}), 'area');
  assert.deepEqual(parseGeoapifyEvidence({ results: [{ lat: 'x', lon: 77 }] }), { matches: [], parsedPostcode: null });
  assert.deepEqual(parseGeoapifyEvidence(null), { matches: [], parsedPostcode: null });
});

test('parseOlaEvidence adds the same from address_components, and believes another country', () => {
  const part = (type, long_name) => ({ types: [type], long_name, short_name: long_name });
  const result = {
    formatted_address: '12, Example Road, Demo Nagar, Testpur, Karnataka, 560999', name: 'Sample Residency', types: ['premise'],
    geometry: { location: { lat: 12.5, lng: 77.5 } },
    address_components: [part('route', 'Example Road'), part('neighborhood', 'Demo Layout'), part('sublocality', 'Demo Nagar'), part('locality', 'Testpur'),
      part('administrative_area_level_2', 'Testing District'), part('administrative_area_level_1', 'Karnataka'), part('country', 'India'), part('postal_code', '560999')]
  };
  const { matches } = parseOlaEvidence({ geocodingResults: [result] });
  assert.deepEqual(matches, [{
    ...parseOlaGeocodeResults({ geocodingResults: [result] })[0],
    kind: 'building', street: 'Example Road', localities: ['Demo Layout', 'Demo Nagar'], city: 'Testpur', district: 'Testing District', state: 'Karnataka'
  }]);
  const read = (extra) => parseOlaEvidence({ geocodingResults: [{ ...result, ...extra }] }).matches[0];
  assert.equal(read({ types: ['point_of_interest'] }).kind, 'venue');
  assert.equal(read({ types: ['route'] }).kind, 'street');
  assert.equal(read({ types: ['sublocality', 'political'] }).kind, 'locality');
  assert.equal(read({ types: ['locality'] }).kind, 'city');
  assert.equal(read({ types: ['postal_code'] }).kind, 'area');
  assert.equal(read({ types: ['sublocality'], geometry: { location: { lat: 12.5, lng: 77.5 }, location_type: 'ROOFTOP' } }).kind, 'locality');
  assert.equal(read({ types: [], geometry: { location: { lat: 12.5, lng: 77.5 }, location_type: 'ROOFTOP' } }).kind, 'building');
  assert.equal(read({ address_components: [part('country', 'Nepal')] }).countryCode, null);
  assert.equal(read({ address_components: null }).countryCode, 'in');
  const many = parseOlaEvidence({ geocodingResults: Array(20).fill(result) });
  assert.equal(many.matches.length, MAX_EVIDENCE_MATCHES);
  assert.deepEqual(parseOlaEvidence({ status: 'zero_results' }), { matches: [] });
});

test('the older parsers, and so the saved records, are unchanged by the fuller ones', () => {
  const data = { results: [{ lat: 12.5, lon: 77.5, postcode: '560999', result_type: 'building', street: 'Example Road', suburb: 'Demo Nagar', rank: { confidence: 1 } }] };
  const saved = chooseLocation('560999', parseGeoapifyResult(data, 'x'));
  assert.deepEqual(Object.keys(saved).sort(), ['confidence', 'countryCode', 'formattedAddress', 'houseNumber', 'latitude', 'longitude', 'name', 'postcode', 'precision', 'source', 'status']);
});
