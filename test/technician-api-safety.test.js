import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import * as http from '../src/lib/http.js';
import * as validate from '../src/lib/validate.js';
import * as screen from '../src/lib/transition-screen.js';
import * as forms from '../src/lib/forms.js';
import * as oauth from '../src/lib/oauth.js';
import * as spaces from '../src/spaces.js';
import * as distance from '../src/lib/distance.js';
import * as config from '../src/config.js';
import { visitSpaceFor, visitSpacesFrom } from '../src/field-visit-config.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

// This site's settings, as src/settings.js loadSite gives them.
const SITE = { spaces: MGTECHDEMO_SPACES, timeZone: 'Asia/Kolkata' };

const session = { accountId: 'old', checkedAt: Date.now(), expiresAt: Date.now() + 60000 };
const own = { project: { id: '11920' }, assignee: { accountId: 'old' } };
const req = (body = {}) => ({ body: JSON.stringify(body) });
function app(overrides = {}) {
  return backendModule('technician-app.js', {
    ...http, ...validate, ...screen, ...forms, ...oauth, ...spaces, ...distance, ...config, visitSpaceFor, visitSpacesFrom,
    getSession: async () => session, loadSite: async () => SITE, getCachedJob: async () => ({ projectId: '11920', summary: 'Fixture' }),
    isAssignedTo: async () => true, getIssueFields: async () => own,
    readMobileTrip: async () => null, refreshJob: async () => ({ key: 'DIST-1' }),
    getTechnicianStatus: async () => ({}), getJobsVersion: async () => 1,
    getPreferences: async () => ({}), getSavedLocations: async () => [],
    getDuty: async () => ({ onDuty: false }), savePoints: async () => {}, updateTechnicianStatus: async () => {},
    loadTransitionScreens: async () => ({ transitions: [{ id: '41', fields: [] }], issueFields: own }),
    ...overrides
  }, ['handleTechnicianRequest', 'handleApi', 'handleDay', 'handleTransition', 'handleComment', 'handleUpload', 'handleAddForm', 'handleSaveForm', 'handleArrive']);
}
const mutations = [
  ['comment', 'handleComment', req({ text: 'An internal note' })],
  ['upload', 'handleUpload', req({ filename: 'photo.jpg', contentType: 'image/jpeg', data: Buffer.from('photo').toString('base64') })],
  ['attach form', 'handleAddForm', req({ templateId: 'template' })],
  ['save form', 'handleSaveForm', req({ answers: {} })],
  ['arrive', 'handleArrive', req({ latitude: 12.97, longitude: 77.6, accuracy: 10 })]
];
for (const [name, handler, request] of mutations) {
  for (const [reason, fields] of [['reassigned', { ...own, assignee: { accountId: 'new' } }], ['unconfigured', { ...own, project: { id: 'unknown' } }], ['missing project', { assignee: own.assignee }]]) {
    test(`${name} refuses fresh ${reason} issue despite an owned cache`, async () => {
      let writes = 0, reads = 0, formReads = 0;
      const api = app({ getIssueFields: async () => { reads++; return fields; },
        addComment: async () => { writes++; }, uploadAttachment: async () => { writes++; return {}; },
        addIssueForm: async () => { writes++; }, saveIssueForm: async () => { writes++; },
        listProjectFormTemplates: async () => [{ id: 'template' }],
        getIssueForm: async () => { formReads++; return { name: 'Checklist', design: { questions: {} }, state: {} }; }
      });
      const reply = handler === 'handleSaveForm' ? await api[handler](session, SITE, 'DIST-1', 'form', request) : await api[handler](session, SITE, 'DIST-1', request);
      assert.equal(writes, 0);
      assert.equal(formReads, 0);
      assert.equal(reply.statusCode, 404);
      assert.equal(reads, 1);
    });
  }
}
test('the stored arrival is bound to the verified job even when the phone names another one', async () => {
  const records = new Map();
  const { savePoints } = backendModule('sessions.js', {
    ...config, randomUUID: () => 'fixture', kvs: { set: async (key, value) => records.set(key, value) }
  }, ['savePoints']);
  const api = app({ savePoints, getDuty: async () => ({ onDuty: true }), addComment: async () => {} });
  const reply = await api.handleArrive(session, SITE, 'DIST-1', req({ latitude: 12, longitude: 77, issueKey: 'FV-2' }));
  assert.equal(reply.statusCode, 200);
  assert.equal(records.get('techpos:old').issueKey, 'DIST-1');
});

test('save form checks fresh ownership before reading the form even when submitted', async () => {
  let formReads = 0, writes = 0;
  const api = app({
    getIssueFields: async () => ({ ...own, assignee: { accountId: 'new' } }),
    getIssueForm: async () => { formReads++; return { name: 'Checklist', design: { questions: {} }, state: { status: 'submitted' } }; },
    saveIssueForm: async () => { writes++; }
  });
  const reply = await api.handleSaveForm(session, SITE, 'DIST-1', 'form', req({ answers: {} }));
  assert.equal(reply.statusCode, 404);
  assert.equal(formReads, 0);
  assert.equal(writes, 0);
});
for (const fields of [{ ...own, assignee: { accountId: 'new' } }, { ...own, project: { id: 'unknown' } }, { assignee: own.assignee }]) {
  test(`transition reuses its fresh screen read and refuses ${JSON.stringify(fields)}`, async () => {
    let writes = 0;
    const api = app({ getIssueFields: async () => { throw new Error('Do not add a duplicate ownership read'); },
      loadTransitionScreens: async () => ({ transitions: [{ id: '41', fields: [] }], issueFields: fields }),
      transitionIssue: async () => { writes++; }
    });
    const reply = await api.handleTransition(session, SITE, 'DIST-1', req({ transitionId: '41' }));
    assert.equal(writes, 0); assert.equal(reply.statusCode, 404);
  });
}
test('fresh assignment authorizes notes even when the event cache has not caught up', async () => {
  let writes = 0;
  const api = app({ isAssignedTo: async () => false, addComment: async (actor) => { assert.equal(actor, session); writes++; } });
  assert.equal((await api.handleComment(session, SITE, 'DIST-1', req({ text: 'Fresh owner' }))).statusCode, 200);
  assert.equal(writes, 1);
});
test('transition uses fresh project configuration for trip-only ids', async () => {
  let writes = 0;
  const api = app({ loadTransitionScreens: async () => ({ transitions: [{ id: '21', fields: [] }], issueFields: { ...own, project: { id: '11924' } } }), transitionIssue: async () => { writes++; } });
  assert.equal((await api.handleTransition(session, SITE, 'FV-1', req({ transitionId: '21' }))).statusCode, 409);
  assert.equal(writes, 0);
});
for (const phase of ['starting', 'active', 'ending', 'interrupted']) {
  test(`unfinished ${phase} trips block API day-end and sign-out without writes`, async () => {
    let writes = 0;
    const api = app({ readMobileTrip: async () => ({ phase, startOperation: 'unchanged', endOperation: 'unchanged' }),
      deleteSession: async () => { writes++; }, forgetUserTokens: async () => { writes++; }, setDuty: async () => { writes++; return {}; } });
    assert.equal((await api.handleDay(session, req(), false)).statusCode, 409);
    assert.equal((await api.handleApi({ name: 'signOut' }, { headers: { Authorization: 'Bearer ' + 'a'.repeat(43) } })).statusCode, 409);
    assert.equal(writes, 0);
  });
}
test('API preserves useful upstream rate-limit and timeout categories', async () => {
  const api = app({ getTechnicianStatus: async () => { const e = new Error('limited'); e.status = 429; e.retryAfterMs = 2500; e.retryable = true; throw e; } });
  const limited = await api.handleApi({ name: 'me' }, {});
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.headers['Retry-After'], ['3']);
  assert.equal(JSON.parse(limited.body).retryAfterMs, 2500);
  const timed = app({ getTechnicianStatus: async () => { const e = new Error('slow'); e.status = 504; e.code = 'UPSTREAM_TIMEOUT'; throw e; } });
  assert.equal((await timed.handleApi({ name: 'me' }, {})).statusCode, 504);
});
test('a sign-out token failure keeps the session available for retry', async () => {
  let deleted = false;
  const api = app({ forgetUserTokens: async () => { const e = new Error('Refreshing'); e.status = 503; throw e; }, deleteSession: async () => { deleted = true; } });
  assert.equal((await api.handleApi({ name: 'signOut' }, {})).statusCode, 503);
  assert.equal(deleted, false);
});
test('Navigate needs a session, and passes on what the check said without storing it anywhere', async () => {
  const asked = [];
  const answer = { status: 200, body: { revision: '1-1', kind: 'address', value: 'Sample Residency' } };
  const api = app({ readNavigation: async (input) => { asked.push(input); return answer; } });
  const reply = await api.handleApi({ name: 'jobNavigation', issueKey: 'FV-1' }, { headers: {} });
  assert.deepEqual([reply.statusCode, JSON.parse(reply.body), reply.headers['Cache-Control']], [200, answer.body, ['no-store']]);
  assert.deepEqual(asked, [{ session, issueKey: 'FV-1', spaces: SITE.spaces }]);

  const signedOut = app({ getSession: async () => null, readNavigation: async () => { throw new Error('must not be asked'); } });
  assert.equal((await signedOut.handleApi({ name: 'jobNavigation', issueKey: 'FV-1' }, { headers: {} })).statusCode, 401);

  const refused = app({ readNavigation: async () => ({ status: 409, body: { error: 'Tap again.', code: 'PIN_CHANGED' } }) });
  const no = await refused.handleApi({ name: 'jobNavigation', issueKey: 'FV-1' }, { headers: {} });
  assert.deepEqual([no.statusCode, JSON.parse(no.body)], [409, { error: 'Tap again.', code: 'PIN_CHANGED' }]);
});
test('a failed Navigate check logs neither an address nor a coordinate', async () => {
  const lines = [];
  const api = app({
    console: { error: (...args) => lines.push(args.join(' ')), warn() {}, log() {} },
    readNavigation: async () => { throw Object.assign(new Error('no route to Sample Residency 12.5, 77.5'), { status: 429, details: 'Sample Residency' }); }
  });
  const reply = await api.handleApi({ name: 'jobNavigation', issueKey: 'FV-1' }, { headers: {} });
  assert.equal(reply.statusCode, 429);
  assert.equal(JSON.parse(reply.body).code, 'RATE_LIMITED');
  assert.ok(lines.length > 0);
  assert.doesNotMatch(lines.join('\n') + reply.body, /Sample|12\.5|77\.5/);
});

test('Start my day keeps where it was pressed; a missing or useless reading never stops the day', async () => {
  const at = new Date().toISOString();
  const good = { latitude: 52.52, longitude: 13.4, accuracy: 35, recordedAt: at };
  const press = async (body, onDuty = true) => {
    let kept;
    const api = app({ MAX_READING_ACCURACY_M: 1000, setDuty: async (_session, _onDuty, point) => { kept = point; return { onDuty, dayStartedAt: at }; } });
    const reply = await api.handleDay(session, req(body), onDuty);
    assert.equal(reply.statusCode, 200);
    return { kept, located: JSON.parse(reply.body).located };
  };
  assert.deepEqual(await press({ points: [good] }), { kept: good, located: true });
  assert.deepEqual((await press({ points: [{ ...good, accuracy: 1000 }] })).located, true);
  for (const body of [{}, { points: [] }, { points: 'x' }, { points: [{ ...good, accuracy: 1001 }] }, { points: [{ ...good, accuracy: undefined }] }, { points: [{ ...good, latitude: 91 }] }]) {
    assert.deepEqual(await press(body), { kept: null, located: false }, JSON.stringify(body));
  }
  assert.equal((await press({ points: [good] }, false)).kept, null, 'nothing is kept when the day ends');
});
