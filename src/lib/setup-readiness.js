// Set up's last step: read back the whole space and say, item by item,
// whether it works. "Ready" shows only when every item passes (decisions.md,
// 14 Dec: "then only we can say space is ready. Else space is not ready").
//
// Reads only, through Atlassian's documented REST API; writes nothing. Each
// item is checked on its own: a Jira refusal fails that item with Jira's
// text, never the others. Cost per run of the check (all at once): fields 1,
// screens 1 + 1 per screen + 1 per tab (20 for the template), workflow 2,
// form 1, portal 2, people 1 per person, queues 1, settings 1 storage read.
// About 30 Jira reads; Retry repeats them.
//
// Items Jira gives no documented way to read (SLAs) and parts not built yet
// (Field Visit Auditor) fail with a plain reason: they are not ready, so the
// space is not ready.
//
// No Forge imports.

import { ASSIGNEE_LOCKED_STATUSES, CHECKLIST_FORM, TEMPLATE_FIELDS, TEMPLATE_QUEUES, TEMPLATE_SCREENS, TEMPLATE_SLAS, TEMPLATE_TRANSITIONS } from './fv-template.js';
import { ASSIGN_LOCK_PROPERTY, formsRoute, jiraText, validatorRuleKey } from './setup-run.js';
import { checkSettings } from './settings-check.js';

export const READINESS_ITEMS = [
  { id: 'fields', label: 'Fields' },
  { id: 'screens', label: 'Screens and tabs' },
  { id: 'workflow', label: 'Workflow and visit checks' },
  { id: 'form', label: 'On-site checklist' },
  { id: 'portal', label: 'Request type on the portal' },
  { id: 'people', label: 'Assignable technicians' },
  { id: 'queues', label: 'Queues' },
  { id: 'slas', label: 'SLAs' },
  { id: 'app', label: 'Field Trip panel and technician app' },
  { id: 'dispatcher', label: 'Rovo Dispatcher' },
  { id: 'auditor', label: 'Field Visit Auditor' }
];

const enc = encodeURIComponent;
const listOf = (body) => (Array.isArray(body) ? body : body?.values || []);
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const fieldIdFor = (run, key) => run.ids.fields[key]?.id || key;
const nameOf = Object.fromEntries(TEMPLATE_FIELDS.map((field) => [field.key, field.name]));
const missing = (what, names) => `Missing ${what}: ${names.join(', ')}.`;

class NotReady extends Error {}

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

/**
 * The space's SLA settings, from Jira's own SLA API. Forge answers the admin's
 * call there with a consent request no grant can satisfy (prasadamlokesh,
 * 15 Dec), so that request stays in this item and never reaches the page;
 * Field Trip then asks as itself. Either refusal is this item's reason.
 */
async function readSlaSettings(run, ctx) {
  const path = `/rest/servicedesk/1/servicedesk/agent/${enc(run.inputs.key)}/sla/metrics`;
  const refusals = [];
  for (const [who, jira] of [['you', ctx.jira], ['Field Trip', ctx.appJira]]) {
    if (!jira) continue;
    try {
      const answer = await jira('GET', path);
      if (answer.status < 400) return answer.body;
      refusals.push(`as ${who}, ${jiraText(answer.body) || `Jira answered ${answer.status}`}`);
    } catch (error) {
      if (!isConsentError(error)) throw error;
      refusals.push(`as ${who}, Forge refused the call (${error.status || 401} ${error.message || 'Authentication Required'})`);
    }
  }
  throw new NotReady(`Couldn't read the space's SLAs: ${refusals.join('; ')}.`);
}

/** SLA condition ids for template starts/stops: a status's id, or Issue Created. */
function conditionIds(keys, run) {
  return keys.map((key) => (key === 'created' ? 'issue-created-hit-condition' : String(run.ids.statuses[key])));
}
const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));

/** One Jira read; a refusal becomes this item's reason. */
async function read(ctx, path, what, headers) {
  const answer = await ctx.jira('GET', path, undefined, headers);
  if (answer.status >= 400) throw new NotReady(`Couldn't read ${what}: ${jiraText(answer.body) || `Jira answered ${answer.status}.`}`);
  return answer.body;
}

const CHECKS = {
  async fields(run, ctx) {
    const wanted = TEMPLATE_FIELDS.map((field) => ({ key: field.key, id: run.ids.fields[field.key]?.id }));
    const query = wanted.filter((field) => field.id).map((field) => `id=${enc(field.id)}`).join('&');
    const found = new Set(query ? listOf(await read(ctx, `/rest/api/3/field/search?${query}&maxResults=100`, 'the fields')).map((field) => field.id) : []);
    const absent = wanted.filter((field) => !field.id || !found.has(field.id)).map((field) => nameOf[field.key]);
    if (absent.length) throw new NotReady(missing('fields', absent));
  },

  async screens(run, ctx) {
    const using = listOf(await read(ctx, `/rest/api/3/issuetypescreenscheme/project?projectId=${enc(run.ids.projectId)}`, "the space's screen scheme"));
    if (String(using[0]?.issueTypeScreenScheme?.id ?? '') !== String(run.ids.issueTypeScreenSchemeId ?? '')) {
      throw new NotReady("The space doesn't use the visit screens.");
    }
    const problems = await Promise.all(TEMPLATE_SCREENS.map(async (screen) => {
      const screenId = run.ids.screens[screen.key]?.id;
      if (!screenId) return [`${screen.name} screen`];
      const tabs = listOf(await read(ctx, `/rest/api/3/screens/${enc(screenId)}/tabs`, `the ${screen.name} screen`));
      return (await Promise.all(screen.tabs.map(async (tab) => {
        const found = tabs.find((item) => sameName(item.name, tab.name));
        if (!found) return [`${screen.name} → ${tab.name} tab`];
        const have = new Set(listOf(await read(ctx, `/rest/api/3/screens/${enc(screenId)}/tabs/${enc(found.id)}/fields`, `the ${tab.name} tab`)).map((field) => field.id));
        return tab.fields.filter((key) => !have.has(fieldIdFor(run, key))).map((key) => `${screen.name} → ${tab.name}: ${nameOf[key] || key}`);
      }))).flat();
    }));
    const absent = problems.flat();
    if (absent.length) throw new NotReady(missing('on screens', absent));
  },

  async workflow(run, ctx) {
    const using = listOf(await read(ctx, `/rest/api/3/workflowscheme/project?projectId=${enc(run.ids.projectId)}`, "the space's workflow scheme"));
    if (String(using[0]?.workflowScheme?.id ?? '') !== String(run.ids.workflowSchemeId ?? '')) {
      throw new NotReady("The space doesn't use the visit workflow.");
    }
    const name = `${run.inputs.key}: Field Visit Workflow`;
    const found = listOf(await read(ctx, `/rest/api/3/workflows/search?queryString=${enc(name)}&expand=values.transitions&maxResults=50`, 'the workflow'));
    const workflow = found.find((item) => String(item.id?.entityId || item.id) === String(run.ids.workflowId));
    if (!workflow) throw new NotReady(`The workflow "${name}" was not found.`);

    const problems = [];
    const validatorKey = validatorRuleKey(ctx.app);
    for (const transition of TEMPLATE_TRANSITIONS) {
      const live = (workflow.transitions || []).find((item) => String(item.id) === transition.id);
      if (!live) {
        problems.push(`the "${transition.name}" transition`);
        continue;
      }
      const rules = live.validators || [];
      if (transition.appCheck && !rules.some((rule) => rule.ruleKey === 'forge:expression-validator' && rule.parameters?.key === validatorKey)) {
        problems.push(`the visit check on "${transition.name}"`);
      }
      if (transition.forms && !rules.some((rule) => rule.ruleKey === 'system:proforma-forms-submitted')) {
        problems.push(`"Forms submitted" on "${transition.name}"`);
      }
    }
    const locked = (workflow.statuses || []).filter((status) => status.properties?.[ASSIGN_LOCK_PROPERTY] === ctx.app?.appAccountId).length;
    if (locked !== ASSIGNEE_LOCKED_STATUSES.length) problems.push(`the assignee lock (${locked} of ${ASSIGNEE_LOCKED_STATUSES.length} statuses)`);
    if (problems.length) throw new NotReady(missing('in the workflow', problems));
  },

  async form(run, ctx) {
    const forms = listOf(await read(ctx, formsRoute(run.ids.projectId), "the space's forms", { 'X-ExperimentalApi': 'opt-in' }));
    if (!forms.some((form) => sameName(form.name, CHECKLIST_FORM.name))) throw new NotReady(`The "${CHECKLIST_FORM.name}" form is not in the space.`);
  },

  async portal(run, ctx) {
    const { serviceDeskId: desk, requestTypeId: type } = run.ids;
    if (!type) throw new NotReady('The space has no request type for visits.');
    const headers = { 'X-ExperimentalApi': 'opt-in' };
    const base = `/rest/servicedeskapi/servicedesk/${enc(desk)}/requesttype/${enc(type)}`;
    const [requestType, form] = await Promise.all([read(ctx, base, 'the request type', headers), read(ctx, `${base}/field`, "the request type's fields", headers)]);
    const problems = [];
    if (!(requestType?.groupIds || []).length) problems.push(`"${requestType?.name || 'The request type'}" is not on the customer portal`);
    const asked = new Set((form?.requestTypeFields || []).map((field) => field.fieldId));
    const unasked = ['siteAddress', 'visitType'].filter((key) => !asked.has(fieldIdFor(run, key))).map((key) => nameOf[key]);
    if (unasked.length) problems.push(`the portal form doesn't ask for ${unasked.join(' and ')}`);
    if (problems.length) throw new NotReady(`${problems.join('; ')}.`.replace(/^./, (c) => c.toUpperCase()));
  },

  async people(run, ctx) {
    const answers = await Promise.all(run.inputs.people.map((accountId) =>
      read(ctx, `/rest/api/3/user/assignable/search?project=${enc(run.inputs.key)}&accountId=${enc(accountId)}`, 'who can be assigned')));
    const absent = run.inputs.people.filter((accountId, index) => !listOf(answers[index]).some((user) => user.accountId === accountId));
    if (absent.length) throw new NotReady(`${absent.length} of your ${run.inputs.people.length} people can't be assigned visits.`);
  },

  async queues(run, ctx) {
    const queues = listOf(await read(ctx, `/rest/servicedeskapi/servicedesk/${enc(run.ids.serviceDeskId)}/queue?limit=50`, "the space's queues"));
    const absent = TEMPLATE_QUEUES.filter((name) => !queues.some((queue) => sameName(queue.name, name)));
    if (absent.length) throw new NotReady(missing('queues', absent));
  },

  // Jira's own SLA settings API (not in the public docs; Harsha allowed it on
  // 14 Dec once verified). Each SLA must start, stop and aim as FV's does.
  async slas(run, ctx) {
    const answer = await readSlaSettings(run, ctx);
    const metrics = listOf(answer?.timeMetrics);
    const problems = TEMPLATE_SLAS.flatMap((sla) => {
      const metric = metrics.find((item) => sameName(item.name, sla.name));
      if (!metric) return [`${sla.name} (missing)`];
      const definition = metric.config?.definition || {};
      const wantStart = conditionIds(sla.start, run);
      const wantStop = conditionIds(sla.stop, run);
      const goal = listOf(metric.config?.goals).find((item) => item.defaultGoal);
      const hours = Number.isFinite(goal?.duration) ? goal.duration / 3600000 : null;
      const wrong = !sameSet(listOf(definition.start).map((c) => String(c.conditionId)), wantStart)
        || !sameSet(listOf(definition.stop).map((c) => String(c.conditionId)), wantStop)
        || listOf(definition.pause).length > 0
        || hours !== sla.goalHours;
      return wrong ? [`${sla.name} (set differently)`] : [];
    });
    if (problems.length) throw new NotReady(`SLAs not as Field Trip needs: ${problems.join(', ')}.`);
  },

  async app(run, ctx) {
    // As the app reads them (src/settings.js): a record that fails its check counts as none.
    const settings = await ctx.readSettings();
    if (settings && !checkSettings(settings).ok) throw new NotReady("Field Trip's saved settings fail their check, so the app runs no space.");
    if (!settings?.spaces?.[run.ids.projectId]) throw new NotReady("Field Trip's settings don't have this space, so the panel and technician app don't run it.");
  },

  async dispatcher(run, ctx) {
    if (ctx.rovoEnabled === true) return;
    throw new NotReady(ctx.rovoEnabled === false ? 'Rovo is off on this site.' : "Couldn't tell whether Rovo is on. Open Set up in Jira and Retry.");
  },

  async auditor() {
    throw new NotReady('Not added to Field Trip yet.');
  }
};

/**
 * Every readiness item for `run`: [{ id, label, ok, detail }]. Never throws
 * for a Jira refusal or a lost answer; a consent request (Forge's
 * NeedsAuthenticationError) is passed on so Jira can ask for it.
 */
export async function checkReadiness(run, ctx) {
  return Promise.all(READINESS_ITEMS.map(async ({ id, label }) => {
    try {
      await CHECKS[id](run, ctx);
      return { id, label, ok: true, detail: null };
    } catch (error) {
      if (isConsentError(error)) throw error;
      const detail = error instanceof NotReady
        ? error.message
        : error?.uncertain || error?.code === 'UPSTREAM_TIMEOUT' ? 'Jira did not answer in time. Retry.' : `Couldn't check: ${error?.message || error}`;
      return { id, label, ok: false, detail };
    }
  }));
}
