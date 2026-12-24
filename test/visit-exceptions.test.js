// The exceptions of one visit, worked out by code (src/lib/visit-exceptions.js)
// and handed to Rovo as a finished list (Harsha, 24 Dec: "Build the list").
// Told the rules in words, Rovo still called an approximate pin's distance
// and proof submitted before completion exceptions (CC-1, RST-2, BV-1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEMPLATE_FIELDS } from '../src/lib/fv-template.js';
import { trailAnswer } from '../src/lib/rovo-answers.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

const FV = MGTECHDEMO_SPACES[11924];
const R = { workSummary: 'cf_1', customerSignOffName: 'cf_2', customerSignedOff: 'cf_3', revisitRequired: 'cf_4', feedbackCallDate: 'cf_5', feedbackLoggedBy: 'cf_6' };
const SPACE = { ...FV, visit: { ...FV.visit, reportFields: R } };
const F = { ...FV.visit.fields, ...R };
const STATUS = { assigned: '10842', enRoute: '10893', inProgress: '10005', complete: '10894', closed: '6', cancelled: '99999' };
const at = (clock) => `2026-12-21T${clock}:00.000+0530`;

const GOOD = {
  technicianAssignedAt: at('22:04'), tripStartedAt: at('22:06'), tripEndedAt: at('22:16'), arrivalDistance: 12,
  visitCompletedAt: at('22:31'), proofSubmittedAt: at('22:30'),
  customerSignedOff: { value: 'Yes' }, revisitRequired: { value: 'No' },
  feedbackCallDate: at('23:00'), feedbackCallOutcome: { id: '19268', value: 'Reached' }, customerRating: { value: '5 - Very satisfied' }
};
const FEEDBACK = ['feedbackCallDate', 'feedbackCallOutcome', 'customerRating'];

/** The trail of a visit with GOOD's fields, changed by `fields` (null empties one). */
function trailOf({ status = 'closed', fields = {}, raw = {}, siteExact = true, space = SPACE, ...rest } = {}) {
  const values = { ...GOOD, ...(status === 'closed' ? {} : Object.fromEntries(FEEDBACK.map((name) => [name, null]))), ...fields };
  const byId = Object.fromEntries(Object.entries(values).map(([name, value]) => [F[name], value]));
  const end = { capturedAt: '2026-12-21T16:46:20.000Z', accuracy: 6, siteExact };
  return trailAnswer({
    issue: { key: 'FV-1', fields: { status: { id: STATUS[status], name: status }, created: at('21:50'), resolutiondate: status === 'closed' ? at('23:05') : null, ...byId, ...raw } },
    space, capture: { end }, timeZone: 'Asia/Kolkata', ...rest
  });
}
const exceptionsOf = (options) => trailOf(options).exceptions;

test('a visit that went as it should has no exceptions, at any stage', () => {
  assert.deepEqual(exceptionsOf(), []);
  assert.deepEqual(exceptionsOf({ status: 'complete' }), []);
  assert.deepEqual(exceptionsOf({ status: 'inProgress', fields: { visitCompletedAt: null, proofSubmittedAt: null, customerSignedOff: null, revisitRequired: null } }), []);
  assert.deepEqual(trailAnswer({ issue: { key: 'FV-2', fields: {} }, space: FV }).exceptions, [], 'nothing on it yet');
});

test('arrival: only a distance above 50 m from a pin that was not approximate', () => {
  const arrival = (arrivalDistance, siteExact) => exceptionsOf({ fields: { arrivalDistance }, siteExact });
  assert.deepEqual(arrival(1637, false), [], 'CC-1: an approximate pin, whatever the distance');
  assert.deepEqual(arrival(50, true), [], 'at the limit');
  assert.deepEqual(arrival(51, true), ["Arrived 51 m from the customer's pin, more than 50 m. The pin was exact."]);
  const [unknown, ...others] = arrival(120, null); // from before End trip kept it
  assert.equal(others.length, 0);
  assert.match(unknown, /^Arrived 120 m .*not known whether the pin was exact/);
  assert.deepEqual(arrival(null, true), []);
});

// The pin itself, exact or approximate: test/pin-arrival.test.js, end to end.
test('arrival under the pin check: a frozen trip that is missing or unreadable is said, never dropped', () => {
  for (const frozen of [{ error: 'Field Trip could not read it.' }, { trip: null }]) {
    assert.match(exceptionsOf({ fields: { arrivalDistance: 1112 }, frozen }).join(), /not known whether the pin was exact/);
  }
});

test('proof: late or missing is an exception; before completion is the normal order', () => {
  const proof = (proofSubmittedAt, status = 'complete') => exceptionsOf({ status, fields: { proofSubmittedAt } });
  assert.deepEqual(proof(at('22:20')), [], 'before completion');
  assert.deepEqual(proof(at('22:31')), []);
  // Jira may keep one of the two only to the minute: the same minute is not late.
  assert.deepEqual(proof('2026-12-21T22:31:45.000+0530'), []);
  assert.deepEqual(proof(at('22:32')), ['Proof was submitted after the visit was completed: 21 Dec 2026, 22:32, against 21 Dec 2026, 22:31.']);
  assert.deepEqual(proof(null), ['Proof Submitted At is empty on a completed visit: the proof is incomplete or was not recorded.']);
  assert.equal(proof(null, 'closed').length, 1, 'once, not again as a missing time');
  // On site it is not due yet.
  assert.deepEqual(exceptionsOf({ status: 'inProgress', fields: { visitCompletedAt: null, proofSubmittedAt: null } }), []);
});

test('every refused trip tap, with its time where the visit is; a distance only when that was the reason', () => {
  const entry = (extra) => ({ at: '2026-12-21T16:40:00.000Z', action: 'end', checks: ['too-far'], distanceFromSiteM: 212, accuracyM: 9, ...extra });
  const refused = (refusals) => exceptionsOf({ refusals });
  assert.deepEqual(refused({ count: 1, entries: [entry()] }), ["End trip tap refused on 21 Dec 2026, 22:10: too far from the customer's pin (212 m away)."]);
  // Weak GPS says nothing about where the technician was.
  assert.deepEqual(refused({ count: 1, entries: [entry({ action: 'start', checks: ['weak-gps'] })] }), ['Start trip tap refused on 21 Dec 2026, 22:10: the phone\'s GPS was not accurate enough.']);
  assert.match(refused({ count: 1, entries: [entry({ checks: ['new-check', 'too-far'], distanceFromSiteM: null })] })[0], /: new-check, too far from the customer's pin\.$/);
  const many = refused({ count: 23, entries: Array.from({ length: 20 }, () => entry()) });
  assert.equal(many.length, 21);
  assert.equal(many.at(-1), '3 earlier trip taps were also refused; their details are no longer kept.');
  assert.match(refused({ count: 1, entries: [entry({ at: 'x', action: null, checks: null })] })[0], /^Trip tap refused/);
});

test('what the customer said: sign-off, revisit, a low rating, a call that did not reach them', () => {
  const one = (fields) => exceptionsOf({ fields });
  assert.deepEqual(one({ customerSignedOff: { value: 'No' } }), ['Customer Signed Off is "No".']);
  assert.deepEqual(one({ revisitRequired: { value: 'Yes' } }), ['Revisit Required is "Yes".']);
  assert.deepEqual(one({ customerRating: { value: '2 - Dissatisfied' } }), ['Customer Rating is "2 - Dissatisfied".']);
  assert.deepEqual(one({ customerRating: { value: '3 - Neutral' } }), []);
  assert.deepEqual(one({ feedbackCallOutcome: { id: '2', value: 'Not reachable' }, customerRating: null }), ['Feedback Call Outcome is "Not reachable".']);
  // They were reached, and chose not to answer.
  assert.deepEqual(one({ feedbackCallOutcome: { id: '3', value: 'Declined to give feedback' }, customerRating: null }), []);
  assert.ok(TEMPLATE_FIELDS.find(({ key }) => key === 'feedbackCallOutcome').options.includes('Declined to give feedback'));
  // Renamed in Jira: the option's id still says it.
  assert.deepEqual(one({ feedbackCallOutcome: { id: '19268', value: 'Spoke to them' } }), []);
});

test('SLA clocks that ran out, running, paused or finished late; not the others', () => {
  const sla = (value) => exceptionsOf({ raw: { cf_sla: { name: 'Time to arrive', ...value } } });
  const cycle = (extra) => ({ ongoingCycle: { breached: true, paused: false, breachTime: { epochMillis: Date.parse('2026-12-24T03:30:00Z') }, ...extra } });
  assert.deepEqual(sla(cycle()), ['SLA "Time to arrive" ran out on 24 Dec 2026, 09:00.']);
  assert.deepEqual(sla(cycle({ breachTime: null })), ['SLA "Time to arrive" has run out.']);
  assert.deepEqual(sla(cycle({ paused: true })), ['SLA "Time to arrive" has run out; its clock is paused.']);
  assert.deepEqual(sla({ completedCycles: [{ breached: true }] }), ['SLA "Time to arrive" was missed.']);
  assert.deepEqual(sla({ completedCycles: [{ breached: false }] }), []);
  assert.deepEqual(sla(cycle({ breached: false, paused: true })), []);
  assert.deepEqual(sla(cycle({ breached: false, breachTime: { epochMillis: Date.now() + 3600000 } })), []);
});

test('a time missing from a stage the visit has passed; never one still to come, or a field the space does not have', () => {
  const missing = (status, ...names) => exceptionsOf({ status, fields: Object.fromEntries(names.map((name) => [name, null])) });
  const empty = (name) => `${name} is empty, though the visit has passed that stage.`;
  assert.deepEqual(missing('closed', 'technicianAssignedAt', 'feedbackCallDate'), [empty('Technician Assigned At'), empty('Feedback Call Date')]);
  assert.deepEqual(missing('complete', 'tripEndedAt', 'arrivalDistance'), [empty('Trip Ended At')]);
  assert.deepEqual(missing('enRoute', 'tripStartedAt', 'tripEndedAt', 'visitCompletedAt', 'proofSubmittedAt'), [empty('Trip Started At')]);
  assert.deepEqual(missing('assigned', 'tripStartedAt', 'tripEndedAt', 'visitCompletedAt', 'proofSubmittedAt'), []);
  assert.deepEqual(missing('assigned', 'technicianAssignedAt', 'tripStartedAt', 'tripEndedAt', 'visitCompletedAt', 'proofSubmittedAt'), [empty('Technician Assigned At')]);
  assert.deepEqual(exceptionsOf({ raw: { resolutiondate: null } }), ['The closed time (Resolved) is empty, though the visit has passed that stage.']);
  // Cancelled on the way: a later time shows which stages it passed; its resolved date does not mean it was completed.
  const cancelled = { status: 'cancelled', raw: { resolutiondate: at('22:40') } };
  assert.deepEqual(exceptionsOf({ ...cancelled, fields: { technicianAssignedAt: null, tripEndedAt: null, visitCompletedAt: null, proofSubmittedAt: null } }), [empty('Technician Assigned At')]);
  // Not set up is not "empty": the Auditor says so from fieldsNotSetUp.
  assert.deepEqual(exceptionsOf({ space: { ...FV, visit: { ...FV.visit, reportFields: undefined } }, fields: { feedbackCallDate: null } }), []);
});

test('audit flags quote their note, and values taken from the change history are named', () => {
  const flagged = (flags, note) => exceptionsOf({ fields: { auditFlags: flags.map((value) => ({ value })), auditNotes: note } });
  assert.deepEqual(flagged(['Low GPS accuracy at End trip'], null), ['Audit flag: "Low GPS accuracy at End trip".']);
  assert.deepEqual(flagged(['A', 'B'], 'Seen at the gate'), ['Audit flags: "A", "B". Audit note: "Seen at the gate"']);
  const history = { [F.tripStartedAt]: at('22:06') };
  assert.deepEqual(exceptionsOf({ fields: { tripStartedAt: null }, history }), ["Taken from the ticket's change history, because the field is empty: Trip Started At."]);
});

test('SLA clocks come from Jira\'s own SLA list when it was read; if it was not, the list says one may be missing', () => {
  const ranOut = (name) => ({ name, ongoingCycle: { breached: true, paused: false, breachTime: { epochMillis: Date.parse('2026-12-24T03:30:00Z') } } });
  const raw = { cf_sla: ranOut('On the ticket') };
  // CC-1, 24 Dec: Jira leaves "Time to first response" out of the ticket itself.
  assert.deepEqual(exceptionsOf({ raw, slas: { values: [ranOut('On the ticket'), ranOut('Time to first response')] } }),
    ['SLA "On the ticket" ran out on 24 Dec 2026, 09:00.', 'SLA "Time to first response" ran out on 24 Dec 2026, 09:00.']);
  assert.deepEqual(exceptionsOf({ raw, slas: { values: [] } }), [], 'read, and there are none');
  assert.deepEqual(exceptionsOf({ raw, slas: { error: 'Jira answered 403' } }),
    ['SLA "On the ticket" ran out on 24 Dec 2026, 09:00.', 'Not every SLA clock could be read (Jira answered 403), so one that ran out may be missing here.']);
});

test('CC-1 as it stood on 24 Dec: only its two run-out SLA clocks', () => {
  const clock = (name, due) => ({ name, ongoingCycle: { breached: true, paused: false, breachTime: { epochMillis: Date.parse(due) } } });
  assert.deepEqual(exceptionsOf({
    status: 'complete', siteExact: false,
    fields: { tripEndedAt: at('22:16'), arrivalDistance: 1637, visitCompletedAt: at('22:18'), proofSubmittedAt: at('22:17') },
    raw: { cf_a: clock('Time to first response', '2026-12-23T03:30:00Z'), cf_b: clock('CC Time to collect feedback', '2026-12-24T03:30:00Z') }
  }), ['SLA "Time to first response" ran out on 23 Dec 2026, 09:00.', 'SLA "CC Time to collect feedback" ran out on 24 Dec 2026, 09:00.']);
});

test('both agents repeat the list and hold no rules of their own for it', () => {
  const read = (file) => readFileSync(new URL(`../rovo/${file}-prompt.md`, import.meta.url), 'utf8');
  const auditor = read('auditor');
  const part = auditor.slice(auditor.indexOf('# Exceptions'), auditor.indexOf('# How to answer'));
  assert.match(part, /`exceptions`/);
  assert.match(part, /every entry/i);
  assert.match(part, /never add/i);
  assert.match(part, /"No exceptions"/);
  assert.doesNotMatch(part, /^- /m, 'a list of rules here is what Rovo got wrong');
  const between = auditor.slice(auditor.indexOf('# Between the lines'), auditor.indexOf('# Exceptions'));
  assert.match(between, /before completion is the normal order/);
  assert.match(read('dispatcher'), /`exceptions`/);
});
