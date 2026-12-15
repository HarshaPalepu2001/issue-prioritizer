import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedReturn, makeRelayState, openRelayState, relayTarget, RELAY_STATE_MINUTES } from '../src/lib/relay.js';

const KEY = 'k'.repeat(32);
const RETURN = 'https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/abc/auth/callback';
const T0 = Date.parse('2026-12-15T10:00:00Z');

test('a state made with the key opens to its return URL and token', () => {
  const state = makeRelayState({ token: 'tok', returnUrl: RETURN, key: KEY, now: T0 });
  assert.deepEqual(openRelayState(state, { key: KEY, now: T0 + 1000 }), { token: 'tok', returnUrl: RETURN });
});

test('a state from another key, or an edited payload, is refused', () => {
  const state = makeRelayState({ token: 'tok', returnUrl: RETURN, key: KEY, now: T0 });
  assert.equal(openRelayState(state, { key: 'x'.repeat(32), now: T0 }), null);

  const [payload, signature] = state.split('.');
  const edited = Buffer.from(JSON.stringify({ t: 'tok', r: 'https://evil.hello.atlassian.net/a', e: T0 + 60000 })).toString('base64url');
  assert.equal(openRelayState(`${edited}.${signature}`, { key: KEY, now: T0 }), null);
  assert.equal(openRelayState(`${payload}.${signature}x`, { key: KEY, now: T0 }), null);
  assert.equal(openRelayState(`${payload}.${signature}.extra`, { key: KEY, now: T0 }), null);
});

test('an expired state is refused; the limit is RELAY_STATE_MINUTES', () => {
  const state = makeRelayState({ token: 'tok', returnUrl: RETURN, key: KEY, now: T0 });
  const limit = RELAY_STATE_MINUTES * 60000;
  assert.ok(openRelayState(state, { key: KEY, now: T0 + limit }));
  assert.equal(openRelayState(state, { key: KEY, now: T0 + limit + 1 }), null);
  assert.equal(openRelayState(state, { key: KEY, now: T0 + 11 * 60000 }), null);
});

test('no key, or a non-string state, opens nothing', () => {
  const state = makeRelayState({ token: 'tok', returnUrl: RETURN, key: KEY, now: T0 });
  assert.equal(openRelayState(state, { key: '', now: T0 }), null);
  assert.equal(openRelayState(undefined, { key: KEY, now: T0 }), null);
  assert.equal(openRelayState(['a'], { key: KEY, now: T0 }), null);
});

test('return URLs must be https on an Atlassian web trigger host', () => {
  assert.equal(isAllowedReturn(RETURN), true);
  assert.equal(isAllowedReturn('https://x.hello.atlassian.net/a/auth/callback'), true);
  assert.equal(isAllowedReturn('http://x.hello.atlassian.net/a'), false);
  assert.equal(isAllowedReturn('https://evil.example/a'), false);
  assert.equal(isAllowedReturn('https://hello.atlassian.net.evil.example/a'), false);
  assert.equal(isAllowedReturn('https://x.hello.atlassian.net.evil.example/a'), false);
  assert.equal(isAllowedReturn('not a url'), false);
});

test('a state naming a non-Atlassian host is refused even when signed', () => {
  const state = makeRelayState({ token: 'tok', returnUrl: 'https://evil.example/a', key: KEY, now: T0 });
  assert.equal(openRelayState(state, { key: KEY, now: T0 }), null);
});

test('the relay forwards code, state and error unchanged and nothing else', () => {
  const target = new URL(relayTarget(RETURN, { code: 'c 1&x', state: 's+/=', error: undefined, extra: 'no' }));
  assert.equal(target.origin + target.pathname, RETURN);
  assert.equal(target.searchParams.get('code'), 'c 1&x');
  assert.equal(target.searchParams.get('state'), 's+/=');
  assert.equal(target.searchParams.has('error'), false);
  assert.equal(target.searchParams.has('extra'), false);

  const denied = new URL(relayTarget(RETURN, { error: 'access_denied' }));
  assert.equal(denied.searchParams.get('error'), 'access_denied');
});
