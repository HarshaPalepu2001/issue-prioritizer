import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rovoOffPins } from './pin-fixture.js';
import { backendModule } from './backend-fixture.js';
import * as request from '../src/lib/request.js';
import * as config from '../src/config.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as workflowValidatorLib from '../src/lib/workflow-validator.js';
import * as spaces from '../src/spaces.js';
import * as tickets from '../src/lib/tickets.js';
import * as transitionScreen from '../src/lib/transition-screen.js';
import * as rovoDecide from '../src/lib/rovo-decide.js';
import * as dispatchGrid from '../src/lib/dispatch-grid.js';
import * as rovoAnswers from '../src/lib/rovo-answers.js';
import * as coordinates from '../src/lib/coordinates.js';
import * as geocoding from '../src/lib/geocoding.js';
import * as safeError from '../src/lib/safe-error.js';
import * as tokens from '../src/lib/tokens.js';
import * as techStatus from '../src/lib/technician-status.js';
import * as mobileTrips from '../src/lib/mobile-trips.js';
import * as distance from '../src/lib/distance.js';
import { NOT_SET_UP } from '../src/lib/settings-check.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

// This site's settings, as src/settings.js loadSite gives them.
const SITE = { spaces: MGTECHDEMO_SPACES, timeZone: 'Asia/Kolkata' };

class NeedsAuthenticationError extends Error {
  constructor(message = 'OAuth consent required') {
    super(message);
    this.name = 'NeedsAuthenticationError';
  }
}

const route = (strings, ...values) => strings.reduce((path, part, index) => path + part + (values[index] ?? ''), '');
const adapter = (client, path, options, policy) => {
  assert.equal(typeof request.requestJiraWithDeadline, 'function');
  return request.requestJiraWithDeadline(client, path, options, policy || { timeoutMs: 5, totalTimeoutMs: 10, retries: 0 });
};
const fastFetchAdapter = (fetchFn, url, options, policy) =>
  request.requestWithDeadline(fetchFn, url, options, policy || { timeoutMs: 5, totalTimeoutMs: 10, retries: 0 });
const ensureOk = async (reply, action = 'Request') => {
  if (!reply.ok) {
    const e = new Error(`${action} failed: Jira returned ${reply.status}`);
    e.status = reply.status;
    throw e;
  }
};
const jsonReply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
  json: async () => body
});
function visit(fetch) {
  return backendModule('visit-jira.js', { api: { asApp: () => ({ requestJira: fetch }) }, route,
    requestJiraWithDeadline: adapter, visitFieldsToRead: () => [], createTripCapture: () => () => {}, createTripRecovery: () => () => {},
    ensureOk: async reply => { if (!reply.ok) { const e = new Error('refused'); e.status = reply.status; throw e; } }
  }, ['getVisitIssue', 'updateVisitFields', 'transitionAsApp', 'getProperty', 'setProperty']);
}
for (const [name, run, method] of [
  ['fresh issue read', api => api.getVisitIssue('FV-1'), 'GET'],
  ['capture fields write', api => api.updateVisitFields('FV-1', { field: 'fact' }), 'PUT'],
  ['trip transition', api => api.transitionAsApp('FV-1', '21'), 'POST'],
  ['receipt read', api => api.getProperty('FV-1', 'fieldtrip.capture.start'), 'GET'],
  ['receipt write', api => api.setProperty('FV-1', 'fieldtrip.capture.start', {}), 'PUT']
]) {
  test(`Forge trip ${name} uses bounded adapter without replay`, async () => {
    let calls = 0, signal;
    const api = visit(async (_, options = {}) => { calls++; signal = options.signal;
      assert.equal(options.method || 'GET', method);
      await new Promise(resolve => setTimeout(resolve, 20));
      return { ok: true, status: 200, json: async () => ({ fields: {}, value: 'fixture' }) };
    });
    await assert.rejects(run(api), e => e.code === 'UPSTREAM_TIMEOUT' && e.uncertain === (method !== 'GET'));
    assert.equal(calls, 1); assert.equal(signal.aborted, true);
  });
}
test('workflow screen read uses bounded POST once, preserving its fallback', async () => {
  let calls = 0, signal;
  const api = backendModule('workflow-rules.js', { api: { asApp: () => ({ requestJira: async (_, options) => {
    calls++; signal = options.signal; await new Promise(resolve => setTimeout(resolve, 20));
    return { ok: true, status: 200, json: async () => ({ workflows: [{}] }) };
  } }) }, route, requestJiraWithDeadline: adapter, kvs: { get: async () => null, set: async () => {} }, workflowRulesFrom: () => ({ loaded: true }), console: { warn() {} }
  }, ['getTransitionRules']);
  assert.deepEqual(await api.getTransitionRules('11924', '10001'), {});
  assert.equal(calls, 1); assert.equal(signal.aborted, true);
});

test('workflow-validator validateVisit sets 20s budget and fails closed with COULD_NOT_CHECK on timeout', async () => {
  let calls = 0, signal, budgetTimeoutMs;
  const validator = backendModule('workflow-validator.js', {
    api: {
      asApp: () => ({
        requestJira: async (_, options = {}) => {
          calls++;
          signal = options.signal;
          return new Promise(() => {});
        }
      })
    },
    route,
    kvs: { get: async () => null, set: async () => {} },
    requestJiraWithDeadline: request.requestJiraWithDeadline,
    withRequestBudget: (work, opts = {}) => {
      budgetTimeoutMs = opts.timeoutMs;
      return request.withRequestBudget(work, { timeoutMs: 10 });
    },
    ...fieldVisitConfig,
    ...workflowValidatorLib,
    getAppAccountId: async () => 'app-account',
    loadSpaces: async () => MGTECHDEMO_SPACES,
    console: { log() {}, warn() {}, error() {} }
  }, ['validateVisit']);

  const reply = await validator.validateVisit({ issue: { key: 'FV-1' }, transition: { to: { id: '10893' } } });
  assert.equal(budgetTimeoutMs, 20000);
  assert.equal(calls, 1);
  assert.equal(signal.aborted, true);
  assert.deepEqual(reply, { result: false, errorMessage: fieldVisitConfig.COULD_NOT_CHECK });
});

function dispatchModule(requestJira, extra = {}) {
  return backendModule('dispatch.js', {
    api: { asUser: () => ({ requestJira }) },
    NeedsAuthenticationError,
    route,
    requestJiraWithDeadline: adapter,
    ...config,
    ensureOk,
    readCachedJobs: async () => [],
    readRegisteredTrips: async () => [],
    locateTickets: async (list) => list,
    fetchPairs: async () => null,
    learnTraffic: async () => {},
    getDuty: async () => null,
    listTechnicianLocations: async () => [],
    getTransitionRules: async () => ({}),
    ...spaces,
    ...tickets,
    ...transitionScreen,
    ...rovoDecide,
    ...dispatchGrid,
    console: { warn() {} },
    ...extra
  }, ['assignVisit', 'assignablePeople', 'searchVisits']);
}

test('dispatch assignVisit does not replay PUT on timeout and returns { ok: false, error }', async () => {
  let putCalls = 0, putSignal;
  const mod = dispatchModule(async (path, options = {}) => {
    const method = options.method || 'GET';
    if (path.includes('/mypermissions')) return jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true } } });
    if (path.includes('/transitions')) return jsonReply(200, { transitions: [] });
    if (path.includes('/assignee') && method === 'PUT') {
      putCalls++;
      putSignal = options.signal;
      return new Promise(() => {});
    }
    if (path.includes('/issue/FV-1')) return jsonReply(200, { fields: { project: { id: '11924' }, issuetype: { id: '10001' }, status: { id: '10842' }, assignee: null } });
    throw new Error(`Unexpected path: ${method} ${path}`);
  });

  const result = await mod.assignVisit('FV-1', 'tech-1', {}, null, {}, SITE);
  assert.equal(putCalls, 1);
  assert.equal(putSignal.aborted, true);
  assert.equal(result.ok, false);
  assert.equal(typeof result.error, 'string');
  assert.ok(result.error.length > 0);
});

test('dispatch assignVisit does not replay POST on timeout and preserves NeedsAuthenticationError', async () => {
  let postCalls = 0, postSignal;
  const mod = dispatchModule(async (path, options = {}) => {
    const method = options.method || 'GET';
    if (path.includes('/mypermissions')) return jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true } } });
    if (path.endsWith('/transitions') && method === 'POST') {
      postCalls++;
      postSignal = options.signal;
      return new Promise(() => {});
    }
    if (path.includes('/transitions?expand=transitions.fields')) {
      return jsonReply(200, { transitions: [{ id: '11', to: { id: '10842' }, fields: {} }] });
    }
    if (path.includes('/issue/FV-1')) return jsonReply(200, { fields: { project: { id: '11924' }, issuetype: { id: '10001' }, status: { id: '1' }, assignee: null } });
    throw new Error(`Unexpected path: ${method} ${path}`);
  });

  const result = await mod.assignVisit('FV-1', 'tech-1', {}, null, {}, SITE);
  assert.equal(postCalls, 1);
  assert.equal(postSignal.aborted, true);
  assert.equal(result.ok, false);
  assert.ok(result.error.length > 0);

  let authCalls = 0;
  const authMod = dispatchModule(async (path, options = {}) => {
    const method = options.method || 'GET';
    if (path.includes('/mypermissions')) return jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true } } });
    if (path.endsWith('/transitions') && method === 'POST') {
      authCalls++;
      throw new NeedsAuthenticationError();
    }
    if (path.includes('/transitions?expand=transitions.fields')) {
      return jsonReply(200, { transitions: [{ id: '11', to: { id: '10842' }, fields: {} }] });
    }
    if (path.includes('/issue/FV-1')) return jsonReply(200, { fields: { project: { id: '11924' }, issuetype: { id: '10001' }, status: { id: '1' }, assignee: null } });
    throw new Error(`Unexpected path: ${method} ${path}`);
  });
  await assert.rejects(authMod.assignVisit('FV-1', 'tech-1', {}, null, {}, SITE), e => e instanceof NeedsAuthenticationError);
  assert.equal(authCalls, 1);
});

test('dispatch getAsUser and postAsUser bound hung Jira responses cleanly', async () => {
  let getSignal, postCalls = 0, postSignal;
  const mod = dispatchModule(async (path, options = {}) => {
    if ((options.method || 'GET') === 'POST') {
      postCalls++;
      postSignal = options.signal;
      return new Promise(() => {});
    }
    getSignal = options.signal;
    return new Promise(() => {});
  });

  await assert.rejects(mod.assignablePeople({ key: 'FV' }), e => e.code === 'UPSTREAM_TIMEOUT');
  assert.equal(getSignal.aborted, true);

  await assert.rejects(mod.searchVisits('project = 11924', spaces.spaceById('11924', MGTECHDEMO_SPACES), 10), e => e.code === 'UPSTREAM_TIMEOUT' && e.uncertain === true);
  assert.equal(postCalls, 1);
  assert.equal(postSignal.aborted, true);
});

test('rovo-actions bound hung Jira read and POST search responses within request budget', async () => {
  let getSignal, postCalls = 0, postSignal;
  const rovo = backendModule('rovo-actions.js', {
    api: {
      asUser: () => ({
        requestJira: async (_, options = {}) => {
          if ((options.method || 'GET') === 'POST') {
            postCalls++;
            postSignal = options.signal;
            return new Promise(() => {});
          }
          getSignal = options.signal;
          return new Promise(() => {});
        }
      })
    },
    NeedsAuthenticationError,
    route,
    requestJiraWithDeadline: request.requestJiraWithDeadline,
    withRequestBudget: (work) => request.withRequestBudget(work, { timeoutMs: 50 }),
    ...rovoOffPins,
    ...config,
    assignablePeople: async () => [],
    assignVisit: async () => ({ ok: true }),
    dispatchSpaces: async () => [],
    loadDecideBrief: async () => ({}),
    loadDispatchGrid: async () => ({}),
    searchVisits: async () => ({ tickets: [], complete: true }),
    getRun: async () => null,
    RUN_REFUSAL: 'refused',
    saveBrief: async () => {},
    savePicks: async () => {},
    ...rovoDecide,
    getTechnicianStatus: async () => ({}),
    loadSite: async () => SITE,
    loadReportFields: async (space) => space.visit.reportFields ?? {},
    NOT_SET_UP,
    ...spaces,
    ...coordinates,
    ...dispatchGrid,
    ...rovoAnswers,
    console: { log() {}, error() {} }
  }, ['rovoVisitTrail', 'rovoPeriodSummary']);

  const trail = await rovo.rovoVisitTrail({ issueKey: 'FV-1' }, {});
  assert.equal(getSignal.aborted, true);
  assert.match(trail.error, /^Field Trip could not answer:/);

  const summary = await rovo.rovoPeriodSummary({ space: 'FV', from: '2026-12-01', to: '2026-12-10' }, {});
  assert.equal(postCalls, 1);
  assert.equal(postSignal.aborted, true);
  assert.match(summary.error, /^Field Trip could not answer:/);
});

test('rovo trail: an empty stamp comes from the ticket history, named; a refused history is said, not hidden', async () => {
  const stamp = MGTECHDEMO_SPACES[11924].visit.fields.tripStartedAt;
  const answers = { history: { status: 200, body: { isLast: true, values: [{ created: '2026-12-07T10:00:00.000+0530', items: [{ fieldId: stamp, toString: '2026-12-07T10:00:00.000+0530' }] }] } } };
  const build = () => backendModule('rovo-actions.js', {
    api: {
      asUser: () => ({
        requestJira: async (path) => {
          const text = String(path);
          const reply = text.startsWith('/forms/') ? { status: 404, body: {} } : text.includes('/sla?') ? { status: 200, body: { isLastPage: true, values: [] } } : text.includes('/changelog') ? answers.history
            : text.includes('/properties/') ? { status: 404, body: {} }
              : { status: 200, body: { key: 'FV-1', fields: { project: { id: '11924' }, summary: 'x', status: { id: '10893', name: 'En Route' } } } };
          return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
        }
      })
    },
    NeedsAuthenticationError,
    route,
    requestJiraWithDeadline: request.requestJiraWithDeadline,
    withRequestBudget: (work) => request.withRequestBudget(work, { timeoutMs: 2000 }),
    ...rovoOffPins,
    ...config,
    assignablePeople: async () => [],
    assignVisit: async () => ({ ok: true }),
    dispatchSpaces: async () => [],
    loadDecideBrief: async () => ({}),
    loadDispatchGrid: async () => ({}),
    searchVisits: async () => ({ tickets: [], complete: true }),
    getRun: async () => null,
    RUN_REFUSAL: 'refused',
    saveBrief: async () => {},
    savePicks: async () => {},
    ...rovoDecide,
    getTechnicianStatus: async () => ({}),
    loadSite: async () => SITE,
    loadReportFields: async (space) => space.visit.reportFields ?? {},
    NOT_SET_UP,
    ...spaces,
    ...coordinates,
    ...dispatchGrid,
    ...rovoAnswers,
    console: { log() {}, error() {} }
  }, ['rovoVisitTrail']);

  const filled = await build().rovoVisitTrail({ issueKey: 'FV-1' }, {});
  assert.equal(filled.error, undefined, filled.error);
  assert.equal(filled.timeline.tripStartedAt, '7 Dec 2026, 10:00');
  assert.deepEqual(filled.fromTicketHistory, ['tripStartedAt']);
  assert.equal(filled.historyError, undefined);

  answers.history = { status: 403, body: {} };
  const refused = await build().rovoVisitTrail({ issueKey: 'FV-1' }, {});
  assert.equal(refused.timeline.tripStartedAt, 'not recorded', 'nothing is guessed when the history cannot be read');
  assert.equal(refused.historyError, 'Jira answered 403 reading the change history.');
});

test('rovo trail: a space set up before its report fields were saved still answers with them, in one issue read', async () => {
  const older = structuredClone(MGTECHDEMO_SPACES);
  delete older[11924].visit.reportFields;
  const learned = { workSummary: 'customfield_1', customerSignedOff: 'customfield_3' };
  const reads = [];
  const asked = [];
  const rovo = backendModule('rovo-actions.js', {
    api: {
      asUser: () => ({
        requestJira: async (path) => {
          const text = String(path);
          reads.push(text);
          const reply = text.startsWith('/forms/') ? { status: 404, body: {} } : text.includes('/sla?') ? { status: 200, body: { isLastPage: true, values: [] } } : text.includes('/changelog') ? { status: 200, body: { isLast: true, values: [{ created: '2026-12-07T10:00:00.000+0530', items: [{ fieldId: 'customfield_3', toString: 'Yes' }] }] } }
            : text.includes('/properties/') ? { status: 404, body: {} }
              : { status: 200, body: { key: 'FV-1', fields: { project: { id: '11924' }, status: { name: 'Visit Complete' }, customfield_1: 'Replaced the filter.' } } };
          return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
        }
      })
    },
    NeedsAuthenticationError,
    route,
    requestJiraWithDeadline: request.requestJiraWithDeadline,
    withRequestBudget: (work) => request.withRequestBudget(work, { timeoutMs: 2000 }),
    ...rovoOffPins,
    ...config,
    loadSite: async () => ({ ...SITE, spaces: older }),
    loadReportFields: async (space) => { asked.push(space.id); return learned; },
    NOT_SET_UP,
    ...spaces,
    ...coordinates,
    ...dispatchGrid,
    ...rovoDecide,
    ...rovoAnswers,
    console: { log() {}, error() {} }
  }, ['rovoVisitTrail']);

  const trail = await rovo.rovoVisitTrail({ issueKey: 'FV-1' }, {});
  assert.equal(trail.error, undefined, trail.error);
  assert.deepEqual(asked, ['11924']);
  assert.equal(trail.completion.workSummary, 'Replaced the filter.');
  assert.equal(trail.completion.customerSignedOff, 'Yes');
  assert.deepEqual(trail.fromTicketHistory, ['customerSignedOff']);
  assert.deepEqual(trail.fieldsNotSetUp, ['customerSignOffName', 'revisitRequired', 'feedbackCallDate', 'feedbackLoggedBy']);
  const issueReads = reads.filter((path) => /\/issue\/FV-1\?fields=/.test(path));
  assert.equal(issueReads.length, 2, 'the space, then the trail: no extra Jira read');
  assert.match(issueReads[1], /fields=\*all&expand=names$/);
  assert.equal(reads.filter((path) => path.startsWith('/forms/')).length, 1, 'no forms on the visit: only the list is read');
  assert.deepEqual(reads.filter((path) => path.includes('/sla?')), ['/rest/servicedeskapi/request/FV-1/sla?start=0&limit=50'], 'its SLAs, once');
});

test('geo geocodePending bounds hung Geoapify fetch and stops remaining batch items on UPSTREAM_TIMEOUT', async (t) => {
  // Mock timers: Geoapify's 18 s limit is reached without waiting for it.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const prevKey = process.env.GEOAPIFY_API_KEY;
  process.env.GEOAPIFY_API_KEY = 'fixture-key';
  let fetchCalls = 0, fetchSignal, reply;
  try {
    const geo = backendModule('geo.js', {
      api: {
        fetch: async (_, options = {}) => {
          fetchCalls++;
          fetchSignal = options.signal;
          return new Promise(() => {});
        }
      },
      kvs: { get: async () => null, set: async () => {} },
      requestWithDeadline: fastFetchAdapter,
      ...config,
      geocodeWithOla: async () => [],
      ...geocoding,
      ...safeError,
      console: { error() {} }
    }, ['geocodePending', 'WAITING']);

    const pending = geo.geocodePending([
      { key: 'FV-1', address: '12 MG Road, Bengaluru 560001', locationStatus: geo.WAITING },
      { key: 'FV-2', address: '34 Indiranagar, Bengaluru 560038', locationStatus: geo.WAITING }
    ], 5).then((value) => { reply = value; });

    await settle();
    t.mock.timers.tick(17999);
    await settle();
    assert.equal(reply, undefined, 'Geoapify has its full 18 s');
    assert.equal(fetchSignal.aborted, false);
    t.mock.timers.tick(1);
    await pending;

    assert.equal(fetchCalls, 1);
    assert.equal(fetchSignal.aborted, true);
    assert.equal(reply.results.length, 1);
    assert.equal(reply.results[0].issueKey, 'FV-1');
    assert.equal(reply.results[0].success, false);
    assert.equal(reply.results[0].retryable, true);
    assert.deepEqual([reply.processed, reply.remaining], [1, 1]);
    assert.equal(reply.tickets[1].locationStatus, geo.WAITING);
  } finally {
    if (prevKey === undefined) delete process.env.GEOAPIFY_API_KEY;
    else process.env.GEOAPIFY_API_KEY = prevKey;
  }
});

test('sessions authorizedNativePositions bounds hung permissions GET and search POST cleanly', async () => {
  const readAll = async (prefix) => {
    if (prefix === 'mobiletrip:') {
      return new Map([['tech-1', { accountId: 'tech-1', projectId: '11924', issueKey: 'FV-1', phase: 'active' }]]);
    }
    return new Map();
  };

  let permCalls = 0, permSignal;
  const hangPerm = backendModule('sessions.js', {
    randomUUID: () => '00000000-0000-0000-0000-000000000000',
    kvs: { get: async () => null, set: async () => {}, delete: async () => {}, query: () => ({}) },
    WhereConditions: { beginsWith: () => {} },
    api: {
      asUser: () => ({
        requestJira: async (_, options = {}) => {
          permCalls++;
          permSignal = options.signal;
          return new Promise(() => {});
        }
      })
    },
    route,
    requestJiraWithDeadline: adapter,
    ...tokens,
    ...config,
    ...techStatus,
    ...mobileTrips,
    ...spaces
  }, ['listTechnicianLocations']);

  await assert.rejects(hangPerm.listTechnicianLocations({ projectId: '11924' }, { readAll }), e => e.code === 'UPSTREAM_TIMEOUT');
  assert.equal(permCalls, 1);
  assert.equal(permSignal.aborted, true);

  let searchCalls = 0, searchSignal;
  const hangSearch = backendModule('sessions.js', {
    randomUUID: () => '00000000-0000-0000-0000-000000000000',
    kvs: { get: async () => null, set: async () => {}, delete: async () => {}, query: () => ({}) },
    WhereConditions: { beginsWith: () => {} },
    api: {
      asUser: () => ({
        requestJira: async (path, options = {}) => {
          if (path.includes('/mypermissions')) {
            return jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true } } });
          }
          searchCalls++;
          searchSignal = options.signal;
          assert.equal(options.method, 'POST');
          return new Promise(() => {});
        }
      })
    },
    route,
    requestJiraWithDeadline: adapter,
    ...tokens,
    ...config,
    ...techStatus,
    ...mobileTrips,
    ...spaces
  }, ['listTechnicianLocations']);

  await assert.rejects(hangSearch.listTechnicianLocations({ projectId: '11924' }, { readAll }), e => e.code === 'UPSTREAM_TIMEOUT' && e.uncertain === true);
  assert.equal(searchCalls, 1);
  assert.equal(searchSignal.aborted, true);
});

test('technician locations use the configured space status when authorizing trip positions', async () => {
  let checked;
  const trip = { accountId: 'tech-1', projectId: '11924', issueKey: 'FV-1', phase: 'active' };
  const sessions = backendModule('sessions.js', {
    randomUUID: () => 'test', kvs: {}, WhereConditions: {},
    api: { asUser: () => ({ requestJira: async (path) => path.includes('/mypermissions')
      ? jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true } } })
      : jsonReply(200, { issues: [{ key: 'FV-1', fields: { assignee: { displayName: 'Tech' } } }] }) }) },
    route, requestJiraWithDeadline: adapter, ...tokens, ...config, ...techStatus, ...mobileTrips,
    positionForIssue: (_trip, _issue, options) => { checked = options; return null; }
  }, ['listTechnicianLocations']);
  await sessions.listTechnicianLocations({ projectId: '11924', space: MGTECHDEMO_SPACES['11924'] }, {
    readAll: async (prefix) => prefix === 'mobiletrip:' ? new Map([['tech-1', trip]]) : new Map()
  });
  assert.equal(checked.enRouteStatus, '10893');
});

test('index queue-page resolvers rethrow NeedsAuthenticationError untouched instead of { success: false }', async () => {
  class Resolver {
    constructor() { this.defs = {}; }
    define(name, fn) { this.defs[name] = fn; }
    getDefinitions() { return this.defs; }
  }
  const indexModule = (overrides = {}) =>
    backendModule('index.js', {
      Resolver,
      NeedsAuthenticationError,
      ...config,
      getTickets: async () => [],
      attachLocations: async (list) => list,
      geocodePending: async () => ({ processed: 0, remaining: 0, results: [] }),
      WAITING: 'Waiting for geocoding',
      fetchPairs: async () => null,
      learnTraffic: async () => {},
      listTechnicianLocations: async () => [],
      getAppUrl: async () => 'https://fixture',
      loadSite: async () => SITE,
      loadSpaces: async () => SITE.spaces,
      ...spaces,
      handleIssueEvent: async () => {},
      stampAssignment: async () => {},
      ...distance,
      handleTechnicianRequest: async () => ({ statusCode: 200 }),
      ...techStatus,
      assignVisit: async () => ({ ok: true }),
      dispatchSpaces: async () => [],
      loadAssignForm: async () => ({}),
      loadDispatchGrid: async () => ({}),
      loadVisitDispatch: async () => ({ mode: 'none' }),
      getLiveTrip: async () => ({}),
      withRequestBudget: request.withRequestBudget,
      createRun: async () => ({ runId: 'r-1' }),
      getRun: async () => null,
      latestRun: async () => null,
      readPicks: async () => ({ picks: {}, revisions: {} }),
      RUN_REFUSAL: 'refused',
      subscribeToken: async () => ({}),
      ...rovoDecide,
      ...safeError,
      console: { error() {} },
      ...overrides
    }, ['handler']);

  const authError = new NeedsAuthenticationError();
  const authMod = indexModule({
    getTickets: async () => { throw authError; },
    listTechnicianLocations: async () => { throw authError; }
  });
  const req = { context: { extension: { project: { key: 'DIST' } } } };
  for (const name of ['getProjectTickets', 'geocodePendingTickets', 'listTechnicians']) {
    await assert.rejects(authMod.handler[name](req), e => e === authError && e instanceof NeedsAuthenticationError);
  }

  const ordinaryError = new Error('Jira unavailable');
  const errMod = indexModule({
    getTickets: async () => { throw ordinaryError; },
    listTechnicianLocations: async () => { throw ordinaryError; }
  });
  assert.equal((await errMod.handler.getProjectTickets(req)).success, false);
  assert.equal((await errMod.handler.geocodePendingTickets(req)).success, false);
  assert.equal((await errMod.handler.listTechnicians(req)).success, false);
});
