import { test } from 'node:test';
import { readFileSync } from 'node:fs';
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
import { ALL_AREAS } from '../src/lib/fv-template.js';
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
    fetchRoadLegs: async () => null,
    ALL_AREAS,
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
  }, ['assignVisit', 'viewerCanDispatch', 'assignablePeople', 'loadAssignForm', 'searchVisits', 'loadVisitDispatch']);
}

test('the visit panel asks Jira nothing outside a field visit space, and only twice when nobody can be assigned', async () => {
  for (const [why, projectId, issueProject, statusId, havePermission, calls] of [
    ['another project', '10000', '10000', '1', true, 0],
    ["no project in Forge's context", undefined, '11924', '1', true, 0],
    ['trip started', '11924', '11924', '10893', true, 2],
    ['moved to another space', '11924', '11920', '1', true, 2],
    ['may not assign', '11924', '11924', '1', false, 2]
  ]) {
    let asked = 0;
    const { loadVisitDispatch } = dispatchModule(async (path) => {
      asked += 1;
      return path.includes('/mypermissions')
        ? jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission }, ASSIGN_ISSUES: { havePermission } } })
        : jsonReply(200, { fields: { project: { id: issueProject }, status: { id: statusId } } });
    });
    assert.deepEqual(await loadVisitDispatch('FV-1', projectId, SITE), { mode: 'none' }, why);
    assert.equal(asked, calls, why);
  }
});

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

// A space Set up made: Visit Region is required on "Assign technician" and the
// space has no region centres (Harsha, 26 Dec: "Fix … new-space assigning").
const FV_SPACE = MGTECHDEMO_SPACES['11924'];
const REGION_FIELD = FV_SPACE.visit.regions.field;
const siteWithCentres = (centres) => ({ ...SITE, spaces: { 11924: { ...FV_SPACE, visit: { ...FV_SPACE.visit, regions: { field: REGION_FIELD, centres } } } } });
const NEW_SPACE = siteWithCentres([]);

function regionAssign({ options = ['All areas', 'North', 'South'], onVisit = null } = {}) {
  const sent = [];
  const mod = dispatchModule(async (path, init = {}) => {
    if (path.includes('/mypermissions')) return jsonReply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true } } });
    if (path.endsWith('/transitions') && init.method === 'POST') { sent.push(JSON.parse(init.body).fields); return jsonReply(204, {}); }
    if (path.includes('/transitions?expand=transitions.fields')) {
      return jsonReply(200, { transitions: [{ id: '11', to: { id: '10842' }, fields: {
        assignee: { name: 'Assignee', required: true, schema: { type: 'user', system: 'assignee' } },
        [REGION_FIELD]: { name: 'Visit Region', required: true, schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' }, allowedValues: options.map((value, i) => ({ id: String(i + 1), value })) }
      } }] });
    }
    if (path.includes('/search/jql')) return jsonReply(200, { issues: [] });
    if (path.includes('/issue/FV-1')) return jsonReply(200, { fields: { project: { id: '11924' }, issuetype: { id: '10001' }, status: { id: '1' }, assignee: null, [REGION_FIELD]: onVisit } });
    throw new Error(`Unexpected path: ${init.method || 'GET'} ${path}`);
  }, { getDuty: async () => ({ onDuty: true }) });
  return { sent, ...mod };
}

test('new space: "Assign suggested" and the Dispatcher, which show no form, assign with All areas', async () => {
  for (const options of [{ fromPlan: true }, { withoutForm: true, expectedAssignee: null, notOnTrip: true }]) {
    const { sent, assignVisit } = regionAssign();
    assert.deepEqual(await assignVisit('FV-1', 'tech-1', {}, null, options, NEW_SPACE), { ok: true });
    assert.deepEqual(sent, [{ [REGION_FIELD]: { id: '1' }, assignee: { accountId: 'tech-1' } }]);
  }
});

test('new space: a region already on the visit is left alone', async () => {
  const { sent, assignVisit } = regionAssign({ onVisit: { id: '3', value: 'South' } });
  assert.deepEqual(await assignVisit('FV-1', 'tech-1', {}, null, { fromPlan: true }, NEW_SPACE), { ok: true });
  assert.deepEqual(sent, [{ assignee: { accountId: 'tech-1' } }]);
});

test('new space: on the page\'s own form the person still picks the region', async () => {
  const { sent, assignVisit, loadAssignForm } = regionAssign();
  const form = await loadAssignForm('FV-1', null, NEW_SPACE);
  assert.deepEqual(form.fields.map(({ id, value }) => [id, value]), [[REGION_FIELD, null]]);
  assert.match((await assignVisit('FV-1', 'tech-1', {}, null, { expectedAssignee: null }, NEW_SPACE)).error, /Visit Region/);
  assert.deepEqual(sent, []);
});

test('a space with region centres, or whose field has no All areas, still asks: no region is guessed', async () => {
  const centres = siteWithCentres([{ name: 'North', latitude: 13.1, longitude: 77.6 }]);
  assert.match((await regionAssign().assignVisit('FV-1', 'tech-1', {}, null, { fromPlan: true }, centres)).error, /Visit Region/);
  assert.match((await regionAssign({ options: ['North', 'South'] }).assignVisit('FV-1', 'tech-1', {}, null, { fromPlan: true }, NEW_SPACE)).error, /Visit Region/);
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
  // Only a text file small enough to read whole is opened; one Jira refuses or that fails is "not read".
  const attachment = [['text/plain', 10240], ['text/plain', 10241], ['image/jpeg', 20], ['application/json', 5], ['text/csv', 5]]
    .map(([mimeType, size], index) => ({ id: String(index + 1), filename: `f${index + 1}`, mimeType, size }));
  const files = {
    1: () => ({ ok: true, status: 200, text: async () => 'Fault E5' }),
    4: () => ({ ok: false, status: 403, text: async () => 'Forbidden' }),
    5: () => { throw Object.assign(new Error('gone'), { name: 'AbortError' }); }
  };
  const rovo = backendModule('rovo-actions.js', {
    api: {
      asUser: () => ({
        requestJira: async (path) => {
          const text = String(path);
          reads.push(text);
          if (text.includes('/attachment/content/')) return files[text.match(/content\/(\d+)\?redirect=false$/)[1]]();
          const reply = text.startsWith('/forms/') ? { status: 404, body: {} } : text.includes('/sla?') ? { status: 200, body: { isLastPage: true, values: [] } } : text.includes('/changelog') ? { status: 200, body: { isLast: true, values: [{ created: '2026-12-07T10:00:00.000+0530', items: [{ fieldId: 'customfield_3', toString: 'Yes' }] }] } }
            : text.includes('/properties/') ? { status: 404, body: {} }
              : { status: 200, body: { key: 'FV-1', fields: { project: { id: '11924' }, status: { name: 'Visit Complete' }, customfield_1: 'Replaced the filter.', attachment } } };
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
  assert.deepEqual(trail.evidence.attachments.map(({ contents }) => contents), ['Fault E5', 'not read', 'not read', 'not read', 'not read']);
  assert.equal(reads.filter((path) => path.includes('/attachment/content/')).length, 3);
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
        requestJira: async (path, options = {}) => {
          if (!path.includes('/mypermissions')) return jsonReply(200, { issues: [] });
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

function queueModule(overrides = {}) {
  class Resolver {
    constructor() { this.defs = {}; }
    define(name, fn) { this.defs[name] = fn; }
    getDefinitions() { return this.defs; }
  }
  return backendModule('index.js', {
    Resolver, NeedsAuthenticationError, ...config, ...tickets, ...spaces, ...distance, ...techStatus,
    ...safeError, loadSite: async () => SITE,
    handleTechnicianRequest: async () => ({}),
    withRequestBudget: request.withRequestBudget,
    viewerCanDispatch: async () => true,
    WAITING: 'Waiting for geocoding',
    learnTraffic: async () => {},
    console: { error() {} },
    ...overrides
  }, ['handler', 'managerHandler']);
}

test("the gadget's settings get the names of the spaces only, without the plan being worked out", async () => {
  const { managerHandler } = queueModule({ dispatchSpaces: async () => [{ id: '1', key: 'FV', name: 'Field Visits', entry: { visit: {} } }] });
  assert.deepEqual(await managerHandler.getDispatchGrid({ payload: { spacesOnly: true } }), {
    success: true, spaces: [{ id: '1', key: 'FV', name: 'Field Visits' }]
  });
});

const queueRequest = { context: { accountId: 'viewer', extension: { project: { id: '11924', key: 'FV' } } } };
const queueCalls = ['getProjectTickets', 'geocodePendingTickets', 'listTechnicians'];

test('queue resolvers pass through Forge consent and fail closed on other errors', async () => {
  const authError = new NeedsAuthenticationError();
  const auth = queueModule({ viewerCanDispatch: async () => { throw authError; } });
  const failure = queueModule({ searchVisits: async () => { throw new Error('Private Jira details'); } });
  for (const name of queueCalls) {
    await assert.rejects(auth.handler[name](queueRequest), e => e === authError);
    const reply = await failure.handler[name](queueRequest);
    assert.equal(reply.success, false);
    assert.doesNotMatch(reply.message, /Private/);
  }
});

test('the queue refuses missing, unconfigured or inconsistent context even with a valid payload', async () => {
  const calls = [];
  const record = async () => { calls.push('read'); return []; };
  const { handler } = queueModule({
    viewerCanDispatch: record, searchVisits: record, listTechnicianLocations: record,
    assignablePeople: record, attachLocations: record, geocodePending: record, fetchRoadLegs: record
  });
  for (const project of [undefined, {}, { key: 'FV' }, { id: '11924' }, { key: 'FV', id: '11920' }, { key: 'OTHER', id: '444' }]) {
    for (const name of queueCalls) {
      const reply = await handler[name]({ context: { accountId: 'viewer', extension: { project } }, payload: queueRequest.context.extension });
      assert.equal(reply.success, false, name);
    }
  }
  for (const name of queueCalls) {
    assert.equal((await handler[name]({ context: { extension: queueRequest.context.extension } })).success, false);
  }
  assert.deepEqual(calls, []);
});

test('each queue resolver checks both project permissions before searching, reading status or calling maps', async () => {
  for (const [browse, assign, status] of [[true, false, 200], [false, true, 200], [true, true, 403], [true, 'false', 200]]) {
    const calls = [];
    const dispatch = dispatchModule(async (path) => {
      calls.push(path);
      return jsonReply(status, { permissions: { BROWSE_PROJECTS: { havePermission: browse }, ASSIGN_ISSUES: { havePermission: assign } } });
    });
    const record = async () => { calls.push('unexpected'); return []; };
    const { handler } = queueModule({
      ...dispatch, listTechnicianLocations: record, attachLocations: record, geocodePending: record, fetchRoadLegs: record
    });
    for (const name of queueCalls) {
      const reply = await handler[name](queueRequest);
      assert.equal(reply.success, false);
      assert.deepEqual(reply.tickets ?? reply.technicians ?? reply.results, []);
    }
    assert.equal(calls.length, 3);
    for (const path of calls) assert.match(path, /mypermissions\?projectId=11924&permissions=BROWSE_PROJECTS,ASSIGN_ISSUES/);
  }
});

test('queue uses viewer-visible tickets and assignable people for progress, positions, routing and geocoding', async () => {
  const now = new Date().toISOString();
  const dayStartedAt = new Date(Date.now() - 60000).toISOString();
  const agent = (accountId) => ({ accountId, accountType: 'atlassian', displayName: accountId });
  const issue = (key, id, accountId) => ({ key, id: '200', fields: {
    project: { id }, assignee: agent(accountId), status: { id: '10893', statusCategory: { key: 'indeterminate' } },
    summary: 'Visible job', reporter: { emailAddress: 'private@example.org' }, description: 'Private description',
    [MGTECHDEMO_SPACES['11924'].addressField]: 'Visible address'
  } });
  const visible = issue('FV-1', '11924', 'member');
  const hidden = { key: 'FV-2', summary: 'Hidden job', doneAt: now };
  const other = { key: 'DIST-7', summary: 'Other space', doneAt: now };
  const calls = [], routed = [], geocoded = [];
  const requestJira = async (path, options) => {
    calls.push(path);
    if (path.includes('/mypermissions')) return jsonReply(200, { permissions: {
      BROWSE_PROJECTS: { havePermission: true }, ASSIGN_ISSUES: { havePermission: true }
    } });
    if (path.includes('/user/assignable/search?project=FV&')) return jsonReply(200, [agent('member'), agent('shared'), agent('legacy')]);
    if (path.includes('/search/jql')) {
      const { jql } = JSON.parse(options.body);
      if (jql.startsWith('key IN')) return jsonReply(200, { issues: [visible] });
      assert.match(jql, /^project = 11924 AND /);
      return jsonReply(200, { issues: [visible, issue('DIST-7', '11920', 'shared')], isLast: true });
    }
    throw new Error('Unexpected Jira call');
  };
  const point = { latitude: 12, longitude: 77, receivedAt: now, recordedAt: now };
  const records = {
    'techduty:': ['member', 'shared', 'legacy', 'outsider'].map(id => [id, { displayName: id, onDuty: true, dayStartedAt }]),
    'techpos:': [['legacy', point], ['outsider', point], ['shared', { ...point, issueKey: other.key }]],
    'techloc:': [
      ['member', { currentJob: { key: 'FV-1', summary: 'Stale' }, nextJob: hidden, openJobs: 98, doneToday: [other, hidden] }],
      ['shared', { currentJob: other, nextJob: { key: 'FV-1' }, openJobs: 42, doneToday: [other] }]
    ],
    'mobiletrip:': [['member', { phase: 'active', projectId: '11924', issueKey: 'FV-1', accountId: 'member', latest: point }]]
  };
  const sessions = backendModule('sessions.js', {
    ...config, ...spaces, ...techStatus, ...mobileTrips, ...tickets, api: { asUser: () => ({ requestJira }) }, route,
    requestJiraWithDeadline: adapter
  }, ['listTechnicianLocations']);
  const { handler } = queueModule({
    ...dispatchModule(requestJira),
    listTechnicianLocations: (args) => sessions.listTechnicianLocations(args, {
      readAll: async (prefix) => new Map(records[prefix]), readNativeTrips: (read) => read('mobiletrip:')
    }),
    attachLocations: async (rows) => rows.map(row => ({ ...row, latitude: 12.1, longitude: 77.1 })),
    fetchRoadLegs: async (pairs) => { routed.push(...pairs.map(p => p.from.accountId)); return null; },
    geocodePending: async (rows) => { geocoded.push(...rows.map(row => row.key)); return { results: [] }; }
  });
  const req = { ...queueRequest, payload: { projectKey: 'DIST', projectId: '11920' } };
  const page = await handler.getProjectTickets(req);
  assert.equal(page.success, true);
  assert.deepEqual(page.tickets.map(t => t.key), ['FV-1']);
  assert.equal(page.tickets[0].nearestTechnician.displayName, 'member');
  assert.doesNotMatch(JSON.stringify(page), /private@example|Private description/);
  assert.deepEqual(routed, ['member']);
  const team = await handler.listTechnicians(req);
  assert.equal(team.success, true);
  assert.deepEqual(page.technicians, team.technicians);
  const byId = new Map(team.technicians.map(t => [t.accountId, t]));
  assert.deepEqual([...byId.keys()].sort(), ['legacy', 'member', 'shared']);
  assert.equal(byId.get('member').currentJob.summary, 'Visible job');
  assert.equal(byId.get('member').openJobs, 1);
  assert.equal(byId.get('member').latitude, 12);
  assert.equal(byId.get('shared').latitude, null);
  assert.equal(byId.get('legacy').latitude, null);
  assert.equal(byId.get('shared').nextJob, null);
  assert.equal(byId.get('shared').openJobs, 0);
  assert.doesNotMatch(JSON.stringify(team), /FV-2|DIST-7|Hidden job|Other space|Stale|outsider/);
  assert.equal((await handler.geocodePendingTickets(req)).success, true);
  assert.deepEqual(geocoded, ['FV-1']);
  assert.equal(calls.filter(path => path.includes('/user/assignable/')).length, 2);
});

test('queue page: when pinning new addresses fails, the queue that has loaded stays', async () => {
  const source = readFileSync(new URL('../static/hello-world/src/App.js', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('async function readQueue()'), source.indexOf('useEffect(() => {\n    loadData(true)'));
  const shown = {};
  const set = (name) => (value) => { shown[name] = value; };
  const load = (pinning) => new Function('invoke', 'setTickets', 'setTechnicians', 'setGeoMessage', 'setError', 'setLoading', 'setLastUpdated', `${code} return loadData();`)(
    async (name) => (name === 'getProjectTickets' ? { success: true, tickets: ['FV-1'], technicians: ['tech'], pendingGeocoding: 1 } : pinning()),
    set('tickets'), set('technicians'), set('message'), set('error'), () => {}, () => {}
  );
  for (const pinning of [async () => ({ success: false, message: 'Busy' }), async () => { throw new Error('Busy'); }]) {
    await load(pinning);
    assert.deepEqual(shown, { tickets: ['FV-1'], technicians: ['tech'], message: 'Busy', error: '' });
  }
});

test('plain queue positions follow visible assignments, and reopened work is counted once', async () => {
  const space = MGTECHDEMO_SPACES['11920'];
  const accountId = 'tech';
  const now = new Date().toISOString();
  const job = { key: 'DIST-1', summary: 'Visit', projectId: space.id, address: 'Address', assignee: { accountId } };
  const done = { ...job, key: 'DIST-2', statusCategory: 'done' };
  const records = {
    'techduty:': { onDuty: true, dayStartedAt: now },
    'techloc:': { doneToday: [job, done].map(({ key }) => ({ key, doneAt: now })) },
    'techpos:': { latitude: 12, longitude: 77, receivedAt: now, issueKey: job.key }
  };
  const { listTechnicianLocations } = backendModule('sessions.js', {
    ...config, ...tickets, ...techStatus, ...mobileTrips
  }, ['listTechnicianLocations']);
  const list = async (visible) => {
    const queue = { people: [{ accountId }], tickets: visible };
    const [tech] = await listTechnicianLocations({ projectId: space.id, space, queue, timeZone: 'UTC' }, {
      readAll: async prefix => new Map([[accountId, records[prefix]]]),
      readNativeTrips: async () => new Map(), authorize: async () => new Map()
    });
    return tech;
  };
  const tech = await list([job, done]);
  assert.equal(tech.latitude, 12);
  assert.equal(tech.openJobs, 1);
  assert.deepEqual(tech.doneToday.map(item => item.key), [done.key]);
  assert.equal((await list([])).latitude, null);
  assert.equal((await list([{ ...job, assignee: { accountId: 'new' } }])).latitude, null);
  delete records['techpos:'].issueKey;
  assert.equal((await list([job])).latitude, null);
});
