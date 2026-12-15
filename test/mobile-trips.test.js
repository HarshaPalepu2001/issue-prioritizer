import { test } from 'node:test';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { backendModule } from './backend-fixture.js';
import { createMobileTrips, tripView, positionForIssue } from '../src/lib/mobile-trips.js';
import * as spaces from '../src/spaces.js';
import * as tokens from '../src/lib/tokens.js';
import * as coordinates from '../src/lib/coordinates.js';

const NOW = Date.parse('2026-12-09T10:00:00Z');
const SESSION = { accountId: 'asha', nativeDeviceId: 'device-123456789' };
const reading = (time = NOW, extra = {}) => ({ latitude: 12.97, longitude: 77.6, accuracy: 10, recordedAt: new Date(time).toISOString(), isMock: false, ...extra });
const start = { deviceId: 'device-123456789', operationId: 'start-1234567890', issueKey: 'FV-12', reading: reading() };

function setup() {
  let stored = null, locked = false, clock = NOW;
  const history = [], captures = [];
  const deps = {
    now: () => clock, id: () => 'trip-1234567890',
    lock: async () => { if (locked) return false; locked = true; return true; }, unlock: async () => { locked = false; },
    read: async () => structuredClone(stored), write: async (_, state) => { stored = structuredClone(state); },
    issue: async () => ({ projectId: '11924', assigned: true, done: false }),
    capture: async (_, trip, action) => { captures.push(action); return { status: 200, body: { recordedAt: new Date(clock).toISOString() } }; },
    history: async (_, trip, points) => { history.push({ trip, points }); }
  };
  return { deps, handle: createMobileTrips(deps), history, captures, state: () => stored, clock: (value) => { clock = value; } };
}

test('start binds the authenticated technician, selected issue and device; retry does not transition again', async () => {
  const s = setup();
  const first = await s.handle(SESSION, 'start', start);
  assert.equal(first.status, 200);
  assert.equal(first.body.trip.issueKey, 'FV-12');
  assert.equal(first.body.trip.accountId, 'asha');
  assert.equal(first.body.trip.phase, 'active');
  assert.equal((await s.handle(SESSION, 'start', start)).body.trip.id, first.body.trip.id);
  assert.deepEqual(s.captures, ['start']);
});
test('any assigned supported issue may start, not only field visits', async () => {
  const s = setup(); s.deps.issue = async () => ({ projectId: '11920', assigned: true, done: false });
  assert.equal((await s.handle(SESSION, 'start', { ...start, issueKey: 'DIST-44' })).status, 200);
});
test('unassigned/completed issues and a second device cannot start a trip', async () => {
  const s = setup(); s.deps.issue = async () => ({ projectId: '11924', assigned: false });
  assert.equal((await s.handle(SESSION, 'start', start)).status, 403);
  s.deps.issue = async () => ({ projectId: '11924', assigned: true, done: true });
  assert.equal((await s.handle(SESSION, 'start', start)).status, 409);
  s.deps.issue = async () => ({ projectId: '11924', assigned: true });
  await s.handle(SESSION, 'start', start);
    assert.equal((await s.handle({ accountId: 'asha', nativeDeviceId: 'device-other1234' }, 'start', { ...start, deviceId: 'device-other1234' })).status, 403);
});
test('lost capture responses leave a recoverable starting operation; retries keep its ID', async () => {
  const s = setup(); let calls = 0;
  s.deps.capture = async (_, trip) => { calls++; assert.equal(trip.id, 'trip-1234567890'); if (calls === 1) throw new Error('network'); return { status: 200, body: {} }; };
  await assert.rejects(s.handle(SESSION, 'start', start), /network/);
  assert.equal(s.state().phase, 'starting');
  assert.equal((await s.handle(SESSION, 'start', start)).body.trip.phase, 'active');
});
test('points deduplicate and old fixes never become live just because a batch arrived now', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const body = { deviceId: start.deviceId, tripId: s.state().id, points: [{ ...reading(), sequence: 1 }] };
  assert.equal((await s.handle(SESSION, 'points', body)).body.saved, 1);
  assert.equal((await s.handle(SESSION, 'points', body)).body.saved, 0);
  s.clock(NOW + 120000);
  await s.handle(SESSION, 'points', { ...body, points: [{ ...reading(NOW + 1000), sequence: 2 }] });
  assert.equal(tripView(s.state(), NOW + 120000).fresh, false);
  assert.equal(s.history.length, 2);
});
test('mock, invalid, future and wrong-device points are refused without moving latest', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const body = { deviceId: start.deviceId, tripId: s.state().id, points: [{ ...reading(), sequence: 1 }] };
  for (const point of [reading(NOW, { isMock: true }), reading(NOW, { latitude: 91 }), reading(NOW + 300000)]) {
    assert.equal((await s.handle(SESSION, 'points', { ...body, points: [{ ...point, sequence: 1 }] })).status, 400);
  }
  assert.equal((await s.handle(SESSION, 'points', { ...body, deviceId: 'device-other1234' })).status, 403);
  assert.equal(s.state().sequence, 0);
});
test('refused end remains active; accepted end is idempotent and late points cannot revive it', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const body = { deviceId: start.deviceId, tripId: s.state().id, operationId: 'end-123456789012', reading: reading() };
  s.deps.capture = async () => ({ status: 409, body: { error: 'Too far from customer' } });
  assert.equal((await s.handle(SESSION, 'end', body)).status, 409);
  assert.equal(s.state().phase, 'active');
  s.deps.capture = async () => ({ status: 200, body: {} });
  assert.equal((await s.handle(SESSION, 'end', body)).body.trip.phase, 'ended');
  assert.equal((await s.handle(SESSION, 'end', body)).status, 200);
  const reply = await s.handle(SESSION, 'points', { ...body, points: [{ ...reading(), sequence: 1 }] });
  assert.equal(reply.status, 200); assert.equal(reply.body.trip.phase, 'ended');
  assert.equal(tripView(s.state(), NOW).fresh, false);
});
test('interruption stops live status and requires explicit resume, preserving sequence', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const body = { deviceId: start.deviceId, tripId: s.state().id };
  assert.equal((await s.handle(SESSION, 'interrupt', body)).body.trip.phase, 'interrupted');
  assert.equal((await s.handle(SESSION, 'points', { ...body, points: [{ ...reading(), sequence: 1 }] })).status, 200);
  assert.equal(s.state().phase, 'interrupted');
  assert.equal(tripView(s.state(), NOW).fresh, false);
  assert.equal((await s.handle(SESSION, 'resume', { ...body, reading: reading() })).body.trip.phase, 'active');
});
test('history from a previous ended trip can sync without replacing the current trip', async () => {
  const s = setup();
  const old = { id: 'oldtrip-12345678', accountId: 'asha', deviceId: start.deviceId, issueKey: 'DIST-1', projectId: '11920', phase: 'ended',
    startedAt: new Date(NOW - 30000).toISOString(), endedAt: new Date(NOW).toISOString(), sequence: 0 };
  s.deps.readTrip = async () => old;
  const write = s.deps.write;
  s.deps.write = async (id, trip, options) => { if (!options?.archived) await write(id, trip); };
  await s.handle(SESSION, 'start', start);
  const reply = await s.handle(SESSION, 'points', { deviceId: start.deviceId, tripId: old.id, points: [{ ...reading(NOW - 1000), sequence: 1 }] });
  assert.equal(reply.status, 200); assert.equal(reply.body.saved, 1);
  assert.equal(s.state().issueKey, 'FV-12');
});
test('an interrupted uncertain start is reconciled before sharing can resume', async () => {
  const s = setup(); let calls = 0;
  s.deps.capture = async () => { if (++calls === 1) throw new Error('lost'); return { status: 200, body: { recordedAt: new Date(NOW).toISOString() } }; };
  await assert.rejects(s.handle(SESSION, 'start', start));
  const owner = { deviceId: start.deviceId, tripId: s.state().id };
  await s.handle(SESSION, 'interrupt', owner);
  assert.equal((await s.handle(SESSION, 'resume', { ...owner, reading: reading() })).status, 409);
  assert.equal((await s.handle(SESSION, 'start', start)).body.trip.phase, 'active');
  assert.equal(calls, 2);
});
test('reassignment stops the old technician stream on the next upload', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  s.deps.issue = async () => ({ projectId: '11924', assigned: false });
  const result = await s.handle(SESSION, 'points', { deviceId: start.deviceId, tripId: s.state().id, points: [{ ...reading(), sequence: 1 }] });
  assert.equal(result.status, 409);
  assert.equal(s.state().phase, 'abandoned');
  assert.equal(s.history.length, 0);
});
test('native ownership cannot be copied from GET into a browser or other native session', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const browser = { accountId: 'asha' };
  const view = await s.handle(browser, 'get');
  assert.equal(view.body.trip.deviceId, undefined);
  assert.equal(view.body.trip.startOperation, undefined);
  assert.equal((await s.handle(browser, 'interrupt', { deviceId: start.deviceId, tripId: s.state().id })).status, 403);
  assert.equal((await s.handle({ ...SESSION, nativeDeviceId: 'different-device' }, 'interrupt', { deviceId: start.deviceId, tripId: s.state().id })).status, 403);
});
test('lock contention is retryable and preserves start/end operation receipts', async () => {
  const s = setup(); s.deps.lock = async () => false;
  const reply = await s.handle(SESSION, 'start', start);
  assert.equal(reply.body.code, 'BUSY'); assert.equal(reply.body.retryable, true);
});
test('start replay after end returns its old result rather than creating another trip', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  await s.handle(SESSION, 'end', { deviceId: start.deviceId, tripId: s.state().id, operationId: 'end-123456789012', reading: reading() });
  const result = await s.handle(SESSION, 'start', start);
  assert.equal(result.body.trip.phase, 'ended');
  assert.deepEqual(s.captures, ['start', 'end']);
});
test('refused end from interrupted remains interrupted; external arrival releases tracking without claiming app arrival', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const owner = { deviceId: start.deviceId, tripId: s.state().id };
  await s.handle(SESSION, 'interrupt', owner);
  s.deps.capture = async () => ({ status: 409, body: { error: 'Too far' } });
  await s.handle(SESSION, 'end', { ...owner, operationId: 'end-123456789012', reading: reading() });
  assert.equal(s.state().phase, 'interrupted');
  await s.handle(SESSION, 'resume', { ...owner, reading: reading() });
  s.deps.issue = async () => ({ projectId: '11924', assigned: true, trackingAllowed: false });
  assert.equal((await s.handle(SESSION, 'points', { ...owner, points: [{ ...reading(), sequence: 1 }] })).status, 409);
  assert.equal(s.state().phase, 'abandoned');
  assert.equal(s.state().endCapture, undefined);
});
test('late history after an ended trip acknowledges but discards post-end fixes', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const owner = { deviceId: start.deviceId, tripId: s.state().id };
  await s.handle(SESSION, 'end', { ...owner, operationId: 'end-123456789012', reading: reading() });
  s.clock(NOW + 10000);
  const reply = await s.handle(SESSION, 'points', { ...owner, points: [{ ...reading(NOW + 1000), sequence: 1 }] });
  assert.equal(reply.status, 200); assert.equal(reply.body.saved, 0); assert.equal(reply.body.discarded, 1);
  assert.equal(s.state().phase, 'ended');
});
test('another authenticated installation can explicitly release its own lost-device trip', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const reply = await s.handle({ ...SESSION, nativeDeviceId: 'device-other1234' }, 'abandon', { deviceId: 'device-other1234', tripId: s.state().id });
  assert.equal(reply.body.trip.phase, 'abandoned');
  assert.equal(reply.body.trip.endCapture, undefined);
});
test('aggregate positions require manager access, visible tracked issue and current ownership/status', async () => {
  const s = setup(); await s.handle(SESSION, 'start', start);
  const issue = { key: 'FV-12', fields: { project: { id: '11924' }, assignee: { accountId: 'asha' }, status: { id: 'enroute' } } };
  const options = { projectId: '11924', enRouteStatus: 'enroute', canManage: true, now: NOW };
  assert.equal(positionForIssue(s.state(), null, options), null);
  assert.equal(positionForIssue(s.state(), issue, { ...options, canManage: false }), null);
  assert.equal(positionForIssue(s.state(), issue, { ...options, projectId: 'other' }), null);
  assert.equal(positionForIssue(s.state(), { ...issue, fields: { ...issue.fields, status: { id: 'inprogress' } } }, options), null);
  assert.equal(positionForIssue(s.state(), issue, options).latitude, 12.97);
});

test('mobile-trips adapter calls captureTrip once without invoking a post-commit refreshJob', async () => {
  const source = readFileSync(new URL('../src/mobile-trips.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\brefreshJob\b/);

  const now = Date.now();
  const store = new Map();
  let captureCalls = 0, refreshCalls = 0;
  let statusId = '10842';
  const kvs = {
    get: async (k) => store.get(k) ?? null,
    set: async (k, v, opts) => {
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(k)) {
        const err = new Error('Conflict');
        err.code = 'CONFLICT';
        throw err;
      }
      store.set(k, structuredClone(v));
    },
    delete: async (k) => { store.delete(k); }
  };
  const mod = backendModule('mobile-trips.js', {
    api: { asApp: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({}) }) }), asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({}) }) }) },
    route: (strings, ...values) => strings.reduce((p, s, i) => p + s + (values[i] ?? ''), ''),
    requestJiraWithDeadline: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    kvs,
    randomUUID: () => 'trip-adapter-123456',
    createMobileTrips,
    tripView,
    getIssueFields: async () => ({
      project: { id: '11924' },
      assignee: { accountId: 'asha' },
      status: { id: statusId, statusCategory: { key: 'indeterminate' } },
      summary: 'Visit 12',
      customfield_13674: '12.970000, 77.600000'
    }),
    ...spaces,
    captureTrip: async ({ action }) => {
      captureCalls++;
      statusId = action === 'start' ? '10893' : '10005';
      return { status: 200, body: { recordedAt: new Date(now).toISOString() } };
    },
    refreshJob: async () => {
      refreshCalls++;
      throw new Error('post-commit refreshJob must not run here');
    },
    updateTechnicianStatus: async () => {},
    publishGlobal: async () => {},
    signRealtimeToken: async () => ({ token: null }),
    ...tokens,
    ...coordinates,
    console: { warn() {} }
  }, ['handleMobileTrip']);

  const startReply = await mod.handleMobileTrip(SESSION, 'start', { ...start, reading: reading(now) }, MGTECHDEMO_SPACES);
  assert.equal(startReply.status, 200);
  assert.equal(captureCalls, 1);
  assert.equal(refreshCalls, 0);

  const endReply = await mod.handleMobileTrip(SESSION, 'end', {
    deviceId: start.deviceId,
    tripId: startReply.body.trip.id,
    operationId: 'end-123456789012',
    reading: reading(now)
  }, MGTECHDEMO_SPACES);
  assert.equal(endReply.status, 200);
  assert.equal(captureCalls, 2);
  assert.equal(refreshCalls, 0);
});
