import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoute, urgencyWeight } from '../src/lib/route.js';
import { travelBetween } from '../src/lib/distance.js';
import { ROUTE_SETTINGS } from '../src/config.js';

const now = new Date('2026-11-26T08:00:00Z');
const depot = { latitude: 12.9716, longitude: 77.5946 };

// Roughly 1 km, 5 km and 10 km north of the depot.
const near = { key: 'NEAR', priority: 'Medium', latitude: 12.9806, longitude: 77.5946 };
const mid = { key: 'MID', priority: 'Medium', latitude: 13.0166, longitude: 77.5946 };
const far = { key: 'FAR', priority: 'Medium', latitude: 13.0616, longitude: 77.5946 };

test('urgencyWeight favours priority and overdue jobs', () => {
  assert.ok(urgencyWeight({ priority: 'Highest' }, now) < urgencyWeight({ priority: 'Medium' }, now));
  assert.ok(urgencyWeight({ priority: 'Medium', dueDate: '2026-11-25' }, now) < urgencyWeight({ priority: 'Medium' }, now));
  assert.ok(urgencyWeight({ priority: 'Medium', dueDate: '2026-11-26' }, now) < urgencyWeight({ priority: 'Medium' }, now));
  assert.equal(urgencyWeight({ priority: 'Unknown' }, now), 1);
});

test('planRoute visits equal-priority jobs nearest first with growing ETAs', () => {
  const route = planRoute([far, near, mid], depot, ROUTE_SETTINGS, now);

  assert.deepEqual(route.map((job) => job.key), ['NEAR', 'MID', 'FAR']);
  assert.deepEqual(route.map((job) => job.order), [1, 2, 3]);
  assert.ok(route[0].etaMinutes < route[1].etaMinutes && route[1].etaMinutes < route[2].etaMinutes);
  // The second ETA includes time on site at the first job.
  assert.ok(route[1].etaMinutes >= ROUTE_SETTINGS.onSiteMinutes);
});

test('planRoute lets an urgent job jump ahead of a slightly closer routine one', () => {
  const urgentMid = { ...mid, priority: 'Highest' };
  const route = planRoute([near, urgentMid], depot, ROUTE_SETTINGS, now);
  assert.equal(route[0].key, 'MID');
});

test('planRoute does not cross town for a mildly more important job', () => {
  const highFar = { ...far, priority: 'High' };
  const route = planRoute([highFar, near], depot, ROUTE_SETTINGS, now);
  assert.equal(route[0].key, 'NEAR');
});

test('planRoute puts unlocated jobs last and works without an origin', () => {
  const unlocated = { key: 'NOGPS', priority: 'Highest', latitude: null, longitude: null };
  const route = planRoute([unlocated, near], depot, ROUTE_SETTINGS, now);
  assert.deepEqual(route.map((job) => job.key), ['NEAR', 'NOGPS']);
  assert.equal(route[1].etaMinutes, null);

  const noOrigin = planRoute([near, { ...far, priority: 'Highest' }], null, ROUTE_SETTINGS, now);
  assert.deepEqual(noOrigin.map((job) => job.key), ['FAR', 'NEAR']);
  assert.equal(noOrigin[0].etaMinutes, null);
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
  // The Critical job first; then the shortest drive: High urgency alone does
  // not drag the technician to Manyata and back.
  assert.deepEqual(route.map((job) => job.place), ['Indiranagar', 'HSR', 'Koramangala', 'RT Nagar', 'Manyata']);
});

test('best route is the shortest possible drive when nothing is urgent', () => {
  // Seven stops scattered around the city, all routine.
  const spots = [
    [12.99, 77.55], [12.91, 77.68], [13.05, 77.58], [12.95, 77.62], [13.01, 77.70], [12.88, 77.59], [13.03, 77.64]
  ].map(([latitude, longitude], i) => ({ key: `J${i}`, priority: 'Medium', latitude, longitude }));

  const route = planRoute(spots, technician, ROUTE_SETTINGS, now);
  const best = Math.min(...permutations(spots).map((order) => driveMinutes(order, technician)));
  assert.ok(Math.abs(driveMinutes(route, technician) - best) < 1e-9);
});

test('emergencies come first even when they are across town', () => {
  const emergencyFar = { ...far, priority: 'Emergency' };
  assert.deepEqual(planRoute([near, mid, emergencyFar], depot, ROUTE_SETTINGS, now).map((j) => j.key), ['FAR', 'MID', 'NEAR']);
  const criticalFar = { ...far, urgency: 'Critical' };
  assert.equal(planRoute([near, mid, criticalFar], depot, ROUTE_SETTINGS, now)[0].key, 'FAR');
});

test('a job whose SLA can still be met is reached in time, even off the shortest route', () => {
  // On the shortest route (NEAR, MID, FAR, EDGE) EDGE is reached after three
  // visits and misses its SLA; going there first meets it.
  const edge = { key: 'EDGE', priority: 'Medium', latitude: 13.0796, longitude: 77.5946, slas: slaIn(40) };
  const route = planRoute([near, mid, far, edge], depot, ROUTE_SETTINGS, now);
  assert.equal(route[0].key, 'EDGE');
  assert.ok(route[0].etaMinutes <= 40);
  // Then the shortest way back.
  assert.deepEqual(route.map((j) => j.key), ['EDGE', 'FAR', 'MID', 'NEAR']);
});

test('an SLA that is already breached, or cannot be met anyway, does not reorder the day', () => {
  const edgeBreached = { key: 'EDGE', priority: 'Medium', latitude: 13.0796, longitude: 77.5946, slas: slaIn(-10) };
  assert.deepEqual(planRoute([near, mid, far, edgeBreached], depot, ROUTE_SETTINGS, now).map((j) => j.key), ['NEAR', 'MID', 'FAR', 'EDGE']);
  const edgeHopeless = { ...edgeBreached, slas: slaIn(5) }; // 5 minutes: unreachable
  assert.deepEqual(planRoute([near, mid, far, edgeHopeless], depot, ROUTE_SETTINGS, now).map((j) => j.key), ['NEAR', 'MID', 'FAR', 'EDGE']);
});

test('a paused SLA does not pull a job forward', () => {
  const paused = { key: 'EDGE', priority: 'Medium', latitude: 13.0796, longitude: 77.5946, slas: [{ state: 'paused', remainingMs: 40 * 60000 }] };
  assert.equal(planRoute([near, mid, far, paused], depot, ROUTE_SETTINGS, now).at(-1).key, 'EDGE');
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
