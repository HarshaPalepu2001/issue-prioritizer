# Customer pin reliability: what is proven and what is not

Updated 24 December 2026. Production 4.22.0 activated the new check for eligible visits created from 14:27 IST (`2026-12-24T08:57:00Z`). Forge confirmed the existing production installation on mgtechdemo is up to date. The Codegeist source remains uncommitted.

> - **Production check on [FV-35](https://mgtechdemo.atlassian.net/browse/FV-35) passed for location.** Created after activation with the public Charminar address in Hyderabad, PIN 500002. Jira history confirms Field Trip populated Site Coordinates automatically. The panel showed “Approximate pin · Check the entrance before leaving.” The point was about 5 m from the [Wikipedia location](https://en.wikipedia.org/wiki/Charminar) and 26 m from [LatLong.net](https://www.latlong.net/place/charminar-hyderabad-telangana-india-11934.html). These are landmark references, not surveyed entrance coordinates. No manual correction, assignment or trip. Left the test open and unassigned.

On 24 December all 1,518 local tests passed. A second copy excluded the unrelated technician-link changes and their test, as in the 4.20.0 release. All 1,517 tests in that copy passed. Both web builds passed. Forge lint reported zero errors, the existing `app.rovo` warning and an incomplete permission check (“Unknown product”) in both copies.

The new tests cover a tie at 1,000 m and just beyond, conflicting answers from one map, and a US space with Australian and Indian addresses. A simulated 300 m tie showed the warning, opened directions to the request address, allowed Start and recorded a 300 m arrival without a refusal. The live check above did not exercise a known disagreement or a trip.

The design was approved on 23 December (`docs/project/decisions.md`). It covers new field visits only: two maps look up the address, Navigate goes to the address on the request, and End trip has the 50 m rule only for exact pins.

| Part | Status |
| --- | --- |
| 1. Local tests, on made-up data | Passed, with the gaps listed in 1.7 |
| 2. Development site | **NOT RUN** |
| 3. Phone | **NOT RUN** |
| 4. Internal report on real numbers | **NOT RUN** |

Harsha approved production activation and one Indian address check on mgtechdemo on 24 December.

## 1. Local evidence

### 1.1 Original checks on 23 December

| Check | Result |
| --- | --- |
| All tests | 1,514 pass, 0 fail (875 before this work) |
| The 875 tests from before this work, unchanged, on the new code | 854 pass, 21 fail. 20 fail only because their old set-up does not supply helpers that are new since then. 1 expects the job list's address without `nav=2`, which was changed on purpose. The current versions of all of them pass |
| `npm run build` | Passed |
| `git diff --check` | Passed |
| Android `testDebugUnitTest` | 43 pass, 0 fail |
| Android `lintDebug` | 0 errors, 4 warnings, none in the lines this work changed |
| Android `assembleDebug` | Built 0.2.2 (code 4) with a made-up address. This APK cannot be used on a phone |
| `forge lint` | **Not run**: the Forge login on this machine has expired |

The Android checks ran offline in a copy of `android/`. All tests use made-up maps, Jira, storage, addresses and people. No live service was called.

### 1.2 One visit from booking to report

`test/pin-journey.test.js` runs one visit through the real files. It books the visit, looks it up, edits the address, sets a pin by hand, opens the technician's page, starts and ends the trip, and reads the audit and the daily counts. It does this in the browser and in the Android version of the page.

- **Exact pin, End trip tapped 180 m away.** Refused. The same tap sent three times counts as one refused first attempt. There is no arrival until the technician is within 50 m.
- **Approximate pin, 180 m away.** End trip works, and 180 m is recorded.
- **A customer with another address on file, and a guest.** Same directions.

### 1.3 Section 6 of the design, row by row

"Proven" means the tests named here pass. Each one is a file in `test/` and the exact name of a test in it.

| Scenario | Status | Tests |
| --- | --- | --- |
| Buildings 49.9 m, 50 m and 50.1 m apart | Proven | `india-geocoding` "exact at 49.9 m and at 50 m, not at 50.1 m, on the unrounded distance"; `india-geocoding` "a distance of exactly 50 is still within 50 m, for buildings and for streets" |
| 1,000 m and just over | Proven | `india-geocoding` "over 50 m and up to 1,000 m: the better supported point, approximate, with the gap"; `india-geocoding` "over 1,000 m apart there is no pin, however sure one map is of the building"; `india-geocoding` "the attempt whose answers are least apart is the pair, and the better of the two is the pin (Harsha, 27 Dec)"; `india-geocoding` "swapping the maps swaps the answer: neither has a standing advantage" |
| Missing, partial, spaced, conflicting or wrong PIN | Proven | `india-geocoding` "the full six-digit PIN must be equal on both sides"; `india-geocoding` "a PIN written with a space, or twice, is the same PIN"; `india-geocoding` "no PIN, or two different PINs: no automatic pin, and the reason says which"; `pin-worker` "an address without a PIN ends without a map call" |
| One map fails, returns junk or another country | Proven | `india-geocoding` "one map alone never earns exact, however often it repeats itself"; `india-geocoding` "invalid, swapped or foreign points are dropped, and the other map still counts"; `india-geocoding` "malformed attempts and matches never throw and never earn a pin"; `pin-providers` "a failed Geoapify call does not stop Ola from answering" |
| Tower B becomes Tower A, landmark, named gate, village, street tie | Proven | `india-geocoding` "Tower A is never Tower B: an explicit contradiction is rejected from both maps"; `india-geocoding` "a simplified query is still judged by the original address"; `india-geocoding` "gates, towers and blocks compare as whole names, however they are written"; `india-geocoding` "a landmark is an approximate reference at most, and only when the rest of the address supports it"; `india-geocoding` "a named village in the full PIN is an approximate pin, from one map or both"; `india-geocoding` "only the street: used when both maps put it within 50 m in the same locality" |
| Both maps give the campus, without the tower or another part of it | Proven | `india-geocoding` "both maps give the campus 15 m apart but no tower: approximate at best"; `india-unexplained` "both maps know only the campus: a part they do not name costs the exact pin, whatever it is called"; `india-unexplained` "both maps name the part: exact, in the same or in another comma part" |
| First and third attempt succeed, outage, rate limit, duplicate workers, timeout mid-batch | Proven, with made-up maps and queue | `pin-journey` "what one, two and three pairs cost, from the booking to the pin"; `pin-journey` "many visits at once, every event twice, workers that die or fail half way: one pin each, never over six requests"; `pin-worker` "both maps down: six calls, unavailable, and no run starts by itself after that"; `pin-worker` "a Retry-After is waited out in full, and an event that comes early changes nothing"; `pin-worker` "workers that die every time cannot spend more than six calls"; `pin-providers` "a timeout at item one of five leaves four untouched, and says the first can be tried again" |
| Address edited during lookup, correction during retry, late answer, partial write, stale card | Proven | `pin-worker` "an edited address is a new run, and the old one can neither ask nor publish any more"; `pin-worker` "A, B, A: an answer for the first A is not used for the second"; `pin-publication` "a correction while the lookup runs ends the lookup, and a late answer does not touch it"; `pin-publication` "Jira written, storage failing: blocked, then finished without asking a map again"; `pin-trip` "while the route is asked, the address is edited: that Start trip is refused and nothing is written"; `visit-navigation` "before any event arrives, the address is edited: no directions, and the job list hears of it" |
| Unauthorized edit, missing record, bad or double coordinates, reassignment, unconfigured space | Proven locally. **Live**: probe A | `pin-publication` "who may not set the pin is put right, with the change on record"; `pin-publication` "empty, half, double-pasted and impossible coordinates are never a correction"; `pin-permissions` "only who may see, edit and assign the visit can confirm, whatever the page sends"; `pin-trip` "no record of the trip: End trip is refused with a way out, for an exact and an approximate pin"; `visit-navigation` "only the assigned technician who can see the visit is answered"; `visit-destination` "a plain job or an unconfigured space is legacy, whatever its dates" |
| Unauthorized edit races a new address or a correction | Proven | `pin-publication` "a correction made in the instant between the check and the write is not lost"; `pin-publication` "a bot over a dispatcher's correction nobody had seen yet: the correction comes back"; `pin-publication` "address and coordinates in one edit: the address wins"; `pin-permissions` "someone else writing in the middle of a confirmation is put right by the app, not in the dispatcher's name" |
| Exact and approximate arrival at 180 m | Proven locally. **Phone**: not run | `pin-journey` "browser, exact pin: booked, edited, corrected, driven, refused at 180 m, arrived, audited, counted"; `pin-journey` "android, approximate pin: End trip 180 m away is recorded as 180 m"; `pin-trip` "nothing the phone sends makes an exact pin approximate"; `pin-arrival` "the Auditor: 180 m on an approximate pin is said with the rule that did not apply"; `pin-arrival` "the manager page and Rovo measure from the pin, mark it approximate, and get no position" |
| App, Android, validator, dispatch and Auditor agree. No location after End | Proven locally. **Not opened** in Jira or on a phone. The Rovo agents were not run | `pin-readers` "exact: the projection says it once, for everyone"; `pin-readers` "one map: the projection says it once, for everyone"; `pin-trip` "no saved setting of the space changes the 50 m"; `pin-arrival` "nothing is recorded or shown after End trip" |
| Known customer with another address, and a guest | Proven | `pin-journey` "a customer with another address on file and a guest without a profile: the same directions, before and after Start trip"; `visit-navigation` "a customer's own address on file is never asked for, and never changes the answer"; `technician-navigation` "after Start trip the dialog asks too, and ignores the coordinates in the reply" |
| Verified manual pin, unexplained value, then an address edit | Proven locally. **Live**: probe A | `visit-navigation` "a pin a dispatcher confirmed sends its coordinates, until the address is edited"; `pin-publication` "a history that does not explain the value blocks travel until it does"; `pin-permissions` "the same digits as the automatic pin, confirmed on purpose, are a person's pin" |
| Google resolves the address 180 m from an exact pin | Refusal and wording proven. Real Google Maps **not checked** | `pin-journey` "android, exact pin: booked, edited, corrected, driven, refused at 180 m, arrived, audited, counted" |
| Last arrival far from an approximate pin | Proven | `pin-arrival` "180 m from an approximate pin: the arrival is where they were, the next estimate starts from the pin"; `pin-arrival` "the queue page shows the arrival with its time and accuracy, and measures from the pin, saying so" |
| New install, new visit, older visit edited, Australian and Indian addresses in each other's space | Proven locally. **Live**: not run | `visit-destination` "visits created from the activation instant on are v2, older ones stay legacy"; `pin-worker` "an older visit stays on the older lookup for good, also when edited"; `pin-worker` "after a reinstall empty storage gives every visit the policy it had"; `pin-worker` "a place abroad in an Indian space never reaches Ola"; `india-geocoding` "an address that says India is Indian, in any space" |
| A map echoes a key and address, repeated taps, lost reply, missing history | Proven | `pin-providers` "geoapify: 400 echoing the key and address is 'invalid', asked once, and repeats nothing private"; `pin-providers` "ola: 400 echoing the key and address is 'invalid', asked once, and repeats nothing private"; `pin-providers` "a provider body, URL or key never reaches the queue page or the log"; `pin-trip` "no log line of a trip has an address or a coordinate"; `pin-metrics` "an answer lost on the way: the retry is the same attempt, with the first reading"; `pin-metrics` "a failed write of the first refusal: the later arrival is not made the first"; `pin-report` "a key nobody allowed is refused at any depth, whatever it is called" |

### 1.4 What a lookup costs

From Jira's "created" event to a pin the technician can use, or the reason there is none. Measured in `pin-journey` for a visit nobody is assigned to yet.

The time is simulated. Geoapify was given 2 s to answer and Ola Maps 1 s. In the last row every call runs into its limit, 18 s and 10 s.

| Result | Map requests | Jira reads | Jira writes | Storage reads | Storage writes and deletes | Queue events | Time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exact on pair 1 | 2 | 5 | 1 | 9 | 15 | 1 | 2 s |
| Exact on pair 2 | 4 | 5 | 1 | 10 | 18 | 1 | 4 s |
| Exact on pair 3 | 6 | 5 | 1 | 11 | 21 | 1 | 6 s |
| No pair finds it | 6 | 4 | 0 | 11 | 20 | 1 | 6 s |
| Every call times out | 6 | 4 | 0 | 13 | 26 | 3 | 74 s |

These times do not include Forge's own waits for the queue, Jira or storage. Only the development site can show those. Since 27 December one event takes all three pairs unless a map asks for a pause; before, each pair waited for its own event.

**Many at once.** 20 visits, every event delivered twice, 5 workers at a time. 4 calls never came back and 2 failed.

- Every visit got one exact pin, written once.
- 50 map requests in all: at least 2 and at most 4 for one visit. The limit is 6.
- 15 visits had their pin within 16 s. The other 5 took 152 to 160 s, because a lost worker is only replaced after 150 s.

### 1.5 Checks that the tests can fail

In a copy of the code, one protection at a time was switched off. A test failed every time.

| Switched off | What failed |
| --- | --- |
| Navigate compares the address with Jira | Both exact journeys |
| Navigate compares the pin with Jira | Both exact journeys |
| The page compares the answer with its card | Both exact journeys |
| Only a person's pin sends coordinates | 3 of the 7 journey tests |
| A person's pin sends its coordinates | Both exact journeys |
| Who typed the pin is checked | Both exact journeys |
| Browser Navigate uses the answer | 3 of the 7 journey tests |
| Android Navigate uses the answer | 3 of the 7 journey tests |
| The dialog after Start trip asks first | `technician-navigation`, 1 test |
| After Start trip, the trip's own destination | `visit-navigation`, 3 tests |
| 50 m on exact pins | Both exact journeys |
| No 50 m on approximate pins | Both approximate journeys |

### 1.6 The review after the build

The whole change was read again against the design, and random visits were run through the real files with a separate model of what must be true. It found eight problems. All are fixed, each with a test that failed before.

| Found | Now | Tests |
| --- | --- | --- |
| "Hangar 2", "T2" or "Annexe" got an exact pin when both maps knew only the campus | Approximate, unless both maps name the part | `india-unexplained` |
| After one lost event or one failed Jira read, a technician's card said "Checking the customer address…" for up to 24 hours | Reading the job list looks at such cards again | `pin-missed` |
| A dispatcher's correction was lost when someone wrote the old value back before the app looked | Jira's history decides, not the text | `pin-missed` |
| With slow storage the wait sent to the queue was negative, and the attempt started about 30 s late | Never below 0. The test queue refuses what the real one refuses | `pin-worker` |
| A moment without an answer from Jira left a hand-set pin waiting for a person | Tried again by itself. A clear refusal still waits for a person | `pin-permissions`, `pin-publication` |
| Recovering a lost Start trip could overwrite an End trip reading | Written under the trip's lock | `pin-trip` |
| Forge's request for access was shown as "Jira did not save the pin" | Passed on, so Forge can ask | `pin-permissions` |
| The reason of a refused Confirm pin or Retry lookup vanished on the panel | Kept until the next click | `pin-panel` |

On the finished code: 1,600 random visits, half of them with overlapping work and edits in between, without a failure. 39,613 made-up campus addresses for which the maps had only the campus or another part: none got an exact pin (4,590 of 9,913 before the fix). Thirteen of the new protections switched off one at a time: a test failed every time.

### 1.7 Known gaps

1. **Only what the tests cover.** Whether the maps find real addresses, and whether "exact" is really within 50 m, was not measured.
2. **More pins are approximate than before the first fix above.** A word the app cannot tell from a building's name costs the exact pin, for example a firm without "Ltd", "Reception" or "Level 3". Those visits have no 50 m rule. How many is not known without real addresses.
3. **A slow Jira.** If Jira needs more than 1.5 s for a blocked card's reads every time, that card stays blocked in the list, with one try a minute.

## 2. Development site: NOT RUN

Every step here writes to a live site, so each needs Harsha's go-ahead. Development was installed on no site on 21 December. Harsha chooses the site first.

### 2.1 Before the deploy

1. Run `forge lint` on the selected build. Login worked on 24 December. This version adds one queue consumer and one function to the manifest, and no permission.
2. Go through `git status` and `git diff` with Harsha. This tree holds other uncommitted work too, and a deploy ships all of it.

### 2.2 Switch it on, in this order

1. Deploy to development with `FIELD_TRIP_PIN_ACTIVATED_AT` **not set**: `npm run deploy`. Install on the chosen site.
2. Open an older visit and book a new one. Both must behave as they do today. Each technician's job list is rebuilt once after this deploy, also with the check off.
3. Choose a moment later than the next deploy will finish, for example 30 minutes from now. Write it in full, with the zone:
   `forge variables set -e development FIELD_TRIP_PIN_ACTIVATED_AT 2027-01-15T10:00:00Z`
4. Deploy again. Forge applies a variable at the next deploy.
5. Check that the deploy finished **before** that moment. If it did not, a visit booked and started in between has no trip record and cannot be ended. The way out is to cancel it and book it again.
6. After that moment, book a new visit. From then on never move or clear this variable. To stop, use the pause (2.6).

### 2.3 Probe A: does Jira say what another person may do?

The app asks Jira (`permissions/check`) whether whoever typed a pin may set it. Atlassian does not say that this works for a Forge app.

1. As a dispatcher, open a new visit that has a pin. Type other valid coordinates straight into **Site Coordinates**.
2. Wait 10 s, reload, and look at the Field Trip panel.
3. Run `forge logs -e development --since 15m`.

- **Jira answers:** the panel says "Exact pin, confirmed by dispatch", and Navigate goes to those coordinates.
- **Jira refuses the question:** the panel says "Dispatch must confirm the pin on the visit", Start trip is off, and the log says "Who changed the pin of visit … could not be checked". Then every pin typed into Jira needs a second step: **Set the pin → Confirm pin** on the panel. The judge instructions say to paste a pin into Site Coordinates, so they must change.
- **Jira is down or too busy for a moment:** nothing is decided. The visit stays blocked, and the first look at it a minute later tries again. Wait two minutes, reload, and reload once more after 10 s before you call it a refusal.

Then do the same as a technician who may not assign visits. The automatic pin must come back.

### 2.4 Probe B: more than 5 lookups at once

Forge runs 5 lookups at a time. It does not say what happens to the others.

1. Book 12 visits with good, different addresses within a few seconds (a CSV import, or the API). Do not open them.
2. After 5 minutes, list them in Jira with the Site Coordinates column, without opening Field Trip.

- **All have a pin:** the others waited their turn.
- **Some are empty:** Forge dropped them. Open the queue page: that sends them again, and each must have its pin within about a minute. Until that is changed, a visit nobody opens could stay without a pin.

Note how long each took, from Created to the change of Site Coordinates in its history.

### 2.5 Real addresses

Use places whose real door is known. For each one write down the state, the distance from the pin to the real door, and where Google Maps goes with the address.

1. A Bengaluru address in an Australian space, and a clearly foreign address in an Indian space.
2. A village, a named gate, "near" a landmark, one tower of a campus, and a building with a unit such as "T2". Count how many pins are only approximate because of one unknown word (gap 2).
3. An address without a PIN, and one with a wrong PIN.
4. Edit an address while it is being checked, and after Start trip.
5. An older visit, edited after the switch-on. It must stay on the older rules.

If Google goes somewhere else than the pin, write it down. Do not move the pin or loosen the 50 m to make it fit.

Also open the queue page, the manager page and the panel. Ask the Auditor about one exact and one approximate visit. In the logs there must be no address, coordinate or key.

### 2.6 Probe C: the pause

1. `forge variables set -e development FIELD_TRIP_PIN_PAUSED_AT <a moment after the next deploy>`, then deploy. Leave the activation variable as it is.
2. Book a visit after that moment. It must use the older rules.
3. Start and end a trip on a visit booked before it. It must keep the new rules.

To go on, unset the pause and deploy. Visits already opened during the pause stay on the older rules.

## 3. Phone: NOT RUN

Needs the development site of part 2, a real phone and Harsha's go-ahead. Build 0.2.2 with that site's technician address (`android/README.md`). It must install over the version already on the phone.

1. **Old app first.** With 0.2.1 or older, look at a new visit. It must be one row that asks for an update, without an address. A trip already under way can still be ended.
2. Install 0.2.2 over it, without signing out. The saved page opens at once and then offers the update.
3. **Navigate** before and after Start trip, from the card, from Details and from the dialog after Start trip. Google Maps opens with the address on the request. After a pin was confirmed by hand, it opens with the coordinates.
4. Go back to Field Trip. The trip still shares the location, also with the screen locked.
5. **Exact pin.** Tap End trip more than 50 m away. It is refused, says how far, and says that Google Maps may lead somewhere else. At the door it works.
6. **Approximate pin.** End trip works further away. Jira shows the real distance.
7. After End trip the location notification goes away. `adb shell dumpsys location` shows no request from `com.fieldtrip.technician`.
8. Edit the address in Jira while the job is open on the phone, then tap Navigate. Nothing opens, and the new address shows.
9. Switch off the connection and tap Navigate. It says so and opens nothing.
10. **iPhone, Safari.** Navigate may be blocked there. A sheet with a link must show, and the link must open Maps.
11. A long address in Devanagari (over about 230 characters). It is too long for a link, so the page offers to copy it.
12. `connectedDebugAndroidTest`, only on a phone that is meant for tests: it runs on every connected one.

## 4. Internal report: NOT RUN

**There is no live report, and no combined dashboard.** The numbers are made inside each installation, and nothing shows, sends or logs them.

Proven locally, on made-up numbers (`pin-metrics` and `pin-report`, 49 tests):

- A refused tap delivered again counts once.
- Missing evidence is counted as missing.
- A rate without visits says "unavailable".
- An address, key, id or coordinate cannot get into the report.
- A metric that cannot be stored never changes a trip, and holds it up by 1 s at most.

Two decisions are open, and only Harsha can make them:

1. **Should the counts be made every day?** Nothing calls the counting now. It needs a daily `scheduledTrigger` in the manifest and no new permission. The visits' own facts are kept for 90 days, so the last 30 days can still be counted later.
2. **How may the counts leave an installation, and where do they go?** There is no way today, on purpose.

After that:

1. Deploy to development with the trigger, and let it run for a day with a few visits: one ended at the first tap, one refused first, one with a pin set by hand, one never finished.
2. Take the daily counts out in the approved way, as a JSON file.
3. Run `node scripts/pin-reliability-report.mjs <file>`.
4. Compare every number with the visits in Jira by hand. "First End trip refused for distance" must be the refused first taps out of all first taps on exact pins.
5. Open the file. It must hold numbers only.

A refusal is a reason to look. It does not prove a wrong pin, or that a technician did something wrong.

## 5. Good to know before switching it on

- **Two maps over 50 m apart.** From the 27 December decision, the attempt whose two answers are least apart decides, and the better answer of that pair is the approximate pin, Geoapify’s between equals. Over 1 km apart in every attempt needs dispatch, however sure one map is.
- **Pages that are already open.** A technician whose page is older than this release sees a new visit as "reload Field Trip to open it".
- **End trip from an older page.** It records no arrival for managers and no attempt id for the report. The Auditor still has the distance.
