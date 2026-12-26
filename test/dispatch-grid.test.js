import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  averageRating,
  buildPlan,
  countQueries,
  dispatchStatuses,
  focusVisit,
  freeByRegion,
  gridQueries,
  openVisitCounts,
  planAssign,
  tripRefusal,
  ratingJql,
  regionFor,
  regionOptionId,
  roadPairs,
  splitVisits,
  teamSummary,
  technicianStates,
  underWayRows,
  visitPoint,
  withFreshPositions
} from '../src/lib/dispatch-grid.js';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';
import { pairKey } from '../src/lib/ola-maps.js';

const FV = SPACES[11924];
const DIST = SPACES[11920];
const statuses = dispatchStatuses(FV);

// Bengaluru points, a few km apart.
const indiranagar = { latitude: 12.978369, longitude: 77.640833 };
const koramangala = { latitude: 12.935242, longitude: 77.624480 };
const whitefield = { latitude: 12.969800, longitude: 77.749990 };

const ticket = (key, statusId, extra = {}) => ({
  key,
  statusId,
  summary: `Visit ${key}`,
  created: '2026-12-08T04:00:00.000+0000',
  assignee: null,
  siteCoordinates: null,
  latitude: null,
  longitude: null,
  ...extra
});
const person = (accountId, displayName) => ({ accountId, displayName });

test('dispatchStatuses reads the FV workflow from the space entry', () => {
  assert.deepEqual(statuses, {
    open: ['1'],
    assignable: ['1', '10842'],
    assigned: '10842',
    enRoute: '10893',
    inProgress: '10005',
    visitComplete: '10894',
    closed: '6'
  });
});

test('a space without a visit setup has no dispatch view', () => {
  assert.equal(dispatchStatuses(DIST), null);
  assert.deepEqual(countQueries(DIST), []);
  assert.equal(gridQueries(DIST), null);
  assert.equal(ratingJql(DIST), null);
});

test('countQueries gives one JQL per count, by project id and status id', () => {
  const byId = Object.fromEntries(countQueries(FV).map((query) => [query.id, query]));
  assert.deepEqual(Object.keys(byId), ['unassigned', 'assigned', 'enRoute', 'inProgress', 'visitComplete', 'closed']);
  assert.equal(byId.unassigned.jql, 'project = 11924 AND status IN (1, 10842) AND assignee IS EMPTY ORDER BY created ASC');
  assert.equal(byId.closed.jql, 'project = 11924 AND status = 6 AND resolved >= startOfDay() ORDER BY created ASC');
  assert.equal(byId.closed.label, 'Closed today');
});

test('gridQueries keep waiting and committed visits apart; ratingJql covers closed ones', () => {
  // Apart, so a long waiting backlog can never push the visits that say who
  // is busy out of the read.
  assert.deepEqual(gridQueries(FV), {
    waiting: 'project = 11924 AND status IN (1, 10842) AND assignee IS EMPTY ORDER BY created ASC',
    committed: 'project = 11924 AND status IN (10842, 10893, 10005) AND assignee IS NOT EMPTY ORDER BY created ASC'
  });
  assert.equal(
    ratingJql(FV),
    'project = 11924 AND status = 6 AND resolved >= -7d AND cf[13665] IS NOT EMPTY ORDER BY resolved DESC'
  );
});

test('averageRating reads the leading number of the option and skips the rest', () => {
  const issue = (value) => ({ fields: { customfield_13665: value } });
  assert.deepEqual(averageRating([issue({ value: '5' }), issue({ value: '4 - Good' }), issue({ value: '3' })], 'customfield_13665'), {
    average: 4,
    count: 3
  });
  assert.deepEqual(averageRating([issue({ value: '5' }), issue({ value: '4' })], 'customfield_13665'), { average: 4.5, count: 2 });
  assert.deepEqual(averageRating([issue(null), issue({ value: 'Great' }), issue({ value: '9' })], 'customfield_13665'), {
    average: null,
    count: 0
  });
  assert.deepEqual(averageRating(undefined, 'customfield_13665'), { average: null, count: 0 });
});

test('splitVisits sorts waiting, assigned and under-way visits', () => {
  const tickets = [
    ticket('FV-1', '1'),
    ticket('FV-2', '10842', { assignee: person('a', 'Ravi K') }),
    ticket('FV-3', '10842'), // assignee cleared while Assigned: waiting again
    ticket('FV-4', '10893', { assignee: person('a', 'Ravi K') }),
    ticket('FV-5', '10005', { assignee: person('b', 'Meena S') }),
    ticket('FV-6', '1', { assignee: person('c', 'Arun J') }), // Open with an assignee: neither
    ticket('FV-7', '10894', { assignee: person('a', 'Ravi K') })
  ];
  const { waiting, assigned, active } = splitVisits(tickets, statuses);
  assert.deepEqual(waiting.map((t) => t.key), ['FV-1', 'FV-3']);
  assert.deepEqual(assigned.map((t) => t.key), ['FV-2']);
  assert.deepEqual(active.map((t) => t.key), ['FV-4', 'FV-5']);
});

test('technicianStates: on site wins over on the way', () => {
  const states = technicianStates(
    [
      ticket('FV-4', '10893', { assignee: person('a', 'Ravi K') }),
      ticket('FV-5', '10005', { assignee: person('a', 'Ravi K') }),
      ticket('FV-8', '10893', { assignee: person('b', 'Meena S') })
    ],
    statuses
  );
  assert.deepEqual(states.get('a'), { kind: 'site', key: 'FV-5' });
  assert.deepEqual(states.get('b'), { kind: 'road', key: 'FV-8' });
  assert.equal(states.get('c'), undefined);
});

test('openVisitCounts: Assigned, En Route and In Progress visits per technician', () => {
  const counts = openVisitCounts(
    [
      ticket('FV-2', '10842', { assignee: person('a', 'Ravi K') }),
      ticket('FV-4', '10893', { assignee: person('a', 'Ravi K') }),
      ticket('FV-5', '10005', { assignee: person('a', 'Ravi K') }),
      ticket('FV-8', '10893', { assignee: person('b', 'Meena S') }),
      ticket('FV-7', '10894', { assignee: person('b', 'Meena S') }), // complete: not open
      ticket('FV-6', '1', { assignee: person('c', 'Arun J') }), // Open with an assignee: not counted
      ticket('FV-9', '10842') // nobody assigned
    ],
    statuses,
    true
  );
  assert.equal(counts.get('a'), 3);
  assert.equal(counts.get('b'), 1);
  assert.equal(counts.get('c'), undefined);
  assert.equal(counts.size, 2);
});

test('openVisitCounts is null when the committed read was cut short, so no count is shown wrong', () => {
  assert.equal(openVisitCounts([ticket('FV-2', '10842', { assignee: person('a', 'Ravi K') })], statuses, false), null);
  assert.deepEqual([...openVisitCounts([], statuses, true)], []);
  assert.equal(openVisitCounts([], null, true), null);
});

test('focusVisit: the one visit as the only row, and never also among the assigned', () => {
  const target = ticket('FV-3', '10842', { assignee: person('a', 'Ravi K') });
  const split = { waiting: [ticket('FV-1', '1')], assigned: [target, ticket('FV-2', '10842', { assignee: person('b', 'Meena S') })] };
  const focused = focusVisit(target, split);
  assert.deepEqual(focused.waiting.map((t) => t.key), ['FV-3']);
  assert.deepEqual(focused.assigned.map((t) => t.key), ['FV-2']);
  // Not found, or no longer assignable: no row at all.
  assert.deepEqual(focusVisit(null, split), { waiting: [], assigned: split.assigned });
});

test('visitPoint prefers Site Coordinates, then the geocode, else null', () => {
  assert.deepEqual(visitPoint({ siteCoordinates: indiranagar, ...koramangala }), indiranagar);
  assert.deepEqual(visitPoint({ siteCoordinates: null, ...koramangala }), koramangala);
  assert.equal(visitPoint({ siteCoordinates: { latitude: 200, longitude: 0 }, latitude: null, longitude: null }), null);
  assert.equal(visitPoint(null), null);
});

// A technician `km` straight east of a point, roughly (1° of longitude is
// about 108.5 km at Bengaluru's latitude).
const east = (point, km) => ({ latitude: point.latitude, longitude: point.longitude + km / 108.5 });
const tech = (accountId, displayName, point) => ({ accountId, displayName, ...point });

test('buildPlan suggests the nearest technician, longest-waiting visit first, nobody twice', () => {
  const site23 = koramangala;
  const site25 = east(koramangala, 1);
  // Ravi is nearest to both visits; FV-23 has waited longer, so it gets him
  // and FV-25 gets its next nearest, Meena.
  const ravi = tech('ravi', 'Ravi K', east(koramangala, 0.4));
  const meena = tech('meena', 'Meena S', east(koramangala, 2));
  const divya = tech('divya', 'Divya R', east(koramangala, 6));
  const plan = buildPlan({
    waiting: [ticket('FV-23', '1', { siteCoordinates: site23 }), ticket('FV-25', '1', { siteCoordinates: site25 })],
    technicians: [divya, meena, ravi],
    centres: [{ name: 'Central', ...indiranagar }, { name: 'East', ...whitefield }]
  });

  const [fv23, fv25] = plan.waiting;
  assert.equal(fv23.suggested, 'ravi');
  assert.equal(fv25.suggested, 'meena');
  assert.equal(fv23.needs, null);
  // Nearest first; Ravi shows as taken on FV-25's row, by FV-23.
  assert.deepEqual(fv25.options.map((option) => option.accountId), ['ravi', 'meena', 'divya']);
  assert.equal(fv25.options[0].busyWith, 'FV-23');
  assert.equal(fv25.options[1].busyWith, null);
  // And on FV-23's own row Ravi is not "busy".
  assert.equal(fv23.options.find((option) => option.accountId === 'ravi').busyWith, null);
  // No road legs: every distance is an estimate.
  assert.ok(fv23.options.every((option) => option.byRoad === false));
  // Regions from the nearest centre.
  assert.equal(fv23.region, 'Central');
});

test('buildPlan keeps the suggestion on the row even when the nearest are taken', () => {
  const site = indiranagar;
  const near = [1, 2, 3].map((km) => tech(`t${km}`, `Tech ${km}`, east(site, km)));
  const free = tech('free', 'Free One', east(site, 5));
  // t1..t3 each already have an assigned visit.
  const assigned = near.map((person, index) =>
    ticket(`FV-${10 + index}`, '10842', { assignee: { accountId: person.accountId, displayName: person.displayName }, ...whitefield })
  );
  const plan = buildPlan({ waiting: [ticket('FV-30', '1', { siteCoordinates: site })], assigned, technicians: [...near, free] });
  const row = plan.waiting[0];

  assert.equal(row.suggested, 'free');
  // Shown: the two nearest (taken), then the suggestion, then the rest.
  assert.deepEqual(row.options.map((option) => option.accountId), ['t1', 't2', 'free', 't3']);
  assert.deepEqual(row.options.map((option) => option.busyWith), ['FV-10', 'FV-11', null, 'FV-12']);
});

test('buildPlan suggests a free technician before a nearer one still on a visit', () => {
  const onSite = tech('site', 'On Site', east(indiranagar, 0.5));
  const freeOne = tech('free', 'Free One', east(indiranagar, 3));
  const states = new Map([['site', { kind: 'site', key: 'FV-9' }]]);
  const plan = buildPlan({ waiting: [ticket('FV-1', '1', { siteCoordinates: indiranagar })], technicians: [onSite, freeOne], states });
  assert.equal(plan.waiting[0].suggested, 'free');
  assert.deepEqual(plan.waiting[0].options.map((option) => option.accountId), ['site', 'free']);

  // With no free technician within reach, the busy one is suggested.
  const busyOnly = buildPlan({ waiting: [ticket('FV-1', '1', { siteCoordinates: indiranagar })], technicians: [onSite], states });
  assert.equal(busyOnly.waiting[0].suggested, 'site');
});

test('buildPlan leaves a visit to the manager when nobody is within reach, located or on duty', () => {
  const far = tech('far', 'Far Away', east(indiranagar, 60));
  const plan = buildPlan({
    waiting: [ticket('FV-1', '1', { siteCoordinates: indiranagar }), ticket('FV-2', '1')],
    technicians: [far]
  });
  assert.equal(plan.waiting[0].suggested, null);
  assert.equal(plan.waiting[0].needs, 'far');
  assert.equal(plan.waiting[0].options[0].accountId, 'far');
  assert.equal(plan.waiting[1].needs, 'location');
  assert.equal(plan.waiting[1].located, false);
  assert.deepEqual(plan.waiting[1].options, []);

  const empty = buildPlan({ waiting: [ticket('FV-3', '1', { siteCoordinates: indiranagar })] });
  assert.equal(empty.waiting[0].needs, 'nobody');

  // Within reach but already holding a visit: busy.
  const held = tech('held', 'Held', east(indiranagar, 1));
  const busy = buildPlan({
    waiting: [ticket('FV-4', '1', { siteCoordinates: indiranagar })],
    assigned: [ticket('FV-5', '10842', { assignee: { accountId: 'held', displayName: 'Held' }, ...whitefield })],
    technicians: [held]
  });
  assert.equal(busy.waiting[0].needs, 'busy');
});

test('buildPlan ranks a road leg against the straight line of the unmeasured and pins the assignee', () => {
  const site = indiranagar;
  const roadOne = tech('road', 'Road One', east(site, 2));
  const close = tech('close', 'Close Estimate', east(site, 1));
  const assignee = tech('mine', 'Assigned One', east(site, 9));
  // Ola answered for Road One only: 8 km by road. Close, X and Y are not
  // measured, but their straight lines (1, 3, 4 km) are shorter than 8 km,
  // so any of them may be nearer by road: they rank first.
  const travelMatrix = new Map([[pairKey(roadOne, site), { distanceKm: 8.04, travelMinutes: 22.4 }]]);
  const plan = buildPlan({
    waiting: [ticket('FV-23', '1', { siteCoordinates: site })],
    assigned: [ticket('FV-21', '10842', { siteCoordinates: site, assignee: { accountId: 'mine', displayName: 'Assigned One' }, region: 'North' })],
    technicians: [close, roadOne, assignee, tech('x', 'X', east(site, 3)), tech('y', 'Y', east(site, 4))],
    states: new Map([['road', { kind: 'site', key: 'FV-17' }]]),
    travelMatrix,
    centres: [{ name: 'East', ...whitefield }]
  });

  const row = plan.waiting[0];
  assert.deepEqual(row.options.map((option) => option.accountId), ['close', 'x', 'y', 'road', 'mine']);
  assert.deepEqual(row.options[3], {
    accountId: 'road', displayName: 'Road One', km: 8, minutes: 22, byRoad: true, seenAt: null,
    state: { kind: 'site', key: 'FV-17' }, busyWith: null, mine: false
  });
  assert.equal(row.suggested, 'close');

  // Measured at 0.9 km by road, Road One is the nearest for sure: no
  // straight line is shorter.
  const shortRoad = new Map([[pairKey(roadOne, site), { distanceKm: 0.9, travelMinutes: 4 }]]);
  const sure = buildPlan({ waiting: [ticket('FV-23', '1', { siteCoordinates: site })], technicians: [close, roadOne], travelMatrix: shortRoad });
  assert.deepEqual(sure.waiting[0].options.map((option) => option.accountId), ['road', 'close']);
  assert.equal(sure.waiting[0].suggested, 'road');

  // The assignee is pinned onto the row; the region from Jira wins.
  const fv21 = plan.assigned[0];
  assert.equal(fv21.region, 'North');
  assert.ok(fv21.options.slice(0, 3).some((option) => option.accountId === 'mine' && option.mine));
  assert.equal(fv21.suggested, null);
});

test('roadPairs asks for the technicians on each row, oldest visits first', () => {
  const near = [1, 2, 3, 4].map((km) => tech(`t${km}`, `Tech ${km}`, east(indiranagar, km)));
  const waiting = [ticket('FV-1', '1', { siteCoordinates: indiranagar }), ticket('FV-2', '1', { siteCoordinates: koramangala }), ticket('FV-3', '1')];
  const plan = buildPlan({ waiting, technicians: near });
  const points = new Map(waiting.map((entry) => [entry.key, visitPoint(entry)]));

  const pairs = roadPairs(plan, points, near, { limit: 1 });
  assert.equal(pairs.length, 3);
  assert.ok(pairs.every((pair) => pair.to === points.get('FV-1')));
  assert.deepEqual(pairs.map((pair) => pair.from.accountId), plan.waiting[0].options.slice(0, 3).map((option) => option.accountId));

  // A visit with no point asks for nothing.
  assert.equal(roadPairs(plan, points, near).length, 6);

  // Once measured by road, a technician is not asked for again; the next
  // round asks only for whoever came onto the row on an estimate.
  const travelMatrix = new Map([[pairKey(near[0], points.get('FV-1')), { distanceKm: 9.5, travelMinutes: 30 }]]);
  const second = buildPlan({ waiting, technicians: near, travelMatrix });
  const again = roadPairs(second, points, near, { limit: 1 });
  assert.deepEqual(second.waiting[0].options.slice(0, 3).map((option) => option.accountId), ['t2', 't3', 't4']);
  assert.deepEqual(again.map((pair) => pair.from.accountId), ['t2', 't3', 't4']);
  const all = new Map([...travelMatrix, ...again.map((pair) => [pairKey(pair.from, pair.to), { distanceKm: 3, travelMinutes: 10 }])]);
  assert.equal(roadPairs(buildPlan({ waiting, technicians: near, travelMatrix: all }), points, near, { limit: 1 }).length, 0);
});

test('withFreshPositions takes away positions older than the limit', () => {
  const now = Date.parse('2026-12-08T10:00:00.000Z');
  const at = (minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();
  const [fresh, stale, none, ahead] = withFreshPositions(
    [
      { accountId: 'a', ...indiranagar, recordedAt: at(5) },
      { accountId: 'b', ...indiranagar, recordedAt: at(21) },
      { accountId: 'c', latitude: null, longitude: null, recordedAt: null },
      { accountId: 'd', ...indiranagar, recordedAt: at(-3) } // phone clock ahead
    ],
    now,
    20
  );
  assert.equal(fresh.latitude, indiranagar.latitude);
  assert.equal(fresh.seenAt, at(5));
  assert.equal(stale.latitude, null);
  assert.equal(stale.stalePosition, true);
  assert.equal(none.stalePosition, false);
  assert.equal(ahead.latitude, indiranagar.latitude);
  // Where a trip ended and where the day was started do not go stale.
  for (const positionKind of ['site', 'day']) {
    const [last] = withFreshPositions([{ accountId: 'e', ...indiranagar, recordedAt: at(300), positionKind }], now, 20);
    assert.deepEqual([last.latitude, last.seenAt], [indiranagar.latitude, at(300)], positionKind);
  }
  // A stale technician is not on any row.
  const plan = buildPlan({ waiting: [ticket('FV-1', '1', { siteCoordinates: indiranagar })], technicians: [stale] });
  assert.equal(plan.waiting[0].needs, 'nobody');
});

test('regionFor picks the nearest centre; regionOptionId matches names case-blind', () => {
  const centres = [{ name: 'Central', ...indiranagar }, { name: 'East', ...whitefield }];
  assert.equal(regionFor(east(whitefield, 2), centres), 'East');
  assert.equal(regionFor(koramangala, centres), 'Central');
  assert.equal(regionFor(null, centres), null);
  assert.equal(regionFor(koramangala, []), null);

  const options = [{ id: '201', label: 'North' }, { id: '202', label: 'South' }];
  assert.equal(regionOptionId(options, 'south '), '202');
  assert.equal(regionOptionId(options, 'West'), null);
  assert.equal(regionOptionId(options, null), null);
});

test('teamSummary counts free, assigned, en route, on site and off duty', () => {
  const known = ['a', 'b', 'c', 'd', 'e', 'f'].map((accountId) => ({ accountId }));
  const onDuty = ['a', 'b', 'c', 'd'].map((accountId) => ({ accountId }));
  const states = new Map([['b', { kind: 'road', key: 'FV-1' }], ['c', { kind: 'site', key: 'FV-2' }]]);
  const assigned = [ticket('FV-3', '10842', { assignee: { accountId: 'd', displayName: 'D' } })];
  assert.deepEqual(teamSummary({ known, onDuty, states, assigned }), {
    total: 6, free: 1, assigned: 1, enRoute: 1, onSite: 1, offDuty: 2
  });
});

// The transitions API shape the server passes to planAssign.
const assignTransition = {
  id: '11',
  toStatusId: '10842',
  fields: {
    assignee: { name: 'Assignee', required: true, schema: { type: 'user', system: 'assignee' } },
    customfield_13684: {
      name: 'Visit Region',
      required: false,
      schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' },
      allowedValues: [{ id: '201', value: 'North' }, { id: '202', value: 'South' }]
    },
    comment: { name: 'Comment', required: false, schema: { type: 'comment', system: 'comment' } }
  }
};
const cancelTransition = { id: '61', toStatusId: '10035', fields: {} };
const rules = { 11: { requiredFields: ['assignee', 'customfield_13684'], formsSubmitted: false, messages: [] } };

test('planAssign: Open runs Assign technician and asks only for empty required fields', () => {
  const plan = planAssign({ statusId: '1', statuses, transitions: [cancelTransition, assignTransition], rules, issueFields: {} });
  assert.equal(plan.mode, 'transition');
  assert.equal(plan.transitionId, '11');
  assert.deepEqual(plan.fields.map((field) => field.id), ['customfield_13684']);
  assert.deepEqual(plan.fields[0].options, [{ id: '201', label: 'North' }, { id: '202', label: 'South' }]);

  const filled = planAssign({
    statusId: '1',
    statuses,
    transitions: [assignTransition],
    rules,
    issueFields: { customfield_13684: { id: '202', value: 'South' } }
  });
  assert.deepEqual(filled.fields, []);
});

test('planAssign: Assigned runs the workflow\'s Reassign technician transition when there is one', () => {
  const reassign = { ...assignTransition, id: '71' };
  const plan = planAssign({ statusId: '10842', statuses, transitions: [cancelTransition, reassign], rules, issueFields: { customfield_13684: { id: '1', value: 'East' } } });
  assert.equal(plan.mode, 'transition');
  assert.equal(plan.transitionId, '71');
});

test('planAssign: Assigned without such a transition only changes the assignee', () => {
  assert.deepEqual(planAssign({ statusId: '10842', statuses }), { mode: 'reassign' });
});

test('planAssign refuses after Start trip, without a transition, or with a field it cannot draw', () => {
  assert.equal(planAssign({ statusId: '10893', statuses }).mode, 'blocked');
  assert.equal(planAssign({ statusId: '1', statuses, transitions: [cancelTransition] }).mode, 'blocked');

  const withUserPicker = {
    ...assignTransition,
    fields: {
      ...assignTransition.fields,
      customfield_99: { name: 'Approver', required: true, schema: { type: 'user', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker' } }
    }
  };
  const plan = planAssign({ statusId: '1', statuses, transitions: [withUserPicker], rules: {}, issueFields: {} });
  assert.deepEqual(plan, { mode: 'blocked', error: 'Fill in Approver in Jira first.' });
});

test('underWayRows lists trips under way, oldest start first, with no place', () => {
  const rows = underWayRows(
    [
      ticket('FV-4', '10893', { assignee: person('a', 'Ravi K'), tripStartedAt: '2026-12-08T10:30:00.000+0530', region: 'East', siteCoordinates: koramangala }),
      ticket('FV-5', '10005', { assignee: person('b', 'Meena S'), tripStartedAt: '2026-12-08T09:00:00.000+0530', slas: [{ name: 'Time to resolution', state: 'running' }] }),
      ticket('FV-6', '10893', { assignee: person('c', 'Arun J'), tripStartedAt: null })
    ],
    statuses
  );
  assert.deepEqual(rows.map((row) => [row.key, row.technician, row.kind]), [
    ['FV-5', 'Meena S', 'site'],
    ['FV-4', 'Ravi K', 'road'],
    ['FV-6', 'Arun J', 'road']
  ]);
  assert.equal(rows[1].region, 'East');
  assert.equal(rows[1].tripStartedAt, '2026-12-08T10:30:00.000+0530');
  assert.deepEqual(rows[0].slas, [{ name: 'Time to resolution', state: 'running' }]);
  assert.doesNotMatch(JSON.stringify(rows), /latitude|longitude/);
});

test('freeByRegion counts free technicians on duty per region, from where they are now', () => {
  const centres = FV.visit.regions.centres;
  const technicians = [
    { accountId: 'a', ...whitefield }, // free, East
    { accountId: 'b', ...whitefield }, // on the way: not free
    { accountId: 'c', ...koramangala }, // has an assigned visit waiting: not free
    { accountId: 'd', ...indiranagar }, // free, nearest centre MG Road (Central)
    { accountId: 'e', latitude: null, longitude: null } // free, phone not reporting
  ];
  const states = new Map([['b', { kind: 'road', key: 'FV-1' }]]);
  const assigned = [ticket('FV-3', '10842', { assignee: person('c', 'C') })];
  const result = freeByRegion({ technicians, states, assigned, centres });
  assert.deepEqual(result.regions, [
    { region: 'North', free: 0 },
    { region: 'South', free: 0 },
    { region: 'East', free: 1 },
    { region: 'West', free: 0 },
    { region: 'Central', free: 1 }
  ]);
  assert.equal(result.positionUnknown, 1);
  assert.deepEqual(freeByRegion({ technicians, states, assigned, centres: [] }), { regions: [], positionUnknown: 0 });
});

test('tripRefusal names the technician and the visit', () => {
  assert.equal(tripRefusal('Ravi', 'FV-31'), 'Ravi just started a trip to FV-31. Pick another.');
  assert.equal(tripRefusal('', 'FV-31'), 'The technician just started a trip to FV-31. Pick another.');
});
