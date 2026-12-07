// Helpers for "Sign in with Atlassian" (OAuth 2.0 authorization code flow,
// also called 3LO). Pure functions, no Forge imports, so they can be tested.

export const AUTHORIZE_URL = 'https://auth.atlassian.com/authorize';
export const TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
export const RESOURCES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';
export const ME_URL = 'https://api.atlassian.com/me';

/** The Atlassian sign-in URL the technician's browser is sent to. */
export function buildAuthorizeUrl({ clientId, redirectUri, state, scopes }) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('audience', 'api.atlassian.com');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('prompt', 'consent');
  return url.toString();
}

/**
 * The Jira site (cloud id) this Forge installation belongs to, from the web
 * trigger's `installContext`, e.g. "ari:cloud:jira::site/1234-abcd".
 */
export function cloudIdFromInstallContext(installContext) {
  const match = /::site\/([0-9a-fA-F-]{8,})$/.exec(installContext || '');
  return match ? match[1] : null;
}

/** Base URL for Jira REST calls made with a user's OAuth token. */
export function jiraApiBase(cloudId) {
  return `https://api.atlassian.com/ex/jira/${cloudId}`;
}

/** Keep only the parts of a token response we store. */
export function toStoredTokens(tokenResponse, now = Date.now()) {
  const expiresIn = Number(tokenResponse?.expires_in);

  if (!tokenResponse?.access_token || !Number.isFinite(expiresIn)) {
    return null;
  }

  return {
    accessToken: tokenResponse.access_token,
    refreshToken: tokenResponse.refresh_token || null,
    expiresAt: now + expiresIn * 1000
  };
}

/** True when a stored access token is missing or expires within a minute. */
export function needsRefresh(tokens, now = Date.now()) {
  return !tokens?.accessToken || tokens.expiresAt - 60000 <= now;
}

// Jira permissions that mark someone as a technician on the project.
// ASSIGNABLE_USER is what matters: JSM portal customers can browse their own
// requests but can never be assigned work, so they cannot pass this check.
export const TECHNICIAN_PERMISSIONS = ['BROWSE_PROJECTS', 'ASSIGNABLE_USER'];

/** URL that asks Jira which technician permissions the user has on a project. */
export function technicianPermissionsUrl(cloudId, projectKey) {
  const params = new URLSearchParams({ projectKey, permissions: TECHNICIAN_PERMISSIONS.join(',') });
  return `${jiraApiBase(cloudId)}/rest/api/3/mypermissions?${params}`;
}

/**
 * Combine the per-space access checks into one answer. Each result is
 * true (technician there), false (not), or an Error (Atlassian could not
 * answer). Access to any one space is enough. Without that, a temporary
 * failure must not sign the person out, so it is re-thrown; only a clear
 * "no" from every space returns false.
 */
export function combineSpaceAccess(results) {
  if (results.some((result) => result === true)) return true;
  const failure = results.find((result) => result instanceof Error);
  if (failure) throw failure;
  return false;
}

/** True when a `mypermissions` response grants every technician permission. */
export function hasTechnicianAccess(permissionsResponse) {
  const granted = permissionsResponse?.permissions || {};
  return TECHNICIAN_PERMISSIONS.every((key) => granted[key]?.havePermission === true);
}

/** True when a session's Atlassian access should be checked again. */
export function sessionNeedsRecheck(session, recheckMinutes, now = Date.now()) {
  return !Number.isFinite(session?.checkedAt) || now - session.checkedAt >= recheckMinutes * 60000;
}

/**
 * True when a session has gone two recheck intervals without a successful
 * check. If Atlassian cannot be reached (outage, rate limit), the session
 * keeps working only until then.
 */
export function sessionPastGrace(session, recheckMinutes, now = Date.now()) {
  return !Number.isFinite(session?.checkedAt) || now - session.checkedAt >= 2 * recheckMinutes * 60000;
}
