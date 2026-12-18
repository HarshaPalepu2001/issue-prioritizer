// Set up's last step: read back the whole space and say, item by item,
// whether it works. Core automated items must pass before setup finishes;
// optional JSM UI items (portal group/form and SLAs — which Jira Cloud
// gives no public REST API to create) are reported without blocking setup.
//
// Reads only, through Atlassian's documented REST API; writes nothing. Each
// item is checked on its own: a Jira refusal fails that item with Jira's
// text, never the others.
//
// No Forge imports.

import { ASSIGNEE_LOCKED_STATUSES, CHECKLIST_FORM, REQUEST_TYPE, TEMPLATE_FIELDS, TEMPLATE_SCREENS, TEMPLATE_SLAS, TEMPLATE_TRANSITIONS } from './fv-template.js';
import { ASSIGN_LOCK_PROPERTY, formsRoute, jiraText, validatorRuleKey } from './setup-run.js';
import { checkSettings } from './settings-check.js';

export const SLA_FIELD_TYPE = 'com.atlassian.servicedesk:sd-sla-field';

export const READINESS_ITEMS = [
  { id: 'fields', label: 'Fields' },
  { id: 'screens', label: 'Screens and tabs' },
  { id: 'workflow', label: 'Workflow and visit checks' },
  { id: 'form', label: 'On-site checklist' },
  { id: 'portal', label: 'Request type on the portal', optional: true },
  { id: 'people', label: 'Assignable technicians' },
  { id: 'slas', label: 'SLAs', optional: true },
  { id: 'app', label: 'Field Trip panel and technician app' },
  { id: 'dispatcher', label: 'Rovo Dispatcher' }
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
 * Find JSM SLA custom fields (`com.atlassian.servicedesk:sd-sla-field`) via
 * Jira's public field search API, scoped to this project or global.
 */
export async function findSlaFields(ctx, run) {
  const fields = [];
  for (let startAt = 0, page = 0; page < 20; page += 1) {
    const answer = await ctx.jira('GET', `/rest/api/3/field/search?type=custom&startAt=${startAt}&maxResults=100`);
    if (answer.status >= 400) {
      throw new NotReady(`Couldn't read the SLA fields: ${jiraText(answer.body) || `Jira answered ${answer.status}.`}`);
    }
    const values = listOf(answer.body);
    fields.push(...values);
    if (answer.body?.isLast !== false || !values.length) break;
    startAt += values.length;
  }
  const projectId = run?.ids?.projectId ? String(run.ids.projectId) : null;
  return fields.filter((field) => {
    if (field?.schema?.custom !== SLA_FIELD_TYPE) return false;
    const scopePid = field.scope?.project?.id != null ? String(field.scope.project.id) : null;
    return !scopePid || !projectId || scopePid === projectId;
  });
}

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
    const { serviceDeskId: desk } = run.ids;
    let type = run.ids.requestTypeId;
    const headers = { 'X-ExperimentalApi': 'opt-in' };
    if (!type && desk) {
      const listed = await read(ctx, `/rest/servicedeskapi/servicedesk/${enc(desk)}/requesttype?searchQuery=${enc(REQUEST_TYPE.name)}&includeHiddenRequestTypesInSearch=true&limit=50`, 'the request types', headers);
      const found = listOf(listed).find((item) => sameName(item.name, REQUEST_TYPE.name));
      if (found) type = String(found.id);
    }
    if (!type) throw new NotReady('The space has no request type for visits.');
    const base = `/rest/servicedeskapi/servicedesk/${enc(desk)}/requesttype/${enc(type)}`;
    const [requestType, form] = await Promise.all([read(ctx, base, 'the request type', headers), read(ctx, `${base}/field`, "the request type's fields", headers)]);
    const problems = [];
    if (!(requestType?.groupIds || []).length) problems.push(`"${requestType?.name || 'The request type'}" is not on the customer portal`);
    const portalFields = form?.requestTypeFields || [];
    const asked = new Set(portalFields.map((field) => field.fieldId));
    const wanted = [
      { id: fieldIdFor(run, 'siteAddress'), label: nameOf.siteAddress, mustRequire: true },
      { id: fieldIdFor(run, 'visitType'), label: nameOf.visitType, mustRequire: true },
      { id: fieldIdFor(run, 'preferredVisitDate'), label: nameOf.preferredVisitDate, mustRequire: false },
      { id: 'description', label: 'Description', mustRequire: false },
      { id: 'attachment', label: 'Attachment', mustRequire: false }
    ];
    const unasked = wanted.filter((item) => !asked.has(item.id)).map((item) => item.label);
    if (unasked.length) problems.push(`the portal form doesn't ask for ${unasked.join(', ')}`);
    if (problems.length) throw new NotReady(`${problems.join('; ')}.`.replace(/^./, (c) => c.toUpperCase()));
    const unrequired = wanted
      .filter((item) => item.mustRequire && asked.has(item.id))
      .filter((item) => portalFields.find((field) => field.fieldId === item.id)?.required === false)
      .map((item) => item.label);
    if (unrequired.length) return `Tip: Mark ${unrequired.join(' and ')} as Required under Space settings → Request types → Save changes.`;
    return null;
  },

  async people(run, ctx) {
    const answers = await Promise.all(run.inputs.people.map((accountId) =>
      read(ctx, `/rest/api/3/user/assignable/search?project=${enc(run.inputs.key)}&accountId=${enc(accountId)}`, 'who can be assigned')));
    const absent = run.inputs.people.filter((accountId, index) => !listOf(answers[index]).some((user) => user.accountId === accountId));
    if (absent.length) throw new NotReady(`${absent.length} of your ${run.inputs.people.length} people can't be assigned visits.`);
  },

  // Public field search finds JSM SLA custom fields (com.atlassian.servicedesk:sd-sla-field).
  // Jira Cloud offers no public REST API to read or create SLA rule definitions.
  async slas(run, ctx) {
    const slaFields = await findSlaFields(ctx, run);
    const missingNames = TEMPLATE_SLAS
      .filter((sla) => !slaFields.some((field) => sameName(field.name, sla.name)))
      .map((sla) => sla.name);
    if (missingNames.length) {
      throw new NotReady(`Missing SLA fields: ${missingNames.join(', ')}. Add them in Space settings → SLAs if you want SLA timers.`);
    }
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
  }
};

/**
 * Every readiness item for `run`: [{ id, label, optional, ok, detail }]. Never throws
 * for a Jira refusal or a lost answer; a consent request (Forge's
 * NeedsAuthenticationError) is passed on so Jira can ask for it.
 */
export async function checkReadiness(run, ctx) {
  return Promise.all(READINESS_ITEMS.map(async ({ id, label, optional = false }) => {
    try {
      const note = await CHECKS[id](run, ctx);
      return { id, label, optional, ok: true, detail: typeof note === 'string' ? note : null };
    } catch (error) {
      if (isConsentError(error)) throw error;
      const detail = error instanceof NotReady
        ? error.message
        : error?.uncertain || error?.code === 'UPSTREAM_TIMEOUT' ? 'Jira did not answer in time. Retry.' : `Couldn't check: ${error?.message || error}`;
      return { id, label, optional, ok: false, detail };
    }
  }));
}
