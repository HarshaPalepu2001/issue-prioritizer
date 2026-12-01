import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseLocation,
  extractPinCode,
  geoapifyIsConfirmed,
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

test('a Geoapify match in the right PIN code is used without asking Ola', () => {
  const geoapify = { ...olaIndiranagar, confidence: 0.9 };
  assert.equal(geoapifyIsConfirmed('560008', geoapify), true);
  assert.deepEqual(chooseLocation('560008', geoapify), { status: 'geocoded', source: 'geoapify', ...geoapify });
});

test('a Geoapify match in another PIN code is replaced by Ola\'s match in the right one', () => {
  assert.equal(geoapifyIsConfirmed('560008', puducherry), false);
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
});

test('a match with no PIN code is used when nothing better is found', () => {
  const noPostcode = { ...olaIndiranagar, postcode: null };
  assert.equal(chooseLocation('560008', puducherry, [noPostcode]).source, 'ola');
  // Addresses without a PIN code take Geoapify's match as before.
  assert.equal(geoapifyIsConfirmed(null, puducherry), true);
  assert.equal(chooseLocation(null, puducherry).source, 'geoapify');
});

test('no match anywhere is not found', () => {
  assert.deepEqual(chooseLocation('560008', null, []), { status: 'no_match' });
});

test('parseGeoapifyResult reads the first result', () => {
  const data = {
    results: [{ lat: 12.97, lon: 77.64, formatted: 'Indiranagar', postcode: '560008', rank: { confidence: 0.8 } }]
  };
  assert.deepEqual(parseGeoapifyResult(data), {
    latitude: 12.97, longitude: 77.64, formattedAddress: 'Indiranagar', postcode: '560008', confidence: 0.8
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
      confidence: null
    }
  ]);
  assert.deepEqual(parseOlaGeocodeResults({ status: 'zero_results' }), []);
});
