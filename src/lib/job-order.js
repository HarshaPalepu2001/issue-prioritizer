// The orders a technician can choose for their job list ("how do I want to
// work today?"), and the sorting behind each. Pure functions, no Forge
// imports, so they can be unit tested.
//
//   route     Best route: by address only, the least total driving for the
//             whole day (lib/route.js)
//   sla       SLA time left: the request whose SLA runs out first comes first
//   priority  Jira priority: Emergency, Highest, High, ...
//   urgency   The JSM Urgency field: Critical, High, Medium, Low
//   due       Due date: overdue first, no due date last
//
// Each order uses its own measure only; the technician picks the one they
// want from the dropdown. The one exception: equal priority goes to the SLA
// that runs out first. When two jobs are still equal, the older request
// comes first (then the issue key), so the list never jumps around. Drive
// and arrival estimates are then worked out along the chosen order.

import { planRoute, TRAFFIC_AS_NOW, withTravel } from './route.js';
import { priorityRank, urgencyRank } from './ranking.js';
import { earliestSlaDue } from './sla.js';

/** Every order, with the label the technician page shows for it. */
export const JOB_ORDERS = [
  { value: 'route', label: 'Best route' },
  { value: 'sla', label: 'SLA time left' },
  { value: 'priority', label: 'Priority' },
  { value: 'urgency', label: 'Urgency' },
  { value: 'due', label: 'Due date' }
];

export const DEFAULT_JOB_ORDER = 'route';

const ORDER_VALUES = new Set(JOB_ORDERS.map((order) => order.value));

/** True when `value` is one of JOB_ORDERS. */
export function isJobOrder(value) {
  return typeof value === 'string' && ORDER_VALUES.has(value);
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

/**
 * Order a technician's jobs. `order` is one of JOB_ORDERS (anything else
 * means "route"). Returns a new array; each job gets `order` (1-based) and
 * the drive estimates described in lib/route.js. `traffic` times each leg
 * for when it is driven (lib/traffic.js trafficScale); it changes the best
 * route and every order's arrival times, never the other orders themselves.
 */
export function orderJobs(jobs, origin, order, settings, now = new Date(), travelMatrix = null, traffic = TRAFFIC_AS_NOW) {
  if (!isJobOrder(order) || order === 'route') {
    return planRoute(jobs, origin, settings, now, travelMatrix, traffic);
  }

  const comparators = SORT_CHAINS[order].map((measure) => MEASURES[measure](now.getTime()));

  const sorted = [...jobs].sort((a, b) => {
    for (const compare of comparators) {
      const result = compare(a, b);
      if (result !== 0) return result;
    }
    return 0;
  });

  return withTravel(sorted, origin, settings, travelMatrix, traffic);
}
