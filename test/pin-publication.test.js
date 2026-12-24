// Publishing a pin to Jira and telling a verified correction from any other
// change of Site Coordinates, run through the real files with a fake Jira
// that keeps a history (test/pin-fixture.js). Nothing here is a real place.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGREE, APP, answered, ASSIGNED, BOT, CUSTOMER, DISPATCHER, empty, EN_ROUTE, fakeVisit, FV, indianMatch, NOW, ONE_SEARCH, pinWorld, SITE_SPACES,
  TECHNICIAN, temporary, THREE_SEARCHES
} from './pin-fixture.js';
import { LIMITS } from '../src/lib/pin-run.js';
import { MAX_PUT_BACKS, readManualPoint } from '../src/lib/pin-publish.js';
import { navigationTarget } from '../src/lib/visit-destination.js';

// Another text for the same made-up building, so the same map answers fit it.
const OTHER_ADDRESS = ONE_SEARCH;
const FOUND = '12.500000, 77.500000';
const HAND = '12.600000, 77.600000';
const SECOND = '12.700000, 77.700000';
const point = (text) => readManualPoint(text);
const PRIVATE = /Sample|Example Road|Demo|Testpur|560999|12\.[5-9]|77\.[5-9]/;

function world(t, options = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  return pinWorld({ clock: t.mock.timers, ...options });
}
const settle = async () => { for (let i = 0; i < 300; i++) await Promise.resolve(); };
async function pass(t, work) {
  let isDone = false;
  const end = () => { isDone = true; };
  work.then(end, end);
  for (let i = 0; i < 100 && !isDone; i++) { await settle(); if (!isDone) t.mock.timers.tick(250); }
  return work;
}
/** A visit whose pin has been found and published. */
async function published(t, options) {
  const w = world(t, options);
  await w.ensure();
  await w.drain();
  assert.equal(w.record().published, true);
  t.mock.timers.tick(1000);
  w.costs();
  w.writes.length = 0;
  w.refreshed.length = 0;
  return w;
}
/** What Jira's event about the visit does: the fresh ticket goes through the lookup. */
const event = (w, options) => w.ensure(w.visits[0], options);
const seen = (w) => w.pins.readDestination('10001');
const decided = (w, extra = {}) => ({ issueId: '10001', revision: w.record().revision, runId: w.record().run.id, ...extra });
const EXACT = { state: 'exact', source: 'ola', point: { latitude: 12.5000004, longitude: 77.4999996 }, reason: 'maps-agree', apartM: 4 };

// ── The normal way ────────────────────────────────────────────────────────

test('a found pin is written to Jira as the app, checked, and only then usable', async (t) => {
  const w = world(t);
  const during = [];
  w.slowJira = async (call) => { if (call.startsWith('PUT')) during.push([w.record().published, (await seen(w)).state]); };
  await w.ensure();
  w.costs();
  await w.drain();
  assert.deepEqual(during, [[false, 'pending']], 'the intent is stored before Jira is written');
  assert.deepEqual(w.writes, [{ by: APP, text: FOUND }]);
  const record = w.record();
  assert.deepEqual([record.state, record.source, record.published, record.hold], ['exact', 'geoapify', true, null]);
  assert.deepEqual((await seen(w)).point, { latitude: 12.5, longitude: 77.5 });
  assert.deepEqual(w.refreshed, ['FV-1'], 'the job list hears of it once the lock is free');
  assert.equal(w.storage.data.has(w.pins.pinLockKey('10001')), false);
});

test('the accepted point is the very value Jira holds', async (t) => {
  const w = world(t);
  await w.ensure();
  const shown = await w.pins.publishDestination(decided(w, { decision: EXACT }));
  assert.deepEqual(shown.point, { latitude: 12.5, longitude: 77.5 }, 'six decimals, as in the field');
  assert.deepEqual([w.visits[0].coordinates, shown.source], [FOUND, 'ola']);
});

test('publishing costs two Jira reads and one write, or one read when Jira already has it right', async (t) => {
  const w = world(t);
  await w.ensure();
  await w.getAppAccountId(); // read once per site, then kept
  w.costs();
  await w.pins.publishDestination(decided(w, { decision: EXACT }));
  assert.deepEqual(w.costs(), { maps: 0, jira: 3, events: 1, storage: { 'set pinlock': 1, 'get pin': 1, 'set pin': 2, 'delete pinlock': 1, 'query pinfact': 1, 'set pinfact': 1 } });

  const none = world(t, { maps: { geoapify: [empty()], ola: [empty()] } });
  await none.ensure();
  none.costs();
  await none.pins.publishDestination(decided(none, { decision: { state: 'unresolved', source: null, point: null, reason: 'no-match', apartM: null } }));
  assert.deepEqual(none.costs(), { maps: 0, jira: 1, events: 1, storage: { 'set pinlock': 1, 'get pin': 1, 'set pin': 1, 'delete pinlock': 1, 'query pinfact': 1, 'set pinfact': 1 } });
  assert.deepEqual([none.record().published, none.writes], [true, []]);
});

test('the app\'s own write coming back as an event changes nothing and asks Jira nothing', async (t) => {
  const w = await published(t);
  const before = w.record();
  for (let i = 0; i < 3; i++) await event(w);
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get pin': 3 } });
  assert.deepEqual(w.record(), before);
});

test('a list that is behind Jira costs a check, and does not take a good pin away', async (t) => {
  const w = await published(t);
  const behind = w.visits[0].ticket({ siteCoordinates: null, siteCoordinatesText: null });
  const [row] = await w.pins.withDestinations([behind], SITE_SPACES);
  assert.equal(row.destination.state, 'exact');
  assert.deepEqual(w.costs(), { maps: 0, jira: 1, events: 0, storage: { 'get pin': 2, 'set pinlock': 1, 'delete pinlock': 1 } });
  assert.deepEqual(w.writes, []);
});

// ── When a step fails ─────────────────────────────────────────────────────

test('Jira written, storage failing: blocked, then finished without asking a map again', async (t) => {
  const w = world(t);
  await w.ensure();
  let pins = 0;
  w.storage.fail = (name, key) => (name === 'set' && key === 'pin:10001' && w.visits[0].coordinates && ++pins ? new Error('down') : null);
  const [message] = w.events.splice(0);
  assert.ok((await w.deliver(message)).retryOptions);
  assert.equal(pins, 1);
  assert.equal(w.visits[0].coordinates, FOUND);
  assert.deepEqual([(await seen(w)).state, (await seen(w)).point], ['pending', null]);
  assert.equal(navigationTarget(await seen(w)), null);

  w.storage.fail = null;
  await w.deliver(message);
  assert.deepEqual([(await seen(w)).state, w.mapCalls.length, w.writes.length], ['exact', 2, 1]);
});

test('storage written, Jira failing: blocked, and a later read sends it on its way again, once', async (t) => {
  const w = world(t);
  await w.ensure();
  w.jiraFails = (call) => (call.startsWith('PUT') ? 503 : null);
  assert.ok((await pass(t, w.deliver(w.events.splice(0)[0]))).retryOptions);
  assert.deepEqual([w.record().state, w.record().published, (await seen(w)).state], ['exact', false, 'pending']);
  assert.equal(w.events.length, 0, 'not at once: Forge brings the event back itself');

  w.jiraFails = null;
  t.mock.timers.tick(LIMITS.graceMs + 1);
  await Promise.all([w.ensure(), w.ensure(), seen(w)]);
  assert.equal(w.events.length, 1);
  await w.drain();
  assert.deepEqual([(await seen(w)).state, w.mapCalls.length, w.visits[0].coordinates], ['exact', 2, FOUND]);
});

test('Jira written but its answer lost, or its check failing: finished later from what Jira holds', async (t) => {
  for (const wrong of ['answer', 'check']) {
    const w = world(t);
    await w.ensure();
    let reads = 0;
    if (wrong === 'answer') w.jiraLoses = (call) => call.startsWith('PUT');
    else w.jiraFails = (call) => (call === 'GET /rest/api/3/issue/10001' && ++reads > 1 ? 500 : null);
    const [message] = w.events.splice(0);
    assert.ok((await pass(t, w.deliver(message))).retryOptions, wrong);
    assert.equal((await seen(w)).state, 'pending', wrong);
    w.jiraLoses = null;
    w.jiraFails = null;
    await w.deliver(message);
    assert.deepEqual([(await seen(w)).state, w.writes.length, w.mapCalls.length], ['exact', 1, 2], wrong);
  }
});

test('Jira failing before anything is stored: the answers wait, no map is asked again', async (t) => {
  const w = world(t);
  await w.ensure();
  w.jiraDown = true;
  const [message] = w.events.splice(0);
  await pass(t, w.deliver(message));
  assert.equal(w.record().run.status, 'queued');
  w.jiraDown = false;
  await w.deliver(message);
  assert.deepEqual([(await seen(w)).state, w.mapCalls.length], ['exact', 2]);
});

test('a job list that cannot be refreshed does not undo the pin', async (t) => {
  const w = world(t);
  w.refreshJob = async () => { throw new Error(`no: ${THREE_SEARCHES}`); };
  await w.ensure();
  assert.equal(await w.deliver(w.events[0]), undefined);
  assert.equal((await seen(w)).state, 'exact');
  assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
});

test('a lookup that is over is not published twice, by a repeat or for another run', async (t) => {
  const w = await published(t);
  const other = { ...EXACT, point: { latitude: 13, longitude: 78 } };
  await w.pins.publishDestination(decided(w, { decision: other }));
  await w.pins.publishDestination(decided(w, { runId: 'other', decision: other }));
  await w.pins.publishDestination(decided(w, { revision: 'other', decision: other }));
  assert.deepEqual([w.writes, w.jiraCalls, w.visits[0].coordinates], [[], [], FOUND]);
});

// ── The address changes ───────────────────────────────────────────────────

test('a later address edit does not hide a manual edit beyond the latest history page', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.setPin(HAND, { by: TECHNICIAN });
  for (let i = 0; i < 105; i++) visit.note();
  visit.edit(OTHER_ADDRESS);
  const result = await event(w, { verify: true });
  assert.deepEqual([result.source, visit.coordinates, w.writes], ['manual', HAND, []]);
});

test('a manual edit followed by a human clear before either event is handled does not resurrect the edit', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.setPin(HAND);
  visit.setPin(null, { by: TECHNICIAN });
  visit.edit(OTHER_ADDRESS);
  await event(w, { verify: true });
  await w.drain();
  assert.deepEqual([w.record().source, visit.coordinates], ['geoapify', FOUND]);
});

test('automatic coordinates follow an address edit as Field Trip', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.edit(OTHER_ADDRESS);
  assert.equal((await event(w, { verify: true })).state, 'pending');
  assert.deepEqual([w.writes, visit.coordinates], [[{ by: APP, text: null }], null]);
  await w.drain();
  assert.deepEqual([visit.coordinates, w.record().source, w.record().manual], [FOUND, 'geoapify', null]);
  assert.deepEqual(w.writes.at(-1), { by: APP, text: FOUND });
});

test('native Jira coordinates win before, during and across repeated address edits', async (t) => {
  for (const timing of ['together', 'before', 'published']) {
    const w = await published(t);
    const [visit] = w.visits;
    const id = visit.setPin(HAND, { by: TECHNICIAN, address: timing === 'together' ? OTHER_ADDRESS : undefined });
    if (timing === 'published') await event(w);
    if (timing !== 'together') {
      t.mock.timers.tick(1000);
      visit.edit(OTHER_ADDRESS);
    }
    for (const address of [OTHER_ADDRESS, '', THREE_SEARCHES, OTHER_ADDRESS]) {
      if (visit.address !== address) {
        t.mock.timers.tick(1000);
        visit.edit(address);
      }
      await event(w, { verify: true });
      assert.deepEqual([w.record().source, w.record().manual?.by, w.record().manual?.changeId, visit.coordinates],
        ['manual', TECHNICIAN.accountId, id, HAND], timing);
      assert.deepEqual([w.writes, w.events], [[], []]);
    }
    visit.setPin(SECOND);
    assert.deepEqual((await event(w)).point, point(SECOND));
    assert.deepEqual([w.record().manual.by, w.writes], [DISPATCHER.accountId, []]);
  }
});

test('clearing a manual pin returns control to the current address lookup', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.setPin(HAND);
  await event(w);
  visit.edit(OTHER_ADDRESS);
  await event(w, { verify: true });
  visit.setPin(null, { by: TECHNICIAN });
  assert.equal((await event(w)).state, 'pending');
  assert.deepEqual([visit.coordinates, w.events.length, w.writes], [null, 1, []]);
  await w.drain();
  assert.deepEqual([w.record().address, w.record().source, visit.coordinates], [OTHER_ADDRESS, 'geoapify', FOUND]);
});

test('coordinates typed after the address changed, seen together: a correction of the new address', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.edit(OTHER_ADDRESS);
  t.mock.timers.tick(1000);
  visit.setPin(HAND);
  const now = await event(w, { verify: true });
  assert.deepEqual([now.state, now.source, now.point, now.address], ['exact', 'manual', point(HAND), OTHER_ADDRESS]);
  assert.deepEqual([visit.coordinates, w.events.length, w.writes], [HAND, 0, []], 'no lookup is needed any more');
});

test('an address edited while its old pin is being published: the old pin never becomes usable', async (t) => {
  for (const moment of ['before the check', 'after the write']) {
    const w = world(t);
    const [visit] = w.visits;
    await w.ensure();
    const [message] = w.events.splice(0);
    let isEdited = false;
    w.slowJira = async (call) => {
      if (isEdited || !(moment === 'before the check' ? call === 'GET /rest/api/3/issue/10001' : call.startsWith('PUT'))) return;
      isEdited = true;
      t.mock.timers.tick(1000);
      visit.edit(OTHER_ADDRESS);
    };
    await pass(t, w.deliver(message));
    w.slowJira = null;
    assert.equal(isEdited, true);
    assert.equal(navigationTarget(await seen(w)), null, moment);
    await event(w, { verify: true });
    assert.deepEqual([w.record().address, w.record().state, visit.coordinates], [OTHER_ADDRESS, 'pending', null], moment);
    await w.drain();
    assert.deepEqual([(await seen(w)).state, (await seen(w)).address], ['exact', OTHER_ADDRESS]);
  }
});

test('an address change the worker sees first opens its own lookup', async (t) => {
  const w = world(t);
  await w.ensure();
  const lookup = w.lookup;
  w.lookup = async (...args) => {
    if (w.visits[0].address !== OTHER_ADDRESS) { t.mock.timers.tick(1000); w.visits[0].edit(OTHER_ADDRESS); }
    return lookup(...args);
  };
  await w.deliver(w.events.shift());
  assert.deepEqual([w.record().address, w.record().state, w.events.length], [OTHER_ADDRESS, 'pending', 1]);
  assert.equal(w.visits[0].coordinates, null);
});

test('the old pin that could not be cleared is cleared by the next read', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.edit(OTHER_ADDRESS);
  w.jiraFails = (call) => (call.startsWith('PUT') ? 500 : null);
  assert.equal((await event(w, { verify: true })).state, 'pending');
  assert.deepEqual([visit.coordinates, w.events.length], [FOUND, 1], 'the lookup goes on all the same');
  w.jiraFails = null;
  assert.equal((await event(w)).state, 'pending');
  assert.equal(visit.coordinates, null);
});

test('a cloned visit does not turn copied fields into a manual pin or a departure', async (t) => {
  for (const started of [false, true]) {
    const visit = fakeVisit({ coordinates: HAND });
    visit.fields.creator = { accountId: TECHNICIAN.accountId, accountType: 'atlassian' };
    if (started) visit.fields[FV.visit.fields.tripStartedAt] = new Date(Date.parse(visit.created) - 60000).toISOString();
    const w = world(t, { visits: [visit] });
    await w.ensure();
    await w.drain();
    assert.deepEqual([w.record().source, w.record().manual, visit.coordinates], ['geoapify', null, FOUND]);
  }
});

test('an initial value with no evidence of a human author stays automatic', async (t) => {
  const w = world(t, { visits: [fakeVisit({ coordinates: HAND })] });
  assert.equal((await w.ensure()).point, null);
  assert.equal(w.visits[0].coordinates, null);
  await w.drain();
  assert.equal(w.visits[0].coordinates, FOUND);
});

// ── Start trip ────────────────────────────────────────────────────────────

test('returning to Assigned does not reopen pin edits after the first En Route', async (t) => {
  const w = await published(t);
  const [visit] = w.visits;
  visit.moveTo(EN_ROUTE);
  visit.moveTo(ASSIGNED);
  visit.setPin(HAND);
  const before = w.record();
  await event(w, { verify: true });
  assert.deepEqual([w.record(), w.writes], [before, []]);
});

test('a stale worker cannot move the destination when Jira has both an address edit and En Route', async (t) => {
  const w = world(t);
  await w.ensure();
  const [visit] = w.visits;
  const revision = w.record().revision;
  visit.setPin(HAND);
  visit.moveTo(EN_ROUTE);
  visit.edit(OTHER_ADDRESS);
  await w.pins.publishDestination(decided(w, { decision: EXACT }));
  assert.deepEqual([w.record().revision, visit.coordinates, w.writes], [revision, HAND, []]);
});

test('a worker that comes after Start trip writes nothing, and the visit asks for no more events', async (t) => {
  const w = world(t);
  await w.ensure();
  const [message] = w.events.splice(0);
  w.visits[0].statusId = EN_ROUTE;
  assert.equal(await w.deliver(message), undefined);
  assert.deepEqual([w.writes, w.record().published, w.record().run.status, (await seen(w)).point], [[], false, 'settled', null]);
  assert.equal(w.record().automatic.state, 'exact', 'what the maps said is kept');
  t.mock.timers.tick(86_400_000);
  await seen(w);
  assert.equal(w.events.length, 0);
});

test('a visit started while its pin is being written stays unusable', async (t) => {
  const w = world(t);
  await w.ensure();
  w.slowJira = async (call) => { if (call.startsWith('PUT')) w.visits[0].statusId = EN_ROUTE; };
  await pass(t, w.deliver(w.events.shift()));
  assert.equal((await seen(w)).point, null);
});

test('after Start trip a changed field or address is left to the lock on the trip', async (t) => {
  const w = await published(t);
  const before = w.record();
  w.visits[0].statusId = EN_ROUTE;
  w.visits[0].setPin(HAND);
  assert.equal((await event(w, { verify: true })).state, 'exact');
  assert.deepEqual([w.record(), w.writes, w.jiraCalls], [before, [], []]);
});

// ── Someone changes Site Coordinates in Jira ──────────────────────────────

test('a dispatcher\'s edit counts when Jira confirms who they are', async (t) => {
  const w = await published(t);
  const changeId = w.visits[0].setPin(HAND);
  const now = await event(w);
  assert.deepEqual([now.state, now.source, now.reason, now.point], ['exact', 'manual', 'confirmed', point(HAND)]);
  const { manual, automatic, published: isPublished } = w.record();
  assert.deepEqual(manual, { by: DISPATCHER.accountId, at: Date.now(), changeId });
  assert.deepEqual([automatic.source, automatic.point, isPublished], ['geoapify', point(FOUND), true], 'what the maps found is kept apart');
  assert.deepEqual(w.writes, [], 'their edit stands as they typed it');
  assert.deepEqual(navigationTarget(now), { kind: 'manual', value: HAND });
  w.costs();
  await event(w);
  assert.deepEqual(w.costs().jira, 0, 'judged once');
});

test('Jira edits keep the original precision and need no dispatch permission or follow-up app write', async (t) => {
  // The last one is as long as Google Maps copies them.
  for (const typed of ['12.6,77.6', '12.60000049, 77.6', '12.600185311877793, 77.60246190083636']) {
    const w = await published(t);
    w.visits[0].setPin(typed, { by: TECHNICIAN });
    const now = await event(w);
    assert.deepEqual([now.source, now.point], ['manual', point(typed)]);
    assert.deepEqual(point(navigationTarget(now).value), point(typed));
    assert.deepEqual([w.visits[0].coordinates, w.writes, w.record().manual.by], [typed, [], TECHNICIAN.accountId]);
    assert.equal(w.jiraCalls.some(call => call.includes('permissions/check')), false);
  }
});

test('a human pin wins while the automatic lookup is queued', async (t) => {
  const w = world(t);
  await w.ensure();
  t.mock.timers.tick(1000);
  w.visits[0].setPin(HAND, { by: TECHNICIAN });
  await w.drain();
  assert.deepEqual([(await seen(w)).source, w.visits[0].coordinates, w.writes], ['manual', HAND, []]);
});

test('who may not set the pin is put right, with the change on record', async (t) => {
  for (const [by, why, options] of [[BOT, 'app'], [CUSTOMER, 'customer'], [DISPATCHER, 'automation', { metadata: { type: 'automation-rule' } }]]) {
    const w = await published(t);
    const changeId = w.visits[0].setPin(HAND, { by, ...options });
    const now = await event(w);
    assert.deepEqual([now.state, now.source, now.point], ['exact', 'geoapify', point(FOUND)], why);
    assert.deepEqual([w.visits[0].coordinates, w.writes], [FOUND, [{ by: APP, text: FOUND }]]);
    const [rejected] = w.record().rejected;
    assert.deepEqual([rejected.changeId, rejected.by, rejected.why, rejected.at], [changeId, by.accountId, why, Date.now()]);
    assert.doesNotMatch(w.logs.join('\n'), PRIVATE);
    assert.match(w.logs.join('\n'), new RegExp(changeId));
  }
});

test('when Jira was just read, what it says counts and not the list', async (t) => {
  const w = await published(t);
  const old = w.visits[0].ticket({ country: 'in' });
  w.visits[0].setPin(HAND, { by: BOT });
  const destination = await w.pins.ensureLookup(old, { spaces: SITE_SPACES, verify: true });
  assert.deepEqual([destination.state, w.visits[0].coordinates, w.record().rejected.length], ['exact', FOUND, 1]);
});

test('travel is blocked while a foreign change is being put right', async (t) => {
  const w = await published(t);
  w.visits[0].setPin(HAND, { by: BOT });
  const during = [];
  w.slowJira = async (call) => { if (call.startsWith('PUT')) during.push((await seen(w)).state); };
  await event(w);
  assert.deepEqual(during, ['pending']);
});

test('an edit without an author, or with a sign nobody knows, is not a person\'s', async (t) => {
  for (const options of [{ by: null }, { by: { accountId: 'someone', accountType: undefined } }, { metadata: { type: 'something-new' } }]) {
    const w = await published(t);
    w.visits[0].setPin(HAND, options);
    const unverified = await event(w);
    assert.deepEqual([unverified.source, unverified.reason], [null, 'edit-unverified']);
    assert.equal(w.jiraCalls.some((call) => call.includes('permissions/check')), false);
  }
});

test('empty, half, double-pasted and impossible coordinates are never a correction', async (t) => {
  for (const text of ['', '12.6', '12.6, 77.6, 12.6, 77.6', '12.6, 77.612.6, 77.6', '91, 77.6', '12.6, 181', '0, 0', '0x10, 0x20', '12.6, 77.6 (gate)', '12.6; 77.6']) {
    assert.equal(point(text), null, text);
    const w = await published(t);
    w.visits[0].setPin(text);
    const now = await event(w);
    assert.deepEqual([now.source, w.visits[0].coordinates, w.record().rejected[0].why], ['geoapify', FOUND, 'not-a-point'], text);
  }
  assert.deepEqual(point(' -12.6 ,77.6 '), { latitude: -12.6, longitude: 77.6 });
});

test('a correction while the lookup runs ends the lookup, and a late answer does not touch it', async (t) => {
  const w = world(t);
  await w.ensure();
  const [message] = w.events.splice(0);
  const lookup = w.lookup;
  w.lookup = async (...args) => {
    const answer = await lookup(...args);
    if (!w.visits[0].coordinates) { t.mock.timers.tick(1000); w.visits[0].setPin(HAND); await event(w); }
    return answer;
  };
  await w.deliver(message);
  const now = await seen(w);
  assert.deepEqual([now.source, now.point, w.visits[0].coordinates, w.writes], ['manual', point(HAND), HAND, []]);
  assert.equal(w.published.length, 0);
  await w.pins.publishDestination(decided(w, { decision: EXACT }));
  assert.equal((await seen(w)).source, 'manual');
});

test('a correction made in the instant between the check and the write is not lost', async (t) => {
  for (const isKnown of [true, false]) {
    const w = world(t);
    const by = isKnown ? DISPATCHER : null;
    await w.ensure();
    let isDone = false;
    // Jira has the correction before the app's write reaches it.
    w.jiraFails = (call) => {
      if (call.startsWith('PUT') && !isDone) { isDone = true; t.mock.timers.tick(1000); w.visits[0].setPin(HAND, { by }); t.mock.timers.tick(1000); }
      return null;
    };
    await pass(t, w.deliver(w.events.shift()));
    const now = await seen(w);
    assert.equal(w.visits[0].coordinates, HAND);
    assert.deepEqual([now.state, now.source, now.point], isKnown ? ['exact', 'manual', point(HAND)] : ['pending', null, null]);
    assert.equal(w.record().automatic.state, 'exact');
  }
});

test('the same digits typed by a Jira editor count as manual, an app does not', async (t) => {
  for (const [by, source] of [[DISPATCHER, 'manual'], [TECHNICIAN, 'manual'], [BOT, 'geoapify']]) {
    const w = world(t);
    await w.ensure();
    t.mock.timers.tick(1000);
    w.visits[0].setPin(FOUND, { by });
    await w.drain();
    const now = await seen(w);
    assert.deepEqual([now.state, now.source, w.visits[0].coordinates], ['exact', source, FOUND]);
  }
});

test('a bot over a dispatcher\'s correction nobody had seen yet: the correction comes back', async (t) => {
  const w = await published(t);
  w.visits[0].setPin(HAND);
  t.mock.timers.tick(1000);
  w.visits[0].setPin(SECOND, { by: BOT });
  const now = await event(w);
  assert.deepEqual([now.source, now.point, w.visits[0].coordinates], ['manual', point(HAND), HAND]);
  assert.equal(w.record().rejected.length, 1);
});

test('an automation that keeps rewriting the field is not fought for ever', async (t) => {
  const w = await published(t);
  let rewrites = 0;
  for (; rewrites < 20; rewrites++) {
    t.mock.timers.tick(1000);
    w.visits[0].setPin(SECOND, { by: BOT });
    await event(w);
    if (w.visits[0].coordinates === SECOND) break;
  }
  assert.equal(w.writes.length, MAX_PUT_BACKS);
  assert.deepEqual([(await seen(w)).state, (await seen(w)).reason], ['pending', 'edit-conflict']);
  w.costs();
  await event(w);
  assert.equal(w.costs().jira, 0);
  assert.ok(w.record().rejected.length <= 10);

  await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: HAND });
  assert.deepEqual([(await seen(w)).source, w.visits[0].coordinates], ['manual', HAND]);
});

test('a history that does not explain the value blocks travel until it does', async (t) => {
  const w = await published(t);
  w.visits[0].setPin(HAND);
  w.visits[0].coordinates = SECOND;
  assert.equal((await event(w)).point, null);
  assert.equal((await seen(w)).point, null);
  w.visits[0].coordinates = HAND;
  t.mock.timers.tick(LIMITS.graceMs + 1);
  await seen(w);
  await w.drain();
  assert.equal((await seen(w)).source, 'manual');
});

test('many readers at once put a foreign change right once', async (t) => {
  const w = await published(t);
  w.visits[0].setPin(HAND, { by: BOT });
  await Promise.all(Array.from({ length: 10 }, () => event(w)));
  assert.equal(w.writes.length, 1);
  assert.equal((await seen(w)).state, 'exact');
});

test('an address without a pin of its own still loses a value nobody verified', async (t) => {
  const w = world(t, { maps: { geoapify: [temporary()], ola: [temporary()] } });
  await w.ensure();
  w.visits[0].setPin(HAND, { by: BOT });
  await w.drain();
  assert.deepEqual([(await seen(w)).state, w.visits[0].coordinates], ['unavailable', null]);
});

test('older visits and a deployment with the rollout off never get here', async (t) => {
  const w = world(t, { visits: [fakeVisit({ created: '2026-12-27T08:00:00.000+0000', coordinates: HAND, statusId: ASSIGNED, address: ONE_SEARCH })] });
  await event(w);
  await event(w, { verify: true });
  assert.deepEqual([w.record(), w.writes, w.jiraCalls], [{ schema: 1, issueId: '10001', policy: 'legacy' }, [], []]);
  assert.equal(await w.pins.publishDestination({ issueId: '10001', revision: 'r', runId: 'x', decision: EXACT }), null);
  assert.ok(answered(indianMatch()) && AGREE);
});
