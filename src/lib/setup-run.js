// Set up: build a Field Visits space through Jira's REST API, one step per
// call, and save it as this site's settings. Pure: Jira is the `ctx.jira`
// function passed in, so every step is tested against a fake Jira
// (test/setup-run.test.js). Forge glue: src/setup.js.
//
// Rules:
//   - A step does as much as fits in the time it has (ctx.timeLeft) and says
//     whether it finished. An unfinished step is simply asked again.
//   - Every id Jira returns is recorded in the run and saved at once
//     (ctx.checkpoint), so nothing is created twice.
//   - Every object setup creates carries the run's marker "[ft:<runId>]" in
//     its description. When Jira created something but its answer was lost
//     (timeout), the retry finds it by name and marker instead of making a
//     second one. Objects of the same name without our marker are never used,
//     except the site-wide statuses and resolutions, which are shared by name.
//   - Setup never deletes anything.
//   - A refusal from Jira stops the run with Jira's own text; Retry asks again.
//
// Every call follows Atlassian's documented REST API, nothing shaped around
// one site (decisions.md, 14 Dec: "Every time we hit a new site install it
// should just work"). Checked live on prasadamlokesh (14 Dec): steps check
// to workflow, and the workflow read back with every rule below kept.
// Not yet run live: the Forms route, request type, people, settings.
//
// No Forge imports.

import {
  ASSIGNEE_LOCKED_STATUSES,
  CHECKLIST_FORM,
  FIELD_TYPES,
  FORM_QUESTION_TYPES,
  FORM_SYSTEM_QUESTIONS,
  REQUEST_TYPE,
  TEMPLATE_FIELDS,
  TEMPLATE_RESOLUTIONS,
  TEMPLATE_SCREENS,
  TEMPLATE_STATUSES,
  templateFor
} from './fv-template.js';
import { reportFieldsFromRun } from './settings-check.js';
import { checkFinish, checkReadiness } from './setup-readiness.js';

export const SETUP_STEPS = ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'portalForm', 'people', 'settings', 'ready', 'finish'];

// Jira's blank company-managed service template (Harsha, 15 Dec: "use blank
// template"), so the portal shows only "Book a field visit" and not the
// Basic template's seven IT request types. It is in the documented
// `projectTemplateKey` list of POST /rest/api/3/project (Jira Cloud OpenAPI)
// though not on a site's own Create space page. Tried on mgtechdemo, 15 Dec:
// POST answered 201 and made a classic service project with work types Task,
// Sub-task and General request; the "Service Desk Team" role, a "General"
// portal group, the SLAs "Time to first response" and "Time to resolution",
// four queues, and one request type, "Emailed request", which is on no
// portal group. Set up then adds FV's fields, workflow and request type.
export const PROJECT_TEMPLATE = 'com.atlassian.servicedesk:company-managed-blank-service-project';
export const VALIDATOR_MODULE = 'field-trip-visit-check';
export const AGENT_ROLE = 'Service Desk Team';
export const NO_JSM =
  "This site doesn't have Jira Service Management, which Field Trip's space needs. Add it (Settings → Billing → Explore more apps; the Free plan is enough), then Retry.";
// A step stops starting new work when less than this is left of the call.
export const STEP_MARGIN_MS = 5000;

// Workflow rule keys: read from mgtechdemo's FV workflow, and all read back
// unchanged from the workflow Setup made on prasadamlokesh (14 Dec).
export const RULES = {
  fieldRequired: (fieldIds, errorMessage) => ({
    ruleKey: 'system:validate-field-value', // LIVE
    parameters: { ruleType: 'fieldRequired', fieldsRequired: fieldIds.join(','), ...(errorMessage ? { errorMessage } : {}) }
  }),
  formsSubmitted: () => ({ ruleKey: 'system:proforma-forms-submitted', parameters: {} }), // LIVE
  appCheck: (key) => ({ ruleKey: 'forge:expression-validator', parameters: { key, config: '{}' } }), // LIVE
  screen: (screenId) => ({ ruleKey: 'system:transition-screen', parameters: { screenId: String(screenId) } }), // LIVE
  resolution: (resolutionId) => ({ ruleKey: 'system:update-field', parameters: { field: 'resolution', value: String(resolutionId), mode: 'replace' } }), // LIVE
  // The two values below are Jira's own tokens, as mgtechdemo's FV workflow
  // has them (read 15 Dec 2026, workflow v14, transitions 11, 41, 51).
  stampNow: (fieldId) => ({ ruleKey: 'system:update-field', parameters: { field: fieldId, value: '%%CURRENT_DATETIME%%', mode: 'replace' } }), // LIVE (FV)
  stampUser: (fieldId) => ({ ruleKey: 'system:update-field', parameters: { field: fieldId, value: '%%CURRENT_USER%%', mode: 'replace' } }) // LIVE (FV)
};
export const ASSIGN_LOCK_PROPERTY = 'jira.permission.assign.user';

// ── Small helpers ───────────────────────────────────────────────────────

/** A refusal to show the admin as it is (Jira's text where there is one). */
export class StepError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StepError';
  }
}

/** Jira's reasons from an error body, as one line, or ''. */
export function jiraText(body) {
  let parsed = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return body.trim().slice(0, 500);
    }
  }
  if (!parsed || typeof parsed !== 'object') return '';
  const parts = [...(parsed.errorMessages || []), ...Object.values(parsed.errors || {})];
  // Jira Service Management's API answers { errorMessage } (one string).
  if (parsed.errorMessage && !parts.length) parts.push(parsed.errorMessage);
  if (parsed.message && !parts.length) parts.push(parsed.message);
  return parts.filter((part) => typeof part === 'string' && part.trim()).map((part) => part.trim()).join(' ');
}

async function call(ctx, method, path, body, what, headers, policy) {
  const response = await ctx.jira(method, path, body, headers, policy);
  if (response.status >= 400) {
    const reason = jiraText(response.body);
    throw new StepError(`${what}: ${reason || `Jira answered ${response.status}.`}`);
  }
  return response.body;
}

const enc = encodeURIComponent;
export const markerOf = (run) => `[ft:${run.runId}]`;
const described = (run, text) => `${text ? `${text} ` : ''}${markerOf(run)}`;
const ours = (run, item) => String(item?.description || '').includes(markerOf(run));
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const listOf = (body) => (Array.isArray(body) ? body : body?.values || []);
const enough = (ctx) => ctx.timeLeft() > STEP_MARGIN_MS;

/** "ari:cloud:ecosystem::extension/<app>/<env>/static/<module>": the key our validator rule uses. */
export function validatorRuleKey({ appId, environmentId }) {
  return `ari:cloud:ecosystem::extension/${appId}/${environmentId}/static/${VALIDATOR_MODULE}`;
}

/** { appId, environmentId } from Forge's app and environment ARIs. */
export function appIdsFrom(appAri, environmentAri) {
  const app = /ecosystem::app\/([^/]+)$/.exec(String(appAri || ''));
  const environment = /ecosystem::environment\/([^/]+)\/([^/]+)$/.exec(String(environmentAri || ''));
  return { appId: app?.[1] || environment?.[1] || null, environmentId: environment?.[2] || null };
}

// ── Inputs and the run record ───────────────────────────────────────────

export const KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

function validTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The wizard's inputs, cleaned, or field errors. Same rules as the page
 * (static/hello-world/src/setupSteps.js checkInputs); the server decides.
 */
export function checkSetupInputs(raw) {
  const inputs = {
    name: String(raw?.name ?? '').trim(),
    key: String(raw?.key ?? '').trim(),
    people: Array.isArray(raw?.people) ? [...new Set(raw.people.map(String).filter(Boolean))] : [],
    country: String(raw?.country ?? ''),
    timeZone: String(raw?.timeZone ?? '')
  };
  const errors = {};
  if (!inputs.name) errors.name = 'Enter a space name.';
  else if (inputs.name.length > 80) errors.name = 'Use 80 characters or fewer.';
  if (!KEY_PATTERN.test(inputs.key)) errors.key = 'Use 2–10 capital letters or digits, starting with a letter.';
  if (!inputs.people.length) errors.people = 'Add at least one person. The first is the space lead.';
  else if (inputs.people.length > 50) errors.people = 'Add at most 50 people here; add more in Jira later.';
  if (!/^[a-z]{2}$/.test(inputs.country)) errors.country = 'Pick a country.';
  if (!validTimeZone(inputs.timeZone)) errors.timeZone = 'Pick a time zone.';
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, inputs };
}

export function newRun({ runId, inputs, adminAccountId, now }) {
  return {
    runId,
    inputs,
    adminAccountId,
    startedAt: new Date(now).toISOString(),
    done: [],
    failed: null,
    warnings: [],
    progress: { fields: [], screens: [] },
    ids: { fields: {}, statuses: {}, resolutions: {}, screens: {} }
  };
}

/**
 * The first step not yet done, or null when the run is finished. A run that
 * finished stays finished when a later version adds a step (portalForm, 20
 * Dec); a run stopped before Finish takes the new step on its way there.
 */
export function nextStep(run) {
  const done = run?.done || [];
  if (done.includes('finish')) return null;
  return SETUP_STEPS.find((step) => !done.includes(step)) ?? null;
}

export const isFinished = (run) => Boolean(run) && nextStep(run) === null;

// ── Steps ───────────────────────────────────────────────────────────────

// The names of the objects Set up makes that Jira keeps site-wide: another
// object with the same name (left by an earlier space with this key) makes
// Jira refuse ours, and Set up cannot use it (it is not marked as ours).
const VISIT_SCHEME = 'Field Visits Issue Type Scheme';
const globalNames = (key) => ({
  screens: TEMPLATE_SCREENS.map((screen) => `${key}: ${screen.name}`),
  screenSchemes: [`${key}: Visit screens`],
  issueTypeSchemes: [`${key}: ${VISIT_SCHEME}`],
  issueTypeScreenSchemes: [`${key}: Visit screen scheme`],
  workflows: [`${key}: Field Visit Workflow`],
  workflowSchemes: [`${key}: Field Visit Workflow Scheme`]
});

/** Every object of `path` (one paged list) whose name is in `names`. */
async function namesTaken(ctx, path, names, what) {
  const taken = [];
  for (let startAt = 0; startAt < 2000; startAt += 50) {
    const page = await call(ctx, 'GET', `${path}${path.includes('?') ? '&' : '?'}startAt=${startAt}&maxResults=50`, undefined, what);
    taken.push(...listOf(page).filter((item) => names.some((name) => sameName(item.name, name))).map((item) => item.name));
    if (page?.isLast !== false) break;
  }
  return taken;
}

async function stepCheck(run, ctx) {
  const { key, name } = run.inputs;
  if (!ctx.app?.appAccountId) throw new StepError("Couldn't find Field Trip's own Jira account, which the assignee lock needs.");
  if (!ctx.app?.appId || !ctx.app?.environmentId) throw new StepError("Couldn't read Field Trip's app id, which the visit check needs.");
  if (run.ids.projectId) return true; // A retry after the space was made: the key is ours now.

  // Field visits are a Jira Service Management space: without JSM, Jira
  // refuses the space with "An invalid project type was specified".
  const types = await call(ctx, 'GET', '/rest/api/3/project/type/accessible', undefined, 'Checking this site\'s products');
  if (!listOf(types).some((type) => type.key === 'service_desk')) throw new StepError(NO_JSM);

  const keyCheck = await call(ctx, 'GET', `/rest/api/3/projectvalidate/key?key=${enc(key)}`, undefined, 'Checking the key');
  const keyProblem = jiraText(keyCheck);
  if (keyProblem) throw new StepError(keyProblem);

  const found = await call(ctx, 'GET', `/rest/api/3/project/search?query=${enc(name)}&maxResults=50`, undefined, 'Checking the name');
  if (listOf(found).some((project) => sameName(project.name, name))) {
    throw new StepError(`A space named "${name}" already exists. Pick another name.`);
  }

  // A space in Jira's trash or archive still holds its name and key, and
  // Jira refuses a new space with either (found on prasadamlokesh, 15 Dec).
  // Live search does not return them, so ask for each status by name and key.
  for (const status of ['deleted', 'archived']) {
    for (const query of [name, key]) {
      const answer = await call(ctx, 'GET', `/rest/api/3/project/search?query=${enc(query)}&status=${status}&maxResults=50`, undefined, 'Checking the trash');
      const clash = listOf(answer).find((project) => sameName(project.name, name) || project.key === key);
      if (clash) {
        const where = status === 'deleted' ? 'in Jira\'s trash' : 'archived';
        throw new StepError(`A space "${clash.name}" (key ${clash.key}) is ${where}. Delete it for good in Jira, or pick another name and key.`);
      }
    }
  }

  // Screens, schemes and workflows are named site-wide, so an earlier space
  // with this key that was deleted may have left some behind, and Jira would
  // refuse ours half-way through (prasadamlokesh, 15 Dec). Say so now.
  const wanted = globalNames(key);
  const prefix = enc(`${key}:`);
  const clashes = [
    ['screens', 'Screens', `/rest/api/3/screens?queryString=${prefix}`],
    ['screenSchemes', 'Screen schemes', `/rest/api/3/screenscheme?queryString=${prefix}`],
    ['issueTypeSchemes', 'Work type schemes', `/rest/api/3/issuetypescheme?queryString=${prefix}`],
    ['issueTypeScreenSchemes', 'Work type screen schemes', `/rest/api/3/issuetypescreenscheme?queryString=${prefix}`],
    ['workflows', 'Workflows', `/rest/api/3/workflows/search?queryString=${prefix}`],
    ['workflowSchemes', 'Workflow schemes', '/rest/api/3/workflowscheme']
  ];
  const leftovers = [];
  for (const [kind, label, path] of clashes) {
    const taken = await namesTaken(ctx, path, wanted[kind], `Checking the ${label.toLowerCase()}`);
    if (taken.length) leftovers.push(`${label}: ${taken.join(', ')}`);
  }
  if (leftovers.length) {
    throw new StepError(`Jira already has objects that Set up would make for ${key}, probably left by an earlier space with this key. Delete them in Jira's settings, or pick another key. ${leftovers.join('. ')}.`);
  }
  return true;
}

/**
 * The Field Visit work type, as FV has it: a work type of its own, in a work
 * type scheme of its own that holds only it (FV's "FV: Field Visits Issue Type
 * Scheme"). A new service space comes with Task, Sub-task and General request,
 * and Set up used to build the request type on Task (OV, 17 Dec).
 * The work type is site-wide, so one with this name (FV's own, or the one an
 * earlier space of ours made) is shared, not made again. `issueTypeId` is set
 * last: until the space uses the scheme, a retry carries on from here.
 */
async function ensureVisitWorkType(run, ctx) {
  const tpl = templateFor(run.inputs?.nameTag);
  const pid = run.ids.projectId;

  if (!run.ids.workTypeId) {
    const all = listOf(await call(ctx, 'GET', '/rest/api/3/issuetype', undefined, 'Reading work types'));
    // A site-wide, standard work type; not a sub-task, and not one that belongs to a single team-managed space.
    const found = all.find((type) => !type.scope && !type.subtask && (type.hierarchyLevel ?? 0) === 0 && sameName(type.name, tpl.WORK_TYPE.name));
    const made = found || await call(ctx, 'POST', '/rest/api/3/issuetype', {
      name: tpl.WORK_TYPE.name,
      description: described(run, tpl.WORK_TYPE.description),
      hierarchyLevel: 0
    }, `Adding the ${tpl.WORK_TYPE.name} work type`);
    if (!made?.id) throw new StepError(`Jira did not return the ${tpl.WORK_TYPE.name} work type. Retry.`);
    run.ids.workTypeId = String(made.id);
    await ctx.checkpoint(run);
  }

  if (!run.ids.issueTypeSchemeId) {
    const name = `${run.inputs.key}: ${VISIT_SCHEME}`; // globalNames(key).issueTypeSchemes
    const mine = (await findByName(ctx, '/rest/api/3/issuetypescheme', name, 'Looking for the work type scheme')).find((item) => ours(run, item));
    const id = mine ? mine.id : (await call(ctx, 'POST', '/rest/api/3/issuetypescheme', {
      name,
      description: described(run, `Only the ${tpl.WORK_TYPE.name} work type, for the ${run.inputs.name} service space.`),
      issueTypeIds: [run.ids.workTypeId],
      defaultIssueTypeId: run.ids.workTypeId
    }, 'Adding the work type scheme')).issueTypeSchemeId;
    if (!id) throw new StepError('Jira did not return the work type scheme. Retry.');
    run.ids.issueTypeSchemeId = String(id);
    await ctx.checkpoint(run);
  }

  if (!run.progress.issueTypeSchemeAssigned) {
    await call(ctx, 'PUT', '/rest/api/3/issuetypescheme/project', { issueTypeSchemeId: run.ids.issueTypeSchemeId, projectId: pid }, `Giving the space the ${tpl.WORK_TYPE.name} work type`);
    run.progress.issueTypeSchemeAssigned = true;
    await ctx.checkpoint(run);
  }
  run.ids.issueTypeId = run.ids.workTypeId;
  await ctx.checkpoint(run);
}

async function stepProject(run, ctx) {
  const { key, name, people } = run.inputs;
  if (!run.ids.projectId) {
    const existing = await ctx.jira('GET', `/rest/api/3/project/${enc(key)}`);
    if (existing.status === 200) {
      // Made by this run's earlier call whose answer was lost: same key, name and lead.
      if (!sameName(existing.body?.name, name) || existing.body?.lead?.accountId !== people[0]) {
        throw new StepError(`The key ${key} is now used by the space "${existing.body?.name}". Start again with another key.`);
      }
      run.ids.projectId = String(existing.body.id);
    } else if (existing.status === 404) {
      // Jira Cloud often takes 10–18 s to make a service space; give this one
      // POST most of the 22 s request budget instead of the 10 s default
      // (Sachin Girish, 21 Dec, f356b86).
      const created = await call(ctx, 'POST', '/rest/api/3/project', {
        key,
        name,
        leadAccountId: people[0],
        projectTypeKey: 'service_desk',
        projectTemplateKey: PROJECT_TEMPLATE,
        assigneeType: 'UNASSIGNED',
        description: described(run, 'Field visits run with Field Trip.')
      }, 'Creating the space', undefined, { timeoutMs: 20000, totalTimeoutMs: 20000 });
      run.ids.projectId = String(created.id);
    } else {
      throw new StepError(`Looking up the space: ${jiraText(existing.body) || `Jira answered ${existing.status}.`}`);
    }
    await ctx.checkpoint(run);
  }

  // A slow create can use up the step: what is left carries on in the next call.
  if (!run.ids.issueTypeId) {
    if (!enough(ctx)) return false;
    await ensureVisitWorkType(run, ctx);
  }

  if (!run.ids.serviceDeskId) {
    if (!enough(ctx)) return false;
    for (let start = 0; start < 5000; start += 50) {
      const page = await call(ctx, 'GET', `/rest/servicedeskapi/servicedesk?start=${start}&limit=50`, undefined, 'Finding the service space');
      const desk = listOf(page).find((item) => String(item.projectId) === run.ids.projectId);
      if (desk) {
        run.ids.serviceDeskId = String(desk.id);
        break;
      }
      if (page?.isLastPage !== false || !listOf(page).length) break;
    }
    if (!run.ids.serviceDeskId) throw new StepError('Jira made the space but not its service desk yet. Retry in a moment.');
    await ctx.checkpoint(run);
  }
  return true;
}

async function ensureField(run, ctx, field) {
  const record = run.ids.fields[field.key] || {};
  run.ids.fields[field.key] = record;
  const pid = run.ids.projectId;

  if (!record.id) {
    const found = await call(ctx, 'GET', `/rest/api/3/field/search?type=custom&query=${enc(field.name)}&maxResults=50`, undefined, `Looking for ${field.name}`);
    const mine = listOf(found).find((item) => sameName(item.name, field.name) && ours(run, item));
    if (mine) {
      record.id = mine.id;
    } else {
      const { type, searcherKey } = FIELD_TYPES[field.type];
      const created = await call(ctx, 'POST', '/rest/api/3/field', { name: field.name, description: described(run, field.about), type, searcherKey }, `Adding ${field.name}`);
      record.id = created.id;
    }
    await ctx.checkpoint(run);
  }

  // The field's options and defaults for this space live in a context of
  // its own. Since CHANGE-3019 every field keeps a global context that can
  // be neither narrowed nor deleted; where a field shows is up to the
  // screens, not contexts. So: leave the global context alone and add one
  // for this space. Retry-safe: that context is found again by name.
  if (!record.contextId) {
    const path = `/rest/api/3/field/${enc(record.id)}/context`;
    const contexts = listOf(await call(ctx, 'GET', path, undefined, `Reading ${field.name}'s context`));
    const name = `${run.inputs.key} visits`;
    let mine = contexts.find((item) => !item.isGlobalContext && sameName(item.name, name));
    if (!mine) mine = await call(ctx, 'POST', path, { name, projectIds: [pid], issueTypeIds: [] }, `Adding ${field.name} to the space`);
    record.contextId = String(mine.id);
    await ctx.checkpoint(run);
  }

  if (field.options?.length) {
    const path = `/rest/api/3/field/${enc(record.id)}/context/${enc(record.contextId)}/option`;
    const have = listOf(await call(ctx, 'GET', `${path}?maxResults=100`, undefined, `Reading ${field.name}'s options`));
    const options = {};
    for (const option of have) options[option.value] = String(option.id);
    const missing = field.options.filter((value) => !options[value]);
    if (missing.length) {
      const created = await call(ctx, 'POST', path, { options: missing.map((value) => ({ value, disabled: false })) }, `Adding ${field.name}'s options`);
      for (const option of listOf(created.options || created)) options[option.value] = String(option.id);
    }
    const lost = field.options.filter((value) => !options[value]);
    if (lost.length) throw new StepError(`Jira did not add ${field.name} options: ${lost.join(', ')}.`);
    record.options = options;
  }
}

async function stepFields(run, ctx) {
  const tpl = templateFor(run.inputs?.nameTag);
  for (const field of tpl.TEMPLATE_FIELDS) {
    if (run.progress.fields.includes(field.key)) continue;
    if (!enough(ctx)) return false;
    await ensureField(run, ctx, field);
    run.progress.fields.push(field.key);
    await ctx.checkpoint(run);
  }
  return true;
}

/**
 * Every status on the site, by pages. Not GET /rest/api/3/status: that lists
 * only statuses in active workflows, so it misses those a deleted space left
 * behind, whose names Jira still refuses to reuse (prasadamlokesh, 15 Dec).
 */
const STATUS_PAGE = 200;
const MAX_STATUS_PAGES = 50;

async function allStatuses(ctx) {
  const statuses = [];
  for (let startAt = 0, page = 0; page < MAX_STATUS_PAGES; page += 1) {
    const answer = await call(ctx, 'GET', `/rest/api/3/statuses/search?startAt=${startAt}&maxResults=${STATUS_PAGE}`, undefined, 'Reading statuses');
    const values = listOf(answer);
    statuses.push(...values);
    if (answer?.isLast !== false || !values.length) return statuses;
    startAt += values.length;
  }
  throw new StepError('This site has more statuses than Field Trip can read. Retry, or ask Atlassian support.');
}

/** A status's category as TODO / IN_PROGRESS / DONE, from either shape Jira answers with. */
function categoryOf(status) {
  const category = status?.statusCategory;
  if (typeof category === 'string') return category.toUpperCase();
  return { new: 'TODO', indeterminate: 'IN_PROGRESS', done: 'DONE' }[category?.key] ?? null;
}

async function stepStatuses(run, ctx) {
  const tpl = templateFor(run.inputs?.nameTag);
  const global = (await allStatuses(ctx)).filter((status) => !status.scope || status.scope.type !== 'PROJECT');
  for (const status of tpl.TEMPLATE_STATUSES) {
    // Jira can hold several statuses with one name in different categories:
    // use only one in our category; otherwise make ours.
    const found = global.find((item) => sameName(item.name, status.name) && categoryOf(item) === status.category);
    if (found) run.ids.statuses[status.key] = String(found.id);
  }
  const missing = tpl.TEMPLATE_STATUSES.filter((status) => !run.ids.statuses[status.key]);
  if (missing.length) {
    const created = await call(ctx, 'POST', '/rest/api/3/statuses', {
      scope: { type: 'GLOBAL' },
      statuses: missing.map((status) => ({ name: status.name, statusCategory: status.category, description: status.about || '' }))
    }, 'Adding statuses');
    for (const status of missing) {
      const made = listOf(created.statuses || created).find((item) => sameName(item.name, status.name) && (!item.statusCategory || categoryOf(item) === status.category));
      if (made) run.ids.statuses[status.key] = String(made.id);
    }
    const lost = missing.filter((status) => !run.ids.statuses[status.key]);
    if (lost.length) throw new StepError(`Jira did not return the new statuses ${lost.map((status) => status.name).join(', ')}. Retry.`);
  }
  await ctx.checkpoint(run);

  const resolutions = listOf(await call(ctx, 'GET', '/rest/api/3/resolution', undefined, 'Reading resolutions'));
  for (const resolution of tpl.TEMPLATE_RESOLUTIONS) {
    if (run.ids.resolutions[resolution.key]) continue;
    const found = resolutions.find((item) => sameName(item.name, resolution.name));
    if (found) {
      run.ids.resolutions[resolution.key] = String(found.id);
    } else {
      const created = await call(ctx, 'POST', '/rest/api/3/resolution', { name: resolution.name, description: described(run, '') }, `Adding the ${resolution.name} resolution`);
      run.ids.resolutions[resolution.key] = String(created.id);
    }
    await ctx.checkpoint(run);
  }
  return true;
}

/** A template field key or a Jira system field id, as this site's field id. */
function fieldIdFor(run, key) {
  return run.ids.fields[key]?.id || key;
}

async function findByName(ctx, path, name, what) {
  const found = listOf(await call(ctx, 'GET', `${path}${path.includes('?') ? '&' : '?'}queryString=${enc(name)}&maxResults=50`, undefined, what));
  return found.filter((item) => sameName(item.name, name));
}

/**
 * One screen with its tabs and fields. A screen can take dozens of one-field
 * writes (View visit: about 37, 13 s), so the time is checked before each
 * write, not once per screen: out of time it returns false and the next call
 * carries on, reading the tab's fields first so none is added twice. Checked
 * only per screen, the call ran into Forge's deadline and the page blamed
 * Jira (OW, 17 Dec). True when the screen is complete.
 */
async function ensureScreen(run, ctx, screen) {
  const name = `${run.inputs.key}: ${screen.name}`; // globalNames(key).screens
  const record = run.ids.screens[screen.key] || { tabs: {} };
  run.ids.screens[screen.key] = record;

  if (!record.id) {
    if (!enough(ctx)) return false;
    const mine = (await findByName(ctx, '/rest/api/3/screens', name, `Looking for ${name}`)).find((item) => ours(run, item));
    record.id = String(mine ? mine.id : (await call(ctx, 'POST', '/rest/api/3/screens', { name, description: described(run, '') }, `Adding the ${screen.name} screen`)).id);
    await ctx.checkpoint(run);
  }

  const tabsPath = `/rest/api/3/screens/${enc(record.id)}/tabs`;
  let tabs = listOf(await call(ctx, 'GET', tabsPath, undefined, `Reading ${name}'s tabs`));
  for (const [index, tab] of screen.tabs.entries()) {
    let tabId = record.tabs[tab.name] || tabs.find((item) => sameName(item.name, tab.name))?.id;
    if (!tabId && !enough(ctx)) return false;
    if (!tabId && index === 0 && tabs.length === 1 && !Object.values(record.tabs).includes(String(tabs[0].id))) {
      // A new screen comes with one default tab: it becomes the first.
      await call(ctx, 'PUT', `${tabsPath}/${enc(tabs[0].id)}`, { name: tab.name }, `Naming ${name}'s first tab`);
      tabId = tabs[0].id;
    }
    if (!tabId) tabId = (await call(ctx, 'POST', tabsPath, { name: tab.name }, `Adding the ${tab.name} tab`)).id;
    record.tabs[tab.name] = String(tabId);
    await ctx.checkpoint(run);
    if (!tabs.some((item) => String(item.id) === String(tabId))) tabs = [...tabs, { id: tabId, name: tab.name }];

    const fieldsPath = `${tabsPath}/${enc(tabId)}/fields`;
    const have = new Set(listOf(await call(ctx, 'GET', fieldsPath, undefined, `Reading the ${tab.name} tab`)).map((item) => item.id));
    for (const key of tab.fields) {
      const fieldId = fieldIdFor(run, key);
      if (have.has(fieldId)) continue;
      if (!enough(ctx)) return false;
      await call(ctx, 'POST', fieldsPath, { fieldId }, `Adding a field to the ${tab.name} tab`);
      have.add(fieldId);
    }
  }
  return true;
}

async function stepScreens(run, ctx) {
  for (const screen of TEMPLATE_SCREENS) {
    if (run.progress.screens.includes(screen.key)) continue;
    if (!enough(ctx)) return false;
    if (!(await ensureScreen(run, ctx, screen))) return false;
    run.progress.screens.push(screen.key);
    await ctx.checkpoint(run);
  }
  const key = run.inputs.key;
  const pid = run.ids.projectId;
  const screens = run.ids.screens;

  if (!run.ids.screenSchemeId) {
    if (!enough(ctx)) return false;
    const name = `${key}: Visit screens`;
    const mine = (await findByName(ctx, '/rest/api/3/screenscheme', name, 'Looking for the screen scheme')).find((item) => ours(run, item));
    run.ids.screenSchemeId = String(mine ? mine.id : (await call(ctx, 'POST', '/rest/api/3/screenscheme', {
      name,
      description: described(run, ''),
      screens: { default: Number(screens.view.id), create: Number(screens.create.id), edit: Number(screens.edit.id), view: Number(screens.view.id) }
    }, 'Adding the screen scheme')).id);
    await ctx.checkpoint(run);
  }

  if (!run.ids.issueTypeScreenSchemeId) {
    if (!enough(ctx)) return false;
    const name = `${key}: Visit screen scheme`;
    const mine = (await findByName(ctx, '/rest/api/3/issuetypescreenscheme', name, 'Looking for the work type screen scheme')).find((item) => ours(run, item));
    const id = mine
      ? mine.id
      : (await call(ctx, 'POST', '/rest/api/3/issuetypescreenscheme', {
        name,
        description: described(run, ''),
        issueTypeMappings: [{ issueTypeId: 'default', screenSchemeId: run.ids.screenSchemeId }]
      }, 'Adding the work type screen scheme')).id;
    if (!id) throw new StepError('Jira did not return the work type screen scheme. Retry.');
    run.ids.issueTypeScreenSchemeId = String(id);
    await ctx.checkpoint(run);
  }

  if (!run.progress.screensAssigned) {
    if (!enough(ctx)) return false;
    await call(ctx, 'PUT', '/rest/api/3/issuetypescreenscheme/project', { issueTypeScreenSchemeId: run.ids.issueTypeScreenSchemeId, projectId: pid }, 'Giving the space its screens');
    run.progress.screensAssigned = true;
    await ctx.checkpoint(run);
  }
  if (!run.progress.fieldSchemeAssigned) {
    if (!enough(ctx)) return false;
    await ensureFieldSchemeAssociations(run, ctx);
    run.progress.fieldSchemeAssigned = true;
    await ctx.checkpoint(run);
  }
  return true;
}

/**
 * On Jira Cloud sites using unified Field Schemes, newly created custom fields
 * must also be associated with the space's Field Scheme so work types and JSM
 * request forms can see them. Older sites return 404 (feature disabled).
 */
export async function ensureFieldSchemeAssociations(run, ctx) {
  const pid = run?.ids?.projectId;
  if (!pid) return;
  const fieldIds = TEMPLATE_FIELDS.map((field) => run.ids?.fields?.[field.key]?.id).filter(Boolean);
  if (!fieldIds.length) return;

  let schemeIds = [];
  const lookup = await ctx.jira('GET', `/rest/api/3/config/fieldschemes/projects?projectId=${enc(pid)}`);
  if (lookup.status === 404) {
    const fallback = await ctx.jira('GET', `/rest/api/3/config/fieldschemes?projectId=${enc(pid)}`);
    if (fallback.status === 404) return;
    if (fallback.status >= 400) {
      throw new StepError(`Reading the space's field scheme: ${jiraText(fallback.body) || `Jira answered ${fallback.status}.`}`);
    }
    schemeIds = [...new Set(listOf(fallback.body).map((entry) => Number(entry?.id)).filter((id) => Number.isFinite(id)))];
  } else if (lookup.status >= 400) {
    throw new StepError(`Reading the space's field scheme: ${jiraText(lookup.body) || `Jira answered ${lookup.status}.`}`);
  } else {
    schemeIds = [...new Set(
      listOf(lookup.body)
        .map((entry) => Number(entry?.schemeId))
        .filter((id) => Number.isFinite(id))
    )];
  }
  if (!schemeIds.length) return;

  for (let i = 0; i < fieldIds.length; i += 100) {
    const batch = fieldIds.slice(i, i + 100);
    const body = Object.fromEntries(batch.map((fieldId) => [fieldId, [{ schemeIds }]]));
    const updated = await ctx.jira('PUT', '/rest/api/3/config/fieldschemes/fields', body);
    if (updated.status >= 400) {
      throw new StepError(`Associating fields with the space's field scheme: ${jiraText(updated.body) || `Jira answered ${updated.status}.`}`);
    }
    const failed = (updated.body?.results || []).filter((result) => result.success === false);
    if (updated.status === 207 || failed.length) {
      const reason = failed[0]?.error || 'One or more fields could not be associated.';
      throw new StepError(`Associating fields with the space's field scheme: ${reason}`);
    }
  }
}

/** The POST /rest/api/3/workflows/create body for this run. */
export function workflowPayload(run, app) {
  const tpl = templateFor(run.inputs?.nameTag);
  const { statuses, resolutions, screens } = run.ids;
  const name = `${run.inputs.key}: Field Visit Workflow`;
  const validatorKey = validatorRuleKey(app);
  const names = Object.fromEntries(tpl.TEMPLATE_FIELDS.map((field) => [field.key, field.name]));
  return {
    scope: { type: 'GLOBAL' },
    statuses: tpl.TEMPLATE_STATUSES.map((status) => ({
      id: statuses[status.key],
      name: status.name,
      statusCategory: status.category,
      statusReference: status.key
    })),
    workflows: [
      {
        name,
        description: described(run, 'Field visits: assign, trip, on site, complete, feedback.'),
        startPointLayout: { x: -200, y: 0 },
        statuses: tpl.TEMPLATE_STATUSES.map((status, index) => ({
          statusReference: status.key,
          properties: ASSIGNEE_LOCKED_STATUSES.includes(status.key) ? { [ASSIGN_LOCK_PROPERTY]: app.appAccountId } : {},
          layout: { x: index * 220, y: 0 }
        })),
        transitions: [
          { id: '1', name: tpl.CREATE_TRANSITION, type: 'INITIAL', toStatusReference: 'open', links: [] },
          ...tpl.TEMPLATE_TRANSITIONS.map((transition) => {
            const required = transition.required.map((key) => fieldIdFor(run, key));
            const message = transition.message || `Fill in ${transition.required.map((key) => names[key] || key).join(', ')} first.`;
            const validators = [RULES.fieldRequired(required, message)];
            if (transition.forms) validators.push(RULES.formsSubmitted());
            if (transition.appCheck) validators.push(RULES.appCheck(validatorKey));
            const actions = [];
            if (transition.resolution) actions.push(RULES.resolution(resolutions[transition.resolution]));
            if (transition.stamp) actions.push(RULES.stampNow(fieldIdFor(run, transition.stamp)));
            for (const key of transition.stampUser || []) actions.push(RULES.stampUser(fieldIdFor(run, key)));
            return {
              id: transition.id,
              name: transition.name,
              type: 'DIRECTED',
              toStatusReference: transition.to,
              links: transition.from.map((from) => ({ fromStatusReference: from })),
              validators,
              actions,
              ...(transition.screen ? { transitionScreen: RULES.screen(screens[transition.screen].id) } : {})
            };
          })
        ]
      }
    ]
  };
}

async function pollTask(run, ctx, taskId) {
  const task = await call(ctx, 'GET', `/rest/api/3/task/${enc(taskId)}`, undefined, 'Waiting for Jira to switch the workflow');
  if (task.status === 'COMPLETE') return true;
  if (['FAILED', 'CANCELLED', 'DEAD'].includes(task.status)) {
    throw new StepError(`Switching the space to the visit workflow: Jira's task ended ${String(task.status).toLowerCase()}. ${task.message || ''}`.trim());
  }
  return false;
}

async function stepWorkflow(run, ctx) {
  const key = run.inputs.key;
  const pid = run.ids.projectId;
  const workflowName = `${key}: Field Visit Workflow`;
  const schemeName = `${key}: Field Visit Workflow Scheme`;

  if (!run.ids.workflowId) {
    const found = listOf(await call(ctx, 'GET', `/rest/api/3/workflows/search?queryString=${enc(workflowName)}&maxResults=50`, undefined, 'Looking for the workflow'));
    const mine = found.find((item) => sameName(item.name, workflowName) && ours(run, item));
    if (mine) {
      run.ids.workflowId = String(mine.id?.entityId || mine.id);
    } else {
      const created = await call(ctx, 'POST', '/rest/api/3/workflows/create', workflowPayload(run, ctx.app), 'Adding the workflow');
      const workflow = listOf(created.workflows || created).find((item) => sameName(item.name, workflowName));
      if (!workflow) throw new StepError('Jira did not return the new workflow. Retry.');
      run.ids.workflowId = String(workflow.id?.entityId || workflow.id);
    }
    await ctx.checkpoint(run);
  }

  if (!run.ids.workflowSchemeId) {
    let mine = null;
    for (let startAt = 0; !mine && startAt < 2000; startAt += 50) {
      const page = await call(ctx, 'GET', `/rest/api/3/workflowscheme?startAt=${startAt}&maxResults=50`, undefined, 'Looking for the workflow scheme');
      mine = listOf(page).find((item) => sameName(item.name, schemeName) && ours(run, item));
      if (page?.isLast !== false) break;
    }
    run.ids.workflowSchemeId = String(mine ? mine.id : (await call(ctx, 'POST', '/rest/api/3/workflowscheme', {
      name: schemeName,
      description: described(run, ''),
      defaultWorkflow: workflowName
    }, 'Adding the workflow scheme')).id);
    await ctx.checkpoint(run);
  }

  if (!run.progress.workflowAssigned) {
    if (run.ids.workflowTaskId) {
      if (!(await pollTask(run, ctx, run.ids.workflowTaskId))) return false;
    } else {
      const answer = await ctx.jira('PUT', '/rest/api/3/workflowscheme/project', { projectId: pid, workflowSchemeId: run.ids.workflowSchemeId });
      if (answer.status >= 400) throw new StepError(`Giving the space its workflow: ${jiraText(answer.body) || `Jira answered ${answer.status}.`}`);
      // Jira may switch at once (204) or start a task (303 to the task, which fetch follows).
      const taskId = answer.body?.taskId || (answer.body?.status && answer.body?.id) || null;
      if (taskId && answer.body?.status !== 'COMPLETE') {
        run.ids.workflowTaskId = String(taskId);
        await ctx.checkpoint(run);
        if (!(await pollTask(run, ctx, run.ids.workflowTaskId))) return false;
      }
    }
    run.progress.workflowAssigned = true;
    await ctx.checkpoint(run);
  }

  // Read back: the space must now use our scheme (fail closed).
  const using = await call(ctx, 'GET', `/rest/api/3/workflowscheme/project?projectId=${enc(pid)}`, undefined, 'Checking the space\'s workflow');
  const schemeId = String(listOf(using)[0]?.workflowScheme?.id ?? '');
  if (schemeId !== run.ids.workflowSchemeId) throw new StepError('The space is not using the visit workflow yet. Retry in a moment.');
  return true;
}

// Forms API through Forge's requestJira: the route is /forms/<resource>
// (https://developer.atlassian.com/cloud/forms/rest/intro/, "Using Forge");
// /jira/forms/cloud/<cloudId>/… is the 3LO address and Forge refuses it.
// Scopes: read:jira-work to list, manage:jira-project to create.
// The header matches the app's other Forms calls (src/user-jira.js).
export const formsRoute = (projectId) => `/forms/project/${enc(projectId)}/form`;
const FORMS_HEADERS = { 'X-ExperimentalApi': 'opt-in' };

async function stepForm(run, ctx) {
  const tpl = templateFor(run.inputs?.nameTag);
  const path = formsRoute(run.ids.projectId);
  const forms = listOf(await call(ctx, 'GET', path, undefined, 'Reading the space\'s forms', FORMS_HEADERS));
  const found = forms.find((form) => sameName(form.name, tpl.CHECKLIST_FORM.name));
  if (found) {
    run.ids.formId = String(found.id);
    return true;
  }
  const created = await call(ctx, 'POST', path, { design: tpl.CHECKLIST_FORM.design }, 'Adding the on-site checklist', FORMS_HEADERS);
  run.ids.formId = String(created.id || created.formTemplate?.id || '');
  await ctx.checkpoint(run);
  return true;
}

async function stepRequestType(run, ctx) {
  const tpl = templateFor(run.inputs?.nameTag);
  const desk = run.ids.serviceDeskId;
  const path = `/rest/servicedeskapi/servicedesk/${enc(desk)}/requesttype`;
  const headers = { 'X-ExperimentalApi': 'opt-in' };
  if (!run.ids.requestTypeId) {
    const listed = await ctx.jira('GET', `${path}?searchQuery=${enc(tpl.REQUEST_TYPE.name)}&includeHiddenRequestTypesInSearch=true&limit=50`, undefined, headers);
    const found = listed.status < 400 ? listOf(listed.body).find((item) => sameName(item.name, tpl.REQUEST_TYPE.name)) : null;
    if (found) {
      run.ids.requestTypeId = String(found.id);
    } else {
      const created = await ctx.jira('POST', path, { issueTypeId: run.ids.issueTypeId, ...tpl.REQUEST_TYPE }, headers);
      if (created.status >= 400) {
        // The request type API is experimental: setup goes on, the admin adds it by hand.
        run.warnings.push(`Add a "${tpl.REQUEST_TYPE.name}" request type (Jira said: ${jiraText(created.body) || created.status}).`);
        return true;
      }
      run.ids.requestTypeId = String(created.body.id);
    }
    await ctx.checkpoint(run);
  }
  return true;
}

/**
 * The customer's booking form (fv-template.js FORM_QUESTION_TYPES): one
 * native Jira form on the request type's portal, asking for every PORTAL_FORM
 * field the request type does not ask for itself, each question linked to the
 * field so the answer fills it. Nothing is asked twice on the portal.
 * Retry-safe: a form of this name in the space is used, not made again.
 * A refusal is a warning: Finish's portal check then names the fields not
 * asked for, and its Rovo message asks for them.
 * Cost: 1 read (forms); first time also 1 (request type's fields), 1 (field
 * types) and 1 write (the form).
 */
async function stepPortalForm(run, ctx) {
  const tpl = templateFor(run.inputs?.nameTag);
  const { projectId, serviceDeskId: desk, requestTypeId: type } = run.ids;
  if (!type) return true; // the requestType step warned; Finish asks Rovo to create it
  const name = tpl.REQUEST_TYPE.name;
  const path = formsRoute(projectId);
  const forms = listOf(await call(ctx, 'GET', path, undefined, 'Reading the space\'s forms', FORMS_HEADERS));
  const found = forms.find((form) => sameName(form.name, name));
  if (found) {
    run.ids.bookingFormId = String(found.id);
    return true;
  }

  const asked = await call(ctx, 'GET', `/rest/servicedeskapi/servicedesk/${enc(desk)}/requesttype/${enc(type)}/field`, undefined, 'Reading the request type\'s fields', FORMS_HEADERS);
  const have = new Set((asked?.requestTypeFields || []).map((field) => field.fieldId));
  const wanted = tpl.PORTAL_FORM.map((field) => ({ ...field, fieldId: field.id || fieldIdFor(run, field.key) })).filter((field) => !have.has(field.fieldId));
  if (!wanted.length) return true;

  // The question type follows the field's real type (a Site Address made
  // before 17 Dec is single-line).
  const customIds = wanted.filter((field) => field.key).map((field) => field.fieldId);
  const types = new Map(customIds.length
    ? listOf(await call(ctx, 'GET', `/rest/api/3/field/search?type=custom&${customIds.map((id) => `id=${enc(id)}`).join('&')}&maxResults=50`, undefined, 'Reading the portal fields\' types'))
      .map((field) => [field.id, FORM_QUESTION_TYPES[String(field.schema?.custom || '').split(':').pop()]])
    : []);
  const questions = [];
  for (const field of wanted) {
    const question = field.key ? { type: types.get(field.fieldId), jiraField: field.fieldId } : FORM_SYSTEM_QUESTIONS[field.id];
    if (question?.type) questions.push({ label: field.name, required: field.required, ...question });
    else run.warnings.push(`The "${name}" form can't ask for ${field.name}: Field Trip doesn't know its field type.`);
  }
  if (!questions.length) return true;

  const created = await ctx.jira('POST', path, bookingFormBody(name, type, questions), FORMS_HEADERS);
  if (created.status >= 400) {
    run.warnings.push(`Couldn't add the "${name}" form to the portal (Jira said: ${jiraText(created.body) || created.status}).`);
    return true;
  }
  run.ids.bookingFormId = String(created.body?.id || created.body?.formTemplate?.id || '');
  await ctx.checkpoint(run);
  return true;
}

/**
 * The Forms API body for the booking form: `questions` [{ label, type,
 * jiraField?, required }] in order, shown on request type `requestTypeId`'s
 * portal. Shaped as Jira's form editor saves it (read back on mgtechdemo,
 * 20 Dec): a linked question has no choices; the portal submits the form with
 * the request and checks required answers first.
 */
export function bookingFormBody(name, requestTypeId, questions) {
  const ids = questions.map((question, index) => index + 1);
  return {
    design: {
      settings: { name, submit: { lock: false, pdf: false }, primaryLocale: 'en-US' },
      layout: [{
        version: 1,
        type: 'doc',
        content: ids.map((id) => ({ type: 'extension', attrs: { extensionKey: 'question', extensionType: 'com.thinktilt.proforma', parameters: { id }, layout: 'default' } }))
      }],
      conditions: {},
      sections: {},
      questions: Object.fromEntries(questions.map((question, index) => [ids[index], {
        type: question.type,
        label: question.label,
        validation: { rq: Boolean(question.required) },
        ...(question.jiraField ? { jiraField: question.jiraField } : {})
      }]))
    },
    publish: { portal: { portalRequestTypeIds: [Number(requestTypeId)], submitOnCreate: true, validateOnCreate: true } }
  };
}

async function stepPeople(run, ctx) {
  const pid = run.ids.projectId;
  const roles = await call(ctx, 'GET', `/rest/api/3/project/${enc(pid)}/role`, undefined, 'Reading the space\'s roles');
  const url = Object.entries(roles || {}).find(([name]) => sameName(name, AGENT_ROLE))?.[1];
  const roleId = url ? String(url).split('/').pop() : null;
  if (!roleId) throw new StepError(`The space has no "${AGENT_ROLE}" role, so your people can't be made assignable.`);
  const path = `/rest/api/3/project/${enc(pid)}/role/${enc(roleId)}`;
  const role = await call(ctx, 'GET', path, undefined, 'Reading the team');
  const have = new Set((role.actors || []).map((actor) => actor.actorUser?.accountId).filter(Boolean));
  const missing = run.inputs.people.filter((accountId) => !have.has(accountId));
  if (missing.length) await call(ctx, 'POST', path, { user: missing }, 'Adding your people to the team');
  run.ids.agentRoleId = roleId;
  return true;
}

/** This run's settings entry (src/spaces.js shape, plus country). */
export function entryFromRun(run) {
  const tpl = templateFor(run.inputs?.nameTag);
  const { ids, inputs } = run;
  const field = (key) => ids.fields[key]?.id;
  const status = (key) => ids.statuses[key];
  const visitFields = [
    'siteCoordinates', 'technicianAssignedAt', 'dispatchedBy', 'fieldTechnician', 'tripStartedAt', 'tripStartCoordinates', 'tripStartMap',
    'tripStartGpsAccuracy', 'dispatchTime', 'travelDistance', 'tripEndedAt', 'tripEndCoordinates', 'tripEndGpsAccuracy', 'tripEndMap',
    'arrivalDistance', 'travelTime', 'completedBy', 'feedbackCallOutcome', 'customerRating', 'visitCompletedAt', 'proofSubmittedAt',
    'customerFeedback', 'auditFlags', 'auditNotes'
  ];
  return {
    id: ids.projectId,
    key: inputs.key,
    country: inputs.country,
    addressField: field('siteAddress'),
    urgencyField: null,
    slaFields: [],
    visit: {
      stages: { [status('enRoute')]: 'start', [status('inProgress')]: 'end', [status('visitComplete')]: 'complete', [status('closed')]: 'close' },
      jobDoneStatuses: [status('visitComplete')],
      assignableStatuses: [status('open'), status('assigned')],
      trips: {
        start: { fromStatus: status('assigned'), transitionId: '21', toStatus: status('enRoute') },
        end: { fromStatus: status('enRoute'), transitionId: '31', toStatus: status('inProgress') }
      },
      fields: Object.fromEntries(visitFields.map((key) => [key, field(key)])),
      reportFields: reportFieldsFromRun(run),
      reachedOption: { id: ids.fields.feedbackCallOutcome?.options?.Reached, value: 'Reached' },
      auditFlagOptions: { lowEndAccuracy: 'Low GPS accuracy at End trip' },
      checklistForm: tpl.CHECKLIST_FORM.name,
      minSitePrecision: 'exact',
      regions: { field: field('visitRegion'), centres: [] },
      settings: {}
    }
  };
}

async function stepSettings(run, ctx) {
  await ctx.saveSpace(entryFromRun(run), run.inputs.timeZone);
  return true;
}

// The space is ready only when every item reads back as working
// (lib/setup-readiness.js). The list is kept on the run for the page.
async function stepReady(run, ctx) {
  run.readiness = await checkReadiness(run, ctx);
  const failing = run.readiness.filter((item) => !item.ok);
  if (failing.length) throw new StepError(`Not ready yet: ${failing.length} of ${run.readiness.length} checks need work.`);
  return true;
}

// The two things Jira gives an app no way to do: the request type's portal
// group and form, and the SLAs. The admin does them in Jira from the list on
// the page; this step reads them back, and Check again repeats it.
async function stepFinish(run, ctx) {
  run.slaFields = null;
  run.finish = await checkFinish(run, ctx);
  // The SLA fields Jira has now go into the space's settings, so technicians,
  // the manager page and Rovo see the SLAs. Null when a read failed: then
  // what is saved stays as it is.
  if (Array.isArray(run.slaFields)) await ctx.saveSlaFields(run.ids.projectId, run.slaFields);
  const left = run.finish.filter((item) => !item.ok).length;
  if (left) throw new StepError(`${left === 1 ? 'One Jira configuration is' : `${left} Jira configurations are`} left.`);
  return true;
}

const STEPS = {
  check: stepCheck,
  project: stepProject,
  fields: stepFields,
  statuses: stepStatuses,
  screens: stepScreens,
  workflow: stepWorkflow,
  form: stepForm,
  requestType: stepRequestType,
  portalForm: stepPortalForm,
  people: stepPeople,
  settings: stepSettings,
  ready: stepReady,
  finish: stepFinish
};

/**
 * Run (part of) the next step. Returns the new run: the step added to
 * `done` when it finished, or `failed` with the reason. Never throws for a
 * Jira refusal or a lost answer; a consent request (NeedsAuthenticationError)
 * is passed on so Forge can ask for it.
 */
/** @forge/api's NeedsAuthenticationError, recognised without importing Forge. */
export const needsConsent = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

export async function runSetupStep(run, ctx) {
  const step = nextStep(run);
  if (!step) return run;
  const next = JSON.parse(JSON.stringify(run));
  next.failed = null;
  try {
    if (await STEPS[step](next, ctx)) next.done.push(step);
  } catch (error) {
    // Forge asks for the admin's consent ("Allow access"): the page must get
    // this error untouched. @forge/api names it NEEDS_AUTHENTICATION_ERR.
    if (needsConsent(error)) throw error;
    const message = error instanceof StepError
      ? error.message
      : error?.uncertain || error?.code === 'UPSTREAM_TIMEOUT'
        ? 'Jira did not answer in time. Retry carries on and checks what was already made.'
        : `Something went wrong: ${error?.message || error}`;
    next.failed = { step, message };
  }
  return next;
}
