import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import * as http from '../src/lib/http.js';
import * as orders from '../src/lib/job-order.js';
import * as places from '../src/lib/places.js';
import * as distance from '../src/lib/distance.js';
import * as validation from '../src/lib/validate.js';
import * as traffic from '../src/lib/traffic.js';
import * as config from '../src/config.js';

// This site's settings, as src/settings.js loadSite gives them.
const SITE = { spaces: {}, timeZone: 'Asia/Kolkata' };
const jobs = [
  { key: 'TEST-2', summary: 'Later', created: '2026-12-01', priority: 'Low', slas: [], latitude: 12.92, longitude: 77.6 },
  { key: 'TEST-1', summary: 'First', created: '2026-11-01', priority: 'High', slas: [], latitude: 12.91, longitude: 77.6 }
];
async function fixture({ order = 'best', onDuty = false, readMatrix = async () => new Map() } = {}) {
  const calls = { matrix: 0, traffic: 0, progress: 0 };
  const handler = await backendModule('technician-app.js', {
    ...http, ...orders, ...places, ...distance, ...validation, ...traffic, ...config,
    getTechnicianStatus: async () => ({ onDuty, currentJob: null, doneToday: [] }),
    getPreferences: async () => ({ jobOrder: order }),
    listJobs: async () => ({ version: 7, jobs }),
    chooseOrigin: () => ({ origin: { latitude: 12.9, longitude: 77.6 } }),
    fetchRouteMatrix: async (...args) => { calls.matrix++; return readMatrix(...args); },
    learnTraffic: async () => { calls.traffic++; return traffic.emptyProfile(); },
    updateTechnicianStatus: async () => { calls.progress++; },
    getSavedLocations: async () => []
  }, ['handleListJobs']);
  return { handler: handler.handleListJobs, calls };
}

test('facts-only jobs return promptly without a held road request, traffic read or premature dispatch update', async () => {
  const { handler, calls } = await fixture({ onDuty: true, readMatrix: () => new Promise(() => {}) });
  const response = await Promise.race([
    handler({ accountId: 'fixture' }, SITE, { queryParameters: { facts: ['1'] } }),
    new Promise(resolve => setTimeout(() => resolve({ statusCode: 'blocked-on-road' }), 100))
  ]);
  assert.equal(response.statusCode, 200);
  const data = JSON.parse(response.body);
  assert.equal(data.planning, true);
  assert.equal(data.version, 7);
  assert.equal(data.plannedAt, null);
  assert.equal(data.jobs.length, 2);
  assert.ok(data.jobs.every(job => job.distanceKm == null && job.etaMinutes == null && job.byRoad == null));
  assert.deepEqual(calls, { matrix: 0, traffic: 0, progress: 0 });
});

test('ticket-ordered facts and road request use the same exact ticket order', async () => {
  let ordered;
  const { handler, calls } = await fixture({ order: 'priority', readMatrix: async (...args) => { ordered = args[3]?.orderedJobs; return new Map(); } });
  const facts = JSON.parse((await handler({ accountId: 'fixture' }, SITE, { queryParameters: { facts: ['1'] } })).body);
  assert.deepEqual(facts.jobs.map(j => j.key), ['TEST-1', 'TEST-2']);
  const full = JSON.parse((await handler({ accountId: 'fixture' }, SITE, { queryParameters: {} })).body);
  assert.equal(full.planning, false);
  assert.deepEqual(ordered.map(j => j.key), ['TEST-1', 'TEST-2']);
  assert.equal(calls.matrix, 1);
});

test('distance facts lead with committed jobs without running the route search or inventing distances', async () => {
  const leading = orders.factsForJobs?.([
    ...jobs, { key: 'TEST-3', trip: { action: 'end' }, tripStartedAt: '2026-12-10T04:00:00Z' }
  ], 'best');
  assert.ok(leading, 'facts ordering helper exists');
  assert.equal(leading[0].key, 'TEST-3');
  assert.deepEqual(leading.slice(1).map(j => j.key), ['TEST-1', 'TEST-2']);
  assert.ok(leading.every(j => j.distanceKm == null && j.etaMinutes == null));
});
