// Forge adapter for native trip tracking. Per-technician locks serialize
// competing devices and uploads. A native stream has its own storage key,
// so an older browser cannot overwrite its latest fix.
import api, { route } from '@forge/api';
import { requestJiraWithDeadline } from './lib/request.js';
import { kvs } from '@forge/kvs';
import { randomUUID } from 'node:crypto';
import { arrivalView, createMobileTrips, tripView } from './lib/mobile-trips.js';
import { getIssueFields } from './user-jira.js';
import { spaceById } from './spaces.js';
import { captureTrip, recoverTrip } from './visit-jira.js';
import { updateTechnicianStatus } from './sessions.js';
import { publishGlobal, signRealtimeToken } from '@forge/realtime';
import { hashToken } from './lib/tokens.js';
import { parseCoordinates } from './lib/coordinates.js';

export const mobileTripKey = (accountId) => `mobiletrip:${accountId}`;
export async function readMobileTrip(accountId) { return tripView(await kvs.get(mobileTripKey(accountId))); }

const deps = {
  now: Date.now, id: randomUUID,
  async lock(accountId) {
    try {
      await kvs.set(`${mobileTripKey(accountId)}:lock`, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 60, unit: 'SECONDS' } });
      return true;
    } catch (error) {
      if (error?.responseDetails?.status === 409 || /exist|conflict/i.test(error?.code || '')) return false;
      throw error;
    }
  },
  unlock: (id) => kvs.delete(`${mobileTripKey(id)}:lock`),
  read: (id) => kvs.get(mobileTripKey(id)),
  readTrip: async (id, tripId) => {
    if (!/^[A-Za-z0-9_-]{12,100}$/.test(tripId || '')) return null;
    const trip = await kvs.get(`mobiletriprecord:${tripId}`);
    return trip?.accountId === id ? trip : null;
  },
  async readOperation(id, operationId) {
    const receipt = await kvs.get(`mobileop:${hashToken(`${id}:${operationId}`)}`);
    const trip = receipt ? await kvs.get(`mobiletriprecord:${receipt}`) : null;
    return trip?.accountId === id ? trip : null;
  },
  async write(id, trip, { archived = false } = {}) {
    await kvs.set(`mobiletriprecord:${trip.id}`, trip, { ttl: { value: 90, unit: 'DAYS' } });
    if (!archived) {
      await kvs.set(mobileTripKey(id), trip);
      if (trip.phase === 'starting') await kvs.set(`mobileop:${hashToken(`${id}:${trip.startOperation}`)}`, trip.id, { ttl: { value: 90, unit: 'DAYS' } });
      const indexKey = `mobiletripissue:${trip.issueKey}`;
      const indexed = await kvs.get(indexKey);
      if (!indexed || (indexed.tripId !== trip.id && indexed.startedAt < trip.startedAt)) {
        const mutex = `${indexKey}:lock`;
        let acquired = false;
        try {
          await kvs.set(mutex, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 60, unit: 'SECONDS' } }); acquired = true;
          const current = await kvs.get(indexKey);
          if (!current || current.startedAt < trip.startedAt) await kvs.set(indexKey, { tripId: trip.id, startedAt: trip.startedAt }, { ttl: { value: 90, unit: 'DAYS' } });
        } finally { if (acquired) await kvs.delete(mutex); }
      }
      // Push an invalidation only. Every reader still checks Jira access
      // before returning a coordinate; tokens never carry location data.
      try {
        const channel = `fieldtrip-trip-${trip.issueKey}`;
        const signed = await signRealtimeToken(channel, { issueKey: trip.issueKey }, ['publish']);
        if (signed.token) await publishGlobal(channel, { changed: true }, { token: signed.token });
      } catch { console.warn('Trip view update notification failed; Refresh can recover it.'); }
    }
  },
  async issue(session, key, spaces) {
    const fields = await getIssueFields(session, key, ['project', 'assignee', 'status']);
    const space = spaceById(fields.project?.id, spaces);
    return { projectId: String(fields.project?.id), assigned: Boolean(space) && fields.assignee?.accountId === session.accountId,
      done: fields.status?.statusCategory?.key === 'done',
      trackingAllowed: !space?.visit || String(fields.status?.id) === space.visit.trips.start.toStatus };
  },
  async capture(session, trip, action, reading, spaces) {
    const configuredSpace = spaceById(trip.projectId, spaces);
    const siteField = configuredSpace?.visit?.fields?.siteCoordinates;
    const issue = await getIssueFields(session, trip.issueKey, ['project', 'assignee', 'status', 'summary', ...(siteField ? [siteField, configuredSpace.visit.fields.tripStartedAt] : [])]);
    const site = siteField ? parseCoordinates(issue[siteField]) : null;
    const space = spaceById(issue.project?.id, spaces);
    if (!space || issue.assignee?.accountId !== session.accountId) return { status: 403, body: { error: 'This issue is no longer assigned to you.' } };
    const step = space.visit?.trips?.[action];
    const rememberArrival = async (recordedAt) => {
      if (action === 'end') await updateTechnicianStatus(session, { currentJob: { key: trip.issueKey, summary: issue.summary || trip.issueKey, arrivedAt: recordedAt } });
    };
    if (!step) {
      const recordedAt = new Date().toISOString();
      return { status: 200, body: { recordedAt } };
    }
    // A visit under the two-map check is settled from its frozen trip.
    const recover = async () => {
      const recovered = await recoverTrip({ accountId: session.accountId, issueKey: trip.issueKey, action, trackingTripId: trip.id, spaces, earlierChecks: trip.distanceChecks });
      if (recovered?.status === 200) await rememberArrival(recovered.body.recordedAt);
      return recovered;
    };
    // If Jira committed before an invocation/HTTP response was lost, only
    // this exact trip's forensic record can reconcile that success.
    if (String(issue.status?.id) === step.toStatus) {
      const recovered = await recover();
      if (recovered) return recovered;
      const response = await requestJiraWithDeadline(api.asApp(), route`/rest/api/3/issue/${trip.issueKey}/properties/${`fieldtrip.capture.${action}`}`);
      if (!response.ok) return { status: 503, body: { error: 'Jira has moved the issue, but its capture evidence is temporarily unavailable. Check this trip again.' } };
      const proof = response.ok ? (await response.json()).value : null;
      if (proof?.trackingTripId === trip.id && proof.accountId === session.accountId) {
        await rememberArrival(proof.capturedAt);
        return { status: 200, body: { recordedAt: proof.capturedAt, reconciled: true,
          site, point: { latitude: proof.latitude, longitude: proof.longitude, accuracy: proof.accuracy, recordedAt: proof.capturedAt, isMock: false } } };
      }
      if (action === 'start' && proof?.accountId === session.accountId && siteField &&
          Date.parse(proof.capturedAt) === Date.parse(issue[space.visit.fields.tripStartedAt])) {
        return { status: 200, body: { adopted: true, recordedAt: proof.capturedAt } };
      }
      return { status: 409, body: { error: 'The issue changed outside this trip. Refresh and resolve it.' } };
    }
    const result = await captureTrip({ accountId: session.accountId, issueKey: trip.issueKey, action, reading, spaces,
      operationId: action === 'start' ? trip.startOperation : trip.endOperation,
      ...(action === 'end' ? { tripStartedAt: trip.startCapture?.recordedAt, earlierChecks: trip.distanceChecks } : {}),
      device: { captureSource: session.nativeDeviceId ? 'android' : 'web', trackingTripId: trip.id, deviceTime: Date.parse(reading.recordedAt) } });
    if (result.status === 200) { if (action === 'end') result.body.site ??= site; await rememberArrival(result.body.recordedAt); }
    // Jira moved after the look above: an earlier attempt came through late.
    return result.body.alreadyDone ? ((await recover()) ?? result) : result;
  },
  history: (session, trip, points) => kvs.set(`mobiletrail:${session.accountId}:${trip.id}:${points[points.length - 1].sequence}`,
    { issueKey: trip.issueKey, projectId: trip.projectId, points }, { ttl: { value: 90, unit: 'DAYS' } })
};
export const handleMobileTrip = createMobileTrips(deps);

/**
 * Exact trip location is read only after project-manager and issue access.
 * After End trip on a visit under the two-map check there is no `latest`:
 * the reading that counted is `arrival` (lib/mobile-trips.js arrivalView),
 * with `arrivalDistanceM` from the pin and whether that `isApproximate`.
 * Like the lists, only while the visit is still that technician's.
 */
export async function readIssueTrip(issueKey, spaces) {
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey || '')) throw new Error('Unexpected issue.');
  const response = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/issue/${issueKey}?fields=project,assignee,status`);
  if (!response.ok) throw new Error('Jira did not allow access to this issue.');
  const { fields } = await response.json();
  const projectId = String(fields.project?.id);
  const check = await requestJiraWithDeadline(api.asUser(), route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,ASSIGN_ISSUES`);
  const permissions = check.ok ? (await check.json()).permissions : {};
  if (!permissions?.BROWSE_PROJECTS?.havePermission || !permissions?.ASSIGN_ISSUES?.havePermission) throw new Error('Manager access is required to view trip location.');
  const current = fields.assignee?.accountId ? await kvs.get(mobileTripKey(fields.assignee.accountId)) : null;
  const indexed = current?.issueKey === issueKey ? null : await kvs.get(`mobiletripissue:${issueKey}`);
  const trip = tripView(current?.issueKey === issueKey ? current : indexed ? await kvs.get(`mobiletriprecord:${indexed.tripId}`) : null);
  if (!trip || trip.issueKey !== issueKey || trip.projectId !== projectId) return null;
  if (['starting', 'rejected'].includes(trip.phase)) return null;
  const space = spaceById(projectId, spaces);
  if (trip.phase === 'active' && (trip.accountId !== fields.assignee?.accountId ||
      (space?.visit && String(fields.status?.id) !== space.visit.trips.start.toStatus) || fields.status?.statusCategory?.key === 'done')) {
    trip.phase = 'abandoned'; trip.fresh = false;
  }
  const { deviceId, startOperation, endOperation, startCapture, endCapture, ...visible } = trip;
  if (trip.phase !== 'ended' || !endCapture?.pinState) return visible;
  const arrival = trip.accountId === fields.assignee?.accountId ? arrivalView(endCapture) : null;
  return {
    ...visible, latest: null, arrival,
    arrivalDistanceM: arrival ? endCapture.arrivalDistanceM ?? null : null,
    isApproximate: endCapture.pinState === 'approximate'
  };
}
