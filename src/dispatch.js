// The manager page (Jira global page "Field Trip"): the plan (a suggested
// technician for every waiting visit) and its Assign actions. The plan
// itself is made in lib/dispatch-grid.js; this file reads Jira and storage
// and writes assignments.
//
// Who sees what:
//   - Jira is read as the person viewing the page (asUser), so they see
//     only visits they may browse, and every assignment is made under their
//     name: Jira's history and the workflow's Dispatched By post function
//     record them, not the app.
//   - Technicians' distances come from their live positions, which only
//     the app can read (Forge storage). So the page lists only the spaces
//     where the viewer may both browse and assign issues (Jira's "Assign
//     issues" permission), and positions themselves never leave the server:
//     the page gets distances and times only.
//
// Calls per grid load, per space shown (in parallel where possible):
//   1 permission check per field visit space (as the viewer)
//   1 project names read, 6 counts, 1 rating search, 1 assignable-people
//   read, and two visit searches (all as the viewer): the waiting rows (one
//   page of GRID_LIMITS.waitingRows) and every committed visit, paged to
//   the end (bounded by the team: one page per 100)
//   technician statuses (storage), cached geocodes (storage), at most
//   GEOCODING_BATCH_SIZE new geocodes, and road legs (Ola Maps in India,
//   Geoapify elsewhere at 1 credit per technician and visit) for the
//   technicians on the oldest visits' rows (OLA_MAPS_SETTINGS
//   maxDispatcherTickets), one request per visit per round, at most
//   PLAN_SETTINGS.roadRounds rounds; a later round asks only for those who
//   came onto a row on an estimate, usually none. Every other distance is a
//   road estimate and the page marks it.
// The page loads on open, on coming back to the tab and on Refresh; it
// never polls.

import api, { NeedsAuthenticationError, route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { DISPATCH_PERMISSIONS, MAX_TICKETS, OLA_MAPS_SETTINGS } from './config.js';
import { ensureOk } from './jira.js';
import { readCachedJobs } from './jobs.js';
import { readRegisteredTrips } from './visit-jira.js';
import { locateTickets } from './geo.js';
import { withDestinations } from './visit-destination.js';
import { fetchRoadLegs } from './route-matrix.js';
import { learnTraffic } from './traffic.js';
import { getDuty, listTechnicianLocations } from './sessions.js';
import { getTransitionRules } from './workflow-rules.js';
import { allSpaces, spaceById } from './spaces.js';
import { ticketFields, toTicket } from './lib/tickets.js';
import { ALL_AREAS } from './lib/fv-template.js';
import { buildTransitionFields, jiraErrorText } from './lib/transition-screen.js';
import { availablePool, briefAnswer, DECIDE_SETTINGS, decidePlanSettings, visitDispatchAnswer, waitingForMap } from './lib/rovo-decide.js';
import {
  averageRating,
  buildPlan,
  countQueries,
  dispatchStatuses,
  focusVisit,
  freeByRegion,
  GRID_LIMITS,
  gridQueries,
  PLAN_SETTINGS,
  planAssign,
  ratingJql,
  tripRefusal,
  regionOptionId,
  measureByRoad,
  openVisitCounts,
  splitVisits,
  teamSummary,
  technicianStates,
  underWayRows,
  visitPoint,
  withFreshPositions
} from './lib/dispatch-grid.js';

// One space's visit fields, plus its Visit Region field.
const onlySpace = (space) => ({ [String(space.id)]: space });
const visitFields = (space) => [...new Set([...ticketFields(onlySpace(space)), ...(space.visit?.regions?.field ? [space.visit.regions.field] : [])])];
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
// Issue keys and account ids are checked before they reach a Jira path.
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const ACCOUNT_ID = /^[A-Za-z0-9:-]+$/;

/** A Jira GET as the viewer; returns the parsed body (throws on non-2xx). */
async function getAsUser(path, action) {
  const response = await requestJiraWithDeadline(api.asUser(), path, { headers: { Accept: 'application/json' } });
  await ensureOk(response, action);
  return response.json();
}

/** A Jira POST as the viewer with a JSON body; returns the parsed body. */
async function postAsUser(path, body, action) {
  const response = await requestJiraWithDeadline(api.asUser(), path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  await ensureOk(response, action);
  return response.json();
}

/**
 * True when the viewer may browse and assign issues in this space. Jira
 * answers 404 for a project the viewer cannot see: that is a no.
 */
export async function viewerCanDispatch(space) {
  const response = await requestJiraWithDeadline(
    api.asUser(),
    route`/rest/api/3/mypermissions?projectId=${space.id}&permissions=${DISPATCH_PERMISSIONS.join(',')}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return false;
  const { permissions = {} } = await response.json();
  return DISPATCH_PERMISSIONS.every((name) => permissions[name]?.havePermission === true);
}

/**
 * The field visit spaces this viewer may dispatch in, with their names:
 * [{ id, key, name, entry }] (entry: the space in src/spaces.js). Also used
 * by the Rovo actions (src/rovo-actions.js), so Rovo sees no more than the
 * page.
 */
export async function dispatchSpaces(site) {
  const candidates = allSpaces(site?.spaces).filter((space) => dispatchStatuses(space));
  if (!candidates.length) return [];
  // The names are read while Jira checks the permissions.
  const [names, ...allowed] = await Promise.all([spaceNames(candidates), ...candidates.map((space) => viewerCanDispatch(space))]);
  return candidates
    .filter((_, index) => allowed[index])
    .map((space) => ({ id: space.id, key: space.key, name: names.get(space.id) || space.key, entry: space }));
}

/** Every space's name by id, in one read; a space keeps its key if the read fails. */
async function spaceNames(spaces) {
  const names = new Map();
  try {
    const query = new URLSearchParams(spaces.map((space) => ['id', space.id]));
    const data = await getAsUser(route`/rest/api/3/project/search?${query}`, 'Reading space names');
    for (const project of data.values || []) names.set(String(project.id), project.name);
  } catch (error) {
    console.warn('Reading space names failed:', error.message);
  }
  return names;
}

/**
 * Visits of one JQL search as the viewer, as tickets (lib/tickets.js), each
 * with `region`: its Visit Region value in Jira, or null. Follows Jira's
 * pages until the search ends or `limit` issues are read. Returns
 * { tickets, complete }: complete is false when issues were left unread.
 */
export async function searchVisits(jql, space, limit) {
  const regionField = space.visit?.regions?.field;
  const issues = [];
  let nextPageToken;
  let complete = false;

  while (issues.length < limit) {
    const data = await postAsUser(
      route`/rest/api/3/search/jql`,
      { jql, maxResults: Math.min(MAX_TICKETS, limit - issues.length), fields: visitFields(space), ...(nextPageToken ? { nextPageToken } : {}) },
      'Searching visits'
    );
    issues.push(...(data.issues || []));
    nextPageToken = data.nextPageToken;
    if (!nextPageToken || data.isLast === true || !(data.issues || []).length) {
      complete = true;
      break;
    }
  }

  const tickets = issues
    .map((issue) => {
      const ticket = toTicket(issue, onlySpace(space), 0);
      return ticket && { ...ticket, region: (regionField && issue.fields?.[regionField]?.value) || null };
    })
    .filter(Boolean);
  return { tickets, complete };
}

/** One status count as the viewer; null when Jira can't count it. */
async function countVisits(jql) {
  try {
    const data = await postAsUser(route`/rest/api/3/search/approximate-count`, { jql }, 'Counting visits');
    return Number.isFinite(data.count) ? data.count : null;
  } catch (error) {
    console.warn('Counting visits failed:', error.message);
    return null;
  }
}

/** Average Customer Rating of the last week's closed visits. */
async function recentRating(space) {
  const jql = ratingJql(space);
  if (!jql) return null;
  const field = space.visit.fields.customerRating;
  try {
    const data = await postAsUser(route`/rest/api/3/search/jql`, { jql, maxResults: MAX_TICKETS, fields: [field] }, 'Reading ratings');
    return { ...averageRating(data.issues, field), jql };
  } catch (error) {
    console.warn('Reading ratings failed:', error.message);
    return null;
  }
}

/**
 * The people the viewer may assign visits of this space to, by name:
 * [{ accountId, displayName }]. Apps and deactivated accounts are left out.
 */
export async function assignablePeople(space) {
  const people = await getAsUser(
    route`/rest/api/3/user/assignable/search?project=${space.key}&maxResults=1000`,
    'Reading assignable people'
  );
  return (people || [])
    .filter((person) => person.accountType === 'atlassian' && person.active !== false)
    .map((person) => ({ accountId: person.accountId, displayName: person.displayName || 'Someone' }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/**
 * Everything the manager page draws for one space (the requested one if the
 * viewer may dispatch there, else their first). Returns
 *   { spaces, space, counts, rating, team, regions, people, plan,
 *     reachKm, measuredAt, distanceSource }
 * or { spaces: [] } when the viewer may dispatch in no field visit space.
 */
export async function loadDispatchGrid(requestedSpaceId, site) {
  const spaces = await dispatchSpaces(site);
  if (!spaces.length) return { spaces: [] };

  const chosen = spaces.find((space) => space.id === String(requestedSpaceId)) || spaces[0];
  const space = chosen.entry;
  const queries = countQueries(space);

  const [read, countValues, rating] = await Promise.all([
    readSpace(space, {}, site),
    Promise.all(queries.map((query) => countVisits(query.jql))),
    recentRating(space)
  ]);
  const { waitingRead, waitingRows, assignedRows, active, statuses, people, known, onDuty, measurable, states } = read;

  // A first plan on straight-line distances says who is on each row; the
  // map then measures those by road (one request per visit, the oldest
  // visits first), and the plan is made again, until everyone on those
  // rows is measured by road. Everything else stays a road estimate, marked
  // on the page.
  const centres = space.visit.regions?.centres || [];
  const planWith = (travelMatrix) =>
    buildPlan({ waiting: waitingRows, assigned: assignedRows, technicians: measurable, states, travelMatrix, centres });
  const points = new Map([...waitingRows, ...assignedRows].map((ticket) => [ticket.key, visitPoint(ticket)]));
  const measuring = measureByRoad(planWith, points, measurable, fetchRoadLegs, {
    limit: OLA_MAPS_SETTINGS.maxDispatcherTickets
  });
  // Ola's drive times also teach the app the city's traffic (src/traffic.js).
  const [{ plan, travelMatrix }] = await Promise.all([
    measuring,
    learnTraffic(measuring.then((measured) => measured.travelMatrix), new Date(), site.timeZone)
  ]);
  const onDutyIds = new Set(onDuty.map((tech) => tech.accountId));

  return {
    spaces: spaces.map(({ id, key, name }) => ({ id, key, name })),
    space: { id: chosen.id, key: chosen.key, name: chosen.name },
    counts: queries.map((query, index) => ({ id: query.id, label: query.label, jql: query.jql, count: countValues[index] })),
    rating,
    team: teamSummary({ known, onDuty, states, assigned: assignedRows }),
    regions: (space.visit.regions?.centres || []).map((centre) => centre.name),
    // Everyone the manager may pick instead of a suggestion.
    people: people.map((person) => ({ ...person, onDuty: onDutyIds.has(person.accountId) })),
    plan,
    // More waiting visits than the page shows (the oldest are shown).
    waitingCapped: !waitingRead.complete,
    // On duty, but their phone has not reported for a while: not measured.
    notReporting: measurable.filter((tech) => tech.stalePosition).length,
    // For the Field Trip Dispatcher (src/rovo-actions.js); the page does not
    // draw these yet. Trips under way (who, since when, SLA clocks) and free
    // technicians per region: counts and times, no places.
    underWay: underWayRows(active, statuses),
    freeByRegion: freeByRegion({ technicians: measurable, states, assigned: assignedRows, centres }),
    reachKm: PLAN_SETTINGS.reachKm,
    measuredAt: new Date().toISOString(),
    distanceSource: travelMatrix ? 'road' : 'estimate'
  };
}

/**
 * "Let Rovo decide" (src/rovo-actions.js get-dispatch-brief): for the
 * oldest unassigned visits of one space the viewer may dispatch in, the
 * available technicians (on duty, fresh position, not on the way), up to 15
 * each, measured by road (a road estimate, marked as one, when the map does
 * not answer). With `visitKey` (a run started from
 * the Field Trip panel on that visit) the brief covers that one visit.
 * Returns the brief (lib/rovo-decide.js briefAnswer) or { error }.
 */
export async function loadDecideBrief(spaceId, { visitKey = null } = {}, site) {
  const spaces = await dispatchSpaces(site);
  const chosen = spaces.find((space) => space.id === String(spaceId));
  if (!chosen) return { error: "You can't assign visits in this space any more." };
  const { brief } = await decideFor(chosen.entry, { visitKey }, site);
  return brief;
}

/**
 * The brief and its plan for `space` (an entry of src/spaces.js the viewer
 * may dispatch in). For one visit: that visit is the only row, even when it
 * is already assigned (the plan then offers who else could take it).
 * Cost for one visit: the reads of readSpace with a one-issue search, and
 * one map request for at most DECIDE_SETTINGS.candidates pairs.
 */
async function decideFor(space, { visitKey = null } = {}, site) {
  const { waitingRows, assignedRows, measurable, states, openVisits } = await readSpace(space, { visitKey }, site);
  if (visitKey && !waitingRows.length) {
    return { brief: { error: `${visitKey} can't be assigned now: it is not waiting for a technician in ${space.key}.` }, plan: null };
  }
  const pool = availablePool(measurable, states);
  const centres = space.visit.regions?.centres || [];
  const rows = waitingRows.slice(0, DECIDE_SETTINGS.visitsPerRun);
  // Only the unassigned rows are measured. Who already has a visit waiting
  // comes from the assigned visits alone (waitingForMap), never from the
  // plan's own suggestions.
  const planWith = (travelMatrix) =>
    buildPlan({ waiting: rows, assigned: assignedRows, technicians: pool, states, travelMatrix, centres, plan: decidePlanSettings });
  const points = new Map(rows.map((ticket) => [ticket.key, visitPoint(ticket)]));
  const measuring = measureByRoad(planWith, points, pool, fetchRoadLegs, {
    limit: rows.length,
    onRow: decidePlanSettings.onRow,
    maxRounds: Infinity
  });
  const [{ plan }] = await Promise.all([
    measuring,
    learnTraffic(measuring.then((measured) => measured.travelMatrix), new Date(), site.timeZone)
  ]);

  const brief = briefAnswer({
    space: { key: space.key },
    plan,
    now: Date.now(),
    measuredAt: new Date().toISOString(),
    more: waitingRows.length - rows.length,
    waitingFor: waitingForMap(assignedRows),
    openVisits
  });
  return { brief, plan };
}

/**
 * The Field Trip panel on one visit (manager resolver getVisitDispatch):
 * who could take it, measured by road, with the nearest free technician,
 * for a viewer who may assign visits in its space. { mode: 'none' } for an
 * issue outside a field visit space, a viewer who may not assign there, or
 * a visit that can't be assigned any more (its trip has started): the
 * panel then shows only the trip. Reads Jira as the viewer. `projectId`: the
 * issue's project, from Forge's context.
 * Cost: nothing in any other project; else 1 issue read and 1 permission
 * check together, then decideFor's reads for a visit that can be assigned.
 */
export async function loadVisitDispatch(issueKey, projectId, site) {
  const space = spaceById(projectId, site?.spaces);
  const statuses = dispatchStatuses(space);
  if (!statuses || !ISSUE_KEY.test(issueKey || '')) return { mode: 'none' };
  const [issue, allowed] = await Promise.all([
    getAsUser(route`/rest/api/3/issue/${issueKey}?fields=project,status`, `Loading ${issueKey}`),
    viewerCanDispatch(space)
  ]);
  const { project, status } = issue.fields || {};
  if (!allowed || String(project?.id) !== String(space.id) || !statuses.assignable.includes(String(status?.id))) return { mode: 'none' };

  const { brief, plan } = await decideFor(space, { visitKey: issueKey }, site);
  return visitDispatchAnswer({ space: { id: space.id, key: space.key }, brief, plan });
}

/**
 * The visits with the point each is measured to (lib/dispatch-grid.js
 * visitPoint). A visit under the two-map check has it, or none yet, from its
 * own record; what Jira's Site Coordinates say counts only for the others,
 * and those without any use the geocode of their address (cached, plus a few
 * new ones per load, as on the queue page).
 */
async function placeVisits(visits, spaces) {
  const rows = await withDestinations(visits, spaces);
  const unplaced = rows.filter((ticket) => !ticket.siteCoordinates);
  const placed = new Map((await locateTickets(unplaced, undefined, { spaces })).map((ticket) => [ticket.key, ticket]));
  return rows.map((ticket) => placed.get(ticket.key) || ticket);
}

/**
 * The reads the manager page and a Rovo run share, for one space, as the
 * viewer: waiting and committed visits (placed on the map), the people the
 * viewer may assign, and the technicians on duty with fresh positions and
 * what each is doing.
 */
async function readSpace(space, { visitKey = null } = {}, site) {
  const statuses = dispatchStatuses(space);
  const grid = gridQueries(space);
  // One visit (the Field Trip panel, a one-visit run): read only that one
  // among the visits that may still be assigned, with or without assignee.
  const waitingJql = visitKey
    ? `project = ${Number(space.id)} AND key = ${visitKey} AND status IN (${statuses.assignable.map(Number).join(', ')})`
    : grid.waiting;
  if (visitKey && !ISSUE_KEY.test(visitKey)) throw new Error('Unexpected issue key.');

  const [waitingRead, committedRead, technicians, people] = await Promise.all([
    searchVisits(waitingJql, space, visitKey ? 1 : GRID_LIMITS.waitingRows),
    searchVisits(grid.committed, space, GRID_LIMITS.committedVisits),
    listTechnicianLocations({ projectId: space.id, space, timeZone: site.timeZone }),
    assignablePeople(space)
  ]);
  if (!committedRead.complete) {
    console.warn(`Field Trip page: more than ${GRID_LIMITS.committedVisits} committed visits in ${space.key}; technician states may be incomplete.`);
  }

  const split = splitVisits([...waitingRead.tickets, ...committedRead.tickets], statuses);
  const { active } = split;
  const { waiting, assigned } = visitKey
    ? focusVisit(waitingRead.tickets.find((ticket) => ticket.key === visitKey) || null, split)
    : split;
  // Each technician's open visits, counted only from a complete read.
  const openVisits = openVisitCounts(committedRead.tickets, statuses, committedRead.complete);

  const rows = await placeVisits([...waiting, ...assigned], site.spaces);
  const waitingRows = rows.slice(0, waiting.length);
  const assignedRows = rows.slice(waiting.length);

  // Technicians the app knows who may be assigned here; the plan uses those
  // on duty (a position is only there while they are on duty,
  // lib/technician-status.js).
  const assignable = new Set(people.map((person) => person.accountId));
  const known = technicians.filter((tech) => assignable.has(tech.accountId));
  const onDuty = known.filter((tech) => tech.onDuty);
  // Only recent positions are measured from: someone whose phone stopped
  // reporting is left off the rows (still on duty, still pickable by name).
  const measurable = withFreshPositions(onDuty, Date.now());
  const states = technicianStates(active, statuses);

  return { waitingRead, waitingRows, assignedRows, active, statuses, people, known, onDuty, measurable, states, openVisits };
}

/**
 * How Assign works for this visit right now (lib/dispatch-grid.js
 * planAssign), read as the viewer, with its space. Throws for a key that is
 * not a visit of a field visit space the viewer may dispatch in.
 */
async function assignContext(issueKey, site) {
  if (!ISSUE_KEY.test(issueKey || '')) throw new Error('Unexpected issue key.');

  const issue = await getAsUser(route`/rest/api/3/issue/${issueKey}?fields=project,issuetype,status,assignee`, `Loading ${issueKey}`);
  const space = spaceById(issue.fields?.project?.id, site?.spaces);
  const statuses = dispatchStatuses(space);
  if (!statuses) throw new Error(`${issueKey} is not a field visit.`);
  if (!(await viewerCanDispatch(space))) throw new Error(`You can't assign visits in ${space.key}.`);

  const statusId = String(issue.fields?.status?.id);
  const assignee = issue.fields?.assignee || null;
  if (!statuses.open.includes(statusId) && statusId !== statuses.assigned) return { space, statuses, assignee, plan: planAssign({ statusId, statuses }) };

  const [transitionData, rules] = await Promise.all([
    getAsUser(route`/rest/api/3/issue/${issueKey}/transitions?expand=transitions.fields`, `Reading ${issueKey} transitions`),
    getTransitionRules(space.id, issue.fields?.issuetype?.id)
  ]);
  const transitions = (transitionData.transitions || []).map((transition) => ({
    id: transition.id,
    toStatusId: transition.to?.id ? String(transition.to.id) : null,
    fields: transition.fields || {}
  }));

  // Current values of the screen's fields, so only empty ones are asked for.
  const screenIds = [...new Set(transitions.flatMap((transition) => Object.keys(transition.fields)))];
  const issueFields = screenIds.length
    ? (await getAsUser(route`/rest/api/3/issue/${issueKey}?fields=${screenIds.join(',')}`, `Loading ${issueKey}`)).fields || {}
    : {};

  return { space, statuses, assignee, plan: planAssign({ statusId, statuses, transitions, rules, issueFields }) };
}

/**
 * `values` with Visit Region filled from `region` (the region the page
 * placed the visit in) when the screen asks for it and nothing was chosen.
 */
function withRegion(fields, values, space, region) {
  const regionField = space.visit?.regions?.field;
  const input = values && typeof values === 'object' ? values : {};
  const field = regionField && (fields || []).find((entry) => entry.id === regionField);
  if (!field || input[regionField]) return input;
  const optionId = regionOptionId(field.options, region);
  return optionId ? { ...input, [regionField]: optionId } : input;
}

/**
 * What the page needs to show before Assign: the fields to fill, if any,
 * each with the value it starts with (Visit Region from `region`).
 */
export async function loadAssignForm(issueKey, region, site) {
  const { space, plan } = await assignContext(issueKey, site);
  if (plan.mode !== 'transition') return plan;
  const start = withRegion(plan.fields, {}, space, region);
  return {
    mode: plan.mode,
    fields: plan.fields.map(({ id, name, kind, options }) => ({ id, name, kind, options: options || null, value: start[id] ?? null }))
  };
}

/**
 * Default Jira and storage readers used by `findCurrentTrip` in production.
 * Kept in a small object so unit tests can pass fake readers without needing
 * the Forge runtime.
 */
const defaultTripDeps = {
  readRegisteredTrips,
  readCachedJobs,
  async readIssue(keyOrId) {
    const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/issue/${keyOrId}?fields=project,status,assignee`, {
      headers: { Accept: 'application/json' }
    });
    // A cached visit may have been deleted or may not be visible to this dispatcher.
    if (response.status === 404) return null;
    await ensureOk(response, `Checking ${keyOrId}`);
    return response.json();
  },
  async searchPage({ jql, fields, maxResults, nextPageToken }) {
    return postAsUser(
      route`/rest/api/3/search/jql`,
      { jql, fields, maxResults, ...(nextPageToken ? { nextPageToken } : {}) },
      'Finding visits to recheck'
    );
  }
};

/**
 * Search discovers candidate IDs, not their current status. In particular,
 * Jira can still index a just-started trip as Assigned. Also check visits
 * already known to the technician app in case search omits them entirely.
 * All reads used to confirm a trip run with the dispatcher's permissions.
 *
 * Returns the first matching En Route Jira issue for `accountId` in `space`,
 * or null if the technician is not currently on a trip.
 */
export async function findCurrentTrip(space, statuses, accountId, deps = defaultTripDeps) {
  const checked = new Set();

  async function checkCandidates(keysOrIds) {
    for (const keyOrId of keysOrIds) {
      if (!keyOrId || checked.has(keyOrId)) continue;
      checked.add(keyOrId);
      const issue = await deps.readIssue(keyOrId);
      if (!issue) continue;
      if (
        String(issue.fields?.project?.id) === String(space.id) &&
        String(issue.fields?.status?.id) === statuses.enRoute &&
        issue.fields?.assignee?.accountId === accountId
      ) {
        return issue;
      }
    }
    return null;
  }

  // Start trip registers its issue before transitioning Jira. That key is
  // available even when neither the search index nor the job cache knows
  // about the new assignment. Older trips can still use those fallbacks.
  const registeredTrip = await checkCandidates(await deps.readRegisteredTrips(space.id, accountId));
  if (registeredTrip) return registeredTrip;

  const cached = await deps.readCachedJobs(accountId);
  const knownTrip = await checkCandidates(
    (cached || []).filter((job) => String(job.projectId) === String(space.id)).map((job) => job.key).filter(Boolean)
  );
  if (knownTrip) return knownTrip;

  const jql = `project = ${Number(space.id)} AND status IN (${Number(statuses.assigned)}, ${Number(statuses.enRoute)}) AND assignee = "${accountId}"`;
  let nextPageToken;
  do {
    // Jira's /rest/api/3/search/jql returns only `id` when `fields` is empty.
    // Request `key` explicitly so keys deduplicate cleanly against `cached`,
    // and fall back to `id` in case any response omits `key`.
    const page = await deps.searchPage({
      jql,
      fields: ['key'],
      maxResults: MAX_TICKETS,
      nextPageToken
    });
    const candidates = (page?.issues || []).map((issue) => issue.key || issue.id).filter(Boolean);
    const trip = await checkCandidates(candidates);
    if (trip) return trip;
    nextPageToken = page?.isLast ? undefined : page?.nextPageToken;
  } while (nextPageToken);
  return null;
}

/**
 * Why the page's view of a visit no longer holds, or null when it does,
 * checked right before the write. There is no way back from Assigned to
 * Open, so an assignment made over someone else's can't be undone in the
 * workflow: it must not happen.
 *   expectedAssignee  who the page showed as the assignee (null: nobody).
 *                     Someone else assigned in the meantime stops it.
 *   fromPlan          a suggestion from the page's "Assign all", made when
 *                     the page loaded: also stopped when the technician got
 *                     another visit waiting or logged off since.
 * A stop changes nothing; the page shows why and reloads the plan.
 * Cost: 1 issue read as the viewer; with fromPlan also 1 search and 1
 * storage read, in parallel. Widget choices (`notOnTrip`) also recheck trip candidates.
 */
async function changedSince(issueKey, accountId, { space, statuses }, { expectedAssignee, fromPlan, notOnTrip }) {
  const [now, held, duty, trip] = await Promise.all([
    getAsUser(route`/rest/api/3/issue/${issueKey}?fields=assignee`, `Loading ${issueKey}`),
    fromPlan
      ? postAsUser(
          route`/rest/api/3/search/jql`,
          {
            jql: `project = ${Number(space.id)} AND status = ${Number(statuses.assigned)} AND assignee = "${accountId}" AND key != ${issueKey}`,
            maxResults: 1,
            fields: ['assignee']
          },
          'Checking the technician'
        )
      : null,
    fromPlan ? getDuty(accountId) : null,
    notOnTrip ? findCurrentTrip(space, statuses, accountId) : null
  ]);

  const current = now.fields?.assignee || null;
  if (expectedAssignee !== undefined && (current?.accountId || null) !== (expectedAssignee || null)) {
    return current
      ? `${issueKey} was assigned to ${current.displayName || 'someone'} in the meantime. Nothing changed.`
      : `${issueKey} was unassigned in the meantime. Nothing changed.`;
  }
  if (trip) return tripRefusal(trip.fields?.assignee?.displayName, trip.key);
  const other = held?.issues?.[0];
  if (other) {
    return `${other.fields?.assignee?.displayName || 'The technician'} already has ${other.key} waiting. ${issueKey} was not assigned.`;
  }
  if (fromPlan && duty?.onDuty !== true) return `The suggested technician is not on duty any more. ${issueKey} was not assigned.`;
  return null;
}

/**
 * Assign the visit to `accountId` as the viewer: run the space's "Assign
 * technician" transition while it is Open (with the screen fields the page
 * sent, and Visit Region from `region` when none was chosen), or change the
 * assignee while it is Assigned. Jira checks every permission and
 * validator; its refusal is passed back word for word.
 * "Assign all" (`fromPlan`) and the Dispatcher (`withoutForm`) show nobody
 * the screen's fields. In a space with no region centres (every space Set up
 * makes) nothing says which region a visit is in, so they send All areas,
 * when the field has it. On the page's own form the person picks.
 * The page sends `expectedAssignee` (who it showed, null for nobody) and,
 * for "Assign all", `fromPlan`: changedSince checks them right before the
 * write, so a stale page never replaces someone's assignment. Without
 * either (a Rovo action), the assignment is made as asked.
 * Returns { ok: true } or { ok: false, error }.
 */
export async function assignVisit(issueKey, accountId, values, region, { fromPlan = false, expectedAssignee, notOnTrip = false, withoutForm = false } = {}, site) {
  if (!ACCOUNT_ID.test(accountId || '')) return { ok: false, error: 'Unexpected technician.' };

  const context = await assignContext(issueKey, site);
  const { space, plan } = context;
  if (plan.mode === 'blocked') return { ok: false, error: plan.error };

  // Last, right before the write: has the visit or the technician changed
  // since the page showed them?
  if (fromPlan || notOnTrip || expectedAssignee !== undefined) {
    const changed = await changedSince(issueKey, accountId, context, {
      expectedAssignee: fromPlan ? null : expectedAssignee,
      fromPlan,
      notOnTrip
    });
    if (changed) return { ok: false, error: changed };
  }

  let response;
  try {
    if (plan.mode === 'reassign') {
      response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/issue/${issueKey}/assignee`, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ accountId })
      });
    } else {
      // Only the fields the plan asked for are taken from the page.
      const hasNoRegions = !space.visit?.regions?.centres?.length;
      const placed = region || ((fromPlan || withoutForm) && hasNoRegions ? ALL_AREAS : null);
      const built = buildTransitionFields(plan.fields, withRegion(plan.fields, values, space, placed));
      if (!built.ok) return { ok: false, error: built.error };
      response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/issue/${issueKey}/transitions`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ transition: { id: plan.transitionId }, fields: { ...built.fields, assignee: { accountId } } })
      });
    }
  } catch (error) {
    if (error instanceof NeedsAuthenticationError) throw error;
    return { ok: false, error: error?.message || 'Assigning could not reach Jira in time.' };
  }

  if (response.ok) return { ok: true };
  const names = Object.fromEntries((plan.fields || []).map((field) => [field.id, field.name]));
  const error = jiraErrorText(await response.text(), { assignee: 'Assignee', ...names });
  return { ok: false, error: error || `Jira refused the assignment (${response.status}).` };
}
