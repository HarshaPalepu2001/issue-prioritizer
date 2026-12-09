import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDistanceMatrixUrl,
  formatCoordinates,
  groupPairsByDestination,
  groupPairsByOrigin,
  isInServiceArea,
  MAX_PAIRS_PER_REQUEST,
  pairKey,
  parseDistanceMatrixResponse,
  splitMatrix,
  uniqueValidPoints
} from '../src/lib/ola-maps.js';
import { candidatePairs, haversineKm, nearestTechnician, roundTravel, travelBetween } from '../src/lib/distance.js';
import { planRoute, withTravel } from '../src/lib/route.js';
import { orderJobs } from '../src/lib/job-order.js';
import { ROUTE_SETTINGS } from '../src/config.js';

const depot = { latitude: 12.9716, longitude: 77.5946 };
const stopA = { key: 'A', priority: 'Medium', latitude: 12.9806, longitude: 77.5946 };
const stopB = { key: 'B', priority: 'Medium', latitude: 13.0166, longitude: 77.5946 };

test('formatCoordinates formats valid points and skips invalid ones', () => {
  const formatted = formatCoordinates([
    depot,
    { latitude: null, longitude: 77.5 },
    stopA
  ]);
  assert.equal(formatted, '12.9716,77.5946|12.9806,77.5946');
});

test('buildDistanceMatrixUrl builds traffic and basic endpoints', () => {
  const liveUrl = new URL(
    buildDistanceMatrixUrl({ origins: [depot], destinations: [stopA, stopB], apiKey: 'test-key' })
  );
  assert.equal(liveUrl.origin + liveUrl.pathname, 'https://api.olamaps.io/routing/v1/distanceMatrix');
  assert.equal(liveUrl.searchParams.get('origins'), '12.9716,77.5946');
  assert.equal(liveUrl.searchParams.get('destinations'), '12.9806,77.5946|13.0166,77.5946');
  assert.equal(liveUrl.searchParams.get('api_key'), 'test-key');

  const basicUrl = new URL(
    buildDistanceMatrixUrl({ origins: [depot], destinations: [stopA], apiKey: 'test-key', basic: true })
  );
  assert.equal(basicUrl.origin + basicUrl.pathname, 'https://api.olamaps.io/routing/v1/distanceMatrix/basic');
});

test('parseDistanceMatrixResponse handles numeric fields, value objects, and non-OK elements', () => {
  const data = {
    rows: [
      {
        elements: [
          { status: 'OK', distance: 2450, duration: 720 },
          { status: 'ZERO_RESULTS', distance: 0, duration: 0 }
        ]
      },
      {
        elements: [
          { status: 'OK', distance: { value: 6100 }, duration: { value: 1500 } },
          { status: 'OK', distance: 1000, duration: 300 }
        ]
      }
    ]
  };

  const matrix = parseDistanceMatrixResponse(data, [depot, stopA], [stopA, stopB]);

  assert.deepEqual(matrix.get(pairKey(depot, stopA)), { distanceKm: 2.45, travelMinutes: 12 });
  assert.equal(matrix.has(pairKey(depot, stopB)), false);
  assert.deepEqual(matrix.get(pairKey(stopA, stopA)), { distanceKm: 6.1, travelMinutes: 25 });
  assert.deepEqual(matrix.get(pairKey(stopA, stopB)), { distanceKm: 1, travelMinutes: 5 });
});

test('uniqueValidPoints deduplicates coordinates and enforces limit', () => {
  const points = uniqueValidPoints([depot, { ...depot }, stopA, stopB], 2);
  assert.equal(points.length, 2);
  assert.deepEqual(points[0], depot);
  assert.deepEqual(points[1], { latitude: stopA.latitude, longitude: stopA.longitude });
});

test('planRoute and withTravel use Ola Maps matrix when present and fall back per leg', () => {
  const matrix = new Map([
    // Even though stopA is closer in a straight line, heavy traffic makes stopB faster.
    [pairKey(depot, stopA), { distanceKm: 3.2, travelMinutes: 35 }],
    [pairKey(depot, stopB), { distanceKm: 6.4, travelMinutes: 14 }],
    [pairKey(stopB, stopA), { distanceKm: 5.5, travelMinutes: 18 }]
  ]);

  const route = planRoute([stopA, stopB], depot, ROUTE_SETTINGS, new Date('2026-11-30T08:00:00Z'), matrix);

  assert.deepEqual(route.map((j) => j.key), ['B', 'A']);
  assert.equal(route[0].distanceKm, 6.4);
  assert.equal(route[0].travelMinutes, 14);
  assert.equal(route[0].byRoad, true);
  assert.equal(route[0].etaMinutes, 14);
  // Distance and drive time are always from the technician, the same numbers
  // the dispatcher sees; only the arrival time follows the route (B → A).
  assert.equal(route[1].distanceKm, 3.2);
  assert.equal(route[1].travelMinutes, 35);
  assert.equal(route[1].byRoad, true);
  assert.equal(route[1].etaMinutes, 14 + ROUTE_SETTINGS.onSiteMinutes + 18);

  // Partial matrix: missing legs fall back cleanly to Haversine.
  const partialMatrix = new Map([[pairKey(depot, stopA), { distanceKm: 2.5, travelMinutes: 10 }]]);
  const ordered = orderJobs([stopA, stopB], depot, 'priority', ROUTE_SETTINGS, new Date('2026-11-30T08:00:00Z'), partialMatrix);
  assert.equal(ordered[0].distanceKm, 2.5);
  assert.equal(ordered[0].travelMinutes, 10);
  assert.equal(ordered[0].byRoad, true);
  // No road leg: a road estimate (straight line × roadFactor), marked as such.
  assert.equal(ordered[1].byRoad, false);
  assert.equal(ordered[1].distanceKm, Math.round(haversineKm(depot, stopB) * ROUTE_SETTINGS.roadFactor * 10) / 10);

  const direct = withTravel([stopA], depot, ROUTE_SETTINGS, partialMatrix);
  assert.equal(direct[0].distanceKm, 2.5);
});

test('nearestTechnician prefers road distance from Ola Maps matrix when available', () => {
  const techCloseStraight = { accountId: '1', displayName: 'Blocked By Flyover', ...stopA };
  const techFarStraight = { accountId: '2', displayName: 'Direct Road', ...stopB };

  const matrix = new Map([
    [pairKey(techCloseStraight, depot), { distanceKm: 9.8, travelMinutes: 28 }],
    [pairKey(techFarStraight, depot), { distanceKm: 4.2, travelMinutes: 11 }]
  ]);

  const nearest = nearestTechnician(depot, [techCloseStraight, techFarStraight], matrix);
  assert.equal(nearest.displayName, 'Direct Road');
  assert.equal(nearest.distanceKm, 4.2);
  assert.equal(nearest.travelMinutes, 11);
});


// A row of points 1 km apart going north from the depot.
const pointsNorth = (count, start = 0) =>
  Array.from({ length: count }, (_, i) => ({
    key: `P${start + i}`,
    latitude: Math.round((12.9 + (start + i) * 0.009) * 1e6) / 1e6,
    longitude: 77.6
  }));

test('splitMatrix keeps every request within 50 pairs and covers each pair once', () => {
  for (const [originCount, destinationCount] of [[1, 1], [16, 15], [1, 60], [60, 1], [7, 7], [3, 50], [51, 51]]) {
    const origins = pointsNorth(originCount);
    const destinations = pointsNorth(destinationCount, 100);
    const requests = splitMatrix(origins, destinations);
    const seen = new Set();

    for (const request of requests) {
      assert.ok(request.origins.length * request.destinations.length <= MAX_PAIRS_PER_REQUEST);
      for (const from of request.origins) {
        for (const to of request.destinations) {
          const key = pairKey(from, to);
          assert.equal(seen.has(key), false, `pair sent twice: ${key}`);
          seen.add(key);
        }
      }
    }

    assert.equal(seen.size, originCount * destinationCount, `${originCount}×${destinationCount}`);
  }

  assert.equal(splitMatrix(pointsNorth(16), pointsNorth(15, 100)).length, 6);
  assert.deepEqual(splitMatrix([], pointsNorth(3)), []);
});

test('groupPairsByOrigin groups by start point and drops bad or repeated points', () => {
  const tech = { latitude: 12.9, longitude: 77.6 };
  const groups = groupPairsByOrigin([
    { from: tech, to: stopA },
    { from: { ...tech }, to: stopB },
    { from: tech, to: { ...stopA } },
    { from: depot, to: stopA },
    { from: { latitude: null, longitude: 77 }, to: stopA },
    { from: depot, to: null }
  ]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].origin, tech);
  assert.equal(groups[0].destinations.length, 2);
  assert.equal(groups[1].destinations.length, 1);
});

test('groupPairsByDestination puts every origin bound for a point in one group', () => {
  const techA = { latitude: 12.9, longitude: 77.6 };
  const techB = { latitude: 12.91, longitude: 77.61 };
  const groups = groupPairsByDestination([
    { from: techA, to: stopA },
    { from: techB, to: { ...stopA } },
    { from: { ...techA }, to: stopA },
    { from: techA, to: stopB },
    { from: { latitude: null, longitude: 77 }, to: stopA },
    { from: techB, to: null }
  ]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].destination, { latitude: stopA.latitude, longitude: stopA.longitude });
  assert.equal(groups[0].origins.length, 2);
  assert.equal(groups[1].origins.length, 1);
});

test('candidatePairs picks each point\'s closest technicians in a straight line', () => {
  const techs = pointsNorth(5).map((p, i) => ({ ...p, accountId: String(i) }));
  const ticket = { key: 'T', latitude: 12.9 + 4 * 0.009, longitude: 77.6 }; // at tech 4

  const pairs = candidatePairs([ticket, { key: 'none', latitude: null, longitude: null }], techs, 2);

  assert.deepEqual(pairs.map((p) => p.from.accountId), ['4', '3']);
  assert.ok(pairs.every((p) => p.to === ticket));
  assert.deepEqual(candidatePairs([ticket], [], 3), []);
});

test('nearestTechnician never compares road distance with straight-line distance', () => {
  // Tech 1 is 1 km away in a straight line but has no road leg; tech 2 has a
  // 6 km road leg. Comparing 1 km straight with 6 km road would be unfair.
  const tech1 = { accountId: '1', displayName: 'No road leg', latitude: 12.9806, longitude: 77.5946 };
  const tech2 = { accountId: '2', displayName: 'Road leg', latitude: 13.0166, longitude: 77.5946 };
  const matrix = new Map([[pairKey(tech2, depot), { distanceKm: 6, travelMinutes: 20 }]]);

  const nearest = nearestTechnician(depot, [tech1, tech2], matrix);
  assert.equal(nearest.displayName, 'Road leg');
  assert.equal(nearest.travelMinutes, 20);
  assert.equal(nearest.byRoad, true);

  // With no road legs at all, the same road estimate as the technician app
  // is used for everyone.
  const fallback = nearestTechnician(depot, [tech1, tech2], new Map());
  assert.equal(fallback.displayName, 'No road leg');
  assert.equal(fallback.byRoad, false);
  assert.deepEqual(
    { distanceKm: fallback.distanceKm, travelMinutes: fallback.travelMinutes },
    roundTravel(travelBetween(tech1, depot, ROUTE_SETTINGS))
  );
});

test('points outside India are never sent to Ola Maps', () => {
  const arkansas = { latitude: 35.2, longitude: -90.8 }; // a real mis-geocode
  assert.equal(isInServiceArea(depot), true);
  assert.equal(isInServiceArea(arkansas), false);
  assert.equal(isInServiceArea({ latitude: 51.5, longitude: -0.1 }), false);

  assert.equal(uniqueValidPoints([depot, arkansas, stopA]).length, 2);
  const groups = groupPairsByOrigin([{ from: depot, to: arkansas }, { from: depot, to: stopA }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].destinations, [{ latitude: stopA.latitude, longitude: stopA.longitude }]);
});

test('queue page and technician app give the same distance for the same pair', () => {
  const tech = { accountId: '1', displayName: 'Tech', ...depot };
  const job = { ...stopA };
  const now = new Date('2026-11-30T08:00:00Z');

  for (const matrix of [null, new Map([[pairKey(tech, job), { distanceKm: 4.04, travelMinutes: 12.6 }]])]) {
    const dispatcher = nearestTechnician(job, [tech], matrix, ROUTE_SETTINGS);
    const [app] = orderJobs([job], tech, 'route', ROUTE_SETTINGS, now, matrix);
    assert.deepEqual(
      { distanceKm: app.distanceKm, travelMinutes: app.travelMinutes, byRoad: app.byRoad },
      { distanceKm: dispatcher.distanceKm, travelMinutes: dispatcher.travelMinutes, byRoad: dispatcher.byRoad }
    );
  }
});
