# Reference: ids, URLs, commands, lessons

Stable facts. Jira configuration ids for FV (fields, statuses, transitions, screens, queues, SLAs) are in `fv-handoff.md`; read it together with `decisions.md` §4, which supersedes its field list.

## Site and app

| What | Value |
| --- | --- |
| Jira site | `mgtechdemo.atlassian.net` (shared demo site, JSM Premium), cloudId `471482bd-fced-4aab-acdd-db9b03bd040e` |
| Forge app id | `3216065c-522b-4e0a-9134-31d9dd5e46ff` |
| App's Jira account (assignee lock) | `712020:638d53dc-426a-47af-add0-6684eee849f1` |
| Forge developer space "Field Trip" | `da5cfce5-c45a-4797-bbf3-f1f045291a21` |
| Manager page (dev) | `/jira/apps/3216065c-522b-4e0a-9134-31d9dd5e46ff/ed669b5c-75ea-438b-85e9-c23985d3e645` |
| Manager page (production) | `/jira/apps/3216065c-522b-4e0a-9134-31d9dd5e46ff/00d3e529-f373-48f2-8bff-15d380f64b3e` |
| Queue page "Technician Dashboard" (production) | `/jira/servicedesk/projects/{key}/queues/apps/3216065c-522b-4e0a-9134-31d9dd5e46ff/00d3e529-f373-48f2-8bff-15d380f64b3e` (Jira shows no link to it while "Queues as tabs" is on) |
| Test dashboard for the Rovo widget | "Field Trip (test)", id 10474 (private); its gadget is development's and no longer shows |
| FV space | project 11924, service desk 601, work type 10755, field scheme 302 |
| DIST space (older demo) | project 11920, portal 598; Customer Address customfield_13631, Urgency customfield_10070, Time to done customfield_10657 |
| Spec doc (claude.ai, Harsha's login) | https://claude.ai/artifact/UqdAfXVSYJBcNewJbQZ9Gj |
| On-site completion checklist form | template uuid `f1d6288c-fbe5-49eb-b4d1-af4751f981a5` |
| Rovo agents | Only the app's own: `field-trip-auditor` and `field-trip-dispatcher`. The Rovo Studio agent "Field Visit Auditor" was deleted 24 Dec 2026; copy in `studio-field-visit-auditor.md` |

## Environment variables (Forge, `development`)

`ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` (OAuth 3LO app for technician sign-in), `GEOAPIFY_API_KEY`, `OLA_MAPS_API_KEY`. Set with `forge variables set -e development --encrypt NAME value` (no angle brackets). Never print their values.

For the two-map check of new visits (`src/config.js` `pinRollout`; not secret, one pair per Forge environment, applied at the next deploy):

| Variable | Not set | Set |
| --- | --- | --- |
| `FIELD_TRIP_PIN_ACTIVATED_AT` | The check is off: no storage, Jira, queue or map call for it | Field visits created at or after this instant are under it. Write it in full: `2027-01-15T10:00:00Z`. Deploy the code first with it not set, then set it to a moment after the deploy that carries it. Never move or clear it once a visit was made after it |
| `FIELD_TRIP_PIN_PAUSED_AT` | No pause | Visits created at or after this instant use the older rules. Visits already under the check keep it |

Ola Maps: 100K pairs/month free per API, then ₹0.199 per pair; since Sep 2026 paid from prepaid credit. If credit runs out, Start trip fails (a route is required).

## Code map

- `src/spaces.js` — the only place that knows project, field and status ids. `src/field-visit-config.js` — visit thresholds and the capture-record contract (`captureKey`); read it before touching the validator.
- `src/index.js` — Forge entry points (resolvers, triggers). `src/rovo-actions.js` — Rovo action handlers (manifest `rovo-actions.<export>`).
- `src/technician-app.js` (web trigger API + page) and `src/technician-page.js` (the HTML: one self-contained page, strict CSP, inline only, text via `textContent`).
- `src/visit-jira.js` + `src/lib/trip-capture.js` — Start/End trip. `src/lib/visit-rules.js` — the visit rules, shared by the validator and the capture. `src/lib/workflow-validator.js` — the one validator.
- `src/lib/route.js`, `src/lib/job-order.js` — trip engine and orders. `src/lib/geocoding.js`, `src/geo.js` — locations. `src/lib/traffic.js` — time-of-day traffic.
- `src/route-matrix.js` — every road distance (job list, queue page, dispatch): `src/ola-maps.js` in India, `src/geoapify-route.js` elsewhere, chosen by `src/lib/road-route.js`. Outside India the legs between customer sites are kept in `sitelegs:<accountId>` (500 newest, 30 days); legs from a technician are asked every time.
- `src/lib/technician-status.js` `lastKnownPosition` — where dispatch measures a technician from: their open trip, else the newer of where their last trip ended (`mobiletrip:<accountId>`) and where they started the day (`techpos:<accountId>`).
- `src/dispatch.js` + `src/lib/dispatch-grid.js` — manager page plan. `src/rovo-runs.js` + `src/lib/rovo-decide.js` — Let Rovo decide.
- **The two-map check of new visits** (built 23 Dec, off). `src/visit-destination.js` — the visit's pin record, its lock, publishing to Jira, corrections. `src/pin-worker.js` — the queue consumer that asks the maps. `src/pin-providers.js` — one call to one map. `src/pin-permissions.js` — who may set a pin. `src/trip-destination.js` — the frozen destination of a trip. `src/navigation.js` — where Navigate goes, asked at each tap. `src/app-account.js` — the app's own Jira account id.
- Its rules, all pure: `src/lib/visit-destination.js` (which visits, what Navigate gets, what every reader shows), `src/lib/india-geocoding.js` + `src/lib/india-address.js` (what two answers prove), `src/lib/pin-run.js` (attempts, waits, limits), `src/lib/pin-publish.js` (whose change counts), `src/lib/trip-snapshot.js`, `src/lib/directions.js` (the Google link; what older pages get), `src/lib/pin-text.js` (every sentence about a pin), `src/lib/safe-error.js` (what a log may say).
- Its numbers: `src/pin-metrics.js` + `src/lib/pin-metrics.js`, and `scripts/pin-reliability-report.mjs <file>` for a local file of daily counts. Nothing calls `rebuildDailyCounts` and nothing shows the counts.
- `static/hello-world/` — one Custom UI (React) bundle for the JSM queue page, the manager page and the widget; `index.js` picks by moduleKey.
- `src/lib/*` are pure (no Forge imports) and unit tested in `test/` with `node --test`.

## The two-map check: storage, queue, refusals

Storage keys, by issue id (`visit:` and the older keys are in the headers of their files):

| Key | Kept | What |
| --- | --- | --- |
| `pin:<issueId>` | for good | which rules the visit is under, its address, the lookup and the pin |
| `pinlock:<issueId>` | 60 s | one writer of the pin at a time |
| `pintrip:<issueId>` | for good, replaced by the next Start trip | where this trip goes: address, pin, who, when, both readings |
| `jobcheck:<issueKey>` | 60 s | a job list has just asked Jira about a card that was behind its pin (`src/jobs.js` `lookAgain`) |
| `pinfact:<issueId>:<kind>:<id>` | 90 days | one fact for the reliability numbers, at most 40 per visit; bands only |
| `pindays` | 45 days | the last 30 days counted. Not written yet: nothing calls it |
| `visit:appAccountId` | for good | the app's own account id |

Queue: `pin-lookup`, consumer function `pin-lookup-fn` (`pin-worker.pinLookup`, 120 s), at most 5 at a time. An event holds ids only. A lookup makes at most 6 map requests, whatever is repeated or lost.

New refusal codes (validator, trip log, refusal list): `pin-not-ready` (no usable pin at Start trip), `pin-changed` and `visit-changed` (changed since the tap), `no-trip-record` (no frozen destination), `other-technician` (someone else's trip), `pin-mismatch` (not the pin the trip was started with). `too-far` is measured to the frozen pin. Navigate answers `NOT_YOUR_JOB`, `NAVIGATION_NOT_APPLICABLE`, `PIN_CHANGED`, `PIN_NOT_READY`, `NO_TRIP_RECORD` or `NAVIGATION_UNAVAILABLE`.

Android: new visits need APK 0.2.2 (`visitNavigation` in `android/README.md`).

## Commands

- Tests: `npm test`. Lint the manifest: `forge lint`. Needs Forge CLI 16 or later (Node 24.22.1 or later): 14.x rejects `app.rovo`.
- Deploy: `npm run deploy` (builds `static/hello-world`, then `forge deploy --non-interactive -e development`). Plain `forge deploy` ships a stale Custom UI build.
- After a scope or egress change: deploy, then `forge install --non-interactive --upgrade --site mgtechdemo.atlassian.net --product jira --environment development`. Scope changes force a major version; batch them.
- Logs: `forge logs -e development --since 15m`.
- Web app URL: `forge webtrigger list -e development -s mgtechdemo.atlassian.net -p jira`; open it **without** a trailing slash (with "/" the edge returns 404).
- `forge create` / `forge register` stop at the Developer Terms prompt: Harsha runs those himself; never pass `-y`.

## Lessons learned the hard way

- **Workflow REST update replaces each transition whole.** `POST /rest/api/3/workflows/update` must send back every key the read returned, including `transitionScreen` (v7 dropped all four transition screens). Diff the result against the previous version after every update. Editor UI saves regenerate transition-screen rule ids.
- **Screens don't protect fields from the API.** A plain `PUT /issue` changes fields on no edit screen. Only app-owned read-only fields and the validator's capture-record check stop that.
- **Start/End trip's condition allows role 10003** (atlassian-addons-project-access: 82 apps incl. Automation, ScriptRunner). Only the validator's app-executor + fresh capture check closes it.
- **Jira number fields round to 3 decimals**: coordinates are text `"lat, lng"`, 6 decimals.
- **Multi-line fields must be ADF** in REST v3 ("Operation value must be an Atlassian Document").
- **A no-op Jira save fires no event.** To re-run the event trigger on a ticket, add and remove a temporary label (e.g. `site-recheck`).
- **Field schemes are on**: a new field shows in FV only after `PUT /rest/api/3/config/fieldschemes/fields` adds it to scheme 302.
- **Forge limits met**: function keys ≤ 23 characters; Rovo agent name and key ≤ 30 for `rovo.open`; action `inputs` need `required`.
- **Forge UI iframes block geolocation** → the technician page is a hosted web-trigger page.
- **Every Android build needs `-PFIELD_TRIP_URL=<technician web-trigger URL>`** (see `android/README.md`). Without it the APK builds and installs, then shows "This build needs its Field Trip technician URL" (11 Dec). Android also needs `JAVA_HOME=/opt/homebrew/opt/openjdk@21`, `ANDROID_HOME=../.android-tools/sdk` and `GRADLE_USER_HOME=../.android-tools/gradle-home`. `connectedDebugAndroidTest` runs on every connected device, including a technician's real phone.
- **A phone indoors gives only a ±100 m network position**; GPS needs sky. Android's network position arrives within about 1 s, long before GPS (Nothing A015, 11 Dec).
- **The FV Summary page does not offer Forge gadgets** (9 Dec); dashboards do.
- **Geocode "exact" rule**: an address whose PIN code disagrees with the map's (FV-11: 560025 vs 560027) gets no pin rather than a wrong one.

## Where the history is

- Claude Code session transcripts: `~/.claude/projects/-Users-sriharsha-field-trip/*.jsonl` (30 sessions, 23 Nov – 9 Dec 2026). Raw and large; this folder is the distilled version.
- Claude's memory notes (the source of `decisions.md`): `~/.claude/projects/-Users-sriharsha-field-trip/memory/`.
- Codex sessions: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. Gemini (Antigravity): `~/.gemini/antigravity/conversations/<id>.db`.
