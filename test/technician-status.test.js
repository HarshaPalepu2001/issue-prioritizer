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
