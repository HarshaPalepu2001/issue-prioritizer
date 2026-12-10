// Jira REST calls made as the Forge app (`asApp()`): reading tickets for the
// dispatcher view and for the technicians' job cache, from every configured
// space (src/spaces.js). These are reads only; trip writes are in
// visit-jira.js.
//
// Everything a technician changes (status, notes) is written with the
// technician's own Atlassian sign-in instead, see user-jira.js, so Jira
// records the technician as the author.

import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { DESCRIPTION_MAX_CHARS, MAX_TICKETS } from './config.js';
import { SPACES, spaceByKey } from './spaces.js';
import { openJobsJql, spaceTicketsJql, ticketFields, toTicket } from './lib/tickets.js';

// Built once per function instance: spaces only change with a deploy.
const TICKET_FIELDS = ticketFields(SPACES);

/** Throw a readable error when Jira answers with a non-2xx status. */
export async function ensureOk(response, action) {
  if (response.ok) return;

  const body = await response.text();
  const error = new Error(`${action} failed: Jira returned ${response.status}`);
  error.status = response.status;
  error.details = body;
  throw error;
}

const ticketOf = (issue) => toTicket(issue, SPACES, DESCRIPTION_MAX_CHARS);

/** Run a JQL search as the app and return tickets of configured spaces. */
async function searchTickets(jql, action) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, maxResults: MAX_TICKETS, fields: TICKET_FIELDS })
  });

  await ensureOk(response, action);

  const data = await response.json();
  return (data.issues || []).map(ticketOf).filter(Boolean);
}

/**
 * Tickets with a customer address in one space (by project key; DIST when
 * none is given). `openOnly: true` skips tickets whose status is in the
 * "Done" category. Returns [] for a project that is not a configured space.
 */
export async function getTickets({ projectKey = 'DIST', openOnly = false } = {}) {
  const space = spaceByKey(projectKey);
  if (!space) return [];
  return searchTickets(spaceTicketsJql(space, { openOnly }), 'Searching tickets');
}

/**
 * Load one issue as the app. Returns the ticket, or null when it does not
 * exist or is not in a configured space.
 */
export async function getProjectIssue(issueKey) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}?fields=${TICKET_FIELDS.join(',')}`, {
      headers: { Accept: 'application/json' }
    });

  if (response.status === 404) return null;
  await ensureOk(response, `Loading ${issueKey}`);

  return ticketOf(await response.json());
}

/**
 * Open tickets with an address in any configured space, assigned to one
 * technician. Used to (re)build that technician's job list.
 */
export async function getOpenJobsFor(accountId) {
  const jql = openJobsJql(accountId, SPACES);
  return jql ? searchTickets(jql, 'Searching assigned jobs') : [];
}
