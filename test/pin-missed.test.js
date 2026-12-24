// What happens to a visit's pin after something was missed: a lookup nobody
// ran, a card kept from a moment when Jira did not answer, a correction that
// was written over before anyone saw it. Run through the real files on fake
// Jira, storage and queue (test/trip-fixture.js journey). Nothing here is a
// real place or person.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP, BOT, DISPATCHER, empty, fakeVisit, FV, SITE_FIELD, TECHNICIAN, temporary } from './pin-fixture.js';
import { journey, pass, SPACES, TECH } from './trip-fixture.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const READ_VISIT = 'GET /rest/api/3/issue/10001'; // the app reading the visit with its history
const CHECKING = 'Checking the customer address…';

const say = (job) => [job.canNavigate, job.canStart, job.locationStatus];
const onlyCard = async (w) => { const [job] = await w.list(); return say(job); };
const versionIs = (w) => w.storage.data.get(`jobsmeta:${TECH}`).value.version;
const nothingPrivate = (w) => assert.doesNotMatch(w.logs.join('\n'), /Sample|Example Road|560999|12\.[5-9]\d|77\.[5-9]\d/);
const pinReads = (storage) => storage['get pin'] ?? 0;

/** A visit on the technician's list with its pin published, a while ago. */
async function usable(t, options) {
  const w = await journey(t, options);
  await w.assignTo(TECH);
  await w.event('created');
  await w.drain();
  await w.list();
  t.mock.timers.tick(5 * MINUTE);
  w.reset();
  return w;
}
/** The same after Jira failed one read while an event about the address was handled: the card says "checking". */
async function blocked(t, options) {
  const w = await usable(t, options);
  w.jiraFails = (call) => (call === READ_VISIT ? 503 : null);
  await pass(t, w.event(FV.addressField));
  w.jiraFails = null;
  assert.deepEqual(say(await w.jobs.getCachedJob(TECH, 'FV-1')), [false, false, CHECKING]);
  assert.equal(w.record().published, true, 'the pin itself is fine');
  t.mock.timers.tick(5 * MINUTE);
  w.reset();
  return w;
}

// ── The technician's list looks again ─────────────────────────────────────

test('a lookup that never went out is sent when the technician reads the list, and not before it is overdue', async (t) => {
  for (const how of ['the queue refused it', 'every delivery was lost']) {
    const w = await journey(t);
    w.queueDown = how === 'the queue refused it';
    await w.assignTo(TECH);
    await w.list();
    w.queueDown = false;
    w.events.length = 0;
    await w.list();
    assert.equal(w.events.length, 0, 'it may still be on its way');

    t.mock.timers.tick(2 * MINUTE);
    await Promise.all([w.list(), w.list()]);
    assert.equal(w.events.length, 1, `${how}: once, however many look`);
    await w.drain();
    assert.deepEqual(await onlyCard(w), [true, true, 'Geocoded'], how);
  }
});

test('a decision nobody finished publishing is finished after the technician reads the list', async (t) => {
  const w = await journey(t);
  await w.assignTo(TECH);
  await w.list();
  w.jiraFails = (call) => (call.startsWith('PUT') ? 503 : null);
  await pass(t, w.deliver(w.events.shift()));
  w.jiraFails = null;
  assert.deepEqual([w.record().state, w.record().published], ['exact', false]);
  t.mock.timers.tick(2 * MINUTE);
  await w.list();
  await w.drain();
  assert.deepEqual([...(await onlyCard(w)), w.mapCalls.length], [true, true, 'Geocoded', 2]);
});

test('a card left behind by one failed read is put right in the answer to the next list', async (t) => {
  const w = await blocked(t);
  const { version, jobs: [job] } = await w.jobs.listJobs(TECH, SPACES);
  assert.deepEqual(say(job), [true, true, 'Geocoded']);
  assert.ok(version < versionIs(w), 'never newer than the cards: the phone loads once more rather than miss a change');
  assert.equal((await w.navigate()).status, 200);
  const { jira } = w.costs();
  await w.list();
  assert.deepEqual([w.costs().jira, jira > 0], [0, true]);
});

test('a card whose own refresh failed after the pin was published is put right too', async (t) => {
  const w = await journey(t);
  await w.assignTo(TECH);
  await w.list();
  w.storage.fail = (op, key) => (op === 'set' && key.startsWith('job:') ? new Error('storage gone') : null);
  await w.drain();
  w.storage.fail = null;
  assert.equal(w.record().published, true);
  assert.deepEqual(say(await w.jobs.getCachedJob(TECH, 'FV-1')), [false, false, CHECKING]);
  assert.deepEqual(await onlyCard(w), [true, true, 'Geocoded']);
});

test('a visit whose address could never be read is looked up from the list', async (t) => {
  const w = await journey(t);
  w.jiraFails = (call) => (call === READ_VISIT ? 503 : null);
  await pass(t, w.assignTo(TECH));
  assert.deepEqual([w.record()?.revision, w.events.length], [undefined, 0]);
  await pass(t, w.list());
  w.jiraFails = null;
  t.mock.timers.tick(2 * MINUTE);
  await w.list();
  assert.equal(w.events.length, 1);
  await w.drain();
  assert.deepEqual(await onlyCard(w), [true, true, 'Geocoded']);
});

test('looking again verifies the address: changed and changed back is another lookup, not the old pin', async (t) => {
  const w = await blocked(t);
  const before = w.record().revision;
  w.visit.edit('Somewhere else entirely');
  w.visit.edit(w.record().address);
  assert.deepEqual(await onlyCard(w), [false, false, CHECKING]);
  assert.notEqual(w.record().revision, before);
  await w.drain();
  assert.deepEqual(await onlyCard(w), [true, true, 'Geocoded']);
});

test('a card taken over by another technician meanwhile leaves the list', async (t) => {
  const w = await blocked(t);
  w.visit.assignee = 'other-technician-account';
  assert.deepEqual(await w.list(), []);
});

// ── What looking again costs ──────────────────────────────────────────────

test('a list without a card that is being checked reads nothing more', async (t) => {
  const w = await usable(t);
  await w.list();
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get jobsmeta': 1, 'query job': 1 } });
});

test('one storage read per card that is being checked; Jira only for one that is behind', async (t) => {
  const w = await journey(t);
  await w.assignTo(TECH);
  await w.list();
  w.costs();
  await w.list();
  assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 1, storage: { 'get jobsmeta': 1, 'query job': 1, 'get pin': 1 } }, 'on its way');

  const behind = await blocked(t);
  await behind.list();
  assert.deepEqual(behind.costs(), {
    maps: 0, jira: 2, events: 0,
    storage: { 'get jobsmeta': 2, 'query job': 1, 'get pin': 2, 'get jobcheck': 1, 'set jobcheck': 1, 'get jobowner': 1, 'get job': 2, 'set job': 1, 'set jobsmeta': 1 }
  });
});

test('an answer that stands is not asked again: missing building, maps down, held, rewritten again and again', async (t) => {
  const cases = {
    unresolved: async () => usable(t, { maps: { geoapify: [empty()], ola: [empty()] } }),
    unavailable: async () => usable(t, { maps: { geoapify: [temporary()], ola: [temporary()] } }),
    'edit-unverified': async () => {
      const w = await usable(t);
      w.visit.setPin('12.800000, 77.800000', { by: null });
      await w.event(SITE_FIELD);
      return w;
    },
    'edit-conflict': async () => {
      const w = await usable(t);
      for (let i = 0; i < 6; i++) { t.mock.timers.tick(1000); w.visit.setPin('12.700000, 77.700000', { by: BOT }); await w.event(SITE_FIELD); }
      return w;
    }
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const w = await prepare();
    const { state, reason, hold } = w.record();
    assert.ok([state, reason, hold?.why].includes(name), name);
    w.costs();
    t.mock.timers.tick(HOUR);
    const [job] = await w.list();
    assert.equal(job.canNavigate, false, name);
    assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get jobsmeta': 1, 'query job': 1 } }, name);
  }
});

test('Jira that keeps failing is asked about once a minute per visit, and the list still answers', async (t) => {
  const w = await blocked(t);
  w.jiraFails = () => 503;
  for (let minute = 0; minute < 3; minute++) {
    w.costs();
    for (let i = 0; i < 6; i++) {
      const [job] = await pass(t, w.list(), { step: 50 });
      assert.deepEqual(say(job), [false, false, CHECKING]);
      t.mock.timers.tick(9000);
    }
    assert.equal(w.costs().jira, 2, 'one read, repeated once as every read is');
    t.mock.timers.tick(10_000);
  }
  w.jiraFails = null;
  assert.deepEqual(await onlyCard(w), [true, true, 'Geocoded']);
  nothingPrivate(w);
});

test('a slow Jira, a slow storage and one that fails keep the list no longer than two seconds', async (t) => {
  const never = () => new Promise(() => {});
  for (const [name, spoil] of Object.entries({
    'Jira does not answer': (w) => { w.slowJira = never; },
    'storage does not answer': (w) => { w.storage.slow = (op, key) => (key.startsWith('pin:') || key.startsWith('jobcheck:') ? never() : null); },
    'storage fails': (w) => { w.storage.fail = (op, key) => (key.startsWith('pin:') ? new Error('storage gone') : null); }
  })) {
    const w = await blocked(t);
    spoil(w);
    const from = Date.now();
    const [job] = await pass(t, w.list(), { step: 50 });
    assert.deepEqual(say(job), [false, false, CHECKING], name);
    assert.ok(Date.now() - from <= 2000, `${name}: ${Date.now() - from} ms`);
    nothingPrivate(w);
  }
});

test('a list full of cards that are behind looks at a few at a time, and all have their turn', async (t) => {
  const w = await journey(t);
  for (let i = 0; i < 29; i++) w.visits.push(fakeVisit({ id: String(20_000 + i), key: `FV-${i + 10}`, address: w.visit.address }));
  for (const visit of w.visits) { visit.assignee = TECH; await w.event('created', { visit }); }
  await w.drain();
  await w.list();
  w.jiraFails = (call) => (call.startsWith('GET /rest/api/3/issue/1') || call.startsWith('GET /rest/api/3/issue/2') ? 503 : null);
  for (const visit of w.visits) await pass(t, w.event(FV.addressField, { visit }));
  w.jiraFails = null;
  t.mock.timers.tick(5 * MINUTE);

  const waiting = async () => (await w.list()).filter((job) => !job.canNavigate).length;
  let left = 30, looks = 0;
  while (left) {
    w.costs();
    const now = await waiting();
    const { jira, storage } = w.costs();
    assert.ok(now < left && jira <= 10 && pinReads(storage) <= 35, `look ${looks}: ${now} left, ${jira} Jira reads, ${pinReads(storage)} pin reads`);
    left = now;
    looks++;
  }
  assert.ok(looks <= 7, String(looks));
});

// ── A correction written over before anyone saw it ────────────────────────

const FOUND = '12.500000, 77.500000';
const HAND = '12.800000, 77.800000';
const NOBODY = { geoapify: [empty()], ola: [empty()] };
/** The dispatcher's correction, and somebody writing `back` 0.3 s later; and Jira's two events about it. */
function writtenOver(t, w, back, by = BOT) {
  w.visit.setPin(HAND, { by: DISPATCHER });
  const correction = w.visit.histories[0].items;
  t.mock.timers.tick(300);
  w.visit.setPin(back, { by });
  t.mock.timers.tick(200);
  w.reset();
  return [correction, w.visit.histories[0].items];
}
const standsCorrected = (w, message) => {
  const { source, point, published, hold } = w.record();
  assert.deepEqual([source, point, published, hold], ['manual', { latitude: 12.8, longitude: 77.8 }, true, null], message);
  assert.equal(w.visit.coordinates, HAND, message);
};

test('a correction written over with the very pin that was there is still judged, and comes back', async (t) => {
  for (const [name, by, order] of [['integration', BOT, [0, 1]], ['events in the other order', BOT, [1, 0]], ['the second event lost', BOT, [0]]]) {
    const w = await usable(t);
    const events = writtenOver(t, w, FOUND, by);
    for (const nth of order) await w.event(events[nth]);
    standsCorrected(w, name);
    assert.deepEqual(w.writes.map((one) => one.text), [HAND], name);
    assert.deepEqual(await w.navigate(), { status: 200, body: { revision: w.record().revision, kind: 'manual', value: HAND } });
    nothingPrivate(w);
  }
});

test('the same where there is no pin: typed, and emptied again', async (t) => {
  const w = await usable(t, { maps: NOBODY });
  assert.equal(w.record().state, 'unresolved');
  const events = writtenOver(t, w, '');
  for (const items of events) await w.event(items);
  standsCorrected(w);

  const looking = await journey(t);
  await looking.assignTo(TECH);
  t.mock.timers.tick(1000);
  for (const items of writtenOver(t, looking, '')) await looking.event(items);
  standsCorrected(looking, 'while the lookup runs');
  await looking.drain();
  standsCorrected(looking, 'and the lookup does not touch it');
});

test('a correction made and emptied for a new address before anyone saw that address counts', async (t) => {
  for (const maps of [undefined, NOBODY]) {
    const w = await usable(t, maps ? { maps } : {});
    w.visit.edit('Demo Heights, 9 Trial Road, Mock Layout, Testpur, Karnataka 560999');
    t.mock.timers.tick(1000);
    writtenOver(t, w, '');
    await w.event(FV.addressField);
    await w.drain();
    standsCorrected(w, maps ? 'nobody finds it' : 'both maps find it');
  }
});

test('an event that does not say what was written leads to Jira\'s history too', async (t) => {
  const w = await usable(t);
  writtenOver(t, w, FOUND);
  await w.event(SITE_FIELD);
  standsCorrected(w);
});

test('a technician\'s last direct edit counts even when it restores the automatic digits', async (t) => {
  const w = await usable(t);
  w.visit.setPin(HAND, { by: TECHNICIAN });
  const typed = w.visit.histories[0].items;
  t.mock.timers.tick(300);
  w.visit.setPin(FOUND, { by: TECHNICIAN });
  await w.event(typed);
  assert.deepEqual([w.record().source, w.record().published, w.record().rejected.map((one) => one.why)], ['manual', true, []]);
  assert.equal(w.visit.coordinates, FOUND);
});

test('the app\'s own writes coming back as events cost no Jira read of the pin, whoever wrote before', async (t) => {
  const w = await journey(t);
  await w.assignTo(TECH);
  await w.drain();
  const publication = w.visit.histories[0].items;
  t.mock.timers.tick(1000);
  w.reset();
  await w.event(publication);
  assert.deepEqual(w.jiraCalls.splice(0), ['GET /rest/api/3/issue/FV-1'], 'only the card\'s own read');

  w.visit.setPin('12.700000, 77.700000', { by: BOT });
  await w.event(w.visit.histories[0].items);
  const putBack = w.visit.histories[0].items;
  assert.equal(putBack[0].toString, FOUND);
  w.reset();
  await w.event(putBack);
  assert.deepEqual(w.jiraCalls, ['GET /rest/api/3/issue/FV-1']);

  // The old pin taken out for a new address.
  w.visit.edit('Somewhere else entirely');
  await w.event(FV.addressField);
  const cleared = w.visit.histories[0].items;
  assert.equal(cleared[0].toString, null);
  w.reset();
  await w.event(cleared);
  assert.deepEqual(w.jiraCalls, ['GET /rest/api/3/issue/FV-1']);
});

test('an event about somebody else\'s value costs one read of the visit, without an assignment permission check', async (t) => {
  const w = await usable(t);
  w.visit.setPin(HAND, { by: DISPATCHER });
  const { items } = w.visit.histories[0];
  await w.event(items);
  assert.deepEqual(w.jiraCalls.splice(0), ['GET /rest/api/3/issue/FV-1', READ_VISIT], 'as it was');
  await w.event(items);
  assert.deepEqual(w.jiraCalls, ['GET /rest/api/3/issue/FV-1'], 'the pin is that value by now');
});

test('nobody heard of it: Navigate says the pin has just changed, and the next tap goes to the correction', async (t) => {
  const w = await usable(t);
  writtenOver(t, w, FOUND);
  const first = await w.navigate();
  assert.deepEqual([first.status, first.body.code], [409, 'PIN_CHANGED']);
  standsCorrected(w, 'judged behind that answer');
  assert.deepEqual((await w.navigate()).body.value, HAND);

  const same = await usable(t);
  writtenOver(t, same, FOUND, BOT);
  same.visit.histories[1].author = { accountId: TECHNICIAN.accountId, accountType: 'atlassian' };
  assert.equal((await same.navigate()).body.code, 'PIN_CHANGED');
  assert.deepEqual([(await same.navigate()).body.kind, same.record().rejected.length], ['manual', 0], 'the technician’s correction counts too');
});

test('writes of the app that nobody noted are no change to judge: Navigate and Start trip go on', async (t) => {
  const w = await usable(t);
  for (const text of ['12.700000, 77.700000', FOUND]) { w.visit.setPin(text, { by: { accountId: APP } }); t.mock.timers.tick(300); }
  assert.deepEqual(await w.navigate(), { status: 200, body: { revision: w.record().revision, kind: 'address', value: w.visit.address } });
  assert.equal((await w.start()).status, 200);
  assert.equal(w.record().source, 'geoapify');
});

test('a pin that waits for a person keeps saying so, whatever others write over it', async (t) => {
  for (const back of [FOUND, '12.700000, 77.700000', '']) {
    const w = await usable(t);
    w.visit.setPin(HAND, { by: DISPATCHER, metadata: { type: 'unknown' } });
    await w.event(w.visit.histories[0].items);
    assert.equal(w.record().hold.why, 'edit-unverified');
    t.mock.timers.tick(300);
    w.visit.setPin(back, { by: BOT });
    assert.equal((await w.navigate()).body.code, 'PIN_CHANGED', back);
    for (let i = 0; i < 2; i++) {
      w.reset();
      assert.equal((await w.navigate()).body.code, 'PIN_NOT_READY', back);
      assert.deepEqual(w.jiraCalls, [READ_VISIT], 'judged once');
    }
    assert.equal(w.record().hold.by, DISPATCHER.accountId, 'the correction is what waits');
  }
});

test('the same at Start trip: refused once, judged, and the next tap starts for the correction', async (t) => {
  const w = await usable(t);
  writtenOver(t, w, FOUND);
  const refused = await w.start();
  assert.deepEqual([refused.status, refused.body.checks, w.frozen()], [409, ['pin-changed'], null]);
  standsCorrected(w, 'judged after that answer');
  t.mock.timers.tick(1000);
  assert.equal((await w.start()).status, 200);
  assert.deepEqual([w.frozen().destination.source, w.frozen().destination.point], ['manual', { latitude: 12.8, longitude: 77.8 }]);
});

test('Start trip refused because the field or the address moved without an event: the next tap knows', async (t) => {
  const w = await usable(t);
  w.visit.setPin(HAND, { by: DISPATCHER });
  assert.deepEqual((await w.start()).body.checks, ['pin-changed']);
  standsCorrected(w);
  assert.equal((await w.start()).status, 200);
});
