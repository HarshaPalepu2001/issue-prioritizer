// Plans the order a technician should visit their jobs in, and the drive
// times and arrival times along that order. Pure functions, no Forge
// imports, so they can be unit tested.
//
// "Best route" (planRoute) plans the whole day at once, not one hop at a
// time. Its rules, in order:
//   1. Emergencies first: Emergency or Highest priority, or Critical urgency
//      (isEmergency). Among themselves, rules 2 and 3 apply.
//   2. Keep every SLA that can still be kept: the order misses as few
//      running SLA clocks as possible (a job is on time if it is reached
//      before its SLA runs out). An SLA already breached, paused, or
//      unreachable whatever the order changes nothing.
//   3. Then the least total driving (Ola Maps drive times, or the road
//      estimate; see lib/distance.js travelBetween).
// The search is exact for up to MAX_EXACT_STOPS jobs (every order is
// considered, by dynamic programming over subsets); larger days start from
// two simple plans and improve them by moving and reversing stops.
//
// Without the technician's position, jobs are ordered by urgencyWeight.

import { isValidCoordinate, roundTravel, travelBetween } from './distance.js';
import { pairKey } from './ola-maps.js';
import { priorityRank, urgencyRank } from './ranking.js';
import { earliestSlaDue, slaDueTime } from './sla.js';

// Weight by priority rank (see lib/ranking.js). Lower weight = visited sooner.
//                        Emergency, Highest, High, Medium, Low, Lowest
const PRIORITY_WEIGHT = [0.25, 0.3, 0.6, 1, 1.4, 1.8];

// Weight by urgency rank: only Critical and High change the plan.
//                        Critical, High, Medium, Low, not set
const URGENCY_WEIGHT = [0.7, 0.85, 1, 1, 1];

// An SLA with less than this left counts as "due soon".
const SLA_SOON_MS = 2 * 3600000;

// Days up to this many jobs (per group) are searched exactly: about
// 2^12 × 12 × 12 steps, a few milliseconds.
const MAX_EXACT_STOPS = 12;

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
 * Driving distance (km) and duration (minutes) between two points: Ola Maps'
 * road leg when available, else the road estimate (see travelBetween).
 */
export function legTravel(from, to, settings, travelMatrix = null) {
  return travelBetween(from, to, settings, travelMatrix);
}

/** Driving minutes between two points (Ola Maps when available, else the road estimate). */
export function travelMinutes(from, to, settings, travelMatrix = null) {
  return legTravel(from, to, settings, travelMatrix).travelMinutes;
}

function hasCoordinates(point) {
  return Boolean(point) && isValidCoordinate(point.latitude, point.longitude);
}

const NO_TRAVEL = { distanceKm: null, travelMinutes: null, byRoad: null, etaMinutes: null };

/**
 * Add drive and arrival estimates to jobs that are already in the order they
 * will be visited, starting at `origin` (the technician; may be null).
 *
 * Each job gets `order` (1-based), and, when it can be worked out:
 *   `distanceKm`, `travelMinutes`, `byRoad`  from the technician to the job,
 *       exactly as the dispatcher's queue page shows it (travelBetween)
 *   `etaMinutes`  minutes from now until arrival when the jobs are done in
 *       this order: each leg from the previous stop, plus time on site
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

    clock += legTravel(position, job, settings, travelMatrix).travelMinutes;
    const fromTechnician = travelBetween(origin, job, settings, travelMatrix);

    const planned = {
      ...job,
      ...roundTravel(fromTechnician),
      byRoad: fromTechnician.byRoad,
      etaMinutes: Math.round(clock),
      order: index + 1
    };

    clock += settings.onSiteMinutes;
    position = job;
    return planned;
  });
}

/** True for work that goes before everything else: Emergency or Highest priority, or Critical urgency. */
export function isEmergency(job) {
  return priorityRank(job.priority) <= 1 || urgencyRank(job.urgency) === 0;
}

/**
 * Minutes from `now` until the job's soonest running SLA clock runs out, or
 * null when no clock is running toward a future deadline (none, met,
 * breached, or paused: a paused clock cannot run out while paused).
 */
export function slaDeadlineMinutes(job, now = new Date()) {
  let soonest = null;
  for (const sla of Array.isArray(job.slas) ? job.slas : []) {
    if (sla?.state !== 'running') continue;
    const due = slaDueTime(sla, now.getTime());
    if (due !== null && due > now.getTime() && (soonest === null || due < soonest)) soonest = due;
  }
  return soonest === null ? null : (soonest - now.getTime()) / 60000;
}

/** Compare two plans' costs: fewer missed SLAs first, then less driving. */
const better = (a, b) => a.missed < b.missed || (a.missed === b.missed && a.drive < b.drive - 1e-9);

/**
 * Cost of visiting `order` (indexes into the stops) starting at stop index
 * `start` at minute `startClock`: `{ missed, drive, end }` where `end` is
 * when the last visit is over.
 */
function costOf(order, start, startClock, minutes, deadlines, onSite) {
  let at = start;
  let clock = startClock;
  let drive = 0;
  let missed = 0;
  for (const stop of order) {
    drive += minutes[at][stop];
    clock += minutes[at][stop];
    if (deadlines[stop] !== null && clock > deadlines[stop]) missed += 1;
    clock += onSite;
    at = stop;
  }
  return { missed, drive, end: clock };
}

/**
 * Exact search over every order of `n` stops (indexes 0..n-1, start = n), by
 * dynamic programming over subsets. Each state (visited set, last stop)
 * keeps the plans no other plan beats on both missed SLAs and driving, so
 * the best full plan is never thrown away.
 */
function exactOrder(n, startClock, minutes, deadlines, onSite) {
  const full = (1 << n) - 1;
  const labels = new Map(); // mask * n + last → [{ missed, drive, stop, parent }]
  const key = (mask, last) => mask * n + last;

  // `a` is at least as good as `b` on both counts.
  const covers = (a, b) => a.missed <= b.missed && a.drive <= b.drive + 1e-9;
  const add = (mask, last, label) => {
    const list = labels.get(key(mask, last)) || [];
    if (list.some((other) => covers(other, label))) return;
    labels.set(key(mask, last), [...list.filter((other) => !covers(label, other)), label]);
  };

  const visitCount = (mask) => { let c = 0; for (let m = mask; m; m &= m - 1) c += 1; return c; };
  const extend = (mask, from, label, visits) => {
    for (let stop = 0; stop < n; stop += 1) {
      if (mask & (1 << stop)) continue;
      const arrival = startClock + label.drive + minutes[from][stop] + visits * onSite;
      const late = deadlines[stop] !== null && arrival > deadlines[stop] ? 1 : 0;
      add(mask | (1 << stop), stop, { missed: label.missed + late, drive: label.drive + minutes[from][stop], stop, parent: label });
    }
  };

  extend(0, n, { missed: 0, drive: 0, stop: n, parent: null }, 0);
  for (let mask = 1; mask < full; mask += 1) {
    const visits = visitCount(mask);
    for (let last = 0; last < n; last += 1) {
      for (const label of labels.get(key(mask, last)) || []) extend(mask, last, label, visits);
    }
  }

  let best = null;
  for (let last = 0; last < n; last += 1) {
    for (const label of labels.get(key(full, last)) || []) if (!best || better(label, best)) best = label;
  }

  const order = [];
  for (let label = best; label && label.stop !== n; label = label.parent) order.unshift(label.stop);
  return order;
}

/**
 * Large days: start from nearest-first and from "soonest SLA first", then
 * keep moving single stops and reversing stretches while that makes the plan
 * better (fewer missed SLAs, then less driving).
 */
function improvedOrder(n, startClock, minutes, deadlines, onSite) {
  const cost = (order) => costOf(order, n, startClock, minutes, deadlines, onSite);

  const nearestFirst = [];
  const left = new Set(Array.from({ length: n }, (_, i) => i));
  for (let at = n; left.size; ) {
    let next = null;
    for (const stop of left) if (next === null || minutes[at][stop] < minutes[at][next]) next = stop;
    nearestFirst.push(next);
    left.delete(next);
    at = next;
  }
  const soonestFirst = [...nearestFirst].sort((a, b) => (deadlines[a] ?? Infinity) - (deadlines[b] ?? Infinity));

  let best = null;
  for (const seed of [nearestFirst, soonestFirst]) {
    let order = seed;
    let current = cost(order);
    for (let improved = true; improved; ) {
      improved = false;
      for (let i = 0; i < n && !improved; i += 1) {
        for (let j = 0; j < n && !improved; j += 1) {
          if (i === j) continue;
          // Move stop i to position j.
          const moved = [...order];
          const [stop] = moved.splice(i, 1);
          moved.splice(j, 0, stop);
          // Reverse the stretch i..j.
          const reversed = i < j ? [...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)] : null;
          for (const candidate of [moved, reversed]) {
            if (!candidate) continue;
            const candidateCost = cost(candidate);
            if (better(candidateCost, current)) {
              order = candidate;
              current = candidateCost;
              improved = true;
              break;
            }
          }
        }
      }
    }
    if (!best || better(current, best.cost)) best = { order, cost: current };
  }
  return best.order;
}

/**
 * Best order for `jobs` from `start` (a point), beginning at minute
 * `startClock`. Returns `{ order, end, last }`: the jobs in order, the minute
 * the last visit is over, and the last job (or `start` when there are none).
 */
function bestOrder(jobs, start, startClock, settings, travelMatrix, now) {
  if (jobs.length === 0) return { order: [], end: startClock, last: start };

  const points = [...jobs, start];
  const minutes = points.map((from) => points.map((to) => (from === to ? 0 : travelBetween(from, to, settings, travelMatrix).travelMinutes)));
  const deadlines = jobs.map((job) => slaDeadlineMinutes(job, now));
  const n = jobs.length;

  const indexes = n <= MAX_EXACT_STOPS
    ? exactOrder(n, startClock, minutes, deadlines, settings.onSiteMinutes)
    : improvedOrder(n, startClock, minutes, deadlines, settings.onSiteMinutes);
  const { end } = costOf(indexes, n, startClock, minutes, deadlines, settings.onSiteMinutes);
  const order = indexes.map((i) => jobs[i]);
  return { order, end, last: order[order.length - 1] };
}

/**
 * "Best route": order jobs starting at `origin` (may be null) by the rules
 * at the top of this file. Returns a new array with the estimates from
 * withTravel. Jobs without coordinates come last, ordered by urgency; with
 * no origin every job is ordered by urgency only.
 */
export function planRoute(jobs, origin, settings, now = new Date(), travelMatrix = null) {
  // A stable starting order (by key), so equal plans always come out the same.
  const sorted = [...jobs].sort((a, b) => String(a.key).localeCompare(String(b.key)));
  const located = sorted.filter(hasCoordinates);
  const unlocated = sorted.filter((job) => !hasCoordinates(job));
  const ordered = [];

  if (hasCoordinates(origin)) {
    // Emergencies first, then everything else from where they end.
    const emergencies = bestOrder(located.filter(isEmergency), origin, 0, settings, travelMatrix, now);
    const others = bestOrder(
      located.filter((job) => !isEmergency(job)), emergencies.last, emergencies.end, settings, travelMatrix, now
    );
    ordered.push(...emergencies.order, ...others.order);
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
