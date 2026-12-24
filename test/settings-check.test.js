// The settings record's check (src/lib/settings-check.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import { MGTECHDEMO_SPACES as SPACES } from './fixtures/mgtechdemo-settings.js';
import { checkSettings, REPORT_FIELDS, reportFieldsFromRun, REQUIRED_VISIT_FIELDS, withSlaFields, withSpace } from '../src/lib/settings-check.js';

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

test("withSlaFields replaces one space's SLA fields, keeps the rest, and returns the same record when nothing changes", () => {
  const other = { id: '500', key: 'DIST', country: 'in', addressField: 'customfield_13631', urgencyField: null, slaFields: [], visit: null };
  const record = withSpace(withSpace(null, fv(), 'Asia/Kolkata'), other, 'UTC');
  const slas = [{ id: 'customfield_20001', name: 'Time to dispatch' }];
  const next = withSlaFields(record, 500, slas);
  assert.deepEqual(next.spaces[500].slaFields, slas);
  assert.deepEqual(next.spaces[11924], record.spaces[11924]);
  assert.equal(next.timeZone, 'Asia/Kolkata');
  assert.deepEqual(record.spaces[500].slaFields, []);
  assert.equal(withSlaFields(next, '500', slas), next);
  assert.equal(withSlaFields(record, '999', slas), null);
  assert.deepEqual(checkSettings(next), { ok: true });
});

test('an SLA field without a custom field id or a name fails the check', () => {
  const bad = { ...fv(), slaFields: [{ id: 'summary', name: 'Time to dispatch' }] };
  assert.match(checkSettings(withSpace(null, bad, 'UTC')).errors.join(';'), /each of slaFields/);
});

// ── The fields only the audit trail reads (24 Dec) ────────────────────────

test('report fields are optional, so settings saved before them still pass; a wrong id fails', () => {
  const older = fv();
  delete older.visit.reportFields;
  assert.deepEqual(checkSettings(withSpace(null, older, 'UTC')), { ok: true });
  assert.ok(REPORT_FIELDS.every((key) => !REQUIRED_VISIT_FIELDS.includes(key)));

  const saved = fv();
  saved.visit.reportFields = { workSummary: 'customfield_13659' };
  assert.deepEqual(checkSettings(withSpace(null, saved, 'UTC')), { ok: true });
  for (const wrong of ['summary', null, 'customfield_1,comment', 13659]) {
    saved.visit.reportFields = { workSummary: wrong };
    assert.match(checkSettings(withSpace(null, saved, 'UTC')).errors.join(';'), /report field workSummary is not a custom field id/);
  }
  saved.visit.reportFields = ['customfield_13659'];
  assert.match(checkSettings(withSpace(null, saved, 'UTC')).errors.join(';'), /reportFields/);
});

test('reportFieldsFromRun takes the ids Set up made, and leaves out what it has no id for', () => {
  const fields = {
    workSummary: { id: 'customfield_1', contextId: '9' },
    customerSignedOff: { id: 'customfield_2', options: { Yes: '1' } },
    revisitRequired: {},
    feedbackCallDate: { id: 'summary' },
    cancellationReason: { id: 'customfield_3' }
  };
  assert.deepEqual(reportFieldsFromRun({ ids: { fields } }), { workSummary: 'customfield_1', customerSignedOff: 'customfield_2' });
  assert.deepEqual(reportFieldsFromRun(null), {});
  assert.deepEqual(reportFieldsFromRun({ ids: {} }), {});
});
