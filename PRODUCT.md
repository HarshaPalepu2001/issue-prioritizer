# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Field technicians** (primary): agents on the DIST Jira Service Management project who visit customer addresses across Indian cities. They run their whole working day from a phone web app: start the day, follow a planned route, record arrival, add notes, change status, complete jobs, end the day. They glance at the phone in every setting: mounted on a two-wheeler, in a car or van dash mount, in hand on foot. Design for the harshest case: outdoor glare and one-second glances, often one thumb.
- **Dispatchers**: JSM agents who watch requests and technicians from the *Distance Prioritizer* queue page inside Jira: which technician is nearest to each request, who is on duty, who is on site, what is next.

## Product Purpose

Issue Prioritizer is a Forge app that turns a JSM project into a field-service operation without a separate tool. Requests are created and tracked in Jira; technicians work them from their phone; every change they make is written to Jira under their own Atlassian sign-in. Success: a technician knows what to do next at a glance, never misses an SLA they could have met, and never has to open Jira; a dispatcher sees the whole field at a glance from inside JSM.

## Positioning

The field app is Jira itself, carried into the street: the same requests, statuses, SLAs and people, with route planning that times each leg for the traffic at the hour it is driven (learned from Ola Maps answers), PIN-code-checked customer pins, and no polling. Nothing is copied into another system.

## Operating Context

- Technician app: one self-contained HTML page served by a Forge web trigger, opened in a phone browser. Strict Content-Security-Policy: inline script and style only, no external fonts, scripts or images; text from Jira is inserted with `textContent`. Location is shared only while on duty and the page is open.
- Queue page: Custom UI (React 16, `@forge/bridge`) inside JSM, refreshed every minute while open.
- Jira concepts the technicians already know: issue keys (DIST-42), statuses and status categories, priorities, the JSM Urgency field, SLAs (Time to done, Time to first response), request types, internal versus customer-visible comments.
- Work orders the technician chooses, in one picker: Distance (the default) and the ticket orders (SLA time left, Priority, Urgency, Due date). Under Distance a toggle chooses Best trip or Round trip. Round trip asks where the day starts and ends: a location they saved under their own name, such as Office, Home or Service center, kept on their Jira profile, or else Current location. One tap plans it, and the pick stays until they change it. The right column of the list always shows the measure the list is sorted by. A job the technician has started a trip to, or is on site at, always leads the list.

## Capabilities and Constraints

- Sign in with Atlassian (OAuth 3LO); sessions re-checked every 30 minutes.
- Start / end the day; batched GPS uploads (2 min moving, 10 min still) buffered offline; the reply says whether the job list changed.
- Planned arrival times for each stop; distance and drive time from the technician now (Ola Maps road distance, or an estimate marked as such).
- Automatic arrival prompt within 150 m of the pin; arrival note and optional move to In progress.
- Notes (internal or visible to the customer), status transitions, completion with a required note.
- Pin precision: exact, street, or area; approximate pins are flagged everywhere.
- Dispatcher: tickets with nearest on-duty technician, technicians with duty, current/next job and last seen; positions hidden off duty.
- No per-job message thread exists today; comments are written, not read back.

## Brand Commitments

- The visual vocabulary is the Atlassian Design System (Jira's design language): its colour tokens, lozenges, status categories, priority and issue symbols, avatars. The technician app and the queue page must feel like one product inside Jira. Within that vocabulary, the technician's experience should be original: Jira's symbols used to tell the day's story at a glance, not a copy of Jira's screens. (User's words: use the Jira design language to have conversations; the experience should be original; symbolism.)
- Voice: plain, direct, second person to the technician; says exactly what will be written to Jira.

## Evidence on Hand

- Real behaviour and data shapes in `src/` (jobs, SLAs, route, technician status). No real screenshots, customers or usage figures; any preview data is synthetic and must be labelled as such.

## Product Principles

1. The next thing to do is always the biggest thing on the screen.
2. Every figure says where it came from: road or estimate, exact pin or approximate, now or planned.
3. Jira stays the record: the app never hides that a tap writes to a ticket, under the technician's name.
4. Nothing polls; the phone hears about changes when it uploads or comes back on screen.
5. One glance, outdoors, one thumb.

## Accessibility & Inclusion

- Readable in direct sunlight: high contrast, no meaning carried by colour alone, large touch targets (at least 48 px) for gloved or one-thumb use.
- Respect reduced motion; English UI today, Indian addresses and names of any length.
