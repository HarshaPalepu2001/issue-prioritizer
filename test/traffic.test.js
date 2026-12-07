import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addSample,
  describeProfile,
  emptyProfile,
  paceAt,
  samplePace,
  slotOf,
  trafficScale
} from '../src/lib/traffic.js';
import { TRAFFIC_SETTINGS } from '../src/config.js';

const settings = TRAFFIC_SETTINGS;

// Times are written in India Standard Time (UTC+05:30), as the technician
// sees them. 2026-12-03 is a Thursday, 12-05 a Saturday, 12-06 a Sunday.
const ist = (local) => new Date(`${local}+05:30`);

test('slotOf files a moment under its local day type and hour', () => {
  assert.deepEqual(slotOf(ist('2026-12-03T17:40:00'), settings.timeZone), { dayType: 'weekday', hour: 17, key: 'weekday:17' });
  assert.deepEqual(slotOf(ist('2026-12-05T09:05:00'), settings.timeZone), { dayType: 'saturday', hour: 9, key: 'saturday:9' });
  assert.deepEqual(slotOf(ist('2026-12-06T00:10:00'), settings.timeZone), { dayType: 'sunday', hour: 0, key: 'sunday:0' });
  // 23:50 UTC on a Saturday is already Sunday morning in India.
  assert.equal(slotOf(new Date('2026-12-05T23:50:00Z'), settings.timeZone).key, 'sunday:5');
});

test('samplePace is the city-wide minutes per km of usable legs', () => {
  const matrix = new Map([
    ['a', { distanceKm: 10, travelMinutes: 30 }],
    ['b', { distanceKm: 20, travelMinutes: 50 }],
    // Too short to say anything about traffic.
    ['c', { distanceKm: 0.2, travelMinutes: 5 }],
    // Impossible speeds are dropped (here 300 km/h).
    ['d', { distanceKm: 50, travelMinutes: 10 }]
  ]);
  const sample = samplePace(matrix, settings);
  assert.equal(sample.legs, 2);
  assert.equal(sample.km, 30);
  assert.ok(Math.abs(sample.pace - 80 / 30) < 1e-9);

  assert.equal(samplePace(null, settings), null);
  assert.equal(samplePace(new Map([['a', { distanceKm: 1, travelMinutes: 4 }]]), settings), null, 'too little driving');
});

test('addSample keeps a running average per slot and skips samples taken too soon after the last', () => {
  const at = ist('2026-12-03T17:05:00');
  let { profile, changed } = addSample(emptyProfile(), 4, at, settings);
  assert.ok(changed);
  assert.deepEqual(profile.slots['weekday:17'], { pace: 4, samples: 1, lastAt: at.toISOString() });

  // Five minutes later: same slot, ignored (repeat refreshes see the same traffic).
  const soon = addSample(profile, 10, new Date(at.getTime() + 5 * 60000), settings);
  assert.equal(soon.changed, false);
  assert.equal(soon.profile, profile);

  ({ profile } = addSample(profile, 6, new Date(at.getTime() + 15 * 60000), settings));
  assert.equal(profile.slots['weekday:17'].samples, 2);
  assert.equal(profile.slots['weekday:17'].pace, 5);
});

test('addSample stops counting at maxSamplesPerSlot, so old traffic fades out', () => {
  let profile = emptyProfile();
  const start = ist('2026-12-03T09:00:00').getTime();
  // One sample a week, always 9 AM on a weekday.
  for (let week = 0; week < settings.maxSamplesPerSlot + 40; week += 1) {
    profile = addSample(profile, week < settings.maxSamplesPerSlot ? 3 : 6, new Date(start + week * 7 * 86400000), settings).profile;
  }
  const slot = profile.slots['weekday:9'];
  assert.equal(slot.samples, settings.maxSamplesPerSlot);
  // A plain average of all 100 weeks would be 4.2; the moving average has
  // followed the newer, slower traffic past that.
  assert.ok(slot.pace > 4.4, `pace ${slot.pace}`);
});

test('with nothing learned, the usual rush-hour curve still applies', () => {
  const profile = emptyProfile();
  const noon = paceAt(profile, ist('2026-12-03T12:30:00'), settings);
  const evening = paceAt(profile, ist('2026-12-03T18:30:00'), settings);
  const night = paceAt(profile, ist('2026-12-03T02:30:00'), settings);
  assert.ok(evening > noon && noon > night);
  // Sunday evenings are lighter than weekday evenings.
  assert.ok(paceAt(profile, ist('2026-12-06T18:30:00'), settings) < evening);
});

test('paceAt changes smoothly between hours, with no jump on the hour', () => {
  const profile = emptyProfile();
  const before = paceAt(profile, ist('2026-12-03T16:59:00'), settings);
  const after = paceAt(profile, ist('2026-12-03T17:01:00'), settings);
  assert.ok(Math.abs(after - before) < 0.01);
  // Halfway between the middle of 16:00–17:00 and of 17:00–18:00.
  const mid = paceAt(profile, ist('2026-12-03T17:00:00'), settings);
  const at1630 = paceAt(profile, ist('2026-12-03T16:30:00'), settings);
  const at1730 = paceAt(profile, ist('2026-12-03T17:30:00'), settings);
  assert.ok(Math.abs(mid - (at1630 + at1730) / 2) < 1e-9);
});

test('learned traffic outweighs the starting curve as samples build up', () => {
  // The curve says 6 PM is slower than noon. This city is the other way round.
  let profile = emptyProfile();
  const noon = ist('2026-12-03T12:10:00').getTime();
  const six = ist('2026-12-03T18:10:00').getTime();
  for (let day = 0; day < 30; day += 1) {
    profile = addSample(profile, 4, new Date(noon + day * 86400000), settings).profile;
    profile = addSample(profile, 2, new Date(six + day * 86400000), settings).profile;
  }
  const scale = trafficScale(profile, ist('2026-12-03T12:30:00'), settings);
  assert.ok(scale(6 * 60) < 0.7, `6 PM vs noon: ${scale(6 * 60)}`);
});

test('trafficScale is exactly 1 for a drive starting now', () => {
  const scale = trafficScale(emptyProfile(), ist('2026-12-03T12:45:00'), settings);
  assert.equal(scale(0), 1);
  assert.ok(scale(5 * 60) > 1.1, 'leaving at 5:45 PM is slower than leaving at 12:45 PM');
});

test('describeProfile says how much has been learned', () => {
  let profile = emptyProfile();
  assert.deepEqual(describeProfile(profile), { slotsLearned: 0, samples: 0 });
  profile = addSample(profile, 3, ist('2026-12-03T10:00:00'), settings).profile;
  profile = addSample(profile, 3, ist('2026-12-03T11:00:00'), settings).profile;
  assert.deepEqual(describeProfile(profile), { slotsLearned: 2, samples: 2 });
  assert.deepEqual(describeProfile(null), { slotsLearned: 0, samples: 0 });
});
