// This site's Field Trip settings in app storage (src/lib/settings-check.js
// for the shape). One KVS read per call, no cache, so a change applies at once.

import { kvs, WhereConditions } from '@forge/kvs';
import { checkSettings, reportFieldsFromRun, SETTINGS_KEY, SETUP_RUN_PREFIX } from './lib/settings-check.js';

export class SettingsError extends Error {
  constructor(errors) {
    super(`Settings refused: ${errors.join('; ')}`);
    this.name = 'SettingsError';
    this.errors = errors;
  }
}

/** The stored record, or null when there is none or it fails the check (logged, errors only). */
export async function loadSettings() {
  const record = await kvs.get(SETTINGS_KEY);
  if (!record) return null;
  const checked = checkSettings(record);
  if (!checked.ok) {
    console.error('Stored Field Trip settings fail their check:', checked.errors.join('; '));
    return null;
  }
  return record;
}

/** This site's spaces keyed by project id: {} when Field Trip isn't set up here. */
export async function loadSpaces() {
  return (await loadSite()).spaces;
}

/**
 * This site's spaces and time zone, read once per request (one storage
 * read). `spaces` is {} when Field Trip is not set up here.
 */
export async function loadSite() {
  const record = await loadSettings();
  return { spaces: record?.spaces ?? {}, timeZone: record?.timeZone ?? null };
}

/**
 * The ids of the fields only the audit trail reads (REPORT_FIELDS) in one
 * space: { [key]: id }. From its settings; a space set up before they were
 * saved there takes them from the Set up run that made it. A space with
 * neither, or storage failing, has none: the trail then says which.
 *
 * Cost: nothing when saved, else 1 storage query per 10 set ups on the site.
 * Nothing is written, so it can never undo a change Set up is saving.
 */
export async function loadReportFields(space) {
  if (space.visit.reportFields) return space.visit.reportFields;
  try {
    let cursor;
    do {
      let query = kvs.query().where('key', WhereConditions.beginsWith(SETUP_RUN_PREFIX)).limit(10);
      if (cursor) query = query.cursor(cursor);
      const page = await query.getMany();
      const made = page.results.find(({ value }) => String(value?.ids?.projectId) === String(space.id));
      if (made) return reportFieldsFromRun(made.value);
      cursor = page.nextCursor;
    } while (cursor);
  } catch (error) {
    console.error('Reading the audit trail field ids from Set up failed:', error?.message);
  }
  return {};
}

/** Write `record`, or throw SettingsError and write nothing. */
export async function saveSettings(record) {
  const checked = checkSettings(record);
  if (!checked.ok) throw new SettingsError(checked.errors);
  await kvs.set(SETTINGS_KEY, record);
}
