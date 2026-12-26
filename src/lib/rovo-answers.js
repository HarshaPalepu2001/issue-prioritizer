// What Field Trip's Rovo actions hand to Rovo (the app's own agents, Field
// Trip Dispatcher and Field Trip Auditor). Facts made by code: Rovo explains
// and recommends from them, and never works out its own distances, times or
// counts (docs/manager-screen-design.md).
//
// Never a coordinate. Technicians' positions stay on the server (the
// manager page gets distances and times only, src/dispatch.js), and a Rovo
// chat is kept outside the app. Trip readings go out as times, GPS accuracy
// and distance to the site.
//
// No Forge imports: unit tested with plain Node.

import { adfToText } from './adf.js';
import { clockTime } from './clock-time.js';
import { REPORT_FIELDS } from './settings-check.js';
import { summarizeSla } from './sla.js';
import { localDate } from './technician-status.js';
import { jqlField } from './tickets.js';
import { isSameMoment, isTripOf, tripDestination } from './trip-snapshot.js';
import { attachmentFacts, changeFacts, commentFacts, formFacts, otherFields, slaClockFacts } from './visit-evidence.js';
import { visitExceptions } from './visit-exceptions.js';
import { isTime, reachedFields } from './visit-stages.js';
import { navigationTarget } from './visit-destination.js';
import { metresBetween, timeOf } from './visit-rules.js';
import { PIN_ARRIVAL_RADIUS_M } from '../field-visit-config.js';

export const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * The visit key from the action's input ("fv-23" is accepted), else the
 * ticket Rovo was opened on (payload.context.jira.issueKey), else null.
 */
export function issueKeyFrom(payload) {
  const typed = String(payload?.issueKey ?? '').trim().toUpperCase();
  if (ISSUE_KEY.test(typed)) return typed;
  const fromTicket = payload?.context?.jira?.issueKey;
  return typeof fromTicket === 'string' && ISSUE_KEY.test(fromTicket) ? fromTicket : null;
}

/** "free", "on the way to FV-17", "on site at FV-12" (technicianStates). */
export function stateText(state) {
  if (state?.kind === 'road') return `on the way to ${state.key}`;
  if (state?.kind === 'site') return `on site at ${state.key}`;
  return 'free';
}

// Ola Maps' times are for the traffic now; another service's are not.
const byRoadText = (source) => (source ? `${source} road route without live traffic, asked just now` : 'Ola Maps road route, asked just now');

/** How a distance on the grid was measured (buildPlan option), and from what when that is not where they are. */
export function measuredByText({ byRoad, fromApproximate, roadSource }) {
  return `${byRoad ? byRoadText(roadSource) : 'road estimate'}${fromApproximate ? ', from the approximate pin of their last visit' : ''}`;
}

/**
 * Why the plan leaves a visit to the manager (buildPlan row.needs).
 * `pinNote`: the row's, when the visit is under the two-map check.
 */
export function needsText(needs, reachKm, pinNote = null) {
  switch (needs) {
    case 'location':
      return pinNote ? [pinNote.text, pinNote.fix].filter(Boolean).join(' ') : 'The site has no location yet, so there are no distances.';
    case 'nobody':
      return 'Nobody is on duty with a recent position.';
    case 'far':
      return `Nobody on duty is within ${reachKm} km.`;
    case 'busy':
      return 'Everyone within reach already has a visit waiting for them.';
    default:
      return null;
  }
}

/**
 * The Dispatcher's answer for one visit, from the manager page's grid
 * (src/dispatch.js loadDispatchGrid): the same rows and numbers the page
 * shows. Null when the visit is not one of the grid's rows (not waiting for
 * a technician, or its trip has started).
 */
export function candidatesAnswer(grid, issueKey) {
  const rows = [
    ...(grid?.plan?.waiting || []).map((row) => ({ row, waiting: true })),
    ...(grid?.plan?.assigned || []).map((row) => ({ row, waiting: false }))
  ];
  const found = rows.find(({ row }) => row.key === issueKey);
  if (!found) return null;

  const { row, waiting } = found;
  const options = row.options || [];
  const suggested = options.find((option) => option.accountId === row.suggested) || null;
  const assignedTo = (accountId) =>
    (grid.plan.assigned || []).find((other) => other.key !== issueKey && other.assignee?.accountId === accountId)?.key || null;

  return {
    visit: {
      key: row.key,
      summary: row.summary || null,
      address: row.address || null,
      waitingSince: row.created || null,
      region: row.region || null,
      assignee: row.assignee?.displayName || null,
      // For assign-visit's expectedAssigneeAccountId ('none' when nobody):
      // Field Trip refuses if someone changed the visit in the meantime.
      assigneeAccountId: row.assignee?.accountId || 'none',
      stage: waiting ? 'waiting for a technician' : 'assigned, trip not started',
      slaClocks: (row.slas || []).map(({ name, state, dueAt }) => ({ name, state, dueAt: dueAt || null })),
      // Why its distances are to an approximate pin, or there are none.
      ...(row.pinNote ? { siteNote: row.pinNote.text } : {})
    },
    // The manager page's own suggestion: the nearest technician on duty who
    // has no other visit waiting, the longest-waiting visit choosing first.
    pageSuggestion: suggested ? { name: suggested.displayName, accountId: suggested.accountId } : null,
    needsManager: needsText(row.needs, grid.reachKm, row.pinNote),
    // Logged-in technicians only, nearest first. Logged-off technicians have
    // no position and are never listed.
    technicians: options.map((option) => ({
      name: option.displayName,
      accountId: option.accountId,
      roadKm: option.km,
      roadMinutes: option.minutes,
      measuredBy: measuredByText(option),
      // When they were where the distance starts from: between trips, maybe hours ago.
      positionAt: option.seenAt || null,
      now: stateText(option.state),
      alreadyWaitingForThem: assignedTo(option.accountId),
      // Planned for them on the page, but nobody has assigned it.
      pageSuggestsThemFor: assignedTo(option.accountId) ? null : option.busyWith || null,
      isAssignee: option.mine === true
    })),
    reachKm: grid.reachKm,
    measuredAt: grid.measuredAt || null
  };
}

/** For a visit that is not on the grid: why it can't be assigned here. */
export function notOnGridAnswer(issueKey, statusName) {
  return {
    visit: { key: issueKey, status: statusName || null },
    note: `${issueKey} is not waiting for a technician (status: ${statusName || 'unknown'}). From Start trip on, the technician can no longer change.`
  };
}

// Keys that hold or point at a place. Dropped from everything a trail hands
// to Rovo, at any depth. ("site" is the pin a route was measured to.)
const PLACE_KEY = /^site$|lat|lng|lon|coord|point|pin|map|altitude|heading/i;

/** `value` without any key that holds or points at a place. */
export function withoutPlaces(value) {
  if (Array.isArray(value)) return value.map(withoutPlaces);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PLACE_KEY.test(key))
      .map(([key, entry]) => [key, withoutPlaces(entry)])
  );
}

const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;

/**
 * `value` with every date-time in it, at any depth, as the clock time in
 * `timeZone` ("21 Dec 2026, 22:06"): told to convert them itself, Rovo gave
 * one in UTC (BV-1, 24 Dec 2026). A text that only mentions one is left
 * alone, and all are without a time zone.
 */
export function withClockTimes(value, timeZone) {
  if (!timeZone) return value;
  if (typeof value === 'string') return DATE_TIME.test(value) && timeOf(value) !== null ? clockTime(value, timeZone) : value;
  if (Array.isArray(value)) return value.map((entry) => withClockTimes(entry, timeZone));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withClockTimes(entry, timeZone)]));
}

/** A Jira field value as plain text or number: a user's name, an option. */
function plain(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === 'object') return value.displayName ?? value.value ?? value.name ?? null;
  return value;
}

const round = (value) => (Number.isFinite(value) ? Math.round(value) : null);

/** How far the phone's clock was off the server's at a trip reading. */
function phoneClockText({ capturedAt, deviceTime }) {
  const [server, phone] = [capturedAt, deviceTime].map(timeOf);
  if (server === null || phone === null) return null;
  const seconds = Math.round((phone - server) / 1000);
  return seconds === 0 ? 'the same as the server' : `${Math.abs(seconds)} s ${seconds < 0 ? 'behind' : 'ahead of'} the server`;
}

/** One trip reading (issue property fieldtrip.capture.start|end), no place. */
function captureFacts(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    source: record.source || null,
    capturedAt: record.capturedAt || null,
    gpsAccuracyM: round(record.accuracy),
    phoneClock: phoneClockText(record),
    mockLocation: typeof record.mock === 'boolean' ? record.mock : null,
    route: record.route ? withoutPlaces(record.route) : null
  };
}

/**
 * The value each of `fieldIds` was last set to in a ticket's change history
 * (Jira's changelog `values`, any order): { [fieldId]: text }. A field whose
 * newest change cleared it has no entry, so a value taken back is never
 * handed out as if it stood. Used only where the field itself is empty
 * (decisions.md, 15 Dec: the Auditor falls back to history, as FV's does).
 */
export function historyValues(histories, fieldIds) {
  const wanted = new Set(fieldIds.filter(Boolean));
  const latest = {};
  const ordered = (Array.isArray(histories) ? histories : [])
    .filter((history) => history && Array.isArray(history.items))
    .sort((a, b) => String(a.created).localeCompare(String(b.created)));
  for (const history of ordered) {
    for (const item of history.items) {
      if (!wanted.has(item.fieldId)) continue;
      const value = item.toString ?? item.to ?? null;
      if (value === null || value === '') delete latest[item.fieldId];
      else latest[item.fieldId] = String(value);
    }
  }
  return latest;
}

const isEmpty = (value) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/**
 * How a visit's arrival was judged, on a visit under the two-map check:
 *   precision     'exact' or 'approximate': the pin as Start trip froze it
 *   setByPerson   true when a dispatcher set that pin, false when the maps did
 *   limitApplied  whether End trip had to be within `limitM` of it: only of
 *                 an exact pin
 *   distanceM, gpsAccuracyM   End trip's reading: how far from the pin, and
 *                 how good the phone's fix was. Null until the trip has ended
 * Null while no trip has started. From the frozen trip only (src/
 * trip-destination.js), and only if it is of the trip on the ticket;
 * otherwise every fact is null: not recorded. Never where anything is.
 * `startedAt` and `endedAt` are the ticket's stamps; `error` says why the
 * frozen trip could not be read.
 */
function arrivalFacts({ trip, issueId, startedAt, endedAt, error }) {
  if (!startedAt) return null;
  const facts = { precision: null, setByPerson: null, limitApplied: null, distanceM: null, gpsAccuracyM: null, limitM: PIN_ARRIVAL_RADIUS_M };
  if (error) return { ...facts, error };
  if (!isTripOf(trip, { issueId, startedAt: timeOf(startedAt) }) || !navigationTarget(tripDestination(trip))) return facts;

  const { state, source, point } = trip.destination;
  const reading = trip.readings?.end;
  // A reading that Jira then refused is not an arrival.
  const hasArrived = Boolean(reading) && isSameMoment(Date.parse(reading.capturedAt), timeOf(endedAt));
  return {
    ...facts,
    precision: state,
    setByPerson: source === 'manual',
    limitApplied: state === 'exact',
    ...(hasArrived ? { distanceM: round(metresBetween(reading, point)), gpsAccuracyM: round(reading.accuracy) } : {})
  };
}

/**
 * On a visit from before the two-map check: whether the pin its arrival was
 * measured to was 'exact' or 'approximate', as End trip judged it (`end` is
 * the property fieldtrip.capture.end). The 50 m rule was only for an exact
 * one. Null when that was not kept, or the reading is not this arrival's.
 */
function arrivalPin(end, endedAt) {
  if (typeof end?.siteExact !== 'boolean' || !isSameMoment(Date.parse(end.capturedAt), timeOf(endedAt))) return null;
  return end.siteExact ? 'exact' : 'approximate';
}

/**
 * A visit's audit trail for Field Trip Auditor: the visit's stamps as
 * Jira holds them, the two trip readings and the refused trip taps.
 *   issue      GET /issue/{key} with the space's visit fields
 *   space      its entry in src/spaces.js
 *   capture    { start, end } issue properties fieldtrip.capture.*
 *   refusals   issue property fieldtrip.refusals ({ count, entries })
 *   history    historyValues(...) of the ticket's change history, or null
 *   frozen     { trip } or { error }: the frozen trip of a visit under the
 *              two-map check, for `arrivalCheck`; null on every other visit,
 *              whose trail has no such key but `trip.arrivalPin`
 *   slas       { values } Jira's SLA list of the ticket, which has clocks
 *              the ticket itself leaves out, or { error }: then the
 *              ticket's own are used, and `exceptions` says so
 * A stamp that is empty on the ticket but has a value in its history is
 * given from history and named in `fromTicketHistory`. A report field this
 * space has no id for (src/settings.js loadReportFields) is named in
 * `fieldsNotSetUp`: it was not read, which is not the same as empty.
 * Any other empty answer says why: "not there yet", "not recorded", or
 * "cancelled before this" (src/lib/visit-stages.js).
 * `exceptions` is the finished list for Rovo to repeat, its times in
 * `timeZone` (src/lib/visit-exceptions.js).
 */
export function trailAnswer({ issue, space, capture = {}, refusals = null, history = null, frozen = null, histories = null, forms = {}, slas = {}, timeZone = null }) {
  const fields = issue?.fields || {};
  const ids = trailFieldIds(space);
  const fromTicketHistory = [];
  const field = (name) => {
    if (!ids[name]) return null;
    const stored = plain(fields[ids[name]]);
    const past = history?.[ids[name]];
    if (!isEmpty(stored) || isEmpty(past)) return stored;
    fromTicketHistory.push(name);
    return past;
  };
  const entries = Array.isArray(refusals?.entries) ? refusals.entries : [];

  const answer = {
    visit: {
      key: issue?.key || null,
      summary: fields.summary || null,
      status: fields.status?.name || null,
      technician: plain(fields.assignee),
      created: fields.created || null,
      resolved: fields.resolutiondate || null
    },
    // The 8 audit questions, in order (docs/fv-handoff.md "Goal"): who,
    // assigned when, trip started, arrived (trip ended), completed, proof
    // submitted, closed (the resolved date), feedback.
    timeline: {
      technicianAssignedAt: field('technicianAssignedAt'),
      dispatchedBy: field('dispatchedBy'),
      tripStartedAt: field('tripStartedAt'),
      tripEndedAt: field('tripEndedAt'),
      visitCompletedAt: field('visitCompletedAt'),
      completedBy: field('completedBy'),
      proofSubmittedAt: field('proofSubmittedAt'),
      closedAt: fields.resolutiondate || null,
      feedbackCallOutcome: field('feedbackCallOutcome'),
      feedbackCallDate: field('feedbackCallDate'),
      feedbackLoggedBy: field('feedbackLoggedBy'),
      customerRating: field('customerRating'),
      customerFeedback: ids.customerFeedback ? adfToText(fields[ids.customerFeedback], 1000) || null : null
    },
    // What the technician filled in on Complete visit.
    completion: {
      workSummary: ids.workSummary ? adfToText(fields[ids.workSummary], 1000) || null : null,
      customerSignOffName: field('customerSignOffName'),
      customerSignedOff: field('customerSignedOff'),
      revisitRequired: field('revisitRequired')
    },
    audit: {
      flags: ids.auditFlags ? plain(fields[ids.auditFlags]) || [] : [],
      notes: ids.auditNotes ? adfToText(fields[ids.auditNotes], 1500) || null : null
    },
    trip: {
      dispatchTimeMin: field('dispatchTime'),
      travelDistanceKm: field('travelDistance'),
      travelTimeMin: field('travelTime'),
      arrivalDistanceFromCustomerM: field('arrivalDistance'),
      startGpsAccuracyM: field('tripStartGpsAccuracy'),
      endGpsAccuracyM: field('tripEndGpsAccuracy')
    },
    readings: { start: captureFacts(capture.start), end: captureFacts(capture.end) },
    refusedTripTaps: {
      count: Number.isFinite(refusals?.count) ? refusals.count : entries.length,
      latest: entries.map((entry) => ({
        at: entry.at || null,
        trip: entry.action || null,
        failedChecks: Array.isArray(entry.checks) ? entry.checks : [],
        distanceFromSiteM: round(entry.distanceFromSiteM),
        gpsAccuracyM: round(entry.accuracyM)
      }))
    }
  };
  if (frozen) {
    const { tripStartedAt: startedAt, tripEndedAt: endedAt } = answer.timeline;
    answer.arrivalCheck = arrivalFacts({ ...frozen, issueId: issue?.id, startedAt, endedAt });
  } else {
    answer.trip.arrivalPin = arrivalPin(capture.end, answer.timeline.tripEndedAt);
  }
  // Everything else on the visit, for what the records show together.
  const others = otherFields(issue, [...trailFields(space), space?.addressField]);
  answer.evidence = {
    attachments: attachmentFacts(fields.attachment, answer.timeline),
    otherFields: others.fields,
    placesLeftOut: others.placesLeftOut,
    forms: formFacts(forms.forms),
    ...(forms.error ? { formsError: forms.error } : {}),
    comments: commentFacts(fields.comment),
    changes: changeFacts(histories),
    slaClocks: slaClockFacts(slas.values ?? fields)
  };
  // Filled in as the answer above was built.
  answer.fromTicketHistory = fromTicketHistory;
  // Named, since Rovo filled an empty one from the evidence (FV-10, 24 Dec).
  answer.emptyTimes = Object.keys(answer.timeline).filter((name) => isTime(name) && isEmpty(answer.timeline[name]));
  answer.fieldsNotSetUp = REPORT_FIELDS.filter((name) => !ids[name]);
  const { stages, trips, reachedOption } = space?.visit || {};
  const statusId = fields.status?.id;
  const outcome = ids.feedbackCallOutcome ? fields[ids.feedbackCallOutcome] : null;
  const stage = stages?.[statusId] ?? (statusId && statusId === trips?.start?.fromStatus ? 'assigned' : null);
  const isSetUp = (name) => name === 'closedAt' || Boolean(ids[name]);
  answer.exceptions = visitExceptions(answer, {
    stage,
    isSetUp,
    customerReached: Boolean(reachedOption) && ((outcome?.id && outcome.id === reachedOption.id) || answer.timeline.feedbackCallOutcome === reachedOption.value),
    timeZone,
    slaError: slas.error
  });
  // Last, since all of the above reads an empty field as empty.
  const reached = reachedFields(answer.timeline, stage);
  // A finished status that is no stage of the visit: it was cancelled.
  const notReached = !stage && fields.status?.statusCategory?.key === 'done' ? 'cancelled before this' : 'not there yet';
  for (const part of [answer.timeline, answer.completion]) {
    for (const name of Object.keys(part)) {
      if (isEmpty(part[name]) && isSetUp(name)) part[name] = reached.includes(name) ? 'not recorded' : notReached;
    }
  }
  return answer;
}

/** The ids the audit trail knows a space's fields by. */
export const trailFieldIds = (space) => ({ ...space?.visit?.fields, ...space?.visit?.reportFields });

/** The Jira fields the eight answers use in a space: not repeated in `evidence.otherFields`. */
export function trailFields(space) {
  const ids = trailFieldIds(space);
  const wanted = [
    'technicianAssignedAt',
    'dispatchedBy',
    'tripStartedAt',
    'tripEndedAt',
    'completedBy',
    'visitCompletedAt',
    'proofSubmittedAt',
    'feedbackCallOutcome',
    'customerRating',
    'customerFeedback',
    'auditFlags',
    'auditNotes',
    'dispatchTime',
    'travelDistance',
    'travelTime',
    'arrivalDistance',
    'tripStartGpsAccuracy',
    'tripEndGpsAccuracy',
    ...REPORT_FIELDS
  ];
  return ['summary', 'status', 'assignee', 'created', 'resolutiondate', ...wanted.map((name) => ids[name]).filter(Boolean)];
}

// ── What needs me now (get-needs-attention) ──────────────────────────────

/** An SLA clock counts as at risk this many minutes before it runs out (as on the page). */
export const SLA_SOON_MINUTES = 30;
/** Longest lists handed to Rovo; the rest are counted. */
const LIST_LIMIT = { needsYou: 15, slaAtRisk: 15, readyToAssign: 10, tripsUnderWay: 20 };

const minutesBetween = (from, to) => {
  const start = typeof from === 'number' ? from : Date.parse(from || '');
  const end = typeof to === 'number' ? to : Date.parse(to || '');
  return Number.isFinite(start) && Number.isFinite(end) ? Math.round((end - start) / 60000) : null;
};

/** A list cut to `limit`, with how many were left off. */
function capped(items, limit) {
  return items.length > limit ? { items: items.slice(0, limit), more: items.length - limit } : { items, more: 0 };
}

const slaClocks = (slas) => (slas || []).map(({ name, state, dueAt }) => ({ name, state, dueAt: dueAt || null }));

/** The clocks of `slas` that have run out or run out within SLA_SOON_MINUTES. */
function clocksAtRisk(slas, now) {
  return (slas || [])
    .filter((sla) => sla.state === 'breached' || sla.state === 'running')
    .map((sla) => ({ sla, minutesLeft: minutesBetween(now, sla.dueAt) }))
    .filter(({ sla, minutesLeft }) => sla.state === 'breached' || (minutesLeft !== null && minutesLeft <= SLA_SOON_MINUTES));
}

/**
 * The Dispatcher's "what needs me now", from the manager page's grid
 * (src/dispatch.js loadDispatchGrid) for one space: the page's own rows and
 * numbers, never a coordinate or an account id.
 *   needsYou        waiting visits the plan leaves to the manager, and why
 *   slaAtRisk       every SLA clock run out or running out within
 *                   SLA_SOON_MINUTES, waiting, assigned or under way
 *   readyToAssign   the page's suggestions, ready for "Assign N suggested"
 *   tripsUnderWay   on the way first, then on site, minutes since Start trip
 *   regions         per region: waiting visits against free technicians
 */
export function needsAttentionAnswer(grid, now = Date.now()) {
  if (!grid?.space) {
    return { error: "You can't assign visits in any field visit space, so Field Trip has nothing to show you." };
  }
  const waiting = grid.plan?.waiting || [];
  const assigned = grid.plan?.assigned || [];
  const underWay = grid.underWay || [];

  const needsYou = waiting
    .filter((row) => row.needs)
    .map((row) => ({
      key: row.key,
      summary: row.summary || null,
      region: row.region || null,
      waitingSince: row.created || null,
      waitingMinutes: minutesBetween(row.created, now),
      why: needsText(row.needs, grid.reachKm, row.pinNote),
      slaClocks: slaClocks(row.slas)
    }));

  const stageRows = [
    ...waiting.map((row) => ({ row, stage: 'waiting for a technician', technician: null })),
    ...assigned.map((row) => ({ row, stage: 'assigned, trip not started', technician: row.assignee?.displayName || null })),
    ...underWay.map((row) => ({ row, stage: row.kind === 'site' ? 'on site' : 'on the way', technician: row.technician || null }))
  ];
  const slaAtRisk = stageRows
    .flatMap(({ row, stage, technician }) =>
      clocksAtRisk(row.slas, now).map(({ sla, minutesLeft }) => ({
        key: row.key,
        stage,
        technician,
        sla: sla.name,
        state: sla.state,
        dueAt: sla.dueAt || null,
        minutesLeft
      }))
    )
    .sort((a, b) => (a.minutesLeft ?? -Infinity) - (b.minutesLeft ?? -Infinity) || a.key.localeCompare(b.key));

  const ready = waiting
    .filter((row) => row.suggested)
    .map((row) => {
      const option = (row.options || []).find((entry) => entry.accountId === row.suggested) || {};
      return {
        key: row.key,
        suggested: option.displayName || null,
        roadKm: option.km ?? null,
        roadMinutes: option.minutes ?? null,
        measuredBy: measuredByText(option)
      };
    });

  const trips = [...underWay.filter((row) => row.kind !== 'site'), ...underWay.filter((row) => row.kind === 'site')].map((row) => ({
    key: row.key,
    summary: row.summary || null,
    technician: row.technician || null,
    now: row.kind === 'site' ? 'on site' : 'on the way',
    tripStartedAt: row.tripStartedAt || null,
    minutesSinceStart: minutesBetween(row.tripStartedAt, now),
    region: row.region || null,
    slaClocks: slaClocks(row.slas)
  }));

  // Regions: the space's own (freeByRegion), plus any a visit names that has no centre.
  const free = new Map((grid.freeByRegion?.regions || []).map(({ region, free: count }) => [region, count]));
  const names = [...free.keys()];
  for (const row of waiting) if (row.region && !free.has(row.region) && !names.includes(row.region)) names.push(row.region);
  const regions = names.map((region) => {
    const here = waiting.filter((row) => row.region === region);
    const freeTechnicians = free.has(region) ? free.get(region) : null;
    return {
      region,
      waiting: here.length,
      waitingNeedYou: here.filter((row) => row.needs).length,
      freeTechnicians,
      short: freeTechnicians !== null && here.length > freeTechnicians
    };
  });

  const lists = {
    needsYou: capped(needsYou, LIST_LIMIT.needsYou),
    slaAtRisk: capped(slaAtRisk, LIST_LIMIT.slaAtRisk),
    ready: capped(ready, LIST_LIMIT.readyToAssign),
    trips: capped(trips, LIST_LIMIT.tripsUnderWay)
  };
  const more = Object.fromEntries(Object.entries(lists).filter(([, list]) => list.more).map(([name, list]) => [name, list.more]));

  return {
    space: grid.space.key,
    measuredAt: grid.measuredAt || null,
    team: grid.team || null,
    phonesNotReporting: grid.notReporting || 0,
    needsYou: lists.needsYou.items,
    slaAtRisk: lists.slaAtRisk.items,
    readyToAssign: { count: ready.length, visits: lists.ready.items },
    tripsUnderWay: lists.trips.items,
    regions,
    waitingWithoutRegion: waiting.filter((row) => !row.region).length,
    ...(grid.waitingCapped ? { moreWaitingThanRead: true } : {}),
    ...(Object.keys(more).length ? { notListed: more } : {}),
    ...(grid.spaces?.length > 1 ? { otherSpaces: grid.spaces.filter((entry) => entry.id !== grid.space.id).map((entry) => entry.key) } : {})
  };
}

// ── A technician's day (get-technician-day) ───────────────────────────────

/**
 * One person from `people` ([{ accountId, displayName }]) for what was
 * typed: an account id, a full name, or part of one, case-blind. Returns
 * { person }, { choices } when several match, or { none: true }.
 */
export function pickPerson(people, typed) {
  const wanted = String(typed ?? '').trim().toLowerCase();
  if (!wanted) return { none: true };
  const list = people || [];
  const byId = list.find((person) => person.accountId === String(typed).trim());
  if (byId) return { person: byId };
  const exact = list.filter((person) => String(person.displayName || '').toLowerCase() === wanted);
  if (exact.length === 1) return { person: exact[0] };
  const words = wanted.split(/\s+/);
  const partial = list.filter((person) => {
    const name = String(person.displayName || '').toLowerCase();
    return words.every((word) => name.includes(word));
  });
  if (partial.length === 1) return { person: partial[0] };
  if (partial.length > 1) return { choices: partial.slice(0, 10) };
  return { none: true };
}

const visitFacts = (ticket) => ({
  key: ticket.key,
  summary: ticket.summary || null,
  region: ticket.region || null,
  tripStartedAt: ticket.tripStartedAt || null,
  slaClocks: slaClocks(ticket.slas)
});

/**
 * One technician's day for the Dispatcher ("Ravi is off sick: who takes
 * his visits?"):
 *   person    { accountId, displayName }
 *   status    their status record (src/sessions.js getTechnicianStatus):
 *             onDuty, dayStartedAt, dayEndedAt, doneToday; null when they
 *             never used the app
 *   visits    their visits not yet done (tickets, lib/tickets.js), read as
 *             the manager
 *   statuses  dispatchStatuses(space)
 * No position: logged in or off, and what they are doing by visit key.
 */
export function technicianDayAnswer({ person, status, visits = [], statuses, now = Date.now() }) {
  const inStatus = (ids) => visits.filter((ticket) => ids.includes(String(ticket.statusId)));
  const onTheWay = inStatus([statuses.enRoute]);
  const onSite = inStatus([statuses.inProgress]);
  const notStarted = inStatus(statuses.assignable);
  const loggedIn = status?.onDuty === true;

  let doing = 'free';
  if (!loggedIn) doing = 'logged off';
  else if (onSite.length) doing = `on site at ${onSite[0].key}`;
  else if (onTheWay.length) {
    doing = `on the way to ${onTheWay[0].key}${onTheWay[0].tripStartedAt ? ` since ${onTheWay[0].tripStartedAt}` : ''}`;
  }

  const locked = [...onTheWay, ...onSite].map((ticket) => ticket.key);
  return {
    technician: person.displayName,
    accountId: person.accountId,
    loggedIn,
    ...(loggedIn ? { dayStartedAt: status?.dayStartedAt || null } : { dayEndedAt: status?.dayEndedAt || null }),
    now: doing,
    visits: {
      onTheWay: onTheWay.map(visitFacts),
      onSite: onSite.map((ticket) => ({ ...visitFacts(ticket), minutesSinceTripStart: minutesBetween(ticket.tripStartedAt, now) })),
      assignedTripNotStarted: notStarted.map(visitFacts),
      doneTodayInApp: (status?.doneToday || []).map(({ key, summary, doneAt }) => ({ key, summary: summary || null, doneAt: doneAt || null }))
    },
    canBeReassigned: notStarted.map((ticket) => ticket.key),
    lockedToThem: locked,
    ...(locked.length
      ? {
          lockNote: `From Start trip on, the assignee is locked: ${locked.join(', ')} stay with ${person.displayName}. What to do with such a visit is the manager's decision.`
        }
      : {}),
    ...(status ? {} : { note: `${person.displayName} has never signed in to the Field Trip app, so there is no duty record.` })
  };
}

// ── Period summary (get-period-summary) ───────────────────────────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
/** Longest period one summary covers. */
export const PERIOD_MAX_DAYS = 92;

const dayNumber = (date) => {
  if (!DATE.test(date || '')) return null;
  const [year, month, day] = date.split('-').map(Number);
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms / DAY_MS : null;
};
const dateOf = (number) => new Date(number * DAY_MS).toISOString().slice(0, 10);

/**
 * The period a summary covers, as local dates (both days included):
 * { from, to } or { error }. Default: the last 7 days up to today in
 * `timeZone`; only `from` given runs to today.
 */
export function periodWindow({ from, to } = {}, now = Date.now(), timeZone = 'UTC') {
  const today = dayNumber(localDate(now, timeZone));
  const toDay = to ? dayNumber(String(to).trim()) : today;
  const fromDay = from ? dayNumber(String(from).trim()) : toDay - 6;
  if (fromDay === null || toDay === null) return { error: 'Give dates as YYYY-MM-DD, for example 2026-12-01.' };
  if (fromDay > toDay) return { error: 'The start date must be on or before the end date.' };
  if (toDay - fromDay + 1 > PERIOD_MAX_DAYS) return { error: `A summary covers at most ${PERIOD_MAX_DAYS} days at a time.` };
  return { from: dateOf(fromDay), to: dateOf(toDay) };
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]+$/;

/**
 * JQL for the visits of a period: created on those days (Jira reads the
 * dates in the asking person's time zone), optionally with that Visit
 * Region and that technician as assignee. The region must be one of the
 * space's (src/spaces.js) and the account id plain, so nothing typed
 * reaches the JQL raw.
 */
export function periodJql(space, window, { region, accountId } = {}) {
  const parts = [
    `project = ${Number(space.id)}`,
    `created >= "${window.from}"`,
    `created < "${dateOf(dayNumber(window.to) + 1)}"`
  ];
  if (region) {
    const regions = space.visit?.regions;
    const centre = (regions?.centres || []).find((entry) => entry.name.toLowerCase() === String(region).trim().toLowerCase());
    if (!centre || !regions.field) throw new Error(`Unknown region "${region}". Regions: ${(regions?.centres || []).map((entry) => entry.name).join(', ')}.`);
    parts.push(`${jqlField(regions.field)} = "${centre.name}"`);
  }
  if (accountId) {
    if (!ACCOUNT_ID.test(accountId)) throw new Error('Unexpected technician.');
    parts.push(`assignee = "${accountId}"`);
  }
  return `${parts.join(' AND ')} ORDER BY created ASC`;
}

/** The Jira fields periodSummaryAnswer reads for a space. */
export function periodFields(space) {
  const ids = space?.visit?.fields || {};
  const wanted = ['travelTime', 'tripStartedAt', 'tripEndedAt', 'visitCompletedAt', 'customerRating', 'feedbackCallOutcome', 'auditFlags'];
  return [
    'status',
    'assignee',
    'created',
    'resolutiondate',
    ...(space?.slaFields || []).map((sla) => sla.id),
    ...wanted.map((name) => ids[name]).filter(Boolean)
  ];
}

const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
};
const ratingOf = (value) => {
  const match = /^\s*([1-5])\b/.exec(String((typeof value === 'object' && value ? value.value : value) ?? ''));
  return match ? Number(match[1]) : null;
};
const average = (values) => (values.length ? Math.round((values.reduce((sum, v) => sum + v, 0) / values.length) * 10) / 10 : null);
const countInto = (counts, key) => {
  if (key === null || key === undefined || key === '') return;
  counts[key] = (counts[key] || 0) + 1;
};

/**
 * A period's numbers, counted by code from the visits' Jira fields (the
 * Auditor and the Dispatcher explain them, never count tickets themselves):
 *   issues    raw Jira issues with periodFields(space)
 *   window    periodWindow(...)
 *   filters   { region, technician } as asked, for the answer's heading
 *   complete  false when more visits matched than were read
 * Travel minutes: Travel Time, else Trip Started At → Trip Ended At.
 * On-site minutes: Trip Ended At → Visit Completed At.
 */
export function periodSummaryAnswer({ issues = [], space, window, filters = {}, complete = true }) {
  const ids = space.visit?.fields || {};
  const statuses = space.visit?.stages || {};
  const doneIds = Object.keys(statuses).filter((id) => ['complete', 'close'].includes(statuses[id]));

  const byStatus = {};
  const ratingsByStars = {};
  const feedbackCalls = {};
  const auditFlags = {};
  const slaCounts = new Map((space.slaFields || []).map((sla) => [sla.id, { name: sla.name, met: 0, missed: 0, runningOnTime: 0, runningBreached: 0 }]));
  const people = new Map();
  const travel = [];
  const onSite = [];
  const ratings = [];
  let completed = 0;
  let unassigned = 0;

  for (const issue of issues) {
    const fields = issue?.fields || {};
    countInto(byStatus, fields.status?.name || 'Unknown');
    const done = doneIds.includes(String(fields.status?.id));
    if (done) completed += 1;

    let missedHere = 0;
    for (const [id, counts] of slaCounts) {
      const sla = summarizeSla(fields[id], counts.name);
      if (!sla) continue;
      if (sla.state === 'met') counts.met += 1;
      else if (sla.state === 'missed') counts.missed += 1;
      else if (sla.state === 'breached') counts.runningBreached += 1;
      else counts.runningOnTime += 1;
      if (sla.state === 'missed' || sla.state === 'breached') missedHere += 1;
    }

    const travelField = Number(fields[ids.travelTime]);
    const travelMinutes = Number.isFinite(travelField) && fields[ids.travelTime] !== null ? travelField : minutesBetween(fields[ids.tripStartedAt], fields[ids.tripEndedAt]);
    const onSiteMinutes = minutesBetween(fields[ids.tripEndedAt], fields[ids.visitCompletedAt]);
    if (Number.isFinite(travelMinutes)) travel.push(travelMinutes);
    if (Number.isFinite(onSiteMinutes)) onSite.push(onSiteMinutes);

    const rating = ratingOf(fields[ids.customerRating]);
    if (rating !== null) {
      ratings.push(rating);
      countInto(ratingsByStars, rating);
    }
    countInto(feedbackCalls, plain(fields[ids.feedbackCallOutcome]));
    const flags = (Array.isArray(fields[ids.auditFlags]) ? fields[ids.auditFlags] : []).map(plain).filter(Boolean);
    for (const flag of flags) countInto(auditFlags, flag);

    const assignee = fields.assignee;
    if (!assignee?.accountId) {
      unassigned += 1;
      continue;
    }
    const person = people.get(assignee.accountId) || {
      technician: assignee.displayName || 'Someone',
      visits: 0,
      completed: 0,
      slaMissed: 0,
      travel: [],
      onSite: [],
      ratings: [],
      auditFlags: 0
    };
    person.visits += 1;
    if (done) person.completed += 1;
    person.slaMissed += missedHere;
    if (Number.isFinite(travelMinutes)) person.travel.push(travelMinutes);
    if (Number.isFinite(onSiteMinutes)) person.onSite.push(onSiteMinutes);
    if (rating !== null) person.ratings.push(rating);
    person.auditFlags += flags.length;
    people.set(assignee.accountId, person);
  }

  const byTechnician = [...people.values()]
    .sort((a, b) => b.visits - a.visits || b.completed - a.completed || a.technician.localeCompare(b.technician))
    .slice(0, 25)
    .map((person) => ({
      technician: person.technician,
      visits: person.visits,
      completed: person.completed,
      slaMissed: person.slaMissed,
      medianTravelMinutes: median(person.travel),
      medianOnSiteMinutes: median(person.onSite),
      averageRating: average(person.ratings),
      auditFlags: person.auditFlags
    }));

  return {
    space: space.key,
    period: window,
    filters,
    visits: issues.length,
    complete,
    byStatus,
    completed,
    unassigned,
    slas: [...slaCounts.values()].filter((counts) => counts.met + counts.missed + counts.runningOnTime + counts.runningBreached > 0),
    travelMinutes: { median: median(travel), visits: travel.length },
    onSiteMinutes: { median: median(onSite), visits: onSite.length },
    ratings: { average: average(ratings), rated: ratings.length, byStars: ratingsByStars },
    feedbackCalls,
    auditFlags,
    byTechnician,
    countedBy: 'Field Trip, from the visits\' Jira fields; visits created in the period'
  };
}
