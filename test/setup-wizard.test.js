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
  countryName,
  rovoSlashPrompt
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
  assert.deepEqual(SERVER_STEPS, ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'people', 'settings', 'ready']);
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
  const allowed = ['getSetupState', 'searchPeople', 'checkSpaceKey', 'startSetup', 'discardSetup', 'diagnoseDesk', 'runSetupStep', 'createTestVisit'];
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

test('rovoSlashPrompt builds /manage-request-type and /manage-sla prompts from the run (queues excluded)', () => {
  const wizard = readFileSync(new URL('../static/hello-world/src/SetupWizard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(wizard, /Guide me with Rovo/);
  assert.doesNotMatch(wizard, /Run \{nextSlash\} in Rovo/);
  assert.doesNotMatch(wizard, /Open Queues|\/manage-queue/);
  assert.match(wizard, /Re-check Jira setup/);
  assert.match(wizard, /Create request type \(Rovo\)/);
  assert.match(wizard, /Add to portal group \(Rovo\)/);
  assert.match(wizard, /Add form fields \(Rovo\)/);
  assert.match(wizard, /Run \{link\.slash\} in Rovo/);

  const run = {
    inputs: { key: 'FV4', name: 'Field Visits 4' },
    ids: {
      serviceDeskId: '42',
      requestTypeId: '118',
      fields: {
        siteAddress: { id: 'customfield_10501' },
        visitType: { id: 'customfield_10502' },
        preferredVisitDate: { id: 'customfield_10503' },
        auditFlags: { id: 'customfield_10510' },
        arrivalDistance: { id: 'customfield_10511' }
      }
    },
    readiness: [
      { id: 'portal', ok: false, optional: true, detail: '"Book a field visit" is not on the customer portal; the portal form doesn\'t ask for Site Address, Visit Type.' },
      { id: 'queues', ok: false, optional: true, detail: 'Missing queues: All field visits, Audit exceptions, SLA breached.' },
      { id: 'slas', ok: false, optional: true, detail: 'Missing SLA fields: Time to dispatch, On-site time. Add them in Space settings → SLAs if you want SLA timers.' }
    ]
  };
  const portal = rovoSlashPrompt('portal', run);
  assert.match(portal, /^\/manage-request-type /);
  assert.match(portal, /service desk ID 42, request type ID 118/);
  assert.match(portal, /customfield_10501.*required/);
  assert.match(portal, /customfield_10502.*required/);
  assert.match(portal, /customfield_10503.*optional/);
  assert.match(portal, /Description \(description\)/);
  assert.match(portal, /Attachment \(attachment\)/);
  assert.match(portal, /do not add Site Coordinates/);

  const fieldsOnly = rovoSlashPrompt('portal', {
    ...run,
    readiness: [
      { id: 'portal', ok: false, optional: true, detail: "The portal form doesn't ask for Site Address, Visit Type, Preferred Visit Date, Description, Attachment." }
    ]
  });
  assert.doesNotMatch(fieldsOnly, /visible portal group/i);
  assert.doesNotMatch(fieldsOnly, /Summary \(summary\)/);
  assert.match(fieldsOnly, /only update its fields/i);
  assert.match(fieldsOnly, /customfield_10501/);

  const reqOnly = rovoSlashPrompt('portal', {
    ...run,
    readiness: [
      { id: 'portal', ok: false, optional: true, detail: 'Site Address and Visit Type must be required on the portal form.' }
    ]
  });
  assert.equal(reqOnly, '');

  const groupOnly = rovoSlashPrompt('portal-group', run);
  assert.match(groupOnly, /^\/manage-request-type /);
  assert.match(groupOnly, /visible portal group/i);
  assert.doesNotMatch(groupOnly, /customfield_10501/);

  const addFields = rovoSlashPrompt('portal-fields', run);
  assert.match(addFields, /^\/manage-request-type /);
  assert.match(addFields, /customfield_10501/);
  assert.doesNotMatch(addFields, /Place it in a visible portal group/i);

  const createPortal = rovoSlashPrompt('portal-create', run);
  assert.match(createPortal, /^\/manage-request-type /);
  assert.match(createPortal, /create a request type named "Book a field visit"/i);
  assert.match(createPortal, /customfield_10501/);

  assert.equal(rovoSlashPrompt('queues', run), '');

  const slas = rovoSlashPrompt('slas', run);
  assert.match(slas, /^\/manage-sla /);
  assert.match(slas, /Time to dispatch/);
  assert.match(slas, /On-site time/);
  assert.doesNotMatch(slas, /Time to resolution/);
});
