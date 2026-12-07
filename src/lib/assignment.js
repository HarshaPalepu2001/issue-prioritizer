// Technician Assigned At and Dispatched By: when the visit's current
// technician was picked, and who picked them.
//
// Until Start trip the assignee may change (statuses Open and Assigned), and
// both fields follow every change: the latest technician, the moment Jira
// recorded the change, and the person who made it. From Start trip on the
// assignee must not change; a change then does not move these fields.
//
// From Start trip on the workflow lets only the app assign (status property
// jira.permission.assign.user on En Route and every status after it). Jira
// still lets an edit clear the assignee, so when the assignee of a started
// visit differs from the one it started with, the app puts that one back
// (assigneeToRestore).
//
// Everything is read from the ticket history, never from when an event
// happened to arrive, so the time is exact and running this twice gives the
// same answer (a missed event is repaired by the next one).
//
// Pure functions: no Forge imports, unit tested with Node.

import { jiraDateTime } from './trip-capture.js';

const assigneeItem = (history) =>
  (history.items || []).find((item) => item.fieldId === 'assignee' || item.field === 'assignee');
const statusItem = (history) =>
  (history.items || []).find((item) => item.fieldId === 'status' || item.field === 'status');

/** Oldest first; Jira history ids grow with time, so they break ties. */
function oldestFirst(histories) {
  return [...histories].sort(
    (a, b) => Date.parse(a.created) - Date.parse(b.created) || Number(a.id) - Number(b.id)
  );
}

/**
 * The visit's current assignment from its history, or null when it has no
 * technician.
 *
 *   histories           Jira changelog histories (any order)
 *   created, creatorId  when and by whom the visit was created
 *   assigneeId          the assignee now (accountId or null)
 *   assignableStatuses  status ids before the trip (the visit starts in one)
 *
 * Returns { accountId, at, by }: at is Jira's time of the change, by the
 * accountId of who made it (null if Jira recorded no one).
 */
export function currentAssignment({ histories = [], created, creatorId = null, assigneeId = null, assignableStatuses }) {
  const ordered = oldestFirst(histories);
  const allowed = new Set(assignableStatuses.map(String));

  // No history entry records the assignee a visit was created with: it is
  // the "from" of the first change, or the assignee now if there was none.
  const firstChange = ordered.map(assigneeItem).find(Boolean);
  const initial = firstChange ? firstChange.from : assigneeId;
  let assignment = initial ? { accountId: initial, at: created, by: creatorId } : null;

  let beforeTrip = true;
  for (const history of ordered) {
    const assignee = assigneeItem(history);
    if (beforeTrip && assignee) {
      assignment = assignee.to ? { accountId: assignee.to, at: history.created, by: history.author?.accountId ?? null } : null;
    }
    const status = statusItem(history);
    if (status && !allowed.has(String(status.to))) beforeTrip = false;
  }

  return assignment;
}

/**
 * The assignee to put back on a visit past Start trip (or cancelled), or
 * undefined when there is nothing to do. The visit keeps the technician
 * it had when it left Open/Assigned: `assignment` from currentAssignment.
 * Returns an accountId, or null to clear an assignee added to a visit
 * that had none.
 */
export function assigneeToRestore({ statusId, assignableStatuses, assigneeId = null, assignment }) {
  if (assignableStatuses.map(String).includes(String(statusId))) return undefined;
  const locked = assignment?.accountId ?? null;
  return (assigneeId ?? null) === locked ? undefined : locked;
}

const minuteOf = (value) => {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? Math.floor(ms / 60000) : null;
};
const accountIdOf = (user) => user?.accountId ?? null;

/**
 * The writes that bring Technician Assigned At and Dispatched By in line
 * with `assignment` (from currentAssignment): {} when they already agree.
 * Times are compared to the minute, as Jira stores them.
 */
export function assignmentFields(space, assignment, fields) {
  const f = space.fields;
  const atMs = Date.parse(assignment?.at ?? '');
  const at = Number.isFinite(atMs) ? jiraDateTime(atMs) : null;
  const by = assignment?.by ? { accountId: assignment.by } : null;

  const writes = {};
  if (minuteOf(fields[f.technicianAssignedAt]) !== minuteOf(at)) writes[f.technicianAssignedAt] = at;
  if (accountIdOf(fields[f.dispatchedBy]) !== accountIdOf(by)) writes[f.dispatchedBy] = by;
  return writes;
}
