// Forge side of the Field Trip workflow validator: the real dependencies
// (Jira, Forms API, storage) handed to lib/workflow-validator.js. Kept apart
// so the tests never import @forge/api or @forge/kvs.

import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { requestJiraWithDeadline, withRequestBudget } from './lib/request.js';
import { APP_ACCOUNT_KEY, captureKey, visitFieldsToRead, visitSettingsKey } from './field-visit-config.js';
import { createWorkflowValidator } from './lib/workflow-validator.js';

// Built once per function instance: the configured spaces don't change
// between deploys.
const FIELDS = visitFieldsToRead().join(',');

/** Throws with the status code when Jira answers with an error. */
async function readJson(response, what) {
  if (!response.ok) throw new Error(`${what} returned HTTP ${response.status}`);
  return response.json();
}

/**
 * Reads the issue as the app. The app user is in the space's
 * atlassian-addons-project-access role, so it can browse every visit
 * whoever runs the transition.
 */
async function getIssue(issueKey) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${issueKey}?fields=${FIELDS}`, {
    headers: { Accept: 'application/json' },
  });
  return readJson(response, 'Reading the issue');
}

/** The single-use capture record the web trigger wrote, or null. */
async function getCapture(issueKey, action) {
  return (await kvs.get(captureKey(issueKey, action))) ?? null;
}

/** Thresholds ops saved for the space, or null. */
async function getSettings(projectId) {
  return (await kvs.get(visitSettingsKey(projectId))) ?? null;
}

// The app's accountId never changes: looked up once, kept in memory for
// this instance and in storage for the next.
let appAccountId = null;

/**
 * The accountId Jira uses for this app when it acts as the app. Start trip
 * and End trip are only genuine when run by this account (from the web
 * trigger).
 */
async function getAppAccountId() {
  if (appAccountId) return appAccountId;

  const stored = await kvs.get(APP_ACCOUNT_KEY);
  if (stored) {
    appAccountId = stored;
    return stored;
  }

  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/myself`, {
    headers: { Accept: 'application/json' },
  });
  const me = await readJson(response, 'Reading the app account');
  if (!me.accountId) throw new Error('The app account has no accountId');

  await kvs.set(APP_ACCOUNT_KEY, me.accountId);
  appAccountId = me.accountId;
  return appAccountId;
}

/**
 * Forms on the issue, from the Jira Forms REST API
 * (GET /forms/issue/{key}/form → [{ id, name, submitted, lock, internal, … }]).
 * The API still needs the experimental opt-in header.
 */
async function getForms(issueKey) {
  const response = await requestJiraWithDeadline(api.asApp(), route`/forms/issue/${issueKey}/form`, {
    headers: { Accept: 'application/json', 'X-ExperimentalApi': 'opt-in' },
  });
  // An issue with no forms can answer 404: that just means "no checklist".
  if (response.status === 404) return [];
  return readJson(response, 'Reading the forms');
}

const log = {
  info: (message, data) => console.log(message, JSON.stringify(data)),
  warn: (message, data) => console.warn(message, JSON.stringify(data)),
  error: (message, data) => console.error(message, JSON.stringify(data)),
};

const validate = createWorkflowValidator({
  getIssue,
  getCapture,
  getSettings,
  getAppAccountId,
  getForms,
  now: () => Date.now(),
  log,
});

/** Forge entry point (manifest: function `workflow-validator-fn`). */
export const validateVisit = (event) => withRequestBudget(() => validate(event), { timeoutMs: 20000 });
