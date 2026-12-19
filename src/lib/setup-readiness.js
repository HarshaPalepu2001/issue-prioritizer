// Set up's last two steps. `ready` reads back what Set up built and says,
// item by item, whether it works. `finish` checks the two things Jira gives
// an app no way to do, which the admin does by hand in Jira (the request
// type's portal group and form, and the SLAs), and tells the admin how.
// The space is ready only when every item of both passes (decisions.md,
// 14 Dec: "then only we can say space is ready. Else space is not ready";
// 15 Dec: the hand-done parts are checked afterwards, queues are skipped).
//
// Reads only, through Atlassian's documented REST API; writes nothing. Each
// item is checked on its own: a Jira refusal fails that item with Jira's
// text, never the others. Cost per run of `ready` (all at once): fields 1,
// screens 1 + 1 per screen + 1 per tab (20 for the template), workflow 2,
// form 1, people 1 per person, settings 1 storage read: about 30 Jira reads.
// `finish`: request type 3, SLAs 1 (the newest Open visit with its fields):
// 4 reads; Check again repeats them.
//
// What the SLA check can and cannot see. A Forge app cannot read Jira's SLA
// settings (19 Dec probe: "scope does not match"), so it reads them off an
// Open visit in the space, where each of the space's SLAs is a field: that
// all six are this space's own, which start when a visit is created (running)
// and which start later (not started), pauses, and each running SLA's goal.
// Where an SLA stops, the later SLAs' goals and the calendar it cannot see;
// the Rovo /manage-sla message carries those (decisions.md, 19 Dec). The goal
// check is strict unless `ctx.strictSlaGoals` is false, which Set up sets only
// in production (15 Dec: reuse what the admin already configured there;
// development stays an exact copy of FV).
//
// No Forge imports.

import {
  ASSIGNEE_LOCKED_STATUSES, PORTAL_GROUP, SLA_CALENDAR,
  TEMPLATE_SCREENS, TEMPLATE_TRANSITIONS, templateFor
} from './fv-template.js';
import { ASSIGN_LOCK_PROPERTY, formsRoute, jiraText, validatorRuleKey } from './setup-run.js';
import { checkSettings } from './settings-check.js';

export const READINESS_ITEMS = [
  { id: 'workType', label: 'Field Visit work type' },
  { id: 'fields', label: 'Fields' },
  { id: 'screens', label: 'Screens and tabs' },
  { id: 'workflow', label: 'Workflow and visit checks' },
  { id: 'form', label: 'On-site checklist' },
  { id: 'people', label: 'Assignable technicians' },
  { id: 'app', label: 'Field Trip panel and technician app' },
  { id: 'dispatcher', label: 'Rovo Dispatcher' },
  { id: 'auditor', label: 'Field Trip Auditor' }
];

// Done by hand in Jira, then checked (the `finish` step).
export const FINISH_ITEMS = [
  { id: 'portal', label: 'Book a field visit on the customer portal' },
  { id: 'slas', label: 'SLAs' }
];

const enc = encodeURIComponent;
const listOf = (body) => (Array.isArray(body) ? body : body?.values || []);
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const fieldIdFor = (run, key) => run.ids.fields[key]?.id || key;
const tplOf = (run) => templateFor(run.inputs?.nameTag);
const nameOf = (run) => Object.fromEntries(tplOf(run).TEMPLATE_FIELDS.map((field) => [field.key, field.name]));
const missing = (what, names) => `Missing ${what}: ${names.join(', ')}.`;

class NotReady extends Error {}

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

function rovoMustBeOn(ctx) {
  if (ctx.rovoEnabled === true) return;
  throw new NotReady(ctx.rovoEnabled === false ? 'Rovo is off on this site.' : "Couldn't tell whether Rovo is on. Open Set up in Jira and Retry.");
}

/** One Jira read; a refusal becomes this item's reason. */
async function read(ctx, path, what, headers) {
  const answer = await ctx.jira('GET', path, undefined, headers);
  if (answer.status >= 400) throw new NotReady(`Couldn't read ${what}: ${jiraText(answer.body) || `Jira answered ${answer.status}.`}`);
  return answer.body;
}

const CHECKS = {
  async workType(run, ctx) {
    const name = tplOf(run).WORK_TYPE.name;
    const using = listOf(await read(ctx, `/rest/api/3/issuetypescheme/project?projectId=${enc(run.ids.projectId)}`, "the space's work type scheme"));
    const schemeId = using[0]?.issueTypeScheme?.id;
    if (!run.ids.issueTypeSchemeId || String(schemeId ?? '') !== String(run.ids.issueTypeSchemeId)) {
      throw new NotReady(`The space doesn't use the ${name} work type scheme.`);
    }
    const inScheme = listOf(await read(ctx, `/rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=${enc(schemeId)}`, "the work type scheme's work types"));
    if (!inScheme.some((item) => String(item.issueTypeId) === String(run.ids.issueTypeId))) {
      throw new NotReady(`The ${name} work type isn't in the space's work type scheme.`);
    }
  },

  async fields(run, ctx) {
    const wanted = tplOf(run).TEMPLATE_FIELDS.map((field) => ({ key: field.key, id: run.ids.fields[field.key]?.id }));
    const query = wanted.filter((field) => field.id).map((field) => `id=${enc(field.id)}`).join('&');
    const found = new Set(query ? listOf(await read(ctx, `/rest/api/3/field/search?${query}&maxResults=100`, 'the fields')).map((field) => field.id) : []);
    const absent = wanted.filter((field) => !field.id || !found.has(field.id)).map((field) => nameOf(run)[field.key]);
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
        return tab.fields.filter((key) => !have.has(fieldIdFor(run, key))).map((key) => `${screen.name} → ${tab.name}: ${nameOf(run)[key] || key}`);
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
    const checklist = tplOf(run).CHECKLIST_FORM;
    if (!forms.some((form) => sameName(form.name, checklist.name))) throw new NotReady(`The "${checklist.name}" form is not in the space.`);
  },

  async people(run, ctx) {
    const answers = await Promise.all(run.inputs.people.map((accountId) =>
      read(ctx, `/rest/api/3/user/assignable/search?project=${enc(run.inputs.key)}&accountId=${enc(accountId)}`, 'who can be assigned')));
    const absent = run.inputs.people.filter((accountId, index) => !listOf(answers[index]).some((user) => user.accountId === accountId));
    if (absent.length) throw new NotReady(`${absent.length} of your ${run.inputs.people.length} people can't be assigned visits.`);
  },

  async app(run, ctx) {
    // As the app reads them (src/settings.js): a record that fails its check counts as none.
    const settings = await ctx.readSettings();
    if (settings && !checkSettings(settings).ok) throw new NotReady("Field Trip's saved settings fail their check, so the app runs no space.");
    if (!settings?.spaces?.[run.ids.projectId]) throw new NotReady("Field Trip's settings don't have this space, so the panel and technician app don't run it.");
  },

  // Both agents ship inside the app (manifest rovo:agent), so on every site
  // they exist wherever Rovo is on; only the page can ask whether it is.
  async dispatcher(run, ctx) {
    rovoMustBeOn(ctx);
  },

  async auditor(run, ctx) {
    rovoMustBeOn(ctx);
  }
};

const failure = (error) => (error instanceof NotReady
  ? error.message
  : error?.uncertain || error?.code === 'UPSTREAM_TIMEOUT' ? 'Jira did not answer in time. Retry.' : `Couldn't check: ${error?.message || error}`);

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
      return { id, label, ok: false, detail: failure(error) };
    }
  }));
}

// ── Finish setup: what the admin does by hand, and the check afterwards ───

const hours = (millis) => `${millis / 3600000} h`;
const statusName = (key, tpl) => (key === 'created' ? 'Issue created' : tpl.TEMPLATE_STATUSES.find((status) => status.key === key)?.name || key);
const joined = (keys, tpl) => keys.map((key) => statusName(key, tpl)).join(' or ');

/** The SLA's line in the list the admin copies into Jira's SLA settings. */
export function slaLine(sla, tpl = templateFor()) {
  const goal = sla.goalHours === null ? 'no goal' : `goal ${hours(sla.goalHours * 3600000)} on the ${SLA_CALENDAR}`;
  return `${sla.name}: starts at ${joined(sla.start, tpl)}; stops at ${joined(sla.stop, tpl)}; never pauses; ${goal}.`;
}

const portalFormLine = (tpl) => tpl.PORTAL_FORM.map((field) => `${field.name}${field.required ? ' (required)' : ''}`).join(', ');

/**
 * The same job as a message for Jira's own Rovo chat, whose skills /manage-request-type
 * and /manage-sla make these changes for the admin (Atlassian's request-types page
 * documents the first; the second was tried by Harsha on 16 Dec). Built from the
 * template and this run's ids, never typed out a second time. The page opens Rovo chat
 * with it, or shows it to copy; the check above says whether Rovo got it right.
 */
const rovoAsk = (skill, run, task) => ({ skill, prompt: `${skill} In the Jira Service Management space ${run.inputs.key} (${run.inputs.name}), ${task}` });

const portalFormPrompt = (run) => tplOf(run).PORTAL_FORM.map((field) => {
  const id = field.id || fieldIdFor(run, field.key);
  return `${field.name} (${id}${field.required ? ', required' : ''})`;
}).join(', ');

const FINISH_GUIDES = {
  portal: (run) => ({
    steps: [
      ...(run.ids.requestTypeId ? [] : [`Add a request type named "${tplOf(run).REQUEST_TYPE.name}" for the ${tplOf(run).WORK_TYPE.name} work type.`]),
      `Put "${tplOf(run).REQUEST_TYPE.name}" in the ${PORTAL_GROUP} portal group.`,
      `Open its form and make it ask, after Summary: ${portalFormLine(tplOf(run))}.`
    ],
    link: { label: 'Open request types', path: `/jira/servicedesk/projects/${run.inputs.key}/settings/request-types` },
    rovo: rovoAsk('/manage-request-type', run,
      // Editing names the request type's id too, so Rovo changes this one even if
      // another request type has the same name (Sachin Girish's 17 Dec idea).
      `${run.ids.requestTypeId ? 'edit' : 'create'} the request type "${tplOf(run).REQUEST_TYPE.name}"` +
      `${run.ids.requestTypeId ? ` (request type ID ${run.ids.requestTypeId})` : ''} for the ${tplOf(run).WORK_TYPE.name} work type. ` +
      `Put it in the "${PORTAL_GROUP}" portal group. Make its request form ask, after Summary and in this order: ${portalFormPrompt(run)}. ` +
      'Do not delete anything.')
  }),
  slas: (run) => ({
    steps: [
      'Add one SLA for each line below. If one with the same name already exists (Time to resolution), change it instead of adding another.',
      'If the space has no Open visit, create a test visit, then Re-check.'
    ],
    list: tplOf(run).TEMPLATE_SLAS.map((sla) => slaLine(sla, tplOf(run))),
    link: { label: 'Open SLAs', path: `/jira/servicedesk/projects/${run.inputs.key}/settings/sla` },
    rovo: rovoAsk('/manage-sla', run,
      `add one SLA for each line below, with no pause conditions and the ${SLA_CALENDAR}. ` +
      'If one with the same name already exists, change it instead of adding another.\n' +
      tplOf(run).TEMPLATE_SLAS.map((sla) => `- ${slaLine(sla, tplOf(run))}`).join('\n')),
    note: "Field Trip checks the SLAs on the space's newest Open visit: all six there, the right ones running, no pause, and each running one's goal. Jira doesn't show an app where an SLA stops, so copy the stop statuses exactly."
  })
};

const FINISH_CHECKS = {
  async portal(run, ctx) {
    const { serviceDeskId: desk, requestTypeId: type } = run.ids;
    if (!type) throw new NotReady(`The space has no "${tplOf(run).REQUEST_TYPE.name}" request type.`);
    const headers = { 'X-ExperimentalApi': 'opt-in' };
    const base = `/rest/servicedeskapi/servicedesk/${enc(desk)}`;
    const [requestType, form, groups] = await Promise.all([
      read(ctx, `${base}/requesttype/${enc(type)}`, 'the request type', headers),
      read(ctx, `${base}/requesttype/${enc(type)}/field`, "the request type's fields", headers),
      read(ctx, `${base}/requesttypegroup`, "the portal's groups", headers)
    ]);
    const problems = [];
    const inGroups = (requestType?.groupIds || []).map(String);
    const general = listOf(groups).find((group) => sameName(group.name, PORTAL_GROUP));
    if (general ? !inGroups.includes(String(general.id)) : !inGroups.length) {
      problems.push(general ? `isn't in the ${PORTAL_GROUP} portal group` : "isn't on the customer portal");
    }
    const asked = new Map((form?.requestTypeFields || []).map((field) => [field.fieldId, field]));
    const absent = [];
    const optional = [];
    for (const field of tplOf(run).PORTAL_FORM) {
      const asking = asked.get(field.id || fieldIdFor(run, field.key));
      if (!asking) absent.push(field.name);
      else if (field.required && asking.required !== true) optional.push(field.name);
    }
    if (absent.length) problems.push(`the form doesn't ask for ${absent.join(', ')}`);
    if (optional.length) problems.push(`${optional.join(' and ')} must be required on the form`);
    if (problems.length) throw new NotReady(`"${requestType?.name || tplOf(run).REQUEST_TYPE.name}" ${problems.join('; ')}.`);
  },

  async slas(run, ctx) {
    // Jira gives a Forge app no SLA settings: its SLA settings endpoint answers
    // "scope does not match" (19 Dec probe). An Open visit shows them instead:
    // each SLA of this space, started or not, is a field on it ({ id, name,
    // ongoingCycle, completedCycles }), and only this space's SLAs are there.
    // One read: the newest Open visit with all its fields.
    const tpl = tplOf(run);
    const open = run.ids.statuses?.open;
    if (!open) throw new NotReady('Set up has no record of the space\'s Open status.');
    const jql = `project = "${run.inputs.key}" AND status = ${open} ORDER BY created DESC`;
    const visit = (await read(ctx, `/rest/api/3/search/jql?jql=${enc(jql)}&maxResults=1&fields=*all`, "the space's newest Open visit"))?.issues?.[0];
    if (!visit?.key) throw new NotReady('Field Trip checks the SLAs on an Open visit, and the space has none. Create a test visit, then Re-check.');

    const onVisit = Object.entries(visit.fields || {})
      .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.completedCycles))
      .map(([fieldId, value]) => ({ fieldId, ...value }));
    const problems = [];
    const found = [];
    for (const sla of tpl.TEMPLATE_SLAS) {
      const named = onVisit.filter((item) => sameName(item.name, sla.name));
      if (!named.length) { problems.push(`${sla.name} (missing)`); continue; }
      if (named.length > 1) { problems.push(`${sla.name} (${named.length} SLAs in the space have this name)`); continue; }
      const [item] = named;
      found.push({ sla, item });
      // What an Open visit can show: which SLAs start when a visit is created
      // (running now) and which start later (not started yet), pauses, and
      // the goal of each running one. Where an SLA stops, the goals of the
      // later ones and the calendar it cannot show.
      const atCreation = sla.start.includes('created');
      const running = item.ongoingCycle;
      if (atCreation && !running) problems.push(`${sla.name} (not running on ${visit.key}; it must start when a visit is created)`);
      if (!atCreation && (running || item.completedCycles.length)) problems.push(`${sla.name} (already started on ${visit.key}; it must start at ${joined(sla.start, tpl)})`);
      if (running?.paused === true) problems.push(`${sla.name} (paused on ${visit.key}; it must never pause)`);
      if (atCreation && running && sla.goalHours !== null) {
        const millis = running.goalDuration?.millis;
        if (!Number.isFinite(millis)) problems.push(`${sla.name} (no goal)`);
        // Strict (any environment but production, or unknown): the goal must be
        // FV's. In production an SLA the admin already has keeps its own goal.
        else if (ctx.strictSlaGoals !== false && millis !== sla.goalHours * 3600000) problems.push(`${sla.name} (goal is ${hours(millis)}, not ${sla.goalHours} h)`);
      }
    }

    // The ids the app shows technicians, the manager page and Rovo: this
    // space's own SLA fields, read off its visit, never found by name across
    // the site. As on mgtechdemo's FV, only SLAs with a goal, in the
    // template's order.
    run.slaFields = found.filter(({ sla }) => sla.goalHours !== null).map(({ sla, item }) => ({ id: item.fieldId, name: sla.name }));
    if (problems.length) throw new NotReady(`SLAs not as Field Trip needs: ${problems.join(', ')}.`);
  }
};

/**
 * The finish items for `run`: [{ id, label, ok, detail, steps, list, link, rovo, note }].
 * `steps`, `list` and `link` are what the admin does in Jira; `rovo` is the same job as a Rovo chat message; `detail` says what the
 * check found. Same error rules as checkReadiness.
 */
export async function checkFinish(run, ctx) {
  return Promise.all(FINISH_ITEMS.map(async ({ id, label }) => {
    const item = { id, label, ...FINISH_GUIDES[id](run) };
    try {
      await FINISH_CHECKS[id](run, ctx);
      return { ...item, ok: true, detail: null };
    } catch (error) {
      if (isConsentError(error)) throw error;
      return { ...item, ok: false, detail: failure(error) };
    }
  }));
}
