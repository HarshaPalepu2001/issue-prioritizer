import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSla, slaDueTime, earliestSlaDue } from '../src/lib/sla.js';

const now = Date.parse('2026-11-27T10:00:00Z');
const hour = 3600000;

test('summarizeSla keeps the breach time of a running clock', () => {
  const sla = summarizeSla(
    {
      name: 'Time to done',
      ongoingCycle: {
        breached: false,
        paused: false,
        breachTime: { epochMillis: now + 2 * hour },
        remainingTime: { millis: 2 * hour },
        goalDuration: { millis: 16 * hour }
      }
    },
    'fallback',
    now
  );

  assert.deepEqual(sla, {
    name: 'Time to done',
    state: 'running',
    dueAt: '2026-11-27T12:00:00.000Z',
    remainingMs: null,
    goalMs: 16 * hour
  });
  assert.equal(slaDueTime(sla, now), now + 2 * hour);
});

test('summarizeSla marks breached clocks and falls back to remaining time', () => {
  const breached = summarizeSla({ ongoingCycle: { breached: true, remainingTime: { millis: -hour } } }, 'Time to done', now);
  assert.equal(breached.state, 'breached');
  assert.equal(breached.name, 'Time to done');
  assert.equal(breached.dueAt, '2026-11-27T09:00:00.000Z');
});

test('summarizeSla keeps time left on a paused clock, not an absolute time', () => {
  const paused = summarizeSla({ name: 'X', ongoingCycle: { paused: true, remainingTime: { millis: 3 * hour } } }, null, now);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.dueAt, null);
  assert.equal(paused.remainingMs, 3 * hour);
  // Treated as if it resumed now.
  assert.equal(slaDueTime(paused, now + hour), now + 4 * hour);
});

test('summarizeSla reports completed cycles and ignores empty fields', () => {
  assert.equal(summarizeSla({ name: 'X', completedCycles: [{ breached: false }] }).state, 'met');
  assert.equal(summarizeSla({ name: 'X', completedCycles: [{ breached: true }] }).state, 'missed');
  assert.equal(summarizeSla({ name: 'X', completedCycles: [] }), null);
  assert.equal(summarizeSla(null), null);
  assert.equal(slaDueTime({ state: 'met' }, now), null);
});

test('earliestSlaDue picks the soonest clock that is still counting', () => {
  const slas = [
    { state: 'met' },
    { state: 'running', dueAt: new Date(now + 5 * hour).toISOString() },
    { state: 'paused', remainingMs: hour }
  ];
  assert.equal(earliestSlaDue(slas, now), now + hour);
  assert.equal(earliestSlaDue([], now), null);
  assert.equal(earliestSlaDue(undefined, now), null);
});
