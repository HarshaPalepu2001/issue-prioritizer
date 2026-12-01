import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoute } from '../src/lib/route.js';
import { travelBetween } from '../src/lib/distance.js';
import { ROUTE_SETTINGS } from '../src/config.js';

const now = new Date('2026-11-26T08:00:00Z');
const depot = { latitude: 12.9716, longitude: 77.5946 };

// Roughly 1 km, 5 km and 10 km north of the depot.
const near = { key: 'NEAR', priority: 'Medium', latitude: 12.9806, longitude: 77.5946 };
const mid = { key: 'MID', priority: 'Medium', latitude: 13.0166, longitude: 77.5946 };
const far = { key: 'FAR', priority: 'Medium', latitude: 13.0616, longitude: 77.5946 };

test('planRoute visits jobs on a line nearest first with growing ETAs', () => {
  const route = planRoute([far, near, mid], depot, ROUTE_SETTINGS, now);

  assert.deepEqual(route.map((job) => job.key), ['NEAR', 'MID', 'FAR']);
  assert.deepEqual(route.map((job) => job.order), [1, 2, 3]);
  assert.ok(route[0].etaMinutes < route[1].etaMinutes && route[1].etaMinutes < route[2].etaMinutes);
  // The second ETA includes time on site at the first job.
  assert.ok(route[1].etaMinutes >= ROUTE_SETTINGS.onSiteMinutes);
});

test('planRoute puts jobs without a location last and plans without the technician\'s position', () => {
  const unlocated = { key: 'NOGPS', priority: 'Highest', latitude: null, longitude: null };
  const route = planRoute([unlocated, near], depot, ROUTE_SETTINGS, now);
  assert.deepEqual(route.map((job) => job.key), ['NEAR', 'NOGPS']);
  assert.equal(route[1].etaMinutes, null);

  // No position: still the shortest way through the jobs (from either end),
  // with no drive estimates.
  const noOrigin = planRoute([mid, far, near], null, ROUTE_SETTINGS, now);
  assert.equal(noOrigin[1].key, 'MID');
  assert.ok(noOrigin.every((job) => job.etaMinutes === null));
});

test('planRoute does not mutate its input', () => {
  const jobs = [near, mid];
  planRoute(jobs, depot, ROUTE_SETTINGS, now);
  assert.equal(jobs[0].order, undefined);
});

// ── Best route: plan the whole day, not one hop at a time ──────────────────

const breached = [{ name: 'Time to first response', state: 'breached', dueAt: '2026-11-26T05:00:00Z' }];
const slaIn = (minutes) => [{ name: 'Time to done', state: 'running', dueAt: new Date(now.getTime() + minutes * 60000).toISOString() }];

// The demo day of 2026-12-01: five Bengaluru jobs, every SLA already breached.
const technician = { latitude: 12.961, longitude: 77.6387 }; // Domlur
const day = [
  { key: 'DIST-6', place: 'Manyata', priority: 'Medium', urgency: 'High', latitude: 13.045, longitude: 77.62, slas: breached },
  { key: 'DIST-7', place: 'RT Nagar', priority: 'Medium', urgency: 'Medium', latitude: 13.0225, longitude: 77.596, slas: breached },
  { key: 'DIST-3', place: 'Koramangala', priority: 'Medium', urgency: 'Medium', latitude: 12.9345, longitude: 77.6113, slas: breached },
  { key: 'DIST-1', place: 'HSR', priority: 'Medium', urgency: 'High', latitude: 12.9224, longitude: 77.6464, slas: breached },
  { key: 'DIST-9', place: 'Indiranagar', priority: 'Medium', urgency: 'Critical', latitude: 12.9719, longitude: 77.6412, slas: breached }
];

/** Total drive minutes along an order, from `start`. */
function driveMinutes(order, start) {
  let total = 0;
  let at = start;
  for (const job of order) {
    total += travelBetween(at, job, ROUTE_SETTINGS).travelMinutes;
    at = job;
  }
  return total;
}

/** Every ordering of a list. */
const permutations = (list) =>
  list.length <= 1 ? [list] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((p) => [x, ...p]));

test('best route sweeps the south of the city, then goes north once (demo day)', () => {
  const route = planRoute(day, technician, ROUTE_SETTINGS, now);
  assert.deepEqual(route.map((job) => job.place), ['Indiranagar', 'HSR', 'Koramangala', 'RT Nagar', 'Manyata']);
});

test('best route is the shortest possible drive', () => {
  // Seven stops scattered around the city.
  const spots = [
    [12.99, 77.55], [12.91, 77.68], [13.05, 77.58], [12.95, 77.62], [13.01, 77.70], [12.88, 77.59], [13.03, 77.64]
  ].map(([latitude, longitude], i) => ({ key: `J${i}`, priority: 'Medium', latitude, longitude }));

  const route = planRoute(spots, technician, ROUTE_SETTINGS, now);
  const best = Math.min(...permutations(spots).map((order) => driveMinutes(order, technician)));
  assert.ok(Math.abs(driveMinutes(route, technician) - best) < 1e-9);
});

test('best route goes by address only: priority, urgency and SLA do not change it', () => {
  const plain = planRoute([near, mid, far], depot, ROUTE_SETTINGS, now).map((j) => j.key);
  const loud = [
    near,
    mid,
    { ...far, priority: 'Emergency', urgency: 'Critical', dueDate: '2026-11-25', slas: slaIn(20) }
  ];
  assert.deepEqual(planRoute(loud, depot, ROUTE_SETTINGS, now).map((j) => j.key), plain);
  assert.deepEqual(planRoute(day, technician, ROUTE_SETTINGS, now).map((j) => j.key),
    planRoute(day.map((job) => ({ ...job, urgency: null, slas: [] })), technician, ROUTE_SETTINGS, now).map((j) => j.key));
});

test('large days are still planned, with every job once, no worse than nearest-first', () => {
  const many = Array.from({ length: 16 }, (_, i) => ({
    key: `M${i}`,
    priority: 'Medium',
    latitude: 12.9 + ((i * 37) % 17) / 100,
    longitude: 77.55 + ((i * 53) % 19) / 100
  }));
  const route = planRoute(many, technician, ROUTE_SETTINGS, now);
  assert.equal(new Set(route.map((j) => j.key)).size, 16);

  const greedy = [];
  let at = technician;
  const left = [...many];
  while (left.length) {
    left.sort((a, b) => travelBetween(at, a, ROUTE_SETTINGS).travelMinutes - travelBetween(at, b, ROUTE_SETTINGS).travelMinutes);
    at = left.shift();
    greedy.push(at);
  }
  assert.ok(driveMinutes(route, technician) <= driveMinutes(greedy, technician) + 1e-9);
});
