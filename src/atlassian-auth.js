// "Sign in with Atlassian" for the technician web app (OAuth 2.0, 3LO).
//
// Flow:
//   1. The page creates a random nonce, keeps it in sessionStorage and opens
//      /auth/start?n=<nonce>. We store a one-time `state` (10 min) and send
//      the browser to Atlassian's sign-in and consent screen.
//   2. Atlassian sends the browser back to /auth/callback?code=..&state=..
//      We check the state, swap the code for tokens, and confirm:
//        - who the user is (their Atlassian account id),
//        - that they can use THIS Jira site (the one Forge is installed on),
//        - that they are a technician in at least one configured space
//          (src/spaces.js): they can browse it AND can be assigned its
//          issues (portal customers cannot).
//   3. Their Atlassian tokens are stored encrypted (KVS secret), a session is
//      created, and the browser goes back to the page with
//      #t=<session token>&n=<nonce>. The page only accepts the token when the
//      nonce matches the one it saved, so nobody can sign a technician in to
//      someone else's account by sending them a link.
//
// Storage keys:
//   signin:<sha256 of state>  → { nonce, createdAt }      (10 minute TTL)
//   oauth:<accountId>         → { accessToken, refreshToken, expiresAt } (secret)

import api, { webTrigger } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createToken, hashToken } from './lib/tokens.js';
import {
  buildAuthorizeUrl,
  cloudIdFromInstallContext,
  combineSpaceAccess,
  hasTechnicianAccess,
  needsRefresh,
  technicianPermissionsUrl,
  toStoredTokens,
  ME_URL,
  RESOURCES_URL,
  TOKEN_URL
} from './lib/oauth.js';
import { OAUTH_SCOPES } from './config.js';
import { allSpaces } from './spaces.js';
import { createSession } from './sessions.js';
import { requestWithDeadline } from './lib/request.js';
import { makeRelayState } from './lib/relay.js';

const STATE_TTL_MINUTES = 10;

/** A sign-in failure with a short code the page turns into a message. */
export class SignInError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

let appUrlCache;

/** The technician app's public URL (the web trigger URL), without a trailing slash. */
export async function getAppUrl() {
  if (!appUrlCache) {
    appUrlCache = (await webTrigger.getUrl('technician-app')).replace(/\/+$/, '');
  }
  return appUrlCache;
}

/**
 * The relay (src/lib/relay.js) is on when AUTH_RELAY_URL is set. It needs
 * AUTH_RELAY_KEY too; one without the other fails closed.
 */
function relayConfig() {
  const url = process.env.AUTH_RELAY_URL || '';
  const key = process.env.AUTH_RELAY_KEY || '';
  if (!url) return null;
  if (!key) throw new SignInError('setup', 'AUTH_RELAY_URL is set without AUTH_RELAY_KEY.');
  return { url, key };
}

/**
 * The redirect_uri Atlassian sends the browser to, and the token exchange
 * must repeat exactly. Registered in the developer console: the relay's URL
 * when the relay is on, otherwise this installation's own callback.
 */
export async function getRedirectUri() {
  const relay = relayConfig();
  return relay ? relay.url : `${await getAppUrl()}/auth/callback`;
}

function getClient() {
  const clientId = process.env.ATLASSIAN_CLIENT_ID;
  const clientSecret = process.env.ATLASSIAN_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Step 1: remember the nonce and return the Atlassian sign-in URL. */
export async function startSignIn(nonce, mobileChallenge = null) {
  const client = getClient();

  if (!client) {
    throw new SignInError('setup', 'ATLASSIAN_CLIENT_ID or ATLASSIAN_CLIENT_SECRET is not set.');
  }

  const relay = relayConfig();
  // Through the relay, the state names this installation's callback (signed).
  const state = relay
    ? makeRelayState({ token: createToken(), returnUrl: `${await getAppUrl()}/auth/callback`, key: relay.key })
    : createToken();

  await kvs.set(
    `signin:${hashToken(state)}`,
    { nonce, mobileChallenge, createdAt: Date.now() },
    { ttl: { value: STATE_TTL_MINUTES, unit: 'MINUTES' } }
  );

  return buildAuthorizeUrl({
    clientId: client.clientId,
    redirectUri: await getRedirectUri(),
    state,
    scopes: OAUTH_SCOPES
  });
}

async function postToken(body) {
  return requestWithDeadline(api.fetch.bind(api), TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body)
  });
}

async function getJsonWithToken(url, accessToken) {
  const response = await requestWithDeadline(api.fetch.bind(api), url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` }
  });

  if (!response.ok) {
    throw new SignInError('failed', `${url} returned ${response.status}`);
  }

  return response.json();
}

/**
 * Step 2: finish sign-in. Returns `{ sessionToken, nonce }`, or throws a
 * SignInError with code 'expired', 'wrong_site', 'no_access', 'not_set_up',
 * 'setup' or 'failed'. `spaces`: this site's settings; with none, sign-in
 * stops before any Atlassian call.
 */
export async function finishSignIn({ code, state, installContext, spaces }) {
  const client = getClient();
  if (!client) throw new SignInError('setup');
  if (!code || !state) throw new SignInError('failed', 'Missing code or state.');
  if (!Object.keys(spaces || {}).length) throw new SignInError('not_set_up');

  // The state can be used once.
  const stateKey = `signin:${hashToken(state)}`;
  const pending = await kvs.get(stateKey);

  if (!pending || Date.now() - pending.createdAt > STATE_TTL_MINUTES * 60000) {
    throw new SignInError('expired');
  }

  await kvs.delete(stateKey);

  const cloudId = cloudIdFromInstallContext(installContext);
  if (!cloudId) throw new SignInError('failed', `Unknown install context ${installContext}`);

  const tokenResponse = await postToken({
    grant_type: 'authorization_code',
    client_id: client.clientId,
    client_secret: client.clientSecret,
    code,
    redirect_uri: await getRedirectUri()
  });

  if (!tokenResponse.ok) {
    throw new SignInError('failed', `Token exchange returned ${tokenResponse.status}`);
  }

  const tokens = toStoredTokens(await tokenResponse.json());
  if (!tokens) throw new SignInError('failed', 'Token response had no access token.');

  const [resources, me] = await Promise.all([
    getJsonWithToken(RESOURCES_URL, tokens.accessToken),
    getJsonWithToken(ME_URL, tokens.accessToken)
  ]);

  // The user must have access to the Jira site this app is installed on.
  const site = (resources || []).find((resource) => resource.id === cloudId);
  if (!site) throw new SignInError('wrong_site');

  if (!(await isTechnicianOnAnySpace(cloudId, tokens.accessToken, spaces))) {
    throw new SignInError('no_access');
  }

  await kvs.setSecret(`oauth:${me.account_id}`, tokens);

  const sessionToken = await createSession({
    accountId: me.account_id,
    displayName: me.name || me.nickname || 'Technician',
    cloudId,
    siteUrl: site.url
  });

  return { sessionToken, nonce: pending.nonce, mobileChallenge: pending.mobileChallenge || null };
}

/**
 * A valid Atlassian access token for this technician, refreshing it when it
 * is about to expire. Null when they need to sign in again.
 */
const refreshes = new Map();

export async function getUserAccessToken(accountId) {
  const key = `oauth:${accountId}`;
  const tokens = await kvs.getSecret(key);

  if (!tokens) return null;
  if (!needsRefresh(tokens)) return tokens.accessToken;

  const client = getClient();
  if (!client || !tokens.refreshToken) return null;

  // Rotating refresh tokens must not be consumed by concurrent requests in
  // this runtime. Other Forge invocations still use encrypted shared storage.
  const existing = refreshes.get(accountId);
  if (existing) return existing.promise;
  const entry = { cancelled: false };
  entry.promise = refreshAccessToken(accountId, key, tokens, client, entry);
  refreshes.set(accountId, entry);
  try { return await entry.promise; }
  finally { if (refreshes.get(accountId) === entry) refreshes.delete(accountId); }
}

async function takeRefreshLock(accountId) {
  const lockKey = `oauth-refresh:${accountId}`;
  try {
    await kvs.set(lockKey, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 60, unit: 'SECONDS' } });
  } catch (error) {
    if (error?.responseDetails?.status !== 409 && !/exist|conflict/i.test(error?.code || '')) throw error;
    const busy = new Error('Atlassian sign-in is being refreshed. Please try again shortly.');
    busy.status = 503;
    busy.code = 'TOKEN_REFRESH_BUSY';
    busy.retryable = true;
    busy.retryAfterMs = 1000;
    throw busy;
  }
  return lockKey;
}

async function refreshAccessToken(accountId, key, tokens, client, entry) {
  const lockKey = await takeRefreshLock(accountId);
  try {
    // A competing invocation may have refreshed between the first secret
    // read and this lock acquisition. Never replay its old rotating grant.
    const current = await kvs.getSecret(key);
    if (!current) return null;
    if (!needsRefresh(current)) return current.accessToken;
    if (!current.refreshToken) return null;
    return await exchangeRefreshToken(key, current, client, entry);
  } finally {
    await kvs.delete(lockKey);
  }
}

async function exchangeRefreshToken(key, tokens, client, entry) {
  const response = await postToken({
    grant_type: 'refresh_token',
    client_id: client.clientId,
    client_secret: client.clientSecret,
    refresh_token: tokens.refreshToken
  });

  if (!response.ok) {
    // Only a definitive rejection of this refresh grant revokes sign-in.
    // Throttling, invalid client configuration and transient 4xx/5xx preserve
    // the rotating credential so the next request can recover.
    const failure = await response.json().catch(() => ({}));
    if ([400, 401].includes(response.status) && failure.error === 'invalid_grant') {
      await kvs.deleteSecret(key);
      return null;
    }
    const error = new Error('Atlassian sign-in could not be refreshed right now.');
    error.status = response.status >= 500 ? response.status : 503;
    error.retryable = true;
    throw error;
  }

  const fresh = toStoredTokens(await response.json());
  if (!fresh) { const error = new Error('Atlassian returned an incomplete token response.'); error.status = 503; throw error; }

  // Atlassian rotates refresh tokens; keep the old one if none was returned.
  fresh.refreshToken = fresh.refreshToken || tokens.refreshToken;
  if (entry.cancelled) return null;
  await kvs.setSecret(key, fresh);

  return fresh.accessToken;
}

/**
 * Re-check a signed-in technician against Atlassian with their own token.
 * Returns false when their sign-in was revoked or expired, or they are no
 * longer a technician on the project. Throws on temporary failures (network,
 * Atlassian 5xx) so the caller can try again on the next request.
 */
export async function verifyTechnician(session, spaces) {
  const accessToken = await getUserAccessToken(session.accountId);
  if (!accessToken) return false;

  return isTechnicianOnAnySpace(session.cloudId, accessToken, spaces);
}

/**
 * True when the user is a technician (can browse and be assigned work) in
 * at least one of this site's configured spaces (settings). One `mypermissions` call
 * per space, all at once; spaces are few. See combineSpaceAccess for how a
 * temporary Atlassian failure is handled.
 */
async function isTechnicianOnAnySpace(cloudId, accessToken, spaces) {
  const results = await Promise.all(
    allSpaces(spaces).map(async (space) => {
      try {
        const response = await requestWithDeadline(api.fetch.bind(api), technicianPermissionsUrl(cloudId, space.key), {
          headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` }
        });
        if (response.status === 401 || response.status === 403 || response.status === 404) return false;
        if (!response.ok) return new Error(`Checking technician access on ${space.key} returned ${response.status}`);
        return hasTechnicianAccess(await response.json());
      } catch (error) {
        return error;
      }
    })
  );

  return combineSpaceAccess(results);
}

/** Forget a technician's Atlassian tokens. */
export async function forgetUserTokens(accountId) {
  const pending = refreshes.get(accountId);
  if (pending) {
    pending.cancelled = true;
    // Wait for a possible storage write already in flight, then delete it.
    try { await pending.promise; } catch { /* the stored grant is still deleted */ }
  }
  const lockKey = await takeRefreshLock(accountId);
  try { await kvs.deleteSecret(`oauth:${accountId}`); }
  finally { await kvs.delete(lockKey); }
}
