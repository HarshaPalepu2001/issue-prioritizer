import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './fake-page.js';

const TOKEN = 'a'.repeat(43);
const ME = { displayName: 'Asha', jobsVersion: 1, jobOrder: 'sla', tripMode: 'best', jobOrders: [{ value: 'sla', label: 'SLA' }], places: [], onDuty: true };
const BEST_ME = {
  accountId: 'acc-1',
  trackingDeviceId: 'browser-1',
  displayName: 'Asha',
  jobsVersion: 1,
  jobOrder: 'best',
  tripMode: 'best',
  jobOrders: [
    { value: 'best', label: 'Best trip', distance: true },
    { value: 'round', label: 'Round trip', distance: true },
    { value: 'sla', label: 'SLA' }
  ],
  places: [],
  onDuty: false
};
const JOBS = { jobs: [{ key: 'DIST-44', summary: 'Fix fridge', status: 'Assigned', slas: [], latitude: 12.97, longitude: 77.6 }], doneToday: [], order: 'sla', version: 1 };

function native(command, args) {
  if (command === 'session') return { signedIn: true, version: 1 };
  if (command === 'tripStatus') return { trip: { id: 'trip-123', issueKey: 'DIST-44', phase: 'active', latest: { recordedAt: new Date().toISOString(), accuracy: 12 } } };
  if (command === 'api') return { status: 200, body: args.path === '/api/me' ? ME : JOBS };
  return {};
}

async function flush(page, ticks = 5) {
  for (let i = 0; i < ticks; i += 1) await page.settle();
}

function collectActions(node, out = []) {
  if (!node) return out;
  if (node.tagName === 'button' || node.tagName === 'a') out.push(node);
  for (const child of node.children || []) collectActions(child, out);
  return out;
}

function actionLabels(node) {
  return collectActions(node).map((el) => el.textContent).filter((label) => label !== 'Fix fridge');
}

function makeGeolocation({ coords = { latitude: 12.9716, longitude: 77.5946, accuracy: 14, speed: 0 }, timestamp = Date.parse('2026-12-09T10:00:00.000Z'), error = null } = {}) {
  const calls = [];
  return {
    calls,
    getCurrentPosition(success, failure, options) {
      calls.push(options || {});
      if (error) failure(error);
      else success({ coords, timestamp });
    },
    watchPosition() { return 1; },
    clearWatch() {}
  };
}
test('wrapper opens through native session and transport without exposing or storing its token', async () => {
  const page = openPage({ native }); await page.settle(); await page.settle();
  assert.ok(page.nativeCalls.some((call) => call.command === 'session'));
  assert.ok(page.nativeCalls.some((call) => call.command === 'api' && call.args.path === '/api/me'));
  assert.equal(page.requests.length, 0);
  assert.equal(page.localStorage.getItem('fs_session'), null);
  assert.match(page.byId('jobs').textContent, /DIST-44/);
});
test('healthy trip runs without a separate sharing panel and keeps the service worker out of native mode', async () => {
  const page = openPage({ native }); await page.settle(); await page.settle();
  assert.equal(page.byId('nativeTrip').classList.contains('hidden'), true);
  assert.deepEqual(actionLabels(page.byId('nativeTrip')), []);
  assert.ok(actionLabels(page.byId('jobs')).includes('End trip'));
  assert.deepEqual(page.serviceWorker.registered, []);
  assert.equal(page.nativeCalls.some((call) => call.command === 'api' && call.args.path === '/api/location'), false);
});
test('overdue location stays visible without an option to stop sharing', async () => {
  const page = openPage({ native: (cmd, args) => cmd === 'tripStatus' ? { trip: { id: 'trip-123', issueKey: 'DIST-44', phase: 'active', latest: { recordedAt: '2020-01-01T00:00:00Z', accuracy: 10 } } } : native(cmd, args) });
  await page.settle(); await page.settle();
  assert.match(page.byId('nativeTrip').textContent, /overdue/);
  assert.deepEqual(actionLabels(page.byId('nativeTrip')), ['End trip']);
});
test('Android start day goes on duty even when the phone cannot say where it is, and says what that costs', async () => {
  const page = openPage({ native: (cmd, args) => {
    if (cmd === 'location') throw new Error("Turn on your phone's location.");
    return native(cmd, args);
  } });
  await flush(page);
  page.byId('startDay').listeners.click[0](); await flush(page);
  const request = page.nativeCalls.find((call) => call.command === 'api' && call.args.path === '/api/day/start');
  assert.deepEqual(request.args.body, {});
  assert.equal(page.byId('dutyText').textContent, 'On duty');
  assert.match(page.byId('banner').textContent, /dispatch can’t measure from you until your first trip\. Turn on your phone's location\./);
});
test('plain jobs retain the existing Jira arrival action in the wrapper', async () => {
  const page = openPage({ native }); await page.settle(); await page.settle();
  assert.match(page.byId('jobs').textContent, /I've arrived/);
});
test('cached browser identity cannot initialize tracking before the session is confirmed', async () => {
  let answerMe;
  const old = { ...ME, accountId: 'old-account', trackingDeviceId: 'browser-old-identity' };
  const saved = JSON.stringify({ me: old, jobs: JOBS, jobsAt: new Date().toISOString() });
  const page = openPage({ storage: { fs_session: 'a'.repeat(43), fs_saved_day: saved }, respond: (url) => {
    if (url.includes('/api/me')) return new Promise((resolve) => { answerMe = resolve; });
    if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
    return { body: JOBS };
  } });
  await page.settle();
  assert.equal(page.requests.some((request) => request.url.includes('/api/mobile/trip')), false);
  answerMe({ body: { ...ME, accountId: 'new-account', trackingDeviceId: 'browser-new-identity' } });
  await page.settle(); await page.settle();
  assert.equal(page.requests.some((request) => request.url.includes('/api/mobile/trip')), true);
});

test('planning GPS fix runs on page open when jobOrder is best (native and browser) without touching live tracking', async () => {
  const bestJobs = { ...JOBS, order: 'best' };
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'location') return { latitude: 12.9716, longitude: 77.5946, accuracy: 11, recordedAt: '2026-12-09T10:00:00.000Z', isMock: false };
      if (cmd === 'api' && args.path === '/api/me') return { status: 200, body: BEST_ME };
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: bestJobs };
      return native(cmd, args);
    }
  });
  await flush(page);

  assert.equal(page.nativeCalls.filter((call) => call.command === 'location').length, 1);
  const jobCalls = page.nativeCalls.filter((call) => call.command === 'api' && call.args.path.startsWith('/api/jobs'));
  assert.ok(jobCalls.some((call) => /lat=12\.9716&lon=77\.5946&acc=11&at=/.test(call.args.path)), jobCalls.map((c) => c.args.path).join(', '));
  assert.equal(page.nativeCalls.some((call) => call.command === 'api' && /\/api\/(location|mobile\/trip\/points|mobile\/trips\/)/.test(call.args.path)), false);

  const geo = makeGeolocation();
  const browser = openPage({
    storage: { fs_session: TOKEN },
    geolocation: geo,
    respond: (url) => {
      if (url.includes('/api/me')) return { body: BEST_ME };
      if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
      return { body: bestJobs };
    }
  });
  await flush(browser);

  assert.equal(geo.calls.length, 1);
  assert.ok(browser.requests.some((req) => req.url.includes('/api/jobs?') && /lat=12\.9716&lon=77\.5946&acc=14&at=/.test(req.url)));
  assert.equal(browser.requests.some((req) => /\/api\/(location|mobile\/trip\/points|mobile\/trips\/)/.test(req.url)), false);
});

test('Start my day sends where it was pressed, plans from the same reading, and never uploads live points', async () => {
  const bestJobs = { ...JOBS, order: 'best' };
  const geo = makeGeolocation();
  const page = openPage({
    storage: { fs_session: TOKEN },
    geolocation: geo,
    respond: (url) => {
      if (url.includes('/api/me')) return { body: BEST_ME };
      if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
      if (url.includes('/api/day/start')) return { body: { dayStartedAt: '2026-12-09T10:05:00.000Z', located: true } };
      return { body: bestJobs };
    }
  });
  await flush(page);

  const openJobsCount = page.requests.filter((req) => req.url.includes('/api/jobs')).length;
  const openGeoCount = geo.calls.length;
  page.byId('startDay').listeners.click[0]();
  await flush(page);

  const dayStart = page.requests.find((req) => req.url.includes('/api/day/start'));
  assert.ok(dayStart);
  const { points } = JSON.parse(dayStart.body);
  assert.deepEqual(points.map((point) => [point.latitude, point.longitude, point.accuracy]), [[12.9716, 77.5946, 14]]);
  assert.equal(page.byId('banner').textContent, 'You are on duty.');
  assert.ok(geo.calls.length > openGeoCount, 'read when it is pressed');
  const afterStartJobs = page.requests.filter((req) => req.url.includes('/api/jobs')).slice(openJobsCount);
  assert.ok(afterStartJobs.some((req) => /lat=12\.9716&lon=77\.5946&acc=14&at=/.test(req.url)));
  assert.equal(page.requests.some((req) => /\/api\/(location|mobile\/trip\/points|mobile\/trips\/)/.test(req.url)), false);
});

test('switching order to Best trip reads fresh planning GPS and sends lat/lon/acc/at to /api/jobs', async () => {
  const slaMe = { ...BEST_ME, jobOrder: 'sla' };
  const geo = makeGeolocation();
  const page = openPage({
    storage: { fs_session: TOKEN },
    geolocation: geo,
    respond: (url) => {
      if (url.includes('/api/me')) return { body: slaMe };
      if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
      if (url.includes('/api/preferences')) return { body: { ok: true } };
      return { body: { ...JOBS, order: url.includes('order=best') ? 'best' : 'sla' } };
    }
  });
  await flush(page);

  assert.equal(geo.calls.length, 0);
  page.byId('order').value = 'distance';
  page.byId('order').listeners.change[0]();
  await flush(page);

  assert.equal(geo.calls.length, 1);
  const pref = page.requests.find((req) => req.url.includes('/api/preferences'));
  assert.equal(pref.body, JSON.stringify({ jobOrder: 'best' }));
  assert.ok(page.requests.some((req) => req.url.includes('/api/jobs?order=best&lat=12.9716&lon=77.5946&acc=14&at=')));
  assert.equal(page.requests.some((req) => /\/api\/(location|mobile\/trip\/points|mobile\/trips\/)/.test(req.url)), false);
});

test('GPS denied on Start my day or switching to Best trip still loads jobs, and Start my day says dispatch cannot measure', async () => {
  const deniedGeo = makeGeolocation({ error: { code: 1 } });
  const slaMe = { ...BEST_ME, jobOrder: 'sla' };
  const page = openPage({
    storage: { fs_session: TOKEN },
    geolocation: deniedGeo,
    respond: (url) => {
      if (url.includes('/api/me')) return { body: slaMe };
      if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
      if (url.includes('/api/day/start')) return { body: { dayStartedAt: '2026-12-09T10:05:00.000Z' } };
      if (url.includes('/api/preferences')) return { body: { ok: true } };
      return { body: JOBS };
    }
  });
  await flush(page);

  page.byId('order').value = 'distance';
  page.byId('order').listeners.change[0]();
  await flush(page);
  assert.ok(page.requests.some((req) => req.url.endsWith('/api/jobs?order=best&nav=2')));
  assert.match(page.byId('jobs').textContent, /DIST-44/);
  assert.equal(page.byId('banner').classList.contains('error'), false);

  const beforeStartCount = page.requests.filter((req) => req.url.includes('/api/jobs')).length;
  page.byId('startDay').listeners.click[0]();
  await flush(page);
  assert.equal(page.byId('dutyText').textContent, 'On duty');
  assert.ok(page.requests.filter((req) => req.url.includes('/api/jobs')).length > beforeStartCount);
  assert.equal(page.requests.find((req) => req.url.includes('/api/day/start')).body, '{}');
  assert.match(page.byId('banner').textContent, /^You are on duty, but dispatch can’t measure from you until your first trip\. Location permission is off\./);
});

test('loadJobs sequence guard prevents an earlier slow locationless response from overwriting a newer planned list', async () => {
  let answerFirstJobs;
  const geo = makeGeolocation();
  const staleJobs = { jobs: [{ key: 'FV-STALE', summary: 'Old order', status: 'Assigned', slas: [], latitude: 12.9, longitude: 77.5 }], doneToday: [], order: 'best', version: 1 };
  const plannedJobs = { jobs: [{ key: 'FV-PLANNED', summary: 'Closest stop', status: 'Assigned', slas: [], latitude: 12.97, longitude: 77.6, distanceKm: 1.4, travelMinutes: 5 }], doneToday: [], order: 'best', version: 1 };

  const page = openPage({
    storage: { fs_session: TOKEN },
    geolocation: geo,
    respond: (url) => {
      if (url.includes('/api/me')) return { body: BEST_ME };
      if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
      if (url.includes('/api/jobs') && !url.includes('lat=')) {
        return new Promise((resolve) => { answerFirstJobs = resolve; });
      }
      return { body: plannedJobs };
    }
  });
  await flush(page);

  assert.match(page.byId('jobs').textContent, /FV-PLANNED/);
  assert.doesNotMatch(page.byId('jobs').textContent, /FV-STALE/);

  answerFirstJobs({ body: staleJobs });
  await flush(page);

  assert.match(page.byId('jobs').textContent, /FV-PLANNED/);
  assert.doesNotMatch(page.byId('jobs').textContent, /FV-STALE/);
  const saved = JSON.parse(page.localStorage.getItem('fs_saved_day'));
  assert.equal(saved.jobs.jobs[0].key, 'FV-PLANNED');
});

test('travelActions and Details sheet never render End trip for abandoned or rejected native trips', async () => {
  for (const phase of ['abandoned', 'rejected']) {
    for (const action of ['end', 'start']) {
      const visitJob = { key: 'FV-10', summary: 'Fix fridge', status: action === 'end' ? 'En Route' : 'Assigned', visit: true, trip: { action }, slas: [], latitude: 12.97, longitude: 77.6 };
      const page = openPage({
        native: (cmd, args) => {
          if (cmd === 'tripStatus') return { trip: { id: 't1', issueKey: 'FV-10', phase } };
          if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [visitJob] } };
          return native(cmd, args);
        }
      });
      await flush(page);

      const cardLabels = actionLabels(page.byId('jobs'));
      assert.equal(cardLabels.includes('End trip'), false, `${phase}/${action} card must not show End trip`);
      assert.deepEqual(cardLabels, action === 'end' ? ['Resume sharing', 'Navigate', 'Details'] : ['Start trip', 'Navigate', 'Details']);

      const detailsButton = collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Details');
      detailsButton.onclick();
      await flush(page, 2);
      const sheetLabels = actionLabels(page.byId('sheetContent'));
      assert.equal(sheetLabels.includes('End trip'), false, `${phase}/${action} details sheet must not show End trip`);
      assert.equal(sheetLabels.includes('Start trip'), action === 'start');
      assert.equal(sheetLabels.includes('Resume sharing'), action === 'end');
    }
  }
});

test('In Progress visit with null nativeTrip never renders Start trip or End trip', async () => {
  const inProgressJob = { key: 'FV-20', summary: 'Fix fridge', status: 'In Progress', visit: true, trip: { action: null }, slas: [], latitude: 12.97, longitude: 77.6 };
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'tripStatus') return { trip: null };
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [inProgressJob] } };
      return native(cmd, args);
    }
  });
  await flush(page);

  const cardLabels = actionLabels(page.byId('jobs'));
  assert.deepEqual(cardLabels, ['Navigate', 'Details']);
  const detailsButton = collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Details');
  detailsButton.onclick();
  await flush(page, 2);
  const sheetLabels = actionLabels(page.byId('sheetContent'));
  assert.equal(sheetLabels.includes('Start trip'), false);
  assert.equal(sheetLabels.includes('End trip'), false);
  assert.ok(sheetLabels.includes('Navigate'));
});

test('non-owning observer tab (owned: false) never renders End trip on card or sheet', async () => {
  const enRouteJob = { key: 'FV-30', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end' }, slas: [], latitude: 12.97, longitude: 77.6 };
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'tripStatus') return { trip: { id: 't1', issueKey: 'FV-30', phase: 'active', owned: false, latest: { recordedAt: new Date().toISOString(), accuracy: 10 } } };
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [enRouteJob] } };
      return native(cmd, args);
    }
  });
  await flush(page);

  assert.match(page.byId('nativeTrip').textContent, /Trip in another window or device · FV-30/);
  assert.equal(actionLabels(page.byId('nativeTrip')).includes('End trip'), false);
  assert.deepEqual(actionLabels(page.byId('jobs')), ['Navigate', 'Details']);

  const detailsButton = collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Details');
  detailsButton.onclick();
  await flush(page, 2);
  assert.equal(actionLabels(page.byId('sheetContent')).includes('End trip'), false);
});

test('owned interrupted trip with startCapture allows End trip cleanly', async () => {
  const enRouteJob = { key: 'FV-40', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end' }, slas: [], latitude: 12.97, longitude: 77.6 };
  let endedCalled = false;
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'tripStatus') {
        return {
          trip: {
            id: 't40',
            issueKey: 'FV-40',
            phase: 'interrupted',
            owned: true,
            startCapture: { recordedAt: new Date().toISOString() },
            latest: { recordedAt: new Date().toISOString(), accuracy: 10 }
          }
        };
      }
      if (cmd === 'tripEnd') {
        endedCalled = true;
        return { trip: { id: 't40', issueKey: 'FV-40', phase: 'ended' }, capture: { recordedAt: new Date().toISOString() } };
      }
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [enRouteJob] } };
      return native(cmd, args);
    }
  });
  await flush(page);

  assert.deepEqual(actionLabels(page.byId('jobs')), ['End trip', 'Navigate', 'Details']);
  const endBtn = collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'End trip');
  endBtn.onclick();
  await flush(page, 2);
  assert.equal(page.byId('sheetTitle').textContent, 'End trip?');
  const confirmBtn = collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'End trip');
  assert.ok(confirmBtn);
  confirmBtn.onclick();
  await flush(page);
  assert.equal(endedCalled, true);
});

test('End trip asks the app for the accuracy the space needs, and says it is reading GPS', async () => {
  const enRouteJob = { key: 'FV-41', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end', maxAccuracyM: 50, arrivalRadiusM: 50 }, slas: [], latitude: 12.97, longitude: 77.6 };
  let endArgs = null;
  let release;
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'tripStatus') {
        return { trip: { id: 't41', issueKey: 'FV-41', phase: 'active', owned: true, startCapture: { recordedAt: new Date().toISOString() },
          latest: { recordedAt: new Date().toISOString(), accuracy: 10 } } };
      }
      if (cmd === 'tripEnd') {
        endArgs = args;
        return new Promise((resolve) => { release = () => resolve({ trip: { id: 't41', issueKey: 'FV-41', phase: 'ended' }, capture: { recordedAt: new Date().toISOString() } }); });
      }
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [enRouteJob] } };
      return native(cmd, args);
    }
  });
  await flush(page);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page, 2);
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page);
  assert.deepEqual(endArgs, { issueKey: 'FV-41', maxAccuracyM: 50 });
  assert.match(page.byId('sheetText').textContent, /Reading GPS, up to 30 seconds/);
  release();
  await flush(page);
});

test('interrupted trip recovery updates job actions without stop or release controls', async () => {
  const enRouteJob = { key: 'FV-50', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end' }, slas: [] };
  let trip = { id: 't50', issueKey: 'FV-50', phase: 'interrupted', owned: true, startCapture: {} };
  const page = openPage({ native: (cmd, args) => {
    if (cmd === 'tripStatus') return { trip };
    if (cmd === 'tripResume') {
      trip = { ...trip, phase: 'active', latest: { recordedAt: new Date().toISOString(), accuracy: 10 } };
      return { trip };
    }
    if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [enRouteJob] } };
    return native(cmd, args);
  } });
  await flush(page);
  assert.deepEqual(actionLabels(page.byId('nativeTrip')), ['Resume sharing', 'End trip']);
  collectActions(page.byId('nativeTrip')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page);
  assert.equal(page.byId('nativeTrip').classList.contains('hidden'), true);
  assert.deepEqual(actionLabels(page.byId('jobs')), ['End trip', 'Navigate', 'Details']);
});

test('another device cannot release a trip from the technician page', async () => {
  const page = openPage({ native: (cmd, args) => cmd === 'tripStatus'
    ? { trip: { id: 't1', issueKey: 'FV-50', phase: 'active', owned: false } }
    : native(cmd, args) });
  await flush(page);
  assert.deepEqual(actionLabels(page.byId('nativeTrip')), []);
  assert.match(page.byId('nativeTrip').textContent, /another window or device/);
});

test('day end and sign-out cannot interrupt an active or interrupted trip', async () => {
  for (const phase of ['active', 'interrupted', 'starting', 'ending']) {
    const page = openPage({ native: (cmd, args) => cmd === 'tripStatus'
      ? { trip: { id: 't1', issueKey: 'DIST-44', phase, owned: true, startCapture: {} } }
      : native(cmd, args) });
    await flush(page);
    page.byId('endDay').listeners.click[0]();
    page.byId('signOut').listeners.click[0]();
    await flush(page);
    assert.equal(page.nativeCalls.some((call) => call.command === 'signOut'), false, phase);
    assert.equal(page.nativeCalls.some((call) => call.command === 'api' && call.args.path === '/api/day/end'), false, phase);
    assert.match(page.byId('banner').textContent, /End your trip/);
  }
});

test('browser Start trip discloses tracking, starts its watch automatically, and only End trip stops it', async () => {
  let trip = null, watching = false;
  let action = 'start';
  const geo = makeGeolocation({ timestamp: Date.now() });
  geo.watchPosition = () => { watching = true; return 1; };
  geo.clearWatch = () => { watching = false; };
  const page = openPage({
    storage: { fs_session: TOKEN }, geolocation: geo,
    locks: { request: (_name, _options, callback) => callback({}) },
    respond: (url) => {
      if (url.includes('/api/me')) return { body: { ...ME, accountId: 'acc-1', trackingDeviceId: 'browser-1' } };
      if (url.endsWith('/api/mobile/trip/start')) {
        action = 'end';
        trip = { id: 't1', issueKey: 'FV-50', phase: 'active', owned: true, startCapture: {}, latest: { recordedAt: new Date().toISOString(), accuracy: 14 } };
        return { body: { trip, owned: true } };
      }
      if (url.endsWith('/api/mobile/trip/end')) { trip = { ...trip, phase: 'ended' }; action = null; return { body: { trip } }; }
      if (url.endsWith('/api/mobile/trip')) return { body: { trip, owned: Boolean(trip) } };
      return { body: { ...JOBS, jobs: [{ ...JOBS.jobs[0], key: 'FV-50', visit: true, trip: { action } }] } };
    }
  });
  await flush(page);
  assert.equal(watching, false);
  assert.equal(page.byId('nativeTrip').classList.contains('hidden'), true);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Start trip').onclick();
  assert.match(page.byId('sheetContent').textContent, /location with Jira during the trip/);
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'Start trip').onclick();
  await flush(page);
  assert.equal(watching, true);
  assert.equal(page.byId('nativeTrip').classList.contains('hidden'), true);
  page.byId('endDay').listeners.click[0]();
  page.byId('signOut').listeners.click[0]();
  await flush(page);
  assert.equal(watching, true);
  assert.equal(page.requests.some((req) => /\/(interrupt|signout)$/.test(req.url)), false);
  assert.equal(page.requests.some((req) => req.url.endsWith('/api/day/end')), false);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'End trip').onclick();
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page);
  assert.equal(watching, false);
  assert.equal(page.byId('nativeTrip').classList.contains('hidden'), true);
  page.byId('signOut').listeners.click[0]();
  await flush(page);
  assert.equal(page.requests.some((req) => req.url.endsWith('/api/signout')), true);
});

test('Android start day sends where it was pressed and plans from that one reading, without uploading points', async () => {
  const bestJobs = { ...JOBS, order: 'best' };
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'location') return { latitude: 12.9716, longitude: 77.5946, accuracy: 9, recordedAt: new Date().toISOString(), isMock: false };
      if (cmd === 'api' && args.path === '/api/me') return { status: 200, body: BEST_ME };
      if (cmd === 'api' && args.path === '/api/day/start') return { status: 200, body: { dayStartedAt: '2026-12-09T10:05:00.000Z', located: true } };
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: bestJobs };
      return native(cmd, args);
    }
  });
  await flush(page);

  const openLocations = page.nativeCalls.filter((call) => call.command === 'location').length;
  const openJobCalls = page.nativeCalls.filter((call) => call.command === 'api' && call.args.path.startsWith('/api/jobs')).length;

  page.byId('startDay').listeners.click[0]();
  await flush(page);

  const dayStart = page.nativeCalls.find((call) => call.command === 'api' && call.args.path === '/api/day/start');
  assert.deepEqual(dayStart.args.body.points.map((point) => [point.latitude, point.longitude, point.accuracy]), [[12.9716, 77.5946, 9]]);
  assert.equal(page.nativeCalls.filter((call) => call.command === 'location').length, openLocations + 1, 'one GPS wait, not one for the day and one for the plan');
  const afterJobCalls = page.nativeCalls.filter((call) => call.command === 'api' && call.args.path.startsWith('/api/jobs')).slice(openJobCalls);
  assert.ok(afterJobCalls.some((call) => /lat=12\.9716&lon=77\.5946&acc=9&at=/.test(call.args.path)));
  assert.equal(page.nativeCalls.some((call) => call.command === 'api' && /\/api\/(location|mobile\/trip\/points|mobile\/trips\/)/.test(call.args.path)), false);
});

test('browser observer tab (owned: false) never renders End trip on plain or visit jobs', async () => {
  const plainJob = { key: 'DIST-60', summary: 'Fix fridge', status: 'Assigned', slas: [], latitude: 12.97, longitude: 77.6 };
  const page = openPage({
    storage: { fs_session: TOKEN },
    respond: (url) => {
      if (url.includes('/api/me')) return { body: { ...BEST_ME, jobOrder: 'sla', onDuty: true } };
      if (url.includes('/api/mobile/trip')) {
        return {
          body: {
            trip: { id: 't60', issueKey: 'DIST-60', phase: 'active', latest: { recordedAt: new Date().toISOString(), accuracy: 10 } },
            owned: false
          }
        };
      }
      return { body: { ...JOBS, jobs: [plainJob] } };
    }
  });
  await flush(page);

  const cardLabels = actionLabels(page.byId('jobs'));
  assert.equal(cardLabels.includes('End trip'), false);
  assert.ok(cardLabels.includes('Start trip'));
  const detailsButton = collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Details');
  detailsButton.onclick();
  await flush(page, 2);
  assert.equal(actionLabels(page.byId('sheetContent')).includes('End trip'), false);
});

test('refreshPlanningFix rejects NaN and negative accuracy without poisoning lastFix or sending invalid acc', async () => {
  const readings = [
    { coords: { latitude: 12.9716, longitude: 77.5946, accuracy: 12 }, timestamp: Date.parse('2026-12-09T10:00:00.000Z') },
    { coords: { latitude: 12.98, longitude: 77.61, accuracy: NaN }, timestamp: Date.parse('2026-12-09T10:01:00.000Z') },
    { coords: { latitude: 12.99, longitude: 77.62, accuracy: -5 }, timestamp: Date.parse('2026-12-09T10:02:00.000Z') }
  ];
  let index = 0;
  const geo = {
    calls: [],
    getCurrentPosition(success, _failure, options) {
      this.calls.push(options || {});
      success(readings[index++]);
    }
  };
  const page = openPage({
    storage: { fs_session: TOKEN },
    geolocation: geo,
    respond: (url) => {
      if (url.includes('/api/me')) return { body: BEST_ME };
      if (url.includes('/api/mobile/trip')) return { body: { trip: null, owned: false } };
      return { body: { ...JOBS, order: 'best' } };
    }
  });
  await flush(page);

  // Trigger refresh twice: once receiving accuracy: NaN, once receiving accuracy: -5.
  page.byId('refresh').listeners.click[0]();
  await flush(page);
  page.byId('refresh').listeners.click[0]();
  await flush(page);

  const jobUrls = page.requests.filter((req) => req.url.includes('/api/jobs')).map((req) => req.url);
  assert.equal(jobUrls.some((url) => /acc=NaN|acc=-/.test(url)), false, `invalid acc query sent: ${jobUrls.join(', ')}`);
  assert.match(jobUrls[jobUrls.length - 1], /lat=12\.9716&lon=77\.5946&acc=12/, 'prior valid lastFix must be preserved');
});

test('existing En Route visit with null nativeTrip adopts via tripStart then allows End trip', async () => {
  const enRouteJob = { key: 'FV-70', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end' }, slas: [], latitude: 12.97, longitude: 77.6 };
  let currentTrip = null;
  let endedCalled = false;
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'tripStatus') return { trip: currentTrip };
      if (cmd === 'tripStart') {
        assert.equal(args.issueKey, 'FV-70');
        currentTrip = { id: 't70', issueKey: 'FV-70', phase: 'active', owned: true, startCapture: { adopted: true, recordedAt: '2026-12-09T09:00:00.000Z' }, latest: { recordedAt: new Date().toISOString(), accuracy: 10 } };
        return { trip: currentTrip, capture: currentTrip.startCapture };
      }
      if (cmd === 'tripEnd') {
        endedCalled = true;
        currentTrip = { id: 't70', issueKey: 'FV-70', phase: 'ended', owned: true };
        return { trip: currentTrip, capture: { recordedAt: new Date().toISOString() } };
      }
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [enRouteJob] } };
      return native(cmd, args);
    }
  });
  await flush(page);

  assert.deepEqual(actionLabels(page.byId('jobs')), ['Resume sharing', 'Navigate', 'Details']);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page, 2);
  assert.equal(page.byId('sheetTitle').textContent, 'Resume sharing?');
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page);

  assert.deepEqual(actionLabels(page.byId('jobs')), ['End trip', 'Navigate', 'Details']);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page, 2);
  assert.equal(page.byId('sheetTitle').textContent, 'End trip?');
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page);
  assert.equal(endedCalled, true);
});

test('refused En Route adoption surfaces server error and never exposes End trip', async () => {
  const enRouteJob = { key: 'FV-71', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end' }, slas: [], latitude: 12.97, longitude: 77.6 };
  const page = openPage({
    native: (cmd, args) => {
      if (cmd === 'tripStatus') return { trip: null };
      if (cmd === 'tripStart') throw new Error('The issue changed outside this trip. Refresh and resolve it.');
      if (cmd === 'api' && args.path.startsWith('/api/jobs')) return { status: 200, body: { ...JOBS, jobs: [enRouteJob] } };
      return native(cmd, args);
    }
  });
  await flush(page);

  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page, 2);
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page);

  assert.match(page.byId('sheetText').textContent, /The issue changed outside this trip/);
  assert.equal(actionLabels(page.byId('jobs')).includes('End trip'), false);
});

test('browser En Route visit after abandoned trip adopts via /api/mobile/trip/start then allows End trip', async () => {
  const enRouteJob = { key: 'FV-72', summary: 'Fix fridge', status: 'En Route', visit: true, trip: { action: 'end' }, slas: [], latitude: 12.97, longitude: 77.6 };
  let serverTrip = { id: 't72-old', issueKey: 'FV-72', phase: 'abandoned', latest: { recordedAt: '2026-12-09T09:00:00.000Z', accuracy: 10 } };
  let endPosted = false;
  const page = openPage({
    storage: { fs_session: TOKEN },
    locks: { request: (_name, _options, callback) => callback({}) },
    geolocation: {
      watchPosition() { return 1; },
      clearWatch() {},
      getCurrentPosition(success) {
        success({ coords: { latitude: 12.9716, longitude: 77.5946, accuracy: 12 }, timestamp: Date.now() });
      }
    },
    respond: (url, init) => {
      if (url.includes('/api/me')) return { body: { ...BEST_ME, jobOrder: 'sla', onDuty: true } };
      if (url.includes('/api/mobile/trip/start')) {
        const body = JSON.parse(init.body);
        assert.equal(body.issueKey, 'FV-72');
        serverTrip = { id: 't72-new', issueKey: 'FV-72', phase: 'active', startCapture: { adopted: true, recordedAt: '2026-12-09T09:00:00.000Z' }, latest: body.reading };
        return { body: { trip: serverTrip, owned: true, capture: serverTrip.startCapture } };
      }
      if (url.includes('/api/mobile/trip/end')) {
        endPosted = true;
        serverTrip = { id: 't72-new', issueKey: 'FV-72', phase: 'ended', latest: serverTrip.latest };
        return { body: { trip: serverTrip, owned: true, capture: { recordedAt: new Date().toISOString() } } };
      }
      if (url.includes('/api/mobile/trip')) return { body: { trip: serverTrip, owned: true } };
      return { body: { ...JOBS, jobs: [enRouteJob] } };
    }
  });
  await flush(page);

  assert.deepEqual(actionLabels(page.byId('jobs')), ['Resume sharing', 'Navigate', 'Details']);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page, 2);
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'Resume sharing').onclick();
  await flush(page);

  assert.deepEqual(actionLabels(page.byId('jobs')), ['End trip', 'Navigate', 'Details']);
  collectActions(page.byId('jobs')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page, 2);
  collectActions(page.byId('sheetContent')).find((btn) => btn.textContent === 'End trip').onclick();
  await flush(page);
  assert.equal(endPosted, true);
});
