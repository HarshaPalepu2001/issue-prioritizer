// The reliability numbers: what is kept of a visit under the two-map check,
// how it is counted, and that keeping it can never cost a technician
// anything. The rules are src/lib/pin-metrics.js; the rest runs the real
// files on the fake Jira, storage and queue (test/trip-fixture.js). Nothing
// here is a real place or person.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { AGREE, CREATED_BEFORE, DISPATCHER, empty, HERE, NOW, ONE_SEARCH, temporary, THREE_SEARCHES } from './pin-fixture.js';
import { APPROXIMATE, falls, IN_PROGRESS, pass, recovers, settle, SPACES, trips } from './trip-fixture.js';
import { northOf } from './visit-fixtures.js';
import {
  aggregateVisits, arrivalFact, bandOf, endFact, factId, MAX_FACTS_PER_VISIT, openedFact, pinFacts, reduceVisit, totalsOf
} from '../src/lib/pin-metrics.js';

const DAY = 86_400_000;
const at = (days, hours = 0) => NOW - days * DAY + hours * 3_600_000;

// ── Facts, as the app makes them ──────────────────────────────────────────

const trip = (extra = {}) => ({
  tripId: 'trip-1', startedAt: at(1), destination: { state: 'exact', source: 'geoapify', point: HERE, ...extra }
});
/** An End tap that reached the distance check, `metres` from an exact pin. */
const tap = (metres, { op = 'end-operation-1', when = at(1, 1), earlier = 0, accuracy = 10, pin = {} } = {}) => endFact({
  trip: trip(pin), reading: { ...northOf(HERE, metres), accuracy, capturedAt: when, ...(op ? { operationId: op } : {}) }, isRefused: metres > 50, earlier
});
const arrived = (metres, { when = at(1, 2), accuracy = 10, pin = {} } = {}) => arrivalFact({ trip: trip(pin), reading: { ...northOf(HERE, metres), accuracy, capturedAt: when } });
const APPROX = { state: 'approximate' };
const MANUAL = { source: 'manual' };
const record = (state, { run = 'run-1', when = at(2), attempts = [{ geoapify: { kind: 'ok' }, ola: { kind: 'ok' } }], reason = 'maps-agree', apartM = 4, ...extra } = {}) => ({
  policy: 'v2', manual: null, closed: false, run: { id: run, status: 'settled', settledAt: when, attempts },
  automatic: { state, source: 'geoapify', reason, apartM, runId: run, settledAt: when }, ...extra
});
const looked = (...args) => pinFacts(record(...args))[0];
const corrected = (id = 'receipt-1', when = at(1), automatic = {}) => pinFacts({ policy: 'v2', run: { id: 'run-1', status: 'running' }, automatic, manual: { by: 'someone', at: when, receipt: id } })[0];

const visitOf = (...facts) => facts.reduce(reduceVisit, null);
const count = (...visits) => totalsOf(aggregateVisits(visits, { until: NOW }));
/** The numbers that are not zero. */
const some = (counts) => Object.fromEntries(Object.entries(counts).flatMap(([name, value]) => {
  if (typeof value === 'number') return value ? [[name, value]] : [];
  const inner = some(value);
  return Object.keys(inner).length ? [[name, inner]] : [];
}));

// ── Bands ─────────────────────────────────────────────────────────────────

test('bands go by unrounded metres: 50 m is inside the radius, 50.4 m is a refusal and never beside the arrivals', () => {
  assert.deepEqual([0, 25, 25.01, 50, 50.0001, 50.4, 100, 100.1, 250, 250.5, 1000, 1000.1].map(bandOf),
    ['to25', 'to25', 'to50', 'to50', 'to100', 'to100', 'to100', 'to250', 'to250', 'to1000', 'to1000', 'over1000']);
  assert.deepEqual([null, undefined, NaN, -1, Infinity].map(bandOf), [null, null, null, null, null]);
  assert.deepEqual([tap(50.4).distance, tap(50.4).isRefused, tap(50).distance, tap(50).isRefused], ['to100', true, 'to50', false]);
});

test('a fact holds bands and choices, never a distance, a coordinate, an address or a person', () => {
  const facts = [
    openedFact(at(2)), tap(180), arrived(20), corrected(),
    looked('approximate', { reason: 'maps-apart', apartM: 181.7, address: ONE_SEARCH, point: HERE, attempts: [{ geoapify: { kind: 'ok', matches: [HERE] }, ola: { kind: 'temporary', cause: 'timeout' } }] })
  ];
  assert.doesNotMatch(JSON.stringify(facts), /12\.5|77\.5|18[01]|Sample|560999|someone|latitude|address/);
  assert.deepEqual(facts[1], { kind: 'end', id: 'end-operation-1-refused', attempt: 'end-operation-1', at: at(1, 1), startedAt: at(1), earlier: 0, isRefused: true, type: 'automaticExact', distance: 'to250', accuracy: 'to25' });
  assert.deepEqual(facts[4].calls, { geoapify: { answered: 1 }, ola: { timeout: 1 } });
  assert.equal(facts[4].isApart, true);
});

// ── One visit, once ───────────────────────────────────────────────────────

test('the same refused first attempt delivered again and again is one first refusal', () => {
  const visit = visitOf(looked('exact'), tap(180), tap(180), tap(180, { when: at(1, 2) }), tap(180));
  const summary = count(visit);
  assert.equal(summary.firstDistanceRefusals, 1);
  assert.deepEqual([summary.firstEndChecks, summary.refusedTaps, summary.refusedVisitsAutomatic], [1, 1, 1]);
  const [early, late] = [tap(180, { when: at(5) }), tap(180, { when: at(1) })];
  for (const facts of [[early, late], [late, early]]) assert.equal(visitOf(...facts)[factId(early)].at, at(5), 'the time of the first');
});

test('repeated taps are one visit refused, and counted apart as taps', () => {
  const summary = count(visitOf(looked('exact'), tap(180), tap(120, { op: 'end-operation-2', when: at(1, 2), earlier: 1 }), tap(60, { op: 'end-operation-3', when: at(1, 3), earlier: 2 })));
  assert.deepEqual([summary.firstEndChecks, summary.firstDistanceRefusals, summary.refusedVisitsAutomatic, summary.refusedTaps], [1, 1, 1, 3]);
  assert.deepEqual(some(summary.firstEndDistance), { automaticExact: { to250: 1 } }, 'the first attempt\'s band');
});

test('refused at first, then arrived: still a first refusal, and one arrival', () => {
  const summary = count(visitOf(looked('exact'), tap(180), tap(20, { op: 'end-operation-2', when: at(1, 2), earlier: 1 }), arrived(20)));
  assert.deepEqual([summary.firstDistanceRefusals, summary.firstEndChecks], [1, 1]);
  assert.deepEqual(some(summary.arrivalDistance), { automaticExact: { to25: 1 } });
});

test('a visit that never finishes counts once, with its refusal', () => {
  const summary = count(visitOf(openedFact(at(3)), looked('exact'), tap(400)));
  assert.deepEqual([summary.visits, summary.firstEndChecks, summary.firstDistanceRefusals], [1, 1, 1]);
  assert.deepEqual(some(summary.arrivalDistance), {});
});

test('one attempt judged twice is one attempt with its first answer, and its later refusal is not lost', () => {
  const summary = count(visitOf(looked('exact'), tap(180, { when: at(1, 3) }), tap(20, { when: at(1, 1) })));
  assert.deepEqual([summary.firstEndChecks, summary.firstDistanceRefusals, summary.refusedVisitsAutomatic, summary.refusedTaps], [1, 0, 1, 1]);
});

test('automatic and manual exact pins are counted apart; an approximate pin is in no refusal rate', () => {
  const summary = count(
    visitOf(looked('exact'), tap(180)),
    visitOf(looked('exact'), corrected(), tap(180, { pin: MANUAL }), tap(10, { op: 'end-operation-2', when: at(1, 2), earlier: 1, pin: MANUAL }), arrived(10, { pin: MANUAL })),
    visitOf(looked('approximate'), arrived(180, { pin: APPROX, accuracy: 60 }))
  );
  assert.deepEqual([summary.firstEndChecks, summary.firstDistanceRefusals, summary.firstEndChecksManual, summary.firstDistanceRefusalsManual], [2, 2, 1, 1]);
  assert.deepEqual([summary.refusedVisitsAutomatic, summary.refusedVisitsManual], [1, 1]);
  assert.deepEqual(some(summary.arrivalDistance), { manualExact: { to25: 1 }, approximate: { to250: 1 } });
  assert.deepEqual(some(summary.arrivalAccuracy), { manualExact: { to25: 1 }, approximate: { to100: 1 } });
});

// ── The automatic outcome ─────────────────────────────────────────────────

test('a later correction by a person does not improve the automatic result, and is counted once', () => {
  const visit = visitOf(looked('unresolved', { reason: 'no-match', apartM: null }), corrected('receipt-1', at(0)), corrected('receipt-1', at(0)), corrected('receipt-2', at(0, -1)));
  const summary = count(visit);
  assert.deepEqual([summary.automaticUnresolved, summary.automaticExact, summary.manualOnly], [1, 0, 0]);
  assert.deepEqual([summary.corrections, summary.correctedVisits], [2, 1]);
});

test('the latest settled decision before Start trip counts, not one from after it or from after the cutoff', () => {
  const early = looked('unavailable', { run: 'run-1', when: at(4), reason: 'maps-unavailable', apartM: null });
  const second = looked('exact', { run: 'run-2', when: at(3) });
  const afterStart = looked('approximate', { run: 'run-3', when: at(0) });
  assert.deepEqual([count(visitOf(early, second)).automaticExact, count(visitOf(second, early)).automaticExact], [1, 1], 'in any order');
  assert.equal(count(visitOf(early)).automaticOutages, 1, 'before the retry');
  const travelled = count(visitOf(early, second, tap(20), arrived(20), afterStart));
  assert.deepEqual([travelled.automaticExact, travelled.automaticApproximate], [1, 0]);
  const late = looked('exact', { when: at(0), closed: true });
  assert.deepEqual(some(count(visitOf(openedFact(at(1)), late))).automaticExact, undefined, 'found after the trip started: nobody travelled on it');
});

test('an outage is an unresolved visit with its own cause; a visit still being checked is pending; a pin only a person gave is apart', () => {
  const summary = count(
    visitOf(openedFact(at(2)), looked('unavailable', { reason: 'maps-unavailable', apartM: null, attempts: [1, 2, 3].map(() => ({ geoapify: { kind: 'temporary', cause: 'rate-limited' }, ola: { kind: 'temporary', cause: 'network' } })) })),
    visitOf(openedFact(at(1))),
    visitOf(openedFact(at(1)), corrected('receipt-1', at(1), null))
  );
  assert.deepEqual([summary.visits, summary.automaticUnresolved, summary.automaticOutages, summary.pending, summary.manualOnly], [3, 1, 1, 1, 1]);
  assert.deepEqual([summary.lookups, summary.lookupAttempts], [1, 3]);
  assert.deepEqual(some(summary.mapCalls), { geoapify: { rateLimited: 3 }, ola: { failed: 3 } }, 'requests, not visits');
  assert.equal(summary.missingAutomatic, 0);
});

test('maps that disagree: over 50 m apart or too far to choose, by the decision that counts', () => {
  const summary = count(
    visitOf(looked('approximate', { reason: 'maps-apart', apartM: 180 })),
    visitOf(looked('unresolved', { reason: 'maps-conflict', apartM: null })),
    visitOf(looked('approximate', { reason: 'street-agreed', apartM: 50 })),
    visitOf(looked('approximate', { reason: 'maps-apart', apartM: 90, when: at(3) }), looked('exact', { run: 'run-2' }))
  );
  assert.equal(summary.mapsDisagreed, 2);
});

test('a look-up a person cut short has calls but no result, and does not borrow the last one\'s', () => {
  const [fact] = pinFacts({ ...record('unavailable'), run: { id: 'run-2', status: 'settled', settledAt: at(1), attempts: [{ geoapify: { kind: 'reserved' }, ola: { kind: 'ok' } }] } });
  assert.deepEqual([fact.id, fact.outcome, fact.isApart, fact.calls], ['run-2', null, false, { geoapify: { lost: 1 }, ola: { answered: 1 } }]);
  assert.deepEqual(some(count(visitOf(looked('unavailable', { when: at(2) }), fact)).mapCalls), { geoapify: { answered: 1, lost: 1 }, ola: { answered: 2 } });
});

test('every kind of call has its place', () => {
  const kinds = [['ok'], ['empty'], ['temporary', 'timeout'], ['temporary', 'rate-limited'], ['temporary', 'http'], ['temporary', 'network'], ['invalid'], ['configuration'], ['temporary', 'lost'], ['reserved']];
  const [fact] = pinFacts(record('unresolved', { attempts: kinds.map(([kind, cause]) => ({ geoapify: { kind, cause } })) }));
  assert.deepEqual(fact.calls, { geoapify: { answered: 1, empty: 1, timeout: 1, rateLimited: 1, failed: 3, notConfigured: 1, lost: 2 } });
});

// ── Missing evidence ──────────────────────────────────────────────────────

test('an attempt without an id is evidence, and is never taken for the first or for another one', () => {
  const idless = tap(180, { op: null, when: at(1, 1) });
  const alone = count(visitOf(looked('exact'), idless));
  assert.deepEqual([alone.firstEndChecks, alone.firstDistanceRefusals, alone.missingFirstEnd, alone.endsWithoutId, alone.refusedTaps], [0, 0, 1, 1, 0]);
  assert.equal(alone.refusedVisitsAutomatic, 1, 'that somebody was refused is a fact all the same');

  const before = count(visitOf(looked('exact'), idless, tap(20, { when: at(1, 2) })));
  assert.deepEqual([before.firstEndChecks, before.missingFirstEnd], [0, 1], 'which was first is not known');
  const after = count(visitOf(looked('exact'), tap(180, { when: at(1, 1) }), tap(20, { op: null, when: at(1, 2) })));
  assert.deepEqual([after.firstDistanceRefusals, after.missingFirstEnd, after.endsWithoutId], [1, 0, 1]);
  const two = count(visitOf(looked('exact'), idless, tap(180, { op: null, when: at(1, 2) })));
  assert.equal(two.endsWithoutId, 2, 'nobody can say whether they are the same');
});

test('a first attempt that was never stored makes the first unknown, not the second one first', () => {
  const summary = count(visitOf(looked('exact'), tap(20, { op: 'end-operation-2', earlier: 1 }), arrived(20)));
  assert.deepEqual([summary.firstEndChecks, summary.firstDistanceRefusals, summary.missingFirstEnd], [0, 0, 1]);
  assert.equal(count(visitOf(looked('exact'), arrived(20))).missingFirstEnd, 1, 'an arrival at an exact pin without its attempt');
  assert.equal(count(visitOf(looked('approximate'), arrived(20, { pin: APPROX }))).missingFirstEnd, 0);
});

test('a visit whose automatic decision was lost is said to miss it, not to have none', () => {
  assert.deepEqual([count(visitOf(openedFact(at(2)), tap(20), arrived(20))).missingAutomatic, count(visitOf(openedFact(at(2)), tap(20))).pending], [1, 0]);
  const overruled = count(visitOf(openedFact(at(2)), corrected()));
  assert.deepEqual([overruled.missingAutomatic, overruled.manualOnly], [1, 0], 'the record had one when the person corrected it');
  assert.equal(count(visitOf(tap(180))).visits, 1, 'without the fact of its first look-up it still is a visit');
});

test('a visit that reached the limit says so', () => {
  const taps = Array.from({ length: MAX_FACTS_PER_VISIT }, (_, i) => tap(180, { op: `end-operation-${i}`, when: at(1) + i, earlier: i }));
  assert.equal(count(visitOf(...taps)).truncatedVisits, 1);
  assert.equal(count(visitOf(...taps.slice(1))).truncatedVisits, 0);
});

test('facts add up to the same visit in any order and however often each comes', () => {
  const facts = [openedFact(at(3)), looked('unavailable', { when: at(3) }), looked('exact', { run: 'run-2' }), corrected(), tap(180), tap(20, { op: 'end-operation-2', when: at(1, 2), earlier: 1 }), arrived(20)];
  const expected = count(visitOf(...facts));
  for (let i = 0; i < facts.length; i++) {
    const turned = [...facts.slice(i), ...facts.slice(0, i)];
    assert.deepEqual(count(visitOf(...turned, ...turned.toReversed())), expected);
  }
  assert.equal(new Set(facts.map(factId)).size, facts.length);
});

// ── The window ────────────────────────────────────────────────────────────

test('thirty days, each measure on its own day, and nothing from outside or after the cutoff', () => {
  const visits = [
    visitOf(looked('exact', { when: at(40) }), tap(180, { when: at(3) })),
    visitOf(looked('exact', { when: at(29) })), visitOf(looked('exact', { when: at(31) })), visitOf(looked('exact', { when: NOW + 1 }))
  ];
  const days = aggregateVisits(visits, { until: NOW });
  assert.equal(days.length, 30);
  assert.deepEqual(days.map((day) => day.daysAgo), Array.from({ length: 30 }, (_, i) => 29 - i), 'oldest first');
  assert.equal(days.find((day) => day.daysAgo === 3).firstDistanceRefusals, 1);
  assert.deepEqual([totalsOf(days).automaticExact, days[0].automaticExact], [1, 1]);
  assert.equal(JSON.stringify(days).includes('"day"'), false, 'no date in it');
});

test('no visits: every number is there and is zero', () => {
  const days = aggregateVisits([], { until: NOW });
  assert.deepEqual(some(totalsOf(days)), {});
  assert.deepEqual(Object.keys(totalsOf(days)), Object.keys(count(visitOf(tap(180)))));
});

// ── What the app keeps ────────────────────────────────────────────────────

const kinds = (w) => w.facts().map((fact) => fact.kind).sort();
const START = { operationId: 'start-1234567890' };
/** A trip under way from the phone, and how to end it. */
async function underWay(t, options) {
  const w = await trips(t, options);
  const started = await w.phone('start', { ...START, reading: w.reading(5000) });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const tripId = started.body.trip.id;
  w.finish = (metres, operationId, extra) => w.phone('end', { tripId, operationId, reading: w.reading(metres, extra) });
  return w;
}

test('a visit from booking to arrival leaves four facts, and the numbers follow', async (t) => {
  const w = await underWay(t);
  assert.deepEqual(kinds(w), ['lookup', 'opened'], 'Start trip needs none');
  assert.equal((await w.finish(20, 'end-first-123456')).status, 200);
  assert.deepEqual(kinds(w), ['arrival', 'end', 'lookup', 'opened']);
  const summary = await w.summary();
  assert.deepEqual([summary.visits, summary.automaticExact, summary.firstEndChecks, summary.firstDistanceRefusals, summary.missingFirstEnd, summary.missingAutomatic], [1, 1, 1, 0, 0, 0]);
  assert.deepEqual(some(summary.arrivalDistance), { automaticExact: { to25: 1 } });
  assert.doesNotMatch(JSON.stringify([w.facts(), summary]), /Sample|560999|12\.5|77\.5|tech-account|FV-1/);
});

test('refused at 50.4 m: the refusal says 50 m, the band says over 50', async (t) => {
  const w = await underWay(t);
  assert.equal((await w.finish(50.4, 'end-first-123456')).status, 409);
  assert.equal(w.visit.properties['fieldtrip.refusals'].entries[0].distanceFromSiteM, 50);
  const summary = await w.summary();
  assert.deepEqual(some(summary.firstEndDistance), { automaticExact: { to100: 1 } });
  assert.equal(summary.firstDistanceRefusals, 1);
});

test('a tap refused before the distance check is not an evaluated attempt, and does not use up the first', async (t) => {
  const w = await underWay(t);
  w.visit.assignee = 'other-technician-account';
  assert.equal((await w.finish(180, 'end-early-123456')).status, 403);
  w.visit.assignee = 'tech-account';
  const frozen = w.frozen();
  w.storage.data.delete('pintrip:10001');
  assert.equal((await w.finish(180, 'end-early-654321')).status, 409);
  w.storage.data.set('pintrip:10001', { value: frozen, expiresAt: Infinity });
  assert.deepEqual(kinds(w), ['lookup', 'opened']);

  assert.equal((await w.finish(180, 'end-first-123456')).status, 409);
  const [fact] = w.facts().filter((one) => one.kind === 'end');
  assert.deepEqual([fact.attempt, fact.earlier], ['end-first-123456', 0]);
  assert.equal((await w.summary()).firstDistanceRefusals, 1);
});

test('a space that refuses weak GPS at End trip: that tap was refused for the GPS, not the distance', async (t) => {
  const strict = structuredClone(SPACES);
  for (const space of Object.values(strict)) if (space.visit) delete space.visit.auditFlagOptions;
  const w = await underWay(t, { spaces: strict });
  assert.equal((await w.finish(180, 'end-early-123456', { accuracy: 400 })).status, 409);
  assert.equal(kinds(w).includes('end'), false);
});

test('an approximate pin: no evaluated attempt, and the real band of the arrival', async (t) => {
  const w = await underWay(t, { maps: APPROXIMATE });
  assert.equal((await w.finish(180, 'end-first-123456')).status, 200);
  const summary = await w.summary();
  assert.deepEqual([summary.automaticApproximate, summary.firstEndChecks, summary.missingFirstEnd], [1, 0, 0]);
  assert.deepEqual(some(summary.arrivalDistance), { approximate: { to250: 1 } });
});

test('an answer lost on the way: the retry is the same attempt, with the first reading', async (t) => {
  const w = await underWay(t);
  await w.finish(180, 'end-first-123456');
  falls(w, { does: true });
  assert.equal((await pass(t, w.finish(40, 'end-second-12345'))).status, 503);
  recovers(w);
  assert.equal(w.visit.statusId, IN_PROGRESS);
  assert.equal(kinds(w).includes('arrival'), false, 'nobody knew yet');
  t.mock.timers.tick(5000);
  for (let i = 0; i < 2; i++) assert.equal((await w.finish(3, 'end-second-12345')).status, 200);

  const ends = w.facts().filter((fact) => fact.kind === 'end');
  assert.deepEqual(ends.map((fact) => [fact.attempt, fact.isRefused, fact.earlier]).sort(), [['end-first-123456', true, 0], ['end-second-12345', false, 1]]);
  const summary = await w.summary();
  assert.deepEqual([summary.firstDistanceRefusals, summary.firstEndChecks, summary.refusedTaps], [1, 1, 1]);
  assert.deepEqual(some(summary.arrivalDistance), { automaticExact: { to50: 1 } }, 'the 40 m of the End trip, not the 3 m of the retry');
});

test('recovery writes down what the lost call could not', async (t) => {
  const w = await underWay(t);
  falls(w, { does: true });
  w.storage.fail = (name, key) => (key.startsWith('pinfact:') ? new Error('down') : null);
  await pass(t, w.finish(40, 'end-first-123456'));
  recovers(w);
  w.storage.fail = null;
  assert.equal((await w.finish(3, 'end-first-123456')).status, 200);
  const summary = await w.summary();
  assert.deepEqual([summary.firstEndChecks, summary.firstDistanceRefusals, summary.missingFirstEnd], [1, 0, 0]);
  assert.deepEqual(some(summary.arrivalDistance), { automaticExact: { to50: 1 } });
});

test('the older route sends no id: its attempts are evidence that something is missing', async (t) => {
  const w = await trips(t);
  await w.start();
  await w.end(180);
  t.mock.timers.tick(1000);
  assert.equal((await w.end(20)).status, 200);
  const summary = await w.summary();
  assert.deepEqual([summary.endsWithoutId, summary.missingFirstEnd, summary.firstEndChecks, summary.refusedVisitsAutomatic], [2, 1, 0, 1]);
});

test('corrections and retries on the panel: each once, and the maps\' failure stays the automatic result', async (t) => {
  const down = temporary({ cause: 'network' });
  const w = await trips(t, { maps: { geoapify: [down], ola: [down] } });
  const { revision } = w.record();
  assert.deepEqual([(await w.summary()).automaticOutages, (await w.summary()).lookupAttempts], [1, 3]);
  await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision, coordinates: '12.500000, 77.500000' });
  await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision, coordinates: '12.510000, 77.500000' });
  for (let i = 0; i < 3; i++) await w.ensure();
  const summary = await w.summary();
  assert.deepEqual([summary.automaticOutages, summary.automaticUnresolved, summary.automaticExact, summary.corrections, summary.correctedVisits], [1, 1, 0, 2, 1]);

  const retried = await trips(t, { maps: { geoapify: [down], ola: [down] } });
  retried.maps = AGREE;
  await retried.pins.retryPinLookup({ actor: DISPATCHER.accountId, issueId: '10001', revision: retried.record().revision, failedRunId: retried.record().run.id });
  assert.equal((await retried.summary()).automaticOutages, 1, 'while the new one runs, the last settled answer counts');
  await retried.drain();
  const after = await retried.summary();
  assert.deepEqual([after.automaticExact, after.automaticOutages, after.lookups, after.lookupAttempts], [1, 0, 2, 4]);
  assert.deepEqual(some(after.mapCalls), { geoapify: { answered: 1, failed: 3 }, ola: { answered: 1, failed: 3 } });
});

test('an address edited while it is looked up: one visit, and the calls already made still count', async (t) => {
  const w = await trips(t, { isReady: false, maps: { geoapify: [temporary()], ola: [empty()] }, visit: { address: THREE_SEARCHES } });
  await w.ensure();
  await w.deliver(w.events.shift());
  assert.equal(w.record().run.attempts.length, 1, 'waiting out the failed call');
  w.visit.edit(ONE_SEARCH);
  await w.ensure();
  const summary = await w.summary();
  assert.deepEqual([summary.visits, summary.pending, summary.lookups, summary.lookupAttempts], [1, 1, 1, 1]);
  assert.deepEqual(some(summary.mapCalls), { geoapify: { timeout: 1 }, ola: { empty: 1 } });
});

// ── It never costs a technician anything ──────────────────────────────────

test('older visits and a deployment with the rollout off keep no fact and pay nothing for it', async (t) => {
  for (const options of [{ visit: { created: CREATED_BEFORE, coordinates: '12.500000, 77.500000' } }, { visit: { coordinates: '12.500000, 77.500000' }, rollout: {} }]) {
    const w = await trips(t, options);
    await w.start();
    await w.end(180);
    assert.equal((await w.end(20)).status, 200);
    assert.equal(w.storage.ops.some((op) => /pinfact|pindays/.test(op)), false);
    if (!options.rollout) continue;
    await w.metrics.noteFacts('10001', () => [openedFact(NOW)]);
    assert.equal(await w.metrics.rebuildDailyCounts(), null);
    assert.equal(w.storage.ops.some((op) => /pinfact|pindays/.test(op)), false);
  }
});

test('storage that refuses every metric changes no pin, no refusal and no trip; the log has a code and nothing else', async (t) => {
  const refuseFacts = (name, key) => (key.startsWith('pinfact:') ? Object.assign(new Error(`cannot store ${ONE_SEARCH} 12.500000`), { code: 'SOMETHING' }) : null);
  const w = await trips(t, { isReady: false });
  w.storage.fail = refuseFacts;
  await w.ensure();
  await w.drain();
  assert.equal(w.record().published, true);
  assert.equal((await w.start()).status, 200);
  assert.deepEqual((await w.end(180)).body.checks, ['too-far']);
  assert.equal((await w.end(20)).status, 200);
  assert.deepEqual(w.facts(), []);
  const lines = w.logs.filter((line) => /metric/i.test(line));
  assert.ok(lines.length >= 4);
  assert.match(lines[0], /SOMETHING/);
  assert.doesNotMatch(w.logs.join('\n'), /Sample|12\.5|560999/);
});

test('a failed write of the first refusal: the later arrival is not made the first', async (t) => {
  const w = await underWay(t);
  w.storage.fail = (name, key) => (key.startsWith('pinfact:') ? new Error('down') : null);
  await w.finish(180, 'end-first-123456');
  w.storage.fail = null;
  assert.equal((await w.finish(20, 'end-second-12345')).status, 200);
  const summary = await w.summary();
  assert.deepEqual([summary.firstEndChecks, summary.firstDistanceRefusals, summary.missingFirstEnd], [0, 0, 1]);

  // The same when the arrival is only known from its recovery.
  const lost = await underWay(t);
  const refuseFacts = (name, key) => (key.startsWith('pinfact:') ? new Error('down') : null);
  lost.storage.fail = refuseFacts;
  await lost.finish(180, 'end-first-123456');
  falls(lost, { does: true });
  await pass(t, lost.finish(20, 'end-second-12345'));
  recovers(lost);
  lost.storage.fail = null;
  assert.equal((await lost.finish(20, 'end-second-12345')).status, 200);
  const after = await lost.summary();
  assert.deepEqual([after.firstEndChecks, after.missingFirstEnd], [0, 1]);
});

test('storage that hangs on a metric holds nobody up for more than a second, and no lock at all', async (t) => {
  const w = await underWay(t);
  w.storage.slow = (op, key) => (key.startsWith('pinfact:') ? new Promise(() => {}) : undefined);
  const { kvs } = w.storage;
  const { query } = kvs;
  kvs.query = () => { const real = query(); return { ...real, where: (...args) => { real.where(...args); return { limit: () => ({ getMany: () => new Promise(() => {}) }) }; } }; };
  for (const [metres, status] of [[180, 409], [20, 200]]) {
    let answer;
    const from = Date.now();
    w.finish(metres, `end-operation-${metres}`).then((given) => { answer = given; });
    await settle();
    assert.equal(answer, undefined, 'it is waiting for the metric only');
    assert.equal(w.storage.data.has('visit:lock:FV-1'), false, 'the visit is free meanwhile');
    t.mock.timers.tick(999);
    await settle();
    assert.equal(answer, undefined);
    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual([answer?.status, Date.now() - from], [status, 1000]);
  }
  kvs.query = query;
});

test('the phone\'s own trip and the manager\'s panel show nothing of it', async (t) => {
  const w = await underWay(t);
  await w.finish(180, 'end-first-123456');
  const mine = await w.phone('get');
  assert.equal(w.storage.data.get('mobiletrip:tech-account').value.distanceChecks, 1);
  assert.doesNotMatch(JSON.stringify([mine.body, await w.panel()]), /distanceChecks/);
});

test('a refusal, a correction and a decision written at the same moment are all there', async (t) => {
  const w = await trips(t);
  const facts = [tap(180), corrected(), looked('exact', { run: 'run-9' }), tap(120, { op: 'end-operation-2' }), tap(180)];
  await Promise.all(facts.map((fact) => w.metrics.noteFacts('10001', () => [fact])));
  assert.deepEqual(kinds(w), ['end', 'end', 'lookup', 'lookup', 'manual', 'opened']);
  const before = w.facts();
  await w.metrics.noteFacts('10001', () => [{ ...tap(180), at: NOW + 5, distance: 'over1000' }]);
  assert.deepEqual(w.facts(), before, 'what is stored once is never written over');

  // Neither saw the other's when it looked.
  const twice = ['to250', 'over1000'].map((distance) => ({ ...tap(180, { op: 'end-operation-3' }), distance }));
  await Promise.all(twice.map((fact) => w.metrics.noteFacts('10001', () => [fact])));
  assert.equal(w.facts().find((fact) => fact.attempt === 'end-operation-3').distance, 'to250');
});

test('facts per visit are bounded and expire; a fact already there costs one read', async (t) => {
  const w = await trips(t);
  w.reset();
  for (let i = 0; i < MAX_FACTS_PER_VISIT + 15; i++) await w.metrics.noteFacts('10001', () => [tap(180, { op: `end-operation-${i}`, when: NOW + i, earlier: i })]);
  assert.equal(w.facts().length, MAX_FACTS_PER_VISIT);
  assert.equal((await w.summary()).truncatedVisits, 1);
  const lives = [...w.storage.data].filter(([key]) => key.startsWith('pinfact:')).map(([, { expiresAt }]) => expiresAt - Date.now());
  assert.ok(Math.min(...lives) > 60 * DAY && Math.max(...lives) <= 90 * DAY);

  w.storage.data.clear();
  w.reset();
  await w.metrics.noteFacts('10001', () => [tap(20), arrived(20)]);
  assert.deepEqual(w.costs().storage, { 'query pinfact': 1, 'set pinfact': 2 });
  await w.metrics.noteFacts('10001', () => [tap(20), arrived(20)]);
  assert.deepEqual(w.costs().storage, { 'query pinfact': 1 });
  await w.metrics.noteFacts('10001', () => []);
  assert.deepEqual(w.costs().storage, {});
  await w.metrics.noteFacts('10001', () => { throw new TypeError(`nothing at ${ONE_SEARCH}`); });
  assert.match(w.logs.at(-1), /TypeError/);
  assert.doesNotMatch(w.logs.at(-1), /Sample/, 'a mistake in making a fact stops there too');
});

test('the daily counts are made anew from the facts each time, for more visits than one page holds', async (t) => {
  const w = await trips(t);
  w.storage.data.clear();
  for (let i = 0; i < 130; i++) await w.metrics.noteFacts(`2${i}`, () => [openedFact(at(2)), looked('exact', { when: at(2) })]);
  w.reset();
  const once = await w.metrics.rebuildDailyCounts({ now: NOW });
  assert.deepEqual(w.costs().storage, { 'query pinfact': 3, 'set pindays': 1 });
  assert.deepEqual(await w.metrics.rebuildDailyCounts({ now: NOW }), once, 'again: the same, not twice as much');
  assert.equal(totalsOf(once).automaticExact, 130);
  assert.deepEqual(w.storage.data.get('pindays').value, { schema: 1, builtAt: NOW, days: once });

  await w.metrics.noteFacts('20', () => [corrected('receipt-1', at(0))]);
  const later = totalsOf(await w.metrics.rebuildDailyCounts({ now: NOW }));
  assert.deepEqual([later.automaticExact, later.corrections], [130, 1]);
  await w.metrics.noteFacts('20', () => [looked('approximate', { run: 'run-2', when: at(0) })]);
  const asOf = async (now) => { const n = totalsOf(await w.metrics.rebuildDailyCounts({ now })); return [n.automaticExact, n.automaticApproximate, n.corrections]; };
  assert.deepEqual([await asOf(NOW), await asOf(at(1))], [[129, 1, 1], [130, 0, 0]], 'at an earlier cutoff, what was known then');
});

test('daily counts that cannot be read or written leave the last ones, and log a code', async (t) => {
  const w = await trips(t);
  await w.metrics.rebuildDailyCounts();
  const last = structuredClone(w.storage.data.get('pindays').value);
  w.storage.fail = (name, key) => (name === 'query' ? new Error(`no ${key} 12.5`) : null);
  w.reset();
  assert.equal(await w.metrics.rebuildDailyCounts(), null);
  assert.deepEqual(w.storage.data.get('pindays').value, last);
  assert.doesNotMatch(w.logs.join('\n'), /12\.5|pinfact/);
  assert.equal(w.logs.length, 1);
});

test('nothing gives the numbers out: no resolver, page, trigger or action knows of them', () => {
  const root = new URL('../', import.meta.url);
  const read = (path) => readFileSync(new URL(path, root), 'utf8');
  const uses = readdirSync(new URL('src/', root)).filter((file) => file.endsWith('.js') && /pin-metrics\.js'/.test(read(`src/${file}`)));
  assert.deepEqual(uses.sort(), ['pin-metrics.js', 'visit-destination.js', 'visit-jira.js']);
  for (const file of ['visit-destination.js', 'visit-jira.js']) assert.doesNotMatch(read(`src/${file}`), /rebuildDailyCounts|renderReport/);
  assert.doesNotMatch(read('manifest.yml'), /metric|scheduledTrigger/i);
});
