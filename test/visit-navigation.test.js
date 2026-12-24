// Where Navigate goes on a visit under the two-map check: GET
// /api/jobs/:key/navigation (src/navigation.js) through the real pin and trip
// files, on the fake Jira and storage of test/trip-fixture.js; and what a page
// from before it is sent. Nothing here is a real place or person.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CREATED_BEFORE, DISPATCHER, EN_ROUTE, FV, HERE, ONE_SEARCH } from './pin-fixture.js';
import { APPROXIMATE, ELSEWHERE, F, IN_PROGRESS, navigation, OTHER, pass, PRIVATE, SPACES, TECH } from './trip-fixture.js';
import { NOT_YOUR_JOB } from '../src/lib/http.js';
import { jobsForPage } from '../src/lib/directions.js';

const EDITED = 'Demo Heights, 9 Trial Road, Mock Layout, Testpur, Karnataka 560999';

const refused = ({ status, body }) => [status, body.code];
const isSafe = (w, answer) => {
  assert.equal(typeof answer.body.error, 'string');
  assert.deepEqual(Object.keys(answer.body).filter((key) => !['error', 'code', 'retryable'].includes(key)), []);
  assert.doesNotMatch(JSON.stringify(answer.body), PRIVATE);
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
};

test('before Start trip: the address of this request, nothing else, for an exact and an approximate pin', async (t) => {
  for (const maps of [undefined, APPROXIMATE]) {
    const w = await navigation(t, maps ? { maps } : {});
    const answer = await w.navigate();
    assert.deepEqual(answer, { status: 200, body: { revision: w.record().revision, kind: 'address', value: ONE_SEARCH } });
    const { jira, maps: calls, storage } = w.costs();
    assert.deepEqual([w.ownReads.length, jira, calls, storage], [1, 1, 0, { 'get pin': 1 }], 'one read as the technician, one as the app');
  }
});

test('a customer\'s own address on file is never asked for, and never changes the answer', async (t) => {
  const w = await navigation(t);
  const guest = await w.navigate();
  w.visit.fields.reporter = { displayName: 'Known customer', address: EDITED };
  w.visit.fields.customfield_99999 = EDITED;
  assert.deepEqual(await w.navigate(), guest);
  const asked = new Set(w.ownReads.flat());
  assert.deepEqual([...asked].filter((id) => !['project', 'assignee', 'status', 'created'].includes(id)), [F.tripStartedAt]);
});

test('a pin a dispatcher confirmed sends its coordinates, until the address is edited', async (t) => {
  const w = await navigation(t);
  await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: ELSEWHERE });
  assert.deepEqual((await w.navigate()).body, { revision: w.record().revision, kind: 'manual', value: ELSEWHERE });
  t.mock.timers.tick(1000);
  w.visit.edit(EDITED);
  assert.deepEqual(refused(await w.navigate()), [409, 'PIN_CHANGED']);
});

for (const [name, change, code] of [
  ['is edited', (w) => w.visit.edit(EDITED), 'PIN_CHANGED'],
  ['is edited and put back', (w) => { w.visit.edit(EDITED); w.visit.edit(ONE_SEARCH); }, 'PIN_CHANGED'],
  ['is cleared', (w) => w.visit.edit(''), 'PIN_CHANGED'],
  ['stays but someone types over the pin', (w) => w.visit.setPin(ELSEWHERE), 'PIN_CHANGED'],
  ['stays but someone empties the pin', (w) => w.visit.setPin(''), 'PIN_CHANGED']
]) {
  test(`before any event arrives, the address ${name}: no directions, and the job list hears of it`, async (t) => {
    const w = await navigation(t);
    t.mock.timers.tick(1000);
    change(w);
    const answer = await w.navigate();
    assert.deepEqual(refused(answer), [409, code]);
    isSafe(w, answer);
    assert.deepEqual(w.healed, [['FV-1', { isAddressEdit: true }]]);
  });
}

test('a pin without a known author requires a Jira edit, however often Navigate is tapped', async (t) => {
  const w = await navigation(t);
  t.mock.timers.tick(1000);
  w.visit.setPin(ELSEWHERE, { by: null });
  assert.deepEqual(refused(await pass(t, w.navigate())), [409, 'PIN_CHANGED']);
  for (let i = 0; i < 2; i++) {
    const answer = await w.navigate();
    assert.deepEqual(refused(answer), [409, 'PIN_NOT_READY']);
    assert.match(answer.body.error, /Edit Site Coordinates/);
    isSafe(w, answer);
  }
  assert.equal(w.healed.length, 1);
});

test('a card older than the pin is read again behind the answer, so the next tap matches it', async (t) => {
  const w = await navigation(t);
  w.card = { revision: '13631-1' };
  const stale = await w.navigate();
  assert.equal(stale.body.revision, w.record().revision, 'the page compares, and asks for another tap');
  assert.equal(w.healed.length, 1);

  w.card = { revision: null, canNavigate: false }; // kept from before the pin was known
  await w.navigate();
  assert.equal(w.healed.length, 2);

  w.card = null; // no longer in the cache: the list itself sees to it
  await w.navigate();
  w.card = { revision: '13631-1' };
  await w.start();
  assert.equal((await w.navigate()).status, 200);
  assert.equal(w.healed.length, 3, 'also during a trip');

  w.cardFails = new Error(ONE_SEARCH);
  assert.equal((await w.navigate()).status, 200, 'the card is not what the answer depends on');
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
});

test('an address that is being checked, or that no map knows, says why and goes nowhere', async (t) => {
  const w = await navigation(t, { isReady: false });
  await w.ensure();
  const pending = await w.navigate();
  assert.deepEqual([...refused(pending), pending.body.error], [409, 'PIN_NOT_READY', 'Checking the customer address…']);
  isSafe(w, pending);
  assert.deepEqual(w.healed, []);

  w.card = { revision: w.record().revision, canNavigate: true };
  await w.navigate();
  assert.equal(w.healed.length, 1, 'a card that offers Navigate all the same is read again');

  const lost = await navigation(t, { maps: { geoapify: [], ola: [] } });
  const answer = await lost.navigate();
  assert.deepEqual(refused(answer), [409, 'PIN_NOT_READY']);
  isSafe(lost, answer);
});

test('only the assigned technician who can see the visit is answered', async (t) => {
  const w = await navigation(t);
  for (const change of [() => { w.visit.assignee = OTHER; }, () => { w.visit.assignee = null; }, () => { w.visit.assignee = TECH; w.isVisible = false; }, () => { w.isVisible = true; w.projectId = '99999'; }]) {
    change();
    w.reset();
    const answer = await w.navigate();
    assert.deepEqual(refused(answer), [404, 'NOT_YOUR_JOB']);
    isSafe(w, answer);
    assert.deepEqual([w.jiraCalls.length, w.costs().storage], [0, {}], 'nothing is read as the app for someone who may not know');
  }
});

test('reassigned between the two reads of one tap: refused', async (t) => {
  const w = await navigation(t);
  w.meanwhile = () => { w.visit.assignee = OTHER; };
  assert.deepEqual(refused(await w.navigate()), [404, 'NOT_YOUR_JOB']);
});

test('started on another device between the two reads of one tap: tap again', async (t) => {
  const w = await navigation(t);
  w.meanwhile = async () => { w.meanwhile = null; await w.start(); };
  assert.deepEqual(refused(await w.navigate()), [409, 'PIN_CHANGED']);
  assert.equal((await w.navigate()).body.value, ONE_SEARCH);
});

test('from Start trip on, and after End trip, the frozen destination answers whatever Jira says now', async (t) => {
  for (const manual of [false, true]) {
    const w = await navigation(t);
    if (manual) await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: ELSEWHERE });
    const before = await w.navigate();
    assert.equal((await w.start()).status, 200);
    t.mock.timers.tick(1000);
    w.visit.edit(EDITED);
    w.visit.setPin('12.900000, 77.900000');
    w.costs();
    w.ownReads.length = 0;
    assert.equal(w.visit.statusId, EN_ROUTE);
    assert.deepEqual(await w.navigate(), before, 'the same revision, so the card still matches');
    const { jira, storage } = w.costs();
    assert.deepEqual([w.ownReads.length, jira, storage], [1, 0, { 'get pin': 1, 'get pintrip': 1 }]);
    w.visit.moveTo(IN_PROGRESS);
    assert.deepEqual(await w.navigate(), before);
    assert.deepEqual(w.healed, []);
  }
});

test('a started visit without its trip record, or with one of another trip or technician, gets no directions', async (t) => {
  for (const change of [
    (w) => w.storage.data.delete('pintrip:10001'),
    (w) => { w.visit.fields[F.tripStartedAt] = '2026-12-29T07:00:00.000+0000'; },
    (w) => { w.visit.fields[F.tripStartedAt] = null; },
    (w) => { w.storage.data.get('pintrip:10001').value.accountId = OTHER; }
  ]) {
    const w = await navigation(t);
    await w.start();
    change(w);
    const answer = await w.navigate();
    assert.deepEqual(refused(answer), [409, 'NO_TRIP_RECORD']);
    isSafe(w, answer);
  }
});

test('older visits, plain jobs and a deployment with the rollout off have their own link', async (t) => {
  const older = await navigation(t, { visit: { created: CREATED_BEFORE } });
  const off = await navigation(t, { rollout: {} });
  for (const w of [older, off]) {
    const answer = await w.navigate();
    assert.deepEqual(refused(answer), [409, 'NAVIGATION_NOT_APPLICABLE']);
    isSafe(w, answer);
  }
  const plain = await navigation(t);
  plain.projectId = '11920';
  assert.deepEqual(refused(await plain.navigate()), [409, 'NAVIGATION_NOT_APPLICABLE']);
});

test('storage or Jira that does not answer: try again, with nothing of what went wrong in it', async (t) => {
  for (const fail of [
    (w) => { w.storage.fail = (op, key) => (key.startsWith('pin:') ? new Error(`storage said ${ONE_SEARCH}`) : null); },
    (w) => { w.jiraDown = true; },
    (w) => { w.jiraFails = () => 500; },
    (w) => { w.ownReadFails = Object.assign(new Error(`Jira 502 ${ONE_SEARCH}`), { status: 502, details: ONE_SEARCH }); }
  ]) {
    const w = await navigation(t);
    fail(w);
    const answer = await pass(t, w.navigate());
    assert.deepEqual([...refused(answer), answer.body.retryable], [503, 'NAVIGATION_UNAVAILABLE', true]);
    isSafe(w, answer);
    assert.ok(w.logs.length > 0);
  }
  const started = await navigation(t);
  await started.start();
  started.storage.fail = (op, key) => (key.startsWith('pintrip:') ? new Error(ONE_SEARCH) : null);
  assert.deepEqual(refused(await started.navigate()), [503, 'NAVIGATION_UNAVAILABLE']);
});

test('an expired sign-in and a busy Jira keep their own answers', async (t) => {
  const w = await navigation(t);
  for (const error of [Object.assign(new Error('gone'), { needsSignIn: true }), Object.assign(new Error('slow down'), { status: 429 })]) {
    w.ownReadFails = error;
    await assert.rejects(w.navigate(), (thrown) => thrown === error);
  }
});

test('a visit whose creation time Jira does not give has no known rules: no directions', async (t) => {
  const w = await navigation(t, { isReady: false, visit: { created: null } });
  assert.deepEqual(refused(await w.navigate()), [503, 'NAVIGATION_UNAVAILABLE']);
});

// ── A page from before `nav=2` ────────────────────────────────────────────

const legacy = { key: 'FV-1', summary: 'Older', address: ONE_SEARCH, visit: true, trip: { action: 'start' }, ...HERE };
const plain = { key: 'DIST-1', summary: 'Plain', address: ONE_SEARCH, visit: false, trip: null, ...HERE };
const waiting = { key: 'FV-2', summary: 'New', address: ONE_SEARCH, customer: { displayName: 'Someone' }, pinPolicy: 'v2', revision: '1-1', source: 'ola', canNavigate: true, isUnderWay: false, visit: true, trip: { action: 'start' }, locationPrecision: 'exact', locationStatus: 'Geocoded', ...HERE };
const enRoute = { ...waiting, key: 'FV-3', isUnderWay: true, trip: { action: 'end', maxAccuracyM: 50, arrivalRadiusM: 50 }, tripStartedAt: '2026-12-29T09:00:00.000+0000' };
const onSite = { ...enRoute, key: 'FV-4', trip: null };

test('a page that says nav=2 gets every row as it is', () => {
  const jobs = [legacy, waiting, plain, enRoute];
  const view = jobsForPage(jobs, { isCurrent: true });
  assert.deepEqual(view.jobs, jobs);
  assert.deepEqual(view.rows(jobs), jobs);
});

test('an older page keeps its own jobs as they are, and sees that a new visit needs a newer page', () => {
  const view = jobsForPage([legacy, waiting, plain], { isCurrent: false });
  assert.deepEqual(view.jobs, [legacy, plain], 'nothing is planned or routed for a row it cannot use');
  const rows = view.rows([plain, legacy]);
  assert.deepEqual(rows.slice(0, 2), [plain, legacy]);
  const [, , row] = rows;
  assert.equal(row.key, 'FV-2');
  assert.match(row.summary, /reload/i);
  assert.match(row.locationStatus, /Reload.*Android app/);
  assert.deepEqual([row.address, row.latitude, row.longitude, row.trip, row.slas], ['', null, null, null, []]);
  assert.doesNotMatch(JSON.stringify(row), /Sample|Someone|12\.5|77\.5/);
});

test('an older page can still end a trip it is on, without a coordinate to send to Google', () => {
  const view = jobsForPage([enRoute, onSite], { isCurrent: false });
  const rows = view.rows(view.jobs.map((job) => ({ ...job, committed: 'en-route', distanceKm: 3 })));
  assert.deepEqual(rows.map(({ key, visit, trip, tripStartedAt, committed, address }) => [key, visit, trip?.action, tripStartedAt, committed, address]),
    [['FV-3', true, 'end', enRoute.tripStartedAt, 'en-route', ONE_SEARCH], ['FV-4', true, undefined, enRoute.tripStartedAt, 'en-route', ONE_SEARCH]]);
  assert.deepEqual(rows.map(({ latitude, longitude, pinPolicy }) => [latitude, longitude, pinPolicy]), [[null, null, undefined], [null, null, undefined]]);
  assert.doesNotMatch(rows[0].locationStatus, /reload/i, 'never asks to reload during a trip');
});

test('an older page keeps the coordinates of a pin a person confirmed: they are what Google may have', () => {
  const [row] = jobsForPage([{ ...enRoute, source: 'manual' }], { isCurrent: false }).rows([{ ...enRoute, source: 'manual' }]);
  assert.deepEqual([row.latitude, row.longitude], [HERE.latitude, HERE.longitude]);
});
