// The widget's row logic (static/hello-world/src/rovoRows.js): pure, no React.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findCurrentTrip } from '../src/dispatch.js';
import { dispatchStatuses } from '../src/lib/dispatch-grid.js';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';
import {
  emptyPickState,
  isNewerVersion,
  mergeRunPicks,
  mergeVisitPicks,
  PAGE,
  pageOf,
  PER_RUN,
  rowState,
  STALE_MINUTES,
  WIDGET_ASSIGN_OPTIONS
} from '../static/hello-world/src/rovoRows.js';

const NOW = Date.parse('2026-12-09T10:00:00Z');
const run = (extra = {}) => ({ runId: 'r-aaaaaaaaaaaa', startedAt: NOW - 60000, visits: null, ...extra });

test('rowState: picks shown whenever they have arrived', () => {
  assert.equal(rowState({ key: 'FV-1', index: 0 }, run(), { 'FV-1': [{}] }, NOW), 'picks');
});

test('rowState: nothing before any run', () => {
  assert.equal(rowState({ key: 'FV-1', index: 0 }, null, {}, NOW), null);
});

test('rowState: before the brief, the oldest PER_RUN are deciding and the rest are out of the run', () => {
  assert.equal(rowState({ key: 'FV-1', index: 0 }, run(), {}, NOW), 'deciding');
  assert.equal(rowState({ key: 'FV-99', index: PER_RUN }, run(), {}, NOW), 'outOfRun');
});

test('rowState: once the brief is known, it decides, not the grid', () => {
  const r = run({ visits: [{ key: 'FV-1', noneAvailable: false }, { key: 'FV-2', noneAvailable: true }] });
  assert.equal(rowState({ key: 'FV-1', index: 5 }, r, {}, NOW), 'deciding');
  // Everyone near is on the way: Rovo has nobody to pick, so never "deciding".
  assert.equal(rowState({ key: 'FV-2', index: 1 }, r, {}, NOW), 'none');
  // Not in the brief (the grid changed meanwhile): not in this run.
  assert.equal(rowState({ key: 'FV-3', index: 0 }, r, {}, NOW), 'outOfRun');
});

test('rowState: a run older than STALE_MINUTES with no picks for a visit says Rovo did not decide it', () => {
  const old = run({ startedAt: NOW - (STALE_MINUTES * 60000 + 1), visits: [{ key: 'FV-1', noneAvailable: false }] });
  assert.equal(rowState({ key: 'FV-1', index: 0 }, old, {}, NOW), 'notDecided');
  assert.equal(rowState({ key: 'FV-1', index: 0 }, { ...old, visits: null }, {}, NOW), 'notDecided');
});

test('pageOf keeps the page only while it still exists', () => {
  assert.equal(pageOf(2, 15), 2);
  assert.equal(pageOf(2, 4), 0);
  assert.equal(pageOf(1, 0), 0);
});

test('WIDGET_ASSIGN_OPTIONS always requires the trip recheck', () => {
  assert.deepEqual(WIDGET_ASSIGN_OPTIONS, { notOnTrip: true });
  assert.equal(Object.isFrozen(WIDGET_ASSIGN_OPTIONS), true);
});

test('RovoBoard passes WIDGET_ASSIGN_OPTIONS for every widget choice, including app and grid picks', () => {
  const source = readFileSync(new URL('../static/hello-world/src/RovoBoard.js', import.meta.url), 'utf8');
  const bars = source.match(/<AssignBar\b[\s\S]*?\/>/g) || [];
  assert.equal(bars.length, 1);
  assert.match(bars[0], /\bassignOptions=\{WIDGET_ASSIGN_OPTIONS\}/);
  assert.doesNotMatch(bars[0], /\bassignOptions=\{[^}]*fromRovo/);
  // All three choice paths (App pick, NearbyGrid, RovoPicks) go through choose(...) into that single AssignBar.
  assert.match(source, /onClick=\{\(\) => choose\(row, fromOption\(app\)\)\}/);
  assert.match(source, /onPick=\{\(option\) => choose\(row, fromOption\(option\)\)\}/);
  assert.match(source, /onPick=\{\(pick\) => choose\(row, toPick\(pick\), true\)\}/);
});

const FV = SPACES[11924];
const statuses = dispatchStatuses(FV);
const enRouteIssue = (key, accountId = 'acc-ravi') => ({
  key,
  fields: { project: { id: FV.id }, status: { id: statuses.enRoute }, assignee: { accountId, displayName: 'Ravi' } }
});

test('findCurrentTrip requests issue keys from JQL search and catches trips missing from cache', async () => {
  const queries = [];
  const reads = [];
  const trip = await findCurrentTrip(FV, statuses, 'acc-ravi', {
    readRegisteredTrips: async () => [],
    readCachedJobs: async () => [],
    searchPage: async (args) => {
      queries.push(args);
      return { issues: [{ id: '10031', key: 'FV-31' }], isLast: true };
    },
    readIssue: async (keyOrId) => {
      reads.push(keyOrId);
      return keyOrId === 'FV-31' ? enRouteIssue('FV-31') : null;
    }
  });

  assert.equal(trip?.key, 'FV-31');
  assert.deepEqual(queries[0].fields, ['key']);
  assert.deepEqual(reads, ['FV-31']);
});

test('findCurrentTrip falls back to issue id when search omits key, and deduplicates cached jobs', async () => {
  const reads = [];
  const trip = await findCurrentTrip(FV, statuses, 'acc-ravi', {
    readRegisteredTrips: async () => [],
    readCachedJobs: async () => [
      { key: 'FV-10', projectId: FV.id },
      { key: 'FV-99', projectId: FV.id },
      { key: 'DIST-1', projectId: '11920' }
    ],
    searchPage: async ({ nextPageToken }) =>
      nextPageToken
        ? { issues: [{ id: '10032' }], isLast: true }
        : { issues: [{ id: '10010', key: 'FV-10' }], isLast: false, nextPageToken: 'p2' },
    readIssue: async (keyOrId) => {
      reads.push(keyOrId);
      if (keyOrId === 'FV-99') return null; // deleted / 404
      if (keyOrId === 'FV-10') return { key: 'FV-10', fields: { project: { id: FV.id }, status: { id: statuses.assigned }, assignee: { accountId: 'acc-ravi' } } };
      if (keyOrId === '10032') return enRouteIssue('FV-32');
      return null;
    }
  });

  assert.equal(trip?.key, 'FV-32');
  // FV-10 was checked once from cache and skipped when returned again by search; DIST-1 was ignored.
  assert.deepEqual(reads, ['FV-10', 'FV-99', '10032']);
});

test('findCurrentTrip finds a cached En Route trip without hitting Jira search', async () => {
  let searched = false;
  const trip = await findCurrentTrip(FV, statuses, 'acc-ravi', {
    readRegisteredTrips: async () => [],
    readCachedJobs: async () => [{ key: 'FV-31', projectId: FV.id }],
    searchPage: async () => {
      searched = true;
      return { issues: [], isLast: true };
    },
    readIssue: async (key) => (key === 'FV-31' ? enRouteIssue('FV-31') : null)
  });

  assert.equal(trip?.key, 'FV-31');
  assert.equal(searched, false);
});

test('isNewerVersion compares revision first and breaks ties with timestamp', () => {
  assert.equal(isNewerVersion({ revision: 2, at: '2026-12-09T14:00:00Z' }, { revision: 1, at: '2026-12-09T14:05:00Z' }), true);
  assert.equal(isNewerVersion({ revision: 1, at: '2026-12-09T14:05:00Z' }, { revision: 2, at: '2026-12-09T14:00:00Z' }), false);
  assert.equal(isNewerVersion({ revision: 2, at: '2026-12-09T14:00:01Z' }, { revision: 2, at: '2026-12-09T14:00:00Z' }), true);
  assert.equal(isNewerVersion({ revision: 2, at: '2026-12-09T14:00:00Z' }, { revision: 2, at: '2026-12-09T14:00:00Z' }), false);
  // Timestamp fallback when both sides are legacy entries without numeric revisions.
  assert.equal(isNewerVersion({ at: '2026-12-09T14:01:00Z' }, { at: '2026-12-09T14:00:00Z' }), true);
});

test('mergeRunPicks replaces stale local picks when catch-up returns a newer revision', () => {
  const initial = mergeVisitPicks(
    emptyPickState(),
    'FV-23',
    [{ accountId: 'old-tech' }],
    { revision: 1, at: '2026-12-09T14:00:00.000Z' }
  );

  // Widget missed push for revision 2 while hidden; catch-up reads revision 2.
  const caughtUp = mergeRunPicks(
    initial,
    { 'FV-23': [{ accountId: 'replacement-tech' }], 'FV-24': [{ accountId: 'other-tech' }] },
    {
      'FV-23': { revision: 2, at: '2026-12-09T14:01:00.000Z' },
      'FV-24': { revision: 1, at: '2026-12-09T14:01:05.000Z' }
    }
  );

  assert.deepEqual(caughtUp.picks['FV-23'], [{ accountId: 'replacement-tech' }]);
  assert.deepEqual(caughtUp.revisions['FV-23'], { revision: 2, at: '2026-12-09T14:01:00.000Z' });
  assert.deepEqual(caughtUp.picks['FV-24'], [{ accountId: 'other-tech' }]);
});

test('mergeRunPicks and mergeVisitPicks prevent stale reads or late pushes from overwriting newer local picks', () => {
  const localNewer = mergeVisitPicks(
    emptyPickState(),
    'FV-23',
    [{ accountId: 'newest-tech' }],
    { revision: 3, at: '2026-12-09T14:02:00.000Z' }
  );

  // Stale getRovoRun response resolves after Realtime already delivered revision 3.
  const afterStaleCatchUp = mergeRunPicks(
    localNewer,
    { 'FV-23': [{ accountId: 'stale-read-tech' }] },
    { 'FV-23': { revision: 2, at: '2026-12-09T14:01:00.000Z' } }
  );
  assert.equal(afterStaleCatchUp, localNewer);
  assert.deepEqual(afterStaleCatchUp.picks['FV-23'], [{ accountId: 'newest-tech' }]);

  // Late / out-of-order Realtime push at revision 1 also cannot overwrite revision 3.
  const afterStalePush = mergeVisitPicks(
    afterStaleCatchUp,
    'FV-23',
    [{ accountId: 'stale-push-tech' }],
    { revision: 1, at: '2026-12-09T14:00:00.000Z' }
  );
  assert.equal(afterStalePush, localNewer);

  // Same revision and timestamp keeps exact reference unchanged.
  const afterSame = mergeRunPicks(
    afterStaleCatchUp,
    { 'FV-23': [{ accountId: 'newest-tech' }] },
    { 'FV-23': { revision: 3, at: '2026-12-09T14:02:00.000Z' } }
  );
  assert.equal(afterSame, localNewer);
});

test('Let Rovo decide runs (useRovoRun, shared by the widget and the panel) merge picks by version instead of blind object spread', () => {
  const source = readFileSync(new URL('../static/hello-world/src/useRovoRun.js', import.meta.url), 'utf8');
  assert.match(source, /mergeRunPicks\(current,\s*found\.picks,\s*found\.revisions\)/);
  assert.match(source, /mergeVisitPicks\(current,\s*event\.visitKey,\s*event\.picks/);
  assert.doesNotMatch(source, /\{\s*\.\.\.found\.picks,\s*\.\.\.current\s*\}/);
});

test('findCurrentTrip discovers a registered start even when search and cache have not caught up', async () => {
  const trip = await findCurrentTrip(FV, statuses, 'acc-ravi', {
    readRegisteredTrips: async (projectId, accountId) => {
      assert.equal(projectId, FV.id);
      assert.equal(accountId, 'acc-ravi');
      return ['FV-31'];
    },
    readCachedJobs: async () => assert.fail('No cache read is needed'),
    searchPage: async () => assert.fail('No search is needed'),
    readIssue: async (key) => enRouteIssue(key)
  });
  assert.equal(trip.key, 'FV-31');
});

test('The Field Trip panel assigns with the same trip re-check as the widget', () => {
  const source = readFileSync(new URL('../static/hello-world/src/FieldTripPanel.js', import.meta.url), 'utf8');
  const bars = source.match(/<AssignBar\b[\s\S]*?\/>/g) || [];
  assert.equal(bars.length, 1);
  assert.match(bars[0], /\bassignOptions=\{WIDGET_ASSIGN_OPTIONS\}/);
  // Its runs cover this visit only, and its visit comes from the panel's own context.
  assert.match(source, /useRovoRun\(\{ forThisVisit: true \}\)/);
});

test('Rovo assign-visit re-checks that the technician has not started a trip, as the widget does', () => {
  const source = readFileSync(new URL('../src/rovo-actions.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function rovoAssignVisit'), source.indexOf('export async function rovoVisitTrail'));
  assert.match(body, /assignVisit\(issueKey, accountId, \{\}, region, \{ expectedAssignee, notOnTrip: true, withoutForm: true \}, site\)/);
});

test('RovoBoardEdit handles a rejected or failed getDispatchGrid cleanly and renders .rb.flag.error', () => {
  const source = readFileSync(new URL('../static/hello-world/src/RovoBoard.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export function RovoBoardEdit'), source.indexOf('const WAITING_TEXT'));
  assert.match(body, /invoke\('getDispatchGrid', \{ spacesOnly: true \}\)/);
  assert.match(body, /if \(grid\?\.success === false\)/);
  assert.match(body, /\.catch\(\(caught\) => \{\s*if \(live\) setError\(caught\?\.message \|\| 'Could not load spaces\.'\);\s*\}\)/);
  assert.match(body, /if \(error\) return <div className="rb flag error">\{error\}<\/div>;/);
});

test('Manager VisitRow resets AssignBar with key={picked.accountId} when switching picked technicians', () => {
  const source = readFileSync(new URL('../static/hello-world/src/Manager.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function VisitRow('), source.indexOf('function Skeleton('));
  const bars = body.match(/<AssignBar\b[\s\S]*?\/>/g) || [];
  assert.equal(bars.length, 1);
  assert.match(bars[0], /\bkey=\{picked\.accountId\}/);
});

test('the manager page, the panel and the Dispatcher give a true reason when nobody can be measured', () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  // People can be on duty with a phone that stopped reporting, so none of them says "nobody on duty".
  assert.match(read('static/hello-world/src/Manager.js'), /case 'nobody': return 'Nobody on duty with a recent position';/);
  // The panel also leaves out those on the way, whose position is known and recent.
  assert.match(read('static/hello-world/src/FieldTripPanel.js'), /nobody: 'Nobody free with a known position\.'/);
  assert.match(read('rovo/dispatcher-prompt.md'), /never shorten it to "nobody is on duty"/);
});
