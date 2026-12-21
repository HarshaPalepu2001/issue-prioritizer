import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderJobs, planJobs, committedJobs, isDistanceOrder, isJobOrder, jobOrderFor, JOB_ORDERS, DEFAULT_JOB_ORDER, HIDDEN_JOB_ORDERS, OFFERED_JOB_ORDERS, offeredJobOrder } from '../src/lib/job-order.js';
import { travelBetween } from '../src/lib/distance.js';
import { priorityRank, urgencyRank } from '../src/lib/ranking.js';
import { ROUTE_SETTINGS } from '../src/config.js';

const now = new Date('2026-11-27T10:00:00Z');
const hour = 3600000;
const depot = { latitude: 12.9716, longitude: 77.5946 };
const dueIn = (hours) => [{ name: 'Time to done', state: 'running', dueAt: new Date(now.getTime() + hours * hour).toISOString() }];

// A: near, low priority, SLA due in 10 h, urgency Low
// B: mid,  Highest,      SLA due in 1 h,  urgency not set
// C: far,  Medium,       SLA breached,    urgency Critical, due yesterday
const jobs = [
  { key: 'A', priority: 'Low', urgency: 'Low', slas: dueIn(10), dueDate: '2026-11-30', created: '2026-11-27T08:00:00Z', latitude: 12.9806, longitude: 77.5946 },
  { key: 'B', priority: 'Highest', urgency: null, slas: dueIn(1), dueDate: null, created: '2026-11-27T07:00:00Z', latitude: 13.0166, longitude: 77.5946 },
  { key: 'C', priority: 'Medium', urgency: 'Critical', slas: dueIn(-1), dueDate: '2026-11-26', created: '2026-11-27T09:00:00Z', latitude: 13.0616, longitude: 77.5946 }
];

const keys = (list) => list.map((job) => job.key);

test('job orders are a fixed, known list', () => {
  assert.equal(DEFAULT_JOB_ORDER, 'best');
  assert.deepEqual(JOB_ORDERS.map((order) => order.value), ['best', 'round', 'sla', 'priority', 'urgency', 'due']);
  assert.deepEqual(JOB_ORDERS.map((order) => order.label), ['Best trip', 'Round trip', 'SLA time left', 'Priority', 'Urgency', 'Due date']);
  // Best trip and Round trip are the toggle under the picker's "Distance".
  assert.deepEqual(JOB_ORDERS.filter((order) => order.distance).map((order) => order.value), ['best', 'round']);
  assert.ok(isDistanceOrder('round'));
  assert.ok(!isDistanceOrder('sla'));
  assert.ok(!isDistanceOrder('distance'));
  assert.ok(isJobOrder('sla'));
  assert.ok(!isJobOrder('random'));
  assert.ok(!isJobOrder(undefined));
});

test('orderJobs sorts by the chosen measure', () => {
  assert.deepEqual(keys(orderJobs(jobs, depot, 'sla', ROUTE_SETTINGS, now)), ['C', 'B', 'A']);
  assert.deepEqual(keys(orderJobs(jobs, depot, 'priority', ROUTE_SETTINGS, now)), ['B', 'C', 'A']);
  assert.deepEqual(keys(orderJobs(jobs, depot, 'urgency', ROUTE_SETTINGS, now)), ['C', 'A', 'B']);
  assert.deepEqual(keys(orderJobs(jobs, depot, 'due', ROUTE_SETTINGS, now)), ['C', 'A', 'B']);
});

test('equal priority goes to the SLA that runs out first, then the oldest request', () => {
  const same = [
    { key: 'NEW', priority: 'High', created: '2026-11-27T09:00:00Z', slas: [] },
    { key: 'OLD', priority: 'High', created: '2026-11-27T07:00:00Z', slas: [] },
    { key: 'LATER', priority: 'High', created: '2026-11-27T06:00:00Z', slas: dueIn(5) },
    { key: 'SOON', priority: 'High', created: '2026-11-27T09:30:00Z', slas: dueIn(1) },
    { key: 'TOP', priority: 'Highest', created: '2026-11-27T09:45:00Z', slas: dueIn(9) }
  ];
  // Priority first; among the High ones, SLA time left; no SLA last, oldest first.
  assert.deepEqual(keys(orderJobs(same, null, 'priority', ROUTE_SETTINGS, now)), ['TOP', 'SOON', 'LATER', 'OLD', 'NEW']);

  // Urgency and due date still play no part.
  const noise = [
    { key: 'A', priority: 'High', urgency: 'Low', created: '2026-11-27T07:00:00Z', slas: dueIn(1) },
    { key: 'B', priority: 'High', urgency: 'Critical', dueDate: '2026-11-26', created: '2026-11-27T06:00:00Z', slas: dueIn(2) }
  ];
  assert.deepEqual(keys(orderJobs(noise, null, 'priority', ROUTE_SETTINGS, now)), ['A', 'B']);
});

test('other orders use only their own measure; exact ties go to the oldest request', () => {

  // Same SLA time: priority does not break the tie.
  const sameSla = [
    { key: 'LOW', priority: 'Lowest', created: '2026-11-27T07:00:00Z', slas: dueIn(2) },
    { key: 'TOP', priority: 'Emergency', created: '2026-11-27T08:00:00Z', slas: dueIn(2) }
  ];
  assert.deepEqual(keys(orderJobs(sameSla, null, 'sla', ROUTE_SETTINGS, now)), ['LOW', 'TOP']);
});

test('orderJobs adds drive estimates along the chosen order', () => {
  const ordered = orderJobs(jobs, depot, 'priority', ROUTE_SETTINGS, now);
  assert.deepEqual(ordered.map((job) => job.order), [1, 2, 3]);
  assert.ok(ordered.every((job) => typeof job.etaMinutes === 'number'));
  assert.ok(ordered[0].etaMinutes < ordered[1].etaMinutes);

  const noOrigin = orderJobs(jobs, null, 'priority', ROUTE_SETTINGS, now);
  assert.ok(noOrigin.every((job) => job.etaMinutes === null));
});

test('unknown orders mean Best trip; the old "Best route" and nearest-first Distance are Best trip', () => {
  assert.equal(jobOrderFor('route'), 'best');
  assert.equal(jobOrderFor('distance'), 'best');
  assert.equal(jobOrderFor('nonsense'), null);
  assert.equal(jobOrderFor('toString'), null);
  assert.equal(planJobs({ jobs, order: 'nonsense', technician: depot, settings: ROUTE_SETTINGS, now }).order, 'best');
  assert.equal(planJobs({ jobs, order: 'distance', technician: depot, settings: ROUTE_SETTINGS, now }).order, 'best');
  assert.equal(planJobs({ jobs, order: 'route', technician: depot, settings: ROUTE_SETTINGS, now }).order, 'best');
});

// ── The trips under Distance: Best trip, Round trip ─────────────────────────

// The technician at Domlur, Bengaluru, and three jobs on one east-west
// line: EAST1 1 km east (the nearest), WEST1 1.2 km west, EAST2 10 km east.
// Nearest-first goes east, back west, then all the way east again; the best
// trip does the west first and sweeps east once.
const domlur = { latitude: 12.961, longitude: 77.6387 };
const kmEast = (km) => 77.6387 + km / (111.32 * Math.cos((12.961 * Math.PI) / 180));
const east1 = { key: 'EAST1', created: '2026-11-27T08:00:00Z', latitude: 12.961, longitude: kmEast(1) };
const west1 = { key: 'WEST1', created: '2026-11-27T08:00:00Z', latitude: 12.961, longitude: kmEast(-1.2) };
const east2 = { key: 'EAST2', created: '2026-11-27T08:00:00Z', latitude: 12.961, longitude: kmEast(10) };
const line = [east2, east1, west1];

/** Drive minutes along an order from `start`, and back to `end` if given. */
function driveMinutes(order, start, end = null) {
  let total = 0;
  let at = start;
  for (const job of [...order, ...(end ? [end] : [])]) {
    total += travelBetween(at, job, ROUTE_SETTINGS).travelMinutes;
    at = job;
  }
  return total;
}

const permutations = (list) =>
  list.length <= 1 ? [list] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((p) => [x, ...p]));

test('Best trip is the least driving for the whole day, not nearest-first', () => {
  const plan = planJobs({ jobs: line, order: 'best', technician: domlur, settings: ROUTE_SETTINGS, now });
  assert.deepEqual(keys(plan.jobs), ['WEST1', 'EAST1', 'EAST2']);
  assert.equal(plan.startsAt, 'you');
  assert.equal(plan.back, null);
  const best = Math.min(...permutations(line).map((order) => driveMinutes(order, domlur)));
  assert.ok(Math.abs(driveMinutes(plan.jobs, domlur) - best) < 1e-9);
  // Nearest-first drives further.
  assert.ok(driveMinutes(plan.jobs, domlur) < driveMinutes([east1, west1, east2], domlur));
});

test('Round trip comes back to its base, and is the shortest loop there is', () => {
  // The office is far to the east: the loop goes out west first and comes
  // home through the east, unlike the open-ended best trip.
  const office = { id: 'office', label: 'Office', latitude: 12.961, longitude: 77.74 };
  const spots = [
    [12.99, 77.55], [12.91, 77.68], [13.05, 77.58], [12.95, 77.62], [13.01, 77.70], [12.88, 77.59]
  ].map(([latitude, longitude], i) => ({ key: `J${i}`, created: '2026-11-27T08:00:00Z', latitude, longitude }));

  const round = planJobs({ jobs: spots, order: 'round', technician: domlur, base: office, settings: ROUTE_SETTINGS, now });
  const shortest = Math.min(...permutations(spots).map((order) => driveMinutes(order, domlur, office)));
  assert.ok(Math.abs(driveMinutes(round.jobs, domlur, office) - shortest) < 1e-9);

  const best = planJobs({ jobs: spots, order: 'best', technician: domlur, settings: ROUTE_SETTINGS, now });
  assert.notDeepEqual(keys(round.jobs), keys(best.jobs));

  // The way back: from the last job to the office, after time on site.
  const last = round.jobs.at(-1);
  assert.ok(round.back.etaMinutes > last.etaMinutes + ROUTE_SETTINGS.onSiteMinutes);
  assert.ok(round.back.distanceKm > 0);
  assert.ok(round.totalKm > round.back.distanceKm);
  assert.equal(round.startsAt, 'you');
  assert.equal(round.needsBase, false);
});

test('Round trip starts at its base when the technician\'s position is not known', () => {
  const office = { id: 'office', label: 'Office', latitude: 12.961, longitude: 77.6387 };
  const plan = planJobs({ jobs: line, order: 'round', technician: null, base: office, settings: ROUTE_SETTINGS, now });
  assert.equal(plan.startsAt, 'base');
  // ETAs from the base, but no "from you" figures.
  assert.ok(plan.jobs.every((job) => typeof job.etaMinutes === 'number' && job.distanceKm === null));
  assert.equal(typeof plan.back.etaMinutes, 'number');
});

test('Round trip with no base picked is planned as a best trip and says so', () => {
  const round = planJobs({ jobs: line, order: 'round', technician: domlur, settings: ROUTE_SETTINGS, now });
  const best = planJobs({ jobs: line, order: 'best', technician: domlur, settings: ROUTE_SETTINGS, now });
  assert.equal(round.needsBase, true);
  assert.equal(round.back, null);
  assert.deepEqual(keys(round.jobs), keys(best.jobs));
});

// ── A trip the technician has started leads the list ────────────────────────

const enRoute = (job, at) => ({ ...job, trip: { action: 'end' }, tripStartedAt: at });

test('a visit with its trip started leads every order; the rest keep the chosen order', () => {
  // EAST2 is the farthest job, so a best trip would take it last.
  const started = [enRoute(east2, '2026-11-27T09:50:00.000+0530'), east1, west1];
  for (const order of ['best', 'round', 'sla', 'priority', 'urgency', 'due']) {
    const plan = planJobs({
      jobs: started, order, technician: domlur, settings: ROUTE_SETTINGS, now,
      base: { id: 'here', label: 'Current location', ...domlur }
    });
    assert.equal(plan.jobs[0].key, 'EAST2', order);
    assert.equal(plan.jobs[0].committed, 'en-route', order);
    assert.equal(plan.jobs[0].order, 1, order);
  }
});

test('after a started trip, the best trip and round trip carry on from that job', () => {
  const started = [enRoute(east2, '2026-11-27T09:50:00.000+0530'), east1, west1];
  const best = planJobs({ jobs: started, order: 'best', technician: domlur, settings: ROUTE_SETTINGS, now });
  // From EAST2 (10 km east) the least driving is back west through EAST1,
  // then WEST1.
  assert.deepEqual(keys(best.jobs), ['EAST2', 'EAST1', 'WEST1']);
  const etas = best.jobs.map((job) => job.etaMinutes);
  assert.deepEqual(etas, [...etas].sort((a, b) => a - b));

  // A round trip back to Domlur from EAST2: the same way home.
  const round = planJobs({
    jobs: started, order: 'round', technician: domlur, settings: ROUTE_SETTINGS, now,
    base: { id: 'here', label: 'Current location', ...domlur }
  });
  assert.deepEqual(keys(round.jobs), ['EAST2', 'EAST1', 'WEST1']);
  const rest = permutations([east1, west1]).map((order) => driveMinutes(order, east2, domlur));
  assert.ok(Math.abs(driveMinutes(round.jobs.slice(1), east2, domlur) - Math.min(...rest)) < 1e-9);
});

test('the job on site comes before a started trip, and started trips go earliest first', () => {
  const list = [
    enRoute(east1, '2026-11-27T10:05:00.000+0530'),
    enRoute(east2, '2026-11-27T09:50:00.000+0530'),
    west1
  ];
  assert.deepEqual(keys(committedJobs(list, null)), ['EAST2', 'EAST1']);
  assert.deepEqual(keys(committedJobs(list, 'WEST1')), ['WEST1', 'EAST2', 'EAST1']);
  assert.equal(committedJobs(list, 'WEST1')[0].committed, 'on-site');
  // A current job that is not on the list is ignored.
  assert.deepEqual(keys(committedJobs(list, 'GONE')), ['EAST2', 'EAST1']);
});

test('ranks put Emergency and Critical first, and unknown names in the middle', () => {
  assert.ok(priorityRank('Emergency') < priorityRank('Highest'));
  assert.ok(priorityRank('highest') < priorityRank('High'));
  assert.equal(priorityRank('Something custom'), priorityRank('Medium'));
  assert.ok(urgencyRank('Critical') < urgencyRank('High'));
  assert.ok(urgencyRank('Low') < urgencyRank(null));
});

test('Round trip is hidden for now: not offered, and a saved or asked Round trip is Best trip', () => {
  assert.deepEqual(OFFERED_JOB_ORDERS.map((order) => order.value), ['best', 'sla', 'priority', 'urgency', 'due']);
  assert.ok(HIDDEN_JOB_ORDERS.has('round'));
  assert.equal(offeredJobOrder('round'), 'best');
  assert.equal(offeredJobOrder('route'), 'best');
  assert.equal(offeredJobOrder('sla'), 'sla');
  assert.equal(offeredJobOrder('nonsense'), DEFAULT_JOB_ORDER);
  assert.equal(offeredJobOrder(undefined), DEFAULT_JOB_ORDER);
});
