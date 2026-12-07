import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCoordinates, parseCoordinates } from '../src/lib/coordinates.js';
import { metresBetween, timeOf } from '../src/lib/visit-rules.js';

const site = { latitude: 12.9784, longitude: 77.6408 };

test('parseCoordinates reads the "lat, lng" field format', () => {
  assert.deepEqual(parseCoordinates('12.978400, 77.640800'), site);
  assert.deepEqual(parseCoordinates(' 12.9784 ,77.6408 '), site);
});

test('parseCoordinates rejects empty and malformed values', () => {
  for (const bad of [null, undefined, 42, '', 'abc', '12.9', '12.9, ', '95, 77', '12, 200', '1, 2, 3', 'NaN, 1']) {
    assert.equal(parseCoordinates(bad), null, `accepted ${bad}`);
  }
});

test('formatCoordinates writes 6 decimals and round-trips', () => {
  assert.equal(formatCoordinates({ latitude: 12.97, longitude: 77.6 }), '12.970000, 77.600000');
  assert.deepEqual(parseCoordinates(formatCoordinates(site)), site);
});

test('metresBetween is exact enough at the 50 m scale', () => {
  assert.equal(metresBetween(site, site), 0);
  // 0.00027° of latitude is about 30 m anywhere on Earth.
  const north = { latitude: site.latitude + 0.00027, longitude: site.longitude };
  assert.ok(Math.abs(metresBetween(site, north) - 30.02) < 0.1);
});

test('timeOf reads Jira date-times with a +0530 offset', () => {
  assert.equal(timeOf('2026-12-03T23:55:00.000+0530'), Date.parse('2026-12-03T18:25:00.000Z'));
  assert.equal(timeOf(''), null);
  assert.equal(timeOf('not a date'), null);
});
