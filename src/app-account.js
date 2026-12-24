// The accountId Jira uses for this app when it acts as the app. It tells the
// app's own changes in a visit's history from everyone else's.
//
// Storage key: visit:appAccountId (field-visit-config.js), no TTL.
// Cost: nothing once this instance knows it; else one storage read, and one
// Jira read and one write the first time on a site.

import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { requestJiraWithDeadline } from './lib/request.js';
import { APP_ACCOUNT_KEY } from './field-visit-config.js';

// It never changes.
let appAccountId = null;

/** The app's own accountId; throws when Jira cannot say. */
export async function getAppAccountId() {
  if (appAccountId) return appAccountId;

  const stored = await kvs.get(APP_ACCOUNT_KEY);
  if (stored) {
    appAccountId = stored;
    return stored;
  }

  const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/myself`, {
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) throw new Error(`Reading the app account returned HTTP ${response.status}`);
  const me = await response.json();
  if (!me.accountId) throw new Error('The app account has no accountId');

  await kvs.set(APP_ACCOUNT_KEY, me.accountId);
  appAccountId = me.accountId;
  return appAccountId;
}
