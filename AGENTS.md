# Field Trip — instructions for any coding agent (Codex, Claude, …)

This file is the entry point for every agent working in this repository. `CLAUDE.md` imports it, so all agents read the same rules. Keep it short: details live in `docs/project/`.

## What this is

**Field Trip** is a Forge app (this repo, historically named `issue-prioritizer`) that turns a Jira Service Management space into a field service operation, aimed at competing with Salesforce Field Service and ServiceNow FSM. The main space is **Field Visits (FV)** on `mgtechdemo.atlassian.net`. Every field visit must be auditable: who went, when they were assigned, started, arrived, completed, submitted proof, closed, and what the customer said.

Parts, all in this one app:
- **Technician web app**: a phone page served by the `technician-app` web trigger (Sign in with Atlassian, job list and route orders, Start/End trip with GPS, transition screens, photos, Jira forms).
- **Workflow validator** "Field Trip visit check" on FV transitions 21/31/41/51; **issue-event trigger** (job cache, geocoding, assignment stamps, assignee lock).
- **Manager page** (Apps → Field Trip), **Rovo** Dispatcher agent + actions + MCP, **Let Rovo decide** widget.
- **Android wrapper**: designed, implementation starting (`docs/superpowers/`).

The product owner is **Harsha**. He decides; agents propose.

## Read before working

1. `docs/project/state.md` — what is live, what is committed, what is in progress, known issues. **Read first.**
2. `docs/project/decisions.md` — every product decision with Harsha's words. **It overrides `fv-handoff.md` where they differ.**
3. `docs/project/fv-handoff.md` — the FV space's Jira configuration (ids of fields, statuses, transitions, screens, queues, SLAs) and the original module spec.
4. `docs/project/reference.md` — site and app ids, env vars, code map, commands, lessons learned.
5. As needed: `PRODUCT.md` and `DESIGN.md` (UI), `docs/project/manager-screen-design.md`, `docs/superpowers/specs|plans/`, `docs/project/gemini-review-2026-12-07.md`.

## Hard rules

- **No Jira automation and no third-party apps** (ScriptRunner etc.). Only native Jira config, this Forge app, its web page, and Rovo.
- **App-written fields hold facts only**, never predictions (no ETA / expected times). Field names say exactly what they measure.
- **Never trade accuracy or freshness for fewer API calls.** Remove waste (cache what cannot change); never skip fresh reads, approximate, or add "moved less than X" thresholds.
- **Nothing space-specific in code.** Ids live in `src/spaces.js` (per-space config keyed by project id). The web app knows no Jira projects.
- **Rovo is the brain, Forge the engine.** Rovo only on the manager screen, for decisions and answers. Never in a technician action or a workflow rule. Rovo changes go through the same Forge actions with Jira's checks.
- **The web app mirrors Jira's transition screens** (fields, photos, forms read from Jira) and passes Jira's error text through.
- **Live location only while En Route** (Start trip → End trip). No all-day tracking.
- **Customer location comes from the typed address only** (no DIGIPIN, Mappls, OSRM). End trip only within 50 m of Site Coordinates. Start trip from anywhere.
- **Each job order sorts by its own measure only**; never blend measures.
- **Minimal UI**: show a lot, say little. Atlassian Design System vocabulary.
- **Engineering bar**: simple, scalable, fail closed; think about edge cases, load, and time/space cost; state per-call API and storage cost when proposing a design; tests for boundaries, clock skew, reassignment, missing data, an unconfigured space.
- **When the docs conflict with the code or with Harsha, ask Harsha.** Ask before re-proposing anything `decisions.md` says was ruled out.

## Working agreements

- **Deploy only when Harsha says so** in the current conversation ("yes, deploy"), and only to `development` unless told otherwise.
- **Before every deploy**, run `git status` / `git diff` and look for changes you did not make in this session. Several agents (Claude, Codex, Gemini) have worked in this same tree, and `forge deploy` ships the whole tree. If anything is not yours, stop and ask Harsha. Unreviewed work from another agent is parked in `../codex-pending/<name>/` with a README, never left in `src/` or `test/`.
- **Commits**: branch `Field-Trip`, remote `fork` (github.com/HarshaPalepu2001/issue-prioritizer). Never push to `origin`. Commit or push only when Harsha asks. Clean, planned commits. **No AI attribution of any kind** (no Co-Authored-By, no "Generated with").
- **Keep the docs true.** When Harsha decides something, add it to `docs/project/decisions.md` (date, his words) in the same change. After a deploy, commit or finished piece of work, update `docs/project/state.md`. A decision that lives only in a chat is lost to the next agent.
- **Talk to Harsha plainly**: short sentences, say what you checked and what you didn't, and end with the one decision you need from him, if any.

## Stack and commands

- Plain ES modules on the Forge Node runtime; `@forge/api`, `@forge/kvs`, `@forge/realtime`, `@forge/resolver`. Pure logic in `src/lib/` (no Forge imports), tested with `node --test` in `test/`.
- The technician page is a single self-contained HTML string (`src/technician-page.js`): strict CSP, inline script/style only, no external assets, Jira text inserted with `textContent`.
- `static/hello-world/` is one **Custom UI** React bundle (queue page, manager page, widget). It is not UI Kit.
- `npm test` before any deploy; `forge lint` after any manifest change; deploy with `npm run deploy` (builds Custom UI first); never `--no-verify`.
- Forge CLI: always `--non-interactive` for `deploy`, `install`, `environments`. After a scope or egress change: deploy, then `forge install --non-interactive --upgrade --site mgtechdemo.atlassian.net --product jira --environment development`. Batch scope changes (each is a major version).
- Jira calls: as the technician (their 3LO token, `src/user-jira.js`) for anything they do, so Jira's history shows them; `asApp()` only for app-owned fields and reads, with explicit permission checks when acting for a user.
- Logs: `forge logs -e development --since 15m`. Never log coordinates or secrets.
