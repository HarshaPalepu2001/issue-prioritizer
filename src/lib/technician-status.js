// A technician's status, combined from three separately stored records, and
// what dispatchers may see of it.
//
// The records are kept apart so that no write can undo another one:
//   duty     { onDuty, dayStartedAt, dayEndedAt }  written only by "start my
//            day" and "end my day"
//   position { latitude, longitude, accuracy, recordedAt, receivedAt, kind }
//            where the technician was last (lastKnownPosition below). kind:
//            'gps'  their open trip's live reading
//            'site' the visit their last trip ended at, with `isApproximate`
//                   and their `arrival` where known (lib/mobile-trips.js
//                   endedPosition)
//            'day'  where they pressed "start my day" (Harsha, 27 Dec)
//            none   an arrival on a plain job
//   jobs     { nextJob, currentJob, openJobs }  written by job actions
//
// A technician's live position is shared only while they are on duty, and
// only if it was received after their current day started. So a location
// upload that finishes just after "end my day" (or a leftover position from
// a previous day) is never shown. The location trail kept for audit is
// separate (see sessions.js) and is never sent to the dispatcher view.
// No Forge imports, so this is unit tested.

/** Status fields that reveal where a technician is. */
export const HIDDEN_POSITION = Object.freeze({
  latitude: null,
  longitude: null,
  accuracy: null,
  recordedAt: null
});

const latestTime = (...times) => times.filter(Boolean).sort().pop() || null;

// ── Jobs done today ─────────────────────────────────────────────────────────
// Each job a technician closes from the app is remembered as
// { key, summary, doneAt } so their day can show "2 of 5 done" and fill its
// progress bar. Only today's entries count, "today" being the calendar day
// where the technicians work (the site's settings), so the list starts
// empty every morning without a scheduled clean-up.

/** The calendar date ("2026-12-03") of `time` in `timeZone`. */
export function localDate(time, timeZone) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return null;
  // en-CA formats as YYYY-MM-DD.
  return date.toLocaleDateString('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** The entries of `doneList` that were done on the same local day as `now`. */
export function doneToday(doneList, now, timeZone) {
  if (!Array.isArray(doneList)) return [];
  const today = localDate(now, timeZone);
  return doneList.filter((entry) => entry && entry.key && localDate(entry.doneAt, timeZone) === today);
}

/**
 * `doneList` with `entry` ({ key, summary, doneAt }) added: older days are
 * dropped, and a job closed twice (reopened, then closed again) counts once,
 * at its latest time.
 */
export function addDone(doneList, entry, timeZone) {
  const kept = doneToday(doneList, entry.doneAt, timeZone).filter((item) => item.key !== entry.key);
  return [...kept, { key: entry.key, summary: entry.summary || '', doneAt: entry.doneAt }];
}

/**
 * Where dispatch measures a technician from: their trip's own position while
 * it is open; after it, the newer of where it ended and `position`, the last
 * one kept outside trips. `trip` is their last one (lib/mobile-trips.js lastTrip).
 */
export function lastKnownPosition(trip, tripPosition, position) {
  const isOpen = Boolean(trip) && !trip.endedAt;
  return !position || isOpen || trip?.endedAt > position.receivedAt ? tripPosition ?? null : position;
}

/** True when a stored position is an active trip GPS fix or belongs to the current day on duty. */
export function isLivePosition(duty, position) {
  if (position?.kind === 'gps') return Boolean(position.receivedAt);
  return (
    duty?.onDuty === true &&
    Boolean(position?.receivedAt) &&
    Boolean(duty.dayStartedAt) &&
    position.receivedAt >= duty.dayStartedAt
  );
}

/** One technician's status from their duty, position and job records. */
export function combineStatus({ accountId, displayName, duty, position, jobs, now = new Date(), timeZone = 'UTC' }) {
  const onDuty = duty?.onDuty === true;
  const live = isLivePosition(duty, position);

  return {
    accountId,
    displayName,
    onDuty,
    dayStartedAt: duty?.dayStartedAt || null,
    dayEndedAt: duty?.dayEndedAt || null,
    // Like the position, current and next job are shown only while on duty,
    // so a job-list refresh finishing after "end my day" changes nothing.
    nextJob: onDuty ? jobs?.nextJob || null : null,
    currentJob: onDuty ? jobs?.currentJob || null : null,
    openJobs: jobs?.openJobs ?? null,
    // Jobs this technician closed today (a count and keys, no places).
    doneToday: doneToday(jobs?.doneToday, now, timeZone),
    ...(live
      ? {
          latitude: position.latitude,
          longitude: position.longitude,
          accuracy: position.accuracy ?? null,
          recordedAt: position.recordedAt || null,
          ...(position.kind ? { positionKind: position.kind } : {}),
          ...(position.isApproximate ? { positionApproximate: true } : {}),
          // Last known, not live: shown and hidden with the position.
          ...(position.arrival ? { arrival: position.arrival } : {})
        }
      : HIDDEN_POSITION),
    // "Last seen": the latest time we heard from them. A time only, never a place.
    receivedAt: latestTime(position?.receivedAt, duty?.dayStartedAt, duty?.dayEndedAt)
  };
}

/** A technician status record as the dispatcher view may show it. */
export function forDispatcher(status) {
  if (!status) return status;
  if (status.onDuty === true || status.positionKind === 'gps') return status;
  const { arrival, positionApproximate, ...rest } = status;
  return { ...rest, ...HIDDEN_POSITION };
}
