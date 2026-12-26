# Codegeist 2026: Devpost entry, ready to paste

Written 22 December 2026 against production 4.19.0; testing instructions against 4.20.0. Deadline: 23 December, 1:30 am IST (22 December, 12:00 pm Pacific).

**Do not submit before these are settled:**

1. **Overseas fix: deployed in production 4.20.0, 22 December, 23:30 IST.** Tested on mgtechdemo at 23:57 with a simulated Sydney location: new space, pasted pin, Start trip, End trip refused at 1799 m and accepted at 19 m. Not tried on a real phone outside India.
2. Replace `[INSTALL LINK]` with the production installation link from the developer console, and `[YOUTUBE LINK]` with the public video.
3. Upload the final film, `~/Documents/codegeist-video/field-trip-film/out/field-trip-film-agents.mp4` (3:13, chosen by Harsha on 22 December), with the text under "YouTube upload" below. It does not show the `rovo:mcp` tools being used by another agent, which the Best app with Atlassian MCP bonus may need.

The Devpost form itself has not been seen (starting a project shows a CAPTCHA), so its field names may differ from the headings here.

---

## Project name

Field Trip

## Elevator pitch

Field Trip turns Jira Service Management into a field service desk. Every visit shows who went, when they arrived and the proof of work, recorded as it happens, not typed in later.

## Category

Apps for Specialized Industries

## Bonus prizes

- Best Agents: Rovo/Assignable agents
- Best app with Atlassian MCP

## Video

[YOUTUBE LINK]

### YouTube upload

- File: `field-trip-film-agents.mp4`. Captions: `field-trip-film-agents.srt`, English.
- Visibility: **Public**, not Unlisted or Private.

Title:

```
Field Trip: field service for Jira Service Management | Codegeist 2026
```

Description:

```
Field Trip turns Jira Service Management into a field service desk. Every visit shows who went, when they arrived and the proof of work, recorded as it happens.

Built on Atlassian Forge, with two Rovo agents: the Auditor explains what happened on a visit, and the Dispatcher helps the manager decide what to do next.

0:00 The problem
0:34 Meet Field Trip
0:44 Set up the space
1:10 Book and assign a visit
1:23 Start trip
1:34 End trip, checked at the address
1:46 Complete the visit with proof
2:05 The manager's view
2:23 Ask the Auditor
2:48 The Dispatcher
3:01 Get Field Trip

Made for Codegeist 2026.
```

## Installation link

[INSTALL LINK]

---

## About the project

### The problem

A technician leaves for a customer's site, and the service desk goes blind. Did they go? When did they arrive? How long were they there? A regional manager has to answer these questions, and in most Jira Service Management setups the answer is a phone call or a status someone changed at the end of the day.

Field service has its own rules: a visit only counts if someone was at the right address, did the work, and can show it. Field Trip puts those rules into Jira Service Management.

### What it does

**For the manager.** Set up creates a complete Field Visits space: work type, fields, screens, workflow, on-site checklist and customer booking form. The Field Trip page shows which visits are waiting and which technicians are free.

**For the technician.** A phone web page, with nothing to install. They sign in with their Atlassian account, see their visits, and tap Start trip and End trip. Photos, the checklist and the completion screen are on the same page, and everything is written to the Jira work item.

**For the auditor.** One work item answers who went, when they were assigned, when they left, when they arrived, when the work was completed, when proof was submitted, when it was closed, and what the customer said.

**The record is checked, not trusted.** A workflow validator runs on four steps:

- **Start trip** must come from the technician's page, with a fresh GPS reading.
- **End trip** works only within 50 metres of the customer's address when the address is pinned to the exact building. When the pin is approximate, Field Trip says so and records the distance instead.
- **Complete visit** needs two photos uploaded after arrival and a submitted checklist.
- **Close** needs a customer rating if the customer was reached.

Moving the ticket by hand in Jira does not get around this. Try it: the Start trip transition is refused from the work item.

**Rovo answers and recommends.** Field Trip Auditor explains how a visit happened, from the recorded facts. Field Trip Dispatcher recommends who should take a visit, and assigns only after the manager says yes.

### How we built it

Field Trip is one Atlassian Forge app. It uses no Jira automation rules and no other Marketplace apps.

- **Jira modules:** a workflow validator, an issue event trigger, a manager page and a panel on each visit.
- **Web trigger:** serves the technician page and its API. Technicians sign in with Atlassian, so photos, checklists and completions are saved under their own name. Trip readings are written by the app, so nobody can type them in.
- **Rovo modules:** two `rovo:agent` agents, their actions, and a `rovo:mcp` module that offers five read-only tools to other agents.
- **Forge storage:** settings for each space, trip readings and address lookups.
- **Outside services:** Geoapify finds the customer's address. Ola Maps gives a second opinion on Indian addresses. Road distance comes from Ola Maps in India and Geoapify elsewhere.

We kept a clear split. Forge computes and enforces: distances, times, SLA clocks and rules. Rovo judges and explains, using only what Field Trip's actions return. An agent never decides whether a technician arrived.

### Challenges

- **Running on any site.** Every Jira site has its own field, status and transition IDs. Set up creates everything through Jira's APIs, saves that site's IDs, then reads it all back before it says the space is ready.
- **What Jira does not let an app create.** There is no API for SLAs or for a request type's portal group. Set up writes the exact request for Rovo, the admin confirms it, and Field Trip checks the result.
- **Knowing when a map is wrong.** A geocoder always gives an answer, even a bad one. Field Trip checks the postcode and the match confidence, and labels a pin exact or approximate. With no matching postcode it sets no pin.

### What we're proud of

One visit runs from booking to closed inside Jira, and the times, places and proof on it come from the app rather than from memory.

### What we learned

Recording facts beats predicting them. We removed an expected travel time field, because an audit record should hold only what happened.

### What's next

A second worldwide map to double-check addresses outside India, and a Marketplace listing.

## Built with

`atlassian-forge` `jira-service-management` `rovo` `mcp` `javascript` `react` `node.js` `geoapify` `ola-maps`

---

## How it meets the main technology requirement

Field Trip is built entirely on Atlassian Forge and integrates with Jira Service Management and Rovo. Its manifest includes `jira:workflowValidator`, issue event triggers, a web trigger, Jira pages and panels, two `rovo:agent` modules, `action` modules and a `rovo:mcp` module. Development began on 23 November 2026, inside the submission period.

## Bonus write-up: Best Agents

**Field Trip Auditor** is read only. Open a visit, choose Ask the Auditor, and it answers eight audit questions in order: technician, assigned, trip started, arrived, completed, proof submitted, closed and customer feedback. It states how each distance was measured, labels any value it had to take from the ticket's history, lists refused trip attempts, and says "not recorded" when a fact is missing.

**Field Trip Dispatcher** helps a manager choose a technician using distance, SLA time left and current workload. It recommends first, and assigns one visit at a time after the manager says yes.

Both agents can be started from a work item. Their actions run as the person asking, so Jira's own permissions decide what they can see and change.

## Bonus write-up: Best app with Atlassian MCP

Field Trip's `rovo:mcp` module offers five read-only tools:

| Tool | What it returns |
| --- | --- |
| `get-visit-trail` | The full audit trail of one visit |
| `get-period-summary` | Counts, SLA results, travel and on-site time for a period |
| `get-needs-attention` | Visits and SLA clocks that need the manager now |
| `get-visit-candidates` | Technicians for a visit, with distance and workload |
| `get-technician-day` | One technician's visits for the day |

Assigning a visit is deliberately not offered. An outside agent can read the record but cannot change it. No tool returns a technician's coordinates.

---

## Testing instructions for judges

Plain text, ready to paste into Devpost. Every judge uses an address near them, on their phone (Harsha, 22 December). Needs production 4.20.0 or later (live).

```
YOU NEED
- A Jira Cloud site with Jira Service Management (the Free plan is enough), where you are a Jira admin.
- Rovo turned on for that site.
- A phone with location on. It is a web page, so there is nothing to install on the phone.
Field Trip works in any country. Use a real address near you. No API keys or test accounts are needed.

1. INSTALL
Open the installation link above, choose your site and accept the permissions.

2. CREATE THE SPACE
- In Jira, open Apps > Field Trip. Choose Set up, then Next. If Jira asks you to allow access, allow it.
- Keep the name "Field Visits" and the key FV. You are already added as a technician.
- Under "Maps and times", check the country and time zone. Choose Change if they are not yours.
- Choose Create space and wait for the steps to finish. If one stops, choose Retry; it carries on from there.
If you use another key, your buttons and work items start with that key instead of FV.

3. FINISH TWO ITEMS WITH ROVO
Jira has no API for these, so Rovo does them and you confirm. Under "Additional Jira configurations":
- Book a field visit on the customer portal: choose each Rovo button shown, send the message and confirm.
- SLAs: choose Set up with Rovo, send the message and confirm all six.
- Choose Re-check. If something is left, use its button again.
If Rovo is slow, go on to step 4 and come back later. The visit works without these two.

4. CREATE A VISIT AT A REAL ADDRESS NEAR YOU
Pick one:
- Quickest: the building you are in.
- Best test: a building 100 m or more away that you can walk to. You will see End trip refused, then accepted when you arrive.

Under "Try it", type the address and choose Create test visit. Write it like this:
  Building number and street, suburb or city, state, postcode, country
  455 George Street, Sydney NSW 2000, Australia
  10 Downing Street, London SW1A 2AA, United Kingdom
For the right pin:
- Always include the building number and the correct postcode. Without a postcode, no pin is set.
- Use the street address, not only a place name.
- Leave out flat, floor and unit numbers, and words like "near" or "opposite".

5. MAKE THE PIN EXACT
End trip checks the 50 metre rule only when the pin is exact. To be sure, set it yourself:
- In Google Maps, find the building. On a computer, right-click it and click the two numbers to copy them. On a phone, press and hold on it and copy the numbers.
- Open the visit in Jira and refresh the page. On the right, under Details, click FV Site Coordinates. If it is empty, look under More fields.
- Delete the numbers already there, paste yours (for example -33.871770, 151.206660) and save. Only one pair of numbers should be left, without brackets.
Do this before Start trip. The address and pin are locked once the trip starts.

6. ASSIGN IT
On the visit, choose FV Assign technician. Pick yourself, set Visit Region to All areas and save.
Optional check: choose FV Start trip in Jira. It is refused, because a trip can only start from the technician app.

7. RUN THE VISIT ON YOUR PHONE
a. Scan the QR code under "Technician link" on the Set up screen, or open:
https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/k_bRtzDdBZtyzKpbH7YzkDmhcts/go
b. Sign in with the same Atlassian account. If asked, choose your site and select Accept.
c. Tap Start my day and allow precise location.
d. On your visit, tap Start trip and confirm. You can start from anywhere. Keep this page open during the trip.
e. If you chose a building further away, tap End trip now. It is refused and tells you how far away you are.
f. At the address, tap End trip and confirm. It works within 50 metres.
g. Tap Complete job. Take two photos, fill in and submit the checklist, enter the work summary and customer sign-off, then complete the visit.

8. CLOSE IT
Back in Jira, choose FV Log feedback and close. Enter the call date and outcome. "Reached" also needs a customer rating.

9. ASK ROVO
- On the visit, open the Field Trip panel and choose Ask the Auditor. Then ask "Can I trust FV-1?", using your visit's key.
- In Apps > Field Trip, choose Brief me to open the Dispatcher.

IF SOMETHING STOPS YOU
- "Customer location is not set": Site Coordinates is empty or holds more than one pair of numbers. Paste one pin as in step 5.
- The panel says "Approximate pin": paste the pin as in step 5, before Start trip.
- "Start trip needs your location to within ±100 m": use a phone, not a laptop, turn on precise location, and stand near a window or outside.
- End trip says you are too far while you are there: step outside, wait a few seconds and try again.
- "Sharing stopped" after reloading the page: tap Resume sharing, or just end the trip when you arrive.
- A second visit will not start: end the first trip. Each technician can have one open trip.

DATA SENT OUTSIDE ATLASSIAN
Customer addresses go to Geoapify, and to Ola Maps for India, to find the location. The technician's position (when they start the day and during a trip) and site locations go to Geoapify (Ola Maps in India) for the road distance.
```
