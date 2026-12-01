// Plans the order a technician should visit their jobs in, and the drive
// times and arrival times along that order. Pure functions, no Forge
// imports, so they can be unit tested.
//
// "Best route" (planRoute) balances travel time against urgency: at each
// step it picks the job with the lowest "weighted travel time", where urgent
// jobs have their travel time scaled down. So an urgent job 20 minutes away
// can come before a routine job next door, but a routine job on the way is
// not skipped for a slightly more important one across town.
//
// What counts as urgent (see urgencyWeight):
//   - the Jira priority (Emergency … Lowest)
//   - the JSM Urgency field (Critical / High give a boost)
//   - the due date (overdue, due today)
//   - the SLA clock (breached, or less than SLA_SOON_MS left)

import { haversineKm, isValidCoordinate } from './distance.js';
import { pairKey } from './ola-maps.js';
import { priorityRank, urgencyRank } from './ranking.js';
import { earliestSlaDue } from './sla.js';

// Weight by priority rank (see lib/ranking.js). Lower weight = visited sooner.
//                        Emergency, Highest, High, Medium, Low, Lowest
const PRIORITY_WEIGHT = [0.25, 0.3, 0.6, 1, 1.4, 1.8];

// Weight by urgency rank: only Critical and High change the plan.
//                        Critical, High, Medium, Low, not set
const URGENCY_WEIGHT = [0.7, 0.85, 1, 1, 1];

// An SLA with less than this left counts as "due soon".
const SLA_SOON_MS = 2 * 3600000;

// A job with travel time 0 still needs some cost so urgency can win.
const BASE_MINUTES = 5;

/** Urgency weight of a job: lower means it should be visited sooner. */
export function urgencyWeight(job, now = new Date()) {
  let weight = PRIORITY_WEIGHT[priorityRank(job.priority)];
  weight *= URGENCY_WEIGHT[urgencyRank(job.urgency)];

  if (job.dueDate) {
    const today = now.toISOString().slice(0, 10);
    if (job.dueDate < today) weight *= 0.5; // overdue
    else if (job.dueDate === today) weight *= 0.75; // due today
  }

  const slaDue = earliestSlaDue(job.slas, now.getTime());
  if (slaDue !== null) {
    const left = slaDue - now.getTime();
    if (left <= 0) weight *= 0.5; // SLA already breached
    else if (left <= SLA_SOON_MS) weight *= 0.75; // SLA about to breach
  }

  return weight;
}

/**
 * Driving distance (km) and duration (minutes) between two points.
 * Uses the Ola Maps travel matrix when available for that pair; otherwise
 * falls back to straight-line Haversine distance stretched by `roadFactor`.
 */
export function legTravel(from, to, settings, travelMatrix = null) {
  const matrixLeg = travelMatrix?.get(pairKey(from, to)) ?? null;
  if (matrixLeg) {
    return {
      distanceKm: matrixLeg.distanceKm,
      travelMinutes: matrixLeg.travelMinutes
    };
  }

  const straightKm = haversineKm(from, to);
  const roadKm = straightKm * settings.roadFactor;
  return {
    distanceKm: straightKm,
    travelMinutes: (roadKm / settings.averageSpeedKmh) * 60
  };
}

/** Driving minutes between two points (Ola Maps when available, else Haversine). */
export function travelMinutes(from, to, settings, travelMatrix = null) {
  return legTravel(from, to, settings, travelMatrix).travelMinutes;
}

function hasCoordinates(point) {
  return Boolean(point) && isValidCoordinate(point.latitude, point.longitude);
}

const NO_TRAVEL = { distanceKm: null, travelMinutes: null, etaMinutes: null };

/**
 * Add drive and arrival estimates to jobs that are already in the order they
 * will be visited, starting at `origin` (may be null).
 *
 * Each job gets `order` (1-based), and, when it can be worked out,
 * `distanceKm` (from the previous stop), `travelMinutes` and `etaMinutes`
 * (minutes from now until arrival, including time on site at earlier stops).
 * A job without coordinates gets no estimate and is left out of the drive
 * chain: the next stop is measured from the last stop we could place.
 */
export function withTravel(orderedJobs, origin, settings, travelMatrix = null) {
  let position = hasCoordinates(origin) ? origin : null;
  let clock = 0;

  return orderedJobs.map((job, index) => {
    if (!position || !hasCoordinates(job)) {
      return { ...job, ...NO_TRAVEL, order: index + 1 };
    }

    const leg = legTravel(position, job, settings, travelMatrix);
    clock += leg.travelMinutes;

    const planned = {
      ...job,
      distanceKm: Math.round(leg.distanceKm * 10) / 10,
      travelMinutes: Math.round(leg.travelMinutes),
      etaMinutes: Math.round(clock),
      order: index + 1
    };

    clock += settings.onSiteMinutes;
    position = job;
    return planned;
  });
}

/**
 * "Best route": order jobs starting at `origin` (may be null), balancing
 * travel time against urgency. Returns a new array with the estimates from
 * withTravel. Jobs without coordinates come last, ordered by urgency; with
 * no origin every job is ordered by urgency only.
 */
export function planRoute(jobs, origin, settings, now = new Date(), travelMatrix = null) {
  const located = jobs.filter(hasCoordinates);
  const unlocated = jobs.filter((job) => !hasCoordinates(job));
  const ordered = [];

  if (hasCoordinates(origin)) {
    let position = origin;
    const remaining = [...located];

    while (remaining.length > 0) {
      let bestIndex = 0;
      let bestScore = Infinity;

      remaining.forEach((job, index) => {
        const score =
          (travelMinutes(position, job, settings, travelMatrix) + BASE_MINUTES) *
          urgencyWeight(job, now);
        if (score < bestScore) {
          bestScore = score;
          bestIndex = index;
        }
      });

      const [job] = remaining.splice(bestIndex, 1);
      ordered.push(job);
      position = job;
    }
  } else {
    // No position yet: order by urgency only.
    unlocated.push(...located);
  }

  const byUrgency = [...unlocated].sort(
    (a, b) => urgencyWeight(a, now) - urgencyWeight(b, now) || (a.dueDate || '9').localeCompare(b.dueDate || '9')
  );

  // Without an origin there is nowhere to drive from, so no estimates.
  const routed = withTravel(ordered, hasCoordinates(origin) ? origin : null, settings, travelMatrix);
  const rest = byUrgency.map((job) => ({ ...job, ...NO_TRAVEL }));

  return [...routed, ...rest].map((job, index) => ({ ...job, order: index + 1 }));
}
