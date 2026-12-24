import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import * as http from '../src/lib/request.js';
import { jiraApiBase } from '../src/lib/oauth.js';
const session = { accountId: 'technician', cloudId: 'site' };
function jira(fetch, policy) {
  return backendModule('user-jira.js', { api: { fetch }, getUserAccessToken: async () => 'fixture-token', jiraApiBase,
    requestWithDeadline: (fn, url, opts) => http.requestWithDeadline(fn, url, opts, policy)
  }, ['getIssue', 'getIssueFields', 'addComment', 'transitionIssue', 'saveIssueForm']);
}
test('actual Jira GET retries one rate limit and retains technician authorization', async () => {
  let calls = 0, waits = [];
  const api = jira(async (url, options) => {
    calls++; assert.match(url, /\/ex\/jira\/site\/rest\/api\/3\/issue\/FV-1\?fields=/);
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    if (calls === 1) return { status: 429, headers: { get: () => '1' } };
    return { status: 200, ok: true, text: async () => JSON.stringify({ fields: { assignee: { accountId: session.accountId } } }) };
  }, { sleep: async ms => waits.push(ms) });
  assert.deepEqual(await api.getIssueFields(session, 'FV-1', ['assignee', 'project']), { assignee: { accountId: 'technician' } });
  assert.equal(calls, 2); assert.deepEqual(waits, [1000]);
});
test('getIssue reads the issue id with its fields, as the technician', async () => {
  const api = jira(async (url, options) => {
    assert.match(url, /\/issue\/FV-1\?fields=assignee%2Cstatus$/);
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    return { status: 200, ok: true, text: async () => JSON.stringify({ id: 10001, key: 'FV-1', fields: { assignee: null } }) };
  });
  assert.deepEqual(await api.getIssue(session, 'FV-1', ['assignee', 'status']), { id: '10001', fields: { assignee: null } });
});
test('actual Jira note writes timeout without retry and report uncertain outcome', async () => {
  let calls = 0;
  const api = jira(async (_, options) => { calls++; assert.equal(options.method, 'POST'); return new Promise(() => {}); }, { timeoutMs: 10, totalTimeoutMs: 20 });
  await assert.rejects(api.addComment(session, 'FV-1', { type: 'doc' }, false), e => e.status === 504 && e.uncertain && !e.retryable);
  assert.equal(calls, 1);
});
test('actual Jira transport does not replay an uncertain transition connection failure', async () => {
  let calls = 0;
  const api = jira(async () => { calls++; throw new Error('Connection reset'); });
  await assert.rejects(api.transitionIssue(session, 'FV-1', '41', null, false), e => e.uncertain && !e.retryable);
  assert.equal(calls, 1);
});
