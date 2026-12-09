# "Let Rovo decide" widget: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Field Trip widget on the FV space Summary page. A manager clicks **Let Rovo decide**, the Field Trip Dispatcher ranks up to 15 available technicians for each unassigned visit, and its picks appear in the widget: top 5, then Next 5. The manager assigns with one click, and the app re-checks first that the technician is not on a trip.

**Architecture:**
- The widget is a Forge `jira:dashboardGadget` served by the existing Custom UI bundle and the existing `manager-resolver`.
- The button creates a "run" in Forge KVS and opens the Dispatcher (`rovo.open`) with the run id.
- Rovo calls `get-dispatch-brief`, which returns visits, the available pool and Ola road distances. It then calls `put-rovo-picks` once per visit.
- The app checks each pick against the brief, saves it with the run, and pushes it to the widget with Forge Realtime (`publishGlobal` and `subscribeGlobal`, with a signed token per manager).

**Tech stack:** Forge (Node 24, `@forge/api`, `@forge/kvs`, `@forge/realtime`), Custom UI React 16 with `@forge/bridge` 7.4 (it already ships `realtime`), Rovo `rovo:agent` and `action` modules, and node:test for the pure logic.

**Spec:** `docs/superpowers/specs/2026-12-09-rovo-decides-widget-design.md`. Read it first.

## Global constraints

- No Jira automation and no third-party apps (CLAUDE.md).
- Every Jira read and the assignment run as the manager (`asUser`). The person asking always comes from the action's `context.accountId`, never from an input.
- No coordinates in action answers, Realtime payloads, the widget or logs (`src/lib/rovo-answers.js` `withoutPlaces` rule).
- Rovo's picks live only in KVS (`rovorun:<runId>`, TTL 60 minutes). Nothing is ever written to a Jira field.
- "Available" means on duty with a fresh position (`withFreshPositions`) and not on the way: a state with `kind === 'road'` is excluded. On site (`kind === 'site'`) is included and marked.
- Per visit: up to **15** candidates, every one measured by Ola road (no estimates kept to save calls, Harsha's "reliability over cost" rule). At most **20** visits per run, oldest first; the rest are counted as `more`.
- The widget shows **5** picks at a time. Rovo's reason is capped at **120** characters.
- Refusal message when the technician started a trip: `<Name> just started a trip to <KEY>. Pick another.`
- Do not commit or deploy without Harsha's yes. The working tree holds other uncommitted work, and `forge deploy` ships all of it. So until Harsha says otherwise, skip the "Commit" steps, and Task 1 and Task 7 stop at the deploy for his go-ahead.
- Out of scope for this plan: the spec's phase 2, Needs attention. It gets its own plan after this one ships.

## Review focus

1. **Rovo sends malformed picks** (not JSON, an unknown accountId, someone outside that visit's pool, duplicates, more than 15). The app drops what is invalid. If nothing valid is left, it returns `{ ok: false, error }` that tells Rovo what to fix, so Rovo can retry. Tested in Task 2.
2. **A run id that is not the caller's, or has expired.** Both actions refuse with "This run isn't yours or has expired. Click Let Rovo decide again." Tested in Task 3.
3. **A technician starts a trip between Rovo's pick and Assign.** Assign refuses with the exact message above and nothing changes. Tested in Task 4.
4. **The widget misses a push** (tab hidden, opened late). On becoming visible again it reads the run's saved picks through `getRovoRun`. Tested in Task 6, manually.
5. **Nothing to decide** (no unassigned visits, or nobody available). The brief says so (`visits: []` or empty `candidates` with `noneAvailable: true`). The widget disables the button when there are no visits and shows "Nobody available" on a row. Tested in Task 2 and Task 6.

---

### Task 1: Spike on mgtechdemo: widget on Summary, Rovo opens, Realtime arrives (throwaway; gate)

The spec's riskiest assumptions are tested before anything else is built.

**Files (throwaway, deleted at the end of this task):**
- Modify: `manifest.yml` (a gadget `field-trip-spike-gadget` using resource `main` and resolver `manager-resolver`; an action `spike-echo`, verb `TRIGGER`, input `note`, on `rovo:agent` `field-trip-dispatcher`)
- Modify: `static/hello-world/src/index.js` (module key `field-trip-spike-gadget` renders a 30-line `Spike` component)
- Create: `src/spike.js` (the `spike-echo` handler: `publishGlobal('fieldtrip-spike', { note, at })`)
- Modify: `package.json` (`npm install @forge/realtime`)

- [ ] **Step 1:** Build the three pieces. The `Spike` component:
  - shows its `view.getContext()` JSON, so we can see whether the Summary page passes the project;
  - has a button that calls `rovo.open({ type: 'forge', agentKey: 'field-trip-dispatcher', agentName: 'Field Trip Dispatcher', prompt: 'Call spike-echo with note hello' })`;
  - subscribes with `realtime.subscribeGlobal('fieldtrip-spike', cb)` and lists every payload it receives.
- [ ] **Step 2:** `npm run build`. Expected: build succeeds.
- [ ] **Step 3: Gate.** Ask Harsha to approve `npm run deploy` (development), after checking `git status` and `../codex-pending/` for foreign changes, per the "Other agents' changes wait for review" rule. Deploy only on his yes.
- [ ] **Step 4:** On mgtechdemo, check these four things and write the results into the spec's "Test first" section:
  1. FV → Summary → Custom view → Add widget lists the gadget, and it renders.
  2. The context JSON, including whether a project id is present.
  3. The Rovo panel opens and Rovo calls spike-echo: does it ask for confirmation of a `TRIGGER` action? Try 5 times.
  4. The payload appears in the widget within about 2 s.
- [ ] **Step 5:** Decide using the spec's fallbacks.
  - If (1) fails, Tasks 5–6 target `jiraServiceManagement:queuePage` instead of a gadget.
  - If Rovo confirms every `TRIGGER` call, Task 3 changes `put-rovo-picks` to one call for all visits (input `picksByVisit`, JSON keyed by visit key).
  - If (2) gives a project id, Task 6 uses it; otherwise Task 6 uses gadget configuration.
- [ ] **Step 6:** Remove the spike module, action, file and component, keeping `@forge/realtime`.

### Task 2: Pure logic: available pool, brief and picks checking

**Files:**
- Create: `src/lib/rovo-decide.js` (no Forge imports; imports `PLAN_SETTINGS` from `./dispatch-grid.js`)
- Test: `test/rovo-decide.test.js`

**Interfaces (produces):**
- `DECIDE_SETTINGS = { candidates: 15, visitsPerRun: 20, shownPerPage: 5, reasonMax: 120 }`
- `availablePool(technicians, states) -> technicians`: drops anyone whose `states.get(accountId)?.kind === 'road'`.
- `decidePlanSettings = { ...PLAN_SETTINGS, shown: 15, onRow: 15 }`: passed as `buildPlan({ ..., plan })` and `roadPairs(..., { onRow: 15, limit: 20 })`, so all 15 are measured by road.
- `briefAnswer({ space, plan, now, more }) -> { space, measuredAt, visits: [{ key, summary, region, waitingMinutes, slaClocks, candidates: [{ accountId, name, roadKm, roadMinutes, measuredBy, now, alreadyWaitingForThem }], noneAvailable }], more }`. It takes `plan.waiting` (unassigned only), the first 20 visits, and maps `options` the way `candidatesAnswer` does: the same `stateText`, and `measuredBy` of `'Ola Maps road route, asked just now'` or `'road estimate'`.
- `parsePicks(text) -> { picks: [{ accountId, reason }] } | { error }`: `text` is a JSON array.
- `acceptPicks(picks, briefVisit) -> { accepted: [{ rank, accountId, name, roadKm, roadMinutes, measuredBy, now, alreadyWaitingForThem, reason }], dropped: number }`. Numbers come from `briefVisit.candidates`, never from Rovo.

- [ ] **Step 1: Write the failing tests** in `test/rovo-decide.test.js`, reusing the grid fixture shape from `test/rovo-answers.test.js`:
  - `availablePool drops technicians on the way and keeps those on site`: three techs with states `road`, `site` and none, expect 2 kept.
  - `briefAnswer lists unassigned visits oldest first, 15 candidates at most, 20 visits at most, no positions`: 22 waiting rows with 17 options each, expect `visits.length === 20`, `more === 2`, `candidates.length === 15`, and JSON not matching `/latitude|longitude/`.
  - `briefAnswer marks a visit with nobody available`: options `[]`, expect `noneAvailable === true`.
  - `parsePicks reads a JSON array and refuses anything else`: valid array gives 2 picks; `'Meena, Ravi'` gives an `error` matching `/JSON array/`; `'{}'` gives an `error`.
  - `acceptPicks keeps only the visit's candidates, in Rovo's order, with the app's numbers`: picks `[asha, ghost, meena, asha]` against candidates `[meena, asha]`, expect accepted `['acc-asha','acc-meena']`, ranks `[1,2]`, `dropped === 2`, and `roadKm` from the candidate even when Rovo's reason quotes another number.
  - `acceptPicks caps at 15 picks and 120-character reasons`.
- [ ] **Step 2:** `node --test test/rovo-decide.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement the exports above in `src/lib/rovo-decide.js`. Import `stateText` from `./rovo-answers.js`. `parsePicks` error text: `Send picks as a JSON array: [{"accountId":"…","reason":"…"}], best first.`
- [ ] **Step 4:** `node --test "test/*.test.js"`. Expected: all pass.
- [ ] **Step 5: Commit** (only once allowed): `git add src/lib/rovo-decide.js test/rovo-decide.test.js && git commit -m "Rovo decide: available pool, brief and pick checks"`

### Task 3: Runs, the brief loader and the two Rovo actions

**Files:**
- Create: `src/rovo-runs.js` (KVS and Realtime)
- Modify: `src/dispatch.js`:
  - extract the reads shared with `loadDispatchGrid` into `readSpace(space)`, which returns `{ waitingRows, assignedRows, active, statuses, measurable, states, people }`;
  - add `loadDecideBrief(spaceId)`;
  - `loadDispatchGrid` keeps its behaviour, and its tests stay green.
- Modify: `src/rovo-actions.js` (add `rovoDispatchBrief` and `rovoPutPicks`)
- Modify: `manifest.yml` (actions `get-dispatch-brief` GET and `put-rovo-picks` TRIGGER, or the Task 1 fallback; functions `rovo-brief-fn` and `rovo-picks-fn`, both keys ≤ 23 chars; add both to the agent's `actions`)
- Test: `test/rovo-runs.test.js` (the pure parts: run id format and ownership check)

**Interfaces:**
- Consumes: Task 2's `availablePool`, `decidePlanSettings`, `briefAnswer`, `parsePicks`, `acceptPicks`.
- Produces:
  - Pure helpers, exported for tests: `newRunId() -> string` and `ownsRun(run, accountId) -> boolean` (false for a null run).
  - `createRun({ accountId, spaceId }) -> { runId }`: id `/^r-[a-z0-9]{12}$/`, KVS `rovorun:<runId>` = `{ owner, spaceId, createdAt, brief: null, picks: {} }`, TTL 60 minutes.
  - `getRun(runId, accountId) -> run | null`: null when it is missing or the owner differs.
  - `saveBrief(runId, brief)` and `savePicks(runId, visitKey, accepted)`. The latter publishes `{ runId, visitKey, picks: accepted }` with `publishGlobal(channelFor(owner), payload, { token })`.
  - `channelFor(accountId) = 'fieldtrip-rovo-' + accountId`.
  - `subscribeToken(accountId) -> { token, expiresAt }`: `signRealtimeToken(channelFor(accountId), { accountId }, ['subscribe'])`.
  - `loadDecideBrief(spaceId) -> brief` (the `briefAnswer` shape): the grid's reads, then `availablePool`, then `buildPlan` with `decidePlanSettings`, measured by road for the first 20 visits.
  - Action `get-dispatch-brief`, input `runId` (string, required): `getRun`, then `loadDecideBrief(run.spaceId)`, `saveBrief`, and returns the brief.
  - Action `put-rovo-picks`, inputs `runId`, `issueKey` and `picks` (string, a JSON array): `getRun`, then `parsePicks`, then `acceptPicks` against `run.brief`'s visit, then `savePicks`. It returns `{ ok: true, shown: n, dropped }` or `{ ok: false, error }`.
  - Refusal for a missing or foreign run: `This run isn't yours or has expired. Click Let Rovo decide again.`

- [ ] **Step 1: Write the failing tests** `newRunId matches r- and 12 lowercase characters` and `ownsRun is false for another account or a missing run`. These test pure helpers exported from `src/rovo-runs.js` behind the Forge calls.
- [ ] **Step 2:** `node --test test/rovo-runs.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement `src/rovo-runs.js`, the `readSpace` extraction, `loadDecideBrief`, and the two handlers, wrapped in the existing `answer(...)` helper in `src/rovo-actions.js`.
- [ ] **Step 4:** `node --test "test/*.test.js"`. Expected: all pass, `dispatch-grid` and `rovo-answers` included.
- [ ] **Step 5:** Parse the manifest (`node -e` with `yaml`, as before). Expected: both actions are listed under `rovo:agent` `actions`, and both functions exist.
- [ ] **Step 6: Commit** (only once allowed).

### Task 4: Assign re-checks that the technician is not on a trip

**Files:**
- Modify: `src/dispatch.js` (`changedSince` gains `notOnTrip`; `assignVisit` options gain `notOnTrip = false`)
- Modify: `src/index.js` (the `assignVisit` resolver passes `notOnTrip: req.payload?.notOnTrip === true`)
- Test: `test/dispatch-grid.test.js`, or a new pure helper `tripRefusal(issueKey, hit)` in `src/lib/dispatch-grid.js` with its test

**Interfaces (produces):**
- `tripRefusal(name, otherKey) -> string`, which returns exactly `${name} just started a trip to ${otherKey}. Pick another.`
- `assignVisit(issueKey, accountId, values, region, { expectedAssignee, fromPlan, notOnTrip })`.
- With `notOnTrip`, before the write: search `project = <id> AND status = <enRoute> AND assignee = "<accountId>"` (maxResults 1, as the viewer). On a hit, return `{ ok: false, error: tripRefusal(...) }`.

- [ ] **Step 1:** Write the failing test `tripRefusal names the technician and the visit`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement it. Run the En Route search in the same `Promise.all` as the existing reads in `changedSince`.
- [ ] **Step 4:** `node --test "test/*.test.js"`. Expected: all pass.
- [ ] **Step 5: Commit** (only once allowed).

### Task 5: Dispatcher instructions, retiring the chat-table action, widget resolvers

**Files:**
- Modify: `rovo/dispatcher-prompt.md`:
  - replace the "Suggest 3 technicians…" bullets added on 9 Dec with a **Decide run** section;
  - in `manifest.yml`, restore the 8 Dec conversation starters exactly: "What needs me now?", "Who should take the visit that has waited longest?", "A technician is off sick. Who takes their visits?", "Are we short of technicians anywhere?", "How did we do in the last 7 days?". A decide run starts only from the widget, because it needs a run id.
- Modify: `manifest.yml`, `src/rovo-actions.js`, `src/lib/rovo-answers.js`, `test/rovo-answers.test.js`: remove `get-empty-visit-suggestions`, `rovo-suggest-fn`, `suggestionsAnswer` and its test.
- Modify: `src/index.js`: `managerResolver` defines `startRovoRun` and `getRovoRun`.

**Interfaces (produces, for Task 6):**
- `invoke('startRovoRun', { spaceId }) -> { success, runId, prompt, token, expiresAt, channel }`, where `prompt = 'Let Rovo decide run <runId>'`.
- `invoke('getRovoRun', { runId }) -> { success, picks: { [visitKey]: accepted[] }, briefAt }`.

The Decide run section of the prompt must say all of the following:
- When the message is "Let Rovo decide run <id>", call get-dispatch-brief with that runId.
- For every visit, rank its candidates, best first, up to 15, weighing:
  1. SLA clocks at risk first;
  2. then road minutes;
  3. free before on site;
  4. someone with a visit already waiting for them (alreadyWaitingForThem) last;
  5. nobody first-choice for two visits where another good option exists;
  6. same region as a tie-break.
- Call put-rovo-picks once per visit, oldest first. Pass picks as a JSON array of `{"accountId","reason"}`, with a reason of at most 120 characters that names the deciding fact.
- If put-rovo-picks answers ok: false, fix and resend that visit once.
- Skip visits with noneAvailable.
- Then write one line: "Picks for N visits are on your board." Ask nothing and assign nothing in a decide run.

- [ ] **Step 1:** Make the removals. `node --test "test/*.test.js"`. Expected: all pass, with one test fewer than before.
- [ ] **Step 2:** Write the prompt section and the two resolvers. `startRovoRun` checks the space with `dispatchSpaces()` and refuses a space where the viewer can't dispatch.
- [ ] **Step 3:** Parse the manifest. Expected: no `get-empty-visit-suggestions` anywhere (`grep -rn empty-visit src rovo manifest.yml` prints nothing).
- [ ] **Step 4: Commit** (only once allowed).

### Task 6: The widget

**Files:**
- Modify: `manifest.yml`: `jira:dashboardGadget` key `field-trip-rovo-board`, title `Field Trip: Let Rovo decide`, description, a `thumbnail` URL (Atlassian's icon URL as in the docs example until there is our own), resource `main`, resolver `manager-resolver`, and `edit` with resource `main`. Or the Task 1 fallback.
- Create: `static/hello-world/src/RovoBoard.js` and `RovoBoard.css`
- Modify: `static/hello-world/src/index.js` (module key `field-trip-rovo-board` renders `RovoBoard`; the edit entry point renders the space chooser)

**Interfaces:**
- Consumes: `getDispatchGrid` (existing: `plan.waiting` rows give the app pick and the grid), `startRovoRun`, `getRovoRun`, `assignVisit` with `{ expectedAssignee: null, notOnTrip: true }`, `realtime.subscribeGlobal(channel, cb, { token })`, `rovo.open`, `rovo.isEnabled`.

Behaviour:
- **Space:** the project from the gadget context if Task 1 found one, else `gadgetConfiguration.spaceId` (edit view: a select of `grid.spaces`), else the first space.
- **Rows:** one per unassigned visit, as in the spec sketch. The app pick comes from `row.suggested`, and the grid from `row.options` (km, min, state).
- **Let Rovo decide:**
  - disabled when there are no rows or `rovo.isEnabled()` is false;
  - on click, `startRovoRun`, then subscribe, then `rovo.open({ type: 'forge', agentKey: 'field-trip-dispatcher', agentName: 'Field Trip Dispatcher', prompt })`;
  - every row shows "Rovo deciding…" until its picks arrive.
- **Picks:** for each visit, the first 5, each with name, km, min, state, reason and **Assign**. **Next 5** moves the page (wrapping round to 1–5); it is hidden when there are 5 or fewer picks.
- **Catch-up:** on `visibilitychange` to visible, while a run is under an hour old, call `getRovoRun` and merge. No timers.
- **Assign:** on `ok`, reload the grid. On error, show the message under that row and keep the picks.
- **Copy:** "Show a lot, say little" (Harsha). Reuse the `Manager.css` tokens; reuse `Avatar`, `kmText` and `travelWords` by exporting them from `Manager.js` or moving them to `static/hello-world/src/shared.js`.

- [ ] **Step 1:** `npm run build`. Expected: success.
- [ ] **Step 2:** Local preview with `rovo`, `invoke` and `realtime` mocked: the scratchpad harness pattern from `manager-rovo-preview`, rebuilt if it is gone. Check these states, with screenshots:
  - no visits (button disabled);
  - 3 visits deciding;
  - picks arrived;
  - Next 5;
  - Assign refused with the trip message;
  - a row with "Nobody available".
- [ ] **Step 3: Commit** (only once allowed).

### Task 7: Deploy and acceptance on mgtechdemo (gate)

- [ ] **Step 1:** `node --test "test/*.test.js"` and `npm run build`. Expected: all pass, build succeeds.
- [ ] **Step 2: Gate.** Check foreign changes (`git status`, `../codex-pending/`), list what the deploy would ship, and ask Harsha. Run `npm run deploy` only on his yes.
- [ ] **Step 3:** On FV → Summary → Custom view, add the widget. With at least 3 unassigned test visits and 2 technicians logged in on the technician app (one of them En Route on another visit), check:
  1. The En Route technician never appears in Rovo's picks.
  2. Picks fill in visit by visit; Rovo's panel ends with "Picks for N visits are on your board."
  3. The km and minutes in the widget match the grid for the same person.
  4. Next 5 works.
  5. Assign works, and Jira history shows the manager.
  6. Start a trip on a picked technician, then Assign them elsewhere: the trip message appears and nothing changes.
  7. Hide the tab during a run and show it again: the picks are complete.
- [ ] **Step 4:** Record the results in the spec. Update `docs/manager-screen-design.md` with a pointer to the spec, and update the memory note `rovo-brain-forge-engine.md`.
