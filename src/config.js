// App-wide settings. The JSM spaces the app works with (project, address,
// urgency, SLA and visit field ids) are in src/spaces.js.

// The longest description kept for a job, in characters. Technicians can
// open the request in Jira for the full text.
export const DESCRIPTION_MAX_CHARS = 2000;

// The one technician link, shown and shared by every site and install: the
// front door (src/front-door-page.js), which opens each person's own site.
// Without /go it is one site's own page and refuses everyone else.
export const TECHNICIAN_APP_URL = 'https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/k_bRtzDdBZtyzKpbH7YzkDmhcts/go';

// How many new or changed addresses to geocode per run. Keeps each call well
// inside the Forge function time limit and the Geoapify free-tier rate limit.
export const GEOCODING_BATCH_SIZE = 5;

// The most tickets fetched from Jira in one call.
export const MAX_TICKETS = 100;

// ── The two-map address check (src/visit-destination.js) ──────────────────
// Which field visits get it, for every site this deployment serves:
//   FIELD_TRIP_PIN_ACTIVATED_AT  visits created at or after this instant.
//                                Not set: off, and every visit works as before.
//   FIELD_TRIP_PIN_PAUSED_AT     while set, visits created at or after this
//                                instant stay on the older lookup. Visits
//                                already on the new one keep it.
// Both are full instants with a zone, such as 2027-01-15T00:00:00Z; one that
// is not counts as not set (activation) or as "nobody new" (pause). Forge
// applies a variable at the next deploy.
//
// Once a visit was created after the activation instant, never clear or move
// it: visits under way would change rules in the middle. To stop, set the
// pause. Choose an instant after the deploy that carries it, or visits made in
// between start on the older lookup and change over.
//
// Read on each use, like every other variable here: Forge does not say that
// variables are there yet when a file loads.
export const pinRollout = () => ({
  activatedAt: process.env.FIELD_TRIP_PIN_ACTIVATED_AT,
  pausedAt: process.env.FIELD_TRIP_PIN_PAUSED_AT
});

// ── Dispatching ───────────────────────────────────────────────────────────
// What Jira must allow someone to dispatch a space's visits: the manager
// page and Retry lookup require this. Native pin edits follow Jira edit rights.
export const DISPATCH_PERMISSIONS = ['BROWSE_PROJECTS', 'ASSIGN_ISSUES'];

// ── Sign in with Atlassian (OAuth 2.0, 3LO) ────────────────────────────────
// Create an OAuth 2.0 integration in the Atlassian developer console, add
// these scopes, set its callback URL to `<technician app URL>/auth/callback`,
// then store its credentials as Forge variables:
//   forge variables set ATLASSIAN_CLIENT_ID <client id>
//   forge variables set --encrypt ATLASSIAN_CLIENT_SECRET <secret>
export const OAUTH_SCOPES = ['read:jira-work', 'write:jira-work', 'read:me', 'offline_access'];

// How long a technician stays signed in on a device.
export const SESSION_TTL_DAYS = 14;

// How often a signed-in session is re-checked against Atlassian: the user's
// sign-in must still be valid and they must still be assignable on the
// project. Removing someone's access in Atlassian signs them out within this.
export const SESSION_RECHECK_MINUTES = 30;

// ── Technician's day ────────────────────────────────────────────────────────
// Every distance in the app (queue page and technician app alike) is an Ola
// Maps road distance and ETA when OLA_MAPS_API_KEY is configured, or else a
// road estimate: straight-line distance × roadFactor at averageSpeedKmh.
export const ROUTE_SETTINGS = {
  averageSpeedKmh: 30,
  roadFactor: 1.3,
  onSiteMinutes: 45
};

// Time-of-day traffic (lib/traffic.js, src/traffic.js). Ola Maps only gives
// drive times for traffic as it is right now, so the app learns how traffic
// changes through the day from the drive times Ola has already given it,
// and times each leg of a planned day for the hour it will be driven.
//   minLegKm                   shorter legs are mostly parking and signals,
//                              so they are not used to learn traffic
//   minSampleKm                least road distance in one sample
//   minSpeedKmh, maxSpeedKmh   legs outside these speeds are treated as bad
//                              data and not used
//   minMinutesBetweenSamples   at most one sample per hour slot this often,
//                              so many refreshes in a row count as one
//   maxSamplesPerSlot          the running average per hour slot counts at
//                              most this many samples, so traffic of months
//                              ago fades out as new samples come in
//   priorWeight                how many samples the starting rush-hour
//                              curve is worth; learned samples outweigh it
//                              once a slot has more than this many
export const TRAFFIC_SETTINGS = {
  minLegKm: 0.5,
  minSampleKm: 3,
  minSpeedKmh: 2,
  maxSpeedKmh: 100,
  minMinutesBetweenSamples: 10,
  maxSamplesPerSlot: 60,
  priorWeight: 6
};

// Ola Maps Distance Matrix settings.
// Set `useBasicMatrix: true` to use `/routing/v1/distanceMatrix/basic`
// (standard road ETAs without live traffic, lower Tier 2 cost).
//   maxMatrixPoints       most jobs per technician given road distances
//   maxDispatcherTickets  most open tickets given road distances on the
//                         queue page (newest first; the rest use the road estimate)
//   techniciansPerTicket  on the queue page, how many of each ticket's
//                         closest technicians (in a straight line) are
//                         compared by road to pick the nearest
export const OLA_MAPS_SETTINGS = {
  useBasicMatrix: false,
  maxMatrixPoints: 15,
  maxDispatcherTickets: 25,
  techniciansPerTicket: 3
};

// Location points kept for audit, and the largest batch the page may send.
export const TRAIL_RETENTION_DAYS = 90;
export const MAX_POINTS_PER_UPLOAD = 60;

// The job list is rebuilt from a Jira search at most this often per
// technician. Between rebuilds it is kept current by Jira events.
export const JOB_RESYNC_HOURS = 24;
