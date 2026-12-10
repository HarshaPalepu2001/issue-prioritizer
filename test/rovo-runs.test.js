import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelFor, latestRunKey, newRunId, ownsRun, readPicks, RUN_ID, savePicks } from '../src/rovo-runs.js';

test('newRunId matches r- and 12 lowercase characters, different every time', () => {
  const ids = new Set(Array.from({ length: 50 }, () => newRunId()));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^r-[a-z0-9]{12}$/);
  assert.equal(RUN_ID.test('r-abc'), false);
  assert.equal(RUN_ID.test('r-abcdefghijkl/x'), false);
});

test('ownsRun is false for another account or a missing run', () => {
  const run = { owner: 'acc-1', spaceId: '11924' };
  assert.equal(ownsRun(run, 'acc-1'), true);
  assert.equal(ownsRun(run, 'acc-2'), false);
  assert.equal(ownsRun(null, 'acc-1'), false);
  assert.equal(ownsRun(run, undefined), false);
});

test('channelFor gives each manager their own channel', () => {
  assert.equal(channelFor('acc-1'), 'fieldtrip-rovo-acc-1');
});

test('latestRunKey is per manager, so a reload finds only your own run', () => {
  assert.equal(latestRunKey('acc-1'), 'rovorun-latest:acc-1');
  assert.notEqual(latestRunKey('acc-1'), latestRunKey('acc-2'));
});

test('latestRunKey keeps a visit run apart from the widget\'s space run', () => {
  assert.equal(latestRunKey('acc-1', 'FV-23'), 'rovorun-latest:acc-1:FV-23');
  assert.notEqual(latestRunKey('acc-1', 'FV-23'), latestRunKey('acc-1'));
  assert.equal(latestRunKey('acc-1', null), 'rovorun-latest:acc-1');
});

test('savePicks bumps per-visit revision and monotonic timestamp, and readPicks returns both', async () => {
  const data = new Map();
  const pushed = [];
  let fakeNow = Date.parse('2026-12-09T14:00:00.000Z');
  const store = {
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => { data.set(k, v); }
  };
  const deps = {
    store,
    push: async (owner, payload) => { pushed.push({ owner, payload }); },
    now: () => fakeNow
  };

  const first = await savePicks('r-aaaaaaaaaaaa', 'acc-1', 'FV-23', [{ accountId: 'tech-1' }], deps);
  // Same millisecond replacement still increments revision and advances timestamp.
  const second = await savePicks('r-aaaaaaaaaaaa', 'acc-1', 'FV-23', [{ accountId: 'tech-2' }], deps);

  assert.equal(first.revision, 1);
  assert.equal(second.revision, 2);
  assert.ok(Date.parse(second.at) > Date.parse(first.at));
  assert.equal(pushed.length, 2);
  assert.equal(pushed[1].payload.revision, 2);
  assert.equal(pushed[1].payload.at, second.at);

  const read = await readPicks('r-aaaaaaaaaaaa', { brief: { visits: [{ key: 'FV-23' }, { key: 'FV-24' }] } }, store);
  assert.deepEqual(read.picks, { 'FV-23': [{ accountId: 'tech-2' }] });
  assert.deepEqual(read.revisions, { 'FV-23': { revision: 2, at: second.at } });
});

test('readPicks handles legacy stored entries that have no revision field yet', async () => {
  const store = {
    get: async (k) => (k === 'rovorun:r-aaaaaaaaaaaa:FV-23' ? { at: '2026-12-09T14:00:00.000Z', picks: [{ accountId: 'tech-1' }] } : null)
  };
  const read = await readPicks('r-aaaaaaaaaaaa', { brief: { visits: [{ key: 'FV-23' }] } }, store);
  assert.deepEqual(read.picks, { 'FV-23': [{ accountId: 'tech-1' }] });
  assert.deepEqual(read.revisions, { 'FV-23': { revision: 0, at: '2026-12-09T14:00:00.000Z' } });
});
