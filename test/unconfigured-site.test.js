// A site where Field Trip is installed but not set up (no saved settings):
// every entry point answers "not set up" and touches nothing in Jira. The
// workflow validator's own cases are in workflow-validator.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rovoOffPins } from './pin-fixture.js';
import { backendModule } from './backend-fixture.js';
import * as http from '../src/lib/http.js';
import * as config from '../src/config.js';
import * as spaces from '../src/spaces.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as dispatchGrid from '../src/lib/dispatch-grid.js';
import * as rovoAnswers from '../src/lib/rovo-answers.js';
import * as rovoDecide from '../src/lib/rovo-decide.js';
import * as coordinates from '../src/lib/coordinates.js';
import * as request from '../src/lib/request.js';
import { NOT_SET_UP } from '../src/lib/settings-check.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

const NOT_SET_UP_SITE = { spaces: {}, timeZone: null };

/** Counts every Jira or storage call a module makes. */
function spy() {
  const calls = [];
  const record = (name) => async (...args) => { calls.push(name); return { ok: true, status: 200, json: async () => ({}) }; };
  return {
    calls,
    api: { asUser: () => ({ requestJira: record('asUser') }), asApp: () => ({ requestJira: record('asApp') }), fetch: record('fetch') },
    kvs: { get: record('kvs.get'), set: record('kvs.set'), delete: record('kvs.delete'), setSecret: record('kvs.setSecret') },
    record
  };
}

test('every Rovo action answers "not set up", without a Jira call', async () => {
  const s = spy();
  const rovo = backendModule('rovo-actions.js', {
    api: s.api,
    route: (strings, ...values) => strings.reduce((path, part, i) => path + part + (values[i] ?? ''), ''),
    NeedsAuthenticationError: class extends Error {},
    requestJiraWithDeadline: request.requestJiraWithDeadline,
    withRequestBudget: request.withRequestBudget,
    ...config,
    loadSite: async () => NOT_SET_UP_SITE,
    NOT_SET_UP,
    assignablePeople: s.record('assignablePeople'),
    assignVisit: s.record('assignVisit'),
    dispatchSpaces: s.record('dispatchSpaces'),
    loadDecideBrief: s.record('loadDecideBrief'),
    loadDispatchGrid: s.record('loadDispatchGrid'),
    searchVisits: s.record('searchVisits'),
    getRun: s.record('getRun'),
    RUN_REFUSAL: 'refused',
    saveBrief: s.record('saveBrief'),
    savePicks: s.record('savePicks'),
    getTechnicianStatus: s.record('getTechnicianStatus'),
    ...rovoDecide,
    ...spaces,
    ...coordinates,
    ...dispatchGrid,
    ...rovoOffPins,
    ...rovoAnswers,
    console: { log() {}, error() {} }
  }, ['rovoNeedsAttention', 'rovoDispatchBrief', 'rovoPutPicks', 'rovoVisitCandidates', 'rovoTechnicianDay',
    'rovoAssignVisit', 'rovoVisitTrail', 'rovoPeriodSummary']);

  const payload = { issueKey: 'FV-1', space: 'FV', runId: 'r-1', technician: 'Asha', technicianAccountId: 'a-1', from: '2026-12-01', to: '2026-12-10' };
  for (const [name, action] of Object.entries(rovo)) {
    assert.deepEqual(await action(payload, { accountId: 'manager' }), { error: NOT_SET_UP }, name);
  }
  assert.deepEqual(s.calls, []);
});

function technicianApp(site, s, overrides = {}) {
  const session = { accountId: 'tech-1', checkedAt: Date.now(), expiresAt: Date.now() + 60000 };
  return backendModule('technician-app.js', {
    ...http, ...config, ...spaces, ...fieldVisitConfig,
    NOT_SET_UP,
    getSession: async () => session,
    loadSite: async () => site,
    readMobileTrip: async () => null,
    forgetUserTokens: s.record('forgetUserTokens'),
    deleteSession: s.record('deleteSession'),
    listJobs: s.record('listJobs'),
    getTechnicianStatus: s.record('getTechnicianStatus'),
    getJobsVersion: async () => 1,
    getPreferences: async () => ({}),
    handleMobileTrip: s.record('handleMobileTrip'),
    console: { warn() {}, error() {} },
    ...overrides
  }, ['handleApi']);
}

test('the technician API answers "not set up" to every request but Sign out, without a Jira call', async () => {
  const s = spy();
  const app = technicianApp(NOT_SET_UP_SITE, s);
  for (const name of ['me', 'listJobs', 'startDay', 'mobileTrip', 'transitionJob', 'startTrip']) {
    const reply = await app.handleApi({ name, issueKey: 'FV-1' }, { headers: {} });
    assert.equal(reply.statusCode, 409, name);
    assert.deepEqual(JSON.parse(reply.body), { error: NOT_SET_UP, code: 'NOT_SET_UP' }, name);
  }
  assert.deepEqual(s.calls, []);

  // A technician can still sign out, so their tokens are forgotten.
  const signOut = await app.handleApi({ name: 'signOut' }, { headers: {} });
  assert.equal(signOut.statusCode, 200);
  assert.deepEqual(s.calls, ['forgetUserTokens', 'deleteSession']);
});

test('sign-in on a site that is not set up stops before any Atlassian or storage call', async () => {
  const s = spy();
  class SignInError extends Error { constructor(code) { super(code); this.code = code; } }
  const auth = backendModule('atlassian-auth.js', {
    api: s.api, kvs: s.kvs, webTrigger: {},
    process: { env: { ATLASSIAN_CLIENT_ID: 'id', ATLASSIAN_CLIENT_SECRET: 'secret' } },
    ...config, ...spaces,
    console: { warn() {}, error() {} }
  }, ['finishSignIn', 'SignInError']);
  await assert.rejects(
    auth.finishSignIn({ code: 'code', state: 'state', installContext: 'ari:cloud:jira::site/abc', spaces: {} }),
    (error) => error.code === 'not_set_up'
  );
  assert.deepEqual(s.calls, []);
});

test('issue events on a site that is not set up touch nothing', async () => {
  const s = spy();
  const jobs = backendModule('jobs.js', {
    kvs: s.kvs,
    getProjectIssue: s.record('getProjectIssue'),
    getOpenJobsFor: s.record('getOpenJobsFor'),
    ...spaces, ...fieldVisitConfig,
    console: { warn() {}, error() {} }
  }, ['handleIssueEvent']);
  const event = { eventType: 'avi:jira:updated:issue', issue: { key: 'FV-1', fields: { project: { id: '11924' } } } };
  await jobs.handleIssueEvent(event, {});
  await jobs.handleIssueEvent({ ...event, issue: { key: 'FV-1', fields: {} } }, {});
  assert.deepEqual(s.calls, []);

  const visits = backendModule('visit-jira.js', {
    api: s.api, kvs: s.kvs,
    createTripCapture: () => async () => ({}), createTripRecovery: () => async () => null,
    getRoute: s.record('getRoute'),
    ...fieldVisitConfig,
    console: { warn() {}, error() {} }
  }, ['stampAssignment']);
  await visits.stampAssignment(event, {});
  assert.deepEqual(s.calls, []);
});

test('issue events from a space this site has not configured touch nothing', async () => {
  const s = spy();
  const jobs = backendModule('jobs.js', {
    kvs: s.kvs,
    getProjectIssue: s.record('getProjectIssue'),
    ...spaces, ...fieldVisitConfig,
    console: { warn() {}, error() {} }
  }, ['handleIssueEvent']);
  const event = { eventType: 'avi:jira:updated:issue', issue: { key: 'XX-1', fields: { project: { id: '99999' } } } };
  await jobs.handleIssueEvent(event, MGTECHDEMO_SPACES);
  assert.deepEqual(s.calls, []);
});

test('the manager page is told the site is not set up, so it opens Set up', async () => {
  const s = spy();
  class Resolver {
    constructor() { this.defs = {}; }
    define(name, fn) { this.defs[name] = fn; }
    getDefinitions() { return this.defs; }
  }
  const index = backendModule('index.js', {
    Resolver, NeedsAuthenticationError: class extends Error {}, ...config, ...spaces,
    loadSite: async () => NOT_SET_UP_SITE,
    loadSpaces: async () => ({}),
    loadDispatchGrid: s.record('loadDispatchGrid'),
    handleTechnicianRequest: s.record('handleTechnicianRequest'),
    withRequestBudget: request.withRequestBudget,
    console: { error() {} }
  }, ['managerHandler']);
  assert.deepEqual(await index.managerHandler.getDispatchGrid({ payload: {} }), { success: true, notSetUp: true });
  assert.deepEqual(s.calls, []);
});
