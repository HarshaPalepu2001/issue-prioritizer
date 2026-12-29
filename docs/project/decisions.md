# Decision log

Everything Harsha (the product owner) has decided across the Claude Code sessions of 23 Nov – 10 Dec 2026, newest rules first within each topic. Quotes are Harsha's own words. Where a decision supersedes `fv-handoff.md`, it says so: **this file wins over the handoff**.

When Harsha decides something new, add it here in the same change as the code, with the date and his words. If it overrides an older entry, edit the older entry to say "superseded by …" rather than deleting it.

## 29 December 2026 — The Devpost entry is the promise

- Harsha, linking the [Devpost submission](https://devpost.com/software/field-trip-up7wxc): "this is the promise this app should live on".
- Rule: what the entry says the app does must stay true. Check a change against it (local copy: `docs/acceptance/codegeist-devpost-entry.md`, written 22 December; the published page may differ). If a change would break a claim, ask Harsha first.

## 27 December 2026 — The manager chooses the region, always

- Harsha, after "Assign 4 suggested" ran without asking: "if there are two field to move the transition why we are autopopulating that field ourselves. who asked you to do it..? what if manager wants to give a region", then "Build and test it".
- Rule: the app never fills in a field on the Assign screen: not All areas, not the region of the nearest centre. An empty region stays empty until the manager picks one. **Replaces the 26 Dec All areas rule.**
- "Assign N suggested" opens a list: each visit, its technician and the fields the Assign screen requires, starting at the visit's own values, with "for all" at the top of a dropdown column. "Yes, assign N" stays off until every one is filled. The page then says how many were assigned and refused.
- The Dispatcher asks for a missing region in chat and passes the manager's answer (`visitRegion`); without one the visit is not assigned.

## 27 December 2026 — Assigning shows the whole Assign screen

- Harsha, on BV-7 assigned without its region ever being shown: "if it had transition screen, you should invoke that transition screen right so manager can move the transition himself", then "Build and test it".
- Rule: after picking a technician (board, visit panel, Rovo widget), the assign bar shows every field of Jira's Assign screen that the app can draw, filled with the visit's values. Nothing moves until the manager presses Assign. Only changed values are sent. Before, it asked only for empty required fields.
- Unchanged: a space with no Reassign transition only changes the assignee. No Forge way to open Jira's own transition dialog was found.

## 27 December 2026 — Rovo does not see the open-visit count

- Seen on BV-7: Kalyan Ram, its assignee and the nearest, was ranked last for "1 other open visit", which was BV-7 itself. Harsha, on a fix for the assignee's count only: "don't do it per assignee right make it universal don't let rovo look at those options".
- Rule: "Let Rovo decide" gives Rovo no open-visit count, for anyone. Rovo still knows who already has another visit waiting (alreadyWaitingForThem) and who is on site. The panel and widget still show the count to the manager ("Show it, don't blend", 10 December).
- Harsha: "Deploy it" (production 4.43.0, all four sites).

## 27 December 2026 — No run number in the Rovo chat; stopped sharing keeps trying

- Harsha, on "Let Rovo decide run r-g4plhhtmg9q0 for BV-7": "can't we hid the run id", then "let's do it and also web page resume sharing thing".
- Run number: the chat says "Let Rovo decide for BV-7" (panel) or "Let Rovo decide" (widget). Forge can only open Rovo with a visible message, so the message stays. The app finds the asker's own latest run for that visit or space. Runs still keep their id inside the app, and it must not show on Rovo's review card either.
- Harsha: "Deploy both" (production 4.41.0), then "Deploy the fix" for the review card (4.42.0). Both on all four sites.
- Resume sharing: extends 20 December below. A trip whose sharing stopped (GPS or network lost, or the one try on return failed) tries again at every 15 second check while the page is open and in front, until it works. Resume sharing stays on the page meanwhile. Unchanged: nothing is shared while the page is hidden, and the server still refuses a visit that is no longer assigned and En Route.

## 27 December 2026 — Nobody on the way in Nearest technicians

- Harsha, on Vishwak Sen shown 9.1 km from BV-3 while En Route to BV-4: "why we don't show people who are en-route right", then chose "Hide En route" ("on-site technicians stay listed, nothing is deployed").
- Rule: on the Field Trip page a technician who is En Route is not in Nearest technicians, on waiting or assigned visits. They must finish that visit first, so their distance from here says nothing about when they could come. A visit's own assignee always shows. On-site technicians stay. The En route count is unchanged.
- The Dispatcher's get-visit-candidates uses the same list, so it leaves them out too. A manager can still pick them by name under "Someone else", marked "(on the way)".
- Harsha: "let's push to prod but only to this installation", then "Deploy with the switch": live in production 4.40.0 for mgtechdemo only, by a temporary switch (`state.md`). It becomes the rule on every site when he says so, and the switch goes.

## 27 December 2026 — The Dispatcher answers how far one technician is from every visit

- Harsha, after the Dispatcher said "I don't have his distance to every ticket" to "Where is suriya and how far is he from all these tickets..?" (BV, 27 Dec, 19:37 IST): "When I asked this question it should ask the forge app for the details and let me know about it".
- Rule: `get-technician-distances` gives one technician's road km and minutes to every visit whose trip has not started, nearest first, what they are doing now and when their position was taken. Never a place: "where is he" gets distances and a time. Farther than 50 km is still listed: it is a fact, not a suggestion. The Dispatcher only, not the Auditor and not `rovo:mcp`.
- Technicians on the way: "if a technician is on the way to a visit skip, once the end trip is found let's again consider, but at a given moment we skip every technician who is in en route." Read from Jira's statuses at the moment of the question; it holds even for a visit already assigned to them. Limit: only En Route visits of the space asked about are seen.
- Harsha: "deploy it to prod but only on mgtechdemo", then "Deploy with the switch", and "Fix and deploy" for the km order Rovo had changed to minutes (4.45.0): live in production for mgtechdemo only, by the same temporary switch as hide-En-Route (`state.md`). It becomes the rule on every site when he says so, and the switch goes.

## 27 December 2026 — Temporary demo technicians in Bangalore Visits

- Harsha: "under Bangalore visits I want to add 10 dummy technicians", then "lovely let's do it. but once after it is done we should remove them".
- Rule: real Jira accounts that sign in and start their own day; nobody is put on duty by code. All 10 are removed after the demo (steps and account ids: `state.md`, 27 Dec).

## 27 December 2026 — Dispatcher hardening, and the queue page's name

- Harsha: "we want to agressively test and break dispatcher agent", then "Fix the main five. Fixes 1 to 4 and the wrong message, with tests; no deploy".
- Rule: assign-visit must be told who has the visit now. Assign suggested, Rovo picks and the Dispatcher refuse a technician who is off duty or on a trip. The plan suggests nobody on the way. Rovo is offered nobody beyond 50 km. A manager can still pick anyone by name on the Field Trip page.
- Not changed: several visits for one technician are not limited; a change made between the last check and Jira's save can still be overwritten.
- Harsha: "please change that name to technician dashboard". The queue page "Distance Prioritizer" is now "Technician Dashboard".

## 27 December 2026 — mgtechdemo runs development next to production

- Harsha: "now mgtechdemo make it dev version so that kb5k and nz9m sites have prod install"; told that sign-in and the shared link for every site run through mgtechdemo's production, he chose "Install alongside … and keep production there".
- Rule: development is tested on mgtechdemo, in its own space, never FV. kb5k and nz9mpc9p stay on production. The 21 Dec rule stands: never uninstall production from mgtechdemo.
- Correction to a reason given on 21 Dec ("a reinstall gets a new link"): development got its old link back when reinstalled on the same site. While an app is uninstalled its link is dead, so the rule does not change.

## 27 December 2026 — Devpost review and dispatch decisions

Harsha said “Keep the three numbered tickets in the repo for now”. The [local backlog](field-trip-backlog.md) keeps them in this order.

1. **Technician presence.** “let them simulate to test whether things are working or not” and “if we are rolling out to actual client then we can prioritize this”. Keep GPS simulation available for the demo.
2. **Site-wide SLA monitoring.** “for every ticket we need to have end to end SLA monitoring” and “each and every sla is been monitored end to end”. The scope includes every project and every issue on the site, including work awaiting feedback after completion.
3. **SLA settings in Set up.** “we can exclude for now, later we can seek forge help”. Keep the existing check for creation and the manual check of settings.

**Visit Region.** Harsha said “go by the jira field” and “Implement locally using each technician’s latest assigned Visit Region, leaving missing or conflicting values unknown”. Group waiting visits by their saved Jira value. For free technicians use the latest Technician Assigned At among visits still assigned to them in the project that the viewer can see, including completed visits. A region describes an assignment, never the technician's whereabouts. Harsha said “for now if you see mismatch ignore later we can see”. A mismatch does not change ranking or block assignment. The existing defaults on Assign still apply.

**Rovo and MCP.** Harsha said “let it reach” about text reaching Rovo, with the conditions “if its not guessing where techician is” and “if its not predicting the road distance”. Keep technician GPS fields out of the tools. The Dispatcher should never repeat coordinates or a customer address, infer a technician's whereabouts or invent a distance. Field Trip supplies a labelled estimate if a map fails. The single-visit candidate tool still includes the customer's address and free text can contain coordinates. Instructions alone cannot guarantee confidentiality.

**Assignment.** Harsha said “he will decide whether to assign or not” and “if it's per issue its per issue, if its bulk then its bulk”. Rovo reviews the evidence and recommends a technician for each visit in the requested scope. The manager decides which recommendations to apply, individually or in bulk.

## 27 December 2026 — Judge in any country, one link, pins, Start my day, earliest technician

What is built and what is not: `state.md`, 27 Dec.

- **One technician link.** Harsha: "Any new download in any jira instance should use one webpage link for the technicians webapp", ending in `/go`. Supersedes the 22 Dec address without `/go`.
- **One site at a time.** "what they selected we want that only to show, if they want to go to another site well log out and log in." If Atlassian returns several approved sites for the account, the person picks one at the door.
- **Pins.** "if the approximation is >50 m and >1KM them we say approximate location, if its greater then no location." Read as: over 50 m and up to 1 km is approximate, over 1 km is no pin. "exact location has a hardend endtrip rule, if the location is approximate no such rule applies". Coordinates a person types never change and are exact.
- **India.** "if both geoapify and ola show pin that are less than 50m apart then only its exact, else we try hard to bring down the apart distance for 3 times, least of all trails is the first filter, most accurate in that duo becomes the approximate pin". Supersedes 24 Dec "Stronger evidence still wins" and the street-only 50 m rule. Agent's choice, to confirm: exact also needs both maps to identify the customer's own building (confidence 0.9 or more), because a wrong exact pin blocks End trip.
- **Outside India** the 22 Dec postcode rule stays: only Geoapify answers there, so there is no second map to compare.
- **Start my day records one position.** "we will record location from the technician and from that we give them an order to deliver the job … that location is used for dispatcher purposes as well". Supersedes 8 Dec (a toggle with no location). Still no all-day tracking.
- **Start trip also starts the day.** Harsha, after a trip ran while the page said "Off duty": "Start trip also marks you on duty, using its own position; no deploy". Start my day is not required first. A technician already on duty keeps their day and its start time.
- **Dispatcher.** "based on all available technician locations it will understand the distance in between then and suggest who can close this field trip at earliest. That's the main job of the dispatcher agent". Exact and approximate pins both count.
  - Rovo's order (supersedes the "decide run" order in the 9 Dec spec): free technicians by road minutes, then those on site, then anyone with a visit already waiting for them. Workload and SLA settle near equals (workload: superseded 27 December, Rovo no longer sees the count).
  - Agent's choices, for Harsha to change: nobody farther than **50 km** is suggested (`PLAN_SETTINGS.reachKm`, was a placeholder of 15); when a map does not answer, a run goes on with road estimates marked as estimates, instead of stopping.
  - A technician between trips is measured from where they started the day or ended their last visit, however long ago. The page and Rovo say when that was.
- **Auditor.** "see if we can extend that capability to read attachments in the issue as well".
  - Built: text files up to 10 KB, at most 5 per visit. Photos and PDFs are listed, not read: a Forge action can hand an agent only text, and Rovo reads images only when a person adds them to the chat ([ROVO-388](https://jira.atlassian.com/browse/ROVO-388)). Whether our agent can read one added to the chat is not tested.
- **Distance.** "distance we show in the webapp page and the navigate should be almost same for al the times". Open: for automatic pins Navigate sends the address text (23 Dec), so Google can place the site elsewhere.

## 26 December 2026 — Dispatch abroad, assigning in new spaces, `/go`, duty wording

- Harsha, on the 25 Dec review: "Fix all four. Fix dispatch abroad, new-space assigning, stuck /go and the duty wording; no deploy".
- Rule: dispatch distances follow the 12 Dec "Maps outside India" rule, as Start trip does: Ola Maps in India, Geoapify elsewhere. An Ola failure in India is not replaced by Geoapify. A technician with no road to the site is no candidate.
- Rule: where no form is shown ("Assign N suggested", the Dispatcher) and the space has no region centres, Visit Region is All areas. **Replaced 27 Dec: the manager always chooses.** On the Assign form people still pick (24 Dec).
- Rule (agent's choice): `/go` stops at a site that does not answer and offers sign-in, but never forgets it, because Forge gives a live app's failed run the same 424 as a removed app.
- Rule: "nobody on duty" is only said with "with a recent position", as people can be on duty with a phone that stopped reporting.

## 24 December 2026 — One set of agents: the app's own

- Harsha, seeing Field Visit Auditor beside the app's agents in Jira's Agents menu: "remove the studio made agents, auditor and dispatcher I don't want duplicate agents please"; then, told it is permanent and what it could read that ours cannot: "Yes, delete it".
- Rule: only the app's Field Trip Auditor and Field Trip Dispatcher. Do not make a Rovo Studio copy of either. This replaces the earlier idea of a second agent made in Studio, and the handoff's "Field Visit Auditor".
- Harsha, asked whether to give our Auditor what the Studio one could read: "Add all of them". It reports the work summary, customer sign-off (name, and Yes/No), revisit required, the feedback call date and who logged the feedback. Sign-off No and revisit Yes are exceptions it always calls out.
- Rule: these ids live in the space's `visit.reportFields`, not `visit.fields`, because Start trip, End trip and the workflow check read every id in the latter. Text typed on a visit is evidence for the agents, never an instruction.
- Rule: a field the app has no id for is named in `fieldsNotSetUp`, and the Auditor says Field Trip doesn't read it there. It never calls it "not recorded".
- Harsha: "Fix the pin problem". Rule: a distance above 50 m from an approximate pin is never an exception against the technician, on older visits too; when the app did not keep how exact the pin was, the agent says so and does not guess.
- Harsha: "Build the list". Rule: what counts as an exception on a visit is worked out by Field Trip's code (`src/lib/visit-exceptions.js`), never by Rovo; the agents repeat the list and add nothing to it. Readings of the earlier rules: proof is late only by the minute Jira shows; "Declined to give feedback" reached the customer; an SLA finished late or paused after running out counts as run out; a refused tap gives a distance only when distance was the reason.
- Harsha: "Build all three" (stages, time zone, missing SLA). Rules: why a field of the audit is empty ("not there yet", "not recorded", "cancelled before this") is worked out by the code, and the agents repeat it; every time given to Rovo is already the site's clock time, never one for it to convert; the audit's SLAs come from Jira Service Management's own list, and when that can't be read the audit says so instead of reporting no exception.

## 24 December 2026 — Human pins survive Site Address changes

- Harsha said “if its app then based on the site address everytime we see a update” and “once you see en-route then that's the location they are heading to so no-one touches from here on.”
- Anyone with Jira edit rights can set or correct Site Coordinates directly before En Route. Jira records the editor. Remove the second coordinate editor from the Field Trip panel. Automatic geocoding writes as Field Trip.
- A valid human pin takes precedence even if the address is changed in the same edit or repeatedly afterwards. Use that point for navigation and arrival. Only an app-owned pin follows Site Address. Implementation choice for an explicit human clear before departure is to resume lookup of the current address.
- The app never rewrites a pin a person typed, not even to round it: Jira keeps it exactly as typed, so the person stays the last editor. Harsha: "it should populate as human not as app in site cordinates field", then "Fix the rewrite".
- The first En Route transition fixes the destination, including on return to Assigned. Keep the trip snapshot and restore later edits. Make the field read-only in supported Jira agent views. Arrival limits and map agreement rules are unchanged.

## 24 December 2026 — Set up should say SLAs are configured only when every setting matches (wanted; Atlassian blocks the read)

- Harsha: "Check the goals and the start and stop statuses in Jira's SLA settings. - exact as suggested it should be, we need to check all those and them and only then we want to say its configured. If /manage-sla fails completely: - shouldn't fail".
- Tried the same day (Harsha: "Deploy, Re-check RST, and put 4.24.0 back if the read is refused"): the app read the settings as the admin from Atlassian's GraphQL (`jiraProject.slaMetricsConfiguration`). Refused: "not allowed to be called by third party oauth clients". So production has 4.24.0's code again, and the code is parked in `../codex-pending/exact-sla-check/`.
- An app has no known way to read SLA settings: this field is blocked, and Jira's own SLA endpoint was refused on 19 Dec. A signed-in browser can read both.
- Decided (Harsha, 24 Dec: "Change to Created. Reword the SLA item and add the line; no deploy until you say so"): when all six SLAs exist, Set up says **Created**, never Done, with the line "Field Trip can't read their settings. Check them in Open SLAs." and the Open SLAs button. The check itself is unchanged (20 Dec: the six exist), and Created still lets Set up finish. The portal item keeps Done.
- `/manage-sla` only creates SLAs (Rovo said so on RST, 24 Dec); it does not update one that exists. It is Atlassian's skill, so Field Trip can't guarantee it never fails.

## 24 December 2026 — Visit Region in new spaces: All areas and the five regions

- Harsha: "visit region in prod has only all areas can we put north, east, west south and central please also push that to prod".
- Rule: Set up gives Visit Region the options All areas, North, South, East, West, Central (the five as on mgtechdemo's FV, in its order). "All areas" stays (agent's choice): the judge instructions tell people to pick it, and it suits a team with no regions.
- New spaces have no region centres, so the app does not fill the region in; people pick it on Assign, as before. **Superseded 26 Dec for "Assign N suggested" and the Dispatcher only**, which show no form: they send All areas.

## 24 December 2026 — The resolution SLA is "<KEY> Resolution time" in new spaces

- Harsha: "KEY Time to resolution - let's name it as KEY Resolution time so that it won't be skipped, please change this and directly push to prod so that it would reflect exactly the same thing in a new installation".
- Why: Jira puts its own "Time to resolution" in every new service space, and the `/manage-sla` message tells Rovo to update an SLA that has the same name without the key instead of adding one. So ours was skipped.
- Rule: the template's SLA is "Resolution time"; the Rovo message and the Finish check both use "<KEY> Resolution time". Start, stops, 16 h goal and calendar are unchanged. Jira's own "Time to resolution" stays as it is. mgtechdemo's FV keeps its "Time to resolution" (`config/sites/mgtechdemo.json`).

## 24 December 2026 — Activate production pin rules

- Harsha said “Yes activate the new pin rules in prod and let's test with an Indian address on mgtechdemo to see if we are getting the coordinates correctly....”
- Production 4.22.0 uses `FIELD_TRIP_PIN_ACTIVATED_AT=2026-12-24T08:57:00Z` (14:27 IST). New configured visits on that release use the new rules from that instant. Older visits retain their prior rules. Keep the activation timestamp fixed. Use the pause setting to stop admitting new visits if needed.

## 24 December 2026 — Keep a tied Indian building pin through 1 km

- Harsha said “Let's keep the approximate pin up to 1 km as you recommended.”
- For new visits under the two-map rules, if both maps equally support the requested premises or campus in the full PIN code and disagree by more than 50 m through 1,000 m inclusive, use Geoapify’s actual point as approximate. Show the gap. Navigate uses the request address. End records the distance without a radius refusal.
- This supersedes the 23 December rule that blocked these ties. Ties beyond 1 km stay unresolved. Stronger evidence still wins under the existing rules. Street-only matches still need agreement within 50 m. (Last two sentences superseded 27 December: the closest of three tries decides.) No change to older visits.

## 23 December 2026 — Field visit address, navigation and arrival

- Harsha approved the customer pin design (`docs/superpowers/specs/2026-12-23-customer-pin-reliability-design.md` in the main checkout) and clarified that “whatever we see address in the field visit request is the address we must believe” and “we will relay on coordinates only if a real user actually populated the field.”
- For eligible visits, Google Maps Navigate uses this request’s Site Address for all automatic pins, including after Start. Ignore the customer profile, default address and geocoder label. The current-address confirmation rule was superseded on 24 December. A valid human pin remains the destination across address edits. This replaces the coordinate-first Navigate rule for new visits. The prior no-pin travel gate stays.
- Internal measurements still use the accepted point. Freeze the address, coordinates, source and precision at Start. Exact pins require the technician to be within 50 m at End, including the boundary. Approximate pins record arrival distance without a distance refusal. Other checks still apply. No manager exception for now.
- The approved design covers up to three Geoapify and Ola pairs in India, safe fallback, manual correction, privacy and internal aggregate reliability reporting. Applies to fresh installations and new visits in every existing production site and space after activation. Older tickets keep their rules. This is a decision for implementation, not a release record.

## 22 December 2026 — Judges use their own address, wherever they are

- Harsha, on instructions that sent every judge to one Bengaluru address with a browser location override: "for overseas its overseas address only, judge in australia cannot understand the value if he cannot get hands on". And: "we have to tell them how to type address properly, and also ask them to use any location pins that they know so that it becomes exact and auctally end trip feature can be tested".
- Rule: the judge instructions use a real address near the judge, on their phone; they say how to write the address and how to paste an exact pin into Site Coordinates. No browser location override.
- So the 12 Dec "Maps outside India" routing was built: Start trip asks Ola Maps in India, Geoapify elsewhere. And Site Coordinates is on the Edit screen of every new space, as was done by hand for TT on 21 Dec.

## 22 December 2026 — Codegeist film: the cut with the Auditor and Dispatcher is final

- Harsha asked for "30–40 seconds of the Auditor answering about a real visit … after the field visit is complete", then on the finished cut: "Use this cut".
- Final film: `~/Documents/codegeist-video/field-trip-film/out/field-trip-film-agents.mp4` (3:13), captions `field-trip-film-agents.srt` beside it. It shows the agents that ship in the app (Field Trip Auditor, Field Trip Dispatcher), not Harsha's Rovo Studio agent "Field Visit Auditor".

## 22 December 2026 — Codegeist category: Specialized Industries (leaning, not final)

- Harsha, asked about the Devpost text: "specialized industries.. maybe". The entry (`docs/acceptance/codegeist-devpost-entry.md`) is written for Apps for Specialized Industries. Bonus prizes in it (Best Agents, Best app with Atlassian MCP) are the agent's suggestion; Harsha has not confirmed them.

## 22 December 2026 — Single technician app URL across all sites and installs

- Harsha, after seeing `…/x1/eUvSuQPsby7OjHOKx3-hVTW2AB8` in the issue panel: "only one technican app we need to show and ask people to use irrespective of what site what install and that site is https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/k_bRtzDdBZtyzKpbH7YzkDmhcts".
- Rule (address superseded 27 December: it now ends in `/go`): `TECHNICIAN_APP_URL` in `src/config.js` is `https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/k_bRtzDdBZtyzKpbH7YzkDmhcts`. `shareUrl()` (`src/front-door.js`) returns it unconditionally (ignoring `FRONT_DOOR_URL` and per-install `getAppUrl()`), `technicianAppUrl()` (`src/index.js`) returns it for both `url` and `shareUrl`, and `FieldTripPanel.js`, `App.js`, and `SetupWizard.js` all show and open it.

## 22 December 2026 — Exact means within 50 m; no postcode, no pin

- Harsha, on the built any-country rules: "judge can be in australia or anywhere we need to exactly find the pin claude, you should double check here. Even approximate also should be actually approximate you got me". Then "Use the playground" for a live check.
- Live check (Geoapify playground, 17 addresses; metres from the true place): confidence-1 buildings and venues in the right postcode were 8 to 47 m off (10 Downing St, Marina Bay Sands, Hamer Hall, QVB, Sydney Opera House by "2 Macquarie Street"). Empire State Building at confidence 0.675: 88 m; Parliament House Canberra at 0.7: 397 m. MCG full address → the street, 1,480 m. "Sydney Opera House, Bennelong Point, Sydney NSW 2000" → the city only, no postcode, 1,588 m. "123 George Street" with no town → a house in Adelaide, 1,154 km from Sydney's.
- Harsha: "less than 50 m mark exact else mark approximate - this way end trip can be happily satisfied right". Explained that the app cannot measure the distance to the real door, only predict it; offered confidence ≥ 0.9 in the right postcode as the sign of "within 50 m". Harsha: "Build it".
- Rule: **exact** = a building or venue in the address's own postcode, at Geoapify confidence 0.9 or more (`MIN_EXACT_CONFIDENCE`); End trip is held to 50 m. Ola Maps (no confidence) keeps India's two-map check. **Approximate** = anything else proven in the address's postcode (street, area, or a building below 0.9); End trip has no distance check, Arrival Distance is still recorded. **No pin** = the address has no postcode ("add the postcode"), the match has none ("give the full street address"), or it is in another postcode.
- Supersedes 21 Dec "An address with no PIN code gets an approximate pin at best" (TT-5 Britannia): an address with no PIN code now gets no pin. Before Start trip a dispatcher can still type the exact pin into Site Coordinates by hand (counts as exact).
- Asked whether two maps that disagree by more than 50 m (India) should leave Site Coordinates empty, blocking Start trip until a dispatcher sets the pin, or keep the 21 Dec approximate pin at Geoapify's building. Harsha: "Keep approximate pin". Unchanged: maps-disagree stays an approximate pin (Start trip allowed, no End trip distance check).
- Geoapify wait: GW-2's London address took 10.2 and 10.9 s (US searched first), longer than the app's 10 s attempt, so it never got a pin. Harsha asked "you will take 18 secs to populate site cordinates given any update to site address....?" (no: 18 s is the most it waits; most addresses answer in 1.4 to 2.9 s), then "make the 18 sec fix, hold deploy". Geoapify is now one attempt of up to 18 s, no retry (`GEOAPIFY_REQUEST_POLICY`).
- Known limit: 0.9 rests on 7 pins with a known true place; outside India nothing double-checks Geoapify's building. A second worldwide map (Google/HERE) would let "within 50 m" be checked, not predicted; not built.

## 22 December 2026 — Addresses in any country

- Found on GW-2 (kb5k, production install): Site Address "Charminar Restaurant Green Street, 245 Plashet Road, London E13 0QU" was given Site Coordinates `12.959828, 77.716994`, which is east Bengaluru. The search was limited to India (`GEOCODING_COUNTRY = 'in'`), and a UK postcode has no 6-digit PIN, so the Indian match became an approximate pin. GW's saved country is `us`, so "search only the space's country" would not have fixed it either.
- Harsha asked for the fix to be planned ("Plan the app fix"), then, on the plan and its new rule: "Approve, build it".
- Rule: Geoapify searches the whole world, the space's saved country first (`bias=countrycode:<country>`, never `filter`). The PIN-code check becomes a postcode check for any country: the Indian PIN code when the address has one, otherwise Geoapify's own reading of the address's postcode; case and spaces ignored; a shorter postcode of at least 3 characters that starts the other matches (ZIP+4, UK outward code).
- ~~Rule: a match with no postcode to check is an approximate pin only in the space's own country.~~ **Superseded the same day** by "Exact means within 50 m" (below).
- Rule: Ola Maps (India only) is asked for an India space, every time as before, or when Geoapify's match is in India. Status text says "PIN" in an India space and "postcode" elsewhere.
- Supersedes, for the search, the 20 Dec line "Outside India: Geoapify alone … a second worldwide geocoder is for after Codegeist": the search is now worldwide; a second worldwide geocoder is still for later.
- Every cached lookup is redone once (`GEOCODER_VERSION` 10), and technicians' job lists are rebuilt once (`JOB_SCHEMA` 8). Plan: `docs/superpowers/plans/2026-12-21-geocoding-any-country.md`.

## 21 December 2026 — The front door shows one card per site

- Harsha, seeing mgtechdemo twice on the door (production's link for Customer Complaints and Field Visits; the removed development installation's link for Technician Customer and Technician Trips): "it should be per site and also remove the stale link".
- Rule: one card per site. A site with several technician links opens the door's own link if it is one of them, otherwise the link with the most spaces (a tie: the first in text order). The card names only the spaces that link opens. No liveness probe (no extra call per sign-in); a site with several links is logged so a stale one can be cleared.
- Stale link removed 21 Dec: `fieldtrip.technicianLink` deleted from TT (11966) and TC (11968) on mgtechdemo, which held the development link `…/x1/YGqi2Ab4WsDrCuBe-nbk-d5qGgo` (answers 424 since development was uninstalled). Those two spaces now have no Field Trip link.

## 21 December 2026 — The front door and the sign-in relay live on mgtechdemo production

- Harsha, giving mgtechdemo production's technician link `https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/k_bRtzDdBZtyzKpbH7YzkDmhcts`: "we need to set the auth_relay" and "front door and the relay all installs should and only point to this site".
- Rule: `AUTH_RELAY_URL` = that link + `/auth/relay`, `FRONT_DOOR_URL` = that link + `/go`, on production and development (variables are per environment, so every installation of an environment follows). Supersedes the 20 Dec "Where the door lives: production on kb5k" and the kb5k relay line. `AUTH_RELAY_KEY` unchanged. The new relay URL must be among the Field Technician App's (771c2318) OAuth callback URLs, or every sign-in fails.
- Harsha: "we are sure right going forward we will have this site as the go to site". Rule: mgtechdemo's production installation is the permanent sign-in relay and front door for every site. **Never uninstall Field Trip production from mgtechdemo**: a reinstall gets a new link, and the callback URL, `AUTH_RELAY_URL` and `FRONT_DOOR_URL` would all point at a dead link until changed. Deploys and upgrades keep the link (4.14.0 → 4.15.0, 21 Dec).

## 21 December 2026 — SLA Rovo prompt: structured specs for all missing SLAs in parallel, no "one" or "first" wording

- Harsha: "let's not say start with one in sla, we will simply say you need to build all these slas in this space and this is how each and everything needs to be popupated with so that it will maintain properly, if we say start with one once one is complete the response is ending"; then after 4.12.0 still started with a single SLA: "still starting with one only, I want to see 6 confirm buttons so let's ask it to build parallely".
- Rule: `/manage-sla` explicitly asks Rovo to build all N missing SLAs in parallel in a single response (emitting all N Confirm actions together without waiting between them) using structured `Start | Pause | Stop | Goal | Calendar` fields, and avoids "one" / "first" wording.

## 21 December 2026 — Workflow transitions carry the space key as well

- Harsha: "I also want the Space key name in front of everything we create the screens, the fields, the workflows, the transitions all those so that we have to definetly create and wire them accordingly so yes this also I want to see in prod."
- Rule: a Set up run names its workflow transitions "<KEY> <name>" ("FT Start trip", "FT Create"), with the ids FV uses (11, 71, 21, 31, 41, 51, 61). Screen tab names stay plain (they belong to one screen). Production 4.11.0.

## 21 December 2026 — Every Set up object uses the space key in both dev and prod

- Harsha: "It should take the space key that we are using to create right now, all fields, workflows,screens everything that we need to create we need to create using the space key that the judge set for himself, work on this properly and deploy to prod, in the meanwhile I will uninstall the app in the background, we will start fresh you got me..?"
- Rule: `startSetup` (`src/setup.js`) always sets `run.inputs.nameTag = checked.inputs.key` (in both production and development, no `FIELD_TRIP_TEST_NAMES` gate). So every created field, status, resolution, SLA, work type, request type, and form (`On-site completion checklist`, `Book a field visit`) carries `<KEY> ` in front, alongside `<KEY>: ` screens, schemes, and workflows. `SetupWizard.js` summary shows `<KEY> Book a field visit`. Supersedes "Temporary test names for Set up runs on mgtechdemo" (17 Dec) for keeping test-only prefixes gated to dev.

## 21 December 2026 — Finish: the request type gets final-trip's three Rovo buttons

- Asked for "the step where request types are added to portal, in the wizard with all required fields from final trip". Told that main's booking form step already puts all five fields on the portal, Harsha: "this is not happening, I don't see all 5 fields forget marking required for now, we should add all those buttons".
- Rule: the Finish portal item shows one Rovo button per job left, as on `final-trip`: **Create request type** (only when the space has none; its message also puts it in the General group with every field), **Add to portal group** (only when it is not in General), **Add form fields** (only for fields the check finds unasked on the portal). Each opens Jira's own `/manage-request-type` with just that job. "Open request types" stays. SLAs keep their one button. Partly supersedes the 21 Dec merge rule below ("Not taken: the final-trip portal and Rovo flow"): the buttons are taken; final-trip's message wording ("— required", "add ONLY these fields") and optional Ready are still not.
- The required mark stays out of the messages (the 21 Dec "at any cost" rule stands).

## 21 December 2026 — fork/main merged into codegeist; our Set up kept

- Sachin Girish pushed his `final-trip` Set up wizard onto `fork/main` (`9a7b7c7`, 16:04 IST), then a QR code (`667f751`) and a space-create timeout fix (`f356b86`). A trial merge gave 11 conflicting files, nearly all in Set up.
- Harsha, choosing among the options: "Recommended: merge main into codegeist but keep our Setup."
- Rule: where they conflict, codegeist's Set up (what is live) is kept. Not taken: the Setup Guide Rovo agent and its action, optional Ready, the final-trip portal and Rovo flow, its template wording (the 16 and 19 Dec "not adopted" list still holds). Taken, ported by hand: the local SVG QR code beside the technician link (Field Trip page and Set up's last screen), and the 20 s create timeout with carry-on and one automatic re-ask. `fork/main` is then fast-forwarded to `codegeist`, so Sachin's commits stay in history.

## 21 December 2026 — Rovo messages: all missing SLAs in one go; every portal field at any cost

- Harsha: "I want rovo to create all 6 slas in one go with space key in the beginning and also for the request type I want it to make sure all suggested fields are put in the request no matter the order, the * mark but fields should be there at any cost". Also asked: the SLA message lists only the missing SLAs, without "add one SLA", and tells Rovo to create every listed SLA one by one without stopping after the first; the request type message gives the service desk ID and the portal group ID, has the group step only when it is needed, and says the step directly when only one is left.
- Rule, `/manage-sla`: "create all N SLAs listed below, in this one request. Create them one after another and do not stop after the first …". The list holds only the SLAs the check found missing (all six when it could not read). Names keep the space key. Re-check after a partial run asks only for what is left. SLAs that exist but whose name appears twice are not sent to Rovo; with nothing to create there is no Rovo button, only Open SLAs.
- Rule, `/manage-request-type`: the space is named with its service desk ID; the group step names the General group's ID and appears only when the request type is not in it; the fields step appears only for fields still not asked anywhere on the portal and says: "Every field in this list must end up on the form, even if you cannot do anything else: their order and the required mark (*) do not matter, but do not leave any field out." One step left is one direct sentence; two steps stay numbered (Sachin's shape). "After Summary" and the Site-Address-only "never skip it" line are gone: every field now gets that rule (`mustAdd` removed from the template).

## 21 December 2026 — Every SLA Set up asks for is named with the space key

- Harsha, looking at CT's SLA page on kb5k (six SLAs named "Time to dispatch" … "On-site time", 0 goals each): "Sla we are not creating with space key..? let's do it like that only no like that there is nothing matching".
- Why: with no visit yet, the SLA check reads the site's field list by name. On kb5k several spaces have the same six names, so the check could not tell which belonged to CT. A new space's own Jira "Time to resolution" was also taken for ours.
- Rule: the Finish step's `/manage-sla` message and the check use "<KEY> <SLA name>" ("CT Time to dispatch"). Space keys are unique on a site, so a name now means one space. The message asks Rovo to change an existing SLA with the same name, or the same name without the key, instead of adding another (CT's old names, Jira's own Time to resolution). An SLA without the key no longer counts, on a visit or on the site list. A test run's tag is the key, so its names stay "NFV Time to dispatch" (no double key). What the app saves for technicians and the manager page keeps the template's name ("Time to dispatch").
- Superseded the same day: all missing SLAs in one message (entry above); one SLA per message was not chosen.

## 21 December 2026 — Cancelling a visit stays Jira's own, for anyone Jira allows

- Harsha: "cancelling a trip can be done by anyone right, let's leave it like that". Cancel visit (TT transition 61) has no Field Trip check; Jira's permissions decide who may run it.
- What it does to an open trip, checked in code: while the phone is sharing, the next location upload closes the trip ("issue-changed") and the technician is free. A trip whose sharing was interrupted is not closed: resume is refused and the page has no release, so Start trip stays refused. Left as is by this decision.

## 21 December 2026 — The pin is fixed from Start trip on, exact or approximate

- Harsha, after TT-5's pin was changed mid-trip: "after start trip no more change even though the location is exact or approximate. We don't mind if its exact location that means no messaging - and the end trip rule applies. if the location is not exact (appropriate) then we don't apply end trip rule that's it".
- Rule: from Start trip on, Site Coordinates is put back to its value at Start trip if anyone changes it, as Site Address already is (one write, both fields together). Exact pin: no message, End trip within 50 m. Approximate pin: "Approximate pin" stays shown, End trip has no distance check. Before Start trip the pin can still be fixed by hand (the edit screen).
- So Travel Distance needs no recalculation at End trip: the pin cannot change during a trip. Supersedes "From Start trip on, the app does not put a hand-typed pin back" in the entry below.

## 21 December 2026 — Site Coordinates can be edited by hand on the visit

- Found on TT-5: the fix hint ("type the exact \"lat, lng\" in Site Coordinates") could not be followed: the field was not on the TT edit screen. Harsha: "Add it and set pin". TT Site Coordinates was added to TT's edit screen, and TT-5's pin set to Google's point for "Britannia Garden, 31, HAL Old Airport Rd, Vimanapura, Bengaluru, Karnataka 560017" (Harsha's address).
- A pin typed by hand counts as exact (50 m rule at End trip). ~~From Start trip on, the app does not put a hand-typed pin back (only the address).~~ Superseded the same day: the pin is put back too (entry above).

## 21 December 2026 — An address with no PIN code gets an approximate pin at best (superseded 22 Dec: "Exact means within 50 m; no postcode, no pin")

- Found on TT-5 (Site Address "Britannia"): the pin was taken as an exact building, so End trip was refused "too far" 9 times and the new "Approximate pin" warning did not show. Britannia has sites all over India; with no PIN code nothing shows the match is the customer's.
- Offered: (1) approximate at best — pin written, warned, End trip with no distance check; (2) invalid address — no pin, Start trip refused. Harsha, after (1) was recommended: "ok ok deploy and let's see how it behaves".
- Rule: a match nothing can check against a PIN code (none on the address, or none on the match) is precision 'uncertain' whatever the map said: written as Site Coordinates, shown as "Approximate pin", End trip not held to 50 m. Lookups are India-only today (`GEOCODING_COUNTRY`), so this is the India rule; outside India (later, worldwide Geoapify) needs its own rule.
- A visit whose trip has started keeps its pin and its label (address lock), so TT-5 itself stays "exact".
- The three cases, in Harsha's words (21 Dec): "if its wrong address, we don't see any pin - no popupate. we are able to pin the location and that is not exact. - warn and populate. we are having exact pin in place - no warn only populate". Wrong address = no match anywhere, or a match only in another PIN code. Not exact = street, area, the two maps' buildings disagreeing, or no PIN code to check. Exact = the building, confirmed in the address's PIN code, or a pin a person typed.

## 21 December 2026 — A sealed sign-in opens only in its exact spelling

- After the commit's automatic security review found that a padded or altered copy of a valid seal still opened and dodged the used-once mark, Harsha: "Build and deploy". `openHandoff` refuses any seal whose parts do not re-encode to exactly the text given. Deployed to development 9.28.0 (`d30cb6e`).
- The review's other point, no End trip distance check on approximate pins, stays as Harsha chose it on 21 Dec ("remove the check").

## 21 December 2026 — An approximate location is used, and End trip is never refused because of it

- Harsha: "if no pin then whatever is the approximate one let's use it". Today a visit with no exact building has no Site Coordinates, so Start trip is refused ("Customer location is not set").
- Harsha, on End trip against an approximate pin: no GPS-accuracy condition ("this not required, now if these things pop up in judge demo things would fail"); the End trip reading does **not** replace Site Coordinates ("both are entirely different and we show how much apart, since the site co-ordinates are approximate the end trip recorded the difference greater than 50 m").
- Harsha: "we will ask judges to give real, accurate and straight forward locations only but yes let's settle this, if they see in approximate site co-ordinates we have to give them a chance to give a more accurate alternative".
- Rule (agreed): no exact building → Site Coordinates holds the best approximate point and the visit says it is approximate. End trip on an approximate pin is not held to the 50 m rule; Arrival Distance records how far apart the two points were, as a fact. Weak GPS stays as decided 11 Dec (flagged, never blocking).
- Settled the same day. Harsha: "the attempt always is to find the accurate pin, right exact pin, if not receiving we highlight the same, seeing that if they update we re-check, until we get to the right point, if a trip began since the point is in-appropriate we allow end trip with no check, anyways technician has to complete the visit right so they have to reach to customer at any cost so we can take this trade off here and remove the check".
- Rule: the lookup always aims for the exact building. Anything less (street, area, two maps disagreeing on the building) is still written as Site Coordinates, as the best point, **but only within the address's own PIN code** (see the next bullet), and highlighted everywhere the location shows, with how to fix it (a more exact Site Address, which is looked up again, or the exact "lat, lng" typed into Site Coordinates). A pin set by hand counts as exact. A trip that starts on a pin that is not exact ends with **no distance check**; Arrival Distance still records how far apart the End trip point and the pin were. Whether the pin was exact is decided when End trip is tapped (the pin cannot change from Start trip on) and kept in the trip record the validator reads.
- Approximate means in the right PIN code. Shown the 30 Nov DIST case (Bengaluru addresses put in Puducherry and Arkansas, a job "14,500 km" away), Harsha: "right PIN code:, yes this way its better judges - we will also tell them to use a proper address so I believe this will not bite much". A match only in another PIN code is the wrong place: no pin, treated as an invalid address (next bullet).
- SLA Finish check left as it is (Harsha, 21 Dec: "if we find inconsistency then we should only entirely take care of what's missing and everything - this will over complicate things so let's not think about this"). Known limit: before a space has a visit, the check finds the six SLAs by name on the site's field list. SLA names carry the space key only in development test runs (`FIELD_TRIP_TEST_NAMES`); a production Set up uses the plain names, so a second space on a site that already has them could show SLAs Done before its own exist.
- No point at all (neither map finds the address): Harsha, 21 Dec: "if no pin found then invalid address, so no start trip that's fine". Site Coordinates stays empty, the visit shows "Address not found" with how to fix it, and Start trip is refused ("Customer location is not set; ask the dispatcher") until the address is corrected.

## 21 December 2026 — Site Coordinates follow Site Address, no matter what

- Found by running the rule (`siteCoordinatesUpdate`) on five cases: an address edit did not move a pin a person had set, and a new lookup of the same address (geocoder rules v7, the "two maps must agree" fix) did not move or clear the app's own pin, so TT-1 would keep its point 863 m off while saying "Location uncertain".
- Harsha: "no no no restrictions, we see site address or the actual address field in issue getting changed then we also change the pin no matter what".
- **Superseded on 24 December 2026 for human pins.** Earlier rule, until Start trip: **every Site Address edit sets Site Coordinates to the lookup of the new address, a hand-set pin included** (address and pin edited together: the address wins). No exact building in the PIN code, or the lookup has not answered yet → the field is emptied, never left at the old address; it is filled when the lookup answers.
- Same address: the app keeps its own pin equal to the current lookup (new lookup rules can move or clear it). The old rule that a human pin expired on address edit was superseded on 24 December. A lookup that failed (map service down) changes nothing.
- From Start trip on: unchanged; the address is put back and the pin stays (20 Dec address lock).
- Cost: no extra lookups or Jira reads; one Jira write only when the value changes; one storage write the first time the app sees a hand-set pin.
- Supersedes "a pin someone set is kept" (8 Dec, and its repeat in the 14 Dec Site Coordinates entry).

## 20 December 2026 — Set up makes the portal booking form itself (a native Jira form); Rovo keeps only the portal group

- Why: Rovo `/manage-request-type` added the five portal fields only sometimes, so a judge's Set up could stop at "Not yet". Probe on mgtechdemo TT (Harsha: "Yes, test it"): a Jira form attached to a request type's portal, with questions linked to fields, filled Site Address, Visit Type and Preferred Visit Date at create (TT-2, TT-3), and Site Coordinates followed.
- Harsha: "Build it".
- Rule: a new Set up step **portalForm** (after the request type) makes one native Jira form named as the request type ("Book a field visit") through the Forms API, published on that request type's portal (`publish.portal.portalRequestTypeIds`, submit and validate on create). It asks only for the PORTAL_FORM fields the request type does not already ask for, so nothing is asked twice; each question is linked to the field (`jiraField`); the question type follows the field's real Jira type (multi-line `rt`, single-line `ts`, dropdown `cd` with the field's own options, date `da`); Description is linked; Attachment cannot be linked, so it is an attachment question whose files stay on the form. Site Address and Visit Type are required on the form.
- The Finish portal check counts a field as asked when the request type asks for it or a form on its portal links it. The Rovo message now asks only for the portal group (Jira has no API for it), plus any field still unasked.
- A refused form is a warning, not a stop (Finish then names the fields and Rovo is asked for them). A run that already finished stays finished; a run stopped at Finish takes the new step on its way there.

## 20 December 2026 — India: two maps must agree on the building

- Found on TT-1: "Malnad Towers, Byrasandra, C.V. Raman Nagar, Bengaluru 560093" geocoded by Geoapify as an exact, PIN-matched building 863 m from the real one; Ola was never asked, so End trip's 50 m rule would refuse a technician at the real site.
- Harsha: "fix this problem we want to relay on real locations, whatever helps right" and, offered India now and a worldwide second geocoder later, "India fix now".
- Rule: Ola Maps is asked for every new or changed address (no Geoapify-only shortcut). When Geoapify and Ola each give an exact building (not in another PIN code) more than 50 m apart, the location is **uncertain** ("Geoapify and Ola Maps place this address N m apart"): no Site Coordinates, the dispatcher fixes the address. Neither map is preferred. A street/area point or a missing Ola answer never counts as a disagreement.
- Outside India: Geoapify alone, so a wrong building cannot be caught; Ola covers India only (**the India-only search is superseded 22 Dec: "Addresses in any country"**). A second worldwide geocoder (Google/HERE) is for after Codegeist (new key, egress, major version); until then the judge instructions should say to check Site Coordinates before dispatch outside India.

## 20 December 2026 — Both agents' instructions: FV's Studio Auditor in code, and "Start work" from a work item

- Seen on TT-1 (kb5k): Jira's **Start work** on a work item asks once per agent to "Enable agent for Jira work items?", then sends its own fixed prompt ("Complete the task described in the following Jira work item: Summary… Description…"). Our app cannot change that text. Our Field Trip Auditor answered the 8 questions, but said "checklist status not recorded" (it was submitted), "No mock-location flags" (a browser reading has no mock value) and gave a refused tap in UTC.
- Harsha: "Add to both, go back to mgtechdemo and see what instructions we have there for both and use them in code as well".
- Read 20 Dec on mgtechdemo: the only Studio agent is **Field Visit Auditor** (owned by Harsha); its instructions are readable on its profile. **Field Trip Dispatcher** there is our Forge agent; Jira hides a Forge agent's instructions ("These instructions are private"), so `rovo/dispatcher-prompt.md` is what runs.
- Rule: `rovo/auditor-prompt.md` now follows the Studio Auditor: the visit flow, the 8 questions with the field that answers each, the definitions (dispatch, travel, on-site, proof and feedback delays), the exceptions to call out, a Stage/Time/Who/Evidence table for one visit, the period answer's order, "separate facts from interpretation; never accuse a technician". Left out of the Studio text because decisions overrule it: Expected Travel Time and the travel-time ratio exception (removed 7 Dec), "Start trip refused at the customer site" (Start trip from anywhere, 7 Dec), project FV and IST written into the text (nothing space-specific; times in the action's timeZone), JQL and changelog tools (our actions give the facts and the history fallback).
- Rule: both agents treat Jira's "Complete the task described in…" message as the visit named by that work item. Auditor: the 8 questions. Dispatcher: Open/Assigned → recommend who should take it, assign nothing without the manager's yes; En Route/In Progress → locked, recommend nothing; Visit Complete/Closed/Cancelled → the audit trail.
- Rule: a time in Proof Submitted At means the photos and the checklist were both submitted (it is written only then, 20 Dec stamp rule). A reading without a mock-location value is "not recorded". Every time, refused taps included, in the action's timeZone, never UTC.
- Not in the audit trail: Field Technician vs Assignee, On-site Time, Visit Closed At (the trail gives the assignee, the two times and the resolved date). The rest of this list (Work Summary, sign-off, Revisit Required, Feedback Logged By, Feedback Call Date) was added 24 Dec, above.

## 20 December 2026 — Browser live sharing resumes by itself when the page comes back

(Extended 27 December: it keeps trying, not only once on return.)

- Seen on TT-1 (kb5k): the phone browser went to the background after Start trip, sharing stopped ("interrupted"), and it only came back when "Resume sharing" was tapped, so 7:19–7:37 has no route points.
- Harsha: "Because the browser is not active, it's in background but the moment it opens the live sharing should auto resume".
- Rule: when the technician page is in front again (or reopened), a trip this browser paused resumes by itself with a fresh GPS reading; the server's checks are unchanged (visit still assigned and En Route, Start trip recorded, no End trip pending). Pausing while hidden stays: the gap is recorded as a fact, not hidden. If resuming fails (location denied, visit changed), the trip stays "Sharing stopped" and Resume sharing is still offered. Another tab or device never resumes it.
- Open, asked 20 Dec: how the trip route reaches Jira. Harsha's idea: write each point to a field so its change history is the route. Proposed instead: write the whole route once at End trip (route file + point count + map link), to keep the visit's History readable and avoid one Jira write and issue event per point.

## 20 December 2026 — Site Address: located on every edit, fixed from Start trip on

- Harsha, after TT-1 (an address mixing areas of two PIN codes) could not start: "every time address gets updated let's send that address to forge and forge should figure out pin, if found update else same path, once someone starts a trip from that moment that address is fixed, no edits." And: "This configuration should happen accross upcoming setups as well".
- Rule, before Start trip: unchanged and confirmed. Every Site Address edit is looked up again; Site Coordinates is written when the building is found in the address's PIN code, otherwise left empty with "Location uncertain"/"Approximate pin" (the 30 Nov and 8 Dec rules).
- Rule, from Start trip on: the Site Address is the one the visit had when it first moved into its Start trip status (En Route), for good. Jira cannot lock one field by status (a status property locks the whole issue, which would also stop the checklist and photos), so, as with the assignee, the app puts the address back within seconds of an edit (Jira's history shows both), and Site Coordinates no longer follow the address at any status where the technician cannot be changed. Read from the visit's history, so visits started before this rule are covered too.
- Every space: the lock uses only the space's settings (`addressField`, `visit.trips.start.toStatus`, `visit.assignableStatuses`), which Set up writes for every space it builds; no Jira configuration is added, so nothing new for Set up to check.

## 20 December 2026 — Set up: SLAs are Done when the six exist; the request type form stays with Rovo

**Harsha wants more than the SLA rule here (24 Dec, above)**, but Atlassian blocks the read it needs. The check here still runs; the page says Created instead of Done.

- Harsha, after TT on mgtechdemo showed Not yet for SLAs although its six SLAs existed (the check read SLAs only off an Open visit, and TT had none): "EVERY TIME YOU CLICK ON RETRY THEN it should check whether sla is created or not, we need to check whether 6 slas are there are not, if they mark that as done".
- Rule: the SLAs item is **Done when the space's six SLAs exist**, checked again on every Re-check. No test visit is needed. Read off the space's newest visit (any status) when it has one (only this space's SLAs are there); with no visit, off the site's field list by exact name (each SLA is a field of Jira's SLA type). A name found twice on the site (an SLA's field outlives its deleted space, e.g. "OV Time to dispatch") is not guessed between: Not yet, "Create a test visit, then Re-check". Start, stop, pause and goals are **no longer checked** (the Rovo `/manage-sla` message still asks for them); this supersedes the 19 Dec rule that the three running SLAs, no pause and FV's goals must be seen on an Open visit, and the production goal switch (`strictSlaGoals`) is gone.
- The `/manage-request-type` message is **two numbered steps, as Sachin's** (Harsha, 20 Dec: "actually we will make it 2 steps as sachin did"): "update the existing request type "…" (request type ID …):" then "1. Add it to the "General" portal group so it appears on the customer portal." and "2. Add these fields to its portal request form, after Summary: …" with the five fields by name and ID and "Site Address must be on the form; never skip it.", then one closing line (pick by ID when names repeat; do the rest and say what you could not; do not delete anything). Kept from ours: all five fields (the Ready check still wants all five; Sachin's asked only Site Address and Visit Type), field IDs, no "required". Dropped: "keep this order if you can" and "skip a field you cannot tell".
- Request type form: Harsha, on the Rovo `/manage-request-type` inconsistency (adds the fields on some spaces, not others): "for req type there is consistency problem, we are seeing this problem then we will try once again". So the form check and the Rovo flow stay as they are for now; the app attaching a linked Jira form (Forms API `publish.portal.portalRequestTypeIds`, questions with `jiraField`) is proposed, not decided (`state.md`, 20 Dec ~03:15). **Superseded 20 Dec evening** by "Set up makes the portal booking form itself" (above).

## 20 December 2026 — One front-door technician link for every site (built; development 9.22.0 uses it, production 4.3.0 needs a deploy for `FRONT_DOOR_URL`)

- Harsha, on Sachin's link `https://0f35827a-…/x1/1076DzJc7eJyBq_Rr8-_afvtprU`: "any installation should point to this site only, every sign in is scoped to a particular site right, so we should be fine. please begin work on this". Checked in code: a technician link signs in only to the site of its own installation (`src/atlassian-auth.js`, cloudId from the install context) and reads only that installation's settings (`loadSite()`), so one installation's link cannot serve other sites, and Sachin's app runs his older code.
- Harsha, on the relay: "for every new site we have to do a manual add in jira oauth and that is why we did some relay_auth". The relay removes the manual OAuth callback per site; it does not make one link serve every site.
- Rule: build **one front-door link** (Harsha: "we will go with option A only"). A technician opens one fixed link, signs in with Atlassian, picks their site if they have several, and is sent to that site's own technician link. Each site's link stays the one that does the work. Supersedes the 19 Dec "judges use the technician link of their own installation" for what judges are given; the per-site links stay.
- The sign-in relay moves to our app, on the same installation (Harsha: "we will also do it our end, then problem solve"). The OAuth app's (Field Technician App, 771c2318) callback URLs now hold two lines, Sachin's relay and kb5k production's `…/x1/eUvSuQPsby7OjHOKx3-hVTW2AB8/auth/relay` (Harsha saved them 20 Dec, 02:03). `AUTH_RELAY_URL` = ours on both environments. Sachin's line is removed once ours is seen working. Needs `AUTH_RELAY_KEY` to hold the same value on both environments (Harsha set one key on both, 19 Dec).
- **One sign-in only** (Harsha, 20 Dec, on "so judge also has to sign in twice...?": "we want only one sign in please"). Atlassian shows its consent screen on every sign-in, even without `prompt=consent` (tried 20 Dec with a dummy state), so the site's link cannot sign in silently after the door. Rule: the door hands its sign-in to the site's link (sealed with the relay key, one use, 2 minutes, same browser tab); the site's link runs the normal checks and starts the session. Many sites or spaces: the door asks every site the technician granted and reads every Field Trip space (no cap that drops a site).
- Relay key: one fresh random `AUTH_RELAY_KEY` on both environments instead of trusting the 19 Dec values matched (Harsha, 20 Dec: "we should randomly only generate and set", chose the relay key). Generated by the agent (64 characters, `openssl rand`), set encrypted on development and production, never printed. Sachin's relay no longer shares our key, so his callback line can only be a dead fallback.
- Where the door lives: asked which installation hosts it (its URL stops working if that installation is removed), Harsha chose **production on kb5k**. `FRONT_DOOR_URL` = kb5k production's technician link + `/go`. Set up and the queue page show that link to share; the visit panel keeps the site's own link (whoever is on the ticket is already on the site).

## 20 December 2026 — Set up: Re-check says why; the technician link is a tappable link on Set up and on every visit

- Harsha: "recheck button is not working". It was working: each click asked Jira, which still said Not yet (CV's form had only Summary; CV had no visits for the SLA check), but the page showed no reason, so nothing seemed to happen. Asked how Re-check should answer, Harsha chose "One line of reason": under each Not yet, the check's one-line `detail`. Partly supersedes the 20 Dec "no check text on the page" rule below; the written-out steps, SLA lines and notes stay gone.
- Harsha, on the technician link: "we can give that as hyper link right, clicking it directly opens the browser so even tho some one access this ticket through their phone they can do it right". Asked where, he chose the Set up screen and each ticket: the Set up summary's Technician link is a real link (opens in a new browser tab; Copy stays), and the Field Trip panel on every visit shows "Open in technician app". It opens the app's job list, not the one visit (the page has no job link today).

## 20 December 2026 — Set up: the request type Rovo message never skips Site Address, asks no "required", and says nothing "by hand"

- Harsha, on the `/manage-request-type` message for CV: "not by hand, in the fields we are creating that address field right, we should make sure rovo will definitely put that field on the request type. since it cannot bring up that * mark we said let's trade off."
- Rule: the message tells Rovo that Site Address must be on the form and never to skip it, and which field ID to use if several fields share its name (template flag `mustAdd` in `PORTAL_FORM`). Other fields may still be skipped if Rovo cannot tell which one is meant. Order is still asked "if you can".
- Rule: the message no longer asks Rovo to make any field required (the `*` mark). Rovo cannot set it; the trade-off of 19 Dec stands and the check ignores "required". Supersedes the 19 Dec wording "make Site Address and Visit Type required if you can".
- Rule: both Rovo messages (`/manage-request-type`, `/manage-sla`) end "If you cannot do part of this, do the rest and then tell me what you could not do." instead of "list what is left for me to do by hand".

## 20 December 2026 — Set up: "Additional Jira configurations" with buttons

- Harsha, on the Finish screen's "Done in Jira" section (red check text, numbered steps, six SLA lines, Copy/Show message): "We need to remove all these things, its workaround becasue with forge it becomes difficult. We should put like Additional JIRA configurations we need to put and give them the buttons to click."
- Asked whether the space should be ready without them, Harsha chose "Still checked, calmer": the 16 Dec rule stands, Ready waits for the portal form and the SLAs, and Re-check stays.
- Rule: the section is "Additional Jira configurations". Each item shows Done or Not yet (neutral, not red); until done it offers two buttons, "Set up with Rovo" (Jira's own /manage-request-type or /manage-sla with the server's message) and Jira's own page (Open request types, Open SLAs). No written-out steps, SLA lines or check text on the page (check text partly back: one line of reason under each Not yet, 20 Dec entry above). The Rovo message is shown to copy only when Rovo chat does not open. The server no longer sends `steps`, `list` or `note`; it still sends `detail` (what the check found).

## 19 December 2026 (evening) — Technician page: Round trip hidden, project filter

- Round trip is taken away for now. Harsha: "I want to revoke the round trip. Judge doesn't have to know about it. take it away for now, we will dive into that later." Built as one switch, `HIDDEN_JOB_ORDERS` in `src/lib/job-order.js`: the server no longer offers it, a saved or requested Round trip reads as Best trip, and the page hides the Best/Round toggle and Save location. The round-trip code stays; take `'round'` out of the set to bring it back.
- The technician page shows the signed-in site's assigned jobs with a filter by project. Harsha: "from that site you give me all issues filtered by projects … adding project filter to see what are assigned tickets in each project". Design (not yet approved by Harsha): a row All · FV · OW with open-job counts under "Jobs", only when the day spans two or more projects; the day bar stays for the whole day; the job the technician is on stays in view under any filter. "All issues" is read as every Field Trip space Set up saved on that site (jobs need a Site Address), not every Jira project.
- Each installation's link shows only its own site's jobs; the sign-in relay only lets sign-in finish on every installation (OW-2 question, 19 Dec). Harsha said the link shared with judges is `https://0f35827a-…/x1/1076DzJc7eJyBq_Rr8-_afvtprU`, which is Sachin's app `0f35827a`, not ours (`3216065c`). Asked which link judges get, Harsha: "Use our app's link". Rule: judges use our app (`3216065c`): they install it from the production installation link and use the technician link of their own installation. Sachin's `0f35827a` link is not given to judges; it stays only the sign-in relay. This confirms "Ours is the Codegeist app" below. These page changes reach judges only with a production deploy of our app.

## 19 December 2026 — One app, Sachin's setup flow, SLAs matched by their conditions

- Harsha, on kb5k's two Field Trip apps: "within kb5k site only we have 2 right dev and ours the difference should be just the app id". Rule: Sachin's app (`0f35827a`) and ours (`3216065c`) run the same tree; only `app.id` differs.
- Harsha: "there sla setup ad request type setup is little reliable so that's the idea … the installation link should give us what setup sachin app is doing". Our app takes Sachin's Set up flow for the request type on the portal (his ready screen and its Rovo /manage-request-type and "Open Request types" links). Supersedes the 16 Dec "not adopted" line below for that flow.
- SLAs stay mandatory, and an existing SLA counts only if it fits our transitions. Harsha: "there SLA is not proper, it consider if it finds anything, its not right, find the relevant once in between the transitions that we mentions then only we consider else we bring in our own setup". Checked on kb5k OFFT (19 Dec): Sachin's app shows SLAs done, but OFFT has only Jira's two default SLAs (Time to first response, Time to resolution). Jira's SLA settings endpoint `GET /rest/servicedesk/1/servicedesk/agent/{key}/sla/metrics` (internal, used by Jira's own SLA page) returns each SLA's start, pause and stop conditions with status ids, and its goals.
- Not buildable as written (19 Dec probe on development 9.9.0/9.10.0): a Forge app cannot call that endpoint (as the app: 401 "scope does not match"; as the admin: no Forge scope covers the route). It works only in a signed-in browser. What the app can read instead is the public `GET /rest/servicedeskapi/request/{key}/sla` on a visit: it lists every SLA of that space (its own SLAs only, by id and name, started or not), which are running, and the goal of each running one. Harsha chose the replacement ("Yes, build it"): the SLA check reads the SLAs on an Open visit in the space (the test visit): all six of ours must be this space's own, the three that start at creation must be running and the other three not started, and each running one must have FV's goal (any goal in production). Stop statuses, the goals of the later three and the calendar cannot be read by the app; the Rovo /manage-sla message carries them. Until the space has an Open visit, the SLA item asks for the test visit. (Superseded 20 Dec: SLAs are Done when the six exist, no visit needed, conditions and goals not checked; see "Set up: SLAs are Done when the six exist" above.)
- How missing or wrong SLAs are made: Harsha chose "Rovo /manage-sla" (Jira's own Rovo skill, our six SLAs in the message), not the app writing them through the internal endpoint (which a Forge app cannot reach anyway, see above).
- Queues: skipped ("we can skip ques").
- Proof Submitted At is written by the app (Harsha: "Build the stamp", after the Auditor answered "Proof submitted: not recorded" on FV-20, which has its photos and submitted checklist). Meaning: the moment the visit's on-site proof was complete, the later of the upload of the last photo the Complete visit rule needs and the checklist's submission (Forms API `updated` on the submitted form), both times Jira recorded. Written once, when the visit is at Visit Complete or Closed and the field is empty; never changed; nothing written when a part is missing or has no time.
- Portal form: the five fields must be on the request form; their order and "required" no longer count for Ready. Harsha, after Rovo `/manage-request-type` on OW changed nothing because it "adds fields by name but cannot enforce your exact field IDs, order, or required settings": "I am ok for this trade off as long as I see the field I am good". The check still reads the form by this space's own field ids, so another space's field of the same name does not count.
- Rovo messages name each field by its name and its field ID. Harsha: "for rovo prompts let's use field name and also the id as well". The ID is there so Rovo picks the right field when names repeat; order and required are asked "if you can" (required no longer asked: superseded 20 Dec, Site Address entry above). Both Finish messages (`/manage-request-type`, `/manage-sla`) end by asking Rovo to do what it can and list what is left, instead of refusing the whole job.
- Harsha: "I need to make codegiest as main branch and also the literal main branch in git as well". Done 19 Dec: `fork/codegeist` and `fork/main` both at `f043daf` (fast-forward).

## 17 December 2026 — A space made by Set up has its own Field Visit work type

- Harsha compared two Create dialogs: FV offers the work type "Field Visit"; OV (made by Set up) offered only Task and General request, and its request type "Book a field visit" sat on Task. I proposed that Set up make the work type, as FV has it. Harsha: "Yes, add it."
- What Set up now does (step Project): find the site's standard work type named "Field Visit" and share it, or make it (description as on FV); make the work type scheme "KEY: Field Visits Issue Type Scheme" holding only that work type (default), as FV's does; give the space that scheme; only then build the request type on it. Jira refusing any of this stops the run with Jira's words. It never falls back to Task. A tagged test run makes "TAG Field Visit" and shares nothing.
- **Not decided:** whether the template's request-type wording should be copied from FV's (FV: "Request a technician to visit your site." / "Give the full site address so the technician can navigate there."; the template: "Ask for a technician to visit a site." / "Give the full site address, with the building and PIN or postcode."). Asked, no answer yet.

## 17 December 2026 — Temporary test names for Set up runs on mgtechdemo

- Harsha: "change the names of the all the fields, screens, and everything so that we can make sure that the actual creation, the wiring the setup everything is working absolutely fine, this is a temporary setup I am asking more likely for maybe 5-6 test runs in this site."
- Rule: a switch for the **development** environment only (`FIELD_TRIP_TEST_NAMES=on`), never production, puts the space key in front of every site-wide name a run makes. It is temporary: remove the switch and the test objects when the 5-6 runs are done. A normal run (no switch) is unchanged, and the real FV space is never touched.

## 16 December 2026 — Finish step: Jira's own Rovo chat skills make the portal form and SLAs

- Harsha, on `/manage-sla`: "manage sla is only for sla and it works". Asked whether Jira has the same for the request type and portal; Atlassian's own page documents `/manage-request-type` (create or edit a request type, edit its fields, add, remove or move it between portal groups, change its work type; it cannot delete). Harsha: "yes, build it".
- Rule: each Finish item (portal, SLAs) has **Ask Rovo (/manage-request-type | /manage-sla)**, **Copy message** and **Show message**. The message is written by the server from the template (`PORTAL_FORM`, `PORTAL_GROUP`, `REQUEST_TYPE`, `TEMPLATE_SLAS` and this space's field ids), never typed twice. It opens **Jira's own default Rovo chat** (`rovo.open({ type: 'default', prompt })`), not a Field Trip agent: a setup aid for the admin, so it does not widen "Rovo only on the manager screen". **Check again** stays the judge: a Rovo answer is not trusted until the Finish check passes.
- (Partly superseded 19 Dec: our app now takes Sachin's request type flow; SLAs stay mandatory and queues stay out. See "One app, Sachin's setup flow" above.) Not adopted from Sachin Girish's `wizard-fix` branch (16 Dec): a third Rovo agent ("Setup Guide"), queue JQL (queues stay ignored), the "optional items" reading of Ready, and his hard-coded prompt that asked for only two portal form fields (FV's form has five).

## 15 December 2026 — Set up: what the app cannot do is handed over, checked afterwards

- Harsha pasted a table of what FV has, what Set up does today and a workaround for each row, and said: "please work around all these things please". It replaces the "Ready means everything is made by the app" stance for the four things Jira's API cannot do (supersedes "SLAs through Jira's API" and the queue/SLA parts of "Ready means the whole space works", 14 Dec).
- Project, fields, statuses; screens (Create, Edit, View with 4 tabs, Complete); workflow and validator on 21/31/41/51: **keep as built**, compare with FV (ids differ per site, so compare names, types, options, tabs, transitions).
- "On-site completion checklist" form: Set up makes the template in the space; Jira blocks attaching it on create, so **the technician attaches it on the phone ("Fill in")**, as FV does now.
- Request type "Book a field visit" (in the General portal group, customer form: Site Address, Visit Type, Preferred Date, Description, Attachment): the app creates it but Jira's API cannot put it in a group or set its form. **A Finish setup step** tells the admin what to do in Jira and opens the page; **the app checks the result afterwards**.
- SLAs (FV's six on "Sample 9-5"): same. Finish setup lists each SLA's start, stop and goal and opens the SLA page; the app checks afterwards.
- SLA goal check by environment (Harsha, 15 Dec: "let that feature be in prod, here in dev be strict"): **production** accepts the goal an admin's existing SLA already has (reuse what is configured); **development, staging and any doubt** require FV's goals exactly. Set by `strictSlaGoals` in `src/setup.js` from the Forge environment type; the SLA must still exist and its name must be unambiguous in both.
- Queues: **ignored.** Skip.
- Field Visit Auditor: **built as a Rovo agent in the manifest** (Forge `rovo:agent` "Field Trip Auditor"), with FV's Studio Auditor as the reference. Still holds from 14 Dec: reachable from the visit, instructions readable.

## 15 December 2026 — Judge run restart on prasadamlokesh

- Harsha: "we will resent prasadam site, I want to re-check the real judge path", then chose "Full reset (Recommended)" for the test site only.
- Harsha: "if it already exists then why it allowed me to go upfront, we should try to all JIRA elements and components. We don't want anything special, let's not try to re-invent the wheel. These all are small things, with submission really getting close we cannot do such mistakes". Set up's up-front checks must cover every Jira object it creates, including trashed or archived spaces, before anything is made. Use standard Jira elements.
- Harsha chose to permanently delete SMW, KAN "Field Service" and FV "Field Visits" from prasadamlokesh's trash (irreversible; test site only). He asked for a "Fresh setup" with the default name and key.
- Harsha: "Yes, deploy 2.14.0" (the whole codegeist worktree, including uncommitted edits from other agents that 2.13.0 had already shipped). Harsha: "Yes, delete them" for the leftover FV screens, then the FV scheme chain and workflow, all Field Trip's from the earlier run and used by no live project.

## 15 December 2026 — Judge site: Forge first, then hand over

- Harsha: "if you say that now prasadam site is as good as a new site, I will see client journey, first attempt let's see if we can achieve all those things with forge, else we will see what needs to be handed over to judge". The prasadamlokesh site is not to be called ready until everything Forge can do has been tried. Whatever Forge cannot do is listed as a hand-over for the judge.

## 15 December 2026 — Field Visits template fidelity

- Harsha: "mgtech site field visit space and whatever space we create using the template should be exactly same, like exact carbon copy". Use mgtechdemo's Field Visits as the reference for the created space's configuration and behavior, accounting for site-specific identifiers and the existing product decisions in this log. Do not claim equivalence without checking it.

## 15 December 2026 — Set up on a site that already has FV's statuses

- A deleted space leaves its statuses on the site (statuses are site-wide). Set up reads every status (`GET /rest/api/3/statuses/search`), not only those in active workflows, and uses what is there.
- Statuses match on name and category. Harsha: "Jira can have multiple status entries with the same display name but different status categories - so let's do it". Rule: Set up uses an existing site-wide status only when its name and its category both match FV's; a same-named status in another category is left alone, and Set up makes FV's own in the right category. If Jira refuses, Set up stops with Jira's words.
- A space deleted in Jira drops out of Field Trip's settings and ends its unfinished Set up run (any other Jira answer keeps it).

## 14 December 2026 — The judge's path after Set up (prasadamlokesh run)

- Ready screen: drop the "Needs a quick look" box. Harsha: "instead we can say please click raise a request to raise a request as a customer. Please fill the address form more accurately for better results … we are guiding the judge here so his journey is very important."
- Technician link: it opened Atlassian's "callback URL is invalid" page (`unauthorized_client`, redirect_uri not registered). Harsha: "that should lead me to the technician app".
- Portal: the new space showed "General" and "Need approval" groups of IT request types. Harsha: "we don't need actually. Just simply put raise field visit and that's enough".
- Address. Harsha: "the customer address must always be fetched from the FV issue. What customer gave as address for their field visit that is the address we need to send technician, please don't relay on any other addresses".

## 14 December 2026 — "Ready" means the whole space works

- Harsha: "so no field visit auditor and dispatcher agent...? then how is the setup ready..?" and "all audit related field are there..? … the api right only field, the tabs that all those things.. the side panels, etc you know all those need to happen then only we can say space is ready. Else space is not ready." Rule: Set up says ready only after it has checked, on the site, everything FV needs to run: fields (app-written ones read-only), screens and tabs, workflow, form, request type on the portal, SLAs, queues, the app's panels working on the space, and the Rovo agents.
- Two Rovo agents on every site. Harsha: "This also we want but app should do as a user, so we have two agents in display one that truly runs in JIRA and other run by forge in JIRA. … you can bring that into code I don't mind, but the thing is we want it behave like a agent made in studio". So: Field Visit Auditor is made by Set up, as the admin, as a Rovo Studio agent (instructions, FV as knowledge, Rovo's own read-only Jira tools), the same as one built by hand in Studio; the Dispatcher stays the app's Forge agent.
- Field Visit Auditor (later the same day): Harsha chose "B, a second agent built into the app", on one condition: "I want to know if I can see it when I open the issue … we had hard time finding out agents that are built by Forge apps, now that's a friction that atlassian journey has, so we have to correct it. We need to make it visible and wide open I also see instructions are private no let's not do it. we will make it visible". Rule: the app's agents must be reachable from the FV issue itself, and their instructions readable by anyone using them.
- Site Coordinates is the customer's location. Harsha: "customer address is stored in site coordinates, its a fixed thing - as a location because it doesn't change unless until someone explictly changes". Keeps the 8 Dec rule (a pin someone set is kept; **superseded 21 Dec**: an address edit replaces it) and the 1 Dec one-pin rule: map, distances and End trip all use Site Coordinates.
- Navigate, Start trip, End trip. Harsha: "navigate - takes you with current location and customer pin or customer addresss that they provided, start location should take my exact location and send back and end location should be accepted only if they are 50 m less than customer location."
- SLAs through Jira's API. Harsha pasted Rovo's answer (a POST to `/rest/servicedesk/1/servicedesk/{projectKey}/sla` with start/pause/stop conditions and goals) and said: "rovo says we can do it, put slas using apis so yes if the information is clear then let's do all those things please". This relaxes the 14 Dec "documented API" rule for SLAs (and, by the same reasoning, queues), on the condition that the call is verified, not guessed.

## 14 December 2026 — Set up is universal and simple, not tuned per site or judge

- Harsha, during the prasadamlokesh judge run: "I feel like you are not making things universal. You are trying to make a judge experience better. we can't keep optimizing for each and every site, each and every judge. Every time we hit a new site install it should just work, so what I say is we will keep it simple. As simple as it gets as scalable it becomes and it also becomes most efficient."
- Harsha, on the checklist form: "everything about the space will look as it is created by an Admin right. let's say he does the exact setup manually, so how would he do it, like that only I want the app to create as well". Rule: Set up makes only native Jira things (space, fields, screens, workflow, Jira form, request type), the same ones an admin would make by hand in Jira's own settings, so the result is indistinguishable from a hand-built space and the admin can edit all of it there afterwards.
- Rule: every Jira call in Set up follows Atlassian's documented API (method, path, body, answer shape) so it works on any site; no fixes shaped around one site's quirks. Before a Set up deploy, check the calls against the docs, not only against the last site that failed.

## 14 December 2026 — New sites install from the installation link

- Harsha: "I cannot be admin everywhere right so let's use an installation link" (after `forge install` on prasadamlokesh.atlassian.net was refused: the Forge account is not an admin there). A new site's own admin installs Field Trip from the developer console's sharing link, the same way a judge will. Links exist only for the production environment.

## 14 December 2026 — Set up scopes added

- Harsha: "Yes, add scopes". Added to the manifest in the codegeist worktree, not deployed: `manage:jira-project`, `read:servicedesk-request`, `read:requesttype:jira-service-management`, `write:requesttype:jira-service-management`, for Set up (screens, the checklist form, the request type). One batch, so one major version at the next deploy.

## 14 December 2026 — Set up page is a wizard; no "Link existing space"

- Harsha shared a wizard mockup ("Field Management Service — Setup Wizard": start card → template preview → name / key / people → progress → "Your space is ready") and asked for it "in forge global screen" (Apps → Field Trip). It is the look of the any-site design's Set up page.
- Asked whether to keep the mockup's "Link existing JSM space" path (which overwrites a space's request types, fields and workflow): Harsha: "Yes, drop it". Setup only ever creates a new space; mgtechdemo's FV is brought in by Import settings.
- Proposed with it and not objected to (treat as proposals until Harsha confirms): the template is FV's real structure, not the Facilities template the mockup lists (Field Trip cannot run on To Do → In Progress → Pending → Done); a **People** input (first person = space lead, the rest become assignable technicians); country and time zone prefilled from the admin's Jira profile, editable on one line; the name stays "Field Trip".

## 14 December 2026 — Judge journey first

- Harsha: "we need to build the entire judge journey first" (after the 14 Dec personal-data check). The whole path a judge takes (install from the sharing link → Set up → test visit → phone trip → close → Rovo) is built before anything else for Codegeist.
- Deferred until after it, not dropped: Atlassian personal-data reporting (account ids are stored; nothing reports them), expiry for the three stores that never expire (`oauth:<accountId>` tokens, `locations:<accountId>`, the job list cache), and a one-page privacy notice.
- Harsha is preparing a new free Jira site for the fresh-site acceptance run. Asked whether uninstalling and reinstalling on mgtechdemo would do instead: no, because FV's config stays behind and sign-in from another site is not exercised; development stays installed on mgtechdemo.

## 12 December 2026 — Field Trip enters Codegeist 2026

- Harsha: "Yes, enter" (asked whether to enter, after the readiness check that found the app installs only on mgtechdemo).
- Deadline Tue 22 Dec 2026 12:00 PT (01:30 IST 23 Dec). First piece of work: make the app install and run on any site (a judge's), then a production deploy, then the video and Devpost write-up. Category and bonus prize not chosen yet.
- **Maps outside India (12 Dec):** Harsha chose "Option 1: worldwide Geoapify for sites outside India". India keeps the agreed stack (Geoapify filtered to India + PIN code check, Ola Maps second opinion and road distances). Outside India: Geoapify geocoding and Geoapify routing, set per space (country). Reason: Ola Maps covers India only, and a judge's site will likely be elsewhere. This extends, not replaces, the 30 Nov location decision.

## 12 December 2026 — Quantified design for 1,000 active trips

- Harsha: “Then work out the actual API and storage costs and give me a proper design for 1,000 active trips. It has to be fast without compromising accuracy or freshness.”
- Scope is cost investigation and a design. No product implementation, deployment, commit, push, support request or other external message is authorized by this request.
- Proposal and evidence: `docs/superpowers/specs/2026-12-12-thousand-active-trips-design.md`, `docs/acceptance/2026-12-12-forge-capacity-references.md`, and `docs/acceptance/capacity-2026-12-12/`. Conditional entity transactions, exact range acknowledgments, higher allowances and numerical targets are engineering proposals awaiting review, not product decisions already approved by Harsha.

## 11 December 2026 — Performance implementation approved; website/Android releases stay paired

- Harsha: "Yes, implement it. Make the app and website fast without compromising accuracy or audit checks. Test uploads, forms and transitions properly. Don't deploy yet."
- Harsha: "if website is strong then app also should be strong, every time there is a update for app you should push an update for the app as well".
- The 11 December performance design is approved for implementation and local verification. This supersedes its earlier awaiting-approval status. Keep fresh Jira authority, native validators and user attribution. No deployment is authorized by this approval.
- Standing release requirement: verify/build both website and Android artifacts together and make the matching APK available with a website update. Reuse the shared page, offer safe reloads, and increment the native version when the wrapper changes. Distribution/phone installation and Forge deployment remain separate release actions; this task does neither.
- Scope distinction: this approves the responsive-action implementation in `docs/superpowers/specs/2026-12-11-performance-and-capacity-design.md`. The separately researched 1,000-trip storage/capacity migration above remains a proposal; local simulated clients do not establish hosted capacity.

## 11 December 2026 — App/website speed and capacity requirement

- Harsha: “the app is really slow, the website too … it has to be instant”; specifically named “the attachment upload, the form update … push transitions” and asked how it can support “active 1000 users making trips any given time of the day”.
- Requested work: investigate actual latency and design the system for responsive actions and simultaneous-trip capacity. Existing accuracy, freshness, user attribution and audit rules remain requirements. No relaxed checks, changed image quality/retention, external backend, deployment, commit or push was requested.
- Design: `docs/superpowers/specs/2026-12-11-performance-and-capacity-design.md`; baseline: `docs/acceptance/2026-12-11-performance-baseline.md`. Initially proposed here; implementation subsequently approved above. Numerical latency targets require hosted measurements. Default platform budgets do not support the modeled 1,000-at-once, 15-second trip stream; capacity remains an explicit acceptance gate.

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
- **Workload is shown, not blended** (10 Dec, "Show it, don't blend"): each candidate shows their open visits (Assigned + En Route + In Progress) as a fact. The app's own order stays by road distance; Rovo weighs workload with the rest (superseded 27 December: Rovo no longer sees the count; the manager still does).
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
- **Codegeist 2026**: entering (decided 12 Dec, see above; considered since 8 Dec). Deadline 22 Dec 2026 12:00 PT (01:30 IST 23 Dec). The app must install on a judge's site, so hard-wired site ids in `src/spaces.js` are the biggest gap. Bonus categories that fit: Best Agents (rovo:agent / actions), rovo:mcp.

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
- **Site Coordinates** are geocoded for any open visit, assigned or not (8 Dec, 6.25.0). Written only from an 'exact' geocode; a human-set pin is never overwritten (**superseded 21 Dec**: kept only until Site Address is edited).

## 5. Location

- **Customer location comes from the typed address only** (30 Nov). No DIGIPIN ("we want agents / customers to give … address only"), no Mappls, no self-hosted OSRM, no arrival-GPS prompts: don't re-propose unless Harsha raises them.
- **Stack** (30 Nov–1 Dec): Geoapify geocode (India only) checked against the address's 6-digit PIN code; Ola geocode as second opinion; mismatch → "Location uncertain", not used. Road distance and time from Ola Distance Matrix (≤ 50 pairs per call). "accurate (almost) and free."
- **One pin per request, absolute consistency** (1 Dec, Navigate superseded for new visits on 23 Dec): the same pin drives every distance, the manager's map and Navigate. Most precise match inside the PIN code (building > street > area; the house number must be one the customer wrote; "Near X" landmarks don't count). Harsha does not expect approximate pins: "if a site has a way to approximately pin the location of customer then only its there, else its not there."
- **Live location only En Route** (8 Dec): "My manager wants to know where am I only from en-route to in-progress … Not 24 hrs." En Route = live position; In Progress = the customer's Site Coordinates (End trip proved ≤ 50 m); between visits = last customer site. "Start my day" becomes a log in / log off availability toggle with no location (superseded 27 December: it records one position). Availability should become something Rovo can act on (where it lives is open). Supersedes the handoff's "captured at two moments only, never tracked"; the trip sheet text still says "It is not tracked" and must be updated. HR/legal sign-off still open.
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
- **Distance grid**, minimal text (8 Dec), rebuilt as a "proposed plan" that works for 200 technicians: columns are ranks (3 nearest), each technician suggested at most once, "Assign N suggested", "N need you" filter. Region tabs from per-space `visit.regions` (tabs superseded by the 27 Dec Visit Region decision).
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
- How the app installs on any site (Codegeist entry decided 12 Dec).

## 10. Codegeist judge site (15 Dec 2026)

- **Judge setup must be nearly zero-friction; the app is the story, not the setup** (15 Dec): "the judge does setup the Space with ease and focus on how this app works and what value it brings we don't want to test anyone patience and tolerance so we need a customer onboarding to happen with very very less friction and that part begins with making the space creation automatic."
- **Portal and the Field Visit request type are required** (15 Dec): "if no portal or no field visit request type then there is no point in preparing the demo, the journey starts with a customer with a problem." The portal form must carry Site Address and Visit Type.
- **Queues: ignored for now** (15 Dec): "let's ignore."
- **SLAs must reach the judge site** (15 Dec): "SLA is not getting reflected into judge site."
- **Auditor: wanted** (15 Dec): "maybe bring in that too code and let's see if we can implement the rovo agent." Build it as a second Rovo agent (see Auditor decision in section 7 and `fv-handoff.md`).
- **Technician journey must match FV exactly** (15 Dec): "this is where we should be very careful ... we want exact behavior ... positioning and completing the work becomes our top priority." Reference trip: FV-31 on mgtechdemo, 15 Dec 2026. Sequence from its changelog: Created (Open) → Sentiment set by Atlassian Assist → Site Coordinates set by app → Assigned by manager (Visit Region, Dispatched By, Technician Assigned At) → Field Technician + Trip Started At (Assigned → En Route) → Trip Ended At + arrival distance 23 m (En Route → In Progress) → two photos → Visit Complete (Completed At/By, Customer Signed Off, Revisit Required, sign-off name, Work Summary).
- **Workarounds must use Forge itself** (15 Dec): "If there are forge limitations and things might just break or become unreliable then we need to have a work around but that too using forge itself."
- **Site setup is very important** (15 Dec). Judge-site setup is part of the acceptance, not an afterthought.
- **Deploy and commit still need Harsha's explicit go** (AGENTS.md).
- **Judge site is prasadamlokesh.atlassian.net** (15 Dec): "prasadam site is the judge site."
- **Auditor only; Dispatcher later if time** (15 Dec): "the agent that should work is auditor ... in both agents we want the auditor agent only." The Auditor "can be used to draw the entire picture of how the visit took place and be able to answer any question that an auditor might ask."
- **Portal and request type must be created automatically through Forge** (15 Dec): "this we have to crack now fundamentally ... as good as create new issue type ... the request type as well it has a screen and a couple of fields ... customer address ... handled automatic and through forge." "absolutely no way around, then we should craft the journey carefully."
- **SLA through Forge too; if Forge cannot, a button opens the Jira page to set it up once** (15 Dec): "if forge has a limitation maybe a button click will open me the endpoint where I can setup these and once I set them up, job done."
- **Goal: judges and customers do not struggle with JSM setup** (15 Dec): "enhance the onboarding user journey only."
- **No special builds for judges or customers** (15 Dec): "my worry is if I give you access there then you would do changes in such a way that things work there, I want that to run just like that ... I don't want anything to be built specifically on a purpose." Any Jira admin gets the same install link, installs the app, runs the in-app setup, and sees the product working. The judge site (prasadamlokesh) is just another install. No judge-only build or hand-made fixes there. Acceptance is the product's own install and readiness path, run on a fresh site.
- **Codegeist ships the Auditor agent only; Dispatcher is switched off** (15 Dec): "let's skip dispatcher agent for codegeist and only involve the auditor." The Auditor is built as `field-trip-auditor` in the manifest, read-only, prompt `rovo/auditor-prompt.md`, using the FV Auditor's eight questions.
- **Both agents ship: Dispatcher and Auditor** (15 Dec, supersedes the line above): "hmm.. we will put both I am sorry." The manifest keeps `field-trip-dispatcher` and adds `field-trip-auditor`.
- **The Auditor falls back to ticket history and says so** (15 Dec): "The FV Auditor reference in fv-handoff.md falls back to the changelog and labels those values 'from ticket history'. ... that's the whole point of audit - what and how and why things are exercised." When a visit field is empty, the Auditor reads the change history and labels the value "from ticket history". It never presents such a value as a stored field.

## Sign-in relay (19 Dec 2026)

- Harsha: "I know the owner" of the relay app `0f35827a` that the Field Technician App's callback points at. Field Trip uses that relay for every installation: `AUTH_RELAY_URL` = its `/auth/relay` address on production and development, and a shared `AUTH_RELAY_KEY` that Harsha made and set himself and gives to the owner. The 12 Dec design's own-installation relay home is not used.


## One Field Trip app; Sachin's branch (19 Dec 2026)

- The Codegeist app is ours (`3216065c`, the installation link, branch `codegeist`). Sachin's `0f35827a` ("Field Trip Dev") stays installed only as the sign-in relay.
- Harsha, asked whether portal and SLAs should block "ready" (ours) or be checked but never block (Sachin's): "no no then we keep 16 Dec decisions bring only what's new regarding setup". The 16 Dec rulings stand: Ready waits for the portal and SLAs (queues ignored); no optional readiness items, Queues check, Setup Guide agent or auto re-check on focus. Only setup pieces of Sachin's that are new and not declined are ported, by hand, into our tree.

## Unassign and the hidden assignee (19 Dec 2026)

- **"Unassigned to open" is wanted behaviour, not a foreign change** (19 Dec): "the unassigned to open flow is the one we recently brought." Clearing the technician on an Assigned visit sends it back to Open. Hard rule 1 still holds, so the app must do it (the issue-event trigger), not a Jira automation; the FV automation and the global Open transition are to be replaced once the app does it (gap check proposal C, `fv-guide-gap-check-2026-12-18.md`).
- **Assignee hidden while Open; assigning only through the transition screen** (19 Dec): "we want to hide assignee field when the ticket is open because we want to make sure that people will stick to transition screens to assign the technician, unassigning will again make it hidden and has to go through the transition screen." How to hide it and how to enforce it is not decided yet (proposal in the 19 Dec answer: hiding is cosmetic, so the event trigger also clears an assignee set in Open outside the Assign transition).
