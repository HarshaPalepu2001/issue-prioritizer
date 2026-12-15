import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTechnicianStatus, listTechnicianLocations } from '../src/sessions.js';
import { forDispatcher } from '../src/lib/technician-status.js';

function recentIso(offsetMs = -5000) {
  return new Date(Date.now() + offsetMs).toISOString();
}

test('getTechnicianStatus returns active gps position when technician is off duty or duty is missing', async () => {
  const recordedAt = recentIso(-5000);
  const nativeTrip = {
    id: 'trip-1',
    accountId: 'tech-1',
    issueKey: 'FV-10',
    projectId: '10001',
    phase: 'active',
    latest: { latitude: 12.9716, longitude: 77.5946, accuracy: 9, recordedAt, isMock: false }
  };

  const offDuty = await getTechnicianStatus('tech-1', 'Asia/Kolkata', {
    readDuty: async () => ({ accountId: 'tech-1', displayName: 'Asha', onDuty: false, dayStartedAt: recentIso(-3600000), dayEndedAt: recentIso(-1800000) }),
    readPosition: async () => null,
    readJobs: async () => null,
    readNativeTrip: async () => nativeTrip
  });
  assert.equal(offDuty.onDuty, false);
  assert.equal(offDuty.displayName, 'Asha');
  assert.equal(offDuty.latitude, 12.9716);
  assert.equal(offDuty.longitude, 77.5946);
  assert.equal(offDuty.positionKind, 'gps');

  const noDuty = await getTechnicianStatus('tech-1', 'Asia/Kolkata', {
    readDuty: async () => null,
    readPosition: async () => null,
    readJobs: async () => null,
    readNativeTrip: async () => nativeTrip
  });
  assert.equal(noDuty.onDuty, false);
  assert.equal(noDuty.latitude, 12.9716);
  assert.equal(noDuty.positionKind, 'gps');
});

test('getTechnicianStatus returns active gps position even when receivedAt is before dayStartedAt', async () => {
  const recordedAt = recentIso(-10000);
  const dayStartedAt = recentIso(-2000);
  const nativeTrip = {
    id: 'trip-2',
    accountId: 'tech-2',
    issueKey: 'FV-11',
    projectId: '10001',
    phase: 'active',
    latest: { latitude: 12.98, longitude: 77.61, accuracy: 7, recordedAt, isMock: false }
  };

  const status = await getTechnicianStatus('tech-2', 'Asia/Kolkata', {
    readDuty: async () => ({ accountId: 'tech-2', displayName: 'Ravi', onDuty: true, dayStartedAt }),
    readPosition: async () => null,
    readJobs: async () => null,
    readNativeTrip: async () => nativeTrip
  });
  assert.equal(status.onDuty, true);
  assert.equal(status.latitude, 12.98);
  assert.equal(status.longitude, 77.61);
  assert.equal(status.positionKind, 'gps');
});

test('getTechnicianStatus keeps ended site trip position hidden when off duty', async () => {
  const endedAt = recentIso(-10000);
  const endedTrip = {
    id: 'trip-3',
    accountId: 'tech-3',
    issueKey: 'FV-12',
    projectId: '10001',
    phase: 'ended',
    endedAt,
    endCapture: { site: { latitude: 12.95, longitude: 77.65 } }
  };

  const offDuty = await getTechnicianStatus('tech-3', 'Asia/Kolkata', {
    readDuty: async () => ({ accountId: 'tech-3', displayName: 'Meera', onDuty: false, dayStartedAt: recentIso(-3600000), dayEndedAt: endedAt }),
    readPosition: async () => null,
    readJobs: async () => null,
    readNativeTrip: async () => endedTrip
  });
  assert.equal(offDuty.onDuty, false);
  assert.equal(offDuty.latitude, null);
  assert.equal(offDuty.longitude, null);

  const onDuty = await getTechnicianStatus('tech-3', 'Asia/Kolkata', {
    readDuty: async () => ({ accountId: 'tech-3', displayName: 'Meera', onDuty: true, dayStartedAt: recentIso(-3600000) }),
    readPosition: async () => null,
    readJobs: async () => null,
    readNativeTrip: async () => endedTrip
  });
  assert.equal(onDuty.latitude, 12.95);
  assert.equal(onDuty.positionKind, 'site');
});

test('listTechnicianLocations includes active trips without duty/jobs records, off-duty active trips, and pre-dayStartedAt fixes while keeping ended site trips hidden off duty', async () => {
  const gpsOffDutyAt = recentIso(-4000);
  const gpsPreStartAt = recentIso(-8000);
  const dayStartedAfterGps = recentIso(-2000);
  const gpsNoDutyAt = recentIso(-1000);
  const endedSiteAt = recentIso(-15000);

  const duties = new Map([
    ['tech-offduty-active', { accountId: 'tech-offduty-active', displayName: 'OffDuty Active', onDuty: false, dayStartedAt: recentIso(-7200000), dayEndedAt: recentIso(-3600000) }],
    ['tech-prestart-active', { accountId: 'tech-prestart-active', displayName: 'PreStart Active', onDuty: true, dayStartedAt: dayStartedAfterGps }],
    ['tech-offduty-ended', { accountId: 'tech-offduty-ended', displayName: 'OffDuty Ended', onDuty: false, dayStartedAt: recentIso(-7200000), dayEndedAt: endedSiteAt }]
  ]);
  const positions = new Map();
  const jobs = new Map();
  const nativeTrips = new Map([
    ['tech-offduty-active', { id: 't1', accountId: 'tech-offduty-active', issueKey: 'FV-1', projectId: '10001', phase: 'active' }],
    ['tech-prestart-active', { id: 't2', accountId: 'tech-prestart-active', issueKey: 'FV-2', projectId: '10001', phase: 'active' }],
    ['tech-noduty-active', { id: 't3', accountId: 'tech-noduty-active', issueKey: 'FV-3', projectId: '10001', phase: 'active' }],
    ['tech-offduty-ended', { id: 't4', accountId: 'tech-offduty-ended', issueKey: 'FV-4', projectId: '10001', phase: 'ended' }]
  ]);

  const authorized = new Map([
    ['tech-offduty-active', { position: { latitude: 12.91, longitude: 77.51, accuracy: 8, recordedAt: gpsOffDutyAt, receivedAt: gpsOffDutyAt, kind: 'gps' }, displayName: 'Jira OffDuty' }],
    ['tech-prestart-active', { position: { latitude: 12.92, longitude: 77.52, accuracy: 10, recordedAt: gpsPreStartAt, receivedAt: gpsPreStartAt, kind: 'gps' }, displayName: 'Jira PreStart' }],
    ['tech-noduty-active', { position: { latitude: 12.93, longitude: 77.53, accuracy: 6, recordedAt: gpsNoDutyAt, receivedAt: gpsNoDutyAt, kind: 'gps' }, displayName: 'Priya Nair' }],
    ['tech-offduty-ended', { position: { latitude: 12.94, longitude: 77.54, accuracy: null, recordedAt: endedSiteAt, receivedAt: endedSiteAt, kind: 'site' }, displayName: 'Jira Ended' }]
  ]);

  const result = await listTechnicianLocations(
    { projectId: '10001' },
    {
      readAll: async (prefix) => {
        if (prefix === 'techduty:') return duties;
        if (prefix === 'techpos:') return positions;
        if (prefix === 'techloc:') return jobs;
        if (prefix === 'mobiletrip:') return nativeTrips;
        return new Map();
      },
      authorize: async () => authorized
    }
  );

  const byId = new Map(result.map((entry) => [entry.accountId, entry]));

  // Active trip with onDuty: false -> visible
  assert.equal(byId.get('tech-offduty-active')?.latitude, 12.91);
  assert.equal(byId.get('tech-offduty-active')?.positionKind, 'gps');
  assert.equal(forDispatcher(byId.get('tech-offduty-active')).latitude, 12.91);

  // Active trip with receivedAt < dayStartedAt -> visible
  assert.equal(byId.get('tech-prestart-active')?.latitude, 12.92);
  assert.equal(byId.get('tech-prestart-active')?.positionKind, 'gps');
  assert.equal(forDispatcher(byId.get('tech-prestart-active')).latitude, 12.92);

  // Active trip missing techduty: and techloc: -> still included with Jira displayName
  assert.ok(byId.has('tech-noduty-active'));
  assert.equal(byId.get('tech-noduty-active')?.displayName, 'Priya Nair');
  assert.equal(byId.get('tech-noduty-active')?.onDuty, false);
  assert.equal(byId.get('tech-noduty-active')?.latitude, 12.93);
  assert.equal(forDispatcher(byId.get('tech-noduty-active')).latitude, 12.93);

  // Ended kind: 'site' trip when off duty -> hidden
  assert.equal(byId.get('tech-offduty-ended')?.latitude, null);
  assert.equal(byId.get('tech-offduty-ended')?.longitude, null);
  assert.equal(forDispatcher(byId.get('tech-offduty-ended')).latitude, null);

  // Sorted most recently seen first
  assert.equal(result[0].accountId, 'tech-noduty-active');
});
