# Judge journey (Field Trip on any Jira site) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A judge installs Field Trip from a sharing link on a fresh Jira site, clicks Set up, and runs one full visit (dispatch, Start trip, End trip, Complete visit, close, Rovo) from a phone browser.

**Architecture:** Every project, field, status and transition id moves from the `SPACES` constant into one app-storage record per installation (`settings:spaces`), read once per invocation and passed down. A Set up tab on the manager page builds the FV space through Jira's REST APIs as the admin, one idempotent step per resolver call, then writes the settings. Maps pick Ola (India) or Geoapify (elsewhere) by the space's country. Sign-in from any site goes through a signed callback relay hosted by our production installation.

**Tech Stack:** Forge (Node 24, `@forge/api`, `@forge/kvs`, `@forge/resolver`), plain ES modules, `node --test`, Custom UI React bundle in `static/hello-world/`.

**Spec:** `docs/superpowers/specs/2026-12-12-any-site-setup-design.md` (read it first; this plan does not repeat its reasoning). Decisions: `docs/project/decisions.md` (12 and 14 Dec entries).

**Branch:** `codegeist`, worktree `.claude/worktrees/codegeist`, started from `0412953` (v6.31.0). Baseline: `npm test` 570 pass. The speed work and trip storage v2 in the main checkout are not part of this.

## Global Constraints

- All of AGENTS.md "Hard rules" stand. In particular: nothing space-specific in code (manifest included); fail closed; app-written fields hold facts only; no fewer fresh reads to save calls.
- Never weaken: the 50 m End trip rule, the validator on transitions 21/31/41/51, fresh reads.
- Unconfigured site, exact copy (technician page, sign-in, Rovo): `Field Trip isn't set up on this site yet. Ask your Jira admin to open Apps → Field Trip → Set up.`
- Settings record: key `settings:spaces`, shape `{ version: 1, timeZone, spaces: { <projectId>: <entry> } }`. Entry = today's `src/spaces.js` entry shape plus `country` (ISO 3166-1 alpha-2, lower case).
- **Plan call (deviation from spec, flag to Harsha):** `timeZone` is one per site (top level), not per entry, because a technician's day, "done today" and round-trip base span spaces. Default `Asia/Kolkata` for mgtechdemo.
- One KVS read of settings per invocation; no cache across invocations.
- Setup: admin only (`ADMINISTER`), checked fresh as the user on every resolver call; every step idempotent; never deletes anything; each step fits one resolver call (< 25 s).
- Setup cost: about 120–160 REST calls once per site. Ordinary use: +1 KVS get per invocation, +1 invocation per issue event on unconfigured projects.
- Validator rule key: `ari:cloud:ecosystem::extension/{appId}/{environmentId}/static/field-trip-visit-check`.
- Transition ids kept: 11, 21, 31, 41, 51, 61, 71.
- Maps: `country === 'in'` → today's stack unchanged. Otherwise Geoapify geocode filtered to the country (no PIN check) and Geoapify Route Matrix (`mode: drive`), at most 1,000 pairs per request. Exact-building rule unchanged everywhere.
- Relay: state signed HMAC-SHA256 with `AUTH_RELAY_KEY`, expires in 10 minutes, return host must match `*.hello.atlassian-dev.net` or `*.hello.atlassian.net` web trigger hosts; relay stores nothing, logs no code.
- Scope changes in one manifest change only (Task 6), since each is a major version.
- No deploy, install, commit or push without Harsha's words in the conversation. Commits: no AI attribution.
- `npm test` before any deploy; `forge lint` after any manifest change; deploy with `npm run deploy`.

## Review Focus

1. **Development deploy from this branch on mgtechdemo** — between deploy and Import settings, FV has no settings: every FV transition refuses and the technician page says "not set up". Expected: Import runs within minutes of the deploy; Task 2 adds a deploy checklist and a test that an unconfigured validator refuses with the not-set-up message (not "could not check").
2. **Setup interrupted mid-step** (tab closed, resolver timeout after Jira created the object but before the id was recorded) — Expected: Retry finds the object by name in the new project's scope and records it instead of creating a second. Task 3 test: fake Jira that creates then times out on call N.
3. **Settings record corrupted or from an older shape** (manual Import of a bad file, `version` 0) — Expected: Import refuses with the check's errors and the old record stays; reading a stored bad record fails closed as "not set up", never throws a stack trace to the page. Task 1 tests.
4. **Judge outside India with a short address** ("221B Baker Street, London") — Expected: Site Coordinates only when Geoapify returns building precision; otherwise "Location uncertain" with Geoapify's best match named, and Start trip refused. Task 7 test.
5. **Relay given a state from a different installation's key or an expired one, or a return URL on another host** — Expected: 400, no redirect, nothing logged but the reason. Task 8 tests.

---

### Task 1: Settings record and its check

**Files:**
- Create: `src/lib/settings-check.js` (pure), `src/settings.js` (Forge KVS), `config/sites/mgtechdemo.json`
- Modify: `src/spaces.js` (remove the `SPACES` constant; functions take `spaces` as a required argument)
- Test: `test/settings-check.test.js`, `test/fixtures/mgtechdemo-settings.js`

**Interfaces:**
- Produces:
  - `checkSettings(record) -> { ok: true } | { ok: false, errors: string[] }` (pure)
  - `REQUIRED_VISIT_FIELDS` = the keys of mgtechdemo's FV `visit.fields` (exported array)
  - `SETTINGS_KEY = 'settings:spaces'`
  - `loadSettings() -> Promise<record | null>`: one `kvs.get`; a stored record that fails `checkSettings` is logged (errors only) and returned as `null`
  - `loadSpaces() -> Promise<spaces object>`: `(await loadSettings())?.spaces ?? {}`
  - `saveSettings(record) -> Promise<void>`: throws `SettingsError` (`.errors: string[]`) and writes nothing when the check fails
  - `NOT_SET_UP` (exact copy from Global Constraints), exported from `src/lib/settings-check.js` so pure code can use it
  - Test fixture: `MGTECHDEMO = JSON.parse(readFileSync('config/sites/mgtechdemo.json'))` and `MGTECHDEMO_SPACES = MGTECHDEMO.spaces`

- [ ] **Step 1: Move the data.** Write `config/sites/mgtechdemo.json` = `{ "version": 1, "timeZone": "Asia/Kolkata", "spaces": <today's SPACES, both entries, each with "country": "in"> }`. Comments in `src/spaces.js` about each id move to `docs/project/fv-handoff.md` only if not already there.
- [ ] **Step 2: Write the failing tests** in `test/settings-check.test.js`:
  - `checkSettings(MGTECHDEMO)` → `{ ok: true }`
  - `version: 0` → error `'version must be 1'`; missing `timeZone` or `'Mars/Base'` → error naming `timeZone` (check with `Intl.DateTimeFormat(undefined, { timeZone })` in a try)
  - entry keyed `'11924'` with `id: '999'` → error naming `11924`
  - `addressField: 'summary'` → error (`/^customfield_\d+$/`); `country: 'IN'` or `'ind'` → error
  - visit space missing any `REQUIRED_VISIT_FIELDS` key → one error per missing key
  - two stages both `'start'` → error; stage value `'fly'` → error
  - `trips.start` missing `transitionId` → error
  - `spaces: {}` → `{ ok: true }` (an empty site is valid; it is simply not set up)
- [ ] **Step 3: Run** `node --test test/settings-check.test.js` → FAIL (module missing).
- [ ] **Step 4: Implement** `checkSettings` collecting all errors (not first only). `src/settings.js` wraps `kvs`.
- [ ] **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** (only when Harsha has said to commit on this branch; otherwise leave staged): `git add config src/lib/settings-check.js src/settings.js test/settings-check.test.js test/fixtures && git commit -m "Settings record for any site"`

### Task 2: Every entry point reads the settings; Import and Export; generic trigger

**Files:**
- Modify: `src/spaces.js`, `src/field-visit-config.js` (drop `VISIT_SPACES`; `visitSpacesFrom(spaces)` stays and every helper takes `spaces`), `src/jira.js`, `src/jobs.js`, `src/dispatch.js` (module-level `REGION_FIELDS`, `TICKET_FIELDS` become per-call), `src/workflow-validator.js` + `src/lib/workflow-validator.js` (built per invocation, not per instance), `src/lib/trip-capture.js`, `src/atlassian-auth.js`, `src/sessions.js`, `src/mobile-trips.js`, `src/technician-app.js`, `src/rovo-actions.js`, `src/index.js`, `src/visit-jira.js`, `src/lib/tickets.js`; `manifest.yml` (trigger filter); `TRAFFIC_SETTINGS.timeZone` reads → `settings.timeZone` (`src/sessions.js:45`, `src/rovo-actions.js:175,356`, `src/technician-app.js:530`)
- Test: the 9 test files that import `SPACES` (`dispatch-grid`, `forge-transport`, `mobile-trips`, `rovo-answers`, `rovo-board`, `technician-api-safety`, `tickets`, `visit-fixtures`, `workflow-validator`) switch to `test/fixtures/mgtechdemo-settings.js`; new `test/unconfigured-site.test.js`, `test/settings-import.test.js`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `spaceById(projectId, spaces)`, `spaceByKey(key, spaces)`, `allSpaces(spaces)`: `spaces` required (no default)
  - Manager resolver: `importSettings({ json }) -> { ok: true } | { ok: false, errors }` and `exportSettings() -> { json }`, both admin only (helper `requireAdmin(req)` in `src/admin.js`: `GET /rest/api/3/mypermissions?permissions=ADMINISTER` via `asUser()`, throws `{ status: 403 }` unless `havePermission`)
  - Sign-in error code `'not_set_up'`; the technician page maps it to `NOT_SET_UP`

- [ ] **Step 1: Point the existing tests at the fixture** (import change only). Run `npm test` → FAIL where `SPACES` is gone.
- [ ] **Step 2: Thread `spaces` through.** Each entry point calls `loadSettings()` once at the top and passes `spaces` (and `timeZone` where used). No library function reads storage. Run `npm test` → 570 PASS.
- [ ] **Step 3: Write failing tests** in `test/unconfigured-site.test.js` with `spaces = {}`:
  - validator on status `10893` → `{ result: false, errorMessage: NOT_SET_UP }`
  - technician `GET /api/jobs` with a valid session → 409 `{ error: NOT_SET_UP }`
  - `finishSignIn` → `SignInError` code `'not_set_up'`
  - issue event for any project → returns without a Jira call
  - Rovo `getNeedsAttention` → answer text equals `NOT_SET_UP`
  - `getDispatchGrid` → `{ notSetUp: true }`
- [ ] **Step 4: Implement** the early returns. Run → PASS.
- [ ] **Step 5: Import/Export tests** (`test/settings-import.test.js`): good file saved; bad file refused with errors and old record kept; non-admin → 403 for both; Export round-trips byte-equal JSON of what Import saved.
- [ ] **Step 6: Implement** `importSettings` / `exportSettings` in `src/index.js`'s manager resolver. Run → PASS.
- [ ] **Step 7: Manifest.** Remove the `filter.expression` naming DIST and FV from `issue-events`. `forge lint` → 0 errors.
- [ ] **Step 8: Deploy checklist** in `docs/project/reference.md` "Commands": deploy development from this branch → open Apps → Field Trip → Set up → Import `config/sites/mgtechdemo.json` → check one FV job list and one validator run. Commit.

### Task 3: Setup engine and the FV template

**Files:**
- Create: `src/lib/fv-template.js` (pure data: fields, statuses, screens, workflow), `src/lib/setup-run.js` (pure run logic), `src/setup.js` (Forge steps), `config/forms/on-site-completion-checklist.json`
- Test: `test/setup-run.test.js`, `test/setup-steps.test.js` (fake Jira)

**Interfaces:**
- Consumes: Task 1 `saveSettings`, `checkSettings`; Task 2 `requireAdmin`.
- Produces:
  - `SETUP_STEPS = ['check', 'project', 'fields', 'statuses', 'screens', 'workflow', 'form', 'requestType', 'people', 'settings']` (**14 Dec, wizard:** `people` adds `inputs.people` to the space's Service Desk Team role so they are assignable; the first person is the lead. The wizard page already imports this list from `static/hello-world/src/setupSteps.js`: keep the two equal.)
  - Run record `setup:run:<runId>` = `{ runId, inputs: { name, key, country, timeZone, regions }, adminAccountId, startedAt, ids: { projectId, serviceDeskId, fields: { <templateKey>: 'customfield_N' }, options: {...}, statuses: { <name>: id }, screens: {...}, workflowId, schemeId, formId, requestTypeId }, done: string[], failed: { step, message } | null, warnings: string[] }`; `setup:latest` = runId
  - `nextStep(run) -> step name | null`
  - `runSetupStep(run, jira, appContext) -> run` where `jira(method, path, body) -> { status, body }` is the as-user requester; each step function `(run, jira, appContext) -> run`, recording every id the moment Jira returns it
  - `validatorRuleKey({ appId, environmentId }) -> string` (Global Constraints format); `appContext` from `getAppContext()` in `@forge/api`
  - `entryFromRun(run) -> settings entry` (the `spaces.js` shape, `country`, regions from inputs)

- [ ] **Step 1: Write `fv-template.js`** from mgtechdemo's live config: read once with the admin's Jira (fields, options, statuses, screens and tabs, workflow `FV: Field Visit Workflow` with rules) and `fv-handoff.md`. Template keys equal the `visit.fields` keys plus the people-owned fields (Site Address, Visit Type, Visit Region, Revisit Required, Customer Signed Off, Feedback Call Outcome, Customer Rating, Cancellation Reason, Audit Flags incl. `Low GPS accuracy at End trip`). Workflow rules: our validator on 21/31/41/51, `system:proforma-forms-submitted` on 41, resolution on 51 and 61, status property `jira.permission.assign.user` = `<app account id>` on En Route, In Progress, Visit Complete, Closed, Cancelled. Export the checklist form design to `config/forms/on-site-completion-checklist.json`.
- [ ] **Step 2: Failing tests** (`test/setup-run.test.js`, `test/setup-steps.test.js`):
  - `nextStep` walks `SETUP_STEPS` in order and returns `null` when all done
  - `validatorRuleKey({ appId: 'a', environmentId: 'e' })` → `'ari:cloud:ecosystem::extension/a/e/static/field-trip-visit-check'`
  - full run against a fake Jira: every step succeeds; `entryFromRun(run)` passes `checkSettings`
  - fake Jira failing on call N, for every N: the step records `failed`, and re-running from that run finishes with no object created twice (fake Jira counts creates per name)
  - fake Jira that creates then throws (timeout) on call N: retry finds the object by name in the project scope and records it (Review Focus 2)
  - `check` step: key taken → `failed.message` = Jira-style `'Key FV is already used by project Field Visits.'`; non-admin → `failed`
  - `settings` step: merges the new entry into the existing record (mgtechdemo's two entries survive)
  - `requestType` failure → run continues, `warnings` gets `'Add Site Address to the "Book a field visit" portal form (see instructions).'`
- [ ] **Step 3: Run** `node --test test/setup-*.test.js` → FAIL.
- [ ] **Step 4: Implement.** Endpoints as listed in the spec "What was checked". Find-by-name before every create (fields: `GET /rest/api/3/field/search?query=` then exact name with a context on `run.ids.projectId`; statuses: `GET /rest/api/3/statuses/search?projectId=`; screens: `GET /rest/api/3/screens?queryString=`). Jira's error text goes into `failed.message` unchanged.
- [ ] **Step 5: Run** → PASS. Commit.

### Task 4: Spike on Harsha's new site (development install)

Needs Harsha's "yes, deploy" for development and his OK to install development on the new site. Do not run any of it without both.

- [ ] **Step 1:** `npm test` (PASS), `git status`/`git diff` (only this branch's work), `npm run deploy` to development, then immediately Import mgtechdemo settings (Task 2 Step 8 checklist) and check FV.
- [ ] **Step 2:** `forge install --non-interactive --site <new site> --product jira --environment development`. Expect the app on the new site to say "not set up" everywhere.
- [ ] **Step 3:** Run Set up (Task 6 page if ready; otherwise a temporary admin-only resolver call from the browser console, removed before commit) on the new site with key `FV`.
- [ ] **Step 4: Record** in `docs/project/state.md` for each spec spike row: proven or fallback used. Fallbacks are checked manual steps shown on the Set up page with "Check again" (never weaker rules): validator not attached → admin adds it in the workflow editor, setup reads the workflow to verify; assign lock property refused → manual step, verified the same way; project create as the user refused → create as the app with the admin as lead; Forms API not reachable from a resolver → manual import of the form JSON, verified by listing project forms.
- [ ] **Step 5:** Geoapify: one 10×10 Route Matrix call; record the credits it used (response header or dashboard) in `state.md`. That answers the open spend question for Harsha.

### Task 5: Steps 7–9 and the test visit

**Files:**
- Modify: `src/setup.js`, `src/lib/setup-run.js`
- Test: `test/setup-steps.test.js`

**Interfaces:**
- Consumes: Task 3 run record.
- Produces: manager resolver `createTestVisit({ address }) -> { issueKey }` (admin only; creates a Field Visit in the new project with Site Address = `address`, summary `Test visit`, unassigned); `getSetupState() -> { configured: boolean, run: run | null, technicianUrl }`

- [ ] **Step 1: Failing tests:** form step creates from the JSON once; request type step creates "Book a field visit" once or warns; settings step geocodes each named region's place once with the space's country (Task 7's geocoder; until Task 7 lands, India only) and refuses with the region's name when a place is not found; no regions → one region `All areas` with no centre, and the manager page groups every waiting visit under it; settings step writes `entryFromRun(run)`; `createTestVisit` refuses non-admins and empty addresses; after it, the issue event geocodes the address (existing trigger path, settings-driven).
- [ ] **Step 2: Implement. Run** → PASS. Commit.

### Task 6: Set up tab, resolvers, scopes

**14 Dec: the page part is built** (Harsha: "Build it now"), from his wizard mockup: `static/hello-world/src/SetupWizard.js`, `setupSteps.js`, `SetupWizard.css`, local preview `npm --prefix static/hello-world run preview:setup`. Design and the resolver contract it calls: `docs/superpowers/specs/2026-12-14-setup-wizard-design.md`. Inputs are name, key, people (+ country/time zone on one line); no regions; no "Link existing space" (dropped). What is left here: the resolvers (`getSetupState`, `searchPeople`, `checkSpaceKey`, `startSetup`, `runSetupStep`, `createTestVisit`, Import/Export) and the scopes.

**14 Dec, later: the resolvers and the setup engine are built too** (Harsha: "build the setup resolvers next"): `src/lib/fv-template.js`, `src/lib/setup-run.js`, `src/setup.js`, `src/lib/settings-check.js`, `src/settings.js`; tests `test/setup-run.test.js`, `test/setup-resolvers.test.js`, `test/settings-check.test.js`. That covers Task 1 steps for the record and its check (not moving entry points: Task 2), Task 3, Task 5's steps 7–9 and createTestVisit, and Task 6's resolvers. Still open: Import/Export, the spike (Task 4), and the form design. Scopes added to the manifest the same day (Harsha: "Yes, add scopes"), not deployed: `manage:jira-project`, `read:servicedesk-request`, `read:requesttype:jira-service-management`, `write:requesttype:jira-service-management`. What is built and what is unverified: `docs/superpowers/specs/2026-12-14-setup-wizard-design.md`, "Server side".

**Files:**
- Created (14 Dec): `static/hello-world/src/SetupWizard.js` (replaces the planned `Setup.js`)
- Modify: `static/hello-world/src/Manager.js` (tab; only tab when `getDispatchGrid` says `notSetUp`), `src/index.js` (resolvers `getSetupState`, `startSetup(inputs)`, `runSetupStep({ runId })`, `importSettings`, `exportSettings`, `createTestVisit`), `manifest.yml` (scopes)
- Test: `test/setup-resolvers.test.js`

**Interfaces:**
- Consumes: Tasks 2, 3, 5.
- Produces: `startSetup(inputs) -> run` (validates inputs: key `/^[A-Z][A-Z0-9]{1,9}$/`, country two letters, time zone valid, region names unique); `runSetupStep({ runId }) -> run` (one step per call; the page loops while `nextStep(run)` and no `failed`).

- [ ] **Step 1: Failing tests:** every resolver refuses a non-admin with 403 before any other call; `startSetup` refuses a second run while one is unfinished (returns it instead); bad inputs → field errors.
- [ ] **Step 2: Implement** resolvers, then the page: inputs (defaults from spec §2), Create button, one row per step (waiting / running / done / failed with Jira's text and Retry), warnings, then the technician link, Import/Export, and "Create a test visit". ADS vocabulary, minimal copy.
- [ ] **Step 3: Scopes, one change:** add `manage:jira-project` (screens, forms) and whatever the JSM request-type and project-create endpoints require per the published spec (check each before adding). `forge lint` → 0 errors. This is a major version: every site re-consents on upgrade.
- [ ] **Step 4:** `npm test`, `npm run build` (Custom UI). Commit.

### Task 7: Maps by country

**Files:**
- Create: `src/roads.js` (the routing adapter), `src/geoapify-routes.js`, `src/lib/geoapify-routes.js` (pure URL/body builder and parser)
- Modify: `src/geo.js` (`geocodeAddress(address, country)`; `country === 'in'` keeps PIN check and Ola; else Geoapify filtered to `country`, no PIN check), `src/visit-jira.js`, `src/dispatch.js`, `src/index.js`, `src/technician-app.js` (call `roads` instead of `ola-maps` directly), `manifest.yml` only if a new egress host is needed (Geoapify host is already allowed)
- Test: `test/geoapify-routes.test.js`, `test/roads.test.js`, additions to the geocoding tests

**Interfaces:**
- Produces (`src/roads.js`), same return shapes as today's Ola functions so callers do not change otherwise:
  - `roadDistance(from, to, country) -> { distanceKm, requestId, askedAt, source: 'ola' | 'geoapify' } | null`
  - `roadPairs(pairs, country, options) -> Map | null`
  - `routeMatrix(origin, jobs, end, country, options) -> Map | null`
  - `learnsTraffic(country) -> boolean` (`true` only for `'in'`; callers skip `learnTraffic` otherwise)
- Geoapify Route Matrix: `POST https://api.geoapify.com/v1/routematrix?apiKey=…`, body `{ mode: 'drive', sources: [{ location: [lon, lat] }], targets: [...] }`; response `sources_to_targets[i][j] = { distance (m), time (s) }`; split so sources × targets ≤ 1,000.

- [ ] **Step 1: Failing tests:** adapter picks Ola for `'in'` and Geoapify for `'gb'`; Geoapify body uses `[lon, lat]` order; 40 × 40 splits into 2 requests; parser maps metres → km and seconds → minutes into `pairKey` entries; a null cell is no leg; Start trip proof records `source: 'geoapify'` and Geoapify's request id; outside India no PIN check but `'street'` precision still gives no Site Coordinates (Review Focus 4); a saved geocode record whose `country` differs from the space's is looked up again (keep `GEOCODER_VERSION` = 6 so mgtechdemo's cache stays).
- [ ] **Step 2: Implement. Run** `npm test` → PASS. Commit.

### Task 8: Sign-in relay

**Files:**
- Create: `src/lib/relay.js` (pure: sign, verify, check return host)
- Modify: `src/atlassian-auth.js` (`startSignIn` signs the state with this installation's URL when `AUTH_RELAY_URL` is set, and uses the relay URL as `redirect_uri` in both authorize and token exchange), `src/lib/http.js` (route `GET /auth/relay` → `authRelay`), `src/technician-app.js` (handler)
- Test: `test/relay.test.js`

**Interfaces:**
- Produces:
  - `signState({ nonceId, returnUrl, expiresAt }, key) -> string` (base64url payload + `.` + base64url HMAC-SHA256)
  - `verifyState(state, key, now) -> { ok: true, returnUrl, nonceId } | { ok: false, reason: 'signature' | 'expired' | 'host' | 'shape' }`
  - `isWebTriggerHost(url) -> boolean`
- Without `AUTH_RELAY_URL` (development), sign-in is exactly today's: the dev OAuth app, the dev callback, the APK unchanged.

- [ ] **Step 1: Failing tests:** good state → 302 to `<returnUrl>/auth/callback?code=…&state=…` with both unchanged; wrong key, edited payload, expired (11 minutes), `returnUrl` on `evil.example` or `http:`, missing code → 400 and no redirect; no log line contains the code; `startSignIn` with the relay set puts the relay URL in `redirect_uri`; the token exchange sends the same `redirect_uri`.
- [ ] **Step 2: Implement. Run** → PASS. Commit.

### Task 9: Production, sharing link, fresh-site acceptance

Needs Harsha's "yes, deploy" for production, his OAuth app for production (he creates it in the developer console; its only callback is `<production technician URL>/auth/relay`), and a second fresh site for acceptance (the spike site is no longer fresh).

- [ ] **Step 1:** `forge variables set -e production` for `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` (`--encrypt`), `GEOAPIFY_API_KEY` (`--encrypt`), `OLA_MAPS_API_KEY` (`--encrypt`), `AUTH_RELAY_URL`, `AUTH_RELAY_KEY` (`--encrypt`, 32 random bytes). Harsha types the secrets; never echo them.
- [ ] **Step 2:** `npm test`, `git status`, `npm run deploy -- -e production`; install production on mgtechdemo with no settings imported (relay only). Check FV still runs on development.
- [ ] **Step 3:** Harsha turns on sharing in the developer console (Distribution) for production and in the production OAuth app; the link goes in `docs/codegeist/judges.md`.
- [ ] **Step 4: Acceptance on the fresh site** (spec §5 list): install from the link → Set up → test visit at a real address → assign → phone browser Start trip, End trip at the site, 2 photos, checklist, Complete visit → office Log feedback and close → Rovo Brief me and "What happened on FV-1?". Record each result in `docs/acceptance/2026-12-<day>-judge-journey.md`.
- [ ] **Step 5:** mgtechdemo regression on development: existing FV visits behave as on v6.31.0.

### Task 10: Judge instructions

**Files:**
- Create: `docs/codegeist/judges.md` (also the Devpost text)

- [ ] **Step 1:** The nine steps of spec §6, with the sharing link, the "not yet reviewed" consent notice, browser only, keep the page open during a trip, SLAs and queues as optional manual steps with screenshots, the Let Rovo decide widget on a dashboard.
- [ ] **Step 2:** A colleague-style dry run: follow only the page on the fresh site; time it (target under 10 minutes to the first Start trip). Fix every step that needed outside knowledge.
- [ ] **Step 3:** Update `docs/project/state.md` and commit.

## Order and days (14 → 22 Dec)

| Day | Tasks |
| --- | --- |
| 14–15 Dec | 1, 2 |
| 15–16 Dec | 3, then 4 (spike) as soon as 2–3 deploy |
| 17 Dec | 5, 6 |
| 18 Dec | 7 |
| 19 Dec | 8 |
| 20 Dec | 9 |
| 21 Dec | 10, video, Devpost |
| 22 Dec 12:00 PT | submit |

The spike comes after the settings store on purpose: installed on a new site, the app must already fail closed instead of running mgtechdemo's ids.
