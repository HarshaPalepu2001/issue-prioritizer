// Register the native JSM agent-view control on the first issue event for
// each configured project and issue type. The trip snapshot and lockSite
// protect the destination even on clients that do not run UI modifications.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { ensureOk } from './jira.js';
import { requestJiraWithDeadline } from './lib/request.js';
import { failureLabel } from './lib/safe-error.js';

const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
const policy = { totalTimeoutMs: 3500, retries: 0 };

async function existingRule(name) {
  for (let startAt = 0; ; ) {
    const response = await requestJiraWithDeadline(api.asApp(),
      route`/rest/api/2/uiModifications?startAt=${startAt}&maxResults=100&expand=data,contexts`, { headers }, policy);
    await ensureOk(response, 'Reading Field Trip issue view rules');
    const page = await response.json();
    const match = page.values.find(rule => rule.name === name);
    if (match || page.isLast || !page.values.length) return match;
    startAt += page.values.length;
    if (startAt >= page.total) return null;
  }
}

async function register(name, data, context) {
  const existing = await existingRule(name);
  if (existing?.data === data && existing.contexts?.some(c =>
    c.projectId === context.projectId && c.issueTypeId === context.issueTypeId && c.viewType === context.viewType)) return;
  const path = existing ? route`/rest/api/2/uiModifications/${existing.id}` : route`/rest/api/2/uiModifications`;
  const response = await requestJiraWithDeadline(api.asApp(), path, {
    method: existing ? 'PUT' : 'POST', headers, body: JSON.stringify({ name, data, contexts: [context] })
  }, policy);
  await ensureOk(response, 'Configuring the Site Coordinates editor');
}

export async function ensurePinFieldLock(event, spaces) {
  const fields = event?.issue?.fields;
  const projectId = fields?.project?.id;
  const issueTypeId = fields?.issuetype?.id;
  const visit = spaces?.[projectId]?.visit;
  if (!visit?.fields?.siteCoordinates || !visit.trips?.start?.toStatus || !issueTypeId) return;
  const context = { projectId: String(projectId), issueTypeId: String(issueTypeId), viewType: 'IssueViewAgentView' };
  const data = JSON.stringify({
    field: visit.fields.siteCoordinates, started: visit.fields.tripStartedAt,
    before: (visit.assignableStatuses || []).map(String),
    locked: Object.keys(visit.stages || {}).concat(String(visit.trips.start.toStatus))
  });
  const key = `pin-ui:${projectId}:${issueTypeId}`;
  try {
    const saved = await kvs.get(key);
    if (saved?.data === data && saved.until > Date.now()) return;
    // Do not duplicate the rule on concurrent events or a lost POST reply.
    await kvs.set(key + ':busy', true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 60, unit: 'SECONDS' } });
    try {
      // A second event might have read the cache before the first finished.
      const latest = await kvs.get(key);
      if (latest?.data === data && latest.until > Date.now()) return;
      await register(`Field Trip Site Coordinates ${projectId}/${issueTypeId}`, data, context);
      await kvs.set(key, { data, until: Date.now() + 86_400_000 });
      console.info('Site Coordinates editor rule verified', { projectId, issueTypeId });
    } catch (error) {
      // Some sites may not yet support the JSM agent-view preview.
      await kvs.set(key, { data, until: Date.now() + 15 * 60_000 });
      throw error;
    } finally {
      await kvs.delete(key + ':busy');
    }
  } catch (error) {
    if (error?.responseDetails?.status === 409 || /exist|conflict/i.test(error?.code || '')) return;
    console.warn('Site Coordinates editor rule unavailable', failureLabel(error));
  }
}
