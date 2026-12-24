// Navigate on the technician page, for visits under the two-map check: every
// place that offers it asks the server first and opens Google Maps with what
// it answers, and nothing on the page can send a pin of ours instead. Older
// visits and plain jobs keep their link. No real place or person here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './fake-page.js';
import { ADDRESS, EN_ROUTE, MODES, NEW, OLD, ON_SITE, open, OTHER_ADDRESS, PIN, REVISION, SITE, target, TOKEN, walk } from './visit-page.js';

const destinationOf = (url) => {
  const { origin, pathname, searchParams } = new URL(url);
  assert.equal(origin + pathname, 'https://www.google.com/maps/dir/');
  assert.deepEqual([...searchParams.keys()].sort(), ['api', 'destination', 'travelmode']);
  return searchParams.get('destination');
};
const hasNoCoordinateLink = (page) => page.links().forEach((href) => assert.doesNotMatch(href, /maps\/dir/, 'no ready-made directions'));

const WHERE = {
  'the open job': [NEW, 'jobs', async () => {}],
  'the details of a job': [NEW, 'sheet', (page) => page.tap('jobs', 'Details')],
  'a job further down the list': [[NEW, { ...NEW, key: 'FV-13' }].map((job, i) => ({ ...job, summary: `Visit ${i}` })), 'sheet', (page) => page.tap('jobs', 'Visit 1')],
  'a trip under way': [EN_ROUTE, 'jobs', async () => {}],
  'the details of a trip under way': [EN_ROUTE, 'sheet', (page) => page.tap('jobs', 'Details')],
  'the details of the job on site': [ON_SITE, 'sheet', (page) => page.tap('jobs', 'Details'), { active: 'FV-12' }],
  'a visit at another step': [{ ...NEW, trip: null }, 'jobs', async () => {}]
};
for (const mode of Object.keys(MODES)) {
  for (const [place, [jobs, where, reach, options]] of Object.entries(WHERE)) {
    test(`${mode}, ${place}: Navigate checks, then opens the request's address`, async () => {
      const page = await open(jobs, { mode, ...options });
      await reach(page);
      hasNoCoordinateLink(page);
      const button = await page.tap(where, 'Navigate');
      assert.equal(button.tagName, 'button', 'nothing to follow before the check');
      assert.equal(page.checks.length, 1);
      assert.match(page.checks[0], /^\/api\/jobs\/FV-1[23]\/navigation$/);
      assert.deepEqual(page.went().map(destinationOf), [ADDRESS]);
      assert.equal(button.disabled, false, 'can be tapped again later');
    });
  }
}

test('the phone sharing in this browser is offered to resume, with the same checked Navigate', async () => {
  const page = await open(EN_ROUTE);
  assert.ok(page.find('jobs', 'Resume sharing'));
  await page.tap('jobs', 'Navigate');
  assert.deepEqual(page.went().map(destinationOf), [ADDRESS]);
});

test('an approximate pin and an exact one go to the same address; a confirmed pin to its coordinates', async () => {
  const approximate = await open({ ...NEW, locationPrecision: 'uncertain', locationStatus: 'Approximate pin · Only one map found this address.' });
  await approximate.tap('jobs', 'Navigate');
  assert.deepEqual(approximate.went().map(destinationOf), [ADDRESS]);
  const manual = await open({ ...NEW, source: 'manual' }, { navigation: target({ kind: 'manual', value: '12.500000, 77.500000' }) });
  await manual.tap('jobs', 'Navigate');
  assert.deepEqual(manual.went().map(destinationOf), ['12.500000, 77.500000']);
});

test('after Start trip the dialog asks too, and ignores the coordinates in the reply', async () => {
  const start = { recorded: true, recordedAt: '2026-12-29T09:00:00.000Z', route: { distanceKm: 6.1 }, site: SITE };
  const page = await open(NEW, { mode: 'plain', start });
  await page.tap('jobs', 'Start trip');
  await page.tap('sheet', 'Start trip');
  assert.match(page.byId('sheetTitle').textContent, /On your way to FV-12/);
  hasNoCoordinateLink(page);
  await page.tap('sheet', 'Navigate');
  assert.deepEqual(page.went().map(destinationOf), [ADDRESS]);
  assert.equal(page.byId('sheet').classList.contains('hidden'), true, 'the dialog has done its work');
});

test('older visits and plain jobs keep their link to the pin, and ask nobody', async () => {
  for (const mode of Object.keys(MODES)) {
    for (const job of [OLD, { ...OLD, visit: false, trip: null }]) {
      const page = await open(job, { mode });
      const link = page.find('jobs', 'Navigate');
      assert.deepEqual([link.tagName, link.target, link.rel], ['a', '_blank', 'noopener noreferrer']);
      assert.equal(destinationOf(link.href), '12.5,77.5');
      assert.equal(page.checks.length, 0);
    }
  }
  const start = { recordedAt: '2026-12-29T09:00:00.000Z', route: { distanceKm: 6.1 }, site: SITE };
  const page = await open(OLD, { mode: 'plain', start });
  await page.tap('jobs', 'Start trip');
  await page.tap('sheet', 'Start trip');
  assert.equal(destinationOf(page.find('sheet', 'Navigate').href), '12.7,77.7');
});

test('another address than the card shows: nothing opens, the list is read again, the next tap goes there', async () => {
  for (const [where, reach] of [['jobs', async () => {}], ['sheet', (page) => page.tap('jobs', 'Details')]]) {
    const page = await open(NEW, { navigation: target({ revision: '13631-777', value: OTHER_ADDRESS }) });
    await reach(page);
    const reads = page.requests.filter((one) => /\/api\/jobs\?/.test(one.url)).length;
    page.list = [{ ...NEW, address: OTHER_ADDRESS, revision: '13631-777' }];
    await page.tap(where, 'Navigate');
    assert.deepEqual(page.went(), []);
    assert.match(page.byId('banner').textContent, /address/i);
    assert.equal(page.byId('banner').classList.contains('hidden'), false);
    assert.equal(page.byId('sheet').classList.contains('hidden'), where === 'jobs' ? page.byId('sheet').classList.contains('hidden') : true, 'the old details are gone');
    assert.ok(page.requests.filter((one) => /\/api\/jobs\?/.test(one.url)).length > reads);
    assert.match(page.byId('jobs').textContent, /Demo Heights/);
    await page.tap('jobs', 'Navigate');
    assert.deepEqual(page.went().map(destinationOf), [OTHER_ADDRESS]);
  }
});

test('a refusal is said where the technician is looking, and nothing opens', async () => {
  const refusal = { status: 409, body: { error: 'The customer address or pin has just changed. Refresh your jobs, then tap Navigate again.', code: 'PIN_CHANGED' } };
  const row = await open(NEW, { navigation: refusal });
  await row.tap('jobs', 'Navigate');
  assert.equal(row.byId('banner').textContent, refusal.body.error);
  const sheet = await open(NEW, { navigation: refusal });
  await sheet.tap('jobs', 'Details');
  await sheet.tap('sheet', 'Navigate');
  assert.equal(sheet.byId('sheetText').textContent, refusal.body.error);
  assert.deepEqual([...row.went(), ...sheet.went()], []);
  assert.ok(row.requests.filter((one) => /\/api\/jobs\?/.test(one.url)).length > 2, 'the card is read again');
});

test('an answer this page does not understand opens nothing', async () => {
  for (const navigation of [{}, target({ kind: 'site', value: '12.5,77.5' }), target({ value: '' })]) {
    const page = await open(NEW, { navigation });
    await page.tap('jobs', 'Navigate');
    assert.deepEqual(page.went(), []);
    assert.notEqual(page.byId('banner').textContent, '');
  }
});

test('two quick taps are one check and one map', async () => {
  let release;
  const page = await open(NEW, { navigation: () => new Promise((resolve) => { release = () => resolve(target()); }) });
  const button = page.find('jobs', 'Navigate');
  button.click();
  button.onclick();
  // The list is drawn again meanwhile: a new button, the same check.
  page.byId('refresh').listeners.click[0]();
  await page.flush();
  page.find('jobs', 'Navigate').click();
  await page.flush();
  assert.equal(page.checks.length, 1);
  release();
  await page.flush();
  assert.equal(page.went().length, 1);
  assert.equal(page.find('jobs', 'Navigate').disabled, false);
});

test('signed out while the check is on its way: its answer opens nothing and shows nothing', async () => {
  let release;
  const page = await open(NEW, { mode: 'plain', navigation: () => new Promise((resolve) => { release = () => resolve(target()); }) });
  page.find('jobs', 'Navigate').click();
  await page.flush();
  page.byId('signOut').listeners.click[0]();
  await page.flush();
  assert.equal(page.localStorage.getItem('fs_session'), null);
  release();
  await page.flush();
  assert.deepEqual(page.went(), []);
  assert.equal(page.byId('sheet').classList.contains('hidden'), true);
  assert.doesNotMatch(page.byId('banner').textContent, /Navigate|address/);
});

test('a browser that blocks the map gets a link to tap, for a minute; after that it checks again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T09:00:00Z') });
  for (const popup of [() => null, () => ({ closed: true }), () => { throw new Error('not allowed'); }]) {
    const page = await open(NEW, { popup });
    await page.tap('jobs', 'Navigate');
    const link = page.find('sheet', 'Open Google Maps');
    assert.deepEqual([link.tagName, link.target, link.rel, destinationOf(link.href)], ['a', '_blank', 'noopener noreferrer', ADDRESS]);
    let isStopped = false;
    const event = { preventDefault() { isStopped = true; } };
    t.mock.timers.tick(61_000);
    link.onclick(event);
    await page.flush();
    assert.deepEqual([isStopped, page.checks.length], [true, 2], 'too old to follow');
    page.find('sheet', 'Open Google Maps').onclick({ preventDefault() { assert.fail('fresh enough'); } });
    assert.equal(page.byId('sheet').classList.contains('hidden'), true);
  }
});

test('the opened map cannot reach back into the page', async () => {
  const popup = { closed: false, opener: {} };
  const page = await open(NEW, { popup: () => popup });
  await page.tap('jobs', 'Navigate');
  assert.equal(popup.opener, null);
});

test('the answer never takes the place of something else the technician has opened meanwhile', async () => {
  let release;
  const page = await open(NEW, { popup: () => null, navigation: () => new Promise((resolve) => { release = () => resolve(target()); }) });
  page.find('jobs', 'Navigate').click();
  await page.tap('jobs', 'Details');
  await page.tap('sheet', 'Add note');
  const title = page.byId('sheetTitle').textContent;
  release();
  await page.flush();
  assert.equal(page.byId('sheetTitle').textContent, title);
  assert.match(page.byId('banner').textContent, /tap Navigate again/i);
});

test('an address too long for a link is shown whole, to copy; no pin goes in its place', async () => {
  const long = `${'नमूना भवन, '.repeat(40)}Testpur 560999`;
  const copied = [];
  const page = await open(NEW, { navigation: target({ value: long }), clipboard: { writeText: async (text) => { copied.push(text); } } });
  await page.tap('jobs', 'Navigate');
  assert.deepEqual(page.went(), []);
  hasNoCoordinateLink(page);
  const box = walk(page.byId('sheet')).find((node) => node.tagName === 'textarea');
  assert.deepEqual([box.value, box.readOnly], [long, true]);
  await page.tap('sheet', 'Copy address');
  assert.deepEqual(copied, [long]);
  assert.match(page.byId('sheetText').textContent, /Copied/);

  for (const clipboard of [null, { writeText: async () => { throw new Error('denied'); } }]) {
    const without = await open(NEW, { navigation: target({ value: long }), ...(clipboard ? { clipboard } : {}) });
    await without.tap('jobs', 'Navigate');
    await without.tap('sheet', 'Copy address');
    assert.match(without.byId('sheetText').textContent, /Hold the address/);
  }
});

test('Android hands the map to its own app and keeps the page; if nothing happens there is a link', async () => {
  const page = await open(NEW, { mode: 'android' });
  await page.tap('jobs', 'Navigate');
  assert.equal(destinationOf(page.location.href), ADDRESS);
  assert.deepEqual(page.opened, [], 'no window: the shell only opens one from a tap');
  assert.ok(page.nativeCalls.some((call) => call.command === 'api' && call.args.method === 'GET' && call.args.path === '/api/jobs/FV-12/navigation'));
  page.document.hidden = true;
  page.runTimers(3000);
  assert.equal(page.find('sheet', 'Open Google Maps'), undefined);

  const stuck = await open(NEW, { mode: 'android' });
  await stuck.tap('jobs', 'Navigate');
  stuck.runTimers(3000);
  assert.equal(destinationOf(stuck.find('sheet', 'Open Google Maps').href), ADDRESS);
});

test('Navigate cannot be used while there is no usable destination', async () => {
  const blocked = { ...NEW, canNavigate: false, canStart: false, latitude: null, longitude: null, locationPrecision: null, locationStatus: 'Checking the customer address…' };
  for (const mode of Object.keys(MODES)) {
    const page = await open(blocked, { mode });
    const button = page.find('jobs', 'Navigate');
    assert.equal(button.disabled, true);
    button.onclick();
    await page.flush();
    assert.deepEqual([page.checks.length, page.went()], [0, []]);
    hasNoCoordinateLink(page);
  }
});

test('the saved pin can be looked at, as the place End trip measures to, and is no directions link', async () => {
  const page = await open(NEW);
  await page.tap('jobs', 'Details');
  const link = page.buttons('sheet').find((node) => node.href);
  assert.match(link.href, /^https:\/\/www\.google\.com\/maps\/search\//);
  assert.match(page.byId('sheet').textContent, /Arrival pin/);
  const older = await open(OLD);
  await older.tap('jobs', 'Details');
  assert.match(older.byId('sheet').textContent, /Pinned at/);
});

// ── nav=2, and what stays on the phone ────────────────────────────────────

const listReads = (page) => (page.nativeCalls.length
  ? page.nativeCalls.filter((call) => call.command === 'api').map((call) => call.args.path)
  : page.requests.map((one) => one.url)).filter((path) => /\/api\/jobs(\?|$)/.test(path));

test('the page says nav=2 on every job list it asks for, and only from an app that lets it', async () => {
  for (const mode of ['browser', 'plain', 'android']) {
    const page = await open(NEW, { mode });
    const reads = listReads(page);
    assert.ok(reads.some((path) => path.includes('facts=1')) && reads.some((path) => !path.includes('facts=1')));
    for (const path of reads) assert.deepEqual(new URL(path, 'https://app.example').searchParams.getAll('nav'), ['2'], path);
  }
  const shell = await open(NEW, { mode: 'android', visitNavigation: false });
  assert.ok(listReads(shell).length > 1);
  for (const path of listReads(shell)) assert.doesNotMatch(path, /nav/);
});

test('in an older app the row that asks for an update offers no way to travel, and a trip can be ended', async () => {
  const standIn = { key: 'FV-12', summary: 'New visit: reload Field Trip to open it', address: '', status: null, slas: [], visit: true, trip: null, latitude: null, longitude: null, locationStatus: 'Reload this page, or update the Android app.' };
  const page = await open(standIn, { mode: 'android', visitNavigation: false });
  assert.equal(page.find('jobs', 'Navigate'), undefined);
  assert.match(page.byId('jobs').textContent, /update the Android app/);

  const { pinPolicy: _, revision: __, ...row } = { ...EN_ROUTE, latitude: null, longitude: null, locationPrecision: null };
  const trip = { id: 'trip-123', issueKey: 'FV-12', phase: 'active', startCapture: {}, latest: { recordedAt: new Date().toISOString(), accuracy: 10 } };
  const ending = await open(row, { mode: 'android', visitNavigation: false, trip });
  await ending.tap('jobs', 'End trip');
  await ending.tap('sheet', 'End trip');
  assert.ok(ending.nativeCalls.some((call) => call.command === 'tripEnd'));
});

test('the list kept on the phone gives a page from before nothing to send to Google', async () => {
  const page = await open([OLD, { ...NEW, key: 'FV-13', summary: 'Kept visit' }].map((job, i) => (i ? job : { ...job, key: 'FV-11' })));
  const kept = page.localStorage.getItem('fs_saved_day');
  const saved = JSON.parse(kept);
  // What an older page reads.
  assert.deepEqual(saved.jobs.jobs.map((job) => job.key), ['FV-11']);

  // This page shows both at once, before any answer, and still asks first.
  const again = openPage({ storage: { fs_session: TOKEN, fs_saved_day: kept } });
  assert.match(again.byId('jobs').textContent, /FV-11.*FV-13/);
  assert.equal(walk(again.byId('jobs')).filter((node) => /maps\/dir/.test(node.href ?? '')).length, 1, 'the older visit\'s own');
});

test('a list an older page saved over this one is the one that shows', async () => {
  const page = await open([{ ...NEW, summary: 'Kept visit' }]);
  const saved = JSON.parse(page.localStorage.getItem('fs_saved_day'));
  saved.jobs = { jobs: [{ ...OLD, key: 'FV-99', summary: 'Saved later' }], doneToday: [], order: 'sla', version: 2 };
  saved.jobsAt = '2027-01-01T00:00:00.000Z';
  const again = openPage({ storage: { fs_session: TOKEN, fs_saved_day: JSON.stringify(saved) } });
  assert.match(again.byId('jobs').textContent, /FV-99/);
  assert.doesNotMatch(again.byId('jobs').textContent, /Kept visit/);
});

test('no connection: the kept visit shows, and Navigate says so instead of guessing', async () => {
  const first = await open(NEW);
  const page = openPage({
    storage: { fs_session: TOKEN, fs_saved_day: first.localStorage.getItem('fs_saved_day') },
    respond: () => Promise.reject(new TypeError('Failed to fetch'))
  });
  for (let i = 0; i < 12; i++) await page.settle();
  walk(page.byId('jobs')).find((node) => node.textContent === 'Navigate' && node.tagName === 'button').click();
  for (let i = 0; i < 12; i++) await page.settle();
  assert.deepEqual(page.opened, []);
  assert.match(page.byId('banner').textContent, /Check your connection, then tap Navigate again/);
});
