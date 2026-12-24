// Every time Field Trip hands to Rovo is already the clock time where the
// technicians work. Live on BV-1, 24 Dec: Rovo gave an SLA's due time in UTC
// (03:30 for 09:00).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trailAnswer, withClockTimes } from '../src/lib/rovo-answers.js';
import { pass, trips } from './trip-fixture.js';

test('withClockTimes: every date-time, at any depth, whatever its offset; nothing else', () => {
  const value = {
    dueAt: '2026-12-24T03:30:00.000Z',
    list: [{ at: '2026-12-21T22:06:47.855+0530' }, '2026-12-21T16:36:00+00:00', null, 7, true],
    day: '2026-12-24', key: 'FV-12', text: 'Seen 2026-12-24T03:30:00.000Z at the gate', note: 'Seen at 2026-12-24T03:30:00.000Z', bad: '2026-13-45T99:99:00Z'
  };
  const before = structuredClone(value);
  assert.deepEqual(withClockTimes(value, 'Asia/Kolkata'), {
    dueAt: '24 Dec 2026, 09:00',
    list: [{ at: '21 Dec 2026, 22:06' }, '21 Dec 2026, 22:06', null, 7, true],
    day: '2026-12-24', key: 'FV-12', text: 'Seen 2026-12-24T03:30:00.000Z at the gate', note: 'Seen at 2026-12-24T03:30:00.000Z', bad: '2026-13-45T99:99:00Z'
  });
  assert.deepEqual(value, before, 'the answer itself is not changed');
  assert.equal(withClockTimes('2026-12-23T19:00:00Z', 'Asia/Kolkata'), '24 Dec 2026, 00:30', 'midnight is 00, on the next day');
  assert.equal(withClockTimes('2026-12-24T03:30:00.000Z', null), '2026-12-24T03:30:00.000Z', 'no zone: left as it is, never guessed');
});

test('a trip reading says how far the phone clock was off, since clock times have no seconds', () => {
  const clock = (deviceTime) => trailAnswer({ issue: { key: 'FV-1', fields: {} }, space: { visit: { fields: {} } }, capture: { start: { capturedAt: '2026-12-21T16:36:47.855Z', deviceTime } } }).readings.start.phoneClock;
  assert.equal(clock('2026-12-21T16:36:44.900Z'), '3 s behind the server');
  assert.equal(clock('2026-12-21T16:38:47.855Z'), '120 s ahead of the server');
  assert.equal(clock('2026-12-21T16:36:47.600Z'), 'the same as the server');
  assert.equal(clock(null), null);
  assert.equal(clock('x'), null);
});

// ── End to end, through the action ────────────────────────────────────────

const ranOut = (name) => ({ name, ongoingCycle: { breached: true, paused: false, breachTime: { epochMillis: Date.parse('2026-12-24T03:30:00Z') } }, completedCycles: [] });
const LEAVES = (value) => (value && typeof value === 'object' ? Object.values(value).flatMap(LEAVES) : [value]);

test('the audit: no time is left for Rovo to convert, and the stages still to come say so', async (t) => {
  const w = await trips(t, { timeZone: 'Asia/Kolkata' });
  w.visit.slas = [ranOut('Time to first response')];
  await w.start();
  await w.end(20);
  const trail = await w.trail();
  assert.equal(trail.error, undefined, trail.error);
  assert.deepEqual(LEAVES(trail).filter((value) => typeof value === 'string' && /\dT\d\d:\d\d/.test(value)), []);
  assert.match(trail.timeline.tripStartedAt, /^\d+ \w+ 20\d\d, \d\d:\d\d$/);
  assert.equal(trail.timeline.closedAt, 'not there yet');
  assert.equal(trail.evidence.slaClocks[0].dueAt, '24 Dec 2026, 09:00');
  assert.deepEqual(trail.exceptions.filter((line) => line.startsWith('SLA')), ['SLA "Time to first response" ran out on 24 Dec 2026, 09:00.']);
});

test('the SLA list is read as the person asking, page by page; a refusal or no answer is said, and the audit still answers', async (t) => {
  const w = await trips(t);
  w.slaReads = [];
  w.slaReply = (path, reply) => (path.includes('start=0&') ? reply(200, { isLastPage: false, values: [ranOut('One')] }) : reply(200, { isLastPage: true, values: [ranOut('Two')] }));
  assert.deepEqual((await w.trail()).evidence.slaClocks.map(({ name }) => name), ['One', 'Two']);
  assert.equal(w.slaReads.length, 2);
  assert.ok(w.slaReads.every(({ as }) => as === w.viewer.accountId), 'never as the app');

  const said = async (slaReply) => { w.slaReply = slaReply; const trail = await pass(t, w.trail()); assert.equal(trail.visit.key, 'FV-1'); return trail.exceptions.join(); };
  assert.match(await said((path, reply) => reply(403, {})), /Not every SLA clock could be read \(Jira answered 403\)/);
  assert.match(await said((path, reply) => reply(200, {})), /could be read \(Jira gave no list\)/);
  // Tried again first, as every read is.
  assert.match(await said(() => { throw new Error('secret 12.95'); }), /could be read \(Jira did not answer\)/);
  assert.doesNotMatch(w.logs.join(), /12\.95/);
  // Never an endless read.
  w.slaReads = [];
  assert.match(await said((path, reply) => reply(200, { isLastPage: false, values: [] })), /more than Field Trip reads/);
  assert.equal(w.slaReads.length, 4);
});

test('neither agent converts a time', () => {
  for (const file of ['auditor', 'dispatcher']) {
    const prompt = readFileSync(new URL(`../rovo/${file}-prompt.md`, import.meta.url), 'utf8');
    assert.doesNotMatch(prompt, /ISO 8601/, file);
    assert.match(prompt, /never convert/i, file);
  }
});
