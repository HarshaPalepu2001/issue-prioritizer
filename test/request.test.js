import { test } from 'node:test';
import assert from 'node:assert/strict';
const helper = await import('../src/lib/request.js').catch(() => ({}));
const invoke = (...args) => { assert.equal(typeof helper.requestWithDeadline, 'function'); return helper.requestWithDeadline(...args); };
const response = (status, retryAfter) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: name => name.toLowerCase() === 'retry-after' ? retryAfter : null }, text: async () => '{}', json: async () => ({}) });
test('deadline aborts a hung transport even if transport ignores AbortSignal', async () => {
  let signal;
  await assert.rejects(invoke(async (_, options) => { signal = options.signal; return new Promise(() => {}); }, 'https://fixture', {}, { timeoutMs: 10, totalTimeoutMs: 15, retries: 0 }), e => e.code === 'UPSTREAM_TIMEOUT');
  assert.equal(signal.aborted, true);
});
test('deadline also bounds a body that hangs after successful headers', async () => {
  const reply = await invoke(async () => ({ ...response(200), json: () => new Promise(() => {}) }), 'https://fixture', {}, { timeoutMs: 10, totalTimeoutMs: 15, retries: 0 });
  await assert.rejects(reply.json(), e => e.code === 'UPSTREAM_TIMEOUT');
});
test('safe GET retries throttling once after the exact Retry-After delay', async () => {
  let calls = 0, waited = [];
  const reply = await invoke(async () => response(++calls === 1 ? 429 : 200, '1'), 'https://fixture', {}, { sleep: async ms => waited.push(ms) });
  assert.equal(reply.status, 200); assert.equal(calls, 2); assert.deepEqual(waited, [1000]);
});
test('Retry-After dates and long delays are preserved rather than retried early', async () => {
  let calls = 0;
  await assert.rejects(invoke(async () => { calls++; return response(429, 'Thu, 01 Jan 1970 00:01:00 GMT'); }, 'https://fixture', {}, { now: () => 0, totalTimeoutMs: 1000 }), e => e.status === 429 && e.retryAfterMs === 60000);
  assert.equal(calls, 1);
});
for (const method of ['POST', 'PUT', 'DELETE']) {
  test(`${method} is never replayed on rate limits or network uncertainty`, async () => {
    let calls = 0;
    await assert.rejects(invoke(async () => { calls++; return response(429, '0'); }, 'https://fixture', { method }, { retries: 10 }), e => e.status === 429);
    assert.equal(calls, 1);
    calls = 0;
    await assert.rejects(invoke(async () => { calls++; throw new Error('connection reset'); }, 'https://fixture', { method }, { retries: 10 }));
    assert.equal(calls, 1);
  });
}
test('GET retry count is capped at one and does not retry ordinary 4xx', async () => {
  let calls = 0;
  const reply = await invoke(async () => { calls++; return response(503); }, 'https://fixture', {}, { retries: 9, sleep: async () => {} });
  assert.equal(reply.status, 503); assert.equal(calls, 2);
  calls = 0;
  assert.equal((await invoke(async () => { calls++; return response(403); }, 'https://fixture')).status, 403); assert.equal(calls, 1);
});
test('caller cancellation aborts without retrying', async () => {
  let calls = 0;
  const controller = new AbortController();
  const pending = invoke(async () => { calls++; return new Promise(() => {}); }, 'https://fixture', { signal: controller.signal }, { timeoutMs: 100 });
  controller.abort(); await assert.rejects(pending, e => e.name === 'AbortError'); assert.equal(calls, 1);
});
test('sequential upstream calls share the technician invocation budget', async () => {
  assert.equal(typeof helper.withRequestBudget, 'function');
  let calls = 0;
  await assert.rejects(helper.withRequestBudget(async () => {
    const first = await invoke(async () => { calls++; return response(200); }, 'https://fixture', {}, { timeoutMs: 100, retries: 0 });
    await first.json();
    await new Promise(resolve => setTimeout(resolve, 12));
    await invoke(async () => { calls++; return response(200); }, 'https://fixture', { method: 'POST' });
  }, { timeoutMs: 10 }), e => e.code === 'UPSTREAM_TIMEOUT');
  assert.equal(calls, 1, 'no new mutation is sent after the shared deadline');
});
test('withRequestBudget defaults to 22000 ms (< 25000 ms Forge limit)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let calls = 0;
  await helper.withRequestBudget(async () => {
    const reply = await invoke(
      async () => { calls++; return response(200); },
      'https://fixture',
      {},
      { timeoutMs: 30000, totalTimeoutMs: 30000, retries: 0, now: () => 1000 + 21999 }
    );
    assert.equal(reply.status, 200);
    await assert.rejects(
      invoke(
        async () => { calls++; return response(200); },
        'https://fixture',
        {},
        { timeoutMs: 30000, totalTimeoutMs: 30000, retries: 0, now: () => 1000 + 22000 }
      ),
      e => e.code === 'UPSTREAM_TIMEOUT'
    );
  });
  assert.equal(calls, 1);
});
test('POST preserves NeedsAuthenticationError without wrapping it as UPSTREAM_WRITE_UNCERTAIN', async () => {
  let calls = 0;
  const authError = new Error('OAuth consent required');
  authError.name = 'NeedsAuthenticationError';
  await assert.rejects(
    invoke(async () => { calls++; throw authError; }, 'https://fixture', { method: 'POST' }, { retries: 3 }),
    error => error === authError && error.name === 'NeedsAuthenticationError' && error.uncertain === undefined && error.code === undefined
  );
  assert.equal(calls, 1);
});
