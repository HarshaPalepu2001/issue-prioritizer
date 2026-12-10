import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMobileAuth } from '../src/lib/mobile-auth.js';
const verifier = 'v'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
function setup() {
  const values = new Map(); let now = 1000, locked = false;
  return { time: (n) => { now = n; }, auth: createMobileAuth({
    now: () => now, token: () => 'c'.repeat(43),
    save: async (key, value) => values.set(key, value), read: async (key) => values.get(key), remove: async (key) => values.delete(key),
    lock: async () => { if (locked) return false; locked = true; return true; }, unlock: async () => { locked = false; }
  }) };
}
test('mobile login returns only a fixed callback and exchanges once with its verifier', async () => {
  const { auth } = setup(); const callback = await auth.issue('native-secret-token', challenge);
  assert.equal(callback, 'fieldtrip://signin?code=' + 'c'.repeat(43));
  assert.equal(callback.includes('native-secret-token'), false);
  assert.equal(await auth.exchange('c'.repeat(43), 'x'.repeat(43)), null);
  assert.equal(await auth.exchange('c'.repeat(43), verifier), 'native-secret-token');
  assert.equal(await auth.exchange('c'.repeat(43), verifier), null);
});
test('mobile login codes expire at sixty seconds and reject malformed challenges', async () => {
  const { auth, time } = setup();
  await assert.rejects(auth.issue('token', 'bad'), /challenge/);
  await auth.issue('token', challenge); time(61000);
  assert.equal(await auth.exchange('c'.repeat(43), verifier), null);
});
