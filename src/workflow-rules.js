// What each transition's validators ask for (required fields, forms
// submitted, this app's check), read from the issue's workflow as the app,
// so the technician web app can show it before the technician taps.
//
// Reading the workflow needs admin rights, which the app has
// (manage:jira-configuration) and technicians do not. One read per project
// and work type every 10 minutes, kept in storage: a workflow change shows
// on phones within 10 minutes. If the read fails, the page still works; it
// just can't mark required fields, and Jira's own refusal says what's
// missing.
//
// Storage key: workflow:rules:<projectId>:<issueTypeId>  (10 min TTL)

import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { kvs } from '@forge/kvs';
import { workflowRulesFrom } from './lib/transition-screen.js';

const RULES_TTL = { ttl: { value: 10, unit: 'MINUTES' } };
const APP_VALIDATOR_KEY = 'field-trip-visit-check';

const rulesKey = (projectId, issueTypeId) => `workflow:rules:${projectId}:${issueTypeId}`;

/**
 * { [transitionId]: { requiredFields, formsSubmitted, appCheck, messages } }
 * for the workflow of this project and work type, or {} when it can't be
 * read.
 */
export async function getTransitionRules(projectId, issueTypeId) {
  if (!projectId || !issueTypeId) return {};
  const key = rulesKey(projectId, issueTypeId);

  try {
    const cached = await kvs.get(key);
    if (cached) return cached;

    const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/workflows`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectAndIssueTypes: [{ projectId: String(projectId), issueTypeId: String(issueTypeId) }] })
    });
    if (!response.ok) {
      console.warn(`Reading the workflow of ${projectId}/${issueTypeId} failed: Jira returned ${response.status}`);
      return {};
    }

    const data = await response.json();
    const rules = workflowRulesFrom((data.workflows || [])[0], APP_VALIDATOR_KEY);
    await kvs.set(key, rules, RULES_TTL);
    return rules;
  } catch (error) {
    console.warn(`Reading the workflow of ${projectId}/${issueTypeId} failed:`, error.message);
    return {};
  }
}
