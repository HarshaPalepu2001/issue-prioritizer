// Set up's last two steps. `ready` reads back what Set up built and says,
// item by item, whether it works. `finish` checks the two things Jira gives
// an app no way to do, which the admin does in Jira (the request type's
// portal group, with any portal field Set up's booking form could not ask
// for, and the SLAs), and tells the admin how.
// The space is ready only when every item of both passes (decisions.md,
// 14 Dec: "then only we can say space is ready. Else space is not ready";
// 15 Dec: the hand-done parts are checked afterwards, queues are skipped).
//
// Reads only, through Atlassian's documented REST API; writes nothing. Each
// item is checked on its own: a Jira refusal fails that item with Jira's
// text, never the others. Cost per run of `ready` (all at once): fields 1,
// screens 1 + 1 per screen + 1 per tab (20 for the template), workflow 2,
// form 1, people 1 per person, settings 1 storage read: about 30 Jira reads.
// `finish`: request type 4 (type, its fields, portal groups, the space's
// forms) plus 1 per form on its portal (Set up's booking form: 1), SLAs 1
// (the newest visit with its fields) or 2 (no visit yet: also the site's
// field list): 6–7 reads; Re-check repeats them.
//
// The SLA check (Harsha, 20 Dec): Done when the space's six SLAs exist, named
// with the space key in front (21 Dec), read
// off a visit of the space, or, before there is one, off the site's field
// list. Conditions and goals are not checked, because Atlassian lets no app
// read them; the Rovo /manage-sla message carries them, and the page says
// Created, not Done (Harsha, 24 Dec).
//
// No Forge imports.

import {
  ASSIGNEE_LOCKED_STATUSES, PORTAL_GROUP, SLA_CALENDAR, SLA_FIELD_TYPE,
  TEMPLATE_SCREENS, templateFor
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
    for (const transition of tplOf(run).TEMPLATE_TRANSITIONS) {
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
const joined = (keys, tpl) => keys.map((key) => statusName(key, tpl)).join(', ');

/** The SLA's line in the list the admin or Rovo puts into Jira's SLA settings, under its name in Jira. */
export function slaLine(sla, tpl = templateFor(), name = sla.name) {
  const goal = sla.goalHours === null ? 'No target' : `${hours(sla.goalHours * 3600000)}`;
  const stop = sla.stop.length > 1 ? `any of ${joined(sla.stop, tpl)}` : joined(sla.stop, tpl);
  return `${name} — Start: ${joined(sla.start, tpl)} | Pause: none | Stop: ${stop} | Goal: ${goal} | Calendar: ${SLA_CALENDAR}`;
}

/**
 * The same job as a message for Jira's own Rovo chat, whose skills /manage-request-type
 * and /manage-sla make these changes for the admin (Atlassian's request-types page
 * documents the first; the second was tried by Harsha on 16 Dec). Built from the
 * template and this run's ids, never typed out a second time. The page opens Rovo chat
 * with it, or shows it to copy; the check above says whether Rovo got it right.
 */
// An SLA's name in Jira starts with the space key, "CT Time to dispatch" (Harsha,
// 21 Dec: "Sla we are not creating with space key..? let's do it like that").
// Space keys are unique on a site, so the site's field list (the check before
// there is a visit) finds this space's six and no other space's. A test run's
// tag is the key, and its names already carry it.
const slaNameIn = (run, sla) => (run.inputs.nameTag === run.inputs.key ? sla.name : `${run.inputs.key} ${sla.name}`);

const rovoAsk = (skill, run, task, where = '') => ({ skill, prompt: `${skill} In the Jira Service Management space ${run.inputs.key} (${run.inputs.name}${where}), ${task}` });

// Rovo's skills change what they can and say what they could not, instead of
// refusing the whole job when one part is beyond them (19 Dec: /manage-request-type
// changed nothing because it could not promise field ids, order and required).
// No hand work is implied (Harsha, 20 Dec: "not by hand").
const ROVO_PARTIAL = 'If you cannot do part of this, do the rest and then tell me what you could not do.';

// Each form field by its name, with its field ID so Rovo can tell it from
// another space's field of the same name (Harsha, 19 Dec: "use field name and
// also the id as well"). The check reads the form back by id either way.
const portalFormPrompt = (run, fields) => fields.map((field) =>
  `${field.name} (field ID ${field.id || fieldIdFor(run, field.key)})`).join(', ');

// Every listed field must reach the form; order and the * mark are traded off
// (Harsha, 21 Dec: "all suggested fields are put in the request no matter the
// order, the * mark but fields should be there at any cost").
const EVERY_FIELD = 'Every field in this list must end up on the form, even if you cannot do anything else: ' +
  'their order and the required mark (*) do not matter, but do not leave any field out. ' +
  'Add each field by its name; the field ID picks the right one if more than one field has that name.';

// Every missing SLA requested in parallel in a single turn so all Confirm
// buttons appear together — never mention "one" or "first" (Harsha, 21 Dec).
const allSlas = (key, count) => `Each SLA name must start with the space key, ${key}, exactly as written. ` +
  `For any SLA whose name (or the same name without "${key} " in front) already exists, update its settings to match instead of adding a duplicate. ` +
  `${count > 1 ? `Issue all ${count} SLA tool calls in parallel in this same response without waiting; ` : ''}if any item fails, apply the rest and report what could not be set.`;

const FINISH_GUIDES = {
  // What the check found shapes the message (Harsha, 21 Dec): only the steps
  // still needed, the service desk and portal group by their ids, and one step
  // left said directly. `found.unasked`: the PORTAL_FORM fields neither the
  // request type nor a form on its portal asks for (Set up's booking form
  // normally asks for all of them, 20 Dec). `found.needsGroup` false: the request
  // type is in the group already. Both unset when the check could not read them:
  // then the step is asked for.
  portal: (run, found) => {
    const tpl = tplOf(run);
    const typeId = run.ids.requestTypeId;
    const typeRef = `the request type "${tpl.REQUEST_TYPE.name}"${typeId ? ` (request type ID ${typeId})` : ''}`;
    const group = `the "${PORTAL_GROUP}" portal group${found.groupId ? ` (portal group ID ${found.groupId})` : ''} so it appears on the customer portal.`;
    const unasked = found.unasked || [];
    const fields = `${portalFormPrompt(run, unasked)}. ${EVERY_FIELD}`;
    const groupStep = { id: 'group', label: 'Add to portal group', step: `Add it to ${group}`, alone: `add ${typeRef} to ${group}` };
    const steps = [];
    if (found.needsGroup !== false) steps.push(groupStep);
    if (unasked.length) steps.push({ id: 'fields', label: 'Add form fields', step: `Add every one of these fields to its portal request form: ${fields}`, alone: `add every one of these fields to the portal request form of ${typeRef}: ${fields}` });
    // One button per job still left, as on final-trip (Harsha, 21 Dec: "we
    // should add all those buttons"); none once the check passed.
    const left = [...steps];
    if (!steps.length) steps.push(groupStep);
    // Numbered steps, as Sachin Girish's message (Harsha, 20 Dec: "we will
    // make it 2 steps as sachin did"); editing names the request type's id, so
    // Rovo changes this one even if another has the same name (Sachin's 17 Dec idea).
    const numbered = (lead) => `${lead}:\n${steps.map(({ step }, index) => `${index + 1}. ${step}`).join('\n')}`;
    const task = !typeId
      ? numbered(`create the request type "${tpl.REQUEST_TYPE.name}" for the ${tpl.WORK_TYPE.name} work type`)
      : steps.length === 1 ? steps[0].alone : numbered(`update ${typeRef}`);
    const desk = run.ids.serviceDeskId ? `, service desk ID ${run.ids.serviceDeskId}` : '';
    const ask = (job) => rovoAsk('/manage-request-type', run, `${job}\n${ROVO_PARTIAL} Do not delete anything.`, desk);
    const rovo = ask(task);
    // `rovoSteps`: [{ id, label, skill, prompt }], one Rovo button each. With no
    // request type yet, one Create button whose message also brings the group
    // and every field; otherwise group and fields each on their own.
    const rovoSteps = !typeId
      ? [{ id: 'create', label: 'Create request type', ...rovo }]
      : left.map(({ id, label, alone }) => ({ id, label, ...ask(alone) }));
    return {
      link: { label: 'Open request types', path: `/jira/servicedesk/projects/${run.inputs.key}/settings/request-types` },
      rovo,
      rovoSteps
    };
  },
  // `found.missing`: the template SLAs this space does not have yet, as the
  // check read them; unset when it could not read, then all of them. Only those
  // go to Rovo, so each Re-check moves on to what is left. An SLA found twice is
  // not Rovo's to create: with nothing to create there is no message.
  slas: (run, found) => {
    const tpl = tplOf(run);
    const wanted = found.missing || tpl.TEMPLATE_SLAS;
    const lead = wanted.length === 1
      ? 'build this SLA in this space using these exact settings:'
      : `build all ${wanted.length} of these SLAs in parallel right now (emit all ${wanted.length} Confirm actions together in this single response, do not wait between them):`;
    return {
      link: { label: 'Open SLAs', path: `/jira/servicedesk/projects/${run.inputs.key}/settings/sla` },
      rovo: wanted.length
        ? rovoAsk('/manage-sla', run, `${lead} ${allSlas(run.inputs.key, wanted.length)}\n` +
          wanted.map((sla) => `- ${slaLine(sla, tpl, slaNameIn(run, sla))}`).join('\n'))
        : null
    };
  }
};

// The forms on the request type's portal read for the check; more is not a
// booking form Set up or an admin would make.
const PORTAL_FORMS_READ = 5;

const FINISH_CHECKS = {
  async portal(run, ctx, found) {
    const { serviceDeskId: desk, requestTypeId: type, projectId } = run.ids;
    if (!type) {
      found.unasked = tplOf(run).PORTAL_FORM;
      throw new NotReady(`The space has no "${tplOf(run).REQUEST_TYPE.name}" request type.`);
    }
    const headers = { 'X-ExperimentalApi': 'opt-in' };
    const base = `/rest/servicedeskapi/servicedesk/${enc(desk)}`;
    const [requestType, form, groups, forms] = await Promise.all([
      read(ctx, `${base}/requesttype/${enc(type)}`, 'the request type', headers),
      read(ctx, `${base}/requesttype/${enc(type)}/field`, "the request type's fields", headers),
      read(ctx, `${base}/requesttypegroup`, "the portal's groups", headers),
      read(ctx, formsRoute(projectId), "the space's forms", headers)
    ]);
    // A Jira form on this request type's portal asks for each field one of its
    // questions is linked to (the booking form Set up makes, or an admin's).
    const onPortal = (ids) => (ids || []).map(String).includes(String(type));
    const designs = await Promise.all(listOf(forms).filter((entry) => onPortal(entry.portalRequestTypeIds)).slice(0, PORTAL_FORMS_READ)
      .map((entry) => read(ctx, `${formsRoute(projectId)}/${enc(entry.id)}`, `the "${entry.name}" form`, headers)));
    const problems = [];
    const inGroups = (requestType?.groupIds || []).map(String);
    const general = listOf(groups).find((group) => sameName(group.name, PORTAL_GROUP));
    found.groupId = general?.id;
    found.needsGroup = general ? !inGroups.includes(String(general.id)) : !inGroups.length;
    if (found.needsGroup) {
      problems.push(general ? `isn't in the ${PORTAL_GROUP} portal group` : "isn't on the customer portal");
    }
    // Each field must be on the form, by this space's own field id. Order and
    // "required" are not checked (Harsha, 19 Dec: "as long as I see the field
    // I am good").
    const asked = new Set((form?.requestTypeFields || []).map((field) => field.fieldId));
    for (const design of designs) {
      if (!onPortal(design?.publish?.portal?.portalRequestTypeIds)) continue;
      for (const question of Object.values(design?.design?.questions || {})) {
        if (question?.jiraField) asked.add(question.jiraField);
        if (question?.type === 'at') asked.add('attachment');
      }
    }
    found.unasked = tplOf(run).PORTAL_FORM.filter((field) => !asked.has(field.id || fieldIdFor(run, field.key)));
    const absent = found.unasked.map((field) => field.name);
    if (absent.length) problems.push(`doesn't ask for ${absent.join(', ')} on its form`);
    if (problems.length) throw new NotReady(`"${requestType?.name || tplOf(run).REQUEST_TYPE.name}" ${problems.join(' and ')}.`);
  },

  async slas(run, ctx, found) {
    // Done when this space's six SLAs exist (Harsha, 20 Dec: "every time you
    // click on retry then it should check whether sla is created or not, we
    // need to check whether 6 slas are there or not, if they mark that as
    // done"). Their conditions and goals are not checked: the Rovo
    // /manage-sla message carries them.
    //
    // Jira gives a Forge app no SLA settings (19 Dec probe: "scope does not
    // match"). Where it can see them:
    // - On a visit of the space (1 read): each SLA of this space, started or
    //   not, is a field on it ({ id, name, ongoingCycle, completedCycles }),
    //   and only this space's SLAs are there. Used whenever a visit exists.
    // - With no visit yet, on the site's field list (1 more read): each SLA is
    //   a custom field of Jira's SLA type, named as the SLA. The list is
    //   site-wide, and an SLA's field stays after its space is deleted, so a
    //   name found twice is not guessed between: a test visit settles it.
    const tpl = tplOf(run);
    const jql = `project = "${run.inputs.key}" ORDER BY created DESC`;
    const visit = (await read(ctx, `/rest/api/3/search/jql?jql=${enc(jql)}&maxResults=1&fields=*all`, "the space's newest visit"))?.issues?.[0];
    const slas = visit?.key
      ? Object.entries(visit.fields || {})
        .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.completedCycles))
        .map(([fieldId, value]) => ({ fieldId, name: value.name }))
      : listOf(await read(ctx, '/rest/api/3/field', "the site's fields"))
        .filter((field) => field?.schema?.custom === SLA_FIELD_TYPE)
        .map((field) => ({ fieldId: field.id, name: field.name }));

    found.missing = [];
    const twice = [];
    const present = [];
    for (const sla of tpl.TEMPLATE_SLAS) {
      const name = slaNameIn(run, sla);
      const named = slas.filter((item) => sameName(item.name, name));
      if (!named.length) found.missing.push(sla);
      else if (named.length > 1) twice.push(`${name} (${named.length} SLAs ${visit?.key ? 'in the space' : 'on the site'} have this name)`);
      else present.push({ sla, item: named[0] });
    }

    // The ids the app shows technicians, the manager page and Rovo. As on
    // mgtechdemo's FV, only SLAs with a goal, in the template's order.
    run.slaFields = present.filter(({ sla }) => sla.goalHours !== null).map(({ sla, item }) => ({ id: item.fieldId, name: sla.name }));
    const problems = [...found.missing.map((sla) => `${slaNameIn(run, sla)} (missing)`), ...twice];
    if (!problems.length) return;
    const settle = twice.length && !visit?.key ? ' Create a test visit, then Re-check: the visit shows which are this space\'s.' : '';
    throw new NotReady(`SLAs not as Field Trip needs: ${problems.join(', ')}.${settle}`);
  }
};

/**
 * The finish items for `run`: [{ id, label, ok, detail, link, rovo }].
 * `rovo` is the job as a Rovo chat message, `link` Jira's own page for it; `detail` says what the
 * check found. The page shows only Done (SLAs: Created) or Not yet and the two buttons (Harsha, 20 Dec: the
 * written-out steps were a workaround; "give them the buttons to click"). Same error rules as checkReadiness.
 */
export async function checkFinish(run, ctx) {
  return Promise.all(FINISH_ITEMS.map(async ({ id, label }) => {
    // What the check found shapes the Rovo message (the portal fields still unasked).
    const found = {};
    try {
      await FINISH_CHECKS[id](run, ctx, found);
      return { id, label, ...FINISH_GUIDES[id](run, found), ok: true, detail: null };
    } catch (error) {
      if (isConsentError(error)) throw error;
      return { id, label, ...FINISH_GUIDES[id](run, found), ok: false, detail: failure(error) };
    }
  }));
}
