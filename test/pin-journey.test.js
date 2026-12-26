// One visit under the two-map check the whole way: Jira's events, both maps,
// publication, the technician's page in a browser and in the Android app,
// Start and End trip, the audit and the daily counts, all through the real
// files on fake maps, Jira, storage and queue (test/trip-fixture.js journey,
// test/visit-page.js). Also what a lookup costs, and how it behaves when
// events come twice and workers die. No real place, person or key.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGREE, answered, APP, DISPATCHER, empty, EN_ROUTE, fakeVisit, FV, indianMatch, NOW, ONE_SEARCH, pinWorld, SITE_FIELD, TECHNICIAN, temporary, THREE_SEARCHES } from './pin-fixture.js';
import { APPROXIMATE, ELSEWHERE, falls, IN_PROGRESS, journey, pass, PRIVATE, recovers, settle, TECH } from './trip-fixture.js';
import { open } from './visit-page.js';
import { renderReport, totalsOf } from '../src/lib/pin-metrics.js';

const EDITED = 'Demo Heights, 9 Trial Road, Mock Layout, Testpur, Karnataka 560999';
const OTHER_BUILDING = {
  latitude: 12.6, longitude: 77.6, formattedAddress: 'Demo Heights, 9 Trial Road, Mock Layout, Testpur - 560999, Karnataka, India',
  houseNumber: '9', name: 'Demo Heights', street: 'Trial Road', localities: ['Mock Layout']
};
/** A map that knows both buildings. */
const knows = (confidence) => ({ query }) => answered(indianMatch({ ...(query.startsWith('Demo Heights') ? OTHER_BUILDING : {}), confidence }));
const BOTH_KNOW = { geoapify: [knows(1)], ola: [knows(null)] };
const START = 'start-1234567890';
const [FIRST, SECOND] = ['end-first-123456', 'end-second-12345'];

const destinationOf = (url) => new URL(url).searchParams.get('destination');

/** The technician's page on the real job list and the real Navigate check. */
async function pageOf(w, mode) {
  const page = await open(w.list, { mode, navigation: () => w.navigate() });
  /** Tap Navigate, and where that led: null when nothing opened. */
  page.navigate = async () => {
    const before = page.went().length;
    if (mode === 'android') page.location.href = 'https://app.example/x1/tok';
    await page.tap('jobs', 'Navigate');
    const went = page.went();
    const url = mode === 'android' ? went.at(-1) : went.slice(before).at(-1);
    return url ? destinationOf(url) : null;
  };
  return page;
}
/** Every refusal someone read and every line logged, none of it private. */
const assertNothingPrivate = (w, answers = []) => {
  for (const { body } of answers) assert.doesNotMatch(body.error ?? '', PRIVATE);
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
};

for (const mode of ['browser', 'android']) {
  test(`${mode}, exact pin: booked, edited, corrected, driven, refused at 180 m, arrived, audited, counted`, async (t) => {
    const w = await journey(t, { maps: BOTH_KNOW });

    // Booked. Jira tells it twice; it is looked up once, assigned meanwhile.
    await Promise.all([w.event('created'), w.event('created')]);
    assert.equal(w.events.length, 1);
    await w.assignTo(TECH);
    const page = await pageOf(w, mode);
    assert.match(page.byId('jobs').textContent, /Checking the customer address/);
    for (const label of ['Navigate', 'Start trip']) assert.equal(page.find('jobs', label).disabled, true, label);
    await w.drain();
    assert.equal(w.mapCalls.length, 2);
    assert.deepEqual(w.writes, [{ by: APP, text: '12.500000, 77.500000' }]);
    await page.refresh();
    assert.equal(page.find('jobs', 'Start trip').disabled, false);
    assert.equal(await page.navigate(), ONE_SEARCH);

    // The address is edited and no event has come: the card is stale.
    t.mock.timers.tick(1000);
    w.visit.edit(EDITED);
    assert.equal(await page.navigate(), null, 'not the address the card shows, nor the other one unseen');
    assert.match(page.byId('banner').textContent, /Address changed: FV-1/);
    assert.match(page.byId('jobs').textContent, /Demo Heights/, 'the list was read again');
    assert.equal(page.find('jobs', 'Start trip').disabled, true);
    await w.drain();
    await page.refresh();
    assert.equal(await page.navigate(), EDITED);

    // The technician edits the field directly. The stale card must refresh first.
    t.mock.timers.tick(1000);
    w.visit.setPin(ELSEWHERE, { by: TECHNICIAN });
    assert.equal(await page.navigate(), null, 'nothing opens on a pin nobody verified');
    await w.event(SITE_FIELD);
    await page.refresh();
    assert.equal(w.visit.coordinates, ELSEWHERE);
    assert.equal(await page.navigate(), ELSEWHERE);

    // Another Jira editor replaces the pin. Address edits keep it until someone clears it.
    t.mock.timers.tick(1000);
    w.visit.setPin('12.700000, 77.700000', { by: DISPATCHER });
    await w.event(SITE_FIELD);
    await page.refresh();
    assert.equal(await page.navigate(), '12.700000, 77.700000');
    t.mock.timers.tick(1000);
    w.visit.edit(ONE_SEARCH);
    await w.event(FV.addressField);
    assert.equal(w.visit.coordinates, '12.700000, 77.700000');
    assert.equal(w.record().source, 'manual');
    t.mock.timers.tick(1000);
    w.visit.setPin(null, { by: TECHNICIAN });
    await w.event(SITE_FIELD);
    assert.equal((await w.navigate()).body.code, 'PIN_NOT_READY');
    await w.drain();
    assert.equal(await page.navigate(), null, 'the page still shows the other address, so the new one is shown first');
    assert.match(page.byId('jobs').textContent, /12 Example Road/);
    assert.equal(await page.navigate(), ONE_SEARCH);
    assert.equal(w.visit.coordinates, '12.500000, 77.500000');

    // Under way: the trip keeps its destination, whatever Jira says now.
    t.mock.timers.tick(60_000);
    const started = await w.phone('start', { operationId: START, reading: w.reading(5000) });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const tripId = started.body.trip.id;
    t.mock.timers.tick(1000);
    w.visit.edit(EDITED);
    await w.event(FV.addressField);
    await w.drain();
    await page.refresh();
    assert.equal(await page.navigate(), ONE_SEARCH);

    // Google led them 180 m away. The same tap, delivered three times.
    t.mock.timers.tick(20 * 60_000);
    const far = { tripId, operationId: FIRST, reading: w.reading(180) };
    const refusals = [];
    for (let i = 0; i < 3; i++) refusals.push(await w.phone('end', far));
    for (const { status, body } of refusals) {
      assert.equal(status, 409);
      assert.match(body.error, /^You are 180 m from the customer pin and must be within 50 m to end the trip; Google Maps may lead to a different point than the pin/);
    }
    assert.equal(w.visit.statusId, EN_ROUTE);
    const before = await w.summary();
    assert.deepEqual([before.firstEndChecks, before.firstDistanceRefusals, before.refusedTaps, before.refusedVisitsAutomatic], [1, 1, 1, 1]);
    assert.deepEqual([before.arrivalDistance.automaticExact, before.missingFirstEnd], [{ to25: 0, to50: 0, to100: 0, to250: 0, to1000: 0, over1000: 0 }, 0], 'no arrival');
    assert.equal((await w.trail()).arrivalCheck.distanceM, null);

    // At the door. Jira's answer is lost on the way, and the phone asks again.
    t.mock.timers.tick(60_000);
    const near = { tripId, operationId: SECOND, reading: w.reading(49) };
    falls(w, { does: true });
    const lost = await pass(t, w.phone('end', near));
    assert.equal(lost.status, 503);
    recovers(w);
    assert.equal((await w.phone('end', near)).status, 200);
    assert.equal(w.visit.statusId, IN_PROGRESS);

    // What is left of it.
    assert.deepEqual((await w.trail()).arrivalCheck, { precision: 'exact', setByPerson: false, limitApplied: true, distanceM: 49, gpsAccuracyM: 10, limitM: 50 });
    const trip = await w.panel();
    assert.deepEqual([trip.latest, trip.arrivalDistanceM, trip.isApproximate ?? false], [null, 49, false]);
    const days = await w.metrics.rebuildDailyCounts({ now: Date.now() });
    const n = totalsOf(days);
    assert.deepEqual(
      [n.visits, n.automaticExact, n.lookups, n.lookupAttempts, n.corrections, n.correctedVisits, n.firstEndChecks, n.firstDistanceRefusals, n.refusedTaps, n.arrivalDistance.automaticExact.to50, n.missingFirstEnd, n.missingAutomatic, n.endsWithoutId],
      [1, 1, 3, 3, 2, 1, 1, 1, 1, 1, 0, 0, 0]
    );
    assert.match(renderReport(days), /First End trip refused for distance: 1 of 1 visits \(100%\)/);
    assert.equal(w.mapCalls.length, 6, 'three addresses, one pair each');
    assertNothingPrivate(w, [...refusals, lost]);
    assert.doesNotMatch(JSON.stringify([w.facts(), days]), PRIVATE);
  });

  test(`${mode}, approximate pin: End trip 180 m away is recorded as 180 m`, async (t) => {
    const w = await journey(t, { maps: APPROXIMATE });
    await w.event('created');
    await w.assignTo(TECH);
    await w.drain();
    const page = await pageOf(w, mode);
    assert.match(page.byId('jobs').textContent, /Approximate pin/);
    assert.equal(await page.navigate(), ONE_SEARCH);

    const started = await w.phone('start', { operationId: START, reading: w.reading(5000) });
    await page.refresh();
    assert.equal(await page.navigate(), ONE_SEARCH);
    t.mock.timers.tick(20 * 60_000);
    const end = { tripId: started.body.trip.id, operationId: FIRST, reading: w.reading(180) };
    for (let i = 0; i < 2; i++) assert.equal((await w.phone('end', end)).status, 200, 'the same tap again is the same arrival');
    assert.equal(w.visit.statusId, IN_PROGRESS);
    assert.deepEqual((await w.trail()).arrivalCheck, { precision: 'approximate', setByPerson: false, limitApplied: false, distanceM: 180, gpsAccuracyM: 10, limitM: 50 });
    const trip = await w.panel();
    assert.deepEqual([trip.arrivalDistanceM, trip.isApproximate], [180, true]);
    const n = await w.summary();
    assert.deepEqual([n.automaticApproximate, n.firstEndChecks, n.firstDistanceRefusals, n.refusedTaps, n.missingFirstEnd], [1, 0, 0, 0, 0]);
    assert.deepEqual(n.arrivalDistance.approximate, { to25: 0, to50: 0, to100: 0, to250: 1, to1000: 0, over1000: 0 });
    assertNothingPrivate(w);
  });
}

test('a 300 m tie warns before Start and records arrival without a radius refusal', async (t) => {
  const w = await journey(t, { maps: { ...AGREE, ola: [answered(indianMatch({ latitude: 12.5027 }))] } });
  await w.event('created');
  await w.assignTo(TECH);
  await w.drain();
  const page = await pageOf(w, 'browser');
  assert.match(page.byId('jobs').textContent, /Maps disagree by 300 m/);
  assert.equal(await page.navigate(), ONE_SEARCH);
  const started = await w.phone('start', { operationId: START, reading: w.reading(5000) });
  assert.equal(started.status, 200);
  t.mock.timers.tick(20 * 60_000);
  const end = await w.phone('end', { tripId: started.body.trip.id, operationId: FIRST, reading: w.reading(300) });
  assert.equal(end.status, 200);
  const { arrivalCheck } = await w.trail();
  assert.deepEqual([arrivalCheck.precision, arrivalCheck.limitApplied, arrivalCheck.distanceM], ['approximate', false, 300]);
});

test('a customer with another address on file and a guest without a profile: the same directions, before and after Start trip', async (t) => {
  const customers = {
    guest: null,
    known: { accountId: 'customer-account', displayName: 'Known customer', address: EDITED, emailAddress: 'known@example.com' }
  };
  for (const mode of ['browser', 'android']) {
    const went = {};
    for (const [who, reporter] of Object.entries(customers)) {
      const w = await journey(t, { maps: BOTH_KNOW });
      w.visit.fields.reporter = reporter;
      await w.event('created');
      await w.assignTo(TECH);
      await w.drain();
      const page = await pageOf(w, mode);
      const before = await page.navigate();
      assert.equal((await w.phone('start', { operationId: START, reading: w.reading(5000) })).status, 200);
      await page.refresh();
      went[who] = [before, await page.navigate()];
    }
    assert.deepEqual(went, { guest: [ONE_SEARCH, ONE_SEARCH], known: [ONE_SEARCH, ONE_SEARCH] }, mode);
  }
});

// ── What a lookup costs ───────────────────────────────────────────────────

/** Both maps answer after these times, in ms. */
const slowly = (w, waits) => {
  const answer = w.lookup;
  w.lookup = async (map, ...rest) => {
    const given = await answer(map, ...rest);
    await new Promise((resolve) => { setTimeout(resolve, waits[map]); });
    return given;
  };
};
const sumOf = (counts, ...names) => Object.entries(counts).reduce((sum, [op, n]) => sum + (names.includes(op.split(' ')[0]) ? n : 0), 0);

/** From Jira's "created" event to a pin the technician can use, or the reason there is none. */
async function lookupCost(t, { maps, waits }) {
  // Three different searches. Without the double space, which src/lib/address.js takes out in Jira's answers and these fakes do not.
  const address = THREE_SEARCHES.replace('  ', ' ');
  const w = await journey(t, { maps, visit: { address, assignee: null } });
  slowly(w, waits);
  const from = Date.now();
  let events = 0;
  await w.event('created');
  while (w.events.length) {
    const event = w.events.shift();
    events++;
    if (event.at > Date.now()) t.mock.timers.tick(event.at - Date.now());
    await pass(t, w.deliver(event));
  }
  const calls = w.jiraCalls;
  const { state, published, run } = w.record();
  const storage = w.storage.counts();
  return {
    result: published ? state : `${state}, not published`, pairs: run.attempts.length, requests: w.mapCalls.length,
    jiraReads: calls.filter((call) => call.startsWith('GET')).length, jiraWrites: calls.filter((call) => call.startsWith('PUT')).length,
    storageReads: sumOf(storage, 'get', 'query'), storageWrites: sumOf(storage, 'set', 'delete'), events, seconds: (Date.now() - from) / 1000
  };
}

test('what one, two and three pairs cost, from the booking to the pin', async (t) => {
  const finds = (nth) => ({
    geoapify: [...Array(nth - 1).fill(empty()), ...AGREE.geoapify],
    ola: [...Array(nth - 1).fill(empty()), ...AGREE.ola]
  });
  const usual = { geoapify: 2000, ola: 1000 };
  const costs = {};
  for (const nth of [1, 2, 3]) costs[`pair ${nth} agrees`] = await lookupCost(t, { maps: finds(nth), waits: usual });
  costs['no pair finds it'] = await lookupCost(t, { maps: { geoapify: [empty()], ola: [empty()] }, waits: usual });
  costs['every call times out'] = await lookupCost(t, { maps: { geoapify: [temporary()], ola: [temporary()] }, waits: { geoapify: 18_000, ola: 10_000 } });
  if (process.env.SHOW_COSTS) console.table(costs);
  const row = (result, pairs, jiraReads, jiraWrites, storageReads, storageWrites, seconds, events = 1) => ({ result, pairs, requests: pairs * 2, jiraReads, jiraWrites, storageReads, storageWrites, events, seconds });
  assert.deepEqual(costs, {
    'pair 1 agrees': row('exact', 1, 5, 1, 9, 15, 2),
    'pair 2 agrees': row('exact', 2, 5, 1, 10, 18, 4),
    'pair 3 agrees': row('exact', 3, 5, 1, 11, 21, 6),
    'no pair finds it': row('unresolved', 3, 4, 0, 11, 20, 6),
    // 18 s each, and 10 s before the second and the third.
    'every call times out': row('unavailable', 3, 4, 0, 13, 26, 74, 3)
  });
});

// ── Events that come twice, workers that die ──────────────────────────────

/**
 * The queue as Forge runs it: at most `lanes` events at a time, each one
 * delivered twice, again after the wait a failed one asks for, and again
 * when its worker is gone at the function's 120 s limit.
 */
async function runQueue(t, w, { lanes = 5 } = {}) {
  const running = new Set();
  let most = 0;
  const take = (event) => {
    const { tries = 0 } = event;
    const tooLong = new Promise((resolve) => { setTimeout(resolve, 120_000, { retryOptions: { retryAfter: 1 } }); });
    const one = Promise.race([w.deliver(event, { retryContext: { retryCount: tries } }), tooLong]).then((again) => {
      running.delete(one);
      if (again) w.events.push({ ...event, at: Date.now() + again.retryOptions.retryAfter * 1000, tries: tries + 1 });
    });
    running.add(one);
    most = Math.max(most, running.size);
  };
  for (let i = 0; i < 4000; i++) {
    for (let next; running.size < lanes && (next = w.events.findIndex((event) => event.at <= Date.now())) >= 0;) {
      const [event] = w.events.splice(next, 1);
      take(event);
      if (!event.isCopy && !event.tries) w.events.push({ ...event, isCopy: true });
    }
    await settle();
    if (!running.size && !w.events.length) return most;
    t.mock.timers.tick(500);
  }
  throw new Error('The queue never emptied.');
}

test('many visits at once, every event twice, workers that die or fail half way: one pin each, never over six requests', async (t) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const visits = Array.from({ length: 20 }, (_, i) => fakeVisit({ id: String(20_000 + i), key: `FV-${i + 10}` }));
  const w = pinWorld({ clock: t.mock.timers, visits });
  slowly(w, { geoapify: 2000, ola: 1000 });
  // By the number of the call: these never come back, these throw what a careless library would.
  const [dies, throws] = [new Set([3, 4, 17, 30]), new Set([9, 22])];
  const answer = w.lookup;
  let calls = 0;
  w.lookup = async (map, query, country) => {
    const nth = ++calls;
    const given = await answer(map, query, country);
    if (dies.has(nth)) return new Promise(() => {});
    if (throws.has(nth)) throw new Error(`GET https://maps.example/search?key=FAKE-KEY&text=${query}`);
    return given;
  };

  await Promise.all(visits.flatMap((visit) => [w.ensure(visit), w.ensure(visit)]));
  assert.equal(w.events.length, 20, 'one run each');
  const most = await runQueue(t, w);
  assert.equal(most, 5);

  const records = visits.map((visit) => w.record(visit));
  assert.deepEqual(new Set(records.map(({ state, published, run }) => `${state} ${published} ${run.number} ${run.status}`)), new Set(['exact true 1 settled']));
  const requests = records.map(({ run }) => run.attempts.reduce((sum, { geoapify, ola }) => sum + Boolean(geoapify) + Boolean(ola), 0));
  assert.equal(requests.reduce((sum, n) => sum + n, 0), w.mapCalls.length, 'every request is on its visit\'s record');
  assert.ok(Math.max(...requests) <= 6 && Math.min(...requests) === 2, requests.join());
  assert.equal(w.writes.length, 20, 'each pin written once');
  for (const visit of visits) assert.equal(visit.coordinates, '12.500000, 77.500000');
  const n = await w.summary();
  assert.deepEqual([n.visits, n.automaticExact, n.lookups, n.missingAutomatic], [20, 20, 20, 0]);
  assert.ok(n.mapCalls.geoapify.lost + n.mapCalls.ola.lost > 0);
  assert.doesNotMatch(w.logs.join('\n'), /Sample|Example Road|560999|FAKE-KEY|maps\.example/);
  if (process.env.SHOW_COSTS) console.log({ requests: w.mapCalls.length, most: Math.max(...requests), settled: records.map(({ run }) => (run.settledAt - NOW) / 1000).sort((a, b) => a - b).join() });
});
