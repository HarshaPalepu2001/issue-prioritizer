// Jira REST calls made as the Forge app (`asApp()`): reading tickets for the
// dispatcher view and for the technicians' job cache, from every configured
// space (this site's settings, passed in as `spaces`). These are reads only; trip writes are in
// visit-jira.js.
//
// Everything a technician changes (status, notes) is written with the
// technician's own Atlassian sign-in instead, see user-jira.js, so Jira
// records the technician as the author.

import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { DESCRIPTION_MAX_CHARS, MAX_TICKETS } from './config.js';
import { spaceByKey } from './spaces.js';
import { openJobsJql, spaceTicketsJql, ticketFields, toTicket } from './lib/tickets.js';

/** Throw a readable error when Jira answers with a non-2xx status. */
export async function ensureOk(response, action) {
  if (response.ok) return;

  const body = await response.text();
  const error = new Error(`${action} failed: Jira returned ${response.status}`);
  error.status = response.status;
  error.details = body;
  throw error;
}

/** Run a JQL search as the app and return tickets of configured spaces. */
async function searchTickets(jql, action, spaces) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, maxResults: MAX_TICKETS, fields: ticketFields(spaces) })
  });

  await ensureOk(response, action);

  const data = await response.json();
  return (data.issues || []).map((issue) => toTicket(issue, spaces, DESCRIPTION_MAX_CHARS)).filter(Boolean);
}

/**
 * Tickets with a customer address in one space (by project key).
 * `openOnly: true` skips tickets whose status is in the "Done" category.
 * Returns [] for a project that is not a configured space.
 */
export async function getTickets({ projectKey, openOnly = false }, spaces) {
  const space = spaceByKey(projectKey, spaces);
  if (!space) return [];
  return searchTickets(spaceTicketsJql(space, { openOnly }), 'Searching tickets', spaces);
}

/**
 * Load one issue as the app. Returns the ticket, or null when it does not
 * exist or is not in a configured space.
 */
export async function getProjectIssue(issueKey, spaces) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}?fields=${ticketFields(spaces).join(',')}`, {
      headers: { Accept: 'application/json' }
    });

  if (response.status === 404) return null;
  await ensureOk(response, `Loading ${issueKey}`);

  return toTicket(await response.json(), spaces, DESCRIPTION_MAX_CHARS);
}

/**
 * Open tickets with an address in any configured space, assigned to one
 * technician. Used to (re)build that technician's job list.
 */
export async function getOpenJobsFor(accountId, spaces) {
  const jql = openJobsJql(accountId, spaces);
  return jql ? searchTickets(jql, 'Searching assigned jobs', spaces) : [];
}
