import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkClose, checkCompleteVisit, checkEndTrip, checkStartTrip, metresBetween, proofStatus } from '../src/lib/visit-rules.js';
import { DEFAULT_VISIT_SETTINGS } from '../src/field-visit-config.js';
import { formatCoordinates } from '../src/lib/coordinates.js';
import {
  APP, ARRIVED_AT, DISPATCHER, F, FAR_AWAY, FV, NEAR_SITE, NOW, SITE, SUBMITTED_CHECKLIST, TECH,
  endCapture, fieldsBeforeComplete, fieldsBeforeEnd, fieldsBeforeStart, photo, startCapture, visit,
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
