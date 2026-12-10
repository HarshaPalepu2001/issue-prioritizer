// Read-only diagnostics: actual application functions with controlled transports.
// No Jira writes, real tokens, location access, or application-source edits.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import api from '@forge/api';
import { openPage } from '../../../test/fake-page.js';
import * as http from '../../../src/lib/http.js';
import * as validation from '../../../src/lib/validate.js';
import * as screens from '../../../src/lib/transition-screen.js';
import * as orders from '../../../src/lib/job-order.js';
import * as places from '../../../src/lib/places.js';
import * as distance from '../../../src/lib/distance.js';
import * as traffic from '../../../src/lib/traffic.js';
import * as settings from '../../../src/config.js';
import * as oauth from '../../../src/lib/oauth.js';
import { fetchRouteMatrix } from '../../../src/ola-maps.js';
import { createMobileTrips } from '../../../src/lib/mobile-trips.js';

const result = { measuredAt: new Date().toISOString(), environment: process.version, scope: 'Controlled local fixtures; timings are not live Forge or device latency', probes: {} };
const sourceUrl = new URL('../../../src/technician-app.js', import.meta.url);
const source = await readFile(sourceUrl, 'utf8');
result.technicianApiSha256 = createHash('sha256').update(source).digest('hex');
function instantiate(text, bindings, returns) {
  // Retain function bodies verbatim. Replace only ES-module bindings at the
  // transport boundary; these are diagnostic fixtures, not production modules.
  const plain = text.replace(/^import\b[\s\S]*?;\r?\n/gm, '').replace(/^export\s+/gm, '');
  return new Function(...Object.keys(bindings), plain + '\nreturn {' + returns.join(',') + '};')(...Object.values(bindings));
}
const origin = { latitude: 12.97, longitude: 77.6 };
const makeJobs = n => Array.from({ length: n }, (_, i) => ({ key: 'TEST-' + (i + 1), summary: 'Fixture job', latitude: 12.90 + i * .007, longitude: 77.56 + ((i * 7) % 11) * .005, status: 'Assigned', priority: 'Medium', slas: [] }));
const bind = { ...http, ...validation, ...screens, ...orders, ...places, ...distance, ...traffic, ...settings,
  getTechnicianStatus: async () => ({ onDuty: false }), getPreferences: async () => ({ jobOrder: 'priority' }),
  chooseOrigin: () => ({ origin }), listJobs: async () => ({ version: 1, jobs: makeJobs(15) }),
  fetchRouteMatrix, learnTraffic: async () => traffic.emptyProfile(), getSavedLocations: async () => [],
  visitSpaceFor: () => null, getCachedJob: async () => ({ projectId: 'test', summary: 'Fixture' }),
  loadTransitionScreens: async () => ({ transitions: [{ id: '41', fields: [] }], issueFields: { assignee: { accountId: 'new-technician' } } }),
  transitionIssue: async () => {}, refreshJob: async () => ({ key: 'TEST-1' })
};

// Count exact road API work for real /api/jobs implementation, not a model.
const oldFetch = api.fetch, oldKey = process.env.OLA_MAPS_API_KEY;
try {
  process.env.OLA_MAPS_API_KEY = 'diagnostic-placeholder';
  let requests = [];
  api.fetch = async url => {
    const q = new URL(url).searchParams;
    const from = q.get('origins').split('|'), to = q.get('destinations').split('|');
    requests.push(from.length * to.length);
    return { ok: true, json: async () => ({ status: 'SUCCESS', rows: from.map(() => ({ elements: to.map(() => ({ status: 'OK', distance: 1000, duration: 120 })) })) }) };
  };
  const handler = instantiate(source, bind, ['handleListJobs']);
  const counts = [];
  for (const order of ['priority', 'sla', 'best', 'priority']) {
    requests = [];
    const response = await handler.handleListJobs({ accountId: 'fixture' }, { queryParameters: { order: [order] } });
    assert.equal(response.statusCode, 200);
    counts.push({ order, requests: requests.length, pairs: requests.reduce((a, b) => a + b, 0) });
  }
  assert.ok(counts.every(x => x.pairs === 240));
  result.probes.roadMatrix = counts;
} finally {
  api.fetch = oldFetch;
  if (oldKey === undefined) delete process.env.OLA_MAPS_API_KEY; else process.env.OLA_MAPS_API_KEY = oldKey;
}

// Real planner + actual time-of-day traffic; exclude network and storage.
const now = new Date('2026-12-10T04:30:00Z');
const cpu = [];
for (const n of [5, 10, 12, 15]) {
  let evaluations = 0;
  const scale = traffic.trafficScale(traffic.emptyProfile(), now, settings.TRAFFIC_SETTINGS);
  const start = performance.now();
  orders.planJobs({ jobs: makeJobs(n), order: 'best', technician: origin, settings: settings.ROUTE_SETTINGS, now,
    traffic: minutes => { evaluations++; return scale(minutes); } });
  cpu.push({ jobs: n, ms: Math.round(performance.now() - start), trafficEvaluations: evaluations });
}
result.probes.plannerCpu = cpu;

// Reassignment: a fresh assignee is already available but never checked.
let writes = 0;
const transition = instantiate(source, { ...bind, transitionIssue: async () => { writes++; } }, ['handleTransition']);
const changed = await transition.handleTransition({ accountId: 'previous-technician' }, 'TEST-1', { body: JSON.stringify({ transitionId: '41' }) });
assert.equal(changed.statusCode, 200); assert.equal(writes, 1);
result.probes.reassignment = { freshAssignee: 'new-technician', actor: 'previous-technician', status: changed.statusCode, writes };

// OAuth 429: verify whether a temporary refusal deletes stored credentials.
const authSource = await readFile(new URL('../../../src/atlassian-auth.js', import.meta.url), 'utf8');
let deleted = false;
const auth = instantiate(authSource, { ...oauth,
  kvs: { getSecret: async () => ({ accessToken: 'fixture', refreshToken: 'fixture', expiresAt: 0 }), deleteSecret: async () => { deleted = true; } },
  process: { env: { ATLASSIAN_CLIENT_ID: 'fixture', ATLASSIAN_CLIENT_SECRET: 'fixture' } },
  api: { fetch: async () => ({ ok: false, status: 429 }) },
  console: { warn() {} }
}, ['getUserAccessToken']);
const token = await auth.getUserAccessToken('fixture');
assert.equal(token, null); assert.equal(deleted, true);
result.probes.oauth429 = { tokenReturned: token, deletedStoredTokens: deleted };

// Status GET takes the same exclusive trip lock as Start/End/uploads.
const tripGet = createMobileTrips({ now: Date.now, lock: async () => false });
const busy = await tripGet({ accountId: 'fixture' }, 'get');
assert.equal(busy.status, 409);
result.probes.tripReadDuringMutation = { status: busy.status, code: busy.body.code };

// The UI blocks interrupted trips, but both server entry points omit them.
let sessionsDeleted = 0;
const leaving = instantiate(source, { ...bind, ...oauth,
  getSession: async () => ({ accountId: 'fixture', checkedAt: Date.now(), expiresAt: Date.now() + 60000 }),
  readMobileTrip: async () => ({ phase: 'interrupted', issueKey: 'TEST-1', startCapture: {} }),
  deleteSession: async () => { sessionsDeleted++; }, forgetUserTokens: async () => {},
  setDuty: async () => ({ onDuty: false })
}, ['handleApi', 'handleDay']);
const dayEnd = await leaving.handleDay({ accountId: 'fixture' }, { body: '{}' }, false);
const signOut = await leaving.handleApi({ name: 'signOut' }, { headers: { Authorization: 'Bearer ' + 'a'.repeat(43) } });
assert.equal(dayEnd.statusCode, 200); assert.equal(signOut.statusCode, 200); assert.equal(sessionsDeleted, 1);
result.probes.interruptedLeaving = { endDayStatus: dayEnd.statusCode, signOutStatus: signOut.statusCode, sessionsDeleted };

// Drive the full, actual page script with deliberately out-of-order replies.
const me = { displayName: 'Fixture', onDuty: false, jobOrder: 'priority', tripMode: 'best', jobsVersion: 1,
  jobOrders: orders.JOB_ORDERS, places: [] };
const jobs = { jobs: makeJobs(1), order: 'priority', version: 1, doneToday: [] };
let heldJobs, gpsSuccess, gpsOptions, jobRequests = 0;
const page = openPage({ storage: { fs_session: 'a'.repeat(43) },
  geolocation: { getCurrentPosition(success, failure, options) { gpsSuccess = success; gpsOptions = options; } },
  respond(url) {
    if (url.endsWith('/api/me')) return { body: me };
    if (url.includes('/api/jobs')) { jobRequests++; if (jobRequests === 2) return new Promise(resolve => { heldJobs = resolve; }); return { body: jobs }; }
    return { body: {} };
  }
});
await page.settle();
page.byId('refresh').listeners.click[0]();
page.byId('order').value = 'distance'; page.byId('order').listeners.change[0]();
const beforeGps = jobRequests;
assert.equal(beforeGps, 2); assert.equal(page.byId('order').value, 'distance');
heldJobs({ body: jobs }); await page.settle();
const overwrittenOrder = page.byId('order').value;
gpsSuccess({ coords: { ...origin, accuracy: 10 }, timestamp: Date.now() });
await page.settle(); await page.settle();
const finalJobsUrl = page.requests.filter(x => x.url.includes('/api/jobs')).at(-1).url;
assert.equal(overwrittenOrder, 'priority'); assert.match(finalJobsUrl, /order=priority/);
result.probes.orderRace = { selected: 'best (Distance)', overwrittenOrder, finalRequestedOrder: new URL(finalJobsUrl).searchParams.get('order') };
result.probes.gpsGate = { jobRequestsWhileGpsPending: beforeGps, newJobRequestsAfterSelectionBeforeGps: 0, gpsTimeoutMs: gpsOptions.timeout, refreshDisabled: page.byId('refresh').disabled };

function nodes(node, out = []) { out.push(node); for (const child of node.children || []) nodes(child, out); return out; }
function button(page, label, region = 'sheetContent') {
  const found = nodes(page.byId(region)).find(x => x.tagName === 'button' && x.textContent === label);
  assert.ok(found, 'Missing button: ' + label); return found;
}
const flushPage = async page => { for (let i = 0; i < 4; i++) await page.settle(); };
result.probes.buttonSmoke = [];
for (const mode of ['browser', 'native-bridge']) {
  const calls = [];
  const response = (method, path, body) => {
    calls.push({ method, path, body });
    if (path === '/api/me') return { ...me, trackingDeviceId: mode === 'browser' ? 'browser-fixture' : undefined, accountId: 'fixture' };
    if (path === '/api/mobile/trip') return { trip: null };
    if (path.endsWith('/transitions')) return { transitions: [{ id: '41', name: 'Begin work', toStatus: 'In Progress', fields: [{ id: 'summary', name: 'Summary', kind: 'text', required: true, value: 'Fixture' }] }] };
    if (path.endsWith('/comment')) return { commented: true };
    if (path.endsWith('/transition')) return { updated: true, closed: false };
    if (path.startsWith('/api/jobs')) return jobs;
    return {};
  };
  const p = openPage(mode === 'browser' ? {
    storage: { fs_session: 'a'.repeat(43) },
    respond: (url, init) => ({ body: response(init.method, new URL(url).pathname.replace('/x1/tok', ''), init.body ? JSON.parse(init.body) : null) })
  } : { native: (command, args) => {
    if (command === 'session') return { signedIn: true, version: 1 };
    if (command === 'api') return { status: 200, body: response(args.method, args.path, args.body) };
    if (command === 'tripStatus') return { trip: null };
    return {};
  } });
  await flushPage(p);
  button(p, 'Details', 'jobs').onclick();
  assert.match(p.byId('sheetTitle').textContent, /Fixture/);
  button(p, 'Add note').onclick();
  const note = nodes(p.byId('sheetContent')).find(x => x.tagName === 'textarea');
  assert.ok(note); note.value = 'Diagnostic note';
  button(p, 'Add note to TEST-1').onclick(); await flushPage(p);
  assert.ok(calls.some(x => x.path.endsWith('/comment') && x.body.text === 'Diagnostic note'));
  button(p, 'Details', 'jobs').onclick(); button(p, 'Update status').onclick(); await flushPage(p);
  button(p, 'Save status').onclick(); await flushPage(p);
  assert.ok(calls.some(x => x.path.endsWith('/transition') && x.body.transitionId === '41'));
  button(p, 'Details', 'jobs').onclick(); button(p, 'Close').onclick();
  assert.ok(p.byId('sheet').classList.contains('hidden'));
  result.probes.buttonSmoke.push({ mode, passed: ['Details', 'Open Add note', 'Submit Add note', 'Update status', 'Save status', 'Close'] });
}

// A slow transition load can replace an entirely different open sheet.
let answerTransitions;
const sheetPage = openPage({ storage: { fs_session: 'a'.repeat(43) }, respond(url) {
  if (url.endsWith('/api/me')) return { body: me };
  if (url.endsWith('/transitions')) return new Promise(resolve => { answerTransitions = resolve; });
  if (url.includes('/api/jobs')) return { body: jobs };
  return { body: {} };
} });
await flushPage(sheetPage);
button(sheetPage, 'Details', 'jobs').onclick(); button(sheetPage, 'Update status').onclick();
sheetPage.byId('sheet').listeners.click[0]({ target: sheetPage.byId('sheet') });
button(sheetPage, 'Details', 'jobs').onclick(); button(sheetPage, 'Add note').onclick();
assert.ok(nodes(sheetPage.byId('sheetContent')).some(x => x.tagName === 'textarea'));
answerTransitions({ body: { transitions: [{ id: '41', name: 'Begin work', toStatus: 'In Progress', fields: [] }] } });
await flushPage(sheetPage);
assert.ok(nodes(sheetPage.byId('sheetContent')).some(x => x.tagName === 'button' && x.textContent === 'Save status'));
result.probes.sheetRace = { currentSheet: 'Add note', replacedByDelayedReply: 'Save status for the earlier transition load' };

const destination = fileURLToPath(new URL('./results.json', import.meta.url));
await writeFile(destination, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
