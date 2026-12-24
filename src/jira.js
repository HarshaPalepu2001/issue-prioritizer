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
import { spaceById, spaceByKey } from './spaces.js';
import { visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { openJobsJql, spaceTicketsJql, ticketFields, toTicket } from './lib/tickets.js';
import { extractAddressText } from './lib/address.js';
import { hasDeparted, pinIsOpen } from './lib/address-lock.js';
import { changesOf, fieldText } from './lib/pin-publish.js';
import { latestAddressEdit } from './lib/visit-destination.js';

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

/** Every history entry of an issue, oldest first (Jira pages them, 100 at a time). */
async function readHistories(issueId) {
  const histories = [];
  for (;;) {
    const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueId}/changelog?startAt=${histories.length}&maxResults=100`, {
      headers: { Accept: 'application/json' }
    });
    await ensureOk(response, `Reading the history of visit ${issueId}`);
    const page = await response.json();
    histories.push(...(page.values || []));
    if (page.isLast !== false || !page.values?.length) return histories;
  }
}

/**
 * What Jira says now about where a visit is, and since which edit:
 *   { issueId, key, created, spaceCountry, isOpen,
 *     address, addressField, revision, revisedAt, editId,
 *     siteField, coordinates, changes, statusId, assigneeId }
 * The second line is the address with the edit that made it so
 * (lib/visit-destination.js latestAddressEdit); the third Site Coordinates
 * as it stands, null when empty, with everyone who changed it, newest first
 * (lib/pin-publish.js changesOf). `isOpen`: Start trip has not happened, so
 * the pin may change. Null when the issue is gone or is no field visit any
 * more. `issueId` is the issue's id, which a key change does not touch.
 *
 * Cost: one Jira read, the issue with its latest changes. Only a visit with
 * more changes than Jira sends along and missing field history costs one
 * more read per 100 changes.
 */
export async function readVisitPin(issueId, spaces) {
  const visitSpaces = visitSpacesFrom(spaces);
  const pinFields = [...new Set(Object.values(visitSpaces).flatMap((space) => [space.addressField, space.fields.siteCoordinates, space.fields.tripStartedAt]).filter(Boolean))];
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueId}?fields=${['created', 'project', 'status', 'assignee', ...pinFields].join(',')}&expand=changelog`, {
    headers: { Accept: 'application/json' }
  });
  if (response.status === 404) return null;
  await ensureOk(response, `Loading visit ${issueId}`);

  const { key, fields = {}, changelog } = await response.json();
  const space = visitSpaceFor(fields.project?.id, visitSpaces);
  if (!space) return null;
  if (!Array.isArray(changelog?.histories)) throw new Error('Jira sent the visit without its history.');

  const { addressField } = space;
  const siteField = space.fields.siteCoordinates;
  const created = fields.created ?? null;
  // The latest coordinate edit can predate many address changes.
  let { histories } = changelog;
  let edit = latestAddressEdit({ histories, addressField, created });
  if (changelog.total > histories.length && (!edit.isInHistory || !changesOf(histories, siteField).length)) {
    histories = await readHistories(issueId);
    edit = latestAddressEdit({ histories, addressField, created });
  }
  const { revision, revisedAt, editId } = edit;
  const coordinates = fieldText(fields[siteField]);
  const changes = changesOf(histories, siteField);
  // A cloned issue can have a human creator and copied coordinates.
  // Only a real field edit in this issue's history establishes ownership.
  const isOpen = pinIsOpen({
    created, statusId: fields.status?.id, statusCategory: fields.status?.statusCategory?.key, tripStartedAt: fields[space.fields.tripStartedAt]
  }, space) && !hasDeparted(histories, space);
  return {
    issueId, key, created,
    spaceCountry: spaceById(space.id, spaces).country ?? null,
    isOpen,
    address: extractAddressText(fields[addressField]), addressField, revision, revisedAt, editId,
    siteField, coordinates, changes,
    statusId: fields.status?.id == null ? null : String(fields.status.id), assigneeId: fields.assignee?.accountId ?? null
  };
}

/**
 * Open tickets with an address in any configured space, assigned to one
 * technician. Used to (re)build that technician's job list.
 */
export async function getOpenJobsFor(accountId, spaces) {
  const jql = openJobsJql(accountId, spaces);
  return jql ? searchTickets(jql, 'Searching assigned jobs', spaces) : [];
}
