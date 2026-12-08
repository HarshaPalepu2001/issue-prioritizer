// The trip engine: the order a technician should visit their jobs in, and
// the drive times and arrival times along that order. Pure functions, no
// Forge imports, so they can be unit tested.
//
// Two trips are planned here (lib/job-order.js chooses between them and the
// other work orders):
//   Best trip    the least driving from where the trip starts, through every
//                job, ending at the last job (planRoute, or bestOrder alone)
//   Round trip   the same, but the trip ends back at a place the technician
//                chose (their office, or where they started), so the
//                drive back counts too (bestOrder with `end`)
// Both go by the customers' addresses only: priority, urgency, SLA and due
// date have their own work orders and play no part here. Drive times are
// Ola Maps' (or the road estimate; see lib/distance.js travelBetween).
//
// Time of day: Ola's drive times are for traffic right now. Each leg is
// timed for when it will actually be driven (after the earlier drives and
// time on site), using `traffic`, from lib/traffic.js: traffic(m) is how
// much longer a drive takes when it starts m minutes from now (1 = as now).
// The leg about to be driven is therefore exactly Ola's. With time on site
// fixed, the least driving is the same as the earliest finish (or, on a
// round trip, the earliest return).
//
// The search is exact for up to MAX_EXACT_STOPS jobs: every order is
// considered, by dynamic programming over subsets, keeping the earliest
// arrival at each stop for each set of stops visited. (Exact as long as
// leaving later never gets you there earlier, which holds for the smooth
// traffic curve of lib/traffic.js.) Larger days start from nearest-first
// and improve it by moving and reversing stops.
// Without a start, a best trip is the shortest way through the jobs from
// whichever end is best.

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

/** True when the point has a usable latitude and longitude. */
export function hasCoordinates(point) {
  return Boolean(point) && isValidCoordinate(point.latitude, point.longitude);
}

const NO_TRAVEL = { distanceKm: null, travelMinutes: null, byRoad: null, etaMinutes: null };

/**
 * Drive along jobs that are already in the order they will be visited,
 * starting at `origin` (may be null), and say what that takes.
 *
 * Options:
 *   from  where the technician is now (default `origin`): each job's
 *         "from you" figures are measured from here. It differs from
 *         `origin` when a round trip starts at its base because the
 *         technician's position is not known; then there is no "from you".
 *   end   where the trip ends after the last job (a round trip's base), or
 *         null when it ends at the last job.
 *
 * Returns:
 *   jobs      each job with `order` (1-based) and, when it can be worked
 *             out, `distanceKm`, `travelMinutes`, `byRoad` from the
 *             technician right now (exactly as the dispatcher's queue page
 *             shows it), and `etaMinutes`: minutes from now until arrival in
 *             this order, each leg from the previous stop timed for the
 *             traffic when it is driven, plus time on site at every stop
 *             before it. A job without coordinates gets no estimate and is
 *             left out of the drive chain.
 *   clock     minutes from now until the technician leaves the last stop
 *             (null without an origin)
 *   position  the last point reached (the last located job, or origin)
 *   totalKm   road distance of the whole trip, the way back included
 *   byRoad    true when every leg of it is an Ola Maps road leg
 *   back      the way back to `end`: { distanceKm, travelMinutes, byRoad,
 *             etaMinutes } (etaMinutes: minutes from now until back), or null
 */
export function travelPlan(orderedJobs, origin, settings, travelMatrix = null, traffic = TRAFFIC_AS_NOW, options = {}) {
  const from = options.from === undefined ? origin : options.from;
  const end = hasCoordinates(options.end) ? options.end : null;
  let position = hasCoordinates(origin) ? origin : null;
  let clock = 0;
  let totalKm = 0;
  let byRoad = true;
  let visited = false;

  const jobs = orderedJobs.map((job, index) => {
    if (!position || !hasCoordinates(job)) {
      return { ...job, ...NO_TRAVEL, order: index + 1 };
    }

    if (visited) clock += settings.onSiteMinutes;
    const leg = travelBetween(position, job, settings, travelMatrix);
    clock += timedMinutes(leg.travelMinutes, clock, traffic);
    totalKm += leg.distanceKm;
    byRoad = byRoad && leg.byRoad;

    const fromTechnician = hasCoordinates(from) ? travelBetween(from, job, settings, travelMatrix) : null;
    visited = true;
    position = job;

    return {
      ...job,
      ...(fromTechnician ? { ...roundTravel(fromTechnician), byRoad: fromTechnician.byRoad } : NO_TRAVEL),
      etaMinutes: Math.round(clock),
      order: index + 1
    };
  });

  if (!position) return { jobs, clock: null, position: null, totalKm: null, byRoad: null, back: null };

  if (visited) clock += settings.onSiteMinutes;

  let back = null;
  if (end) {
    const leg = travelBetween(position, end, settings, travelMatrix);
    const arrive = clock + timedMinutes(leg.travelMinutes, clock, traffic);
    totalKm += leg.distanceKm;
    byRoad = byRoad && leg.byRoad;
    back = { ...roundTravel(leg), byRoad: leg.byRoad, etaMinutes: Math.round(arrive) };
  }

  return { jobs, clock, position, totalKm: Math.round(totalKm * 10) / 10, byRoad, back };
}

/**
 * Add drive and arrival estimates to jobs that are already in the order
 * they will be visited, starting at `origin` (the technician; may be null).
 * See travelPlan for the fields.
 */
export function withTravel(orderedJobs, origin, settings, travelMatrix = null, traffic = TRAFFIC_AS_NOW) {
  return travelPlan(orderedJobs, origin, settings, travelMatrix, traffic).jobs;
}

/**
 * Minutes from now until the trip of `order` (indexes) is over: the last
 * stop reached, or, with `end` (an index), back at `end` after time on site
 * at the last stop. It leaves index `start` at `startClock`; each drive is
 * timed for when it starts. `minutes` are the drive times right now.
 */
function finishOf(order, start, minutes, onSite, traffic, startClock, end) {
  let clock = startClock;
  let at = start;
  order.forEach((stop, i) => {
    if (i > 0) clock += onSite;
    clock += timedMinutes(minutes[at][stop], clock, traffic);
    at = stop;
  });
  if (end === null) return clock;
  clock += onSite;
  return clock + timedMinutes(minutes[at][end], clock, traffic);
}

/**
 * The order of stops 0..n-1 that ends the trip earliest, leaving stop `n`
 * (the start) at `startClock`, found exactly by dynamic programming over
 * subsets: for every set of visited stops and last stop, the earliest
 * arrival there. With `end` (an index), the trip is over when it gets back
 * there.
 */
function exactOrder(n, minutes, onSite, traffic, startClock, end) {
  const full = (1 << n) - 1;
  const best = new Float64Array((full + 1) * n).fill(Infinity);
  const from = new Int8Array((full + 1) * n).fill(-1);

  for (let stop = 0; stop < n; stop += 1) {
    best[(1 << stop) * n + stop] = startClock + timedMinutes(minutes[n][stop], startClock, traffic);
  }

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

  // When the trip is over if `last` is the final stop.
  const overAt = (last) => {
    const arrive = best[full * n + last];
    if (end === null) return arrive;
    const leaveAt = arrive + onSite;
    return leaveAt + timedMinutes(minutes[last][end], leaveAt, traffic);
  };

  let last = 0;
  for (let stop = 1; stop < n; stop += 1) if (overAt(stop) < overAt(last) - 1e-9) last = stop;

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
 * keep moving single stops and reversing stretches while that ends the trip
 * earlier.
 */
function improvedOrder(n, minutes, onSite, traffic, startClock, end) {
  let order = [];
  const left = new Set(Array.from({ length: n }, (_, i) => i));
  for (let at = n, clock = startClock; left.size; ) {
    const leaveAt = order.length > 0 ? clock + onSite : startClock;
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

  let current = finishOf(order, n, minutes, onSite, traffic, startClock, end);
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
          const finish = finishOf(candidate, n, minutes, onSite, traffic, startClock, end);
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

/** Jobs in a stable order (by issue key), so equal plans always come out the same. */
export function byKey(jobs) {
  return [...jobs].sort((a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
}

/**
 * The located `jobs` in the order that ends the trip earliest: leaving
 * `start` (may be null: then any job may be first) `startClock` minutes
 * from now and, with `end`, finishing back there. Only jobs with
 * coordinates are planned; the caller places the rest.
 */
export function bestOrder(jobs, start, settings, travelMatrix = null, traffic = TRAFFIC_AS_NOW, options = {}) {
  const located = byKey(jobs.filter(hasCoordinates));
  if (located.length === 0) return [];

  const startClock = options.startClock > 0 ? options.startClock : 0;
  const from = hasCoordinates(start) ? start : null;
  const end = hasCoordinates(options.end) ? options.end : null;

  // Driving minutes between every pair; index n is the start and n + 1 the
  // end. With no start, leaving from "the start" costs nothing, so any job
  // may be first.
  const n = located.length;
  const points = [...located, from, end];
  const minutes = points.map((a, i) =>
    points.map((b, j) => (i === j || !a || !b ? 0 : travelBetween(a, b, settings, travelMatrix).travelMinutes))
  );
  const endIndex = end ? n + 1 : null;
  const order =
    n <= MAX_EXACT_STOPS
      ? exactOrder(n, minutes, settings.onSiteMinutes, traffic, startClock, endIndex)
      : improvedOrder(n, minutes, settings.onSiteMinutes, traffic, startClock, endIndex);
  return order.map((i) => located[i]);
}

/** Jobs without coordinates: oldest request first. */
export function oldestFirst(jobs) {
  return [...jobs].sort((a, b) => (a.created || '').localeCompare(b.created || ''));
}

/**
 * "Best trip": the jobs in the order with the least total driving from
 * `origin`, each drive timed for the traffic when it is driven (see the top
 * of this file), with the estimates from withTravel. With no origin, the
 * shortest way through the jobs from either end, with no estimates. Jobs
 * without coordinates come last, oldest request first.
 */
export function planRoute(jobs, origin, settings, now = new Date(), travelMatrix = null, traffic = TRAFFIC_AS_NOW) {
  const start = hasCoordinates(origin) ? origin : null;
  const ordered = bestOrder(jobs, start, settings, travelMatrix, traffic);
  const unlocated = oldestFirst(byKey(jobs.filter((job) => !hasCoordinates(job))));

  // Without an origin there is nowhere to drive from, so no estimates.
  const routed = withTravel(ordered, start, settings, travelMatrix, traffic);
  const rest = unlocated.map((job) => ({ ...job, ...NO_TRAVEL }));

  return [...routed, ...rest].map((job, index) => ({ ...job, order: index + 1 }));
}
