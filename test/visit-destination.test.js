// Which visits get the address-first destination, and what Navigate may send
// to Google Maps (lib/visit-destination.js). Every place here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  admissionPolicy, blockedDestination, destinationPrecision, destinationText, isActivated, isNewerEdit, latestAddressEdit, navigationTarget, reportedDestination, visitPolicy, withDestination
} from '../src/lib/visit-destination.js';
import { PIN_RUN_REASONS } from '../src/lib/pin-run.js';
import { toTicket } from '../src/lib/tickets.js';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';

const FV = SPACES[11924];
const ACTIVATED = '2026-12-28T00:00:00.000Z';
const policy = (created, extra = {}) => visitPolicy({ created, activatedAt: ACTIVATED, configuredVisit: true, ...extra });

const auto = {
  issueId: '10001',
  revision: 'rev-1',
  address: 'Flat 302, Tower B, Sample Residency, 12 Example Road, opp. Test Hospital, Demo Nagar 560999',
  state: 'exact',
  source: 'geoapify',
  point: { latitude: 12.5, longitude: 77.5 },
  reason: 'maps-agree',
  apartM: 12.25
};
const manual = { ...auto, source: 'manual', point: { latitude: 12.501, longitude: 77.502 }, reason: null, apartM: null };

// ── visitPolicy ───────────────────────────────────────────────────────────

test('visits created from the activation instant on are v2, older ones stay legacy', () => {
  assert.equal(policy('2026-12-27T23:59:59.999Z'), 'legacy');
  assert.equal(policy('2026-12-28T00:00:00.000Z'), 'v2', 'exactly at activation');
  assert.equal(policy('2026-12-28T00:00:00.001Z'), 'v2');
});

test('the instant is compared, not the text: Jira writes its own offset without a colon', () => {
  assert.equal(policy('2026-12-28T05:30:00.000+0530'), 'v2', 'the same instant as activation');
  assert.equal(policy('2026-12-28T05:29:59.999+0530'), 'legacy');
  assert.equal(policy('2026-12-27T19:00:00.000-0500'), 'v2');
  assert.equal(policy('2026-12-28T00:00:00Z', { activatedAt: '2026-12-28T05:30:00+05:30' }), 'v2');
});

test('no usable activation instant means the rollout is off: every visit is legacy', () => {
  for (const activatedAt of [undefined, null, '', '   ', 'soon', 'true', '2026', '2026-12-28', '2026-12-28T00:00:00', '2026-13-01T00:00:00Z', '2026-02-30T00:00:00Z', 1798000200000, NaN, {}]) {
    assert.equal(policy('2027-06-01T00:00:00.000Z', { activatedAt }), 'legacy', String(activatedAt));
    assert.equal(policy(null, { activatedAt }), 'legacy', `${activatedAt}, no creation time either`);
  }
});

test('a plain job or an unconfigured space is legacy, whatever its dates', () => {
  for (const configuredVisit of [false, undefined, null]) {
    assert.equal(policy('2027-06-01T00:00:00.000Z', { configuredVisit }), 'legacy');
    assert.equal(policy(null, { configuredVisit }), 'legacy');
  }
});

test('a configured visit with no readable creation time is unknown, never guessed', () => {
  for (const created of [undefined, null, '', 'yesterday', '2026-12-28', '2026-12-28T00:00:00', '2026-02-30T00:00:00Z', NaN, {}]) {
    assert.equal(policy(created), 'unknown', String(created));
  }
});

// ── navigationTarget ──────────────────────────────────────────────────────

test('automatic pins navigate to the request address, exact or approximate, from either map', () => {
  for (const source of ['geoapify', 'ola']) {
    for (const state of ['exact', 'approximate']) {
      assert.deepEqual(navigationTarget({ ...auto, source, state }), { kind: 'address', value: auto.address });
    }
  }
});

test('a verified manual pin navigates to its coordinates, as the app writes them', () => {
  assert.deepEqual(navigationTarget({ ...manual, state: 'exact' }), { kind: 'manual', value: '12.501000, 77.502000' });
});

test('no directions while the pin is unusable, manual or not', () => {
  for (const state of ['pending', 'unresolved', 'unavailable', undefined, null, '', 'EXACT', 'uncertain']) {
    assert.equal(navigationTarget({ ...auto, state }), null, `automatic, ${state}`);
    assert.equal(navigationTarget({ ...manual, state }), null, `manual, ${state}`);
  }
});

test('a manual pin is always exact: a record that says otherwise is inconsistent', () => {
  assert.equal(navigationTarget({ ...manual, state: 'approximate' }), null);
});

test('a pin with no known source is not used', () => {
  for (const source of [null, undefined, '', 'google', 'customer']) {
    assert.equal(navigationTarget({ ...auto, source }), null, String(source));
  }
});

test('an invalid point disables directions, even when the address is fine', () => {
  const points = [
    null, undefined, {}, [12.5, 77.5], '12.5, 77.5',
    { latitude: '12.5', longitude: '77.5' }, { latitude: NaN, longitude: 77.5 },
    { latitude: 12.5 }, { latitude: 91, longitude: 77.5 }, { latitude: 12.5, longitude: 181 },
    { latitude: 12.5, longitude: Infinity }, { lat: 12.5, lng: 77.5 }
  ];
  for (const point of points) {
    assert.equal(navigationTarget({ ...auto, point }), null, JSON.stringify(point));
    assert.equal(navigationTarget({ ...manual, point }), null, JSON.stringify(point));
  }
});

test('a blank automatic address disables directions; a manual pin does not need the text', () => {
  for (const address of ['', '   ', '\n', null, undefined, 42]) {
    assert.equal(navigationTarget({ ...auto, address }), null, JSON.stringify(address));
  }
  assert.equal(navigationTarget({ ...manual, address: '' }).kind, 'manual');
});

test('nothing at all is not a destination', () => {
  for (const nothing of [null, undefined, '', 'x', 0, []]) assert.equal(navigationTarget(nothing), null);
});

test('only this request\'s address is used: not a map\'s label, a profile or a saved place', () => {
  const guest = navigationTarget(auto);
  const knownCustomer = navigationTarget({
    ...auto,
    formattedAddress: 'Somewhere Else, 560998',
    customer: { displayName: 'Known Customer', address: '99 Other Street, 560997' },
    savedPlace: { address: '1 Saved Lane', latitude: 1, longitude: 2 }
  });
  assert.deepEqual(knownCustomer, guest);
  assert.deepEqual(knownCustomer, { kind: 'address', value: auto.address });
});

test('the address goes out character for character', () => {
  const address = '  ಮನೆ 12,  Gate-2 “Sample” Works — behind Test Temple,Demo Nagar  560 999 ';
  assert.equal(navigationTarget({ ...auto, address }).value, address);
});

test('from the Jira request to Google: unit, script and landmark survive, and an edit changes the target', () => {
  const para = (...lines) => ({
    type: 'paragraph',
    content: lines.flatMap((text, i) => (i ? [{ type: 'hardBreak' }] : []).concat({ type: 'text', text }))
  });
  const addressOf = (value) => toTicket({
    id: '10001', key: 'FV-1',
    fields: { project: { id: '11924' }, created: '2026-12-28T05:30:00.000+0530', [FV.addressField]: value }
  }, SPACES, 100).address;

  const first = addressOf({ type: 'doc', content: [para('Flat 302, Tower B,', 'ಮಾದರಿ Residency,'), para('opp. Test Hospital, Demo Nagar 560999')] });
  const target = navigationTarget({ ...auto, address: first });
  for (const part of ['Flat 302', 'Tower B', 'ಮಾದರಿ Residency', 'opp. Test Hospital', '560999']) {
    assert.ok(target.value.includes(part), part);
  }
  const edited = addressOf('Gate 2, Sample Works\nDemo Nagar 560999');
  assert.equal(navigationTarget({ ...auto, address: edited }).value, 'Gate 2, Sample Works, Demo Nagar 560999');
});

// ── Admission, pause ──────────────────────────────────────────────────────

const ON = '2026-12-28T09:00:00Z';
const PAUSE = '2026-12-29T09:00:00Z';
const admit = (created, extra = {}) => admissionPolicy({ created, activatedAt: ON, configuredVisit: true, ...extra });

test('a pause keeps visits created from its instant on out, and is no way in for anyone else', () => {
  assert.equal(admit('2026-12-28T14:30:00.000+0530'), 'v2');
  assert.equal(admit('2026-12-29T08:59:59.999Z', { pausedAt: PAUSE }), 'v2');
  assert.equal(admit(PAUSE, { pausedAt: PAUSE }), 'legacy');
  assert.equal(admit('2026-12-28T08:59:59.999Z', { pausedAt: PAUSE }), 'legacy');
  assert.equal(admit(ON, { pausedAt: '2026-12-27T00:00:00Z' }), 'legacy', 'paused before it began');
  assert.equal(admit(null, { pausedAt: PAUSE }), 'unknown');
  assert.equal(admit(ON, { pausedAt: PAUSE, configuredVisit: false }), 'legacy');
  assert.equal(admit(ON, { pausedAt: PAUSE, activatedAt: undefined }), 'legacy');
});

test('a pause that is not a full instant admits nobody; an empty one is no pause', () => {
  for (const pausedAt of ['soon', '2026-12-29', '2026-12-29T09:00:00', '2026-02-30T09:00:00Z']) assert.equal(admit(ON, { pausedAt }), 'legacy', pausedAt);
  for (const pausedAt of [undefined, null, '']) assert.equal(admit(ON, { pausedAt }), 'v2');
});

test('the rollout is on only with a full instant', () => {
  assert.equal(isActivated({ activatedAt: ON }), true);
  for (const activatedAt of [undefined, null, '', 'true', '1', '2026-12-28', 1_800_000_000_000]) assert.equal(isActivated({ activatedAt }), false, String(activatedAt));
});

// ── Which edit ────────────────────────────────────────────────────────────

const FIELD = 'customfield_10001';
const edit = (id, created, fieldId = FIELD) => ({ id: String(id), created, items: [{ fieldId }] });
const latest = (histories) => latestAddressEdit({ histories, addressField: FIELD, created: ON });

test('the revision is the newest edit of the address, in whatever order Jira lists them', () => {
  const edits = [edit(12, '2026-12-28T10:00:00.000+0000'), edit(9, '2026-12-28T09:30:00.000+0000'), edit(20, '2026-12-28T11:00:00.000+0000', 'summary')];
  for (const histories of [edits, [...edits].reverse()]) {
    assert.deepEqual(latest(histories), { revision: '10001-12', revisedAt: Date.parse('2026-12-28T10:00:00Z'), editId: 12, isInHistory: true });
  }
  const moment = '2026-12-28T10:00:00.000+0000';
  assert.equal(latest([edit(9, moment), edit(12, moment)]).editId, 12, 'two in the same instant: the later id');
});

test('without an edit of the address the revision is the visit as created', () => {
  for (const histories of [[], [edit(20, '2026-12-28T11:00:00.000+0000', 'summary')], [{ id: '1', created: ON }]]) {
    assert.deepEqual(latest(histories), { revision: '10001-0', revisedAt: Date.parse(ON), editId: 0, isInHistory: false });
  }
});

test('an edit replaces a record only when it is later, or the space moved its address field', () => {
  const record = { addressField: FIELD, revisedAt: 1000, editId: 5 };
  assert.equal(isNewerEdit({ addressField: FIELD, revisedAt: 1000, editId: 5 }, record), false);
  assert.equal(isNewerEdit({ addressField: FIELD, revisedAt: 999, editId: 9 }, record), false);
  assert.equal(isNewerEdit({ addressField: FIELD, revisedAt: 1001, editId: 1 }, record), true);
  assert.equal(isNewerEdit({ addressField: FIELD, revisedAt: 1000, editId: 6 }, record), true);
  assert.equal(isNewerEdit({ addressField: 'customfield_2', revisedAt: 1, editId: 0 }, record), true);
});

// ── What others may see ───────────────────────────────────────────────────

const ADDRESS = 'Sample Residency, 12 Example Road, Demo Nagar, Testpur, Karnataka 560999';
const stored = (extra = {}) => ({
  schema: 1, issueId: '1', policy: 'v2', address: ADDRESS, revision: '10001-0', state: 'exact', source: 'ola',
  point: { latitude: 12.5, longitude: 77.5 }, reason: 'maps-agree', apartM: 4.2, published: true, run: { id: 'secret' }, ...extra
});

test('a found pin is pending, without its point, until published; anything else is said at once', () => {
  for (const state of ['exact', 'approximate']) {
    const hidden = reportedDestination(stored({ state, published: false }));
    assert.deepEqual(hidden, { issueId: '1', revision: '10001-0', address: ADDRESS, state: 'pending', source: null, point: null, reason: 'not-published', apartM: null });
    assert.equal(navigationTarget(hidden), null);
    const shown = reportedDestination(stored({ state }));
    assert.deepEqual([shown.state, shown.point, 'run' in shown, 'policy' in shown], [state, { latitude: 12.5, longitude: 77.5 }, false, false]);
    assert.deepEqual(navigationTarget(shown), { kind: 'address', value: ADDRESS });
  }
  const missing = { state: 'unresolved', source: null, point: null, reason: 'pin-missing', apartM: null, published: false };
  assert.deepEqual([reportedDestination(stored(missing)).state, reportedDestination(stored(missing)).reason], ['unresolved', 'pin-missing']);
  assert.deepEqual(reportedDestination({ issueId: '1', policy: 'v2' }), blockedDestination('1'));
});

test('published must be said outright', () => {
  for (const published of [undefined, null, false]) assert.equal(reportedDestination(stored({ published })).point, null);
});

const ticket = { id: '1', key: 'FV-1', address: ADDRESS, latitude: 1, longitude: 2, siteCoordinates: { latitude: 1, longitude: 2 }, bestPoint: { latitude: 1, longitude: 2 }, sitePrecision: 'exact' };

test('a ticket takes its pin from the destination and forgets every other one it carried', () => {
  const shown = withDestination(ticket, 'v2', reportedDestination(stored({ state: 'approximate', reason: 'one-map' })));
  assert.deepEqual(
    [shown.pinPolicy, shown.latitude, shown.longitude, shown.locationPrecision, shown.siteCoordinates, shown.sitePrecision, shown.bestPoint, shown.formattedAddress],
    ['v2', 12.5, 77.5, 'uncertain', { latitude: 12.5, longitude: 77.5 }, 'uncertain', null, null]
  );
  const none = withDestination(ticket, 'unknown', blockedDestination('1', ADDRESS));
  assert.deepEqual([none.latitude, none.longitude, none.siteCoordinates, none.bestPoint, none.sitePrecision, none.locationPrecision], [null, null, null, null, null, null]);
  assert.deepEqual(withDestination(ticket, 'legacy', null), { ...ticket, pinPolicy: 'legacy' });
});

test('a pin found for another address than the ticket shows is not used', () => {
  const other = withDestination({ ...ticket, address: `${ADDRESS} Gate 2` }, 'v2', reportedDestination(stored()));
  assert.deepEqual([other.siteCoordinates, other.destination.state, other.destination.revision], [null, 'pending', null]);
  assert.equal(navigationTarget(other.destination), null);
});

test('every state and reason has words, and only the two usable states a precision', () => {
  for (const state of ['pending', 'exact', 'approximate', 'unresolved', 'unavailable']) {
    for (const reason of PIN_RUN_REASONS) {
      const text = destinationText({ state, reason, apartM: 180.4 });
      assert.ok(typeof text === 'string' && text.length > 0 && !/undefined|NaN|null/.test(text), `${state} ${reason}: ${text}`);
    }
  }
  assert.equal(destinationText({ state: 'approximate', reason: 'maps-apart', apartM: 180.4 }), 'Approximate pin · Maps disagree by 180 m. Check the entrance before leaving.');
  assert.deepEqual(['exact', 'approximate', 'pending', 'unresolved', 'unavailable'].map((state) => destinationPrecision({ state })), ['exact', 'uncertain', null, null, null]);
  assert.equal(destinationPrecision(null), null);
});
