// The technician page's project filter, and Round trip hidden while the
// server does not offer it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './fake-page.js';

const TOKEN = 't'.repeat(43);
const OFFERED = [{ value: 'best', label: 'Best trip', distance: true }, { value: 'priority', label: 'Priority' }];
const WITH_ROUND = [OFFERED[0], { value: 'round', label: 'Round trip', distance: true }, OFFERED[1]];
const job = (key, summary, extra = {}) => ({ key, summary, address: '1 MG Road', latitude: 12.97, longitude: 77.6, status: 'Assigned', slas: [], priority: 'High', ...extra });
const all = (node, predicate = () => true) => [node, ...node.children.flatMap((child) => all(child, predicate))].filter(predicate);
const radios = (page, id) => all(page.byId(id), (node) => node.tagName === 'input' && node.type === 'radio');
const hidden = (page, id) => page.byId(id).classList.contains('hidden');
async function flush(page) { for (let i = 0; i < 12; i++) await page.settle(); }

function create({ jobs, doneToday = [], orders = OFFERED, jobOrder = 'priority', currentJob = null }) {
  const me = { displayName: 'Asha', jobOrder, jobOrders: orders, jobsVersion: 1, places: [], onDuty: true };
  return openPage({
    storage: { fs_session: TOKEN },
    respond: async (url) => {
      const path = url.replace('https://app.example/x1/tok', '');
      if (path === '/api/me') return { body: me };
      if (path.startsWith('/api/jobs')) return { body: { jobs, doneToday, order: jobOrder, version: 1, currentJob } };
      return { body: {} };
    }
  });
}

const DAY = [job('FV-20', 'Fridge, Indiranagar'), job('OW-2', 'Malnad Towers'), job('FV-21', 'AC, Domlur')];

test('jobs from two projects: All, FV and OW with their open-job counts, A to Z', async () => {
  const page = create({ jobs: DAY });
  await flush(page);
  assert.equal(hidden(page, 'projectFilter'), false);
  assert.deepEqual(radios(page, 'projectFilter').map((input) => input.value), ['', 'FV', 'OW']);
  assert.deepEqual(radios(page, 'projectFilter').map((input) => input.getAttribute('aria-label')),
    ['All projects, 3 open jobs', 'FV, 2 open jobs', 'OW, 1 open job']);
  assert.equal(radios(page, 'projectFilter')[0].checked, true);
  assert.match(page.byId('dayCrumb').textContent, /^FV, OW · your day/);
});

test('choosing a project shows only its jobs; All shows them again; the day stays whole', async () => {
  const page = create({ jobs: DAY });
  await flush(page);
  const [allChoice, , ow] = radios(page, 'projectFilter');
  ow.onchange();
  const list = page.byId('jobs').textContent;
  assert.match(list, /Malnad Towers/);
  assert.doesNotMatch(list, /Fridge|AC, Domlur/);
  assert.match(page.byId('doneLabel').textContent + page.byId('captionLeft').textContent, /./);
  allChoice.onchange();
  assert.match(page.byId('jobs').textContent, /Fridge.*Malnad Towers.*AC, Domlur/);
});

test('the job the technician is on stays in view under any project', async () => {
  const page = create({ jobs: [job('FV-20', 'Fridge, Indiranagar', { committed: 'en-route' }), job('OW-2', 'Malnad Towers')], currentJob: { key: 'FV-20' } });
  await flush(page);
  radios(page, 'projectFilter')[2].onchange();
  const list = page.byId('jobs').textContent;
  assert.match(list, /Fridge, Indiranagar/);
  assert.match(list, /Malnad Towers/);
});

test('done jobs follow the filter, and a project with only done jobs says so', async () => {
  const page = create({ jobs: [job('FV-20', 'Fridge, Indiranagar')], doneToday: [{ key: 'OW-1', summary: 'Gate check', doneAt: new Date().toISOString() }] });
  await flush(page);
  assert.deepEqual(radios(page, 'projectFilter').map((input) => input.getAttribute('aria-label')),
    ['All projects, 1 open job', 'FV, 1 open job', 'OW, 0 open jobs']);
  radios(page, 'projectFilter')[2].onchange();
  const list = page.byId('jobs').textContent;
  assert.match(list, /Gate check/);
  assert.match(list, /OW is done for today\./);
  assert.doesNotMatch(list, /Fridge/);
});

test('one project: no filter, and the breadcrumb names it', async () => {
  const page = create({ jobs: [job('FV-20', 'Fridge'), job('FV-21', 'AC')] });
  await flush(page);
  assert.equal(hidden(page, 'projectFilter'), true);
  assert.match(page.byId('dayCrumb').textContent, /^FV · your day/);
});

test('Round trip not offered: Distance has no toggle and Save location is hidden', async () => {
  const page = create({ jobs: DAY, jobOrder: 'best' });
  await flush(page);
  assert.equal(page.byId('order').value, 'distance');
  assert.equal(hidden(page, 'tripMode'), true);
  assert.equal(hidden(page, 'savePlace'), true);
  assert.doesNotMatch(page.byId('appContent').textContent, /Round trip/);
});

test('Round trip offered again: the toggle and Save location come back', async () => {
  const page = create({ jobs: DAY, jobOrder: 'best', orders: WITH_ROUND });
  await flush(page);
  assert.equal(hidden(page, 'tripMode'), false);
  assert.equal(hidden(page, 'savePlace'), false);
});
