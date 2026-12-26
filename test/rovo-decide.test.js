import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptPicks, availablePool, briefAnswer, visitDispatchAnswer, DECIDE_SETTINGS, decidePlanSettings, parsePicks, runVisits, waitingForMap } from '../src/lib/rovo-decide.js';
import { measureByRoad, PLAN_SETTINGS } from '../src/lib/dispatch-grid.js';

const NOW = Date.parse('2026-12-09T10:00:00.000Z');

const option = (n, extra = {}) => ({
  accountId: `acc-${n}`,
  displayName: `Tech ${n}`,
  km: n,
  minutes: n * 3,
  byRoad: true,
  state: null,
  busyWith: null,
  mine: false,
  ...extra
});

const row = (n, options) => ({
  key: `FV-${n}`,
  summary: `Visit ${n}`,
  address: 'HAL Old Airport Road, 560017',
  created: new Date(NOW - (100 - n) * 60000).toISOString(),
  slas: [{ name: 'Time to dispatch', state: 'running', dueAt: '2026-12-09T11:00:00.000Z', remainingMs: null }],
  region: 'East',
  located: true,
  assignee: null,
  suggested: options[0]?.accountId || null,
  needs: options.length ? null : 'nobody',
  options
});

test('decide settings: 15 candidates, 20 visits, 5 shown, 120-character reasons, all 15 measured by road', () => {
  assert.deepEqual(DECIDE_SETTINGS, { candidates: 15, visitsPerRun: 20, shownPerPage: 5, reasonMax: 120 });
  assert.deepEqual(decidePlanSettings, { ...PLAN_SETTINGS, shown: 15, onRow: 15 });
});

test('availablePool drops technicians on the way and keeps those on site', () => {
  const techs = [{ accountId: 'a' }, { accountId: 'b' }, { accountId: 'c' }];
  const states = new Map([
    ['a', { kind: 'road', key: 'FV-1' }],
    ['b', { kind: 'site', key: 'FV-2' }]
  ]);
  assert.deepEqual(availablePool(techs, states).map((tech) => tech.accountId), ['b', 'c']);
  assert.deepEqual(availablePool(undefined, states), []);
});

test('briefAnswer lists unassigned visits oldest first, 15 candidates at most, 20 visits at most, no positions', () => {
  const options = Array.from({ length: 17 }, (_, index) => option(index + 1, { seenAt: '2026-12-09T03:00:00.000Z' }));
  const waiting = Array.from({ length: 22 }, (_, index) => row(index + 1, options));
  const brief = briefAnswer({ space: { key: 'FV' }, plan: { waiting, assigned: [] }, now: NOW, measuredAt: '2026-12-09T10:00:00.000Z' });

  assert.equal(brief.space, 'FV');
  assert.equal(brief.visits.length, 20);
  assert.equal(brief.more, 2);
  assert.equal(brief.visits[0].key, 'FV-1');
  assert.equal(brief.visits[0].waitingMinutes, 99);
  assert.equal(brief.visits[0].candidates.length, 15);
  assert.deepEqual(brief.visits[0].candidates[0], {
    accountId: 'acc-1',
    name: 'Tech 1',
    roadKm: 1,
    roadMinutes: 3,
    measuredBy: 'Ola Maps road route, asked just now',
    positionAt: '2026-12-09T03:00:00.000Z',
    now: 'free',
    alreadyWaitingForThem: null,
    openVisits: null,
    isAssignee: false
  });
  assert.equal(brief.visits[0].noneAvailable, false);
  assert.deepEqual(brief.visits[0].slaClocks, [{ name: 'Time to dispatch', state: 'running', dueAt: '2026-12-09T11:00:00.000Z' }]);
  assert.doesNotMatch(JSON.stringify(brief), /latitude|longitude|address/);
});

test('briefAnswer marks a visit with nobody available and adds visits the search left out', () => {
  const brief = briefAnswer({ space: { key: 'FV' }, plan: { waiting: [row(1, [])] }, now: NOW, more: 3 });
  assert.equal(brief.visits[0].noneAvailable, true);
  assert.deepEqual(brief.visits[0].candidates, []);
  assert.equal(brief.more, 3);
  assert.deepEqual(briefAnswer({ space: { key: 'FV' }, plan: {}, now: NOW }).visits, []);
});

test('briefAnswer reports what each measured candidate is doing', () => {
  const brief = briefAnswer({
    space: { key: 'FV' },
    plan: { waiting: [row(1, [option(1, { state: { kind: 'site', key: 'FV-9' } })])] },
    now: NOW,
    waitingFor: new Map([['acc-1', 'FV-7']])
  });
  const [candidate] = brief.visits[0].candidates;
  assert.equal(candidate.now, 'on site at FV-9');
  assert.equal(candidate.alreadyWaitingForThem, 'FV-7');
});

test('Decide completes after four changing shortlists; the grid keeps its three-round cap', async () => {
  const technicians = Array.from({ length: 60 }, (_, index) => option(index + 1));
  const points = new Map([['FV-1', {}]]);
  // Successful measurements make the remaining estimates look nearer, so
  // each round promotes a fresh group of 15 to the shortlist.
  const planWith = (matrix) => {
    const options = technicians.map((tech) => ({
      ...tech,
      byRoad: matrix?.has(tech.accountId) ?? false,
      km: matrix?.get(tech.accountId) ?? tech.km
    }));
    options.sort((a, b) => a.km - b.km);
    return { waiting: [row(1, options.slice(0, 15))], assigned: [] };
  };
  const fetchLegs = async (pairs) => new Map(pairs.map(({ from }) => [from.accountId, 100 + from.km]));
  const grid = await measureByRoad(planWith, points, technicians, fetchLegs, { onRow: 15 });
  assert.equal(grid.travelMatrix.size, 45);
  assert.ok(briefAnswer({ plan: grid.plan }).visits[0].candidates.some(({ measuredBy }) => measuredBy === 'road estimate'));

  const decide = await measureByRoad(planWith, points, technicians, fetchLegs, { onRow: 15, maxRounds: Infinity });
  assert.equal(decide.travelMatrix.size, 60);
  const brief = briefAnswer({ plan: decide.plan });
  assert.equal(brief.visits[0].candidates.length, 15);
  assert.ok(brief.visits[0].candidates.every(({ measuredBy }) => measuredBy.startsWith('Ola Maps')));
});

test('Decide stops on a response without usable road legs and gives estimates, marked as such', async () => {
  const tech = option(1, { byRoad: false });
  const plan = { waiting: [row(1, [tech])], assigned: [] };
  let calls = 0;
  const result = await measureByRoad(() => plan, new Map([['FV-1', {}]]), [tech], async () => {
    calls += 1;
    return new Map();
  }, { maxRounds: Infinity });
  assert.equal(calls, 1);
  assert.equal(briefAnswer({ plan: result.plan }).visits[0].candidates[0].measuredBy, 'road estimate');
});

test('parsePicks reads a JSON array and refuses anything else', () => {
  assert.deepEqual(parsePicks('[{"accountId":"acc-1","reason":"closest"},{"accountId":"acc-2"}]'), {
    picks: [
      { accountId: 'acc-1', reason: 'closest' },
      { accountId: 'acc-2', reason: '' }
    ]
  });
  assert.match(parsePicks('Meena, Ravi').error, /JSON array/);
  assert.match(parsePicks('{}').error, /JSON array/);
  assert.match(parsePicks('').error, /JSON array/);
  assert.match(parsePicks('[]').error, /at least one/);
});

test('acceptPicks keeps only the visit\'s candidates, in Rovo\'s order, with the app\'s numbers', () => {
  const visit = { key: 'FV-1', candidates: [option(1), option(2)].map((o) => ({ accountId: o.accountId, name: o.displayName, roadKm: o.km, roadMinutes: o.minutes, measuredBy: 'x', now: 'free', alreadyWaitingForThem: null })) };
  const result = acceptPicks(
    [
      { accountId: 'acc-2', reason: 'Only 0.5 km away' },
      { accountId: 'ghost', reason: 'made up' },
      { accountId: 'acc-1', reason: 'SLA safe' },
      { accountId: 'acc-2', reason: 'again' }
    ],
    visit
  );
  assert.deepEqual(result.accepted.map((pick) => [pick.rank, pick.accountId, pick.roadKm, pick.reason]), [
    [1, 'acc-2', 2, 'Only 0.5 km away'],
    [2, 'acc-1', 1, 'SLA safe']
  ]);
  assert.equal(result.dropped, 2);
});

test('acceptPicks caps at 15 picks and 120-character reasons', () => {
  const candidates = Array.from({ length: 17 }, (_, index) => ({ accountId: `acc-${index}`, name: `T${index}`, roadKm: index, roadMinutes: index }));
  const picks = candidates.map((candidate) => ({ accountId: candidate.accountId, reason: 'x'.repeat(200) }));
  const result = acceptPicks(picks, { key: 'FV-1', candidates });
  assert.equal(result.accepted.length, 15);
  assert.equal(result.accepted[0].reason.length, 120);
  assert.equal(result.dropped, 2);
});

test('briefAnswer: only an assigned visit makes someone busy, never a visit the app merely suggested', () => {
  // The plan suggested Tech 1 for FV-1 (busyWith on FV-2's row), but nobody assigned it.
  const brief = briefAnswer({
    space: { key: 'FV' },
    plan: { waiting: [row(1, [option(1)]), row(2, [option(1, { busyWith: 'FV-1' })])] },
    now: NOW,
    waitingFor: new Map()
  });
  assert.equal(brief.visits[1].candidates[0].alreadyWaitingForThem, null);
});

test('waitingForMap: each technician\'s oldest assigned visit', () => {
  const assigned = [
    { key: 'FV-5', assignee: { accountId: 'a' } },
    { key: 'FV-9', assignee: { accountId: 'a' } },
    { key: 'FV-7', assignee: { accountId: 'b' } },
    { key: 'FV-8', assignee: null }
  ];
  assert.deepEqual([...waitingForMap(assigned)], [['a', 'FV-5'], ['b', 'FV-7']]);
});

test('runVisits: the visits a run covers, and which have nobody Rovo may pick', () => {
  const brief = { visits: [{ key: 'FV-1', candidates: [{}], noneAvailable: false }, { key: 'FV-2', candidates: [], noneAvailable: true }] };
  assert.deepEqual(runVisits(brief), [{ key: 'FV-1', noneAvailable: false }, { key: 'FV-2', noneAvailable: true }]);
  assert.deepEqual(runVisits(null), []);
});

test('briefAnswer gives each candidate their open visits, 0 for none, null when not counted', () => {
  const plan = { waiting: [row(1, [option(1), option(2), option(3, { mine: true })])] };
  const counted = briefAnswer({ space: { key: 'FV' }, plan, now: NOW, openVisits: new Map([['acc-1', 2]]) });
  assert.deepEqual(counted.visits[0].candidates.map((c) => c.openVisits), [2, 0, 0]);
  assert.deepEqual(counted.visits[0].candidates.map((c) => c.isAssignee), [false, false, true]);
  const uncounted = briefAnswer({ space: { key: 'FV' }, plan, now: NOW, openVisits: null });
  assert.deepEqual(uncounted.visits[0].candidates.map((c) => c.openVisits), [null, null, null]);
});

test('briefAnswer says why a visit has nobody: no site location differs from nobody near', () => {
  const unlocated = { ...row(1, []), located: false, needs: 'location' };
  assert.equal(briefAnswer({ plan: { waiting: [unlocated] }, now: NOW }).visits[0].needs, 'location');
  assert.equal(briefAnswer({ plan: { waiting: [row(2, [option(1)])] }, now: NOW }).visits[0].needs, null);
});

test('visitDispatchAnswer: one visit for the Field Trip panel, with the nearest free technician and the assignee', () => {
  const plan = { waiting: [{ ...row(4, [option(1), option(2)]), suggested: 'acc-2', assignee: { accountId: 'acc-9', displayName: 'Tech 9' } }] };
  const brief = briefAnswer({ space: { key: 'FV' }, plan, now: NOW, measuredAt: '2026-12-09T10:00:00.000Z' });
  const answer = visitDispatchAnswer({ space: { id: '11924', key: 'FV' }, brief, plan });
  assert.equal(answer.mode, 'dispatch');
  assert.equal(answer.visit.key, 'FV-4');
  assert.equal(answer.visit.region, 'East');
  assert.equal(answer.nearestFree, 'acc-2');
  assert.deepEqual(answer.assignee, { accountId: 'acc-9', displayName: 'Tech 9' });
  assert.equal(answer.measuredAt, '2026-12-09T10:00:00.000Z');
  assert.equal(answer.visit.candidates.length, 2);
  assert.doesNotMatch(JSON.stringify(answer), /latitude|longitude|address/);
});

test('visitDispatchAnswer passes an error on and is none without a row', () => {
  const plan = { waiting: [row(4, [option(1)])] };
  assert.deepEqual(visitDispatchAnswer({ space: { id: '11924', key: 'FV' }, brief: { error: "FV-4 can't be assigned now" }, plan }), {
    mode: 'dispatch',
    space: { id: '11924', key: 'FV' },
    error: "FV-4 can't be assigned now"
  });
  assert.deepEqual(visitDispatchAnswer({ space: { id: '11924', key: 'FV' }, brief: { visits: [] }, plan: { waiting: [] } }), { mode: 'none' });
});
