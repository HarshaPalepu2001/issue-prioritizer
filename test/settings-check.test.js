// The settings record's check (src/lib/settings-check.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';
import { checkSettings, REQUIRED_VISIT_FIELDS, withSpace } from '../src/lib/settings-check.js';

const fv = () => ({ ...structuredClone(SPACES[11924]), id: '11924', country: 'in' });

test("mgtechdemo's FV entry, as a settings record, passes", () => {
  assert.deepEqual(checkSettings(withSpace(null, fv(), 'Asia/Kolkata')), { ok: true });
  assert.ok(REQUIRED_VISIT_FIELDS.includes('tripStartedAt'));
});

test('every problem is listed at once', () => {
  const entry = fv();
  entry.country = 'IND';
  delete entry.visit.fields.tripEndedAt;
  entry.visit.stages = { 10893: 'start', 10005: 'start' };
  const result = checkSettings({ version: 1, timeZone: 'Mars/Base', spaces: { 11924: entry } });
  assert.equal(result.ok, false);
  const text = result.errors.join('\n');
  assert.match(text, /timeZone/);
  assert.match(text, /country/);
  assert.match(text, /tripEndedAt is missing/);
  assert.match(text, /stage start must be on exactly one status \(found 2\)/);
  assert.match(text, /stage end must be on exactly one status \(found 0\)/);
});

test('an entry whose id does not match its key, or a wrong version, fails', () => {
  assert.equal(checkSettings({ ...withSpace(null, fv(), 'UTC'), version: 2 }).ok, false);
  assert.equal(checkSettings({ version: 1, timeZone: 'UTC', spaces: { 1: fv() } }).ok, false);
  assert.equal(checkSettings(null).ok, false);
  assert.equal(checkSettings({ version: 1, timeZone: 'UTC', spaces: [] }).ok, false);
});

test('a space with no visits (visit null) is allowed; withSpace keeps the others', () => {
  const other = { id: '500', key: 'DIST', country: 'in', addressField: 'customfield_13631', urgencyField: null, slaFields: [], visit: null };
  const record = withSpace(withSpace(null, fv(), 'Asia/Kolkata'), other, 'UTC');
  assert.deepEqual(Object.keys(record.spaces).sort(), ['11924', '500']);
  assert.equal(record.timeZone, 'Asia/Kolkata');
  assert.deepEqual(checkSettings(record), { ok: true });
});
