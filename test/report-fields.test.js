// The ids of the fields only the audit trail reads (src/settings.js
// loadReportFields): from the space's settings, else from the Set up run
// that made it, so spaces set up before 24 Dec 2026 need nothing done.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backendModule } from './backend-fixture.js';
import * as settingsCheck from '../src/lib/settings-check.js';

const IDS = { workSummary: 'customfield_1', feedbackLoggedBy: 'customfield_6' };
const run = (projectId, ids = IDS) => ({ ids: { projectId, fields: Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, { id }])) } });

/** loadReportFields on stored `pages` of runs; counts the storage queries. */
function loader(pages, { fails = false } = {}) {
  const seen = { queries: 0, prefixes: new Set(), logged: [] };
  const kvs = {
    query: () => {
      let page = 0;
      const query = {
        where: (_, prefix) => { seen.prefixes.add(prefix); return query; },
        limit: () => query,
        cursor: (cursor) => { page = Number(cursor); return query; },
        getMany: async () => {
          seen.queries += 1;
          if (fails) throw new Error('storage is down');
          const results = (pages[page] || []).map((value, index) => ({ key: `setup:run:${page}-${index}`, value }));
          return { results, nextCursor: page + 1 < pages.length ? String(page + 1) : undefined };
        }
      };
      return query;
    }
  };
  const { loadReportFields } = backendModule('settings.js', {
    kvs, WhereConditions: { beginsWith: (prefix) => prefix }, ...settingsCheck, console: { error: (...args) => seen.logged.push(args.join(' ')) }
  }, ['loadReportFields']);
  return { loadReportFields, seen };
}

test('saved ids are used as they are, with no storage read', async () => {
  const { loadReportFields, seen } = loader([[run('500')]]);
  const saved = { workSummary: 'customfield_9' };
  assert.deepEqual(await loadReportFields({ id: '500', visit: { reportFields: saved } }), saved);
  assert.equal(seen.queries, 0);
});

test("an older space takes them from its own Set up run, on whatever page, never from another space's", async () => {
  const { loadReportFields, seen } = loader([[run('400', { workSummary: 'customfield_4' }), null, {}], [run(500)], [run('600')]]);
  assert.deepEqual(await loadReportFields({ id: '500', visit: {} }), IDS);
  assert.equal(seen.queries, 2, 'stops at the run it was looking for');
  assert.deepEqual([...seen.prefixes], ['setup:run:']);
});

test('a space no run made (imported settings) has none', async () => {
  const { loadReportFields } = loader([[run('400')]]);
  assert.deepEqual(await loadReportFields({ id: '500', visit: {} }), {});
  assert.deepEqual(await loader([[]]).loadReportFields({ id: '500', visit: {} }), {});
});

test('storage failing leaves them out and is logged; the audit trail still answers', async () => {
  const { loadReportFields, seen } = loader([[run('500')]], { fails: true });
  assert.deepEqual(await loadReportFields({ id: '500', visit: {} }), {});
  assert.match(seen.logged.join(), /storage is down/);
});
