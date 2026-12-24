# Field Visits (FV) space + Field Trip app: handoff from the claude.ai chat

> **Partly superseded.** Decisions made after this was written (7–9 Dec 2026) are in `decisions.md`, which wins where the two differ. The main ones: the field split into app-written and Jira-filled fields (§4), Field Technician / Visit Closed At / Expected Travel Time dropped, Start trip allowed anywhere, and live location while En Route (§5). The Jira ids below are still correct.

Source: a claude.ai chat with Harsha (3–4 Dec 2026) that configured the Jira Service Management space **Field Visits (FV)** on `mgtechdemo.atlassian.net` and wrote the spec for the **Field Trip** Forge app. The living spec doc (claude.ai Docs, needs Harsha's login): https://claude.ai/artifact/UqdAfXVSYJBcNewJbQZ9Gj. This file is the self-contained version for Claude Code; if the two disagree, ask Harsha.

## Goal

Every field visit must be auditable. A regional manager must be able to answer, for any visit or period:

1. Who is the field technician?
2. When was the technician assigned?
3. When did they take the visit job (= Start trip, ticket enters En Route)?
4. When did they reach the customer (= End trip, ticket moves to In Progress)?
5. When did they log the work as completed?
6. When was the proof submitted?
7. When was the ticket closed?
8. What is the customer feedback?

## Hard rules from Harsha

- **No Jira automation** (Atlassian's new automation limits) and **no third-party apps** (ScriptRunner was removed). Only native Jira config, the Field Trip Forge app, the web capture page (Android app later) and Rovo.
- The Forge app and the space go hand in hand: the app makes Jira aware of what is happening (panel, glance, searchable properties, gadget, Rovo action).
- Location is captured at two moments only (Start trip, End trip), never tracked.
- Timestamps live on the **Visit timeline** tab; location details on the **Trip audit** tab. No duplicates.
- End trip (En Route → In Progress) is allowed **only within 50 m** of the customer site. Otherwise refused.
- Road distance and expected travel time are calculated by the app's web trigger (route service), not by Jira.
- Site Coordinates can be edited in Jira before En Route. See the 24 December decision on manual pins and the deployment status in state.md.
- Do not add people to the space (roles are fine).

## Site facts

- Site: `mgtechdemo.atlassian.net` (demo site, JSM Premium). cloudId `471482bd-fced-4aab-acdd-db9b03bd040e`.
- Project **FV**, id `11924`, company-managed service space. Service desk id `601`.
- Work type **Field Visit**, id `10755` (only type in the space; issue type scheme 14896).
- Workflow **FV: Field Visit Workflow** (scheme 11809). Screen scheme 12154, issue type screen scheme 11807.
- **Field schemes are enabled on this site**: a field only shows in FV once it is added to field scheme **302** (`PUT /rest/api/3/config/fieldschemes/fields` with `{ "<fieldId>": [{ "schemeIds": [302] }] }`). Global field contexts cannot be deleted or made project-only.
- REST quirk found in testing: a plain `PUT /rest/api/3/issue/{key}` changed fields that are on no edit screen (admin account). Screens only make fields read-only in the UI. Hence the app's own read-only custom fields.
- Jira number fields round to 3 decimals, so coordinates are stored as text `"lat, lng"` with 6 decimals.
- Forge Custom UI iframes do not allow the `geolocation` permission, so GPS is captured on a normal hosted web page, not inside Forge UI.
- Old space **Field Trip Test (DIST)** is untouched; FV is the real one. Test tickets FV-1 (at Visit Complete) and FV-2 (Open) can be deleted later.

## Workflow (live)

Statuses: Open (1) → Assigned (10842) → En Route (10893) → In Progress (10005) → Visit Complete (10894) → Closed (6); Cancelled (10035). Linear: no "any status" transitions.

| Transition (id) | From → To | Who may run it | Native checks in place | Field Trip app check |
| --- | --- | --- | --- | --- |
| Assign technician (11) | Open → Assigned | Anyone the space allows | Assignee + Visit Region required; screen "FV: Assign Technician" (12950) | — (the app stamps time/dispatcher on every assignee change, FT-P1) |
| Reassign technician (71) | Assigned → Assigned | Anyone the space allows | Added 10 Dec (FV workflow v14). Copy of 11: screen 12950, Assignee + Visit Region required, Dispatched By post function. The app uses it for every reassign before Start trip | — (same stamps as 11) |
| Start trip (21) | Assigned → En Route | Assignee, or the app (role atlassian-addons-project-access, id 10003) | Trip Start Coordinates (13672) + Trip Started At (13645) required | FT-V1 genuinely on route |
| End trip (31) | En Route → In Progress | Assignee, or the app | Trip End Coordinates (13673) + Trip Ended At (13650) required | FT-V5 within 50 m |
| Complete visit (41) | In Progress → Visit Complete | Assignee only | Work Summary, Customer Sign-off Name, Customer Signed Off, Revisit Required required; native "forms submitted"; screen "FV: Complete Visit" (12951) | FT-V2 proof complete |
| Log feedback and close (51) | Visit Complete → Closed | Anyone the space allows | Feedback Call Date + Feedback Call Outcome required; sets resolution Completed (10009); screen 12952 | FT-V4 rating when reached; FT-V3 optional, off |
| Cancel visit (61) | Open, Assigned, En Route → Cancelled | Anyone the space allows | Cancellation Reason required; sets resolution Cancelled (10008); screen 12953 | — |

Customer-facing status names: Request received, Technician assigned, Technician on the way, Technician on site, Work completed, Closed, Cancelled.

**Assignee lock (7 Dec 2026).**
- From Start trip on, nobody can change the assignee. Statuses En Route, In Progress, Visit Complete, Closed and Cancelled carry the workflow status property `jira.permission.assign.user` set to the app's Jira account (`712020:638d53dc-426a-47af-add0-6684eee849f1`). Admins are locked out too, so only the app may assign.
- Jira still lets someone clear the assignee through an edit. When that happens, the app's issue-event trigger puts back the technician from the ticket history. Tested on FV-1: restored within 3 s.
- Open and Assigned stay free. Every change there restamps Technician Assigned At and Dispatched By.

## Fields

### Owned by the app (must end up as Forge `jira:customField` with `readOnly: true`; current Jira fields are placeholders)

| Field | Id | Type | Written at |
| --- | --- | --- | --- |
| Site Coordinates | customfield_13674 | Text "lat, lng" | Automatic lookup or a Jira edit before En Route. See the 24 December decision. |
| Technician Assigned At | customfield_13677 | Date time | Every assignee change while Open or Assigned: Jira's time of the latest change, from the ticket history; cleared when unassigned; frozen from Start trip on |
| Dispatched By | customfield_13676 | User | With Technician Assigned At: who made that change |
| Field Technician | customfield_13675 | User | Start trip |
| Trip Started At | customfield_13645 | Date time | Start trip (ticket enters En Route) |
| Trip Start Coordinates | customfield_13672 | Text | Start trip |
| Trip Start Map | customfield_13646 | URL | Start trip |
| Dispatch Time (min) | customfield_13652 | Number | Start trip: ticket Created → Trip Started At (En Route), whole minutes as the ticket shows the two times |
| Trip Start GPS Accuracy (m) | customfield_13644 | Number | Start trip (precision of the reading; nice to have, on no screen) |
| Travel Distance (km) | customfield_13654 | Number | Start trip: road distance start → Site Coordinates from Ola Maps; its proof (request id, time asked, pin used) is kept in `fieldtrip.capture.start` |
| Trip Ended At | customfield_13650 | Date time | End trip (ticket moves to In Progress) |
| Trip End Coordinates | customfield_13673 | Text | End trip |
| Trip End GPS Accuracy (m) | customfield_13649 | Number | End trip (precision of the reading, not distance) |
| Trip End Map | customfield_13651 | URL | End trip |
| Arrival Distance From Customer (m) | customfield_13655 | Number | End trip: straight-line metres end → Site Coordinates |
| Travel Time (min) | customfield_13653 | Number | End trip: Trip Started At → Trip Ended At, whole minutes as the ticket shows them |
| Visit Completed At | customfield_13658 | Date time | Complete visit |
| Completed By | customfield_13678 | User | Complete visit |
| On-site Time (min) | customfield_13657 | Number | Complete visit: Trip Ended At → Visit Completed At |
| Proof Submitted At | customfield_13679 | Date time | Complete visit: latest of 2nd qualifying photo / checklist submission |
| Visit Closed At | customfield_13680 | Date time | Log feedback and close |
| Feedback Logged By | customfield_13681 | User | Log feedback and close |
| Audit Flags | customfield_13682 | Multi-select | When an exception is detected |
| Audit Notes | customfield_13683 | Paragraph | When an exception is detected (append only) |

Dropped (not on screens, app need not write): Geofence Result (13656), Expected Travel Time (13685: a prediction; app fields hold facts only, Harsha 7 Dec 2026). Trashed: the old numeric lat/long fields.

### Owned by people

Site Address (13636, required on the portal form), Visit Type (13640, required), Visit Region (13684: North/South/East/West/Central placeholders; the site's shared "Region" field 10829 is NOT used), Preferred Visit Date (13641), Work Summary (13659, technician's notes of work done, not the ticket summary), Customer Sign-off Name (13660), Customer Signed Off (13661), Revisit Required (13662), Feedback Call Date (13663), Feedback Call Outcome (13664: Reached / Not reachable / Declined), Customer Rating (13665: 5..1), Customer Feedback (13666), Cancellation Reason (13667).

### Screens

Create 12947, Edit 12948 (includes Site Coordinates as of 24 Dec 2026, no audit, completion or feedback fields), View 12949 with tabs: **Visit details**, **Visit timeline** (Field Technician, Dispatched By, Technician Assigned At, Trip Started At, Trip Ended At, Visit Completed At, Completed By, Proof Submitted At, Visit Closed At, Feedback Logged By, Customer Rating, Customer Feedback, Audit Flags, Audit Notes), **Trip audit** (coordinates, maps, durations, distances, accuracy), **Completion & feedback**.

## Other space config (live)

- Request type **Book a field visit** (id 1303), portal group General. Form: Summary, Site Address*, Visit Type*, Preferred Visit Date, Description, Attachment. Email channel cannot create visits (required address), by design.
- Jira form **On-site completion checklist**: internal, locks on submit. FT-V2 checks that it is attached and submitted.
  - **Questions (7 Dec 2026, 7 in all):**
    - Required: Safety check done before starting work, Fault diagnosed, Parts or materials used, Equipment tested and working after repair, Site cleaned and left safe, Customer shown the completed work.
    - Optional: Follow-up details.
  - **Removed:**
    - "Work performed" and "Any follow-up needed" duplicated the Work Summary and Revisit Required fields.
    - The photos question is covered by FT-V2's photo check.
  - **Screen fields stay:** Work Summary, Revisit Required and the sign-off fields stay on the Complete visit screen. Only the assignee runs that transition, either in Jira or on the phone.
  - **Not attached automatically.**
    - Linking a form to a request type publishes it on the customer portal, so customers would have to answer it when booking.
    - The only built-in way to add a form internally on create is an automation rule, which the rules above exclude.
  - **How the technician adds it:**
    - On the phone, Complete visit shows the checklist with "Fill in", which attaches it as the technician and opens it.
    - In Jira, they add it from the ticket's Forms.
- SLAs (no pauses, "Sample 9-5" calendar 59, placeholder targets): Time to dispatch 2h (Created → Assigned), Time to start trip 1h (Assigned → En Route), Time to arrive on site 8h (Created → In Progress), Time to resolution 16h (Created → Visit Complete; shared field name, id 166), Time to collect feedback 16h (Visit Complete → Closed). Cancelled stops all.
- Queues: All open, Assigned to me, All field visits, Unassigned visits, Waiting to start trip, Technicians en route, Technicians on site, Awaiting feedback call, Audit exceptions (Audit Flags not empty, arrival > 50 m, no sign-off, revisit, low rating, not reachable), SLA breached.
- Features turned on: Customer and organization profiles, Customer sentiment analysis. CSAT email on resolution stays on.
- Automation: all five "FV: …" flows are **disabled** (to be deleted once the app ships). Some site-wide flows from other teams still fire on FV (e.g. "Rovo Rule").
- Rovo agent **Field Visit Auditor** (Rovo Studio, live v3): knowledge = Jira project FV only; read-only tools (Search by JQL, Get work item, Get changelog, Get ticket attachments, Search fields); "Think deeper" reasoning. Answers the 8 questions per ticket or per region/technician/period, lists exceptions, falls back to the changelog when a field is empty and labels those values "from ticket history".

## Field Trip app: what it must do

### Module 1: Start trip / End trip capture

`jira:issueAction` Start trip / End trip (assignee only, matching status) → resolver mints a single-use HMAC token (issueKey | accountId | action | expiry 10 min; secret in a Forge env var) → `router.open()` to the hosted capture page → page gets `navigator.geolocation` (high accuracy, 20 s timeout) → POST to the `trip-capture` web trigger → web trigger validates token, status, assignee → writes fields asApp → runs transition 21/31 asApp (roll back fields if it fails). Start trip then redirects to Google Maps directions to Site Address. Raw payload is kept as entity property `fieldtrip.capture.start|end` (forensics; configurable retention, default 24 months).

- **Site located** (on create and Site Address change): geocode Site Address → Site Coordinates. No confident match → flag "Site location not resolved" and a "Set site location" pin action in the app's panel (the only way a person sets it; logged).
- **Start trip** writes: Trip Started At, Trip Start Coordinates, Trip Start Map, Field Technician, Trip Start GPS Accuracy, Dispatch Time, Travel Distance (road). Refused if Site Coordinates is empty.
- **End trip**: Arrival Distance = haversine end → site. **> 50 m → refuse, write nothing, page says "You are n m from the customer address."** GPS reading worse than ±50 m → page retries up to 3 times, then refuses. Within 50 m: writes Trip Ended At, Trip End Coordinates, Trip End GPS Accuracy, Trip End Map, Arrival Distance, Travel Time.

### Module 2: validators (`jira:workflowValidator`, fail closed)

| Id | Transition | Passes only when |
| --- | --- | --- |
| FT-V1 Genuinely on route | Start trip (21) | Run by the app from the web trigger with a capture record < 120 s old from the current assignee; Site Coordinates set; GPS ±100 m or better; route service returns a driving route (0 km counts). Start trip can be tapped anywhere, even at the site (Harsha, 7 Dec 2026); a space may opt in to a minimum distance from the site (`startMinDistanceFromSiteM`, default 0 = off) |
| FT-V5 Within 50 m | End trip (31) | Run by the app with a fresh capture from the assignee; Arrival Distance ≤ 50 m; GPS accuracy ≤ 50 m |
| FT-V2 Proof complete | Complete visit (41) | ≥ 2 `image/*` attachments uploaded by the assignee after Trip Ended At; checklist form attached and submitted |
| FT-V4 Rating when reached | Close (51) | Outcome ≠ Reached, or Customer Rating set |
| FT-V3 Independent feedback | Close (51) | Optional, off by default: closer is not Assignee / Field Technician / Completed By |

These are implemented as **one** workflow validator ("Field Trip visit check") in the Forge app `issue-prioritizer/` (`src/lib/workflow-validator.js`, rules in `src/lib/visit-rules.js`). It picks the space from the issue's project and the stage from the target status. The capture-record contract is in `src/field-visit-config.js` (captureKey).

### Module 3: post functions (`jira:workflowPostFunction`, asApp, server time, write once)

FT-P1 on every assignee change before Start trip (Technician Assigned At, Dispatched By; built as the app's issue-event trigger, 7 Dec 2026) · FT-P2 on Complete visit (Visit Completed At, Completed By, On-site Time, Proof Submitted At) · FT-P3 on Close (Visit Closed At, Feedback Logged By) · FT-P4 on Cancel (Audit Notes line). Failed write → retry ×3, then Audit Notes "Stamp failed: <field>".

### Module 4: audit flags (Forge `trigger` on issue updated/assigned/attachment events, project FV)

Add an Audit Flags value + one dated Audit Notes line + one internal comment; never remove flags (admin clearing is noted). Thresholds in the app's admin page.

Trip data edited outside app · Technician changed mid-visit (En Route/In Progress) · Site location not resolved · Start trip refused (which check) · End trip tried beyond 50 m of customer · Low GPS accuracy at End trip · Travel time far from expected (open: its basis, Expected Travel Time, was dropped on 7 Dec 2026) · Proof submitted late or missing (> 15 min after completion or photo deleted) · Customer did not sign off · Revisit required · Low customer rating (1–2) · Customer not reachable for feedback.

### Module 5: making Jira aware

`jira:issuePanel` Visit panel (map: site, start, end pins + 50 m circle; 8-question timeline; expected vs actual travel; refused attempts; Set site location) · `jira:issueContext` one-line glance ("En Route since 10:42, 6.1 km, ETA 18 min") · `jira:issueAction` Start/End trip · `jira:entityProperty` indexed (ETA, refused-attempt count, capture source) for JQL queues like "En Route past ETA" · `jira:dashboardGadget` regional manager view · `rovo:action` so Field Visit Auditor can pull a ticket's capture trail. No Jira automation anywhere.

### Security / non-functional

Read-only app fields (migrate: add to field scheme 302 and the view tabs, rename old fields "… (legacy)", repoint queues). Scopes: read/write:jira-work, read:jira-user, manage:jira-configuration, storage:app, Forms read. Egress: capture page + route/geocoding service (Google Maps Platform assumed; key in Forge env var). Web trigger p95 < 3 s, validators < 2 s. No coordinates in logs. Location notice on the capture page.

## Acceptance criteria

- Technician can start/end a trip from a phone browser; 6-decimal coordinates; server times.
- Start/End trip impossible from the ticket, API or bulk change by any person, admins included.
- App fields can't be changed by API; any change that lands raises "Trip data edited outside app".
- Complete visit refused without 2 on-site photos + submitted checklist (message names what's missing).
- Start trip refused with no route / weak GPS (not at the site, by default); End trip refused beyond 50 m; each refusal on the panel and as a flag.
- Every audit flag can be triggered on a test ticket and shows in Audit exceptions.
- For a fully worked test ticket, Field Visit Auditor answers all 8 questions with no "not recorded" / "from ticket history".
- Panel, glance and gadget match the fields; no automation, no third-party app.

## Rollout

1. Build, `forge deploy`, install on mgtechdemo (FV only).
2. Create read-only fields, migrate screens and queues.
3. Add the validator(s) and FT-P1..P4 to FV: Field Visit Workflow (keep native validators).
4. Run acceptance on a fresh ticket; delete FV-1 and FV-2.
5. Delete the five disabled FV automation flows.
6. Android app later: same web trigger/token flow + mock-location detection.

## Open decisions (ask Harsha)

- **Customer sign-off method**: one-time code sent to the customer and typed by the technician (recommended), drawn signature attached as an image, or the current Yes/No.
- Rename "Work Summary" to "Work Done"? Add "Parts needed" (required when Revisit = Yes)?
- Real Visit Region values.
- Route/geocoding provider and who pays for the key; egress approval.
- Final thresholds for travel-time ratio and late proof (50 m arrival radius is agreed).
- HR/legal sign-off on the location notice and 24-month retention.
