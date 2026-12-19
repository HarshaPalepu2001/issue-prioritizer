// The Set up wizard's pure logic (static/hello-world/src/setupSteps.js) and
// guards on the page itself (static/hello-world/src/SetupWizard.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SETUP_STEPS as SERVER_STEPS } from '../src/lib/setup-run.js';
import {
  SETUP_STEPS,
  keyFromName,
  checkInputs,
  nextStep,
  isFinished,
  stepRows,
  countryName
} from '../static/hello-world/src/setupSteps.js';

const good = { name: 'Field Visits', key: 'FV', people: ['a1'], country: 'in', timeZone: 'Asia/Kolkata' };

test('keyFromName: initials for several words, three letters for one', () => {
  assert.equal(keyFromName('Field Visits'), 'FV');
  assert.equal(keyFromName('Facilities'), 'FAC');
  assert.equal(keyFromName('  north   field  visits '), 'NFV');
  assert.equal(keyFromName('Résumé Desk'), 'RD');
  assert.equal(keyFromName('Field-Visits 2027'), 'FV');
  assert.equal(keyFromName('a b c d e f g h i j k l'), 'ABCDEFGHIJ');
});

test('keyFromName: nothing usable gives an empty key', () => {
  assert.equal(keyFromName(''), '');
  assert.equal(keyFromName(null), '');
  assert.equal(keyFromName('2027'), '');
  assert.equal(keyFromName('X'), '');
});

test('checkInputs: a good form has no errors', () => {
  assert.deepEqual(checkInputs(good), {});
});

test('checkInputs: names each bad field', () => {
  const errors = checkInputs({ name: ' ', key: 'fv', people: [], country: 'IND', timeZone: 'Mars/Base' });
  assert.deepEqual(Object.keys(errors).sort(), ['country', 'key', 'name', 'people', 'timeZone']);
  assert.ok(checkInputs({ ...good, key: '1FV' }).key);
  assert.ok(checkInputs({ ...good, key: 'F' }).key);
  assert.ok(checkInputs({ ...good, key: 'ABCDEFGHIJK' }).key);
  assert.ok(checkInputs({ ...good, name: 'x'.repeat(81) }).name);
  assert.ok(checkInputs({ ...good, timeZone: '' }).timeZone);
});

test('steps: the page lists exactly the server\'s steps, in its order', () => {
  assert.deepEqual(SETUP_STEPS.map((step) => step.id), SERVER_STEPS);
  assert.deepEqual(SERVER_STEPS, ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'people', 'settings', 'ready', 'finish']);
});

test('nextStep walks the steps in order and ends with null', () => {
  assert.equal(nextStep(null), 'check');
  assert.equal(nextStep({ done: [] }), 'check');
  assert.equal(nextStep({ done: ['check', 'project'] }), 'fields');
  const all = SETUP_STEPS.map((step) => step.id);
  assert.equal(nextStep({ done: all }), null);
  assert.equal(isFinished({ done: all }), true);
  assert.equal(isFinished({ done: all.slice(1) }), false);
  assert.equal(isFinished(null), false);
});

test('stepRows: done, running, failed with Jira text, waiting', () => {
  const run = { done: ['check', 'project'], failed: null };
  const running = stepRows(run, { running: true });
  assert.deepEqual(running.slice(0, 4).map((row) => row.state), ['done', 'done', 'running', 'waiting']);

  const failed = stepRows({ done: ['check'], failed: { step: 'project', message: 'A project with that name already exists.' } });
  assert.equal(failed[1].state, 'failed');
  assert.equal(failed[1].message, 'A project with that name already exists.');
  assert.ok(failed.slice(2).every((row) => row.state === 'waiting'));
});

test('stepRows: a stale failure on an earlier step does not mark the current one', () => {
  const rows = stepRows({ done: ['check', 'project'], failed: { step: 'project', message: 'old' } }, { running: true });
  assert.equal(rows[1].state, 'done');
  assert.equal(rows[2].state, 'running');
});

test('countryName names the country, or falls back to the code', () => {
  assert.equal(countryName('in', 'en'), 'India');
  assert.equal(countryName('gb', 'en'), 'United Kingdom');
  assert.equal(countryName('', 'en'), '');
});

test('SetupWizard page: no "Link existing space", no Facilities template content', () => {
  const source = readFileSync(new URL('../static/hello-world/src/SetupWizard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Link a space|Link existing JSM/);
  assert.doesNotMatch(source, /Request a move|Request an event|PENDING/);
  // Every resolver the page calls is one the design names.
  const called = [...source.matchAll(/api\.invoke\('([a-zA-Z]+)'/g)].map((match) => match[1]);
  const allowed = ['getSetupState', 'searchPeople', 'checkSpaceKey', 'startSetup', 'discardSetup', 'runSetupStep', 'createTestVisit'];
  assert.ok(called.length > 0);
  for (const name of called) assert.ok(allowed.includes(name), `unexpected resolver ${name}`);
  // Jira text goes in as text, never as HTML.
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
});

test('the fake preview server is only in the dev server, never in the build Jira loads', () => {
  const index = readFileSync(new URL('../static/hello-world/src/index.js', import.meta.url), 'utf8');
  assert.match(index, /process\.env\.NODE_ENV === 'development' && process\.env\.REACT_APP_PREVIEW === 'setup'/);
  const manager = readFileSync(new URL('../static/hello-world/src/Manager.js', import.meta.url), 'utf8');
  assert.doesNotMatch(manager, /setupPreview/);
});

// ── The Auditor: reachable from the visit, instructions readable ──────────

test('the page shows the very instructions the Auditor runs on, and the manifest names the same agent', async () => {
  const { generated } = await import('../scripts/sync-agent-prompts.mjs');
  const onPage = readFileSync(new URL('../static/hello-world/src/agentPrompts.generated.js', import.meta.url), 'utf8');
  assert.equal(onPage, generated, 'stale copy: run `node scripts/sync-agent-prompts.mjs`');
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, /key: field-trip-auditor\n\s+name: Field Trip Auditor/);
  assert.match(manifest, /prompt: resource:rovo-prompts;auditor-prompt\.md/);
  const panel = readFileSync(new URL('../static/hello-world/src/FieldTripPanel.js', import.meta.url), 'utf8');
  assert.match(panel, /agentKey: 'field-trip-auditor', agentName: 'Field Trip Auditor'/);
});

test('the Auditor can read, never change: its actions are all GET and it has no assign or picks action', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const block = manifest.slice(manifest.indexOf('key: field-trip-auditor'), manifest.indexOf('rovo:mcp:'));
  const actions = [...block.slice(block.indexOf('actions:')).matchAll(/^\s+- ([a-z-]+)$/gm)].map((match) => match[1]);
  assert.ok(actions.length > 0);
  for (const action of actions) {
    const at = manifest.indexOf(`- key: ${action}\n`);
    assert.match(manifest.slice(at, at + 400), /actionVerb: GET/, action);
  }
  assert.ok(!actions.includes('assign-visit') && !actions.includes('put-rovo-picks'));
});
