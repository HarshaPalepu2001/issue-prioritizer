// Proof Submitted At: the moment a visit's on-site proof was complete, for
// the audit trail (Harsha, 19 Dec: "Build the stamp"). A fact from times
// Jira recorded, never an estimate:
//   the later of
//     - the upload of the last photo the Complete visit rule needs (the
//       Nth on-site photo, N = minOnSitePhotos), and
//     - the checklist's submission (the Forms API's `updated` on a
//       submitted form: a submitted form is locked, so it is when it was
//       submitted).
// Written once, when the visit is at Visit Complete or Closed and the
// field is empty; never changed afterwards. Anything missing or unreadable
// writes nothing.
//
// No Forge imports: unit tested with plain Node.

import { onSitePhotoTimes, proofStatus, timeOf } from './visit-rules.js';
import { jiraDateTime } from './trip-capture.js';

/** Statuses (by their stage) at which proof is stamped. */
const STAMPED_AT = new Set(['complete', 'close']);

/**
 * When the visit's proof was complete, in ms, or null when it is not
 * complete or Jira gave no time for a part of it.
 * `visit`: { fields, forms, settings, space }. O(attachments log attachments).
 */
export function proofSubmittedAt(visit) {
  const { arrivedAt, checklist, photosNeeded } = proofStatus(visit);
  if (arrivedAt === null || !checklist || checklist.submitted !== true) return null;
  const checklistAt = timeOf(checklist.updated);
  if (checklistAt === null) return null;

  const needed = Math.max(0, Number(photosNeeded) || 0);
  if (needed === 0) return checklistAt;
  const times = onSitePhotoTimes(visit).times.sort((a, b) => a - b);
  if (times.length < needed) return null;
  return Math.max(times[needed - 1], checklistAt);
}

/**
 * The write that stamps Proof Submitted At, or {} when there is nothing to
 * write: the space has no such field, the visit is not at Visit Complete or
 * Closed, the field is already set, or the proof time is not known.
 */
export function proofStamp(visit) {
  const { fields, space } = visit;
  const field = space.fields?.proofSubmittedAt;
  if (!field || fields[field]) return {};
  if (!STAMPED_AT.has(space.stages?.[String(fields.status?.id)])) return {};
  const at = proofSubmittedAt(visit);
  return at === null ? {} : { [field]: jiraDateTime(at) };
}

/** True when a status id is one at which proof is stamped in `space`. */
export function stampsProofAt(space, statusId) {
  return STAMPED_AT.has(space.stages?.[String(statusId)]);
}
