import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_TRIP_CLIENT_JS } from '../src/lib/browser-trip-client.js';
// Execute the exact inline source shipped under the page CSP.
const createBrowserTripClient = new Function('return (' + BROWSER_TRIP_CLIENT_JS + ')')();
import { createMobileTrips } from '../src/lib/mobile-trips.js';
const NOW = Date.parse('2026-12-09T10:00:00Z');
function setup(options = {}) {
  let trip = null, pointCallback = null, stopped = 0, time = NOW, fail = false;
  let delayed = null, gate = null, release = null;
  let shown = true;
  const memory = new Map(), session = { accountId: 'asha', trackingDeviceId: 'browser-device-12345' };
  const server = createMobileTrips({ now: () => time, id: () => 'trip-browser-12345', lock: async () => true, unlock: async () => {},
    read: async () => trip, write: async (_, next) => { trip = structuredClone(next); },
    issue: async (_, key) => ({ projectId: '11920', assigned: true, done: Boolean(options.cancelled?.has(key)) }), capture: async () => ({ status: 200, body: {} }), history: async () => {} });
  const clientDeps = {
    request: async (method, path, body) => {
      if (fail) throw new Error('offline');
      const reply = await server(session, method === 'GET' ? 'get' : path.split('/').pop(), body);
      if (reply.status !== 200) { const error = new Error(reply.body.error); error.data = reply.body; throw error; }
      if (path.endsWith('/' + delayed)) await gate;
      return reply.body;
    },
    storage: { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) },
    accountId: 'asha', deviceId: session.trackingDeviceId, now: () => time,
    geolocation: { getCurrentPosition: (success) => success({ coords: { latitude: 12.97, longitude: 77.6, accuracy: 10 }, timestamp: time }),
      watchPosition: (success) => { pointCallback = success; return 1; }, clearWatch: () => { pointCallback = null; stopped++; } },
    setInterval: () => 1, clearInterval: () => {}, onChange: () => {}, isVisible: () => shown, acquire: options.acquire
  };
  const client = createBrowserTripClient(clientDeps);
  return { client, deps: clientDeps, server, session,
    visible: (value) => { shown = value; },
    delay: (action) => { delayed = action; gate = new Promise((resolve) => { release = resolve; }); },
    release: () => { delayed = null; release(); }, state: () => trip, hasWatch: () => pointCallback !== null, stopped: () => stopped,
    offline: (value) => { fail = value; }, time: (value) => { time = value; },
    fix: () => pointCallback?.({ coords: { latitude: 12.971, longitude: 77.6, accuracy: 10 }, timestamp: time }) };
}
test('browser shares only for the chosen trip, and stops after End', async () => {
  const s = setup(); await s.client.status(true); assert.equal(s.hasWatch(), false);
  await s.client.start('DIST-44'); assert.equal(s.hasWatch(), true); assert.equal(s.state().issueKey, 'DIST-44');
  s.time(NOW + 15000); s.fix(); await s.client.flush(); assert.equal(s.state().latest.latitude, 12.971);
  await s.client.end(); assert.equal(s.hasWatch(), false); assert.equal(s.state().phase, 'ended');
});
test('offline Stop cannot be undone by queued uploads; explicit Resume restarts the watch', async () => {
  const s = setup(); await s.client.start('DIST-44'); s.time(NOW + 15000); s.fix();
  s.offline(true); await s.client.interrupt(); assert.equal(s.hasWatch(), false);
  s.offline(false); await s.client.flush(); assert.equal(s.state().phase, 'interrupted');
  await s.client.resume(); assert.equal(s.state().phase, 'active'); assert.equal(s.hasWatch(), true);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
test('a hidden page cannot start its watch after a late Start response', async () => {
  const s = setup(); s.delay('start');
  const starting = s.client.start('DIST-44'); await settle();
  s.visible(false); await s.client.interrupt(); s.release(); await starting;
  assert.equal(s.hasWatch(), false); assert.equal(s.state().phase, 'interrupted');
});
test('an old upload response cannot undo a later successful End', async () => {
  const s = setup(); await s.client.start('DIST-44'); s.time(NOW + 15000); s.fix(); s.delay('points');
  const uploading = s.client.flush(); await settle(); await s.client.end(); s.release(); await uploading;
  assert.equal((await s.client.status(false)).trip.phase, 'ended'); assert.equal(s.hasWatch(), false);
});
test('denied GPS before sending Start does not strand the next selected job', async () => {
  const s = setup(); const get = s.deps.geolocation.getCurrentPosition;
  s.deps.geolocation.getCurrentPosition = (_, error) => error();
  await assert.rejects(s.client.start('DIST-44'), /Allow location/);
  s.deps.geolocation.getCurrentPosition = get;
  await s.client.start('DIST-45'); assert.equal(s.state().issueKey, 'DIST-45');
});
test('one browser tab owns the watch and another tab cannot interrupt it', async () => {
  let locked = false;
  const acquire = async () => { if (locked) return null; locked = true; return () => { locked = false; }; };
  const s = setup({ acquire }); await s.client.start('DIST-44');
  const other = createBrowserTripClient({ ...s.deps, acquire });
  const view = await other.status(true); assert.equal(view.trip.owned, false);
  await other.interrupt(); assert.equal(s.state().phase, 'active'); assert.equal(s.hasWatch(), true);
});
test('a renewed browser identity can discover and release an old session trip', async () => {
  const s = setup(); await s.client.start('DIST-44'); s.offline(true); await s.client.interrupt(); s.offline(false);
  const identity = { accountId: 'asha', trackingDeviceId: 'browser-new-session-123' };
  const other = createBrowserTripClient({ ...s.deps, deviceId: identity.trackingDeviceId,
    request: async (method, path, body) => { const reply = await s.server(identity, method === 'GET' ? 'get' : path.split('/').pop(), body); if (reply.status !== 200) throw new Error(reply.body.error); return reply.body; } });
  const view = await other.status(true); assert.equal(view.trip.owned, false);
  await other.abandon(view.trip.id); assert.equal(s.state().phase, 'abandoned');
});

// Harsha, 20 Dec: "the moment it opens the live sharing should auto resume".
test('coming back to the page resumes an interrupted trip by itself', async () => {
  const s = setup(); await s.client.start('DIST-44');
  s.visible(false); await s.client.interrupt(); assert.equal(s.state().phase, 'interrupted'); assert.equal(s.hasWatch(), false);
  s.visible(true); await s.client.status(true);
  assert.equal(s.state().phase, 'active'); assert.equal(s.hasWatch(), true);
});
test('a page still in the background does not resume', async () => {
  const s = setup(); await s.client.start('DIST-44');
  s.visible(false); await s.client.interrupt(); await s.client.status(true);
  assert.equal(s.state().phase, 'interrupted'); assert.equal(s.hasWatch(), false);
});
test('denied GPS on return leaves the trip interrupted, with Resume sharing still possible', async () => {
  const s = setup(); await s.client.start('DIST-44');
  s.visible(false); await s.client.interrupt(); s.visible(true);
  const get = s.deps.geolocation.getCurrentPosition;
  s.deps.geolocation.getCurrentPosition = (_, error) => error();
  const view = await s.client.status(true);
  assert.equal(view.trip.phase, 'interrupted'); assert.equal(s.state().phase, 'interrupted'); assert.equal(s.hasWatch(), false);
  s.deps.geolocation.getCurrentPosition = get;
  await s.client.resume(); assert.equal(s.state().phase, 'active');
});
test('a tab that does not own the trip never resumes it', async () => {
  let locked = false;
  const acquire = async () => { if (locked) return null; locked = true; return () => { locked = false; }; };
  const s = setup({ acquire }); await s.client.start('DIST-44');
  s.visible(false); await s.client.interrupt(); s.visible(true);
  locked = true; // another tab holds this browser's tracking lock
  const other = createBrowserTripClient({ ...s.deps, acquire });
  const view = await other.status(true);
  assert.equal(view.trip.owned, false); assert.equal(s.state().phase, 'interrupted');
});

test('Start trip lets go of a trip whose visit was cancelled, and shares only for the new one', async () => {
  for (const stopped of [false, true]) {
    const cancelled = new Set(), s = setup({ cancelled }); await s.client.start('SJT-2');
    if (stopped) { s.offline(true); await s.client.interrupt(); s.offline(false); }
    cancelled.add('SJT-2');
    await s.client.start('RST-2');
    assert.equal(s.state().issueKey, 'RST-2'); assert.equal(s.state().phase, 'active'); assert.equal(s.hasWatch(), true);
    s.time(NOW + 15000); s.fix(); await s.client.flush(); assert.equal(s.state().phase, 'active');
  }
});
test('Start trip is still refused, and nothing is lost, while the other visit is En Route or Jira is out of reach', async () => {
  const s = setup(); await s.client.start('SJT-2');
  await assert.rejects(s.client.start('RST-2'), /End or release the current trip first/);
  assert.equal(s.hasWatch(), true); assert.equal((await s.client.status(false)).trip.issueKey, 'SJT-2');
  s.offline(true); await s.client.interrupt();
  await assert.rejects(s.client.start('RST-2'), /offline/);
  assert.equal((await s.client.status(false)).trip.issueKey, 'SJT-2');
  s.offline(false); await s.client.flush(); assert.equal(s.state().phase, 'interrupted');
});
