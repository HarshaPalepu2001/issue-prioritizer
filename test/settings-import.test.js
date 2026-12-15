// Import and Export of this site's settings (Set up → Settings file): admin
// only; a file that fails the check is refused and the saved one stays.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSetupHandlers, NOT_ADMIN, SetupRefusal } from '../src/setup.js';
import { checkSettings, SETTINGS_KEY } from '../src/lib/settings-check.js';
import { SettingsError } from '../src/settings.js';
import { MGTECHDEMO } from './fixtures/mgtechdemo-settings.js';

function handlers({ admin = true, saved = null } = {}) {
  const data = new Map(saved ? [[SETTINGS_KEY, structuredClone(saved)]] : []);
  const calls = [];
  const h = createSetupHandlers({
    userJira: async (method, path) => {
      calls.push(`${method} ${path}`);
      return { status: 200, body: { permissions: { ADMINISTER: { havePermission: admin } } } };
    },
    appJira: async () => ({ status: 200, body: {} }),
    store: {
      get: async (key) => (data.has(key) ? structuredClone(data.get(key)) : undefined),
      set: async (key, value) => { data.set(key, structuredClone(value)); }
    },
    // As src/settings.js saveSettings: checked, then written, or nothing.
    saveSettings: async (record) => {
      const checked = checkSettings(record);
      if (!checked.ok) throw new SettingsError(checked.errors);
      data.set(SETTINGS_KEY, structuredClone(record));
    }
  });
  return { h, saved: () => data.get(SETTINGS_KEY) ?? null, calls };
}

const text = (record) => JSON.stringify(record, null, 2);

test('Import saves a good file; Export gives back exactly what was saved', async () => {
  const { h, saved } = handlers();
  assert.deepEqual(await h.exportSettings({}), { settings: null });
  assert.deepEqual(await h.importSettings({ settings: text(MGTECHDEMO) }), { success: true, spaces: 2 });
  assert.deepEqual(saved(), MGTECHDEMO);
  assert.equal((await h.exportSettings({})).settings, text(MGTECHDEMO));
});

test('a file that fails the check is refused with its errors, and the saved settings stay', async () => {
  const { h, saved } = handlers({ saved: MGTECHDEMO });
  const broken = structuredClone(MGTECHDEMO);
  delete broken.timeZone;
  const answer = await h.importSettings({ settings: text(broken) });
  assert.equal(answer.success, false);
  assert.ok(answer.errors.length > 0);
  assert.deepEqual(saved(), MGTECHDEMO);

  assert.deepEqual(await h.importSettings({ settings: '{ not json' }), { success: false, errors: ['The file is not valid JSON.'] });
  assert.deepEqual(saved(), MGTECHDEMO);
});

test('an empty or oversized file is refused before anything is read', async () => {
  const { h, saved } = handlers({ saved: MGTECHDEMO });
  await assert.rejects(h.importSettings({ settings: '  ' }), (error) => error instanceof SetupRefusal);
  await assert.rejects(h.importSettings({ settings: 'x'.repeat(200_001) }), (error) => error instanceof SetupRefusal);
  assert.deepEqual(saved(), MGTECHDEMO);
});

test('a non-admin can neither import nor export, and nothing but the permission check runs', async () => {
  const { h, saved, calls } = handlers({ admin: false, saved: MGTECHDEMO });
  await assert.rejects(h.exportSettings({}), (error) => error instanceof SetupRefusal && error.message === NOT_ADMIN);
  await assert.rejects(h.importSettings({ settings: text(MGTECHDEMO) }), (error) => error instanceof SetupRefusal && error.message === NOT_ADMIN);
  assert.deepEqual(saved(), MGTECHDEMO);
  assert.ok(calls.every((call) => call.includes('mypermissions')));
});
