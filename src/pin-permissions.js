// Retry requires dispatch permission. Cached panel confirmations require
// issue edit permission. Native Site Coordinates edits are handled by Jira.

import api, { route } from '@forge/api';
import { DISPATCH_PERMISSIONS } from './config.js';
import { ensureOk } from './jira.js';
import { requestJiraWithDeadline } from './lib/request.js';

const PIN_PERMISSIONS = [...DISPATCH_PERMISSIONS, 'EDIT_ISSUES'];
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

/**
 * What the viewer may do on this visit: { canDispatch, canSetPin }. Both
 * false when Jira refuses or they cannot see it. Throws Forge's consent
 * request untouched, and when Jira does not answer.
 */
export async function viewerPinRights(issueId) {
  const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/mypermissions?issueId=${issueId}&permissions=${PIN_PERMISSIONS.join(',')}`, {
    headers: { Accept: 'application/json' }
  });
  if ([401, 403, 404].includes(response.status)) return { canDispatch: false, canSetPin: false };
  await ensureOk(response, `Reading what you may do on visit ${issueId}`);
  const { permissions = {} } = await response.json();
  const has = (name) => permissions[name]?.havePermission === true;
  return { canDispatch: DISPATCH_PERMISSIONS.every(has), canSetPin: has('BROWSE_PROJECTS') && has('EDIT_ISSUES') };
}

/**
 * Write Site Coordinates as the viewer, so Jira's history names them.
 * Returns false when Jira refuses only because the field is on no edit
 * screen; throws on any other failure.
 */
export async function writePinAsViewer(issueId, fieldId, text) {
  const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/issue/${issueId}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ fields: { [fieldId]: text } })
  });
  if (response.status === 400) {
    if (/appropriate screen|cannot be set/i.test(await response.text())) return false;
    throw Object.assign(new Error(`Writing the pin of visit ${issueId} failed: Jira returned 400`), { status: 400 });
  }
  await ensureOk(response, `Writing the pin of visit ${issueId}`);
  return true;
}
