# Current state

Last updated: 11 Dec 2026 (full-system verification of the local tree, no deploy; committed; development is v6.30.0: Field Trip panel per-visit dispatch, Reassign technician 71, trip-sharing fix; local post-v6.30.0 verification/fix tree is uncommitted and NOT deployed). **Update this file whenever you deploy, commit, or finish/abandon a piece of work.** It is the first thing the next person or agent reads to know where things stand.

## What is live

- **development: v6.31.0**, deployed 11 Dec ~20:48 IST on Harsha's "Yes, deploy" (`npm run deploy`; no scope change, so no reinstall). It shipped HEAD (`fa89e9a`, the 11 Dec reliability fixes, first time live) plus the weak-GPS change below (now 04c7808). Pre-deploy: `npm test` 570 pass; `git diff` is this session's only, apart from the docs-only order-difference notes. Android build `ce930f89…` (built with `-PFIELD_TRIP_URL`) installed on Harsha's phone at 20:55; a 20:49 build without the URL showed "This build needs its Field Trip technician URL".
- Before that: **development**, installed on mgtechdemo (Jira): **v6.30.0**, deployed 10 Dec by Harsha's "just deploy" (`npm run deploy`, then `forge install --upgrade`: already up to date, no scope change). It shipped the whole tree: the Field Trip panel per-visit dispatch and open-visit counts, the Reassign technician (71) code, the 10 Dec trip-sharing fix, and everything below. Pre-deploy review: every change since 6.28.0 is from this session, the reported Reassign side session, or the known Android/trip-sharing work; `npm test` 445 pass; `forge lint` 0 errors. 6.29.0 was not deployed by this session (another session, presumably).
- Before that: **v6.28.0**, deployed 9 Dec ~22:05 IST. Includes the Android wrapper backend (`src/mobile-*.js`, `src/live-trip.js`, `LiveTrip.js`, `jira:issueContext` `field-trip-live-location`), browser foreground tracking (`src/lib/browser-trip-client.js`), R1 fixes, and Decision 8 copy.
- No staging or production deploys exist.

## Git

- Branch `Field-Trip`, not pushed since 8 Dec. Commits on 11 Dec, at Harsha's "commit everything": `fa89e9a` = Forge app as deployed in `v6.30.0` plus the local post-6.30.0 fixes (12 review findings, request budget, panel label), `9eac7de` = Android wrapper (`android/` and its docs). Everything in `development` is now committed; the post-6.30.0 fixes are committed but **not deployed**.
- `.impeccable/` (design tool output, previews) is untracked on purpose.

## Built and live (by area)

- **Technician web app** (web trigger `technician-app`): sign-in, job list cache, job orders (Distance: Best trip / Round trip; SLA, Priority, Urgency, Due date), saved locations, Start trip / End trip capture with the 50 m rule, transition screens with photos and Jira forms, Navigate, on-duty toggle, service worker, speed fixes (8 Dec).
- **Workflow validator** "Field Trip visit check" on FV transitions 21/31/41/51.
- **Issue-event trigger**: job cache, Site Coordinates geocoding, Technician Assigned At / Dispatched By, assignee restore.
- **Manager page** `field-trip-manager` (Apps → Field Trip): the proposed-plan distance grid; Brief me / Ask Dispatcher buttons (shown only when Rovo is enabled).
- **Rovo**: agent `field-trip-dispatcher`, 8 actions, `rovo:mcp` `field-trip-mcp` (read actions only).
- **Let Rovo decide** widget `field-trip-rovo-board` (jira:dashboardGadget). Works on a dashboard ("Field Trip (test)", id 10474). The FV Summary page's Add widget does not list Forge gadgets, so the spec's intended home fails.

## In progress / not built

- **Android wrapper & browser foreground tracking**: goal, vision and Harsha's decisions in `docs/project/android-app.md`; spec `docs/superpowers/specs/2026-12-09-android-wrapper-design.md`, plan `plans/2026-12-09-android-wrapper.md`, and verification report `docs/acceptance/2026-12-09-android-wrapper.md`. Both same-device browser foreground tracking (`src/lib/browser-trip-client.js`) and the Android wrapper (`android/`) are deployed to `development` (`v6.28.0`), and the debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`, 3.5 MB) is built against `https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/YGqi2Ab4WsDrCuBe-nbk-d5qGgo`. Local verification passed (`428` Node tests, `8` Android unit tests, `6` Android 15 emulator instrumentation tests, `npm run build`, `forge lint` 0 errors); uncommitted in git, ready for physical phone acceptance. Android SDK tools are in `../.android-tools/`.
- **Handoff modules not built**: audit flags (Module 4) as designed, issue panel and glance (Module 5), Proof Submitted At write at Complete visit, forensic retention, admin page for spaces, dropping the Field Technician field from code (`trip-capture.js`, `visit-rules.js` still read it).
- **Multi-site install** (Codegeist blocker): Jira gives each site its own project, custom field, status and transition ids, and `src/spaces.js` holds mgtechdemo's. Another site also needs the FV space itself (workflow, screens, fields, SLAs, queues, form). The OAuth client and map keys are Forge variables per environment, not per site: sign-in already takes the cloudId of the installing site (`src/atlassian-auth.js`). Not checked: whether the OAuth app's Distribution setting lets users from other sites consent.

## Work 11 December evening: weak GPS never blocks End trip (deployed v6.31.0, committed in 04c7808)

- **Found on the first real-phone test** (Nothing A015, Android 16, app rebuilt from 9eac7de and installed 20:27). Start trip on FV-22 passed. End trip was refused 3 times for `weak-gps`: the phone was indoors with no satellite fix, only a ±100 m network position. Android `Locations.fresh()` took the first reading ≤ ±100 m, about 1 s after it started listening, and never waited for GPS. So on Android, End trip only worked when the network position happened to be ±50 m or better.
- **Decision B** (decisions.md, 11 Dec): weak GPS is flagged, not refused. Code:
  - `visit-rules.js`: `weakEndFlag`, `hasAuditFlag`; `checkEndTrip` requires the flag instead of refusing; `weak-gps` remains only for a space without `auditFlagOptions.lowEndAccuracy`.
  - `trip-capture.js`: `tripFields` writes Audit Flags (existing flags kept by id); rollback restores them.
  - `spaces.js`: FV `auditFlagOptions`. The Jira option "Low GPS accuracy at End trip" exists; checked with JQL, which rejects unknown options.
  - Android `Locations.fresh(targetM)` + `FixPicker`: waits up to 30 s for the needed accuracy, then sends the best reading.
  - Page: passes `maxAccuracyM` to the app and shows "Reading GPS, up to 30 seconds…".
- **Checked:** `npm test` 570 pass; Android `testDebugUnitTest` 41 pass (5 new `FixPickerTest`); `lintDebug` 0 errors, 10 warnings (unchanged); `assembleDebug` ok; `git diff --check` clean.
- **Not checked:** emulator instrumentation tests. `connectedDebugAndroidTest` would also run on Harsha's connected phone. Live behaviour needs a deploy and the new APK.
- **Not done:** the browser trip client (`browser-trip-client.js` `fresh()`) still takes one `getCurrentPosition` reading. Browser technicians indoors get the flag even when GPS would have answered in time.
- **Live result (v6.31.0, 21:01):** End trip on FV-22 recorded with a ±42.6 m reading at 35 m; Complete visit passed at 21:07. The flag path and the 30 s wait were not exercised live, because the phone already had a good reading. Full record: `docs/acceptance/2026-12-11-android-phone.md`.
- **Jira test data changed with Harsha's go-ahead:** FV-19, FV-22 and FV-23 Site Address set to "Malnad Towers, G M Palaya, 14th Cross Rd, Byrasandra, C V Raman Nagar, Bengaluru 560093" (geocoded to 12.978800, 77.667000, the same as FV-20). Old addresses are in their history. FV-22 is now Visit Complete from the test.

## Verification 11 December (local tree, not deployed; committed in fa89e9a / 9eac7de)

Checked the post-v6.30.0 working tree (the 12 review fixes and the Forge request budget: `src/lib/request.js`, `withRequestBudget` around every resolver, web trigger, Rovo action and the validator (20 s); every Jira/Ola/Geoapify call bounded; at most one safe GET retry).
- Automated: `npm test` 562 pass; `npm run build` ok; `forge lint` 0 errors (known `app.rovo` warning); `git diff --check` clean. Android (JDK 21 from Homebrew, set `JAVA_HOME`): `testDebugUnitTest` 36 pass, `lintDebug` 10 warnings 0 errors, `assembleDebug` ok, `connectedDebugAndroidTest` 10 pass on emulator-5580 (Android 15).
- Live, development v6.30.0 (Chrome, read-only): technician page signed in, job list/round trip/En Route and In Progress cards render, every `/api/*` call 200, no console errors. Manager page loads (counts, regions, nearest technicians), no console errors. Rovo Dispatcher answers Brief me with live FV SLA data. Field Trip panel on FV-28 now shows a candidate with Ola road km/min, "on site at FV-20 · has FV-19 · 4 open". FV-20 journey: assigned 9 Dec, Start trip 10 Dec 23:07, End trip 11 Dec 00:09 at 36 m (inside 50 m), every trip stamp and Dispatched By / Technician Assigned At set. Start/End trip show the app as author (by design: handoff table, "Assignee, or the app").
- Fixed: the panel's "NEAREST" label (~56 px) was cut off by the 44 px label column; the panel now has its own 60 px column (`.rb-panel` in `RovoBoard.css`, `FieldTripPanel.js`); the widget is unchanged. Seen only after a deploy.
- Not checked: the local fixes live (they need a deploy), Let Rovo decide / Assign from the panel, a phone Start-to-End with camera and forms.

## Work completed 10 December: trip sharing (deployed in v6.30.0)

- Removed Stop sharing and manual release actions from the technician page. Healthy trip tracking has no separate sharing panel; failures, overdue updates and pending-operation recovery remain visible. The existing Start trip disclosure and automatic collection remain in place. Day end and sign-out are blocked while a trip is unfinished, including interrupted trips, so they cannot stop browser tracking. Android notification/sign-in text no longer suggests Stop sharing.
- Validation: `npm test` passed all 434 tests; `git diff --check` passed. The browser page regression exercises disclosure → automatic GPS watch → blocked day end/sign-out → End trip stops the watch. Recovery and observer controls are covered. Two pre-existing wrapper test fixtures were corrected (the error node id and missing browser Web Lock/GPS-watch adapters). Android copy changes have not been rebuilt or checked on a device in this session. No deployment, commit or push; existing unrelated working-tree changes were preserved.

## Work completed 10 December: manager assignment (deployed in v6.30.0)

From the "Manager Assignment Plan" PDF, measured against the app (decisions.md, 10 Dec "Manager assignment").
- **Field Trip panel on a visit** (`jira:issueContext` `field-trip-live-location`, now titled "Field Trip", resolver `manager-resolver`; `getLiveTrip` moved into it from the removed `live-trip-resolver`). Open/Assigned, for a viewer with Assign permission: up to 15 available technicians nearest first, each measured by Ola road (one request), with what they are doing, the visit waiting for them and their open visits; "nearest free"; **Let Rovo decide** for this one visit (run with `visitKey`, own latest-run key; prompt `Let Rovo decide run <id> for FV-x`); Assign with the trip re-check. Otherwise the live trip as before. Code: `loadVisitDispatch` / `decideFor` / `readSpace({ visitKey })` in `src/dispatch.js`, `visitDispatchAnswer` in `src/lib/rovo-decide.js`, `focusVisit` / `openVisitCounts` in `src/lib/dispatch-grid.js`, `static/hello-world/src/FieldTripPanel.js`.
- **Open visits** (Assigned + En Route + In Progress, from the committed read; null when that read was capped) on every Rovo brief candidate, the widget's Rovo picks and the panel. The app's order is unchanged (road distance).
- The widget's run logic moved to the shared hook `static/hello-world/src/useRovoRun.js` (no behaviour change intended).
- Rovo `assign-visit` now passes `notOnTrip: true` (it skipped the "technician started a trip" re-check the widget has).
- Dispatcher prompt: one-visit runs, weigh openVisits, say why when there are 0 picks (closes the "Picks for 0 visits" known issue once deployed).
- Validation: `npm test` 444 pass; `npm run build` ok; `forge lint` 0 errors (the known `app.rovo` warning); scopes unchanged (minor version, no reinstall); `git diff --check` clean. Not checked live: whether `view.refresh()` refreshes the issue view from a context panel; the panel's layout at the panel's width.
- **Reassign technician (from a side session, 10 Dec):** Jira (live): transition **71** Assigned → Assigned in "FV: Field Visit Workflow" **v14**, a copy of 11 (screen 12950, Assignee + Visit Region required, Dispatched By post function). Code (shipped in `v6.30.0`, uncommitted in git): `planAssign` runs the transition to Assigned for an Assigned visit and falls back to PUT /assignee only when a workflow has none; `assignContext` reads transitions for Assigned visits too. So reassigning from the manager page, the widget, the Field Trip panel and Rovo all run 71. Docs: decisions.md "Assigning is a transition, never just a field"; fv-handoff.md transition table. Include both sessions' changes in the pre-deploy diff review. `npm test`: 445 pass with both.
- **Jira config, 10 Dec:** the **Unassigned visits** queue (1204) now has a **Visit Region** column (customfield_13684, last), added with Harsha's go-ahead ("Queue column only"); its JQL and Time to dispatch sort are unchanged. The five disabled FV automation flows were **not** deleted (Harsha chose the queue column only). The Field Technician role waits for Harsha's list of members. State read before the change: FV's permission scheme 10850 ("… Scheme for Space FV", FV only) grants Assignable User to roles 10419 (atlassian-member-role, no actors), 10003 (addons), 10005 (Service Desk Team, empty), 10002 (Administrators: Harsha). `/user/assignable/search?project=FV` returns 1 person (Harsha), not 843. No Field Technician role exists. Unassigned visits queue (1204, desk 601) columns were: key, summary, 13636, 13640, reporter, status, created, 13668. The five FV flows are all disabled, owned by Harsha, updated 3 Dec: Attach on-site checklist to new visits; Audit field changed by a person; Compute travel time at End trip; Reassigned during an active visit; Record visit completion and on-site time.

## Known issues

- **Android vs website order difference, investigated 11 Dec (no app change or deploy):** `docs/acceptance/2026-12-11-client-order-difference.md` records controlled probes against downloaded live HTML and the local page. Open clients retain their selected order after another client changes the shared preference, even on normal Refresh (live and local). The deployed page still reproduces the older-response/GPS order-selection race through browser and Android bridge transports; the same fixture passes with the local fix. Harsha's specific mismatch remains unclassified pending selected modes, first issue keys and account confirmation. No Android device/emulator was connected; the installed APK/cache and actual two screens were not compared. Distance plans may also differ because each client supplies its own planning origin.

- **Technician clients/API audit, 10 Dec (no application changes or deploy):** `docs/acceptance/2026-12-10-technician-review.md` records configuration, button acceptance gaps and 12 findings. Controlled probes reproduce stale order/sheet responses, a transition by the previous technician despite a fresh reassignment read, OAuth 429 deleting tokens, interrupted-trip API exits, full 240-pair/6-call matrices for 15-job Priority/SLA loads, and ~1.2 s local CPU for a 12-job traffic-aware plan. Android serializes API/GPS/uploads on one worker and loads its cached HTML only after a network failure. Evidence: 445 Node tests pass; Custom UI build succeeds; Forge lint 0 errors/1 existing Rovo warning; Android debug build/lint and 9 JVM tests pass (17 lint warnings). No device/emulator was connected; real Start-to-End/camera/forms acceptance and live latency percentiles remain unverified. Reproduction script/results are in `docs/acceptance/technician-review-2026-12-10/`. Existing unrelated changes were preserved.

- **Best trip / Round trip switch race (checked 10 Dec)**: while a new distance selection waits for planning GPS, an older `/api/jobs` reply can overwrite `state.order`; the pending reload then requests the old order again. Reproduced deterministically against the actual page script. Invalidating older replies at selection time prevents the reproduction in a temporary diagnostic probe; application code is unchanged. Ordinary live browser switching with Home worked in both directions (FV-21 stays first because it is En Route). The mode also changes before recalculation finishes, with no loading indicator. No deployment performed.
- `visit:active:<projectId>:<accountId>` KVS keys are pruned only on End trip; Cancel from En Route and refused starts leave them, and `findCurrentTrip` reads each sequentially.
- Dispatcher prompt needs a "nobody available" line (it answered "Picks for 0 visits… 16 more visits were not included").
- A technician on duty with a stale position counts as not available; positions of any age once counted as live (fixed 8 Dec in the manager page; check other readers).
- Manager page: up to 3 Ola rounds per load (72 → 133 pairs on the 200-technician harness), no leg cache in that path, reload after every assignment; oldest rows can still show "~" estimates; "not reporting" notice should fold into the team count.
- Saved locations: not yet confirmed on a real phone that asApp can read another user's property (KVS copy covers a refusal).
- Forge CLI 14.1 rejects `app.rovo` in the manifest; it is required with `rovo:mcp` from **5 Jan 2027**. Upgrade the CLI, then uncomment the values waiting in `manifest.yml`.
- Gemini's 7 Dec live run left permanent Audit Flags on FV-1, FV-6, FV-10 (FV-10's "Trip data edited outside app" is false).
- Trip sheet / Decision 8 copy (`"It is not tracked"` and day-toggle location copy) is resolved in the uncommitted working tree (`src/technician-page.js`), pending deploy.
- Deferred post-visit cleanups (recorded in `docs/acceptance/2026-12-09-android-wrapper.md`): cap `browser-trip-client.js` 10,000-point `localStorage` queue (~500 points); remove dual legacy `startTracking`/`sendPoints`/`checkArrival` paths in `src/technician-page.js`; simplify `mobiletripissue:*:lock` and 15 s Realtime publish churn; move `sequence` out of AES-GCM `SecureStore` and decouple `Locations.fresh()` from `NativeController.worker`; cross-device laptop-start to phone-end handoff; Rovo technician availability.

## Not tested live yet

- **Field Trip panel (6.30.0), checked live on FV-28:** it renders in the issue's right column ("Field Trip"), shows region and waiting time, and with nobody on duty says "Nobody on duty with a recent position." with Let Rovo decide disabled. Not yet seen live: candidates with road km and open visits, Let Rovo decide for one visit, Assign (transition 11 or 71) from the panel, an En Route visit showing the trip. Needs a technician on duty (Start my day in the technician app). Note: the panel's frame grows to its content a moment after it opens.

- Manager page Assign (transition 11 with Visit Region).
- Rovo design §9 tests 2–5 (candidates vs page, assign-visit with confirmation, Rovo turned off, Auditor sees the MCP tools); asUser inside actions; whether Rovo confirms UPDATE actions.

## Parked work from other agents (not reviewed, not deployed)

All in `../codex-pending/` (outside the repo, so `forge deploy` never ships it). Each folder has a README with what it is and how to apply.

- `technician-journeys/` — Codex rewrite of the technician page (7 Dec), made when only a design was asked for.
- `visit-timeline-2026-12-07/` — Codex Module 3 stamps from history (7 Dec).
- `gemini-2026-12-07/` — Gemini's 25-file change; review in `docs/project/gemini-review-2026-12-07.md`, blocked on D1–D4.
- `codex-simplify-2026-12-08/` — Codex simplification of job-order.js, route.js, technician-app.js.

Harsha decides whether any of it goes in.

## Test tickets

- FV-10: end-to-end ticket (Nilgiri's, HAL Old Airport Road 560017).
- FV-11..FV-15: real Bengaluru shops, assigned to Harsha (7 Dec).
- FV-19..FV-28: created unassigned 8 Dec; FV-21 and FV-27 have no Site Coordinates (no exact geocode, by rule).
- FV-1, FV-2: old test tickets, can be deleted once acceptance passes.
- DIST: the older demo space (10 tickets).
