// The manager page's plan (Jira global page "Field Trip"). For every visit
// waiting for a technician the app proposes one: the nearest technician on
// duty who has no other visit waiting for them (a free one before one still
// busy on a visit), the longest-waiting visit choosing first, so nobody is
// suggested twice. The manager assigns the
// whole plan in one click, or any one technician instead; a visit with
// nobody within reach is left to the manager ("needs you").
//
// Each row shows its nearest technicians, nearest first, as numbers (road
// km from their live position to the site): the page stays the same with 6
// technicians on duty or 600. Visits already assigned whose trip has not
// started are listed too, so a nearer technician shows before Start trip.
//
// Everything a space needs (status ids, field ids, regions) comes from its
// entry in src/spaces.js, so a new field visit space needs no code here.
//
// No Forge imports: unit tested with plain Node.

import { ROUTE_SETTINGS } from '../config.js';
import { haversineKm, isValidCoordinate, roundTravel, travelBetween } from './distance.js';
import { pairKey } from './ola-maps.js';
import { describeScreenFields } from './transition-screen.js';
import { jqlField } from './tickets.js';

/**
 * The statuses the dispatch view works with, read from a space's visit
 * setup, or null for a space without one.
 *   open         assignable statuses before anyone is assigned (Open)
 *   assignable   statuses where the assignee may still change
 *   assigned     the status "Assign technician" moves a visit to
 *   enRoute      after Start trip       inProgress   after End trip
 *   visitComplete, closed   the targets of Complete visit and Close
 */
export function dispatchStatuses(space) {
  const visit = space?.visit;
  if (!visit?.trips?.start || !visit?.trips?.end) return null;

  const stageTarget = (stage) => Object.keys(visit.stages || {}).find((id) => visit.stages[id] === stage) ?? null;
  const assignable = (visit.assignableStatuses || []).map(String);
  const assigned = String(visit.trips.start.fromStatus);

  return {
    open: assignable.filter((id) => id !== assigned),
    assignable,
    assigned,
    enRoute: String(visit.trips.start.toStatus),
    inProgress: String(visit.trips.end.toStatus),
    visitComplete: stageTarget('complete'),
    closed: stageTarget('close'),
  };
}

/** "1, 10842" from status ids, numbers only (they go into JQL). */
const idList = (ids) => ids.map(Number).filter(Number.isInteger).join(', ');

/**
 * The status counts across the top of the page, each with the JQL that
 * lists those visits in Jira (the count opens it). Counts are of visits as
 * they are now, except Closed, which counts today's.
 */
export function countQueries(space) {
  const statuses = dispatchStatuses(space);
  if (!statuses) return [];
  const project = `project = ${Number(space.id)}`;
  const queries = [
    { id: 'unassigned', label: 'Unassigned', jql: `${project} AND status IN (${idList(statuses.assignable)}) AND assignee IS EMPTY` },
    { id: 'assigned', label: 'Assigned', jql: `${project} AND status = ${Number(statuses.assigned)} AND assignee IS NOT EMPTY` },
    { id: 'enRoute', label: 'En route', jql: `${project} AND status = ${Number(statuses.enRoute)}` },
    { id: 'inProgress', label: 'In progress', jql: `${project} AND status = ${Number(statuses.inProgress)}` },
  ];
  if (statuses.visitComplete) {
    queries.push({ id: 'visitComplete', label: 'Visit complete', jql: `${project} AND status = ${Number(statuses.visitComplete)}` });
  }
  if (statuses.closed) {
    queries.push({ id: 'closed', label: 'Closed today', jql: `${project} AND status = ${Number(statuses.closed)} AND resolved >= startOfDay()` });
  }
  return queries.map((query) => ({ ...query, jql: `${query.jql} ORDER BY created ASC` }));
}

/** Days of closed visits the rating average covers. */
export const RATING_DAYS = 7;

/**
 * JQL for the visits whose Customer Rating makes the average: closed in the
 * last RATING_DAYS days with a rating. Null when the space has no rating
 * field or no closed status.
 */
export function ratingJql(space) {
  const statuses = dispatchStatuses(space);
  const ratingField = space?.visit?.fields?.customerRating;
  if (!statuses?.closed || !ratingField) return null;
  return (
    `project = ${Number(space.id)} AND status = ${Number(statuses.closed)} ` +
    `AND resolved >= -${RATING_DAYS}d AND ${jqlField(ratingField)} IS NOT EMPTY ORDER BY resolved DESC`
  );
}

/**
 * Average Customer Rating of `issues` (raw Jira issues), to one decimal:
 * { average, count }, or { average: null, count: 0 } when none has a
 * rating. The rating is a select whose option starts with its number
 * ("5", "4 - Good"); anything else is skipped.
 */
export function averageRating(issues, ratingField) {
  const ratings = (issues || [])
    .map((issue) => {
      const option = issue?.fields?.[ratingField];
      const text = typeof option === 'string' ? option : option?.value;
      const match = /^\s*([1-5])\b/.exec(String(text ?? ''));
      return match ? Number(match[1]) : null;
    })
    .filter((rating) => rating !== null);

  if (!ratings.length) return { average: null, count: 0 };
  const sum = ratings.reduce((total, rating) => total + rating, 0);
  return { average: Math.round((sum / ratings.length) * 10) / 10, count: ratings.length };
}

/**
 * How many visits the grid reads:
 *   waitingRows       waiting visits shown as rows, oldest first. More than
 *                     this are left off the page, which says so (the
 *                     Unassigned count has them all).
 *   committedVisits   assigned and under-way visits, read in full (they say
 *                     who already has a visit and who is on the way or on
 *                     site, so a partial read would suggest busy people).
 *                     Bounded by the team, not the backlog; this is only a
 *                     safety stop, and reaching it is logged.
 */
export const GRID_LIMITS = { waitingRows: 100, committedVisits: 2000 };

/**
 * The two searches the grid needs, oldest first, or null for a space with
 * no visit setup:
 *   waiting     no technician, in a status where one may be assigned (rows)
 *   committed   a technician set: Assigned (rows, and who already holds a
 *               visit), En Route and In Progress (what each one is doing)
 * Kept apart so a long backlog of waiting visits can never push the
 * committed ones out of the read.
 */
export function gridQueries(space) {
  const statuses = dispatchStatuses(space);
  if (!statuses) return null;
  const project = `project = ${Number(space.id)}`;
  const committed = [statuses.assigned, statuses.enRoute, statuses.inProgress];
  return {
    waiting: `${project} AND status IN (${idList(statuses.assignable)}) AND assignee IS EMPTY ORDER BY created ASC`,
    committed: `${project} AND status IN (${idList(committed)}) AND assignee IS NOT EMPTY ORDER BY created ASC`
  };
}

/**
 * Sort visits (tickets from lib/tickets.js toTicket) into
 *   waiting   no technician yet, assignee may be set   (rows, top)
 *   assigned  technician set, trip not started         (rows, below)
 *   active    trip started: En Route or In Progress    (technician state)
 */
export function splitVisits(tickets, statuses) {
  const waiting = [];
  const assigned = [];
  const active = [];

  for (const ticket of tickets || []) {
    const statusId = String(ticket.statusId);
    const hasTechnician = Boolean(ticket.assignee?.accountId);

    if (!hasTechnician && statuses.assignable.includes(statusId)) waiting.push(ticket);
    else if (hasTechnician && statusId === statuses.assigned) assigned.push(ticket);
    else if (hasTechnician && (statusId === statuses.enRoute || statusId === statuses.inProgress)) active.push(ticket);
  }

  return { waiting, assigned, active };
}

/**
 * What each technician is doing, from Jira: on site ('site', In Progress)
 * wins over on the way ('road', En Route). Map accountId → { kind, key }.
 * A technician with neither is free.
 */
export function technicianStates(active, statuses) {
  const states = new Map();
  for (const ticket of active || []) {
    const accountId = ticket.assignee?.accountId;
    if (!accountId) continue;
    const kind = String(ticket.statusId) === statuses.inProgress ? 'site' : 'road';
    const current = states.get(accountId);
    if (!current || (current.kind === 'road' && kind === 'site')) states.set(accountId, { kind, key: ticket.key });
  }
  return states;
}

/**
 * The Field Trip panel and a one-visit Rovo run plan for one visit only:
 * `target` (the visit read by its key, or null when it is not there or can
 * no longer be assigned) becomes the only row, whether it is waiting or
 * already assigned (then the plan offers someone else), and leaves the
 * assigned list so it does not make its own assignee busy.
 */
export function focusVisit(target, { waiting, assigned }) {
  return {
    waiting: target ? [target] : [],
    assigned: (assigned || []).filter((ticket) => ticket.key !== target?.key)
  };
}

/**
 * Each technician's open visits, a fact shown next to their name (never
 * blended into the order): visits assigned to them that are Assigned, En
 * Route or In Progress. Map accountId → count; nobody with none is in it.
 * `tickets` are the committed search's (gridQueries). Null when that read
 * was cut short (`complete` false) or the space has no visit setup, so a
 * count is never shown wrong.
 */
export function openVisitCounts(tickets, statuses, complete) {
  if (!complete || !statuses) return null;
  const open = new Set([statuses.assigned, statuses.enRoute, statuses.inProgress]);
  const counts = new Map();
  for (const ticket of tickets || []) {
    const accountId = ticket?.assignee?.accountId;
    if (!accountId || !open.has(String(ticket.statusId))) continue;
    counts.set(accountId, (counts.get(accountId) || 0) + 1);
  }
  return counts;
}

/**
 * The point distances are measured to: the visit's Site Coordinates when the
 * app has written them, else the cached geocode of its address (unassigned
 * visits get Site Coordinates only once they have a technician). Null when
 * neither is usable. On a visit under the two-map check both are its
 * projected pin (lib/visit-destination.js withDestination), or both null.
 */
export function visitPoint(ticket) {
  const site = ticket?.siteCoordinates;
  if (site && isValidCoordinate(site.latitude, site.longitude)) return { latitude: site.latitude, longitude: site.longitude };
  if (isValidCoordinate(ticket?.latitude, ticket?.longitude)) return { latitude: ticket.latitude, longitude: ticket.longitude };
  return null;
}

/**
 * How the plan is made:
 *   shown     technicians listed per visit, nearest first (the first three
 *             are on the row, the rest behind its "more" button)
 *   reachKm   nobody farther than this is suggested: the visit needs the
 *             manager. A placeholder until Harsha sets it.
 *   positionMaxAgeMinutes
 *             a position older than this is not measured from: the phone
 *             has stopped reporting, so where the technician is now is not
 *             known. The technician app sends every 2 minutes while moving
 *             and every 10 standing still (src/technician-page.js), so this
 *             is two missed still-uploads. A placeholder until Harsha sets it.
 *   roadRounds  at most this many road rounds per load (see
 *             src/dispatch.js): each measures the technicians who have come
 *             onto a row on an estimate
 */
export const PLAN_SETTINGS = { shown: 8, onRow: 3, reachKm: 50, positionMaxAgeMinutes: 20, roadRounds: 3 };

/**
 * `technicians` with every position older than `maxAgeMinutes` (by its
 * recordedAt) taken away, so nobody is measured from where they were hours
 * ago. Not where a trip ended or the day was started: those are where they
 * were last, however long ago, and the row says when.
 * Each keeps `seenAt`, the time of the position used (null when none).
 * A recordedAt in the future (a phone clock ahead) counts as now.
 */
export function withFreshPositions(technicians, now = Date.now(), maxAgeMinutes = PLAN_SETTINGS.positionMaxAgeMinutes) {
  return (technicians || []).map((tech) => {
    const at = Date.parse(tech.recordedAt || '');
    const fresh = isValidCoordinate(tech.latitude, tech.longitude) && Number.isFinite(at) && (['site', 'day'].includes(tech.positionKind) || now - at <= maxAgeMinutes * 60000);
    return fresh
      ? { ...tech, seenAt: tech.recordedAt }
      : { ...tech, latitude: null, longitude: null, seenAt: null, stalePosition: isValidCoordinate(tech.latitude, tech.longitude) };
  });
}

/**
 * The region of a point: the name of the nearest centre in `centres`
 * ([{ name, latitude, longitude }], src/spaces.js visit.regions), or null.
 */
export function regionFor(point, centres) {
  if (!point || !isValidCoordinate(point.latitude, point.longitude)) return null;
  let best = null;
  for (const centre of centres || []) {
    if (!isValidCoordinate(centre.latitude, centre.longitude)) continue;
    const km = haversineKm(point, centre);
    if (!best || km < best.km) best = { name: centre.name, km };
  }
  return best ? best.name : null;
}

/**
 * The option id of the Visit Region choice named `region` among a screen
 * field's options ([{ id, label }]), or null. Names match case-blind.
 */
export function regionOptionId(options, region) {
  const wanted = String(region ?? '').trim().toLowerCase();
  if (!wanted) return null;
  const option = (options || []).find((entry) => String(entry.label ?? '').trim().toLowerCase() === wanted);
  return option ? option.id : null;
}

/**
 * Technicians on duty ranked for one point, nearest first. A technician
 * measured by road ranks by that road distance; one not measured
 * ranks by the straight line, the shortest their road could be. So nobody
 * measured is put ahead of someone who might be nearer: an estimate that
 * could win comes first and is measured in the next round (roadPairs), and
 * one that can't win stays behind. Shown distances stay the road distance
 * or the road estimate (marked as one). Ties: measured first. A technician
 * with no road to the point (`noRoad`) can't drive there: not ranked.
 */
function rankFor(point, technicians, travelMatrix, settings) {
  return technicians
    .filter((tech) => isValidCoordinate(tech.latitude, tech.longitude) && !travelMatrix?.get(pairKey(tech, point))?.noRoad)
    .map((tech) => {
      const travel = travelBetween(tech, point, settings, travelMatrix);
      const rounded = roundTravel(travel);
      const rankKm = travel.byRoad ? travel.distanceKm : haversineKm(tech, point);
      const roadSource = travelMatrix?.get(pairKey(tech, point))?.source || null;
      return { tech, rankKm, km: rounded.distanceKm, minutes: rounded.travelMinutes, byRoad: travel.byRoad, roadSource };
    })
    .sort(
      (a, b) =>
        a.rankKm - b.rankKm ||
        Number(b.byRoad) - Number(a.byRoad) ||
        String(a.tech.accountId).localeCompare(String(b.tech.accountId))
    );
}

/** Keep `pinned` among the first `onRow` of `ranked`, order otherwise kept. */
function pinOnRow(ranked, pinnedId, onRow) {
  if (!pinnedId) return ranked;
  const index = ranked.findIndex((entry) => entry.tech.accountId === pinnedId);
  if (index < onRow) return ranked;
  const pinned = ranked[index];
  const rest = ranked.filter((_, at) => at !== index);
  return [...rest.slice(0, onRow - 1), pinned, ...rest.slice(onRow - 1)];
}

/**
 * The plan the page draws. Positions never leave the server: the page gets
 * distances, times and states only.
 *   waiting, assigned   visits (splitVisits), each optionally with
 *                       `region`, its Visit Region value in Jira
 *   technicians         on-duty technicians who may be assigned, with their
 *                       live position ({ accountId, displayName, latitude,
 *                       longitude })
 *   states              technicianStates(...)
 *   travelMatrix        road legs (lib/road-route.js createLegLookup)
 *   centres             the space's region centres, or none
 * Returns { waiting, assigned }, rows of
 *   { key, summary, address, created, slas, region, located, assignee,
 *     suggested, needs, options, pinNote }
 *   pinNote    on a visit under the two-map check whose pin is not exact:
 *              { text, fix, isWarning } (lib/pin-text.js dispatcherText)
 *   suggested  accountId the plan proposes, or null
 *   needs      why the plan leaves the visit to the manager, or null:
 *              'location' no site location, 'nobody' nobody on duty
 *              with a recent position,
 *              'far' nobody within reach, 'busy' everyone within reach
 *              already has a visit
 *   options    the nearest technicians, nearest first, at most
 *              plan.shown: { accountId, displayName, km, minutes, byRoad,
 *              state, busyWith, mine }, with `fromApproximate` when they
 *              are measured from the approximate pin of the visit they
 *              ended last, and `roadSource` when a service other than Ola
 *              Maps measured the road. The suggested technician (waiting
 *              rows) or the assignee (assigned rows) is always among the
 *              first plan.onRow. busyWith is the other visit already waiting
 *              for that technician (assigned, or suggested by this plan).
 */
export function buildPlan({
  waiting = [],
  assigned = [],
  technicians = [],
  states = new Map(),
  travelMatrix = null,
  centres = [],
  settings = ROUTE_SETTINGS,
  plan = PLAN_SETTINGS
}) {
  // Who already has a visit waiting for them: assigned ones first (their
  // oldest), then this plan's suggestions.
  const holds = new Map();
  for (const ticket of assigned) {
    const accountId = ticket.assignee?.accountId;
    if (accountId && !holds.has(accountId)) holds.set(accountId, ticket.key);
  }

  const prepare = (ticket) => {
    const point = visitPoint(ticket);
    return { ticket, point, ranked: point ? rankFor(point, technicians, travelMatrix, settings) : [], suggested: null, needs: null };
  };
  // Someone has a position, even if no road leads from it to a site.
  const located = technicians.some((tech) => isValidCoordinate(tech.latitude, tech.longitude));
  const waitingRows = waiting.map(prepare);
  const assignedRows = assigned.map(prepare);

  // The longest-waiting visit chooses first (rows come oldest first). A free
  // technician within reach is suggested before one still on a trip or on
  // site, who would come only after finishing.
  const pickable = (entry) => entry.km <= plan.reachKm && !holds.has(entry.tech.accountId);
  const free = (entry) => !states.has(entry.tech.accountId);
  for (const row of waitingRows) {
    if (!row.point) row.needs = 'location';
    else if (!row.ranked.length) row.needs = located ? 'far' : 'nobody';
    else {
      const pick = row.ranked.find((entry) => pickable(entry) && free(entry)) || row.ranked.find(pickable);
      if (!pick) row.needs = row.ranked[0].km > plan.reachKm ? 'far' : 'busy';
      else {
        row.suggested = pick.tech.accountId;
        holds.set(pick.tech.accountId, row.ticket.key);
      }
    }
  }

  const toRow = ({ ticket, point, ranked, suggested, needs }) => {
    const assigneeId = ticket.assignee?.accountId || null;
    const listed = pinOnRow(ranked, suggested || assigneeId, plan.onRow).slice(0, plan.shown);
    return {
      key: ticket.key,
      summary: ticket.summary,
      address: ticket.address || null,
      created: ticket.created || null,
      // SLA clocks (lib/sla.js): the page marks a visit whose clock has run
      // out or is about to.
      slas: ticket.slas || [],
      region: ticket.region || regionFor(point, centres),
      located: Boolean(point),
      ...(ticket.pinNote && ticket.sitePrecision !== 'exact' ? { pinNote: ticket.pinNote } : {}),
      assignee: ticket.assignee ? { accountId: ticket.assignee.accountId, displayName: ticket.assignee.displayName } : null,
      suggested,
      needs,
      options: listed.map(({ tech, km, minutes, byRoad, roadSource }) => {
        const held = holds.get(tech.accountId);
        return {
          accountId: tech.accountId,
          displayName: tech.displayName || 'Technician',
          km,
          minutes,
          byRoad,
          // When the position measured from was taken (withFreshPositions).
          seenAt: tech.seenAt || null,
          state: states.get(tech.accountId) || null,
          busyWith: held && held !== ticket.key ? held : null,
          mine: tech.accountId === assigneeId,
          ...(tech.positionApproximate ? { fromApproximate: true } : {}),
          ...(roadSource ? { roadSource } : {})
        };
      })
    };
  };

  return { waiting: waitingRows.map(toRow), assigned: assignedRows.map(toRow) };
}

/**
 * The road legs still worth measuring: from each technician on a
 * row of `plan` who is there on an estimate (not yet measured by road) to
 * that row's visit, for the first `limit` rows (waiting ones first).
 * src/dispatch.js asks for these, makes the plan again and repeats until
 * none are left: then everyone on those rows is measured by road, and
 * nobody off the row can be nearer (their straight line, the shortest
 * their road could be, is longer; see rankFor). `points` maps a visit key
 * to its point (visitPoint), `technicians` are the ones the plan used.
 * Returns [{ from, to }] for lib/road-route.js createLegLookup.
 */
export function roadPairs(plan, points, technicians, { limit = 25, onRow = PLAN_SETTINGS.onRow } = {}) {
  const byId = new Map(technicians.map((tech) => [tech.accountId, tech]));
  const pairs = [];
  for (const row of [...plan.waiting, ...plan.assigned].slice(0, limit)) {
    const to = points.get(row.key);
    if (!to) continue;
    for (const option of row.options.slice(0, onRow)) {
      if (option.byRoad) continue;
      const from = byId.get(option.accountId);
      if (from) pairs.push({ from, to });
    }
  }
  return pairs;
}

/**
 * Re-rank after each batch of road legs: measured distances can move new
 * technicians onto a row. The grid keeps its round budget; Decide can run
 * until the rows are measured. In that mode each round must add a leg from
 * the finite set of technician-to-visit pairs or the loop stops.
 */
export async function measureByRoad(planWith, points, technicians, fetchLegs, {
  limit, onRow, maxRounds = PLAN_SETTINGS.roadRounds
} = {}) {
  let travelMatrix = null;
  let plan = planWith(null);
  for (let round = 0; round < maxRounds; round += 1) {
    const pairs = roadPairs(plan, points, technicians, { limit, onRow });
    if (!pairs.length) break;
    const legs = await fetchLegs(pairs);
    if (!legs) break;
    const combined = new Map([...(travelMatrix || []), ...legs]);
    if (maxRounds === Infinity && combined.size === (travelMatrix?.size ?? 0)) break;
    travelMatrix = combined;
    plan = planWith(travelMatrix);
  }
  return { plan, travelMatrix };
}

/**
 * The team at a glance, for the "technicians free" count: of the
 * technicians the app knows who may be assigned in this space, how many are
 *   free       on duty, no trip under way, no visit waiting for them
 *   assigned   on duty with a visit assigned, trip not started
 *   enRoute    on the way to a visit (En Route)
 *   onSite     at a visit (In Progress)
 *   offDuty    not on duty
 * `known` and `onDuty` are lists of { accountId }; `assigned` the assigned
 * visits (splitVisits).
 */
export function teamSummary({ known = [], onDuty = [], states = new Map(), assigned = [] }) {
  const waitingFor = new Set(assigned.map((ticket) => ticket.assignee?.accountId).filter(Boolean));
  const summary = { total: known.length, free: 0, assigned: 0, enRoute: 0, onSite: 0, offDuty: 0 };
  const onDutyIds = new Set(onDuty.map((tech) => tech.accountId));

  for (const tech of known) {
    const state = states.get(tech.accountId);
    if (state?.kind === 'site') summary.onSite += 1;
    else if (state?.kind === 'road') summary.enRoute += 1;
    else if (!onDutyIds.has(tech.accountId)) summary.offDuty += 1;
    else if (waitingFor.has(tech.accountId)) summary.assigned += 1;
    else summary.free += 1;
  }
  return summary;
}

/**
 * Trips under way (splitVisits active), oldest Start trip first, for the
 * Dispatcher's "what needs me now" (src/rovo-actions.js): who, on the way or
 * on site, since when, the visit's SLA clocks and region. No place.
 */
export function underWayRows(active, statuses) {
  return (active || [])
    .map((ticket) => ({
      key: ticket.key,
      summary: ticket.summary || null,
      technician: ticket.assignee?.displayName || null,
      accountId: ticket.assignee?.accountId || null,
      kind: String(ticket.statusId) === statuses.inProgress ? 'site' : 'road',
      tripStartedAt: ticket.tripStartedAt || null,
      region: ticket.region || null,
      slas: ticket.slas || []
    }))
    .sort((a, b) => {
      const at = (row) => Date.parse(row.tripStartedAt || '') || Infinity;
      return at(a) - at(b) || a.key.localeCompare(b.key);
    });
}

/**
 * Free technicians per region, for "are we short anywhere": on duty, no
 * trip under way, no assigned visit waiting for them, placed in the region
 * of the centre nearest to where they are now (regionFor).
 *   technicians   on duty, positions already checked (withFreshPositions)
 *   states        technicianStates(...)
 *   assigned      assigned visits (splitVisits)
 *   centres       the space's region centres (src/spaces.js)
 * Returns { regions: [{ region, free }] in the space's order,
 * positionUnknown: free technicians whose phone has not reported lately }.
 * Counts only: no position leaves this function.
 */
export function freeByRegion({ technicians = [], states = new Map(), assigned = [], centres = [] }) {
  if (!centres.length) return { regions: [], positionUnknown: 0 };
  const waitingFor = new Set(assigned.map((ticket) => ticket.assignee?.accountId).filter(Boolean));
  const counts = new Map(centres.map((centre) => [centre.name, 0]));
  let positionUnknown = 0;

  for (const tech of technicians) {
    if (states.has(tech.accountId) || waitingFor.has(tech.accountId)) continue;
    const region = regionFor(tech, centres);
    if (region === null) positionUnknown += 1;
    else counts.set(region, counts.get(region) + 1);
  }
  return { regions: [...counts].map(([region, free]) => ({ region, free })), positionUnknown };
}

/**
 * How Assign works for one visit, from what Jira says about it now:
 *   statusId      the visit's status
 *   transitions   its transitions as the manager sees them
 *                 ([{ id, toStatusId, fields }], fields from
 *                 ?expand=transitions.fields)
 *   rules         lib/transition-screen.js workflowRulesFrom(...) output
 *   issueFields   the visit's current values of the screen's fields
 * Returns one of
 *   { mode: 'transition', transitionId, fields }  run "Assign technician";
 *       fields = the screen's required fields that are still empty (besides
 *       the assignee), so the page asks only for those
 *   { mode: 'reassign' }   already Assigned: change the assignee only
 *   { mode: 'blocked', error }   cannot be assigned from here
 */
export function planAssign({ statusId, statuses, transitions = [], rules = {}, issueFields = {} }) {
  const status = String(statusId);
  const assigned = status === statuses.assigned;
  if (!assigned && !statuses.open.includes(status)) {
    return { mode: 'blocked', error: 'The trip has started, so the technician can no longer change.' };
  }

  // Open: "Assign technician". Assigned: the workflow's own transition back
  // to Assigned ("Reassign technician", FV 10 Dec), with its screen and
  // checks; a space whose workflow has none only changes the assignee.
  const transition = transitions.find((entry) => String(entry.toStatusId) === statuses.assigned);
  if (!transition) return assigned ? { mode: 'reassign' } : { mode: 'blocked', error: 'Jira does not let you assign this visit.' };

  const screen = describeScreenFields(transition.fields, rules[transition.id]?.requiredFields || [], issueFields);
  const empty = (field) => field.value === null || (Array.isArray(field.value) && field.value.length === 0);
  const needed = screen.filter((field) => field.id !== 'assignee' && field.kind !== 'attachment' && field.required && empty(field));

  const unsupported = needed.filter((field) => field.kind === 'unsupported');
  if (unsupported.length) {
    return { mode: 'blocked', error: `Fill in ${unsupported.map((field) => field.name).join(', ')} in Jira first.` };
  }

  return { mode: 'transition', transitionId: String(transition.id), fields: needed };
}

/**
 * Assign's refusal when the technician picked has meanwhile started a trip
 * (En Route) to `otherKey`: the manager picks someone else.
 */
export function tripRefusal(name, otherKey) {
  return `${name || 'The technician'} just started a trip to ${otherKey}. Pick another.`;
}
