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
  pinStatus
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

test('pinStatus compares digits only and treats a missing side as unknown', () => {
  assert.equal(pinStatus('560008', { postcode: '560 008' }), 'match');
  assert.equal(pinStatus('560008', { postcode: '605005' }), 'mismatch');
  assert.equal(pinStatus('560008', { postcode: null }), 'unknown');
  assert.equal(pinStatus(null, { postcode: '605005' }), 'unknown');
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
    pinCode: '560008',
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

test('a match with no PIN code is used when nothing better is found', () => {
  const noPostcode = { ...olaIndiranagar, postcode: null };
  assert.equal(chooseLocation('560008', puducherry, [noPostcode]).source, 'ola');
  assert.equal(chooseLocation(null, puducherry).source, 'geoapify');
});

test('nothing to check the town against: the match is used, but only as an approximate pin (Harsha, 21 Dec)', () => {
  // TT-5 "Britannia": no PIN code, and both maps find a building of that
  // name in the same place. Britannia has sites all over India, so nothing
  // shows this is the customer's: never exact.
  const britannia = { latitude: 12.958811, longitude: 77.650888, postcode: '560017', precision: 'exact', name: 'Britannia' };
  const chosen = chooseLocation(null, britannia, [{ ...britannia, latitude: 12.95885 }]);
  assert.equal(chosen.status, 'geocoded');
  assert.equal(chosen.latitude, britannia.latitude, 'the point is kept, as the best guess');
  assert.equal(chosen.precision, 'uncertain');
  for (const precision of ['exact', 'street', 'area', undefined]) {
    assert.equal(chooseLocation(null, { ...britannia, precision }).precision, 'uncertain', `no PIN code, map said ${precision}`);
  }
  // The address has a PIN code but the map's match has none: no check either.
  assert.equal(chooseLocation('560008', { ...olaIndiranagar, postcode: null, precision: 'exact' }).precision, 'uncertain');
  // A match confirmed in the PIN code keeps its own precision.
  assert.equal(chooseLocation('560008', { ...olaIndiranagar, precision: 'exact' }).precision, 'exact');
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
    precision: 'area', houseNumber: null, name: null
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
const malnadGeoapify = { latitude: 12.9784, longitude: 77.6595, postcode: '560093', formattedAddress: 'Geoapify building', precision: 'exact' };
const malnadOla = { latitude: 12.9784, longitude: 77.6674, postcode: '560093', formattedAddress: 'Ola building', precision: 'exact' };

test('two exact buildings in the PIN code more than 50 m apart: no location is used', () => {
  const chosen = chooseLocation('560093', malnadGeoapify, [malnadOla]);
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.reason, 'maps-disagree');
  assert.equal(chosen.pinCode, '560093');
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

test('without a PIN code, two exact buildings far apart also disagree', () => {
  const chosen = chooseLocation(null, malnadGeoapify, [{ ...malnadOla, postcode: null }]);
  assert.equal(chosen.status, 'uncertain');
  assert.equal(chosen.reason, 'maps-disagree');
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

test('without a PIN code, Geoapify keeps its place (nothing proves a precise match is in the right town)', () => {
  const geo = { latitude: 12.9, longitude: 77.6, postcode: null, precision: 'street' };
  const olaElsewhere = { latitude: 19.1, longitude: 72.8, postcode: null, precision: 'exact' };
  assert.equal(chooseLocation(null, geo, [olaElsewhere]).source, 'geoapify');
});

test('parsers read the match\'s name', () => {
  assert.equal(parseGeoapifyResult({ results: [{ lat: 1, lon: 2, name: 'Forum Mall' }] }).name, 'Forum Mall');
  const [ola] = parseOlaGeocodeResults({ geocodingResults: [{ name: 'Forum Mall', geometry: { location: { lat: 1, lng: 2 } } }] });
  assert.equal(ola.name, 'Forum Mall');
});
