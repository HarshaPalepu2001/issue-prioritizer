// Shared by the tests of the technician page on visits under the two-map
// check (technician-navigation, technician-visit): the page, opened in a
// browser that shares the trip, in one that does not, or in the Android app.
// No real place or person here.

import assert from 'node:assert/strict';
import { openPage } from './fake-page.js';

export const TOKEN = 'a'.repeat(43);
export const ADDRESS = 'Sample Residency, Tower B, Gate #2 & 3, 12 Example Road, Testpur 560999';
export const OTHER_ADDRESS = 'Demo Heights, 9 Trial Road, Testpur 560999';
export const PIN = { latitude: 12.5, longitude: 77.5 };
export const SITE = { latitude: 12.7, longitude: 77.7 };
export const REVISION = '13631-501';

const ME = { displayName: 'Technician', jobsVersion: 1, jobOrder: 'sla', tripMode: 'best', jobOrders: [{ value: 'sla', label: 'SLA' }], places: [], onDuty: true };
export const NEW = {
  key: 'FV-12', summary: 'New visit', address: ADDRESS, status: 'Assigned', slas: [], visit: true,
  trip: { action: 'start', maxAccuracyM: 50 }, locationPrecision: 'exact', locationStatus: 'Geocoded', ...PIN,
  pinPolicy: 'v2', revision: REVISION, source: 'geoapify', canNavigate: true, canStart: true, isUnderWay: false
};
export const EN_ROUTE = { ...NEW, status: 'En Route', isUnderWay: true, tripStartedAt: '2026-12-29T09:00:00.000Z', committed: 'en-route', trip: { action: 'end', maxAccuracyM: 50, arrivalRadiusM: 50 } };
export const ON_SITE = { ...EN_ROUTE, status: 'In Progress', trip: null };
const { pinPolicy, revision, source, canNavigate, canStart, isUnderWay, ...older } = NEW;
export const OLD = older;
export const target = (extra = {}) => ({ revision: REVISION, kind: 'address', value: ADDRESS, ...extra });

export const MODES = {
  // Sign-in confirmed with a device id: the page shares the trip itself.
  browser: { accountId: 'tech', trackingDeviceId: 'browser-device-12345' },
  // No device id: Start and End trip are one reading each.
  plain: {},
  android: {}
};
const GPS = {
  getCurrentPosition(success) { success({ coords: { ...PIN, accuracy: 10, speed: 0 }, timestamp: Date.now() }); },
  watchPosition: () => 1, clearWatch() {}
};
export const walk = (node, out = []) => { out.push(node); (node.children || []).forEach((child) => walk(child, out)); return out; };

/**
 * The page with these jobs (or a function that gives them at each read), in
 * one of the three modes. `navigation` answers the check: a body, a function,
 * or { status, body }.
 */
export async function open(jobs, { mode = 'browser', navigation = target(), trip = null, visitNavigation = true, start = null, end = null, storage = {}, active = null, ...options } = {}) {
  const world = { list: typeof jobs === 'function' ? jobs : [].concat(jobs), checks: [] };
  const answer = async (path) => {
    if (/\/navigation$/.test(path)) {
      world.checks.push(path.replace(/^.*\/api/, '/api'));
      const reply = await (typeof navigation === 'function' ? navigation(world.checks.length) : navigation);
      return reply.status ? reply : { status: 200, body: reply };
    }
    if (path.includes('/api/me')) return { status: 200, body: { ...ME, ...MODES[mode] } };
    if (path.includes('/api/mobile/trip')) return { status: 200, body: { trip, owned: true } };
    if (path.includes('/end-trip')) return { status: 200, body: end ?? {} };
    if (path.includes('/start-trip')) return { status: 200, body: start ?? {} };
    if (path.includes('/api/jobs')) {
      if (world.offline) throw new TypeError('Failed to fetch');
      return { status: 200, body: { jobs: structuredClone(typeof world.list === 'function' ? await world.list() : world.list), doneToday: [], order: 'sla', version: 1 } };
    }
    return { status: 200, body: {} };
  };
  const native = async (command, args) => {
    if (command === 'session') return { signedIn: true, version: 1, ...(visitNavigation ? { visitNavigation } : {}) };
    if (command === 'tripStatus') return { trip };
    if (command === 'api') return answer(args.path);
    return {};
  };
  const page = openPage({
    ...(mode === 'android' ? { native } : { respond: answer }),
    geolocation: GPS, locks: { request: async (name, how, work) => work({}) },
    storage: { ...(mode === 'android' ? {} : { fs_session: TOKEN }), ...(active ? { fs_active_job: active } : {}), ...storage }, ...options
  });
  Object.assign(world, page, {
    async flush() { for (let i = 0; i < 12; i++) await page.settle(); },
    buttons: (where) => walk(page.byId(where)).filter((node) => node.tagName === 'button' || node.tagName === 'a'),
    find: (where, label) => world.buttons(where).find((node) => node.textContent === label),
    async tap(where, label) {
      const node = world.find(where, label);
      assert.ok(node, `${label} in ${where}: ${world.buttons(where).map((one) => one.textContent).join(' | ')}`);
      node.click();
      await world.flush();
      return node;
    },
    async refresh() { page.byId('refresh').listeners.click[0](); await world.flush(); },
    // Every address the page would send someone to, by a link or by itself.
    links: () => ['jobs', 'sheet', 'nativeTrip', 'banner'].flatMap((id) => walk(page.byId(id))).map((node) => node.href).filter(Boolean),
    went: () => [...page.opened, ...(page.location.href === 'https://app.example/x1/tok' ? [] : [page.location.href])]
  });
  await world.flush();
  return world;
}
