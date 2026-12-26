// End-to-end check of the Ola Maps client with api.fetch replaced by a fake
// Ola server, so no network call is made.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { fetchPairs, fetchRouteMatrix } from '../src/ola-maps.js';
import { pairKey } from '../src/lib/ola-maps.js';

const realFetch = api.fetch;
const point = (i) => ({ latitude: 12.9 + i * 0.01, longitude: 77.6 });

/** A fake Ola server: answers 1 km and 1 minute per 0.01° of latitude. */
function fakeOla({ failEvery = 0 } = {}) {
  const calls = [];
  api.fetch = async (url) => {
    const params = new URL(url).searchParams;
    const parse = (value) => value.split('|').map((p) => p.split(',').map(Number));
    const origins = parse(params.get('origins'));
    const destinations = parse(params.get('destinations'));
    calls.push(origins.length * destinations.length);

    if (failEvery && calls.length % failEvery === 0) {
      return { ok: false, status: 500, text: async () => 'boom' };
    }

    // Ola refuses requests over 50 pairs.
    if (origins.length * destinations.length > 50) {
      return { ok: false, status: 400, text: async () => 'too many pairs' };
    }

    const rows = origins.map(([lat1]) => ({
      elements: destinations.map(([lat2]) => {
        const steps = Math.round(Math.abs(lat2 - lat1) / 0.01);
        return { status: 'OK', distance: steps * 1000, duration: steps * 60 };
      })
    }));
    return { ok: true, status: 200, json: async () => ({ rows, status: 'SUCCESS' }) };
  };
  return calls;
}

afterEach(() => {
  api.fetch = realFetch;
  delete process.env.OLA_MAPS_API_KEY;
});

test('a 15-job route is split into requests of at most 50 pairs and fully answered', async () => {
  process.env.OLA_MAPS_API_KEY = 'test';
  const calls = fakeOla();
  const jobs = Array.from({ length: 15 }, (_, i) => point(i + 1));

  const matrix = await fetchRouteMatrix(point(0), jobs);

  assert.ok(calls.every((pairs) => pairs <= 50), `pairs per call: ${calls}`);
  assert.equal(calls.reduce((a, b) => a + b, 0), 16 * 15);
  assert.equal(matrix.size, 16 * 15);
  assert.deepEqual(matrix.get(pairKey(point(0), point(3))), { distanceKm: 3, travelMinutes: 3 });
});

test('pairs from failed requests are left out; the rest are still used', async () => {
  process.env.OLA_MAPS_API_KEY = 'test';
  fakeOla({ failEvery: 2 });
  const pairs = [0, 1, 2].map((t) => ({ from: point(t), to: point(10) }));

  const matrix = await fetchPairs(pairs);

  // Three origins, one request each; the second fails.
  assert.equal(matrix.size, 2);
  assert.equal(matrix.has(pairKey(point(1), point(10))), false);
});

test('without an API key nothing is sent and the result is null', async () => {
  const calls = fakeOla();
  assert.equal(await fetchRouteMatrix(point(0), [point(1)]), null);
  assert.equal(calls.length, 0);
});

test('technician route planning preserves throttling so the client can retry rather than show a guessed plan', async () => {
  process.env.OLA_MAPS_API_KEY = 'test';
  api.fetch = async () => ({ ok: false, status: 429, headers: { get: () => '60' }, text: async () => 'provider unavailable' });
  await assert.rejects(fetchRouteMatrix(point(0), [point(1)]), error => error.status === 429 && error.retryAfterMs === 60000);
});

test('pairs Ola does not serve (422) are handed back, so another map can be asked; other failures are not', async () => {
  process.env.OLA_MAPS_API_KEY = 'test';
  const pairs = [{ from: point(1), to: point(10) }, { from: point(2), to: point(10) }];
  api.fetch = async () => ({ ok: false, status: 422, text: async () => 'out of serviceable boundary' });
  const notServed = [];
  assert.equal(await fetchPairs(pairs, { byDestination: true, notServed }), null);
  assert.deepEqual(notServed, pairs);
  api.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  const failed = [];
  assert.equal(await fetchPairs(pairs, { byDestination: true, notServed: failed }), null);
  assert.deepEqual(failed, []);
});
