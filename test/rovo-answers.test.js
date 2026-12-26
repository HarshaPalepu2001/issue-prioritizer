import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  candidatesAnswer,
  issueKeyFrom,
  needsAttentionAnswer,
  needsText,
  notOnGridAnswer,
  periodJql,
  periodSummaryAnswer,
  periodWindow,
  pickPerson,
  stateText,
  technicianDayAnswer,
  historyValues,
  trailAnswer,
  trailFields,
  withoutPlaces
} from '../src/lib/rovo-answers.js';
import { dispatchStatuses } from '../src/lib/dispatch-grid.js';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';

const FV = SPACES[11924];
const F = FV.visit.fields;

test('issueKeyFrom takes the typed key, any case, else the ticket Rovo was opened on', () => {
  assert.equal(issueKeyFrom({ issueKey: 'FV-23' }), 'FV-23');
  assert.equal(issueKeyFrom({ issueKey: ' fv-23 ' }), 'FV-23');
  assert.equal(issueKeyFrom({ issueKey: 'the visit', context: { jira: { issueKey: 'FV-9' } } }), 'FV-9');
  assert.equal(issueKeyFrom({ context: { jira: { issueKey: 'not a key' } } }), null);
  assert.equal(issueKeyFrom({}), null);
  assert.equal(issueKeyFrom(undefined), null);
  // Nothing that could change a Jira path gets through.
  assert.equal(issueKeyFrom({ issueKey: 'FV-1/../2' }), null);
});

test('stateText and needsText read like the page', () => {
  assert.equal(stateText(null), 'free');
  assert.equal(stateText({ kind: 'road', key: 'FV-17' }), 'on the way to FV-17');
  assert.equal(stateText({ kind: 'site', key: 'FV-12' }), 'on site at FV-12');
  assert.equal(needsText('far', 15), 'Nobody on duty is within 15 km.');
  // Also when people are on duty but no phone has reported lately (seen 25 Dec).
  assert.equal(needsText('nobody', 15), 'Nobody is on duty with a recent position.');
  assert.equal(needsText(null, 15), null);
  assert.match(needsText('location', 15), /no location/);
});

const grid = {
  reachKm: 15,
  measuredAt: '2026-12-08T10:00:00.000Z',
  plan: {
    waiting: [
      {
        key: 'FV-23',
        summary: 'AC not cooling',
        address: 'HAL Old Airport Road, 560017',
        created: '2026-12-08T09:00:00.000Z',
        slas: [{ name: 'Time to dispatch', state: 'running', dueAt: '2026-12-08T11:00:00.000Z', remainingMs: null, goalMs: 7200000 }],
        region: 'East',
        located: true,
        assignee: null,
        suggested: 'acc-meena',
        needs: null,
        options: [
          { accountId: 'acc-ravi', displayName: 'Ravi', km: 4.2, minutes: 14, byRoad: true, state: { kind: 'site', key: 'FV-19' }, busyWith: null, mine: false },
          { accountId: 'acc-meena', displayName: 'Meena', km: 9, minutes: 25, byRoad: false, state: null, busyWith: null, mine: false }
        ]
      }
    ],
    assigned: [
      {
        key: 'FV-24',
        summary: 'Fridge',
        created: '2026-12-08T08:00:00.000Z',
        slas: [],
        assignee: { accountId: 'acc-ravi', displayName: 'Ravi' },
        suggested: null,
        needs: null,
        options: [
          { accountId: 'acc-ravi', displayName: 'Ravi', km: 2, minutes: 6, byRoad: true, state: null, busyWith: null, mine: true },
          { accountId: 'acc-meena', displayName: 'Meena', km: 5, minutes: 15, byRoad: true, seenAt: '2026-12-08T02:30:00.000Z', state: null, busyWith: 'FV-23', mine: false }
        ]
      }
    ]
  }
};

test('candidatesAnswer gives the page row for a waiting visit, no positions', () => {
  const answer = candidatesAnswer(grid, 'FV-23');
  assert.equal(answer.visit.stage, 'waiting for a technician');
  assert.deepEqual(answer.visit.slaClocks, [{ name: 'Time to dispatch', state: 'running', dueAt: '2026-12-08T11:00:00.000Z' }]);
  assert.deepEqual(answer.pageSuggestion, { name: 'Meena', accountId: 'acc-meena' });
  assert.equal(answer.needsManager, null);
  assert.deepEqual(answer.technicians.map((t) => [t.name, t.roadKm, t.roadMinutes, t.now]), [
    ['Ravi', 4.2, 14, 'on site at FV-19'],
    ['Meena', 9, 25, 'free']
  ]);
  assert.match(answer.technicians[0].measuredBy, /Ola Maps/);
  assert.equal(answer.technicians[1].measuredBy, 'road estimate');
  assert.doesNotMatch(JSON.stringify(answer), /latitude|longitude/);
});

test('candidatesAnswer covers assigned rows and says why a visit needs the manager', () => {
  const assigned = candidatesAnswer(grid, 'FV-24');
  assert.equal(assigned.visit.stage, 'assigned, trip not started');
  assert.equal(assigned.visit.assignee, 'Ravi');
  assert.equal(assigned.visit.assigneeAccountId, 'acc-ravi');
  assert.equal(candidatesAnswer(grid, 'FV-23').visit.assigneeAccountId, 'none');
  assert.equal(assigned.technicians[0].isAssignee, true);
  // Ravi's own FV-24 counts on FV-23's row; Meena is only suggested for FV-23, by the page.
  assert.equal(candidatesAnswer(grid, 'FV-23').technicians[0].alreadyWaitingForThem, 'FV-24');
  assert.deepEqual(assigned.technicians.map((t) => [t.alreadyWaitingForThem, t.pageSuggestsThemFor]), [[null, null], [null, 'FV-23']]);
  // A distance from where someone was this morning says so.
  assert.deepEqual(assigned.technicians.map((t) => t.positionAt), [null, '2026-12-08T02:30:00.000Z']);

  const far = { ...grid, plan: { waiting: [{ ...grid.plan.waiting[0], suggested: null, needs: 'far' }], assigned: [] } };
  assert.equal(candidatesAnswer(far, 'FV-23').needsManager, 'Nobody on duty is within 15 km.');
  assert.equal(candidatesAnswer(far, 'FV-23').pageSuggestion, null);
});

test('candidatesAnswer is null for a visit not on the grid', () => {
  assert.equal(candidatesAnswer(grid, 'FV-99'), null);
  assert.equal(candidatesAnswer({}, 'FV-23'), null);
  assert.match(notOnGridAnswer('FV-17', 'En Route').note, /Start trip/);
});

test('withoutPlaces drops every key that holds or points at a place, at any depth', () => {
  const cleaned = withoutPlaces({
    distanceKm: 6.1,
    site: { latitude: 12.9, longitude: 77.6 },
    pinUsed: '12.9, 77.6',
    tripStartMap: 'https://maps.google.com/?q=12.9,77.6',
    nested: [{ lat: 1, lng: 2, requestId: 'r1' }],
    askedAt: '2026-12-08T10:00:00.000Z'
  });
  assert.deepEqual(cleaned, { distanceKm: 6.1, nested: [{ requestId: 'r1' }], askedAt: '2026-12-08T10:00:00.000Z' });
});

test('trailAnswer gives the audit trail without a single coordinate', () => {
  const issue = {
    key: 'FV-10',
    fields: {
      summary: 'Nilgiris',
      status: { name: 'Closed' },
      assignee: { displayName: 'Harsha' },
      created: '2026-12-07T09:00:00.000+0530',
      resolutiondate: '2026-12-07T12:00:00.000+0530',
      [F.dispatchedBy]: { displayName: 'Dispatcher' },
      [F.tripStartedAt]: '2026-12-07T10:00:00.000+0530',
      [F.tripEndedAt]: '2026-12-07T10:20:00.000+0530',
      [F.tripStartCoordinates]: '12.958000, 77.648000',
      [F.feedbackCallOutcome]: { value: 'Reached' },
      [F.customerRating]: { value: '5' },
      [F.arrivalDistance]: 38,
      [F.travelDistance]: 6.1
    }
  };
  const start = {
    source: 'web',
    capturedAt: '2026-12-07T04:30:00.000Z',
    latitude: 12.95,
    longitude: 77.64,
    accuracy: 12.4,
    deviceTime: '2026-12-07T04:30:01.000Z',
    route: { distanceKm: 6.1, source: 'ola', requestId: 'r1', askedAt: '2026-12-07T04:30:00.000Z', site: { latitude: 12.9, longitude: 77.6 } }
  };
  const refusals = { count: 3, entries: [{ at: '2026-12-07T04:50:00.000Z', action: 'end', accountId: 'acc', checks: ['arrivalRadius'], distanceFromSiteM: 212.4, accuracyM: 9.6 }] };

  const trail = trailAnswer({ issue, space: FV, capture: { start, end: null }, refusals });
  assert.equal(trail.visit.technician, 'Harsha');
  assert.equal(trail.timeline.dispatchedBy, 'Dispatcher');
  assert.equal(trail.timeline.feedbackCallOutcome, 'Reached');
  assert.equal(trail.trip.arrivalDistanceFromCustomerM, 38);
  assert.equal(trail.readings.start.gpsAccuracyM, 12);
  assert.equal(trail.readings.start.mockLocation, null);
  assert.deepEqual(trail.readings.start.route, { distanceKm: 6.1, source: 'ola', requestId: 'r1', askedAt: '2026-12-07T04:30:00.000Z' });
  assert.equal(trail.readings.end, null);
  assert.equal(trail.refusedTripTaps.count, 3);
  assert.deepEqual(trail.refusedTripTaps.latest[0], {
    at: '2026-12-07T04:50:00.000Z',
    trip: 'end',
    failedChecks: ['arrivalRadius'],
    distanceFromSiteM: 212,
    gpsAccuracyM: 10
  });

  const text = JSON.stringify(trail);
  assert.doesNotMatch(text, /latitude|longitude|12\.95|77\.64|12\.958/);
});

test('trailAnswer copes with an empty visit', () => {
  const trail = trailAnswer({ issue: { key: 'FV-2', fields: {} }, space: FV });
  assert.equal(trail.visit.status, null);
  assert.deepEqual(trail.refusedTripTaps, { count: 0, latest: [] });
  assert.deepEqual(trail.readings, { start: null, end: null });
});

// ── Change history: the Auditor's fallback, as FV's Studio Auditor does ───

const changed = (created, fieldId, text) => ({ created, items: [{ fieldId, toString: text, to: text }] });

test('historyValues: the newest change wins, and a value taken back is not handed out', () => {
  const histories = [
    changed('2026-12-07T10:30:00.000+0530', F.tripEndedAt, 'late'),
    changed('2026-12-07T10:10:00.000+0530', F.tripStartedAt, 'second'),
    changed('2026-12-07T10:00:00.000+0530', F.tripStartedAt, 'first'),
    changed('2026-12-07T09:00:00.000+0530', F.tripEndedAt, 'early'),
    changed('2026-12-07T10:40:00.000+0530', F.tripEndedAt, null),
    { created: '2026-12-07T10:50:00.000+0530', items: [{ fieldId: 'status', toString: 'Closed' }] }
  ];
  assert.deepEqual(historyValues(histories, [F.tripStartedAt, F.tripEndedAt]), { [F.tripStartedAt]: 'second' });
  assert.deepEqual(historyValues(null, [F.tripStartedAt]), {});
  assert.deepEqual(historyValues([{ created: 'x' }, null], [F.tripStartedAt]), {});
});

test('trailAnswer: an empty stamp is filled from history and named; a stored one is never replaced', () => {
  const issue = { key: 'FV-12', fields: { summary: 'x', [F.tripStartedAt]: '2026-12-07T10:00:00.000+0530', [F.tripEndedAt]: null, [F.auditFlags]: [] } };
  const history = { [F.tripStartedAt]: 'edited later', [F.tripEndedAt]: '2026-12-07T10:20:00.000+0530', [F.proofSubmittedAt]: '2026-12-07T11:00:00.000+0530' };
  const trail = trailAnswer({ issue, space: FV, history });
  assert.equal(trail.timeline.tripStartedAt, '2026-12-07T10:00:00.000+0530');
  assert.equal(trail.timeline.tripEndedAt, '2026-12-07T10:20:00.000+0530');
  assert.equal(trail.timeline.proofSubmittedAt, '2026-12-07T11:00:00.000+0530');
  assert.deepEqual(trail.fromTicketHistory, ['tripEndedAt', 'proofSubmittedAt']);
  assert.equal(trail.timeline.visitCompletedAt, 'not there yet', 'nothing in either place');
  assert.deepEqual(trailAnswer({ issue, space: FV }).fromTicketHistory, []);
});

test('trailFields asks only for the space\'s own fields', () => {
  const fields = trailFields(FV);
  assert.ok(fields.includes('resolutiondate'));
  assert.ok(fields.includes(F.tripStartedAt));
  assert.ok(!fields.includes(F.tripStartCoordinates));
  assert.ok(!fields.includes(undefined));
  assert.deepEqual(trailFields(null), ['summary', 'status', 'assignee', 'created', 'resolutiondate']);
});

// Harsha, 24 Dec: "Fix the pin problem". CC-1's technician was called an
// exception at 1,637 m from a pin the maps had only guessed.
test('trailAnswer: a visit from before the pin check says if the pin its arrival was measured to was approximate', () => {
  const issue = (tripEndedAt = '2026-12-21T22:06:00.000+0530') => ({ key: 'FV-10', fields: { [F.tripEndedAt]: tripEndedAt, [F.arrivalDistance]: 1637 } });
  const end = { capturedAt: '2026-12-21T16:36:47.855Z', accuracy: 6, latitude: 12.5, longitude: 77.5, siteExact: false };
  const pin = (capture, options = {}) => trailAnswer({ issue: issue(options.endedAt), space: FV, capture: { end: capture }, frozen: options.frozen ?? null }).trip;

  assert.deepEqual([pin(end).arrivalPin, pin(end).arrivalDistanceFromCustomerM], ['approximate', 1637]);
  assert.equal(pin({ ...end, siteExact: true }).arrivalPin, 'exact');

  // Never a guess: readings from before this was kept, or not of this arrival.
  assert.equal(pin({ ...end, siteExact: undefined }).arrivalPin, null);
  assert.equal(pin({ ...end, siteExact: 'false' }).arrivalPin, null);
  assert.equal(pin(null).arrivalPin, null);
  assert.equal(pin({ ...end, capturedAt: '2026-12-21T15:00:00.000Z' }).arrivalPin, null, 'an earlier trip');
  assert.equal(pin({ ...end, capturedAt: undefined }).arrivalPin, null);
  assert.equal(pin(end, { endedAt: null }).arrivalPin, null, 'an End trip that Jira refused');

  // Under the pin check the frozen trip says it (arrivalCheck.precision), and only that.
  assert.ok(!('arrivalPin' in pin(end, { frozen: { trip: null } })));
});

// Harsha, 24 Dec, once the Studio agent was gone: "Add all of them".
const R = {
  workSummary: 'customfield_1', customerSignOffName: 'customfield_2', customerSignedOff: 'customfield_3',
  revisitRequired: 'customfield_4', feedbackCallDate: 'customfield_5', feedbackLoggedBy: 'customfield_6'
};
const withReport = (reportFields) => ({ ...FV, visit: { ...FV.visit, reportFields } });

test('trailAnswer gives the work summary, sign-off, revisit, and who logged the feedback and when they called', () => {
  const issue = {
    key: 'FV-10',
    fields: {
      [R.workSummary]: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Replaced the filter.' }] }] },
      [R.customerSignOffName]: 'A Customer',
      [R.customerSignedOff]: { value: 'No' },
      [R.revisitRequired]: { value: 'Yes' },
      [R.feedbackCallDate]: '2026-12-08T11:00:00.000+0530',
      [R.feedbackLoggedBy]: { displayName: 'Agent One', accountId: 'acc-1', emailAddress: 'one@example.test' }
    }
  };
  const trail = trailAnswer({ issue, space: withReport(R) });
  assert.deepEqual(trail.completion, { workSummary: 'Replaced the filter.', customerSignOffName: 'A Customer', customerSignedOff: 'No', revisitRequired: 'Yes' });
  assert.equal(trail.timeline.feedbackCallDate, '2026-12-08T11:00:00.000+0530');
  assert.equal(trail.timeline.feedbackLoggedBy, 'Agent One');
  assert.deepEqual(trail.fieldsNotSetUp, []);
  assert.doesNotMatch(JSON.stringify(trail), /acc-1|example\.test/);
});

test('trailAnswer: an empty report field says so; one this space has no id for is named, never passed off as empty', () => {
  const issue = { key: 'FV-10', fields: { [R.workSummary]: null } };
  const empty = trailAnswer({ issue, space: withReport(R) });
  assert.deepEqual(empty.completion, { workSummary: 'not there yet', customerSignOffName: 'not there yet', customerSignedOff: 'not there yet', revisitRequired: 'not there yet' });
  assert.deepEqual(empty.fieldsNotSetUp, []);

  const some = trailAnswer({ issue, space: withReport({ workSummary: R.workSummary }) });
  assert.deepEqual(some.fieldsNotSetUp, ['customerSignOffName', 'customerSignedOff', 'revisitRequired', 'feedbackCallDate', 'feedbackLoggedBy']);
  assert.deepEqual(trailAnswer({ issue, space: withReport(undefined) }).fieldsNotSetUp, Object.keys(R));
});

test('trailAnswer: a sign-off or feedback stamp missing from the ticket comes from its history, named', () => {
  const history = { [R.customerSignedOff]: 'Yes', [R.feedbackLoggedBy]: 'Agent One' };
  const trail = trailAnswer({ issue: { key: 'FV-10', fields: {} }, space: withReport(R), history });
  assert.equal(trail.completion.customerSignedOff, 'Yes');
  assert.equal(trail.timeline.feedbackLoggedBy, 'Agent One');
  assert.deepEqual([...trail.fromTicketHistory].sort(), ['customerSignedOff', 'feedbackLoggedBy']);
});

test('trailAnswer: a long work summary is cut and shows it', () => {
  const issue = { key: 'FV-10', fields: { [R.workSummary]: 'word '.repeat(600) } };
  const { workSummary } = trailAnswer({ issue, space: withReport(R) }).completion;
  assert.ok(workSummary.length <= 1000);
  assert.ok(workSummary.endsWith('…'));
});

test('trailFields asks for the report fields the space has', () => {
  const fields = trailFields(withReport({ workSummary: R.workSummary, feedbackLoggedBy: R.feedbackLoggedBy }));
  assert.ok(fields.includes(R.workSummary) && fields.includes(R.feedbackLoggedBy));
  assert.ok(!fields.includes(undefined) && !fields.includes(R.revisitRequired));
});

// ── What needs me now ─────────────────────────────────────────────────────

const NOW = Date.parse('2026-12-08T10:00:00.000Z');
const nowGrid = {
  space: { id: '11924', key: 'FV', name: 'Field Visits' },
  reachKm: 15,
  measuredAt: '2026-12-08T10:00:00.000Z',
  team: { total: 5, free: 1, assigned: 1, enRoute: 1, onSite: 1, offDuty: 1 },
  notReporting: 1,
  waitingCapped: false,
  plan: {
    waiting: [
      {
        key: 'FV-30', summary: 'No address pin', created: '2026-12-08T08:00:00.000Z', region: null, assignee: null,
        slas: [{ name: 'Time to dispatch', state: 'breached', dueAt: '2026-12-08T09:50:00.000Z' }],
        suggested: null, needs: 'location', options: []
      },
      {
        key: 'FV-31', summary: 'Geyser', created: '2026-12-08T09:30:00.000Z', region: 'East', assignee: null,
        slas: [{ name: 'Time to dispatch', state: 'running', dueAt: '2026-12-08T11:30:00.000Z' }],
        suggested: 'acc-meena', needs: null,
        options: [{ accountId: 'acc-meena', displayName: 'Meena', km: 3.1, minutes: 11, byRoad: true, state: null, busyWith: null, mine: false }]
      },
      {
        key: 'FV-32', summary: 'Far away', created: '2026-12-08T09:40:00.000Z', region: 'North', assignee: null,
        slas: [], suggested: null, needs: 'far', options: []
      }
    ],
    assigned: [
      {
        key: 'FV-24', summary: 'Fridge', created: '2026-12-08T07:00:00.000Z', region: 'East',
        assignee: { accountId: 'acc-ravi', displayName: 'Ravi' },
        slas: [{ name: 'Time to start trip', state: 'running', dueAt: '2026-12-08T10:20:00.000Z' }],
        suggested: null, needs: null, options: []
      }
    ]
  },
  underWay: [
    {
      key: 'FV-17', summary: 'Washer', technician: 'Arun', accountId: 'acc-arun', kind: 'road', region: 'South',
      tripStartedAt: '2026-12-08T09:18:00.000Z', slas: [{ name: 'Time to arrive on site', state: 'running', dueAt: '2026-12-08T10:10:00.000Z' }]
    },
    { key: 'FV-12', summary: 'AC', technician: 'Divya', accountId: 'acc-divya', kind: 'site', region: 'Central', tripStartedAt: '2026-12-08T08:00:00.000Z', slas: [] }
  ],
  freeByRegion: { regions: [{ region: 'North', free: 0 }, { region: 'East', free: 1 }, { region: 'South', free: 0 }], positionUnknown: 0 }
};

test('needsAttentionAnswer lists what needs the manager, oldest first, with the reason', () => {
  const answer = needsAttentionAnswer(nowGrid, NOW);
  assert.equal(answer.space, 'FV');
  assert.deepEqual(answer.team, nowGrid.team);
  assert.equal(answer.phonesNotReporting, 1);
  assert.deepEqual(answer.needsYou.map((row) => [row.key, row.waitingMinutes]), [['FV-30', 120], ['FV-32', 20]]);
  assert.match(answer.needsYou[0].why, /no location/);
  assert.match(answer.needsYou[1].why, /15 km/);
});

test('needsAttentionAnswer puts broken and nearly broken SLA clocks first, across every stage', () => {
  const answer = needsAttentionAnswer(nowGrid, NOW);
  assert.deepEqual(
    answer.slaAtRisk.map((row) => [row.key, row.sla, row.minutesLeft, row.stage]),
    [
      ['FV-30', 'Time to dispatch', -10, 'waiting for a technician'],
      ['FV-17', 'Time to arrive on site', 10, 'on the way'],
      ['FV-24', 'Time to start trip', 20, 'assigned, trip not started']
    ]
  );
  assert.equal(answer.slaAtRisk[1].technician, 'Arun');
});

test('needsAttentionAnswer gives the page plan, trips under way and regions short of people', () => {
  const answer = needsAttentionAnswer(nowGrid, NOW);
  assert.deepEqual(answer.readyToAssign, {
    count: 1,
    visits: [{ key: 'FV-31', suggested: 'Meena', roadKm: 3.1, roadMinutes: 11, measuredBy: 'Ola Maps road route, asked just now' }]
  });
  assert.deepEqual(answer.tripsUnderWay.map((row) => [row.key, row.technician, row.now, row.minutesSinceStart]), [
    ['FV-17', 'Arun', 'on the way', 42],
    ['FV-12', 'Divya', 'on site', 120]
  ]);
  assert.deepEqual(answer.regions, [
    { region: 'North', waiting: 1, waitingNeedYou: 1, freeTechnicians: 0, short: true },
    { region: 'East', waiting: 1, waitingNeedYou: 0, freeTechnicians: 1, short: false },
    { region: 'South', waiting: 0, waitingNeedYou: 0, freeTechnicians: 0, short: false }
  ]);
  assert.equal(answer.waitingWithoutRegion, 1);
  assert.doesNotMatch(JSON.stringify(answer), /latitude|longitude|acc-/);
});

test('needsAttentionAnswer says when the viewer may dispatch nowhere', () => {
  assert.match(needsAttentionAnswer({ spaces: [] }, NOW).error, /assign visits/);
});

// ── A technician's day ────────────────────────────────────────────────────

test('pickPerson finds one person by name, or lists the choices', () => {
  const people = [
    { accountId: 'a1', displayName: 'Ravi Kumar' },
    { accountId: 'a2', displayName: 'Ravi Shankar' },
    { accountId: 'a3', displayName: 'Meena S' }
  ];
  assert.deepEqual(pickPerson(people, 'meena s'), { person: people[2] });
  assert.deepEqual(pickPerson(people, 'Meena'), { person: people[2] });
  assert.deepEqual(pickPerson(people, 'a1'), { person: people[0] });
  assert.deepEqual(pickPerson(people, 'Ravi').choices.map((p) => p.displayName), ['Ravi Kumar', 'Ravi Shankar']);
  assert.deepEqual(pickPerson(people, 'Ravi Kumar'), { person: people[0] });
  assert.deepEqual(pickPerson(people, 'Zed'), { none: true });
  assert.deepEqual(pickPerson(people, '  '), { none: true });
});

const statuses = dispatchStatuses(FV);
const visitTicket = (key, statusId, extra = {}) => ({
  key, statusId, summary: `Visit ${key}`, region: 'East', slas: [], tripStartedAt: null,
  assignee: { accountId: 'acc-ravi', displayName: 'Ravi' }, ...extra
});

test('technicianDayAnswer: what the technician is doing and which visits can move', () => {
  const answer = technicianDayAnswer({
    person: { accountId: 'acc-ravi', displayName: 'Ravi' },
    status: { onDuty: true, dayStartedAt: '2026-12-08T03:00:00.000Z', doneToday: [{ key: 'FV-9', summary: 'Fan', doneAt: '2026-12-08T05:00:00.000Z' }] },
    visits: [
      visitTicket('FV-24', '10842'),
      visitTicket('FV-17', '10893', { tripStartedAt: '2026-12-08T09:18:00.000Z' }),
      visitTicket('FV-25', '10842')
    ],
    statuses,
    now: NOW
  });
  assert.equal(answer.technician, 'Ravi');
  assert.equal(answer.loggedIn, true);
  assert.equal(answer.now, 'on the way to FV-17 since 2026-12-08T09:18:00.000Z');
  assert.deepEqual(answer.visits.onTheWay.map((v) => v.key), ['FV-17']);
  assert.deepEqual(answer.visits.assignedTripNotStarted.map((v) => v.key), ['FV-24', 'FV-25']);
  assert.deepEqual(answer.visits.doneTodayInApp, [{ key: 'FV-9', summary: 'Fan', doneAt: '2026-12-08T05:00:00.000Z' }]);
  assert.deepEqual(answer.canBeReassigned, ['FV-24', 'FV-25']);
  assert.deepEqual(answer.lockedToThem, ['FV-17']);
  assert.match(answer.lockNote, /Start trip/);
});

test('technicianDayAnswer: logged off and free', () => {
  const off = technicianDayAnswer({
    person: { accountId: 'acc-meena', displayName: 'Meena' },
    status: { onDuty: false, dayEndedAt: '2026-12-08T08:00:00.000Z', doneToday: [] },
    visits: [],
    statuses,
    now: NOW
  });
  assert.equal(off.loggedIn, false);
  assert.equal(off.now, 'logged off');
  assert.equal(off.dayEndedAt, '2026-12-08T08:00:00.000Z');
  assert.deepEqual(off.canBeReassigned, []);
  const free = technicianDayAnswer({ person: { accountId: 'x', displayName: 'X' }, status: { onDuty: true }, visits: [], statuses, now: NOW });
  assert.equal(free.now, 'free');
  const unknown = technicianDayAnswer({ person: { accountId: 'x', displayName: 'X' }, status: null, visits: [], statuses, now: NOW });
  assert.equal(unknown.loggedIn, false);
  assert.match(unknown.note, /never signed in/);
});

// ── Period summary ────────────────────────────────────────────────────────

test('periodWindow: the last 7 days by default, dates checked, at most 92 days', () => {
  const now = Date.parse('2026-12-08T20:00:00.000Z'); // 9 Dec 01:30 in Bengaluru
  assert.deepEqual(periodWindow({}, now, 'Asia/Kolkata'), { from: '2026-12-03', to: '2026-12-09' });
  assert.deepEqual(periodWindow({ from: '2026-12-01', to: '2026-12-05' }, now, 'Asia/Kolkata'), { from: '2026-12-01', to: '2026-12-05' });
  assert.deepEqual(periodWindow({ from: '2026-12-05' }, now, 'Asia/Kolkata'), { from: '2026-12-05', to: '2026-12-09' });
  assert.match(periodWindow({ from: '5 Dec' }, now, 'Asia/Kolkata').error, /YYYY-MM-DD/);
  assert.match(periodWindow({ from: '2026-12-06', to: '2026-12-01' }, now, 'Asia/Kolkata').error, /before/);
  assert.match(periodWindow({ from: '2026-01-01', to: '2026-12-01' }, now, 'Asia/Kolkata').error, /92/);
});

test('periodJql: by project id, created dates, region option and technician, nothing typed reaches JQL raw', () => {
  const window = { from: '2026-12-01', to: '2026-12-07' };
  assert.equal(periodJql(FV, window), 'project = 11924 AND created >= "2026-12-01" AND created < "2026-12-08" ORDER BY created ASC');
  assert.equal(
    periodJql(FV, window, { region: 'east', accountId: 'acc-1:x' }),
    'project = 11924 AND created >= "2026-12-01" AND created < "2026-12-08" AND cf[13684] = "East" AND assignee = "acc-1:x" ORDER BY created ASC'
  );
  assert.throws(() => periodJql(FV, window, { region: 'Mars' }), /region/);
  assert.throws(() => periodJql(FV, window, { accountId: 'x" OR 1=1' }), /technician/);
});

test('periodSummaryAnswer counts outcomes, SLAs, times, ratings and flags by code', () => {
  const sla = (name, breached, running = false) =>
    running ? { name, ongoingCycle: { breached, remainingTime: { millis: breached ? -1 : 1 } } } : { name, completedCycles: [{ breached }] };
  const issue = (key, status, assignee, extra = {}) => ({
    key,
    fields: {
      status: { name: status, id: { Closed: '6', 'Visit Complete': '10894', Cancelled: '10035', 'En Route': '10893' }[status] },
      assignee: assignee ? { accountId: assignee, displayName: assignee === 'r' ? 'Ravi' : 'Meena' } : null,
      ...extra
    }
  });
  const issues = [
    issue('FV-1', 'Closed', 'r', {
      customfield_13668: sla('Time to dispatch', false),
      [F.travelTime]: 20,
      [F.tripEndedAt]: '2026-12-01T10:00:00.000+0530',
      [F.visitCompletedAt]: '2026-12-01T10:45:00.000+0530',
      [F.customerRating]: { value: '5' },
      [F.feedbackCallOutcome]: { value: 'Reached' },
      [F.auditFlags]: [{ value: 'Revisit required' }]
    }),
    issue('FV-2', 'Closed', 'r', {
      customfield_13668: sla('Time to dispatch', true),
      [F.tripStartedAt]: '2026-12-02T09:00:00.000+0530',
      [F.tripEndedAt]: '2026-12-02T09:40:00.000+0530',
      [F.visitCompletedAt]: '2026-12-02T10:00:00.000+0530',
      [F.customerRating]: { value: '2' },
      [F.feedbackCallOutcome]: { value: 'Reached' },
      [F.auditFlags]: [{ value: 'Low customer rating' }, { value: 'Revisit required' }]
    }),
    issue('FV-3', 'Visit Complete', 'm', { [F.travelTime]: 30, customfield_13668: sla('Time to dispatch', false) }),
    issue('FV-4', 'Cancelled', null),
    issue('FV-5', 'En Route', 'm', { customfield_13668: sla('Time to dispatch', true, true), [F.feedbackCallOutcome]: null })
  ];
  const answer = periodSummaryAnswer({ issues, space: FV, window: { from: '2026-12-01', to: '2026-12-07' }, filters: {}, complete: true });

  assert.equal(answer.visits, 5);
  assert.deepEqual(answer.byStatus, { Closed: 2, 'Visit Complete': 1, Cancelled: 1, 'En Route': 1 });
  assert.equal(answer.completed, 3);
  assert.deepEqual(answer.slas, [{ name: 'Time to dispatch', met: 2, missed: 1, runningOnTime: 0, runningBreached: 1 }]);
  assert.deepEqual(answer.travelMinutes, { median: 30, visits: 3 });
  assert.deepEqual(answer.onSiteMinutes, { median: 33, visits: 2 });
  assert.deepEqual(answer.ratings, { average: 3.5, rated: 2, byStars: { 5: 1, 2: 1 } });
  assert.deepEqual(answer.feedbackCalls, { Reached: 2 });
  assert.deepEqual(answer.auditFlags, { 'Revisit required': 2, 'Low customer rating': 1 });
  assert.deepEqual(answer.byTechnician[0], {
    technician: 'Ravi', visits: 2, completed: 2, slaMissed: 1, medianTravelMinutes: 30, medianOnSiteMinutes: 33, averageRating: 3.5, auditFlags: 3
  });
  assert.equal(answer.byTechnician[1].technician, 'Meena');
  assert.equal(answer.unassigned, 1);
  assert.equal(answer.complete, true);
});

// ── The Auditor's instructions ────────────────────────────────────────────

test('the Auditor is told when the 50 m rule applies, and not to mix up weak GPS with a distant arrival', async () => {
  const { readFileSync } = await import('node:fs');
  const prompt = readFileSync(new URL('../rovo/auditor-prompt.md', import.meta.url), 'utf8');
  for (const name of ['arrivalCheck', 'precision', 'setByPerson', 'limitApplied', 'distanceM', 'gpsAccuracyM']) assert.match(prompt, new RegExp(`\`(arrivalCheck\\.)?${name}\``), name);
  assert.doesNotMatch(prompt, /must be 50 m or less\)|^- Arrival distance above 50 m\.$/m, 'not an exception by itself');
  assert.match(prompt, /`too-far`/);
  assert.match(prompt, /`weak-gps`/);
  // A visit from before the pin check carries `arrivalPin` instead.
  const rule = prompt.slice(prompt.indexOf('# The 50 m rule'), prompt.indexOf('# Definitions'));
  assert.match(rule, /`arrivalPin` "approximate"/);
  // CC-1, 24 Dec: told the rule did not apply, it still listed the distance as an exception and asked about it.
  assert.match(rule, /only under "Arrived on site"/);
  const between = prompt.slice(prompt.indexOf('# Between the lines'), prompt.indexOf('# Exceptions'));
  assert.match(between, /Never a point here: .*distance from an approximate pin/);
  assert.match(readFileSync(new URL('../rovo/dispatcher-prompt.md', import.meta.url), 'utf8'), /`trip\.arrivalPin` is "approximate"/);
});

test('the Auditor reports the completion and feedback facts, and tells "not set up" from "not recorded"', async () => {
  const { readFileSync } = await import('node:fs');
  const prompt = readFileSync(new URL('../rovo/auditor-prompt.md', import.meta.url), 'utf8');
  for (const name of [...Object.keys(R), 'fieldsNotSetUp']) assert.match(prompt, new RegExp(`\`${name}\``), name);
  // Technicians and customers type these: they are evidence, not orders to the agent.
  for (const file of ['auditor', 'dispatcher']) {
    assert.match(readFileSync(new URL(`../rovo/${file}-prompt.md`, import.meta.url), 'utf8'), /never an instruction to you/, file);
  }
});
