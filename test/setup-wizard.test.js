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
  startActions,
  canStartOver,
  showsSummary,
  jiraItemSays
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
  assert.deepEqual(SERVER_STEPS, ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'portalForm', 'people', 'settings', 'ready', 'finish']);
});

test('nextStep walks the steps in order and ends with null', () => {
  assert.equal(nextStep(null), 'check');
  assert.equal(nextStep({ done: [] }), 'check');
  assert.equal(nextStep({ done: ['check', 'project'] }), 'fields');
  const all = SETUP_STEPS.map((step) => step.id);
  assert.equal(nextStep({ done: all }), null);
  assert.equal(isFinished({ done: all }), true);
  assert.equal(isFinished({ done: all.slice(0, -1) }), false);
  // A run that finished before a step was added stays finished (portalForm, 20 Dec);
  // one stopped before Finish takes the new step on its way there.
  assert.equal(isFinished({ done: all.filter((step) => step !== 'portalForm') }), true);
  assert.equal(nextStep({ done: all.filter((step) => step !== 'portalForm' && step !== 'finish') }), 'portalForm');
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

// ── Start screen and Start over (ported from Sachin Girish's wizard-fix, 19 Dec) ──

const allDone = SETUP_STEPS.map((step) => step.id);

test('startActions: no run yet offers Set up only', () => {
  assert.deepEqual(startActions(null), { primary: 'start', label: 'Set up', summary: false, startOver: false });
});

test('startActions: an unfinished run offers Continue setup, and Start over only before Jira has its space', () => {
  assert.deepEqual(startActions({ done: ['check'], ids: {} }), { primary: 'resume', label: 'Continue setup', summary: false, startOver: true });
  assert.deepEqual(startActions({ done: ['check', 'project'], ids: { projectId: '10151' } }), { primary: 'resume', label: 'Continue setup', summary: false, startOver: false });
});

test('startActions: a finished run offers Set up new space and its summary, never Start over', () => {
  assert.deepEqual(startActions({ done: allDone, ids: { projectId: '10151' } }), { primary: 'start', label: 'Set up new space', summary: true, startOver: false });
});

test('canStartOver follows the server\'s discard rule: unfinished and no space in Jira yet', () => {
  assert.equal(canStartOver(null), false);
  assert.equal(canStartOver({ done: [] }), true);
  assert.equal(canStartOver({ done: ['check'], ids: {} }), true);
  assert.equal(canStartOver({ done: ['check'], ids: { projectId: '10151' } }), false);
  assert.equal(canStartOver({ done: allDone, ids: {} }), false);
  const server = readFileSync(new URL('../src/setup.js', import.meta.url), 'utf8');
  assert.match(server, /if \(isFinished\(latest\)\) throw new SetupRefusal/);
  assert.match(server, /if \(latest\.ids\?\.projectId\) throw new SetupRefusal/);
});

test('showsSummary: from Finish in Jira on, not before', () => {
  const upTo = (step) => SETUP_STEPS.slice(0, SETUP_STEPS.findIndex((item) => item.id === step)).map((item) => item.id);
  assert.equal(showsSummary(null), false);
  assert.equal(showsSummary({ done: upTo('ready') }), false);
  assert.equal(showsSummary({ done: upTo('finish') }), true);
  assert.equal(showsSummary({ done: upTo('finish'), failed: { step: 'finish', message: 'One Jira configuration is left.' } }), true);
  assert.equal(showsSummary({ done: SETUP_STEPS.map((item) => item.id) }), true);
});

test('SetupWizard page: start and progress screens use these rules; Start over goes back to the start screen', () => {
  const source = readFileSync(new URL('../static/hello-world/src/SetupWizard.js', import.meta.url), 'utf8');
  assert.match(source, /startActions\(state\.run\)/);
  assert.match(source, /View setup summary/);
  const progress = source.slice(source.indexOf('function Progress('), source.indexOf('function Ready('));
  assert.match(progress, /canStartOver\(run\)/);
  assert.match(progress, /onDiscard/);
  const discard = source.slice(source.indexOf('const discard = async'), source.indexOf('const retry ='));
  assert.match(discard, /setScreen\('start'\)/);
  // A refused or lost call says so on the page instead of doing nothing.
  assert.match(discard, /catch \(caught\)/);
  assert.match(discard, /setLoadError\(errorText\(caught/);
  assert.match(source, /placeholder="e\.g\. Field Visits"/);
  assert.match(source, /placeholder="e\.g\. FV"/);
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

// Atlassian lets no app read SLA settings (tried 24 Dec), so Set up never says
// they are done. Harsha, 24 Dec: "only then we want to say its configured".
test('jiraItemSays: SLAs that exist are Created, with the line about their settings and the way to them', () => {
  const link = { label: 'Open SLAs', path: '/jira/servicedesk/projects/NFV/settings/sla' };
  assert.deepEqual(jiraItemSays({ id: 'slas', ok: true, detail: null, link }), {
    status: 'Created',
    line: "Field Trip can't read their settings. Check them in Open SLAs.",
    link
  });
});

test('jiraItemSays: the portal item, which is checked in full, is Done with nothing more', () => {
  const link = { label: 'Open request types', path: '/x' };
  assert.deepEqual(jiraItemSays({ id: 'portal', ok: true, detail: null, link }), { status: 'Done', line: null, link: null });
});

test('jiraItemSays: an item not there yet says why and keeps its link', () => {
  const link = { label: 'Open SLAs', path: '/x' };
  for (const id of ['slas', 'portal']) {
    assert.deepEqual(jiraItemSays({ id, ok: false, detail: 'One is missing.', link }), { status: 'Not yet', line: 'One is missing.', link });
  }
  assert.deepEqual(jiraItemSays({ id: 'slas', ok: false }), { status: 'Not yet', line: null, link: null });
});

test('jiraItemSays knows the SLA item by the id the server gives it', () => {
  const readiness = readFileSync(new URL('../src/lib/setup-readiness.js', import.meta.url), 'utf8');
  assert.match(readiness.slice(readiness.indexOf('const FINISH_ITEMS')).slice(0, 300), /id: 'slas'/);
});

test('Set up: each Not yet item shows its one line of why, so Re-check visibly answers (Harsha, 20 Dec)', () => {
  const source = readFileSync(new URL('../static/hello-world/src/SetupWizard.js', import.meta.url), 'utf8');
  const items = source.slice(source.indexOf('function JiraItems'), source.indexOf('function Progress'));
  assert.match(items, /const \{ status, line, link \} = jiraItemSays\(item\);/);
  assert.match(items, /<span className="sw-check-status">\{status\}<\/span>/);
  assert.match(items, /\{line && <div className="sw-hint sw-check-why">\{line\}<\/div>\}/);
  assert.ok(!/All done\./.test(source), 'no line above the items says more than they do');
});

test('the technician link is a real link on the Set up screen and on every visit panel (Harsha, 20 Dec)', () => {
  const wizard = readFileSync(new URL('../static/hello-world/src/SetupWizard.js', import.meta.url), 'utf8');
  assert.match(wizard, /<a\s+className="sw-url"\s+href=\{technicianUrl\}\s+target="_blank"/);
  assert.ok(!/<code className="sw-url">/.test(wizard), 'not plain text any more');
  const panel = readFileSync(new URL('../static/hello-world/src/FieldTripPanel.js', import.meta.url), 'utf8');
  assert.match(panel, /invoke\('getTechnicianAppUrl'\)/);
  assert.match(panel, /href=\{url\}\s+target="_blank"/);
  assert.match(panel, />\s*Open in technician app\s*</);
  // Shown whatever the visit's state: after the dispatch or trip view, before the Auditor.
  assert.match(panel, /<VisitDispatch answer=\{answer\} reload=\{load\} \/>\)\}\s*<TechnicianAppLink \/>\s*<AuditorBar \/>/);
});

test('every server call of the manager page, the widget and the visit panel exists on their resolver (manager-resolver)', () => {
  // 20 Dec: the panel asked manager-resolver for getTechnicianAppUrl, which only the
  // queue page's resolver had, so "Open in technician app" never showed.
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const defined = new Set([...index.matchAll(/managerResolver\.define\('([A-Za-z]+)'/g)].map((match) => match[1]));
  const loop = index.match(/for \(const name of \[([^\]]+)\]\) \{\s*managerResolver\.define\(name/);
  for (const name of (loop?.[1] || '').matchAll(/'([A-Za-z]+)'/g)) defined.add(name[1]);
  const files = ['FieldTripPanel.js', 'LiveTrip.js', 'useRovoRun.js', 'RovoBoard.js', 'Manager.js', 'SetupWizard.js'];
  for (const file of files) {
    const source = readFileSync(new URL(`../static/hello-world/src/${file}`, import.meta.url), 'utf8');
    for (const [, name] of source.matchAll(/invoke\('([A-Za-z]+)'/g)) {
      assert.ok(defined.has(name), `${file} calls ${name}, which manager-resolver does not define`);
    }
  }
  assert.ok(defined.has('getTechnicianAppUrl'));
});

test('every user-facing technician link points to the single technician app URL across all sites and installs (Harsha, 22 and 27 Dec)', () => {
  const EXPECTED = 'https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/k_bRtzDdBZtyzKpbH7YzkDmhcts/go';
  const config = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8');
  assert.match(config, new RegExp(`TECHNICIAN_APP_URL\\s*=\\s*'${EXPECTED.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
  const frontDoor = readFileSync(new URL('../src/front-door.js', import.meta.url), 'utf8');
  assert.match(frontDoor, /export async function shareUrl\(\)\s*\{\s*return TECHNICIAN_APP_URL;\s*\}/);
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(index, /url:\s*share,\s*shareUrl:\s*share/);
  const panel = readFileSync(new URL('../static/hello-world/src/FieldTripPanel.js', import.meta.url), 'utf8');
  assert.match(panel, /setUrl\(result\.shareUrl \|\| result\.url\)/);
  const app = readFileSync(new URL('../static/hello-world/src/App.js', import.meta.url), 'utf8');
  assert.match(app, /app\.shareUrl \|\| app\.url/);
});
