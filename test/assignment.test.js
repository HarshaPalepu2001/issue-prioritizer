// Technician Assigned At and Dispatched By from the ticket history
// (lib/assignment.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assigneeToRestore, assignmentFields, currentAssignment } from '../src/lib/assignment.js';
import { F, FV } from './visit-fixtures.js';

const OPEN = '1';
const ASSIGNED = '10842';
const EN_ROUTE = '10893';
const CANCELLED = '10035';
const STATUSES = FV.assignableStatuses;

const DISPATCHER = 'disp';
const RAVI = 'ravi';
const ANU = 'anu';

const history = (id, created, author, ...items) => ({ id: String(id), created, author: { accountId: author }, items });
const assignee = (from, to) => ({ field: 'assignee', fieldId: 'assignee', from, to });
const status = (from, to) => ({ field: 'status', fieldId: 'status', from, to });

// FV-10: assignee set, cleared, then set again by the Assign technician transition.
const FV10 = [
  history(84036, '2026-12-07T14:57:00.680+0530', DISPATCHER, status(OPEN, ASSIGNED), assignee(null, RAVI)),
  history(84034, '2026-12-07T14:56:44.419+0530', DISPATCHER, assignee(null, RAVI)),
  history(84035, '2026-12-07T14:56:47.993+0530', DISPATCHER, assignee(RAVI, null)),
  history(84038, '2026-12-07T15:20:05.227+0530', 'app', status(ASSIGNED, EN_ROUTE))
];
const CREATED = '2026-12-07T14:41:57.979+0530';

test('the latest assignee change before the trip, at the moment Jira recorded it (FV-10)', () => {
  const now = currentAssignment({ histories: FV10, created: CREATED, creatorId: 'customer', assigneeId: RAVI, assignableStatuses: STATUSES });
  assert.deepEqual(now, { accountId: RAVI, at: '2026-12-07T14:57:00.680+0530', by: DISPATCHER });
});

test('a new technician picked while Assigned moves both fields', () => {
  const histories = [
    ...FV10.slice(0, 3),
    history(90001, '2026-12-07T15:05:00.000+0530', 'lead', assignee(RAVI, ANU))
  ];
  const now = currentAssignment({ histories, created: CREATED, creatorId: 'customer', assigneeId: ANU, assignableStatuses: STATUSES });
  assert.deepEqual(now, { accountId: ANU, at: '2026-12-07T15:05:00.000+0530', by: 'lead' });
});

test('a change after Start trip does not move them', () => {
  const histories = [...FV10, history(90002, '2026-12-07T16:00:00.000+0530', 'lead', assignee(RAVI, ANU))];
  const now = currentAssignment({ histories, created: CREATED, creatorId: 'customer', assigneeId: ANU, assignableStatuses: STATUSES });
  assert.deepEqual(now, { accountId: RAVI, at: '2026-12-07T14:57:00.680+0530', by: DISPATCHER });
});

test('a change after the visit is cancelled does not move them either', () => {
  const histories = [
    history(1, '2026-12-07T10:00:00.000+0530', DISPATCHER, status(OPEN, ASSIGNED), assignee(null, RAVI)),
    history(2, '2026-12-07T11:00:00.000+0530', DISPATCHER, status(ASSIGNED, CANCELLED)),
    history(3, '2026-12-07T12:00:00.000+0530', 'lead', assignee(RAVI, null))
  ];
  const now = currentAssignment({ histories, created: CREATED, assigneeId: null, assignableStatuses: STATUSES });
  assert.equal(now.accountId, RAVI);
});

test('no technician, or the technician taken off before the trip: nothing', () => {
  assert.equal(currentAssignment({ histories: [], created: CREATED, assigneeId: null, assignableStatuses: STATUSES }), null);
  const removed = [history(1, '2026-12-07T15:00:00.000+0530', DISPATCHER, assignee(null, RAVI)), history(2, '2026-12-07T15:10:00.000+0530', DISPATCHER, assignee(RAVI, null))];
  assert.equal(currentAssignment({ histories: removed, created: CREATED, assigneeId: null, assignableStatuses: STATUSES }), null);
});

test('a visit created with its technician: assigned when created, by its creator', () => {
  const now = currentAssignment({ histories: [], created: CREATED, creatorId: DISPATCHER, assigneeId: RAVI, assignableStatuses: STATUSES });
  assert.deepEqual(now, { accountId: RAVI, at: CREATED, by: DISPATCHER });
  // ...and when it was later changed, the first change says who it was.
  const later = [history(1, '2026-12-07T15:00:00.000+0530', 'lead', assignee(RAVI, ANU)), history(2, '2026-12-07T15:30:00.000+0530', 'app', status(ASSIGNED, EN_ROUTE))];
  const after = currentAssignment({ histories: later, created: CREATED, creatorId: DISPATCHER, assigneeId: ANU, assignableStatuses: STATUSES });
  assert.deepEqual(after, { accountId: ANU, at: '2026-12-07T15:00:00.000+0530', by: 'lead' });
});

test('assignmentFields writes only what differs, comparing times to the minute', () => {
  const now = { accountId: RAVI, at: '2026-12-07T14:57:00.680+0530', by: DISPATCHER };
  assert.deepEqual(assignmentFields(FV, now, {}), {
    [F.technicianAssignedAt]: '2026-12-07T09:27:00.680+0000',
    [F.dispatchedBy]: { accountId: DISPATCHER }
  });
  // Jira kept 14:57 without the seconds, and Dispatched By is the same person: nothing to write.
  const stored = { [F.technicianAssignedAt]: '2026-12-07T14:57:00.000+0530', [F.dispatchedBy]: { accountId: DISPATCHER, displayName: 'D' } };
  assert.deepEqual(assignmentFields(FV, now, stored), {});
  // The technician was taken off: both cleared.
  assert.deepEqual(assignmentFields(FV, null, stored), { [F.technicianAssignedAt]: null, [F.dispatchedBy]: null });
});

test('a started visit keeps its technician: a cleared or changed assignee is put back', () => {
  const assignment = { accountId: RAVI, at: '2026-12-07T14:57:00.680+0530', by: DISPATCHER };
  const restore = (statusId, assigneeId, a = assignment) => assigneeToRestore({ statusId, assignableStatuses: STATUSES, assigneeId, assignment: a });
  // Before the trip anyone allowed may change it.
  assert.equal(restore(OPEN, null), undefined);
  assert.equal(restore(ASSIGNED, ANU), undefined);
  // From En Route on: cleared or changed → back to the technician; unchanged → nothing.
  assert.equal(restore(EN_ROUTE, null), RAVI);
  assert.equal(restore('10005', ANU), RAVI);
  assert.equal(restore('6', RAVI), undefined);
  // Cancelled before anyone was assigned: an assignee added later is taken off.
  assert.equal(restore(CANCELLED, ANU, null), null);
  assert.equal(restore(CANCELLED, null, null), undefined);
});
