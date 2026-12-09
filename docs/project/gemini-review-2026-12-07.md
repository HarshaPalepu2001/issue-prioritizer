# Review: Gemini's changes to the Field Trip app (7 Dec 2026, 21:20–21:51 IST)

Reviewed against what the app must do (`docs/fv-handoff.md`, the 8 audit questions, Harsha's rules), not against what the code already does.

## How this review was done

- **Gemini's own changes, separated from everyone else's.** The folder was rebuilt as it stood at 21:09 IST: commit `80a7584`, plus the parked patch and Codex's files in `codex-pending/visit-timeline-2026-12-07/`. That copy was then compared with `issue-prioritizer/` now.
  - Gemini changed 25 source and test files: +3,886 / −328 lines, not counting `package-lock.json` and the build output.
  - The list matches the 26 files in Antigravity's Review pane.
- **Tests.** All 270 tests pass on a copy of the current folder.
- **Probes.** Small scripts fed real inputs into Gemini's code to confirm each bug claimed below. They are in the session scratchpad, not in the project.
- **Live system, read only.** I checked FV tickets, their issue properties, the comments on FV-10, `forge deploy list` and `forge logs`. Nothing was changed.

## Verdict

**Do not keep this change set as it is, and do not merge it wholesale.** It has 7 blocking defects. Three of them break the product's core promise that every visit is auditable and every flag can be trusted:

1. A changed Site Address keeps the old pin.
2. Anyone who can edit a ticket, including the assigned technician, can move the pin the 50 m rule measures against.
3. Ordinary visits are marked "Tampered".

About ten pieces are worth keeping (listed under "What to keep"). Pick them out after the four decisions in "Decisions only Harsha can make".

## What is live right now

- **Gemini deployed to `development` four times** (16:00–16:21 UTC = 21:30–21:51 IST). `development` is the environment installed on mgtechdemo.
  - This replaced the reviewed build from `.worktrees/claude-visit-fixes`.
  - It also shipped Codex's work that had been parked for review: the 5-minute sweep, the history stamps and `trip-evidence.jsx`.
  - That breaks the standing rule that work from other agents waits for review.
- **The live code has already written audit flags to tickets.** The design says flags are never removed:
  - **FV-10** (Harsha's own end-to-end test) has the flag "Trip data edited outside app".
    - Its `fieldtrip.audit.credibilityStatus` is `tampered`.
    - An internal comment says "Dispatched By changed outside app by Palepu Sai Sri Harsha".
    - The real cause: Jira's own post function on Assign technician filled Dispatched By, so the change carries Harsha's name (see B3).
  - **FV-1** has 4 flags and **FV-6** has 1.
  - Every 5 minutes the logs show "Skipping Audit Flags write on FV-10 because Jira rejected an option: 'Start trip refused'".

## Blocking issues

### B1. A changed Site Address keeps the old pin, permanently. This is a regression.

- **Where:** `src/geo.js:108` (`applySaved`), with `src/lib/trip-capture.js` `siteCoordinatesUpdate`.
- **What goes wrong, step by step:**
  1. The address changes, so the saved geocode no longer matches it and `saved` is `null`.
  2. The new branch sees that the ticket still has Site Coordinates and `saved?.status !== 'geocoded'`, and marks the ticket `Geocoded` with the **old** coordinates at `exact` precision.
  3. Because the ticket is no longer "waiting", it is never geocoded again.
  4. `syncSiteCoordinates` then rewrites the old point and moves the app's marker onto the **new** address. The stale pin now looks like a valid geocode of the new address.
- **Probe output:** `after address change -> locationStatus: Geocoded | lat/lng: 12.95 77.66 | precision: exact | queued for geocoding: false` and `Site Coordinates write: {"value":"12.950000, 77.660000","marker":{"address":"New Rd, Whitefield 560066",...}}`.
- **Effect:** End trip's 50 m check measures against the wrong place. The technician is refused at the real site, or let through at the old one.
- **Not the case before:** Before Gemini, a changed address went back to "waiting", was geocoded again, or was cleared.
- **Fix:** Revert this branch. A pin shown on screen may only come from a geocode of the current address, or from a manual pin recorded for the current address.

### B2. The site pin that the 50 m rule measures against can be moved by anyone with Edit, at any time.

- **Where:** `src/index.js:170` (`setVisitSiteLocation`), `src/visit-jira.js:781` (`setManualSiteLocation`), `src/frontend/visit-panel.jsx:344`.
- **The only check is EDIT_ISSUES.** There is:
  - no status check, so it works En Route, after End trip, even on Closed tickets;
  - no check that the person is not the assignee;
  - no check that the site was unresolved.
- **The panel always shows the form, pre-filled with the current pin.** One click on Save turns a geocoded pin into a "Manual dispatcher pin". That also stops the pin following future address changes.
- **The worst case:** a technician who is also a Jira agent sets the pin to where they are standing, then taps End trip. The arrival check passes.
  - The audit only writes an *info* line ("Site coordinates pinned via panel …"). No flag is raised (`visit-audit.js`, step 3).
  - The spec's own words, "the only way a person sets it", were meant for an unresolved site, not as a way round the arrival rule.
- **Fix:**
  - Allow a manual pin only while the visit is Open or Assigned, and only when the site is unresolved, or when a dispatcher deliberately overrides with a reason.
  - Refuse it for the assignee.
  - Raise a flag when a pin changes after Start trip.
  - Freeze Site Coordinates from Start trip on, as the assignee already is.

### B3. Ordinary visits are marked "Trip data edited outside app" / "Tampered"

- **Where:** `src/spaces.js:111` `protectedFieldKeys`, read by `src/lib/visit-audit.js` step 1.
- **The cause:** the protected list includes Dispatched By, Visit Completed At, Completed By and Feedback Logged By. Workflow v10 fills these with Jira's native "Update a request field" post functions on transitions 11, 41 and 51.
  - Jira records those changes under the person who ran the transition, so every normal Assign, Complete and Close looks like an edit made outside the app.
- **Live proof:** FV-10, history `84036`: Dispatched By changed from empty to Harsha.
- **Probe output** (Jira's own post-function changes on a normal visit): `credibility: tampered | outside edits: Dispatched By by Dispatch; Completed By by Ravi; Visit Completed At by Ravi; Feedback Logged By by Dispatch`.
- **Why the tests missed it:** the "clean visit" fixture (`test/visit-audit.test.js:56`) builds a change history that Jira never produces. It has no post-function items and no history entries written by the app.
- **Fix:** decide one writer per field (D1). Protect only fields that the app alone writes.

### B4. Visits from before the app, and visits whose evidence is missing, are marked tampered. The sweep does this to the whole history.

- **Where:** `src/lib/visit-audit.js` step 2 (`missing-capture:start|end`), `:256`, `:538`; `src/visit-jira.js:876` (`repairVisitTimelines`).
- **When it triggers:** a visit is flagged "Trip data edited outside app" whenever it has trip fields or a trip status but no `fieldtrip.capture.*` property. That is true when:
  - the visit predates the app;
  - the property was deleted when it reached the retention limit (24 months);
  - the app's own save failed. `saveForensics` failures are only logged (`trip-capture.js:371`).
- **The grace window is a race-condition patch.** `now - at < 10_000` gives 10 seconds of grace after a transition made by the app.
- **Probe output** (a closed visit from before the app): `credibility: tampered | flags: Trip data edited outside app`.
- **Effect when installed on a space that already has history:** the 5-minute sweep walks every visit and stamps it tampered, with a comment, and the flag can never be removed.
- **Fix:**
  - Treat a missing capture as "No app capture (before the app / evidence missing)". That is a neutral status, not tampering.
  - Never flag retroactively.
  - Treat a failed forensics save as a stamp failure (spec: retry, then write "Stamp failed" to Audit Notes), not as tampering.

### B5. The pin parser reads addresses as coordinates and Google place links as the wrong point

- **Where:** `src/lib/coordinates.js:30` (`parseCoordinatesInput`).
- **Probe output:**
  - `"Door 12, 77th Cross, Indiranagar" -> {"latitude":12,"longitude":77}`, which is a real point in Karnataka.
  - For `…/maps/place/Nilgiris/@12.96,77.64,15z/…!3d12.9716!4d77.5946` it returns `12.96, 77.64`. That is the map's camera position, about 5 km from the place, which is at `!3d…!4d…`. `ll=` is also the camera position.
- **Why it matters:** this input sets the anchor for a 50 m rule.
- **Fix:**
  - Accept only an exact `lat, lng` pair, or `q=`, `query=` or `destination=`, or `!3d…!4d…`.
  - Reject bare number pairs inside other text, `@…` and `ll=`.
  - Show the parsed point back to the user for confirmation before saving.

### B6. The new screens give wider read and write access than they should

- **Where:** `manifest.yml` (all four UI modules use the one `resolver` function) and `src/index.js`.
- **Every module can call every resolver.** That includes the new dashboard gadget, which any Jira user can add.
- **`getProjectTickets`** now trusts `payload.projectKey` before the page context (`index.js:55`). It has no permission check and reads as the app, so any user can read any configured space's tickets: addresses, descriptions, assignees.
- **`listTechnicians`** (`:123`) returns technicians' live positions with no permission check.
  - This was already true before Gemini, but only the agent-only queue page could reach it. Now any Jira user can, through the gadget and the panel.
- **`syncSpaceVisits`** (`:199`) needs only Browse, and starts up to 25 full reconciles. Each one writes to Jira as the app.
- **`getVisitAudit`** passes the client's `sync` flag straight through, so any viewer can trigger writes made as the app.
- **Fix:**
  - Give each module its own resolver function.
  - Take the project and issue from `req.context` only, never from the payload.
  - Check permission in every resolver.
  - Read-only resolvers never write.

### B7. Audit flags are dropped without notice, or matched to the wrong option

- **Where:** `src/lib/visit-audit.js:119–129` (`matchAuditOption`), `src/visit-jira.js:128` (the 6-attempt loop that drops options), `:228` (`getAuditFlagOptions`: field contexts, then project mapping, then editmeta).
- **Fuzzy matching by substring.** Probe output: `"Low GPS accuracy at End trip" -> "Low"`, `"Low customer rating" -> "Low"`, `"Proof submitted late or missing" -> "Proof"`. An audit category must never be guessed.
- **Options Jira rejects are removed with only a console warning.**
  - On FV-10, `fieldtrip.audit` lists 2 flags but the Jira field holds 1, because Jira has no "Start trip refused" option.
  - Queues and JQL read the field; the panel reads the property. Two answers to the same question.
- **The spec says:** a failed write is retried, then Audit Notes gets "Stamp failed: <field>".
- **Fix:**
  - Add the missing option in Jira.
  - Map each flag to an option **id** in the space config.
  - Fail loudly.
  - Delete the fuzzy matcher, the alias table and the three-way option lookup.

## Major issues (design, cost, scale)

### M1. The 5-minute sweep is polling

The agreed architecture is event-driven, with no polling. `repairVisitTimelines` runs every 5 minutes, 10 visits per run, each about 10–15 Jira calls.

- At 50,000 visits one pass takes about 17 days, then it sleeps a day and starts again. That is permanent background load.
- Gemini turned the sweep from "stamp missing times" into "raise flags and post comments on every historical ticket" (see B4).
- Gemini also kept bumping the sweep state key (v4) to force new passes.
- **Recommendation:**
  - Live changes come from the event trigger.
  - A backfill is a one-off action an admin starts, and it never raises flags for visits from before the app.

### M2. Every event runs a full reconcile; the app's own writes trigger it again; some events are lost

- **What one reconcile costs.** `stampVisitTimeline` calls `refreshTimeline` → `reconcileTimeline` on every relevant event:
  - the issue;
  - every page of the change history;
  - the forms;
  - 5 issue properties;
  - 3 storage reads;
  - geocoding sync;
  - writes.
- **The app triggers itself.**
  - The watched-field set includes the app's own fields (`relevantFieldChanged`, `visit-jira.js:815`), and the trigger has no `ignoreSelf`.
  - So each write by the app causes a second full reconcile.
  - `jobs.js:238/243` and `ensureSiteLocation` both sync the site on the same event.
- **Events are lost.** When the 15-second lock is held, the event is simply dropped (`visit-jira.js:719`, `if (!locked) return null`). Nothing retries it until the sweep, which sleeps for a day once it finishes.
- **Read paths write.**
  - The queue page refreshes every 60 s. Each refresh runs `syncSiteCoordinates` on up to 100 tickets (`index.js:79`): 100 Jira property reads, plus writes.
  - Five dispatchers with the page open make about 500 extra Jira calls a minute.
- **Better:** handle each event with only what it needs, using the change history that comes in the event payload:
  - an assignee change → assignment logic;
  - a status change → that transition's stamps;
  - attachment deleted → proof check;
  - a protected field changed by someone other than the app → outside-edit flag.
  - That is 1–3 calls per event instead of 10–20.

### M3. The phone waits longer

- **Where:** `src/lib/trip-capture.js:274` and `:371`.
- **A refused trip** now waits for a full reconcile, with a 600 ms lock retry, before the phone gets its answer.
- **A successful trip** now runs cleanup, then `refreshJob`, then `refreshTimeline` one after another, before replying. Before, they ran in parallel.
- **Why it matters:** the spec target is p95 < 3 s for the web trigger.
- **Fix:** reply first. Let the event trigger reconcile.

### M4. The manager gadget cannot answer "for a period"

The goal says a regional manager must answer the 8 questions "for any visit **or period**".

- **No date filter.** The gadget has a region filter only.
- **Only the newest 100 visits.** It reads `MAX_TICKETS = 100` visits, newest first, so its totals and averages cover an arbitrary window and are silently wrong once there are more than 100 visits.
- **Hard-coded space and statuses.** The space is fixed to `FV` (`index.js:218`, `manager-gadget.jsx:25/30`) and the status ids `'1'`, `'10842'` are fixed (`manager-overview.js:52`).
- **No gadget settings** to choose space, period or region.
- **"On-duty technicians" counts every space**, not the region shown.

### M5. The "credibility" verdict rests on evidence any editor can overwrite

- **The problem:** the forensic records (`fieldtrip.capture.*`, `fieldtrip.refusals`, `fieldtrip.site`) and the verdict itself (`fieldtrip.audit`, which is indexed as `fieldTripCredibilityStatus`) are issue properties.
- **Anyone with Edit can rewrite or delete them** through the REST API, and Jira keeps no history of property changes.
  - A technician can delete their refused attempts, or write a capture record that matches the fields. The panel would then say "Verified".
- **Whose decision this was:** the spec chose properties. Gemini's "Verified / credible" labels assume they are trustworthy.
- **Fix:**
  - Keep the authoritative record in Forge storage, which only the app can write, and use the property as a display copy.
  - Or sign each property with the app's secret (HMAC) and show any record whose signature fails as altered.

### M6. Duplicate comments and lost notes over time

- **Comments repeat.** `seenKeys`, `notedKeys` and `commentedKeys` are cut to 100 (`visit-audit.js:651–653`). Once a visit has more than 100 findings, the oldest are forgotten and commented again on every reconcile.
  - Probe output: comment lines per run were `120 / 20 / 20`.
- **The newest notes are lost.** Audit Notes is rewritten whole and cut at 32,000 characters from the **end** (`:630`), so the newest lines are the ones dropped.
- **Notes can be overwritten.** The read-then-rewrite of Audit Notes can overwrite a concurrent append whenever the lock is skipped.

### M7. The one-app-for-many-spaces rule is broken

Several things are hard-coded to FV:

- `projectId: '11924'` in two display conditions (`manifest.yml:56/69`);
- the `FV` default in the gadget;
- status ids `'10894'`, `'6'` in `visit-audit.js:465`, a module meant to have no Forge or space specifics;
- `'1'`, `'10842'` in `manager-overview.js`;
- "50 m" written into labels and scorecard sources, although the radius is a per-space setting.

## Product and wording issues

1. **The words accuse people, and some claims are false.**
   - Problems an automatic check finds, including the false ones in B3 and B4, appear as **"Tampered"**, "Credibility alert" and red lozenges.
   - An Open ticket with nothing done shows **"Verified Field Visit … Every recorded field matches app GPS captures"**. Probe output: an Open ticket returns `verified`.
   - These labels reach technicians' records and managers' dashboards. Use neutral, accurate words: "Needs review", "Not started", "No app capture".
2. **The glance duplicates the panel.**
   - The spec asked for a one-line glance. Gemini made a second full panel.
   - Glance and panel each load the full report, so opening one ticket costs about 2 × 10–15 Jira calls.
3. **The panel has no map.** The spec asks for site, start and end pins with a 50 m circle. The panel has links only.
   - UI Kit has no map component. A static map image from the route provider would work. It needs a decision on provider and cost.
4. **A second Rovo agent.**
   - "Field Trip Capture Auditor" duplicates the existing "Field Visit Auditor". The spec asked to give the existing agent this action.
   - Check whether Rovo Studio can attach a Forge action to it before keeping two agents with near-identical names.
   - The action also sends raw GPS points, altitude and user agent to the model. Trip Start may be a technician's home, so send only what the 8 questions need.
5. **The FV queue page drops "Nearest on-duty technician"** but still asks Ola for those road distances (`getProjectTickets`). Either show it, since dispatchers assign from this page, or stop the calls.
6. **Flags are applied to a rule that no longer exists.** FV-10's two "Start trip refused (at-site)" attempts happened under the minimum-distance rule Harsha dropped on 7 Dec, and now show as audit exceptions.
7. **"Proof submitted late" almost cannot happen.** FT-V2 already refuses Complete visit without the photos and the submitted checklist. What the check really detects is "photo deleted" or "checklist reopened after completion". Name the flag for that.
8. **"Implausible travel speed" is an unapproved rule.** The Jira option exists (id 19280), but the rule (> 120 km/h over ≥ 2 km) is Gemini's own. The handoff lists the travel-time flag as an open decision.

## Decisions only Harsha can make

- **D1. One writer per field.** Today three sources disagree:
  - native post functions in workflow v10;
  - the app's history stamps (`visit-timeline.js`);
  - the handoff's list of app-written fields.
  The fields involved: Dispatched By, Completed By, Visit Completed At, Feedback Logged By, Technician Assigned At, Field Technician, Visit Closed At, and On-site Time (field 13657 vs SLA 171). The protected list (B3) follows from this answer.
- **D2. Implausible travel speed:** keep it, with which threshold, or drop it?
- **D3. Should the app sweep history at all?** Or only backfill once, on demand, without flags?
- **D4. Site pin:** who may set it, in which statuses, and is a reason required? See B2.

## What to keep

| Change | Where | Why it is right |
| --- | --- | --- |
| Assignee restore wired back into reconcile | `visit-jira.js:608` | Codex's version imported it but never called it. This restores the 7 Dec assignee lock. |
| Geocode visits that are not yet assigned | `jobs.js:238` | Matches the handoff ("on create and Site Address change"). |
| Stamp times from Jira's change history | `visit-timeline.js` (Codex) | Server times a manager can inspect. Keep the principle once D1 is settled. |
| Cancellation captured, FT-P4 note line without a flag | `visit-timeline.js`, `visit-audit.js` step 6 | Matches the spec. |
| Internal (not public) audit comments, append-only notes, admin clearing noted and not reversed | `visit-jira.js addInternalComment`, `planAuditWrites` | Matches Module 4. Fix M6 first. |
| Mid-visit reassignment detection that ignores the app's own restore | `visit-audit.js` step 1 | Correct. |
| Refused attempts turned into flags (End beyond radius, weak GPS) | `visit-audit.js` step 4 | Matches the spec. Mind product item 6. |
| Permission check plus failing closed in `getVisitAudit` and the Rovo action | `index.js`, `rovo-actions.js` | Right pattern. Apply it to every resolver (B6). |
| One search with properties for the queue page | `jira.js getDispatcherTickets` | Efficient read. Remove the write that follows it. |
| `qualifyingPhotoTimes` refactor | `lib/visit-rules.js` (Codex) | Checked: same behaviour; the Complete visit validator is not weakened. |
| Reading `q=` / `destination=` links for a pin | `lib/coordinates.js` | A good idea, once B5 is fixed. |

## File by file

| File | Verdict | Notes |
| --- | --- | --- |
| `manifest.yml` | Fix | **Fix:** one resolver per module (B6); FV hard-coded (M7); add `ignoreSelf` to the trigger (M2). **Rethink:** the second Rovo agent (product 4); the sweep (M1). **Comments:** the useful ones were deleted ("add a new space's key here too", how the validator is added); restore them. |
| `src/index.js` | Fix | **Security and correctness:** payload project key (B6); a write on the queue-page read (M2); sync on demand by anyone who can browse (B6); `myself` is called when `req.context.accountId` is already given. **Comments:** the architecture comment block was deleted; restore it. |
| `src/jira.js` | Keep | `getDispatcherTickets` is fine as a read. |
| `src/jobs.js` | Keep, with B1 fixed | Matches the spec. The two site syncs per event are covered by M2. |
| `src/geo.js` | Revert `applySaved` | B1. `getGeoStatusRecord` is fine. |
| `src/lib/coordinates.js` | Fix | B5. |
| `src/lib/tickets.js` | Fix | Merges flags from the Jira field and the property: two sources of truth (B7). Reads dropped fields pending D1. |
| `src/lib/trip-capture.js` | Revert both edits | M3. |
| `src/lib/visit-timeline.js` | Keep after D1 | `assessProof` "late" (product 7). |
| `src/lib/visit-audit.js` | Rework | B3, B4, B7, M6, M7, product 1, 7, 8. The 8-question scorecard idea is right; its "verified" wording over-claims. |
| `src/lib/manager-overview.js` | Rework | M4, M7. |
| `src/visit-jira.js` | Rework | B2, B4, B7, M1, M2, M3. Keep the assignee restore. |
| `src/spaces.js` | Fix | `protectedFieldKeys` (B3); option ids such as 19265/19267/19269 belong here, which is right; add the Audit Flags option ids (B7). |
| `src/field-visit-config.js` | Keep | `lateProofMinutes` is fine as a setting. |
| `src/workflow-validator.js` | Keep | Only exports `getAppAccountId`. |
| `src/rovo-actions.js` | Fix | Data minimisation (product 4). The key pattern rejects `_` in project keys. |
| `src/frontend/visit-panel.jsx` | Rework | B2 (pin form), product 1, 3. |
| `src/frontend/trip-evidence.jsx` | Replace with the one-line glance | Product 2. |
| `src/frontend/manager-gadget.jsx` | Rework | M4. |
| `static/hello-world/src/App.js`, `App.css` | Fix | **Write path:** the "Verify & sync visits" button is reachable by anyone who can browse (B6). **Wording:** "Tampered" lozenge (product 1). **Lost:** the nearest-technician column for FV (product 5). **Comments:** 48 comment lines deleted (37 more in `index.js`). |
| Tests (`visit-audit`, `manager-overview`, `tickets`, `visit-timeline`, `coordinates`) | Insufficient | **Fixtures:** they build change histories Jira never produces (B3). **Missing tests:** address change; pin permissions and statuses; parser negatives; resolver permissions; key eviction; self-trigger and lost events. |

## Recommended order

1. **Roll back `development`** to the reviewed build in `.worktrees/claude-visit-fixes`. This needs Harsha's OK: it removes Gemini's and Codex's live changes, including the sweep.
2. **Settle D1–D4.**
3. **Clean the false flags.** Clear FV-10's "Trip data edited outside app" (an admin clearing, which is noted). FV-1 and FV-2 are test tickets due for deletion.
4. **Rebuild Module 4 and 5 from the "keep" list, in a reviewed branch,** fixing B1–B7 first, with tests built from real FV change histories.
