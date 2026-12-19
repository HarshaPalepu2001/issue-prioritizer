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
  StepError,
  validatorRuleKey,
  workflowPayload
} from '../src/lib/setup-run.js';
import { PORTAL_FORM, PORTAL_GROUP, REQUEST_TYPE, SLA_FIELD_TYPE, TEMPLATE_FIELDS, TEMPLATE_SCREENS, TEMPLATE_SLAS, TEMPLATE_STATUSES, templateFor } from '../src/lib/fv-template.js';
import { checkSettings, withSpace } from '../src/lib/settings-check.js';
import { checkReadiness, slaLine } from '../src/lib/setup-readiness.js';

const INPUTS = { name: 'Field Visits', key: 'NFV', people: ['lead-1', 'tech-2'], country: 'in', timeZone: 'Asia/Kolkata' };
const APP = { appId: 'app-1', environmentId: 'env-1', appAccountId: 'app-account' };

/** A small, stateful Jira. `loseAnswerAt`: the call (1-based) whose work is done but whose answer is lost. */
function fakeJira(options = {}) {
  const { loseAnswerAt = 0, takenKey = null, refuse = null, noJsm = false, trashed = [], fieldSchemeId = null, siteWorkTypes = [] } = options;
  let next = 20000;
  const id = () => String(next++);
  const state = {
    calls: 0,
    creates: [],
    // Unified Field Schemes: the scheme the space is on (null: the site has none, Jira answers 404) and the fields put on it.
    fieldSchemeId,
    fieldSchemeFields: {},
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
    // Work types on the site, and the work type schemes (a new service space comes with its own, of Task and Sub-task).
    workTypes: [
      { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
      { id: '10002', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
      ...siteWorkTypes
    ],
    typeSchemes: [{ id: '5', name: 'Jira Service Management Issue Type Scheme', description: 'generated automatically', issueTypeIds: ['10001', '10002'] }],
    typeSchemeProject: '5',
    workflows: [],
    schemes: [],
    schemeProject: null,
    forms: [],
    formDesigns: [],
    requestTypes: [],
    roleActors: [],
    // What the readiness check reads (a new basic service space's own).
    portalGroups: {},
    portalFields: {},
    // A new service space's own two SLAs are custom fields of Jira's SLA type (prasadamlokesh SMW, 15 Dec).
    slaFields: ['Time to first response', 'Time to resolution'],
    // The space's own SLAs as Jira shows them on its visits (fields with
    // { id, name, completedCycles, ongoingCycle }): a new service space has
    // Jira's two, both started when a request is created.
    spaceSlas: [
      { name: 'Time to first response', fieldId: 'customfield_sla_Time to first response', start: 'created', goalMillis: 8 * 3600000 },
      { name: 'Time to resolution', fieldId: 'customfield_sla_Time to resolution', start: 'created', goalMillis: 16 * 3600000 }
    ],
    // Open visits in the space, newest first, and the last JQL asked for them.
    visits: [],
    lastJql: null,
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
      // The service templates Jira Cloud's OpenAPI documents (15 Dec) and a
      // site's own list shows (prema-naik, 14 Dec). Whether a real site takes
      // the blank one through the API is not yet proven.
      const templates = ['company-managed-blank-service-project', 'basic-service-desk-project', 'itil-v2-service-desk-project', 'customer-service-desk-project'];
      if (body.projectTypeKey !== 'service_desk' || !templates.map((t) => `com.atlassian.servicedesk:${t}`).includes(body.projectTemplateKey)) {
        return { status: 400, body: { errorMessages: ['Invalid project template.'] } };
      }
      if (state.project?.key === body.key) return { status: 400, body: { errors: { projectKey: 'Key in use.' } } };
      state.project = created('project', { id: '10100', key: body.key, name: body.name, lead: { accountId: body.leadAccountId } });
      return { id: 10100, key: body.key };
    }
    if (method === 'GET' && p === '/rest/api/3/issuetype/project') return [{ id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 }, { id: '10002', subtask: true, hierarchyLevel: -1 }];
    if (method === 'GET' && p === '/rest/api/3/issuetype') return state.workTypes;
    if (method === 'POST' && p === '/rest/api/3/issuetype') {
      if (refuse === 'workType') return { status: 403, body: { errorMessages: ['You cannot add work types here.'] } };
      if (state.workTypes.some((item) => !item.scope && item.name.toLowerCase() === body.name.toLowerCase())) return { status: 409, body: { errorMessages: ['The name is in use.'] } };
      const made = created('issuetype', { id: id(), name: body.name, description: body.description, subtask: false, hierarchyLevel: body.hierarchyLevel });
      state.workTypes.push(made);
      return made;
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescheme') return { values: match(state.typeSchemes, q('queryString')), isLast: true };
    if (method === 'POST' && p === '/rest/api/3/issuetypescheme') {
      if (state.typeSchemes.some((item) => item.name.toLowerCase() === body.name.toLowerCase())) return { status: 409, body: { errorMessages: ['The scheme name is in use.'] } };
      const made = created('typescheme', { id: id(), name: body.name, description: body.description, issueTypeIds: body.issueTypeIds, defaultIssueTypeId: body.defaultIssueTypeId });
      state.typeSchemes.push(made);
      return { issueTypeSchemeId: made.id };
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescheme/project') {
      return { values: state.typeSchemeProject ? [{ issueTypeScheme: { id: state.typeSchemeProject }, projectIds: ['10100'] }] : [] };
    }
    if (method === 'PUT' && p === '/rest/api/3/issuetypescheme/project') {
      if (refuse === 'typeScheme' && !state.allowTypeScheme) return { status: 400, body: { errorMessages: ['The scheme cannot be used by this space.'] } };
      state.typeSchemeProject = body.issueTypeSchemeId;
      return { status: 204, body: null };
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescheme/mapping') {
      const wanted = url.searchParams.getAll('issueTypeSchemeId');
      return { values: state.typeSchemes.filter((item) => wanted.includes(item.id)).flatMap((item) => item.issueTypeIds.map((issueTypeId) => ({ issueTypeSchemeId: item.id, issueTypeId }))), isLast: true };
    }
    if (method === 'GET' && p === '/rest/servicedeskapi/servicedesk') return { values: state.project ? [{ id: '7', projectId: '10100' }] : [], isLastPage: true };
    if (method === 'GET' && p === '/rest/api/3/field/search') {
      const ids = url.searchParams.getAll('id');
      const slaMatches = state.slaFields
        .filter((name) => name.toLowerCase().includes((q('query') || '').toLowerCase()))
        .map((name) => ({ id: `customfield_sla_${name}`, name, schema: { custom: SLA_FIELD_TYPE } }));
      return { values: ids.length ? state.fields.filter((field) => ids.includes(field.id)) : [...match(state.fields, q('query')), ...slaMatches] };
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
    if (method === 'GET' && p === '/rest/api/3/config/fieldschemes') return { status: 404, body: {} };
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
            results.push({ fieldId, schemeId: sid, success: true });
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
      if (method === 'GET') return state.refuseRead === 'form' ? { status: 403, body: { errorMessage: 'Forms are not available to you.' } } : state.forms;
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
      // An entry is a field id (Jira's default: required) or { fieldId, required }.
      return { requestTypeFields: (state.portalFields[m[1]] || ['summary']).map((entry) => (typeof entry === 'string' ? { fieldId: entry, required: true } : entry)) };
    }
    if (method === 'GET' && /^\/rest\/servicedeskapi\/servicedesk\/[^/]+\/requesttypegroup$/.test(p)) {
      return { values: [{ id: '1', name: 'General' }, { id: '2', name: 'Need approval' }] };
    }
    if (method === 'GET' && p === '/rest/api/3/search/jql') {
      if (state.refuseRead === 'sla') return { status: 400, body: { errorMessages: ['The value of field status is invalid.'] } };
      state.lastJql = q('jql');
      const slaField = (sla) => ({
        id: String(state.spaceSlas.indexOf(sla) + 100),
        name: sla.name,
        completedCycles: sla.completed ? [{ goalDuration: { millis: sla.goalMillis } }] : [],
        ...(sla.start === 'created' && !sla.completed
          ? { ongoingCycle: { paused: Boolean(sla.paused), ...(sla.goalMillis === null ? {} : { goalDuration: { millis: sla.goalMillis } }) } }
          : {})
      });
      const fields = () => ({ summary: 'Test visit', status: { id: '1' }, ...Object.fromEntries(state.spaceSlas.map((sla) => [sla.fieldId, slaField(sla)])) });
      return { issues: state.visits.slice(0, 1).map((key) => ({ key, fields: fields() })) };
    }
    if (method === 'GET' && p === '/rest/api/3/user/assignable/search') {
      return state.roleActors.includes(q('accountId')) ? [{ accountId: q('accountId') }] : [];
    }
    if ((m = /^\/rest\/servicedeskapi\/servicedesk\/[^/]+\/requesttype$/.exec(p))) {
      if (method === 'GET') return { values: q('searchQuery') && q('includeHiddenRequestTypesInSearch') !== 'true'
        ? state.requestTypes.filter((item) => (state.portalGroups[item.id] || []).length)
        : state.requestTypes };
      if (refuse === 'requestType') return { status: 400, body: { errorMessage: 'nope', errorMessages: ['Request types cannot be created here.'] } };
      const made = created('requesttype', { id: id(), name: body.name, issueTypeId: body.issueTypeId });
      state.requestTypes.push(made);
      return made;
    }
    if (method === 'GET' && p === '/rest/api/3/project/10100/role') {
      return { Administrators: 'https://jira.test/rest/api/3/project/10100/role/10002', 'Service Desk Team': 'https://jira.test/rest/api/3/project/10100/role/10003' };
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
  const slaSaved = [];
  return {
    saved,
    slaSaved,
    ctx: {
      jira: fake.jira,
      app: APP,
      timeLeft: () => 20000,
      checkpoint: async () => {},
      saveSpace: async (entry, timeZone) => saved.push({ entry, timeZone }),
      saveSlaFields: async (projectId, slaFields) => slaSaved.push({ projectId, slaFields }),
      ...extra
    }
  };
}

// The steps that build the space: all but the final readiness check, which
// has tests of its own (test/setup-readiness.test.js).
const BUILD_STEPS = SETUP_STEPS.filter((step) => step !== 'ready' && step !== 'finish');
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

const fresh = (inputs = INPUTS) => newRun({ runId: 'run-1', inputs, adminAccountId: 'lead-1', now: Date.UTC(2026, 11, 14) });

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
  assert.equal(String(fake.state.schemeProject), run.ids.workflowSchemeId);
  assert.equal(fake.state.itssProject, run.ids.issueTypeScreenSchemeId);

  assert.equal(saved.length, 1);
  const record = withSpace(null, saved[0].entry, saved[0].timeZone);
  assert.deepEqual(checkSettings(record), { ok: true });
  assert.equal(saved[0].entry.key, 'NFV');
  assert.equal(saved[0].entry.country, 'in');
  assert.equal(saved[0].entry.visit.trips.start.transitionId, '21');
  assert.deepEqual(run.warnings, [], 'the portal group and form are Finish\'s, not a standing warning');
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

test('screens, schemes or a workflow left by an earlier space with this key stop the check, naming each, before anything is made', async () => {
  const fake = fakeJira();
  fake.state.screens.push({ id: '9001', name: 'NFV: Create visit', description: '[ft:old-run]' }, { id: '9002', name: 'nfv: Cancel visit', description: '' });
  fake.state.screenSchemes.push({ id: 9003, name: 'NFV: Visit screens', description: '[ft:old-run]' });
  fake.state.itss.push({ id: '9004', name: 'NFV: Visit screen scheme', description: '[ft:old-run]' });
  fake.state.workflows.push({ id: { entityId: 'w1' }, name: 'NFV: Field Visit Workflow', description: '[ft:old-run]' });
  fake.state.schemes.push({ id: 9005, name: 'NFV: Field Visit Workflow Scheme', description: '[ft:old-run]' });
  fake.state.screens.push({ id: '9006', name: 'NFV: Something else', description: '' });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed.step, 'check');
  const text = run.failed.message;
  assert.match(text, /Screens: NFV: Create visit, nfv: Cancel visit\./);
  assert.match(text, /Screen schemes: NFV: Visit screens\./);
  assert.match(text, /Work type screen schemes: NFV: Visit screen scheme\./);
  assert.match(text, /Workflows: NFV: Field Visit Workflow\./);
  assert.match(text, /Workflow schemes: NFV: Field Visit Workflow Scheme\./);
  assert.ok(!text.includes('Something else'));
  assert.deepEqual(fake.state.creates, []);
});

test('the same names under another space key do not stop the check', async () => {
  const fake = fakeJira();
  fake.state.screens.push({ id: '9001', name: 'OTHER: Create visit', description: '' });
  fake.state.workflows.push({ id: { entityId: 'w1' }, name: 'OTHER: Field Visit Workflow', description: '' });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed, null);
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

test("the workflow's Jira-filled stamps are exactly FV's (read from mgtechdemo's workflow v14): who and when, with Jira's own tokens", async () => {
  const fake = fakeJira();
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  const [workflow] = workflowPayload(run, APP).workflows;
  const actions = Object.fromEntries(workflow.transitions.map((t) => [t.id, (t.actions || []).map((a) => `${a.parameters.field}|${a.parameters.value}`)]));
  const id = (key) => run.ids.fields[key].id;
  assert.deepEqual(actions['11'], [`${id('dispatchedBy')}|%%CURRENT_USER%%`]);
  assert.deepEqual(actions['71'], [`${id('dispatchedBy')}|%%CURRENT_USER%%`]);
  assert.deepEqual(actions['41'], [`${id('visitCompletedAt')}|%%CURRENT_DATETIME%%`, `${id('completedBy')}|%%CURRENT_USER%%`]);
  assert.equal(actions['51'].length, 2);
  assert.match(actions['51'][0], /^resolution\|\d+$/);
  assert.equal(actions['51'][1], `${id('feedbackLoggedBy')}|%%CURRENT_USER%%`);
  assert.match(actions['61'].join(), /^resolution\|\d+$/);
  assert.deepEqual(actions['21'], []);
  assert.deepEqual(actions['31'], []);
  assert.ok(workflow.transitions.every((t) => (t.actions || []).every((a) => a.ruleKey === 'system:update-field' && a.parameters.mode === 'replace')));
});

test("Create, Edit and View details list FV's ten fields, and Site Address is multi-line as on FV", () => {
  const names = (screen) => screen.tabs[0].fields;
  const [create, edit, view] = ['create', 'edit', 'view'].map((key) => TEMPLATE_SCREENS.find((screen) => screen.key === key));
  const ten = ['summary', 'reporter', 'visitType', 'siteAddress', 'preferredVisitDate', 'priority', 'description', 'attachment', 'labels', 'visitRegion'];
  assert.deepEqual(names(create), ten);
  assert.deepEqual(names(edit), ten);
  assert.deepEqual(names(view), [...ten, 'siteCoordinates']);
  assert.equal(TEMPLATE_FIELDS.find((field) => field.key === 'siteAddress').type, 'paragraph');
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
  return { fake, run, items, reads: fake.state.calls - callsBefore, madeNothing: fake.state.creates.length === createsBefore };
}

const failing = (items) => Object.values(items).filter((item) => !item.ok).map((item) => item.id);

test('readiness: a fresh space passes every check Set up can make, then waits for the two things Jira gives an app no way to do', async () => {
  const { run, items, reads, madeNothing } = await checked();
  assert.deepEqual(failing(items).map((id) => [id, items[id].detail]), []);
  assert.equal(run.failed, null);
  assert.equal(nextStep(run), 'finish');
  assert.deepEqual(Object.keys(items), ['workType', 'fields', 'screens', 'workflow', 'form', 'people', 'app', 'dispatcher', 'auditor']);
  assert.ok(madeNothing, 'the check only reads');
  assert.ok(reads < 40, `${reads} Jira reads`);
});

test('readiness: queues are not part of Set up', async () => {
  const { items, run } = await finishChecked();
  assert.ok(!('queues' in items));
  assert.ok(![...run.readiness, ...run.finish].some((item) => /queue/i.test(item.label)));
});

test('readiness: Rovo off fails the Dispatcher and the Auditor, which both ship inside the app', async () => {
  const off = await checked(() => {}, { rovoEnabled: false });
  assert.deepEqual(failing(off.items), ['dispatcher', 'auditor']);
  assert.equal(off.items.auditor.detail, 'Rovo is off on this site.');
  const unknown = await checked(() => {}, { rovoEnabled: null });
  assert.match(unknown.items.auditor.detail, /Couldn't tell whether Rovo is on/);
});

// ── Finish: the portal group and form, and the SLAs, done by hand and checked ──

/** A built space whose readiness passed, then the finish step. */
async function finishChecked(prepare = () => {}, extra = {}) {
  const fake = fakeJira();
  const { ctx, saved, slaSaved } = context(fake, { rovoEnabled: true, ...extra });
  const { run: built } = await runToEnd(fresh(), ctx);
  const settings = withSpace(null, saved[0].entry, saved[0].timeZone);
  ctx.readSettings = async () => settings;
  const ready = await runSetupStep(built, ctx);
  assert.equal(ready.failed, null, JSON.stringify(ready.failed));
  await prepare(fake, ready, ctx);
  const callsBefore = fake.state.calls;
  const createsBefore = fake.state.creates.length;
  const run = await runSetupStep(ready, ctx);
  const items = Object.fromEntries((run.finish || []).map((item) => [item.id, item]));
  return { fake, run, items, slaSaved, reads: fake.state.calls - callsBefore, madeNothing: fake.state.creates.length === createsBefore };
}

/** What an admin does in Jira from the list: the group, the form, and the six SLAs. */
function doTheHandWork(fake, run) {
  const field = (key) => run.ids.fields[key].id;
  fake.state.portalGroups[run.ids.requestTypeId] = ['1'];
  fake.state.portalFields[run.ids.requestTypeId] = ['summary', ...PORTAL_FORM.map((item) => item.id || field(item.key))]
    .map((fieldId) => ({ fieldId, required: fieldId === field('siteAddress') || fieldId === field('visitType') || fieldId === 'summary' }));
  // The six SLAs as the Rovo message asks (Time to resolution changed, not
  // added; Jira's Time to first response left as it is), and the test visit.
  const others = fake.state.spaceSlas.filter((sla) => !TEMPLATE_SLAS.some((ours) => ours.name === sla.name));
  fake.state.spaceSlas = [...others, ...TEMPLATE_SLAS.map((sla) => ({
    name: sla.name,
    fieldId: `customfield_sla_${sla.name}`,
    start: sla.start.includes('created') ? 'created' : 'later',
    goalMillis: sla.goalHours === null ? null : sla.goalHours * 3600000
  }))];
  fake.state.visits = ['NFV-1'];
}

/** One of the space's SLAs, to change what Jira shows on the visit. */
const spaceSla = (fake, name) => fake.state.spaceSlas.find((sla) => sla.name === name);
const dropSla = (fake, name) => { fake.state.spaceSlas = fake.state.spaceSlas.filter((sla) => sla.name !== name); };

test('finish: a fresh space is not finished; each item says what to do in Jira and where', async () => {
  const { run, items, reads, madeNothing } = await finishChecked();
  assert.equal(nextStep(run), 'finish');
  assert.equal(run.failed.step, 'finish');
  assert.equal(run.failed.message, '2 things are left to do in Jira.');
  assert.deepEqual(Object.keys(items), ['portal', 'slas']);
  assert.equal(items.portal.ok, false);
  assert.equal(items.portal.detail, '"Book a field visit" isn\'t in the General portal group; the form doesn\'t ask for Site Address, Visit Type, Preferred Visit Date, Description, Attachment.');
  assert.deepEqual(items.portal.steps, [
    'Put "Book a field visit" in the General portal group.',
    'Open its form and make it ask, after Summary: Site Address (required), Visit Type (required), Preferred Visit Date, Description, Attachment.'
  ]);
  assert.deepEqual(items.portal.link, { label: 'Open request types', path: '/jira/servicedesk/projects/NFV/settings/request-types' });
  assert.equal(items.slas.detail, 'Field Trip checks the SLAs on an Open visit, and the space has none. Create a test visit, then Re-check.');
  assert.equal(items.slas.steps.length, 2);
  assert.match(items.slas.steps[1], /create a test visit/);
  assert.equal(items.slas.list.length, TEMPLATE_SLAS.length);
  assert.equal(items.slas.list[0], 'Time to dispatch: starts at Issue created; stops at Assigned or Cancelled; never pauses; goal 2 h on the Sample 9-5 Calendar.');
  assert.equal(items.slas.list[5], 'On-site time: starts at In Progress; stops at Visit Complete or Cancelled; never pauses; no goal.');
  assert.deepEqual(items.slas.link, { label: 'Open SLAs', path: '/jira/servicedesk/projects/NFV/settings/sla' });
  assert.match(items.slas.note, /where an SLA stops/);
  assert.ok(madeNothing, 'the check only reads');
  assert.ok(reads <= 12, `${reads} Jira reads`);
});

test('finish: each item carries a Rovo chat message built from the template and this space\'s ids', async () => {
  const { run, items } = await finishChecked();
  const field = (key) => run.ids.fields[key].id;

  const portal = items.portal.rovo;
  assert.equal(portal.skill, '/manage-request-type');
  assert.ok(portal.prompt.startsWith('/manage-request-type '), 'the skill leads, so Rovo chat reads it as the command');
  assert.match(portal.prompt, /space NFV \(Field Visits\)/);
  assert.ok(portal.prompt.includes(`edit the request type "${REQUEST_TYPE.name}" (request type ID ${run.ids.requestTypeId}) for the`), 'the space has the request type: edit that one, by its id');
  assert.ok(portal.prompt.includes(`"${PORTAL_GROUP}" portal group`));
  // The form, in the template's order, with this space's own field ids and what is required.
  assert.ok(portal.prompt.includes(`Site Address (${field('siteAddress')}, required), Visit Type (${field('visitType')}, required), Preferred Visit Date (${field('preferredVisitDate')}), Description (description), Attachment (attachment).`));
  assert.match(portal.prompt, /Do not delete anything\./);

  const slas = items.slas.rovo;
  assert.equal(slas.skill, '/manage-sla');
  assert.ok(slas.prompt.startsWith('/manage-sla '));
  assert.match(slas.prompt, /space NFV \(Field Visits\)/);
  for (const sla of TEMPLATE_SLAS) assert.ok(slas.prompt.includes(`- ${slaLine(sla)}`), `${sla.name} is in the message exactly as in the list`);
  assert.match(slas.prompt, /no pause conditions and the Sample 9-5 Calendar/);
  assert.match(slas.prompt, /change it instead of adding another/);
  assert.equal(slas.prompt.split('\n').length, TEMPLATE_SLAS.length + 1, 'one line per SLA after the instruction');
});

test('finish: with no request type yet, the message asks Rovo to create it', async () => {
  const { items } = await finishChecked((fake, ready) => { delete ready.ids.requestTypeId; });
  assert.ok(items.portal.rovo.prompt.includes(`create the request type "${REQUEST_TYPE.name}"`));
  assert.ok(!items.portal.rovo.prompt.includes('edit the request type'));
  assert.ok(!items.portal.rovo.prompt.includes('request type ID'), 'no id to name yet');
});

test('finish: once the group, the form and the SLAs are in Jira, Check again finishes the run', async () => {
  const { run, items } = await finishChecked((fake, ready) => doTheHandWork(fake, ready));
  assert.equal(run.failed, null);
  assert.equal(nextStep(run), null);
  assert.deepEqual(failing(items), []);
});

test('finish: Check again after a partial fix still names only what is left', async () => {
  const fake = fakeJira();
  const { ctx, saved } = context(fake, { rovoEnabled: true });
  const { run: built } = await runToEnd(fresh(), ctx);
  const settings = withSpace(null, saved[0].entry, saved[0].timeZone);
  ctx.readSettings = async () => settings;
  const ready = await runSetupStep(built, ctx);
  const first = await runSetupStep(ready, ctx);
  assert.equal(first.failed.message, '2 things are left to do in Jira.');
  doTheHandWork(fake, ready);
  dropSla(fake, 'On-site time');
  const second = await runSetupStep({ ...first, failed: null }, ctx);
  assert.equal(second.failed.message, 'One thing is left to do in Jira.');
  assert.deepEqual(second.finish.filter((item) => !item.ok).map((item) => item.id), ['slas']);
  assert.equal(second.finish.find((item) => item.id === 'slas').detail, 'SLAs not as Field Trip needs: On-site time (missing).');
});

test('finish: the request type in another group, or a form that leaves Site Address optional, is not finished', async () => {
  const wrongGroup = await finishChecked((fake, ready) => { doTheHandWork(fake, ready); fake.state.portalGroups[ready.ids.requestTypeId] = ['2']; });
  assert.equal(wrongGroup.items.portal.detail, '"Book a field visit" isn\'t in the General portal group.');

  const optional = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    fake.state.portalFields[ready.ids.requestTypeId] = fake.state.portalFields[ready.ids.requestTypeId]
      .map((entry) => ({ ...entry, required: false }));
  });
  assert.equal(optional.items.portal.detail, '"Book a field visit" Site Address and Visit Type must be required on the form.');

  const leftOut = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    fake.state.portalFields[ready.ids.requestTypeId] = fake.state.portalFields[ready.ids.requestTypeId]
      .filter((entry) => !['description', 'attachment'].includes(entry.fieldId));
  });
  assert.equal(leftOut.items.portal.detail, '"Book a field visit" the form doesn\'t ask for Description, Attachment.');
});

test('finish: without a request type, the list starts with adding one', async () => {
  const { items } = await finishChecked((fake, ready) => { ready.ids.requestTypeId = undefined; });
  assert.equal(items.portal.detail, 'The space has no "Book a field visit" request type.');
  assert.equal(items.portal.steps[0], 'Add a request type named "Book a field visit" for the Field Visit work type.');
});

test('finish: SLAs are read off the newest Open visit of this space only', async () => {
  const { fake, run } = await finishChecked((fake, ready) => doTheHandWork(fake, ready));
  assert.equal(run.failed, null);
  assert.equal(fake.state.lastJql, `project = "NFV" AND status = ${run.ids.statuses.open} ORDER BY created DESC`);
});

test("finish: an SLA field on the site but not among this space's SLAs does not count", async () => {
  const { items } = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    // Another space has "Time to dispatch"; the site-wide field search finds it, the visit does not.
    fake.state.slaFields.push('Time to dispatch');
    dropSla(fake, 'Time to dispatch');
  });
  assert.equal(items.slas.detail, 'SLAs not as Field Trip needs: Time to dispatch (missing).');
});

test('finish: an SLA that starts at the wrong time is named, with where it must start', async () => {
  const { items } = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    spaceSla(fake, 'Time to dispatch').start = 'later';
    spaceSla(fake, 'Time to start trip').start = 'created';
  });
  assert.equal(items.slas.detail, 'SLAs not as Field Trip needs: Time to dispatch (not running on NFV-1; it must start when a visit is created), Time to start trip (already started on NFV-1; it must start at Assigned).');
});

test('finish: an SLA that already stopped on an Open visit, or paused, is not as FV has it', async () => {
  const { items } = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    spaceSla(fake, 'Time to arrive on site').completed = true;
    spaceSla(fake, 'Time to resolution').paused = true;
  });
  assert.equal(items.slas.detail, 'SLAs not as Field Trip needs: Time to arrive on site (not running on NFV-1; it must start when a visit is created), Time to resolution (paused on NFV-1; it must never pause).');
});

test("finish: a running SLA must have FV's goal outside production; in production any goal, but a goal", async () => {
  const prepare = (fake, ready) => {
    doTheHandWork(fake, ready);
    spaceSla(fake, 'Time to dispatch').goalMillis = 3 * 3600000;
  };
  const dev = await finishChecked(prepare, { strictSlaGoals: true });
  assert.equal(dev.items.slas.detail, 'SLAs not as Field Trip needs: Time to dispatch (goal is 3 h, not 2 h).');
  const prod = await finishChecked(prepare, { strictSlaGoals: false });
  assert.equal(prod.items.slas.ok, true);

  const noGoal = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    spaceSla(fake, 'Time to resolution').goalMillis = null;
  }, { strictSlaGoals: false });
  assert.equal(noGoal.items.slas.detail, 'SLAs not as Field Trip needs: Time to resolution (no goal).');
});

test('finish: two SLAs with one name in the space are not guessed between', async () => {
  const { items, slaSaved } = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    fake.state.spaceSlas.push({ name: 'Time to resolution', fieldId: 'customfield_99999', start: 'created', goalMillis: 16 * 3600000 });
  });
  assert.equal(items.slas.detail, 'SLAs not as Field Trip needs: Time to resolution (2 SLAs in the space have this name).');
  assert.ok(!slaSaved[0].slaFields.some((sla) => sla.name === 'Time to resolution'));
});

test('finish: a Jira refusal fails only its own item, with Jira\'s words', async () => {
  const { items } = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    fake.state.refuseRead = 'sla';
  });
  assert.equal(items.slas.detail, "Couldn't read the space's newest Open visit: The value of field status is invalid.");
  assert.equal(items.portal.ok, true);
});

test('finish: a consent request goes to the page; the finish list is not lost', async () => {
  const fake = fakeJira();
  const { ctx, saved } = context(fake, { rovoEnabled: true });
  const { run: built } = await runToEnd(fresh(), ctx);
  ctx.readSettings = async () => withSpace(null, saved[0].entry, saved[0].timeZone);
  const ready = await runSetupStep(built, ctx);
  const asUser = ctx.jira;
  ctx.jira = async (method, path, ...rest) => { if (/requesttypegroup/.test(path)) throw consentError(); return asUser(method, path, ...rest); };
  await assert.rejects(runSetupStep(ready, ctx), (error) => error.name === 'NEEDS_AUTHENTICATION_ERR');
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
  const { items } = await checked((fake) => { fake.state.refuseRead = 'form'; });
  assert.equal(items.form.detail, "Couldn't read the space's forms: Forms are not available to you.");
  assert.equal(items.fields.ok, true);
  assert.equal(items.workflow.ok, true);
});

// prasadamlokesh, 15 Dec: Forge answered a call no grant covers with 401
// NEEDS_AUTHENTICATION_ERR, and the whole check turned into "Allow access".
const consentError = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });

test('readiness: a consent request from any other read still goes to the page', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake, { rovoEnabled: true, readSettings: async () => null });
  const { run } = await runToEnd(fresh(), ctx);
  const asUser = ctx.jira;
  ctx.jira = async (method, path, ...rest) => { if (/\/field\/search/.test(path)) throw consentError(); return asUser(method, path, ...rest); };
  await assert.rejects(runSetupStep(run, ctx), (error) => error.name === 'NEEDS_AUTHENTICATION_ERR');
});

// ── Finish: the SLA fields found in Jira are saved into the space's settings ──

const slaEntries = (names) => names.map((name) => ({ id: `customfield_sla_${name}`, name }));
const WITH_A_GOAL = TEMPLATE_SLAS.filter((sla) => sla.goalHours !== null).map((sla) => sla.name);

test("finish: with all six SLAs in Jira, the five with a goal are saved in the template's order (FV's own list)", async () => {
  const { run, slaSaved } = await finishChecked((fake, ready) => doTheHandWork(fake, ready));
  assert.equal(run.failed, null);
  assert.equal(slaSaved.length, 1);
  assert.equal(slaSaved[0].projectId, '10100');
  assert.deepEqual(slaSaved[0].slaFields, slaEntries(WITH_A_GOAL));
});

test('finish: an SLA missing in Jira is left out of what is saved, and the finish still asks for it', async () => {
  const { run, slaSaved } = await finishChecked((fake, ready) => {
    doTheHandWork(fake, ready);
    dropSla(fake, 'Time to dispatch');
  });
  assert.equal(run.failed.step, 'finish');
  assert.deepEqual(slaSaved[0].slaFields, slaEntries(WITH_A_GOAL.filter((name) => name !== 'Time to dispatch')));
});

test('finish: with no Open visit, or when Jira cannot answer, nothing is saved and what is saved stays as it is', async () => {
  const none = await finishChecked((fake, ready) => { doTheHandWork(fake, ready); fake.state.visits = []; });
  assert.equal(none.run.failed.step, 'finish');
  assert.deepEqual(none.slaSaved, []);

  const refused = await finishChecked((fake, ready) => { doTheHandWork(fake, ready); fake.state.refuseRead = 'sla'; });
  assert.equal(refused.run.failed.step, 'finish');
  assert.deepEqual(refused.slaSaved, []);
});

test('finish: a refused save fails the finish step plainly', async () => {
  const { run } = await finishChecked((fake, ready) => doTheHandWork(fake, ready), {
    saveSlaFields: async () => { throw new StepError("This space isn't in Field Trip's saved settings, so its SLAs can't be saved."); }
  });
  assert.equal(run.failed.step, 'finish');
  assert.match(run.failed.message, /SLAs can't be saved/);
});

test('the space is made from the blank service template, so the portal gets no template request types', async () => {
  const fake = fakeJira();
  const sent = [];
  const original = fake.jira;
  const ctx = { ...context(fake).ctx, jira: async (method, path, body, ...rest) => { if (method === 'POST' && path === '/rest/api/3/project') sent.push(body); return original(method, path, body, ...rest); } };
  await runToEnd(fresh(), ctx);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].projectTemplateKey, 'com.atlassian.servicedesk:company-managed-blank-service-project');
  assert.equal(sent[0].projectTypeKey, 'service_desk');
});

test('Field Schemes: every template field is put on the space\'s field scheme, once, and the step is not repeated', async () => {
  const fake = fakeJira({ fieldSchemeId: 77 });
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));
  assert.equal(run.progress.fieldSchemeAssigned, true);
  assert.equal(fake.state.fieldSchemeFields[77].size, TEMPLATE_FIELDS.length);
  assert.ok(fake.state.fieldSchemeFields[77].has(run.ids.fields.siteAddress.id));
  assert.ok(fake.state.fieldSchemeFields[77].has(run.ids.fields.visitType.id));
});

test('Field Schemes: a site without field schemes (Jira answers 404) is left alone and setup carries on', async () => {
  const fake = fakeJira();
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));
  assert.deepEqual(fake.state.fieldSchemeFields, {});
});

test('Field Schemes: a field Jira will not put on the scheme stops the screens step with Jira\'s words', async () => {
  const fake = fakeJira({ fieldSchemeId: 77, refuse: 'fieldScheme' });
  const { ctx } = context(fake);
  let run = fresh();
  while (nextStep(run) && nextStep(run) !== 'screens') run = await runSetupStep(run, ctx);
  while (nextStep(run) === 'screens' && !run.failed) run = await runSetupStep(run, ctx);
  assert.equal(run.failed.step, 'screens');
  assert.match(run.failed.message, /Field scheme locked/);
});

// ── Test names: a run on a site that already has a real Field Visits space ──

const TAG = 'NFV';

test('test names: a tagged run makes its own copy of every site-wide object and reuses nothing untagged', async () => {
  const fake = fakeJira();
  // What an existing FV space left on the site, under the template's own names.
  const oldFields = TEMPLATE_FIELDS.map((field, index) => ({ id: `customfield_${700 + index}`, name: field.name, description: 'a real FV field', schema: { custom: 'x' } }));
  fake.state.fields.push(...oldFields);
  const oldStatuses = TEMPLATE_STATUSES.map((status, index) => ({ id: `${900 + index}`, name: status.name, scope: { type: 'GLOBAL' }, statusCategory: status.category, inUse: true }));
  fake.state.statuses.push(...oldStatuses);
  fake.state.resolutions.push({ id: '800', name: 'Completed' }, { id: '801', name: 'Cancelled' });
  const old = new Set([...oldFields, ...oldStatuses].map((item) => item.id));

  const { run, failures } = await runToEnd(fresh({ ...INPUTS, nameTag: TAG }), context(fake).ctx);
  assert.deepEqual(failures, []);
  assert.ok(built(run));

  // Fields: one new field per template field, tagged, and the run points at its own, never the old ones.
  const mine = fake.state.fields.filter((field) => String(field.description).includes('[ft:run-1]'));
  assert.equal(mine.length, TEMPLATE_FIELDS.length);
  assert.ok(mine.every((field) => field.name.startsWith(`${TAG} `)), mine.map((field) => field.name).join(', '));
  assert.ok(Object.values(run.ids.fields).every((field) => !old.has(field.id)), 'no old field was reused');

  // Statuses and resolutions: new ones under the tag, none of the old.
  assert.ok(Object.values(run.ids.statuses).every((id) => !old.has(String(id))), 'no old status was reused');
  const workflowStatuses = fake.state.lastWorkflowBody.statuses.map((status) => status.name);
  assert.equal(workflowStatuses.length, TEMPLATE_STATUSES.length);
  assert.ok(workflowStatuses.every((name) => name.startsWith(`${TAG} `)), workflowStatuses.join(', '));
  assert.deepEqual(fake.state.resolutions.filter((item) => item.name.startsWith(`${TAG} `)).map((item) => item.name), [`${TAG} Completed`, `${TAG} Cancelled`]);

  // The form and the request type.
  assert.deepEqual(fake.state.forms.map((form) => form.name), [`${TAG} On-site completion checklist`]);
  assert.deepEqual(fake.state.requestTypes.map((type) => type.name), [`${TAG} Book a field visit`]);
});

test('test names: ready, finish and the Rovo messages use the tagged names, and Check again finishes the run', async () => {
  const fake = fakeJira();
  const { ctx, saved, slaSaved } = context(fake, { rovoEnabled: true });
  const { run: built1 } = await runToEnd(fresh({ ...INPUTS, nameTag: TAG }), ctx);
  const settings = withSpace(null, saved[0].entry, saved[0].timeZone);
  ctx.readSettings = async () => settings;
  assert.equal(saved[0].entry.visit.checklistForm, `${TAG} On-site completion checklist`);
  const ready = await runSetupStep(built1, ctx);
  assert.equal(ready.failed, null, JSON.stringify(ready.failed));

  fake.state.visits = ['NFV-1'];
  const first = await runSetupStep(ready, ctx);
  const items = Object.fromEntries(first.finish.map((item) => [item.id, item]));
  // The space's own default "Time to resolution" is not the tagged SLA.
  assert.match(items.slas.detail, /NFV Time to resolution \(missing\)/);
  assert.equal(items.slas.list[0], 'NFV Time to dispatch: starts at Issue created; stops at NFV Assigned or NFV Cancelled; never pauses; goal 2 h on the Sample 9-5 Calendar.');
  assert.ok(items.portal.steps.every((step) => !/"Book a field visit"/.test(step)), 'no untagged request type name in the steps');
  assert.ok(items.portal.steps[0].includes('"NFV Book a field visit"'));
  assert.ok(items.portal.steps[1].includes('Site Address'), 'form line names the tagged field');
  assert.ok(items.portal.steps[1].includes('NFV Site Address (required)'));
  assert.ok(items.portal.rovo.prompt.includes('"NFV Book a field visit"'));
  assert.ok(items.portal.rovo.prompt.includes('NFV Site Address (customfield_'));
  assert.ok(items.slas.rovo.prompt.includes('- NFV Time to dispatch: starts at Issue created; stops at NFV Assigned or NFV Cancelled;'));

  // The admin (or Rovo) makes the group, the form and the six tagged SLAs.
  const field = (key) => first.ids.fields[key].id;
  fake.state.portalGroups[first.ids.requestTypeId] = ['1'];
  fake.state.portalFields[first.ids.requestTypeId] = ['summary', ...templateFor(TAG).PORTAL_FORM.map((item) => item.id || field(item.key))]
    .map((fieldId) => ({ fieldId, required: fieldId === field('siteAddress') || fieldId === field('visitType') || fieldId === 'summary' }));
  fake.state.spaceSlas = [...fake.state.spaceSlas, ...templateFor(TAG).TEMPLATE_SLAS.map((sla) => ({
    name: sla.name, fieldId: `customfield_sla_${sla.name}`, start: sla.start.includes('created') ? 'created' : 'later', goalMillis: sla.goalHours === null ? null : sla.goalHours * 3600000
  }))];
  const done = await runSetupStep(first, ctx);
  assert.equal(nextStep(done), null, JSON.stringify(done.failed));
  assert.deepEqual(slaSaved.at(-1).slaFields.map((sla) => sla.name), ['NFV Time to dispatch', 'NFV Time to start trip', 'NFV Time to arrive on site', 'NFV Time to resolution', 'NFV Time to collect feedback']);
});

test('test names: with no tag the names are the template\'s own, unchanged', () => {
  assert.equal(templateFor(''), templateFor(undefined));
  assert.equal(templateFor(undefined).TEMPLATE_FIELDS[0].name, 'Site Address');
  assert.equal(templateFor(TAG).TEMPLATE_FIELDS[0].name, 'NFV Site Address');
  // A Jira system field on the portal form keeps its own name.
  assert.deepEqual(templateFor(TAG).PORTAL_FORM.filter((field) => field.id).map((field) => field.name), ['Description', 'Attachment']);
});

test('test names: every run on the same site makes its own 37 fields and no two runs share an id', async () => {
  const fake = fakeJira();
  const owners = [];
  for (const [index, key] of ['NFA', 'NFB', 'NFC'].entries()) {
    const runId = `run-${index + 1}`;
    const run0 = newRun({ runId, inputs: { ...INPUTS, key, name: `Field Visits ${key}`, nameTag: key }, adminAccountId: 'lead-1', now: Date.UTC(2026, 11, 17) });
    const { run, failures } = await runToEnd(run0, context(fake).ctx);
    assert.deepEqual(failures, [], `${runId} (${key})`);
    assert.ok(built(run), `${runId} (${key}) finished building`);
    owners.push({ runId, key, ids: Object.values(run.ids.fields).map((field) => field.id) });
  }
  // The site now holds 3 x 37 fields made by Set up, each with its own run's marker.
  for (const { runId, key, ids } of owners) {
    const mine = fake.state.fields.filter((field) => String(field.description).includes(`[ft:${runId}]`));
    assert.equal(mine.length, TEMPLATE_FIELDS.length, `${runId}: one new field per template field`);
    assert.ok(mine.every((field) => field.name.startsWith(`${key} `)), `${runId}: every name starts with ${key}`);
    assert.deepEqual(new Set(ids), new Set(mine.map((field) => field.id)), `${runId}: the run points at exactly the fields it made`);
  }
  const everyId = owners.flatMap((owner) => owner.ids);
  assert.equal(new Set(everyId).size, 3 * TEMPLATE_FIELDS.length, 'no field id is shared between runs');
  assert.equal(fake.state.fields.filter((field) => /\[ft:run-/.test(String(field.description))).length, 3 * TEMPLATE_FIELDS.length);
});

// ── The Field Visit work type (17 Dec: OV had only Task and General request) ──

test('work type: Set up makes a Field Visit work type and its own work type scheme, and builds the request type on it', async () => {
  const fake = fakeJira();
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx);
  assert.deepEqual(failures, []);
  const type = fake.state.workTypes.find((item) => item.name === 'Field Visit');
  assert.ok(type, 'the work type was made');
  assert.equal(fake.state.creates.filter((item) => item === 'issuetype:Field Visit').length, 1);
  assert.equal(type.hierarchyLevel, 0, 'a standard work type, not a sub-task');
  assert.match(type.description, /on-site visit by a field technician/);
  assert.ok(type.description.includes(`[ft:${run.runId}]`), 'marked as this run\'s');

  const scheme = fake.state.typeSchemes.find((item) => item.name === 'NFV: Field Visits Issue Type Scheme');
  assert.ok(scheme, 'the space has its own work type scheme');
  assert.deepEqual(scheme.issueTypeIds, [type.id], 'the scheme holds only Field Visit, as FV\'s does');
  assert.equal(scheme.defaultIssueTypeId, type.id);
  assert.equal(fake.state.typeSchemeProject, scheme.id, 'the space uses it');

  assert.equal(run.ids.issueTypeId, type.id);
  assert.deepEqual(fake.state.requestTypes.map((item) => item.issueTypeId), [type.id], 'the request type is on Field Visit, not Task');
});

test('work type: a Field Visit work type already on the site (FV\'s own) is shared, not made again', async () => {
  const fake = fakeJira({ siteWorkTypes: [{ id: '10755', name: 'Field Visit', subtask: false, hierarchyLevel: 0 }] });
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  assert.equal(fake.state.creates.filter((item) => item.startsWith('issuetype:')).length, 0);
  assert.equal(run.ids.issueTypeId, '10755');
  assert.deepEqual(fake.state.typeSchemes.find((item) => item.name === 'NFV: Field Visits Issue Type Scheme').issueTypeIds, ['10755']);
});

test('work type: a work type of that name that belongs to one team-managed space is not shared', async () => {
  const fake = fakeJira({ siteWorkTypes: [{ id: '888', name: 'Field Visit', subtask: false, hierarchyLevel: 0, scope: { type: 'PROJECT', project: { id: '999' } } }] });
  const { run } = await runToEnd(fresh(), context(fake).ctx);
  assert.notEqual(run.ids.issueTypeId, '888');
  assert.equal(fake.state.creates.filter((item) => item === 'issuetype:Field Visit').length, 1);
});

test('work type: a tagged run makes its own, even where the real Field Visit exists, and shares nothing', async () => {
  const fake = fakeJira({ siteWorkTypes: [{ id: '10755', name: 'Field Visit', subtask: false, hierarchyLevel: 0 }] });
  const { run } = await runToEnd(fresh({ ...INPUTS, key: 'OV', name: 'Offsite Visit', nameTag: 'OV' }), context(fake).ctx);
  assert.notEqual(run.ids.issueTypeId, '10755');
  assert.equal(fake.state.workTypes.find((item) => item.id === run.ids.issueTypeId).name, 'OV Field Visit');
  assert.deepEqual(fake.state.requestTypes.map((item) => item.issueTypeId), [run.ids.issueTypeId]);
});

test('work type: Jira refusing to add it stops the run with Jira\'s words, and never falls back to Task', async () => {
  const fake = fakeJira({ refuse: 'workType' });
  const { run, failures } = await runToEnd(fresh(), context(fake).ctx, 6);
  assert.equal(failures[0].step, 'project');
  assert.match(failures[0].message, /Adding the Field Visit work type/);
  assert.match(failures[0].message, /You cannot add work types here/);
  assert.equal(run.ids.issueTypeId, undefined);
  assert.deepEqual(fake.state.requestTypes, []);
});

test('work type: Jira refusing to give the space its scheme stops the run, and Retry then makes nothing twice', async () => {
  const fake = fakeJira({ refuse: 'typeScheme' });
  const { ctx } = context(fake);
  const first = await runToEnd(fresh(), ctx, 4);
  assert.match(first.failures[0].message, /The scheme cannot be used by this space/);
  assert.equal(first.run.ids.issueTypeId, undefined, 'the request type waits for the space to use Field Visit');
  fake.state.allowTypeScheme = true;
  const second = await runToEnd(first.run, ctx);
  assert.ok(built(second.run), JSON.stringify(second.run.failed));
  assert.equal(fake.state.creates.filter((item) => item === 'issuetype:Field Visit').length, 1);
  assert.equal(fake.state.creates.filter((item) => item.startsWith('typescheme:')).length, 1);
  assert.equal(second.run.ids.issueTypeId, fake.state.workTypes.find((item) => item.name === 'Field Visit').id);
});

test('work type: a scheme left by an earlier space with this key stops the check, before anything is made', async () => {
  const fake = fakeJira();
  fake.state.typeSchemes.push({ id: '9100', name: 'NFV: Field Visits Issue Type Scheme', description: '[ft:old-run]', issueTypeIds: [] });
  const run = await runSetupStep(fresh(), context(fake).ctx);
  assert.equal(run.failed.step, 'check');
  assert.match(run.failed.message, /Work type schemes: NFV: Field Visits Issue Type Scheme\./);
  assert.deepEqual(fake.state.creates, []);
});

test('work type: readiness says whether the space uses Field Visit', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  const { run } = await runToEnd(fresh(), ctx);
  const item = async () => (await checkReadiness(run, ctx)).find((entry) => entry.id === 'workType');
  assert.deepEqual(await item(), { id: 'workType', label: 'Field Visit work type', ok: true, detail: null });
  fake.state.typeSchemeProject = '5'; // the space is back on Jira's own scheme: Task, Sub-task
  const wrong = await item();
  assert.equal(wrong.ok, false);
  assert.match(wrong.detail, /doesn't use|isn't in/);
});

test('work type: the template names it, and a test tag goes in front', () => {
  assert.equal(templateFor().WORK_TYPE.name, 'Field Visit');
  assert.equal(templateFor('OV').WORK_TYPE.name, 'OV Field Visit');
  assert.equal(templateFor('OV').WORK_TYPE.description, templateFor().WORK_TYPE.description);
});

// ── Time is checked before every write in the screens step (17 Dec, run OW) ──
// "View visit" has about 37 one-field writes. The step checked the time only
// between screens, so one long screen ran past Forge's deadline and the page
// showed "Jira did not answer in time" although Jira was never slow.

test('screens: a long screen stops cleanly when time runs low and the next call carries on, nothing added twice', async () => {
  const fake = fakeJira();
  const { ctx } = context(fake);
  let spent = 0;
  const jira = fake.jira;
  ctx.jira = async (...args) => { spent += 1000; return jira(...args); }; // each Jira call costs 1 s of the 18 s budget
  ctx.timeLeft = () => 18000 - spent;

  let run = fresh();
  const screenCalls = [];
  for (let i = 0; i < 400 && !built(run); i += 1) {
    const step = nextStep(run);
    const before = fake.state.calls;
    spent = 0;
    run = await runSetupStep(run, ctx);
    assert.equal(run.failed, null, `a stop with an error at ${step}: ${JSON.stringify(run.failed)}`);
    if (step === 'screens') screenCalls.push(fake.state.calls - before);
  }
  assert.ok(built(run));
  assert.ok(screenCalls.length > 1, `the step is long enough to need several calls (${screenCalls})`);
  // 18 s of budget, 5 s kept back, 1 s a call: work starts only while more than 5 s are left (13 calls),
  // and one write can bring a read or two with it. Before the fix one call made 54.
  assert.ok(screenCalls.every((count) => count <= 16), `a screens call went on past its time: ${screenCalls}`);
  for (const screen of TEMPLATE_SCREENS) {
    const ids = run.ids.screens[screen.key];
    for (const tab of screen.tabs) {
      assert.deepEqual(fake.state.tabFields[ids.tabs[tab.name]], tab.fields.map((key) => run.ids.fields[key]?.id || key));
    }
  }
});
