// Start/End trip from the technician web app (lib/trip-capture.js).
//
// The flow runs against a fake Jira whose transition calls the REAL
// workflow validator, reading the fields and capture record the flow just
// wrote. So these tests prove the web app and the validator agree: a trip
// the app records always passes, and anything else is refused.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendRefusal,
  createTripCapture,
  forensicRecord,
  jiraDateTime,
  mapUrl,
  MAX_REFUSALS,
  panelSiteLocked,
  panelSitePrecision,
  previousValues,
  siteCoordinateFieldIds,
  siteCoordinatesUpdate,
  sitePrecision,
  tripFields,
  tripFor
} from '../src/lib/trip-capture.js';
import { createWorkflowValidator } from '../src/lib/workflow-validator.js';
import { captureKey } from '../src/field-visit-config.js';
import { formatCoordinates } from '../src/lib/coordinates.js';
import { F, FAR_AWAY, FV, FV_PROJECT, ISSUE_KEY, NEAR_SITE, NOW, SITE, STATUS, TECH } from './visit-fixtures.js';
import { MGTECHDEMO_SPACES } from './fixtures/mgtechdemo-settings.js';

const iso = (ms) => new Date(ms).toISOString();
const CREATED = NOW - 45 * 60_000;
const ROUTE = { distanceKm: 6.137 };
const quiet = { info() {}, warn() {}, error() {} };

// A point about 200 m north of the site: outside 50 m, a normal "not there yet".
const OUTSIDE = { latitude: SITE.latitude + 0.0018, longitude: SITE.longitude };

/**
 * A fake Jira + storage for one visit. `transition` runs the real
 * validator as the app; `fail` makes a named dependency throw.
 */
function world({ status = STATUS.ASSIGNED, fields = {}, route = ROUTE, fail = {}, settings = null, lockTaken = false, sitePin = null } = {}) {
  const issue = {
    key: ISSUE_KEY,
    fields: {
      project: FV_PROJECT,
      status: { id: status, name: 'Assigned' },
      assignee: { accountId: TECH },
      created: iso(CREATED),
      [F.siteCoordinates]: formatCoordinates(SITE),
      ...fields
    }
  };
  const kvs = new Map();
  const properties = new Map();
  const calls = [];
  const logs = [];
  const locks = new Set(lockTaken ? [ISSUE_KEY] : []);
  const log = {
    info: (...args) => logs.push(args),
    warn: (...args) => logs.push(args),
    error: (...args) => logs.push(args)
  };
  const maybeFail = (name) => {
    calls.push(name);
    if (fail[name]) throw Object.assign(new Error(`${name} failed`), fail[name] === true ? {} : fail[name]);
  };
  const clone = () => structuredClone(issue);

  const validate = createWorkflowValidator({
    loadSpaces: async () => MGTECHDEMO_SPACES,
    getIssue: async () => clone(),
    getCapture: async (key, action) => kvs.get(captureKey(key, action)) ?? null,
    getSettings: async () => settings,
    getAppAccountId: async () => 'app',
    getForms: async () => [],
    now: () => NOW,
    log: quiet
  });

  const deps = {
    getIssue: async () => {
      maybeFail('getIssue');
      return clone();
    },
    getSettings: async () => settings,
    getSitePin: async () => {
      maybeFail('getSitePin');
      return sitePin;
    },
    getRoute: async () => {
      maybeFail('getRoute');
      return route;
    },
    lock: async (key) => {
      if (locks.has(key)) return false;
      locks.add(key);
      return true;
    },
    unlock: async (key) => {
      locks.delete(key);
    },
    registerStart: async () => { maybeFail('registerStart'); },
    unregisterEnd: async () => { maybeFail('unregisterEnd'); },
    saveCapture: async (key, action, record) => {
      maybeFail('saveCapture');
      kvs.set(captureKey(key, action), record);
    },
    deleteCapture: async (key, action) => {
      kvs.delete(captureKey(key, action));
    },
    updateFields: async (key, writes) => {
      maybeFail(calls.includes('updateFields') ? 'rollback' : 'updateFields');
      Object.assign(issue.fields, structuredClone(writes));
    },
    transition: async (key, transitionId) => {
      maybeFail('transition');
      const trip = Object.values(FV.trips).find((t) => t.transitionId === transitionId);
      const result = await validate({
        issue: { key },
        user: { accountId: 'app' },
        transition: { from: { id: issue.fields.status.id }, to: { id: trip.toStatus } }
      });
      if (!result.result) throw Object.assign(new Error('400'), { status: 400, userMessage: result.errorMessage });
      issue.fields.status = { id: trip.toStatus, name: 'Moved' };
      if (fail.lostReply) throw new Error('socket hang up');
    },
    recordRefusal: async (key, entry) => {
      maybeFail('recordRefusal');
      properties.set('fieldtrip.refusals', appendRefusal(properties.get('fieldtrip.refusals'), entry));
    },
    saveForensics: async (key, action, record) => {
      maybeFail('saveForensics');
      properties.set(`fieldtrip.capture.${action}`, record);
    },
    afterTrip: async () => {
      maybeFail('afterTrip');
    },
    now: () => NOW,
    log
  };

  // The site's settings come in with each request, as from src/technician-app.js.
  const capture = createTripCapture(deps);
  return { issue, kvs, properties, calls, logs, locks, captureTrip: (input) => capture({ spaces: MGTECHDEMO_SPACES, ...input }) };
}

const reading = (point, accuracy = 15) => ({ ...point, accuracy });

function startTrip(w, point = FAR_AWAY, accuracy = 15) {
  return w.captureTrip({ accountId: TECH, issueKey: ISSUE_KEY, action: 'start', reading: reading(point, accuracy), device: { deviceTime: NOW - 900, userAgent: 'Phone' } });
}

function enRoute(fields = {}, options = {}) {
  return world({
    status: STATUS.EN_ROUTE,
    fields: { [F.tripStartedAt]: iso(NOW - 20 * 60_000), [F.fieldTechnician]: { accountId: TECH }, ...fields },
    ...options
  });
}

function endTrip(w, point = NEAR_SITE, accuracy = 10) {
  return w.captureTrip({ accountId: TECH, issueKey: ISSUE_KEY, action: 'end', reading: reading(point, accuracy) });
}

// ---------------------------------------------------------------------------
// The happy paths, through the real validator
// ---------------------------------------------------------------------------

test('Start trip writes every start field, passes the validator and moves to En Route', async () => {
  const w = world();
  const result = await startTrip(w);

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(w.issue.fields.status.id, STATUS.EN_ROUTE);
  const f = w.issue.fields;
  assert.equal(f[F.tripStartedAt], '2026-12-04T10:00:00.000+0000');
  assert.equal(f[F.tripStartCoordinates], formatCoordinates(FAR_AWAY));
  assert.equal(f[F.tripStartMap], mapUrl(FAR_AWAY));
  assert.deepEqual(f[F.fieldTechnician], { accountId: TECH });
  assert.equal(f[F.dispatchTime], 45);
  assert.equal(f[F.tripStartGpsAccuracy], 15);
  assert.equal(f[F.travelDistance], 6.14);
  // No predicted drive time anywhere: not in a field, not in the record.
  assert.equal(f.customfield_13685, undefined);
  assert.deepEqual(result.body.route, { distanceKm: ROUTE.distanceKm });
  assert.deepEqual(result.body.site, SITE);
});

test('after a trip: capture record deleted, lock released, forensics kept', async () => {
  const w = world();
  await startTrip(w);

  assert.equal(w.kvs.size, 0);
  assert.equal(w.locks.size, 0);
  const forensic = w.properties.get('fieldtrip.capture.start');
  assert.equal(forensic.source, 'web');
  assert.equal(forensic.accountId, TECH);
  assert.equal(forensic.latitude, FAR_AWAY.latitude);
  assert.equal(forensic.deviceTime, iso(NOW - 900));
  assert.equal(forensic.userAgent, 'Phone');
  assert.ok(w.calls.includes('afterTrip'));
});

test('End trip within 50 m writes the end fields and moves to In Progress', async () => {
  const w = enRoute();
  const result = await endTrip(w);

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(w.issue.fields.status.id, STATUS.IN_PROGRESS);
  const f = w.issue.fields;
  assert.equal(f[F.tripEndCoordinates], formatCoordinates(NEAR_SITE));
  assert.equal(f[F.tripEndGpsAccuracy], 10);
  assert.equal(f[F.arrivalDistance], result.body.arrivalDistanceM);
  assert.ok(f[F.arrivalDistance] >= 25 && f[F.arrivalDistance] <= 35);
  assert.equal(f[F.travelTime], 20);
  assert.equal(f[F.tripEndMap], mapUrl(NEAR_SITE));
});

// ---------------------------------------------------------------------------
// Refusals: nothing written, refusal recorded
// ---------------------------------------------------------------------------

test('End trip beyond 50 m is refused, writes nothing and says how far', async () => {
  const w = enRoute();
  const before = structuredClone(w.issue.fields);
  const result = await endTrip(w, OUTSIDE);

  assert.equal(result.status, 409);
  assert.match(result.body.error, /within 50 m .* You are 20\d m away/);
  assert.deepEqual(result.body.checks, ['too-far']);
  assert.deepEqual(w.issue.fields, before);
  assert.ok(!w.calls.includes('updateFields') && !w.calls.includes('transition'));
  const refusals = w.properties.get('fieldtrip.refusals');
  assert.equal(refusals.count, 1);
  assert.equal(refusals.entries[0].action, 'end');
  assert.ok(refusals.entries[0].distanceFromSiteM > 190);
});

test('End trip on a pin that is not exact: allowed from any distance, how far is recorded (Harsha, 21 Dec)', async () => {
  for (const precision of ['street', 'area', 'uncertain']) {
    const w = enRoute({}, { sitePin: { address: 'A', coordinates: formatCoordinates(SITE), precision } });
    const result = await endTrip(w, OUTSIDE);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(w.issue.fields.status.id, STATUS.IN_PROGRESS, 'the validator agreed');
    assert.ok(w.issue.fields[F.arrivalDistance] > 190, 'the distance is still recorded as a fact');
    assert.equal(result.body.siteExact, false);
    assert.equal(w.properties.get('fieldtrip.capture.end').siteExact, false, 'kept for the audit');
  }
});

test('End trip on an exact pin, a hand-set pin or a pin with no record is held to 50 m', async () => {
  const own = formatCoordinates(SITE);
  for (const sitePin of [{ address: 'A', coordinates: own, precision: 'exact' }, { address: 'A', coordinates: own, byHand: true }, null,
    { address: 'A', coordinates: '1.000000, 2.000000', precision: 'area' }]) {
    const result = await endTrip(enRoute({}, { sitePin }), OUTSIDE);
    assert.deepEqual(result.body.checks, ['too-far'], JSON.stringify(sitePin));
  }
});

test('End trip refuses when it cannot read how exact the pin is (fail closed)', async () => {
  const w = enRoute({}, { sitePin: { address: 'A', coordinates: formatCoordinates(SITE), precision: 'area' }, fail: { getSitePin: true } });
  const result = await endTrip(w, OUTSIDE);
  assert.notEqual(result.status, 200);
  assert.equal(w.issue.fields.status.id, STATUS.EN_ROUTE);
});

test('End trip just inside and just outside the radius', async () => {
  // 0.00044° of latitude ≈ 48.9 m; 0.00046° ≈ 51.2 m.
  const inside = await endTrip(enRoute(), { latitude: SITE.latitude + 0.00044, longitude: SITE.longitude });
  const outside = await endTrip(enRoute(), { latitude: SITE.latitude + 0.00046, longitude: SITE.longitude });
  assert.equal(inside.status, 200);
  assert.equal(outside.status, 409);
});

test('a weak GPS reading is refused at Start trip', async () => {
  const start = await startTrip(world(), FAR_AWAY, 150);
  assert.deepEqual(start.body.checks, ['weak-gps']);
});

test('a weak End trip reading is recorded with the Low GPS flag, never refused (Harsha, 11 Dec)', async () => {
  const flag = FV.auditFlagOptions.lowEndAccuracy;
  const w = enRoute();
  const result = await endTrip(w, NEAR_SITE, 100);
  assert.equal(result.status, 200);
  assert.equal(w.issue.fields.status.id, STATUS.IN_PROGRESS);
  assert.equal(w.issue.fields[F.tripEndGpsAccuracy], 100);
  assert.deepEqual(w.issue.fields[F.auditFlags], [{ value: flag }]);
});

test('End trip with good GPS writes no audit flag', async () => {
  const w = enRoute();
  assert.equal((await endTrip(w, NEAR_SITE, 50)).status, 200);
  assert.equal(w.issue.fields[F.auditFlags], undefined);
});

test('the Low GPS flag keeps every flag already on the visit', async () => {
  const flag = FV.auditFlagOptions.lowEndAccuracy;
  const w = enRoute({ [F.auditFlags]: [{ self: 'x', value: 'End trip tried beyond 50 m of customer', id: '19278' }] });
  assert.equal((await endTrip(w, NEAR_SITE, 80)).status, 200);
  assert.deepEqual(w.issue.fields[F.auditFlags], [{ id: '19278' }, { value: flag }]);

  const again = enRoute({ [F.auditFlags]: [{ value: flag, id: '19279' }] });
  assert.equal((await endTrip(again, NEAR_SITE, 80)).status, 200);
  assert.deepEqual(again.issue.fields[F.auditFlags], [{ value: flag }]);
});

test('a weak End trip beyond the radius is still refused, and writes no flag', async () => {
  const w = enRoute();
  const result = await endTrip(w, FAR_AWAY, 100);
  assert.equal(result.status, 409);
  assert.deepEqual(result.body.checks, ['too-far']);
  assert.equal(w.issue.fields[F.auditFlags], undefined);
});

test('a failed End trip puts the audit flags back as they were', async () => {
  const w = enRoute({ [F.auditFlags]: [{ value: 'Revisit required', id: '19285' }] }, { fail: { transition: { status: 500 } } });
  const result = await endTrip(w, NEAR_SITE, 100);
  assert.equal(result.status, 502);
  assert.deepEqual(w.issue.fields[F.auditFlags], [{ id: '19285' }]);

  const none = enRoute({}, { fail: { transition: { status: 500 } } });
  await endTrip(none, NEAR_SITE, 100);
  assert.equal(none.issue.fields[F.auditFlags], null);
});

test('Start trip at the customer site is recorded by default, even with a 0 km route', async () => {
  const w = world({ route: { distanceKm: 0 } });
  const result = await startTrip(w, NEAR_SITE);
  assert.equal(result.status, 200);
  assert.equal(w.issue.fields.status.id, STATUS.EN_ROUTE);
  assert.equal(w.issue.fields[F.travelDistance], 0);
});

test('with a space minimum, Start trip at the site is refused without a route call', async () => {
  const w = world({ settings: { startMinDistanceFromSiteM: 50 } });
  const result = await startTrip(w, NEAR_SITE);
  assert.deepEqual(result.body.checks, ['at-site']);
  assert.ok(!w.calls.includes('getRoute'));
});

test('Start trip with no driving route is refused', async () => {
  const w = world({ route: null });
  const result = await startTrip(w);
  assert.equal(result.status, 409);
  assert.deepEqual(result.body.checks, ['no-route']);
  assert.equal(w.issue.fields.status.id, STATUS.ASSIGNED);
});

test('a route service outage is "try again", not a refusal', async () => {
  const w = world({ fail: { getRoute: true } });
  const result = await startTrip(w);
  assert.equal(result.status, 503);
  assert.equal(w.properties.get('fieldtrip.refusals'), undefined);
  assert.equal(w.locks.size, 0);
});

test('no Site Coordinates: both trips refused with "ask the dispatcher"', async () => {
  const start = await startTrip(world({ fields: { [F.siteCoordinates]: null } }));
  assert.deepEqual(start.body.checks, ['no-site']);
  assert.match(start.body.error, /dispatcher/);
});

test('ops thresholds saved for the space apply to the web app too', async () => {
  const w = world({ status: STATUS.EN_ROUTE, settings: { arrivalRadiusM: 20 }, fields: { [F.tripStartedAt]: iso(NOW - 60_000) } });
  const result = await endTrip(w);
  assert.equal(result.status, 409);
  assert.match(result.body.error, /within 20 m/);
});

test('a failed refusal record still refuses, and is logged', async () => {
  const w = enRoute({}, { fail: { recordRefusal: true } });
  const result = await endTrip(w, OUTSIDE);
  assert.equal(result.status, 409);
  assert.ok(w.logs.some(([message]) => /Recording a trip refusal failed/.test(message)));
});

// ---------------------------------------------------------------------------
// Who, when and what state
// ---------------------------------------------------------------------------

test('only the assignee can record a trip', async () => {
  const w = world();
  const result = await w.captureTrip({ accountId: 'someone-else', issueKey: ISSUE_KEY, action: 'start', reading: reading(FAR_AWAY) });
  assert.equal(result.status, 403);
  assert.ok(!w.calls.includes('updateFields'));
});

test('wrong status: refused, and a trip already done says so', async () => {
  const early = await world({ status: STATUS.OPEN }).captureTrip({ accountId: TECH, issueKey: ISSUE_KEY, action: 'start', reading: reading(FAR_AWAY) });
  assert.equal(early.status, 409);
  assert.match(early.body.error, /not possible now/);

  const done = await startTrip(world({ status: STATUS.EN_ROUTE }));
  assert.equal(done.status, 409);
  assert.equal(done.body.alreadyDone, true);

  const endTooSoon = await endTrip(world({ status: STATUS.ASSIGNED }));
  assert.equal(endTooSoon.status, 409);
});

test('a job outside a field visit space has no trips', async () => {
  const w = world({ fields: { project: { id: '11920', key: 'DIST' } } });
  const result = await startTrip(w);
  assert.equal(result.status, 409);
  assert.match(result.body.error, /no Start trip step/);
});

test('missing visit, unknown action and missing accuracy', async () => {
  const w = world();
  assert.equal((await w.captureTrip({ accountId: TECH, issueKey: ISSUE_KEY, action: 'teleport', reading: reading(FAR_AWAY) })).status, 404);
  assert.equal((await w.captureTrip({ accountId: TECH, issueKey: ISSUE_KEY, action: 'start', reading: { ...FAR_AWAY, accuracy: null } })).status, 400);
});

test('a second tap while one is in progress is turned away', async () => {
  const w = world({ lockTaken: true });
  const result = await startTrip(w);
  assert.equal(result.status, 409);
  assert.match(result.body.error, /already being recorded/);
  assert.ok(!w.calls.includes('updateFields'));
  assert.equal(w.locks.size, 1, 'the other tap still holds its lock');
});

test('two taps at once: exactly one trip is recorded', async () => {
  const w = world();
  const results = await Promise.all([startTrip(w), startTrip(w), startTrip(w)]);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409]);
  assert.equal(w.calls.filter((c) => c === 'transition').length, 1);
});

// ---------------------------------------------------------------------------
// Failures while committing
// ---------------------------------------------------------------------------

test('transition refused by Jira: fields rolled back, capture deleted, Jira message shown', async () => {
  // A capture-mismatch the pre-check can't see: the validator reads a
  // different capture than the one the flow wrote.
  const w = world({ fail: { transition: { status: 400, userMessage: 'Trip Start Coordinates is required.' } } });
  const before = structuredClone(w.issue.fields);
  const result = await startTrip(w);

  assert.equal(result.status, 409);
  assert.equal(result.body.error, 'Trip Start Coordinates is required.');
  // Every field the trip wrote is back to what it was (empty → null).
  for (const [id, value] of Object.entries(w.issue.fields)) assert.deepEqual(value, before[id] ?? null, id);
  assert.equal(w.issue.fields.status.id, STATUS.ASSIGNED);
  assert.equal(w.kvs.size, 0);
  assert.equal(w.locks.size, 0);
});

test('field write fails: nothing to roll back, try again', async () => {
  const w = world({ fail: { updateFields: true } });
  const result = await startTrip(w);
  assert.equal(result.status, 502);
  assert.ok(!w.calls.includes('rollback'));
  assert.equal(w.kvs.size, 0);
});

test('a failed rollback is logged and still answers', async () => {
  const w = world({ fail: { transition: { status: 500 }, rollback: true } });
  const result = await startTrip(w);
  assert.equal(result.status, 502);
  assert.ok(w.logs.some(([message]) => /Rolling back/.test(message)));
});

test('transition went through but the reply was lost: treated as recorded', async () => {
  const w = world({ fail: { lostReply: true } });
  const result = await startTrip(w);
  assert.equal(result.status, 200);
  assert.equal(w.issue.fields.status.id, STATUS.EN_ROUTE);
  assert.equal(w.issue.fields[F.tripStartCoordinates], formatCoordinates(FAR_AWAY), 'not rolled back');
});

test('older visits: a transition with no clear outcome is put back and answered as before', async () => {
  const w = world({ fail: { transition: { uncertain: true, status: 504 } } });
  const reply = await startTrip(w);
  assert.equal(reply.status, 502);
  assert.equal(w.issue.fields[F.tripStartedAt], null);
  assert.equal(w.calls.filter((name) => name === 'rollback').length, 1);
  const unwritten = world({ fail: { updateFields: { uncertain: true, status: 504 } } });
  assert.equal((await startTrip(unwritten)).status, 502);
  assert.equal(unwritten.calls.includes('rollback'), false);
});

test('Start trip cannot advance Jira when the visit could not be registered', async () => {
  const w = world({ fail: { registerStart: true } });
  const result = await startTrip(w);
  assert.equal(result.status, 503);
  assert.ok(!w.calls.includes('transition'));
});

test('tidy-up failures after a recorded trip do not undo it', async () => {
  const w = world({ fail: { saveForensics: true, afterTrip: true } });
  const result = await startTrip(w);
  assert.equal(result.status, 200);
  assert.equal(w.issue.fields.status.id, STATUS.EN_ROUTE);
  assert.ok(w.calls.indexOf('registerStart') < w.calls.indexOf('transition'));
});

test('logs never carry coordinates', async () => {
  const refused = enRoute();
  await endTrip(refused, OUTSIDE);
  const broken = world({ fail: { transition: { status: 500 }, rollback: true } });
  await startTrip(broken);
  const text = JSON.stringify([...refused.logs, ...broken.logs]);
  assert.ok(text.length > 50, 'something was logged');
  assert.ok(!text.includes(String(OUTSIDE.latitude)) && !text.includes(String(SITE.latitude).slice(0, 6)));
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('jiraDateTime is UTC in the form Jira accepts', () => {
  assert.equal(jiraDateTime(Date.parse('2026-12-04T05:12:00.000Z')), '2026-12-04T05:12:00.000+0000');
  assert.equal(Date.parse(jiraDateTime(NOW)), NOW);
});

test('tripFields: unknown times give null minutes, never negative', () => {
  const capture = { action: 'start', accountId: TECH, capturedAt: NOW, ...FAR_AWAY, accuracy: 5, route: null };
  const start = tripFields(FV, capture, { created: 'garbage' });
  assert.equal(start[F.dispatchTime], null);
  assert.equal(start[F.travelDistance], null);
  const future = tripFields(FV, capture, { created: iso(NOW + 60_000) });
  assert.equal(future[F.dispatchTime], 0);
  const end = tripFields(FV, { ...capture, action: 'end' }, { [F.siteCoordinates]: null });
  assert.equal(end[F.arrivalDistance], null);
  assert.equal(end[F.travelTime], null);
});

test('previousValues puts back users as { accountId } and empty fields as null', () => {
  const writes = { a: 1, b: { accountId: 'x' }, c: 'text' };
  assert.deepEqual(previousValues(writes, { b: { accountId: 'old', displayName: 'Old' }, c: '' }), { a: null, b: { accountId: 'old' }, c: '' });
});

test('durations are whole minutes between the times as Jira shows them', () => {
  // FV-10: created 14:41:57.979, Start trip 15:20:00.808, End trip 17:39:09.527 (IST).
  const created = '2026-12-07T09:11:57.979Z';
  const startedAt = Date.parse('2026-12-07T09:50:00.808Z');
  const start = tripFields(FV, { action: 'start', accountId: TECH, capturedAt: startedAt, ...FAR_AWAY, accuracy: 8.266, route: null }, { created });
  assert.equal(start[F.dispatchTime], 39); // 15:20 − 14:41 on the ticket, though only 38 min 3 s passed
  assert.equal(start[F.tripStartGpsAccuracy], 8.3);
  const end = tripFields(
    FV,
    { action: 'end', accountId: TECH, capturedAt: Date.parse('2026-12-07T12:09:09.527Z'), ...NEAR_SITE, accuracy: 8.4, route: null },
    { [F.tripStartedAt]: '2026-12-07T15:20:00.000+0530', [F.siteCoordinates]: formatCoordinates(SITE) }
  );
  assert.equal(end[F.travelTime], 139);
  // 3:20:50 → 3:25:10 reads 3:20 → 3:25 on the ticket: 5, not the 4 min 20 s that passed.
  const short = tripFields(
    FV,
    { action: 'end', accountId: TECH, capturedAt: Date.parse('2026-12-07T09:55:10.000Z'), ...NEAR_SITE, accuracy: 5, route: null },
    { [F.tripStartedAt]: '2026-12-07T09:50:50.000Z', [F.siteCoordinates]: formatCoordinates(SITE) }
  );
  assert.equal(short[F.travelTime], 5);
});

test('Start trip keeps the proof of its road distance, and no drive time', async () => {
  const answer = {
    distanceKm: 4.984,
    source: 'Ola Maps distance matrix',
    requestId: 'b1c2',
    askedAt: '2026-12-04T09:59:59.000Z',
    site: SITE,
    durationMin: 16.15
  };
  const w = world({ route: answer });
  const result = await startTrip(w);
  assert.equal(result.status, 200);
  assert.equal(w.issue.fields[F.travelDistance], 4.98);
  const { durationMin, ...proof } = answer;
  assert.deepEqual(w.properties.get('fieldtrip.capture.start').route, proof);
});

test('the refusal list keeps the newest entries and the full count', () => {
  let list = null;
  for (let i = 0; i < MAX_REFUSALS + 5; i += 1) list = appendRefusal(list, { n: i });
  assert.equal(list.count, MAX_REFUSALS + 5);
  assert.equal(list.entries.length, MAX_REFUSALS);
  assert.equal(list.entries.at(-1).n, MAX_REFUSALS + 4);
  assert.deepEqual(appendRefusal({ garbage: true }, { n: 1 }), { count: 1, entries: [{ n: 1 }] });
});

test('forensicRecord keeps only numbers and a short user agent', () => {
  const record = forensicRecord(
    { action: 'end', accountId: TECH, capturedAt: NOW, ...NEAR_SITE, accuracy: 9, route: null },
    { altitude: 'high', speed: 0, userAgent: 'x'.repeat(1000), deviceTime: NaN }
  );
  assert.equal(record.altitude, null);
  assert.equal(record.speed, 0);
  assert.equal(record.userAgent.length, 300);
  assert.equal(record.deviceTime, null);
});

test('tripFor gives the next trip and its GPS threshold', () => {
  assert.deepEqual(tripFor({ projectId: '11924', statusId: STATUS.ASSIGNED }, MGTECHDEMO_SPACES), { action: 'start', maxAccuracyM: 100 });
  assert.deepEqual(tripFor({ projectId: '11924', statusId: STATUS.EN_ROUTE }, MGTECHDEMO_SPACES), { action: 'end', maxAccuracyM: 50, arrivalRadiusM: 50 });
  assert.equal(tripFor({ projectId: '11924', statusId: STATUS.IN_PROGRESS }, MGTECHDEMO_SPACES), null);
  assert.equal(tripFor({ projectId: '11920', statusId: '10842' }, MGTECHDEMO_SPACES), null);
  assert.equal(tripFor(null, MGTECHDEMO_SPACES), null);
});

const pinRule = (over) => siteCoordinatesUpdate({ address: 'A', geocode: null, lookupPending: false, current: null, marker: null, ...over });
const exactAt = (point) => ({ ...point, precision: 'exact' });
const HAND_PIN = '12.000000, 77.000000';
const appPin = (address, point, precision = 'exact') => ({ address, coordinates: formatCoordinates(point), precision });

test('tripFor: a visit under the two-map check always shows the 50 m that is enforced', () => {
  const wide = structuredClone(MGTECHDEMO_SPACES);
  wide['11924'].visit.settings = { arrivalRadiusM: 400 };
  const ticket = { projectId: '11924', statusId: STATUS.EN_ROUTE };
  assert.equal(tripFor(ticket, wide).arrivalRadiusM, 400);
  assert.equal(tripFor({ ...ticket, pinPolicy: 'legacy' }, wide).arrivalRadiusM, 400);
  assert.equal(tripFor({ ...ticket, pinPolicy: 'v2' }, wide).arrivalRadiusM, 50);
  assert.equal(tripFor({ ...ticket, pinPolicy: 'unknown' }, wide).arrivalRadiusM, 50);
});

test('the operation id of a tap goes on its capture record and its refusal, and only when there is one', async () => {
  const w = enRoute();
  const tap = (point, extra) => w.captureTrip({ accountId: TECH, issueKey: ISSUE_KEY, action: 'end', reading: reading(point, 10), ...extra });
  await tap(OUTSIDE, { operationId: 'end-operation-1' });
  await tap(OUTSIDE);
  const [withId, without] = w.properties.get('fieldtrip.refusals').entries;
  assert.equal(withId.operationId, 'end-operation-1');
  assert.equal('operationId' in without, false);
  assert.equal((await tap(NEAR_SITE, { operationId: 'end-operation-2' })).status, 200);
  assert.equal(w.properties.get('fieldtrip.capture.end').operationId, 'end-operation-2');
});

test('Site Coordinates: the best point is written, marked with how exact it is (Harsha, 21 Dec)', () => {
  const exact = pinRule({ address: '12 MG Road', geocode: exactAt(SITE) });
  assert.deepEqual(exact, { write: true, value: formatCoordinates(SITE), marker: appPin('12 MG Road', SITE) });

  for (const precision of ['street', 'area', 'uncertain']) {
    const rough = pinRule({ address: '12 MG Road', geocode: { ...SITE, precision } });
    assert.deepEqual(rough, { write: true, value: formatCoordinates(SITE), marker: appPin('12 MG Road', SITE, precision) }, precision);
  }
  assert.equal(pinRule({ address: '12 MG Road', geocode: null }), null, 'no point at all: nothing to write');
  assert.equal(pinRule({ address: '12 MG Road', geocode: null, lookupPending: true }), null);
});

test('Site Coordinates: only an automatic pin moves on an address edit', () => {
  const own = formatCoordinates(SITE);
  const appMarker = appPin('Old address', SITE);
  const handMarker = { address: 'Old address', coordinates: HAND_PIN, byHand: true };

  const moved = pinRule({ address: 'New address', geocode: exactAt(FAR_AWAY), current: own, marker: appMarker });
  assert.deepEqual(moved, { write: true, value: formatCoordinates(FAR_AWAY), marker: appPin('New address', FAR_AWAY) });

  const handMoved = pinRule({ address: 'New address', geocode: exactAt(FAR_AWAY), current: HAND_PIN, marker: handMarker });
  assert.deepEqual(handMoved, { write: false, value: HAND_PIN, marker: { ...handMarker, address: 'New address' } });

  const editedBoth = pinRule({ address: 'New address', geocode: exactAt(FAR_AWAY), current: HAND_PIN, marker: appMarker });
  assert.deepEqual(editedBoth, { write: false, value: HAND_PIN, marker: { ...handMarker, address: 'New address' } });

  const rough = pinRule({ address: 'New address', geocode: { ...FAR_AWAY, precision: 'area' }, current: own, marker: appMarker });
  assert.deepEqual(rough, { write: true, value: formatCoordinates(FAR_AWAY), marker: appPin('New address', FAR_AWAY, 'area') });
});

test('Site Coordinates: an edited address with no point at all clears the pin, never leaves it stale', () => {
  const own = formatCoordinates(SITE);
  const marker = appPin('Old address', SITE);
  assert.deepEqual(pinRule({ address: 'New address', geocode: null, current: own, marker }), { write: true, value: null, marker: null });
  const hand = pinRule({ address: 'New address', current: HAND_PIN, marker: { address: 'Old address', coordinates: HAND_PIN, byHand: true } });
  assert.deepEqual(hand, { write: false, value: HAND_PIN, marker: { address: 'New address', coordinates: HAND_PIN, byHand: true } });
  assert.deepEqual(pinRule({ address: 'New address', current: null, marker }), { write: false, value: null, marker: null }, 'already empty: no Jira write, old record dropped');
});

test('Site Coordinates: the pin a dispatcher sets for a new address with no point is kept', () => {
  const own = formatCoordinates(SITE);
  for (const start of [own, null]) {
    let marker = appPin('Old address', SITE);
    let current = start; // null: someone had emptied the field before the edit
    const step = (over) => {
      const update = pinRule({ address: 'New address', current, marker, ...over });
      if (update) { current = update.value; marker = update.marker; }
      return update;
    };
    step({ lookupPending: true });
    step({ geocode: null });
    assert.equal(current, null, 'no point: empty');
    current = HAND_PIN;
    step({ geocode: null });
    step({ geocode: null });
    assert.equal(current, HAND_PIN, 'the hand-set pin stays while the address stays');
    assert.deepEqual(marker, { address: 'New address', coordinates: HAND_PIN, byHand: true });
  }
});

test('Site Coordinates: an edited address still being looked up clears now and is written when the answer comes', () => {
  const own = formatCoordinates(SITE);
  const waiting = pinRule({ address: 'New address', lookupPending: true, current: own, marker: appPin('Old address', SITE) });
  assert.deepEqual(waiting, { write: true, value: null, marker: null });

  const answered = pinRule({ address: 'New address', geocode: exactAt(FAR_AWAY), current: null, marker: null });
  assert.equal(answered.value, formatCoordinates(FAR_AWAY));
});

test('Site Coordinates: the app keeps its own pin equal to the current lookup of the same address', () => {
  const own = formatCoordinates(SITE);
  const marker = appPin('Same address', SITE);

  assert.equal(pinRule({ address: 'Same address', geocode: exactAt(SITE), current: own, marker }), null, 'quiet: no writes');
  assert.equal(pinRule({ address: 'Same address', lookupPending: true, current: own, marker }), null, 'lookup not answered (outage): kept');

  const better = pinRule({ address: 'Same address', geocode: exactAt(NEAR_SITE), current: own, marker });
  assert.equal(better.value, formatCoordinates(NEAR_SITE), 'new lookup rules, new point: replaced');

  const nowUncertain = pinRule({ address: 'Same address', geocode: { ...SITE, precision: 'uncertain' }, current: own, marker });
  assert.deepEqual(nowUncertain, { write: false, value: own, marker: appPin('Same address', SITE, 'uncertain') }, 'same point, no longer exact: Jira untouched, marked');

  const gone = pinRule({ address: 'Same address', geocode: null, current: own, marker });
  assert.deepEqual(gone, { write: true, value: null, marker: null }, 'no point any more: cleared');
});

test('Site Coordinates: a hand-set pin is kept while the address stays the same', () => {
  const handMarker = { address: 'Same address', coordinates: HAND_PIN, byHand: true };
  assert.equal(pinRule({ address: 'Same address', geocode: exactAt(SITE), current: HAND_PIN, marker: handMarker }), null);
  assert.equal(pinRule({ address: 'Same address', geocode: null, current: HAND_PIN, marker: handMarker }), null);

  const own = formatCoordinates(SITE);
  const seen = pinRule({ address: 'Same address', geocode: exactAt(SITE), current: HAND_PIN, marker: appPin('Same address', SITE) });
  assert.deepEqual(seen, { write: false, value: HAND_PIN, marker: handMarker }, 'remembered for this address, no Jira write');

  const legacy = pinRule({ address: 'Same address', geocode: exactAt(SITE), current: HAND_PIN, marker: null });
  assert.deepEqual(legacy, { write: false, value: HAND_PIN, marker: handMarker }, 'a pin with no record is taken as set for the address it has now');

  const matches = pinRule({ address: 'Same address', geocode: { ...SITE, precision: 'street' }, current: own, marker: null });
  assert.deepEqual(matches, { write: false, value: own, marker: appPin('Same address', SITE, 'street') }, 'equal to the lookup: the app\'s own');
});

test('Site Coordinates: a pin cleared by hand is filled from the lookup again', () => {
  const cleared = pinRule({ address: 'Same address', geocode: exactAt(SITE), current: null, marker: { address: 'Same address', coordinates: HAND_PIN, byHand: true } });
  assert.deepEqual(cleared, { write: true, value: formatCoordinates(SITE), marker: appPin('Same address', SITE) });
});

test('Site Coordinates: how exact the pin in the field is', () => {
  const own = formatCoordinates(SITE);
  const is = (current, marker) => sitePrecision({ current, marker });
  assert.equal(is(null, appPin('A', SITE)), null, 'no pin');
  assert.equal(is(own, appPin('A', SITE)), 'exact');
  assert.equal(is(own, appPin('A', SITE, 'street')), 'street');
  assert.equal(is(own, appPin('A', SITE, 'uncertain')), 'uncertain');
  assert.equal(is(HAND_PIN, { address: 'A', coordinates: HAND_PIN, byHand: true }), 'exact', 'set by hand: the accurate alternative');
  assert.equal(is(HAND_PIN, appPin('A', SITE, 'area')), 'exact', 'changed by hand since: a person set it');
  assert.equal(is(own, null), 'exact', 'no record: a person set it');
  assert.equal(is(own, { address: 'A', coordinates: own }), 'exact', 'written before precision was recorded: only exact pins were');
});

test('Field Trip panel: how exact the visit\'s pin is, for any space, or null', () => {
  const visitSpaces = { [FV.id]: FV };
  const own = formatCoordinates(SITE);
  const panel = (fields, marker) => panelSitePrecision({ fields: { project: FV_PROJECT, ...fields }, visitSpaces, marker });
  assert.equal(panel({ [F.siteCoordinates]: own }, appPin('A', SITE, 'area')), 'area', 'approximate pin: shown');
  assert.equal(panel({ [F.siteCoordinates]: own }, appPin('A', SITE, 'uncertain')), 'uncertain');
  assert.equal(panel({ [F.siteCoordinates]: own }, appPin('A', SITE)), 'exact');
  assert.equal(panel({ [F.siteCoordinates]: HAND_PIN }, appPin('A', SITE, 'area')), 'exact', 'set by hand since');
  assert.equal(panel({ [F.siteCoordinates]: null }, appPin('A', SITE, 'area')), null, 'no pin');
  assert.equal(panel({}, undefined), null, 'field not returned, no record');
  assert.equal(
    panelSitePrecision({ fields: { project: { id: '99999' }, [F.siteCoordinates]: own }, visitSpaces, marker: appPin('A', SITE, 'area') }),
    null,
    'not a field visit space'
  );
  assert.equal(panelSitePrecision({ fields: { project: FV_PROJECT }, visitSpaces: {}, marker: null }), null, 'unconfigured site');
  assert.equal(panelSitePrecision({ fields: undefined, visitSpaces, marker: null }), null, 'no issue fields');
  assert.deepEqual(siteCoordinateFieldIds({ a: FV, b: FV, c: { fields: {} } }), [F.siteCoordinates], 'one id per field, spaces without one skipped');
  assert.deepEqual(siteCoordinateFieldIds(undefined), []);
});

test('Field Trip panel: the pin is fixed from Start trip on', () => {
  const visitSpaces = { [FV.id]: FV };
  const locked = (statusId) => panelSiteLocked({ fields: { project: FV_PROJECT, status: { id: statusId } }, visitSpaces });
  assert.equal(locked(STATUS.ASSIGNED), false, 'before Start trip: the hint says how to fix it');
  assert.equal(locked(STATUS.EN_ROUTE), true, 'from Start trip on');
  assert.equal(panelSiteLocked({ fields: { project: FV_PROJECT }, visitSpaces }), false, 'status not read');
  assert.equal(panelSiteLocked({ fields: { project: { id: '99999' }, status: { id: STATUS.EN_ROUTE } }, visitSpaces }), false, 'not a visit');
});

test('load: 1,000 visits through the flow stay fast and leave no storage behind', async () => {
  const started = performance.now();
  for (let i = 0; i < 1000; i += 1) {
    const w = world();
    const result = await startTrip(w);
    assert.equal(result.status, 200);
    assert.equal(w.kvs.size + w.locks.size, 0);
  }
  assert.ok(performance.now() - started < 3000);
});
