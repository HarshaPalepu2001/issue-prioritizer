import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderJobs, isJobOrder, JOB_ORDERS, DEFAULT_JOB_ORDER } from '../src/lib/job-order.js';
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
  assert.equal(DEFAULT_JOB_ORDER, 'route');
  assert.deepEqual(JOB_ORDERS.map((order) => order.value), ['route', 'sla', 'priority', 'urgency', 'due']);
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

test('orderJobs falls back to the best route for unknown orders', () => {
  assert.deepEqual(
    keys(orderJobs(jobs, depot, 'nonsense', ROUTE_SETTINGS, now)),
    keys(orderJobs(jobs, depot, 'route', ROUTE_SETTINGS, now))
  );
});

test('ranks put Emergency and Critical first, and unknown names in the middle', () => {
  assert.ok(priorityRank('Emergency') < priorityRank('Highest'));
  assert.ok(priorityRank('highest') < priorityRank('High'));
  assert.equal(priorityRank('Something custom'), priorityRank('Medium'));
  assert.ok(urgencyRank('Critical') < urgencyRank('High'));
  assert.ok(urgencyRank('Low') < urgencyRank(null));
});
