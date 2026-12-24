import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkClose, checkCompleteVisit, checkEndTrip, checkStartTrip, metresBetween, proofStatus } from '../src/lib/visit-rules.js';
import { DEFAULT_VISIT_SETTINGS } from '../src/field-visit-config.js';
import { formatCoordinates } from '../src/lib/coordinates.js';
import { tripFields } from '../src/lib/trip-capture.js';
import { createWorkflowValidator } from '../src/lib/workflow-validator.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';
import {
  APP, ARRIVED_AT, DISPATCHER, F, FAR_AWAY, FV, ISSUE_ID, ISSUE_KEY, NEAR_SITE, NOW, PIN, PIN_ADDRESS, PIN_STARTED_AT, SITE, STATUS, SUBMITTED_CHECKLIST, TECH,
  endCapture, fieldsBeforeComplete, fieldsBeforeEnd, fieldsBeforeStart, frozenTrip, northOf, photo, pinDestination, pinnedFieldsBeforeEnd, pinnedFieldsBeforeStart,
  startCapture, visit,
} from './visit-fixtures.js';

const checksOf = (failures) => failures.map((failure) => failure.check);
const withSettings = (overrides) => ({ ...DEFAULT_VISIT_SETTINGS, ...overrides });

describe('Start trip', () => {
  const start = (overrides = {}) => visit({ fields: fieldsBeforeStart(), capture: startCapture(), ...overrides });

  test('passes a genuine start 5 km away with good GPS and a route', () => {
    assert.deepEqual(checkStartTrip(start()), []);
  });

  test('refuses a person running the transition from the ticket', () => {
    const failures = checkStartTrip(start({ executorId: TECH }));
    assert.deepEqual(checksOf(failures), ['not-from-page']);
    assert.equal(failures[0].message, 'Start trip must be done from the Start trip page, not from the ticket.');
  });

  test('refuses other apps in the add-ons role (Automation, ScriptRunner, …)', () => {
    assert.deepEqual(checksOf(checkStartTrip(start({ executorId: 'automation-for-jira' }))), ['not-from-page']);
  });

  test('refuses trip fields written by API with no capture behind them (the FV-1 case)', () => {
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: null }))), ['no-capture']);
  });

  test('refuses a capture for another issue or the other action', () => {
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ issueKey: 'FV-1' }) }))), ['capture-mismatch']);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ action: 'end' }) }))), ['capture-mismatch']);
  });

  test('refuses a used capture', () => {
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ consumedAt: NOW - 1000 }) }))), ['capture-used']);
  });

  test('capture age: 119 s passes, 121 s refuses, small clock skew passes, far future refuses', () => {
    assert.deepEqual(checkStartTrip(start({ capture: startCapture({ capturedAt: NOW - 119_000 }) })), []);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ capturedAt: NOW - 121_000 }) }))), ['capture-stale']);
    assert.deepEqual(checkStartTrip(start({ capture: startCapture({ capturedAt: NOW + 3_000 }) })), []);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ capturedAt: NOW + 60_000 }) }))), ['capture-stale']);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ capturedAt: undefined }) }))), ['capture-stale']);
  });

  test('refuses when the ticket was reassigned after the reading (technician changed mid-visit)', () => {
    const fields = fieldsBeforeStart({ assignee: { accountId: DISPATCHER } });
    assert.deepEqual(checksOf(checkStartTrip(start({ fields }))), ['not-assignee']);
    assert.deepEqual(checksOf(checkStartTrip(start({ fields: fieldsBeforeStart({ assignee: null }) }))), ['not-assignee']);
  });

  test('refuses an unusable reading', () => {
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ latitude: 200 }) }))), ['capture-invalid']);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ accuracy: -1 }) }))), ['capture-invalid']);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ accuracy: null }) }))), ['capture-invalid']);
  });

  test('refuses when the customer location is not set', () => {
    const failures = checkStartTrip(start({ fields: fieldsBeforeStart({ [F.siteCoordinates]: null }) }));
    assert.deepEqual(checksOf(failures), ['no-site']);
    assert.equal(failures[0].message, 'Customer location is not set; ask the dispatcher.');
  });

  test('GPS: ±100 m passes, ±140 m refuses', () => {
    assert.deepEqual(checkStartTrip(start({ capture: startCapture({ accuracy: 100 }) })), []);
    const failures = checkStartTrip(start({ capture: startCapture({ accuracy: 140 }) }));
    assert.deepEqual(checksOf(failures), ['weak-gps']);
    assert.match(failures[0].message, /±140 m/);
  });

  test('allows a start at the customer site by default, with a 0 km route', () => {
    const fields = fieldsBeforeStart({ [F.tripStartCoordinates]: formatCoordinates(SITE) });
    const capture = startCapture({ ...SITE, route: { distanceKm: 0 } });
    assert.deepEqual(checkStartTrip(start({ capture, fields })), []);
  });

  test('a space minimum refuses a start near the site: on it refuses, a metre past passes', () => {
    const settings = withSettings({ startMinDistanceFromSiteM: 50 });
    const fields = fieldsBeforeStart({ [F.tripStartCoordinates]: formatCoordinates(SITE) });
    const failures = checkStartTrip(start({ capture: startCapture({ ...SITE }), fields, settings }));
    assert.deepEqual(checksOf(failures), ['at-site']);
    assert.match(failures[0].message, /you are already 0 m from it/);
    // 0.00046° of latitude ≈ 51.2 m.
    const past = { latitude: SITE.latitude + 0.00046, longitude: SITE.longitude };
    const pastFields = fieldsBeforeStart({ [F.tripStartCoordinates]: formatCoordinates(past) });
    assert.deepEqual(checkStartTrip(start({ capture: startCapture({ ...past }), fields: pastFields, settings })), []);
  });

  test('refuses when no driving route was found', () => {
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ route: null }) }))), ['no-route']);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ route: { distanceKm: Number.NaN } }) }))), ['no-route']);
    assert.deepEqual(checksOf(checkStartTrip(start({ capture: startCapture({ route: { distanceKm: -1 } }) }))), ['no-route']);
  });

  test('refuses when the ticket does not hold what the page captured', () => {
    const moved = fieldsBeforeStart({ [F.tripStartCoordinates]: '12.971600, 77.594601' });
    assert.deepEqual(checksOf(checkStartTrip(start({ fields: moved }))), ['fields-mismatch']);
    const otherTech = fieldsBeforeStart({ [F.fieldTechnician]: { accountId: DISPATCHER } });
    assert.deepEqual(checksOf(checkStartTrip(start({ fields: otherTech }))), ['fields-mismatch']);
    const noTime = fieldsBeforeStart({ [F.tripStartedAt]: null });
    assert.deepEqual(checksOf(checkStartTrip(start({ fields: noTime }))), ['fields-mismatch']);
  });

  test('reports every failed check, the first one is shown', () => {
    const fields = fieldsBeforeStart({ [F.tripStartCoordinates]: formatCoordinates(SITE) });
    const capture = startCapture({ ...SITE, accuracy: 300, route: null });
    const settings = withSettings({ startMinDistanceFromSiteM: 50 });
    assert.deepEqual(checksOf(checkStartTrip(start({ capture, fields, settings }))), ['weak-gps', 'at-site', 'no-route']);
  });

  test('the app-executor check can be switched off (fallback if Jira reports another executor)', () => {
    assert.deepEqual(checkStartTrip(start({ executorId: TECH, settings: withSettings({ requireAppExecutor: false }) })), []);
  });
});

describe('End trip', () => {
  const end = (overrides = {}) => visit({ fields: fieldsBeforeEnd(), capture: endCapture(), ...overrides });

  test('passes 30 m from the customer with ±12 m GPS', () => {
    assert.deepEqual(checkEndTrip(end()), []);
  });

  test('refuses beyond 50 m with the spec wording', () => {
    const away = metresBetween(FAR_AWAY, SITE);
    const fields = fieldsBeforeEnd({ [F.tripEndCoordinates]: formatCoordinates(FAR_AWAY), [F.arrivalDistance]: Math.round(away) });
    const failures = checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY }), fields }));
    assert.deepEqual(checksOf(failures), ['too-far']);
    assert.match(failures[0].message, /^You must be within 50 m of the customer address to end the trip\. You are \d+ m away\.$/);
  });

  test('a pin that was not exact at End trip: no distance check, the other checks stay (Harsha, 21 Dec)', () => {
    const away = metresBetween(FAR_AWAY, SITE);
    const fields = fieldsBeforeEnd({ [F.tripEndCoordinates]: formatCoordinates(FAR_AWAY), [F.arrivalDistance]: Math.round(away) });
    assert.deepEqual(checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY, siteExact: false }), fields })), []);
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY, siteExact: true }), fields }))), ['too-far']);
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY }), fields }))), ['too-far'], 'not recorded: checked (fail closed)');

    const wrongField = fieldsBeforeEnd({ [F.tripEndCoordinates]: formatCoordinates(FAR_AWAY), [F.arrivalDistance]: 10 });
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY, siteExact: false }), fields: wrongField }))), ['fields-mismatch']);
  });

  test('distance is recomputed from the capture, not trusted from the field', () => {
    const fields = fieldsBeforeEnd({ [F.tripEndCoordinates]: formatCoordinates(FAR_AWAY), [F.arrivalDistance]: 10 });
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY }), fields }))), ['too-far', 'fields-mismatch']);
  });

  test('boundary: a reading right on the radius passes, a metre inside it refuses', () => {
    const away = metresBetween(NEAR_SITE, SITE);
    assert.deepEqual(checkEndTrip(end({ settings: withSettings({ arrivalRadiusM: away }) })), []);
    assert.deepEqual(checksOf(checkEndTrip(end({ settings: withSettings({ arrivalRadiusM: away - 1 }) }))), ['too-far']);
  });

  test('GPS: ±50 m passes; worse never refuses but must carry the Low GPS flag (Harsha, 11 Dec)', () => {
    const flag = FV.auditFlagOptions.lowEndAccuracy;
    const flagged = fieldsBeforeEnd({ [F.auditFlags]: [{ value: flag, id: '19279' }] });
    assert.deepEqual(checkEndTrip(end({ capture: endCapture({ accuracy: 50 }) })), []);
    assert.deepEqual(checkEndTrip(end({ capture: endCapture({ accuracy: 50.1 }), fields: flagged })), []);
    assert.deepEqual(checkEndTrip(end({ capture: endCapture({ accuracy: 100 }), fields: flagged })), []);
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ accuracy: 65 }) }))), ['flag-missing']);
    const otherFlag = fieldsBeforeEnd({ [F.auditFlags]: [{ value: 'Revisit required' }] });
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ accuracy: 65 }), fields: otherFlag }))), ['flag-missing']);
  });

  test('weak GPS still has to be within the radius by the reported point', () => {
    const fields = fieldsBeforeEnd({
      [F.tripEndCoordinates]: formatCoordinates(FAR_AWAY),
      [F.arrivalDistance]: Math.round(metresBetween(FAR_AWAY, SITE)),
      [F.auditFlags]: [{ value: FV.auditFlagOptions.lowEndAccuracy }],
    });
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: endCapture({ ...FAR_AWAY, accuracy: 100 }), fields }))), ['too-far']);
  });

  test('a space with no Low GPS flag option still refuses weak GPS (fail closed)', () => {
    const space = { ...FV, auditFlagOptions: undefined };
    assert.deepEqual(checksOf(checkEndTrip(end({ space, capture: endCapture({ accuracy: 65 }) }))), ['weak-gps']);
    assert.deepEqual(checkEndTrip(end({ space, capture: endCapture({ accuracy: 50 }) })), []);
  });

  test('refuses from the ticket, without a capture, or with the start capture', () => {
    assert.deepEqual(checksOf(checkEndTrip(end({ executorId: TECH }))), ['not-from-page']);
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: null }))), ['no-capture']);
    assert.deepEqual(checksOf(checkEndTrip(end({ capture: startCapture() }))), ['capture-mismatch']);
  });

  test('refuses when the end fields do not match the capture', () => {
    assert.deepEqual(checksOf(checkEndTrip(end({ fields: fieldsBeforeEnd({ [F.tripEndCoordinates]: null }) }))), ['fields-mismatch']);
    assert.deepEqual(checksOf(checkEndTrip(end({ fields: fieldsBeforeEnd({ [F.arrivalDistance]: null }) }))), ['fields-mismatch']);
    assert.deepEqual(checksOf(checkEndTrip(end({ fields: fieldsBeforeEnd({ [F.tripEndedAt]: null }) }))), ['fields-mismatch']);
  });
});

describe('Complete visit', () => {
  const complete = (overrides = {}) =>
    visit({ executorId: TECH, fields: fieldsBeforeComplete(), forms: SUBMITTED_CHECKLIST, ...overrides });

  test('passes with 2 on-site photos and the submitted checklist', () => {
    assert.deepEqual(checkCompleteVisit(complete()), []);
  });

  test('proof status: what the phone shows before Complete visit', () => {
    const status = proofStatus(complete({ fields: fieldsBeforeComplete({ attachment: [photo()] }), forms: [] }));
    assert.equal(status.photoCount, 1);
    assert.equal(status.photosNeeded, 2);
    assert.equal(status.checklist, null);
    assert.equal(status.checklistName, 'On-site completion checklist');
    assert.equal(proofStatus(complete()).checklist.submitted, true);
  });

  test('names missing photos', () => {
    const failures = checkCompleteVisit(complete({ fields: fieldsBeforeComplete({ attachment: [photo()] }) }));
    assert.deepEqual(checksOf(failures), ['photos']);
    assert.equal(failures[0].message, 'Upload at least 2 photos taken on site (1 so far) before completing the visit.');
  });

  test('photos before arrival, at the arrival instant, by someone else, or not images do not count', () => {
    const attachment = [
      photo({ created: new Date(ARRIVED_AT - 60_000).toISOString() }),
      photo({ created: new Date(ARRIVED_AT).toISOString() }),
      photo({ author: { accountId: DISPATCHER } }),
      photo({ mimeType: 'application/pdf' }),
      photo({ mimeType: undefined }),
      null,
      photo(),
    ];
    const failures = checkCompleteVisit(complete({ fields: fieldsBeforeComplete({ attachment }) }));
    assert.deepEqual(checksOf(failures), ['photos']);
    assert.match(failures[0].message, /\(1 so far\)/);
  });

  test('image type check ignores case (IMAGE/HEIC from some phones)', () => {
    const attachment = [photo({ mimeType: 'IMAGE/HEIC' }), photo({ mimeType: 'image/png' })];
    assert.deepEqual(checkCompleteVisit(complete({ fields: fieldsBeforeComplete({ attachment }) })), []);
  });

  test('names a checklist that is attached but not submitted', () => {
    const failures = checkCompleteVisit(complete({ forms: [{ name: 'On-site completion checklist', submitted: false }] }));
    assert.deepEqual(checksOf(failures), ['checklist-not-submitted']);
    assert.equal(failures[0].message, 'Submit the On-site completion checklist before completing the visit.');
  });

  test('finds the checklist whatever the case or spacing of its name', () => {
    assert.deepEqual(checkCompleteVisit(complete({ forms: [{ name: ' on-site  Completion checklist ', submitted: true }] })), []);
  });

  test('names a checklist that is not attached at all', () => {
    const failures = checkCompleteVisit(complete({ forms: [{ name: 'Some other form', submitted: true }] }));
    assert.deepEqual(checksOf(failures), ['checklist-missing']);
    assert.equal(failures[0].message, 'Attach and submit the On-site completion checklist before completing the visit.');
  });

  test('names both in one sentence', () => {
    const failures = checkCompleteVisit(complete({ fields: fieldsBeforeComplete({ attachment: [] }), forms: [] }));
    assert.deepEqual(checksOf(failures), ['photos,checklist-missing']);
    assert.equal(
      failures[0].message,
      'Upload at least 2 photos taken on site (0 so far) and attach and submit the On-site completion checklist before completing the visit.',
    );
  });

  test('refuses when End trip was never recorded', () => {
    assert.deepEqual(checksOf(checkCompleteVisit(complete({ fields: fieldsBeforeComplete({ [F.tripEndedAt]: null }) }))), ['no-arrival']);
  });

  test('stays linear on a ticket with many attachments', () => {
    const attachment = Array.from({ length: 5000 }, () => photo());
    const started = performance.now();
    assert.deepEqual(checkCompleteVisit(complete({ fields: fieldsBeforeComplete({ attachment }) })), []);
    assert.ok(performance.now() - started < 200, 'checking 5000 attachments took too long');
  });
});

describe('Log feedback and close', () => {
  const close = (fieldOverrides = {}, overrides = {}) =>
    visit({
      executorId: DISPATCHER,
      fields: {
        assignee: { accountId: TECH },
        [F.fieldTechnician]: { accountId: TECH },
        [F.completedBy]: { accountId: TECH },
        [F.feedbackCallOutcome]: { id: '19268', value: 'Reached' },
        [F.customerRating]: { id: '19271', value: '5 - Very satisfied' },
        ...fieldOverrides,
      },
      ...overrides,
    });

  test('passes when reached and rated', () => {
    assert.deepEqual(checkClose(close()), []);
  });

  test('refuses reached without a rating', () => {
    const failures = checkClose(close({ [F.customerRating]: null }));
    assert.deepEqual(checksOf(failures), ['rating-missing']);
    assert.equal(failures[0].message, 'Record the customer rating when the customer was reached.');
  });

  test('recognises Reached by option id alone (transition screen payload)', () => {
    assert.deepEqual(checksOf(checkClose(close({ [F.feedbackCallOutcome]: { id: '19268' }, [F.customerRating]: null }))), ['rating-missing']);
  });

  test('no rating needed when not reached or no outcome yet', () => {
    assert.deepEqual(checkClose(close({ [F.feedbackCallOutcome]: { id: '19269', value: 'Not reachable' }, [F.customerRating]: null })), []);
    assert.deepEqual(checkClose(close({ [F.feedbackCallOutcome]: null, [F.customerRating]: null })), []);
  });

  test('independent feedback is off by default: the technician may close', () => {
    assert.deepEqual(checkClose(close({}, { executorId: TECH })), []);
  });

  test('independent feedback, when on, refuses the technician but not others', () => {
    const settings = withSettings({ requireIndependentFeedback: true });
    assert.deepEqual(checksOf(checkClose(close({}, { executorId: TECH, settings }))), ['not-independent']);
    assert.deepEqual(checkClose(close({}, { executorId: DISPATCHER, settings })), []);
    assert.deepEqual(checkClose(close({}, { executorId: APP, settings })), []);
  });

  test('independent feedback with an unknown executor and empty fields does not match null to null', () => {
    const settings = withSettings({ requireIndependentFeedback: true });
    const fields = { assignee: null, [F.fieldTechnician]: null, [F.completedBy]: null };
    assert.deepEqual(checkClose(visit({ executorId: null, fields, settings })), []);
  });
});

// ── Visits under the two-map check ────────────────────────────────────────
// Every case goes through the rules, as the precheck runs them, and through
// the workflow validator, on the same Jira fields and capture.

async function refusals(stage, { fields, capture, pin, settings = {} }) {
  const rules = { start: checkStartTrip, end: checkEndTrip }[stage](
    visit({ issueId: ISSUE_ID, fields, capture, pin, settings: { ...DEFAULT_VISIT_SETTINGS, ...settings } })
  ).map((failure) => failure.check);
  const logged = [];
  const validate = createWorkflowValidator({
    loadSpaces: async () => MGTECHDEMO_SPACES,
    getIssue: async (key) => ({ id: ISSUE_ID, key, fields }),
    getCapture: async () => capture, getSettings: async () => settings, getAppAccountId: async () => APP, getForms: async () => [],
    getPin: async () => pin,
    now: () => NOW,
    log: { info() {}, warn: (_, data) => logged.push(...(data.checks ?? [])), error: (_, data) => logged.push(data.error) }
  });
  const to = { start: STATUS.EN_ROUTE, end: STATUS.IN_PROGRESS }[stage];
  const answer = await validate({ issue: { key: ISSUE_KEY }, user: { accountId: APP }, transition: { to: { id: to } } });
  assert.deepEqual([answer.result, logged], [rules.length === 0, rules], 'the validator says the same');
  return rules;
}
const atEnd = (kind, metres, { capture = {}, fields = {}, trip = {}, ...rest } = {}) => refusals('end', {
  fields: pinnedFieldsBeforeEnd(metres, fields),
  capture: endCapture({ ...northOf(PIN, metres), siteExact: kind !== 'approximate', ...capture }),
  pin: { destination: pinDestination(kind), trip: trip && frozenTrip(kind, trip) },
  ...rest
});
const checksFor = (kind, metres) => atEnd(kind, metres);
const arrivalFieldFor = (kind, metres) =>
  tripFields(FV, endCapture(northOf(PIN, metres)), pinnedFieldsBeforeEnd(metres), DEFAULT_VISIT_SETTINGS, frozenTrip(kind).destination.point)[F.arrivalDistance];

test('new rules: an exact pin is held to 50 m, inclusive and unrounded; an approximate one to nothing', async () => {
  assert.deepEqual(await checksFor('exact', 50), []);
  assert.deepEqual(await checksFor('exact', 50.1), ['too-far']);
  assert.deepEqual(await checksFor('exact', 50.001), ['too-far'], 'not after rounding');
  assert.deepEqual(await checksFor('manual', 50), []);
  assert.deepEqual(await checksFor('manual', 180), ['too-far']);
  assert.deepEqual(await checksFor('approximate', 180), []);
  assert.equal(arrivalFieldFor('approximate', 180), 180);
  assert.equal(arrivalFieldFor('exact', 50.4), 50, 'the field is rounded, the rule is not');
});

test('new rules: no saved setting widens or narrows the 50 m', async () => {
  for (const arrivalRadiusM of [5000, 1, -1, 'far', null]) {
    assert.deepEqual(await atEnd('exact', 180, { settings: { arrivalRadiusM } }), ['too-far'], String(arrivalRadiusM));
    assert.deepEqual(await atEnd('exact', 50, { settings: { arrivalRadiusM } }), [], String(arrivalRadiusM));
  }
});

test('new rules: a capture that says the pin is not exact does not get past an exact one', async () => {
  assert.deepEqual(await atEnd('exact', 180, { capture: { siteExact: false } }), ['pin-mismatch']);
  assert.deepEqual(await atEnd('exact', 20, { capture: { siteExact: false } }), ['pin-mismatch']);
  assert.deepEqual(await atEnd('approximate', 180, { capture: { siteExact: true } }), ['pin-mismatch']);
});

test('new rules: End trip measures to the frozen pin, whatever Jira or the visit\'s record says now', async () => {
  const moved = formatCoordinates(northOf(PIN, 180));
  assert.deepEqual(await atEnd('exact', 180, { fields: { [F.siteCoordinates]: moved } }), ['too-far']);
  assert.deepEqual(await atEnd('exact', 20, { fields: { [F.siteCoordinates]: null, [FV.addressField]: 'Elsewhere, Testpur' } }), []);
  const later = { destination: pinDestination('exact', { point: northOf(PIN, 180) }), trip: frozenTrip('exact') };
  const at = (metres) => refusals('end', { fields: pinnedFieldsBeforeEnd(metres), capture: endCapture({ ...northOf(PIN, metres), siteExact: true }), pin: later });
  assert.deepEqual([await at(20), await at(180)], [[], ['too-far']]);
  const pin = { destination: pinDestination('approximate'), trip: frozenTrip('exact') };
  assert.deepEqual(await refusals('end', { fields: pinnedFieldsBeforeEnd(180), capture: endCapture({ ...northOf(PIN, 180), siteExact: true }), pin }), ['too-far']);
});

test('new rules: without the record of this very trip End trip is refused, never guessed', async () => {
  for (const [name, trip] of [
    ['none', null],
    ['another visit\'s', { issueId: '10010' }],
    ['an earlier trip on this visit', { startedAt: PIN_STARTED_AT - 24 * 60 * 60_000 }],
    ['a later trip on this visit', { startedAt: PIN_STARTED_AT + 60_000 }],
    ['one that began just before Jira says', { startedAt: PIN_STARTED_AT - 1000 }],
    ['one without a pin', { destination: { ...pinDestination('unresolved') } }],
    ['one of an unknown state', { destination: { ...pinDestination('exact'), state: 'probably' } }]
  ]) {
    assert.deepEqual(await atEnd('exact', 20, { trip }), ['no-trip-record'], name);
    assert.deepEqual(await atEnd('approximate', 20, { trip }), ['no-trip-record'], name);
  }
  assert.deepEqual(await atEnd('exact', 20, { fields: { [F.tripStartedAt]: null } }), ['no-trip-record']);
  // Jira may keep a time to the minute only.
  const toTheMinute = new Date(Math.floor(PIN_STARTED_AT / 60_000) * 60_000).toISOString();
  assert.deepEqual(await atEnd('exact', 20, { fields: { [F.tripStartedAt]: toTheMinute }, trip: { startedAt: PIN_STARTED_AT + 59_000 } }), []);
  const [failure] = checkEndTrip(visit({ issueId: ISSUE_ID, fields: pinnedFieldsBeforeEnd(20), capture: endCapture({ ...northOf(PIN, 20), siteExact: true }), pin: { destination: pinDestination(), trip: null } }));
  assert.match(failure.message, /cancel this visit and book/i);
});

test('new rules: a trip that somebody else started is not theirs to end', async () => {
  assert.deepEqual(await atEnd('exact', 20, { trip: { accountId: 'other-account' } }), ['other-technician']);
  assert.deepEqual(await atEnd('exact', 20, { fields: { assignee: { accountId: 'other-account' } } }), ['not-assignee']);
});

test('new rules: a weak reading does not widen the circle, and is flagged as before', async () => {
  assert.deepEqual(await atEnd('exact', 60, { capture: { accuracy: 400 }, fields: { [F.auditFlags]: [{ value: FV.auditFlagOptions.lowEndAccuracy }] } }), ['too-far']);
  assert.deepEqual(await atEnd('exact', 20, { capture: { accuracy: 400 } }), ['flag-missing']);
  assert.deepEqual(await atEnd('approximate', 180, { capture: { accuracy: 400 }, fields: { [F.auditFlags]: [{ value: FV.auditFlagOptions.lowEndAccuracy }] } }), []);
});

test('new rules: old, future and used readings are refused before anything about the pin', async () => {
  assert.deepEqual(await atEnd('exact', 180, { capture: { capturedAt: NOW - 121_000 } }), ['capture-stale']);
  assert.deepEqual(await atEnd('exact', 20, { capture: { capturedAt: NOW - 120_000 } }), []);
  assert.deepEqual(await atEnd('exact', 20, { capture: { capturedAt: NOW + 5_000 } }), []);
  assert.deepEqual(await atEnd('exact', 20, { capture: { capturedAt: NOW + 6_000 } }), ['capture-stale']);
  assert.deepEqual(await atEnd('exact', 20, { capture: { consumedAt: NOW } }), ['capture-used']);
});

test('new rules: an arrival distance on the ticket that is not the real one is refused', async () => {
  assert.deepEqual(await atEnd('approximate', 180, { fields: { [F.arrivalDistance]: 30 } }), ['fields-mismatch']);
});

test('new rules: the refusal says how far, and that Google Maps may lead elsewhere, in one sentence', () => {
  const say = (kind) => checkEndTrip(visit({
    issueId: ISSUE_ID, fields: pinnedFieldsBeforeEnd(180.2), capture: endCapture({ ...northOf(PIN, 180.2), siteExact: true }),
    pin: { destination: pinDestination(kind), trip: frozenTrip(kind) }
  }))[0].message;
  for (const kind of ['exact', 'manual']) {
    assert.match(say(kind), /181 m/);
    assert.match(say(kind), /50 m/);
    assert.match(say(kind), /Google Maps may lead to a different point/);
    assert.equal(say(kind).match(/[.!?](\s|$)/g).length, 1);
    assert.doesNotMatch(say(kind), /12\.5|77\.5|Sample/);
  }
});

const atStart = (kind, { fields = {}, capture = {}, trip = {}, destination = {}, ...rest } = {}) => {
  const reading = startCapture(capture);
  return refusals('start', {
    fields: pinnedFieldsBeforeStart(fields),
    capture: reading,
    pin: { destination: pinDestination(kind, destination), trip: trip && frozenTrip(kind, { startedAt: reading.capturedAt, status: 'staged', ...trip }) },
    ...rest
  });
};

test('new rules: Start trip needs a published pin, exact or approximate', async () => {
  for (const kind of ['exact', 'approximate', 'manual']) assert.deepEqual(await atStart(kind), [], kind);
  for (const kind of ['pending', 'unresolved', 'unavailable']) assert.deepEqual(await atStart(kind), ['pin-not-ready'], kind);
  assert.deepEqual(await atStart('exact', { destination: { source: null } }), ['pin-not-ready']);
  assert.deepEqual(await atStart('exact', { destination: { point: { latitude: 200, longitude: 0 } } }), ['pin-not-ready']);
});

test('new rules: Start trip needs Jira to hold the address and the pin that were approved', async () => {
  assert.deepEqual(await atStart('exact', { fields: { [FV.addressField]: 'Elsewhere, Testpur' } }), ['pin-changed']);
  assert.deepEqual(await atStart('exact', { fields: { [F.siteCoordinates]: formatCoordinates(northOf(PIN, 1)) } }), ['pin-changed']);
  assert.deepEqual(await atStart('exact', { fields: { [F.siteCoordinates]: null } }), ['pin-changed']);
  assert.deepEqual(await atStart('exact', { fields: { [F.siteCoordinates]: '12.5,77.5' } }), [], 'another spelling of the same point');
  const asDocument = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: PIN_ADDRESS }] }] };
  assert.deepEqual(await atStart('exact', { fields: { [FV.addressField]: asDocument } }), []);
});

test('new rules: Start trip needs the frozen record of this very tap', async () => {
  for (const [name, trip] of [
    ['none', null],
    ['another visit\'s', { issueId: '10010' }],
    ['another technician\'s', { accountId: 'other-account' }],
    ['another tap\'s', { startedAt: NOW - 90_000 }],
    ['another tap\'s in the same minute', { startedAt: NOW - 5_000 + 20_000 }],
    ['of another revision', { destination: { ...pinDestination(), revision: '13631-499' } }],
    ['of another point', { destination: { ...pinDestination(), point: northOf(PIN, 5) } }],
    ['of another precision', { destination: { ...pinDestination('approximate') } }],
    ['of another source', { destination: { ...pinDestination('manual') } }]
  ]) assert.deepEqual(await atStart('exact', { trip }), ['no-trip-record'], name);
});

test('older visits: a capture\'s own word on the pin still decides, with the space\'s radius', () => {
  const at = (metres, siteExact, settings = {}) => checkEndTrip(visit({
    fields: pinnedFieldsBeforeEnd(metres), capture: endCapture({ ...northOf(PIN, metres), siteExact }), settings: { ...DEFAULT_VISIT_SETTINGS, ...settings }
  })).map((failure) => failure.check);
  assert.deepEqual(at(180, true), ['too-far']);
  assert.deepEqual(at(180, false), []);
  assert.deepEqual(at(180, true, { arrivalRadiusM: 200 }), []);
});
