// A technician's status, combined from three separately stored records, and
// what dispatchers may see of it.
//
// The records are kept apart so that no write can undo another one:
//   duty     { onDuty, dayStartedAt, dayEndedAt }  written only by "start my
//            day" and "end my day"
//   position { latitude, longitude, accuracy, recordedAt, receivedAt }
//            written only by location uploads and arrivals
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

/** True when a stored position belongs to the technician's current day on duty. */
export function isLivePosition(duty, position) {
  return (
    duty?.onDuty === true &&
    Boolean(position?.receivedAt) &&
    Boolean(duty.dayStartedAt) &&
    position.receivedAt >= duty.dayStartedAt
  );
}

/** One technician's status from their duty, position and job records. */
export function combineStatus({ accountId, displayName, duty, position, jobs }) {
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
    ...(live
      ? {
          latitude: position.latitude,
          longitude: position.longitude,
          accuracy: position.accuracy ?? null,
          recordedAt: position.recordedAt || null
        }
      : HIDDEN_POSITION),
    // "Last seen": the latest time we heard from them. A time only, never a place.
    receivedAt: latestTime(position?.receivedAt, duty?.dayStartedAt, duty?.dayEndedAt)
  };
}

/** A technician status record as the dispatcher view may show it. */
export function forDispatcher(status) {
  if (!status) return status;
  return status.onDuty === true ? status : { ...status, ...HIDDEN_POSITION };
}
