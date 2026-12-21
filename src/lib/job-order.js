// The orders a technician can choose for their job list ("how do I want to
// work today?"), and the planning behind each. Pure functions, no Forge
// imports, so they can be unit tested.
//
// Distance orders (by address only; lib/route.js). The page lists them as
// one "Distance" order, with a toggle between the two:
//   best      Best trip: the least total driving for the whole day, ending
//             at the last job
//   round     Round trip: the least total driving for the whole day, ending
//             back at the base the technician picked (lib/places.js)
// Ticket orders:
//   sla       SLA time left: the request whose SLA runs out first comes first
//   priority  Jira priority: Emergency, Highest, High, ...
//   urgency   The JSM Urgency field: Critical, High, Medium, Low
//   due       Due date: overdue first, no due date last
//
// Whatever the order, a job the technician is already on leads the list:
// first the one they are on site at, then any visit they have started a
// trip to. They picked it themselves, so the plan starts from there and
// every other job takes its place in the chosen order behind it.
//
// Each order uses its own measure only. The one exception: equal priority
// goes to the SLA that runs out first. When two jobs are still equal, the
// older request comes first (then the issue key), so the list never jumps
// around. Drive and arrival estimates are then worked out along the order.

import { bestOrder, byKey, hasCoordinates, oldestFirst, TRAFFIC_AS_NOW, travelPlan } from './route.js';
import { priorityRank, urgencyRank } from './ranking.js';
import { earliestSlaDue } from './sla.js';

/**
 * Every order, with the label the technician page shows for it. The
 * `distance` ones sit under the picker's single "Distance" entry, as a
 * toggle.
 */
export const JOB_ORDERS = [
  { value: 'best', label: 'Best trip', distance: true },
  { value: 'round', label: 'Round trip', distance: true },
  { value: 'sla', label: 'SLA time left' },
  { value: 'priority', label: 'Priority' },
  { value: 'urgency', label: 'Urgency' },
  { value: 'due', label: 'Due date' }
];

export const DEFAULT_JOB_ORDER = 'best';

// Orders kept in the code but not offered for now. Round trip is hidden
// (Harsha, 19 Dec 2026: "revoke the round trip ... take it away for now").
// Take it out of this set to bring it back: the page shows the Distance
// toggle and Save location again by itself.
export const HIDDEN_JOB_ORDERS = new Set(['round']);

/** The orders the technician page offers today. */
export const OFFERED_JOB_ORDERS = JOB_ORDERS.filter((order) => !HIDDEN_JOB_ORDERS.has(order.value));

/**
 * The order a saved or requested `value` gives today: a hidden or unknown
 * one is DEFAULT_JOB_ORDER, so a technician who left Round trip on gets
 * Best trip.
 */
export function offeredJobOrder(value) {
  const order = jobOrderFor(value);
  return order && !HIDDEN_JOB_ORDERS.has(order) ? order : DEFAULT_JOB_ORDER;
}

// Saved by earlier versions: "Best route" (route) is now Best trip, and the
// short-lived nearest-first Distance order (6.18 and 6.19) is too.
const RENAMED_ORDERS = { route: 'best', distance: 'best' };

/** True for the orders under Distance (Best trip, Round trip). */
export function isDistanceOrder(value) {
  return JOB_ORDERS.some((order) => order.value === value && order.distance);
}

const ORDER_VALUES = new Set(JOB_ORDERS.map((order) => order.value));

/** True when `value` is one of JOB_ORDERS. */
export function isJobOrder(value) {
  return typeof value === 'string' && ORDER_VALUES.has(value);
}

/** The order `value` means today: a renamed order's new name, or null. */
export function jobOrderFor(value) {
  if (isJobOrder(value)) return value;
  return Object.hasOwn(RENAMED_ORDERS, value) ? RENAMED_ORDERS[value] : null;
}

/** Compare two numbers or strings, with null/undefined always last. */
function nullsLast(a, b) {
  const aMissing = a === null || a === undefined;
  const bMissing = b === null || b === undefined;
  if (aMissing || bMissing) return aMissing - bMissing;
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

// One comparator per measure. `now` is passed in so SLA times are compared
// at a single moment.
const MEASURES = {
  sla: (now) => (a, b) => nullsLast(earliestSlaDue(a.slas, now), earliestSlaDue(b.slas, now)),
  priority: () => (a, b) => priorityRank(a.priority) - priorityRank(b.priority),
  urgency: () => (a, b) => urgencyRank(a.urgency) - urgencyRank(b.urgency),
  due: () => (a, b) => nullsLast(a.dueDate || null, b.dueDate || null),
  created: () => (a, b) => nullsLast(a.created || null, b.created || null),
  key: () => (a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true })
};

// The order's own measure, then the tie-breakers.
const SORT_CHAINS = {
  sla: ['sla', 'created', 'key'],
  priority: ['priority', 'sla', 'created', 'key'],
  urgency: ['urgency', 'created', 'key'],
  due: ['due', 'created', 'key']
};

function sortBy(jobs, chain, now) {
  const comparators = chain.map((measure) => MEASURES[measure](now.getTime()));
  return [...jobs].sort((a, b) => {
    for (const compare of comparators) {
      const result = compare(a, b);
      if (result !== 0) return result;
    }
    return 0;
  });
}

/**
 * The jobs the technician is already on, in the order they lead the list:
 * the job they are on site at (`currentKey`, recorded when they arrived or
 * ended a trip), then every visit with a trip started (status En Route),
 * earliest trip first. Each job gets `committed: 'on-site' | 'en-route'`.
 */
export function committedJobs(jobs, currentKey = null) {
  const onSite = jobs.filter((job) => currentKey && job.key === currentKey);
  const enRoute = jobs
    .filter((job) => job.key !== currentKey && job.trip?.action === 'end')
    .sort((a, b) => nullsLast(a.tripStartedAt || null, b.tripStartedAt || null) || MEASURES.key()(a, b));

  return [
    ...onSite.map((job) => ({ ...job, committed: 'on-site' })),
    ...enRoute.map((job) => ({ ...job, committed: 'en-route' }))
  ];
}

/** Authoritative job facts before GPS/road planning. Distance orders keep a
 * stable chronological list while the UI explicitly says planning is pending;
 * they never run a substitute route search or invent travel measurements. */
export function factsForJobs(jobs, order, currentKey = null, now = new Date()) {
  const chosen = jobOrderFor(order) || DEFAULT_JOB_ORDER;
  const leading = committedJobs(jobs, currentKey);
  const keys = new Set(leading.map(job => job.key));
  const rest = jobs.filter(job => !keys.has(job.key));
  const ordered = SORT_CHAINS[chosen] ? sortBy(rest, SORT_CHAINS[chosen], now) : oldestFirst(byKey(rest));
  return [...leading, ...ordered].map(job => ({ ...job,
    distanceKm: null, travelMinutes: null, etaMinutes: null, byRoad: null
  }));
}

/**
 * Plan a technician's open jobs in the chosen order.
 *
 *   jobs          the technician's open jobs
 *   order         one of JOB_ORDERS (a renamed one is understood; anything
 *                 else means DEFAULT_JOB_ORDER)
 *   technician    where the technician is now, or null
 *   base          a round trip's base { latitude, longitude, ... }, or null
 *   currentKey    the job the technician is on site at, or null
 *   settings      ROUTE_SETTINGS (road estimate and time on site)
 *   travelMatrix  Ola Maps road legs (src/ola-maps.js fetchRouteMatrix)
 *   traffic       lib/traffic.js trafficScale: times each leg for when it is
 *                 driven; it changes the trips and every order's arrival
 *                 times, never the ticket orders themselves
 *
 * Returns:
 *   order     the order planned
 *   jobs      in that order, with `order` (1-based), `committed` on the jobs
 *             the technician is already on, and the estimates of
 *             lib/route.js travelPlan
 *   startsAt  'you' (planned from the technician), 'base' (a round trip
 *             planned from its base, because the technician's position is
 *             not known) or null (no start: no estimates)
 *   needsBase true for a round trip with no base picked: it is planned as a
 *             best trip until one is
 *   back      on a round trip, the way back to the base (travelPlan), else null
 *   totalKm, byRoad   the whole trip's road distance (travelPlan)
 */
export function planJobs({
  jobs,
  order,
  technician = null,
  base = null,
  currentKey = null,
  settings,
  now = new Date(),
  travelMatrix = null,
  traffic = TRAFFIC_AS_NOW
}) {
  const chosen = jobOrderFor(order) || DEFAULT_JOB_ORDER;
  const here = hasCoordinates(technician) ? technician : null;
  const roundBase = chosen === 'round' && hasCoordinates(base) ? base : null;
  const start = here || roundBase;

  const leading = committedJobs(jobs, currentKey);
  const leadingKeys = new Set(leading.map((job) => job.key));
  const rest = jobs.filter((job) => !leadingKeys.has(job.key));

  // Where the rest of the day starts: after the jobs the technician is
  // already on, or from the start itself.
  const lead = travelPlan(leading, start, settings, travelMatrix, traffic);
  const lastLeading = [...leading].reverse().find(hasCoordinates) || null;
  const from = lastLeading || start;
  const startClock = lastLeading ? lead.clock || 0 : 0;

  let ordered;
  if (SORT_CHAINS[chosen]) {
    ordered = sortBy(rest, SORT_CHAINS[chosen], now);
  } else {
    // Best trip and round trip: the shortest way through the jobs.
    ordered = [
      ...bestOrder(rest, from, settings, travelMatrix, traffic, { startClock, end: roundBase }),
      ...oldestFirst(byKey(rest.filter((job) => !hasCoordinates(job))))
    ];
  }

  const plan = travelPlan([...leading, ...ordered], start, settings, travelMatrix, traffic, { from: here, end: roundBase });

  return {
    order: chosen,
    jobs: plan.jobs,
    startsAt: here ? 'you' : roundBase ? 'base' : null,
    needsBase: chosen === 'round' && !roundBase,
    back: plan.back,
    totalKm: plan.totalKm,
    byRoad: plan.byRoad
  };
}

/**
 * Order a technician's jobs (planJobs, jobs only). `order` is one of
 * JOB_ORDERS; `origin` is the technician's position (may be null).
 */
export function orderJobs(jobs, origin, order, settings, now = new Date(), travelMatrix = null, traffic = TRAFFIC_AS_NOW, options = {}) {
  return planJobs({ jobs, order, technician: origin, settings, now, travelMatrix, traffic, ...options }).jobs;
}
