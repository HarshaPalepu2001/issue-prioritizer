// One map call each (src/pin-providers.js), and what a failed lookup may say
// in logs, replies and errors. Every address, key and point here is made up.
import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import api from '@forge/api';
import { backendModule } from './backend-fixture.js';
import { pinsOff } from './pin-fixture.js';
import * as request from '../src/lib/request.js';
import * as config from '../src/config.js';
import * as geocoding from '../src/lib/geocoding.js';
import * as distance from '../src/lib/distance.js';
import * as spaces from '../src/spaces.js';
import * as tickets from '../src/lib/tickets.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as coordinates from '../src/lib/coordinates.js';
import * as tripCapture from '../src/lib/trip-capture.js';
import * as addressLock from '../src/lib/address-lock.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

const providers = await import('../src/pin-providers.js').catch(() => ({}));
const safe = await import('../src/lib/safe-error.js').catch(() => ({}));
const lookup = (...args) => { assert.equal(typeof providers.lookupProvider, 'function'); return providers.lookupProvider(...args); };

const KEY = 'FAKE_KEY_123';
const ADDRESS = '7 PrivateFixture House, Sample Street, Sample Nagar 560999';
const PRIVATE = /FAKE_KEY|PrivateFixture|https?:|12\.5|77\.5/;
const realFetch = api.fetch;
const realConsole = Object.fromEntries(['log', 'info', 'warn', 'error'].map((name) => [name, console[name]]));
let logs;

beforeEach(() => {
  logs = [];
  process.env.GEOAPIFY_API_KEY = KEY;
  process.env.OLA_MAPS_API_KEY = KEY;
  // As Node prints them: an Error's own properties and stack count too.
  for (const name of Object.keys(realConsole)) console[name] = (...args) => logs.push(args.map((arg) => inspect(arg, { depth: 9 })).join(' '));
});
afterEach(() => {
  Object.assign(console, realConsole);
  api.fetch = realFetch;
  delete process.env.GEOAPIFY_API_KEY;
  delete process.env.OLA_MAPS_API_KEY;
});

const reply = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body)
});
const answers = (answer) => {
  const urls = [];
  api.fetch = async (url) => { urls.push(new URL(url)); return typeof answer === 'function' ? answer(url) : answer; };
  return urls;
};

const geoapifyResult = (over = {}) => ({ lat: 12.5, lon: 77.5, formatted: '7 Sample House', postcode: '560999', country_code: 'in', result_type: 'building', rank: { confidence: 1 }, ...over });
const olaResult = (over = {}) => ({ name: 'Sample House', formatted_address: 'Sample House, Sample Street', types: ['premise'], geometry: { location: { lat: 12.5, lng: 77.5 } }, address_components: [{ types: ['postal_code'], long_name: '560999' }], ...over });
const body = {
  geoapify: (results) => ({ results, query: { parsed: { postcode: '560999' } } }),
  ola: (results) => ({ geocodingResults: results, status: 'ok' })
};
const PROVIDERS = ['geoapify', 'ola'];

for (const provider of PROVIDERS) {
  const good = provider === 'geoapify' ? geoapifyResult() : olaResult();
  const badPoint = (value) => (provider === 'geoapify' ? geoapifyResult({ lat: value }) : olaResult({ geometry: { location: { lat: value, lng: 77.5 } } }));

  test(`${provider}: a good answer is evidence, asked once`, async () => {
    const urls = answers(reply(200, body[provider]([good])));
    const outcome = await lookup(provider, ADDRESS, 'in');
    assert.equal(outcome.kind, 'ok');
    assert.equal(outcome.matches.length, 1);
    assert.equal(outcome.matches[0].kind, 'building');
    assert.equal(outcome.matches[0].postcode, '560999');
    assert.equal(outcome.parsedPostcode, provider === 'geoapify' ? '560999' : undefined);
    assert.equal(urls.length, 1);
    assert.equal(urls[0].searchParams.get(provider === 'geoapify' ? 'text' : 'address'), ADDRESS);
    assert.deepEqual(logs, []);
  });

  test(`${provider}: no key asks nothing and is a configuration problem`, async () => {
    delete process.env[provider === 'geoapify' ? 'GEOAPIFY_API_KEY' : 'OLA_MAPS_API_KEY'];
    const urls = answers(reply(200, body[provider]([good])));
    const outcome = await lookup(provider, ADDRESS, 'in');
    assert.deepEqual([outcome.kind, outcome.matches, urls.length], ['configuration', [], 0]);
  });

  for (const [name, answer, kind] of [
    ['401', () => reply(401, { message: `${KEY} ${ADDRESS}` }), 'configuration'],
    ['403', () => reply(403, { message: `${KEY} ${ADDRESS}` }), 'configuration'],
    ['400 echoing the key and address', () => reply(400, `bad: https://maps.example/?apiKey=${KEY}&text=${ADDRESS}`), 'invalid'],
    ['503', () => reply(503, `down: ${KEY} ${ADDRESS}`), 'temporary'],
    ['500', () => reply(500, `down: ${KEY} ${ADDRESS}`), 'temporary'],
    ['a network error naming the URL', () => { throw Object.assign(new TypeError(`fetch https://maps.example/?apiKey=${KEY}&text=${ADDRESS} failed`), { url: `https://maps.example/${KEY}` }); }, 'temporary'],
    ['a body cut off', () => ({ ...reply(200, {}), json: async () => { throw new TypeError(`terminated https://maps.example/${KEY}`); } }), 'temporary'],
    ['malformed JSON', () => reply(200, `<html>${KEY} ${ADDRESS}`), 'invalid'],
    ['JSON the fetch library could not read', () => ({ ...reply(200, {}), json: async () => { throw Object.assign(new Error(`invalid json response body at https://maps.example/${KEY}`), { name: 'FetchError', type: 'invalid-json' }); } }), 'invalid'],
    ['an answer with no list', () => reply(200, { nothing: ADDRESS }), 'invalid'],
    ['null', () => reply(200, 'null'), 'invalid'],
    ['a list that is not one', () => reply(200, body[provider]({ 0: good })), 'invalid'],
    ['text for a point', () => reply(200, body[provider]([badPoint('north')])), 'invalid'],
    ['a list for a point', () => reply(200, body[provider]([badPoint([12.5])])), 'invalid'],
    ['true for a point', () => reply(200, body[provider]([badPoint(true)])), 'invalid'],
    ['no point', () => reply(200, body[provider]([badPoint(null)])), 'invalid'],
    ['a latitude of 95', () => reply(200, body[provider]([badPoint(95)])), 'invalid'],
    ['no results', () => reply(200, body[provider]([])), 'empty']
  ]) {
    test(`${provider}: ${name} is '${kind}', asked once, and repeats nothing private`, async () => {
      const urls = answers(answer);
      const outcome = await lookup(provider, ADDRESS, 'in');
      assert.equal(outcome.kind, kind);
      assert.deepEqual(outcome.matches, []);
      assert.equal(urls.length, 1, 'no lower-layer retry');
      assert.doesNotMatch(JSON.stringify([logs, outcome]), PRIVATE);
    });
  }

  test(`${provider}: one impossible point does not hide a good one`, async () => {
    answers(reply(200, body[provider]([badPoint('north'), good])));
    const outcome = await lookup(provider, ADDRESS, 'in');
    assert.equal(outcome.kind, 'ok');
    assert.equal(outcome.matches.length, 1);
  });

  test(`${provider}: 429 is temporary, keeps the whole Retry-After and is not asked again`, async () => {
    const urls = answers(reply(429, `slow down ${KEY}`, { 'retry-after': '120' }));
    const outcome = await lookup(provider, ADDRESS, 'in');
    assert.equal(outcome.kind, 'temporary');
    assert.equal(outcome.retryAfterMs, 120000);
    assert.equal(outcome.cause, 'rate-limited');
    assert.equal(urls.length, 1);
  });

  const limit = provider === 'geoapify' ? 18000 : 10000;
  test(`${provider}: a call that never answers ends at ${limit / 1000} s, or earlier when the worker has less time left`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
    const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
    for (const [budget, endsAt] of [[60000, limit], [4000, 4000]]) {
      let signal, outcome;
      api.fetch = (_, options) => { signal = options.signal; return new Promise(() => {}); };
      request.withRequestBudget(() => lookup(provider, ADDRESS, 'in'), { timeoutMs: budget }).then((value) => { outcome = value; });
      await settle();
      t.mock.timers.tick(endsAt - 1);
      await settle();
      assert.equal(outcome, undefined, 'still waiting');
      t.mock.timers.tick(1);
      await settle();
      assert.deepEqual([outcome?.kind, outcome?.cause, signal.aborted], ['temporary', 'timeout', true]);
    }
  });
}

test('an unknown provider is a programming error, not an outcome', async () => {
  await assert.rejects(async () => lookup('google', ADDRESS, 'in'), /provider/i);
});

test('Geoapify is asked for several matches near the given country; the customer\'s own words are never its evidence', async () => {
  const urls = answers(reply(200, body.geoapify([geoapifyResult({ formatted: undefined })])));
  const { matches } = await lookup('geoapify', ADDRESS, 'au');
  assert.equal(urls[0].searchParams.get('limit'), '5');
  assert.equal(urls[0].searchParams.get('bias'), 'countrycode:au');
  assert.equal(matches[0].formattedAddress, '');
});

test('Ola saying "zero_results" without a list is an empty answer', async () => {
  answers(reply(200, { status: 'zero_results' }));
  assert.equal((await lookup('ola', ADDRESS, 'in')).kind, 'empty');
});

test('a failed Geoapify call does not stop Ola from answering', async () => {
  const urls = answers((url) => {
    if (url.includes('geoapify')) throw new Error(`lost https://maps.example/${KEY}`);
    return reply(200, body.ola([olaResult()]));
  });
  const [geoapify, ola] = await Promise.all(PROVIDERS.map((provider) => lookup(provider, ADDRESS, 'in')));
  assert.deepEqual([geoapify.kind, ola.kind, urls.length], ['temporary', 'ok', 2]);
});

// ── What a failure may say ────────────────────────────────────────────────

test('failureLabel names the kind of failure and where, never its text', () => {
  assert.equal(typeof safe.failureLabel, 'function');
  assert.equal(safe.failureLabel(new request.RequestTimeoutError()), 'UPSTREAM_TIMEOUT 504');
  assert.equal(safe.failureLabel(Object.assign(new Error(ADDRESS), { status: 400, details: ADDRESS })), 'Error 400');
  assert.equal(safe.failureLabel(Object.assign(new Error('Loading FV-1 failed: Jira returned 403'), { status: 403, details: ADDRESS })), 'Loading FV-1 failed: Jira returned 403');
  const label = safe.failureLabel(new TypeError(`${ADDRESS}\n    at ${KEY}`));
  assert.match(label, /^TypeError at pin-providers\.test\.js:\d+$/);
  assert.equal(safe.failureLabel(Object.assign(new Error('x'), { code: `see https://${KEY}` })).includes(KEY), false);
  assert.equal(safe.failureLabel(undefined), 'Error');
  assert.equal(safe.failureLabel(ADDRESS), 'Error');
});

test('safeMessage passes on only wording this app wrote', () => {
  assert.equal(safe.safeMessage(new request.UpstreamRateLimitError(), 'fallback'), 'The upstream service is rate limiting requests.');
  assert.equal(safe.safeMessage(Object.assign(new Error('Searching tickets failed: Jira returned 403'), { status: 403 }), 'fallback'), 'Searching tickets failed: Jira returned 403');
  assert.equal(safe.safeMessage(new Error(`request to https://x/${KEY} failed`), 'fallback'), 'fallback');
  assert.equal(safe.safeMessage(Object.assign(new Error(`${ADDRESS}: Jira returned 500`), { status: 503 }), 'fallback'), 'fallback');
  assert.equal(safe.safeMessage(null, 'fallback'), 'fallback');
});

// ── The queue page's lookup, end to end ───────────────────────────────────

const geoModule = (extra = {}) => backendModule('geo.js', {
  api, kvs: { get: async () => null, set: async () => {} },
  requestWithDeadline: request.requestWithDeadline,
  ...config, ...geocoding, ...safe, ...pinsOff,
  geocodeWithOla: async () => [],
  ...extra
}, ['attachLocations', 'geocodePending', 'locateTickets', 'WAITING']);

const queue = (geo, count) => {
  class Resolver {
    constructor() { this.defs = {}; }
    define(name, fn) { this.defs[name] = fn; }
    getDefinitions() { return this.defs; }
  }
  return backendModule('index.js', {
    Resolver, NeedsAuthenticationError: class extends Error {},
    ...config, ...spaces, ...distance, ...safe, ...geo,
    withRequestBudget: request.withRequestBudget,
    ...tickets, viewerCanDispatch: async () => true,
    searchVisits: async () => ({ tickets: Array.from({ length: count }, (_, i) => ({ key: `FV-${i + 1}`, projectId: '11924', address: ADDRESS, country: 'in' })) }),
    loadSite: async () => ({ spaces: MGTECHDEMO_SPACES }),
    handleTechnicianRequest: async () => {}
  }, ['handler']).handler.geocodePendingTickets({ context: { accountId: 'viewer', extension: { project: { key: 'FV', id: '11924' } } } });
};

test('a provider body, URL or key never reaches the queue page or the log', async () => {
  for (const answer of [
    reply(400, `bad: https://maps.example/?apiKey=${KEY}&text=${ADDRESS}`),
    reply(200, `<html>${ADDRESS}`),
    () => { throw new Error(`fetch https://maps.example/?apiKey=${KEY}&text=${ADDRESS} failed`); }
  ]) {
    answers(answer);
    const result = await queue(geoModule(), 2);
    assert.equal(result.success, true);
    assert.equal(result.processed, 2);
    assert.doesNotMatch(JSON.stringify([logs, result]), PRIVATE);
    assert.ok(logs.length, 'the failure is still logged');
  }
});

test('storage that fails while saving a pin says nothing private either', async () => {
  answers(reply(200, body.geoapify([geoapifyResult()])));
  const kvs = { get: async () => null, set: async () => { throw Object.assign(new Error(`cannot store ${ADDRESS}`), { context: { value: ADDRESS } }); } };
  const result = await queue(geoModule({ kvs }), 1);
  assert.deepEqual([result.processed, result.remaining, result.results[0].success, result.results[0].retryable], [1, 0, false, true]);
  assert.doesNotMatch(JSON.stringify([logs, result]), PRIVATE);

  const broken = { get: async () => { throw new Error(`cannot read ${ADDRESS}`); } };
  const failed = await queue(geoModule({ kvs: broken }), 1);
  assert.equal(failed.success, false);
  assert.doesNotMatch(JSON.stringify([logs, failed]), PRIVATE);
});

test('a timeout at item one of five leaves four untouched, and says the first can be tried again', async () => {
  answers(async () => { throw new request.RequestTimeoutError(); });
  const result = await queue(geoModule(), 5);
  assert.equal(result.processed, 1);
  assert.equal(result.remaining, 4);
  assert.deepEqual(result.results.map(({ issueKey, success, retryable }) => ({ issueKey, success, retryable })), [{ issueKey: 'FV-1', success: false, retryable: true }]);
});

test('a refused request or a missing key is not offered as "try again"', async () => {
  answers(reply(400, 'no'));
  assert.equal((await queue(geoModule(), 1)).results[0].retryable, false);
  delete process.env.GEOAPIFY_API_KEY;
  const missing = (await queue(geoModule(), 1)).results[0];
  assert.equal(missing.retryable, false);
  assert.match(missing.message, /GEOAPIFY_API_KEY is missing/);
});

// ── Jira's answers on the lookup and publication paths ────────────────────

const jiraRefusal = () => Object.assign(new Error('Writing visit fields on FV-1 failed: Jira returned 400'), { status: 400, details: `{"errors":{"customfield_1":"${ADDRESS} 12.5, 77.5"}}` });

test('Jira\'s error body is not logged when locating, publishing or restoring a site', async () => {
  const jobs = backendModule('jobs.js', {
    ...spaces, ...tickets, ...fieldVisitConfig, ...config, ...safe,
    kvs: { get: async () => null },
    getProjectIssue: async () => { throw jiraRefusal(); }
  }, ['handleIssueEvent']);
  await jobs.handleIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key: 'FV-1', fields: { project: { id: '11924' } } } }, MGTECHDEMO_SPACES);

  const space = MGTECHDEMO_SPACES['11924'];
  // visit-jira.js has a tripFields of its own.
  const { tripFields, ...tripRules } = tripCapture;
  const visits = backendModule('visit-jira.js', {
    ...fieldVisitConfig, ...coordinates, ...tripRules, ...addressLock, ...safe, ...pinsOff,
    createTripCapture: () => () => {}, createTripRecovery: () => () => {},
    api: { asApp: () => ({}) }, route: () => '',
    WAITING: 'Waiting for geocoding',
    kvs: { get: async () => null, set: async () => {} },
    requestJiraWithDeadline: async () => { throw jiraRefusal(); }
  }, ['syncSiteCoordinates', 'lockSite']);
  const ticket = { key: 'FV-1', projectId: '11924', statusId: '10842', address: ADDRESS, siteCoordinatesText: null, bestPoint: { latitude: 12.5, longitude: 77.5, precision: 'exact' }, locationStatus: 'Geocoded' };
  assert.deepEqual(await visits.syncSiteCoordinates([ticket], MGTECHDEMO_SPACES), [ticket]);
  await visits.lockSite({ eventType: 'avi:jira:updated:issue', issue: { key: 'FV-1', fields: { project: { id: '11924' } } }, changelog: { items: [{ fieldId: space.addressField }] } }, MGTECHDEMO_SPACES);

  assert.equal(logs.length, 3, logs.join('\n'));
  assert.doesNotMatch(JSON.stringify(logs), PRIVATE);
});
