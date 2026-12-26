// Field Trip's Rovo actions (manifest.yml `action` modules):
//   - the tools of the Field Trip Dispatcher agent (rovo:agent), opened from
//     the manager page's "Brief me" and "Ask Dispatcher" buttons;
//   - the read-only ones are also the tools of the Field Trip Auditor agent,
//     and offered to other Rovo agents through the app's rovo:mcp module.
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
//     tools (visit trail, period summary) read Jira, so Jira's browse
//     permission is enough. The one record of the app's own they use says how
//     exact the pin was and how far the arrival, no place, and is read only
//     once Jira has shown this person the visit.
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
//   assign-visit          2 issue reads + the page's Assign (2–4 Jira calls);
//                         1 storage read more on a new visit while the
//                         two-map check is on
//   get-visit-trail       2 issue reads (the second with every field) + 1
//                         forms list + 1 per form (at most MOST_FORMS)
//                         + 1 per small text file (at most MOST_TEXT_FILES)
//                         + 3 issue property reads + 1 page of
//                         history per 100 changes; while the two-map check
//                         is on, 1 storage read, 2 on a visit under it;
//                         in a space set up before 24 Dec 2026, 1 storage
//                         query per 10 set ups (src/settings.js
//                         loadReportFields)
//   get-period-summary    1 search per 100 visits, at most PERIOD_ISSUE_LIMIT

import api, { NeedsAuthenticationError, route } from '@forge/api';
import { requestJiraWithDeadline, withRequestBudget } from './lib/request.js';
import { MAX_TICKETS } from './config.js';
import { loadReportFields, loadSite } from './settings.js';
import { NOT_SET_UP } from './lib/settings-check.js';
import { assignablePeople, assignVisit, dispatchSpaces, loadDecideBrief, loadDispatchGrid, searchVisits } from './dispatch.js';
import { getRun, RUN_REFUSAL, saveBrief, savePicks } from './rovo-runs.js';
import { acceptPicks, parsePicks } from './lib/rovo-decide.js';
import { getTechnicianStatus } from './sessions.js';
import { readTripPin } from './trip-destination.js';
import { readPin } from './visit-destination.js';
import { projectDestination } from './lib/visit-destination.js';
import { failureLabel } from './lib/safe-error.js';
import { allSpaces, spaceById, spaceByKey } from './spaces.js';
import { parseCoordinates } from './lib/coordinates.js';
import { dispatchStatuses, regionFor } from './lib/dispatch-grid.js';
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
  trailFieldIds,
  withClockTimes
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

const FORMS_HEADERS = { Accept: 'application/json', 'X-ExperimentalApi': 'opt-in' };
const MOST_FORMS = 5;
// The text files an audit reads: small enough to read whole, as half a file could mislead.
const TEXT_FILE = /^(text\/|application\/(json|xml|csv)$)/;
const MOST_TEXT_FILES = 5;
const MOST_TEXT_BYTES = 10 * 1024;

/**
 * The visit's forms with their answers, as the person asking: { forms } or
 * { forms: [], error }. Never throws: the trail answers without them.
 */
async function readForms(issueKey) {
  const read = async (path) => {
    const response = await requestJiraWithDeadline(api.asUser(), path, { headers: FORMS_HEADERS });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Jira answered ${response.status}`);
    return response.json();
  };
  try {
    const list = await read(route`/forms/issue/${issueKey}/form`);
    if (!Array.isArray(list)) return { forms: [] };
    const forms = await Promise.all(list.slice(0, MOST_FORMS).map(({ id }) => read(route`/forms/issue/${issueKey}/form/${id}`)));
    return { forms: forms.filter(Boolean), ...(list.length > MOST_FORMS ? { error: `Only ${MOST_FORMS} of ${list.length} forms were read.` } : {}) };
  } catch (error) {
    return { forms: [], error: `Could not read the forms: ${error?.message || error}` };
  }
}

const SLA_PAGE = 50;
const SLA_PAGES = 4;

/**
 * Every SLA of the visit as the person asking, from Jira Service Management
 * itself: the ticket leaves some out (CC-1's "Time to first response").
 * { values }, or { error } with why not all could be read. Never throws.
 * One Jira read.
 */
async function readSlas(issueKey) {
  const values = [];
  try {
    for (let page = 0; page < SLA_PAGES; page += 1) {
      const response = await requestJiraWithDeadline(
        api.asUser(),
        route`/rest/servicedeskapi/request/${issueKey}/sla?start=${page * SLA_PAGE}&limit=${SLA_PAGE}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!response.ok) return { error: `Jira answered ${response.status}` };
      const body = await response.json();
      if (!Array.isArray(body?.values)) return { error: 'Jira gave no list' };
      values.push(...body.values);
      if (body.isLastPage !== false) return { values };
    }
    return { error: 'there are more than Field Trip reads' };
  } catch (error) {
    console.error('Reading the SLAs for the audit trail failed:', failureLabel(error));
    return { error: 'Jira did not answer' };
  }
}

/** Everything on the visit this person may see, with the fields' names and what its small text files say (`text`). */
async function readWholeIssue(issueKey) {
  const response = await requestJiraWithDeadline(
    api.asUser(),
    route`/rest/api/3/issue/${issueKey}?fields=*all&expand=names`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Jira answered ${response.status} reading ${issueKey}.`);
  const issue = await response.json();
  const files = (issue.fields?.attachment || []).filter(({ mimeType, size }) => TEXT_FILE.test(mimeType) && size <= MOST_TEXT_BYTES);
  await Promise.all(files.slice(0, MOST_TEXT_FILES).map(readTextFile));
  return issue;
}

/** What a text file says, kept on it as `text`. One that can't be read goes without. */
async function readTextFile(file) {
  try {
    const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/attachment/content/${file.id}?redirect=false`);
    if (response.ok) file.text = await response.text();
  } catch (error) {
    console.error('Reading a file for the audit trail failed:', failureLabel(error));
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

/**
 * The frozen trip of a visit under the two-map check, for trailAnswer: null
 * on every other visit, { error } when it could not be read (the rest of the
 * trail still answers).
 */
async function readFrozenTrip(issueId, created) {
  try {
    const pin = await readTripPin({ issueId, created });
    return pin && { trip: pin.trip };
  } catch (error) {
    console.error('Reading the frozen trip for the audit trail failed:', failureLabel(error));
    return { error: 'Field Trip could not read how this arrival was checked. Ask again in a moment.' };
  }
}

/**
 * Where a visit is, for its region: the projected pin of a visit under the
 * two-map check, Site Coordinates on any other. Null while there is no pin,
 * or it could not be read: then no region is filled in, and the assignment
 * goes on.
 */
async function sitePointOf(issue, siteField) {
  try {
    const { policy, destination } = await readPin({ issueId: issue.id, created: issue.fields?.created });
    if (policy === 'legacy') return parseCoordinates(issue.fields?.[siteField]);
    const { latitude, longitude } = projectDestination(destination);
    return latitude === null ? null : { latitude, longitude };
  } catch (error) {
    console.error('Reading the pin for the visit region failed:', failureLabel(error));
    return null;
  }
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
    // Every time as the clock time where the technicians work.
    return result && typeof result === 'object' && !Array.isArray(result) ? { ...withClockTimes(result, site.timeZone), timeZone: site.timeZone } : result;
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
    const siteField = space.visit.fields.siteCoordinates;
    const fields = [siteField, regions?.field].filter(Boolean);
    const issue = fields.length ? await readIssue(issueKey, ['created', ...fields]) : null;
    const chosen = regions?.field ? issue?.fields?.[regions.field]?.value : null;
    const centres = regions?.centres || [];
    const region = chosen || (issue && centres.length ? regionFor(await sitePointOf(issue, siteField), centres) : null);

    // As in the widget and the panel: refused if the technician has started a trip meanwhile.
    const result = await assignVisit(issueKey, accountId, {}, region, { expectedAssignee, notOnTrip: true, withoutForm: true }, site);
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, message: `${issueKey} is assigned. Jira recorded the change under your name.` };
  });
}

/** get-visit-trail (GET): one visit's audit trail, from the app's records. */
export async function rovoVisitTrail(payload, context) {
  return answer('get-visit-trail', payload, context, async (site) => {
    const issueKey = issueKeyFrom(payload);
    if (!issueKey) return { error: ASK_FOR_KEY };

    const found = await visitFor(issueKey, site.spaces, ['created']);
    if (found.error) return found;
    const reportFields = await loadReportFields(found.space);
    const space = { ...found.space, visit: { ...found.space.visit, reportFields } };

    const [issue, start, end, refusals, past, frozen, forms, slas] = await Promise.all([
      readWholeIssue(issueKey),
      readProperty(issueKey, 'fieldtrip.capture.start'),
      readProperty(issueKey, 'fieldtrip.capture.end'),
      readProperty(issueKey, 'fieldtrip.refusals'),
      readHistory(issueKey),
      readFrozenTrip(found.issue.id, found.issue.fields.created),
      readForms(issueKey),
      readSlas(issueKey)
    ]);
    if (!issue) return { error: `${issueKey} was not found, or you can't see it.` };
    const history = past.histories ? historyValues(past.histories, Object.values(trailFieldIds(space))) : null;
    const trail = trailAnswer({ issue, space, capture: { start, end }, refusals, history, frozen, histories: past.histories, forms, slas, timeZone: site.timeZone });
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
