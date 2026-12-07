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
// Time of day: Ola's drive times are for traffic right now. Each leg is
// timed for when it will actually be driven (after the earlier drives and
// time on site), using `traffic`, from lib/traffic.js: traffic(m) is how
// much longer a drive takes when it starts m minutes from now (1 = as now).
// The leg about to be driven is therefore exactly Ola's. With time on site
// fixed, the least driving is the same as the earliest finish to the day.
//
// The search is exact for up to MAX_EXACT_STOPS jobs: every order is
// considered, by dynamic programming over subsets, keeping the earliest
// arrival at each stop for each set of stops visited. (Exact as long as
// leaving later never gets you there earlier, which holds for the smooth
// traffic curve of lib/traffic.js.) Larger days start from nearest-first
// and improve it by moving and reversing stops.
// Without the technician's position, it is the shortest way through the
// jobs from whichever end is best.

import { isValidCoordinate, roundTravel, travelBetween } from './distance.js';

// Days up to this many jobs are searched exactly: about 2^12 × 12 × 12
// steps, a few milliseconds.
const MAX_EXACT_STOPS = 12;

/** No time-of-day traffic: every drive takes as long as it would now. */
export const TRAFFIC_AS_NOW = () => 1;

/**
 * Minutes a drive takes when it starts `departAt` minutes from now:
 * `minutesNow` (Ola's live time, or the road estimate) scaled by the traffic
 * halfway along it, so a drive that runs into the rush is slowed for the
 * part of it that is in the rush.
 */
export function timedMinutes(minutesNow, departAt, traffic = TRAFFIC_AS_NOW) {
  if (!(minutesNow > 0)) return 0;
  const firstGuess = minutesNow * traffic(departAt);
  return minutesNow * traffic(departAt + firstGuess / 2);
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
 *       (that is, right now: the "from you" on each card)
 *   `etaMinutes`  minutes from now until arrival when the jobs are done in
 *       this order: each leg from the previous stop, timed for the traffic
 *       when it is driven (see timedMinutes), plus time on site
 * A job without coordinates gets no estimate and is left out of the drive
 * chain: the next stop is measured from the last stop we could place.
 */
export function withTravel(orderedJobs, origin, settings, travelMatrix = null, traffic = TRAFFIC_AS_NOW) {
  let position = hasCoordinates(origin) ? origin : null;
  let clock = 0;

  return orderedJobs.map((job, index) => {
    if (!position || !hasCoordinates(job)) {
      return { ...job, ...NO_TRAVEL, order: index + 1 };
    }

    clock += timedMinutes(travelBetween(position, job, settings, travelMatrix).travelMinutes, clock, traffic);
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

/**
 * When the last stop of `order` (indexes) is reached, in minutes from now,
 * starting at index `start`: each drive timed for when it starts, and time
 * on site at every stop before it. `minutes` are the drive times right now.
 */
function finishOf(order, start, minutes, onSite, traffic) {
  let clock = 0;
  let at = start;
  order.forEach((stop, i) => {
    if (i > 0) clock += onSite;
    clock += timedMinutes(minutes[at][stop], clock, traffic);
    at = stop;
  });
  return clock;
}

/**
 * The order of stops 0..n-1 that reaches the last stop earliest from stop
 * `n` (the start), found exactly by dynamic programming over subsets: for
 * every set of visited stops and last stop, the earliest arrival there.
 */
function exactOrder(n, minutes, onSite, traffic) {
  const full = (1 << n) - 1;
  const best = new Float64Array((full + 1) * n).fill(Infinity);
  const from = new Int8Array((full + 1) * n).fill(-1);

  for (let stop = 0; stop < n; stop += 1) best[(1 << stop) * n + stop] = timedMinutes(minutes[n][stop], 0, traffic);

  for (let mask = 1; mask <= full; mask += 1) {
    for (let last = 0; last < n; last += 1) {
      const here = best[mask * n + last];
      if (!(mask & (1 << last)) || here === Infinity) continue;
      const leaveAt = here + onSite;
      for (let next = 0; next < n; next += 1) {
        if (mask & (1 << next)) continue;
        const to = (mask | (1 << next)) * n + next;
        const arrive = leaveAt + timedMinutes(minutes[last][next], leaveAt, traffic);
        // Strictly earlier only, so ties keep the first plan found.
        if (arrive < best[to] - 1e-9) {
          best[to] = arrive;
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
 * Large days: start nearest-first (by the drive as it will be timed), then
 * keep moving single stops and reversing stretches while that gets the day
 * done earlier.
 */
function improvedOrder(n, minutes, onSite, traffic) {
  let order = [];
  const left = new Set(Array.from({ length: n }, (_, i) => i));
  for (let at = n, clock = 0; left.size; ) {
    const leaveAt = order.length > 0 ? clock + onSite : 0;
    let next = null;
    let nextMinutes = Infinity;
    for (const stop of left) {
      const drive = timedMinutes(minutes[at][stop], leaveAt, traffic);
      if (drive < nextMinutes) {
        next = stop;
        nextMinutes = drive;
      }
    }
    order.push(next);
    left.delete(next);
    clock = leaveAt + nextMinutes;
    at = next;
  }

  let current = finishOf(order, n, minutes, onSite, traffic);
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
          const finish = finishOf(candidate, n, minutes, onSite, traffic);
          if (finish < current - 1e-9) {
            order = candidate;
            current = finish;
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
 * `origin`, each drive timed for the traffic when it is driven (see the top
 * of this file), with the estimates from withTravel. With no origin, the
 * shortest way through the jobs from either end, with no estimates. Jobs
 * without coordinates come last, oldest request first.
 */
export function planRoute(jobs, origin, settings, now = new Date(), travelMatrix = null, traffic = TRAFFIC_AS_NOW) {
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
    const order =
      n <= MAX_EXACT_STOPS
        ? exactOrder(n, minutes, settings.onSiteMinutes, traffic)
        : improvedOrder(n, minutes, settings.onSiteMinutes, traffic);
    ordered = order.map((i) => located[i]);
  }

  const oldestFirst = [...unlocated].sort((a, b) => (a.created || '').localeCompare(b.created || ''));

  // Without an origin there is nowhere to drive from, so no estimates.
  const routed = withTravel(ordered, start, settings, travelMatrix, traffic);
  const rest = oldestFirst.map((job) => ({ ...job, ...NO_TRAVEL }));

  return [...routed, ...rest].map((job, index) => ({ ...job, order: index + 1 }));
}
