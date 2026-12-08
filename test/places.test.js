import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dayIn,
  LOCATIONS_PROPERTY,
  locationsValue,
  MAX_LOCATIONS,
  MAX_PLACE_ACCURACY_M,
  readLocations,
  removeLocation,
  roundTripBase,
  roundTripChoice,
  SET_OFF_BASE,
  upsertLocation,
  validateLocationName,
  validatePlacePoint
} from '../src/lib/places.js';

const zone = 'Asia/Kolkata';
const at = '2026-12-08T04:00:00.000Z';
const point = { latitude: 12.9716, longitude: 77.5946, accuracy: 12 };
let counter = 0;
const newId = () => `id${(counter += 1)}`;

test('locations live in one Jira user property', () => {
  assert.equal(LOCATIONS_PROPERTY, 'fieldtrip.savedLocations');
  assert.deepEqual(locationsValue([]), { version: 1, locations: [] });
});

test('a location is saved only from a good GPS reading', () => {
  assert.deepEqual(validatePlacePoint({ latitude: 12.97, longitude: 77.59, accuracy: 14.6 }),
    { ok: true, value: { latitude: 12.97, longitude: 77.59, accuracy: 15 } });
  assert.equal(validatePlacePoint({ latitude: 12.97, longitude: 77.59 }).ok, false);
  assert.equal(validatePlacePoint({ latitude: 95, longitude: 77.59, accuracy: 10 }).ok, false);

  const weak = validatePlacePoint({ latitude: 12.97, longitude: 77.59, accuracy: MAX_PLACE_ACCURACY_M + 30 });
  assert.equal(weak.ok, false);
  assert.match(weak.error, /±130 m/);
});

test('any name works, tidied; empty, too long or control characters do not', () => {
  assert.deepEqual(validateLocationName('  Service   center '), { ok: true, value: 'Service center' });
  assert.deepEqual(validateLocationName('Amma\'s house, Jayanagar'), { ok: true, value: 'Amma\'s house, Jayanagar' });
  assert.equal(validateLocationName('').ok, false);
  assert.equal(validateLocationName('   ').ok, false);
  assert.equal(validateLocationName(42).ok, false);
  assert.equal(validateLocationName('x'.repeat(41)).ok, false);
  assert.equal(validateLocationName('Office\u0000').ok, false);
});

test('saving a new name adds it; saving a name again moves it and keeps its id', () => {
  let saved = upsertLocation([], 'Office', point, at, newId);
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.locations.map((item) => item.name), ['Office']);
  const officeId = saved.saved.id;

  saved = upsertLocation(saved.locations, 'Home', { latitude: 12.91, longitude: 77.64, accuracy: 8 }, at, newId);
  saved = upsertLocation(saved.locations, 'Service center', { latitude: 12.95, longitude: 77.70, accuracy: 9 }, at, newId);
  assert.deepEqual(saved.locations.map((item) => item.name), ['Office', 'Home', 'Service center']);

  // "office" again, from somewhere else: the same location, moved.
  const moved = upsertLocation(saved.locations, 'office', { latitude: 12.98, longitude: 77.64, accuracy: 7 }, '2026-12-09T04:00:00.000Z', newId);
  assert.equal(moved.locations.length, 3);
  assert.equal(moved.saved.id, officeId);
  assert.equal(moved.locations[0].latitude, 12.98);
  assert.equal(moved.locations[0].savedAt, '2026-12-09T04:00:00.000Z');

  assert.deepEqual(removeLocation(moved.locations, officeId).map((item) => item.name), ['Home', 'Service center']);
});

test('the list has a limit; moving a saved name still works when it is full', () => {
  let locations = [];
  for (let i = 0; i < MAX_LOCATIONS; i += 1) locations = upsertLocation(locations, `Place ${i}`, point, at, newId).locations;
  const full = upsertLocation(locations, 'One more', point, at, newId);
  assert.equal(full.ok, false);
  assert.match(full.error, /up to 20/);
  assert.equal(upsertLocation(locations, 'Place 3', point, at, newId).ok, true);
});

test('only well-formed locations are read back from Jira', () => {
  const stored = {
    version: 1,
    locations: [
      { id: 'a', name: 'Office', latitude: 12.97, longitude: 77.59, accuracy: 10, savedAt: at, extra: 'dropped' },
      { id: 'b', name: 'Broken', latitude: 'x', longitude: 77.59 },
      { name: 'No id', latitude: 12.9, longitude: 77.6 },
      null
    ]
  };
  assert.deepEqual(readLocations(stored), [{ id: 'a', name: 'Office', latitude: 12.97, longitude: 77.59, accuracy: 10, savedAt: at }]);
  assert.deepEqual(readLocations(null), []);
  assert.deepEqual(readLocations({ locations: 'nope' }), []);
});

test('a round trip comes back to a saved location for as long as it is saved', () => {
  const now = new Date('2026-12-08T05:00:00Z');
  const locations = [{ id: 'a', name: 'Service center', ...point, savedAt: at }];
  assert.deepEqual(roundTripBase({ base: 'a' }, locations, now, zone),
    { id: 'a', label: 'Service center', latitude: point.latitude, longitude: point.longitude, savedAt: at });
  // Removed, never picked, or unknown: no base.
  assert.equal(roundTripBase({ base: 'a' }, [], now, zone), null);
  assert.equal(roundTripBase(null, locations, now, zone), null);
  assert.equal(roundTripBase({ base: 'zzz' }, locations, now, zone), null);
});

test('"Current location" stays picked, and each new day starts from the first position of that day', () => {
  // Picked at 08:30 in Bengaluru on 8 Dec.
  const picked = { base: SET_OFF_BASE, point: { latitude: 12.961, longitude: 77.6387, accuracy: 9, savedAt: '2026-12-08T03:00:00.000Z' } };

  // Later the same day: the point it was picked at, whatever the position now.
  const sameEvening = new Date('2026-12-08T17:00:00Z'); // 22:30 IST
  const eveningHere = { latitude: 13.0, longitude: 77.7, accuracy: 5, recordedAt: '2026-12-08T16:59:00Z' };
  const evening = roundTripBase(picked, [], sameEvening, zone, eveningHere);
  assert.equal(evening.label, 'Current location');
  assert.equal(evening.latitude, 12.961);
  assert.equal(evening.renewed, undefined);

  // The next morning: the first position recorded that day, to be saved.
  const nextMorning = new Date('2026-12-09T03:30:00Z'); // 09:00 IST on 9 Dec
  const morningHere = { latitude: 12.97, longitude: 77.64, accuracy: 12, recordedAt: '2026-12-09T03:29:30Z' };
  assert.deepEqual(roundTripBase(picked, [], nextMorning, zone, morningHere), {
    id: SET_OFF_BASE, label: 'Current location', latitude: 12.97, longitude: 77.64, accuracy: 12,
    savedAt: '2026-12-09T03:29:30.000Z', renewed: true
  });

  // Not yesterday's last position (a day never ended), and none known yet:
  // it waits, still picked.
  const lastNight = { latitude: 13.0, longitude: 77.7, recordedAt: '2026-12-08T17:00:00Z' };
  assert.equal(roundTripBase(picked, [], nextMorning, zone, lastNight), null);
  assert.equal(roundTripBase(picked, [], nextMorning, zone, null), null);
  assert.equal(roundTripBase(picked, [], nextMorning, zone, { latitude: 12.97, longitude: 77.64 }), null);
  assert.deepEqual(roundTripChoice(picked, []), { id: SET_OFF_BASE, label: 'Current location' });
});

test('a round trip pick stays until the technician changes it', () => {
  const locations = [{ id: 'a', name: 'Office', ...point, savedAt: at }];
  assert.deepEqual(roundTripChoice({ base: 'a' }, locations), { id: 'a', label: 'Office' });
  // Gone only when its location is removed, or nothing was picked.
  assert.equal(roundTripChoice({ base: 'a' }, []), null);
  assert.equal(roundTripChoice(null, locations), null);
  // A saved location is the base on any later day too.
  assert.equal(roundTripBase({ base: 'a' }, locations, new Date('2027-03-01T05:00:00Z'), zone).label, 'Office');
});

test('days are counted where the technicians work', () => {
  assert.equal(dayIn(new Date('2026-12-08T19:00:00Z'), zone), '2026-12-09');
  assert.equal(dayIn(new Date('2026-12-08T19:00:00Z'), 'UTC'), '2026-12-08');
});
