// Site Address is fixed from Start trip on (Harsha, 20 Dec): lib/address-lock.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addressToRestore, fieldToRestore, pinIsOpen, siteLocked } from '../src/lib/address-lock.js';

const FIELD = 'customfield_13636';
const OPEN = '1';
const ASSIGNED = '10842';
const EN_ROUTE = '10893';
const SPACE = { assignableStatuses: [OPEN, ASSIGNED] };

let id = 0;
const at = (minute) => `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000+0530`;
const status = (minute, from, to) => ({ id: String(++id), created: at(minute), items: [{ field: 'status', fieldId: 'status', from, to }] });
const address = (minute, fromString, toString) => ({ id: String(++id), created: at(minute), items: [{ field: 'Site Address', fieldId: FIELD, fromString, toString }] });
const restore = (histories) => addressToRestore({ histories, addressFieldId: FIELD, startStatusId: EN_ROUTE });

test('before Start trip the address is free to change', () => {
  assert.equal(restore([address(1, 'A', 'B'), status(2, OPEN, ASSIGNED), address(3, 'B', 'C')]), undefined);
});

test('started and never edited since: nothing to put back', () => {
  assert.equal(restore([address(1, 'A', 'B'), status(2, ASSIGNED, EN_ROUTE)]), undefined);
});

test('an edit after Start trip puts back the address the trip started with', () => {
  assert.deepEqual(restore([address(1, 'A', 'B'), status(2, ASSIGNED, EN_ROUTE), address(3, 'B', 'C')]), { value: 'B' });
});

test('once put back, the app\'s own change asks for nothing more', () => {
  assert.equal(restore([status(2, ASSIGNED, EN_ROUTE), address(3, 'B', 'C'), address(4, 'C', 'B')]), undefined);
});

test('several edits: the address at Start trip, not the one before the last edit', () => {
  assert.deepEqual(restore([status(2, ASSIGNED, EN_ROUTE), address(3, 'B', 'C'), address(4, 'C', 'D')]), { value: 'B' });
});

test('fixed from the first Start trip, later statuses included', () => {
  const histories = [status(2, ASSIGNED, EN_ROUTE), status(3, EN_ROUTE, '10005'), status(4, '10005', '10006'), address(5, 'B', 'C')];
  assert.deepEqual(restore(histories), { value: 'B' });
});

test('histories in any order are read oldest first', () => {
  const histories = [address(3, 'B', 'C'), status(2, ASSIGNED, EN_ROUTE), address(1, 'A', 'B')];
  assert.deepEqual(restore(histories.reverse()), { value: 'B' });
  assert.deepEqual(restore(histories), { value: 'B' });
});

test('only spacing or line breaks changed: not an edit worth undoing', () => {
  assert.equal(restore([status(2, ASSIGNED, EN_ROUTE), address(3, 'Malnad Towers,\n14th Cross', '  Malnad Towers, 14th Cross ')]), undefined);
});

test('an address that was empty at Start trip is put back empty', () => {
  assert.deepEqual(restore([status(2, ASSIGNED, EN_ROUTE), address(3, null, 'C')]), { value: null });
});

test('another field or another space\'s start status changes nothing', () => {
  const other = { id: '99', created: at(3), items: [{ field: 'Other', fieldId: 'customfield_1', fromString: 'x', toString: 'y' }] };
  assert.equal(restore([status(2, ASSIGNED, EN_ROUTE), other]), undefined);
  assert.equal(addressToRestore({ histories: [status(2, ASSIGNED, EN_ROUTE), address(3, 'B', 'C')], addressFieldId: FIELD, startStatusId: '777' }), undefined);
});

test('a space without the ids the lock needs is left alone (no guessing)', () => {
  const histories = [status(2, ASSIGNED, EN_ROUTE), address(3, 'B', 'C')];
  assert.equal(addressToRestore({ histories, addressFieldId: null, startStatusId: EN_ROUTE }), undefined);
  assert.equal(addressToRestore({ histories, addressFieldId: FIELD, startStatusId: null }), undefined);
  assert.equal(addressToRestore({ histories: undefined, addressFieldId: FIELD, startStatusId: EN_ROUTE }), undefined);
});

test('Site Coordinates stay put from Start trip on, follow the address before it', () => {
  assert.equal(siteLocked(OPEN, SPACE), false);
  assert.equal(siteLocked(ASSIGNED, SPACE), false);
  assert.equal(siteLocked(EN_ROUTE, SPACE), true);
  assert.equal(siteLocked(Number(EN_ROUTE), SPACE), true, 'ids compared as text');
  assert.equal(siteLocked(null, SPACE), false);
  assert.equal(siteLocked(EN_ROUTE, {}), false, 'a space without assignable statuses keeps the old behaviour');
});

// Harsha, 21 Dec: "after start trip no more change even though the location
// is exact or approximate". Site Coordinates is put back like the address.
const PIN = 'customfield_13936';
const pin = (minute, fromString, toString) => ({ id: String(++id), created: at(minute), items: [{ field: 'Site Coordinates', fieldId: PIN, fromString, toString }] });
const restorePin = (histories) => fieldToRestore({ histories, fieldId: PIN, startStatusId: EN_ROUTE });

test('Site Coordinates: free to change before Start trip, put back after it', () => {
  assert.equal(restorePin([pin(1, null, '12.958811, 77.650888'), status(2, OPEN, ASSIGNED), pin(3, '12.958811, 77.650888', '12.959483, 77.650903')]), undefined);
  // TT-5: typed by hand at 14:24, after Start trip at 13:23.
  assert.deepEqual(
    restorePin([pin(1, null, '12.958811, 77.650888'), status(2, ASSIGNED, EN_ROUTE), pin(3, '12.958811, 77.650888', '12.959483, 77.650903')]),
    { value: '12.958811, 77.650888' }
  );
});

test('Site Coordinates: cleared after Start trip is put back; put back asks for nothing more', () => {
  assert.deepEqual(restorePin([status(2, ASSIGNED, EN_ROUTE), pin(3, '1, 2', null)]), { value: '1, 2' });
  assert.equal(restorePin([status(2, ASSIGNED, EN_ROUTE), pin(3, '1, 2', '3, 4'), pin(4, '3, 4', '1, 2')]), undefined);
});

test('Site Coordinates: an address edit does not count as a pin edit, and the other way round', () => {
  assert.equal(restorePin([status(2, ASSIGNED, EN_ROUTE), address(3, 'B', 'C')]), undefined);
  assert.equal(restore([status(2, ASSIGNED, EN_ROUTE), pin(3, '1, 2', '3, 4')]), undefined);
});

// The two-map check asks more strictly than siteLocked whether a pin may
// still be written: a space without assignable statuses is not a free pass.
test('a pin may change only while the visit is known not to have started', () => {
  const trips = { start: { fromStatus: ASSIGNED, toStatus: EN_ROUTE }, end: { fromStatus: EN_ROUTE, toStatus: '10005' } };
  const isOpen = (statusId, space = { ...SPACE, trips }, statusCategory = 'indeterminate') => pinIsOpen({ statusId, statusCategory }, space);
  assert.deepEqual([isOpen(OPEN), isOpen(ASSIGNED), isOpen(Number(ASSIGNED))], [true, true, true]);
  assert.deepEqual([isOpen(EN_ROUTE), isOpen('10005'), isOpen('10006')], [false, false, false]);
  assert.equal(isOpen(ASSIGNED, undefined, 'done'), false);
  for (const unknown of [null, undefined, '']) assert.equal(isOpen(unknown), false);
  assert.deepEqual([isOpen(ASSIGNED, { trips }), isOpen(EN_ROUTE, { trips }), isOpen(Number(EN_ROUTE), { trips }), isOpen('10005', { trips })], [true, false, false, false]);
  assert.equal(isOpen(ASSIGNED, null), false);
  assert.equal(pinIsOpen({ statusId: ASSIGNED, tripStartedAt: at(2) }, SPACE), false);
  assert.equal(siteLocked(EN_ROUTE, { trips }), true, 'legacy visits also lock even without an assignable status list');
});
