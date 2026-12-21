// Set up against a fake Jira that remembers what it was asked to create.
// The point of these tests: whatever call's answer is lost, retrying
// finishes the space with nothing made twice.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appIdsFrom,
  checkSetupInputs,
  entryFromRun,
  jiraText,
  newRun,
  nextStep,
  runSetupStep,
  SETUP_STEPS,
  validatorRuleKey,
  workflowPayload
} from '../src/lib/setup-run.js';
import { TEMPLATE_FIELDS, TEMPLATE_SCREENS, TEMPLATE_SLAS, TEMPLATE_STATUSES } from '../src/lib/fv-template.js';
import { SLA_FIELD_TYPE } from '../src/lib/setup-readiness.js';
import { checkSettings, withSpace } from '../src/lib/settings-check.js';

const INPUTS = { name: 'Field Visits', key: 'NFV', people: ['lead-1', 'tech-2'], country: 'in', timeZone: 'Asia/Kolkata' };
const APP = { appId: 'app-1', environmentId: 'env-1', appAccountId: 'app-account' };

/** A small, stateful Jira. `loseAnswerAt`: the call (1-based) whose work is done but whose answer is lost. */
function fakeJira(options = {}) {
  const { loseAnswerAt = 0, takenKey = null, refuse = null, noJsm = false, trashed = [], fieldSchemeId = null } = options;
  let next = 20000;
  const id = () => String(next++);
  const state = {
    calls: 0,
    creates: [],
    project: null,
    fields: [],
    contexts: {},
    options: {},
    // inUse: in an active workflow. GET /status lists only those; /statuses/search lists all.
    statuses: [
      { id: '1', name: 'Open', scope: { type: 'GLOBAL' }, statusCategory: 'TODO', inUse: true },
      { id: '3', name: 'In Progress', scope: { type: 'GLOBAL' }, statusCategory: 'IN_PROGRESS', inUse: true },
      { id: '6', name: 'Closed', scope: { type: 'GLOBAL' }, statusCategory: 'DONE', inUse: true },
      { id: '7', name: 'Assigned', scope: { type: 'PROJECT', project: { id: '1' } }, statusCategory: 'IN_PROGRESS', inUse: true },
      ...(options.leftoverStatuses || [])
    ],
    resolutions: [{ id: '1', name: 'Done' }],
    screens: [],
    tabs: {},
    tabFields: {},
    screenSchemes: [],
    itss: [],
    itssProject: null,
    fieldSchemeId,
    fieldSchemeFields: {},
    workflows: [],
    schemes: [],
    schemeProject: null,
    forms: [],
    formDesigns: [],
    requestTypes: [],
    adminActors: [],
    roleActors: [],
    // What the readiness check reads (a new basic service space's own).
    portalGroups: {},
    portalFields: {},
    queues: ['All open', 'Assigned to me', 'Unassigned work items'],
    // A new service space's own two SLAs (as read on prasadamlokesh SMW, 15 Dec).
    slaMetrics: [
      { id: 5, name: 'Time to first response', config: { definition: { start: [{ conditionId: 'issue-created-hit-condition' }], pause: [], stop: [{ conditionId: 'comment-for-reporter-hit-condition' }] }, goals: [{ defaultGoal: true, duration: 14400000 }] } },
      { id: 6, name: 'Time to resolution', config: { definition: { start: [{ conditionId: 'issue-created-hit-condition' }], pause: [], stop: [{ conditionId: 'resolution-set-hit-condition' }] }, goals: [{ defaultGoal: true, duration: 57600000 }] } }
    ],
    refuseRead: null
  };
  const created = (what, item) => {
    state.creates.push(`${what}:${item.name ?? item.value ?? item.id}`);
    return item;
  };
  const match = (list, q) => list.filter((item) => !q || item.name.toLowerCase().includes(q.toLowerCase()));

  function route(method, path, body) {
    const url = new URL(path, 'https://jira.test');
    const p = url.pathname;
    const q = (name) => url.searchParams.get(name);
    let m;
    if (method === 'GET' && p === '/rest/api/3/project/type/accessible') {
      return [{ key: 'software' }, { key: 'business' }, ...(noJsm ? [] : [{ key: 'service_desk' }])];
    }
    if (method === 'GET' && p === '/rest/api/3/projectvalidate/key') {
      return q('key') === takenKey ? { errors: { projectKey: `Project '${takenKey}' uses this project key.` } } : {};
    }
    if (method === 'GET' && p === '/rest/api/3/project/search') {
      // Live spaces only unless asked; status=deleted lists the trash, matched by query on name or key.
      if (q('status') === 'deleted') {
        const text = (q('query') || '').toLowerCase();
        return { values: trashed.filter((item) => !text || item.name.toLowerCase().includes(text) || item.key.toLowerCase().includes(text)) };
      }
      if (q('status') === 'archived') return { values: [] };
      return { values: state.project ? [state.project] : [] };
    }
    if (method === 'GET' && (m = /^\/rest\/api\/3\/project\/([^/]+)$/.exec(p))) {
      if (state.project && (m[1] === state.project.key || m[1] === state.project.id)) return state.project;
      return { status: 404, body: { errorMessages: ['No project could be found.'] } };
    }
    if (method === 'POST' && p === '/rest/api/3/project') {
      // The service templates a real site lists (prema-naik, 14 Dec).
      const templates = ['basic-service-desk-project', 'itil-v2-service-desk-project', 'customer-service-desk-project'];
      if (body.projectTypeKey !== 'service_desk' || !templates.map((t) => `com.atlassian.servicedesk:${t}`).includes(body.projectTemplateKey)) {
        return { status: 400, body: { errorMessages: ['Invalid project template.'] } };
      }
      if (state.project?.key === body.key) return { status: 400, body: { errors: { projectKey: 'Key in use.' } } };
      state.project = created('project', { id: '10100', key: body.key, name: body.name, lead: { accountId: body.leadAccountId } });
      return { id: 10100, key: body.key };
    }
    if (method === 'GET' && p === '/rest/api/3/issuetype/project') return [{ id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 }, { id: '10002', subtask: true, hierarchyLevel: -1 }];
    if (method === 'GET' && p === '/rest/servicedeskapi/servicedesk') return { values: state.project ? [{ id: '7', projectId: '10100' }] : [], isLastPage: true };
    if (method === 'GET' && p === '/rest/api/3/field/search') {
      if (state.refuseRead === 'slas' && q('type') === 'custom') return { status: 403, body: { errorMessage: 'Missing permission to search SLA fields.' } };
      const ids = url.searchParams.getAll('id');
      return { values: ids.length ? state.fields.filter((field) => ids.includes(field.id)) : match(state.fields, q('query')) };
    }
    if (method === 'POST' && p === '/rest/api/3/field') {
      const field = created('field', { id: `customfield_${id()}`, name: body.name, description: body.description, schema: { custom: body.type } });
      state.fields.push(field);
      // Like real Jira: a new custom field comes with one global context.
      state.contexts[field.id] = [{ id: id(), name: 'Default Configuration Scheme', isGlobalContext: true }];
      return field;
    }
    if ((m = /^\/rest\/api\/3\/field\/([^/]+)\/context$/.exec(p))) {
      if (method === 'GET') return { values: state.contexts[m[1]] || [] };
      const context = created(`context ${m[1]}`, { id: id(), name: body.name, isGlobalContext: false, projectIds: body.projectIds });
      (state.contexts[m[1]] = state.contexts[m[1]] || []).push(context);
      return context;
    }
    if ((m = /^\/rest\/api\/3\/field\/([^/]+)\/context\/([^/]+)\/project$/.exec(p))) {
      const context = (state.contexts[m[1]] || []).find((item) => item.id === m[2]);
      // Real Jira since CHANGE-3019 (prasadamlokesh, 14 Dec).
      if (context?.isGlobalContext) return { status: 400, body: { errorMessages: ['The global context cannot be made non-global. See https://developer.atlassian.com/changelog/#CHANGE-3019'] } };
      context.projectIds = [...new Set([...(context.projectIds || []), ...body.projectIds])];
      return {};
    }
    if (method === 'DELETE' && (m = /^\/rest\/api\/3\/field\/([^/]+)\/context\/([^/]+)$/.exec(p))) {
      const list = state.contexts[m[1]] || [];
      const target = list.find((item) => item.id === m[2]);
      if (!target) return { status: 404, body: { errorMessages: ['The context was not found.'] } };
      if (target.isGlobalContext) return { status: 400, body: { errorMessages: ['The global context cannot be deleted. See https://developer.atlassian.com/changelog/#CHANGE-3019'] } };
      state.contexts[m[1]] = list.filter((item) => item.id !== m[2]);
      return {};
    }
    if ((m = /^\/rest\/api\/3\/field\/([^/]+)\/context\/([^/]+)\/option$/.exec(p))) {
      const list = (state.options[m[2]] = state.options[m[2]] || []);
      if (method === 'GET') return { values: list };
      const made = body.options.map((option) => created(`option ${m[2]}`, { id: id(), value: option.value }));
      list.push(...made);
      return { options: made };
    }
    if (method === 'GET' && p === '/rest/api/3/status') return state.statuses.filter((status) => status.inUse);
    if (method === 'GET' && p === '/rest/api/3/statuses/search') {
      const startAt = Number(q('startAt') || 0);
      const size = Math.min(Number(q('maxResults') || 50), options.statusPage || 200);
      const values = state.statuses.slice(startAt, startAt + size);
      return { values, startAt, maxResults: size, total: state.statuses.length, isLast: startAt + values.length >= state.statuses.length };
    }
    if (method === 'POST' && p === '/rest/api/3/statuses') {
      // One name may be held in several categories; one name in one category is refused.
      const taken = body.statuses.filter((status) => state.statuses.some((item) => item.scope?.type !== 'PROJECT' && item.name.toLowerCase() === status.name.toLowerCase() && item.statusCategory === status.statusCategory));
      if (taken.length) return { status: 400, body: { errorMessages: taken.map((status) => `Status name "${status.name}" already in use. Try a different name.`) } };
      const made = body.statuses.map((status) => created('status', { id: id(), name: status.name, scope: { type: 'GLOBAL' }, statusCategory: status.statusCategory }));
      state.statuses.push(...made);
      return made;
    }
    if (method === 'GET' && p === '/rest/api/3/resolution') return state.resolutions;
    if (method === 'POST' && p === '/rest/api/3/resolution') {
      const made = created('resolution', { id: id(), name: body.name, description: body.description });
      state.resolutions.push(made);
      return { id: made.id };
    }
    if (method === 'GET' && p === '/rest/api/3/screens') return { values: match(state.screens, q('queryString')) };
    if (method === 'POST' && p === '/rest/api/3/screens') {
      const screen = created('screen', { id: id(), name: body.name, description: body.description });
      state.screens.push(screen);
      state.tabs[screen.id] = [{ id: id(), name: 'Field Tab' }];
      return screen;
    }
    if ((m = /^\/rest\/api\/3\/screens\/([^/]+)\/tabs$/.exec(p))) {
      if (method === 'GET') return state.tabs[m[1]];
      const tab = created('tab', { id: id(), name: body.name });
      state.tabs[m[1]].push(tab);
      return tab;
    }
    if (method === 'PUT' && (m = /^\/rest\/api\/3\/screens\/([^/]+)\/tabs\/([^/]+)$/.exec(p))) {
      state.tabs[m[1]].find((tab) => tab.id === m[2]).name = body.name;
      return { id: m[2], name: body.name };
    }
    if ((m = /^\/rest\/api\/3\/screens\/[^/]+\/tabs\/([^/]+)\/fields$/.exec(p))) {
      const list = (state.tabFields[m[1]] = state.tabFields[m[1]] || []);
      if (method === 'GET') return list.map((fieldId) => ({ id: fieldId }));
      if (list.includes(body.fieldId)) return { status: 400, body: { errorMessages: ['Field already on the screen.'] } };
      list.push(body.fieldId);
      return { id: body.fieldId };
    }
    if (method === 'GET' && p === '/rest/api/3/screenscheme') return { values: match(state.screenSchemes, q('queryString')) };
    if (method === 'POST' && p === '/rest/api/3/screenscheme') {
      const scheme = created('screenscheme', { id: Number(id()), name: body.name, description: body.description });
      state.screenSchemes.push(scheme);
      return { id: scheme.id };
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescreenscheme') return { values: match(state.itss, q('queryString')) };
    if (method === 'POST' && p === '/rest/api/3/issuetypescreenscheme') {
      const scheme = created('itss', { id: id(), name: body.name, description: body.description });
      state.itss.push(scheme);
      // Real Jira answers { id } (prasadamlokesh, 14 Dec), not { issueTypeScreenSchemeId }.
      return { id: scheme.id };
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescreenscheme/project') {
      return { values: state.itssProject ? [{ issueTypeScreenScheme: { id: state.itssProject }, projectIds: ['10100'] }] : [] };
    }
    if (method === 'PUT' && p === '/rest/api/3/issuetypescreenscheme/project') {
      state.itssProject = body.issueTypeScreenSchemeId;
      return { status: 204, body: null };
    }
    if (method === 'GET' && p === '/rest/api/3/config/fieldschemes/projects') {
      if (!state.fieldSchemeId) return { status: 404, body: {} };
      return { values: [{ projectId: 10100, schemeId: state.fieldSchemeId }] };
    }
    if (method === 'GET' && p === '/rest/api/3/config/fieldschemes') {
      return { status: 404, body: {} };
    }
    if (method === 'PUT' && p === '/rest/api/3/config/fieldschemes/fields') {
      if (refuse === 'fieldScheme') {
        return { status: 207, body: { results: [{ fieldId: Object.keys(body)[0], schemeId: state.fieldSchemeId, success: false, error: 'Field scheme locked.' }] } };
      }
      const results = [];
      for (const [fieldId, entries] of Object.entries(body)) {
        for (const item of entries) {
          for (const sid of item.schemeIds) {
            state.fieldSchemeFields[sid] = state.fieldSchemeFields[sid] || new Set();
            state.fieldSchemeFields[sid].add(fieldId);
            results.push({ fieldId, schemeId: sid, success: true, workTypeIds: [] });
          }
        }
      }
      return { status: 200, body: { results } };
    }
    if (method === 'GET' && p === '/rest/api/3/workflows/search') return { values: match(state.workflows, q('queryString')) };
    if (method === 'POST' && p === '/rest/api/3/workflows/create') {
      // Kept as sent, so a read back (expand=values.transitions) shows the rules.
      const made = body.workflows.map((workflow) => created('workflow', {
        id: { entityId: id() }, name: workflow.name, description: workflow.description, statuses: workflow.statuses, transitions: workflow.transitions
      }));
      state.workflows.push(...made);
      state.lastWorkflowBody = body;
      return { statuses: [], workflows: made };
    }
    if (method === 'GET' && p === '/rest/api/3/workflowscheme') return { values: state.schemes, isLast: true };
    if (method === 'POST' && p === '/rest/api/3/workflowscheme') {
      const scheme = created('workflowscheme', { id: Number(id()), name: body.name, description: body.description });
      state.schemes.push(scheme);
      return scheme;
    }
    if (method === 'PUT' && p === '/rest/api/3/workflowscheme/project') {
      state.schemeProject = body.workflowSchemeId;
      return { status: 204, body: null };
    }
    if (method === 'GET' && p === '/rest/api/3/workflowscheme/project') {
      return { values: state.schemeProject ? [{ projectIds: ['10100'], workflowScheme: { id: Number(state.schemeProject) } }] : [] };
    }
    if (p.startsWith('/jira/forms/')) {
      // Real Forge (prasadamlokesh, 14 Dec): this is the 3LO address; requestJira cannot place it.
      throw Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });
    }
    if (/^\/forms\/project\/[^/]+\/form$/.test(p)) {
      if (method === 'GET') return state.forms;
      const form = created('form', { id: id(), name: body?.design?.settings?.name });
      state.forms.push(form);
      state.formDesigns.push(body?.design);
      // Documented answer: FormIndexEntry (id and formTemplate.id).
      return { id: form.id, formTemplate: { id: form.id }, name: form.name };
    }
    if (method === 'GET' && (m = /^\/rest\/servicedeskapi\/servicedesk\/[^/]+\/requesttype\/([^/]+)$/.exec(p))) {
      const type = state.requestTypes.find((item) => item.id === m[1]);
      return type ? { ...type, groupIds: state.portalGroups[m[1]] || [] } : { status: 404, body: { errorMessage: 'No request type.' } };
    }
    if (method === 'GET' && (m = /^\/rest\/servicedeskapi\/servicedesk\/[^/]+\/requesttype\/([^/]+)\/field$/.exec(p))) {
      return {
        requestTypeFields: (state.portalFields[m[1]] || ['summary']).map((field) =>
          typeof field === 'string' ? { fieldId: field, required: true } : field)
      };
    }
    if (method === 'GET' && /^\/rest\/servicedesk\/1\/servicedesk\/agent\/[^/]+\/sla\/metrics$/.test(p)) {
      if (state.refuseRead === 'slas') return { status: 404, body: { title: 'Not Found', status: 404, detail: 'No endpoint GET.' } };
      return { timeMetrics: state.slaMetrics, calendarRefs: [{ id: 1, name: 'Sample 9-5 Calendar' }] };
    }
    if (method === 'GET' && /^\/rest\/servicedeskapi\/servicedesk\/[^/]+\/queue$/.test(p)) {
      if (state.refuseRead === 'queues') return { status: 403, body: { errorMessage: 'You are not an agent of this service space.' } };
      return { values: state.queues.map((name, index) => ({ id: String(index + 1), name })) };
    }
    if (method === 'GET' && p === '/rest/api/3/user/assignable/search') {
      return state.roleActors.includes(q('accountId')) ? [{ accountId: q('accountId') }] : [];
    }
    if ((m = /^\/rest\/servicedeskapi\/servicedesk\/[^/]+\/requesttype$/.exec(p))) {
      if (method === 'GET') return { values: q('searchQuery') && q('includeHiddenRequestTypesInSearch') !== 'true'
        ? state.requestTypes.filter((item) => (state.portalGroups[item.id] || []).length)
        : state.requestTypes };
      if (refuse === 'requestType') return { status: 400, body: { errorMessage: 'nope', errorMessages: ['Request types cannot be created here.'] } };
      const made = created('requesttype', { id: id(), name: body.name });
      state.requestTypes.push(made);
      return made;
    }
    if (method === 'GET' && p === '/rest/api/3/project/10100/role') {
      return { Administrators: 'https://jira.test/rest/api/3/project/10100/role/10002', 'Service Desk Team': 'https://jira.test/rest/api/3/project/10100/role/10003' };
    }
    if (p === '/rest/api/3/project/10100/role/10002') {
      if (method === 'GET') return { actors: state.adminActors.map((accountId) => ({ actorUser: { accountId } })) };
      for (const accountId of body.user) if (!state.adminActors.includes(accountId)) state.adminActors.push(accountId);
      return {};
    }
    if (p === '/rest/api/3/project/10100/role/10003') {
      if (method === 'GET') return { actors: state.roleActors.map((accountId) => ({ actorUser: { accountId } })) };
      for (const accountId of body.user) if (!state.roleActors.includes(accountId)) state.roleActors.push(accountId);
      return {};
    }
    throw new Error(`fake Jira has no ${method} ${p}`);
  }

  async function jira(method, path, body) {
    state.calls += 1;
    const answer = route(method, path, body);
    const response = answer && typeof answer.status === 'number' && 'body' in answer ? answer : { status: 200, body: answer };
    if (state.calls === loseAnswerAt) {
      const error = new Error('Jira did not answer in time.');
      error.uncertain = true;
      throw error;
    }
    return response;
  }
  return { jira, state };
}

function context(fake, extra = {}) {
  const saved = [];
  return {
    saved,
    ctx: {
      jira: fake.jira,
      app: APP,
      timeLeft: () => 20000,
      checkpoint: async () => {},
      saveSpace: async (entry, timeZone) => saved.push({ entry, timeZone }),
      ...extra
    }
  };
}

// The steps that build the space: all but the final readiness check, which
// has tests of its own (test/setup-readiness.test.js).
const BUILD_STEPS = SETUP_STEPS.filter((step) => step !== 'ready');
const built = (run) => BUILD_STEPS.every((step) => run.done.includes(step));

async function runToEnd(run, ctx, limit = 400) {
  let current = run;
  const failures = [];
  for (let i = 0; i < limit && !built(current); i += 1) {
    current = await runSetupStep(current, ctx);
    if (current.failed) failures.push(current.failed);
  }
  return { run: current, failures };
}

const fresh = () => newRun({ runId: 'run-1', inputs: INPUTS, adminAccountId: 'lead-1', now: Date.UTC(2026, 11, 14) });

test('a clean run makes every object once and saves a settings entry that passes its check', async () => {
  const fake = fakeJira();
  const { ctx, saved } = context(fake);
  const { run, failures } = await runToEnd(fresh(), ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));
  assert.deepEqual(run.done, BUILD_STEPS);

  const creates = fake.state.creates;
  assert.equal(new Set(creates).size, creates.length, `made twice: ${creates.filter((item, i) => creates.indexOf(item) !== i)}`);
  assert.equal(creates.filter((item) => item.startsWith('field:')).length, TEMPLATE_FIELDS.length);
  assert.equal(creates.filter((item) => item.startsWith('screen:')).length, TEMPLATE_SCREENS.length);
  // Open, In Progress, Closed exist site-wide; the project-scoped "Assigned" is not reused.
  assert.deepEqual(creates.filter((item) => item.startsWith('status:')).sort(), ['status:Assigned', 'status:Cancelled', 'status:En Route', 'status:Visit Complete']);
  assert.equal(run.ids.statuses.open, '1');
  assert.equal(run.ids.statuses.inProgress, '3');
  assert.deepEqual(fake.state.roleActors, ['lead-1', 'tech-2']);
  assert.deepEqual(fake.state.adminActors, ['lead-1']);
  assert.equal(String(fake.state.schemeProject), run.ids.workflowSchemeId);
  assert.equal(fake.state.itssProject, run.ids.issueTypeScreenSchemeId);

  assert.equal(saved.length, 1);
  const record = withSpace(null, saved[0].entry, saved[0].timeZone);
  assert.deepEqual(checkSettings(record), { ok: true });
  assert.equal(saved[0].entry.key, 'NFV');
  assert.equal(saved[0].entry.country, 'in');
  assert.equal(saved[0].entry.visit.trips.start.transitionId, '21');
  assert.match(run.warnings.join(' '), /portal form/);
});

test('admin not listed in people still gets project admin and agent role access right after space creation', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  const run = newRun({ runId: 'run-admin', inputs: { ...INPUTS, people: ['tech-2'] }, adminAccountId: 'admin-9', now: Date.UTC(2026, 11, 14) });
  const { failures } = await runToEnd(run, ctx);
  assert.deepEqual(failures, []);
  assert.deepEqual(fake.state.adminActors, ['admin-9']);
  assert.deepEqual(fake.state.roleActors, ['admin-9', 'tech-2']);
});

test('every new field keeps its global context and gets one context for the new space (CHANGE-3019)', async () => {
  const fake = fakeJira();
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  for (const field of TEMPLATE_FIELDS) {
    const record = run.ids.fields[field.key];
    const contexts = fake.state.contexts[record.id];
    assert.equal(contexts.filter((item) => item.isGlobalContext).length, 1, field.name);
    assert.deepEqual(contexts.filter((item) => !item.isGlobalContext).map((item) => [item.id, item.projectIds]), [[record.contextId, [run.ids.projectId]]], field.name);
    if (field.options?.length) assert.ok(fake.state.options[record.contextId]?.length, `${field.name} options on the space context`);
  }
});

test('every field and screen gets its own tab fields, with no field added twice', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  const { run } = await runToEnd(fresh(), ctx);
  for (const screen of TEMPLATE_SCREENS) {
    const ids = run.ids.screens[screen.key];
    assert.deepEqual(fake.state.tabs[ids.id].map((tab) => tab.name), screen.tabs.map((tab) => tab.name));
    for (const tab of screen.tabs) {
      const want = tab.fields.map((key) => run.ids.fields[key]?.id || key);
      assert.deepEqual(fake.state.tabFields[ids.tabs[tab.name]], want);
    }
  }
});

test('an answer lost at any call: Retry finishes with nothing made twice', async () => {
  const total = fakeJira();
  await runToEnd(fresh(), context(total).ctx);
  const calls = total.state.calls;
  assert.ok(calls > 100, `expected a long run, got ${calls} calls`);
  for (let lose = 1; lose <= calls; lose += 1) {
    const fake = fakeJira({ loseAnswerAt: lose });
    const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
    assert.ok(built(run), `lost answer at call ${lose}: not finished (${JSON.stringify(run.failed)})`);
    assert.equal(failures.length, 1, `lost answer at call ${lose}`);
    assert.match(failures[0].message, /did not answer in time/);
    const creates = fake.state.creates;
    assert.equal(new Set(creates).size, creates.length, `lost answer at call ${lose}: made twice ${creates.filter((item, i) => creates.indexOf(item) !== i)}`);
  }
});

test('a step out of time stops between objects and carries on next call', async () => {
  const fake = fakeJira();
  let left = 0;
  const { ctx } = context(fake, { timeLeft: () => left });
  let run = fresh();
  left = 20000;
  run = await runSetupStep(run, ctx); // check
  run = await runSetupStep(run, ctx); // project
  // Fields: room for three fields' worth of work, then out of time.
  let budget = 3;
  ctx.timeLeft = () => (budget-- > 0 ? 20000 : 0);
  run = await runSetupStep(run, ctx);
  assert.equal(nextStep(run), 'fields');
  assert.equal(run.failed, null);
  assert.equal(run.progress.fields.length, 3);
  ctx.timeLeft = () => 20000;
  const { run: finished } = await runToEnd(run, ctx);
  assert.ok(built(finished));
  assert.equal(fake.state.creates.filter((item) => item.startsWith('field:')).length, TEMPLATE_FIELDS.length);
});

test('a key already in use stops at the check with Jira\'s words, before anything is made', async () => {
  const fake = fakeJira({ takenKey: 'NFV' });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed.step, 'check');
  assert.match(run.failed.message, /uses this project key/);
  assert.deepEqual(fake.state.creates, []);
});

test('a space name held in Jira\'s trash stops at the check, before anything is made', async () => {
  const fake = fakeJira({ trashed: [{ key: 'OTHER', name: 'Field Visits' }] });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed.step, 'check');
  assert.match(run.failed.message, /in Jira's trash/);
  assert.deepEqual(fake.state.creates, []);
});

test('a key held in Jira\'s trash stops at the check, even under another name', async () => {
  const fake = fakeJira({ trashed: [{ key: 'NFV', name: 'Old service desk' }] });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed.step, 'check');
  assert.match(run.failed.message, /Old service desk/);
  assert.deepEqual(fake.state.creates, []);
});

test('a site without Jira Service Management stops at the check, before anything is made', async () => {
  const fake = fakeJira({ noJsm: true });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed.step, 'check');
  assert.match(run.failed.message, /doesn't have Jira Service Management/);
  assert.deepEqual(fake.state.creates, []);
});

test('without Field Trip\'s own account id, setup refuses to start (the assignee lock needs it)', async () => {
  const fake = fakeJira();
  const run = await runSetupStep(fresh(), context(fake, { app: { ...APP, appAccountId: null } }).ctx);
  assert.equal(run.failed.step, 'check');
  assert.match(run.failed.message, /own Jira account/);
});

test('a key taken by someone else between check and create is refused, not adopted', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  let run = await runSetupStep(fresh(), ctx);
  fake.state.project = { id: '999', key: 'NFV', name: 'Someone else', lead: { accountId: 'x' } };
  run = await runSetupStep(run, ctx);
  assert.equal(run.failed.step, 'project');
  assert.match(run.failed.message, /now used by the space "Someone else"/);
});

test('the form step makes the checklist as a native Jira form, once', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  const { run } = await runToEnd(fresh(), ctx);
  assert.ok(built(run));
  assert.equal(fake.state.formDesigns.length, 1);
  const design = fake.state.formDesigns[0];
  assert.equal(design.settings.name, 'On-site completion checklist');
  assert.deepEqual(design.settings.submit, { lock: true, pdf: false });
  const questions = Object.values(design.questions);
  assert.deepEqual(questions.filter((q) => q.validation.rq).map((q) => q.label), [
    'Safety check done before starting work',
    'Fault diagnosed',
    'Parts or materials used',
    'Equipment tested and working after repair',
    'Site cleaned and left safe',
    'Customer shown the completed work'
  ]);
  assert.deepEqual(questions.filter((q) => !q.validation.rq).map((q) => q.label), ['Follow-up details']);
  // Every question is placed on the form, and nothing points at another site.
  const placed = design.layout[0].content.filter((node) => node.attrs?.extensionKey === 'question').map((node) => String(node.attrs.parameters.id));
  assert.deepEqual(placed.sort(), Object.keys(design.questions).sort());
  assert.ok(!/templateId|templateFormUuid|mgtechdemo/.test(JSON.stringify(design)));
  assert.equal(run.ids.formId, String(fake.state.forms[0].id));
});

test('a checklist already in the space (an answer lost to a timeout) is used, not made again', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  fake.state.forms.push({ id: '55', name: 'On-site completion checklist' });
  const { run } = await runToEnd(fresh(), ctx);
  assert.ok(built(run));
  assert.equal(fake.state.formDesigns.length, 0);
  assert.equal(run.ids.formId, '55');
});

test('a refused request type is a warning, not a stop', async () => {
  const fake = fakeJira({ refuse: 'requestType' });
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));
  assert.match(run.warnings.join(' '), /Request types cannot be created here/);
});

test('the workflow keeps FV\'s transition ids, Jira checks, the visit check and the assignee lock', async () => {
  const fake = fakeJira();
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  const body = workflowPayload(run, APP);
  const [workflow] = body.workflows;
  assert.deepEqual(workflow.transitions.map((t) => t.id), ['1', '11', '71', '21', '31', '41', '51', '61']);
  const byId = Object.fromEntries(workflow.transitions.map((t) => [t.id, t]));
  const key = validatorRuleKey(APP);
  for (const id of ['21', '31', '41', '51']) assert.ok(byId[id].validators.some((rule) => rule.parameters.key === key), id);
  assert.ok(!byId['11'].validators.some((rule) => rule.ruleKey === 'forge:expression-validator'));
  assert.ok(byId['41'].validators.some((rule) => rule.ruleKey === 'system:proforma-forms-submitted'));
  const required41 = byId['41'].validators[0].parameters.fieldsRequired.split(',');
  assert.deepEqual(required41, ['workSummary', 'customerSignOffName', 'customerSignedOff', 'revisitRequired'].map((k) => run.ids.fields[k].id));
  assert.deepEqual(byId['61'].links.map((l) => l.fromStatusReference), ['open', 'assigned', 'enRoute']);
  const locked = workflow.statuses.filter((s) => s.properties['jira.permission.assign.user'] === 'app-account').map((s) => s.statusReference);
  assert.deepEqual(locked, ['enRoute', 'inProgress', 'visitComplete', 'closed', 'cancelled']);
  assert.equal(body.statuses.length, TEMPLATE_STATUSES.length);
  assert.ok(body.statuses.every((s) => /^\d+$/.test(s.id)));
});

test('settings entry maps stages and the Reached option to this site\'s ids', async () => {
  const fake = fakeJira();
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  const entry = entryFromRun(run);
  const s = run.ids.statuses;
  assert.deepEqual(entry.visit.stages, { [s.enRoute]: 'start', [s.inProgress]: 'end', [s.visitComplete]: 'complete', [s.closed]: 'close' });
  assert.equal(entry.visit.reachedOption.id, run.ids.fields.feedbackCallOutcome.options.Reached);
  assert.equal(entry.visit.regions.field, run.ids.fields.visitRegion.id);
  assert.deepEqual(entry.visit.regions.centres, []);
});

test('checkSetupInputs: the server applies the page\'s rules', () => {
  assert.equal(checkSetupInputs(INPUTS).ok, true);
  const bad = checkSetupInputs({ name: ' ', key: 'nf', people: [], country: 'IND', timeZone: 'Mars/Base' });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['country', 'key', 'name', 'people', 'timeZone']);
  assert.deepEqual(checkSetupInputs({ ...INPUTS, people: ['a', 'a', 'b'] }).inputs.people, ['a', 'b']);
  assert.equal(checkSetupInputs({ ...INPUTS, people: Array.from({ length: 51 }, (_, i) => `p${i}`) }).ok, false);
});

test('jiraText and appIdsFrom', () => {
  assert.equal(jiraText({ errorMessages: ['One.'], errors: { key: 'Two.' } }), 'One. Two.');
  assert.equal(jiraText({ errorMessage: 'Not an agent.', i18nErrorMessage: { i18nKey: 'x' } }), 'Not an agent.');
  assert.equal(jiraText('{"errorMessages":["Plain."]}'), 'Plain.');
  assert.equal(jiraText(null), '');
  assert.deepEqual(appIdsFrom('ari:cloud:ecosystem::app/abc', 'ari:cloud:ecosystem::environment/abc/def'), { appId: 'abc', environmentId: 'def' });
  assert.deepEqual(appIdsFrom(undefined, undefined), { appId: null, environmentId: null });
});

// ── The readiness check (lib/setup-readiness.js) ──────────────────────────

/** A built space, then its readiness step, with the settings Set up saved. */
async function checked(prepare = () => {}, extra = {}) {
  const fake = fakeJira();
  const { ctx, saved } = context(fake, { rovoEnabled: true, ...extra });
  const { run: built } = await runToEnd(fresh(), ctx);
  const settings = withSpace(null, saved[0].entry, saved[0].timeZone);
  ctx.readSettings = async () => settings;
  await prepare(fake, built, ctx);
  const callsBefore = fake.state.calls;
  const createsBefore = fake.state.creates.length;
  const run = await runSetupStep(built, ctx);
  const items = Object.fromEntries(run.readiness.map((item) => [item.id, item]));
  return { fake, run, items, saved, reads: fake.state.calls - callsBefore, madeNothing: fake.state.creates.length === createsBefore };
}

const failing = (items) => Object.values(items).filter((item) => !item.ok).map((item) => item.id);

test('readiness: a fresh space finishes setup even while optional portal and SLAs are unconfigured', async () => {
  const { run, items, reads, madeNothing } = await checked();
  assert.equal(nextStep(run), null);
  assert.equal(run.failed, null);
  assert.deepEqual(failing(items), ['portal', 'slas']);
  for (const id of ['portal', 'slas']) assert.equal(items[id].optional, true, id);
  assert.equal(items.queues, undefined);
  for (const id of ['fields', 'screens', 'workflow', 'form', 'people', 'app', 'dispatcher']) assert.equal(items[id].ok, true, id);
  assert.match(items.portal.detail, /not on the customer portal; the portal form doesn't ask for Site Address, Visit Type, Preferred Visit Date, Description, Attachment/);
  assert.match(items.slas.detail, /Missing SLA fields: Time to dispatch, Time to start trip/);
  assert.ok(madeNothing, 'the check only reads');
  assert.ok(reads < 40, `${reads} Jira reads`);
});

test('readiness: with the portal and SLA fields in place, all 9 checks pass', async () => {
  const { run, items } = await checked((fake, run) => {
    fake.state.portalGroups[run.ids.requestTypeId] = ['1'];
    fake.state.portalFields[run.ids.requestTypeId] = [
      'summary',
      run.ids.fields.siteAddress.id,
      run.ids.fields.visitType.id,
      run.ids.fields.preferredVisitDate.id,
      'description',
      'attachment'
    ];
    for (const [index, sla] of TEMPLATE_SLAS.entries()) {
      fake.state.fields.push({ id: `customfield_sla_${index}`, name: sla.name, schema: { custom: SLA_FIELD_TYPE } });
    }
  });
  assert.equal(nextStep(run), null);
  assert.deepEqual(failing(items), []);
});

test('readiness: portal check finds Book a field visit by search if requestTypeId was missing', async () => {
  const { items } = await checked((fake, run) => {
    const typeId = run.ids.requestTypeId;
    run.ids.requestTypeId = undefined;
    fake.state.portalGroups[typeId] = ['1'];
    fake.state.portalFields[typeId] = ['summary', run.ids.fields.siteAddress.id, run.ids.fields.visitType.id, run.ids.fields.preferredVisitDate.id, 'description', 'attachment'];
  });
  assert.equal(items.portal.ok, true);
});

test('readiness: optional Site Address or Visit Type passes portal check with a manual Required tip', async () => {
  const { items } = await checked((fake, run) => {
    fake.state.portalGroups[run.ids.requestTypeId] = ['1'];
    fake.state.portalFields[run.ids.requestTypeId] = [
      { fieldId: 'summary', required: true },
      { fieldId: run.ids.fields.siteAddress.id, required: false },
      { fieldId: run.ids.fields.visitType.id, required: false },
      { fieldId: run.ids.fields.preferredVisitDate.id, required: false },
      { fieldId: 'description', required: false },
      { fieldId: 'attachment', required: false }
    ];
  });
  assert.equal(items.portal.ok, true);
  assert.match(items.portal.detail, /Tip: Mark Site Address and Visit Type as Required/);
});

test('readiness: something changed after Set up is named', async () => {
  const { items } = await checked((fake, run) => {
    const visitTab = run.ids.screens.view.tabs['Trip audit'];
    fake.state.tabFields[visitTab] = fake.state.tabFields[visitTab].filter((fieldId) => fieldId !== run.ids.fields.travelDistance.id);
    const workflow = fake.state.workflows[0];
    const endTrip = workflow.transitions.find((transition) => transition.id === '31');
    endTrip.validators = endTrip.validators.filter((rule) => rule.ruleKey !== 'forge:expression-validator');
    workflow.statuses[2].properties = {};
    fake.state.roleActors = ['lead-1'];
  });
  assert.match(items.screens.detail, /View visit → Trip audit: Travel Distance \(km\)/);
  assert.match(items.workflow.detail, /the visit check on "End trip"/);
  assert.match(items.workflow.detail, /the assignee lock \(4 of 5 statuses\)/);
  assert.equal(items.people.detail, "1 of your 2 people can't be assigned visits.");
});

test('readiness: without this space in the settings, or with Rovo off, it is not ready', async () => {
  const none = await checked((fake, run, ctx) => { ctx.readSettings = async () => null; }, { rovoEnabled: false });
  assert.match(none.items.app.detail, /don't have this space/);
  assert.equal(none.items.dispatcher.detail, 'Rovo is off on this site.');
  const broken = await checked((fake, run, ctx) => { ctx.readSettings = async () => ({ version: 1, spaces: {} }); }, { rovoEnabled: null });
  assert.match(broken.items.app.detail, /fail their check/);
  assert.match(broken.items.dispatcher.detail, /Couldn't tell whether Rovo is on/);
});

test('readiness: a Jira refusal fails only its own item, with Jira\'s words', async () => {
  const { items } = await checked((fake) => { fake.state.refuseRead = 'slas'; });
  assert.equal(items.slas.detail, "Couldn't read the SLA fields: Missing permission to search SLA fields.");
  assert.equal(items.fields.ok, true);
  assert.equal(items.workflow.ok, true);
});

test('readiness: Forge asking for consent goes to the page untouched', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake, { rovoEnabled: true, readSettings: async () => null });
  const { run } = await runToEnd(fresh(), ctx);
  ctx.jira = async () => { throw Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' }); };
  await assert.rejects(runSetupStep(run, ctx), (error) => error.name === 'NEEDS_AUTHENTICATION_ERR');
});

// prasadamlokesh, 15 Dec: Harsha deleted the first Field Visits space; its
// statuses stayed on the site, out of every active workflow, so GET /status
// did not list them and Jira refused to make them again.
const LEFTOVERS = [
  { id: '10013', name: 'Assigned', scope: { type: 'GLOBAL' }, statusCategory: 'IN_PROGRESS', inUse: false },
  { id: '10014', name: 'En Route', scope: { type: 'GLOBAL' }, statusCategory: 'IN_PROGRESS', inUse: false },
  { id: '10015', name: 'Visit Complete', scope: { type: 'GLOBAL' }, statusCategory: 'IN_PROGRESS', inUse: false },
  { id: '10016', name: 'Cancelled', scope: { type: 'GLOBAL' }, statusCategory: 'DONE', inUse: false }
];

test('statuses a deleted space left on the site are used, not made again', async () => {
  const fake = fakeJira({ leftoverStatuses: LEFTOVERS });
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));
  const s = run.ids.statuses;
  assert.deepEqual([s.open, s.assigned, s.enRoute, s.inProgress, s.visitComplete, s.closed, s.cancelled], ['1', '10013', '10014', '3', '10015', '6', '10016']);
  assert.ok(!fake.state.creates.some((item) => item.startsWith('status:')), 'no status made');
  assert.deepEqual(run.warnings.filter((w) => /status/.test(w)), []);
});

test('statuses are read across pages; a same-named status in another category is not ours, so ours is made', async () => {
  const many = Array.from({ length: 450 }, (_, i) => ({ id: `other-${i}`, name: `Other ${i}`, scope: { type: 'GLOBAL' }, statusCategory: 'TODO', inUse: false }));
  const odd = { id: '30001', name: 'En Route', scope: { type: 'GLOBAL' }, statusCategory: 'TODO', inUse: false };
  const fake = fakeJira({ leftoverStatuses: [...many, odd], statusPage: 200 });
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.notEqual(run.ids.statuses.enRoute, '30001');
  const made = fake.state.statuses.find((item) => item.id === run.ids.statuses.enRoute);
  assert.deepEqual([made.name, made.statusCategory], ['En Route', 'IN_PROGRESS']);
  assert.deepEqual(fake.state.creates.filter((item) => item.startsWith('status:')).sort(), ['status:Assigned', 'status:Cancelled', 'status:En Route', 'status:Visit Complete']);
});

test('of several statuses with our name, the one in our category is used', async () => {
  const fake = fakeJira({
    leftoverStatuses: [
      { id: '40001', name: 'Visit Complete', scope: { type: 'GLOBAL' }, statusCategory: 'DONE', inUse: true },
      { id: '40002', name: 'Visit Complete', scope: { type: 'GLOBAL' }, statusCategory: 'IN_PROGRESS', inUse: false },
      { id: '40003', name: 'Visit Complete', scope: { type: 'PROJECT', project: { id: '9' } }, statusCategory: 'IN_PROGRESS', inUse: true }
    ]
  });
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  assert.equal(run.ids.statuses.visitComplete, '40002');
  assert.ok(!fake.state.creates.includes('status:Visit Complete'));
});

test('readiness: SLAs pass and save into space settings when matching sd-sla-field custom fields exist', async () => {
  const res = await checked((fake) => {
    for (const [index, sla] of TEMPLATE_SLAS.entries()) {
      fake.state.fields.push({ id: `customfield_90${index}`, name: sla.name, schema: { custom: SLA_FIELD_TYPE } });
    }
  });
  assert.equal(res.items.slas.ok, true);
  assert.equal(res.saved.length, 2);
  assert.equal(res.saved[1].entry.slaFields.length, TEMPLATE_SLAS.length);
  assert.deepEqual(res.saved[1].entry.slaFields[0], { id: 'customfield_900', name: 'Time to dispatch' });
});

test('readiness: partial SLA fields report only the missing SLA names without blocking setup', async () => {
  const { run, items } = await checked((fake) => {
    fake.state.fields.push({ id: 'customfield_900', name: 'Time to dispatch', schema: { custom: SLA_FIELD_TYPE } });
  });
  assert.equal(nextStep(run), null);
  assert.equal(items.slas.ok, false);
  assert.equal(items.slas.optional, true);
  assert.match(items.slas.detail, /Missing SLA fields: Time to start trip/);
  assert.doesNotMatch(items.slas.detail, /Time to dispatch/);
});

const consentError = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });

test('readiness: a consent request from any other read still goes to the page', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake, { rovoEnabled: true, readSettings: async () => null });
  const { run } = await runToEnd(fresh(), ctx);
  const asUser = ctx.jira;
  ctx.jira = async (method, path, ...rest) => { if (/\/field\/search/.test(path)) throw consentError(); return asUser(method, path, ...rest); };
  await assert.rejects(runSetupStep(run, ctx), (error) => error.name === 'NEEDS_AUTHENTICATION_ERR');
});

test('Field Schemes: associates all 37 custom fields with the project\'s Field Scheme in stepScreens and on recheck', async () => {
  const fake = fakeJira({ fieldSchemeId: 77 });
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));
  assert.equal(run.progress.fieldSchemeAssigned, true);
  assert.equal(fake.state.fieldSchemeFields[77].size, TEMPLATE_FIELDS.length);
  assert.ok(fake.state.fieldSchemeFields[77].has(run.ids.fields.siteAddress.id));
  assert.ok(fake.state.fieldSchemeFields[77].has(run.ids.fields.visitType.id));

  // Existing run created before fieldSchemeAssigned existed: recheck populates the Field Scheme.
  const fake2 = fakeJira({ fieldSchemeId: 88 });
  const { ctx: ctx2 } = context(fake2, { rovoEnabled: true });
  const oldRun = structuredClone(run);
  oldRun.done = [...oldRun.done, 'ready'];
  oldRun.progress.fieldSchemeAssigned = false;
  ctx2.readSettings = async () => withSpace(null, entryFromRun(oldRun), 'Asia/Kolkata');
  const after = await runSetupStep(oldRun, ctx2, { recheck: true });
  assert.equal(after.progress.fieldSchemeAssigned, true);
  assert.equal(fake2.state.fieldSchemeFields[88].size, TEMPLATE_FIELDS.length);
});

test('Field Schemes: surfaces partial 207 failure clearly during setup', async () => {
  const fake = fakeJira({ fieldSchemeId: 77, refuse: 'fieldScheme' });
  const { ctx } = context(fake);
  let run = fresh();
  while (nextStep(run) && nextStep(run) !== 'screens') run = await runSetupStep(run, ctx);
  while (nextStep(run) === 'screens' && !run.failed) run = await runSetupStep(run, ctx);
  assert.equal(run.failed.step, 'screens');
  assert.match(run.failed.message, /Field scheme locked/);
});

test('stepProject uses 20s create timeout policy and yields without failing when timeLeft runs low after creating the space', async () => {
  const fake = fakeJira();
  const policies = [];
  let left = 20000;
  const { ctx } = context(fake, { timeLeft: () => left });
  const rawJira = ctx.jira;
  ctx.jira = async (method, path, body, headers, policy) => {
    if (method === 'POST' && path === '/rest/api/3/project') policies.push(policy);
    const out = await rawJira(method, path, body, headers, policy);
    if (method === 'POST' && path === '/rest/api/3/project') left = 2000;
    return out;
  };
  let run = await runSetupStep(fresh(), ctx); // check
  run = await runSetupStep(run, ctx); // creates space, yields cleanly with failed === null
  assert.deepEqual(policies, [{ timeoutMs: 20000, totalTimeoutMs: 20000 }]);
  assert.equal(run.failed, null);
  assert.equal(nextStep(run), 'project');
  assert.equal(run.ids.projectId, '10100');

  left = 20000;
  run = await runSetupStep(run, ctx); // finishes issueTypeId + serviceDeskId cleanly
  assert.equal(run.failed, null);
  assert.equal(nextStep(run), 'fields');
  assert.equal(run.ids.serviceDeskId, '7');
});
