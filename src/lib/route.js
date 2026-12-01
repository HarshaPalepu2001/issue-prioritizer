// Plans the order a technician should visit their jobs in, and the drive
// times and arrival times along that order. Pure functions, no Forge
// imports, so they can be unit tested.
//
// "Best route" (planRoute) goes by the customers' addresses only: it is the
// order with the least total driving from where the technician is, planned
// for the whole day at once (not one hop at a time). Priority, urgency, SLA
// and due date have their own work orders (lib/job-order.js) and play no
// part here. Drive times are Ola Maps' (or the road estimate; see
// lib/distance.js travelBetween).
//
// The search is exact for up to MAX_EXACT_STOPS jobs: every order is
// considered, by dynamic programming over subsets. Larger days start from
// nearest-first and improve it by moving and reversing stops.
// Without the technician's position, it is the shortest way through the
// jobs from whichever end is best.

import { isValidCoordinate, roundTravel, travelBetween } from './distance.js';

// Days up to this many jobs are searched exactly: about 2^12 × 12 × 12
// steps, a few milliseconds.
const MAX_EXACT_STOPS = 12;

/**
 * Driving distance (km) and duration (minutes) between two points: Ola Maps'
 * road leg when available, else the road estimate (see travelBetween).
 */
export function legTravel(from, to, settings, travelMatrix = null) {
  return travelBetween(from, to, settings, travelMatrix);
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

/** Total driving along `order` (indexes), starting at index `start`. */
function driveOf(order, start, minutes) {
  let total = 0;
  let at = start;
  for (const stop of order) {
    total += minutes[at][stop];
    at = stop;
  }
  return total;
}

/**
 * The order of stops 0..n-1 with the least driving from stop `n` (the
 * start), found exactly by dynamic programming over subsets: for every set
 * of visited stops and last stop, the least driving to get there.
 */
function exactOrder(n, minutes) {
  const full = (1 << n) - 1;
  const best = new Float64Array((full + 1) * n).fill(Infinity);
  const from = new Int8Array((full + 1) * n).fill(-1);

  for (let stop = 0; stop < n; stop += 1) best[(1 << stop) * n + stop] = minutes[n][stop];

  for (let mask = 1; mask <= full; mask += 1) {
    for (let last = 0; last < n; last += 1) {
      const here = best[mask * n + last];
      if (!(mask & (1 << last)) || here === Infinity) continue;
      for (let next = 0; next < n; next += 1) {
        if (mask & (1 << next)) continue;
        const to = (mask | (1 << next)) * n + next;
        // Strictly shorter only, so ties keep the first plan found.
        if (here + minutes[last][next] < best[to] - 1e-9) {
          best[to] = here + minutes[last][next];
          from[to] = last;
        }
      }
    }
  }

  let last = 0;
  for (let stop = 1; stop < n; stop += 1) if (best[full * n + stop] < best[full * n + last] - 1e-9) last = stop;

  const order = [];
  for (let mask = full; last !== -1; ) {
    order.unshift(last);
    const previous = from[mask * n + last];
    mask &= ~(1 << last);
    last = previous;
  }
  return order;
}

/**
 * Large days: start nearest-first, then keep moving single stops and
 * reversing stretches while that shortens the drive.
 */
function improvedOrder(n, minutes) {
  let order = [];
  const left = new Set(Array.from({ length: n }, (_, i) => i));
  for (let at = n; left.size; ) {
    let next = null;
    for (const stop of left) if (next === null || minutes[at][stop] < minutes[at][next]) next = stop;
    order.push(next);
    left.delete(next);
    at = next;
  }

  let current = driveOf(order, n, minutes);
  for (let improved = true; improved; ) {
    improved = false;
    for (let i = 0; i < n && !improved; i += 1) {
      for (let j = 0; j < n && !improved; j += 1) {
        if (i === j) continue;
        const moved = [...order];
        moved.splice(j, 0, ...moved.splice(i, 1));
        const reversed = i < j ? [...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)] : null;
        for (const candidate of [moved, reversed]) {
          if (!candidate) continue;
          const drive = driveOf(candidate, n, minutes);
          if (drive < current - 1e-9) {
            order = candidate;
            current = drive;
            improved = true;
            break;
          }
        }
      }
    }
  }
  return order;
}

/**
 * "Best route": the jobs in the order with the least total driving from
 * `origin` (see the top of this file), with the estimates from withTravel.
 * With no origin, the shortest way through the jobs from either end, with no
 * estimates. Jobs without coordinates come last, oldest request first.
 */
export function planRoute(jobs, origin, settings, now = new Date(), travelMatrix = null) {
  // A stable starting order, so equal plans always come out the same.
  const sorted = [...jobs].sort((a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
  const located = sorted.filter(hasCoordinates);
  const unlocated = sorted.filter((job) => !hasCoordinates(job));
  const start = hasCoordinates(origin) ? origin : null;

  let ordered = [];
  if (located.length > 0) {
    // Driving minutes between every pair; index n is the start. With no
    // start, leaving from "the start" costs nothing, so any job may be first.
    const n = located.length;
    const points = [...located, start];
    const minutes = points.map((from, i) =>
      points.map((to, j) => (i === j || !from || !to ? 0 : travelBetween(from, to, settings, travelMatrix).travelMinutes))
    );
    const order = n <= MAX_EXACT_STOPS ? exactOrder(n, minutes) : improvedOrder(n, minutes);
    ordered = order.map((i) => located[i]);
  }

  const oldestFirst = [...unlocated].sort((a, b) => (a.created || '').localeCompare(b.created || ''));

  // Without an origin there is nowhere to drive from, so no estimates.
  const routed = withTravel(ordered, start, settings, travelMatrix);
  const rest = oldestFirst.map((job) => ({ ...job, ...NO_TRAVEL }));

  return [...routed, ...rest].map((job, index) => ({ ...job, order: index + 1 }));
}
