// The Geoapify route client with api.fetch replaced, so no network call is made.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { fetchLegs, fetchRoadDistance } from '../src/geoapify-route.js';
import { pairKey } from '../src/lib/ola-maps.js';
import { haversineKm } from '../src/lib/distance.js';
import { fetchRoadDistance as fetchOlaDistance } from '../src/ola-maps.js';

const realFetch = api.fetch;
const A = { latitude: -33.8568, longitude: 151.2153 };
const B = { latitude: -33.87177, longitude: 151.20666 };

afterEach(() => {
  api.fetch = realFetch;
  delete process.env.GEOAPIFY_API_KEY;
  delete process.env.OLA_MAPS_API_KEY;
});

test('one POST with the two points; the distance comes back in km', async () => {
  process.env.GEOAPIFY_API_KEY = 'k&y';
  const calls = [];
  api.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ sources_to_targets: [[{ distance: 2140, time: 400 }]] }) };
  };
  const road = await fetchRoadDistance(A, B);
  assert.equal(road.distanceKm, 2.14);
  assert.ok(Number.isFinite(Date.parse(road.askedAt)));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.geoapify.com/v1/routematrix?apiKey=k%26y');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body).sources, [{ location: [151.2153, -33.8568] }]);
});

test('no road is null; a refusal throws with its status; the key never reaches an error', async () => {
  process.env.GEOAPIFY_API_KEY = 'secret-key';
  api.fetch = async () => ({ ok: true, status: 200, json: async () => ({ sources_to_targets: [[{ distance: null, time: null }]] }) });
  assert.equal(await fetchRoadDistance(A, B), null);
  api.fetch = async () => ({ ok: false, status: 400, json: async () => ({ message: 'Bad body' }) });
  await assert.rejects(fetchRoadDistance(A, B), (error) => error.status === 400 && !/secret-key/.test(error.message));
  api.fetch = async (url) => { throw new Error(`failed: ${url}`); };
  await assert.rejects(fetchRoadDistance(A, B), (error) => !/secret-key/.test(error.message));
});

test('without a key it throws instead of saying there is no road', async () => {
  await assert.rejects(fetchRoadDistance(A, B), /GEOAPIFY_API_KEY/);
});

test("Ola's refusal carries its status, so a place Ola does not serve can go to Geoapify", async () => {
  process.env.OLA_MAPS_API_KEY = 'test';
  api.fetch = async () => ({ ok: false, status: 422 });
  await assert.rejects(fetchOlaDistance(A, B), (error) => error.status === 422);
});

test('points further apart than Geoapify routes are no route; any other 400 is a fault', async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  const refuse = (message) => async () => ({ ok: false, status: 400, json: async () => ({ statusCode: 400, error: 'Bad Request', message }) });
  api.fetch = refuse('Too long distance between locations. Distance should not exceed 10000000 meters for a regular API call. Estimated distance is 16994331 meter(s).');
  assert.equal(await fetchRoadDistance(A, B), null);
  api.fetch = refuse('"sources" is required');
  await assert.rejects(fetchRoadDistance(A, B), (error) => error.status === 400);
});

// ── Dispatch: many technicians to each visit ────────────────────────────

const C = { latitude: -33.9, longitude: 151.1 };
const LONDON = { latitude: 51.5034, longitude: -0.1276 };

/** A fake Geoapify: 1 km and 60 s per source, in order; records each body. */
function fakeMatrix({ failFor = () => false, cell = (row, column) => ({ distance: (row + 1) * 1000 + column, time: (row + 1) * 60 }) } = {}) {
  const bodies = [];
  api.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (failFor(body)) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ sources_to_targets: body.sources.map((_, row) => body.targets.map((__, column) => cell(row, column))) }) };
  };
  return bodies;
}

test('dispatch legs: one request per visit, every technician bound for it together', async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  const bodies = fakeMatrix();
  const legs = await fetchLegs([{ from: A, to: B }, { from: C, to: B }, { from: A, to: C }]);
  assert.deepEqual(bodies.map((body) => [body.sources.length, body.targets.length]), [[2, 1], [1, 1]]);
  assert.deepEqual(legs.get(pairKey(A, B)), { distanceKm: 1, travelMinutes: 1, source: 'Geoapify' });
  assert.deepEqual(legs.get(pairKey(C, B)), { distanceKm: 2, travelMinutes: 2, source: 'Geoapify' });
  assert.equal(legs.size, 3);
});

test('dispatch legs: no road is a fact of its own, and points too far apart are never sent', async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  const bodies = fakeMatrix({ cell: () => ({ distance: null, time: null }) });
  const legs = await fetchLegs([{ from: A, to: B }, { from: LONDON, to: B }]);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].sources.length, 1, 'one pair over 10,000 km would have the whole request refused');
  assert.deepEqual(legs.get(pairKey(A, B)), { noRoad: true });
  assert.deepEqual(legs.get(pairKey(LONDON, B)), { noRoad: true });
});

test('dispatch legs: a failed request leaves its pairs unmeasured, the rest are kept', async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  fakeMatrix({ failFor: (body) => body.targets[0].location[0] === B.longitude });
  const legs = await fetchLegs([{ from: A, to: B }, { from: A, to: C }, { from: B, to: C }]);
  assert.equal(legs.has(pairKey(A, B)), false);
  assert.equal(legs.get(pairKey(A, C)).distanceKm, 1);
});

test('dispatch legs: an answer with the wrong shape measures nothing', async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  for (const body of [{}, { sources_to_targets: [] }, { sources_to_targets: [[{ distance: 1000 }]] }, { sources_to_targets: [[{ distance: -1, time: 5 }]] }]) {
    api.fetch = async () => ({ ok: true, status: 200, json: async () => body });
    assert.equal(await fetchLegs([{ from: A, to: B }]), null, JSON.stringify(body));
  }
});

test('destinations with the same starting points share one request, each leg read from its own cell', async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  const bodies = fakeMatrix();
  const legs = await fetchLegs([A, C].flatMap((from) => [B, A].map((to) => ({ from, to }))));
  assert.deepEqual(bodies.map((body) => [body.sources.length, body.targets.length]), [[2, 2]]);
  assert.deepEqual([[A, B], [A, A], [C, B], [C, A]].map((leg) => legs.get(pairKey(...leg)).distanceKm), [1, 1.001, 2, 2.001]);
});

test("Geoapify's limits hold for many destinations too", async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  const line = (count, latitude, longitude) => Array.from({ length: count }, (_, i) => ({ latitude: latitude + i * 0.01, longitude }));
  const km = (body) => body.sources.flatMap(({ location: [lon, lat] }) => body.targets.map((target) => haversineKm({ latitude: lat, longitude: lon }, { latitude: target.location[1], longitude: target.location[0] }))).reduce((sum, one) => sum + one, 0);
  for (const [what, from, to, sizes] of [
    ['1,600 pairs close together', line(40, -34, 151), line(40, -33, 150), [[30, 33], [30, 7], [10, 40]]],
    ['360 pairs about 9,000 km apart: the distance runs out first', line(30, -34, 151), line(12, 47, 151), [[30, 1], [30, 1]]]
  ]) {
    const bodies = fakeMatrix();
    const legs = await fetchLegs(from.flatMap((one) => to.map((other) => ({ from: one, to: other }))));
    assert.equal(legs.size, from.length * to.length, what);
    assert.deepEqual(bodies.slice(0, sizes.length).map((body) => [body.sources.length, body.targets.length]), sizes, what);
    for (const body of bodies) assert.ok(body.sources.length * body.targets.length <= 1000 && km(body) <= 300000, what);
  }
});

test("dispatch legs: Geoapify's limits per request are kept (1,000 pairs, 300,000 km in all)", async () => {
  process.env.GEOAPIFY_API_KEY = 'k';
  const bodies = fakeMatrix();
  const pairs = Array.from({ length: 65 }, (_, i) => ({ from: { latitude: -33 - i * 0.01, longitude: 151 }, to: B }));
  const legs = await fetchLegs(pairs);
  assert.equal(legs.size, 65);
  assert.ok(bodies.every((body) => body.sources.length <= 30), 'at most 30 pairs of up to 10,000 km each');
});

test('dispatch legs: without a key, or when unreachable, nothing is measured and nothing leaks', async () => {
  assert.equal(await fetchLegs([{ from: A, to: B }]), null);
  process.env.GEOAPIFY_API_KEY = 'secret-key';
  const logged = [];
  const realError = console.error;
  console.error = (...parts) => logged.push(parts.join(' '));
  try {
    api.fetch = async (url) => { throw new Error(`failed: ${url} -33.8568`); };
    assert.equal(await fetchLegs([{ from: A, to: B }]), null);
  } finally {
    console.error = realError;
  }
  assert.ok(logged.length > 0);
  assert.doesNotMatch(logged.join('\n'), /secret-key|33\.85/);
});
