// Field Trip's Rovo actions (manifest.yml `action` modules):
//   - the tools of the Field Trip Dispatcher agent (rovo:agent), opened from
//     the manager page's "Brief me" and "Ask Dispatcher" buttons;
//   - the read-only ones also offered to Field Visit Auditor, a Rovo Studio
//     agent, through the app's rovo:mcp module.
// Design: docs/manager-screen-design.md (sections 6 and 7).
//
// Rules:
//   - Who is asking is never taken from an input. Every Jira read and the
//     assignment run as that person (asUser), so Jira decides what they may
//     see and do, and the history shows them, not the app. If Rovo calls an
//     action without a user, asUser fails and the action refuses: it never
//     falls back to the app's own rights.
//   - Technicians' duty and live positions are the app's own data, so the
//     actions that use them (needs attention, candidates, technician day,
//     assign) answer only in spaces where the person may browse AND assign
//     visits, as the page does (src/dispatch.js dispatchSpaces). The audit
//     tools (visit trail, period summary) read Jira only, so Jira's browse
//     permission is enough.
//   - The numbers are the manager page's own (src/dispatch.js), so Rovo and
//     the page never disagree. Rovo explains and recommends; it never works
//     out its own distances, times or counts.
//   - assign-visit is the only action that changes anything, through the
//     page's assignVisit: Open or Assigned visits only, Jira's checks, its
//     refusal word for word.
//   - No coordinates leave the app (src/lib/rovo-answers.js).
//
// Cost per call (Jira as the person asking, unless noted):
//   get-needs-attention   one manager page load for the space (src/dispatch.js
//                         header), as the page's Refresh costs
//   get-visit-candidates  1 issue read + one manager page load
//   get-technician-day    1 permission check per space, 1 people search,
//                         1 visit search, 1 storage read
//   assign-visit          2 issue reads + the page's Assign (2–4 Jira calls)
//   get-visit-trail       2 issue reads + 3 issue property reads
//   get-period-summary    1 search per 100 visits, at most PERIOD_ISSUE_LIMIT

import api, { NeedsAuthenticationError, route } from '@forge/api';
import { requestJiraWithDeadline, withRequestBudget } from './lib/request.js';
import { MAX_TICKETS } from './config.js';
import { loadSite } from './settings.js';
import { NOT_SET_UP } from './lib/settings-check.js';
import { assignablePeople, assignVisit, dispatchSpaces, loadDecideBrief, loadDispatchGrid, searchVisits } from './dispatch.js';
import { getRun, RUN_REFUSAL, saveBrief, savePicks } from './rovo-runs.js';
import { acceptPicks, parsePicks } from './lib/rovo-decide.js';
import { getTechnicianStatus } from './sessions.js';
import { allSpaces, spaceById, spaceByKey } from './spaces.js';
import { parseCoordinates } from './lib/coordinates.js';
import { dispatchStatuses, regionFor } from './lib/dispatch-grid.js';
import { createSetupHandlers, SetupRefusal } from './setup.js';
import {
  candidatesAnswer,
  issueKeyFrom,
  needsAttentionAnswer,
  notOnGridAnswer,
  periodFields,
  periodJql,
  periodSummaryAnswer,
  periodWindow,
  pickPerson,
  technicianDayAnswer,
  historyValues,
  trailAnswer,
  trailFields
} from './lib/rovo-answers.js';

const ASK_FOR_KEY = 'Name the visit by its key, for example FV-23.';
const NO_DISPATCH = "You can't assign visits in any field visit space, so Field Trip has nothing to show you.";
const NEEDS_CONSENT =
  'Field Trip needs your permission to read Jira as you. Open the Field Trip page under Apps once, choose Allow access, then ask again.';
/** Most visits one period summary reads (10 Jira pages). */
const PERIOD_ISSUE_LIMIT = 1000;
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

/**
 * Logs which keys Rovo sent (names only, never values), so the shape of
 * payload and context can be checked in `forge logs`.
 */
function logShape(action, payload, context) {
  const keys = (value) => (value && typeof value === 'object' ? Object.keys(value).sort() : []);
  console.log(`Rovo ${action}:`, {
    payload: keys(payload),
    payloadContext: keys(payload?.context),
    payloadJira: keys(payload?.context?.jira),
    context: keys(context),
    principal: keys(context?.principal)
  });
}

/** An issue read as the person asking; null when Jira says 404. */
async function readIssue(issueKey, fields) {
  const response = await requestJiraWithDeadline(
    api.asUser(),
    route`/rest/api/3/issue/${issueKey}?fields=${fields.join(',')}`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Jira answered ${response.status} reading ${issueKey}.`);
  return response.json();
}

// A visit's change history is a handful of entries; this bounds a runaway one.
const HISTORY_PAGE = 100;
const HISTORY_PAGES = 10;

/**
 * The ticket's change history as the person asking (GET …/changelog, paged):
 * { histories } or, when Jira will not give all of it, { error } with what
 * the Auditor should say. Never throws: the trail answers from the stored
 * fields without it.
 */
async function readHistory(issueKey) {
  const histories = [];
  try {
    for (let page = 0; page < HISTORY_PAGES; page += 1) {
      const response = await requestJiraWithDeadline(
        api.asUser(),
        route`/rest/api/3/issue/${issueKey}/changelog?startAt=${page * HISTORY_PAGE}&maxResults=${HISTORY_PAGE}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!response.ok) return { error: `Jira answered ${response.status} reading the change history.` };
      const body = await response.json();
      histories.push(...(Array.isArray(body.values) ? body.values : []));
      if (body.isLast !== false) return { histories };
    }
    return { error: 'The change history is longer than Field Trip reads.' };
  } catch (error) {
    return { error: `Could not read the change history: ${error?.message || error}` };
  }
}

/** An issue property read as the person asking; null when it isn't set. */
async function readProperty(issueKey, propertyKey) {
  const response = await requestJiraWithDeadline(
    api.asUser(),
    route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Jira answered ${response.status} reading ${issueKey} ${propertyKey}.`);
  return (await response.json()).value ?? null;
}

/** The visit's project, status and space, or an error answer. */
async function visitFor(issueKey, spaces, extraFields = []) {
  const issue = await readIssue(issueKey, ['project', 'status', ...extraFields]);
  if (!issue) return { error: `${issueKey} was not found, or you can't see it.` };
  const space = spaceById(issue.fields?.project?.id, spaces);
  if (!space?.visit) return { error: `${issueKey} is not a field visit.` };
  return { issue, space };
}

/** The field visit spaces Field Trip knows, by key, for messages. */
const visitSpaceKeys = (spaces) => allSpaces(spaces).filter((space) => dispatchStatuses(space)).map((space) => space.key);

/**
 * The space a question is about, among the spaces the person may dispatch
 * in: the one named (by key, any case), else their first. Returns
 * { space, spaces } or { error }.
 */
async function dispatchSpaceFor(typed, site) {
  const spaces = await dispatchSpaces(site);
  if (!spaces.length) return { error: NO_DISPATCH };
  const wanted = String(typed ?? '').trim().toUpperCase();
  if (!wanted) return { space: spaces[0], spaces };
  const space = spaces.find((entry) => entry.key === wanted);
  if (space) return { space, spaces };
  return { error: `You can't assign visits in ${wanted}. Your field visit spaces: ${spaces.map((entry) => entry.key).join(', ')}.` };
}

/**
 * The field visit space for an audit question: the one named, else the
 * only one. Jira's own permissions decide what the person then sees.
 */
function auditSpaceFor(typed, spaces) {
  const wanted = String(typed ?? '').trim().toUpperCase();
  const keys = visitSpaceKeys(spaces);
  if (!wanted) {
    return keys.length === 1 ? { space: spaceByKey(keys[0], spaces) } : { error: `Say which space: ${keys.join(', ')}.` };
  }
  const space = spaceByKey(wanted, spaces);
  return space && dispatchStatuses(space) ? { space } : { error: `${wanted} is not a field visit space. Field visit spaces: ${keys.join(', ')}.` };
}

/**
 * One technician of `space` from a name or account id, among the people
 * the person asking may assign there. Returns { person } or { error } /
 * { choices } for Rovo to ask which.
 */
async function technicianFor(space, typed) {
  if (!String(typed ?? '').trim()) return { error: 'Say which technician, by name.' };
  const picked = pickPerson(await assignablePeople(space), typed);
  if (picked.person) return picked;
  if (picked.choices) {
    return {
      choices: picked.choices.map((person) => person.displayName),
      note: `More than one person in ${space.key} matches "${typed}". Ask which one, then ask again with the full name.`
    };
  }
  return { error: `Nobody you can assign in ${space.key} matches "${typed}".` };
}

/**
 * Runs an action with this site's settings (one storage read); any failure
 * becomes a short error answer for Rovo. A site with no field visit space
 * gets the "not set up" answer and no Jira call.
 */
async function answer(action, payload, context, work) {
  logShape(action, payload, context);
  try {
    const site = await loadSite();
    if (!visitSpaceKeys(site.spaces).length) return { error: NOT_SET_UP };
    const result = await withRequestBudget(() => work(site));
    // Times are ISO 8601; the agent shows them as clock times in this zone.
    return result && typeof result === 'object' && !Array.isArray(result) ? { ...result, timeZone: site.timeZone } : result;
  } catch (error) {
    if (error instanceof NeedsAuthenticationError) return { error: NEEDS_CONSENT };
    console.error(`Rovo ${action} failed:`, error?.message);
    return { error: `Field Trip could not answer: ${error?.message || 'unknown error'}` };
  }
}

/** get-needs-attention (GET): what needs the manager now, in one space. */
export async function rovoNeedsAttention(payload, context) {
  return answer('get-needs-attention', payload, context, async (site) => {
    const found = await dispatchSpaceFor(payload?.space, site);
    if (found.error) return found;
    return needsAttentionAnswer(await loadDispatchGrid(found.space.id, site));
  });
}

/** The person asking, from Rovo's context (never from an input). */
const askerOf = (context) => context?.principal?.accountId || context?.accountId || null;

/**
 * get-dispatch-brief (GET): what Rovo weighs in one "Let Rovo decide" run,
 * started from the widget or, for one visit, the Field Trip panel
 * (src/rovo-runs.js): the oldest unassigned visits (or that one visit)
 * and, for each, the available technicians with road km and minutes.
 */
export async function rovoDispatchBrief(payload, context) {
  return answer('get-dispatch-brief', payload, context, async (site) => {
    const runId = String(payload?.runId ?? '').trim();
    const run = await getRun(runId, askerOf(context));
    if (!run) return { error: RUN_REFUSAL };
    // A run started from the Field Trip panel on one visit covers that visit only.
    const brief = await loadDecideBrief(run.spaceId, { visitKey: run.visitKey || null }, site);
    if (brief.error) return brief;
    await saveBrief(runId, run, brief);
    return { runId, ...brief };
  });
}

/**
 * put-rovo-picks (TRIGGER): Rovo's ranked picks for one visit of a run. Only
 * that visit's candidates are kept, with the app's own numbers; they go to
 * the manager's widget, never to Jira.
 */
export async function rovoPutPicks(payload, context) {
  return answer('put-rovo-picks', payload, context, async (site) => {
    const runId = String(payload?.runId ?? '').trim();
    const run = await getRun(runId, askerOf(context));
    if (!run) return { ok: false, error: RUN_REFUSAL };
    const issueKey = issueKeyFrom(payload);
    const visit = (run.brief?.visits || []).find((entry) => entry.key === issueKey);
    if (!visit) return { ok: false, error: `${issueKey || 'That visit'} is not in this run. Call get-dispatch-brief first, then send picks for its visits.` };

    const parsed = parsePicks(payload?.picks);
    if (parsed.error) return { ok: false, error: parsed.error };
    const { accepted, dropped } = acceptPicks(parsed.picks, visit);
    if (!accepted.length) return { ok: false, error: `None of those people are candidates for ${issueKey}. Pick from its candidates' accountIds.` };

    await savePicks(runId, run.owner, issueKey, accepted);
    return { ok: true, shown: accepted.length, dropped };
  });
}

/** get-visit-candidates (GET): who could take one visit, nearest first. */
export async function rovoVisitCandidates(payload, context) {
  return answer('get-visit-candidates', payload, context, async (site) => {
    const issueKey = issueKeyFrom(payload);
    if (!issueKey) return { error: ASK_FOR_KEY };

    const found = await visitFor(issueKey, site.spaces);
    if (found.error) return found;
    const { issue, space } = found;

    const grid = await loadDispatchGrid(space.id, site);
    if (grid.space?.id !== space.id) return { error: `You can't assign visits in ${space.key}.` };

    return candidatesAnswer(grid, issueKey) || notOnGridAnswer(issueKey, issue.fields?.status?.name);
  });
}

/** get-technician-day (GET): one technician's day, by visit key, no place. */
export async function rovoTechnicianDay(payload, context) {
  return answer('get-technician-day', payload, context, async (site) => {
    const found = await dispatchSpaceFor(payload?.space, site);
    if (found.error) return found;
    const space = found.space.entry;
    const statuses = dispatchStatuses(space);

    const picked = await technicianFor(space, payload?.technician);
    if (!picked.person) return picked;
    const { person } = picked;

    const open = [...statuses.assignable, statuses.enRoute, statuses.inProgress].map(Number).join(', ');
    const jql = `project = ${Number(space.id)} AND assignee = "${person.accountId}" AND status IN (${open}) ORDER BY created ASC`;
    const [status, { tickets }] = await Promise.all([getTechnicianStatus(person.accountId, site.timeZone), searchVisits(jql, space, MAX_TICKETS)]);
    const hasRecord = Boolean(status?.dayStartedAt || status?.dayEndedAt || status?.onDuty || status?.doneToday?.length);

    return technicianDayAnswer({ person, status: hasRecord ? status : null, visits: tickets, statuses });
  });
}

/** assign-visit (UPDATE): assign one visit, as the person asking. */
export async function rovoAssignVisit(payload, context) {
  return answer('assign-visit', payload, context, async (site) => {
    const issueKey = issueKeyFrom(payload);
    if (!issueKey) return { ok: false, error: ASK_FOR_KEY };
    const accountId = String(payload?.technicianAccountId ?? '').trim();
    if (!accountId) return { ok: false, error: 'Say which technician, by the accountId get-visit-candidates gave.' };

    // Who get-visit-candidates showed as the assignee ('none': nobody). When
    // given, the assignment stops if someone changed the visit since.
    const typedExpected = String(payload?.expectedAssigneeAccountId ?? '').trim();
    const expectedAssignee = !typedExpected ? undefined : typedExpected.toLowerCase() === 'none' ? null : typedExpected;

    // Visit Region, as the page fills it: the visit's own value, else the
    // region of the nearest centre to the site, used only if the Assign
    // screen asks for it.
    const found = await visitFor(issueKey, site.spaces);
    if (found.error) return { ok: false, ...found };
    const { space } = found;
    const regions = space.visit.regions;
    const fields = [space.visit.fields.siteCoordinates, regions?.field].filter(Boolean);
    const issue = fields.length ? await readIssue(issueKey, fields) : null;
    const chosen = regions?.field ? issue?.fields?.[regions.field]?.value : null;
    const sitePoint = parseCoordinates(issue?.fields?.[space.visit.fields.siteCoordinates]);
    const region = chosen || regionFor(sitePoint, regions?.centres || []);

    // As in the widget and the panel: refused if the technician has started a trip meanwhile.
    const result = await assignVisit(issueKey, accountId, {}, region, { expectedAssignee, notOnTrip: true }, site);
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, message: `${issueKey} is assigned. Jira recorded the change under your name.` };
  });
}

/** get-visit-trail (GET): one visit's audit trail, from the app's records. */
export async function rovoVisitTrail(payload, context) {
  return answer('get-visit-trail', payload, context, async (site) => {
    const issueKey = issueKeyFrom(payload);
    if (!issueKey) return { error: ASK_FOR_KEY };

    const found = await visitFor(issueKey, site.spaces);
    if (found.error) return found;
    const { space } = found;

    const [issue, start, end, refusals, past] = await Promise.all([
      readIssue(issueKey, trailFields(space)),
      readProperty(issueKey, 'fieldtrip.capture.start'),
      readProperty(issueKey, 'fieldtrip.capture.end'),
      readProperty(issueKey, 'fieldtrip.refusals'),
      readHistory(issueKey)
    ]);
    if (!issue) return { error: `${issueKey} was not found, or you can't see it.` };
    const history = past.histories ? historyValues(past.histories, Object.values(space?.visit?.fields || {})) : null;
    const trail = trailAnswer({ issue, space, capture: { start, end }, refusals, history });
    return past.error ? { ...trail, historyError: past.error } : trail;
  });
}

/** Raw issues of one JQL search as the person asking, up to `limit`. */
async function searchIssues(jql, fields, limit) {
  const issues = [];
  let nextPageToken;
  while (issues.length < limit) {
    const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ jql, fields, maxResults: Math.min(MAX_TICKETS, limit - issues.length), ...(nextPageToken ? { nextPageToken } : {}) })
    });
    if (!response.ok) throw new Error(`Jira answered ${response.status} searching visits.`);
    const data = await response.json();
    issues.push(...(data.issues || []));
    nextPageToken = data.nextPageToken;
    if (!nextPageToken || data.isLast === true || !(data.issues || []).length) return { issues, complete: true };
  }
  return { issues, complete: false };
}

/** get-period-summary (GET): a period's numbers, counted by code. */
export async function rovoPeriodSummary(payload, context) {
  return answer('get-period-summary', payload, context, async (site) => {
    const found = auditSpaceFor(payload?.space, site.spaces);
    if (found.error) return found;
    const { space } = found;

    const window = periodWindow({ from: payload?.from, to: payload?.to }, Date.now(), site.timeZone);
    if (window.error) return window;

    let accountId;
    let technician = null;
    if (String(payload?.technician ?? '').trim()) {
      const picked = await technicianFor(space, payload.technician);
      if (!picked.person) return picked;
      accountId = picked.person.accountId;
      technician = picked.person.displayName;
    }
    const region = String(payload?.region ?? '').trim() || undefined;

    let jql;
    try {
      jql = periodJql(space, window, { region, accountId });
    } catch (error) {
      return { error: error.message };
    }
    const { issues, complete } = await searchIssues(jql, periodFields(space), PERIOD_ISSUE_LIMIT);
    const summary = periodSummaryAnswer({ issues, space, window, filters: { region: region || null, technician }, complete });
    return complete ? summary : { ...summary, note: `Only the first ${PERIOD_ISSUE_LIMIT} visits of the period were counted. Ask for a shorter period.` };
  });
}

/** get-setup-guide (GET): live readiness & instructions for finishing Jira setup. */
export async function rovoSetupGuide(payload, context) {
  logShape('get-setup-guide', payload, context);
  try {
    return await createSetupHandlers().getSetupGuide(payload || {}, {
      accountId: context?.principal?.accountId,
      cloudId: context?.cloudId
    });
  } catch (error) {
    if (error instanceof NeedsAuthenticationError || error?.name === 'NEEDS_AUTHENTICATION_ERR') {
      return { error: NEEDS_CONSENT };
    }
    if (error instanceof SetupRefusal) {
      return { error: error.message };
    }
    console.error('Rovo get-setup-guide failed:', error);
    return { error: error?.message || 'Field Trip could not read the setup state.' };
  }
}
