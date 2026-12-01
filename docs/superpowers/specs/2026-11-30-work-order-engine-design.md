# Work order engine and reliable road distance — design

Date: 2026-11-30. Status: draft, waiting for approval.

## Why

On 2026-11-30 the technician app put a Critical job third and sent the
technician "14,500 km" to another job. The ordering code was fine; the job
locations were wrong (Bengaluru addresses geocoded to Puducherry and
Arkansas, one not found), and distance was a straight-line guess.

The technician needs a list they can trust. When they start their day and
pick how they want to work, the list tells them what to deal with first and
what can wait. Later, wherever they are, opening or refreshing the list
answers "which ticket should I take up now?" The product owner wants to add
more ways of ordering later by adding one entry, and the engine must handle
it reliably.

## What the technician sees

Each option in the "Work order" picker orders by one thing only. The top of
the list is what to deal with first, the bottom is what can wait.

| Option | Top of the list | Bottom of the list |
|---|---|---|
| Distance | Closest by road from where you are now | Farthest |
| SLA time left | Closes soonest (breached first) | Still has time |
| Priority | Highest priority | Lowest priority |
| Urgency | Critical | Low |
| Due date | Due soonest (overdue first) | Due latest |

Sketch (Distance chosen, on duty):

```
Work order: [ Distance ▾ ]
Closest first ↓ farthest last

1  DIST-9  Clinic refrigerator for vaccines…      3.5 km by road
2  DIST-1  Broadband router offline…              4.7 km by road
3  DIST-3  POS billing printer jamming…           7.5 km by road
4  DIST-7  Inverter battery not holding charge    14.6 km by road
5  DIST-5  Water purifier leaking…                15.1 km by road
           Approximate location (area only)
```

Sketch (SLA chosen):

```
Work order: [ SLA time left ▾ ]
Closes soonest ↓ still has time

1  DIST-4  …   SLA breached 20 min ago
2  DIST-9  …   Closes in 3 h 10 min
3  DIST-1  …   Closes in 19 h 53 min
4  DIST-6  …   No SLA running
```

Each card shows one "reason" line for the chosen option (road distance, SLA
time left, the priority name, the due date…). There are no arrival times or
drive-time estimates anywhere.

## Goals

- Every option orders by exactly one measure, from "deal with first" to
  "can wait".
- Distance is real road distance from the technician's current location.
- A job's map location is either right, marked "approximate", or marked
  "not found". It is never silently wrong (no results outside the service
  area).
- Adding an option tomorrow is one entry in `src/config.js`, then deploy.
  No other file changes for an option that uses an existing measure type.
- The same jobs and the same option always give the same order.

## Non-goals

- Arrival times (ETAs), drive-time estimates, or a planned day route.
- Live traffic.
- Mixing measures (e.g. distance inside Priority, or urgency inside
  Distance).
- An admin settings page for options (options are config entries).
- A "Map location" field on the request form (not added for now).
- Changing the dispatcher's "nearest technician" or the "I've arrived N m
  from the site" note; both keep straight-line distance because they measure
  closeness to one point, not order.

## Anti-goals (would be a failure even if it works)

- Any straight-line distance used to order jobs.
- A geocoded point outside the service area.
- Road-distance lookups on every location upload, or any polling.
- An option silently behaving differently from its label.

## Constraints

- Forge app; job list cached in KVS and kept current by Jira events; the page
  learns about changes through location-upload replies (no polling). See the
  field-service architecture notes in README.md.
- Geoapify only (same API key; `api.geoapify.com` is already allowed in
  `manifest.yml`). Free tier: 3,000 credits a day.
  - Geocoding: 1 credit per request.
  - Route Matrix: `max(sources, targets) × min(sources, targets, 10)` credits,
    so 1 technician × N jobs = N credits.
- Location is only known while the technician is on duty.
- Budget: a re-measure costs one credit per open job. Ten technicians with
  ten jobs each, re-measured 30 times a day, is the whole free tier; the
  500 m reuse rule keeps real use well below that, and a larger fleet needs
  a paid Geoapify plan.

## Approaches considered

1. **Stay on Geoapify and do it properly (chosen).** Restricted, checked
   geocoding plus the Route Matrix API for road distance. Same key and setup,
   cheap, no live traffic.
2. Switch to Google Maps (better Indian address matching, live traffic). Paid
   per element, needs a Google billing account and a new key. Not needed for
   ordering by distance.
3. A route-planning service (Geoapify Route Planner). Built for spreading
   jobs across many technicians with time slots; its priority rules drop
   low-priority jobs and do not match "one measure per option".

Where options are added: a config entry plus deploy (chosen; quick to build,
every change is in git) rather than a settings page in Jira (about twice the
build).

## Design

### 1. Work order options are config entries

`src/config.js` gets one list. Each entry names its label, what it ranks by,
and the two end labels:

```js
export const WORK_ORDERS = [
  { id: 'distance', label: 'Distance', first: 'Closest first', last: 'farthest last',
    by: { type: 'distance' } },
  { id: 'sla', label: 'SLA time left', first: 'Closes soonest', last: 'still has time',
    by: { type: 'sla', fields: ['customfield_10657', 'customfield_10040'] } },
  { id: 'priority', label: 'Priority', first: 'Highest priority', last: 'lowest priority',
    by: { type: 'priority', values: ['Emergency', 'Highest', 'High', 'Medium', 'Low', 'Lowest'] } },
  { id: 'urgency', label: 'Urgency', first: 'Most urgent', last: 'least urgent',
    by: { type: 'select', field: 'customfield_10070', values: ['Critical', 'High', 'Medium', 'Low'] } },
  { id: 'due', label: 'Due date', first: 'Due soonest', last: 'due latest',
    by: { type: 'date', field: 'duedate' } }
];
export const DEFAULT_WORK_ORDER = 'distance';
```

Measure types (adding an option of an existing type is config only; adding a
new type is code):

| Type | Needs | Order | Reason line |
|---|---|---|---|
| `distance` | — | road metres, smallest first | "4.7 km by road" |
| `sla` | `fields` (JSM SLA field ids) | soonest due among the listed SLAs first; breached first (most overdue first); paused clocks count from now with their time left | "Closes in 3 h 10 min" / "SLA breached 20 min ago" |
| `priority` | `values` (highest first) | position in `values` | "Priority: Emergency" |
| `select` | `field`, `values` (first = deal with first) | position in `values` | "Urgency: Critical" |
| `date` | `field`; optional `latestFirst: true` | earliest first (so overdue first) | "Due Dec 2" |
| `number` | `field`; optional `lowestFirst: true` | highest first | "<label>: 42" |

Rules the engine applies to every option, the same way:

- **One measure.** Jobs are compared only by the option's measure.
- **Missing values go last.** A job with no value (no SLA running, no due
  date, a value not in `values`, no road distance) goes below every job that
  has one. Its reason line says why ("No due date", "Location not found").
- **Ties: oldest request first, then issue key.** The same input always gives
  the same output.

Validation: the list is checked when the module loads and in a unit test.
Ids must be unique, the type known, required properties present, `values`
non-empty with no duplicates. `npm test` fails on a bad entry. At runtime, a
bad entry is logged and left out of the picker; the other options keep
working. A saved preference for an option that no longer exists (including
the old `route`) falls back to `DEFAULT_WORK_ORDER`.

### 2. Plumbing driven by the entries

So that a new entry needs no other change:

- `jira.js`: the fields requested from Jira include every `field` (and SLA
  `fields`) named by the entries. `toTicket` stores each one, normalized by
  type, in `ticket.values[fieldId]` (select → option text, date → ISO date,
  number → number, priority → name, SLA → the existing SLA summary).
- `jobs.js`: `toJob` copies `values`; "visible field" change detection
  includes `values`. `JOB_SCHEMA` is derived from the sorted list of entry
  field ids, so adding a field rebuilds every technician's cache once,
  automatically.
- `/api/me` returns the options (id, label, first/last labels); `/api/jobs`
  returns jobs already ordered, each with its `reason` text and flags. The
  page builds the picker, the "first ↓ last" line and the reason line from
  that data and has no option-specific code. `ORDER_HINTS` and the
  `'route'` branches in `technician-page.js` go.

### 3. Distance: real road distance from where the technician is now

- **From:** the technician's current position: the `lat`/`lon` the page
  sends with the list request, else their last uploaded position while on
  duty.
- **How:** Geoapify Route Matrix, `POST /v1/routematrix`, `mode: "drive"`,
  one source (the technician) and one target per job that has a location
  (`[lon, lat]` order). Result `sources_to_targets[0][j].distance` in metres.
  Cost: N credits for N jobs.
- **Measured from where they are each time, not chained.** After a job is
  closed the list changes, the page reloads it, and the order is measured
  again from the new spot, so the top card is always "closest from here".
- **When it is looked up:** only when the job list is loaded (opening the
  app, Refresh, picking an option, or the "jobs changed" reply), never on a
  location upload. The result is saved per technician in KVS
  (`roads:<accountId>` → origin, the job keys and coordinates it covered,
  distances, time). It is reused while the technician is within 500 m of
  that origin and the jobs and their coordinates are unchanged.
- **Unreachable pair** (`distance: null`): the job goes last with "No road
  route found".
- **If Geoapify fails:** use the saved distances if any (the list says
  "Road distances from 2:10 PM"); if none, the Distance option shows the
  jobs oldest-first with "Road distances are unavailable right now". Never a
  straight-line fallback.
- **Off duty / no location:** the Distance option shows the jobs oldest-first
  with "Start your day to see them by distance".

### 4. Reliable job locations (geocoding)

- New config `SERVICE_AREA = { name: 'Bengaluru', latitude: 12.9716,
  longitude: 77.5946, radiusKm: 60 }`.
- Request: `text=<address>`,
  `filter=circle:<lon>,<lat>,<radius m>|countrycode:in`,
  `bias=proximity:<lon>,<lat>` (service-area centre), `format=json`,
  `limit=5`, `lang=en`.
- **Exact** when the best result has `rank.confidence` at or above a
  threshold, and, if the address contains a 6-digit PIN code, the result's
  `postcode` does not contradict it (a result with no postcode is allowed;
  a different postcode is not).
- Otherwise a second request for the area only (PIN code plus locality and
  city from the address). If that is accepted, the job is **approximate**:
  it is still placed by road distance, and its card says
  "Approximate location (area only)".
- Otherwise **not found**: last in the Distance option, "Location not found";
  other options are unaffected.
- The geocode record (`geo:<issueKey>`) gains `precision`
  (`exact` | `approximate`), `confidence`, `matchType` and a record version.
  Records without the new version are redone once, which re-locates every
  existing job (including DIST-5, DIST-7 and DIST-9).
- The dispatcher view shows "approximate" or "not found" next to the
  address, so the address text can be fixed in Jira.

### 5. What is removed

- "Best route" and its blended urgency-and-travel scoring (`lib/route.js`:
  `planRoute`, `withTravel`, `urgencyWeight`, `travelMinutes`).
- All ETA and drive-time text on the technician page (`etaText`), and
  `etaMinutes` on the dispatcher's "next job".
- The hard-coded rank tables in `lib/ranking.js` (now the `values` lists in
  the entries).
- The dispatcher's "next job" is still the top job in the technician's
  chosen order.

## Calls made without asking (please check)

- Ties go to the oldest request first.
- Distance means road distance (metres), not drive time.
- Default option is Distance.
- Service area is Bengaluru, 60 km around the city centre.
- Road distances are re-measured when the list is loaded and you've moved
  more than 500 m; the list does not re-order by itself while you drive.
- A job whose address is only found at area level is still placed by
  distance, marked "approximate".

## Left to the builder

- The confidence threshold, chosen by running the 10 DIST addresses through
  it: every Bengaluru address ends exact or approximate inside the city,
  nothing outside the service area.
- How the area-only query is built from the address text.
- Exact reason-line wording and styling.
- KVS shape for the saved road distances.

## Testing

- Unit tests per measure type: order, missing values last, ties, unknown
  values.
- A generic test that runs every configured entry over a sample list with
  ties and missing values and checks the order is stable and the end labels
  exist; it fails on an invalid entry.
- Geocoding acceptance tests with recorded Geoapify responses for the 10 DIST
  addresses, including the Puducherry and Arkansas cases.
- Road distance tests with a recorded Route Matrix response: reuse within
  500 m, re-measure after moving or a job change, null distance, and the
  Geoapify-down path.
- Live check on DIST: from the technician's location, the Distance option
  lists 9, 1, 3, 7, 5 (closest to farthest by road, as measured on
  2026-11-30).
