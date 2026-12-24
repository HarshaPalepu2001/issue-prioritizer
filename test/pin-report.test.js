// The internal report on the reliability numbers and the gate in front of it:
// only allowed counts in allowed places get through. Synthetic numbers only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregateVisits, checkDailyCounts, renderReport, totalsOf } from '../src/lib/pin-metrics.js';

const UNTIL = Date.parse('2026-12-29T09:00:00.000Z');
const empty = () => aggregateVisits([], { until: UNTIL });
/** Thirty days with these numbers on the last one. */
function days(change = () => {}) {
  const all = empty();
  change(all.at(-1));
  return all;
}
const filled = () => days((day) => {
  Object.assign(day, {
    visits: 40, pending: 3, manualOnly: 1, automaticExact: 20, automaticApproximate: 9, automaticUnresolved: 7, automaticOutages: 2, mapsDisagreed: 4,
    lookups: 38, lookupAttempts: 61, corrections: 6, correctedVisits: 5,
    firstEndChecks: 16, firstDistanceRefusals: 4, firstEndChecksManual: 4, firstDistanceRefusalsManual: 1,
    refusedVisitsAutomatic: 3, refusedVisitsManual: 2, refusedTaps: 9, missingAutomatic: 1, missingFirstEnd: 2, endsWithoutId: 3, truncatedVisits: 0
  });
  day.mapCalls.geoapify.answered = 50;
  day.mapCalls.ola.timeout = 11;
  day.firstEndDistance.automaticExact.to25 = 9; day.firstEndDistance.automaticExact.to250 = 3;
  day.firstEndDistance.manualExact.to50 = 3; day.firstEndDistance.manualExact.to100 = 1;
  day.firstEndAccuracy.automaticExact.to25 = 12; day.firstEndAccuracy.manualExact.to25 = 4;
  day.arrivalDistance.approximate.to250 = 5; day.arrivalAccuracy.approximate.to50 = 5;
});

test('the report shows each rate with what it is made of', () => {
  const report = renderReport(filled());
  assert.match(report, /Automatic exact coverage: 20 of 36 visits \(55\.6%\)/);
  assert.match(report, /First End trip refused for distance: 4 of 16 visits \(25%\)/);
  assert.match(report, /automatic pins: 3 of 12 visits \(25%\)/i);
  assert.match(report, /manual pins: 1 of 4 visits \(25%\)/i);
  for (const line of [/approximate: 9/i, /unresolved: 7/i, /outage: 2/i, /being checked: 3/i, /only a person: 1/i, /disagreed: 4/i, /corrections: 6 on 5 visits/i, /61 attempts/i, /at least one refusal/i, /over 100[–-]250 m/i, /timed out/i, /without an id: 3/i]) assert.match(report, line);
  assert.match(report, /never proof/i, 'how to read a refusal');
});

test('without a denominator a rate is unavailable, never 0% or 100%', () => {
  const report = renderReport(empty());
  assert.match(report, /Automatic exact coverage: unavailable/);
  assert.match(report, /First End trip refused for distance: unavailable/);
  assert.doesNotMatch(report, /NaN|Infinity|%|undefined|null/);
});

test('days add up, and the order they come in does not matter', () => {
  const two = filled();
  two[3] = { ...structuredClone(two.at(-1)), daysAgo: two[3].daysAgo };
  assert.equal(totalsOf(two).firstDistanceRefusals, 8);
  assert.equal(renderReport(two.toReversed()), renderReport(two));
});

// ── The gate ──────────────────────────────────────────────────────────────

const ADDRESS = 'Sample Residency, 12 Example Road, Testpur 560999';
const refuse = (value, why) => {
  for (const use of [checkDailyCounts, totalsOf, renderReport]) {
    assert.throws(() => use(value), (error) => {
      assert.doesNotMatch(error.message, /Sample|FV-|560999|12\.5|AIza|tech/, 'the refusal does not repeat it');
      return /not allowed/i.test(error.message);
    }, why);
  }
};

test('a key nobody allowed is refused at any depth, whatever it is called', () => {
  for (const [name, change] of [
    ['an address', (day) => { day.address = ADDRESS; }],
    ['an issue key', (day) => { day.issueKey = 'FV-12'; }],
    ['a harmless name', (day) => { day.note = 1; }],
    ['inside the bands', (day) => { day.arrivalDistance.approximate.latitude = 12; }],
    ['inside the calls', (day) => { day.mapCalls.geoapify.url = 0; }],
    ['another map', (day) => { day.mapCalls['key=AIzaFAKE'] = structuredClone(day.mapCalls.ola); }],
    ['as the name of a key', (day) => { day.arrivalDistance[ADDRESS] = structuredClone(day.arrivalDistance.approximate); }],
    ['a date', (day) => { day.at = 1798534800000; }],
    ['own __proto__', (day) => { Object.defineProperty(day, '__proto__', { value: { address: ADDRESS }, enumerable: true }); }]
  ]) refuse(days(change), name);
});

test('a value that is not a whole, sensible count is refused', () => {
  for (const value of [ADDRESS, 'FV-12', '3', 12.5, -1, NaN, Infinity, null, true, [1], { a: 1 }, 560999, 1798534800000, undefined]) {
    refuse(days((day) => { day.visits = value; }), String(value));
    refuse(days((day) => { day.arrivalAccuracy.approximate.to25 = value; }), `band ${value}`);
  }
  refuse(days((day) => { day.arrivalDistance.approximate = [0, 0, 0, 0, 0, 0]; }));
  refuse(days((day) => { delete day.visits; }), 'a number that is left out');
});

test('numbers that contradict each other are refused', () => {
  for (const change of [
    (day) => { day.firstDistanceRefusals = 1; },
    (day) => { day.automaticOutages = 1; },
    (day) => { Object.assign(day, { firstEndChecks: 1, firstEndChecksManual: 2 }); },
    (day) => { day.correctedVisits = 1; },
    (day) => { day.firstEndDistance.automaticExact.to25 = 1; },
    (day) => { day.arrivalDistance.approximate.to25 = 12; }
  ]) refuse(days(change));
});

test('only a list of different days of the window is read', () => {
  for (const value of [null, {}, 'days', [], [null], [ADDRESS], [[]], { days: empty() }, [...empty(), ...empty()], days((day) => { day.daysAgo = 30; }), days((day) => { day.daysAgo = 4; })]) refuse(value);
  assert.doesNotThrow(() => checkDailyCounts(filled()));
  assert.doesNotThrow(() => checkDailyCounts(filled().slice(-7)), 'the app has not run for thirty days yet');
});

// ── The script ────────────────────────────────────────────────────────────

const SCRIPT = fileURLToPath(new URL('../scripts/pin-reliability-report.mjs', import.meta.url));
const run = (...args) => new Promise((resolve) => execFile(process.execPath, [SCRIPT, ...args], { env: { NODE_NO_WARNINGS: '1' } }, (error, out, err) => resolve({ code: error?.code ?? 0, out, err })));

test('the script prints the report of a local file, and refuses anything else without repeating it', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'pin-report-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = (name, text) => { const path = join(folder, name); writeFileSync(path, text); return path; };
  const [good, leak, broken, missing, none] = await Promise.all([
    run(file('good.json', JSON.stringify(filled()))),
    run(file('leak.json', JSON.stringify(days((day) => { day.mapCalls.ola.answered = ADDRESS; })))),
    run(file('broken.json', `{"address": ${ADDRESS}`)),
    run(join(folder, 'FV-12.json')),
    run()
  ]);
  assert.deepEqual([good.code, good.err, good.out.trim()], [0, '', renderReport(filled()).trim()]);
  for (const answer of [leak, broken, missing, none]) {
    assert.deepEqual([answer.code, answer.out], [1, '']);
    assert.ok(answer.err.trim());
    assert.doesNotMatch(answer.err, /Sample|560999|FV-12|at .*\.js/);
  }
});
