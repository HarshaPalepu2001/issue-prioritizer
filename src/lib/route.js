// Plans the order a technician should visit their jobs in. Pure functions,
// no Forge imports, so they can be unit tested.
//
// The plan balances travel time against urgency: at each step it picks the
// job with the lowest "weighted travel time", where urgent or overdue jobs
// have their travel time scaled down. So an urgent job 20 minutes away can
// come before a routine job next door, but a routine job on the way is not
// skipped for a slightly more important one across town.

import { haversineKm, isValidCoordinate } from './distance.js';

// Lower weight = visited sooner.
const PRIORITY_WEIGHT = {
  Highest: 0.3,
  Critical: 0.3,
  Blocker: 0.3,
  High: 0.6,
  Medium: 1,
  Low: 1.4,
  Lowest: 1.8
};

// A job with travel time 0 still needs some cost so urgency can win.
const BASE_MINUTES = 5;

/** Urgency weight of a job from its priority and due date. */
export function urgencyWeight(job, now = new Date()) {
  let weight = PRIORITY_WEIGHT[job.priority] ?? 1;

  if (job.dueDate) {
    const today = now.toISOString().slice(0, 10);
    if (job.dueDate < today) weight *= 0.5; // overdue
    else if (job.dueDate === today) weight *= 0.75; // due today
  }

  return weight;
}

/** Driving minutes between two points, estimated from straight-line distance. */
export function travelMinutes(from, to, settings) {
  const km = haversineKm(from, to) * settings.roadFactor;
  return (km / settings.averageSpeedKmh) * 60;
}

function hasCoordinates(point) {
  return Boolean(point) && isValidCoordinate(point.latitude, point.longitude);
}

/**
 * Order jobs into a route starting at `origin` (may be null).
 *
 * Returns a new array; each job gets `order` (1-based), and, when it can be
 * worked out, `distanceKm` (from the previous stop), `travelMinutes` and
 * `etaMinutes` (minutes from now until arrival). Jobs without coordinates
 * come last, ordered by urgency.
 */
export function planRoute(jobs, origin, settings, now = new Date()) {
  const located = jobs.filter(hasCoordinates);
  const unlocated = jobs.filter((job) => !hasCoordinates(job));
  const route = [];

  if (hasCoordinates(origin)) {
    let position = origin;
    let clock = 0;
    const remaining = [...located];

    while (remaining.length > 0) {
      let bestIndex = 0;
      let bestScore = Infinity;

      remaining.forEach((job, index) => {
        const score = (travelMinutes(position, job, settings) + BASE_MINUTES) * urgencyWeight(job, now);
        if (score < bestScore) {
          bestScore = score;
          bestIndex = index;
        }
      });

      const [job] = remaining.splice(bestIndex, 1);
      const minutes = travelMinutes(position, job, settings);
      clock += minutes;

      route.push({
        ...job,
        distanceKm: Math.round(haversineKm(position, job) * 10) / 10,
        travelMinutes: Math.round(minutes),
        etaMinutes: Math.round(clock)
      });

      clock += settings.onSiteMinutes;
      position = job;
    }
  } else {
    // No position yet: order by urgency only.
    unlocated.push(...located);
  }

  const byUrgency = [...unlocated].sort(
    (a, b) => urgencyWeight(a, now) - urgencyWeight(b, now) || (a.dueDate || '9').localeCompare(b.dueDate || '9')
  );

  for (const job of byUrgency) {
    route.push({ ...job, distanceKm: null, travelMinutes: null, etaMinutes: null });
  }

  return route.map((job, index) => ({ ...job, order: index + 1 }));
}
