import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateLocation,
  validateComment,
  validateTransition,
  buildCommentAdf,
  buildArrivalText,
  validateLocationBatch,
  chooseOrigin,
  MAX_COMMENT_LENGTH
} from '../src/lib/validate.js';
import { extractAddressText } from '../src/lib/address.js';
import { createToken, hashToken } from '../src/lib/tokens.js';

test('validateLocation accepts numbers and numeric strings', () => {
  assert.deepEqual(validateLocation({ latitude: 12.5, longitude: '77.1', accuracy: 8 }), {
    ok: true,
    value: { latitude: 12.5, longitude: 77.1, accuracy: 8 }
  });
  assert.deepEqual(validateLocation({ latitude: 1, longitude: 2 }).value.accuracy, null);
});

test('validateLocation rejects bad input', () => {
  assert.equal(validateLocation({ latitude: 200, longitude: 0 }).ok, false);
  assert.equal(validateLocation({ latitude: 'x', longitude: 0 }).ok, false);
  assert.equal(validateLocation({}).ok, false);
  assert.equal(validateLocation(null).ok, false);
  assert.equal(validateLocation({ latitude: 1, longitude: 2, accuracy: -5 }).ok, false);
});

test('validateComment trims, limits length and defaults to internal', () => {
  assert.deepEqual(validateComment({ text: '  fixed  ' }), {
    ok: true,
    value: { text: 'fixed', visibleToCustomer: false }
  });
  assert.equal(validateComment({ text: 'hi', visibleToCustomer: 'yes' }).value.visibleToCustomer, false);
  assert.equal(validateComment({ text: 'hi', visibleToCustomer: true }).value.visibleToCustomer, true);
  assert.equal(validateComment({ text: '   ' }).ok, false);
  assert.equal(validateComment({ text: 42 }).ok, false);
  assert.equal(validateComment({ text: 'x'.repeat(MAX_COMMENT_LENGTH + 1) }).ok, false);
});

test('validateTransition requires a numeric id', () => {
  assert.deepEqual(validateTransition({ transitionId: 31 }), {
    ok: true,
    value: { transitionId: '31', comment: '' }
  });
  assert.equal(validateTransition({ transitionId: '31; drop' }).ok, false);
  assert.equal(validateTransition({}).ok, false);
});

test('buildCommentAdf makes one paragraph per line plus a footer', () => {
  const adf = buildCommentAdf('Line one\n\nLine two');

  assert.equal(adf.type, 'doc');
  assert.equal(adf.version, 1);
  assert.equal(adf.content.length, 4);
  assert.equal(adf.content[0].content[0].text, 'Line one');
  assert.deepEqual(adf.content[1], { type: 'paragraph' });
  assert.equal(adf.content[3].content[0].text, 'Sent from the field technician app');
});

test('validateLocationBatch keeps good points, fixes bad times, sorts oldest first', () => {
  const now = Date.parse('2026-11-26T10:00:00Z');
  const result = validateLocationBatch(
    {
      points: [
        { latitude: 12.9, longitude: 77.5, accuracy: 10, recordedAt: '2026-11-26T09:58:00Z' },
        { latitude: 999, longitude: 0 },
        { latitude: 12.8, longitude: 77.4, recordedAt: '2026-11-26T09:50:00Z' },
        { latitude: 12.7, longitude: 77.3, recordedAt: '2020-01-01T00:00:00Z' }
      ]
    },
    60,
    now
  );

  assert.equal(result.ok, true);
  assert.equal(result.value.length, 3);
  assert.deepEqual(result.value.map((p) => p.recordedAt), [
    '2026-11-26T09:50:00.000Z',
    '2026-11-26T09:58:00.000Z',
    '2026-11-26T10:00:00.000Z'
  ]);
});

test('validateLocationBatch rejects empty, oversized and all-bad batches', () => {
  assert.equal(validateLocationBatch({ points: [] }, 60).ok, false);
  assert.equal(validateLocationBatch({}, 60).ok, false);
  assert.equal(validateLocationBatch({ points: [{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }] }, 1).ok, false);
  assert.equal(validateLocationBatch({ points: [{ latitude: 'x' }] }, 60).ok, false);
});

test('buildArrivalText records time, position and distance', () => {
  const text = buildArrivalText({
    arrivedAt: '2026-11-26T10:00:00.000Z',
    latitude: 12.97161,
    longitude: 77.59461,
    accuracy: 12.4,
    distanceMeters: 48.6
  });

  assert.match(text, /Arrived on site at 2026-11-26T10:00:00.000Z/);
  assert.match(text, /12\.97161, 77\.59461 \(±12 m\)/);
  assert.match(text, /49 m/);
});

test('extractAddressText flattens strings, objects and ADF', () => {
  assert.equal(extractAddressText('  12 Main St '), '12 Main St');
  assert.equal(extractAddressText({ value: 'Plot 4' }), 'Plot 4');
  assert.equal(
    extractAddressText({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '1 Road' }, { type: 'text', text: 'City' }] }]
    }),
    '1 Road City'
  );
  assert.equal(extractAddressText(null), '');
  assert.equal(extractAddressText(42), '');
});

test('tokens are random, URL safe and hashed consistently', () => {
  const a = createToken();
  const b = createToken();

  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(hashToken(a), hashToken(a));
  assert.match(hashToken(a), /^[0-9a-f]{64}$/);
});

// ── Where a technician's job distances are measured from ────────────────────
const NOW = Date.parse('2026-12-01T10:00:00Z');
const fresh = { lat: '12.97', lon: '77.64', acc: '20', at: '2026-12-01T09:59:30Z' };
const stored = { latitude: 12.9, longitude: 77.6, recordedAt: '2026-12-01T09:58:00Z' };

test('chooseOrigin uses and saves a fresh, valid fix that is newer than the stored one', () => {
  const { origin, save } = chooseOrigin(fresh, stored, NOW);
  assert.equal(save, true);
  assert.deepEqual(origin, { latitude: 12.97, longitude: 77.64, accuracy: 20, recordedAt: '2026-12-01T09:59:30.000Z' });
});

test('chooseOrigin never saves a stale, older or undated fix over the stored position', () => {
  // Older than the stored position (an upload got there first).
  assert.deepEqual(chooseOrigin({ ...fresh, at: '2026-12-01T09:57:00Z' }, stored, NOW), { origin: stored, save: false });
  // Too old (page was hidden for a while).
  assert.deepEqual(chooseOrigin({ ...fresh, at: '2026-12-01T09:50:00Z' }, null, NOW).save, false);
  // No time given: may be used for distances, never saved as fresh.
  const undated = chooseOrigin({ lat: '12.97', lon: '77.64' }, null, NOW);
  assert.equal(undated.save, false);
  assert.equal(undated.origin.latitude, 12.97);
  // From the future (clock skew beyond a minute).
  assert.equal(chooseOrigin({ ...fresh, at: '2026-12-01T10:05:00Z' }, null, NOW).save, false);
});

test('chooseOrigin rejects missing or bad coordinates and accuracy', () => {
  assert.deepEqual(chooseOrigin({ lat: '', lon: '' }, stored, NOW), { origin: stored, save: false });
  assert.deepEqual(chooseOrigin({ lat: '200', lon: '77' }, stored, NOW), { origin: stored, save: false });
  assert.deepEqual(chooseOrigin({ ...fresh, acc: '-5' }, stored, NOW), { origin: stored, save: false });
  assert.deepEqual(chooseOrigin({}, null, NOW), { origin: null, save: false });
});
