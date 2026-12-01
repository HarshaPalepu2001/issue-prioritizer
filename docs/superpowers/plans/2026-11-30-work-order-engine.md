# Work Order Engine and Road Distance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every work order option orders the technician's jobs by exactly one measure (Distance = real road distance from where they are now), options are config entries, and job locations are never silently wrong.

**Architecture:** A pure ordering engine (`src/lib/work-orders.js`) reads option entries from `src/config.js` and orders cached jobs by one measure per option, missing values last, ties oldest-first. Road distances come from Geoapify Route Matrix (`src/roads.js`, pure helpers in `src/lib/road-matrix.js`), saved per technician in KVS and reused within 500 m. Geocoding is restricted to the service area and judged by confidence and PIN code (`src/lib/geocode-check.js`).

**Tech Stack:** Forge (web trigger, KVS, `@forge/api` fetch), plain ES modules, `node --test`, Geoapify Geocoding and Route Matrix APIs, React dispatcher page (`static/hello-world`).

**Spec:** `docs/superpowers/specs/2026-11-30-work-order-engine-design.md`

## Before you start

- The working tree has uncommitted work from 2026-11-27 (`git status` shows
  modified and untracked files, including `src/lib/job-order.js`). Ask the
  user before committing anything; commit that baseline on its own first if
  they agree, then branch: `git switch -c feature/work-order-engine`.
- Run `npm test` once and note it passes before changing anything.
- Commit steps below run only with the user's OK. End each commit message
  with the attribution line the session gives you.

## Global Constraints

- Each option orders by one measure only. No mixing (no distance inside Priority, no urgency inside Distance).
- Missing values go last; ties go to oldest request first (`created`), then issue key.
- No straight-line distance used to order jobs. No ETAs or drive-time text anywhere.
- No geocoded point outside the service area: `SERVICE_AREA = { name: 'Bengaluru', latitude: 12.9716, longitude: 77.5946, radiusKm: 60 }`.
- Road lookups only when the job list is loaded, never on location upload; reuse within `ROAD_REUSE_METERS = 500`.
- Geoapify only, host `https://api.geoapify.com` (already in `manifest.yml`); key from `process.env.GEOAPIFY_API_KEY`.
- Coordinates sent to Geoapify are `[lon, lat]`.
- `DEFAULT_WORK_ORDER = 'distance'`. API field names stay `jobOrder` / `jobOrders` (page and preferences already use them).

## Review Focus

1. A technician with no located jobs (or no jobs) on Distance: no Geoapify call, list oldest-first, no crash. (Task 4 test `buildMatrixBody returns null with no located jobs`.)
2. Geoapify answers with a missing or `null` element, or HTTP 429/500: that job goes last as "No road route found", or the saved distances are used, never a crash. (Task 4 tests `parseMatrix treats a missing element as null` and `roadStatus falls back to saved`.)
3. A job reassigned, added, or its address edited after distances were saved: the saved distances are not reused. (Task 4 test `canReuse is false when a job location changes`.)
4. Existing technicians whose saved preference is `route`, or an option removed from config: they get Distance, not an error. (Task 1 test `resolveJobOrder falls back to the default`.)
5. Select values with different case or spaces ("critical ", "HIGH"), or a value not in the list: matched case-insensitively and trimmed; unknown goes last. (Task 1 test `select values match case-insensitively; unknown last`.)

---

### Task 1: The ordering engine

**Files:**
- Create: `src/lib/work-orders.js`
- Test: `test/work-orders.test.js`

**Interfaces:**
- Consumes: `slaDueTime(sla, now)` from `src/lib/sla.js`.
- Produces:
  - Entry shape: `{ id: string, label: string, first: string, last: string, by: { type: 'distance'|'sla'|'priority'|'select'|'date'|'number', field?: string, fields?: string[], values?: string[], latestFirst?: boolean, lowestFirst?: boolean } }`
  - `validateWorkOrders(entries) -> { valid: Entry[], errors: string[] }`
  - `workOrderFields(entries) -> string[]` — Jira field ids named by `by.field` / `by.fields`, deduplicated, in entry order.
  - `readOrderValues(fields, entries) -> Record<string, any>` — normalized value per field id from a raw Jira `issue.fields` object.
  - `resolveJobOrder(id, valid, defaultId) -> string`
  - `orderJobsBy(jobs, entry, context) -> Array<job & { order: number, reason: string, missing: boolean }>` where `context = { now: number, distances: Map<string, number|null> | null }` (metres by issue key).
  - `durationText(ms) -> string` — `"3 h 10 min"`, `"45 min"`, `"1 min"` minimum.

- [ ] **Step 1: Write the failing tests** in `test/work-orders.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateWorkOrders, workOrderFields, readOrderValues, resolveJobOrder, orderJobsBy, durationText } from '../src/lib/work-orders.js';

const now = Date.parse('2026-11-30T09:00:00Z');
const H = 3600000;
const keys = (list) => list.map((j) => j.key);
const job = (key, created, extra = {}) => ({ key, created, values: {}, ...extra });

const DIST = { id: 'distance', label: 'Distance', first: 'Closest first', last: 'farthest last', by: { type: 'distance' } };
const SLA = { id: 'sla', label: 'SLA time left', first: 'Closes soonest', last: 'still has time', by: { type: 'sla', fields: ['sla1', 'sla2'] } };
const PRI = { id: 'priority', label: 'Priority', first: 'Highest priority', last: 'lowest priority', by: { type: 'priority', values: ['Emergency', 'Highest', 'High', 'Medium', 'Low', 'Lowest'] } };
const URG = { id: 'urgency', label: 'Urgency', first: 'Most urgent', last: 'least urgent', by: { type: 'select', field: 'cf_urg', values: ['Critical', 'High', 'Medium', 'Low'] } };
const DUE = { id: 'due', label: 'Due date', first: 'Due soonest', last: 'due latest', by: { type: 'date', field: 'duedate' } };
const NUM = { id: 'n', label: 'Count', first: 'Most', last: 'least', by: { type: 'number', field: 'cf_n' } };

test('validateWorkOrders keeps good entries and names every problem', () => {
  const { valid, errors } = validateWorkOrders([DIST, SLA, PRI, URG, DUE,
    { ...DUE },                                                     // duplicate id
    { id: 'x', label: 'X', first: 'a', last: 'b', by: { type: 'colour' } },
    { id: 'y', label: 'Y', first: 'a', last: 'b', by: { type: 'select', field: 'f' } }, // no values
    { id: 'z', label: 'Z', first: 'a', last: 'b', by: { type: 'select', field: 'f', values: ['A', 'a'] } } // duplicate value
  ]);
  assert.deepEqual(valid.map((e) => e.id), ['distance', 'sla', 'priority', 'urgency', 'due']);
  assert.equal(errors.length, 4);
});

test('workOrderFields lists each Jira field once', () => {
  assert.deepEqual(workOrderFields([DIST, SLA, PRI, URG, DUE, { ...URG, id: 'u2' }]), ['sla1', 'sla2', 'cf_urg', 'duedate']);
});

test('readOrderValues normalizes by type', () => {
  const fields = { cf_urg: { value: 'Critical' }, duedate: '2026-12-02', cf_n: 7, sla1: null };
  const values = readOrderValues(fields, [URG, DUE, NUM, SLA]);
  assert.equal(values.cf_urg, 'Critical');
  assert.equal(values.duedate, '2026-12-02');
  assert.equal(values.cf_n, 7);
  assert.equal(values.sla1, null);
});

test('resolveJobOrder falls back to the default', () => {
  const valid = [DIST, SLA];
  assert.equal(resolveJobOrder('sla', valid, 'distance'), 'sla');
  assert.equal(resolveJobOrder('route', valid, 'distance'), 'distance');
  assert.equal(resolveJobOrder(undefined, valid, 'distance'), 'distance');
  assert.equal(resolveJobOrder('route', valid, 'gone'), 'distance'); // bad default → first valid
});

test('distance: closest first, unknown distance last, no distances → oldest first', () => {
  const here = { latitude: 12.97, longitude: 77.64 };
  const jobs = [job('A', '2026-11-30T03:00Z', here), job('B', '2026-11-30T01:00Z', here), job('C', '2026-11-30T02:00Z', here), job('D', '2026-11-30T00:00Z')];
  const distances = new Map([['A', 4700], ['B', 3500], ['C', null]]);
  const out = orderJobsBy(jobs, DIST, { now, distances });
  assert.deepEqual(keys(out), ['B', 'A', 'D', 'C']);
  assert.equal(out[0].reason, '3.5 km by road');
  assert.equal(out[2].reason, 'Location not found');   // D has no coordinates
  assert.equal(out[3].reason, 'No road route found');  // C is located but unreachable
  assert.deepEqual(out.map((j) => j.order), [1, 2, 3, 4]);
  assert.ok(out[3].missing);
  const none = orderJobsBy(jobs, DIST, { now, distances: null });
  assert.deepEqual(keys(none), ['D', 'B', 'C', 'A']);
  assert.equal(none[0].reason, '');                    // the list-level notice explains why
});

test('sla: breached first, then soonest, paused by time left, none last', () => {
  const run = (h) => ({ state: h < 0 ? 'breached' : 'running', dueAt: new Date(now + h * H).toISOString() });
  const jobs = [
    job('LATER', '2026-11-30T00:00Z', { values: { sla1: run(20) } }),
    job('NONE', '2026-11-29T00:00Z', { values: { sla1: { state: 'met' } } }),
    job('BREACHED', '2026-11-30T00:00Z', { values: { sla1: run(-0.5) } }),
    job('SOON', '2026-11-30T00:00Z', { values: { sla1: run(30), sla2: run(3) } }),
    job('PAUSED', '2026-11-30T00:00Z', { values: { sla1: { state: 'paused', remainingMs: 5 * H } } })
  ];
  const out = orderJobsBy(jobs, SLA, { now, distances: null });
  assert.deepEqual(keys(out), ['BREACHED', 'SOON', 'PAUSED', 'LATER', 'NONE']);
  assert.equal(out[0].reason, 'SLA breached 30 min ago');
  assert.equal(out[1].reason, 'Closes in 3 h');
  assert.equal(out[4].reason, 'No SLA running');
});

test('priority and select: list position, case-insensitive; unknown last', () => {
  const jobs = [
    job('LOW', 'b', { priority: 'Low', values: { cf_urg: 'low' } }),
    job('EMG', 'c', { priority: 'Emergency', values: { cf_urg: 'critical ' } }),
    job('ODD', 'a', { priority: 'Custom', values: { cf_urg: 'Whenever' } }),
    job('HIGH', 'd', { priority: 'HIGH', values: { cf_urg: 'HIGH' } })
  ];
  assert.deepEqual(keys(orderJobsBy(jobs, PRI, { now, distances: null })), ['EMG', 'HIGH', 'LOW', 'ODD']);
  assert.deepEqual(keys(orderJobsBy(jobs, URG, { now, distances: null })), ['EMG', 'HIGH', 'LOW', 'ODD']);
  assert.equal(orderJobsBy(jobs, PRI, { now, distances: null })[0].reason, 'Priority: Emergency');
});

test('select values match case-insensitively; unknown last', () => {
  const out = orderJobsBy([job('X', 'a', { values: { cf_urg: 'nope' } }), job('Y', 'b', { values: { cf_urg: ' medium' } })], URG, { now, distances: null });
  assert.deepEqual(keys(out), ['Y', 'X']);
  assert.ok(out[1].missing);
});

test('date earliest first (latestFirst flips), none last; number highest first (lowestFirst flips)', () => {
  const jobs = [job('LATE', 'a', { values: { duedate: '2026-12-05', cf_n: 1 } }), job('NODATE', 'b'), job('EARLY', 'c', { values: { duedate: '2026-11-29', cf_n: 9 } })];
  assert.deepEqual(keys(orderJobsBy(jobs, DUE, { now, distances: null })), ['EARLY', 'LATE', 'NODATE']);
  assert.deepEqual(keys(orderJobsBy(jobs, { ...DUE, by: { ...DUE.by, latestFirst: true } }, { now, distances: null })), ['LATE', 'EARLY', 'NODATE']);
  assert.deepEqual(keys(orderJobsBy(jobs, NUM, { now, distances: null })), ['EARLY', 'LATE', 'NODATE']);
  assert.deepEqual(keys(orderJobsBy(jobs, { ...NUM, by: { ...NUM.by, lowestFirst: true } }, { now, distances: null })), ['LATE', 'EARLY', 'NODATE']);
});

test('ties go to the oldest request, then the issue key; input is not changed', () => {
  const jobs = [job('DIST-3', '2026-11-30T08:56:09Z', { priority: 'Medium' }), job('DIST-10', '2026-11-30T08:56:06Z', { priority: 'Medium' }), job('DIST-2', '2026-11-30T08:56:06Z', { priority: 'Medium' })];
  assert.deepEqual(keys(orderJobsBy(jobs, PRI, { now, distances: null })), ['DIST-10', 'DIST-2', 'DIST-3']);
  assert.equal(jobs[0].order, undefined);
});

test('durationText', () => {
  assert.equal(durationText(3 * H + 10 * 60000), '3 h 10 min');
  assert.equal(durationText(45 * 60000), '45 min');
  assert.equal(durationText(10000), '1 min');
});
```

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/work-orders.test.js`
Expected: FAIL, "Cannot find module '../src/lib/work-orders.js'".

- [ ] **Step 3: Implement `src/lib/work-orders.js`**

Pure module, no Forge imports. Rules the tests pin:
- `validateWorkOrders`: an entry is valid when `id`, `label`, `first`, `last` are non-empty strings, `id` is unique, `by.type` is one of the six types, `select`/`date`/`number` have `by.field`, `sla` has a non-empty `by.fields`, `priority`/`select` have a non-empty `by.values` with no duplicates when lowercased and trimmed. Each problem is one string in `errors` naming the entry id.
- `readOrderValues`: `select` → `value.value` or the string itself, else `null`; `date` → the string as given (Jira `YYYY-MM-DD` or ISO); `number` → finite number or `null`; `sla` → `summarizeSla(raw, fieldId)` from `./sla.js` for each field id in `by.fields`.
- Measure per job (smaller sorts first; `null` = missing):
  - `distance` → `context.distances?.get(job.key) ?? null`
  - `sla` → earliest `slaDueTime(job.values[f], now)` across `by.fields`
  - `priority` → index of `job.priority` in `by.values` (lowercased, trimmed), `-1` → `null`
  - `select` → index of `job.values[by.field]` the same way
  - `date` → `Date.parse` of the value (negated when `latestFirst`)
  - `number` → value negated unless `lowestFirst`
- Sort: missing last; then measure ascending; then `created` ascending (missing `created` last); then `key` compared as strings (`'DIST-10' < 'DIST-2'`, as the tie test expects).
- Reasons (exact copy):
  - distance: `"<km to 1 decimal> km by road"`; when `context.distances` is `null` → `""` (the page shows a list-level notice); job without valid coordinates → `"Location not found"`; located but `null` → `"No road route found"`.
  - sla: running `"Closes in <durationText>"`, breached `"SLA breached <durationText> ago"`, paused `"SLA paused · <durationText> left"`, none → `"No SLA running"`.
  - priority: `"Priority: <job.priority>"`; not in `values` → `"Priority: <name> (not ranked)"`; empty → `"No priority"`.
  - select: `"<label>: <value as stored>"`; not in `values` → `"<label>: <value> (not ranked)"`; empty → `"No <label lowercased>"` (e.g. "No urgency").
  - date: `"<label>: <YYYY-MM-DD>"`; empty → `"No <label lowercased>"` (e.g. "No due date").
  - number: `"<label>: <value>"`; empty → `"No <label lowercased>"`.
- `durationText`: whole minutes, at least 1; `"<h> h <m> min"`, drop `" 0 min"` → `"3 h"`, drop hours when 0.

- [ ] **Step 4: Run the tests**

Run: `node --test test/work-orders.test.js`
Expected: all pass.

- [ ] **Step 5: Commit** (with the user's OK)

```bash
git add src/lib/work-orders.js test/work-orders.test.js
git commit -m "Add the work order engine: one measure per option, missing last, oldest first on ties"
```

---

### Task 2: Options in config, carried from Jira into the job cache

**Files:**
- Modify: `src/config.js` (add `WORK_ORDERS`, `DEFAULT_WORK_ORDER`, `SERVICE_AREA`, `GEOCODE_MIN_CONFIDENCE`, `ROAD_REUSE_METERS`; `ROUTE_SETTINGS` is removed in Task 5)
- Create: `src/work-orders.js` (wiring: validated list, logs errors once)
- Modify: `src/jira.js:23-36` (`TICKET_FIELDS`), `src/jira.js:81-107` (`toTicket` adds `values`)
- Modify: `src/jobs.js` (`toJob` copies `values` and `locationPrecision`; `VISIBLE_FIELDS` adds both; `JOB_SCHEMA` derived)
- Modify: `src/preferences.js` (use `resolveJobOrder` and the active list)
- Test: `test/config.test.js`

**Interfaces:**
- Consumes: Task 1 `validateWorkOrders`, `workOrderFields`, `readOrderValues`, `resolveJobOrder`.
- Produces (`src/work-orders.js`):
  - `ACTIVE_WORK_ORDERS: Entry[]` (valid entries only; errors logged with `console.error` at load)
  - `findWorkOrder(id) -> Entry` (resolves unknown ids to the default)
  - `isWorkOrder(id) -> boolean`
  - `DEFAULT_JOB_ORDER: string` (resolved: `DEFAULT_WORK_ORDER` if valid, else first valid)
- Produces (jobs): every cached job has `values: Record<fieldId, any>` and `locationPrecision: 'exact'|'approximate'|null`.

- [ ] **Step 1: Write the failing test** `test/config.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_ORDERS, DEFAULT_WORK_ORDER, SERVICE_AREA, ROAD_REUSE_METERS } from '../src/config.js';
import { validateWorkOrders, workOrderFields, readOrderValues, orderJobsBy } from '../src/lib/work-orders.js';

test('the configured work orders are all valid', () => {
  const { valid, errors } = validateWorkOrders(WORK_ORDERS);
  assert.deepEqual(errors, []);
  assert.deepEqual(valid.map((e) => e.id), ['distance', 'sla', 'priority', 'urgency', 'due']);
  assert.equal(DEFAULT_WORK_ORDER, 'distance');
});

test('the configured options name the DIST fields', () => {
  assert.deepEqual(workOrderFields(WORK_ORDERS), ['customfield_10657', 'customfield_10040', 'customfield_10070', 'duedate']);
});

test('every configured option gives one stable order, however the jobs arrive', () => {
  const now = Date.parse('2026-11-30T09:00:00Z');
  const sample = [
    { key: 'DIST-2', created: '2026-11-30T08:00:00Z', priority: 'High', values: { customfield_10070: { value: 'Critical' }, duedate: '2026-12-01' } },
    { key: 'DIST-1', created: '2026-11-30T08:00:00Z', priority: 'High', values: {} },
    { key: 'DIST-3', created: '2026-11-30T07:00:00Z', priority: 'Nonsense', values: { duedate: '2026-11-29' } }
  ].map((j) => ({ ...j, values: readOrderValues(j.values, validateWorkOrders(WORK_ORDERS).valid) }));
  const distances = new Map([['DIST-1', 900], ['DIST-2', 900]]);
  for (const entry of validateWorkOrders(WORK_ORDERS).valid) {
    assert.ok(entry.first && entry.last, entry.id);
    const a = orderJobsBy(sample, entry, { now, distances }).map((j) => j.key);
    const b = orderJobsBy([...sample].reverse(), entry, { now, distances }).map((j) => j.key);
    assert.deepEqual(a, b, entry.id);
  }
});

test('service area and reuse distance are the agreed values', () => {
  assert.deepEqual(SERVICE_AREA, { name: 'Bengaluru', latitude: 12.9716, longitude: 77.5946, radiusKm: 60 });
  assert.equal(ROAD_REUSE_METERS, 500);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test test/config.test.js`
Expected: FAIL, `WORK_ORDERS` is undefined.

- [ ] **Step 3: Add to `src/config.js`**

`WORK_ORDERS` exactly as in the spec's "Work order options are config entries" block, with `fields: SLA_FIELDS.map((f) => f.id)` for SLA and `field: URGENCY_FIELD_ID` for urgency. `DEFAULT_WORK_ORDER = 'distance'`, `SERVICE_AREA` and `ROAD_REUSE_METERS` as in Global Constraints, `GEOCODE_MIN_CONFIDENCE = 0.5` (provisional; Task 8 confirms it on live data). A comment above `WORK_ORDERS` says how to add an option (one entry; the types table from the spec).

- [ ] **Step 4: Run the test**

Run: `node --test test/config.test.js`
Expected: PASS.

- [ ] **Step 5: Wire it through**
- `src/work-orders.js` exports as in Interfaces.
- `src/jira.js`: `TICKET_FIELDS` appends `workOrderFields(WORK_ORDERS)` (dedupe the list); `toTicket` adds `values: readOrderValues(fields, ACTIVE_WORK_ORDERS)`.
- `src/jobs.js`: `toJob` adds `values: ticket.values || {}` and `locationPrecision: ticket.locationPrecision ?? null`; `VISIBLE_FIELDS` adds `'values'`, `'locationPrecision'`; `JOB_SCHEMA = '3:' + workOrderFields(ACTIVE_WORK_ORDERS).slice().sort().join(',')` so adding a field rebuilds caches once (the existing `meta.schema !== JOB_SCHEMA` check works with strings).
- `src/preferences.js`: `getPreferences` returns `jobOrder: resolveJobOrder(saved.jobOrder, ACTIVE_WORK_ORDERS, DEFAULT_JOB_ORDER)`; `saveJobOrder` validates with `isWorkOrder`. Update its header comment.

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: new tests pass; old `job-order`/`route` tests still pass (they are removed in Task 5).

- [ ] **Step 7: Commit** (with the user's OK)

```bash
git add src/config.js src/work-orders.js src/jira.js src/jobs.js src/preferences.js test/config.test.js
git commit -m "Define work orders in config and carry their fields into the job cache"
```

---

### Task 3: Reliable job locations

**Files:**
- Create: `src/lib/geocode-check.js`
- Modify: `src/geo.js` (`geocodeAddress` → `locateAddress`; record version; `applySaved` adds `locationPrecision`)
- Test: `test/geocode-check.test.js`

**Interfaces:**
- Consumes: `SERVICE_AREA`, `GEOCODE_MIN_CONFIDENCE` from config.
- Produces:
  - `extractPin(address) -> string|null` — Indian PIN, regex `/\b[1-9]\d{5}\b/`, last match wins.
  - `exactSearchParams(address, area) -> Record<string,string>` — `{ text, filter, bias, format: 'json', limit: '5', lang: 'en' }`.
  - `areaSearchParams(pin, area) -> Record<string,string>` — `{ postcode: pin, city: area.name, country: 'India', type: 'postcode', filter, bias, format: 'json', limit: '1', lang: 'en' }`.
  - `judgeExact(result, address, minConfidence) -> boolean`
  - `judgeArea(result, pin) -> boolean`
  - `GEO_RECORD_VERSION = 2`
  - geo record `geo:<issueKey>` gains `{ v: 2, precision, confidence, matchType }`; tickets get `locationPrecision`.

- [ ] **Step 1: Write the failing tests** `test/geocode-check.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPin, exactSearchParams, areaSearchParams, judgeExact, judgeArea } from '../src/lib/geocode-check.js';

const area = { name: 'Bengaluru', latitude: 12.9716, longitude: 77.5946, radiusKm: 60 };
const DIST9 = 'CareFirst Family Clinic, No. 12, 1st Floor, 100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560008';
const result = (confidence, postcode) => ({ lat: 12.97, lon: 77.64, postcode, rank: { confidence, match_type: 'match_by_street' } });

test('extractPin finds the 6-digit PIN code', () => {
  assert.equal(extractPin(DIST9), '560008');
  assert.equal(extractPin('Flat 302, 14th Cross, Bengaluru'), null);
  assert.equal(extractPin('Plot No. 56, Peenya, Bengaluru, Karnataka 560058'), '560058');
});

test('exact search is restricted to the service area and India, biased to its centre', () => {
  const p = exactSearchParams(DIST9, area);
  assert.equal(p.text, DIST9);
  assert.equal(p.filter, 'circle:77.5946,12.9716,60000|countrycode:in');
  assert.equal(p.bias, 'proximity:77.5946,12.9716');
  assert.equal(p.format, 'json');
});

test('area search looks up the PIN code in the service area', () => {
  const p = areaSearchParams('560011', area);
  assert.equal(p.postcode, '560011');
  assert.equal(p.type, 'postcode');
  assert.equal(p.filter, 'circle:77.5946,12.9716,60000|countrycode:in');
});

test('judgeExact needs confidence and a PIN code that does not contradict', () => {
  assert.equal(judgeExact(result(0.9, '560008'), DIST9, 0.5), true);
  assert.equal(judgeExact(result(0.9, undefined), DIST9, 0.5), true);   // no postcode in the result is allowed
  assert.equal(judgeExact(result(0.9, '605005'), DIST9, 0.5), false);   // Puducherry PIN
  assert.equal(judgeExact(result(0.3, '560008'), DIST9, 0.5), false);
  assert.equal(judgeExact(undefined, DIST9, 0.5), false);
});

test('judgeArea needs the same PIN code', () => {
  assert.equal(judgeArea({ lat: 12.9, lon: 77.5, postcode: '560011' }, '560011'), true);
  assert.equal(judgeArea({ lat: 12.9, lon: 77.5, postcode: '560041' }, '560011'), false);
});
```

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/geocode-check.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/lib/geocode-check.js`** per Interfaces. Radius in the filter is `area.radiusKm * 1000`.

- [ ] **Step 4: Run the tests**

Run: `node --test test/geocode-check.test.js`
Expected: PASS.

- [ ] **Step 5: Use it in `src/geo.js`**
- `locateAddress(address) -> { precision: 'exact'|'approximate', latitude, longitude, formattedAddress, confidence, matchType } | null`: exact search, take the first result passing `judgeExact`; else if `extractPin` finds a PIN, area search, first result passing `judgeArea` → `approximate`; else `null`. One request at a time (existing rate-limit rule).
- Saved record: `{ v: GEO_RECORD_VERSION, address, status: 'geocoded'|'no_match', precision, latitude, longitude, formattedAddress, confidence, matchType, updatedAt }`.
- `attachLocations`: a saved record whose `v !== GEO_RECORD_VERSION` counts as not saved (so it is geocoded again).
- `applySaved`: adds `locationPrecision: locationStatus === 'Geocoded' ? saved.precision : null`. `locationStatus` texts stay as they are.
- After each lookup: `console.log('geocoded', ticket.key, precision || 'not found', confidence)` (no address text in logs).

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: all pass.

- [ ] **Step 7: Commit** (with the user's OK)

```bash
git add src/lib/geocode-check.js src/geo.js test/geocode-check.test.js
git commit -m "Geocode only inside the service area and mark area-only matches approximate"
```

---

### Task 4: Road distance from where the technician is

**Files:**
- Create: `src/lib/road-matrix.js`
- Create: `src/roads.js`
- Test: `test/road-matrix.test.js`

**Interfaces:**
- Consumes: `haversineKm`, `isValidCoordinate` from `src/lib/distance.js` (only for the "moved more than 500 m" check, not for ordering); `ROAD_REUSE_METERS`.
- Produces (`src/lib/road-matrix.js`, pure):
  - `locatedJobs(jobs) -> job[]` — jobs with valid coordinates.
  - `jobsSignature(jobs) -> string` — sorted `key@lat,lon` of located jobs joined by `;`.
  - `buildMatrixBody(origin, jobs) -> object|null` — `{ mode: 'drive', sources: [{ location: [lon, lat] }], targets: [{ location: [lon, lat] }, ...] }` over `locatedJobs`, `null` when there are none or no valid origin.
  - `parseMatrix(response, jobs) -> Map<key, number|null>` — `response.sources_to_targets[0][i].distance` for the i-th located job; missing element or non-number → `null`.
  - `canReuse(saved, origin, jobs, maxMoveMeters) -> boolean`
  - `roadStatus({ measured, saved, origin }) -> { distances: Map|null, status: 'measured'|'saved'|'unavailable'|'no-location', measuredAt: string|null }`
- Produces (`src/roads.js`):
  - `getRoadDistances(accountId, origin, jobs) -> Promise<{ distances: Map<key, number|null> | null, status, measuredAt }>`
  - KVS key `roads:<accountId>` → `{ origin: { latitude, longitude }, signature, distances: Record<key, number|null>, measuredAt }`.

- [ ] **Step 1: Write the failing tests** `test/road-matrix.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMatrixBody, parseMatrix, jobsSignature, canReuse, roadStatus } from '../src/lib/road-matrix.js';

const me = { latitude: 12.9587, longitude: 77.6518 };
const A = { key: 'DIST-9', latitude: 12.9702, longitude: 77.6412 };
const B = { key: 'DIST-1', latitude: 12.9773, longitude: 77.6387 };
const NONE = { key: 'DIST-5', latitude: null, longitude: null };

test('buildMatrixBody sends [lon, lat] for located jobs only', () => {
  assert.deepEqual(buildMatrixBody(me, [A, NONE, B]), {
    mode: 'drive',
    sources: [{ location: [77.6518, 12.9587] }],
    targets: [{ location: [77.6412, 12.9702] }, { location: [77.6387, 12.9773] }]
  });
});

test('buildMatrixBody returns null with no located jobs', () => {
  assert.equal(buildMatrixBody(me, [NONE]), null);
  assert.equal(buildMatrixBody(me, []), null);
  assert.equal(buildMatrixBody(null, [A]), null);
});

test('parseMatrix maps distances back to issue keys', () => {
  const d = parseMatrix({ sources_to_targets: [[{ distance: 3500, time: 300 }, { distance: 4700, time: 360 }]] }, [A, NONE, B]);
  assert.equal(d.get('DIST-9'), 3500);
  assert.equal(d.get('DIST-1'), 4700);
  assert.equal(d.has('DIST-5'), false);
});

test('parseMatrix treats a missing element as null', () => {
  const d = parseMatrix({ sources_to_targets: [[{ distance: null, time: null }]] }, [A, B]);
  assert.equal(d.get('DIST-9'), null);
  assert.equal(d.get('DIST-1'), null);
  assert.equal(parseMatrix({}, [A]).get('DIST-9'), null);
});

test('canReuse within 500 m and the same jobs', () => {
  const saved = { origin: me, signature: jobsSignature([A, B]), distances: {}, measuredAt: '2026-11-30T09:00:00Z' };
  assert.equal(canReuse(saved, { latitude: 12.9610, longitude: 77.6518 }, [B, A], 500), true);  // ~260 m away, order of jobs irrelevant
  assert.equal(canReuse(saved, { latitude: 12.9700, longitude: 77.6518 }, [A, B], 500), false); // ~1.3 km away
  assert.equal(canReuse(null, me, [A, B], 500), false);
});

test('canReuse is false when a job location changes or the job set changes', () => {
  const saved = { origin: me, signature: jobsSignature([A, B]), distances: {}, measuredAt: 'x' };
  assert.equal(canReuse(saved, me, [A, { ...B, latitude: 12.99 }], 500), false);
  assert.equal(canReuse(saved, me, [A], 500), false);
});

test('roadStatus falls back to saved, then unavailable; no origin is no-location', () => {
  const saved = { distances: { 'DIST-9': 3500 }, measuredAt: '2026-11-30T08:40:00Z' };
  assert.equal(roadStatus({ measured: null, saved, origin: me }).status, 'saved');
  assert.equal(roadStatus({ measured: null, saved, origin: me }).distances.get('DIST-9'), 3500);
  assert.equal(roadStatus({ measured: null, saved: null, origin: me }).status, 'unavailable');
  assert.equal(roadStatus({ measured: null, saved: null, origin: me }).distances, null);
  assert.equal(roadStatus({ measured: null, saved, origin: null }).status, 'no-location');
  const m = new Map([['DIST-9', 3000]]);
  assert.equal(roadStatus({ measured: { distances: m, measuredAt: 't' }, saved, origin: me }).status, 'measured');
});
```

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/road-matrix.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/lib/road-matrix.js`** per Interfaces. `canReuse` is true only when `saved.signature === jobsSignature(jobs)` and `haversineKm(saved.origin, origin) * 1000 <= maxMoveMeters`.

- [ ] **Step 4: Run the tests**

Run: `node --test test/road-matrix.test.js`
Expected: PASS.

- [ ] **Step 5: Implement `getRoadDistances` in `src/roads.js`**
- No valid origin → `roadStatus({ measured: null, saved: null, origin: null })` (no KVS read, no fetch).
- Read `roads:<accountId>`. If `canReuse(saved, origin, jobs, ROAD_REUSE_METERS)` → return it as `status: 'measured'` with its `measuredAt`.
- `buildMatrixBody`; if `null` → `{ distances: new Map(), status: 'measured', measuredAt: now }` (nothing to measure; every job is "missing").
- `api.fetch('https://api.geoapify.com/v1/routematrix?apiKey=' + key, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })`. On a 2xx: `parseMatrix`, save `{ origin, signature, distances (as an object), measuredAt }`, return `measured`. On a non-2xx or a thrown error: `console.error` the status (never the key), return `roadStatus({ measured: null, saved, origin })`.

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: all pass.

- [ ] **Step 7: Commit** (with the user's OK)

```bash
git add src/lib/road-matrix.js src/roads.js test/road-matrix.test.js
git commit -m "Measure road distance from the technician with Geoapify Route Matrix, reused within 500 m"
```

---

### Task 5: Serve the new orders from the API and remove the old ones

**Files:**
- Modify: `src/technician-app.js` (`handleMe` ~236-256, `handleSavePreferences` ~258-268, `handleListJobs` ~330-375, imports ~54-75)
- Delete: `src/lib/route.js`, `src/lib/job-order.js`, `src/lib/ranking.js`, `test/route.test.js`, `test/job-order.test.js`
- Modify: `src/lib/distance.js` (remove `sortByDistance`), `test/distance.test.js` (remove its two tests)
- Modify: `src/config.js` (remove `ROUTE_SETTINGS`)
- Test: `test/no-straight-line-order.test.js`

**Interfaces:**
- Consumes: Task 1 `orderJobsBy`; Task 2 `ACTIVE_WORK_ORDERS`, `findWorkOrder`, `isWorkOrder`, `DEFAULT_JOB_ORDER`; Task 4 `getRoadDistances`.
- Produces (HTTP):
  - `GET /api/me` → `jobOrder: string`, `jobOrders: [{ value, label, first, last }]`.
  - `GET /api/jobs?order=&lat=&lon=` → `{ version, plannedAt, order, origin, distanceStatus: 'measured'|'saved'|'unavailable'|'no-location'|null, distancesMeasuredAt: string|null, jobs: [job & { order, reason, missing }] }`. `distanceStatus` is `null` unless the order's type is `distance`.
  - Dispatcher `nextJob` → `{ key, summary, plannedAt }` (no `etaMinutes`).

- [ ] **Step 1: Write the failing test** `test/no-straight-line-order.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

test('the old blended route and straight-line ordering are gone', () => {
  for (const file of ['src/lib/route.js', 'src/lib/job-order.js', 'src/lib/ranking.js']) {
    assert.equal(existsSync(file), false, file);
  }
  const app = readFileSync('src/technician-app.js', 'utf8');
  assert.ok(!/etaMinutes|ROUTE_SETTINGS|orderJobs\(/.test(app));
  assert.ok(!/sortByDistance/.test(readFileSync('src/lib/distance.js', 'utf8')));
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test test/no-straight-line-order.test.js`
Expected: FAIL, `src/lib/route.js` exists.

- [ ] **Step 3: Rewire `src/technician-app.js`**
- `handleMe`: `jobOrders: ACTIVE_WORK_ORDERS.map(({ id, label, first, last }) => ({ value: id, label, first, last }))`.
- `handleSavePreferences`: validate with `isWorkOrder`; error text lists `ACTIVE_WORK_ORDERS` ids.
- `handleListJobs`: keep the origin logic; `entry = findWorkOrder(isWorkOrder(requested) ? requested : preferences.jobOrder)`; when `entry.by.type === 'distance'`, `road = await getRoadDistances(session.accountId, origin, jobs)`; `ordered = orderJobsBy(jobs, entry, { now: Date.now(), distances: road?.distances ?? null })`; respond as in Interfaces; `nextJob` without `etaMinutes`.
- Delete the three lib files and two tests, `sortByDistance` and its tests, `ROUTE_SETTINGS`. Update the route list comment at the top of the file if needed.

- [ ] **Step 4: Run the whole suite**

Run: `npm test`
Expected: all pass, including `no-straight-line-order`.

- [ ] **Step 5: Lint**

Run: `forge lint`
Expected: no errors.

- [ ] **Step 6: Commit** (with the user's OK)

```bash
git add -A src test
git commit -m "Serve jobs in the chosen work order and drop the blended route and ETAs"
```

---

### Task 6: Technician page shows the order and why

**Files:**
- Modify: `src/technician-page.js` (static `<option>` ~150, `ORDER_HINTS` ~187-193, `state.order` default ~204 and ~392, `renderOrderPicker` ~593-603, `orderHintText` ~737-742, `etaText` ~744-750, `renderJobs` ~763-825)
- Test: `test/technician-page.test.js`

**Interfaces:**
- Consumes: Task 5 `/api/me` `jobOrders[].first/last`, `/api/jobs` `distanceStatus`, `distancesMeasuredAt`, `jobs[].reason`, `jobs[].missing`, `jobs[].locationPrecision`.

- [ ] **Step 1: Write the failing test** (append to `test/technician-page.test.js`)

```js
test('technician page has no ETAs or option-specific code', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(TECHNICIAN_PAGE_HTML)[1];
  assert.ok(!/etaMinutes|travelMinutes|ORDER_HINTS|'route'/.test(script));
  assert.ok(!/Best route/.test(TECHNICIAN_PAGE_HTML));
  assert.ok(/job\.reason/.test(script));
  assert.ok(/distanceStatus/.test(script));
  assert.ok(/Approximate location/.test(script));
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test test/technician-page.test.js`
Expected: FAIL.

- [ ] **Step 3: Change the page**
- Static option becomes `<option value="distance">Distance</option>`; `state.order` default `'distance'`.
- `renderOrderPicker`: options from `state.orders` (`value`, `label`); `orderHint` text is `first + ' ↓ ' + last` of the selected option.
- Remove `ORDER_HINTS`, `etaText`, and the `'route'` branch. `orderHintText` becomes the distance notice, shown above the list only when `distanceStatus` is set:
  - `no-location` → `Start your day to see them by distance.`
  - `unavailable` → `Road distances are unavailable right now.`
  - `saved` → `Road distances from <timeText(distancesMeasuredAt)>.`
  - `measured` → nothing.
- Each card: replace the ETA line with `job.reason` (class `reason`; muted style when `job.missing`). Add `Approximate location (area only)` meta when `job.locationPrecision === 'approximate'`. Keep the existing "Location: …" line for jobs without coordinates.
- `jobsTitle` on duty: `Today's jobs` (not "route").

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Commit** (with the user's OK)

```bash
git add src/technician-page.js test/technician-page.test.js
git commit -m "Show each job's reason for its place and the road-distance status"
```

---

### Task 7: Dispatcher view shows approximate locations

**Files:**
- Modify: `static/hello-world/src/App.js:219-231` (location cell)
- Build: `static/hello-world/build/`

**Interfaces:**
- Consumes: tickets now carry `locationPrecision` (Task 3, via `attachLocations`). The ETA block at `App.js:152` already hides when `etaMinutes` is absent; leave it or remove it.

- [ ] **Step 1: Change the cell**: under "View on map", when `ticket.locationPrecision === 'approximate'`, show `<p style={styles.small}>Approximate location (area only)</p>`. Remove the `next.etaMinutes` block at ~152-156.

- [ ] **Step 2: Build**

Run: `cd static/hello-world && npm run build`
Expected: "Compiled successfully".

- [ ] **Step 3: Commit** (with the user's OK)

```bash
git add static/hello-world/src/App.js static/hello-world/build
git commit -m "Show approximate job locations to dispatchers"
```

---

### Task 8: Deploy and check on DIST

**Files:** none (verification). Fix any finding in the owning task's files, with a test.

- [ ] **Step 1: Deploy**

Run: `forge deploy -e development`
Expected: "Deployed".

- [ ] **Step 2: Rebuild happens by itself.** The new `JOB_SCHEMA` makes the next job-list request rebuild the cache and re-geocode every address (old geo records lack `v: 2`). Open the technician app in Chrome (URL from `forge webtrigger list -e development -s mgtechdemo.atlassian.net -p jira`), then read the result with a read-only request from the page (as done on 2026-11-30): `GET /api/jobs?order=distance&lat=<from navigator.geolocation>&lon=<…>`. Do not press "Start my day" without the user's OK.

Expected:
- All five assigned jobs (DIST-1, 3, 5, 7, 9) have coordinates inside Bengaluru; DIST-5 is exact or approximate; none in Puducherry or the USA.
- `distanceStatus: 'measured'`; reasons are "N km by road"; the list is in ascending road distance. From near HAL Old Airport Road, expect DIST-9, DIST-1, DIST-3 first (about 3.5, 4.7 and 7.5 km by road on 2026-11-30), then DIST-7 and DIST-5 in whichever order Geoapify's road distances give.
- `forge logs` shows one `geocoded` line per job with precision and confidence. If an exact Bengaluru match was rejected for low confidence, lower `GEOCODE_MIN_CONFIDENCE` in config, add that case to `test/geocode-check.test.js`, redeploy.

- [ ] **Step 3: Check every option on the live data** (same read-only request with `order=`):
- `priority` → all Medium → oldest first: DIST-1, 3, 5, 7, 9; reasons "Priority: Medium".
- `urgency` → DIST-9 (Critical), DIST-1 (High), then DIST-3, 5, 7 (Medium, oldest first).
- `sla` → "Time to first response" is soonest for all; DIST-1, 3, 5, 7, 9 (created seconds apart); reasons "Closes in …".
- `due` → no due dates → all "No due date", oldest first.

- [ ] **Step 4: Repeat the distance request at once.** Expected: `measured` again, with the same `distancesMeasuredAt` (reused, no new Geoapify call).

- [ ] **Step 5: Report** to the user with the four orders and the five locations.
