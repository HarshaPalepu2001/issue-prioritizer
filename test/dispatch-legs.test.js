// Dispatch distances (manager page, panel, Let Rovo decide) in any country:
// Ola Maps in India, Geoapify everywhere else (Harsha, 12 Dec "Maps outside
// India"; 26 Dec "Fix dispatch abroad").

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLegLookup } from '../src/lib/road-route.js';
import { pairKey } from '../src/lib/ola-maps.js';
import { samplePace } from '../src/lib/traffic.js';
import { TRAFFIC_SETTINGS } from '../src/config.js';
import { buildPlan, measureByRoad, visitPoint } from '../src/lib/dispatch-grid.js';
import { briefAnswer, decidePlanSettings } from '../src/lib/rovo-decide.js';

const BENGALURU = { latitude: 12.975594, longitude: 77.66612 };
const BENGALURU_2 = { latitude: 12.978494, longitude: 77.666982 };
const SYDNEY = { latitude: -33.87177, longitude: 151.20666 };
const SYDNEY_2 = { latitude: -33.8568, longitude: 151.2153 };
const LONDON = { latitude: 51.5034, longitude: -0.1276 };
const COLOMBO = { latitude: 6.9271, longitude: 79.8612 }; // in Ola's box, not in India
const COLOMBO_2 = { latitude: 6.9, longitude: 79.86 };

const legsOf = (pairs, leg) => new Map(pairs.map(({ from, to }) => [pairKey(from, to), leg]));

function lookup({ ola, geoapify } = {}) {
  const asked = [];
  const fetchLegs = createLegLookup({
    ola: async (pairs, notServed) => { asked.push(['ola', pairs.length]); return ola ? ola(pairs, notServed) : legsOf(pairs, { distanceKm: 1, travelMinutes: 2 }); },
    geoapify: async (pairs) => { asked.push(['geoapify', pairs.length]); return geoapify ? geoapify(pairs) : legsOf(pairs, { distanceKm: 3, travelMinutes: 4, source: 'Geoapify' }); }
  });
  return { asked, fetchLegs };
}

test('India is measured by Ola Maps only, as before', async () => {
  const { asked, fetchLegs } = lookup();
  const legs = await fetchLegs([{ from: BENGALURU_2, to: BENGALURU }]);
  assert.deepEqual(legs.get(pairKey(BENGALURU_2, BENGALURU)), { distanceKm: 1, travelMinutes: 2 });
  assert.deepEqual(asked, [['ola', 1]]);
});

test('outside India, Geoapify only; one round can hold both', async () => {
  const { asked, fetchLegs } = lookup();
  const legs = await fetchLegs([{ from: BENGALURU_2, to: BENGALURU }, { from: SYDNEY_2, to: SYDNEY }, { from: BENGALURU, to: SYDNEY }]);
  assert.equal(legs.size, 3);
  assert.equal(legs.get(pairKey(SYDNEY_2, SYDNEY)).source, 'Geoapify');
  assert.equal(legs.get(pairKey(BENGALURU, SYDNEY)).source, 'Geoapify');
  assert.deepEqual(asked, [['ola', 1], ['geoapify', 2]]);
});

test("a neighbour of India inside Ola's box: the pairs Ola does not serve go to Geoapify", async () => {
  const { asked, fetchLegs } = lookup({ ola: (pairs, notServed) => { notServed.push(...pairs); return null; } });
  const legs = await fetchLegs([{ from: COLOMBO_2, to: COLOMBO }]);
  assert.equal(legs.get(pairKey(COLOMBO_2, COLOMBO)).source, 'Geoapify');
  assert.deepEqual(asked, [['ola', 1], ['geoapify', 1]]);
});

test('Ola failing in India is not replaced: those pairs stay unmeasured', async () => {
  const { asked, fetchLegs } = lookup({ ola: () => null });
  assert.equal(await fetchLegs([{ from: BENGALURU_2, to: BENGALURU }]), null);
  assert.deepEqual(asked, [['ola', 1]]);
});

test("Geoapify's times say nothing about Ola's live traffic, so they teach the app no traffic", () => {
  const ola = new Map([['a', { distanceKm: 20, travelMinutes: 40 }]]);
  const both = new Map([...ola, ['b', { distanceKm: 100, travelMinutes: 60, source: 'Geoapify' }]]);
  assert.deepEqual(samplePace(both, TRAFFIC_SETTINGS), samplePace(ola, TRAFFIC_SETTINGS));
  assert.equal(samplePace(new Map([['b', { distanceKm: 100, travelMinutes: 60, source: 'Geoapify' }]]), TRAFFIC_SETTINGS), null);
});

// ── The plan and the brief ──────────────────────────────────────────────

const technician = (id, point) => ({ accountId: id, displayName: id, ...point, seenAt: '2026-12-26T10:00:00.000Z' });
const visit = (point) => ({ key: 'FV-1', summary: 'AC repair', created: '2026-12-26T09:00:00.000Z', siteCoordinates: point });

async function decide(site, technicians, fetchLegs) {
  const waiting = [visit(site)];
  const planWith = (travelMatrix) => buildPlan({ waiting, technicians, travelMatrix, plan: decidePlanSettings });
  const { plan } = await measureByRoad(planWith, new Map([['FV-1', visitPoint(waiting[0])]]), technicians, fetchLegs, { onRow: decidePlanSettings.onRow, maxRounds: Infinity });
  return { plan, brief: briefAnswer({ space: { key: 'FV' }, plan }) };
}

test('Let Rovo decide in Sydney: every candidate has a road distance, and the brief says who measured it', async () => {
  const { fetchLegs } = lookup();
  const { brief } = await decide(SYDNEY, [technician('near', SYDNEY_2)], fetchLegs);
  assert.equal(brief.error, undefined);
  const [candidate] = brief.visits[0].candidates;
  assert.equal(candidate.roadKm, 3);
  assert.equal(candidate.measuredBy, 'Geoapify road route without live traffic, asked just now');
});

test('a technician with no road to the site is no candidate, and does not stop the others', async () => {
  const { fetchLegs } = lookup({
    geoapify: (pairs) => new Map(pairs.map(({ from, to }) => [pairKey(from, to), from.accountId === 'overseas' ? { noRoad: true } : { distanceKm: 3, travelMinutes: 4, source: 'Geoapify' }]))
  });
  const { plan, brief } = await decide(SYDNEY, [technician('near', SYDNEY_2), technician('overseas', LONDON)], fetchLegs);
  assert.equal(brief.error, undefined);
  assert.deepEqual(brief.visits[0].candidates.map((candidate) => candidate.accountId), ['near']);
  assert.equal(plan.waiting[0].suggested, 'near');
});

test('only technicians with no road: nobody is near, which is not the same as nobody on duty', async () => {
  const { fetchLegs } = lookup({ geoapify: (pairs) => legsOf(pairs, { noRoad: true }) });
  const { plan, brief } = await decide(SYDNEY, [technician('overseas', LONDON)], fetchLegs);
  assert.equal(brief.error, undefined);
  assert.equal(brief.visits[0].noneAvailable, true);
  assert.equal(plan.waiting[0].needs, 'far');
});

test('when the map does not answer the brief still has the candidate, on an estimate marked as one', async () => {
  const { fetchLegs } = lookup({ geoapify: () => null });
  const { brief } = await decide(SYDNEY, [technician('near', SYDNEY_2)], fetchLegs);
  assert.equal(brief.error, undefined);
  assert.deepEqual(brief.visits[0].candidates.map(({ accountId, measuredBy }) => [accountId, measuredBy]), [['near', 'road estimate']]);
});

test('dispatch.js measures with both services, and the page is told whether anything was measured', () => {
  const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  assert.match(read('route-matrix.js'), /fetchRoadLegs = createLegLookup\(\{\s*ola: \(pairs, notServed\) => fetchPairs\(pairs, \{ byDestination: true, notServed \}\),\s*geoapify: fetchLegs\s*\}\)/);
  for (const file of ['dispatch.js', 'index.js']) {
    assert.match(read(file), /import \{ fetchRoadLegs \} from '\.\/route-matrix\.js'/, `${file}: the manager page and the queue page`);
    assert.match(read(file), /distanceSource: travelMatrix \? 'road' : 'estimate'/);
  }
  const page = readFileSync(new URL('../static/hello-world/src/Manager.js', import.meta.url), 'utf8');
  assert.match(page, /data\.distanceSource === 'road' \? 'Road km' : 'Est\. km'/);
});
