// Which stages of a visit are behind it, and the word for an empty field of
// the audit trail (src/lib/rovo-answers.js trailAnswer): code's to say, since
// Rovo called Closed "not recorded" on visits that were not closed yet (CC-1,
// RST-2, BV-1, 24 Dec 2026). Pure, no Forge imports.

import { timeOf } from './visit-rules.js';

/** In order. All but the first are the values of a space's `stages`. */
const STAGES = ['assigned', 'start', 'end', 'complete', 'close'];

/** The stage each field of the trail is filled in at. */
const FILLED_AT = {
  technicianAssignedAt: 'assigned',
  dispatchedBy: 'assigned',
  tripStartedAt: 'start',
  tripEndedAt: 'end',
  visitCompletedAt: 'complete',
  completedBy: 'complete',
  proofSubmittedAt: 'complete',
  workSummary: 'complete',
  customerSignOffName: 'complete',
  customerSignedOff: 'complete',
  revisitRequired: 'complete',
  closedAt: 'close',
  feedbackCallOutcome: 'close',
  feedbackCallDate: 'close',
  feedbackLoggedBy: 'close',
  customerRating: 'close',
  customerFeedback: 'close'
};

/** The times that are only there once their stage was reached. Not proof, which can come before completion, nor the closed time, which a cancelled visit has too. */
const SHOWS_STAGE = ['tripStartedAt', 'tripEndedAt', 'visitCompletedAt'];

export const isTime = (field) => /(At|Date)$/.test(field);

/** The fields of the stages a visit has reached: by its status' stage (null for a status outside them) or by a later time it holds. */
export function reachedFields(timeline, stage) {
  const shown = SHOWS_STAGE.filter((field) => timeOf(timeline[field]) !== null).map((field) => FILLED_AT[field]);
  const last = Math.max(...[stage, ...shown].map((name) => STAGES.indexOf(name)));
  return Object.keys(FILLED_AT).filter((field) => STAGES.indexOf(FILLED_AT[field]) <= last);
}
