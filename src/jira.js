// Jira REST calls made as the Forge app (`asApp()`): reading tickets for the
// dispatcher view and for the technicians' job cache. These are reads only.
//
// Everything a technician changes (status, notes, arrival) is written with
// the technician's own Atlassian sign-in instead, see user-jira.js, so Jira
// records the technician as the author.

import api, { route } from '@forge/api';
import {
  ADDRESS_FIELD_ID,
  DESCRIPTION_MAX_CHARS,
  MAX_TICKETS,
  PROJECT_KEY,
  SLA_FIELDS,
  URGENCY_FIELD_ID
} from './config.js';
import { extractAddressText } from './lib/address.js';
import { adfToText } from './lib/adf.js';
import { summarizeSla } from './lib/sla.js';

// Fields we need for each ticket: everything the technician sees about a
// field visit, plus what the dispatcher view uses.
const TICKET_FIELDS = [
  'summary',
  'description',
  'priority',
  'status',
  'resolution',
  'assignee',
  'reporter',
  'issuetype',
  'created',
  'duedate',
  ADDRESS_FIELD_ID,
  URGENCY_FIELD_ID,
  ...SLA_FIELDS.map((field) => field.id)
].filter(Boolean);

/**
 * JQL name for a custom field: `cf[13631]` for `customfield_13631`. JQL does
 * not accept the `customfield_` form.
 */
function jqlField(fieldId) {
  const match = /^customfield_(\d+)$/.exec(fieldId);
  if (!match) throw new Error(`Unexpected custom field id: ${fieldId}`);
  return `cf[${match[1]}]`;
}

const HAS_ADDRESS = `${jqlField(ADDRESS_FIELD_ID)} IS NOT EMPTY`;

/** Throw a readable error when Jira answers with a non-2xx status. */
async function ensureOk(response, action) {
  if (response.ok) return;

  const body = await response.text();
  const error = new Error(`${action} failed: Jira returned ${response.status}`);
  error.status = response.status;
  error.details = body;
  throw error;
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

/** Turn a Jira issue into the small shape the UIs use. */
function toTicket(issue) {
  const fields = issue.fields || {};

  return {
    id: issue.id,
    key: issue.key,
    summary: fields.summary || 'No summary',
    description: adfToText(fields.description, DESCRIPTION_MAX_CHARS),
    address: extractAddressText(fields[ADDRESS_FIELD_ID]),
    priority: fields.priority?.name || 'Unassigned',
    urgency: URGENCY_FIELD_ID ? selectValue(fields[URGENCY_FIELD_ID]) : null,
    requestType: fields.issuetype?.name || null,
    status: fields.status?.name || 'Unknown',
    statusCategory: fields.status?.statusCategory?.key || null,
    resolution: fields.resolution?.name || null,
    isResolved: Boolean(fields.resolution),
    assignee: fields.assignee
      ? {
          accountId: fields.assignee.accountId,
          displayName: fields.assignee.displayName
        }
      : null,
    customer: toCustomer(fields.reporter),
    slas: SLA_FIELDS.map((field) => summarizeSla(fields[field.id], field.name)).filter(Boolean),
    created: fields.created || null,
    dueDate: fields.duedate || null
  };
}

/** Run a JQL search as the app and return tickets. */
async function searchTickets(jql, action) {
  const response = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ jql, maxResults: MAX_TICKETS, fields: TICKET_FIELDS })
  });

  await ensureOk(response, action);

  const data = await response.json();
  return (data.issues || []).map(toTicket);
}

/**
 * Fetch tickets in PROJECT_KEY that have a customer address.
 * `openOnly: true` skips tickets whose status is in the "Done" category,
 * which is what technicians need; the queue page shows everything.
 */
export async function getTickets({ openOnly = false } = {}) {
  const clauses = [`project = ${PROJECT_KEY}`, HAS_ADDRESS];

  if (openOnly) {
    clauses.push('statusCategory != Done');
  }

  return searchTickets(`${clauses.join(' AND ')} ORDER BY created DESC`, 'Searching tickets');
}

/**
 * Load one issue as the app. Returns the ticket, or null when it does not
 * exist or is not in PROJECT_KEY.
 */
export async function getProjectIssue(issueKey) {
  const response = await api
    .asApp()
    .requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=project,${TICKET_FIELDS.join(',')}`,
      { headers: { Accept: 'application/json' } }
    );

  if (response.status === 404) return null;
  await ensureOk(response, `Loading ${issueKey}`);

  const issue = await response.json();

  if (issue.fields?.project?.key !== PROJECT_KEY) {
    return null;
  }

  return toTicket(issue);
}

/**
 * Open tickets in PROJECT_KEY with an address, assigned to one technician.
 * Used to (re)build that technician's job list.
 */
export async function getOpenJobsFor(accountId) {
  // Account ids only contain letters, digits, ':' and '-'.
  if (!/^[A-Za-z0-9:-]+$/.test(accountId)) {
    throw new Error('Unexpected account id format.');
  }

  const jql =
    `project = ${PROJECT_KEY} AND assignee = "${accountId}" AND statusCategory != Done ` +
    `AND ${HAS_ADDRESS} ORDER BY created ASC`;

  return searchTickets(jql, 'Searching assigned jobs');
}
