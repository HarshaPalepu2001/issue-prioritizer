// Site-specific settings for this app. Change these if the JSM project or the
// "Customer Address" custom field change.

// The Jira Service Management project whose requests technicians work on.
export const PROJECT_KEY = 'DIST';

// Field ids are site-specific. Find them in the project's
// Space settings → Fields page (the "Field ID" column).

// The custom field that holds the customer's address: "Customer Address"
// (Paragraph, plain text), on the DIST request form and required there.
export const ADDRESS_FIELD_ID = 'customfield_13631';

// The JSM "Urgency" field (single select: Critical / High / Medium / Low).
// Set to null if the project does not use it.
export const URGENCY_FIELD_ID = 'customfield_10070';

// The project's SLA fields, soonest-to-matter first. `name` is only a
// fallback label; Jira sends each SLA's own name with its value.
export const SLA_FIELDS = [
  { id: 'customfield_10657', name: 'Time to done' },
  { id: 'customfield_10040', name: 'Time to first response' }
];

// The longest description kept for a job, in characters. Technicians can
// open the request in Jira for the full text.
export const DESCRIPTION_MAX_CHARS = 2000;

// How many new or changed addresses to geocode per run. Keeps each call well
// inside the Forge function time limit and the Geoapify free-tier rate limit.
export const GEOCODING_BATCH_SIZE = 5;

// Customer addresses are only searched for in this country (ISO 3166-1
// alpha-2, lower case), so an Indian address is never matched to a street of
// the same name abroad. Set to null to search worldwide.
export const GEOCODING_COUNTRY = 'in';

// The most tickets fetched from Jira in one call.
export const MAX_TICKETS = 100;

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
