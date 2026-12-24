// Jira calls made AS THE TECHNICIAN, with their own "Sign in with Atlassian"
// token. Jira applies the technician's own permissions and records them as
// the author in the issue history, so the audit trail is native Jira.

import api from '@forge/api';
import { getUserAccessToken } from './atlassian-auth.js';
import { jiraApiBase } from './lib/oauth.js';
import { requestWithDeadline } from './lib/request.js';

/** Thrown when the technician's Atlassian sign-in has expired or was revoked. */
export class NeedsSignInError extends Error {
  constructor() {
    super('Atlassian sign-in expired.');
    this.needsSignIn = true;
  }
}

async function userJira(session, path, { method = 'GET', body, rawBody, headers = {} } = {}) {
  const accessToken = await getUserAccessToken(session.accountId);
  if (!accessToken) throw new NeedsSignInError();

  const response = await requestWithDeadline(api.fetch.bind(api), `${jiraApiBase(session.cloudId)}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: rawBody ?? (body ? JSON.stringify(body) : undefined)
  });

  if (response.status === 401) throw new NeedsSignInError();

  if (!response.ok) {
    const error = new Error(`${method} ${path} failed: Jira returned ${response.status}`);
    error.status = response.status;
    error.details = await response.text();
    throw error;
  }

  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

const issuePath = (issueKey) => `/rest/api/3/issue/${encodeURIComponent(issueKey)}`;

/**
 * Store `value` as the user property `propertyKey` on the technician's own
 * Jira profile (their own record needs no admin rights; write:jira-work).
 */
export async function setUserProperty(session, propertyKey, value) {
  const path = `/rest/api/3/user/properties/${encodeURIComponent(propertyKey)}?accountId=${encodeURIComponent(session.accountId)}`;
  return userJira(session, path, { method: 'PUT', body: value });
}

/**
 * JSM decides whether the customer sees a comment with the
 * `sd.public.comment` property. Notes are internal unless chosen otherwise.
 */
function visibilityProperty(visibleToCustomer) {
  return { key: 'sd.public.comment', value: { internal: !visibleToCustomer } };
}

/**
 * Statuses this technician can move the issue to right now, each with the
 * fields of its transition screen (raw from Jira; see
 * lib/transition-screen.js).
 */
export async function getTransitions(session, issueKey) {
  const data = await userJira(session, `${issuePath(issueKey)}/transitions?expand=transitions.fields`);

  return (data.transitions || []).map((transition) => ({
    id: transition.id,
    name: transition.name,
    toStatus: transition.to?.name || transition.name,
    toStatusId: transition.to?.id ? String(transition.to.id) : null,
    // 'new' (To Do), 'indeterminate' (In Progress) or 'done'.
    toCategory: transition.to?.statusCategory?.key || null,
    hasScreen: transition.hasScreen === true,
    fields: transition.fields || {}
  }));
}

/** The issue's id and some of its fields, as the technician sees them: { id, fields }. */
export async function getIssue(session, issueKey, fieldIds) {
  const data = await userJira(session, `${issuePath(issueKey)}?fields=${encodeURIComponent(fieldIds.join(','))}`);
  return { id: String(data.id ?? ''), fields: data.fields || {} };
}

/** getIssue, the fields only. */
export async function getIssueFields(session, issueKey, fieldIds) {
  return (await getIssue(session, issueKey, fieldIds)).fields;
}

/**
 * Move the issue, optionally adding a comment and setting the transition
 * screen's fields in the same request.
 */
export async function transitionIssue(session, issueKey, transitionId, commentAdf, visibleToCustomer, fields = null) {
  const body = { transition: { id: transitionId } };
  if (fields && Object.keys(fields).length) body.fields = fields;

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

/**
 * Attach one file to the issue as the technician, so Jira records them as
 * its author (the Complete visit check counts the assignee's photos).
 * Returns { id, filename, mimeType, created }.
 */
export async function uploadAttachment(session, issueKey, { filename, contentType, bytes }) {
  const boundary = `----fieldtrip${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const safeName = filename.replace(/["\r\n\\]/g, '_');
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);

  const data = await userJira(session, `${issuePath(issueKey)}/attachments`, {
    method: 'POST',
    rawBody: Buffer.concat([head, bytes, tail]),
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      // Jira refuses multipart uploads without this (XSRF check).
      'X-Atlassian-Token': 'no-check'
    }
  });
  const file = Array.isArray(data) ? data[0] : data;
  return {
    id: file?.id ? String(file.id) : null,
    filename: file?.filename || filename,
    mimeType: file?.mimeType || contentType,
    created: file?.created || null
  };
}

// ── Jira forms (JSM Forms REST API), as the technician ─────────────────────
// https://developer.atlassian.com/cloud/forms/rest/ (read:jira-work,
// write:jira-work). The experimental header is harmless where it is no
// longer needed and required where it still is.

const FORMS_HEADERS = { 'X-ExperimentalApi': 'opt-in' };
const formsPath = (issueKey) => `/forms/issue/${encodeURIComponent(issueKey)}/form`;

/** Forms on the issue: [{ id, name, submitted, lock, internal, … }]. */
export async function listIssueForms(session, issueKey) {
  try {
    return (await userJira(session, formsPath(issueKey), { headers: FORMS_HEADERS })) || [];
  } catch (error) {
    if (error.status === 404) return [];
    throw error;
  }
}

/** Form templates of a project: [{ id, name, … }]. */
export async function listProjectFormTemplates(session, projectIdOrKey) {
  try {
    return (await userJira(session, `/forms/project/${encodeURIComponent(projectIdOrKey)}/form`, { headers: FORMS_HEADERS })) || [];
  } catch (error) {
    if (error.status === 404) return [];
    throw error;
  }
}

/** One form with its design and answers ({ id, design, state }). */
export async function getIssueForm(session, issueKey, formId) {
  return userJira(session, `${formsPath(issueKey)}/${encodeURIComponent(formId)}`, { headers: FORMS_HEADERS });
}

/** Attach a form template to the issue. Returns the new form ({ id, … }). */
export async function addIssueForm(session, issueKey, templateId) {
  return userJira(session, formsPath(issueKey), {
    method: 'POST',
    body: { formTemplate: { id: templateId } },
    headers: FORMS_HEADERS
  });
}

/** Save answers on a form, then submit it when asked. */
export async function saveIssueForm(session, issueKey, formId, answers, submit) {
  const path = `${formsPath(issueKey)}/${encodeURIComponent(formId)}`;
  await userJira(session, path, { method: 'PUT', body: { answers }, headers: FORMS_HEADERS });
  if (submit) await userJira(session, `${path}/action/submit`, { method: 'PUT', headers: FORMS_HEADERS });
}
