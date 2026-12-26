// Trip state is serialized by authenticated technician. Native identity is
// bound to a verifier-authenticated session; a client-supplied ID is never
// proof of ownership. Effects/storage live in the Forge adapter.
import { isValidCoordinate } from './distance.js';
import { MAX_CLOCK_SKEW_MS } from './validate.js';

/** A reading rougher than this says nothing useful about where someone is. */
export const MAX_READING_ACCURACY_M = 1000;

const ID = /^[A-Za-z0-9_-]{12,100}$/;
const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const ok = (body) => ({ status: 200, body });
const fail = (status, error, code = 'INVALID_REQUEST', retryable = false, extra = {}) => ({ status, body: { error, code, retryable, ...extra } });
const OPEN = new Set(['starting', 'active', 'ending', 'interrupted']);

export function tripView(trip, now = Date.now()) {
  if (!trip) return null;
  // `distanceChecks` is for the reliability numbers only (src/pin-metrics.js), `previous` for lastTrip.
  const { distanceChecks, previous, ...shown } = trip;
  const latest = ['starting', 'rejected'].includes(trip.phase) ? null : trip.latest;
  const ageMs = latest ? Math.max(0, now - Date.parse(latest.recordedAt)) : null;
  return { ...shown, latest, ageMs, fresh: trip.phase === 'active' && ageMs !== null && ageMs <= 60000 };
}
/** The trip that says where a technician was last. A start Jira refused never took place: the one before it, or null. */
export const lastTrip = (trip) => (trip?.phase === 'rejected' ? trip.previous : trip) ?? null;
/**
 * Where the technician was at End trip: their own saved reading, as a last
 * known arrival. Never a live position, and never the visit's pin in its
 * place: null without the whole reading. Null on a visit from before the
 * two-map check too (its End trip has no `pinState`, lib/trip-capture.js).
 */
export function arrivalView(endCapture) {
  const { pinState, point } = endCapture ?? {};
  if (!pinState || !isValidCoordinate(point?.latitude, point?.longitude)) return null;
  if (!Number.isFinite(point.accuracy) || !Number.isFinite(Date.parse(point.recordedAt))) return null;
  return { kind: 'arrival', recordedAt: point.recordedAt, accuracy: point.accuracy, latitude: point.latitude, longitude: point.longitude };
}
/**
 * Where dispatch measures from after a trip: the site it ended at, not the
 * arrival, marked when that site is an approximate pin. The arrival goes
 * along to be shown apart from it. Null while there is no ended trip.
 */
export function endedPosition(trip) {
  const { site, pinState } = (trip?.phase === 'ended' && trip.endCapture) || {};
  if (!site) return null;
  const arrival = arrivalView(trip.endCapture);
  return { ...site, accuracy: null, recordedAt: trip.endedAt, receivedAt: trip.endedAt, kind: 'site',
    ...(pinState === 'approximate' ? { isApproximate: true } : {}), ...(arrival ? { arrival } : {}) };
}
/** A project match alone is insufficient: issue security and its current
 * assignee/status must also allow this viewer to use the native position. */
export function positionForIssue(trip, issue, { projectId, enRouteStatus = null, canManage = false, now = Date.now() }) {
  if (!canManage || !issue || trip.issueKey !== issue.key || String(trip.projectId) !== String(projectId) ||
      String(issue.fields?.project?.id) !== String(projectId) || issue.fields?.assignee?.accountId !== trip.accountId) return null;
  if (trip.phase === 'active' && tripView(trip, now).fresh && (!enRouteStatus || String(issue.fields?.status?.id) === String(enRouteStatus))) {
    return { ...trip.latest, receivedAt: trip.latest.recordedAt, kind: 'gps' };
  }
  return endedPosition(trip);
}
function validPoint(point, now, fresh = false) {
  const time = Date.parse(point?.recordedAt);
  return point && point.isMock === false && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180 && Number.isFinite(point.accuracy) &&
    point.accuracy >= 0 && point.accuracy <= MAX_READING_ACCURACY_M && Number.isFinite(time) && time <= now + MAX_CLOCK_SKEW_MS && now - time <= (fresh ? 120000 : 86400000);
}
const noReading = (label) => `${label} needs your location within ${MAX_READING_ACCURACY_M} m and the right time on your device. Turn on precise location and automatic date and time, then try again.`;
export function createMobileTrips(deps) {
  // `spaces`: this site's settings, read once by the caller.
  return async function handle(session, action, body = {}, spaces = {}) {
    const accountId = session.accountId, now = deps.now();
    const deviceIdentity = session.nativeDeviceId || session.trackingDeviceId;
    if (!(await deps.lock(accountId))) return fail(409, 'Trip is being updated. Try again.', 'BUSY', true);
    try {
      let trip = await deps.read(accountId);
      const owned = () => Boolean(deviceIdentity && trip?.deviceId === deviceIdentity);
      const reply = (extra = {}) => {
        let view = tripView(trip, now);
        if (view && !owned()) {
          const { deviceId, startOperation, endOperation, startFailure, ...publicView } = view;
          view = publicView;
        }
        return ok({ trip: view, owned: owned(), ...extra });
      };
      // An open trip whose visit was cancelled, closed, reassigned or moved on
      // in Jira is over: released, so it cannot block the next one. One Jira
      // read, only while a trip is open. Not when Jira gives no answer, nor
      // while a Start or End trip is still being settled.
      const releaseIfMovedOn = async () => {
        if (!['active', 'interrupted'].includes(trip?.phase) || !trip.startCapture || trip.endOperation) return;
        let issue;
        try { issue = await deps.issue(session, trip.issueKey, spaces); } catch { return; }
        if (!issue || (issue.assigned && !issue.done && issue.trackingAllowed !== false)) return;
        trip.phase = 'abandoned'; trip.endedAt = new Date(now).toISOString(); trip.reason = 'issue-changed';
        await deps.write(accountId, trip);
      };
      if (action === 'get') { await releaseIfMovedOn(); return reply(); }
      if (!deviceIdentity || body.deviceId !== deviceIdentity || !ID.test(body.deviceId || '')) return fail(403, 'Sign in on this device before sharing location.', 'DEVICE_MISMATCH');
      if (action === 'start') {
        if (!ID.test(body.operationId || '') || !KEY.test(body.issueKey || '') || !validPoint(body.reading, now, true)) return fail(400, noReading('Start trip'));
        if (trip?.startOperation !== body.operationId) await releaseIfMovedOn();
        const receipt = trip?.startOperation === body.operationId ? trip : await deps.readOperation?.(accountId, body.operationId);
        if (receipt) {
          if (receipt.deviceId !== deviceIdentity || receipt.issueKey !== body.issueKey) return fail(403, 'This Start trip operation belongs to another device.', 'DEVICE_MISMATCH');
          trip = receipt;
          if (trip.startFailure) return trip.startFailure;
          if (trip.startCapture || !OPEN.has(trip.phase)) return reply({ capture: trip.startCapture });
        } else if (trip && OPEN.has(trip.phase)) return fail(409, 'End or release your existing trip before starting another.', 'ACTIVE_TRIP');
        if (!receipt) {
          const issue = await deps.issue(session, body.issueKey, spaces);
          if (!issue?.assigned) return fail(403, 'Only the assigned technician can start this issue.', 'ISSUE_CHANGED');
          if (issue.done) return fail(409, 'This issue is already complete.', 'ISSUE_CHANGED');
          // For lastTrip, should Jira refuse this start.
          const { previous, ...last } = trip ?? {};
          trip = { id: deps.id(), accountId, deviceId: deviceIdentity, issueKey: body.issueKey, projectId: issue.projectId,
            phase: 'starting', startedAt: new Date(now).toISOString(), startOperation: body.operationId, sequence: 0, latest: body.reading,
            previous: trip?.phase === 'rejected' ? previous : trip && last };
        }
        trip.phase = 'starting'; await deps.write(accountId, trip);
        const captured = await deps.capture(session, trip, 'start', body.reading, spaces);
        if (captured.status !== 200) {
          const refusal = fail(captured.status, captured.body.error || 'Jira did not accept Start trip.', captured.status < 500 ? 'CAPTURE_REFUSED' : 'TEMPORARY', captured.status >= 500);
          if (captured.status < 500) { trip.phase = 'rejected'; trip.startFailure = refusal; await deps.write(accountId, trip); }
          return refusal;
        }
        trip.phase = 'active'; delete trip.previous; trip.startCapture = captured.body; trip.latest = captured.body.point || body.reading;
        await deps.write(accountId, trip); return reply({ capture: captured.body });
      }
      if (action === 'abandon') {
        if (!trip || trip.id !== body.tripId) return fail(404, 'No current trip to release.', 'NO_TRIP');
        if (!['ended', 'abandoned'].includes(trip.phase)) {
          trip.phase = 'abandoned'; trip.endedAt = new Date(now).toISOString(); trip.reason = 'sharing-released';
          await deps.write(accountId, trip);
        }
        return reply();
      }
      let archived = false;
      if (action === 'points' && trip?.id !== body.tripId && deps.readTrip) { trip = await deps.readTrip(accountId, body.tripId); archived = true; }
      if (!trip || trip.accountId !== accountId || trip.id !== body.tripId || !owned()) return fail(403, 'This device does not own that trip.', 'DEVICE_MISMATCH');
      if (action === 'points') {
        if (!Array.isArray(body.points) || body.points.length > 60 || body.points.some((point) => !validPoint(point, now) || !Number.isSafeInteger(point.sequence) || point.sequence < 1 || Date.parse(point.recordedAt) < Date.parse(trip.startedAt) - 120000)) return fail(400, 'Invalid or expired trip location batch.', 'INVALID_POINTS');
        if (['starting', 'ending'].includes(trip.phase)) return fail(409, 'Resolve the pending trip operation first.', 'TRIP_PENDING', true);
        if (!['active', 'ended', 'interrupted', 'abandoned'].includes(trip.phase)) return fail(409, 'This trip is not sharing location.', 'TRIP_TERMINAL');
        if (trip.phase === 'active') {
          let issue;
          try { issue = await deps.issue(session, trip.issueKey, spaces); }
          catch (error) { if (![403, 404].includes(error.status)) throw error; }
          if (!issue?.assigned || issue.done || issue.trackingAllowed === false || String(issue.projectId) !== String(trip.projectId)) {
            trip.phase = 'abandoned'; trip.endedAt = new Date(now).toISOString(); trip.reason = 'issue-changed';
            await deps.write(accountId, trip);
            return fail(409, 'This issue is no longer assigned and en route. Sharing stopped.', 'ISSUE_CHANGED', false, { trip: tripView(trip, now) });
          }
        }
        const pending = body.points.filter((point) => point.sequence > trip.sequence).sort((a, b) => a.sequence - b.sequence)
          .filter((point, index, all) => !index || point.sequence !== all[index - 1].sequence);
        const cutoff = trip.phase === 'active' ? Infinity : Date.parse(trip.endedAt || trip.interruptedAt);
        const points = pending.filter((point) => Date.parse(point.recordedAt) <= cutoff);
        if (points.length) await deps.history(session, trip, points);
        if (pending.length) {
          trip.sequence = pending[pending.length - 1].sequence;
          if (trip.phase === 'active') for (const point of points) if (!trip.latest || Date.parse(point.recordedAt) > Date.parse(trip.latest.recordedAt)) trip.latest = point;
          trip.receivedAt = new Date(now).toISOString();
          await deps.write(accountId, trip, { archived });
        }
        return reply({ saved: points.length, discarded: pending.length - points.length, acknowledgedThrough: trip.sequence });
      }
      if (action === 'interrupt') {
        if (!OPEN.has(trip.phase)) return reply();
        trip.phase = 'interrupted'; trip.interruptedAt = new Date(now).toISOString();
        await deps.write(accountId, trip); return reply();
      }
      if (action === 'resume') {
        if (trip.phase !== 'interrupted' || !trip.startCapture || trip.endOperation || !validPoint(body.reading, now, true)) return fail(409, 'Resolve pending Start/End trip first, or provide fresh location.', 'TRIP_PENDING');
        const issue = await deps.issue(session, trip.issueKey, spaces);
        if (!issue?.assigned || issue.done || issue.trackingAllowed === false) return fail(409, 'This issue is no longer assigned and en route. Release the trip.', 'ISSUE_CHANGED');
        trip.phase = 'active'; trip.latest = body.reading;
        await deps.write(accountId, trip); return reply();
      }
      if (action === 'end') {
        if (!ID.test(body.operationId || '') || !validPoint(body.reading, now, true)) return fail(400, noReading('End trip'));
        if (trip.phase === 'ended') return trip.endOperation === body.operationId ? reply({ capture: trip.endCapture }) : fail(409, 'This trip already ended.', 'TRIP_TERMINAL');
        if (!['active', 'ending', 'interrupted'].includes(trip.phase) || !trip.startCapture) return fail(409, 'Resolve the pending Start trip first.', 'TRIP_PENDING');
        if (trip.endOperation && trip.endOperation !== body.operationId) return fail(409, 'Reconcile the existing End trip first.', 'TRIP_PENDING', true);
        if (trip.phase !== 'ending') trip.endFromPhase = trip.phase;
        trip.phase = 'ending'; trip.endOperation = body.operationId;
        await deps.write(accountId, trip);
        const captured = await deps.capture(session, trip, 'end', body.reading, spaces);
        if (captured.status !== 200) {
          if (captured.status < 500) {
            trip.phase = trip.endFromPhase || 'interrupted'; delete trip.endOperation; delete trip.endFromPhase;
            // This tap is over; the next one learns that it was not the first at the 50 m check.
            if (captured.isDistanceChecked) trip.distanceChecks = (trip.distanceChecks ?? 0) + 1;
            await deps.write(accountId, trip);
          }
          return fail(captured.status, captured.body.error || 'Jira did not accept End trip.', captured.status < 500 ? 'CAPTURE_REFUSED' : 'TEMPORARY', captured.status >= 500);
        }
        trip.phase = 'ended'; trip.endedAt = new Date(now).toISOString(); trip.latest = captured.body.point || body.reading; trip.endCapture = captured.body;
        await deps.write(accountId, trip); return reply({ capture: captured.body });
      }
      return fail(404, 'Unknown trip operation.');
    } finally { await deps.unlock(accountId); }
  };
}
