// Start trip and End trip on visits under the two-map check, through the
// real files: the pin's record, the trip capture, the workflow validator and
// the phone's trip recovery, on one fake Jira, storage and queue
// (test/trip-fixture.js). Nothing here is a real place or person.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP, ASSIGNED, CREATED_BEFORE, DISPATCHER, EN_ROUTE, FV, HERE, NOW, ONE_SEARCH } from './pin-fixture.js';
import { APPROXIMATE, ELSEWHERE, F, falls, IN_PROGRESS, OTHER, pass, PRIVATE, recovers, settle, SPACES, TECH, trips } from './trip-fixture.js';
import { northOf } from './visit-fixtures.js';
import * as config from '../src/config.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';

const checks = (answer) => [answer.status, answer.body.checks];
const isUntouched = (w) => assert.deepEqual([w.visit.statusId, w.fieldWrites, w.frozen()], [ASSIGNED, [], null]);

// ── Start trip freezes where the trip goes ────────────────────────────────

test('Start trip freezes the address, the pin and who, when and which trip, before Jira moves', async (t) => {
  const w = await trips(t);
  let atMove;
  const { validate } = w;
  w.validate = async (event) => { atMove = w.frozen(); return validate(event); };
  const started = await w.start({ operationId: 'start-1234567890' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(w.visit.statusId, EN_ROUTE);
  assert.equal(atMove.status, 'staged');
  const trip = w.frozen();
  assert.deepEqual([trip.issueId, trip.issueKey, trip.accountId, trip.status, trip.startedAt], ['10001', 'FV-1', TECH, 'started', Date.now()]);
  assert.equal(new Date(trip.startedAt).toISOString().replace('Z', '+0000'), w.visit.fields[F.tripStartedAt]);
  const { address, point, state, source, revision } = trip.destination;
  assert.deepEqual([address, point, state, source, revision], [ONE_SEARCH, HERE, 'exact', 'geoapify', w.record().revision]);
  assert.match(trip.tripId, /^[\w-]{12,}$/);
  assert.equal(trip.readings.start.operationId, 'start-1234567890');
  assert.deepEqual(w.routes.map((one) => one.to), [HERE], 'the route goes to the pin');
  assert.deepEqual(w.storage.data.has('pinlock:10001'), false);
});

test('what a trip costs under the new rules', async (t) => {
  const w = await trips(t);
  await w.start();
  const start = w.costs();
  assert.equal(start.jira, 6, 'the visit, the visit with its history, fields, transition, the validator\'s own read, the start reading');
  await w.end(20);
  const end = w.costs();
  assert.deepEqual([start.maps, end.maps, start.events, end.events], [0, 0, 0, 0]);
  assert.deepEqual([start.storage['get pin'], start.storage['set pintrip'], start.storage['get pintrip']], [3, 2, 1]);
  assert.deepEqual([end.storage['get pin'], end.storage['set pintrip'], end.storage['get pintrip']], [2, 2, 2]);
  assert.equal(end.storage['get visit'], 4, 'settings twice, the capture record, the technician\'s trips; not the older rules\' marker');
});

test('Start trip is refused while there is no published pin, and says why', async (t) => {
  const w = await trips(t, { isReady: false });
  await w.ensure();
  w.reset();
  const answer = await w.start();
  assert.deepEqual(checks(answer), [409, ['pin-not-ready']]);
  assert.match(answer.body.error, /Checking the customer address/);
  isUntouched(w);
  assert.equal(w.routes.length, 0, 'no route is paid for');

  // Decided but not in Jira yet: still not.
  w.jiraFails = (call) => (call.startsWith('PUT') ? 500 : null);
  await w.drain();
  assert.equal(w.record().state, 'exact');
  assert.deepEqual(checks(await w.start()), [409, ['pin-not-ready']]);
  w.jiraFails = null;
  isUntouched(w);
});

for (const [name, change] of [
  ['a dispatcher confirms another pin', async (w) => { await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: ELSEWHERE }); }],
  ['a dispatcher confirms the very same pin', async (w) => { await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: '12.500000, 77.500000' }); }],
  ['someone types another pin in Jira', async (w) => { w.visit.setPin(ELSEWHERE); }],
  ['the address is edited', async (w) => { w.visit.edit(`${ONE_SEARCH}, India`); }],
  ['the address is edited and put back', async (w) => { w.visit.edit(`${ONE_SEARCH}, India`); w.visit.edit(ONE_SEARCH); }],
  ['an event about an edited address has already started its lookup', async (w) => { w.visit.edit(`${ONE_SEARCH}, India`); await w.ensure(); }]
]) {
  test(`while the route is asked, ${name}: that Start trip is refused and nothing is written`, async (t) => {
    const w = await trips(t);
    w.duringRoute = async () => { t.mock.timers.tick(10); await change(w); };
    const answer = await pass(t, w.start());
    assert.deepEqual(checks(answer), [409, ['pin-changed']]);
    isUntouched(w);
  });
}

test('while the route is asked, the visit is given to someone else or moved: refused, nothing written', async (t) => {
  for (const change of [(w) => { w.visit.assignee = OTHER; }, (w) => { w.visit.moveTo(FV.visit.trips.end.toStatus); }, (w) => { w.visit.moveTo('6'); }]) {
    const w = await trips(t);
    w.duringRoute = async () => change(w);
    assert.deepEqual(checks(await w.start()), [409, ['visit-changed']]);
    assert.deepEqual([w.fieldWrites, w.frozen()], [[], null]);
  }
});

test('Start trip waits for a pin that is being written, and gives up with "try again"', async (t) => {
  const w = await trips(t);
  let release;
  const held = w.pins.withPinLock('10001', () => new Promise((resolve) => { release = resolve; }));
  await settle();
  const waiting = w.start();
  await settle();
  t.mock.timers.tick(1000);
  release();
  await held;
  assert.equal((await pass(t, waiting)).status, 200);

  const stuck = await trips(t);
  stuck.pins.withPinLock('10001', () => new Promise(() => {})).catch(() => {});
  await settle();
  const answer = await pass(t, stuck.start());
  assert.equal(answer.status, 503);
  isUntouched(stuck);
});

test('two Start taps at once record one trip; another one later says it is recorded', async (t) => {
  const w = await trips(t);
  const answers = await Promise.all([w.start(), w.start()]);
  assert.deepEqual(answers.map((one) => one.status).sort(), [200, 409]);
  const trip = w.frozen();
  const again = await w.start();
  assert.deepEqual([again.status, again.body.alreadyDone], [409, true]);
  assert.deepEqual(w.frozen(), trip);
});

// ── End trip measures to what was frozen ──────────────────────────────────

test('End trip: exact within 50 m, approximate from anywhere, with the real distance on the visit', async (t) => {
  const exact = await trips(t);
  await exact.start();
  const far = await exact.end(180);
  assert.deepEqual([...checks(far), far.body.distanceFromSiteM], [409, ['too-far'], 180]);
  assert.match(far.body.error, /180 m|181 m/);
  assert.match(far.body.error, /Google Maps/);
  assert.equal(exact.visit.statusId, EN_ROUTE);
  assert.deepEqual(checks(await exact.end(50.1)), [409, ['too-far']]);
  const ended = await exact.end(50);
  assert.deepEqual([ended.status, ended.body.arrivalDistanceM, ended.body.siteExact, ended.body.site], [200, 50, true, HERE]);
  assert.equal(exact.frozen().status, 'ended');

  const approximate = await trips(t, { maps: APPROXIMATE });
  assert.equal(approximate.record().state, 'approximate');
  await approximate.start();
  const arrived = await approximate.end(180);
  assert.deepEqual([arrived.status, arrived.body.arrivalDistanceM, arrived.body.siteExact], [200, 180, false]);
  assert.equal(approximate.visit.fields[F.arrivalDistance], 180);
  assert.equal(approximate.visit.properties['fieldtrip.capture.end'].siteExact, false);
});

test('no saved setting of the space changes the 50 m', async (t) => {
  const wide = structuredClone(SPACES);
  wide[FV.id].visit.settings = { ...wide[FV.id].visit.settings, arrivalRadiusM: 5000 };
  const w = await trips(t, { spaces: wide });
  w.storage.data.set(`visit:settings:${FV.id}`, { value: { arrivalRadiusM: 9000 }, expiresAt: Infinity });
  await w.start();
  assert.deepEqual(checks(await w.end(180)), [409, ['too-far']]);
});

test('nothing the phone sends makes an exact pin approximate', async (t) => {
  const w = await trips(t);
  await w.start();
  const reading = { ...northOf(HERE, 180), accuracy: 10, siteExact: false, distanceM: 1, precision: 'approximate' };
  const answer = await w.end(180, { reading, siteExact: false, device: { siteExact: false }, destination: { state: 'approximate' } });
  assert.deepEqual(checks(answer), [409, ['too-far']]);
  assert.equal(w.visit.statusId, EN_ROUTE);
});

test('the pin or address changed in Jira after Start trip: End trip keeps to the frozen one', async (t) => {
  const w = await trips(t);
  await w.start();
  t.mock.timers.tick(1000);
  w.visit.setPin('12.501800, 77.500000'); // about 200 m north
  w.visit.edit(`${ONE_SEARCH}, India`);
  await w.ensure(w.visit, { verify: true });
  assert.deepEqual(checks(await w.end(190)), [409, ['too-far']]);
  const ended = await w.end(20);
  assert.deepEqual([ended.status, ended.body.arrivalDistanceM, ended.body.site], [200, 20, HERE]);
});

test('another technician on the visit cannot end the trip, and the first one can once it is theirs again', async (t) => {
  const w = await trips(t);
  await w.start();
  w.visit.assignee = OTHER;
  assert.equal((await w.end(20)).status, 403);
  assert.deepEqual(checks(await w.end(20, { accountId: OTHER })), [409, ['other-technician']]);
  w.visit.assignee = TECH;
  assert.equal((await w.end(20)).status, 200);
});

test('no record of the trip: End trip is refused with a way out, for an exact and an approximate pin', async (t) => {
  for (const maps of [undefined, APPROXIMATE]) {
    const w = await trips(t, maps ? { maps } : {});
    await w.start();
    w.storage.data.delete('pintrip:10001');
    const answer = await w.end(10);
    assert.deepEqual(checks(answer), [409, ['no-trip-record']]);
    assert.match(answer.body.error, /cancel this visit/i);
    assert.equal(w.visit.statusId, EN_ROUTE);
  }
});

test('a second trip has its own record and keeps the destination locked at first departure', async (t) => {
  const w = await trips(t);
  await w.start();
  const first = w.frozen();
  assert.equal((await w.end(20)).status, 200);
  w.visit.moveTo(ASSIGNED);
  t.mock.timers.tick(60 * 60_000);
  await assert.rejects(w.pins.confirmManualPin({
    actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: '12.510000, 77.500000'
  }), /trip has started/);
  assert.equal((await w.start()).status, 200);
  const second = w.frozen();
  assert.notEqual(second.tripId, first.tripId);
  assert.deepEqual(second.destination, first.destination);
  assert.deepEqual([second.status, second.readings.end], ['started', undefined]);
  assert.deepEqual(checks(await w.end(180)), [409, ['too-far']]);
  assert.equal((await w.end(20)).status, 200);
});

// ── What goes wrong ───────────────────────────────────────────────────────

test('storage that cannot be read or written stops the trip, never the check', async (t) => {
  const down = (op, prefix) => (name, key) => (name === op && key.startsWith(prefix) ? new Error(`no ${key} 12.500000`) : null);
  const w = await trips(t);
  w.storage.fail = down('get', 'pin:');
  assert.equal((await w.start()).status, 503);
  isUntouched(w);
  w.storage.fail = down('set', 'pintrip:');
  assert.ok((await w.start()).status >= 500);
  isUntouched(w);
  w.storage.fail = null;
  assert.equal((await w.start()).status, 200);

  w.reset();
  w.storage.fail = down('get', 'pintrip:');
  assert.equal((await w.end(20)).status, 503);
  assert.deepEqual([w.visit.statusId, w.fieldWrites], [EN_ROUTE, []]);
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
});

test('the validator that cannot read the trip refuses, and the fields go back', async (t) => {
  const w = await trips(t);
  await w.start();
  const { validate } = w;
  w.validate = async (event) => {
    w.storage.fail = (name, key) => (name === 'get' && key.startsWith('pintrip:') ? new Error('down') : null);
    const answer = await validate(event);
    w.storage.fail = null;
    return answer;
  };
  const answer = await w.end(20);
  assert.deepEqual([answer.status, answer.body.error], [409, fieldVisitConfig.COULD_NOT_CHECK]);
  assert.deepEqual([w.visit.statusId, w.visit.fields[F.tripEndedAt] ?? null], [EN_ROUTE, null]);
});

test('a visit whose creation time Jira does not give has no known rules: no trip, and nothing guessed', async (t) => {
  const w = await trips(t, { visit: { created: null, coordinates: '12.500000, 77.500000' }, isReady: false });
  assert.equal((await w.start()).status, 503);
  isUntouched(w);
});

test('a transition nobody can be sure of leaves everything as it stands, also when Jira shows the old status', async (t) => {
  // The transition timed out, and the visit has not moved when asked: it still may.
  const late = await trips(t);
  late.jiraFails = (call) => (call.startsWith('POST') ? new Error('timeout') : null);
  assert.equal((await late.start()).status, 503);
  assert.deepEqual([late.frozen().status, Date.parse(late.visit.fields[F.tripStartedAt])], ['staged', late.frozen().startedAt]);
  late.jiraFails = null;
  late.visit.moveTo(EN_ROUTE);
  assert.equal((await late.end(20)).status, 200, 'it came through after all, and the trip can end');

  // Jira refused, but then cannot say where the visit is.
  const silent = await trips(t);
  let isDown = false;
  silent.jiraFails = (call) => {
    if (call.startsWith('POST')) { isDown = true; return 409; }
    return isDown ? 503 : null;
  };
  assert.equal((await pass(t, silent.start())).status, 503);
  assert.equal(silent.frozen().status, 'staged');
});

test('a field write whose reply is lost is put back, and Jira is not moved', async (t) => {
  const w = await trips(t);
  let lost = 0;
  w.jiraLoses = (call) => call === 'PUT /rest/api/3/issue/FV-1' && lost++ === 0;
  assert.equal((await w.start()).status, 502);
  assert.deepEqual([w.visit.statusId, w.visit.fields[F.tripStartedAt], w.frozen()], [ASSIGNED, null, null]);
});

test('Jira says no to Start trip: the fields go back and the record goes away', async (t) => {
  const w = await trips(t);
  w.jiraFails = (call) => (call.startsWith('POST') ? 409 : null);
  const answer = await w.start();
  assert.equal(answer.status, 502);
  assert.deepEqual([w.visit.statusId, w.frozen(), w.visit.fields[F.tripStartedAt]], [ASSIGNED, null, null]);
});

test('the reply to the transition is lost: recorded, for Start and End', async (t) => {
  const w = await trips(t);
  w.jiraLoses = (call) => call.startsWith('POST');
  assert.equal((await w.start()).status, 200);
  assert.equal(w.frozen().status, 'started');
  assert.equal((await w.end(20)).status, 200);
  assert.equal(w.frozen().status, 'ended');
});

test('nobody can say whether Start trip went through: nothing is undone, and trying again settles it', async (t) => {
  for (const does of [true, false]) {
    const w = await trips(t);
    const body = { operationId: 'start-1234567890', reading: w.reading(5000) };
    falls(w, { does });
    const unsure = await pass(t, w.phone('start', body));
    assert.deepEqual([unsure.status, unsure.body.retryable], [503, true]);
    assert.equal(w.frozen().status, 'staged');
    assert.equal(w.visit.statusId, does ? EN_ROUTE : ASSIGNED);

    recovers(w);
    t.mock.timers.tick(1000);
    const again = await w.phone('start', body);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(w.visit.statusId, EN_ROUTE);
    assert.equal(w.frozen().status, 'started');
    assert.equal(again.body.capture.recordedAt, new Date(w.frozen().startedAt).toISOString());
    assert.equal(Date.parse(w.visit.fields[F.tripStartedAt]), w.frozen().startedAt);
    assert.equal(w.visit.properties['fieldtrip.capture.start'].trackingTripId, again.body.trip.id, 'the reading is on the visit too');
    assert.equal(w.frozen().tripId, again.body.trip.id, 'the phone\'s own trip');

    const ended = await w.phone('end', { tripId: again.body.trip.id, operationId: 'end-123456789012', reading: w.reading(20) });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
  }
});

test('a lost End reply is settled from the saved reading and the frozen pin, not from Jira\'s field now', async (t) => {
  const w = await trips(t, { maps: APPROXIMATE });
  const started = await w.phone('start', { operationId: 'start-1234567890', reading: w.reading(5000) });
  const tripId = started.body.trip.id;
  falls(w, { does: true });
  const first = w.reading(180);
  assert.equal((await pass(t, w.phone('end', { tripId, operationId: 'end-123456789012', reading: first }))).status, 503);
  recovers(w);
  assert.equal(w.visit.statusId, IN_PROGRESS);

  w.visit.coordinates = ELSEWHERE;
  t.mock.timers.tick(5000);
  const settled = await w.phone('end', { tripId, operationId: 'end-123456789012', reading: w.reading(3) });
  assert.equal(settled.status, 200, JSON.stringify(settled.body));
  assert.deepEqual([settled.body.capture.site, settled.body.capture.arrivalDistanceM, settled.body.capture.siteExact], [HERE, 180, false]);
  assert.equal(settled.body.capture.point.latitude, first.latitude, 'where they were at End trip, not at the retry');
  assert.equal(w.visit.fields[F.arrivalDistance], 180);
  assert.equal(w.visit.properties['fieldtrip.capture.end'].latitude, first.latitude);
  assert.equal(w.frozen().status, 'ended');
  assert.equal(w.statuses.at(-1).currentJob.key, 'FV-1');
});

test('Jira moved but the trip\'s record cannot be read, or is another one: no success is invented', async (t) => {
  const w = await trips(t);
  const started = await w.phone('start', { operationId: 'start-1234567890', reading: w.reading(5000) });
  const end = { tripId: started.body.trip.id, operationId: 'end-123456789012', reading: w.reading(20) };
  falls(w, { does: true });
  await pass(t, w.phone('end', end));
  recovers(w);
  w.storage.fail = (name, key) => (name === 'get' && key.startsWith('pintrip:') ? new Error('down') : null);
  assert.equal((await w.phone('end', end)).status, 503);
  w.storage.fail = null;

  const trip = w.frozen();
  for (const other of [
    { ...trip, accountId: OTHER }, { ...trip, startedAt: trip.startedAt - 120_000 },
    { ...trip, readings: { start: trip.readings.start } },
    { ...trip, readings: { ...trip.readings, end: { ...trip.readings.end, trackingTripId: 'another-trip-1234' } } },
    { ...trip, readings: { ...trip.readings, end: { ...trip.readings.end, capturedAt: new Date(NOW).toISOString() } } }
  ]) {
    w.storage.data.set('pintrip:10001', { value: other, expiresAt: Infinity });
    const answer = await w.phone('end', end);
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    w.storage.data.set('pintrip:10001', { value: trip, expiresAt: Infinity });
  }
});

test('recovery only speaks for a trip Jira shows as done by this technician, and never on older rules', async (t) => {
  const w = await trips(t);
  await w.start();
  assert.equal((await w.recover('start')).status, 200);
  const trip = w.frozen();
  w.storage.data.set('pintrip:10001', { value: { ...trip, readings: { ...trip.readings, end: trip.readings.start } }, expiresAt: Infinity });
  w.visit.fields[F.tripEndedAt] = w.visit.fields[F.tripStartedAt];
  assert.equal((await w.recover('end')).status, 409, 'still En Route');
  w.visit.assignee = OTHER;
  assert.equal((await w.recover('start')).status, 409);
  w.visit.assignee = TECH;
  w.storage.fail = (name, key) => (name === 'get' && key.startsWith('pintrip:') ? new Error('down') : null);
  assert.equal((await w.recover('start')).status, 503);

  const older = await trips(t, { visit: { created: CREATED_BEFORE } });
  assert.equal(await older.recover('start'), null);
  const off = await trips(t, { rollout: {} });
  assert.equal(await off.recover('start'), null);
  assert.deepEqual([off.costs().jira, off.storage.ops], [0, []]);
});

/** A trip whose Start reply was lost: Jira moved, and its record still says "staged". */
async function lostStart(t) {
  const w = await trips(t);
  falls(w, { does: true });
  await pass(t, w.phone('start', { operationId: 'start-1234567890', reading: w.reading(5000) }));
  recovers(w);
  assert.deepEqual([w.frozen().status, w.visit.statusId], ['staged', EN_ROUTE]);
  t.mock.timers.tick(1000);
  return w;
}

test('a late recovery of Start trip never takes the End reading away', async (t) => {
  for (const isEndLost of [false, true]) {
    const w = await lostStart(t);
    const { tripId } = w.frozen();
    // The recovery has read the trip, and is held up before it does anything with it.
    let release;
    w.storage.slow = (op, key) => {
      if (key !== 'pintrip:10001') return null;
      w.storage.slow = null;
      return new Promise((resolve) => { release = resolve; });
    };
    const late = w.recover('start', { trackingTripId: tripId });
    await settle();
    const end = { operationId: 'end-123456789012', device: { trackingTripId: tripId } };
    if (isEndLost) falls(w, { does: true });
    assert.equal((await pass(t, w.end(20, end))).status, isEndLost ? 503 : 200);
    recovers(w);
    release();
    assert.equal((await late).status, 200);

    const { status, readings } = w.frozen();
    assert.deepEqual([status, Object.keys(readings)], [isEndLost ? 'started' : 'ended', ['start', 'end']]);
    const settled = await w.recover('end', { trackingTripId: tripId });
    assert.deepEqual([settled.status, settled.body.arrivalDistanceM], [200, 20]);
    assert.equal(w.frozen().status, 'ended');
  }
});

test('while another tap has the trip, a recovery leaves its record alone and says what it knows', async (t) => {
  const w = await lostStart(t);
  const { tripId } = w.frozen();
  let release;
  w.slowJira = (call) => (call.startsWith('PUT') ? new Promise((resolve) => { release = resolve; }) : null);
  const ending = w.end(20, { device: { trackingTripId: tripId } });
  await settle();
  w.slowJira = null;
  assert.equal((await w.recover('start', { trackingTripId: tripId })).status, 200);
  assert.deepEqual([w.frozen().status, Object.keys(w.frozen().readings)], ['staged', ['start', 'end']]);
  release();
  assert.equal((await ending).status, 200);
  assert.equal(w.frozen().status, 'ended');
});

test('a recovery marks the trip once, and frees the visit for the next tap', async (t) => {
  const w = await lostStart(t);
  const { tripId } = w.frozen();
  await w.recover('start', { trackingTripId: tripId });
  assert.equal(w.frozen().status, 'started');
  assert.equal(w.storage.data.has('visit:lock:FV-1'), false);
  w.costs();
  await w.recover('start', { trackingTripId: tripId });
  assert.deepEqual(w.costs().storage, { 'get pin': 1, 'get pintrip': 1 });
});

test('an earlier attempt that comes through between the phone\'s look and the tap is recognised', async (t) => {
  const w = await trips(t);
  const body = { operationId: 'start-1234567890', reading: w.reading(5000) };
  falls(w, { does: true });
  await pass(t, w.phone('start', body));
  recovers(w);
  w.phoneSees = ASSIGNED;
  const settled = await w.phone('start', body);
  assert.deepEqual([settled.status, settled.body.capture?.reconciled], [200, true], JSON.stringify(settled.body));
});

test('the phone hears the frozen pin as the place of arrival, whatever the field says by then', async (t) => {
  const w = await trips(t);
  const started = await w.phone('start', { operationId: 'start-1234567890', reading: w.reading(5000) });
  w.visit.coordinates = ELSEWHERE;
  const ended = await w.phone('end', { tripId: started.body.trip.id, operationId: 'end-123456789012', reading: w.reading(20) });
  assert.deepEqual([ended.status, ended.body.capture.site], [200, HERE]);
});

test('a trip started in the browser is taken over by the phone, and ended by it', async (t) => {
  const w = await trips(t);
  await w.start();
  t.mock.timers.tick(5000);
  const adopted = await w.phone('start', { operationId: 'start-1234567890', reading: w.reading(4000) });
  assert.deepEqual([adopted.status, adopted.body.capture.adopted], [200, true]);
  const ended = await w.phone('end', { tripId: adopted.body.trip.id, operationId: 'end-123456789012', reading: w.reading(20) });
  assert.equal(ended.status, 200, JSON.stringify(ended.body));
});

test('End trip for an earlier trip does not end the one under way', async (t) => {
  const w = await trips(t);
  const first = await w.phone('start', { operationId: 'start-1234567890', reading: w.reading(5000) });
  w.visit.moveTo(ASSIGNED);
  t.mock.timers.tick(10 * 60_000);
  await w.start();
  const answer = await w.phone('end', { tripId: first.body.trip.id, operationId: 'end-123456789012', reading: w.reading(20) });
  assert.equal(answer.status, 409);
  assert.match(answer.body.error, /trip is over/i);
  assert.equal(w.visit.statusId, EN_ROUTE);
});

test('each attempt keeps its operation id, on the refusal and on the reading', async (t) => {
  const w = await trips(t);
  const started = await w.phone('start', { operationId: 'start-1234567890', reading: w.reading(5000) });
  const tripId = started.body.trip.id;
  await w.phone('end', { tripId, operationId: 'end-first-123456', reading: w.reading(180) });
  const [refusal] = w.visit.properties['fieldtrip.refusals'].entries;
  assert.deepEqual([refusal.operationId, refusal.checks, refusal.distanceFromSiteM], ['end-first-123456', ['too-far'], 180]);
  assert.equal((await w.phone('end', { tripId, operationId: 'end-second-12345', reading: w.reading(20) })).status, 200);
  assert.deepEqual([w.frozen().readings.start.operationId, w.frozen().readings.end.operationId], ['start-1234567890', 'end-second-12345']);
});

// ── The record for others ─────────────────────────────────────────────────

test('readTripDestination: the published pin before Start trip, the frozen one of that trip after', async (t) => {
  const w = await trips(t);
  const read = (input) => w.trips.readTripDestination({ issueId: '10001', ...input });
  assert.deepEqual([(await read({ action: 'start' })).point, await read({ action: 'end' })], [HERE, null]);
  await w.start();
  const { tripId, startedAt } = w.frozen();
  const frozen = await read({ action: 'end', tripId });
  assert.deepEqual([frozen.issueId, frozen.state, frozen.source, frozen.point, frozen.address], ['10001', 'exact', 'geoapify', HERE, ONE_SEARCH]);
  assert.deepEqual(await read({ action: 'end', accountId: TECH, startedAt }), frozen);
  assert.deepEqual(await read({ action: 'end', tripId: 'another-trip-1234' }), null);
  assert.deepEqual(await read({ action: 'end', accountId: OTHER }), null);
  assert.deepEqual(await read({ action: 'end', startedAt: startedAt + 120_000 }), null);
});

test('older visits and a deployment with the rollout off never touch any of this', async (t) => {
  const older = await trips(t, { visit: { created: CREATED_BEFORE, coordinates: '12.500000, 77.500000' } });
  const off = await trips(t, { visit: { coordinates: '12.500000, 77.500000' }, rollout: {} });
  for (const w of [older, off]) {
    assert.equal((await w.start()).status, 200);
    assert.deepEqual(checks(await w.end(180)), [409, ['too-far']]);
    const { body } = await w.end(180);
    assert.doesNotMatch(body.error, /Google/);
    assert.equal((await w.end(20)).status, 200);
    assert.equal(w.frozen(), null);
    assert.equal(w.storage.ops.some((op) => /pintrip|pinlock/.test(op)), false);
  }
  assert.equal(off.storage.ops.some((op) => / pin/.test(op)), false);
});

test('no log line of a trip has an address or a coordinate', async (t) => {
  const w = await trips(t);
  w.duringRoute = async () => { w.visit.setPin(ELSEWHERE); };
  await w.start();
  w.duringRoute = null;
  await w.ensure();
  await w.start();
  await w.end(180);
  w.jiraFails = (call) => (call.startsWith('POST') ? 400 : null);
  await w.end(20);
  assert.ok(w.logs.length > 0);
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
  assert.equal(APP.length > 0 && config.DISPATCH_PERMISSIONS.length, 2);
});
