// The Geoapify route client with api.fetch replaced, so no network call is made.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { fetchRoadDistance } from '../src/geoapify-route.js';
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
