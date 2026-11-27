// Jira REST calls made as the Forge app (`asApp()`): reading tickets for the
// dispatcher view and for the technicians' job cache. These are reads only.
//
// Everything a technician changes (status, notes, arrival) is written with
// the technician's own Atlassian sign-in instead, see user-jira.js, so Jira
// records the technician as the author.

import api, { route } from '@forge/api';
import { ADDRESS_FIELD_ID, MAX_TICKETS, PROJECT_KEY } from './config.js';
import { extractAddressText } from './lib/address.js';

// Fields we need for each ticket.
const TICKET_FIELDS = [
  'summary',
  'priority',
  'status',
  'resolution',
  'assignee',
  'created',
  'duedate',
  ADDRESS_FIELD_ID
];

/** Throw a readable error when Jira answers with a non-2xx status. */
async function ensureOk(response, action) {
  if (response.ok) return;

  const body = await response.text();
  const error = new Error(`${action} failed: Jira returned ${response.status}`);
  error.status = response.status;
  error.details = body;
  throw error;
}

/** Turn a Jira issue into the small shape the UIs use. */
function toTicket(issue) {
  const fields = issue.fields || {};

  return {
    id: issue.id,
    key: issue.key,
    summary: fields.summary || 'No summary',
    address: extractAddressText(fields[ADDRESS_FIELD_ID]),
    priority: fields.priority?.name || 'Unassigned',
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
    created: fields.created || null,
    dueDate: fields.duedate || null
  };
}

/**
 * Fetch tickets in PROJECT_KEY that have a customer address.
 * `openOnly: true` skips tickets whose status is in the "Done" category,
 * which is what technicians need; the queue page shows everything.
 */
export async function getTickets({ openOnly = false } = {}) {
  const clauses = [`project = ${PROJECT_KEY}`, `${ADDRESS_FIELD_ID} IS NOT EMPTY`];

  if (openOnly) {
    clauses.push('statusCategory != Done');
  }

  const jql = `${clauses.join(' AND ')} ORDER BY created DESC`;

  const response = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ jql, maxResults: MAX_TICKETS, fields: TICKET_FIELDS })
  });

  await ensureOk(response, 'Searching tickets');

  const data = await response.json();
  return (data.issues || []).map(toTicket);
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
    `AND ${ADDRESS_FIELD_ID} IS NOT EMPTY ORDER BY created ASC`;

  const response = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, maxResults: MAX_TICKETS, fields: TICKET_FIELDS })
  });

  await ensureOk(response, 'Searching assigned jobs');

  const data = await response.json();
  return (data.issues || []).map(toTicket);
}
