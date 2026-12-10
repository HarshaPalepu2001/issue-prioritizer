import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paceAt, trafficScale, emptyProfile, DAY_TYPES } from '../src/lib/traffic.js';
import { planJobs } from '../src/lib/job-order.js';
import { TRAFFIC_SETTINGS, ROUTE_SETTINGS } from '../src/config.js';

function learnedProfile() {
  return { slots: Object.fromEntries(DAY_TYPES.flatMap((day, d) => Array.from({ length: 24 }, (_, hour) =>
    [`${day}:${hour}`, { pace: 1 + ((hour * 7 + d * 3) % 19) / 4, samples: hour + 1 }]))), updatedAt: null };
}
const referenceScale = (profile, now, settings) => {
  const currentPace = paceAt(profile, now, settings);
  return m => m > 0 ? paceAt(profile, new Date(now.getTime() + m * 60000), settings) / currentPace : 1;
};

test('planning traffic reuses existing minute-slot values instead of reformatting every search edge', () => {
  const realFormat = Intl.DateTimeFormat.prototype.formatToParts;
  let conversions = 0;
  Intl.DateTimeFormat.prototype.formatToParts = function (...args) { conversions++; return realFormat.apply(this, args); };
  try {
    const now = new Date('2026-12-10T04:30:12.345Z');
    const scale = trafficScale(emptyProfile(), now, TRAFFIC_SETTINGS);
    for (let i = 0; i < 20000; i++) scale(30 + (i % 900) / 100);
    assert.ok(conversions < 200, `${conversions} time-zone conversions for only ten existing model slots`);
  } finally { Intl.DateTimeFormat.prototype.formatToParts = realFormat; }
});

test('optimized traffic is identical at minute/hour/day/weekend and DST boundaries', () => {
  const moments = [
    ['Asia/Kolkata', '2026-12-04T18:29:59.995Z'],
    ['Asia/Kathmandu', '2026-12-04T18:14:59.995Z'],
    ['America/New_York', '2026-11-01T05:59:59.995Z'],
    ['America/New_York', '2026-03-08T06:59:59.995Z'],
    ['Australia/Lord_Howe', '2026-10-03T15:29:59.995Z'],
    ['UTC', '2026-12-06T23:59:59.995Z'],
    ['Asia/Kolkata', '1900-12-06T23:59:05.995Z'],
    ['Africa/Monrovia', '1970-12-06T23:59:05.995Z']
  ];
  for (const [timeZone, iso] of moments) for (const profile of [emptyProfile(), learnedProfile()]) {
    const now = new Date(iso), settings = { ...TRAFFIC_SETTINGS, timeZone };
    const actual = trafficScale(profile, now, settings), expected = referenceScale(profile, now, settings);
    for (const minutes of [-5, 0, NaN, .00001, .0001, .01, .99, 1, 1.001, 29.999, 30, 30.01, 59.999, 60, 90, 1440, 4320]) {
      assert.equal(actual(minutes), expected(minutes), `${timeZone} ${iso} at +${minutes}m`);
    }
    // Query out of order and multiple instants in the same existing slot.
    for (let i = 120; i > 0; i--) for (const fraction of [.003, .4, .8, .997]) {
      assert.equal(actual(i + fraction), expected(i + fraction), `${timeZone} +${i + fraction}m`);
    }
  }
});

test('exact twelve-stop plan and all arrival values match the original traffic evaluator', () => {
  const now = new Date('2026-12-10T04:30:00Z'), origin = { latitude: 12.97, longitude: 77.6 };
  const jobs = Array.from({ length: 12 }, (_, i) => ({ key: `TEST-${i}`, latitude: 12.9 + i * .007, longitude: 77.56 + ((i * 7) % 11) * .005, slas: [] }));
  const profile = learnedProfile();
  const options = { jobs, order: 'best', technician: origin, settings: ROUTE_SETTINGS, now };
  assert.deepEqual(planJobs({ ...options, traffic: trafficScale(profile, now, TRAFFIC_SETTINGS) }),
    planJobs({ ...options, traffic: referenceScale(profile, now, TRAFFIC_SETTINGS) }));
});
