import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoute, withTravel } from '../src/lib/route.js';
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

// ── Time-of-day traffic ─────────────────────────────────────────────────────
// `traffic(minutesFromNow)` says how much slower (or faster) driving is then
// than now; lib/traffic.js builds it from what Ola Maps has shown over time.

test('each leg is timed for when it will be driven; the first leg stays as it is now', () => {
  const calm = planRoute([near, mid, far], depot, ROUTE_SETTINGS, now);
  // Twice as slow from an hour from now on.
  const rush = (minutes) => (minutes >= 60 ? 2 : 1);
  const busy = planRoute([near, mid, far], depot, ROUTE_SETTINGS, now, null, rush);

  assert.deepEqual(busy.map((job) => job.key), calm.map((job) => job.key));
  assert.equal(busy[0].etaMinutes, calm[0].etaMinutes);
  // The second leg leaves after 45 minutes on site, before the rush: same.
  assert.equal(busy[1].etaMinutes, calm[1].etaMinutes);
  // The third leaves in the rush and takes twice as long.
  const calmLeg = calm[2].etaMinutes - calm[1].etaMinutes - ROUTE_SETTINGS.onSiteMinutes;
  const busyLeg = busy[2].etaMinutes - busy[1].etaMinutes - ROUTE_SETTINGS.onSiteMinutes;
  assert.ok(Math.abs(busyLeg - 2 * calmLeg) <= 1, `${busyLeg} vs ${calmLeg}`);
  // "From you" on each card is still the drive right now.
  assert.deepEqual(busy.map((job) => job.travelMinutes), calm.map((job) => job.travelMinutes));
});

test('a leg that runs into the rush is timed by the traffic halfway along it', () => {
  // A one-hour drive leaving 30 minutes before traffic doubles.
  const longLeg = { key: 'LONG', latitude: depot.latitude + (ROUTE_SETTINGS.averageSpeedKmh / ROUTE_SETTINGS.roadFactor) / 111.2, longitude: depot.longitude };
  const base = travelBetween(depot, longLeg, ROUTE_SETTINGS).travelMinutes;
  const rush = (minutes) => (minutes >= base / 2 ? 2 : 1);
  const [job] = planRoute([longLeg], depot, ROUTE_SETTINGS, now, null, rush);
  assert.equal(job.etaMinutes, Math.round(base * 2));
});

test('best route picks the order that finishes the day earliest with time-of-day traffic', () => {
  // Three stops west of the technician: Near (2 km), Further on (2 km past
  // Near) and Up north (3 km north of Near). From an hour from now driving
  // is twice as slow. In light traffic Near, Further on, Up north is the
  // least driving; with the rush coming, the longest drive (to Up north) is
  // better done first, before the rush.
  const home = { latitude: 12.97, longitude: 77.6 };
  const near = { key: 'NEAR', latitude: 12.97, longitude: 77.58 };
  const north = { key: 'NORTH', latitude: 13.0, longitude: 77.58 };
  const further = { key: 'FURTHER', latitude: 12.97, longitude: 77.56 };
  const rush = (minutes) => (minutes >= 60 ? 2 : 1);

  assert.deepEqual(planRoute([near, north, further], home, ROUTE_SETTINGS, now).map((j) => j.key), ['NEAR', 'FURTHER', 'NORTH']);
  const planned = planRoute([near, north, further], home, ROUTE_SETTINGS, now, null, rush);
  assert.deepEqual(planned.map((j) => j.key), ['NORTH', 'NEAR', 'FURTHER']);

  // And it does finish earlier than the light-traffic order would in the rush.
  const other = withTravel([near, further, north], home, ROUTE_SETTINGS, null, rush);
  assert.ok(planned[2].etaMinutes < other[2].etaMinutes, `${planned[2].etaMinutes} vs ${other[2].etaMinutes}`);
});

test('time-of-day planning is exact: no order finishes earlier', () => {
  const spots = [
    [12.99, 77.55], [12.91, 77.68], [13.05, 77.58], [12.95, 77.62], [13.01, 77.70], [12.88, 77.59]
  ].map(([latitude, longitude], i) => ({ key: `J${i}`, latitude, longitude }));
  // Busier from 2 hours from now, busier still from 4 hours.
  const traffic = (minutes) => (minutes < 120 ? 1 : minutes < 240 ? 1.5 : 1.8);

  const route = planRoute(spots, technician, ROUTE_SETTINGS, now, null, traffic);
  const finish = (order) => withTravel(order, technician, ROUTE_SETTINGS, null, traffic).at(-1).etaMinutes;
  const best = Math.min(...permutations(spots).map(finish));
  assert.equal(route.at(-1).etaMinutes, best);
});
