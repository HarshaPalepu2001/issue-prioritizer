import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { fetchRouteMatrix } from '../src/ola-maps.js';
import { pairKey } from '../src/lib/ola-maps.js';
import { planJobs, JOB_ORDERS } from '../src/lib/job-order.js';
import { ROUTE_SETTINGS } from '../src/config.js';

const oldFetch = api.fetch, oldKey = process.env.OLA_MAPS_API_KEY;
const p = i => ({ latitude: 12.9 + i * .001, longitude: 77.6 });
function fakeRoads() {
  const calls = [];
  process.env.OLA_MAPS_API_KEY = 'fixture';
  api.fetch = async url => {
    const q = new URL(url).searchParams;
    const parse = key => q.get(key).split('|').map(s => { const [latitude, longitude] = s.split(',').map(Number); return { latitude, longitude }; });
    const from = parse('origins'), to = parse('destinations');
    calls.push(from.length * to.length);
    assert.ok(calls.at(-1) <= 50);
    return { ok: true, json: async () => ({ status: 'SUCCESS', rows: from.map(a => ({ elements: to.map(b => ({
      status: 'OK', distance: (Math.abs(a.latitude - b.latitude) * 1000000 + (a.latitude > b.latitude ? 300 : 100)), duration: Math.abs(a.latitude - b.latitude) * 100000
    })) })) }) };
  };
  return calls;
}
afterEach(() => { api.fetch = oldFetch; if (oldKey === undefined) delete process.env.OLA_MAPS_API_KEY; else process.env.OLA_MAPS_API_KEY = oldKey; });

test('fixed fifteen-job order needs only one road request wave while covering every consumed directed leg', async () => {
  const calls = fakeRoads(), origin = p(0);
  const jobs = Array.from({ length: 15 }, (_, i) => ({ ...p(i + 1), key: `TEST-${i}`, priority: 'Medium', slas: [] }));
  const full = await fetchRouteMatrix(origin, jobs);
  calls.length = 0;
  const sparse = await fetchRouteMatrix(origin, jobs, null, { orderedJobs: jobs });
  assert.ok(calls.length <= 3, `one wave, got ${calls.length} requests`);
  assert.ok(calls.reduce((a, b) => a + b, 0) < 240);
  for (const job of jobs) assert.deepEqual(sparse.get(pairKey(origin, job)), full.get(pairKey(origin, job)));
  for (let i = 1; i < jobs.length; i++) assert.deepEqual(sparse.get(pairKey(jobs[i - 1], jobs[i])), full.get(pairKey(jobs[i - 1], jobs[i])));
  for (const order of JOB_ORDERS.filter(x => !x.distance).map(x => x.value)) {
    const input = { jobs, order, technician: origin, settings: ROUTE_SETTINGS, now: new Date('2026-12-11T04:00:00Z') };
    const sorted = planJobs(input).jobs;
    const matrix = await fetchRouteMatrix(origin, jobs, null, { orderedJobs: sorted });
    assert.deepEqual(planJobs({ ...input, travelMatrix: matrix }), planJobs({ ...input, travelMatrix: full }), order);
  }
});

test('fixed small order chooses no more HTTP calls than the existing full matrix', async () => {
  const calls = fakeRoads(), jobs = Array.from({ length: 5 }, (_, i) => p(i + 1));
  await fetchRouteMatrix(p(0), jobs, null, { orderedJobs: jobs });
  assert.equal(calls.length, 1);
});

test('fixed order handles repeated coordinates, a missing pin, an end base and all direct labels', async () => {
  const calls = fakeRoads();
  const jobs = [p(1), {}, p(2), p(2), ...Array.from({ length: 12 }, (_, i) => p(i + 3))];
  const full = await fetchRouteMatrix(p(0), jobs, p(20));
  const oldCalls = calls.length; calls.length = 0;
  const actual = await fetchRouteMatrix(p(0), jobs, p(20), { orderedJobs: jobs });
  assert.ok(calls.length <= oldCalls);
  const located = jobs.filter(j => Number.isFinite(j.latitude));
  for (const job of located) assert.deepEqual(actual.get(pairKey(p(0), job)), full.get(pairKey(p(0), job)));
  for (let i = 1; i < located.length; i++) assert.deepEqual(actual.get(pairKey(located[i - 1], located[i])), full.get(pairKey(located[i - 1], located[i])));
  assert.deepEqual(actual.get(pairKey(located.at(-1), p(20))), full.get(pairKey(located.at(-1), p(20))));
});
