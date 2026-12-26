// A technician's list in any country: road distances from Ola Maps in India
// and from Geoapify elsewhere, sites measured from each other only once
// (Harsha, 8 Dec; "distance we show in the webapp page and the navigate
// should be almost same", 27 Dec).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import { OLA_MAPS_SETTINGS, ROUTE_SETTINGS } from '../src/config.js';
import { isValidCoordinate, nearestTechnician } from '../src/lib/distance.js';
import { coordinateKey, isInServiceArea, pairKey } from '../src/lib/ola-maps.js';
import { createLegLookup, isInIndia } from '../src/lib/road-route.js';
import { planJobs } from '../src/lib/job-order.js';

const berlin = (i) => ({ latitude: 52.5 + i * 0.01, longitude: 13.4 });
const bengaluru = (i) => ({ latitude: 12.9 + i * 0.01, longitude: 77.6 });
const COLOMBO = { latitude: 6.9271, longitude: 79.8612 }; // in Ola's box, not in India
const LEG = { distanceKm: 7, travelMinutes: 9, source: 'Geoapify' };

function world({ ola = () => null, geoapify = (pairs) => new Map(pairs.map(({ from, to }) => [pairKey(from, to), LEG])) } = {}) {
  const store = new Map();
  const asked = [];
  const kvs = { get: async (key) => structuredClone(store.get(key)), set: async (key, value, options) => { store.set(key, structuredClone(value)); store.options = options; } };
  const module = backendModule('route-matrix.js', {
    kvs, OLA_MAPS_SETTINGS, isValidCoordinate, coordinateKey, pairKey, createLegLookup, isInIndia,
    failureLabel: String, fetchPairs: async () => null,
    fetchLegs: async (pairs) => { if (!pairs.length) return null; asked.push(pairs.map(({ from, to }) => pairKey(from, to))); return geoapify(pairs); },
    fetchOlaMatrix: async (start, jobs, base, options) => ola(start, jobs, base, options)
  }, ['fetchRouteMatrix']);
  return { store, asked, matrix: (start, jobs, base) => module.fetchRouteMatrix(start, jobs, base, { accountId: 'lena' }) };
}

test('abroad: every leg of the plan is a road leg; only the ones between sites are kept', async () => {
  const w = world();
  const jobs = [berlin(1), berlin(2), berlin(3)].map((point, i) => ({ key: `KB-${i}`, slas: [], ...point }));
  for (const start of [berlin(0), berlin(0.5)]) {
    const travelMatrix = await w.matrix(start, jobs, berlin(9));
    for (const order of ['best', 'round']) {
      const plan = planJobs({ jobs, order, technician: start, base: berlin(9), settings: ROUTE_SETTINGS, travelMatrix });
      assert.equal(plan.byRoad, true, order);
      assert.ok(plan.jobs.every((job) => job.byRoad && job.distanceKm === 7));
    }
  }
  assert.deepEqual(w.asked.map((pairs) => pairs.length).sort((a, b) => a - b), [7, 7, 9], '4 from each position and 3 back to the base, 9 between the sites once');
  assert.deepEqual(w.store.options.ttl, { value: 30, unit: 'DAYS' });
  const kept = JSON.stringify(w.store.get('sitelegs:lena'));
  assert.ok(kept.includes(coordinateKey(berlin(1))));
  for (const theirs of [berlin(0), berlin(0.5), berlin(9)]) assert.equal(kept.includes(coordinateKey(theirs)), false, 'nothing kept says where the technician was');

  // A new site: only its own legs are new.
  w.asked.length = 0;
  await w.matrix(berlin(0), [...jobs, berlin(4)], berlin(9));
  assert.deepEqual(w.asked.map((pairs) => pairs.length).sort((a, b) => a - b), [7, 9]);
});

test('a leg Geoapify could not give is an estimate now and is asked again next time', async () => {
  let isDown = true;
  const w = world({ geoapify: (pairs) => (isDown ? null : new Map(pairs.map(({ from, to }) => [pairKey(from, to), LEG]))) });
  assert.equal(await w.matrix(berlin(0), [berlin(1), berlin(2)]), null);
  isDown = false;
  assert.equal((await w.matrix(berlin(0), [berlin(1), berlin(2)])).size, 6);
});

test('storage that fails costs a repeated question, never the list', async () => {
  const w = world();
  w.store.get = () => { throw new Error('storage is down'); };
  assert.equal((await w.matrix(berlin(0), [berlin(1), berlin(2)])).size, 6);
});

test('India stays with Ola Maps alone; a list in both gets each leg from the right map', async () => {
  const olaLegs = (start, jobs) => new Map([start, ...jobs].flatMap((from) => jobs.map((to) => ({ from, to }))).filter(isInIndia).map(({ from, to }) => [pairKey(from, to), { distanceKm: 1, travelMinutes: 2 }]));
  const india = world({ ola: olaLegs });
  assert.equal((await india.matrix(bengaluru(0), [bengaluru(1), bengaluru(2)])).size, 6);
  assert.deepEqual([india.asked.length, india.store.size], [0, 0]);

  const both = world({ ola: olaLegs });
  const legs = await both.matrix(bengaluru(0), [bengaluru(1), berlin(1)]);
  assert.equal(legs.get(pairKey(bengaluru(0), bengaluru(1))).source, undefined);
  assert.equal(legs.get(pairKey(bengaluru(0), berlin(1))).source, 'Geoapify');
  assert.equal(both.asked.flat().includes(pairKey(bengaluru(0), bengaluru(1))), false);
});

test("a neighbour of India inside Ola's box goes to Geoapify once Ola refuses", async () => {
  const site = { latitude: 6.9, longitude: 79.86 };
  assert.ok(isInServiceArea(COLOMBO));
  const w = world({ ola: (start, jobs, base, { notServed }) => { notServed.push(...[start, ...jobs].flatMap((from) => jobs.map((to) => ({ from, to })))); return null; } });
  assert.equal((await w.matrix(COLOMBO, [site])).get(pairKey(COLOMBO, site)).source, 'Geoapify');
});

test('no road between two places is an estimate on the list, and never the nearest technician', async () => {
  const w = world({ geoapify: (pairs) => new Map(pairs.map(({ from, to }) => [pairKey(from, to), { noRoad: true }])) });
  const travelMatrix = await w.matrix(berlin(0), [{ key: 'KB-1', slas: [], ...berlin(1) }]);
  const [job] = planJobs({ jobs: [{ key: 'KB-1', slas: [], ...berlin(1) }], order: 'best', technician: berlin(0), settings: ROUTE_SETTINGS, travelMatrix }).jobs;
  assert.deepEqual([job.byRoad, job.distanceKm > 0], [false, true]);
  assert.equal(nearestTechnician(berlin(1), [{ accountId: 'a', ...berlin(0) }], travelMatrix), null);
});
