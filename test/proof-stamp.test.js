import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { proofStamp, proofSubmittedAt, stampsProofAt } from '../src/lib/proof-stamp.js';
import { ARRIVED_AT, DISPATCHER, F, FV, SUBMITTED_CHECKLIST, fieldsBeforeComplete, photo, visit } from './visit-fixtures.js';
import { backendModule } from './backend-fixture.js';
import { visitSpaceFor, visitSpacesFrom, DEFAULT_VISIT_SETTINGS } from '../src/field-visit-config.js';
import { effectiveSettings } from '../src/lib/workflow-validator.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

// Proof Submitted At (Harsha, 19 Dec: "Build the stamp"): the moment a
// visit's proof was complete, from times Jira recorded: the later of the
// upload of the last photo the rule needs and the checklist's submission.

const VISIT_COMPLETE = '10894';
const CLOSED = '6';
const at = (minutesAfterArrival) => new Date(ARRIVED_AT + minutesAfterArrival * 60_000).toISOString();
const checklist = (updated, submitted = true) => [{ ...SUBMITTED_CHECKLIST[0], submitted, updated }];
const done = (overrides = {}) => visit({
  fields: fieldsBeforeComplete({ attachment: [photo({ created: at(5) }), photo({ created: at(9) })], status: { id: VISIT_COMPLETE } }),
  forms: checklist(at(12)),
  ...overrides
});
const jira = (iso) => new Date(Date.parse(iso)).toISOString().replace('Z', '+0000');

describe('proofSubmittedAt', () => {
  test('the checklist submitted after the photos: its time', () => {
    assert.equal(proofSubmittedAt(done()), Date.parse(at(12)));
  });

  test('the last needed photo after the checklist: that photo\'s time', () => {
    assert.equal(proofSubmittedAt(done({ forms: checklist(at(3)) })), Date.parse(at(9)));
  });

  test('extra photos after proof was complete do not move it', () => {
    const fields = fieldsBeforeComplete({ attachment: [photo({ created: at(5) }), photo({ created: at(9) }), photo({ created: at(40) })] });
    assert.equal(proofSubmittedAt(done({ fields })), Date.parse(at(12)));
  });

  test('photos that do not count for the rule do not count here (before arrival, someone else, not an image)', () => {
    const attachment = [
      photo({ created: at(-1) }),
      photo({ created: at(2), author: { accountId: DISPATCHER } }),
      photo({ created: at(3), mimeType: 'application/pdf' }),
      photo({ created: at(20) }),
      photo({ created: at(25) })
    ];
    assert.equal(proofSubmittedAt(done({ fields: fieldsBeforeComplete({ attachment }) })), Date.parse(at(25)));
  });

  test('attachments in any order', () => {
    const fields = fieldsBeforeComplete({ attachment: [photo({ created: at(9) }), photo({ created: at(5) })] });
    assert.equal(proofSubmittedAt(done({ fields, forms: checklist(at(1)) })), Date.parse(at(9)));
  });

  test('a space that needs no photos: the checklist alone', () => {
    const fields = fieldsBeforeComplete({ attachment: [] });
    assert.equal(proofSubmittedAt(done({ fields, settings: { ...DEFAULT_VISIT_SETTINGS, minOnSitePhotos: 0 } })), Date.parse(at(12)));
  });

  test('proof not complete, or a time Jira did not give: null, never a guess', () => {
    assert.equal(proofSubmittedAt(done({ fields: fieldsBeforeComplete({ attachment: [photo({ created: at(5) })] }) })), null, 'one photo of two');
    assert.equal(proofSubmittedAt(done({ forms: checklist(at(12), false) })), null, 'checklist not submitted');
    assert.equal(proofSubmittedAt(done({ forms: [] })), null, 'no checklist');
    assert.equal(proofSubmittedAt(done({ forms: checklist(undefined) })), null, 'no submission time');
    assert.equal(proofSubmittedAt(done({ forms: checklist('not a time') })), null, 'unreadable submission time');
    assert.equal(proofSubmittedAt(done({ fields: fieldsBeforeComplete({ [F.tripEndedAt]: null }) })), null, 'never arrived');
  });
});

describe('proofStamp', () => {
  test('at Visit Complete, empty field: writes the time in Jira\'s format', () => {
    assert.deepEqual(proofStamp(done()), { [F.proofSubmittedAt]: jira(at(12)) });
  });

  test('a closed visit with no stamp gets one too', () => {
    const fields = { ...done().fields, status: { id: CLOSED } };
    assert.deepEqual(proofStamp(done({ fields })), { [F.proofSubmittedAt]: jira(at(12)) });
  });

  test('written once: an existing stamp is never changed', () => {
    const fields = { ...done().fields, [F.proofSubmittedAt]: '2026-12-01T10:00:00.000+0000' };
    assert.deepEqual(proofStamp(done({ fields })), {});
  });

  test('before Visit Complete nothing is written, even with all proof in', () => {
    for (const id of Object.keys(FV.stages).filter((key) => !['complete', 'close'].includes(FV.stages[key])).concat(['1'])) {
      assert.deepEqual(proofStamp(done({ fields: { ...done().fields, status: { id } } })), {}, `status ${id}`);
    }
  });

  test('a space with no Proof Submitted At field: nothing', () => {
    const space = { ...FV, fields: { ...FV.fields, proofSubmittedAt: undefined } };
    assert.deepEqual(proofStamp(done({ space })), {});
  });

  test('proof incomplete at Visit Complete (rule off or moved by hand): nothing', () => {
    assert.deepEqual(proofStamp(done({ forms: [] })), {});
  });
});

// Forge side (src/visit-jira.js stampProof): which Jira calls it makes.
describe('stampProof (Forge side)', () => {
  const SPACES = MGTECHDEMO_SPACES;
  const FV_ID = Object.values(SPACES).find((space) => space.key === 'FV').id;
  const event = (statusId, eventType = 'avi:jira:updated:issue') => ({
    eventType,
    issue: { key: 'FV-20', fields: { project: { id: FV_ID }, ...(statusId ? { status: { id: statusId } } : {}) } }
  });
  const route = (strings, ...values) => strings.reduce((path, part, index) => path + part + (values[index] ?? ''), '');
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

  function harness({ issueFields = done().fields, forms = done().forms, formsStatus = 200, saved = null } = {}) {
    const calls = [];
    const fetch = async (path, options = {}) => {
      calls.push(`${options.method || 'GET'} ${path.split('?')[0]}`);
      if (path.startsWith('/rest/api/3/issue/')) return reply(200, { key: 'FV-20', fields: { project: { id: FV_ID }, ...issueFields } });
      if (path.startsWith('/forms/issue/')) return reply(formsStatus, forms);
      throw new Error(`unexpected ${path}`);
    };
    const module = backendModule('visit-jira.js', {
      api: { asApp: () => ({ requestJira: fetch }) },
      route,
      requestJiraWithDeadline: (client, path, options) => client.requestJira(path, options),
      kvs: { get: async () => saved },
      ensureOk: async (response, action) => { if (!response.ok) { const error = new Error(`${action} failed`); error.status = response.status; throw error; } },
      visitSpacesFrom, visitSpaceFor, visitFieldsToRead: () => [], visitSettingsKey: (id) => `visit:settings:${id}`,
      captureKey: () => '', createTripCapture: () => () => {}, createTripRecovery: () => () => {}, appendRefusal: () => {}, siteCoordinatesUpdate: () => {},
      assigneeToRestore: () => undefined, assignmentFields: () => ({}), currentAssignment: () => null,
      isInServiceArea: () => true, parseCoordinates: () => null, fetchRoadDistance: async () => null, refreshJob: async () => null,
      proofStamp, stampsProofAt, effectiveSettings
    }, ['stampProof', 'updateVisitFields']);
    return { module, calls };
  }

  // The write goes through updateVisitFields: a PUT on the issue.
  const puts = (calls) => calls.filter((call) => call.startsWith('PUT'));

  test('an event whose status is not Visit Complete or Closed costs no Jira call', async () => {
    const { module, calls } = harness();
    await module.stampProof(event('10893'), SPACES);
    assert.deepEqual(calls, []);
  });

  test('at Visit Complete with no stamp: one issue read, one forms read, one write', async () => {
    const { module, calls } = harness();
    await module.stampProof(event(VISIT_COMPLETE), SPACES);
    assert.deepEqual(calls, ['GET /rest/api/3/issue/FV-20', 'GET /forms/issue/FV-20/form', 'PUT /rest/api/3/issue/FV-20']);
  });

  test('the event without a status still reads the issue (never skipped on a guess)', async () => {
    const { module, calls } = harness();
    await module.stampProof(event(null), SPACES);
    assert.equal(puts(calls).length, 1);
  });

  test('already stamped: one issue read, no forms read, no write', async () => {
    const { module, calls } = harness({ issueFields: { ...done().fields, [F.proofSubmittedAt]: '2026-12-01T10:00:00.000+0000' } });
    await module.stampProof(event(VISIT_COMPLETE), SPACES);
    assert.deepEqual(calls, ['GET /rest/api/3/issue/FV-20']);
  });

  test('no forms on the issue (404): no write', async () => {
    const { module, calls } = harness({ formsStatus: 404, forms: { errorMessage: 'none' } });
    await module.stampProof(event(VISIT_COMPLETE), SPACES);
    assert.deepEqual(puts(calls), []);
  });

  test('a forms read that fails never throws out of the trigger', async () => {
    const { module, calls } = harness({ formsStatus: 500, forms: {} });
    await module.stampProof(event(VISIT_COMPLETE), SPACES);
    assert.deepEqual(puts(calls), []);
  });

  test('a space nobody set up, or no spaces at all: no call', async () => {
    const { module, calls } = harness();
    await module.stampProof({ ...event(VISIT_COMPLETE), issue: { key: 'XX-1', fields: { project: { id: '99999' }, status: { id: VISIT_COMPLETE } } } }, SPACES);
    await module.stampProof(event(VISIT_COMPLETE), {});
    assert.deepEqual(calls, []);
  });

  test('ops\' saved photo count is used: 3 needed, 2 uploaded, no write', async () => {
    const { module, calls } = harness({ saved: { minOnSitePhotos: 3 } });
    await module.stampProof(event(VISIT_COMPLETE), SPACES);
    assert.deepEqual(puts(calls), []);
  });

  test('a deleted issue event does nothing', async () => {
    const { module, calls } = harness();
    await module.stampProof(event(VISIT_COMPLETE, 'avi:jira:deleted:issue'), SPACES);
    assert.deepEqual(calls, []);
  });
});
