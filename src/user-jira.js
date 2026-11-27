// Jira calls made AS THE TECHNICIAN, with their own "Sign in with Atlassian"
// token. Jira applies the technician's own permissions and records them as
// the author in the issue history, so the audit trail is native Jira.

import api from '@forge/api';
import { getUserAccessToken } from './atlassian-auth.js';
import { jiraApiBase } from './lib/oauth.js';

/** Thrown when the technician's Atlassian sign-in has expired or was revoked. */
export class NeedsSignInError extends Error {
  constructor() {
    super('Atlassian sign-in expired.');
    this.needsSignIn = true;
  }
}

async function userJira(session, path, { method = 'GET', body } = {}) {
  const accessToken = await getUserAccessToken(session.accountId);
  if (!accessToken) throw new NeedsSignInError();

  const response = await api.fetch(`${jiraApiBase(session.cloudId)}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });

  if (response.status === 401) throw new NeedsSignInError();

  if (!response.ok) {
    const error = new Error(`${method} ${path} failed: Jira returned ${response.status}`);
    error.status = response.status;
    error.details = await response.text();
    throw error;
  }

  return response.status === 204 ? null : response.json();
}

const issuePath = (issueKey) => `/rest/api/3/issue/${encodeURIComponent(issueKey)}`;

/**
 * JSM decides whether the customer sees a comment with the
 * `sd.public.comment` property. Notes are internal unless chosen otherwise.
 */
function visibilityProperty(visibleToCustomer) {
  return { key: 'sd.public.comment', value: { internal: !visibleToCustomer } };
}

/** Statuses this technician can move the issue to right now. */
export async function getTransitions(session, issueKey) {
  const data = await userJira(session, `${issuePath(issueKey)}/transitions`);

  return (data.transitions || []).map((transition) => ({
    id: transition.id,
    name: transition.name,
    toStatus: transition.to?.name || transition.name,
    // 'new' (To Do), 'indeterminate' (In Progress) or 'done'.
    toCategory: transition.to?.statusCategory?.key || null
  }));
}

/** Move the issue, optionally adding a comment in the same request. */
export async function transitionIssue(session, issueKey, transitionId, commentAdf, visibleToCustomer) {
  const body = { transition: { id: transitionId } };

  if (commentAdf) {
    body.update = {
      comment: [{ add: { body: commentAdf, properties: [visibilityProperty(visibleToCustomer)] } }]
    };
  }

  await userJira(session, `${issuePath(issueKey)}/transitions`, { method: 'POST', body });
}

/** Add a comment to the issue. */
export async function addComment(session, issueKey, commentAdf, visibleToCustomer) {
  await userJira(session, `${issuePath(issueKey)}/comment`, {
    method: 'POST',
    body: { body: commentAdf, properties: [visibilityProperty(visibleToCustomer)] }
  });
}
