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
| Test dashboard for the Rovo widget | "Field Trip (test)", id 10474 (private) |
| FV space | project 11924, service desk 601, work type 10755, field scheme 302 |
| DIST space (older demo) | project 11920, portal 598; Customer Address customfield_13631, Urgency customfield_10070, Time to done customfield_10657 |
| Spec doc (claude.ai, Harsha's login) | https://claude.ai/artifact/UqdAfXVSYJBcNewJbQZ9Gj |
| On-site completion checklist form | template uuid `f1d6288c-fbe5-49eb-b4d1-af4751f981a5` |
| Rovo agent in Rovo Studio | "Field Visit Auditor" (read-only, FV only) — separate from the app's `field-trip-dispatcher` |

## Environment variables (Forge, `development`)

`ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` (OAuth 3LO app for technician sign-in), `GEOAPIFY_API_KEY`, `OLA_MAPS_API_KEY`. Set with `forge variables set -e development --encrypt NAME value` (no angle brackets). Never print their values.

Ola Maps: 100K pairs/month free per API, then ₹0.199 per pair; since Sep 2026 paid from prepaid credit. If credit runs out, Start trip fails (a route is required).

## Code map

- `src/spaces.js` — the only place that knows project, field and status ids. `src/field-visit-config.js` — visit thresholds and the capture-record contract (`captureKey`); read it before touching the validator.
- `src/index.js` — Forge entry points (resolvers, triggers). `src/rovo-actions.js` — Rovo action handlers (manifest `rovo-actions.<export>`).
- `src/technician-app.js` (web trigger API + page) and `src/technician-page.js` (the HTML: one self-contained page, strict CSP, inline only, text via `textContent`).
- `src/visit-jira.js` + `src/lib/trip-capture.js` — Start/End trip. `src/lib/visit-rules.js` — the visit rules, shared by the validator and the capture. `src/lib/workflow-validator.js` — the one validator.
- `src/lib/route.js`, `src/lib/job-order.js` — trip engine and orders. `src/lib/geocoding.js`, `src/geo.js`, `src/ola-maps.js` — locations and road distances. `src/lib/traffic.js` — time-of-day traffic.
- `src/dispatch.js` + `src/lib/dispatch-grid.js` — manager page plan. `src/rovo-runs.js` + `src/lib/rovo-decide.js` — Let Rovo decide.
- `static/hello-world/` — one Custom UI (React) bundle for the JSM queue page, the manager page and the widget; `index.js` picks by moduleKey.
- `src/lib/*` are pure (no Forge imports) and unit tested in `test/` with `node --test`.

## Commands

- Tests: `npm test`. Lint the manifest: `forge lint`.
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
