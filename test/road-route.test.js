// Start trip's road route: Ola Maps in India, Geoapify everywhere else
// (Harsha, 12 Dec "Maps outside India"; 22 Dec: a judge abroad runs a visit
// at an address of their own).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRouteLookup } from '../src/lib/road-route.js';
import { parseRouteMatrix, routeMatrixBody } from '../src/lib/geoapify-route.js';

const BENGALURU = { latitude: 12.975594, longitude: 77.66612 };
const BENGALURU_2 = { latitude: 12.978494, longitude: 77.666982 };
const SYDNEY = { latitude: -33.87177, longitude: 151.20666 };
const SYDNEY_2 = { latitude: -33.8568, longitude: 151.2153 };
const COLOMBO = { latitude: 6.9271, longitude: 79.8612 }; // in Ola's box, not in India

function lookup({ ola, geoapify } = {}) {
  const asked = [];
  const getRoute = createRouteLookup({
    ola: async (from, to) => { asked.push('ola'); return ola ? ola(from, to) : { distanceKm: 1, requestId: 'o', askedAt: 't' }; },
    geoapify: async (from, to) => { asked.push('geoapify'); return geoapify ? geoapify(from, to) : { distanceKm: 2, requestId: 'g', askedAt: 't' }; }
  });
  return { asked, getRoute };
}

test('a trip in India asks Ola Maps only, as before', async () => {
  const { asked, getRoute } = lookup();
  assert.deepEqual(await getRoute({ ...BENGALURU_2, accuracy: 9 }, BENGALURU),
    { distanceKm: 1, requestId: 'o', askedAt: 't', source: 'Ola Maps distance matrix', site: BENGALURU });
  assert.deepEqual(asked, ['ola']);
});

test('no road found in India stays no route: Geoapify is not asked', async () => {
  const { asked, getRoute } = lookup({ ola: () => null });
  assert.equal(await getRoute(BENGALURU_2, BENGALURU), null);
  assert.deepEqual(asked, ['ola']);
});

test('a trip outside India asks Geoapify only and says so', async () => {
  const { asked, getRoute } = lookup();
  assert.deepEqual(await getRoute(SYDNEY_2, SYDNEY),
    { distanceKm: 2, requestId: 'g', askedAt: 't', source: 'Geoapify route matrix', site: SYDNEY });
  assert.deepEqual(asked, ['geoapify']);
});

test('one end in India, the other abroad: Geoapify answers, and no road is no route', async () => {
  const { asked, getRoute } = lookup({ geoapify: () => null });
  assert.equal(await getRoute(BENGALURU, SYDNEY), null);
  assert.equal(await getRoute(SYDNEY, BENGALURU), null);
  assert.deepEqual(asked, ['geoapify', 'geoapify']);
});

test("a neighbour of India inside Ola's box: Ola refuses the place (422), Geoapify is asked", async () => {
  const refused = () => { throw Object.assign(new Error('422'), { status: 422 }); };
  const { asked, getRoute } = lookup({ ola: refused });
  assert.equal((await getRoute(COLOMBO, COLOMBO)).source, 'Geoapify route matrix');
  assert.deepEqual(asked, ['ola', 'geoapify']);
});

test('any other failure is passed on, so the phone can retry; nothing is guessed', async () => {
  const down = (status) => () => { throw Object.assign(new Error('down'), { status }); };
  const india = lookup({ ola: down(500) });
  await assert.rejects(india.getRoute(BENGALURU, BENGALURU_2), /down/);
  assert.deepEqual(india.asked, ['ola']);
  await assert.rejects(lookup({ geoapify: down(503) }).getRoute(SYDNEY, SYDNEY_2), /down/);
});

test('the Geoapify request: driving, metres, longitude first', () => {
  assert.deepEqual(routeMatrixBody({ ...SYDNEY, accuracy: 5 }, SYDNEY_2), {
    mode: 'drive',
    units: 'metric',
    sources: [{ location: [151.20666, -33.87177] }],
    targets: [{ location: [151.2153, -33.8568] }]
  });
});

test('the Geoapify answer: metres to km, 0 is a real distance, null is no road', () => {
  const answer = (distance) => ({ sources_to_targets: [[{ distance, time: 60, source_index: 0, target_index: 0 }]] });
  assert.equal(parseRouteMatrix(answer(67406)), 67.406);
  assert.equal(parseRouteMatrix(answer(0)), 0, 'the trip starts at the customer');
  assert.equal(parseRouteMatrix(answer(null)), null);
});

test('an answer that is not a route matrix throws: it is not "no road"', () => {
  for (const body of [null, {}, { sources_to_targets: [] }, { sources_to_targets: [[]] }, { sources_to_targets: [[{ distance: '12' }]] }, { sources_to_targets: [[{ distance: -1 }]] }]) {
    assert.throws(() => parseRouteMatrix(body), /unexpected answer/);
  }
});

test('visit-jira.js builds getRoute from both services', () => {
  const source = readFileSync(new URL('../src/visit-jira.js', import.meta.url), 'utf8');
  assert.match(source, /import \{ createRouteLookup \} from '\.\/lib\/road-route\.js'/);
  assert.match(source, /import \{ fetchRoadDistance as fetchGeoapifyDistance \} from '\.\/geoapify-route\.js'/);
  assert.match(source, /createRouteLookup\(\{ ola: fetchRoadDistance, geoapify: fetchGeoapifyDistance \}\)/);
});
