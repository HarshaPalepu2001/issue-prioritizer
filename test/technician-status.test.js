import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forDispatcher, HIDDEN_POSITION } from '../src/lib/technician-status.js';

const position = { latitude: 12.97, longitude: 77.59, accuracy: 8, recordedAt: '2026-11-27T09:00:00.000Z' };

test('forDispatcher keeps the position of on-duty technicians', () => {
  const status = { accountId: 'a', onDuty: true, ...position };
  assert.deepEqual(forDispatcher(status), status);
});

test('forDispatcher hides the position of off-duty technicians', () => {
  const shown = forDispatcher({ accountId: 'a', onDuty: false, receivedAt: 'x', ...position });
  assert.equal(shown.accountId, 'a');
  assert.equal(shown.receivedAt, 'x');
  for (const key of Object.keys(HIDDEN_POSITION)) assert.equal(shown[key], null);

  // Records without an onDuty flag are treated as off duty.
  assert.equal(forDispatcher({ accountId: 'b', ...position }).latitude, null);
  assert.equal(forDispatcher(null), null);
});

test('combineStatus shows a position only for the current day on duty', async () => {
  const { combineStatus } = await import('../src/lib/technician-status.js');
  const position = { latitude: 1, longitude: 2, accuracy: 5, recordedAt: 'r', receivedAt: '2026-11-27T10:00:00.000Z' };
  const onDuty = { onDuty: true, dayStartedAt: '2026-11-27T08:00:00.000Z' };

  const live = combineStatus({ accountId: 'a', displayName: 'A', duty: onDuty, position, jobs: null });
  assert.equal(live.latitude, 1);
  assert.equal(live.onDuty, true);
  assert.equal(live.receivedAt, position.receivedAt);

  // An upload that finished after "end my day": the duty record says off duty.
  const ended = combineStatus({
    accountId: 'a',
    duty: { onDuty: false, dayStartedAt: onDuty.dayStartedAt, dayEndedAt: '2026-11-27T09:59:59.000Z' },
    position
  });
  assert.equal(ended.latitude, null);
  assert.equal(ended.onDuty, false);

  // Yesterday's leftover position is not shown after starting a new day.
  const nextDay = combineStatus({
    accountId: 'a',
    duty: { onDuty: true, dayStartedAt: '2026-11-28T08:00:00.000Z' },
    position
  });
  assert.equal(nextDay.latitude, null);
  assert.equal(nextDay.receivedAt, '2026-11-28T08:00:00.000Z');
});

test('combineStatus ignores duty and position fields in the job record', async () => {
  const { combineStatus } = await import('../src/lib/technician-status.js');
  // Records written before duty and position were split carried them here.
  const legacy = { onDuty: true, latitude: 1, longitude: 2, nextJob: { key: 'DIST-1' } };

  const offDuty = combineStatus({ accountId: 'a', duty: null, position: null, jobs: legacy });
  assert.equal(offDuty.onDuty, false);
  assert.equal(offDuty.latitude, null);
  assert.equal(offDuty.nextJob, null);

  const onDuty = combineStatus({
    accountId: 'a',
    duty: { onDuty: true, dayStartedAt: '2026-11-27T08:00:00.000Z' },
    position: null,
    jobs: legacy
  });
  assert.equal(onDuty.latitude, null);
  assert.deepEqual(onDuty.nextJob, { key: 'DIST-1' });
});

test('doneToday keeps only jobs closed on the same local day', async () => {
  const { doneToday, addDone } = await import('../src/lib/technician-status.js');
  const tz = 'Asia/Kolkata';
  // 2026-12-02T19:00Z is 00:30 on 3 Dec in India; 18:00Z is 23:30 on 2 Dec.
  const list = [
    { key: 'DIST-1', summary: 'a', doneAt: '2026-12-02T18:00:00.000Z' },
    { key: 'DIST-2', summary: 'b', doneAt: '2026-12-02T19:00:00.000Z' }
  ];
  assert.deepEqual(doneToday(list, new Date('2026-12-03T05:00:00.000Z'), tz).map((e) => e.key), ['DIST-2']);
  assert.deepEqual(doneToday(null, new Date(), tz), []);

  // Closing again counts once, at the later time; yesterday's entries drop off.
  const added = addDone(list, { key: 'DIST-2', summary: 'b', doneAt: '2026-12-03T06:00:00.000Z' }, tz);
  assert.deepEqual(added, [{ key: 'DIST-2', summary: 'b', doneAt: '2026-12-03T06:00:00.000Z' }]);
});

test('combineStatus reports only today\'s done jobs', async () => {
  const { combineStatus } = await import('../src/lib/technician-status.js');
  const jobs = { doneToday: [{ key: 'DIST-9', summary: 'x', doneAt: '2026-12-01T05:00:00.000Z' }] };
  const status = combineStatus({ accountId: 'a', duty: null, jobs, now: new Date('2026-12-03T05:00:00.000Z'), timeZone: 'Asia/Kolkata' });
  assert.deepEqual(status.doneToday, []);
});

test('combineStatus and forDispatcher show active gps positions even when off duty or before dayStartedAt', async () => {
  const { combineStatus } = await import('../src/lib/technician-status.js');
  const gps = { latitude: 12.97, longitude: 77.59, accuracy: 8, recordedAt: '2026-12-09T09:00:00.000Z', receivedAt: '2026-12-09T09:00:00.000Z', kind: 'gps' };

  const offDuty = combineStatus({ accountId: 'a', displayName: 'A', duty: { onDuty: false, dayStartedAt: '2026-12-09T08:00:00.000Z' }, position: gps });
  assert.equal(offDuty.onDuty, false);
  assert.equal(offDuty.latitude, 12.97);
  assert.equal(offDuty.longitude, 77.59);
  assert.equal(offDuty.positionKind, 'gps');
  assert.equal(forDispatcher(offDuty).latitude, 12.97);

  const noDuty = combineStatus({ accountId: 'a', displayName: 'A', duty: null, position: gps });
  assert.equal(noDuty.onDuty, false);
  assert.equal(noDuty.latitude, 12.97);
  assert.equal(forDispatcher(noDuty).latitude, 12.97);

  const beforeStart = combineStatus({
    accountId: 'a',
    displayName: 'A',
    duty: { onDuty: true, dayStartedAt: '2026-12-09T10:00:00.000Z' },
    position: gps
  });
  assert.equal(beforeStart.latitude, 12.97);
  assert.equal(beforeStart.positionKind, 'gps');
  assert.equal(forDispatcher(beforeStart).latitude, 12.97);
});

test('combineStatus and forDispatcher keep site and legacy techpos positions hidden when off duty or before dayStartedAt', async () => {
  const { combineStatus } = await import('../src/lib/technician-status.js');
  const site = { latitude: 12.95, longitude: 77.65, accuracy: null, recordedAt: '2026-12-09T09:00:00.000Z', receivedAt: '2026-12-09T09:00:00.000Z', kind: 'site' };
  const legacy = { latitude: 12.95, longitude: 77.65, accuracy: 10, recordedAt: '2026-12-09T09:00:00.000Z', receivedAt: '2026-12-09T09:00:00.000Z' };

  for (const pos of [site, legacy]) {
    const offDuty = combineStatus({ accountId: 'a', duty: { onDuty: false, dayStartedAt: '2026-12-09T08:00:00.000Z' }, position: pos });
    assert.equal(offDuty.latitude, null);
    assert.equal(offDuty.longitude, null);

    const noDuty = combineStatus({ accountId: 'a', duty: null, position: pos });
    assert.equal(noDuty.latitude, null);

    const beforeDay = combineStatus({ accountId: 'a', duty: { onDuty: true, dayStartedAt: '2026-12-09T10:00:00.000Z' }, position: pos });
    assert.equal(beforeDay.latitude, null);

    const onDuty = combineStatus({ accountId: 'a', duty: { onDuty: true, dayStartedAt: '2026-12-09T08:00:00.000Z' }, position: pos });
    assert.equal(onDuty.latitude, 12.95);
    assert.equal(forDispatcher(onDuty).latitude, 12.95);
  }

  assert.equal(forDispatcher({ accountId: 'a', onDuty: false, positionKind: 'site', ...position }).latitude, null);
  assert.equal(forDispatcher({ accountId: 'a', onDuty: false, ...position }).latitude, null);
});

test('lastKnownPosition: an open trip has the last word, then whichever is newer', async () => {
  const { lastKnownPosition } = await import('../src/lib/technician-status.js');
  const day = { kind: 'day', receivedAt: '2026-12-27T08:00:00.000Z' };
  const site = { kind: 'site', receivedAt: '2026-12-27T10:00:00.000Z' };
  const gps = { kind: 'gps', receivedAt: '2026-12-27T09:00:00.000Z' };
  const yesterday = '2026-12-26T17:00:00.000Z';

  assert.equal(lastKnownPosition(null, null, day), day, 'no trip yet');
  assert.equal(lastKnownPosition({ phase: 'ended', endedAt: yesterday }, { kind: 'site', receivedAt: yesterday }, day), day, 'the last trip was yesterday');
  assert.equal(lastKnownPosition({ phase: 'ended', endedAt: site.receivedAt }, site, day), site, 'a visit since');
  assert.equal(lastKnownPosition({ phase: 'active' }, gps, day), gps);
  for (const phase of ['starting', 'active', 'ending', 'interrupted']) assert.equal(lastKnownPosition({ phase }, null, day), null, `${phase}: on the road, so not where the day began`);
  assert.equal(lastKnownPosition({ phase: 'abandoned', endedAt: site.receivedAt }, null, day), null, 'they have moved since');
  assert.equal(lastKnownPosition(null, null, undefined), null);
});
