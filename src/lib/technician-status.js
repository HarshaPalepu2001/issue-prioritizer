// What dispatchers may see of a technician's status.
//
// A technician's live position is shared only while they are on duty. When
// they end their day the position is cleared, and any record that is off
// duty is shown without one. The location trail kept for audit is separate
// (see sessions.js) and is never sent to the dispatcher view.
// No Forge imports, so this is unit tested.

/** Status fields that reveal where a technician is. */
export const HIDDEN_POSITION = Object.freeze({
  latitude: null,
  longitude: null,
  accuracy: null,
  recordedAt: null
});

/** A technician status record as the dispatcher view may show it. */
export function forDispatcher(status) {
  if (!status) return status;
  return status.onDuty === true ? status : { ...status, ...HIDDEN_POSITION };
}
