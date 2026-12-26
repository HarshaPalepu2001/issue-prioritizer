// Every caller of the older address lookup, run with the real files: a visit
// under the two-map check must go past it (no `geo:` pin, no Site Coordinates
// write, no use of what Jira's field holds), and with the rollout off nothing
// may cost or do anything it did not before. No real place here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import {
  APP, CREATED_BEFORE, EN_ROUTE, fakeVisit, FV, NOW, ONE_SEARCH, pinWorld, SITE_SPACES
} from './pin-fixture.js';
import * as pinPublish from '../src/lib/pin-publish.js';
import * as config from '../src/config.js';
import * as spaces from '../src/spaces.js';
import * as geocoding from '../src/lib/geocoding.js';
import * as tickets from '../src/lib/tickets.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as coordinates from '../src/lib/coordinates.js';
import * as addressLock from '../src/lib/address-lock.js';
import * as safeError from '../src/lib/safe-error.js';
import * as request from '../src/lib/request.js';
import * as tripCapture from '../src/lib/trip-capture.js';
import * as dispatchGrid from '../src/lib/dispatch-grid.js';
import * as roadRoute from '../src/lib/road-route.js';
import { destinationPrecision, isBeingChecked } from '../src/lib/visit-destination.js';
import { panelText } from '../src/lib/pin-text.js';

const TYPED = '12.700000, 77.700000';
const SITE_FIELD = FV.visit.fields.siteCoordinates;
const TECH = 'tech-account';

const geoapifyBody = { results: [{ lat: 12.6, lon: 77.6, formatted: ONE_SEARCH, postcode: '560999', country_code: 'in', result_type: 'building', rank: { confidence: 1 } }] };

/** The queue page, the job lists, the manager page and the Jira writes, on one world. */
function app(t, { visits, rollout, maps } = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const w = pinWorld({ clock: t.mock.timers, visits, ...(rollout ? { rollout } : {}), ...(maps ? { maps } : {}) });
  const quiet = { error: (...args) => w.logs.push(args.join(' ')), warn() {}, log() {} };
  const { kvs } = w.storage;
  w.rules = [];
  w.oldCalls = [];
  w.writes = [];
  w.extra = {};
  process.env.GEOAPIFY_API_KEY = 'FAKE';
  t.after(() => { delete process.env.GEOAPIFY_API_KEY; });

  const geo = backendModule('geo.js', {
    api: { fetch: async () => { w.oldCalls.push('geoapify'); return { ok: true, status: 200, json: async () => geoapifyBody }; } },
    kvs, console: quiet,
    requestWithDeadline: (fetchFn, ...args) => fetchFn(...args),
    ...config, ...geocoding, ...safeError,
    geocodeWithOla: async () => { w.oldCalls.push('ola'); return []; },
    withDestinations: w.pins.withDestinations
  }, ['attachLocations', 'geocodePending', 'locateTickets', 'WAITING']);

  const ticketOf = (visit) => visit.ticket({ country: 'in', space: 'FV', ...w.extra });
  const { tripFields, ...tripRules } = tripCapture;
  const site = backendModule('visit-jira.js', {
    ensurePinFieldLock: async ({ issue }, settings) => w.rules.push([issue.fields.issuetype.id, settings]),
    kvs, console: quiet, ...pinPublish, getAppAccountId: async () => APP,
    ...fieldVisitConfig, ...coordinates, ...tripRules, ...addressLock, ...safeError,
    createTripCapture: () => () => {}, createTripRecovery: () => () => {},
    WAITING: geo.WAITING,
    route: (strings, ...values) => strings.reduce((text, part, i) => text + part + (values[i] ?? ''), ''),
    ensureOk: async () => {},
    api: { asApp: () => 'app', asUser: () => 'user' },
    requestJiraWithDeadline: async (client, path, options = {}) => {
      if (options.method === 'PUT') { w.writes.push(JSON.parse(options.body).fields); return { ok: true, status: 204 }; }
      const [visit] = w.visits;
      if (path.includes('/changelog')) return { ok: true, json: async () => ({ values: visit.histories, isLast: true }) };
      return { ok: true, status: 200, json: async () => ({ id: visit.id, key: visit.key, editmeta: w.extra.editmeta, fields: { issuetype: path.includes('issuetype') ? { id: '32' } : undefined, created: visit.created, project: { id: FV.id }, status: { id: visit.statusId }, [SITE_FIELD]: w.extra.siteCoordinatesText ?? null } }) };
    },
    pinRolloutIsOn: w.pins.pinRolloutIsOn, readPin: w.pins.readPin, viewerPinRights: w.rights.viewerPinRights, panelText, destinationPrecision
  }, ['syncSiteCoordinates', 'readSitePrecision']);

  const jobs = backendModule('jobs.js', {
    kvs, console: quiet, WhereConditions: { beginsWith: (prefix) => prefix },
    getOpenJobsFor: async () => w.visits.map(ticketOf),
    getProjectIssue: async (key) => { const visit = w.visits.find((one) => one.key === key); return visit ? ticketOf(visit) : null; },
    locateTickets: geo.locateTickets, syncSiteCoordinates: site.syncSiteCoordinates, ensureLookup: w.pins.ensureLookup,
    pinRolloutIsOn: w.pins.pinRolloutIsOn, pinIsOpen: addressLock.pinIsOpen, readPin: w.pins.readPin, withRequestBudget: request.withRequestBudget, isBeingChecked,
    ...tripRules, ...tickets, ...fieldVisitConfig, ...config, ...safeError, ...spaces
  }, ['refreshJob', 'handleIssueEvent', 'listJobs', 'getCachedJob']);

  const dispatch = () => backendModule('dispatch.js', {
    ...config, ...spaces, ...tickets, ...dispatchGrid, ...roadRoute, fetchGeoapifyLegs: async () => null,
    console: quiet, readRegisteredTrips: async () => [], readCachedJobs: async () => [],
    locateTickets: geo.locateTickets, withDestinations: w.pins.withDestinations,
    listTechnicianLocations: async () => []
  }, ['placeVisits']);
  return Object.assign(w, { geo, site, jobs, dispatch, ticketOf });
}

const event = (visit, items) => ({ eventType: 'avi:jira:updated:issue', issue: { key: visit.key, fields: { project: { id: FV.id } } }, ...(items ? { changelog: { items } } : {}) });
const OFF = { activatedAt: undefined };

test('off: an assigned visit costs and does exactly what it did before', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })], rollout: OFF });
  w.extra = { assignee: { accountId: TECH } };
  const job = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual([job.latitude, job.longitude, job.locationPrecision, job.locationStatus], [12.6, 77.6, 'exact', 'Geocoded']);
  assert.deepEqual(w.writes, [{ [SITE_FIELD]: '12.600000, 77.600000' }]);
  assert.deepEqual(w.oldCalls, ['geoapify', 'ola']);
  assert.deepEqual(w.costs(), {
    maps: 0, jira: 0, events: 0,
    storage: { 'get jobowner': 1, 'get geo': 1, 'set geo': 1, 'get visit': 1, 'set visit': 1, 'set job': 1, 'set jobowner': 1, 'get jobsmeta': 1, 'set jobsmeta': 1 }
  });
  await w.jobs.handleIssueEvent(event(w.visits[0], [{ fieldId: FV.addressField }]), SITE_SPACES);
  assert.equal(Object.keys(w.costs().storage).some((op) => op.includes('pin')), false);
});

test('on: a visit from before stays on its older pin, for one storage read more', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH, created: CREATED_BEFORE })] });
  w.extra = { assignee: { accountId: TECH } };
  const job = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual([job.latitude, job.locationStatus], [12.6, 'Geocoded']);
  assert.deepEqual([w.writes.length, w.oldCalls.length, w.jiraCalls.length], [1, 2, 0]);
  w.costs();
  w.extra = { ...w.extra, siteCoordinatesText: '12.600000, 77.600000', siteCoordinates: { latitude: 12.6, longitude: 77.6 } };
  await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual(w.costs().storage, { 'get jobowner': 1, 'get pin': 1, 'get geo': 1, 'get visit': 1, 'get job': 1, 'set job': 1 });
  assert.deepEqual([w.writes.length, w.oldCalls.length], [1, 2]);
});

test('reading the list, and an event about Site Coordinates, cost an older visit and a site with the rollout off nothing new', async (t) => {
  const settings = [[{ rollout: OFF, visits: [fakeVisit({ address: ONE_SEARCH })] }, 0], [{ visits: [fakeVisit({ address: ONE_SEARCH, created: CREATED_BEFORE })] }, 1]];
  for (const [options, pinReads] of settings) {
    const w = app(t, options);
    w.extra = { assignee: { accountId: TECH }, siteCoordinatesText: '12.600000, 77.600000', siteCoordinates: { latitude: 12.6, longitude: 77.6 } };
    await w.jobs.listJobs(TECH, SITE_SPACES);
    w.costs();
    const { jobs: [job] } = await w.jobs.listJobs(TECH, SITE_SPACES);
    assert.equal('pinCheckId' in job, false);
    assert.deepEqual(w.costs(), { maps: 0, jira: 0, events: 0, storage: { 'get jobsmeta': 1, 'query job': 1 } });

    // What an event cost before: the card is read again, whatever it says was changed.
    const before = { 'get jobowner': 1, ...(pinReads ? { 'get pin': pinReads } : {}), 'get geo': 1, 'get visit': 1, 'get job': 1, 'set job': 1 };
    for (const item of [{ fieldId: SITE_FIELD, toString: TYPED }, { fieldId: SITE_FIELD, toString: null }, { fieldId: SITE_FIELD }]) {
      await w.jobs.handleIssueEvent(event(w.visits[0], [item]), SITE_SPACES);
      const { storage, ...others } = w.costs();
      assert.deepEqual([others, storage], [{ maps: 0, jira: 0, events: 0 }, before], JSON.stringify(item));
    }
  }
});

test('on: a new visit is never located by the older lookup, from the events, the job list or the pages', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  // An address someone looked up before, and a value someone typed into Jira.
  await w.storage.kvs.set('geo:FV-1', { address: ONE_SEARCH, status: 'geocoded', geocoderVersion: 11, latitude: 12.6, longitude: 77.6, precision: 'exact' });
  w.extra = { assignee: { accountId: TECH }, siteCoordinatesText: TYPED, siteCoordinates: { latitude: 12.7, longitude: 77.7 } };
  w.costs();

  await w.jobs.handleIssueEvent(event(w.visits[0]), SITE_SPACES);
  const job = await w.jobs.getCachedJob(TECH, 'FV-1');
  const nowhere = [null, null, null, 'Checking the customer address…'];
  assert.deepEqual([job.latitude, job.longitude, job.locationPrecision, job.locationStatus], nowhere);

  const { jobs: [listed] } = await w.jobs.listJobs(TECH, SITE_SPACES);
  assert.deepEqual([listed.latitude, listed.longitude, listed.locationPrecision, listed.locationStatus], nowhere);

  const queue = await w.geo.attachLocations([w.ticketOf(w.visits[0])], { spaces: SITE_SPACES });
  assert.deepEqual([queue[0].latitude, queue[0].siteCoordinates], [null, null]);
  assert.deepEqual(await w.geo.geocodePending(queue), { processed: 0, remaining: 0, results: [], tickets: queue });

  const placed = await w.dispatch().placeVisits([w.ticketOf(w.visits[0])], SITE_SPACES);
  assert.equal(dispatchGrid.visitPoint(placed[0]), null, 'the manager page measures nothing to a typed value');

  assert.deepEqual([w.oldCalls, w.writes], [[], []]);
  const { storage, events } = w.costs();
  assert.equal(Object.keys(storage).some((op) => op.endsWith(' geo') || op.endsWith(' visit')), false, JSON.stringify(storage));
  assert.equal(events, 1);
});

test('the older lookup refuses a visit under the two-map check even if a list says it is waiting', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  const waiting = { ...w.ticketOf(w.visits[0]), locationStatus: w.geo.WAITING };
  for (const pinPolicy of ['v2', 'unknown']) {
    assert.equal((await w.geo.geocodePending([{ ...waiting, pinPolicy }])).processed, 0, pinPolicy);
  }
  assert.deepEqual([w.oldCalls, w.storage.ops], [[], []]);
  assert.equal((await w.geo.geocodePending([{ ...waiting, pinPolicy: 'legacy' }])).processed, 1);
});

test('on: also after its lookup ends the visit has no usable point until it is published', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  w.extra = { assignee: { accountId: TECH } };
  await w.jobs.refreshJob('FV-1', SITE_SPACES);
  w.jiraFails = (call) => (call.startsWith('PUT') ? 500 : null);
  await w.drain();
  assert.equal(w.record().state, 'exact');
  const job = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual([job.latitude, job.locationStatus], [null, 'Checking the customer address…']);
  assert.deepEqual([w.writes, w.oldCalls], [[], []]);

  // Published once Jira takes it, and the job list hears of it by itself.
  w.jiraFails = null;
  w.refreshJob = (key) => w.jobs.refreshJob(key, SITE_SPACES);
  t.mock.timers.tick(120_000);
  await w.jobs.refreshJob('FV-1', SITE_SPACES);
  await w.drain();
  assert.equal((await w.jobs.getCachedJob(TECH, 'FV-1')).latitude, 12.5);
  const { value } = w.storage.data.get('pin:10001');
  const published = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual([published.latitude, published.longitude, published.locationPrecision, published.locationStatus], [12.5, 77.5, 'exact', 'Geocoded']);
  w.storage.data.set('pin:10001', { value: { ...value, published: true, state: 'approximate', reason: 'maps-apart', apartM: 180.4 }, expiresAt: Infinity });
  const approximate = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual([approximate.locationPrecision, approximate.locationStatus], ['uncertain', 'Approximate pin · Maps disagree by 180 m. Check the entrance before leaving.']);
});

test('on: an unassigned visit is checked from creation on, and an event about its address asks Jira again', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  const [visit] = w.visits;
  await w.jobs.handleIssueEvent({ ...event(visit), eventType: 'avi:jira:created:issue' }, SITE_SPACES);
  assert.equal(w.events.length, 1);
  const first = w.record();
  w.costs();

  await w.jobs.handleIssueEvent(event(visit, [{ fieldId: 'summary' }]), SITE_SPACES);
  assert.equal(w.costs().jira, 0, 'another field: no Jira read for the pin');

  t.mock.timers.tick(1000);
  visit.edit('Demo Heights, 9 Trial Road, Mock Layout, Testpur, Karnataka 560999');
  visit.edit(ONE_SEARCH);
  await w.jobs.handleIssueEvent(event(visit, [{ fieldId: FV.addressField }]), SITE_SPACES);
  assert.equal(w.costs().jira, 1);
  assert.notEqual(w.record().revision, first.revision, 'A, B, A is a new address');

  t.mock.timers.tick(1000);
  visit.edit('');
  await w.jobs.handleIssueEvent(event(visit, [{ fieldId: FV.addressField }]), SITE_SPACES);
  assert.equal(w.record().address, '');
});

test('on: Site Coordinates are not written for a new visit, nor for one nobody told apart', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  const located = { ...w.ticketOf(w.visits[0]), bestPoint: { latitude: 12.6, longitude: 77.6, precision: 'exact' }, locationStatus: 'Geocoded' };
  for (const pinPolicy of ['v2', 'unknown', undefined]) {
    const ticket = { ...located, pinPolicy };
    assert.deepEqual(await w.site.syncSiteCoordinates([ticket], SITE_SPACES), [ticket], String(pinPolicy));
  }
  assert.deepEqual([w.writes, w.storage.ops], [[], []]);
  await w.site.syncSiteCoordinates([{ ...located, pinPolicy: 'legacy' }], SITE_SPACES);
  assert.equal(w.writes.length, 1);
});

test('legacy marker loss uses Jira history to distinguish app writes from a direct correction', async (t) => {
  for (const byApp of [true, false]) {
    const visit = fakeVisit({ created: CREATED_BEFORE });
    const w = app(t, { visits: [visit] });
    visit.setPin(TYPED, byApp ? { by: { accountId: APP, accountType: 'app' } } : {});
    await w.storage.kvs.set('visit:site:' + visit.key, { address: 'Previous', coordinates: '12.500000, 77.500000' });
    const ticket = { ...w.ticketOf(visit), pinPolicy: 'legacy', siteCoordinatesText: TYPED,
      bestPoint: { latitude: 12.6, longitude: 77.6, precision: 'exact' }, locationStatus: 'Geocoded' };
    await w.site.syncSiteCoordinates([ticket], SITE_SPACES);
    assert.deepEqual(w.writes, byApp ? [{ [SITE_FIELD]: '12.600000, 77.600000' }] : []);
  }
});

test('opening a visit already En Route registers the editor rule without editing the issue', async t => {
  const w = app(t, { visits: [fakeVisit({ statusId: EN_ROUTE })] });
  const result = await w.site.readSitePrecision('FV-1', SITE_SPACES);
  assert.equal(result.locked, true);
  assert.deepEqual(w.rules, [['32', SITE_SPACES]]);
  assert.deepEqual(w.writes, []);
});

test('a missing native editor gives guidance without writing as the app', async (t) => {
  const w = app(t, { visits: [fakeVisit()] });
  await w.ensure();
  w.extra = { editmeta: { fields: {} } };
  const result = await w.site.readSitePrecision('FV-1', SITE_SPACES);
  assert.match(result.pin.editorHelp, /Edit screen/);
  w.extra = { editmeta: { fields: { [SITE_FIELD]: { operations: ['set'] } } } };
  assert.equal((await w.site.readSitePrecision('FV-1', SITE_SPACES)).pin.editorHelp, undefined);
});

test('the issue panel does not call an unverified value exact', async (t) => {
  const typed = { siteCoordinatesText: TYPED };
  const off = app(t, { visits: [fakeVisit()], rollout: OFF });
  off.extra = typed;
  assert.deepEqual(await off.site.readSitePrecision('FV-1', SITE_SPACES), { precision: 'exact', locked: false });
  assert.deepEqual(off.costs().storage, { 'get visit': 1 });

  const old = app(t, { visits: [fakeVisit({ created: CREATED_BEFORE })] });
  old.extra = typed;
  await old.ensure();
  assert.deepEqual(await old.site.readSitePrecision('FV-1', SITE_SPACES), { precision: 'exact', locked: false });

  const fresh = app(t, { visits: [fakeVisit()] });
  fresh.extra = typed;
  assert.equal((await fresh.site.readSitePrecision('FV-1', SITE_SPACES)).precision, null, 'not read by anyone yet');
  await fresh.ensure();
  assert.equal((await fresh.site.readSitePrecision('FV-1', SITE_SPACES)).precision, null);
});

test('the manager page keeps an older visit\'s own Site Coordinates and geocodes the others', async (t) => {
  const visits = [fakeVisit({ id: '1', key: 'FV-1', created: CREATED_BEFORE }), fakeVisit({ id: '2', key: 'FV-2', address: ONE_SEARCH, created: CREATED_BEFORE }), fakeVisit({ id: '3', key: 'FV-3' })];
  for (const rollout of [OFF, undefined]) {
    const w = app(t, { visits, rollout });
    const rows = [
      { ...w.ticketOf(visits[0]), siteCoordinates: { latitude: 12.7, longitude: 77.7 } },
      w.ticketOf(visits[1]),
      { ...w.ticketOf(visits[2]), siteCoordinates: { latitude: 12.8, longitude: 77.8 } }
    ];
    const placed = (await w.dispatch().placeVisits(rows, SITE_SPACES)).map(dispatchGrid.visitPoint);
    assert.deepEqual(placed.slice(0, 2), [{ latitude: 12.7, longitude: 77.7 }, { latitude: 12.6, longitude: 77.6 }]);
    assert.deepEqual(placed[2], rollout ? { latitude: 12.8, longitude: 77.8 } : null);
    const { storage } = w.costs();
    assert.equal(storage['get geo'], 1);
    assert.equal(storage['get pin'] ?? 0, rollout ? 0 : 4, 'each visit once, and the new one again under its lock');
  }
});

// ── What a cached job says about its pin ──────────────────────────────────

const PIN_FIELDS = ['pinPolicy', 'revision', 'source', 'canNavigate', 'canStart', 'isUnderWay'];
const pinOf = (job) => PIN_FIELDS.map((name) => job[name]);
const versionOf = (w) => w.storage.data.get(`jobsmeta:${TECH}`).value.version;

test('only a visit under the two-map check says which pin it shows; every other job is stored as before', async (t) => {
  const before = app(t, { visits: [fakeVisit({ address: ONE_SEARCH, created: CREATED_BEFORE })] });
  const off = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })], rollout: {} });
  for (const w of [before, off]) {
    w.extra = { assignee: { accountId: TECH } };
    const job = await w.jobs.refreshJob('FV-1', SITE_SPACES);
    assert.deepEqual(PIN_FIELDS.filter((name) => name in job), []);
  }

  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  w.extra = { assignee: { accountId: TECH } };
  const checking = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual(pinOf(checking), ['v2', w.record().revision, null, false, false, false]);
  await w.drain();
  const found = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual(pinOf(found), ['v2', w.record().revision, 'geoapify', true, true, false]);
});

test('an edit to the same words is another revision: the phone hears of it though nothing else changed', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  w.extra = { assignee: { accountId: TECH } };
  await w.jobs.refreshJob('FV-1', SITE_SPACES);
  await w.drain();
  const first = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  const version = versionOf(w);
  t.mock.timers.tick(1000);
  await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.equal(versionOf(w), version, 'nothing changed');

  w.visits[0].edit('Somewhere else entirely');
  w.visits[0].edit(ONE_SEARCH);
  await w.jobs.handleIssueEvent(event(w.visits[0], [{ fieldId: FV.addressField }]), SITE_SPACES);
  await w.drain();
  const again = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual([again.address, again.latitude, again.locationStatus], [first.address, first.latitude, first.locationStatus]);
  assert.notEqual(again.revision, first.revision);
  assert.notEqual(versionOf(w), version);
});

test('from Start trip on a card keeps the pin of its trip, though someone edits the address', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH })] });
  w.extra = { assignee: { accountId: TECH } };
  await w.jobs.refreshJob('FV-1', SITE_SPACES);
  await w.drain();
  const before = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  w.visits[0].moveTo(EN_ROUTE);
  w.visits[0].edit('Somewhere else entirely');
  const job = await w.jobs.refreshJob('FV-1', SITE_SPACES);
  assert.deepEqual(pinOf(job), ['v2', before.revision, 'geoapify', true, true, true]);
  assert.deepEqual([job.latitude, job.longitude], [before.latitude, before.longitude]);
});

test('switching the two-map check on or off rebuilds a list once, and only once', async (t) => {
  const w = app(t, { visits: [fakeVisit({ address: ONE_SEARCH, created: CREATED_BEFORE })], rollout: {} });
  w.extra = { assignee: { accountId: TECH } };
  let reads = 0;
  const jobsWith = (isOn) => backendModule('jobs.js', {
    kvs: w.storage.kvs, WhereConditions: { beginsWith: (prefix) => prefix }, console: w.quiet,
    getOpenJobsFor: async () => { reads++; return []; }, locateTickets: async (list) => list, syncSiteCoordinates: async (list) => list,
    pinRolloutIsOn: () => isOn, ...config, ...tickets, ...fieldVisitConfig
  }, ['listJobs']);
  for (const [isOn, expected] of [[false, 1], [false, 1], [true, 2], [true, 2], [false, 3], [false, 3]]) {
    await jobsWith(isOn).listJobs(TECH, SITE_SPACES);
    assert.equal(reads, expected);
  }
});
