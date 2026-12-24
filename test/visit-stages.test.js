// What stands in an empty field of the audit trail (src/lib/visit-stages.js).
// Live, 24 Dec: Rovo called Closed "not recorded" on visits that were not
// closed yet (CC-1, RST-2, BV-1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trailAnswer } from '../src/lib/rovo-answers.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

const FV = MGTECHDEMO_SPACES[11924];
const F = { ...FV.visit.fields, ...FV.visit.reportFields };
const at = '2026-12-21T22:06:00.000+0530';
const trailOf = (status, fields = {}, space = FV) => trailAnswer({ issue: { key: 'FV-1', fields: { status, ...fields } }, space });
/** Every field that holds `word`, of the eight answers and the completion. */
const holding = (trail, word) => Object.entries({ ...trail.timeline, ...trail.completion }).filter(([, value]) => value === word).map(([name]) => name).sort();

const ASSIGNED = ['technicianAssignedAt', 'dispatchedBy'];
const DONE = ['visitCompletedAt', 'completedBy', 'proofSubmittedAt', 'workSummary', 'customerSignOffName', 'customerSignedOff', 'revisitRequired'];
const CLOSED = ['closedAt', 'feedbackCallOutcome', 'feedbackCallDate', 'feedbackLoggedBy', 'customerRating', 'customerFeedback'];
const STAGES = [ASSIGNED, ['tripStartedAt'], ['tripEndedAt'], DONE, CLOSED];

test('an empty field of a stage the visit has reached is "not recorded", of a later one "not there yet"', () => {
  for (const [id, reached] of [['1', 0], ['10842', 1], ['10893', 2], ['10005', 3], ['10894', 4], ['6', 5]]) {
    const trail = trailOf({ id, statusCategory: { key: id === '6' ? 'done' : 'indeterminate' } });
    assert.deepEqual(holding(trail, 'not recorded'), STAGES.slice(0, reached).flat().sort(), id);
    assert.deepEqual(holding(trail, 'not there yet'), STAGES.slice(reached).flat().sort(), id);
  }
});

test('a later time shows the stage was reached, and a filled field keeps its value', () => {
  const trail = trailOf({ id: '1' }, { [F.tripEndedAt]: at, [F.dispatchedBy]: { displayName: 'Meena' } });
  assert.equal(trail.timeline.tripStartedAt, 'not recorded');
  assert.equal(trail.timeline.tripEndedAt, at);
  assert.equal(trail.timeline.dispatchedBy, 'Meena');
  assert.equal(trail.timeline.visitCompletedAt, 'not there yet');
  assert.ok(trail.emptyTimes.includes('tripStartedAt') && !trail.emptyTimes.includes('tripEndedAt'), 'the empty times are still named');
});

test('cancelled: the stages it never reached say so', () => {
  const cancelled = { id: '99999', name: 'Cancelled', statusCategory: { key: 'done' } };
  const trail = trailOf(cancelled, { [F.tripStartedAt]: at, resolutiondate: at });
  assert.equal(trail.timeline.technicianAssignedAt, 'not recorded');
  assert.deepEqual([trail.timeline.tripEndedAt, trail.completion.workSummary, trail.timeline.customerRating], Array(3).fill('cancelled before this'));
  assert.equal(trail.timeline.closedAt, at);
  // Visit Complete may be a finished status in Jira: it is a stage, so the call is still to come.
  assert.equal(trailOf({ id: '10894', statusCategory: { key: 'done' } }).timeline.closedAt, 'not there yet');
});

test('a field the space does not have stays empty: it is named in fieldsNotSetUp, not called "not recorded"', () => {
  const trail = trailOf({ id: '6' }, {}, { ...FV, visit: { ...FV.visit, reportFields: undefined } });
  assert.equal(trail.completion.workSummary, null);
  assert.equal(trail.timeline.feedbackLoggedBy, null);
  assert.ok(trail.fieldsNotSetUp.includes('workSummary'));
});

test('the Auditor is told to repeat the word that stands there', () => {
  const prompt = readFileSync(new URL('../rovo/auditor-prompt.md', import.meta.url), 'utf8');
  for (const word of ['not there yet', 'not recorded', 'cancelled before this']) assert.match(prompt, new RegExp(`"${word}"`), word);
  assert.match(prompt, /already says/);
});
