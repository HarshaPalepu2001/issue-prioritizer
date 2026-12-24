// After End trip on a visit under the two-map check: the technician's own
// reading is shown as the last known arrival, apart from the visit's pin,
// which dispatch goes on measuring from. Through the real files, on one
// fake Jira and storage (test/trip-fixture.js): the visit's panel, the
// queue and manager pages, and the Auditor. No real place or person here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CREATED_BEFORE, DISPATCHER, HERE, NOW } from './pin-fixture.js';
import { APPROXIMATE, ELSEWHERE, falls, IN_PROGRESS, OTHER, pass, recovers, SPACES, TECH, trips } from './trip-fixture.js';
import { northOf } from './visit-fixtures.js';
import { arrivalView, positionForIssue } from '../src/lib/mobile-trips.js';
import { combineStatus, forDispatcher } from '../src/lib/technician-status.js';
import { buildPlan, withFreshPositions } from '../src/lib/dispatch-grid.js';
import { candidatesAnswer, needsAttentionAnswer } from '../src/lib/rovo-answers.js';
import { briefAnswer } from '../src/lib/rovo-decide.js';
import { nearestTechnician } from '../src/lib/distance.js';
import { arrivalWords, positionWords } from '../static/hello-world/src/pinWords.js';

const START = { operationId: 'start-1234567890' };
const END = { operationId: 'end-123456789012' };
const PLACES = /latitude|longitude|12\.[4-9]\d|77\.[4-9]\d/;

/** The technician logged in an hour before. */
const onDuty = (w, duty = {}) => w.storage.data.set(`techduty:${TECH}`, {
  value: { accountId: TECH, displayName: 'Technician', onDuty: true, dayStartedAt: new Date(NOW - 3_600_000).toISOString(), ...duty }, expiresAt: Infinity
});
/** A visit driven to and ended `metres` from its pin, on the technician's phone. */
async function arrived(t, { metres = 180, ...options } = {}) {
  const w = await trips(t, { maps: APPROXIMATE, ...options });
  onDuty(w);
  const started = await w.phone('start', { ...START, reading: w.reading(5000) });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  w.tripId = started.body.trip.id;
  t.mock.timers.tick(20 * 60_000);
  w.endReading = w.reading(metres);
  w.endedAt = new Date(Date.now()).toISOString();
  const ended = await w.phone('end', { ...END, tripId: w.tripId, reading: w.endReading });
  assert.equal(ended.status, 200, JSON.stringify(ended.body));
  return w;
}
const savedTrip = (w) => structuredClone(w.storage.data.get(`mobiletrip:${TECH}`).value);
const issueOf = (w) => ({ key: 'FV-1', fields: { project: { id: '11924' }, assignee: { accountId: w.visit.assignee }, status: { id: w.visit.statusId } } });
const mine = async (w) => (await w.team()).find((one) => one.accountId === TECH);

test('180 m from an approximate pin: the arrival is where they were, the next estimate starts from the pin', async (t) => {
  const w = await arrived(t);
  const trip = savedTrip(w);
  const { endReading } = w;
  const frozenPoint = w.frozen().destination.point;

  const arrival = arrivalView(trip.endCapture);
  assert.equal(arrival.kind, 'arrival');
  assert.equal(arrival.latitude, endReading.latitude);
  assert.deepEqual(arrival, { kind: 'arrival', recordedAt: w.endedAt, accuracy: 10, latitude: endReading.latitude, longitude: endReading.longitude });

  const dispatchOrigin = positionForIssue(trip, issueOf(w), { projectId: '11924', canManage: true });
  assert.equal(dispatchOrigin.latitude, frozenPoint.latitude);
  assert.deepEqual([dispatchOrigin.kind, dispatchOrigin.accuracy, dispatchOrigin.isApproximate], ['site', null, true]);
  assert.deepEqual(dispatchOrigin.arrival, arrival);
});

test('the queue page shows the arrival with its time and accuracy, and measures from the pin, saying so', async (t) => {
  const w = await arrived(t);
  const technician = await mine(w);
  assert.deepEqual([technician.latitude, technician.positionKind, technician.positionApproximate], [HERE.latitude, 'site', true]);
  const words = positionWords(technician, () => '9:20 AM');
  assert.deepEqual([words.latitude, words.button], [w.endReading.latitude, 'View arrival · ±10 m']);
  assert.equal(words.note, 'Last known arrival 9:20 AM. Distances start from the approximate pin.');

  const next = northOf(HERE, 2000);
  const nearest = nearestTechnician({ ...next }, [technician]);
  assert.equal(nearest.distanceKm, nearestTechnician({ ...next }, [{ ...technician, ...HERE }]).distanceKm);
  assert.equal(nearest.positionApproximate, true);
});

test('the manager page and Rovo measure from the pin, mark it approximate, and get no position', async (t) => {
  const w = await arrived(t);
  t.mock.timers.tick(3 * 3_600_000);
  const technicians = withFreshPositions(await w.team(), Date.now());
  const waiting = [{ key: 'FV-2', statusId: '1', summary: 'Next', address: 'x', created: new Date(NOW).toISOString(), siteCoordinates: northOf(HERE, 2000), sitePrecision: 'exact' }];
  const plan = buildPlan({ waiting, technicians });
  const [option] = plan.waiting[0].options;
  assert.deepEqual([option.accountId, option.fromApproximate, option.seenAt], [TECH, true, w.endedAt], 'an arrival does not go stale: they are where the visit is');
  assert.deepEqual(option.km, buildPlan({ waiting, technicians: technicians.map((one) => ({ ...one, ...HERE })) }).waiting[0].options[0].km);

  const grid = { plan, space: { id: '11924', key: 'FV' }, reachKm: 15 };
  const candidates = candidatesAnswer(grid, 'FV-2');
  assert.equal(candidates.technicians[0].measuredBy, 'road estimate, from the approximate pin of their last visit');
  const byRoad = { waiting: plan.waiting.map((row) => ({ ...row, options: row.options.map((one) => ({ ...one, byRoad: true })) })) };
  const brief = briefAnswer({ space: { key: 'FV' }, plan: byRoad });
  assert.equal(brief.visits[0].candidates[0].measuredBy, 'Ola Maps road route, asked just now, from the approximate pin of their last visit');
  assert.equal(brief.visits[0].candidates[0].fromApproximate, true);
  for (const said of [plan, candidates, needsAttentionAnswer(grid), brief]) assert.doesNotMatch(JSON.stringify(said), PLACES);
});

test('the visit\'s panel: the arrival with its distance from the pin, and no other position', async (t) => {
  const w = await arrived(t);
  const trip = await w.panel();
  assert.deepEqual([trip.phase, trip.fresh, trip.latest], ['ended', false, null], 'nothing on it can pass for a live position');
  assert.deepEqual(trip.arrival, arrivalView(savedTrip(w).endCapture));
  assert.deepEqual([trip.arrivalDistanceM, trip.isApproximate], [180, true]);
  for (const secret of ['endCapture', 'startCapture', 'deviceId']) assert.ok(!(secret in trip), secret);
  assert.equal(arrivalWords(trip), '180 m from the approximate pin. The 50 m rule did not apply.');

  const exact = await arrived(t, { maps: undefined, metres: 20 });
  const near = await exact.panel();
  assert.deepEqual([near.arrivalDistanceM, near.isApproximate], [20, false]);
  assert.equal(arrivalWords(near), '20 m from the customer pin.');
  assert.equal((await mine(exact)).positionApproximate, undefined);
});

test('a lost End reply: the saved reading and the pin\'s precision come back, never the pin as the arrival', async (t) => {
  const w = await trips(t, { maps: APPROXIMATE });
  onDuty(w);
  const { body: { trip: { id: tripId } } } = await w.phone('start', { ...START, reading: w.reading(5000) });
  const first = w.reading(180);
  falls(w, { does: true });
  assert.equal((await pass(t, w.phone('end', { ...END, tripId, reading: first }))).status, 503);
  recovers(w);
  assert.equal(w.visit.statusId, IN_PROGRESS);
  t.mock.timers.tick(60_000);
  const settled = await w.phone('end', { ...END, tripId, reading: w.reading(3) });
  assert.deepEqual([settled.status, settled.body.capture.reconciled, settled.body.capture.pinState], [200, true, 'approximate']);

  const { arrival, isApproximate, arrivalDistanceM } = await w.panel();
  assert.deepEqual([arrival.latitude, isApproximate, arrivalDistanceM], [first.latitude, true, 180]);
  assert.notEqual(arrival.latitude, HERE.latitude);
  assert.equal(Date.parse(arrival.recordedAt), Date.parse(w.frozen().readings.end.capturedAt), 'when they arrived, not when it was settled');
});

test('given to someone else, hidden, or not for this viewer: no arrival anywhere', async (t) => {
  const w = await arrived(t);
  w.visit.assignee = OTHER;
  const reassigned = await w.panel();
  assert.deepEqual([reassigned.arrival, reassigned.latest], [null, null]);
  assert.deepEqual([(await mine(w)).latitude, (await mine(w)).arrival], [null, undefined]);

  w.visit.assignee = TECH;
  assert.ok((await w.panel()).arrival, 'theirs again');
  w.visit.isHidden = true;
  await assert.rejects(w.panel(), /did not allow access/);
  assert.deepEqual([(await mine(w)).latitude, (await mine(w)).arrival], [null, undefined]);

  w.visit.isHidden = false;
  w.viewer = { accountId: 'reader', accountType: 'atlassian', may: ['BROWSE_PROJECTS'] };
  await assert.rejects(w.panel(), /Manager access/);
  assert.deepEqual([(await mine(w)).latitude, (await mine(w)).arrival], [null, undefined]);
});

test('off duty, or an arrival from before today\'s start: hidden from the lists', async (t) => {
  const w = await arrived(t);
  assert.ok((await mine(w)).arrival);
  onDuty(w, { onDuty: false, dayEndedAt: new Date(Date.now()).toISOString() });
  assert.deepEqual([(await mine(w)).latitude, (await mine(w)).arrival, (await mine(w)).positionApproximate], [null, undefined, undefined]);
  t.mock.timers.tick(12 * 3_600_000);
  onDuty(w, { dayStartedAt: new Date(Date.now()).toISOString() });
  assert.deepEqual([(await mine(w)).latitude, (await mine(w)).arrival], [null, undefined]);

  const position = { ...HERE, accuracy: null, recordedAt: 'x', receivedAt: 'x', kind: 'site', isApproximate: true, arrival: { kind: 'arrival', ...HERE } };
  const status = combineStatus({ accountId: TECH, duty: { onDuty: true, dayStartedAt: 'a' }, position });
  assert.ok(status.arrival);
  const hidden = forDispatcher({ ...status, onDuty: false });
  assert.deepEqual([hidden.latitude, hidden.arrival, hidden.positionApproximate], [null, undefined, undefined]);
});

test('nothing is recorded or shown after End trip', async (t) => {
  const w = await arrived(t);
  const before = savedTrip(w);
  t.mock.timers.tick(60_000);
  const late = await w.phone('points', { tripId: w.tripId, points: [{ ...w.reading(900), sequence: 1 }] });
  assert.deepEqual([late.body.saved, late.body.discarded], [0, 1]);
  const after = savedTrip(w);
  assert.deepEqual([after.phase, after.latest, after.endCapture], ['ended', before.latest, before.endCapture]);
  assert.equal((await w.panel()).fresh, false);
});

test('without the saved reading there is no arrival, and the pin does not stand in for it', () => {
  const site = { ...HERE };
  const point = { ...northOf(HERE, 180), accuracy: 10, recordedAt: '2026-12-29T09:20:00.000Z' };
  assert.ok(arrivalView({ pinState: 'approximate', site, point }));
  for (const missing of [null, undefined, {}, { pinState: 'exact', site }, { pinState: 'exact', site, point: {} }, { pinState: 'exact', point: { ...point, latitude: null } },
    { pinState: 'exact', point: { ...point, recordedAt: null } }, { pinState: 'exact', point: { ...point, accuracy: undefined } }]) {
    assert.equal(arrivalView(missing), null, JSON.stringify(missing));
  }
});

test('an older visit: panel, lists and origin exactly as they were, also after a lost reply', async (t) => {
  for (const options of [{ visit: { created: CREATED_BEFORE, coordinates: '12.500000, 77.500000' }, isReady: false }, { visit: { coordinates: '12.500000, 77.500000' }, isReady: false, rollout: {} }]) {
    const w = await arrived(t, { metres: 20, ...options });
    const trip = await w.panel();
    assert.deepEqual([trip.phase, trip.latest.latitude], ['ended', w.endReading.latitude]);
    for (const key of ['arrival', 'arrivalDistanceM', 'isApproximate']) assert.ok(!(key in trip), key);
    const technician = await mine(w);
    assert.deepEqual([technician.latitude, technician.positionKind], [HERE.latitude, 'site']);
    for (const key of ['arrival', 'positionApproximate']) assert.ok(!(key in technician), key);
    const { site, point, ...capture } = savedTrip(w).endCapture;
    assert.equal(point, undefined);
    // The recovery of an older visit's lost reply also saves a reading.
    assert.equal(arrivalView({ ...capture, site, point: { ...HERE, accuracy: 5, recordedAt: w.endedAt } }), null);
    const trail = await w.trail();
    assert.ok(!('arrivalCheck' in trail));
    // What End trip judged the pin to be, from the reading it saved.
    assert.equal(typeof capture.siteExact, 'boolean');
    assert.equal(trail.trip.arrivalPin, capture.siteExact ? 'exact' : 'approximate');
    assert.doesNotMatch(trail.exceptions.join(), /Arrived/);
  }
});

// ── The Auditor ───────────────────────────────────────────────────────────

const NOT_RECORDED = { precision: null, setByPerson: null, limitApplied: null, distanceM: null, gpsAccuracyM: null, limitM: 50 };

test('the Auditor: 180 m on an approximate pin is said with the rule that did not apply', async (t) => {
  const w = await arrived(t);
  const trail = await w.trail();
  assert.equal(trail.error, undefined, trail.error);
  assert.deepEqual(trail.arrivalCheck, { precision: 'approximate', setByPerson: false, limitApplied: false, distanceM: 180, gpsAccuracyM: 10, limitM: 50 });
  assert.equal(trail.trip.arrivalDistanceFromCustomerM, 180);
  assert.ok(!('arrivalPin' in trail.trip), 'arrivalCheck already says it');
  assert.doesNotMatch(trail.exceptions.join(), /180 m|Arrived/, 'no exception');
  assert.doesNotMatch(JSON.stringify(trail), PLACES);
});

test('the Auditor: exact pins, set by the maps or by a person, and refused taps', async (t) => {
  const w = await trips(t, { timeZone: 'Asia/Kolkata' });
  await w.start();
  assert.deepEqual((await w.trail()).arrivalCheck, { precision: 'exact', setByPerson: false, limitApplied: true, distanceM: null, gpsAccuracyM: null, limitM: 50 }, 'on the way');
  assert.equal((await w.end(180)).status, 409);
  const refused = await w.trail();
  assert.deepEqual([refused.arrivalCheck.distanceM, refused.refusedTripTaps.latest[0].failedChecks, refused.refusedTripTaps.latest[0].distanceFromSiteM], [null, ['too-far'], 180]);
  // The finished list, in the site's own time.
  const { at } = refused.refusedTripTaps.latest[0];
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: refused.timeZone }).format(new Date(at));
  assert.ok(refused.exceptions.some((line) => line.startsWith('End trip tap refused on ') && line.endsWith(`, ${clock}: too far from the customer's pin (180 m away).`)), refused.exceptions.join());
  await w.end(20);
  assert.deepEqual((await w.trail()).arrivalCheck, { precision: 'exact', setByPerson: false, limitApplied: true, distanceM: 20, gpsAccuracyM: 10, limitM: 50 });

  const byHand = await trips(t, { maps: APPROXIMATE });
  await byHand.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: byHand.record().revision, coordinates: '12.500000, 77.500000' });
  await byHand.start();
  await byHand.end(20);
  const { precision, setByPerson, limitApplied } = (await byHand.trail()).arrivalCheck;
  assert.deepEqual([precision, setByPerson, limitApplied], ['exact', true, true]);
  assert.doesNotMatch(JSON.stringify(await byHand.trail()), PLACES);
});

test('the Auditor: missing or foreign evidence is "not recorded", never a guess', async (t) => {
  const w = await arrived(t);
  assert.equal((await (await trips(t)).trail()).arrivalCheck, null, 'the trip has not started: nothing to say yet');

  const { value } = w.storage.data.get('pintrip:10001');
  const put = (trip) => w.storage.data.set('pintrip:10001', { value: trip, expiresAt: Infinity });
  w.storage.data.delete('pintrip:10001');
  assert.deepEqual((await w.trail()).arrivalCheck, NOT_RECORDED);
  put({ ...value, startedAt: value.startedAt - 3_600_000 });
  assert.deepEqual((await w.trail()).arrivalCheck, NOT_RECORDED, 'of an earlier trip');
  put(value);
  assert.equal((await w.trail()).arrivalCheck.precision, 'approximate');

  w.storage.fail = (op, key) => (key.startsWith('pintrip:') ? new Error(`storage said ${ELSEWHERE}`) : null);
  w.logs.length = 0;
  const unreadable = await w.trail();
  assert.deepEqual(unreadable.arrivalCheck, { ...NOT_RECORDED, error: 'Field Trip could not read how this arrival was checked. Ask again in a moment.' });
  assert.equal(unreadable.visit.key, 'FV-1', 'the rest of the trail still answers');
  assert.doesNotMatch(w.logs.join(' '), /12\.7/);
});

test('the Auditor asks Jira as the person, and storage only for what Jira does not hold', async (t) => {
  const w = await arrived(t);
  w.costs();
  await w.trail();
  const { storage, maps, jira } = w.costs();
  assert.deepEqual([storage, maps, jira], [{ 'get pin': 1, 'get pintrip': 1 }, 0, 8], 'its SLA list is the eighth');
  w.visit.isHidden = true;
  w.costs();
  const hidden = await w.trail();
  assert.match(hidden.error, /can't see it/);
  assert.deepEqual(w.costs().storage, {});

  const off = await trips(t, { rollout: {}, isReady: false });
  off.costs();
  await off.trail();
  assert.deepEqual(off.costs().storage, {}, 'the rollout is off: nothing more than before');
});

test('Rovo assigns in the region of the pin, not of what someone typed into Jira', async (t) => {
  const spaces = structuredClone(SPACES);
  spaces['11924'].visit.regions = { field: 'customfield_19999', centres: [{ name: 'Of the pin', ...HERE }, { name: 'Of the field', latitude: 12.7, longitude: 77.7 }] };
  const w = await trips(t, { spaces });
  w.visit.setPin(ELSEWHERE);
  assert.equal((await w.assign()).ok, true);
  assert.deepEqual(w.assigned, [['FV-1', TECH, 'Of the pin']]);

  const unlocated = await trips(t, { spaces, isReady: false, visit: { coordinates: ELSEWHERE } });
  await unlocated.assign();
  assert.deepEqual(unlocated.assigned, [['FV-1', TECH, null]], 'nobody has verified it yet: no region is guessed');

  const older = await trips(t, { spaces, isReady: false, visit: { created: CREATED_BEFORE, coordinates: ELSEWHERE } });
  await older.assign();
  assert.deepEqual(older.assigned, [['FV-1', TECH, 'Of the field']]);
});
