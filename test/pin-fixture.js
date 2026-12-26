// Shared by the pin tests: made-up addresses and map answers, and a small
// world to run the real Forge-side files in (src/visit-destination.js,
// src/pin-worker.js, src/jira.js) with fake storage, queue, Jira and maps
// that count what is asked of them. Nothing here is a real place.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { backendModule } from './backend-fixture.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';
import * as spaces from '../src/spaces.js';
import * as tickets from '../src/lib/tickets.js';
import * as pinRun from '../src/lib/pin-run.js';
import * as destination from '../src/lib/visit-destination.js';
import * as addressLock from '../src/lib/address-lock.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as safeError from '../src/lib/safe-error.js';
import * as request from '../src/lib/request.js';
import * as config from '../src/config.js';
import * as pinPublish from '../src/lib/pin-publish.js';
import * as pinMetrics from '../src/lib/pin-metrics.js';
import { parseCoordinates } from '../src/lib/coordinates.js';

// What the real queue refuses before it sends anything (@forge/events 3.0.11).
const { validatePushEvents, validateQueueKey } = createRequire(import.meta.url)('@forge/events/out/validators.js');

// ── Addresses and answers ─────────────────────────────────────────────────

/** In India, and different when tidied and when shortened. */
export const THREE_SEARCHES = 'Sample Residency,  12 Example Rd , opp. Testing Hospital, Demo Nagar, Testpur, Karnataka 560999';
/** In India, already tidy, and no building's name to search for on its own. */
export const ONE_SEARCH = '12 Example Road, Demo Nagar, Testpur, Karnataka 560999';
/** Names no country or state: only a map can say. */
export const UNCLEAR_COUNTRY = 'Sample Residency, 12 Example Road, Demo Nagar, Testpur 560999';
export const ABROAD = 'Example House, 12 Example Street, Exampleton 90999, Canada';

export const HERE = { latitude: 12.5, longitude: 77.5 };

export const indianMatch = (extra = {}) => ({
  ...HERE,
  formattedAddress: 'Sample Residency, 12 Example Road, Demo Nagar, Testpur - 560999, Karnataka, India',
  postcode: '560999', countryCode: 'in', confidence: null, precision: 'exact', houseNumber: '12', name: 'Sample Residency',
  kind: 'building', street: 'Example Road', localities: ['Demo Nagar'], city: 'Testpur', district: 'Testpur District', state: 'Karnataka',
  ...extra
});
export const overseasMatch = (extra = {}) => ({
  latitude: 45.5, longitude: -75.5,
  formattedAddress: 'Example House, 12 Example Street, Exampleton 90999, Canada',
  postcode: '90999', countryCode: 'ca', confidence: 1, precision: 'exact', houseNumber: '12', name: 'Example House',
  kind: 'building', street: 'Example Street', localities: [], city: 'Exampleton', district: null, state: null,
  ...extra
});

export const answered = (...matches) => ({ kind: 'ok', matches });
export const abroadAnswer = (...matches) => ({ kind: 'ok', matches, parsedPostcode: '90999' });
export const empty = () => ({ kind: 'empty', matches: [] });
export const temporary = (extra = {}) => ({ kind: 'temporary', matches: [], cause: 'timeout', ...extra });
export const refused = () => ({ kind: 'configuration', matches: [] });
/** Both maps at the same building: exact on the first pair. */
export const AGREE = { geoapify: [answered(indianMatch({ confidence: 1 }))], ola: [answered(indianMatch())] };

// ── A world to run the Forge-side files in ────────────────────────────────

export const ACTIVATED = '2026-12-28T00:00:00.000Z';
export const NOW = Date.parse('2026-12-29T09:00:00.000Z');
export const CREATED = '2026-12-29T08:00:00.000+0000';
export const CREATED_BEFORE = '2026-12-27T08:00:00.000+0000';
export const FV = MGTECHDEMO_SPACES['11924'];
export const SITE_SPACES = MGTECHDEMO_SPACES;

const ttlMs = (ttl) => (ttl ? ttl.value * { SECONDS: 1000, MINUTES: 60_000, HOURS: 3_600_000, DAYS: 86_400_000 }[ttl.unit] : Infinity);

/** Storage as Forge has it. `keepsExpired`: an expired key stays until deleted, as the docs allow for 48 h. */
export function fakeStorage({ keepsExpired = true } = {}) {
  const data = new Map();
  const ops = [];
  // `slow(op, key)`: a promise that keeps an answer back after it was read.
  const store = { data, ops, fail: null, slow: null };
  const step = async (name, key) => {
    ops.push(`${name} ${key.split(':')[0]}`);
    await Promise.resolve();
    const error = store.fail?.(name, key);
    if (error) throw error;
    if (!keepsExpired && data.get(key)?.expiresAt <= Date.now()) data.delete(key);
  };
  store.kvs = {
    get: async (key) => {
      await step('get', key);
      const value = structuredClone(data.get(key)?.value);
      await store.slow?.('get', key);
      return value;
    },
    set: async (key, value, options = {}) => {
      await step('set', key);
      const before = data.get(key);
      if (options.keyPolicy === 'FAIL_IF_EXISTS' && before) throw Object.assign(new Error('taken'), { code: 'KEY_ALREADY_EXISTS', responseDetails: { status: 409 } });
      data.set(key, { value: structuredClone(value), expiresAt: Date.now() + ttlMs(options.ttl) });
      return options.returnValue === 'PREVIOUS' && before ? { key, value: structuredClone(before.value) } : undefined;
    },
    delete: async (key) => { await step('delete', key); data.delete(key); },
    batchSet: async (items) => { for (const { key, value } of items) await store.kvs.set(key, value); },
    batchDelete: async (items) => { for (const { key } of items) await store.kvs.delete(key); },
    // Pages like Forge: at most `limit` results, then a cursor.
    query: () => {
      let prefix = '', most = Infinity, from = 0;
      const query = {
        where: (_, condition) => { prefix = condition; return query; },
        limit: (count) => { most = count; return query; },
        cursor: (cursor) => { from = Number(cursor); return query; },
        getMany: async () => {
          await step('query', prefix);
          const found = [...data].filter(([key]) => key.startsWith(prefix)).map(([key, { value }]) => ({ key, value: structuredClone(value) }));
          const next = from + most;
          return { results: found.slice(from, next), ...(next < found.length ? { nextCursor: String(next) } : {}) };
        }
      };
      return query;
    }
  };
  /** Operations by kind since the last call, e.g. { 'get pin': 1 }. */
  store.counts = () => {
    const counts = {};
    for (const op of ops.splice(0)) counts[op] = (counts[op] ?? 0) + 1;
    return counts;
  };
  return store;
}

export const SITE_FIELD = FV.visit.fields.siteCoordinates;
export const ASSIGNED = '10842';
export const EN_ROUTE = '10893';

// Who changes things in Jira. `may` is what Jira says when asked about them.
const DISPATCH = ['BROWSE_PROJECTS', 'EDIT_ISSUES', 'ASSIGN_ISSUES'];
export const APP = 'app-account';
export const DISPATCHER = { accountId: 'dispatcher-account', accountType: 'atlassian', may: DISPATCH };
export const TECHNICIAN = { accountId: 'tech-account', accountType: 'atlassian', may: ['BROWSE_PROJECTS', 'EDIT_ISSUES'] };
export const BOT = { accountId: 'bot-account', accountType: 'app', may: DISPATCH };
export const CUSTOMER = { accountId: 'customer-account', accountType: 'customer', may: DISPATCH };

/**
 * One visit in Jira, with its history. `edit(address)` is a person changing
 * Site Address, `setPin(text)` one changing Site Coordinates, with
 * `address` for both in one edit.
 */
export function fakeVisit({ id = '10001', key = 'FV-1', address = THREE_SEARCHES, created = CREATED, statusId = ASSIGNED, coordinates = null, assignee = null } = {}) {
  let nextHistory = 500;
  const visit = {
    id, key, created, address, statusId, coordinates, assignee, histories: [],
    // Every other field, and the issue properties (test/pin-trip.test.js).
    fields: {}, properties: {},
    change(items, { at = Date.now(), by = DISPATCHER, metadata } = {}) {
      visit.histories.unshift({
        id: String(++nextHistory), created: new Date(at).toISOString(),
        ...(by ? { author: { accountId: by.accountId, accountType: by.accountType } } : {}),
        ...(metadata ? { historyMetadata: metadata } : {}),
        items
      });
      return visit.histories[0].id;
    },
    edit(to, { field = FV.addressField, ...options } = {}) {
      visit.change([{ field: 'Site Address', fieldId: field, fromString: visit.address, toString: to }], options);
      visit.address = to;
    },
    setPin(text, { address: newAddress, ...options } = {}) {
      const items = [{ field: 'Site Coordinates', fieldId: SITE_FIELD, fromString: visit.coordinates, toString: text }];
      if (newAddress !== undefined) {
        items.push({ field: 'Site Address', fieldId: FV.addressField, fromString: visit.address, toString: newAddress });
        visit.address = newAddress;
      }
      visit.coordinates = text || null;
      return visit.change(items, options);
    },
    moveTo(statusId, by = DISPATCHER) {
      visit.change([{ field: 'status', fieldId: 'status', from: visit.statusId, to: statusId }], { by });
      visit.statusId = statusId;
    },
    note() { visit.change([{ field: 'summary', fieldId: 'summary', fromString: 'a', toString: 'b' }]); },
    /** The ticket as src/lib/tickets.js toTicket makes it, from what a search returned now. */
    ticket: (extra = {}) => ({
      id: visit.id, key: visit.key, projectId: FV.id, country: FV.country ?? null, address: visit.address, created: visit.created,
      statusId: visit.statusId, statusCategory: 'indeterminate', assignee: null, slas: [],
      siteCoordinates: parseCoordinates(visit.coordinates), siteCoordinatesText: visit.coordinates, ...extra
    })
  };
  return visit;
}

/** The pin code writes Site Coordinates and nothing else. */
const assertOnlySite = (fields) => { if (Object.keys(fields).join() !== SITE_FIELD) throw new Error(`wrote ${Object.keys(fields)}`); };
export const route = (strings, ...values) => strings.reduce((text, part, i) => text + part + (i < values.length ? values[i] : ''), '');

/**
 * The real files, wired to fakes. `maps` gives each map's answers in order
 * (the last one repeats; a function is called). `drain()` runs the queue
 * until it is empty, moving `clock` (t.mock.timers) to each event's time.
 */
export function pinWorld({ maps = AGREE, visits = [fakeVisit()], rollout = { activatedAt: ACTIVATED }, storage = fakeStorage(), clock = null, country = 'in' } = {}) {
  const world = {
    storage, visits, rollout, maps, mapCalls: [], jiraCalls: [], events: [], logs: [], published: [], queueDown: false,
    // Who looks at the page, what the app may ask, and what goes wrong.
    viewer: DISPATCHER, writes: [], refreshed: [], fieldWrites: [], validate: null
  };
  const log = (...args) => world.logs.push(args.map((arg) => (arg instanceof Error ? `${arg.stack} ${JSON.stringify(arg)}` : typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  const quiet = { error: log, warn: log, log };

  const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });
  const issueOf = (visit) => ({
    id: visit.id, key: visit.key,
    fields: {
      created: visit.created, project: { id: FV.id }, status: { id: visit.statusId, statusCategory: { key: visit.statusCategory ?? 'indeterminate' } },
      assignee: visit.assignee && { accountId: visit.assignee }, ...visit.fields,
      [FV.addressField]: visit.address || null, [SITE_FIELD]: visit.coordinates
    }
  });
  const answerJira = async (as, path, options) => {
    const method = options.method ?? 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    if (path.startsWith('/rest/api/3/myself')) return reply(200, { accountId: APP });
    if (path.startsWith('/rest/api/3/mypermissions')) {
      const { issueId, projectId, permissions } = Object.fromEntries(new URLSearchParams(path.split('?')[1]));
      if (projectId ? projectId !== FV.id : !visits.some((one) => one.id === issueId)) return reply(404, {});
      return reply(200, { permissions: Object.fromEntries(permissions.split(',').map((name) => [name, { havePermission: as.may.includes(name) }])) });
    }
    // As this viewer: issue security leaves out what they may not see.
    const isHidden = (one) => Boolean(one.isHidden) && as.accountId !== APP;
    if (path.startsWith('/rest/api/3/search/jql')) return reply(200, { issues: visits.filter((one) => body.jql.includes(one.key) && !isHidden(one)).map(issueOf) });
    // The visit's SLAs, as Jira Service Management lists them: visit.slas, or what world.slaReply answers.
    if (path.startsWith('/rest/servicedeskapi/request/')) {
      world.slaReads = [...(world.slaReads ?? []), { as: as.accountId, path }];
      const visit = visits.find((one) => path.startsWith(`/rest/servicedeskapi/request/${one.key}/sla?`));
      return world.slaReply ? world.slaReply(path, reply) : reply(200, { isLastPage: true, values: visit.slas ?? [] });
    }
    const [, id, page, property] = /issue\/([^/?]+)(?:\/(changelog|transitions|properties)(?:\/([^/?]+))?)?/.exec(path);
    const visit = visits.find((one) => one.id === id || one.key === id);
    if (!visit || isHidden(visit)) return reply(404, {});
    if (page === 'properties') {
      if (method === 'PUT') { visit.properties[property] = body; return reply(200, {}); }
      return visit.properties[property] ? reply(200, { key: property, value: visit.properties[property] }) : reply(404, {});
    }
    if (page === 'transitions') {
      const { toStatus } = Object.values(FV.visit.trips).find((trip) => trip.transitionId === body.transition.id);
      const answer = await world.validate({ issue: { id: visit.id, key: visit.key }, user: { accountId: as.accountId }, transition: { from: { id: visit.statusId }, to: { id: toStatus } } });
      if (!answer.result) return reply(400, { errorMessages: [answer.errorMessage] });
      visit.moveTo(toStatus, as);
      return { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
    }
    if (method === 'PUT' && world.validate && !Object.hasOwn(body.fields, SITE_FIELD)) {
      world.fieldWrites.push(body.fields);
      Object.assign(visit.fields, body.fields);
      return { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
    }
    if (method === 'PUT') {
      const [text] = Object.values(body.fields);
      assertOnlySite(body.fields);
      world.writes.push({ by: as.accountId, text });
      if ((visit.coordinates ?? null) !== (text ?? null)) visit.setPin(text, { by: as });
      return { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
    }
    if (page === 'changelog') {
      const startAt = Number(/startAt=(\d+)/.exec(path)[1]);
      const oldestFirst = [...visit.histories].reverse();
      const values = oldestFirst.slice(startAt, startAt + 100);
      return reply(200, { startAt, total: oldestFirst.length, isLast: startAt + values.length >= oldestFirst.length, values });
    }
    return reply(200, {
      ...issueOf(visit),
      changelog: { startAt: 0, maxResults: 100, total: visit.histories.length, histories: visit.histories.slice(0, 100) }
    });
  };
  // `jiraFails(call)`: an Error to throw or a status to answer with, before
  // Jira does anything; `jiraLoses(call)`: Jira does it and its answer is lost.
  const jiraAs = (as) => ({
    requestJira: async (path, options = {}) => {
      const call = `${options.method ?? 'GET'} ${path.split('?')[0]}`;
      world.jiraCalls.push(call);
      await Promise.resolve();
      if (world.jiraDown) throw new Error(`no route to ${path}`);
      const failure = world.jiraFails?.(call, as());
      if (failure instanceof Error) throw failure;
      if (failure) return reply(failure, { errorMessages: [`refused ${options.body ?? path}`] });
      const answer = await answerJira(as(), path, options);
      if (world.jiraLoses?.(call)) throw new Error(`lost the answer to ${path}`);
      await world.slowJira?.(call);
      return answer;
    }
  });
  const api = { asApp: () => jiraAs(() => ({ accountId: APP, accountType: 'app', may: [] })), asUser: () => jiraAs(() => world.viewer) };

  Object.assign(world, { api, quiet });
  const jira = backendModule('jira.js', {
    api, route,
    requestJiraWithDeadline: request.requestJiraWithDeadline,
    ...config, ...spaces, ...tickets, ...fieldVisitConfig, ...addressLock, ...destination, ...pinPublish,
    extractAddressText: (value) => value ?? ''
  }, ['ensureOk', 'readVisitPin', 'getProjectIssue']);
  const account = backendModule('app-account.js', {
    api, route, kvs: storage.kvs, requestJiraWithDeadline: request.requestJiraWithDeadline, ...fieldVisitConfig
  }, ['getAppAccountId']);
  world.getAppAccountId = account.getAppAccountId;
  world.ensureOk = jira.ensureOk;
  world.readVisitPin = jira.readVisitPin;
  world.getProjectIssue = jira.getProjectIssue;
  const rights = backendModule('pin-permissions.js', {
    api, route, requestJiraWithDeadline: request.requestJiraWithDeadline, ...config, ensureOk: jira.ensureOk, console: quiet, ...safeError
  }, ['viewerPinRights', 'writePinAsViewer']);
  world.rights = rights;
  const { updateVisitFields } = backendModule('visit-jira.js', {
    api, route, requestJiraWithDeadline: request.requestJiraWithDeadline, ensureOk: jira.ensureOk, ...fieldVisitConfig, createTripCapture: () => () => {}, createTripRecovery: () => () => {}
  }, ['updateVisitFields']);

  class Queue {
    constructor({ key }) { validateQueueKey(key); this.key = key; }
    async push(event) {
      validatePushEvents(event);
      await Promise.resolve();
      if (world.queueDown) throw new Error('queue refused');
      world.events.push({ queue: this.key, at: Date.now() + (event.delayInSeconds ?? 0) * 1000, ...structuredClone(event) });
      return { jobId: 'job' };
    }
  }

  // The reliability numbers: facts per visit, and the daily counts made of them.
  world.metrics = backendModule('pin-metrics.js', {
    kvs: storage.kvs, WhereConditions: { beginsWith: (prefix) => prefix }, console: quiet,
    pinRollout: () => world.rollout, isActivated: destination.isActivated, ...pinMetrics, ...safeError
  }, ['noteFacts', 'rebuildDailyCounts']);
  world.facts = (visit = visits[0]) => [...storage.data].filter(([key]) => key.startsWith(`pinfact:${visit.id}:`)).map(([, { value }]) => structuredClone(value));
  world.summary = async () => pinMetrics.totalsOf(await world.metrics.rebuildDailyCounts({ now: Date.now() }));

  world.pins = backendModule('visit-destination.js', {
    randomUUID, Queue, kvs: storage.kvs, console: quiet, ...world.metrics, ...pinMetrics,
    pinRollout: () => world.rollout,
    readVisitPin: jira.readVisitPin, ...account, ...rights, updateVisitFields,
    loadSpaces: async () => SITE_SPACES,
    refreshJob: async (key) => { world.refreshed.push(key); return world.refreshJob?.(key); },
    withRequestBudget: request.withRequestBudget, asksForAccess: request.asksForAccess,
    ...spaces, ...tickets, ...fieldVisitConfig, ...addressLock, ...pinRun, ...destination, ...pinPublish, ...safeError
  }, [
    'ensureLookup', 'readDestination', 'readPin', 'readPinRecord', 'withDestinations', 'publishDestination', 'withPinLock', 'PinBusyError',
    'confirmManualPin', 'retryPinLookup', 'PinRefusal', 'withCurrentPin', 'isContested',
    'enqueueLookup', 'pinRolloutIsOn', 'pinKey', 'pinLockKey', 'WORKER_LOCK_WAIT_MS'
  ]);

  class InvocationError { constructor(retryOptions) { this.retryOptions = retryOptions; } }
  world.lookup = async (map, query, where) => {
    const nth = world.mapCalls.filter((call) => call.map === map).length;
    world.mapCalls.push({ map, query, country: where });
    await Promise.resolve();
    const list = world.maps[map] ?? [];
    const answer = list[Math.min(nth, list.length - 1)];
    return typeof answer === 'function' ? answer({ map, query }) : structuredClone(answer);
  };
  world.worker = backendModule('pin-worker.js', {
    randomUUID, InvocationError, InvocationErrorCode: { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' },
    kvs: storage.kvs, console: quiet,
    lookupProvider: (...args) => world.lookup(...args),
    withRequestBudget: request.withRequestBudget,
    ...pinRun, ...pinPublish, ...safeError, ...world.pins,
    publishDestination: async (message) => { world.published.push(message); return world.pins.publishDestination(message); }
  }, ['runPinAttempt', 'pinLookup']);

  /** What the page or an event does: the visit's ticket in, with its pin. */
  world.ensure = (visit = visits[0], options = {}) => world.pins.ensureLookup(visit.ticket({ country }), { spaces: SITE_SPACES, ...options });
  world.deliver = (event, extra = {}) => world.worker.pinLookup({ ...event, ...extra });
  world.drain = async () => {
    for (let i = 0; world.events.length; i++) {
      if (i > 50) throw new Error('The queue never emptied.');
      const event = world.events.shift();
      if (event.at > Date.now()) clock.tick(event.at - Date.now());
      await world.deliver(event);
    }
  };
  world.record = (visit = visits[0]) => structuredClone(storage.data.get(world.pins.pinKey(visit.id))?.value);
  /** Calls since the last look. */
  world.costs = () => ({ maps: world.mapCalls.splice(0).length, jira: world.jiraCalls.splice(0).length, storage: storage.counts(), events: world.events.length });
  return world;
}

/**
 * src/visit-destination.js as the other files get it with the rollout off:
 * the real thing, on storage, a queue and Jira that must not be touched.
 */
export const pinsOff = (() => {
  const never = (what) => () => { throw new Error(`${what} was used while the rollout is off`); };
  return backendModule('visit-destination.js', {
    randomUUID, Queue: class { push = never('the queue'); }, kvs: { get: never('storage'), set: never('storage'), delete: never('storage') },
    pinRollout: () => ({}), readVisitPin: never('Jira'), loadSpaces: never('storage'), refreshJob: never('the job list'),
    getAppAccountId: never('Jira'), updateVisitFields: never('Jira'), withRequestBudget: request.withRequestBudget, asksForAccess: request.asksForAccess,
    viewerPinRights: never('Jira'), writePinAsViewer: never('Jira'), noteFacts: never('storage'),
    ...spaces, ...tickets, ...fieldVisitConfig, ...addressLock, ...pinRun, ...destination, ...pinPublish, ...safeError
  }, ['withDestinations', 'ensureLookup', 'pinRolloutIsOn', 'readPin', 'readDestination']);
})();
/** The same for src/rovo-actions.js: no pin of the new kind, so no frozen trip. */
export const rovoOffPins = {
  readPin: pinsOff.readPin, readTripPin: async (visit) => ((await pinsOff.readPin(visit)).policy === 'legacy' ? null : assert.fail('a new pin while the rollout is off')),
  projectDestination: destination.projectDestination, failureLabel: safeError.failureLabel
};
