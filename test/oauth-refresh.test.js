import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import * as oauth from '../src/lib/oauth.js';
const transport = await import('../src/lib/request.js').catch(() => ({ requestWithDeadline: (fetch, url, options) => fetch(url, options) }));
const stored = { accessToken: 'expired', refreshToken: 'rotating', expiresAt: 0 };
function auth(fetch) {
  let tokens = { ...stored }, deleted = 0;
  const result = backendModule('atlassian-auth.js', { ...oauth, ...transport,
    kvs: { getSecret: async () => tokens, setSecret: async (_, value) => { tokens = value; }, deleteSecret: async () => { tokens = null; deleted++; }, set: async () => {}, delete: async () => {} },
    process: { env: { ATLASSIAN_CLIENT_ID: 'fixture', ATLASSIAN_CLIENT_SECRET: 'fixture' } }, api: { fetch },
    console: { warn() {} }
  }, ['getUserAccessToken', 'forgetUserTokens']);
  return { ...result, tokens: () => tokens, deleted: () => deleted };
}
test('OAuth 429 keeps rotating credentials and provides retry delay', async () => {
  const api = auth(async () => ({ ok: false, status: 429, headers: { get: () => '60' } }));
  await assert.rejects(api.getUserAccessToken('fixture'), e => e.status === 429 && e.retryAfterMs === 60000);
  assert.equal(api.deleted(), 0); assert.deepEqual(api.tokens(), stored);
});
for (const status of [400, 401, 403, 408, 500, 503]) {
  test(`OAuth ${status} without definitive grant rejection keeps credentials`, async () => {
    const api = auth(async () => ({ ok: false, status, json: async () => ({ error: 'temporarily_unavailable' }) }));
    await assert.rejects(api.getUserAccessToken('fixture'));
    assert.equal(api.deleted(), 0); assert.deepEqual(api.tokens(), stored);
  });
}
test('OAuth definitive invalid_grant requires sign-in', async () => {
  const api = auth(async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) }));
  assert.equal(await api.getUserAccessToken('fixture'), null); assert.equal(api.deleted(), 1);
});
test('concurrent OAuth refresh shares one rotating-token exchange', async () => {
  let release, calls = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const api = auth(async () => { calls++; await waiting; return { ok: true, status: 200, json: async () => ({ access_token: 'fresh', refresh_token: 'next', expires_in: 3600 }) }; });
  const pending = [api.getUserAccessToken('fixture'), api.getUserAccessToken('fixture'), api.getUserAccessToken('fixture')];
  await new Promise(resolve => setImmediate(resolve)); release();
  assert.deepEqual(await Promise.all(pending), ['fresh', 'fresh', 'fresh']);
  assert.equal(calls, 1); assert.equal(api.tokens().refreshToken, 'next');
});
test('failed refresh releases deduplication slot for next request', async () => {
  let calls = 0;
  const api = auth(async () => { calls++; if (calls === 1) return { ok: false, status: 503, json: async () => ({}) }; return { ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) }; });
  await assert.rejects(api.getUserAccessToken('fixture'));
  assert.equal(await api.getUserAccessToken('fixture'), 'fresh'); assert.equal(calls, 2);
});
test('separate Forge runtimes do not exchange the same rotating refresh token', async () => {
  let tokens = { ...stored }, locked = false, release, calls = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const bindings = { ...oauth, ...transport,
    kvs: {
      getSecret: async () => tokens, setSecret: async (_, value) => { tokens = value; }, deleteSecret: async () => { tokens = null; },
      set: async () => { if (locked) { const e = new Error('lock'); e.responseDetails = { status: 409 }; throw e; } locked = true; },
      delete: async () => { locked = false; }
    }, process: { env: { ATLASSIAN_CLIENT_ID: 'fixture', ATLASSIAN_CLIENT_SECRET: 'fixture' } },
    api: { fetch: async () => { calls++; await waiting; return { ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) }; } }
  };
  const a = backendModule('atlassian-auth.js', bindings, ['getUserAccessToken']);
  const b = backendModule('atlassian-auth.js', bindings, ['getUserAccessToken']);
  const pending = a.getUserAccessToken('fixture');
  await new Promise(resolve => setImmediate(resolve));
  const other = b.getUserAccessToken('fixture');
  const refusal = assert.rejects(other, e => e.status === 503 && e.retryable);
  // Release transport even if the old implementation wrongly starts a second
  // exchange, so a failing regression cannot hang the test process.
  await new Promise(resolve => setImmediate(resolve)); release();
  await refusal;
  assert.equal(await pending, 'fresh'); assert.equal(calls, 1); assert.equal(locked, false);
  assert.equal(await b.getUserAccessToken('fixture'), 'fresh');
});
test('sign-out during a refresh cannot restore forgotten credentials', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const api = auth(async () => { await waiting; return { ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) }; });
  const pending = api.getUserAccessToken('fixture');
  await new Promise(resolve => setImmediate(resolve));
  const forgetting = api.forgetUserTokens('fixture'); release();
  assert.equal(await pending, null); await forgetting;
  assert.equal(api.tokens(), null);
});
test('cross-runtime sign-out waits for refresh contention to clear before deleting credentials', async () => {
  let tokens = { ...stored }, locked = false, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const bindings = { ...oauth, ...transport,
    kvs: { getSecret: async () => tokens, setSecret: async (_, value) => { tokens = value; }, deleteSecret: async () => { tokens = null; },
      set: async () => { if (locked) { const e = new Error('lock'); e.responseDetails = { status: 409 }; throw e; } locked = true; }, delete: async () => { locked = false; } },
    process: { env: { ATLASSIAN_CLIENT_ID: 'fixture', ATLASSIAN_CLIENT_SECRET: 'fixture' } },
    api: { fetch: async () => { await waiting; return { ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) }; } }
  };
  const a = backendModule('atlassian-auth.js', bindings, ['getUserAccessToken']);
  const b = backendModule('atlassian-auth.js', bindings, ['forgetUserTokens']);
  const pending = a.getUserAccessToken('fixture');
  await new Promise(resolve => setImmediate(resolve));
  const refusal = assert.rejects(b.forgetUserTokens('fixture'), e => e.status === 503 && e.retryable);
  release(); await pending; await refusal;
  assert.equal(tokens.accessToken, 'fresh');
  await b.forgetUserTokens('fixture'); assert.equal(tokens, null); assert.equal(locked, false);
});
