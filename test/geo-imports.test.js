// geo.js talks to Forge, so no unit test calls it; this catches a helper it
// uses from lib/geocoding.js without importing it (22 Dec: production
// lookups failed with "buildGeoapifySearchUrl is not defined").

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as geocoding from '../src/lib/geocoding.js';

test('geo.js imports every lib/geocoding.js helper it calls', () => {
  const source = readFileSync(new URL('../src/geo.js', import.meta.url), 'utf8');
  const importBlock = source.match(/import \{([^}]*)\} from '\.\/lib\/geocoding\.js';/);
  assert.ok(importBlock, 'geo.js imports from lib/geocoding.js');
  const imported = new Set(importBlock[1].split(',').map((name) => name.trim()).filter(Boolean));
  const body = source.replace(importBlock[0], '');
  const missing = Object.keys(geocoding).filter((name) => new RegExp(`\\b${name}\\(`).test(body) && !imported.has(name));
  assert.deepEqual(missing, []);
});

test('geo.js asks Geoapify with GEOAPIFY_REQUEST_POLICY (one attempt of up to 18 s)', () => {
  const source = readFileSync(new URL('../src/geo.js', import.meta.url), 'utf8');
  assert.match(source, /requestWithDeadline\(api\.fetch\.bind\(api\), url, \{\}, GEOAPIFY_REQUEST_POLICY\)/);
});

test('pin-providers.js imports every lib/geocoding.js helper it calls, and never repeats a request', () => {
  const source = readFileSync(new URL('../src/pin-providers.js', import.meta.url), 'utf8');
  const importBlock = source.match(/import \{([^}]*)\} from '\.\/lib\/geocoding\.js';/);
  const imported = new Set(importBlock[1].split(',').map((name) => name.trim()).filter(Boolean));
  const body = source.replace(importBlock[0], '');
  assert.deepEqual(Object.keys(geocoding).filter((name) => new RegExp(`\\b${name}\\b`).test(body) && !imported.has(name)), []);
  assert.equal(geocoding.GEOAPIFY_REQUEST_POLICY.retries, 0);
  assert.match(source, /policy: Object\.freeze\(\{ timeoutMs: 10000, totalTimeoutMs: 10000, retries: 0 \}\)/);
});

// Tests hand these files what they import (backend-fixture.js), so a name
// used without importing it would only show in production.
const exportsOf = (source) => [...source.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm)].map((match) => match[1]);
const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

test('the files around the visit\'s pin import every helper they use, and only what exists', () => {
  const pinModules = ['visit-destination.js', 'pin-providers.js', 'config.js', 'jira.js', 'geo.js', 'lib/visit-destination.js', 'lib/pin-run.js', 'lib/india-geocoding.js', 'lib/safe-error.js', 'lib/tickets.js', 'lib/address-lock.js', 'lib/pin-publish.js', 'lib/pin-text.js', 'app-account.js', 'pin-permissions.js', 'settings.js', 'field-visit-config.js', 'trip-destination.js', 'lib/trip-snapshot.js', 'lib/trip-capture.js', 'visit-jira.js', 'pin-metrics.js', 'lib/pin-metrics.js'];
  for (const file of ['visit-destination.js', 'pin-worker.js', 'pin-providers.js', 'jira.js', 'geo.js', 'jobs.js', 'dispatch.js', 'visit-jira.js', 'index.js', 'lib/pin-run.js', 'lib/visit-destination.js', 'lib/pin-publish.js', 'app-account.js', 'pin-permissions.js', 'workflow-validator.js', 'trip-destination.js', 'mobile-trips.js', 'lib/trip-snapshot.js', 'lib/trip-capture.js', 'lib/visit-rules.js', 'lib/workflow-validator.js', 'pin-metrics.js', 'lib/pin-metrics.js']) {
    const source = read(file);
    const code = source.replace(/^import\b[\s\S]*?;\r?\n/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
    const imported = new Set([...source.matchAll(/^import (?:\w+, )?\{([^}]*)\} from/gm)].flatMap((match) => match[1].split(',').map((name) => name.trim().split(' as ').pop()).filter(Boolean)));
    for (const other of pinModules.filter((name) => name !== file)) {
      const names = exportsOf(read(other));
      const missing = names.filter((name) => new RegExp(`(?<![.\\w$])${name}(?![\\w$]|:)`).test(code) && !imported.has(name) && !new RegExp(`(?:function|const|let|class) ${name}\\b`).test(code));
      assert.deepEqual(missing, [], `${file} uses these from ${other}`);
    }
    for (const [, list, from] of source.matchAll(/^import (?:\w+, )?\{([^}]*)\} from '(\.[^']+)';/gm)) {
      const target = new URL(from, new URL(`../src/${file}`, import.meta.url));
      const known = readFileSync(target, 'utf8');
      const gone = list.split(',').map((name) => name.trim().split(' as ')[0]).filter(Boolean).filter((name) => !exportsOf(known).includes(name) && !new RegExp(`export \\{[^}]*\\b${name}\\b`).test(known));
      assert.deepEqual(gone, [], `${file} imports these from ${from}`);
    }
  }
});
