// Who may set a pin or ask for another lookup, and what the issue panel is
// told. The person is always the one Forge names, never the page's word.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { backendModule } from './backend-fixture.js';
import {
  AGREE, APP, BOT, CREATED_BEFORE, CUSTOMER, DISPATCHER, EN_ROUTE, fakeVisit, NOW, pinWorld, route, SITE_SPACES, TECHNICIAN, temporary
} from './pin-fixture.js';
import * as addressLock from '../src/lib/address-lock.js';
import * as config from '../src/config.js';
import * as coordinates from '../src/lib/coordinates.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as pinText from '../src/lib/pin-text.js';
import * as request from '../src/lib/request.js';
import * as safeError from '../src/lib/safe-error.js';
import * as spaces from '../src/spaces.js';
import * as tripCapture from '../src/lib/trip-capture.js';
import { destinationPrecision } from '../src/lib/visit-destination.js';

const FOUND = '12.500000, 77.500000';
const HAND = '12.600000, 77.600000';
const OTHER_ADDRESS = 'Demo Heights, 9 Trial Road, Mock Layout, Testpur, Karnataka 560999';
const DOWN = { geoapify: [temporary()], ola: [temporary()] };
const PRIVATE = /Sample|Example Road|Demo|Testpur|560999|12\.[5-9]|77\.[5-9]/;

class NeedsAuthenticationError extends Error {
  constructor() { super('OAuth consent required'); this.name = 'NeedsAuthenticationError'; }
}

/** The panel's resolvers on the real files, for one visit whose lookup is over. */
async function panel(t, options = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const w = pinWorld({ clock: t.mock.timers, ...options });
  const quiet = { error: (...args) => w.logs.push(args.join(' ')), warn: (...args) => w.logs.push(args.join(' ')), log() {} };
  const { tripFields, ...tripRules } = tripCapture;
  const visits = backendModule('visit-jira.js', {
    api: w.api, route, kvs: w.storage.kvs, console: quiet, ensureOk: w.ensureOk, requestJiraWithDeadline: request.requestJiraWithDeadline,
    ...fieldVisitConfig, ...coordinates, ...tripRules, ...addressLock, ...safeError, ...pinText,
    createTripCapture: () => () => {}, createTripRecovery: () => () => {}, WAITING: 'Waiting for geocoding',
    pinRolloutIsOn: w.pins.pinRolloutIsOn, readPin: w.pins.readPin, viewerPinRights: w.rights.viewerPinRights, destinationPrecision
  }, ['readSitePrecision']);
  class Resolver {
    constructor() { this.defs = {}; }
    define(name, fn) { this.defs[name] = fn; }
    getDefinitions() { return this.defs; }
  }
  const { managerHandler } = backendModule('index.js', {
    Resolver, NeedsAuthenticationError, console: quiet, ...config, ...spaces, ...safeError, ...w.pins, ...visits,
    loadSpaces: async () => SITE_SPACES, handleTechnicianRequest: async () => {}, withRequestBudget: request.withRequestBudget
  }, ['managerHandler']);
  w.call = (name, payload = {}, context = {}) => managerHandler[name]({
    payload, context: { accountId: w.viewer.accountId, extension: { issue: { id: '10001', key: 'FV-1' } }, ...context }
  });
  await w.ensure();
  await w.drain();
  t.mock.timers.tick(1000);
  w.writes.length = 0;
  w.costs();
  return w;
}
/** Lets a short wait for the lock pass until `work` is done. */
async function pass(t, work) {
  let isDone = false;
  const end = () => { isDone = true; };
  work.then(end, end);
  for (let i = 0; i < 100 && !isDone; i++) { for (let j = 0; j < 300; j++) await Promise.resolve(); if (!isDone) t.mock.timers.tick(250); }
  return work;
}
const confirm = (w, extra = {}) => ({ revision: w.record().revision, coordinates: HAND, ...extra });
const retry = (w, extra = {}) => ({ revision: w.record().revision, runId: w.record().run.id, ...extra });

// ── Jira editor and dispatch permissions ───────────────────────────────

test('a Jira editor can use an already open panel without assignment permission', async (t) => {
  const w = await panel(t);
  w.viewer = TECHNICIAN;
  assert.equal((await w.call('confirmSitePin', confirm(w))).success, true);
  assert.deepEqual(w.writes, [{ by: TECHNICIAN.accountId, text: HAND }]);
  assert.equal(w.record().manual.by, TECHNICIAN.accountId);
});

test('the pin and the manager page ask for the same dispatch permission, and no new scope', () => {
  assert.deepEqual(config.DISPATCH_PERMISSIONS, ['BROWSE_PROJECTS', 'ASSIGN_ISSUES']);
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  for (const file of ['src/dispatch.js', 'src/pin-permissions.js']) assert.match(read(file), /DISPATCH_PERMISSIONS/, file);
  assert.doesNotMatch(read('manifest.yml'), /^\s*- \w+:permission/m);
});

// ── Confirming a pin on the panel ─────────────────────────────────────────

test('a dispatcher confirms a pin: Jira is written as them, and the record says who and when', async (t) => {
  const w = await panel(t);
  const reply = await w.call('confirmSitePin', confirm(w));
  assert.deepEqual(reply, { success: true });
  assert.deepEqual(w.writes, [{ by: DISPATCHER.accountId, text: HAND }]);
  const { manual, source, state, published, run } = w.record();
  assert.deepEqual([manual.by, manual.at, source, state, published], [DISPATCHER.accountId, NOW + 1000, 'manual', 'exact', true]);
  assert.match(manual.receipt, /^[0-9a-f-]{36}$/);
  assert.equal(run.status, 'settled');
  assert.deepEqual((await w.pins.readDestination('10001')).point, { latitude: 12.6, longitude: 77.6 });
  await w.ensure();
  assert.equal(w.record().source, 'manual', 'their own edit coming back is not judged');
});

test('the same digits as the automatic pin, confirmed on purpose, are a person\'s pin', async (t) => {
  const w = await panel(t);
  assert.equal((await w.pins.readDestination('10001')).source, 'geoapify');
  const confirmed = await w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', revision: w.record().revision, coordinates: FOUND });
  assert.equal(confirmed.source, 'manual');
  assert.deepEqual([confirmed.state, w.writes, w.record().automatic.source], ['exact', [], 'geoapify']);
});

test('a confirmation settles the changes made before it, also those nobody has looked at', async (t) => {
  const w = await panel(t);
  w.visits[0].setPin('12.700000, 77.700000', { by: TECHNICIAN });
  t.mock.timers.tick(1000);
  assert.equal((await w.call('confirmSitePin', confirm(w))).success, true);
  assert.deepEqual([w.record().source, w.record().published, w.record().hold, w.visits[0].coordinates], ['manual', true, null, HAND]);
});

test('only who may see and edit the visit can confirm, whatever the page sends', async (t) => {
  for (const viewer of [{ ...DISPATCHER, may: ['BROWSE_PROJECTS', 'ASSIGN_ISSUES'] }, { ...DISPATCHER, may: [] }]) {
    const w = await panel(t);
    const before = w.record();
    w.viewer = viewer;
    const reply = await w.call('confirmSitePin', { ...confirm(w), actor: DISPATCHER.accountId, accountId: DISPATCHER.accountId, issueId: '10001' });
    assert.equal(reply.success, false);
    assert.match(reply.message, /permission/);
    assert.deepEqual([w.record(), w.writes], [before, []]);
  }
});

test('the visit is the one the panel is on, never one the page names', async (t) => {
  const w = await panel(t, { visits: [fakeVisit(), fakeVisit({ id: '10002', key: 'FV-2' })] });
  await w.call('confirmSitePin', { ...confirm(w), issueId: '10002', issueKey: 'FV-2' });
  assert.equal(w.record().source, 'manual');
  assert.equal(w.record(w.visits[1]), undefined);
  for (const context of [{ extension: {} }, { extension: undefined }, { accountId: undefined }]) {
    const reply = await w.call('confirmSitePin', confirm(w), context);
    assert.equal(reply.success, false);
    assert.equal((await w.call('retryPinLookup', retry(w), context)).success, false);
  }
});

test('coordinates are checked strictly before anything is asked or stored', async (t) => {
  const w = await panel(t);
  const before = w.record();
  for (const text of ['', undefined, null, 12.6, '12.6', '12.6, 77.6, 12.6, 77.6', '12.6, 77.612.6, 77.6', '0, 0', '91, 0', '1e1, 77', ['12.6, 77.6']]) {
    const reply = await w.call('confirmSitePin', confirm(w, { coordinates: text }));
    assert.equal(reply.success, false, String(text));
    assert.match(reply.message, /latitude, longitude/);
  }
  assert.deepEqual([w.record(), w.jiraCalls], [before, []]);
});

test('a page that shows an older address, or a visit already started, cannot confirm', async (t) => {
  const w = await panel(t);
  const old = confirm(w);
  w.visits[0].edit(OTHER_ADDRESS);
  const first = await w.call('confirmSitePin', old);
  assert.match(first.message, /address has changed/i);
  assert.equal(w.record().address, OTHER_ADDRESS, 'the new address gets its own lookup at once');
  assert.match((await w.call('confirmSitePin', old)).message, /address has changed/i);
  assert.equal(w.record().source, null);

  const started = await panel(t);
  const before = started.record();
  started.visits[0].statusId = EN_ROUTE;
  assert.match((await started.call('confirmSitePin', confirm(started))).message, /started/);
  assert.deepEqual([started.record(), started.writes], [before, []]);
});

test('a refusal by Jira leaves everything as it was; an unknown outcome blocks travel until it is finished', async (t) => {
  const refused = await panel(t);
  const before = refused.record();
  refused.jiraFails = (call) => (call.startsWith('PUT') ? 403 : null);
  const reply = await refused.call('confirmSitePin', confirm(refused));
  assert.equal(reply.success, false);
  assert.doesNotMatch(JSON.stringify([reply, refused.logs]), PRIVATE);
  assert.deepEqual(refused.record(), before);

  const lost = await panel(t);
  lost.jiraLoses = (call) => call.startsWith('PUT');
  assert.equal((await lost.call('confirmSitePin', confirm(lost))).success, false);
  assert.equal((await lost.pins.readDestination('10001')).state, 'pending');
  lost.jiraLoses = null;
  t.mock.timers.tick(120_000);
  await lost.pins.readDestination('10001');
  await lost.drain();
  const finished = await lost.pins.readDestination('10001');
  assert.deepEqual([finished.source, finished.point], ['manual', { latitude: 12.6, longitude: 77.6 }]);
  assert.equal(lost.writes.length, 1);
});

test('someone else writing in the middle of a confirmation is put right by the app, not in the dispatcher\'s name', async (t) => {
  const w = await panel(t);
  let isOver = false;
  w.slowJira = async (call) => {
    if (!call.startsWith('PUT') || isOver) return;
    isOver = true;
    t.mock.timers.tick(1000);
    w.visits[0].setPin('12.700000, 77.700000', { by: BOT });
  };
  assert.equal((await w.call('confirmSitePin', confirm(w))).success, true);
  assert.deepEqual(w.writes, [{ by: DISPATCHER.accountId, text: HAND }, { by: APP, text: HAND }]);
  assert.deepEqual([w.record().source, w.record().published, w.record().rejected.length], ['manual', true, 1]);
});

test('a failed cached panel write cannot be resubmitted as Field Trip by the worker', async (t) => {
  const w = await panel(t);
  w.jiraFails = (call, as) => call.startsWith('PUT') && as.accountId !== APP ? 503 : null;
  assert.equal((await pass(t, w.call('confirmSitePin', confirm(w)))).success, false);
  w.jiraFails = null;
  t.mock.timers.tick(120_000);
  await w.pins.readDestination('10001');
  await w.drain();
  assert.deepEqual([w.visits[0].coordinates, w.writes], [FOUND, []]);
});

test('a refused panel request cannot discard a Jira edit that just arrived', async (t) => {
  const w = await panel(t);
  w.visits[0].setPin('12.700000, 77.700000', { by: TECHNICIAN });
  w.jiraFails = (call, as) => call.startsWith('PUT') && as.accountId !== APP ? 503 : null;
  assert.equal((await pass(t, w.call('confirmSitePin', confirm(w)))).success, false);
  w.jiraFails = null;
  t.mock.timers.tick(120_000);
  await w.pins.readDestination('10001');
  await w.drain();
  assert.deepEqual([w.visits[0].coordinates, w.record().manual?.by, w.writes], ['12.700000, 77.700000', TECHNICIAN.accountId, []]);
});

test('an old panel cannot turn a refused user write into an app write', async (t) => {
  const w = await panel(t);
  w.jiraFails = (call, as) => (call.startsWith('PUT') && as.accountId !== APP ? 400 : null);
  const answer = w.api.asUser;
  w.api.asUser = () => ({
    requestJira: async (path, options = {}) => (options.method === 'PUT'
      ? { ok: false, status: 400, headers: { get: () => null }, text: async () => '{"errors":{"customfield_1":"Field cannot be set. It is not on the appropriate screen, or unknown."}}' }
      : answer().requestJira(path, options))
  });
  assert.equal((await w.call('confirmSitePin', confirm(w))).success, false);
  assert.deepEqual(w.writes, []);
  assert.equal(w.record().manual, null);
});

test('the first time, Forge asks the person to allow access before anything is stored', async (t) => {
  const w = await panel(t);
  const before = w.record();
  w.api.asUser = () => ({ requestJira: async () => { throw new NeedsAuthenticationError(); } });
  for (const [name, payload] of [['confirmSitePin', confirm(w)], ['retryPinLookup', retry(w)], ['getSitePin', {}]]) {
    await assert.rejects(pass(t, w.call(name, payload)), (error) => error instanceof NeedsAuthenticationError, name);
  }
  assert.deepEqual(w.record(), before);
});

test('Forge asking for access when the pin is written goes to the page as it is, and nothing is blocked meanwhile', async (t) => {
  // The real one, which has the status of a refusal.
  const real = createRequire(import.meta.url)('@forge/api/out/api/errors.js').NeedsAuthenticationError;
  for (const consent of [new real('Authentication Required', 'key', {}), Object.assign(new NeedsAuthenticationError(), { status: 401 })]) {
    const w = await panel(t);
    const before = w.record();
    const asViewer = w.api.asUser();
    w.api.asUser = () => ({ requestJira: async (path, options = {}) => { if (options.method === 'PUT') throw consent; return asViewer.requestJira(path, options); } });
    await assert.rejects(w.pins.confirmManualPin({ actor: DISPATCHER.accountId, issueId: '10001', ...confirm(w) }), (error) => error === consent && !error.uncertain && error.status === 401);
    assert.deepEqual([w.record(), w.writes], [before, []], 'as if they had not asked: they do it again once they have allowed it');
    w.api.asUser = () => asViewer;
    assert.equal((await w.call('confirmSitePin', confirm(w))).success, true);
  }
});

// ── Retry lookup ──────────────────────────────────────────────────────────

test('a dispatcher starts one new run after an outage, for the same address', async (t) => {
  const w = await panel(t, { maps: DOWN });
  const { revision, run } = w.record();
  assert.equal(w.record().state, 'unavailable');
  w.maps = AGREE;
  const asked = retry(w);
  const results = await pass(t, Promise.all([w.call('retryPinLookup', asked), w.call('retryPinLookup', asked)]));
  assert.equal(results.filter((one) => one.success).length, 1);
  assert.equal(w.events.length, 1);
  const next = w.record();
  assert.deepEqual([next.revision, next.run.number, next.state, next.published], [revision, 2, 'pending', false]);
  assert.notEqual(next.run.id, run.id);
  assert.equal((await w.call('retryPinLookup', asked)).success, false, 'a replay of the click');
  await w.drain();
  assert.deepEqual([w.record().state, w.visits[0].coordinates], ['exact', FOUND]);
  assert.equal((await w.call('retryPinLookup', retry(w))).success, false, 'nothing to retry any more');
});

test('after a retry, a late decision of the run before it is not published', async (t) => {
  const w = await panel(t, { maps: DOWN });
  const { revision, run } = w.record();
  await w.call('retryPinLookup', retry(w));
  const before = w.record();
  const late = { issueId: '10001', revision, runId: run.id, decision: { state: 'exact', source: 'ola', point: { latitude: 12.5, longitude: 77.5 }, reason: 'maps-agree', apartM: 4 } };
  assert.equal((await w.pins.publishDestination(late)).state, 'pending');
  assert.deepEqual([w.record(), w.visits[0].coordinates], [before, null]);
});

test('no retry for another run, an old address, a started visit, a technician or a bot', async (t) => {
  const refused = async (w, payload) => {
    const before = w.record();
    assert.equal((await w.call('retryPinLookup', payload)).success, false);
    assert.deepEqual([w.record(), w.events.length], [before, 0]);
  };
  const w = await panel(t, { maps: DOWN });
  await refused(w, retry(w, { runId: 'other' }));
  await refused(w, retry(w, { revision: 'other' }));
  await refused(w, {});
  for (const viewer of [TECHNICIAN, { ...BOT, may: [] }, { ...CUSTOMER, may: [] }]) { w.viewer = viewer; await refused(w, retry(w)); }
  w.viewer = DISPATCHER;
  w.visits[0].statusId = EN_ROUTE;
  await refused(w, retry(w));

  const edited = await panel(t, { maps: DOWN });
  const old = retry(edited);
  edited.visits[0].edit(OTHER_ADDRESS);
  assert.match((await edited.call('retryPinLookup', old)).message, /address has changed/i);
  assert.deepEqual([edited.record().address, edited.record().run.number], [OTHER_ADDRESS, 1]);

  const nobody = await panel(t, { maps: { geoapify: [{ kind: 'empty', matches: [] }], ola: [{ kind: 'empty', matches: [] }] } });
  assert.equal(nobody.record().state, 'unresolved');
  await refused(nobody, retry(nobody));
});

// ── What the panel shows ──────────────────────────────────────────────────

test('the panel gets sentences and what the viewer may do, never a code', async (t) => {
  const w = await panel(t);
  const { pin, precision, locked, success } = await w.call('getSitePin');
  assert.deepEqual([success, precision, locked], [true, 'exact', false]);
  assert.deepEqual(pin, { revision: w.record().revision, runId: w.record().run.id, text: 'Exact pin', isWarning: false, canRetry: false });

  w.viewer = TECHNICIAN;
  assert.deepEqual((await w.call('getSitePin')).pin, pin);
  w.visits[0].setPin(HAND, { by: TECHNICIAN });
  await w.ensure();
  assert.equal((await w.call('getSitePin')).pin.text, 'Exact pin · Set in Jira');

  const down = await panel(t, { maps: DOWN });
  const outage = (await down.call('getSitePin')).pin;
  assert.deepEqual([outage.text, outage.canRetry, outage.isWarning], ['Maps are temporarily unavailable. Dispatch can retry the lookup.', true, true]);
  down.viewer = TECHNICIAN;
  assert.equal((await down.call('getSitePin')).pin.canRetry, false);
});

test('the panel of a started, older or plain visit is what it was', async (t) => {
  const w = await panel(t);
  w.visits[0].statusId = EN_ROUTE;
  assert.deepEqual(await w.call('getSitePin'), { success: true, precision: 'exact', locked: true });
  const old = await panel(t, { visits: [fakeVisit({ created: CREATED_BEFORE, coordinates: HAND })] });
  assert.deepEqual(await old.call('getSitePin'), { success: true, precision: 'exact', locked: false });
  assert.deepEqual(old.jiraCalls, ['GET /rest/api/3/issue/FV-1'], 'no call more than before');
  assert.deepEqual(await w.call('getSitePin', {}, { extension: {} }), { success: true, precision: null, locked: false });
});
