// One pin, every reader: what the technician's card, the queue page, the
// manager page and Rovo each say about a visit under the two-map check, in
// every state its pin can be in. Nobody may fall back to a raw geocode, a
// map's label or what Jira's field holds, or call a pin exact because
// nothing says otherwise. An older visit reads as it always did.
// Nothing here is a real place or person.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import { FV, SITE_SPACES } from './pin-fixture.js';
import { PIN, PIN_ADDRESS, pinDestination } from './visit-fixtures.js';
import { NEW, open } from './visit-page.js';
import * as config from '../src/config.js';
import * as tickets from '../src/lib/tickets.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as tripCapture from '../src/lib/trip-capture.js';
import * as addressLock from '../src/lib/address-lock.js';
import * as safeError from '../src/lib/safe-error.js';
import { isBeingChecked, projectDestination, withDestination } from '../src/lib/visit-destination.js';
import { dispatcherText } from '../src/lib/pin-text.js';
import { buildPlan, visitPoint } from '../src/lib/dispatch-grid.js';
import { briefAnswer } from '../src/lib/rovo-decide.js';
import { candidatesAnswer, needsAttentionAnswer } from '../src/lib/rovo-answers.js';
import { EXACT_PIN_HINT, nearestWords, pinWords, positionWords, PRECISION_TEXT } from '../static/hello-world/src/pinWords.js';

const FIX_PIN = 'Add the building or house number to Site Address, or edit Site Coordinates in Jira.';
const NOT_FOUND = 'We couldn’t confirm this address. Ask dispatch to check the building or set the pin.';

/** state of the pin → [the destination, what the technician reads, what a dispatcher reads, what a dispatcher can do] */
const USABLE = {
  exact: [pinDestination('exact'), 'Geocoded', 'Exact pin', null],
  manual: [pinDestination('manual'), 'Geocoded', 'Exact pin · Set in Jira', null],
  'one map': [pinDestination('approximate', { reason: 'one-map', apartM: null }),
    'Approximate pin · Only one map found this address.', 'Approximate pin · Only one map found this address.', FIX_PIN],
  'maps apart': [pinDestination('approximate', { reason: 'maps-apart', apartM: 180.4 }),
    'Approximate pin · Maps disagree by 180 m. Check the entrance before leaving.', 'Approximate pin · Maps disagree by 180 m.', FIX_PIN]
};
const BLOCKED = {
  'being checked': [pinDestination('pending'), 'Checking the customer address…', 'Checking the customer address…', null],
  outage: [pinDestination('unavailable', { reason: 'maps-unavailable' }),
    'Maps are temporarily unavailable. Dispatch can retry the lookup.', 'Maps are temporarily unavailable.', 'Use Retry lookup in the visit’s Field Trip panel.'],
  'no pin': [pinDestination('unresolved', { reason: 'no-match' }), NOT_FOUND, 'We couldn’t confirm this address.', FIX_PIN],
  'no PIN code': [pinDestination('unresolved', { reason: 'pin-missing' }),
    'Add the six-digit PIN code to Site Address.', 'Add the six-digit PIN code to Site Address.', null],
  'no address': [pinDestination('unresolved', { reason: 'address-missing', address: '' }), 'No address', 'No address', null],
  'a change to confirm': [pinDestination('pending', { reason: 'edit-unverified' }),
    'Site Coordinates was changed in Jira. Edit Site Coordinates in Jira to set the pin.', 'Site Coordinates was changed in Jira.', 'Edit Site Coordinates in Jira to set the pin.']
};
const EVERY = { ...USABLE, ...BLOCKED };
const isUsable = (name) => Object.hasOwn(USABLE, name);
const precisionOf = (name) => (!isUsable(name) ? null : ['exact', 'manual'].includes(name) ? 'exact' : 'uncertain');

// What an older reader could still pick up by mistake.
const WRONG = { latitude: 12.7, longitude: 77.7 };
const raw = (destination, extra = {}) => ({
  id: destination.issueId, key: 'FV-12', projectId: FV.id, country: 'in', summary: 'Repair', address: destination.address, created: '2026-12-29T08:00:00.000+0000',
  statusId: '10842', status: 'Assigned', statusCategory: 'indeterminate', priority: 'High', assignee: { accountId: 'tech-account', displayName: 'Technician' }, slas: [],
  ...WRONG, formattedAddress: 'Wrong Label', locationPrecision: 'exact', locationStatus: 'Geocoded', bestPoint: { ...WRONG, precision: 'exact' },
  siteCoordinates: { ...WRONG }, siteCoordinatesText: '12.700000, 77.700000', sitePrecision: 'exact', ...extra
});
const isClean = (value) => assert.doesNotMatch(JSON.stringify(value), /12\.7|77\.7|Wrong Label/);
/** The ticket as a list has it once its pin was looked up. Jira's own text stays on it, for the code that keeps the field. */
const ticketFor = (destination, extra) => {
  const { siteCoordinatesText, ...ticket } = withDestination(raw(destination, extra), 'v2', destination);
  isClean(ticket);
  return ticket;
};

/** A plan as the road service measures it. */
const byRoad = (plan) => ({ ...plan, waiting: plan.waiting.map((row) => ({ ...row, options: row.options.map((option) => ({ ...option, byRoad: true })) })) });

/** The ticket as src/jobs.js puts it on the technician's list. */
async function cardOf(ticket) {
  const { refreshJob } = backendModule('jobs.js', {
    kvs: { get: async () => null, set: async () => {}, delete: async () => {} },
    getProjectIssue: async () => ticket, locateTickets: async (list) => list, syncSiteCoordinates: async (list) => list,
    pinIsOpen: addressLock.pinIsOpen, pinRolloutIsOn: () => true, isBeingChecked, console,
    ...tripCapture, ...tickets, ...fieldVisitConfig, ...config, ...safeError
  }, ['refreshJob']);
  return structuredClone(await refreshJob(ticket.key, SITE_SPACES));
}

for (const [name, [destination, forTechnician, forDispatcher, fix]] of Object.entries(EVERY)) {
  const usable = isUsable(name);
  const precision = precisionOf(name);

  test(`${name}: the projection says it once, for everyone`, () => {
    const projected = {
      revision: destination.revision, source: destination.source, locationPrecision: precision, locationStatus: forTechnician,
      latitude: usable ? PIN.latitude : null, longitude: usable ? PIN.longitude : null, canNavigate: usable, canStart: usable
    };
    assert.deepEqual(projectDestination(destination), projected);
    const ticket = ticketFor(destination);
    assert.deepEqual(Object.fromEntries(Object.keys(projected).map((key) => [key, ticket[key]])), projected);
    assert.deepEqual([ticket.siteCoordinates, ticket.sitePrecision, ticket.formattedAddress, ticket.bestPoint], [usable ? PIN : null, precision, null, null]);
  });

  test(`${name}: the technician's card`, async () => {
    const job = await cardOf(ticketFor(destination));
    if (!destination.address) return assert.equal(job, null, 'as before: no address, not on the list');
    isClean(job);
    assert.deepEqual(
      [job.pinPolicy, job.revision, job.source, job.latitude, job.locationPrecision, job.locationStatus, job.canNavigate, job.canStart],
      ['v2', destination.revision, destination.source, usable ? PIN.latitude : null, precision, forTechnician, usable, usable]
    );
    const page = await open({ ...NEW, ...job }, { mode: 'plain' });
    for (const label of ['Start trip', 'Navigate']) assert.equal(page.find('jobs', label).disabled, !usable, label);
    const card = page.byId('jobs').textContent;
    if (precision === 'exact') assert.doesNotMatch(card, /pin|Geocoded/i);
    else assert.ok(card.includes(forTechnician), card);
  });

  test(`${name}: the queue page`, () => {
    const ticket = ticketFor(destination);
    assert.deepEqual(ticket.pinNote, dispatcherText(destination));
    assert.deepEqual(pinWords(ticket), {
      hasPin: usable, text: forDispatcher, isWarning: precision !== 'exact' && name !== 'being checked', hint: fix
    });
    assert.doesNotMatch(`${forDispatcher} ${fix}`, /Ask dispatch|in Site Coordinates/, 'the reader is the dispatcher');
  });

  test(`${name}: the manager page and Rovo`, () => {
    const ticket = ticketFor(destination, { assignee: null, statusId: '1' });
    assert.deepEqual(visitPoint(ticket), usable ? PIN : null);
    const near = { accountId: 'near', displayName: 'Near', latitude: 12.51, longitude: 77.5 };
    const plan = buildPlan({ waiting: [ticket], technicians: [near] });
    const [row] = plan.waiting;
    assert.deepEqual([row.located, row.needs, row.options.length], [usable, usable ? null : 'location', usable ? 1 : 0]);
    assert.deepEqual(row.pinNote, precision === 'exact' ? undefined : dispatcherText(destination));

    const grid = { plan, space: { id: FV.id, key: 'FV' }, reachKm: 15 };
    const answer = candidatesAnswer(grid, 'FV-12');
    assert.equal(answer.visit.siteNote, precision === 'exact' ? undefined : forDispatcher);
    const why = [forDispatcher, fix].filter(Boolean).join(' ');
    assert.equal(answer.needsManager, usable ? null : why);
    assert.deepEqual(needsAttentionAnswer(grid).needsYou.map((visit) => visit.why), usable ? [] : [why]);
    const brief = briefAnswer({ space: { key: 'FV' }, plan: byRoad(plan) });
    assert.equal(brief.visits[0].siteNote, precision === 'exact' ? undefined : forDispatcher);
    for (const said of [row, answer, brief]) assert.doesNotMatch(JSON.stringify(said), /12\.5|77\.5|latitude/, 'no position leaves the server');
  });
}

test('a record that does not add up blocks both ways out, and shows no point', () => {
  for (const broken of [{ point: null }, { point: { latitude: 'x', longitude: 77.5 } }, { point: { latitude: 0, longitude: 200 } }, { source: null }, { source: 'elsewhere' }, { address: ' ' }]) {
    const said = projectDestination(pinDestination('exact', broken));
    assert.deepEqual([said.canStart, said.canNavigate, said.latitude, said.longitude, said.locationPrecision], [false, false, null, null, null], JSON.stringify(broken));
    assert.notEqual(said.locationStatus, 'Geocoded');
  }
  for (const nothing of [null, undefined]) assert.deepEqual([projectDestination(nothing).canStart, projectDestination(nothing).locationPrecision], [false, null]);
  const guessed = projectDestination(pinDestination('manual', { state: 'approximate' }));
  assert.deepEqual([guessed.canStart, guessed.canNavigate, guessed.locationPrecision], [false, false, null], 'a confirmed pin is exact or it is nothing');
});

test('from Start trip on the pin is fixed: the queue still says what it is, and no longer how to change it', () => {
  for (const name of ['one map', 'maps apart']) {
    const [destination, , text] = USABLE[name];
    const ticket = withDestination(raw(destination, { address: 'Edited since' }), 'v2', destination, { isUnderWay: true });
    assert.deepEqual(pinWords(ticket), { hasPin: true, text, isWarning: true, hint: null });
  }
  const lost = withDestination(raw(BLOCKED['no pin'][0]), 'v2', BLOCKED['no pin'][0], { isUnderWay: true });
  assert.equal(pinWords(lost).hint, null);
});

test('a visit under the check whose precision or status got lost is not shown as exact', async () => {
  const { locationPrecision, sitePrecision, locationStatus, ...ticket } = ticketFor(USABLE.manual[0]);
  const job = await cardOf(ticket);
  assert.deepEqual([job.locationPrecision ?? null, job.locationStatus ?? null], [null, null]);
  const page = await open({ ...NEW, ...job }, { mode: 'plain' });
  await page.tap('jobs', 'Details');
  assert.doesNotMatch(page.byId('sheet').textContent, /works within 50 m/);
});

// ── Older visits, plain jobs, and the rollout off ─────────────────────────

test('older visits and plain jobs: the queue page reads word for word as it did', () => {
  const located = { address: 'x', latitude: 1, longitude: 2, locationStatus: 'Geocoded' };
  const words = (ticket) => Object.values(pinWords(ticket));
  for (const policy of [{}, { pinPolicy: 'legacy' }]) {
    assert.deepEqual(words({ ...located, ...policy, locationPrecision: 'exact' }), [true, 'exact address', false, null]);
    assert.deepEqual(words({ ...located, ...policy, locationPrecision: 'street' }), [true, 'street only, not the building', true, EXACT_PIN_HINT]);
    assert.deepEqual(words({ ...located, ...policy, locationPrecision: 'area' }), [true, 'area only, not the building', true, EXACT_PIN_HINT]);
    assert.deepEqual(words({ ...located, ...policy, locationPrecision: 'uncertain' }), [true, 'approximate, the maps could not confirm it', true, EXACT_PIN_HINT]);
    assert.deepEqual(words({ ...located, ...policy, locationPrecision: null }), [true, 'area only, not the building', false, null]);
    const lost = { address: 'x', latitude: null, longitude: null, ...policy };
    assert.deepEqual(words({ ...lost, locationStatus: 'Waiting for geocoding' }), [false, 'Waiting for geocoding', true, null]);
    assert.deepEqual(words({ ...lost, locationStatus: 'Address not found' }), [false, 'Address not found', true, EXACT_PIN_HINT]);
    assert.deepEqual(words({ ...lost, address: '', locationStatus: 'No address' }), [false, 'No address', true, null]);
  }
  assert.equal(EXACT_PIN_HINT, 'For an exact pin, add the building or house number to Site Address, or type the exact "lat, lng" in Site Coordinates.');
  assert.deepEqual(Object.keys(PRECISION_TEXT), ['exact', 'street', 'area', 'uncertain']);
});

test('older visits: the job, the grid row and Rovo carry nothing new', async () => {
  const older = withDestination(raw(pinDestination('exact')), 'legacy', null);
  const job = await cardOf(older);
  assert.deepEqual([job.latitude, job.locationPrecision, job.locationStatus, job.formattedAddress], [12.7, 'exact', 'Geocoded', 'Wrong Label']);
  for (const key of ['pinPolicy', 'revision', 'source', 'canNavigate', 'canStart', 'isUnderWay', 'pinNote']) assert.ok(!(key in job), key);
  assert.equal((await cardOf({ ...older, sitePrecision: undefined })).locationPrecision, 'exact', 'their reading of a pin nobody marked stays');

  const near = { accountId: 'near', displayName: 'Near', latitude: 12.71, longitude: 77.7 };
  const plan = buildPlan({ waiting: [{ ...older, assignee: null, siteCoordinates: null }, { ...older, key: 'FV-13', siteCoordinates: null, latitude: null }], technicians: [near] });
  assert.deepEqual(plan.waiting.map((row) => [row.located, 'pinNote' in row]), [[true, false], [false, false]], 'the geocode of the address still counts for them');
  assert.deepEqual(Object.keys(plan.waiting[0].options[0]), ['accountId', 'displayName', 'km', 'minutes', 'byRoad', 'seenAt', 'state', 'busyWith', 'mine']);
  const grid = { plan, space: { id: FV.id, key: 'FV' }, reachKm: 15 };
  assert.equal('siteNote' in candidatesAnswer(grid, 'FV-12').visit, false);
  assert.equal(needsAttentionAnswer(grid).needsYou[0].why, 'The site has no location yet, so there are no distances.');
  assert.equal('siteNote' in briefAnswer({ space: { key: 'FV' }, plan: byRoad(plan) }).visits[0], false);
});

test('a technician\'s position on the queue page: as before without an arrival, never "live" with one', () => {
  const time = () => '2:32 PM';
  assert.deepEqual(positionWords({ latitude: 12.5, longitude: 77.5, accuracy: 9.6 }, time), { latitude: 12.5, longitude: 77.5, button: 'View on map · ±10 m', note: null });
  assert.deepEqual(positionWords({ latitude: 12.5, longitude: 77.5, accuracy: null }, time), { latitude: 12.5, longitude: 77.5, button: 'View on map', note: null });
  assert.equal(positionWords({ latitude: null, longitude: null, accuracy: null }, time), null);

  const arrival = { kind: 'arrival', recordedAt: '2026-12-29T09:02:00.000Z', accuracy: 12.4, latitude: 12.6, longitude: 77.6 };
  const arrived = positionWords({ latitude: 12.5, longitude: 77.5, accuracy: null, arrival, positionApproximate: true }, time);
  assert.deepEqual(arrived, { latitude: 12.6, longitude: 77.6, button: 'View arrival · ±12 m', note: 'Last known arrival 2:32 PM. Distances start from the approximate pin.' });
  assert.equal(positionWords({ latitude: 12.5, longitude: 77.5, arrival }, time).note, 'Last known arrival 2:32 PM');
  assert.doesNotMatch(JSON.stringify(arrived), /\blive\b|\bnow\b/i);

  assert.equal(nearestWords({ distanceKm: 1 }), '');
  assert.equal(nearestWords({ distanceKm: 1, fromApproximate: true }), ' · from an approximate pin');
});
