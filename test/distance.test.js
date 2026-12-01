import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, sortByDistance, nearestTechnician, isValidCoordinate } from '../src/lib/distance.js';
import { ROUTE_SETTINGS } from '../src/config.js';

const bengaluru = { latitude: 12.9716, longitude: 77.5946 };
const mysuru = { latitude: 12.2958, longitude: 76.6394 };
const chennai = { latitude: 13.0827, longitude: 80.2707 };

test('haversineKm gives known city distances', () => {
  assert.equal(haversineKm(bengaluru, bengaluru), 0);
  // Bengaluru → Mysuru is roughly 128 km in a straight line.
  assert.ok(Math.abs(haversineKm(bengaluru, mysuru) - 128) < 3);
});

test('isValidCoordinate rejects out-of-range and non-numbers', () => {
  assert.equal(isValidCoordinate(12, 77), true);
  assert.equal(isValidCoordinate(91, 77), false);
  assert.equal(isValidCoordinate(12, -181), false);
  assert.equal(isValidCoordinate(NaN, 77), false);
  assert.equal(isValidCoordinate(null, 77), false);
});

test('sortByDistance puts nearest first and unlocated tickets last', () => {
  const tickets = [
    { key: 'A', ...chennai },
    { key: 'B', latitude: null, longitude: null },
    { key: 'C', ...mysuru },
    { key: 'D', latitude: null, longitude: null }
  ];

  const sorted = sortByDistance(tickets, bengaluru);

  assert.deepEqual(sorted.map((t) => t.key), ['C', 'A', 'B', 'D']);
  assert.equal(typeof sorted[0].distanceKm, 'number');
  assert.equal(sorted[2].distanceKm, null);
  // Input is not mutated.
  assert.equal(tickets[0].distanceKm, undefined);
});

test('sortByDistance keeps order when there is no origin', () => {
  const tickets = [{ key: 'A', ...chennai }, { key: 'B', ...mysuru }];
  const sorted = sortByDistance(tickets, null);

  assert.deepEqual(sorted.map((t) => t.key), ['A', 'B']);
  assert.equal(sorted[0].distanceKm, null);
});

test('nearestTechnician picks the closest located technician', () => {
  const technicians = [
    { accountId: '1', displayName: 'Far', ...chennai },
    { accountId: '2', displayName: 'No GPS', latitude: undefined, longitude: undefined },
    { accountId: '3', displayName: 'Near', ...mysuru }
  ];

  const nearest = nearestTechnician(bengaluru, technicians);
  assert.equal(nearest.displayName, 'Near');
  // No road distances given: a road estimate, straight line × roadFactor.
  assert.equal(nearest.distanceKm, Math.round(haversineKm(bengaluru, mysuru) * ROUTE_SETTINGS.roadFactor * 10) / 10);
  assert.equal(nearest.byRoad, false);

  assert.equal(nearestTechnician({ latitude: null, longitude: null }, technicians), null);
  assert.equal(nearestTechnician(bengaluru, []), null);
});
