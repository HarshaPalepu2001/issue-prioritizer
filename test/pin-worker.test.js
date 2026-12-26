// The visit's pin record, its lock and its background lookup, run through the
// real src/visit-destination.js, src/pin-worker.js and src/jira.js with fake
// storage, queue, Jira and maps (test/pin-fixture.js). No real place or key.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABROAD, abroadAnswer, ACTIVATED, AGREE, answered, CREATED, CREATED_BEFORE, empty, fakeStorage, fakeVisit, FV, indianMatch, NOW, ONE_SEARCH, overseasMatch,
  pinsOff, pinWorld, SITE_SPACES, temporary, THREE_SEARCHES, UNCLEAR_COUNTRY
} from './pin-fixture.js';
import { LIMITS } from '../src/lib/pin-run.js';
import { requestWithDeadline } from '../src/lib/request.js';
import { visitPoint } from '../src/lib/dispatch-grid.js';
import { navigationTarget } from '../src/lib/visit-destination.js';
import { withSpace } from '../src/lib/settings-check.js';

const OTHER_ADDRESS = 'Demo Heights, 9 Trial Road, Mock Layout, Testpur, Karnataka 560999';
const LOCK_MS = 60_000;

/** A world on a stopped clock that starts at NOW. */
function world(t, options = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  return pinWorld({ clock: t.mock.timers, ...options });
}
const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); };
/** Lets short waits (a taken lock, a repeated Jira read) pass until `work` is done. */
async function pass(t, work) {
  let isDone = false;
  const end = () => { isDone = true; };
  work.then(end, end);
  for (let i = 0; i < 100 && !isDone; i++) { await settle(); if (!isDone) t.mock.timers.tick(250); }
  return work;
}
const PRIVATE = /Sample|Example Road|Demo|Testpur|560999|12\.5|77\.5/;

// ── The main paths and what they cost ─────────────────────────────────────

test('a new visit: one Jira read, one event, two map calls, and a decision nobody can travel on until it is published', async (t) => {
  const w = world(t);
  await w.getAppAccountId(); // read once per site, then kept
  w.costs();
  const first = await w.ensure();
  assert.deepEqual([first.state, first.point, first.address], ['pending', null, THREE_SEARCHES]);
  assert.deepEqual(w.costs(), { maps: 0, jira: 1, events: 1, storage: { 'get pin': 2, 'set pinlock': 1, 'set pin': 1, 'delete pinlock': 1, 'set pinfact': 1 } });
  assert.deepEqual(w.events[0].body, { issueId: '10001', revision: first.revision, runId: w.record().run.id }, 'ids only');
  assert.doesNotMatch(JSON.stringify(w.events), PRIVATE);

  await w.drain();
  assert.equal(w.mapCalls.length, 2);
  assert.deepEqual(w.mapCalls.map(({ map, query, country }) => [map, query, country]), [['geoapify', THREE_SEARCHES, 'in'], ['ola', THREE_SEARCHES, 'in']]);
  assert.deepEqual(w.costs(), { maps: 2, jira: 3, events: 0, storage: { 'get pin': 3, 'set pinlock': 3, 'set pin': 4, 'delete pinlock': 3, 'query pinfact': 1, 'set pinfact': 1 } }, 'Jira: read, written, read again');
  assert.equal(w.published.length, 1);
  assert.equal(w.published[0].decision.state, 'exact');

  const record = w.record();
  assert.deepEqual([record.policy, record.state, record.source, record.reason, record.published, record.run.status], ['v2', 'exact', 'geoapify', 'maps-agree', true, 'settled']);
  const seen = await w.pins.readDestination('10001');
  assert.deepEqual([seen.state, seen.point, seen.source, seen.reason], ['exact', { latitude: 12.5, longitude: 77.5 }, 'geoapify', 'maps-agree']);

  const stuck = world(t);
  stuck.jiraFails = (call) => (call.startsWith('PUT') ? 500 : null);
  await stuck.ensure();
  await stuck.drain();
  const unpublished = stuck.record();
  assert.deepEqual([unpublished.state, unpublished.source, unpublished.published, unpublished.run.status], ['exact', 'geoapify', false, 'settled']);
  const blocked = await stuck.pins.readDestination('10001');
  assert.deepEqual([blocked.state, blocked.point, blocked.source, blocked.reason], ['pending', null, null, 'not-published']);
  assert.equal(navigationTarget(blocked), null);
});

test('a settled result read again and again costs one storage read, no map and no Jira call', async (t) => {
  const w = world(t);
  await w.ensure();
  await w.drain();
  w.costs();
  for (let i = 0; i < 5; i++) await w.ensure();
  await w.pins.readDestination('10001');
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get pin': 6 } });
  t.mock.timers.tick(30 * 86_400_000);
  await w.ensure();
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get pin': 1 } }, 'a settled run never goes stale');
});

test('three pairs that prove nothing are six calls in one event, then never another', async (t) => {
  const w = world(t, { maps: { geoapify: [empty()], ola: [empty()] } });
  await w.ensure();
  await w.deliver(w.events.shift());
  assert.equal(w.mapCalls.length, 6);
  assert.equal(new Set(w.mapCalls.map((call) => call.query)).size, 3);
  const { state, reason, run } = w.record();
  assert.deepEqual([state, reason, run.status], ['unresolved', 'no-match', 'settled']);
  assert.equal((await w.pins.readDestination('10001')).state, 'unresolved', 'shown at once: it lets nobody travel');
  await w.ensure();
  assert.deepEqual([w.mapCalls.length, w.events.length], [6, 0]);
});

test('an unclear country: Geoapify, then Ola in the same event, two calls', async (t) => {
  const w = world(t, { visits: [fakeVisit({ address: UNCLEAR_COUNTRY })] });
  await w.ensure();
  const order = [];
  const lookup = w.lookup;
  w.lookup = async (map, ...rest) => { order.push([map, w.record().run.attempts[0]]); return lookup(map, ...rest); };
  await w.drain();
  assert.deepEqual(order.map(([map]) => map), ['geoapify', 'ola']);
  assert.equal(order[1][1].geoapify.kind, 'ok', 'the first answer is stored before Ola is asked');
  assert.equal(order[1][1].ola.kind, 'reserved');
  assert.deepEqual([w.record().state, w.record().run.attempts.length], ['exact', 1]);
});

const usSite = withSpace(null, { ...FV, country: 'us' }, 'America/New_York');

test('a US space publishes an Australian pin using only Geoapify and keeps the original address for directions', async (t) => {
  const address = 'Example House, 12 Example Street, Sydney NSW 2000, Australia';
  const match = overseasMatch({ formattedAddress: address, countryCode: 'au', postcode: '2000', city: 'Sydney', state: 'NSW',
    latitude: -33.86, longitude: 151.21 });
  const w = world(t, { country: 'us', visits: [fakeVisit({ address })],
    maps: { geoapify: [{ ...answered(match), parsedPostcode: '2000' }] } });
  await w.ensure(w.visits[0], usSite);
  await w.drain();
  assert.deepEqual(w.mapCalls, [{ map: 'geoapify', query: address, country: 'us' }]);
  const destination = await w.pins.readDestination('10001');
  assert.equal(destination.state, 'exact');
  assert.deepEqual(destination.point, { latitude: -33.86, longitude: 151.21 });
  assert.deepEqual(navigationTarget(destination), { kind: 'address', value: address });
});

test('a US space publishes a tied Indian building pair 300 m apart as approximate after all searches', async (t) => {
  const w = world(t, { country: 'us', maps: { ...AGREE, ola: [answered(indianMatch({ latitude: 12.5027 }))] } });
  await w.ensure(w.visits[0], usSite);
  await w.drain();
  assert.equal(w.mapCalls.length, 6);
  assert.equal(w.published.length, 1);
  const pin = await w.pins.readDestination('10001');
  assert.deepEqual([pin.state, pin.reason, pin.source], ['approximate', 'maps-apart', 'geoapify']);
  assert.equal(Math.round(pin.apartM), 300);
  assert.deepEqual(navigationTarget(pin), { kind: 'address', value: THREE_SEARCHES });
});

test('a place abroad in an Indian space never reaches Ola', async (t) => {
  const w = world(t, { visits: [fakeVisit({ address: ABROAD })], maps: { geoapify: [abroadAnswer(overseasMatch())], ola: [answered(indianMatch())] } });
  await w.ensure();
  await w.drain();
  assert.deepEqual(w.mapCalls.map((call) => call.map), ['geoapify']);
  assert.deepEqual([w.record().state, w.record().reason], ['exact', 'overseas-building']);
});

test('an address without a PIN ends without a map call', async (t) => {
  const w = world(t, { visits: [fakeVisit({ address: ONE_SEARCH.replace(' 560999', '') })] });
  await w.ensure();
  await w.drain();
  assert.equal(w.mapCalls.length, 0);
  assert.equal((await w.pins.readDestination('10001')).reason, 'pin-missing');
});

// ── Reserving, crashes and repeats ────────────────────────────────────────

test('both slots are stored as spent before either call is sent, and no lock is held meanwhile', async (t) => {
  const w = world(t);
  await w.ensure();
  const seen = [];
  const lookup = w.lookup;
  w.lookup = async (map, ...rest) => {
    seen.push([w.record().run.attempts[0].geoapify.kind, w.record().run.attempts[0].ola.kind, w.storage.data.has(w.pins.pinLockKey('10001'))]);
    return lookup(map, ...rest);
  };
  await w.drain();
  assert.deepEqual(seen, [['reserved', 'reserved', false], ['reserved', 'reserved', false]]);
});

test('a worker that dies after sending is replaced, and its calls stay spent', async (t) => {
  const w = world(t);
  await w.ensure();
  const [event] = w.events;
  const answer = w.lookup;
  w.lookup = async (map, ...rest) => { await answer(map, ...rest); return new Promise(() => {}); };
  w.deliver(w.events.shift());
  await settle();
  assert.equal(w.mapCalls.length, 2);

  w.lookup = answer;
  const busy = await w.deliver(event, { retryContext: { retryCount: 1 } });
  assert.equal(w.mapCalls.length, 2, 'the first worker may still be alive');
  assert.equal(busy.retryOptions.retryAfter, LIMITS.leaseMs / 1000);

  t.mock.timers.tick(LIMITS.leaseMs);
  await w.deliver(event, { retryContext: { retryCount: 2 } });
  assert.equal(w.mapCalls.length, 4);
  assert.equal(w.record().state, 'exact');
  assert.deepEqual(w.record().run.attempts, [
    { geoapify: { kind: 'temporary', cause: 'lost' }, ola: { kind: 'temporary', cause: 'lost' } },
    { geoapify: { kind: 'ok' }, ola: { kind: 'ok' } }
  ]);
});

test('workers that die every time cannot spend more than six calls', async (t) => {
  const w = world(t);
  await w.ensure();
  const [event] = w.events;
  const answer = w.lookup;
  w.lookup = async (map, ...rest) => { await answer(map, ...rest); return new Promise(() => {}); };
  for (let i = 0; i < 8; i++) {
    w.deliver(event);
    await settle();
    t.mock.timers.tick(LIMITS.leaseMs);
  }
  assert.equal(w.mapCalls.length, 6);
  assert.deepEqual([w.record().state, w.record().reason], ['unavailable', 'maps-unavailable']);
});

test('a late answer from a replaced worker is thrown away', async (t) => {
  const w = world(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  await w.ensure();
  const [event] = w.events;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const answer = w.lookup;
  w.lookup = async () => { await held; return answered(indianMatch({ confidence: 1 })); };
  const slow = w.deliver(event);
  await settle();
  t.mock.timers.tick(LIMITS.leaseMs);
  w.maps = { geoapify: [empty()], ola: [empty()] };
  w.lookup = answer;
  await w.deliver(event);
  assert.equal(w.record().state, 'unavailable', 'a lost call is not an empty answer');
  release();
  await slow;
  assert.deepEqual([w.record().state, w.published.length], ['unavailable', 1]);
});

test('a late answer does not touch the run while its new worker is still asking', async (t) => {
  const w = world(t, { visits: [fakeVisit({ address: THREE_SEARCHES })] });
  await w.ensure();
  const [event] = w.events;
  const releases = [];
  w.lookup = (map) => new Promise((resolve) => { releases.push(() => resolve({ geoapify: answered(indianMatch({ confidence: 1 })), ola: answered(indianMatch()) }[map])); });
  const first = w.deliver(event);
  await settle();
  t.mock.timers.tick(LIMITS.leaseMs);
  const second = w.deliver(event);
  await settle();
  assert.equal(releases.length, 4);
  const during = w.record();
  assert.deepEqual([during.run.status, during.run.attempts.length], ['running', 2]);

  releases[0]();
  releases[1]();
  await first;
  assert.deepEqual(w.record(), during, 'the first pair was already counted as lost');
  assert.equal(w.published.length, 0);

  releases[2]();
  releases[3]();
  await second;
  assert.deepEqual([w.record().state, w.record().run.attempts.length, w.published.length], ['exact', 2, 1]);
});

test('the same event twice, at once and after settling, adds nothing', async (t) => {
  const w = world(t);
  await w.ensure();
  const [event] = w.events;
  const [, second] = await pass(t, Promise.all([w.deliver(event), w.deliver(event)]));
  assert.equal(w.mapCalls.length, 2);
  assert.ok(second === undefined || second.retryOptions, 'dropped or asked for later');
  w.costs();
  await w.deliver(event);
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 1, storage: { 'get pin': 1, 'set pinlock': 1, 'delete pinlock': 1 } });
  assert.equal(w.published.length, 1);
});

test('an event for another run, another revision, an unknown visit or without ids does nothing', async (t) => {
  const w = world(t);
  await w.ensure();
  const { body } = w.events[0];
  for (const wrong of [{ ...body, runId: 'other' }, { ...body, revision: 'other' }, { ...body, issueId: '99999' }, { issueId: '10001' }, {}, null]) {
    assert.equal(await w.worker.pinLookup({ body: wrong }), undefined);
  }
  assert.equal(await w.worker.pinLookup(undefined), undefined);
  assert.equal(w.mapCalls.length, 0);
});

// ── Rate limits and outages ───────────────────────────────────────────────

test('a Retry-After is waited out in full, and an event that comes early changes nothing', async (t) => {
  const w = world(t, { maps: { geoapify: [temporary({ cause: 'rate-limited', retryAfterMs: 45_000 }), answered(indianMatch({ confidence: 1 }))], ola: [answered(indianMatch())] } });
  await w.ensure();
  const [event] = w.events;
  await w.deliver(w.events.shift());
  assert.equal(w.events.length, 1);
  assert.equal(w.events[0].delayInSeconds, 45);
  await w.deliver(event);
  assert.equal(w.mapCalls.length, 2, 'a repeat of the first event does not jump the wait');
  await w.drain();
  assert.deepEqual([Date.now() - NOW, w.mapCalls.length, w.record().state], [45_000, 4, 'exact']);
});

test('the next attempt goes out at once although storing the last answers took longer than its wait', async (t) => {
  const w = world(t, { maps: { geoapify: [temporary(), answered(indianMatch({ confidence: 1 }))], ola: [empty(), answered(indianMatch())] } });
  await w.ensure();
  // Storage takes 3 s more than the pause over the answers of the first attempt.
  w.storage.fail = (op, key) => {
    if (op === 'set' && key === 'pin:10001' && w.mapCalls.length === 2) t.mock.timers.tick(LIMITS.pauseMs + 3000);
    return null;
  };
  assert.equal(await w.deliver(w.events.shift()), undefined, 'nothing to try again');
  w.storage.fail = null;
  assert.deepEqual(w.events.map((event) => event.delayInSeconds), [0]);
  await w.drain();
  assert.equal(w.record().state, 'exact');
});

test('a wait sent to the queue is one it takes: whole seconds, from none to 900', async (t) => {
  const w = world(t);
  await w.ensure();
  const { body } = w.events[0];
  await w.pins.enqueueLookup(body, 3_600_000);
  assert.equal(w.events.at(-1).delayInSeconds, 900, 'the longest wait it takes');
  for (const [wait, seconds] of [[-60_000, 0], [-1, 0], [0, 0], [1, 1], [45_000, 45]]) {
    await w.pins.enqueueLookup(body, wait);
    assert.equal(w.events.at(-1).delayInSeconds, seconds, String(wait));
  }
});

test('a Retry-After longer than allowed: that map is left alone and the other finishes', async (t) => {
  const w = world(t, { maps: { geoapify: [answered(indianMatch({ confidence: 1 }))], ola: [temporary({ cause: 'rate-limited', retryAfterMs: 3_600_000 })] } });
  await w.ensure();
  await w.drain();
  assert.deepEqual(w.mapCalls.map((call) => call.map), ['geoapify', 'ola', 'geoapify', 'geoapify']);
  assert.deepEqual([w.record().state, w.record().reason, Date.now() - NOW], ['approximate', 'one-map', 0]);
});

test('both maps down: six calls, unavailable, and no run starts by itself after that', async (t) => {
  const w = world(t, { maps: { geoapify: [temporary()], ola: [temporary()] } });
  await w.ensure();
  await w.drain();
  assert.equal(w.mapCalls.length, 6);
  const seen = await w.ensure();
  assert.deepEqual([seen.state, seen.reason, w.events.length], ['unavailable', 'maps-unavailable', 0]);
});

test('an 18 s Geoapify answer leaves the Ola call that follows it its full time', async (t) => {
  const w = world(t, { visits: [fakeVisit({ address: UNCLEAR_COUNTRY })] });
  await w.ensure();
  const lookup = w.lookup;
  w.lookup = async (map, ...rest) => {
    const takes = { geoapify: 17_900, ola: 9900 }[map];
    const limit = { geoapify: 18_000, ola: 10_000 }[map];
    await requestWithDeadline(async () => { t.mock.timers.tick(takes); return { ok: true, status: 200 }; }, 'https://maps.example', {}, { timeoutMs: limit, totalTimeoutMs: limit, retries: 0 });
    return lookup(map, ...rest);
  };
  await w.drain();
  assert.equal(w.record().state, 'exact');
});

// ── Storage and queue failures ────────────────────────────────────────────

test('storage failing before the calls sends nothing to a map, and the event comes back', async (t) => {
  for (const failing of ['set pinlock', 'get pin', 'set pin']) {
    const w = world(t);
    await w.ensure();
    w.storage.fail = (name, key) => (`${name} ${key.split(':')[0]}` === failing ? new Error(`cannot do it: ${THREE_SEARCHES}`) : null);
    const result = await w.deliver(w.events[0]);
    assert.equal(w.mapCalls.length, 0, failing);
    assert.equal(result.retryOptions.retryAfter, 30);
    assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
    w.storage.fail = null;
    await w.drain();
    assert.deepEqual([w.mapCalls.length, w.record().state], [2, 'exact'], failing);
  }
});

test('storage failing after the calls: they are spent, the next attempt goes on', async (t) => {
  const w = world(t);
  await w.ensure();
  const [event] = w.events;
  const lookup = w.lookup;
  w.lookup = async (...args) => { w.storage.fail = (name) => (name === 'set' ? new Error('down') : null); return lookup(...args); };
  const result = await w.deliver(event);
  assert.ok(result.retryOptions);
  w.storage.fail = null;
  w.lookup = lookup;
  t.mock.timers.tick(LIMITS.leaseMs);
  await w.deliver(event);
  assert.deepEqual([w.mapCalls.length, w.record().state], [4, 'exact']);
});

test('publishing that fails keeps the answers: the next event publishes without asking again', async (t) => {
  const w = world(t);
  await w.ensure();
  const [{ body }] = w.events;
  await assert.rejects(w.worker.runPinAttempt(body, { publish: async () => { throw new Error('down'); } }), /down/);
  assert.equal((await w.pins.readDestination('10001')).state, 'pending');
  await w.deliver(w.events[0]);
  assert.deepEqual([w.mapCalls.length, w.record().state, w.record().run.status], [2, 'exact', 'settled']);
});

test('Forge is asked for an event again only a few times', async (t) => {
  const w = world(t);
  await w.ensure();
  w.storage.fail = () => new Error('down');
  assert.ok((await w.deliver(w.events[0], { retryContext: { retryCount: 2 } })).retryOptions);
  assert.equal(await w.deliver(w.events[0], { retryContext: { retryCount: 3 } }), undefined);
});

test('an event that could not be queued is sent by a later read, once', async (t) => {
  const w = world(t);
  w.queueDown = true;
  assert.equal((await w.ensure()).state, 'pending');
  assert.equal(w.events.length, 0);
  w.queueDown = false;
  await w.ensure();
  assert.equal(w.events.length, 0, 'it may only be late');
  t.mock.timers.tick(LIMITS.graceMs + 1);
  w.costs();
  await Promise.all([w.ensure(), w.ensure(), w.pins.readDestination('10001')]);
  assert.equal(w.events.length, 1);
  await w.drain();
  assert.deepEqual([w.mapCalls.length, w.record().state], [2, 'exact']);
});

test('a dead worker is noticed by a later read, and the budget is not reset', async (t) => {
  const w = world(t, { maps: { geoapify: [empty()], ola: [empty()] } });
  await w.ensure();
  const lookup = w.lookup;
  w.lookup = async (map, ...rest) => { await lookup(map, ...rest); return new Promise(() => {}); };
  w.deliver(w.events.shift());
  await settle();
  w.lookup = lookup;
  const run = w.record().run.id;
  t.mock.timers.tick(LIMITS.leaseMs + 1);
  await w.pins.readDestination('10001');
  assert.equal(w.events.length, 1);
  await w.drain();
  assert.deepEqual([w.mapCalls.length, w.record().run.id, w.record().run.number], [6, run, 1]);
});

test('storage or Jira failing while a visit is first read blocks travel and starts nothing', async (t) => {
  for (const failing of ['set pinlock', 'set pin']) {
    const w = world(t);
    w.storage.fail = (name, key) => (`${name} ${key.split(':')[0]}` === failing ? new Error(`no: ${THREE_SEARCHES}`) : null);
    assert.equal((await w.ensure()).state, 'pending');
    assert.equal(w.events.length, 0, failing);
    assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
    w.storage.fail = null;
    await w.ensure();
    assert.ok(w.events.length <= 1);
  }
  const w = world(t);
  w.jiraDown = true;
  assert.equal((await pass(t, w.ensure())).state, 'pending');
  assert.deepEqual([w.events.length, w.record()], [0, undefined]);
  w.storage.fail = () => new Error(`no: ${THREE_SEARCHES}`);
  await assert.rejects(w.ensure(), (error) => error.code === 'PIN_STORAGE' && !PRIVATE.test(error.message));
});

test('a visit Jira no longer has, or sends without its history, starts nothing', async (t) => {
  const w = world(t);
  const ticket = w.visits[0].ticket({ country: 'in' });
  const [visit] = w.visits.splice(0);
  assert.equal((await w.pins.ensureLookup(ticket, { spaces: SITE_SPACES })).state, 'pending');
  w.visits.push(visit);
  visit.histories = { length: 0, slice: () => null };
  assert.equal((await w.pins.ensureLookup(ticket, { spaces: SITE_SPACES })).state, 'pending');
  assert.deepEqual([w.record(), w.events.length, w.jiraCalls.length], [undefined, 0, 2]);
});

// ── Many at once ──────────────────────────────────────────────────────────

test('duplicate events, page loads and clicks at the same moment start one run', async (t) => {
  const w = world(t);
  await Promise.all(Array.from({ length: 25 }, () => w.ensure()));
  assert.equal(w.events.length, 1);
  await w.drain();
  assert.equal(w.mapCalls.length, 2);
});

test('a reader whose Jira answer comes after another one started the run does not start a second', async (t) => {
  const w = world(t);
  let release;
  w.slowJira = () => new Promise((resolve) => { release = resolve; });
  const slow = w.ensure();
  await settle();
  w.slowJira = null;
  await w.ensure();
  const { run } = w.record();
  release();
  const seen = await slow;
  assert.equal(w.jiraCalls.length, 2);
  assert.deepEqual([w.events.length, w.record().run.id, seen.revision], [1, run.id, w.record().revision]);
});

test('a reader that saw the overdue run before another one resumed it does not resume it again', async (t) => {
  const w = world(t);
  await w.ensure();
  w.events.length = 0; // lost by the queue
  t.mock.timers.tick(LIMITS.graceMs + 1);
  let release;
  w.storage.slow = () => new Promise((resolve) => { release = resolve; });
  const slow = w.pins.readDestination('10001');
  await settle();
  w.storage.slow = null;
  await w.ensure();
  release();
  await slow;
  assert.equal(w.events.length, 1);
});

test('events that share a limit protect the maps when many visits arrive at once', async (t) => {
  const visits = Array.from({ length: 40 }, (_, i) => fakeVisit({ id: String(20_000 + i), key: `FV-${i + 10}` }));
  const w = world(t, { visits });
  const tickets = visits.map((visit) => visit.ticket({ country: 'in' }));
  const first = await w.pins.withDestinations(tickets, SITE_SPACES);
  assert.equal(w.jiraCalls.length, 20, 'one page load reads at most 20 visits from Jira');
  assert.ok(first.every((ticket) => ticket.pinPolicy === 'v2' && ticket.destination.state === 'pending'));
  await w.pins.withDestinations(tickets, SITE_SPACES);
  assert.equal(w.jiraCalls.length, 40);
  assert.equal(w.events.length, 40);
  assert.deepEqual(new Set(w.events.map((event) => JSON.stringify(event.concurrency))), new Set(['{"key":"pin-lookup","limit":5}']));
  await w.drain();
  assert.equal(w.mapCalls.length, 80);
});

// ── Edits ─────────────────────────────────────────────────────────────────

test('an edited address is a new run, and the old one can neither ask nor publish any more', async (t) => {
  const w = world(t, { maps: { geoapify: [empty()], ola: [empty()] } });
  const [visit] = w.visits;
  await w.ensure();
  const [old] = w.events.splice(0);
  t.mock.timers.tick(1000);
  visit.edit(OTHER_ADDRESS);
  const edited = await w.ensure();
  assert.deepEqual([edited.state, edited.address], ['pending', OTHER_ADDRESS]);
  await w.deliver(old);
  assert.equal(w.mapCalls.length, 0);
  assert.equal(w.events.length, 1);
});

test('A, B, A: an answer for the first A is not used for the second', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  const first = await w.ensure();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const lookup = w.lookup;
  w.lookup = async (...args) => { const answer = await lookup(...args); await held; return answer; };
  const running = w.deliver(w.events.shift());
  await settle();

  t.mock.timers.tick(1000);
  visit.edit(OTHER_ADDRESS);
  await w.ensure(visit, { verify: true });
  t.mock.timers.tick(1000);
  visit.edit(THREE_SEARCHES);
  const third = await w.ensure(visit, { verify: true });
  assert.equal(third.address, first.address);
  assert.notEqual(third.revision, first.revision);

  release();
  await running;
  assert.equal(w.published.length, 0);
  assert.equal(w.record().state, 'pending');
  await w.pins.publishDestination({ issueId: '10001', revision: first.revision, runId: 'old', decision: { state: 'exact', source: 'ola', point: { latitude: 1, longitude: 1 }, reason: 'maps-agree', apartM: 1 } });
  assert.equal(w.record().state, 'pending');
});

test('A, B, A between two reads is noticed when the event says the address was edited', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  const first = await w.ensure();
  await w.drain();
  t.mock.timers.tick(1000);
  visit.edit(OTHER_ADDRESS);
  visit.edit(THREE_SEARCHES);
  assert.equal((await w.ensure(visit)).revision, first.revision, 'the text alone cannot tell');
  const verified = await w.ensure(visit, { verify: true });
  assert.notEqual(verified.revision, first.revision);
  assert.equal(verified.state, 'pending');
});

test('events out of order, and a search that is behind, do not bring an old address back', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  const old = visit.ticket({ country: 'in' });
  await w.ensure();
  t.mock.timers.tick(1000);
  visit.edit(OTHER_ADDRESS);
  await w.ensure();
  const events = w.events.length;
  const seen = await w.pins.ensureLookup(old, { spaces: SITE_SPACES });
  assert.deepEqual([seen.address, w.events.length], [OTHER_ADDRESS, events]);
  const [row] = await w.pins.withDestinations([old], SITE_SPACES);
  assert.deepEqual([row.destination.state, row.destination.revision], ['pending', null], 'not the ticket\'s address: not its pin');
});

test('an event about another field costs a storage read, or one Jira read when it might be the address', async (t) => {
  const w = world(t);
  await w.ensure();
  await w.drain();
  const { revision } = w.record();
  w.visits[0].note();
  w.costs();
  assert.equal((await w.ensure(w.visits[0], { verify: true })).revision, revision);
  assert.deepEqual(w.costs(), { maps: 0, jira: 1, events: 0, storage: { 'get pin': 1 } });
});

test('the edit is found in a history longer than Jira sends along', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  visit.edit(OTHER_ADDRESS);
  const editId = visit.histories[0].id;
  for (let i = 0; i < 230; i++) visit.note();
  const seen = await w.ensure();
  assert.ok(seen.revision.endsWith(`-${editId}`));
  assert.equal(w.jiraCalls.length, 4, 'the visit and three pages');
});

test('an address taken away ends the old pin without a map call', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  await w.ensure();
  await w.drain();
  t.mock.timers.tick(1000);
  visit.edit('');
  w.costs();
  await w.ensure(visit, { verify: true });
  await w.drain();
  const seen = await w.pins.readDestination('10001');
  assert.deepEqual([seen.state, seen.reason, seen.address, w.mapCalls.length], ['unresolved', 'address-missing', '', 0]);
});

test('the same visit under a new key, or in a space with another address field, keeps or renews its pin rightly', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  await w.ensure();
  await w.drain();
  w.costs();
  visit.key = 'NEW-7';
  await w.ensure();
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get pin': 1 } });
});

// ── From Start trip on, and closed visits ─────────────────────────────────

test('no lookup from Start trip on, for a closed visit, or without an address', async (t) => {
  for (const [visit, extra] of [
    [fakeVisit({ statusId: '10893' }), {}],
    [fakeVisit({ statusId: '10893' }), { statusCategory: 'done' }],
    [fakeVisit({ address: '' }), {}]
  ]) {
    const w = world(t, { visits: [visit] });
    const [row] = await w.pins.withDestinations([visit.ticket(extra)], SITE_SPACES);
    assert.deepEqual([row.pinPolicy, visitPoint(row)], ['v2', null]);
    assert.deepEqual([w.jiraCalls.length, w.events.length, w.record().policy], [0, 0, 'v2'], 'the policy is kept all the same');
  }
});

test('an edit after Start trip does not touch the record', async (t) => {
  const w = world(t);
  const [visit] = w.visits;
  await w.ensure();
  await w.drain();
  const before = w.record();
  visit.statusId = '10893';
  visit.edit(OTHER_ADDRESS);
  await w.ensure(visit, { verify: true });
  assert.deepEqual(w.record(), before);
  assert.equal(w.events.length, 0);
});

// ── Which visits ──────────────────────────────────────────────────────────

test('with no activation instant nothing is read, written, queued or changed', async () => {
  const tickets = [fakeVisit().ticket()];
  assert.equal(await pinsOff.withDestinations(tickets, SITE_SPACES), tickets, 'the same list');
  assert.equal(await pinsOff.ensureLookup(tickets[0], { spaces: SITE_SPACES }), null);
  assert.equal(pinsOff.pinRolloutIsOn(), false);
  for (const activatedAt of ['', 'yes', '2026-12-28', '2026-12-28T00:00:00']) {
    const w = pinWorld({ rollout: { activatedAt } });
    assert.equal(await w.pins.withDestinations(tickets, SITE_SPACES), tickets, activatedAt);
    assert.equal(await w.pins.readDestination('10001'), null);
    await w.worker.runPinAttempt({ issueId: '10001', revision: 'r', runId: 'x' });
    assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: {} });
  }
});

test('an older visit stays on the older lookup for good, also when edited', async (t) => {
  const w = world(t, { visits: [fakeVisit({ created: CREATED_BEFORE })] });
  const [visit] = w.visits;
  const ticket = visit.ticket({ siteCoordinates: { latitude: 1, longitude: 2 } });
  assert.deepEqual(await w.pins.withDestinations([ticket], SITE_SPACES), [{ ...ticket, pinPolicy: 'legacy' }]);
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get pin': 1, 'set pin': 1 } });
  assert.deepEqual(w.record(), { schema: 1, issueId: '10001', policy: 'legacy' });
  visit.edit(OTHER_ADDRESS);
  assert.equal(await w.ensure(visit, { verify: true }), null);
  w.rollout = { activatedAt: '2026-01-01T00:00:00Z' };
  assert.equal(await w.ensure(), null, 'even if someone moves the instant');
  assert.equal(await w.pins.readDestination('10001'), null);
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get pin': 3 } });
});

test('a visit whose policy cannot be stored still works by the older lookup', async (t) => {
  const w = world(t, { visits: [fakeVisit({ created: CREATED_BEFORE })] });
  w.storage.fail = (name) => (name === 'set' ? new Error('down') : null);
  assert.equal((await w.pins.withDestinations([w.visits[0].ticket()], SITE_SPACES))[0].pinPolicy, 'legacy');
});

test('a missing creation time is read from Jira first, and blocks travel if it stays unknown', async (t) => {
  const old = fakeVisit({ id: '1', created: CREATED_BEFORE });
  const fresh = fakeVisit({ id: '2' });
  const lost = fakeVisit({ id: '3', created: null });
  const w = world(t, { visits: [old, fresh, lost] });
  const tickets = w.visits.map((visit) => visit.ticket({ created: null, siteCoordinates: { latitude: 1, longitude: 2 }, siteCoordinatesText: '1, 2' }));
  const rows = await w.pins.withDestinations(tickets, SITE_SPACES);
  assert.deepEqual(rows.map((row) => row.pinPolicy), ['legacy', 'v2', 'unknown']);
  assert.equal(w.jiraCalls.length, 3, 'the read that finds the creation time is also the one for the address');
  assert.equal(visitPoint(rows[2]), null);
  assert.equal(w.record(lost), undefined, 'nothing is decided');
  assert.ok(w.jiraCalls.every((call) => call.startsWith('GET')));
});

test('while paused, new visits stay on the older lookup and admitted ones carry on', async (t) => {
  const admitted = fakeVisit({ id: '1', address: ONE_SEARCH });
  const between = fakeVisit({ id: '2', created: '2026-12-29T09:29:59.000+0000' });
  const later = fakeVisit({ id: '3', created: '2026-12-29T09:30:00.000+0000' });
  const w = world(t, { visits: [admitted, between, later] });
  await w.ensure(admitted);
  w.rollout = { activatedAt: ACTIVATED, pausedAt: '2026-12-29T09:30:00Z' };
  assert.equal(await w.ensure(later), null);
  assert.equal(w.record(later).policy, 'legacy');
  assert.equal((await w.ensure(between)).state, 'pending');
  await w.drain();
  assert.equal(w.record(admitted).state, 'exact');
  t.mock.timers.tick(1000);
  admitted.edit(THREE_SEARCHES);
  await w.ensure(admitted);
  await w.drain();
  assert.deepEqual([w.record(admitted).state, w.record(admitted).address], ['exact', THREE_SEARCHES]);

  w.rollout = { activatedAt: ACTIVATED };
  assert.equal(await w.ensure(later), null, 'ending the pause does not change a visit');

  const broken = fakeVisit({ id: '4' });
  w.visits.push(broken);
  w.rollout = { activatedAt: ACTIVATED, pausedAt: 'soon' };
  assert.equal(await w.ensure(broken), null, 'a pause nobody can read admits nobody');
});

test('after a reinstall empty storage gives every visit the policy it had', async (t) => {
  const old = fakeVisit({ id: '1', created: CREATED_BEFORE });
  const fresh = fakeVisit({ id: '2' });
  const w = world(t, { visits: [old, fresh] });
  const rows = async () => (await w.pins.withDestinations(w.visits.map((visit) => visit.ticket()), SITE_SPACES)).map((row) => [row.pinPolicy, row.destination?.revision]);
  const before = await rows();
  w.storage.data.clear();
  assert.deepEqual(await rows(), before);
  const [stale] = w.events;
  await w.deliver(stale);
  assert.equal(w.mapCalls.length, 0, 'an event from before the reinstall is for a run that is gone');
});

test('a plain job, and a space added later on an installed site', async (t) => {
  const w = world(t);
  const { visit: _visit, ...plain } = FV;
  const job = w.visits[0].ticket();
  assert.deepEqual(await w.pins.withDestinations([job], { [FV.id]: plain }), [job]);
  assert.equal(w.storage.ops.length, 0);

  const added = { ...FV, id: '777', key: 'NEW' };
  const [row] = await w.pins.withDestinations([{ ...job, projectId: '777' }], { ...SITE_SPACES, 777: added });
  assert.equal(row.pinPolicy, 'v2', 'no setup of its own');
  await assert.rejects(w.pins.withDestinations([job]), /site's spaces/);
});

test('what Jira\'s field or a ticket without an id says is not used, and one request reads a visit once', async (t) => {
  const w = world(t);
  const ticket = w.visits[0].ticket({ siteCoordinates: { latitude: 1, longitude: 2 }, siteCoordinatesText: '1, 2', latitude: 3, longitude: 4, bestPoint: { latitude: 3, longitude: 4 } });
  const [row] = await w.pins.withDestinations([ticket], SITE_SPACES);
  assert.equal(visitPoint(row), null);
  assert.deepEqual([row.bestPoint, row.locationPrecision, row.sitePrecision, row.locationStatus], [null, null, null, 'Checking the customer address…']);
  w.costs();
  assert.deepEqual(await w.pins.withDestinations([row], SITE_SPACES), [row]);
  assert.deepEqual(w.costs().storage, {});
  const [nameless] = await w.pins.withDestinations([{ ...ticket, id: null }], SITE_SPACES);
  assert.deepEqual([nameless.pinPolicy, visitPoint(nameless)], ['unknown', null]);
});

// ── The lock ──────────────────────────────────────────────────────────────

test('the lock lets one in, says so at once, and is free afterwards, also after a failure', async (t) => {
  const w = world(t);
  const { withPinLock, PinBusyError } = w.pins;
  let release;
  const held = withPinLock('1', () => new Promise((resolve) => { release = resolve; }));
  await settle();
  await assert.rejects(withPinLock('1', async () => 'in'), (error) => error instanceof PinBusyError && error.code === 'PIN_BUSY');
  assert.equal(await withPinLock('2', async () => 'in'), 'in', 'another visit is not affected');
  release('done');
  assert.equal(await held, 'done');
  await assert.rejects(withPinLock('1', async () => { throw new Error('work failed'); }), /work failed/);
  assert.equal(await withPinLock('1', async () => 'in'), 'in');
});

test('a caller may wait for the lock', async (t) => {
  const w = world(t);
  let release;
  const held = w.pins.withPinLock('1', () => new Promise((resolve) => { release = resolve; }));
  await settle();
  const waiting = w.pins.withPinLock('1', async () => 'in', { waitMs: 1000 });
  await settle();
  release();
  await held;
  t.mock.timers.tick(250);
  assert.equal(await waiting, 'in');

  const stuck = w.pins.withPinLock('1', () => new Promise(() => {}));
  stuck.catch(() => {});
  await settle();
  const givesUp = assert.rejects(w.pins.withPinLock('1', async () => 'in', { waitMs: 600 }), /being updated/);
  for (let i = 0; i < 4; i++) { await settle(); t.mock.timers.tick(250); }
  await givesUp;
});

test('a lock whose owner died is taken over by exactly one, also when Forge has not deleted it', async (t) => {
  for (const keepsExpired of [true, false]) {
    const w = world(t, { storage: fakeStorage({ keepsExpired }) });
    w.pins.withPinLock('1', () => new Promise(() => {}));
    await settle();
    t.mock.timers.tick(LOCK_MS);
    let inside = 0;
    let most = 0;
    let entered = 0;
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => w.pins.withPinLock('1', async () => {
      entered += 1;
      inside += 1;
      most = Math.max(most, inside);
      await settle();
      inside -= 1;
    })));
    assert.equal(most, 1, `keepsExpired ${keepsExpired}`);
    assert.equal(entered, results.filter((result) => result.status === 'fulfilled').length);
    assert.equal(entered, 1);
    t.mock.timers.tick(LOCK_MS);
    assert.equal(await w.pins.withPinLock('1', async () => 'in'), 'in');
  }
});

test('an owner that outlived its lock does not free the next one\'s', async (t) => {
  const w = world(t);
  let release;
  const slow = w.pins.withPinLock('1', () => new Promise((resolve) => { release = resolve; }));
  await settle();
  t.mock.timers.tick(LOCK_MS);
  let finish;
  const next = w.pins.withPinLock('1', () => new Promise((resolve) => { finish = resolve; }));
  await settle();
  release();
  await slow;
  await assert.rejects(w.pins.withPinLock('1', async () => 'in'), /being updated/);
  finish();
  await next;
});

// ── Nothing private ───────────────────────────────────────────────────────

test('no log line repeats an address, a point or a provider', async (t) => {
  const w = world(t, { maps: { geoapify: [() => { throw new Error(`https://maps.example/?apiKey=FAKE&text=${THREE_SEARCHES}`); }], ola: [answered(indianMatch())] } });
  await w.ensure();
  const result = await w.deliver(w.events[0]);
  assert.ok(result.retryOptions);
  w.queueDown = true;
  t.mock.timers.tick(LIMITS.leaseMs + 1);
  await w.ensure();
  assert.ok(w.logs.length >= 2);
  assert.doesNotMatch(w.logs.join('\n'), /FAKE|maps\.example/);
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
  assert.ok(CREATED);
});
