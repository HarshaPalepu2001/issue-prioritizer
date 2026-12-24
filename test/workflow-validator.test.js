import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowValidator, effectiveSettings, mergeFields } from '../src/lib/workflow-validator.js';
import {
  COULD_NOT_CHECK, DEFAULT_VISIT_SETTINGS, SPACE_NOT_SET_UP, checkedStatusIds, visitFieldsToRead,
} from '../src/field-visit-config.js';
import { MGTECHDEMO_SPACES, MGTECHDEMO_VISIT_SPACES as VISIT_SPACES } from './fixtures/mgtechdemo-settings.js';
import {
  APP, DISPATCHER, F, FV, ISSUE_KEY, NOW, STATUS, SUBMITTED_CHECKLIST, TECH,
  endCapture, fieldsBeforeComplete, fieldsBeforeEnd, fieldsBeforeStart, frozenTrip, ISSUE_ID, northOf, PIN, pinDestination, pinnedFieldsBeforeEnd,
  pinnedFieldsBeforeStart, startCapture,
} from './visit-fixtures.js';

/** Fake dependencies that count what the validator asked for. */
function fakeDeps({ fields, capture = null, settings = null, forms = SUBMITTED_CHECKLIST, appAccountId = APP, spaces = MGTECHDEMO_SPACES, ...overrides } = {}) {
  const calls = { loadSpaces: 0, getIssue: 0, getCapture: [], getSettings: [], getAppAccountId: 0, getForms: 0, logs: [] };
  const deps = {
    loadSpaces: async () => { calls.loadSpaces++; return spaces; },
    getIssue: async (key, wanted) => { calls.getIssue++; calls.fieldsAsked = wanted; return { key, fields }; },
    getCapture: async (key, action) => { calls.getCapture.push(`${key}:${action}`); return capture; },
    getSettings: async (projectId) => { calls.getSettings.push(projectId); return settings; },
    getAppAccountId: async () => { calls.getAppAccountId++; return appAccountId; },
    getForms: async () => { calls.getForms++; return forms; },
    now: () => NOW,
    log: {
      info: (message, data) => calls.logs.push(['info', message, data]),
      warn: (message, data) => calls.logs.push(['warn', message, data]),
      error: (message, data) => calls.logs.push(['error', message, data]),
    },
    ...overrides,
  };
  return { deps, calls };
}

const event = (from, to, accountId, extra = {}) => ({
  issue: { id: '1', key: ISSUE_KEY },
  user: { accountId },
  context: { cloudId: 'cloud' },
  transition: { from: { id: from }, to: { id: to } },
  ...extra,
});

// --- routing and cost ------------------------------------------------------

test('a transition to a status no space checks costs no API call', async () => {
  const { deps, calls } = fakeDeps({ fields: {} });
  const validate = createWorkflowValidator(deps);
  assert.deepEqual(await validate(event(STATUS.OPEN, STATUS.ASSIGNED, DISPATCHER)), { result: true });
  assert.deepEqual(await validate(event(STATUS.EN_ROUTE, STATUS.CANCELLED, DISPATCHER)), { result: true });
  assert.deepEqual(await validate({}), { result: true });
  assert.equal(calls.getIssue, 0);
  assert.equal(calls.loadSpaces, 3); // one settings read per event, never cached
});

test('a site where Field Trip is not set up refuses every visit transition, without a Jira call', async () => {
  for (const spaces of [{}, { 11920: MGTECHDEMO_SPACES[11920] }]) {
    const { deps, calls } = fakeDeps({ fields: fieldsBeforeStart(), spaces });
    const validate = createWorkflowValidator(deps);
    for (const [from, to] of [[STATUS.ASSIGNED, STATUS.EN_ROUTE], [STATUS.EN_ROUTE, STATUS.IN_PROGRESS], [STATUS.OPEN, STATUS.ASSIGNED]]) {
      assert.deepEqual(await validate(event(from, to, APP)), { result: false, errorMessage: SPACE_NOT_SET_UP });
    }
    assert.equal(calls.getIssue, 0);
  }
});

test('settings that cannot be read refuse with "could not check", never pass', async () => {
  const { deps } = fakeDeps({ fields: fieldsBeforeStart(), loadSpaces: async () => { throw new Error('kvs down'); } });
  assert.deepEqual(await createWorkflowValidator(deps)(event(STATUS.ASSIGNED, STATUS.EN_ROUTE, APP)), { result: false, errorMessage: COULD_NOT_CHECK });
});

test('Start trip: one issue read, one settings read, the start capture, the app id; no forms', async () => {
  const { deps, calls } = fakeDeps({ fields: fieldsBeforeStart(), capture: startCapture() });
  assert.deepEqual(await createWorkflowValidator(deps)(event(STATUS.ASSIGNED, STATUS.EN_ROUTE, APP)), { result: true });
  assert.equal(calls.getIssue, 1);
  assert.deepEqual(calls.getSettings, ['11924']);
  assert.deepEqual(calls.getCapture, [`${ISSUE_KEY}:start`]);
  assert.equal(calls.getAppAccountId, 1);
  assert.equal(calls.getForms, 0);
});

test('Complete visit: reads forms, never captures or the app id', async () => {
  const { deps, calls } = fakeDeps({ fields: fieldsBeforeComplete() });
  assert.deepEqual(await createWorkflowValidator(deps)(event(STATUS.IN_PROGRESS, STATUS.VISIT_COMPLETE, TECH)), { result: true });
  assert.equal(calls.getForms, 1);
  assert.deepEqual(calls.getCapture, []);
  assert.equal(calls.getAppAccountId, 0);
});

// --- spaces ----------------------------------------------------------------

test('an unconfigured space is refused, not waved through', async () => {
  const fields = { ...fieldsBeforeStart(), project: { id: '99999', key: 'XYZ' } };
  const { deps, calls } = fakeDeps({ fields, capture: startCapture() });
  const result = await createWorkflowValidator(deps)(event(STATUS.ASSIGNED, STATUS.EN_ROUTE, APP));
  assert.deepEqual(result, { result: false, errorMessage: SPACE_NOT_SET_UP });
  assert.deepEqual(calls.getCapture, []);
});

/** A settings entry (the stored shape) for a flattened visit space. */
const entryOf = ({ id, key, ...visit }) => ({ id, key, visit });

test('a second space with its own statuses and fields is checked by the same validator', async () => {
  const visitSpaces = {
    ...VISIT_SPACES,
    // A made-up space whose "On site" status (20001) is its End trip and
    // whose fields have other ids.
    22222: {
      ...FV,
      key: 'HV',
      stages: { 20001: 'end' },
      fields: { ...FV.fields, siteCoordinates: 'customfield_90001' },
      settings: { arrivalRadiusM: 25 },
    },
  };
  const spaces = Object.fromEntries(Object.entries(visitSpaces).map(([id, space]) => [id, entryOf({ ...space, id })]));
  const fields = { ...fieldsBeforeEnd(), project: { id: '22222', key: 'HV' }, customfield_90001: fieldsBeforeEnd()[F.siteCoordinates] };
  const { deps } = fakeDeps({ fields, capture: endCapture(), spaces });
  const validate = createWorkflowValidator(deps);

  // 30 m away: fine in FV (50 m), too far in HV (25 m from the space entry).
  const result = await validate(event('20000', '20001', APP));
  assert.equal(result.result, false);
  assert.match(result.errorMessage, /within 25 m/);
});

test('a status that is a stage in another space only passes through this space', async () => {
  const spaces = { ...MGTECHDEMO_SPACES, 22222: entryOf({ ...FV, id: '22222', key: 'HV', stages: { 20001: 'end' } }) };
  const { deps } = fakeDeps({ fields: fieldsBeforeStart(), spaces });
  // 20001 is checked somewhere, but the issue is in FV where it isn't a stage.
  assert.deepEqual(await createWorkflowValidator(deps)(event('1', '20001', DISPATCHER)), { result: true });
});

test('every configured space reads all its fields in the one issue call', () => {
  const fields = visitFieldsToRead(VISIT_SPACES);
  for (const id of ['project', 'status', 'assignee', 'attachment', ...Object.values(FV.fields)]) {
    assert.ok(fields.includes(id), `missing ${id}`);
  }
  assert.equal(new Set(fields).size, fields.length);
  assert.deepEqual([...checkedStatusIds(VISIT_SPACES)].sort(), ['10005', '10893', '10894', '6']);
});

// --- stages through the validator -------------------------------------------

test('Start trip: a person transitioning after writing the fields by API is refused', async () => {
  const { deps, calls } = fakeDeps({ fields: fieldsBeforeStart(), capture: null });
  const result = await createWorkflowValidator(deps)(event(STATUS.ASSIGNED, STATUS.EN_ROUTE, TECH));
  assert.deepEqual(result, { result: false, errorMessage: 'Start trip must be done from the Start trip page, not from the ticket.' });
  const warning = calls.logs.find(([level]) => level === 'warn');
  assert.deepEqual(warning[2], { issueKey: ISSUE_KEY, space: 'FV', stage: 'start', checks: ['not-from-page'] });
});

test('End trip: refuses beyond 50 m and reads the end capture', async () => {
  const { deps, calls } = fakeDeps({ fields: fieldsBeforeEnd(), capture: endCapture({ latitude: 12.9716, longitude: 77.5946 }) });
  const result = await createWorkflowValidator(deps)(event(STATUS.EN_ROUTE, STATUS.IN_PROGRESS, APP));
  assert.match(result.errorMessage, /^You must be within 50 m/);
  assert.deepEqual(calls.getCapture, [`${ISSUE_KEY}:end`]);
});

test('ops settings saved in storage win over the space defaults', async () => {
  const { deps } = fakeDeps({ fields: fieldsBeforeEnd(), capture: endCapture(), settings: { arrivalRadiusM: 20 } });
  const result = await createWorkflowValidator(deps)(event(STATUS.EN_ROUTE, STATUS.IN_PROGRESS, APP));
  assert.match(result.errorMessage, /within 20 m/);
});

test('Close: the rating typed on the transition screen (modifiedFields) is seen', async () => {
  const fields = { project: { id: '11924' }, assignee: { accountId: TECH }, [F.customerRating]: null, [F.feedbackCallOutcome]: null };
  const { deps } = fakeDeps({ fields });
  const validate = createWorkflowValidator(deps);

  const notRated = await validate(event(STATUS.VISIT_COMPLETE, STATUS.CLOSED, DISPATCHER, {
    modifiedFields: { [F.feedbackCallOutcome]: { id: '19268' } },
  }));
  assert.equal(notRated.errorMessage, 'Record the customer rating when the customer was reached.');

  const rated = await validate(event(STATUS.VISIT_COMPLETE, STATUS.CLOSED, DISPATCHER, {
    modifiedFields: { [F.feedbackCallOutcome]: { id: '19268' }, [F.customerRating]: { id: '19272' } },
  }));
  assert.deepEqual(rated, { result: true });
});

test('Complete visit: a photo added on the Complete visit screen counts', async () => {
  const fields = fieldsBeforeComplete();
  fields.attachment = fields.attachment.slice(0, 1);
  const { deps } = fakeDeps({ fields });
  const result = await createWorkflowValidator(deps)(event(STATUS.IN_PROGRESS, STATUS.VISIT_COMPLETE, TECH, {
    modifiedFields: { attachment: [{ id: 'new', mimeType: 'image/jpeg' }] },
  }));
  assert.deepEqual(result, { result: true });
});

// --- failing closed ---------------------------------------------------------

test('fails closed when Jira, storage, the Forms API or the app id fail', async () => {
  const cases = [
    fakeDeps({ getIssue: async () => { throw new Error('Reading the issue returned HTTP 503'); } }),
    fakeDeps({ fields: fieldsBeforeStart(), getSettings: async () => { throw new Error('kvs down'); } }),
    fakeDeps({ fields: fieldsBeforeStart(), capture: startCapture(), appAccountId: null }),
    fakeDeps({ getIssue: async () => ({ key: ISSUE_KEY }) }),
  ];
  for (const { deps, calls } of cases) {
    const result = await createWorkflowValidator(deps)(event(STATUS.ASSIGNED, STATUS.EN_ROUTE, APP));
    assert.deepEqual(result, { result: false, errorMessage: COULD_NOT_CHECK });
    assert.equal(calls.logs.at(-1)[0], 'error');
  }

  const forms = fakeDeps({ fields: fieldsBeforeComplete(), getForms: async () => { throw new Error('HTTP 500'); } });
  assert.equal((await createWorkflowValidator(forms.deps)(event(STATUS.IN_PROGRESS, STATUS.VISIT_COMPLETE, TECH))).errorMessage, COULD_NOT_CHECK);

  const noForms = fakeDeps({ fields: fieldsBeforeComplete(), forms: null });
  assert.equal((await createWorkflowValidator(noForms.deps)(event(STATUS.IN_PROGRESS, STATUS.VISIT_COMPLETE, TECH))).errorMessage, COULD_NOT_CHECK);

  const noKey = fakeDeps({ fields: fieldsBeforeStart() });
  assert.equal((await createWorkflowValidator(noKey.deps)({ ...event(STATUS.ASSIGNED, STATUS.EN_ROUTE, APP), issue: {} })).errorMessage, COULD_NOT_CHECK);
});

test('logs never carry coordinates', async () => {
  const { deps, calls } = fakeDeps({ fields: fieldsBeforeEnd(), capture: endCapture({ latitude: 12.9716, longitude: 77.5946 }) });
  await createWorkflowValidator(deps)(event(STATUS.EN_ROUTE, STATUS.IN_PROGRESS, APP));
  assert.ok(!JSON.stringify(calls.logs).includes('12.97'), 'a coordinate reached the logs');
});

// --- visits under the two-map check -----------------------------------------

test('the pin is read for Start and End trip only, by the issue\'s id, creation time and stage', async () => {
  const asked = [];
  const getPin = async (input) => { asked.push(input); return null; };
  const getIssue = (fields) => async (key) => ({ id: ISSUE_ID, key, fields });
  const run = async (from, to, fields, capture) => {
    const { deps } = fakeDeps({ capture, getPin, getIssue: getIssue(fields) });
    return (await createWorkflowValidator(deps)(event(from, to, APP))).result;
  };
  assert.equal(await run(STATUS.ASSIGNED, STATUS.EN_ROUTE, fieldsBeforeStart({ created: 'then' }), startCapture()), true, 'null: an older visit, as before');
  assert.equal(await run(STATUS.EN_ROUTE, STATUS.IN_PROGRESS, fieldsBeforeEnd({ created: 'then' }), endCapture()), true);
  assert.equal(await run(STATUS.IN_PROGRESS, STATUS.VISIT_COMPLETE, fieldsBeforeComplete(), null), true);
  assert.deepEqual(asked, [{ issueId: ISSUE_ID, created: 'then', action: 'start' }, { issueId: ISSUE_ID, created: 'then', action: 'end' }]);
});

test('a pin or trip record that cannot be read refuses with "could not check"', async () => {
  const capture = endCapture({ ...northOf(PIN, 10), siteExact: true });
  for (const getPin of [async () => { throw new Error('storage down'); }, async () => ({}), async () => ({ destination: null, trip: null })]) {
    const { deps } = fakeDeps({ capture, getPin, getIssue: async (key) => ({ id: ISSUE_ID, key, fields: pinnedFieldsBeforeEnd(10) }) });
    const answer = await createWorkflowValidator(deps)(event(STATUS.EN_ROUTE, STATUS.IN_PROGRESS, APP));
    assert.equal(answer.result, false);
  }
  const { deps } = fakeDeps({ capture, getPin: async () => { throw new Error('storage down'); }, getIssue: async (key) => ({ id: ISSUE_ID, key, fields: pinnedFieldsBeforeEnd(10) }) });
  assert.deepEqual(await createWorkflowValidator(deps)(event(STATUS.EN_ROUTE, STATUS.IN_PROGRESS, APP)), { result: false, errorMessage: COULD_NOT_CHECK });
});

test('coordinates or an address typed on the Start trip screen are checked against the pin too', async () => {
  const capture = startCapture();
  const pin = { destination: pinDestination(), trip: frozenTrip('exact', { startedAt: capture.capturedAt }) };
  const run = async (modifiedFields) => {
    const { deps } = fakeDeps({ capture, getPin: async () => pin, getIssue: async (key) => ({ id: ISSUE_ID, key, fields: pinnedFieldsBeforeStart() }) });
    return (await createWorkflowValidator(deps)({ ...event(STATUS.ASSIGNED, STATUS.EN_ROUTE, APP), modifiedFields })).result;
  };
  assert.equal(await run(undefined), true);
  assert.equal(await run({ [F.siteCoordinates]: '12.600000, 77.600000' }), false);
  assert.equal(await run({ [FV.addressField]: 'Elsewhere, Testpur' }), false);
});

// --- helpers ----------------------------------------------------------------

test('effectiveSettings layers defaults, space and saved values, ignoring bad ones', () => {
  assert.deepEqual(effectiveSettings(), DEFAULT_VISIT_SETTINGS);
  const settings = effectiveSettings(
    { arrivalRadiusM: 40, minOnSitePhotos: 3 },
    { arrivalRadiusM: 75, endMaxAccuracyM: 'x', startMaxAccuracyM: -1, requireAppExecutor: 'no', minOnSitePhotos: NaN },
  );
  assert.equal(settings.arrivalRadiusM, 75);
  assert.equal(settings.minOnSitePhotos, 3);
  assert.equal(settings.endMaxAccuracyM, DEFAULT_VISIT_SETTINGS.endMaxAccuracyM);
  assert.equal(settings.startMaxAccuracyM, DEFAULT_VISIT_SETTINGS.startMaxAccuracyM);
  assert.equal(settings.requireAppExecutor, true);
});

test('mergeFields: screen values win, a cleared field stays cleared', () => {
  assert.deepEqual(mergeFields({ a: 1, b: 2 }, { b: null, c: 3 }), { a: 1, b: null, c: 3 });
  assert.deepEqual(mergeFields(null, undefined), {});
});

test('mergeFields adds screen attachments to the issue ones, without duplicates', () => {
  const onIssue = [{ id: '1', mimeType: 'image/jpeg' }];
  const merged = mergeFields({ attachment: onIssue }, { attachment: [{ id: '1' }, { id: '2', mimeType: 'image/png' }, null] }, { executorId: TECH, now: NOW });
  assert.equal(merged.attachment.length, 2);
  assert.deepEqual(merged.attachment[1].author, { accountId: TECH });
  assert.equal(merged.attachment[1].created, new Date(NOW).toISOString());
});
