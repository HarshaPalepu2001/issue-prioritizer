import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoute, urgencyWeight } from '../src/lib/route.js';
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
