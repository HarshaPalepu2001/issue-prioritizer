// The technician page on visits under the two-map check, apart from
// Navigate (technician-navigation.test.js): what it says about the pin, when
// Start trip may be used, and what End trip is measured to. Older visits and
// plain jobs keep their words. No real place or person here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EN_ROUTE, MODES, NEW, OLD, ON_SITE, open, SITE, walk } from './visit-page.js';

const NO_PIN = { canNavigate: false, canStart: false, latitude: null, longitude: null, locationPrecision: null, source: null };
const BLOCKED = {
  'being checked': 'Checking the customer address…',
  outage: 'Maps are temporarily unavailable. Dispatch can retry the lookup.',
  'no pin': 'We couldn’t confirm this address. Ask dispatch to check the building or set the pin.'
};
const REASON = 'Approximate pin · Maps disagree by 180 m. Check the entrance before leaving.';
const APPROXIMATE = { locationPrecision: 'uncertain', locationStatus: REASON };
const LEGACY_REASON = 'Approximate - the maps could not confirm it';
const oldTrip = (trip, extra = {}) => ({ ...OLD, trip, ...extra });
const END = { action: 'end', maxAccuracyM: 50, arrivalRadiusM: 50 };
const textOf = (page, id) => page.byId(id).textContent;
/** Text in a label, which the page's styles put in capitals: never a sentence. */
const labels = (page) => walk(page.byId('jobs')).filter((node) => /^loz( |$)/.test(node.className || '')).map((node) => node.textContent);

// ── Start trip ────────────────────────────────────────────────────────────

for (const mode of Object.keys(MODES)) {
  for (const [name, locationStatus] of Object.entries(BLOCKED)) {
    test(`${mode}, ${name}: Start trip and Navigate cannot be used, on the card or in the details, and it says why`, async () => {
      const page = await open({ ...NEW, ...NO_PIN, locationStatus }, { mode });
      await page.tap('jobs', 'Details');
      for (const where of ['jobs', 'sheet']) {
        for (const label of ['Start trip', 'Navigate']) {
          const button = page.find(where, label);
          assert.deepEqual([button.tagName, button.type, button.disabled], ['button', 'button', true], `${label} in ${where}`);
          assert.ok(!('href' in button) || !button.href, 'no link to follow instead');
          assert.equal(button.tabIndex ?? 0, 0);
          button.click();
        }
        assert.ok(textOf(page, where).includes(locationStatus), where);
      }
      await page.flush();
      assert.match(textOf(page, 'sheet'), /Pin check/, 'the details are still what is open');
      assert.deepEqual([page.checks, page.went()], [[], []]);
      assert.deepEqual(page.requests.filter((one) => /start-trip|mobile\/trip\/start/.test(one.url)), []);
    });
  }
}

test('the disabled look is the browser\'s own: no key or script starts a trip behind it', async () => {
  const page = await open({ ...NEW, ...NO_PIN, locationStatus: BLOCKED.outage }, { mode: 'plain' });
  const button = page.find('jobs', 'Start trip');
  button.focus?.();
  for (const key of ['Enter', ' ']) page.keydown(key);
  button.onclick?.();
  await page.flush();
  assert.equal(page.byId('sheet').hidden !== false || !/Start your trip/.test(textOf(page, 'sheet')), true);
  assert.doesNotMatch(textOf(page, 'sheet'), /Start your trip/);
});

test('a card that does not say whether Start may be used does not offer it', async () => {
  const { canStart, ...unsaid } = NEW;
  assert.equal((await open(unsaid, { mode: 'plain' })).find('jobs', 'Start trip').disabled, true);
});

test('with a usable pin Start trip opens as before, approximate or not', async () => {
  for (const job of [NEW, { ...NEW, ...APPROXIMATE }, { ...NEW, source: 'manual' }]) {
    const page = await open(job, { mode: 'plain' });
    await page.tap('jobs', 'Start trip');
    assert.match(textOf(page, 'sheet'), /Start your trip to FV-12\?/);
  }
});

test('a trip under way is not held up by the pin: End trip, Resume and Check stay', async () => {
  const lost = { ...EN_ROUTE, ...NO_PIN, locationStatus: BLOCKED['no pin'] };
  assert.equal((await open(lost, { mode: 'plain' })).find('jobs', 'End trip').disabled, false);
  assert.equal((await open(lost)).find('jobs', 'Resume sharing').disabled, false);
  const starting = { id: 't', issueKey: 'FV-12', phase: 'starting', startedAt: '2026-12-29T09:00:00.000Z' };
  const page = await open({ ...NEW, ...NO_PIN, locationStatus: BLOCKED['no pin'] }, { trip: starting });
  assert.equal(page.find('nativeTrip', 'Check start').disabled, false);
});

// ── What the card says ────────────────────────────────────────────────────

test('approximate: the reason in a sentence, on the open card, a folded one and in the details', async () => {
  const job = { ...NEW, ...APPROXIMATE };
  const page = await open([job, { ...job, key: 'FV-13', summary: 'Folded' }], { mode: 'plain' });
  assert.equal(textOf(page, 'jobs').split(REASON).length - 1, 2);
  assert.deepEqual(labels(page).filter((label) => /pin/i.test(label)), []);
  await page.tap('jobs', 'Details');
  assert.ok(textOf(page, 'sheet').includes(REASON));
  assert.match(textOf(page, 'sheet'), /End trip records how far you are/);
});

test('exact: no warning, and End trip\'s 50 m is from the pin', async () => {
  const page = await open(NEW, { mode: 'plain' });
  assert.doesNotMatch(textOf(page, 'jobs'), /pin|Geocoded/i);
  await page.tap('jobs', 'Details');
  assert.match(textOf(page, 'sheet'), /End trip works within 50 m of it/);
  assert.doesNotMatch(textOf(page, 'sheet'), /Pin check/);
});

test('missing precision is not exact on a visit under the check', async () => {
  const page = await open({ ...NEW, locationPrecision: null, locationStatus: BLOCKED['no pin'] }, { mode: 'plain' });
  await page.tap('jobs', 'Details');
  assert.doesNotMatch(textOf(page, 'sheet'), /works within 50 m/);
  assert.ok(textOf(page, 'sheet').includes(BLOCKED['no pin']));
});

test('no map\'s label stands in for the address of a visit under the check', async () => {
  const page = await open({ ...NEW, address: '', formattedAddress: 'Wrong Label' }, { mode: 'plain' });
  await page.tap('jobs', 'Details');
  assert.doesNotMatch(textOf(page, 'jobs') + textOf(page, 'sheet'), /Wrong Label/);
  const older = await open({ ...OLD, address: '', formattedAddress: 'Matched Label' }, { mode: 'plain' });
  assert.match(textOf(older, 'jobs'), /Matched Label/);
});

test('on site the pin has done its work: no warning about it', async () => {
  const page = await open({ ...ON_SITE, ...APPROXIMATE }, { mode: 'plain', active: 'FV-12' });
  assert.ok(!textOf(page, 'jobs').includes(REASON));
});

// ── End trip ──────────────────────────────────────────────────────────────

test('End trip says what it measures to: the pin, and nothing about 50 m when that is approximate', async () => {
  const exact = await open(EN_ROUTE, { mode: 'plain' });
  await exact.tap('jobs', 'End trip');
  assert.match(textOf(exact, 'sheet'), /It only works within 50 m of the customer pin\./);
  assert.doesNotMatch(textOf(exact, 'sheet'), /customer address/);
  const approximate = await open({ ...EN_ROUTE, ...APPROXIMATE }, { mode: 'plain' });
  await approximate.tap('jobs', 'End trip');
  assert.match(textOf(approximate, 'sheet'), /The pin is approximate, so Jira records how far you are from it\./);
  assert.doesNotMatch(textOf(approximate, 'sheet'), /50 m/);

  const trip = { id: 't', issueKey: 'FV-12', phase: 'active', startCapture: {}, startedAt: '2026-12-29T09:00:00.000Z' };
  for (const mode of ['browser', 'android']) {
    const page = await open(EN_ROUTE, { mode, trip });
    await page.tap('jobs', 'End trip');
    assert.match(textOf(page, 'sheet'), /within 50 m of the customer pin\./, mode);
  }
});

test('after End trip: how far from which pin', async () => {
  const say = async (job, reply) => {
    const page = await open(job, { mode: 'plain', end: { recordedAt: '2026-12-29T09:30:00.000Z', ...reply } });
    await page.tap('jobs', 'End trip');
    await page.tap('sheet', 'End trip');
    return textOf(page, 'banner');
  };
  assert.match(await say({ ...EN_ROUTE, ...APPROXIMATE }, { arrivalDistanceM: 180, siteExact: false }), /180 m from the approximate pin\./);
  assert.match(await say(EN_ROUTE, { arrivalDistanceM: 20, siteExact: true }), /20 m from the customer pin\./);
  assert.match(await say(oldTrip(END), { arrivalDistanceM: 20, siteExact: true }), /20 m from the customer\./);
});

// ── A card that changed ───────────────────────────────────────────────────

test('the technician is told when only the edit or who set the pin changed', async () => {
  for (const change of [{ revision: '13631-777' }, { source: 'manual' }]) {
    const page = await open([NEW, { ...NEW, key: 'FV-13' }], { mode: 'plain' });
    page.list[0] = { ...page.list[0], ...change };
    await page.refresh();
    assert.match(textOf(page, 'banner'), /Location updated: FV-12\. Your list has been updated\./, JSON.stringify(change));
  }
  const page = await open(NEW, { mode: 'plain' });
  await page.refresh();
  assert.doesNotMatch(textOf(page, 'banner'), /updated:/);
});

test('a pin that is taken away while the list is open stops Start trip on the card', async () => {
  const page = await open(NEW, { mode: 'plain' });
  assert.equal(page.find('jobs', 'Start trip').disabled, false);
  page.list[0] = { ...NEW, ...NO_PIN, revision: '13631-778', locationStatus: BLOCKED['being checked'] };
  await page.refresh();
  assert.equal(page.find('jobs', 'Start trip').disabled, true);
  assert.ok(textOf(page, 'jobs').includes(BLOCKED['being checked']));
});

// ── Older visits and plain jobs ───────────────────────────────────────────

test('older visits keep their words, their label and their buttons', async () => {
  const page = await open(oldTrip({ action: 'start' }, { locationPrecision: 'uncertain', locationStatus: LEGACY_REASON }), { mode: 'plain' });
  assert.equal(page.find('jobs', 'Start trip').disabled, false);
  assert.deepEqual(labels(page), ['Approximate pin']);
  assert.doesNotMatch(textOf(page, 'jobs'), /could not confirm/);
  await page.tap('jobs', 'Details');
  assert.match(textOf(page, 'sheet'), /Pinned at.*approximate, the maps could not confirm it/);

  const lost = await open(oldTrip({ action: 'start' }, { latitude: null, longitude: null, locationPrecision: null, locationStatus: 'Address not found' }), { mode: 'plain' });
  assert.equal(lost.find('jobs', 'Start trip').disabled, false, 'as before: Jira says no');
  assert.deepEqual(labels(lost), ['Address not found']);

  const ending = await open(oldTrip({ ...END, arrivalRadiusM: 75 }), { mode: 'plain' });
  await ending.tap('jobs', 'End trip');
  assert.match(textOf(ending, 'sheet'), /it only works within 75 m of the customer address\./);
  const trip = { id: 't', issueKey: 'FV-12', phase: 'active', startCapture: {}, startedAt: '2026-12-29T09:00:00.000Z' };
  const shared = await open(oldTrip(END), { trip });
  await shared.tap('jobs', 'End trip');
  assert.match(textOf(shared, 'sheet'), /Existing arrival checks still apply\./);

  const moved = await open(OLD, { mode: 'plain' });
  moved.list[0] = { ...OLD, ...SITE };
  await moved.refresh();
  assert.match(textOf(moved, 'banner'), /Location updated: FV-12/);
});
