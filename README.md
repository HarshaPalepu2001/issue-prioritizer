# Issue Prioritizer – field service for Jira Service Management

A Forge app for field service teams working from a Jira Service Management
project (`DIST` by default).

- **Dispatchers** use the *Distance Prioritizer* queue page in JSM. It lists
  open requests with their geocoded customer address, the nearest on-duty
  technician, and every technician's status, current or next job and last
  known position.
- **Technicians** use a standalone web app on their phone, served by a Forge
  web trigger. They sign in with their Atlassian account and do all of their
  work there: start and end the day, follow a planned route with arrival
  times, check in on site, add notes, update the request status and complete
  jobs.

Each job card shows what the visit needs: priority, urgency, the SLA that
runs out first (with a live countdown), the customer, the address and when
the request was raised. *Details* opens the full request: what the customer
reported, their email, every SLA, and links to navigate or open Jira.

Technicians choose their **work order**, and it is saved to their account:

| Order | Jobs come in this order |
| --- | --- |
| Best route (default) | By address only: the least total driving for the whole day, from where the technician is |
| SLA time left | The SLA that runs out first (breached first, paused clocks by time left) |
| Priority | Emergency, Highest, High, … ; equal priority: the SLA that runs out first |
| Urgency | Critical, High, Medium, Low, not set |
| Due date | Overdue first, no due date last |

Each order uses its own measure only (Priority also uses the SLA to break
ties). Jobs that are still equal come oldest request first.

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

## How it works

| Part | Where | What it does |
| --- | --- | --- |
| Queue page | `static/hello-world`, `src/index.js` | Dispatcher view (Custom UI) and its resolvers |
| Technician app | `src/technician-app.js`, `src/technician-page.js` | Web trigger that serves the page, the sign-in flow and a small JSON API |
| Sign in with Atlassian | `src/atlassian-auth.js`, `src/user-jira.js` | OAuth 2.0 (3LO); Jira writes are made with the technician's token |
| Job cache | `src/jobs.js` | Kept current by Jira issue events, so the app never polls Jira |
| Sessions and locations | `src/sessions.js` | Forge KVS: sessions, on-duty status, location trail for audit |
| Preferences | `src/preferences.js` | Each technician's chosen work order |
| Helpers | `src/lib/*` | Distance, route planning, work orders, SLA parsing, validation, routing; covered by unit tests |

Load is kept low by design:

- Job lists are cached in Forge KVS and updated from `avi:jira:*:issue`
  events for the project, with a full resync at most once a day.
- The technician's page batches location points (every 2 minutes while
  moving, every 10 minutes when still) and buffers them offline. The reply
  to each upload says whether the job list changed, so the page never polls.
- Location is shared only while the page is open and the technician is on
  duty.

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
   forge deploy --non-interactive -e development
   forge install --non-interactive --site <your-site>.atlassian.net --product jira -e development
   ```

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
   forge deploy --non-interactive -e development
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
