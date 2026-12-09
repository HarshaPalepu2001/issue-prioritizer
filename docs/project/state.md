# Current state

Last updated: 9 Dec 2026, ~19:40 IST. **Update this file whenever you deploy, commit, or finish/abandon a piece of work.** It is the first thing the next person or agent reads to know where things stand.

## What is live

- **development** environment, installed on mgtechdemo (Jira): **v6.27.0**, deployed 9 Dec ~15:25 IST. It contains everything in the working tree except the Android docs.
- No staging or production deploys exist.

## Git

- Branch `Field-Trip`, not pushed since 8 Dec. `f81088a` = exactly the code deployed as **6.27.0** (375 tests pass on it alone). It was rebuilt from the copy Codex took at 19:38 IST, before its Android edits. The commit after it adds these docs.
- **Uncommitted = new work, not live**: everything `git status` shows (Android wrapper: `android/`, `src/mobile-*.js`, `src/live-trip.js`, `LiveTrip.js`, and edits to `manifest.yml`, `technician-app.js`, `technician-page.js`, `sessions.js`, `dispatch.js`, …), started by Codex on 9 Dec from ~19:40 IST. `git diff f81088a` shows exactly what would change on the next deploy.
- `.impeccable/` (design tool output, previews) is untracked on purpose.

## Built and live (by area)

- **Technician web app** (web trigger `technician-app`): sign-in, job list cache, job orders (Distance: Best trip / Round trip; SLA, Priority, Urgency, Due date), saved locations, Start trip / End trip capture with the 50 m rule, transition screens with photos and Jira forms, Navigate, on-duty toggle, service worker, speed fixes (8 Dec).
- **Workflow validator** "Field Trip visit check" on FV transitions 21/31/41/51.
- **Issue-event trigger**: job cache, Site Coordinates geocoding, Technician Assigned At / Dispatched By, assignee restore.
- **Manager page** `field-trip-manager` (Apps → Field Trip): the proposed-plan distance grid; Brief me / Ask Dispatcher buttons (shown only when Rovo is enabled).
- **Rovo**: agent `field-trip-dispatcher`, 8 actions, `rovo:mcp` `field-trip-mcp` (read actions only).
- **Let Rovo decide** widget `field-trip-rovo-board` (jira:dashboardGadget). Works on a dashboard ("Field Trip (test)", id 10474). The FV Summary page's Add widget does not list Forge gadgets, so the spec's intended home fails.

## In progress / not built

- **Android wrapper**: `docs/superpowers/specs/2026-12-09-android-wrapper-design.md` and `plans/2026-12-09-android-wrapper.md` (written 9 Dec evening; implementation started with `src/lib/mobile-trips.js`). Android SDK tools are in `../.android-tools/`.
- **Handoff modules not built**: audit flags (Module 4) as designed, issue panel and glance (Module 5), Proof Submitted At write at Complete visit, forensic retention, admin page for spaces, dropping the Field Technician field from code (`trip-capture.js`, `visit-rules.js` still read it).
- **Multi-site install** (Codegeist blocker): ids hard-wired in `src/spaces.js`; needs per-site config and its own OAuth client + map keys.

## Known issues

- `visit:active:<projectId>:<accountId>` KVS keys are pruned only on End trip; Cancel from En Route and refused starts leave them, and `findCurrentTrip` reads each sequentially.
- Dispatcher prompt needs a "nobody available" line (it answered "Picks for 0 visits… 16 more visits were not included").
- A technician on duty with a stale position counts as not available; positions of any age once counted as live (fixed 8 Dec in the manager page; check other readers).
- Manager page: up to 3 Ola rounds per load (72 → 133 pairs on the 200-technician harness), no leg cache in that path, reload after every assignment; oldest rows can still show "~" estimates; "not reporting" notice should fold into the team count.
- Saved locations: not yet confirmed on a real phone that asApp can read another user's property (KVS copy covers a refusal).
- Forge CLI 14.1 rejects `app.rovo` in the manifest; it is required with `rovo:mcp` from **5 Jan 2027**. Upgrade the CLI, then uncomment the values waiting in `manifest.yml`.
- Gemini's 7 Dec live run left permanent Audit Flags on FV-1, FV-6, FV-10 (FV-10's "Trip data edited outside app" is false).
- Trip sheet text "It is not tracked" contradicts the En Route live-location decision.

## Not tested live yet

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
