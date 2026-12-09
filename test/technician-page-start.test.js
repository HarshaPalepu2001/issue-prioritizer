// How the technician page opens: it keeps itself on the phone (service
// worker), shows the list saved on the phone at once, and asks the server
// for "who am I" and "my jobs" at the same time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './fake-page.js';

const TOKEN = 'a'.repeat(43);

const ME = {
  displayName: 'Asha Rao',
  jobsVersion: 3,
  jobOrders: [
    { value: 'best', label: 'Best trip', distance: true },
    { value: 'round', label: 'Round trip', distance: true },
    { value: 'sla', label: 'SLA' }
  ],
  jobOrder: 'sla',
  tripMode: 'best',
  places: [],
  roundTrip: null,
  onDuty: false
};

const JOBS = {
  jobs: [{ key: 'FV-12', summary: 'Fridge not cooling', address: '1 MG Road', latitude: 12.97, longitude: 77.6, status: 'Assigned', slas: [] }],
  doneToday: [],
  version: 3,
  order: 'sla'
};

const SAVED = JSON.stringify({ me: ME, jobs: JOBS, jobsAt: '2026-12-08T05:12:00.000Z' });

function answer(url) {
  if (url.includes('/api/me')) return { body: ME };
  if (url.includes('/api/jobs')) return { body: JOBS };
  return { body: {} };
}

function findButton(node) {
  if (node.tagName === 'button') return node;
  for (const child of node.children) {
    const found = findButton(child);
    if (found) return found;
  }
  return null;
}

test('opening the page asks for who I am and my jobs at the same time', () => {
  const page = openPage({ storage: { fs_session: TOKEN } });

  const urls = page.requests.map((request) => request.url);
  assert.ok(urls.includes('https://app.example/x1/tok/api/me'), urls.join(', '));
  const jobs = urls.find((url) => url.startsWith('https://app.example/x1/tok/api/jobs'));
  assert.ok(jobs, 'the job list is asked for before /api/me answers');
  // The server uses the technician's saved order; the page does not guess one.
  assert.doesNotMatch(jobs, /order=/);
});

test('a list saved on this phone shows before the server answers', () => {
  const page = openPage({ storage: { fs_session: TOKEN, fs_saved_day: SAVED } });

  assert.equal(page.byId('who').textContent, 'Asha Rao');
  assert.equal(page.byId('signedIn').classList.contains('hidden'), false);
  assert.match(page.byId('jobs').textContent, /FV-12/);
  assert.match(page.byId('dayCrumb').textContent, /updating/);
});

test('fresh answers are saved on the phone for the next open', async () => {
  const page = openPage({ storage: { fs_session: TOKEN }, respond: answer });
  await page.settle();

  const saved = JSON.parse(page.localStorage.getItem('fs_saved_day'));
  assert.equal(saved.me.displayName, 'Asha Rao');
  assert.equal(saved.jobs.jobs[0].key, 'FV-12');
  assert.doesNotMatch(page.byId('dayCrumb').textContent, /updating/);
});

test('a refused session forgets the saved list along with the sign-in', async () => {
  const page = openPage({
    storage: { fs_session: TOKEN, fs_saved_day: SAVED },
    respond: () => ({ status: 401, body: { error: 'Please sign in with Atlassian.', signIn: true } })
  });
  await page.settle();

  assert.equal(page.localStorage.getItem('fs_session'), null);
  assert.equal(page.localStorage.getItem('fs_saved_day'), null);
});

test('with no connection, the saved list stays and says when it was saved', async () => {
  const page = openPage({
    storage: { fs_session: TOKEN, fs_saved_day: SAVED },
    respond: () => Promise.reject(new TypeError('Failed to fetch'))
  });
  await page.settle();

  assert.match(page.byId('jobs').textContent, /FV-12/);
  assert.match(page.byId('banner').textContent, /list from/);
  assert.doesNotMatch(page.byId('dayCrumb').textContent, /updating/);
});

test('the page keeps itself on the phone with a service worker for this page only', () => {
  const page = openPage({ path: '/x1/tok' });

  assert.deepEqual(page.serviceWorker.registered, [
    { scriptUrl: 'https://app.example/x1/tok/sw.js', options: { scope: '/x1/tok' } }
  ]);
});

test('a newer version of the page offers Reload', () => {
  const page = openPage();
  page.serviceWorker.send({ type: 'fieldtrip-page-updated' });

  const banner = page.byId('banner');
  assert.match(banner.textContent, /newer version/);
  const button = findButton(banner);
  assert.ok(button, 'the banner has a button');
  assert.equal(button.textContent, 'Reload');
  button.onclick();
  assert.equal(page.location.reloaded, 1);
});
