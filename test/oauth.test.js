import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuthorizeUrl,
  cloudIdFromInstallContext,
  jiraApiBase,
  needsRefresh,
  toStoredTokens
} from '../src/lib/oauth.js';

test('buildAuthorizeUrl includes everything Atlassian requires', () => {
  const url = new URL(
    buildAuthorizeUrl({
      clientId: 'abc',
      redirectUri: 'https://x.example/app/auth/callback',
      state: 'state123',
      scopes: ['read:jira-work', 'offline_access']
    })
  );

  assert.equal(url.origin + url.pathname, 'https://auth.atlassian.com/authorize');
  assert.equal(url.searchParams.get('audience'), 'api.atlassian.com');
  assert.equal(url.searchParams.get('client_id'), 'abc');
  assert.equal(url.searchParams.get('scope'), 'read:jira-work offline_access');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://x.example/app/auth/callback');
  assert.equal(url.searchParams.get('state'), 'state123');
  assert.equal(url.searchParams.get('response_type'), 'code');
});

test('cloudIdFromInstallContext reads the site id', () => {
  assert.equal(
    cloudIdFromInstallContext('ari:cloud:jira::site/0a1b2c3d-1111-2222-3333-444455556666'),
    '0a1b2c3d-1111-2222-3333-444455556666'
  );
  assert.equal(cloudIdFromInstallContext('ari:cloud:confluence::workspace/x'), null);
  assert.equal(cloudIdFromInstallContext(undefined), null);
  assert.equal(jiraApiBase('abc'), 'https://api.atlassian.com/ex/jira/abc');
});

test('toStoredTokens and needsRefresh handle expiry', () => {
  const now = 1_000_000;
  const tokens = toStoredTokens({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }, now);

  assert.deepEqual(tokens, { accessToken: 'a', refreshToken: 'r', expiresAt: now + 3600000 });
  assert.equal(needsRefresh(tokens, now), false);
  assert.equal(needsRefresh(tokens, now + 3600000 - 30000), true);
  assert.equal(needsRefresh(null, now), true);
  assert.equal(toStoredTokens({ expires_in: 10 }), null);
});

test('hasTechnicianAccess needs both browse and assignable', async () => {
  const { hasTechnicianAccess, technicianPermissionsUrl } = await import('../src/lib/oauth.js');
  const grant = (browse, assign) => ({
    permissions: {
      BROWSE_PROJECTS: { havePermission: browse },
      ASSIGNABLE_USER: { havePermission: assign }
    }
  });

  assert.equal(hasTechnicianAccess(grant(true, true)), true);
  // A JSM portal customer: can browse their requests, cannot be assigned.
  assert.equal(hasTechnicianAccess(grant(true, false)), false);
  assert.equal(hasTechnicianAccess(grant(false, true)), false);
  assert.equal(hasTechnicianAccess({}), false);
  assert.equal(hasTechnicianAccess(null), false);

  const url = new URL(technicianPermissionsUrl('abc-123', 'DIST'));
  assert.equal(url.pathname, '/ex/jira/abc-123/rest/api/3/mypermissions');
  assert.equal(url.searchParams.get('projectKey'), 'DIST');
  assert.equal(url.searchParams.get('permissions'), 'BROWSE_PROJECTS,ASSIGNABLE_USER');
});

test('sessionNeedsRecheck after the interval or when never checked', async () => {
  const { sessionNeedsRecheck } = await import('../src/lib/oauth.js');
  const now = 10_000_000;

  assert.equal(sessionNeedsRecheck({ checkedAt: now - 29 * 60000 }, 30, now), false);
  assert.equal(sessionNeedsRecheck({ checkedAt: now - 30 * 60000 }, 30, now), true);
  // Sessions created before this change have no checkedAt.
  assert.equal(sessionNeedsRecheck({}, 30, now), true);
});

test('sessionPastGrace allows two recheck intervals without a check', async () => {
  const { sessionPastGrace } = await import('../src/lib/oauth.js');
  const now = 10_000_000;

  assert.equal(sessionPastGrace({ checkedAt: now - 59 * 60000 }, 30, now), false);
  assert.equal(sessionPastGrace({ checkedAt: now - 60 * 60000 }, 30, now), true);
  assert.equal(sessionPastGrace({}, 30, now), true);
});
