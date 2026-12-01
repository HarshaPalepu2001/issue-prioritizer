// Reading Jira Service Management SLA fields ("Time to done", "Time to
// first response", ...). Pure functions, no Forge imports, so they can be
// unit tested.
//
// The Jira REST API returns an SLA field like this (trimmed):
//
//   { name: 'Time to done',
//     ongoingCycle: {
//       breached: false, paused: false,
//       breachTime:    { epochMillis: 1764230400000 },
//       remainingTime: { millis: 7200000 },
//       goalDuration:  { millis: 57600000 } },
//     completedCycles: [ { breached: false, goalDuration: {...}, ... } ] }
//
// The "ongoing cycle" is the clock still running for the current piece of
// work, so it is what a technician cares about. A completed cycle only tells
// whether the goal was met.
//
// What we keep per SLA (small, and stable between reads so the job cache
// does not see a "change" every time it re-reads an issue):
//
//   { name, state, dueAt, remainingMs, goalMs }
//
//   state        'running' | 'breached' | 'paused' | 'met' | 'missed'
//   dueAt        ISO time the goal is (or was) breached, for running and
//                breached clocks. An absolute time stays correct while the
//                value sits in the cache.
//   remainingMs  time left on a paused clock (it does not count down while
//                paused, so an absolute time would be wrong).
//   goalMs       the goal itself, e.g. 16 hours.

const millis = (duration) => (Number.isFinite(duration?.millis) ? duration.millis : null);

/**
 * Summarise one SLA field value. Returns null when the field is empty (the
 * SLA does not apply to this request).
 */
export function summarizeSla(value, fallbackName, now = Date.now()) {
  if (!value || typeof value !== 'object') return null;

  const name = value.name || fallbackName || 'SLA';
  const cycle = value.ongoingCycle;

  if (cycle) {
    const goalMs = millis(cycle.goalDuration);
    const remainingMs = millis(cycle.remainingTime);

    if (cycle.paused) {
      return { name, state: 'paused', dueAt: null, remainingMs, goalMs };
    }

    // Prefer Jira's own breach time: it already allows for the SLA calendar
    // (working hours, holidays). Fall back to "now + time left".
    let dueMs = Number.isFinite(cycle.breachTime?.epochMillis) ? cycle.breachTime.epochMillis : null;
    if (dueMs === null && remainingMs !== null) {
      // Rounded to the minute so repeated reads give the same value.
      dueMs = Math.round((now + remainingMs) / 60000) * 60000;
    }

    return {
      name,
      state: cycle.breached || (remainingMs !== null && remainingMs < 0) ? 'breached' : 'running',
      dueAt: dueMs === null ? null : new Date(dueMs).toISOString(),
      remainingMs: null,
      goalMs
    };
  }

  const cycles = Array.isArray(value.completedCycles) ? value.completedCycles : [];
  const last = cycles[cycles.length - 1];
  if (!last) return null;

  return {
    name,
    state: last.breached ? 'missed' : 'met',
    dueAt: null,
    remainingMs: null,
    goalMs: millis(last.goalDuration)
  };
}

/**
 * When one SLA clock runs out, in epoch milliseconds, or null when it is not
 * counting (met, missed, unknown). A paused clock is treated as if it resumed
 * now, so "2 hours left, paused" sorts like "2 hours left".
 */
export function slaDueTime(sla, now = Date.now()) {
  if (!sla) return null;

  if (sla.state === 'paused') {
    return Number.isFinite(sla.remainingMs) ? now + sla.remainingMs : null;
  }

  if (sla.state === 'running' || sla.state === 'breached') {
    const due = Date.parse(sla.dueAt);
    return Number.isFinite(due) ? due : null;
  }

  return null;
}

/** The soonest-due SLA time across a job's SLAs, or null when none is counting. */
export function earliestSlaDue(slas, now = Date.now()) {
  let earliest = null;

  for (const sla of Array.isArray(slas) ? slas : []) {
    const due = slaDueTime(sla, now);
    if (due !== null && (earliest === null || due < earliest)) earliest = due;
  }

  return earliest;
}
