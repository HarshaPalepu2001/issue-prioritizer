// Sign-in relay (pure, no Forge imports).
//
// The Atlassian OAuth app has one callback URL, but every installation has
// its own web trigger URL. So with AUTH_RELAY_URL set, every installation
// asks Atlassian to send the browser to the relay (a fixed installation's
// /auth/relay), and the relay passes code and state on to the installation
// the sign-in started from.
//
// The state carries that return URL, signed with AUTH_RELAY_KEY (shared by
// the installations that use the relay). The relay forwards only when the
// signature checks, the state has not expired and the return host is an
// Atlassian web trigger host. It stores nothing and never logs the code.

import { createHmac, timingSafeEqual } from 'crypto';

export const RELAY_STATE_MINUTES = 10;

// Forge web trigger hosts (the dev and production ones).
const RETURN_HOST = /^[a-z0-9-]+\.hello\.atlassian(-dev)?\.net$/;

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64url');
const hmac = (key, text) => createHmac('sha256', key).update(text).digest('base64url');

/** A state that names where the browser goes back to, signed so nobody else can make one. */
export function makeRelayState({ token, returnUrl, key, now = Date.now() }) {
  const payload = b64(JSON.stringify({ t: token, r: returnUrl, e: now + RELAY_STATE_MINUTES * 60000 }));
  return `${payload}.${hmac(key, payload)}`;
}

/** Returns `{ token, returnUrl }` for a good state, or null. */
export function openRelayState(state, { key, now = Date.now() } = {}) {
  if (!key || typeof state !== 'string') return null;
  const [payload, signature, extra] = state.split('.');
  if (!payload || !signature || extra !== undefined) return null;

  const expected = Buffer.from(hmac(key, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  let body;
  try {
    body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!body || typeof body.t !== 'string' || typeof body.r !== 'string' || !Number.isFinite(body.e)) return null;
  if (now > body.e) return null;

  return isAllowedReturn(body.r) ? { token: body.t, returnUrl: body.r } : null;
}

/** The return URL must be https on an Atlassian web trigger host. */
export function isAllowedReturn(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && RETURN_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}

/** The URL to send the browser back to, with Atlassian's code and state (or error) as they came. */
export function relayTarget(returnUrl, query) {
  const target = new URL(returnUrl);
  for (const name of ['code', 'state', 'error']) {
    const value = query[name];
    if (typeof value === 'string' && value) target.searchParams.set(name, value);
  }
  return target.toString();
}
