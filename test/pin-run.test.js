// The rules of one lookup run (lib/pin-run.js): what to ask next, what counts
// as spent, when it ends. Every place, PIN and coordinate here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimable, decideOverseas, isStale, LIMITS, newRun, nextStep, PIN_RUN_REASONS, recordAnswers, requeued, reserve, settledRun, spendLost
} from '../src/lib/pin-run.js';
import { PIN_REASONS, queriesForIndia } from '../src/lib/india-geocoding.js';
import {
  ABROAD, abroadAnswer, answered, empty, indianMatch, ONE_SEARCH, overseasMatch, refused, temporary, THREE_SEARCHES, UNCLEAR_COUNTRY
} from './pin-fixture.js';

const NOW = Date.parse('2026-12-29T09:00:00.000Z');
const LEASE = { token: 'worker-1', until: NOW + LIMITS.leaseMs };
const run = (address, spaceCountry = 'in') => newRun({ id: 'run-1', address, spaceCountry, now: NOW });

/**
 * Drives a run the way the worker does. `answers` gives each map's answers in
 * order; the last one repeats. Returns the calls made and the decision.
 */
function drive(address, answers, { spaceCountry = 'in', now = NOW } = {}) {
  const visit = { address, spaceCountry };
  const calls = [];
  const waits = [];
  let state = run(address, spaceCountry);
  for (let turn = 0; turn < 20; turn++) {
    const step = nextStep({ ...visit, run: state });
    if (step.kind === 'settle') return { calls, waits, decision: step.decision, run: state };
    state = reserve(state, step, LEASE);
    const outcomes = Object.fromEntries(step.maps.map((map) => {
      calls.push(`${map}#${step.attempt}:${step.query}`);
      const list = answers[map] ?? [];
      const nth = calls.filter((call) => call.startsWith(map)).length - 1;
      return [map, list[Math.min(nth, list.length - 1)]];
    }));
    state = recordAnswers(state, step, outcomes, { ...visit, now });
    waits.push(state.dueAt - now);
  }
  throw new Error('The run never ended.');
}

// ── Which searches, and when to stop ──────────────────────────────────────

test('the first exact pair ends the run after two calls', () => {
  const { calls, decision } = drive(THREE_SEARCHES, { geoapify: [answered(indianMatch({ confidence: 1 }))], ola: [answered(indianMatch())] });
  assert.equal(calls.length, 2);
  assert.deepEqual([decision.state, decision.reason, decision.source], ['exact', 'maps-agree', 'geoapify']);
});

test('without agreement the run asks three different searches, six calls, and no more', () => {
  assert.equal(queriesForIndia(THREE_SEARCHES).length, 3, 'the fixture has three searches');
  const { calls, decision } = drive(THREE_SEARCHES, { geoapify: [empty()], ola: [empty()] });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls, ['geoapify#0:0', 'ola#0:0', 'geoapify#1:1', 'ola#1:1', 'geoapify#2:2', 'ola#2:2']);
  assert.deepEqual([decision.state, decision.reason, decision.point], ['unresolved', 'no-match', null]);
});

test('the third pair can still be exact', () => {
  const { calls, decision } = drive(THREE_SEARCHES, {
    geoapify: [empty(), temporary(), answered(indianMatch({ confidence: 1 }))],
    ola: [empty(), empty(), answered(indianMatch())]
  });
  assert.equal(calls.length, 6);
  assert.equal(decision.state, 'exact');
});

test('a search that was answered is not repeated', () => {
  assert.equal(queriesForIndia(ONE_SEARCH).length, 1, 'the fixture has one search');
  const { calls, decision } = drive(ONE_SEARCH, { geoapify: [empty()], ola: [answered(indianMatch())] });
  assert.equal(calls.length, 2);
  assert.deepEqual([decision.state, decision.reason], ['approximate', 'one-map']);
});

test('a search a map could not answer is repeated as a pair, still at most six calls', () => {
  const recovers = drive(ONE_SEARCH, { geoapify: [temporary(), answered(indianMatch({ confidence: 1 }))], ola: [answered(indianMatch())] });
  assert.deepEqual([recovers.calls.length, recovers.decision.state], [4, 'exact']);

  const never = drive(ONE_SEARCH, { geoapify: [temporary()], ola: [temporary()] });
  assert.deepEqual([never.calls.length, never.decision.state, never.decision.reason], [6, 'unavailable', 'maps-unavailable']);

  const one = drive(ONE_SEARCH, { geoapify: [temporary()], ola: [answered(indianMatch())] });
  assert.deepEqual([one.calls.length, one.decision.state, one.decision.reason], [6, 'approximate', 'one-map'], 'one map down does not lose the other');
});

test('a map without a working key is asked once, and the other goes on alone', () => {
  const { calls, decision } = drive(THREE_SEARCHES, { geoapify: [refused()], ola: [answered(indianMatch())] });
  assert.deepEqual(calls, ['geoapify#0:0', 'ola#0:0', 'ola#1:1', 'ola#2:2']);
  assert.equal(decision.state, 'approximate');

  const both = drive(THREE_SEARCHES, { geoapify: [refused()], ola: [refused()] });
  assert.deepEqual([both.calls.length, both.decision.state, both.decision.reason], [2, 'unavailable', 'maps-not-configured']);
});

test('an address that can never qualify costs no call', () => {
  const settled = (address) => drive(address, {});
  for (const [address, reason] of [
    [ONE_SEARCH.replace(' 560999', ''), 'pin-missing'],
    [`${ONE_SEARCH} or 560998`, 'pin-conflict'],
    [`${ONE_SEARCH}, ${'note '.repeat(250)}`, 'address-too-long'],
    ['', 'address-missing'],
    ['   ', 'address-missing']
  ]) {
    const { calls, decision } = settled(address);
    assert.deepEqual([calls.length, decision.state, decision.reason, decision.point], [0, 'unresolved', reason, null], reason);
  }
});

// ── Rate limits and pauses ────────────────────────────────────────────────

test('the next pair waits out a short Retry-After, and never less', () => {
  const limited = (retryAfterMs) => temporary({ cause: 'rate-limited', retryAfterMs });
  const { calls, waits } = drive(THREE_SEARCHES, { geoapify: [limited(LIMITS.maxWaitMs), empty()], ola: [empty()] });
  assert.equal(waits[0], LIMITS.maxWaitMs);
  assert.equal(calls.length, 6);
});

test('a map that asks for longer than allowed is left alone for the rest of the run', () => {
  const limited = temporary({ cause: 'rate-limited', retryAfterMs: LIMITS.maxWaitMs + 1 });
  const { calls, waits, decision } = drive(THREE_SEARCHES, { geoapify: [empty()], ola: [limited] });
  assert.deepEqual(calls, ['geoapify#0:0', 'ola#0:0', 'geoapify#1:1', 'geoapify#2:2']);
  assert.deepEqual(waits, [0, 0, 0], 'no wait for a map that is not asked again');
  assert.deepEqual([decision.state, decision.reason], ['unavailable', 'maps-unavailable']);

  const both = drive(THREE_SEARCHES, { geoapify: [limited], ola: [limited] });
  assert.deepEqual([both.calls.length, both.decision.state], [2, 'unavailable']);
});

test('after a failure there is a pause, after an answer there is none', () => {
  assert.equal(drive(THREE_SEARCHES, { geoapify: [temporary()], ola: [empty()] }).waits[0], LIMITS.pauseMs);
  assert.equal(drive(THREE_SEARCHES, { geoapify: [empty()], ola: [empty()] }).waits[0], 0);
});

// ── Country not clear, and places abroad ──────────────────────────────────

test('an unclear country asks Geoapify first and reuses that answer in the first pair', () => {
  const first = nextStep({ address: UNCLEAR_COUNTRY, spaceCountry: 'in', run: run(UNCLEAR_COUNTRY) });
  assert.deepEqual([first.maps, first.country], [['geoapify'], 'in']);

  const { calls, decision, run: after } = drive(UNCLEAR_COUNTRY, { geoapify: [answered(indianMatch({ confidence: 1 }))], ola: [answered(indianMatch())] });
  assert.deepEqual(calls, ['geoapify#0:0', 'ola#0:0'], 'the same attempt, not a new one');
  assert.equal(after.country, 'in');
  assert.equal(decision.state, 'exact');
});

test('an unclear country never leads to a seventh call', () => {
  const { calls } = drive(UNCLEAR_COUNTRY, { geoapify: [temporary()], ola: [temporary()] });
  assert.equal(calls.length, 6, 'an Indian space and a PIN are enough to ask Ola');

  const late = drive(UNCLEAR_COUNTRY, { geoapify: [temporary(), answered(indianMatch({ postcode: '560998' }))], ola: [temporary()] }, { spaceCountry: 'us' });
  assert.ok(late.calls.length <= 6);
});

test('Ola is never asked about a place abroad, and the older overseas rules decide', () => {
  for (const [match, state, reason] of [
    [overseasMatch(), 'exact', 'overseas-building'],
    [overseasMatch({ confidence: 0.5 }), 'approximate', 'overseas-place'],
    [overseasMatch({ precision: 'street', kind: 'street' }), 'approximate', 'overseas-place'],
    [overseasMatch({ precision: 'area', kind: 'area' }), 'approximate', 'overseas-place'],
    [overseasMatch({ postcode: '99999' }), 'unresolved', 'pin-mismatch'],
    [overseasMatch({ postcode: null }), 'unresolved', 'postcode-unconfirmed'],
    [null, 'unresolved', 'no-match']
  ]) {
    const { calls, decision } = drive(ABROAD, { geoapify: [match ? abroadAnswer(match) : empty()], ola: [answered(indianMatch())] });
    assert.deepEqual(calls, ['geoapify#0:0'], reason);
    assert.deepEqual([decision.state, decision.reason], [state, reason]);
    assert.equal(Boolean(decision.point), state !== 'unresolved');
    assert.equal(decision.source, state === 'unresolved' ? null : 'geoapify');
  }
  assert.equal(decideOverseas(ABROAD.replace(' 90999', ''), answered(overseasMatch())).reason, 'postcode-missing');
});

test('a place abroad is asked again only when the map could not answer, three calls at most', () => {
  const { calls, decision } = drive(ABROAD, { geoapify: [temporary()] });
  assert.deepEqual([calls, decision.state, decision.reason], [['geoapify#0:0', 'geoapify#1:0', 'geoapify#2:0'], 'unavailable', 'maps-unavailable']);
  assert.equal(drive(ABROAD, { geoapify: [temporary(), abroadAnswer(overseasMatch())] }).decision.state, 'exact');
  assert.equal(drive(ABROAD, { geoapify: [refused()] }).decision.reason, 'maps-not-configured');
  assert.equal(drive(ABROAD, { geoapify: [{ kind: 'invalid', matches: [] }] }).decision.reason, 'maps-unavailable', 'junk says nothing about the address');
});

test('a country that stays unclear asks for a clearer address, unless the map never answered', () => {
  const unclear = '12 Example Street, Exampleton 90999';
  const { calls, decision } = drive(unclear, { geoapify: [empty()] });
  assert.deepEqual([calls.length, decision.state, decision.reason], [1, 'unresolved', 'country-unclear']);
  assert.equal(drive(unclear, { geoapify: [temporary()] }).decision.state, 'unavailable');
});

// ── Lost work, leases and storage ─────────────────────────────────────────

test('a reserved slot with no answer is spent, and the run carries on without it', () => {
  const visit = { address: THREE_SEARCHES, spaceCountry: 'in' };
  let state = run(THREE_SEARCHES);
  let calls = 0;
  for (let crash = 0; crash < 3; crash++) {
    const step = nextStep({ ...visit, run: spendLost(state) });
    assert.equal(step.kind, 'ask');
    state = reserve(spendLost(state), step, LEASE);
    calls += step.maps.length;
  }
  const end = nextStep({ ...visit, run: spendLost(state) });
  assert.equal(calls, 6);
  assert.deepEqual([end.kind, end.decision.state, end.decision.reason], ['settle', 'unavailable', 'maps-unavailable']);
});

test('a crash between the first map and Ola keeps the first answer', () => {
  const visit = { address: UNCLEAR_COUNTRY, spaceCountry: 'in' };
  const first = nextStep({ ...visit, run: run(UNCLEAR_COUNTRY) });
  let state = recordAnswers(reserve(run(UNCLEAR_COUNTRY), first, LEASE), first, { geoapify: answered(indianMatch({ confidence: 1 })) }, { ...visit, now: NOW });
  const second = nextStep({ ...visit, run: spendLost(state) });
  assert.deepEqual([second.attempt, second.maps], [0, ['ola']]);
  state = reserve(state, second, LEASE);
  const next = nextStep({ ...visit, run: spendLost(state) });
  assert.deepEqual([next.attempt, next.maps], [1, ['geoapify', 'ola']], 'the lost Ola call is not made again for the same pair');
});

test('who may work on a run: not before it is due, not while leased, never once settled', () => {
  const queued = run(THREE_SEARCHES);
  assert.equal(claimable(queued, NOW), 'yes');
  assert.equal(claimable({ ...queued, dueAt: NOW + 60_000 }, NOW), 'early');
  const step = nextStep({ address: THREE_SEARCHES, spaceCountry: 'in', run: queued });
  const running = reserve(queued, step, LEASE);
  assert.equal(claimable(running, LEASE.until - 1), 'leased');
  assert.equal(claimable(running, LEASE.until), 'yes');
  assert.equal(claimable(settledRun(running, NOW), NOW), 'settled');
});

test('a run is stale once its event or its worker is overdue, and requeueing keeps what was spent', () => {
  const queued = { ...run(THREE_SEARCHES), dueAt: NOW + 30_000 };
  assert.equal(isStale(queued, NOW + 30_000 + LIMITS.graceMs), false);
  assert.equal(isStale(queued, NOW + 30_001 + LIMITS.graceMs), true);
  const running = reserve(run(THREE_SEARCHES), nextStep({ address: THREE_SEARCHES, spaceCountry: 'in', run: run(THREE_SEARCHES) }), LEASE);
  assert.equal(isStale(running, LEASE.until - 1), false);
  assert.equal(isStale(running, LEASE.until + 1), true);
  assert.equal(isStale(settledRun(running, NOW), NOW + 1e9), false);
  assert.equal(isStale(null, NOW), false);

  const again = requeued(running, NOW + 1e6);
  assert.deepEqual([again.status, again.lease, again.dueAt, again.id], ['queued', null, NOW + 1e6, 'run-1']);
  assert.deepEqual(again.attempts, running.attempts);
});

test('a checkpoint stays small whatever a map sends, and settling drops the places', () => {
  const long = 'x'.repeat(100_000);
  const noisy = indianMatch({ name: long, formattedAddress: long, localities: Array.from({ length: 500 }, () => long) });
  const visit = { address: THREE_SEARCHES, spaceCountry: 'in', now: NOW };
  let state = run(THREE_SEARCHES);
  for (let i = 0; i < 3; i++) {
    const step = nextStep({ ...visit, run: state });
    const five = answered(noisy, noisy, noisy, noisy, noisy, noisy, noisy);
    state = recordAnswers(reserve(state, step, LEASE), step, { geoapify: five, ola: five }, visit);
  }
  assert.ok(JSON.stringify(state).length < 100_000, `${JSON.stringify(state).length} characters`);

  const settled = settledRun(state, NOW + 5000);
  assert.deepEqual(settled, {
    id: 'run-1', number: 1, status: 'settled', country: 'in', openedAt: NOW, settledAt: NOW + 5000,
    attempts: Array.from({ length: 3 }, () => ({ geoapify: { kind: 'ok' }, ola: { kind: 'ok' } }))
  });
});

test('every reason a run can end with is listed', () => {
  for (const reason of PIN_REASONS) assert.ok(PIN_RUN_REASONS.includes(reason));
  for (const reason of ['address-missing', 'overseas-building', 'overseas-place', 'postcode-missing', 'postcode-unconfirmed', 'not-published']) assert.ok(PIN_RUN_REASONS.includes(reason), reason);
});
