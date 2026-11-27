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
