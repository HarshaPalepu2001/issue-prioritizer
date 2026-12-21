// The Set up resolvers (src/setup.js) with fake Jira and storage: who may
// call them, one run at a time, and what the page gets back.

import test from 'node:test';
import assert from 'node:assert/strict';
import { countryFromLocale, createSetupHandlers, NOT_ADMIN, SetupRefusal } from '../src/setup.js';
import { MGTECHDEMO } from './fixtures/mgtechdemo-settings.js';

const INPUTS = { name: 'Field Visits', key: 'NFV', people: ['lead-1'], country: 'in', timeZone: 'Asia/Kolkata' };

function memoryStore() {
  const data = new Map();
  return {
    data,
    get: async (key) => (data.has(key) ? structuredClone(data.get(key)) : undefined),
    set: async (key, value) => { data.set(key, structuredClone(value)); },
    delete: async (key) => { data.delete(key); }
  };
}

function handlers({ admin = true, clock = { now: 1000 }, jira = {}, store = memoryStore(), testNameTag, shareUrl } = {}) {
  const calls = [];
  const published = [];
  const userJira = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (path.startsWith('/rest/api/3/mypermissions')) return { status: 200, body: { permissions: { ADMINISTER: { havePermission: admin } } } };
    if (path === '/rest/api/3/myself') return { status: 200, body: { accountId: 'lead-1', displayName: 'Harsha', locale: 'en_IN', timeZone: 'Asia/Kolkata' } };
    if (path === '/rest/api/3/project/type/accessible') return { status: 200, body: [{ key: 'software' }, { key: 'service_desk' }] };
    const answer = jira[`${method} ${path.split('?')[0]}`];
    if (answer) return typeof answer === 'function' ? answer(body, path) : answer;
    return { status: 200, body: {} };
  };
  let ids = 0;
  const h = createSetupHandlers({
    userJira,
    appJira: async () => ({ status: 200, body: { accountId: 'app-account' } }),
    store,
    appIds: () => ({ appId: 'app-1', environmentId: 'env-1' }),
    testNameTag,
    appUrl: async () => 'https://example.test/technician',
    shareUrl: shareUrl || (async () => 'https://example.test/technician'),
    publishLink: async (spaces) => { published.push(Object.keys(spaces)); },
    saveSettings: async (record) => store.set('settings:spaces', record),
    now: () => clock.now,
    newId: () => `run-${++ids}`
  });
  return { h, calls, store, clock, published };
}

const refusal = (promise, pattern) => assert.rejects(promise, (error) => error instanceof SetupRefusal && pattern.test(error.message));

test('a non-admin gets isAdmin false from getSetupState and a refusal from every other call', async () => {
  const { h, calls } = handlers({ admin: false });
  assert.deepEqual(await h.getSetupState({}), { isAdmin: false });
  for (const [name, payload] of [['searchPeople', { query: 'pri' }], ['checkSpaceKey', { key: 'NFV' }], ['startSetup', INPUTS], ['runSetupStep', { runId: 'x' }], ['createTestVisit', { address: 'a' }]]) {
    await refusal(h[name](payload, {}), new RegExp(NOT_ADMIN));
  }
  assert.ok(calls.every((call) => call.includes('mypermissions')), 'nothing but the permission check reached Jira');
});

test('getSetupState: defaults from the admin\'s profile, not configured, no run', async () => {
  const { h } = handlers();
  const state = await h.getSetupState({});
  assert.equal(state.isAdmin, true);
  assert.equal(state.configured, false);
  assert.equal(state.run, null);
  assert.deepEqual(state.defaults, { name: 'Field Visits', key: 'FV', country: 'in', timeZone: 'Asia/Kolkata' });
  assert.deepEqual(state.me, { accountId: 'lead-1', displayName: 'Harsha' });
  assert.equal(state.technicianUrl, 'https://example.test/technician');
});

test('front door: Set up shows the link to share, and opening it publishes this site\'s link on every saved space', async () => {
  const none = handlers();
  await none.h.getSetupState({});
  assert.deepEqual(none.published, [], 'no spaces, nothing to publish');

  const store = memoryStore();
  await store.set('settings:spaces', MGTECHDEMO);
  const door = 'https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian.net/x1/AbCdEfGh123/go';
  const { h, published } = handlers({ store, shareUrl: async () => door });
  const state = await h.getSetupState({});
  assert.equal(state.technicianUrl, door, 'the door is what technicians are given');
  assert.deepEqual(published, [Object.keys(MGTECHDEMO.spaces)]);
});

test('checkSpaceKey passes Jira\'s words through; a bad pattern never reaches Jira', async () => {
  const { h, calls } = handlers({ jira: { 'GET /rest/api/3/projectvalidate/key': { status: 200, body: { errors: { projectKey: "Project 'FV' uses this project key." } } } } });
  assert.deepEqual(await h.checkSpaceKey({ key: 'FV' }), { free: false, message: "Project 'FV' uses this project key." });
  const asked = () => calls.filter((call) => call.includes('projectvalidate')).length;
  const before = asked();
  assert.equal((await h.checkSpaceKey({ key: 'fv' })).free, false);
  assert.equal(asked(), before);
});

test('searchPeople: people only, at least two letters', async () => {
  const { h } = handlers({
    jira: {
      'GET /rest/api/3/user/search': {
        status: 200,
        body: [
          { accountId: 'a', displayName: 'Priya Sharma', accountType: 'atlassian', active: true },
          { accountId: 'b', displayName: 'Automation', accountType: 'app', active: true },
          { accountId: 'c', displayName: 'Old', accountType: 'atlassian', active: false }
        ]
      }
    }
  });
  assert.deepEqual(await h.searchPeople({ query: 'p' }), { people: [] });
  assert.deepEqual(await h.searchPeople({ query: 'pri' }), { people: [{ accountId: 'a', displayName: 'Priya Sharma' }] });
});

test('startSetup checks inputs on the server and allows one unfinished run at a time', async () => {
  const { h, store } = handlers();
  await refusal(h.startSetup({ ...INPUTS, key: 'x' }, {}), /capital letters/);
  const run = await h.startSetup(INPUTS, { accountId: 'lead-1' });
  assert.equal(run.runId, 'run-1');
  assert.deepEqual(run.done, []);
  assert.equal(await store.get('setup:latest'), 'run-1');
  await refusal(h.startSetup(INPUTS, {}), /isn't finished/);
});

test('runSetupStep: a second tab waits while the first holds the run; a stale run is refused', async () => {
  const clock = { now: 1000 };
  const store = memoryStore();
  const { h } = handlers({ clock, store });
  const run = await h.startSetup(INPUTS, {});
  // Another call is running this run's step right now.
  await store.set('setup:run:run-1', { ...run, lease: { until: clock.now + 10000 } });
  const busy = await h.runSetupStep({ runId: 'run-1' }, {});
  assert.equal(busy.busy, true);
  assert.equal(busy.lease, undefined, 'the page never sees the lease');
  // The lease ends: the step runs (check, against the fake: key free, name free).
  clock.now += 20000;
  const after = await h.runSetupStep({ runId: 'run-1' }, {});
  assert.deepEqual(after.done, ['check']);
  assert.equal(after.failed, null);

  await refusal(h.runSetupStep({ runId: 'nope' }, {}), /not found/);
  await store.set('setup:latest', 'run-9');
  await refusal(h.runSetupStep({ runId: 'run-1' }, {}), /newer setup/);
});

test('createTestVisit only once the space is built and checked', async () => {
  const { h } = handlers();
  await refusal(h.createTestVisit({ address: '1 Main St' }), /Finish setup first/);
  await refusal(h.createTestVisit({ address: '  ' }), /Enter an address/);
});

async function finishedForTestVisit(addressAnswer, done = ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'portalForm', 'people', 'settings', 'ready', 'finish']) {
  const store = memoryStore();
  const sent = [];
  const { h, calls } = handlers({
    store,
    jira: {
      'GET /rest/api/3/field/search': addressAnswer,
      'POST /rest/api/3/issue': (body) => { sent.push(body); return { status: 201, body: { key: 'NFV-1' } }; }
    }
  });
  await store.set('setup:latest', 'r');
  await store.set('setup:run:r', {
    runId: 'r',
    done,
    ids: { projectId: '10100', issueTypeId: '10001', fields: { siteAddress: { id: 'customfield_1' }, visitType: { id: 'customfield_2', options: { Installation: '5', Repair: '6' } } } }
  });
  return { h, sent, calls };
}

const addressFieldOfType = (custom) => (body, path) => {
  assert.match(path, /[?&]id=customfield_1(&|$)/);
  return { status: 200, body: { values: [{ id: 'customfield_1', name: 'Site Address', schema: { type: 'string', custom: `com.atlassian.jira.plugin.system.customfieldtypes:${custom}` } }] } };
};

test('createTestVisit works at Finish in Jira too (the SLA check reads an Open visit), not before Ready passed', async () => {
  const atFinish = ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'portalForm', 'people', 'settings', 'ready'];
  const open = await finishedForTestVisit(addressFieldOfType('textarea'), atFinish);
  assert.deepEqual(await open.h.createTestVisit({ address: '1 Main St' }), { issueKey: 'NFV-1' });
  const early = await finishedForTestVisit(addressFieldOfType('textarea'), atFinish.slice(0, -1));
  await refusal(early.h.createTestVisit({ address: '1 Main St' }), /Finish setup first/);
  assert.equal(early.sent.length, 0);
});

test('createTestVisit makes a visit with the address and a Visit Type', async () => {
  const { h, sent } = await finishedForTestVisit(addressFieldOfType('textarea'));
  assert.deepEqual(await h.createTestVisit({ address: '1 Main St, Bengaluru 560001' }), { issueKey: 'NFV-1' });
  assert.deepEqual(sent[0].fields.customfield_2, { id: '6' });
  // Site Address is a multi-line field, as on FV: Jira wants its document format.
  assert.deepEqual(sent[0].fields.customfield_1, { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: '1 Main St, Bengaluru 560001' }] }] });
});

test('createTestVisit sends plain text to a single-line Site Address (spaces set up before 17 Dec)', async () => {
  const { h, sent } = await finishedForTestVisit(addressFieldOfType('textfield'));
  assert.deepEqual(await h.createTestVisit({ address: '1 Main St, Bengaluru 560001' }), { issueKey: 'NFV-1' });
  assert.equal(sent[0].fields.customfield_1, '1 Main St, Bengaluru 560001');
});

test('createTestVisit refuses, and creates nothing, when the Site Address field cannot be read', async () => {
  for (const answer of [{ status: 200, body: { values: [] } }, { status: 403, body: { errorMessages: ['No access'] } }]) {
    const { h, sent } = await finishedForTestVisit(answer);
    await refusal(h.createTestVisit({ address: '1 Main St' }), /could not read the Site Address field/);
    assert.equal(sent.length, 0);
  }
});

test('countryFromLocale', () => {
  assert.equal(countryFromLocale('en_IN'), 'in');
  assert.equal(countryFromLocale('en-GB'), 'gb');
  assert.equal(countryFromLocale('fr'), '');
  assert.equal(countryFromLocale(undefined), '');
});

test('runSetupStep: Forge asking for the admin\'s consent goes to the page untouched, and the run is not left locked', async () => {
  const store = memoryStore();
  let ask = true;
  // What @forge/api throws on forge-proxy-error NEEDS_AUTHENTICATION_ERR (prasadamlokesh, 14 Dec).
  const consent = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });
  const { h } = handlers({
    store,
    jira: {
      'GET /rest/api/3/projectvalidate/key': () => {
        if (ask) throw consent;
        return { status: 200, body: {} };
      }
    }
  });
  await h.startSetup(INPUTS, {});
  await assert.rejects(h.runSetupStep({ runId: 'run-1' }, {}), (error) => error === consent);
  const saved = await store.get('setup:run:run-1');
  assert.equal(saved.lease, undefined, 'no lease left behind');
  assert.equal(saved.failed, null, 'not shown as a failure');
  // The admin allows access; the same run carries on at once.
  ask = false;
  const after = await h.runSetupStep({ runId: 'run-1' }, {});
  assert.notEqual(after.busy, true);
  assert.deepEqual(after.done, ['check']);
});

test('runSetupStep: the readiness check gets the page\'s Rovo answer and this site\'s saved settings', async () => {
  const store = memoryStore();
  const { h } = handlers({ store });
  const done = ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'portalForm', 'people', 'settings'];
  await store.set('setup:latest', 'r');
  await store.set('setup:run:r', { runId: 'r', inputs: INPUTS, done, failed: null, warnings: [], ids: { projectId: '10100', fields: {}, screens: {}, statuses: {} } });
  await store.set('settings:spaces', { version: 1, timeZone: 'Asia/Kolkata', spaces: { 10100: {} } });

  const on = await h.runSetupStep({ runId: 'r', rovoEnabled: true }, {});
  const item = (run, id) => run.readiness.find((entry) => entry.id === id);
  assert.equal(on.failed.step, 'ready');
  assert.equal(item(on, 'dispatcher').ok, true);
  // The saved record fails its check here (an empty space), so the app runs nothing.
  assert.match(item(on, 'app').detail, /fail their check/);

  const unknown = await h.runSetupStep({ runId: 'r', rovoEnabled: 'yes' }, {});
  assert.match(item(unknown, 'dispatcher').detail, /Couldn't tell whether Rovo is on/);
});

// A space deleted in Jira (prasadamlokesh, 15 Dec: Harsha deleted FV 10004;
// Jira keeps it in the trash and answers 404 for it).
const GONE = { 'GET /rest/api/3/project/10004': { status: 404, body: { errorMessages: ["No project could be found with id '10004'."] } } };
const SETTINGS = (ids) => ({ version: 1, timeZone: 'Asia/Kolkata', spaces: Object.fromEntries(ids.map((id) => [id, MGTECHDEMO.spaces['11924'] && { ...MGTECHDEMO.spaces['11924'], id }])) });

test('a deleted space: its unfinished run is over, so a new setup can start', async () => {
  const store = memoryStore();
  const { h } = handlers({ store, jira: GONE });
  await store.set('setup:latest', 'old');
  await store.set('setup:run:old', { runId: 'old', inputs: INPUTS, done: ['check', 'project'], failed: null, warnings: [], ids: { projectId: '10004' } });
  assert.equal((await h.getSetupState({})).run, null);
  const started = await h.startSetup(INPUTS, { accountId: 'lead-1' });
  assert.equal(started.runId, 'run-1');
});

test('an unfinished run whose space still exists must be continued first', async () => {
  const store = memoryStore();
  const { h } = handlers({ store, jira: GONE });
  await store.set('setup:latest', 'old');
  await store.set('setup:run:old', { runId: 'old', inputs: INPUTS, done: ['check', 'project'], failed: null, warnings: [], ids: { projectId: '10100' } });
  assert.equal((await h.getSetupState({})).run.runId, 'old');
  await refusal(h.startSetup(INPUTS, {}), /isn't finished/);
});

test('opening Set up drops deleted spaces from the settings and keeps the rest', async () => {
  const store = memoryStore();
  const { h } = handlers({ store, jira: GONE });
  await store.set('settings:spaces', SETTINGS(['10004', '10100']));
  const state = await h.getSetupState({});
  assert.equal(state.configured, true);
  assert.deepEqual(Object.keys((await store.get('settings:spaces')).spaces), ['10100']);

  await store.set('settings:spaces', SETTINGS(['10004']));
  assert.equal((await h.getSetupState({})).configured, false);
  assert.deepEqual((await store.get('settings:spaces')).spaces, {});
});

test('a space Jira cannot answer about is kept (nothing dropped on a guess)', async () => {
  const store = memoryStore();
  const { h } = handlers({ store, jira: { 'GET /rest/api/3/project/10004': { status: 503, body: {} } } });
  await store.set('settings:spaces', SETTINGS(['10004']));
  await h.getSetupState({});
  assert.deepEqual(Object.keys((await store.get('settings:spaces')).spaces), ['10004']);
});

test('Start over drops an unfinished run that Jira has no space for, so a fresh setup can start', async () => {
  const store = memoryStore();
  const { h } = handlers({ store });
  await store.set('setup:latest', 'old');
  await store.set('setup:run:old', { runId: 'old', inputs: { ...INPUTS, name: 'Field Service', key: 'FS' }, done: ['check'], failed: { step: 'project', message: 'taken' }, warnings: [], ids: {} });
  assert.deepEqual(await h.discardSetup({ runId: 'old' }, {}), { discarded: true });
  assert.equal(await store.get('setup:latest'), undefined);
  assert.equal(await store.get('setup:run:old'), undefined);
  assert.equal((await h.getSetupState({})).run, null);
  assert.equal((await h.startSetup(INPUTS, { accountId: 'lead-1' })).runId, 'run-1');
});

test('Start over is refused once Jira has the space, and points to continuing it', async () => {
  const store = memoryStore();
  const { h } = handlers({ store });
  await store.set('setup:latest', 'old');
  await store.set('setup:run:old', { runId: 'old', inputs: INPUTS, done: ['check', 'project'], failed: null, warnings: [], ids: { projectId: '10100' } });
  await refusal(h.discardSetup({ runId: 'old' }, {}), /Continue its setup/);
  assert.equal(await store.get('setup:latest'), 'old');
});

test('Start over only drops the run that is still the unfinished one', async () => {
  const store = memoryStore();
  const { h } = handlers({ store });
  await store.set('setup:latest', 'new');
  await store.set('setup:run:new', { runId: 'new', inputs: INPUTS, done: [], failed: null, warnings: [], ids: {} });
  await refusal(h.discardSetup({ runId: 'old' }, {}), /no longer the unfinished one/);
  assert.equal(await store.get('setup:latest'), 'new');
});

test('Start over is for admins only', async () => {
  const { h } = handlers({ admin: false });
  await refusal(h.discardSetup({ runId: 'old' }, {}), new RegExp(NOT_ADMIN));
});

test('a test-names switch puts the space key on the run as its name tag; without it the run has none', async () => {
  const on = handlers({ testNameTag: (key) => key });
  await on.h.startSetup(INPUTS, { accountId: 'lead-1' });
  assert.equal((await on.store.get('setup:run:run-1')).inputs.nameTag, 'NFV');

  const off = handlers({ testNameTag: () => null });
  await off.h.startSetup(INPUTS, { accountId: 'lead-1' });
  assert.ok(!('nameTag' in (await off.store.get('setup:run:run-1')).inputs));

  const none = handlers();
  await none.h.startSetup(INPUTS, { accountId: 'lead-1' });
  assert.ok(!('nameTag' in (await none.store.get('setup:run:run-1')).inputs));
});
