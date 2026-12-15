import { readIssueTrip } from './mobile-trips.js';
import { signRealtimeToken } from '@forge/realtime';
import { loadSpaces } from './settings.js';

/**
 * The Field Trip panel's trip part (manager resolver getLiveTrip): the
 * visit's latest recorded trip and, with `subscribe`, a subscribe-only
 * token for its invalidation channel (pushes carry no coordinates).
 * The issue comes from Forge's signed module context, never the payload.
 */
export async function getLiveTrip(req) {
  const key = req.context?.extension?.issue?.key;
  if (!key) throw new Error('Open this view on a Jira issue.');
  const trip = await readIssueTrip(key, await loadSpaces());
  if (!req.payload?.subscribe) return { trip };
  const channel = `fieldtrip-trip-${key}`;
  const subscription = await signRealtimeToken(channel, { issueKey: key }, ['subscribe']);
  return { trip, channel, token: subscription.token, expiresAt: subscription.expiresAt };
}
