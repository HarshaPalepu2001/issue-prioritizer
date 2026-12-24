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
import { jobsForPage } from '../src/lib/directions.js';

// This site's settings, as src/settings.js loadSite gives them.
const SITE = { spaces: {}, timeZone: 'Asia/Kolkata' };
const jobs = [
  { key: 'TEST-2', summary: 'Later', created: '2026-12-01', priority: 'Low', slas: [], latitude: 12.92, longitude: 77.6 },
  { key: 'TEST-1', summary: 'First', created: '2026-11-01', priority: 'High', slas: [], latitude: 12.91, longitude: 77.6 }
];
async function fixture({ order = 'best', onDuty = false, readMatrix = async () => new Map(), list = jobs, pinsAreOn = false } = {}) {
  const calls = { matrix: 0, traffic: 0, progress: 0 };
  const handler = await backendModule('technician-app.js', {
    ...http, ...orders, ...places, ...distance, ...validation, ...traffic, ...config,
    getTechnicianStatus: async () => ({ onDuty, currentJob: null, doneToday: [] }),
    getPreferences: async () => ({ jobOrder: order }),
    listJobs: async () => ({ version: 7, jobs: list }),
    jobsForPage, pinRolloutIsOn: () => pinsAreOn,
    chooseOrigin: () => ({ origin: { latitude: 12.9, longitude: 77.6 } }),
    fetchRouteMatrix: async (...args) => { calls.matrix++; return readMatrix(...args); },
    learnTraffic: async () => { calls.traffic++; return traffic.emptyProfile(); },
    updateTechnicianStatus: async (_, status) => { calls.progress++; calls.status = status; },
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

// ── New visits, plain jobs and older visits in one list ───────────────────

const NEW = { pinPolicy: 'v2', revision: '13631-501', source: 'geoapify', canNavigate: true, isUnderWay: false, visit: true, priority: 'High', slas: [] };
const mixed = [
  jobs[0], jobs[1],
  { key: 'TEST-10', summary: 'Older visit', address: 'Older Road', created: '2026-11-02', visit: true, trip: { action: 'start' }, slas: [], latitude: 12.93, longitude: 77.6 },
  { ...NEW, key: 'TEST-20', summary: 'New visit', address: 'New Road', created: '2026-11-03', trip: { action: 'start' }, latitude: 12.94, longitude: 77.6, locationPrecision: 'exact', locationStatus: 'Geocoded' },
  { ...NEW, key: 'TEST-21', summary: 'Trip under way', address: 'Trip Road', created: '2026-11-04', trip: { action: 'end' }, isUnderWay: true, tripStartedAt: '2026-12-10T04:00:00Z', latitude: 12.95, longitude: 77.6, locationPrecision: 'uncertain', locationStatus: 'Approximate pin · Only one map found this address.' }
];
const ask = async (handler, params) => JSON.parse((await handler({ accountId: 'fixture' }, SITE, { queryParameters: params })).body);
const byKey = (data) => Object.fromEntries(data.jobs.map((job) => [job.key, job]));

test('nav=2: facts and the ordered list have every row whole', async () => {
  const { handler } = await fixture({ list: mixed, pinsAreOn: true });
  for (const params of [{ nav: ['2'], facts: ['1'] }, { nav: ['2'] }]) {
    const rows = byKey(await ask(handler, params));
    assert.equal(Object.keys(rows).length, 5);
    for (const job of mixed) for (const [name, value] of Object.entries(job)) assert.deepEqual(rows[job.key][name], value, `${job.key} ${name}`);
  }
});

test('without nav=2, or with another value: older jobs whole and in the same order, no new destination, End trip still there', async () => {
  const older = mixed.filter((job) => !job.pinPolicy);
  const alone = await fixture({ list: [...older, mixed[4]], pinsAreOn: true, onDuty: true });
  const { handler, calls } = await fixture({ list: mixed, pinsAreOn: true, onDuty: true });
  for (const params of [{}, { nav: ['1'] }, { nav: ['22'] }, { facts: ['1'] }]) {
    const data = await ask(handler, params);
    const rows = byKey(data);
    assert.equal(data.jobs.length, 5);
    for (const job of older) for (const [name, value] of Object.entries(job)) assert.deepEqual(rows[job.key][name], value);
    assert.match(rows['TEST-20'].locationStatus, /Reload/);
    assert.deepEqual([rows['TEST-20'].trip, rows['TEST-20'].address], [null, '']);
    assert.deepEqual([rows['TEST-21'].trip, rows['TEST-21'].address, rows['TEST-21'].committed], [{ action: 'end' }, 'Trip Road', 'en-route']);
    for (const key of ['TEST-20', 'TEST-21']) assert.deepEqual([rows[key].latitude, rows[key].longitude], [null, null]);
    assert.doesNotMatch(JSON.stringify(data.jobs), /12\.94|12\.95/);
    assert.equal(data.jobs.at(-1).key, 'TEST-20');

    // The rest of the day is planned as if the new visit were not there.
    const without = await ask(alone.handler, params);
    assert.deepEqual(data.jobs.slice(0, -1), without.jobs);
  }
  assert.equal(calls.status.openJobs, 5, 'dispatch still sees how many jobs are open');
});

test('with the rollout off nothing is withheld from any page', async () => {
  const { handler } = await fixture({ list: mixed, pinsAreOn: false });
  for (const params of [{}, { facts: ['1'] }]) {
    const rows = byKey(await ask(handler, params));
    assert.deepEqual([rows['TEST-20'].latitude, rows['TEST-20'].address], [12.94, 'New Road']);
  }
});
