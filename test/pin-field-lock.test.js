import test from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import { route } from './pin-fixture.js';

const visit = {
  fields: { siteCoordinates: 'customfield_1', tripStartedAt: 'customfield_2' },
  assignableStatuses: ['1', '2'], trips: { start: { toStatus: '3' } }
};
const spaces = { 17: { id: '17', visit } };
const event = { issue: { fields: { project: { id: '17' }, issuetype: { id: '32' } } } };
function fixture({ unavailable = false } = {}) {
  const calls = [];
  const values = new Map();
  const kvs = {
    get: async key => values.get(key),
    set: async (key, value, options) => {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && values.has(key)) throw Object.assign(new Error('busy'), { code: 'KEY_ALREADY_EXISTS' });
      values.set(key, value);
    },
    delete: async key => values.delete(key)
  };
  const existing = [];
  const requestJiraWithDeadline = async (client, path, options = {}) => {
    assert.equal(client, 'app');
    const body = options.body && JSON.parse(options.body);
    calls.push({ method: options.method || 'GET', path: String(path), body });
    if (unavailable) throw new Error('Unavailable');
    if (options.method === 'POST') existing.push({ ...body, id: '42' });
    return { ok: true, json: async () => ({ values: existing, isLast: true, id: '42' }) };
  };
  const { ensurePinFieldLock } = backendModule('pin-field-lock.js', {
    api: { asApp: () => 'app' }, route, kvs, requestJiraWithDeadline,
    ensureOk: async () => {}, failureLabel: () => 'failed', console: { warn() {}, info() {} }
  }, ['ensurePinFieldLock']);
  return { calls, values, ensurePinFieldLock };
}

test('only configured FV project and issue type get a coordinate UI rule, once even on concurrent events', async () => {
  const w = fixture();
  await w.ensurePinFieldLock(event, {});
  await w.ensurePinFieldLock({ issue: { fields: { project: { id: '17' } } } }, spaces);
  assert.deepEqual(w.calls, []);
  await Promise.all([w.ensurePinFieldLock(event, spaces), w.ensurePinFieldLock(event, spaces)]);
  await w.ensurePinFieldLock(event, spaces);
  assert.deepEqual(w.calls.map(x => x.method), ['GET', 'POST']);
  assert.deepEqual(w.calls[1].body.contexts, [{ projectId: '17', issueTypeId: '32', viewType: 'IssueViewAgentView' }]);
  w.values.clear();
  await w.ensurePinFieldLock(event, spaces);
  assert.deepEqual(w.calls.map(x => x.method), ['GET', 'POST', 'GET']);
});

test('a temporarily unavailable preview never stops trip processing or retries on every issue event', async () => {
  const w = fixture({ unavailable: true });
  await w.ensurePinFieldLock(event, spaces);
  await w.ensurePinFieldLock(event, spaces);
  assert.equal(w.calls.length, 1);
});

test('Jira agent view leaves the native field alone before departure, then makes only Site Coordinates read-only', async () => {
  const { installPinLock } = await import('../static/hello-world/src/pinFieldLock.js');
  const w = fixture();
  await w.ensurePinFieldLock(event, spaces);
  const uiModifications = [{ data: 'invalid' }, { data: w.calls[1].body.data }];
  let status = '2';
  let started = null;
  const writes = [];
  const api = { getFieldById: id => ({
    getValue: () => id === 'status' ? { id: status } : started,
    setReadOnly: value => writes.push([id, value])
  }) };
  const hooks = {};
  await installPinLock({
    onInit: (fn, fields) => { hooks.init = fn; assert.deepEqual(fields({ uiModifications }), ['customfield_1']); },
    onChange: (fn, fields) => { hooks.change = fn; assert.deepEqual(fields({ uiModifications }), ['customfield_1']); }
  });
  hooks.init({ api, uiModifications });
  assert.deepEqual(writes, []);
  status = '3';
  hooks.change({ api, uiModifications });
  status = '4';
  hooks.init({ api, uiModifications });
  status = '2';
  started = '2026-12-24T00:00:00Z';
  hooks.init({ api, uiModifications });
  const cloned = { getFieldById: id => id === 'created' ? { getValue: () => '2026-12-25T00:00:00Z' } : api.getFieldById(id) };
  hooks.init({ api: cloned, uiModifications });
  assert.deepEqual(writes, Array(3).fill(['customfield_1', true]));
});
