// This site's Field Trip settings in app storage (src/lib/settings-check.js
// for the shape). One KVS read per call, no cache, so a change applies at once.

import { kvs } from '@forge/kvs';
import { checkSettings, SETTINGS_KEY } from './lib/settings-check.js';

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

/** Write `record`, or throw SettingsError and write nothing. */
export async function saveSettings(record) {
  const checked = checkSettings(record);
  if (!checked.ok) throw new SettingsError(checked.errors);
  await kvs.set(SETTINGS_KEY, record);
}
