# Issue Prioritizer – field service for Jira Service Management

A Forge app for field service teams working from a Jira Service Management
project (`DIST` by default).

- **Dispatchers** use the *Distance Prioritizer* queue page in JSM. It shows
  every technician's day as the same segmented bar the technician sees, with
  their current or next job and last known position, and lists requests with
  their status, SLA, geocoded customer address and the nearest on-duty
  technician.
- **Technicians** use a standalone web app on their phone, served by a Forge
  web trigger. They sign in with their Atlassian account and do all of their
  work there: start and end the day, follow a planned route with arrival
  times, check in on site, add notes, update the request status and complete
  jobs.

The technician page shows the day as one Jira parent issue, *Today*, with each job as
a child issue. Its progress bar has one segment per job: green when done,
blue for the job in hand (striped while on the way), grey still to do, and a
red or amber notch under a job whose SLA is at risk. "2 of 5 jobs done", the
next job and when the day should finish sit under the bar. A job whose SLA
runs out before the planned arrival is flagged red ("before you arrive"), so
the technician can change the order while there is still time.

The job in hand is the one opened row, with the one filled button that moves
the day forward (*Navigate*, or *Complete job* once on site); the other jobs
are one line each. Their right column shows the one value the list is sorted
by (the arrival time on the planned trip, the SLA time left, the priority,
the urgency or the due date), so the order always explains itself. Tapping a
job's summary opens the full request: what the customer reported, the
customer, every SLA, and actions to navigate, add a note, update the status
or open Jira. Jobs closed from the app count as done for the rest of the day
(India time).

Technicians choose their **work order**, and it is saved to their account.
The picker lists Distance and the ticket orders. Under Distance a toggle
chooses Best trip or Round trip, and it stays as they left it:

| Order | Jobs come in this order |
| --- | --- |
| Distance · Best trip (default) | By address only: the least total driving for the whole day, from where the technician is, ending at the last job, with each drive timed for the traffic at the hour it is driven (exact for up to 12 jobs) |
| Distance · Round trip | As Best trip, but the day starts and ends at a place the technician picks. Choosing Round trip opens a sheet: their saved locations (Office, Home, …) first, then *Current location* (where they are when they tap it, then where they start each new day). One tap plans the day. The pick stays until they change it; the way back counts in the plan |
| SLA time left | The SLA that runs out first (breached first, paused clocks by time left) |
| Priority | Emergency, Highest, High, … ; equal priority: the SLA that runs out first |
| Urgency | Critical, High, Medium, Low, not set |
| Due date | Overdue first, no due date last |

Each order uses its own measure only (Priority also uses the SLA to break
ties). Jobs that are still equal come oldest request first.

**Saved locations.** *Save location* in the top bar (any order, no round
trip needed), or *Save this location* in the Round trip sheet, stores where
the technician is standing under any name they choose (Office, Home,
Service center, …), up to 20. Saving a name they already use moves it. The
list lives on the technician's own Jira profile, as the user property
`fieldtrip.savedLocations`, so it follows them to any phone. It is written
with their own Atlassian sign-in and read by the app (`read:jira-user`); the
app keeps a copy in Forge KVS (`locations:<accountId>`) and uses it when Jira
cannot be read. The page is never sent the coordinates, only names and dates.
Removing a location asks once, because the only way back is to stand there
and save it again.

Whatever the order, a job the technician is already on leads the list: the
job they are on site at, then any field visit they started a trip to (even
if it was not the suggested one). The rest of the day is planned from there
in the chosen order.

The first job in the chosen order is what the dispatcher sees as the
technician's next job. Reassigning a request, or changing its address,
priority, urgency, status or SLA, updates the technician's list: the phone
learns about it with its next location upload (within 2 minutes while
moving, 10 while standing still), when the page comes back on screen, or
when they press *Refresh*.

Every change a technician makes in Jira is made with their own Atlassian
sign-in, so the issue history shows them as the author.

## Customer locations and distances

One pin per request is used everywhere: every distance, the dispatcher's
*View on map* and the technician's *Navigate* (both open Google Maps at the
pin's coordinates).

- **Pin.** The *Customer Address* is geocoded in India only. Geoapify is asked
  first and Ola Maps too unless Geoapify found the exact building. Only
  matches in the address's 6-digit PIN code are trusted, and the most precise
  one wins: the building, then the street, then the area. A building match
  whose house number the customer did not write, or that is a landmark they
  are only near ("Near Forum Mall"), counts as street level. Both screens
  show where the pin is and say so when it is only approximate.
- **Distance.** Ola Maps road distance and drive time, or, when Ola has no
  answer, a road estimate marked "(estimated)". Both screens use the same
  calculation, measured from the technician's latest position; the app saves
  a fresh fix as that position when it loads the job list, so the dispatcher
  measures from the same point. Drive times include live traffic, so two
  requests a minute apart can differ by a minute.
- **Traffic through the day.** Ola Maps only gives drive times for traffic
  right now, so the app learns how traffic changes by hour. Every Ola
  answer it already gets (job lists, the queue page) is a sample: minutes
  per km, filed under its hour and day type (weekday, Saturday, Sunday) in
  India time. Each later leg of a planned day is then Ola's live time ×
  (usual pace at the hour it is driven ÷ pace now); the drive about to start
  is exactly Ola's, and the "from you" on each card is always now. Until an
  hour has samples, a usual Indian-city rush-hour curve stands in for it;
  real samples outweigh it after a few days. No extra Ola calls; one shared
  KVS record (`traffic:profile`). Settings: `TRAFFIC_SETTINGS` in
  `src/config.js`.

## How it works

| Part | Where | What it does |
| --- | --- | --- |
| Queue page | `static/hello-world`, `src/index.js` | Dispatcher view (Custom UI) and its resolvers |
| Technician app | `src/technician-app.js`, `src/technician-page.js` | Web trigger that serves the page, the sign-in flow and a small JSON API |
| Sign in with Atlassian | `src/atlassian-auth.js`, `src/user-jira.js` | OAuth 2.0 (3LO); Jira writes are made with the technician's token |
| Job cache | `src/jobs.js` | Kept current by Jira issue events, so the app never polls Jira |
| Sessions and locations | `src/sessions.js` | Forge KVS: sessions, on-duty status, location trail for audit |
| Preferences | `src/preferences.js` | Each technician's chosen work order and round-trip base |
| Saved locations | `src/saved-locations.js` | Named places on the technician's Jira profile (user property), with a KVS copy |
| Helpers | `src/lib/*` | Distance, route planning, work orders, SLA parsing, validation, routing; covered by unit tests |

Load is kept low by design:

- Job lists are cached in Forge KVS and updated from `avi:jira:*:issue`
  events for the project, with a full resync at most once a day.
- The technician's page batches location points (every 2 minutes while
  moving, every 10 minutes when still) and buffers them offline. The reply
  to each upload says whether the job list changed, so the page never polls.
- Start my day records where the technician is, once. After that, location is
  shared only during a trip.

Technicians must be able to be assigned issues in the project (in JSM this
means they are agents). Each session is re-checked against Atlassian every
30 minutes, so removing someone's access signs them out.

## Setup

Requirements: [Forge CLI](https://developer.atlassian.com/platform/forge/set-up-forge/)
and Node.js.

1. Install dependencies and build the queue page:

   ```bash
   npm install
   cd static/hello-world && npm install && npm run build && cd ../..
   ```

2. Check the site settings in `src/config.js`: the project key and the field
   ids for *Customer Address*, *Urgency* and the SLA fields. Field ids are in
   the project's *Space settings → Fields* page. The address field must be on
   the request type's form (and should be required), so customers enter where
   the visit happens.

3. Deploy and install:

   ```bash
   npm run deploy
   forge install --non-interactive --site <your-site>.atlassian.net --product jira -e development
   ```

   `npm run deploy` rebuilds the queue page and deploys to the development
   environment, including Forge's pre-deployment checks.

4. Open the *Distance Prioritizer* queue page. The *Technician app* card shows
   the app's address and the callback URL needed in the next step.

5. In the [Atlassian developer console](https://developer.atlassian.com/console/myapps/),
   create an **OAuth 2.0 integration**:
   - Permissions → Jira API: `read:jira-work`, `write:jira-work`,
     User identity API: `read:me`.
   - Authorization → callback URL: the one shown on the queue page.
   - Distribution → enable sharing, so other people can sign in.

6. Store the credentials, geocoding key, and Ola Maps routing key as Forge
   variables, then deploy again:

   ```bash
   forge variables set -e development ATLASSIAN_CLIENT_ID <client id>
   forge variables set -e development --encrypt ATLASSIAN_CLIENT_SECRET <client secret>
   forge variables set -e development --encrypt GEOAPIFY_API_KEY <geoapify key>
   forge variables set -e development --encrypt OLA_MAPS_API_KEY <ola maps key>
   npm run deploy
   ```

   (`OLA_MAPS_API_KEY` enables road distances and traffic-aware ETAs via the
   Ola Maps Distance Matrix API. If omitted, the app falls back to a road
   estimate: straight-line distance × `roadFactor`, marked "(estimated)".)

7. Share the technician app's address with your technicians. They open it on
   their phone and choose *Sign in with Atlassian*.

## Development

```bash
npm test          # unit tests for src/lib
forge lint        # manifest and code checks
forge logs -e development --since 15m
```
