// Turning Jira issues from any configured space (src/spaces.js) into the
// small ticket shape the dispatcher view and the technician app use, and
// building the searches for them. One search covers every space, so the
// cost stays one Jira call whatever the number of spaces.
//
// No Forge imports: unit tested with plain Node.

import { allSpaces, spaceById } from '../spaces.js';
import { extractAddressText } from './address.js';
import { adfToText } from './adf.js';
import { summarizeSla } from './sla.js';
import { parseCoordinates } from './coordinates.js';

// Fields every ticket needs whatever its space.
const COMMON_FIELDS = [
  'summary', 'description', 'priority', 'status', 'resolution', 'assignee',
  'reporter', 'issuetype', 'created', 'duedate', 'project'
];

// Visit fields the technician app needs (the rest are only for the rules).
const VISIT_TICKET_FIELDS = ['siteCoordinates', 'tripStartedAt'];

/**
 * Every field to ask Jira for: the common ones plus each space's address,
 * urgency, SLA and visit fields, without duplicates. Jira ignores a field id
 * that does not exist in an issue's project, so one list serves all spaces.
 */
export function ticketFields(spaces) {
  const ids = new Set(COMMON_FIELDS);

  for (const space of allSpaces(spaces)) {
    ids.add(space.addressField);
    if (space.urgencyField) ids.add(space.urgencyField);
    for (const sla of space.slaFields) ids.add(sla.id);
    for (const name of VISIT_TICKET_FIELDS) {
      if (space.visit?.fields[name]) ids.add(space.visit.fields[name]);
    }
  }

  return [...ids];
}

/**
 * JQL name for a custom field: `cf[13631]` for `customfield_13631`. JQL does
 * not accept the `customfield_` form.
 */
export function jqlField(fieldId) {
  const match = /^customfield_(\d+)$/.exec(fieldId);
  if (!match) throw new Error(`Unexpected custom field id: ${fieldId}`);
  return `cf[${match[1]}]`;
}

/**
 * "Has a customer address" for every space, by project id (ids survive a
 * project key rename): `(project = 11920 AND cf[13631] IS NOT EMPTY) OR …`.
 * Returns null when no space is configured.
 */
export function hasAddressJql(spaces) {
  const clauses = allSpaces(spaces).map(
    (space) => `(project = ${Number(space.id)} AND ${jqlField(space.addressField)} IS NOT EMPTY)`
  );
  return clauses.length > 0 ? `(${clauses.join(' OR ')})` : null;
}

// Account ids only contain letters, digits, ':' and '-'.
const ACCOUNT_ID = /^[A-Za-z0-9:-]+$/;

/** JQL for one technician's open jobs in every space. */
export function openJobsJql(accountId, spaces) {
  if (!ACCOUNT_ID.test(accountId || '')) throw new Error('Unexpected account id format.');
  const clauses = allSpaces(spaces).map((space) => {
    const parts = [`project = ${Number(space.id)}`, `${jqlField(space.addressField)} IS NOT EMPTY`];
    const doneIds = jobDoneStatusIds(space);
    if (doneIds.length) parts.push(`status NOT IN (${doneIds.join(', ')})`);
    return `(${parts.join(' AND ')})`;
  });
  if (!clauses.length) return null;
  return `(${clauses.join(' OR ')}) AND assignee = "${accountId}" AND statusCategory != Done ORDER BY created ASC`;
}

/** Status ids where a space's jobs are over for the technician (numbers only). */
function jobDoneStatusIds(space) {
  return (space?.visit?.jobDoneStatuses || []).map(String).filter((id) => /^\d+$/.test(id));
}

/**
 * True when a ticket belongs on its assignee's job list: assigned, with an
 * address, not done, and not at a status where its space says the
 * technician's job is over (a field visit at Visit Complete).
 */
export function isOpenJob(ticket, spaces) {
  return Boolean(ticket?.assignee?.accountId) && isOpenTicket(ticket, spaces);
}

/** True when a ticket is in a space set up for field visits (a plain job is not). */
export function isFieldVisit(ticket, spaces) {
  return Boolean(spaceById(ticket?.projectId, spaces)?.visit);
}

/**
 * True when a field visit's site is kept located (Site Coordinates from its
 * address): a ticket of a space with field visits, with an address, and not
 * over by the same rule as isOpenJob. Unlike isOpenJob it needs no assignee:
 * the site is located from creation on, before anyone is assigned.
 */
export function isOpenVisit(ticket, spaces) {
  return isFieldVisit(ticket, spaces) && isOpenTicket(ticket, spaces);
}

/** With an address, not done, and not at a status where its space's jobs are over. */
function isOpenTicket(ticket, spaces) {
  if (!ticket?.address || ticket.statusCategory === 'done') return false;
  return !jobDoneStatusIds(spaceById(ticket.projectId, spaces)).includes(String(ticket.statusId));
}

/** JQL for the dispatcher view: one space's tickets with an address. */
export function spaceTicketsJql(space, { openOnly = false } = {}) {
  const clauses = [`project = ${Number(space.id)}`, `${jqlField(space.addressField)} IS NOT EMPTY`];
  if (openOnly) clauses.push('statusCategory != Done');
  return `${clauses.join(' AND ')} ORDER BY created DESC`;
}

/** The chosen option of a single-select field, e.g. "High", or null. */
function selectValue(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return typeof value.value === 'string' ? value.value : null;
}

/** The person who raised the request (in JSM, the customer). */
function toCustomer(reporter) {
  if (!reporter) return null;

  return {
    displayName: reporter.displayName || 'Customer',
    // Only present when the customer's profile visibility allows it.
    email: reporter.emailAddress || null
  };
}

/**
 * Turn a Jira issue into the small shape the UIs use, or null when its
 * project is not a configured space.
 */
export function toTicket(issue, spaces, descriptionMaxChars) {
  const fields = issue?.fields || {};
  const space = spaceById(fields.project?.id, spaces);
  if (!space) return null;

  const visitFields = space.visit?.fields;

  return {
    // As text: the visit's records are stored under it, and it outlives a
    // move or a project key change (the issue key does not).
    id: issue.id == null ? null : String(issue.id),
    key: issue.key,
    projectId: space.id,
    space: space.key,
    // The space's country (Set up): the address lookup tries it first.
    country: space.country ?? null,
    summary: fields.summary || 'No summary',
    description: adfToText(fields.description, descriptionMaxChars),
    address: extractAddressText(fields[space.addressField]),
    priority: fields.priority?.name || 'Unassigned',
    urgency: space.urgencyField ? selectValue(fields[space.urgencyField]) : null,
    requestType: fields.issuetype?.name || null,
    status: fields.status?.name || 'Unknown',
    statusId: fields.status?.id ? String(fields.status.id) : null,
    statusCategory: fields.status?.statusCategory?.key || null,
    resolution: fields.resolution?.name || null,
    isResolved: Boolean(fields.resolution),
    assignee: fields.assignee
      ? { accountId: fields.assignee.accountId, displayName: fields.assignee.displayName }
      : null,
    customer: toCustomer(fields.reporter),
    slas: space.slaFields.map((sla) => summarizeSla(fields[sla.id], sla.name)).filter(Boolean),
    // Never changes in Jira: decides which rules a visit is under.
    created: fields.created || null,
    dueDate: fields.duedate || null,
    // Field visit spaces only: the site point the 50 m rule measures to
    // (what the Navigate button and End trip must use), and the raw text so
    // the app can tell its own value from one a person set.
    siteCoordinates: visitFields ? parseCoordinates(fields[visitFields.siteCoordinates]) : null,
    siteCoordinatesText: visitFields ? fields[visitFields.siteCoordinates] ?? null : null,
    tripStartedAt: visitFields ? fields[visitFields.tripStartedAt] ?? null : null
  };
}
