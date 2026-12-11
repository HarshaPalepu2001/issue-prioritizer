# Decision log

Everything Harsha (the product owner) has decided across the Claude Code sessions of 23 Nov – 10 Dec 2026, newest rules first within each topic. Quotes are Harsha's own words. Where a decision supersedes `fv-handoff.md`, it says so: **this file wins over the handoff**.

When Harsha decides something new, add it here in the same change as the code, with the date and his words. If it overrides an older entry, edit the older entry to say "superseded by …" rather than deleting it.

## 11 December 2026 — Weak GPS never blocks End trip; it is flagged

- **Context.** During the first real-phone test (Nothing A015, indoors), End trip on FV-22 was refused three times for `weak-gps`. The phone had no satellite fix, only a ±100 m Wi-Fi/network position, and End trip required ±50 m. Harsha: "if a technician's got a cheap phone, please don't blame him to end the trip".
- **Decision (option B, "Never block, flag it").** A reading worse than `endMaxAccuracyM` (±50 m) no longer refuses End trip. The arrival rule is unchanged: the reported point must be within `arrivalRadiusM` (50 m) of Site Coordinates. When accuracy is worse than ±50 m, the app writes the **"Low GPS accuracy at End trip"** Audit Flag alongside Trip End GPS Accuracy, and the validator requires that flag on the visit. Both are measured facts, not predictions. A space with no flag option configured still refuses (fail closed).
- **Try hard first.** Before sending, the Android app waits up to 30 s for a reading good enough for the action, then sends the best one it saw. The browser trip client still takes a single reading; that is a known follow-up (`state.md`). This fixes an Android bug: the app took the first ±100 m network position within about 1 s and never waited for GPS.
- **Supersedes** fv-handoff FT-V5's "GPS accuracy ≤ 50 m" refusal and "GPS reading worse than ±50 m → … refuses". Start trip's ±100 m rule is unchanged.

## 10 December 2026 — Manager assignment (the "Manager Assignment Plan" PDF)

- A PDF plan (JSM fields → Jira Automation + external ranking endpoint writing "Suggested Technician / Reason" fields → Forge panel) was measured against the app. Its Automation, external service and suggestion fields are **ruled out** (hard rules 1 and 2; the 9 Dec spec's anti-goal "a recommendation written into a Jira field").
- **Scope of the exception: the manager screen only.** Harsha (10 Dec): "this is only for manager screen.. Not for anything related to technician details, issue fields, and audit details and other things." Rovo ranking technicians is allowed only to fill the manager's distance grid with people: across the batch of open visits (manager page, widget) and, for one visit, in that visit's Field Trip panel. Everything else stays under the hard rules: technician actions, issue fields and audit data hold facts only, with no Rovo in their path.
- **Rovo chooses, Forge computes.** Harsha: "the distance between the technician and the open job is pure math, the sla is math, priority and other fields explain itself based on all this data the dispatcher agent will rank the technicians and pick top 5". Rovo's picks are shown where the manager works, never stored in a Jira field.
- **Per-visit picks live in the Field Trip side panel** on the visit (the existing `jira:issueContext`), chosen 10 Dec. What it shows follows the status: Open/Assigned → the app's facts per technician, Let Rovo decide for this one visit, Assign on each name; En Route/In Progress → the live trip. Only people with Assign permission in the space see the picks, so the panel counts as a manager screen for "Rovo on the manager screen only".
- **Workload is shown, not blended** (10 Dec, "Show it, don't blend"): each candidate shows their open visits (Assigned + En Route + In Progress) as a fact. The app's own order stays by road distance; Rovo weighs workload with the rest.
- **Assigning is a transition, never just a field** (10 Dec): "assignning a technician means not populating that field, it means we have to move a transition state with right details, the technician chosen and the region the visit belongs". A **Reassign technician** transition (id 71, Assigned → Assigned, same screen, validator and Dispatched By post function as 11) was added to the FV workflow (v14). The app runs it for an Assigned visit; only a space whose workflow has no such transition falls back to changing the assignee.
- **Native Jira config, chosen 10 Dec:** a Field Technician project role scopes Assignable User (Harsha names the members); the Unassigned visits queue gains a Visit Region column; the five disabled "FV: …" automation flows are deleted (rather than fixing the placeholder account id in "FV: Audit field changed by a person"). Each change is made with Harsha's go-ahead at the time. Go-ahead given 10 Dec for the queue column only ("Queue column only"): the disabled flows stay for now; the role waits for its members.

## 10 December 2026 — Trip tracking has no separate stop control

- Harsha: "I am able to stop sharing, just don't put that there. There is no reason to pause live sharing as long as the trip is on, we shouldn't show it only."
- Harsha: "by clicking the start trip just let them start and in the background we can live track ... while starting the trip itself we are explictly calling out".
- Start trip remains the disclosed action that starts trip-scoped tracking automatically. Remove the routine sharing panel and manual Stop sharing / release controls from the technician page. End trip is the normal stop action. Ending the day and signing out must not stop an unfinished trip.
- Keep system permissions and Android's foreground-service notification. Browser tracking still requires the page to stay open and active; interruption, overdue updates and pending operation recovery must remain visible. This supersedes earlier optional Stop sharing / manual release UI in the Android wrapper design.

## 9 December 2026 — Android wrapper implementation

- **Latest clarification: browser and Android are both supported.** Harsha: "its more likely an option app or browser version both work the same, we recommend app because that will run in background as well, if you browser then you keep that wide open all the time (that's the trade off). This way we don't have to worry". This supersedes the app-required proposal in `android-app.md` decision 12. There is no app-only cut-over or requirement to migrate existing browser trips. Both clients use trip-scoped tracking; a browser page must remain visible, while Android continues in the background.

- Harsha confirmed: "wrapper app is what we thought" and "let's keep it simple and reliable is the goal". Reuse the existing technician web UI; add native Android trip tracking.
- Tracking requirement: "we will purposefully live track location of the technician from start trip to end trip, that can be for any issue they choose in app". The selected issue identifies the trip. Jira can read its latest reported position, with age/accuracy and an honest stale state when updates stop.
- Existing screens, forms and completion remain in scope: "rest all will be absolutely there just that this additional thing will be added".
- The design was approved in this chat; implementation and local APK verification are authorized. No deployment, commit or publication has been requested.
- **The app is required for field-visit trips** (9 Dec, Claude session; Harsha's answer: "Require the app") — **[Superseded by "Latest clarification: browser and Android are both supported" above]**. He chose it knowing that:
  - a browser trip has no live location and no fake-GPS check;
  - technicians on iPhones then cannot start or end visit trips until an iOS app exists.

  Start trip and End trip on a configured visit must come from the Android app. The browser keeps everything else. Not built yet; see `docs/project/android-app.md` §5 and §10.

## 1. Product direction

- **What it is.** Field service management inside Jira Service Management. Two parts, one product: the Forge app (backend, Jira-side modules) and the technician web app it serves. "jira and forge and app, this app is the UI, forge is the backend and jsm is where the work will be handled" (26 Nov).
- **Who we compete with.** "our competition would be salesforce FSM, servicenow FSM … cheaper alternative is JSM + Field Trip" (8 Dec). Build it as a serious product, not a demo (4 Dec).
- **Audit is the point.** Every visit must answer the 8 questions in `fv-handoff.md` (who, assigned when, started when, arrived when, completed when, proof when, closed when, feedback).
- **Visibility of on-site work** (11 Dec): "the apps main aim to bring visibility of the work that is done offline, on-site, so yes this helps for orgs who have technicians that work offline". Here "offline" means work done away from the office, on site. Separate from that, the phone app still needs a mobile connection for Start trip, End trip and Complete visit. Only GPS points queue without signal (`android-app.md` §7).
- **Scheduling is deliberately simple** (11 Dec): distance order plus Let Rovo decide, with no scheduling or capacity engine. "this is a deliberate to portray how simple rovo makes manager life in JSM." Don't propose a Gantt or optimiser without asking.
- **Billing: not built** (11 Dec): "today we don't have billing. but we can definitely bring that up thanks to the site that's hosted by atlassian". Not scoped yet. Parts, inventory, crews, skills and contracts aren't scoped either.
- **Codegeist 2026** is being considered, not decided (8 Dec). Deadline 22 Dec 2026 12:00 PT (01:30 IST 23 Dec). The app must install on a judge's site, so hard-wired site ids in `src/spaces.js` are the biggest gap. Bonus categories that fit: Best Agents (rovo:agent / actions), rovo:mcp.

## 2. Hard rules (never break without asking Harsha)

1. **No Jira automation, no third-party apps** (ScriptRunner, JMWE, …). Only native Jira config, this Forge app, its web page, Rovo. ScriptRunner exists on the site for other spaces; never use it on FV.
2. **App-written fields hold facts only, never predictions** (7 Dec). "no predictions only facts … If we are saying we don't want anyone to edit those fields that means they should be really accurate and reliable." Expected Travel Time (customfield_13685) was dropped for this reason. Before adding any app-written field, check it is a fact and its name says exactly what it measures. Anything built on ETA (glance ETA, "En Route past ETA" queue, "travel time far from expected" flag) needs Harsha's call.
3. **Reliability over cost shortcuts** (8 Dec). Rejecting "skip the route refresh if the technician moved < 200 m": "Strict NO, don't do such things, this is where we reduce quality … we need to build a reliable one and a scalable one." Cut cost only by removing waste (caching what cannot change), never by staleness, approximation or thresholds. When proposing a cost fix, say whether it changes any answer a user sees.
4. **Engineering standard** (4 Dec): "universal approach and scalable design … simple, fundamental … always look for edge cases and load cases, time and space complexity." Nothing space-specific in code (per-space config keyed by project id). State per-call cost and complexity. Bounded storage. Fail closed. Test boundaries, clock skew, reassignment, missing data, an unconfigured space. Batch scope changes (each forces a major version + reinstall).
5. **"Runs on Atlassian" is not a goal** for this app (it egresses to maps APIs and Atlassian OAuth). Don't design around the badge.
6. **"Validator" means a Jira workflow validator.**
7. **Minimal UI.** "we want minimalist UI, this looks like AI slop" (3 Dec). "We need so much … but that doesn't mean you talk a lot, instead show a lot" (8 Dec). Cut text on screen. Design vocabulary is the Atlassian Design System (see `DESIGN.md`, `PRODUCT.md`).
8. **No AI signature** in commits or PRs: no `Co-Authored-By`, no "Generated with …" (1 Dec). Commits are authored as Sri Harsha. Plan commits cleanly (27 Nov).
9. **Never deploy unasked; other agents' edits wait for review** (7 Dec). See `AGENTS.md` → "Before every deploy".
10. **Do not add people to the FV space** (roles are fine).

## 3. Architecture

- **One Forge app, multi-space** (4 Dec). Installed once per site. Space-specific ids live only in `src/spaces.js` (later an admin page). A technician in several spaces picks one. The web app "doesn't care about projects in JIRA, its a extended UI of the forge plugin". Validators, post functions and the web trigger must be in the same app (KVS and read-only app fields are per app).
- **Technician sign-in** is Atlassian OAuth 3LO. Jira writes the technician makes go with their own token, so Jira's history shows them. A sign-in is valid only if the account belongs to the site where the app is installed (`wrong_site` check), even if OAuth succeeded.
- **All technician actions happen in the web app** (26 Nov): "for a field tech that is the window they need to see."
- **No polling** (26 Nov). Event-driven job cache (Jira issue events → KVS), batched location uploads, a "jobs changed" flag on upload replies.
- **The web app mirrors Jira's transition screens** (4–5 Dec). Any web-app action that runs a transition shows that transition's screen fields (required ones enforced), photo upload and the forms its validators need, read from Jira (`transitions?expand=transitions.fields`), never hard-coded. Pass Jira's and the validator's error text through verbatim. Root cause: FV-6 could not be completed from the phone.
- **Why a hosted page, not Forge UI:** Forge Custom UI iframes don't allow `geolocation` (23 Nov). The page is served by the app's web trigger.
- **Rovo is the brain, Forge is the engine** (8 Dec): "Forge code for the rules and records, Rovo for the decisions and answers: lovely." Forge = GPS capture, mock-location check, 50 m rule, validator, Jira writes, assignee lock, positions, Ola road times, the live board (instant, same every time, no Rovo credits). Rovo = decisions and answers on the **manager screen only**. Never put Rovo in the path of a technician action or a workflow rule. Anything Rovo changes goes through the same Forge actions, as the manager, with Jira's checks.
- **Rovo must act, not chat** (9 Dec): "we don't want chat bot. We want actual agents that move / ship work"; a side chat hides the data. Decided: a **Let Rovo decide** button; Rovo ranks the top 5 available technicians per unassigned visit (Next 5 for more); picks show in a Field Trip widget; the app's own pick stays alongside; the manager clicks Assign, which re-checks the technician is not on a trip. "Rovo, panel is ok" (Rovo's panel opens; picks come back through a hand-back action + Forge Realtime). Autonomy: Rovo proposes, manager approves ("option 1"); auto-assigning clear cases is separate, later work. Spec: `docs/superpowers/specs/2026-12-09-rovo-decides-widget-design.md`.
- **Android app** (8–9 Dec): a wrapper around the existing technician web app, adding native live tracking during a trip. "wrapper app is what we thought"; "yes wrapper app is the first thought, let's keep it simple and reliable is the goal" (9 Dec). Its purpose: "the whole point of app is JIRA can understand the location of the technician whenever it want" (9 Dec). Native Kotlin screens and a Trusted Web Activity were ruled out. Goal, vision and every decision with Harsha's words: `docs/project/android-app.md`. Spec and plan (approved 9 Dec): `docs/superpowers/`.

## 4. FV workflow and fields (supersedes parts of `fv-handoff.md`)

- **One validator, not many** (4 Dec): "we don't want multiple validators doing multiple things instead we want one validator that does multiple things." "Field Trip visit check" on transitions 21/31/41/51 picks the stage from the target status.
- **Start trip can be tapped anywhere** (7 Dec, during the FV-10 test): "Whereever I am doesn't matter to start the [trip]. If I click on start trip that means I am going to get the start trip fields." `startMinDistanceFromSiteM` default 0 (off); a 0 km route counts as a route.
- **End trip only within 50 m** of Site Coordinates (unchanged, agreed).
- **Field split** (7 Dec; supersedes the handoff's list of 24 app-owned fields and FT-P1..P3). Two kinds of read-only field:
  - *Group 1, app writes via API (15):* Site Coordinates; at Start trip: Trip Started At, Trip Start Coordinates, Trip Start Map, Dispatch Time, Travel Distance; at End trip: Trip Ended At, Trip End Coordinates, Trip End GPS Accuracy, Trip End Map, Arrival Distance, Travel Time; Audit Flags + Audit Notes; Proof Submitted At at Complete visit ("App writes it"). (Expected Travel Time was in this list and is now dropped, rule 2.2.)
  - *Group 2, Jira fills natively* (no automation): native post function "Update a request field" for Dispatched By (t11), Visit Completed At + Completed By (t41), Feedback Logged By (t51). A JSM SLA "On-site time" (id 171 = customfield_13686) replaces number field 13657. Applied as FV workflow v10.
  - *Dropped:* Field Technician 13675 (= the assignee; some code still reads it), Visit Closed At 13680 (= Resolved date; "duplicate field, so drop this"). Feedback Logged By kept: "we will see where we can use this".
- **Technician Assigned At** (7 Dec): restamped on every assignee change before En Route (assignee can change freely in Open/Assigned); frozen from Start trip on. Built as the issue-event trigger, from ticket history.
- **Dispatch Time (min)**, not "Dispatch Lag" (7 Dec): ticket Created → En Route. "make sure we are doing correct math only."
- **Travel Distance** (7 Dec): Ola road distance, Trip Start Coordinates → Site Coordinates, km only ("having visits very near is very rare"). Accurate and as cheap as possible. Proof (request id, time, pin used) kept in `fieldtrip.capture.start`.
- **Assignee lock** (7 Dec): from Start trip on only the app may assign (status property `jira.permission.assign.user`); a cleared assignee is restored from history by the event trigger.
- **A visit leaves the technician's list at Visit Complete** (7 Dec).
- **Site Coordinates** are geocoded for any open visit, assigned or not (8 Dec, 6.25.0). Written only from an 'exact' geocode; a human-set pin is never overwritten.

## 5. Location

- **Customer location comes from the typed address only** (30 Nov). No DIGIPIN ("we want agents / customers to give … address only"), no Mappls, no self-hosted OSRM, no arrival-GPS prompts: don't re-propose unless Harsha raises them.
- **Stack** (30 Nov–1 Dec): Geoapify geocode (India only) checked against the address's 6-digit PIN code; Ola geocode as second opinion; mismatch → "Location uncertain", not used. Road distance and time from Ola Distance Matrix (≤ 50 pairs per call). "accurate (almost) and free."
- **One pin per request, absolute consistency** (1 Dec): the same pin drives every distance, the manager's map and Navigate. Most precise match inside the PIN code (building > street > area; the house number must be one the customer wrote; "Near X" landmarks don't count). Harsha does not expect approximate pins: "if a site has a way to approximately pin the location of customer then only its there, else its not there."
- **Live location only En Route** (8 Dec): "My manager wants to know where am I only from en-route to in-progress … Not 24 hrs." En Route = live position; In Progress = the customer's Site Coordinates (End trip proved ≤ 50 m); between visits = last customer site. "Start my day" becomes a log in / log off availability toggle with no location. Availability should become something Rovo can act on (where it lives is open). Supersedes the handoff's "captured at two moments only, never tracked"; the trip sheet text still says "It is not tracked" and must be updated. HR/legal sign-off still open.
- **Live tracking from Start trip to End trip, for any issue** (9 Dec): "we will purposefully live track location of the technician from start trip to end trip, that can be for any issue they choose in app, the moment they click start trip it will send what jira wants and also live tracks his location until he ends the trip, rest all will be absolutely there just that this additional thing will be added." This is what the Android app's native service does. Consent and work only: "we are storing location upon consent and only work related apart from that we don't save right, same way" (8 Dec). Built in `v6.28.0` for both Android (native background service) and browser (foreground while page stays open); Start/End day no longer collects or shares location (superseded the earlier "not built yet" / all-day browser status; see 9 Dec and 10 Dec decisions above). Details: `docs/project/android-app.md`.
- **Route matrix** (8 Dec): site-to-site legs are cached forever (sites don't move); each refresh asks Ola only technician → each open job (n pairs, not (n+1)·n), always fresh. "THAT'S IT, Simple right."

## 6. Technician app: job orders

- **Each order sorts by its own measure only** (1 Dec): "best route is based on the address but not anything else. sla is based on sla but nothing else. There is a reason why we have a dropdown." Exact ties: oldest request first. Priority ties: SLA time left (1 Dec). Never blend measures across options again.
- **The order engine must be extensible** (30 Nov): "Tomorrow I can add something else to the filter just I add it and the app should know how to deal with it."
- **Distance is the USP** (1 Dec). Picker (8 Dec): Distance + the ticket orders (SLA time left, Priority, Urgency, Due date). Under Distance a toggle: **Best trip** (least total driving for the whole day, exact DP ≤ 12 jobs, each leg timed for its hour's traffic) or **Round trip** (starts and ends at a picked place). Best trip / Round trip stay "strictly under distance only".
- **Distances on cards are from the technician now**, not from the previous stop (3 Dec): "I can sit in koramangala and open to see an order and later I can be in Silk Board."
- **Time-of-day traffic** (3 Dec, "option 1"): learn hourly pace from Ola answers already fetched (KVS `traffic:profile`), not Google Routes.
- **A visit with a trip started, or the on-site job, leads every order** (7 Dec bug). Several started trips: ordered by the chosen order (En Route by tripStartedAt).
- **Saved locations** (7–8 Dec): "give them a button saying save this location … any name … store it in jira … in their profile … multiple locations." Up to 20, user property `fieldtrip.savedLocations`, KVS copy as fallback. A pick stays until the technician changes it: "why today only … there is a reason why they are saving it." "Current location" is a one-tap row. Saving a location must not need a round trip (Save location in the top bar).
- **Today is one Jira issue** design (3 Dec): the day as a parent issue with a segmented progress bar; "make it less busy".

## 7. Manager screen

- Brief (8 Dec): see what every technician is doing and every visit's state; a suggested nearest technician under every waiting visit; the manager may follow it or not; customer feedback; "make manager life easier by building visibility".
- **Distance grid**, minimal text (8 Dec), rebuilt as a "proposed plan" that works for 200 technicians: columns are ranks (3 nearest), each technician suggested at most once, "Assign N suggested", "N need you" filter. Region tabs from per-space `visit.regions`.
- Design doc: `docs/project/manager-screen-design.md`.

## 8. Git and branches

- Work on branch `Field-Trip`, push to `fork` = github.com/HarshaPalepu2001/issue-prioritizer. `origin` (krishnaswasthikp) is the upstream it was cloned from: "we don't want to overwrite anybody work" (27 Nov).
- 7 Dec: "whatever version we have that's the final version. rest all branches please remove." `Field-Trip` is the only local branch.

## 9. Open decisions (ask Harsha)

- Gemini review D1–D4 (`docs/project/gemini-review-2026-12-07.md`): one writer per field; implausible-speed flag; whether the app sweeps history; who may set the site pin.
- Customer sign-off method (one-time code / drawn signature / Yes-No).
- Android: Play Store release and Play Integrity; iOS native background tracking remains future work (iPhone/browser technicians use foreground browser trips while the page stays open, per the 9 Dec clarification above that supersedes app-only). See `docs/project/android-app.md` §11.
- Rename Work Summary → Work Done; "Parts needed" when Revisit = Yes.
- Real Visit Region values and region centres (placeholders today).
- Thresholds: late proof, travel-time flag (its basis was dropped).
- Where technician availability lives (Assets object, or app data via a Rovo action).
- Home for the Let Rovo decide widget (the FV Summary page does not offer Forge gadgets; works on a dashboard).
- HR/legal sign-off on the location notice and retention (24 months proposed).
- Codegeist entry, and making the app installable on any site.
