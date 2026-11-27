// Site-specific settings for this app. Change these if the JSM project or the
// "Customer Address" custom field change.

// The Jira Service Management project whose requests technicians work on.
export const PROJECT_KEY = 'DIST';

// The custom field that holds the customer's address.
export const ADDRESS_FIELD_ID = 'customfield_10211';

// How many new or changed addresses to geocode per run. Keeps each call well
// inside the Forge function time limit and the Geoapify free-tier rate limit.
export const GEOCODING_BATCH_SIZE = 5;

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
// Route planning uses straight-line distance, stretched to approximate roads.
export const ROUTE_SETTINGS = {
  averageSpeedKmh: 30,
  roadFactor: 1.3,
  onSiteMinutes: 45
};

// Location points kept for audit, and the largest batch the page may send.
export const TRAIL_RETENTION_DAYS = 90;
export const MAX_POINTS_PER_UPLOAD = 60;

// The job list is rebuilt from a Jira search at most this often per
// technician. Between rebuilds it is kept current by Jira events.
export const JOB_RESYNC_HOURS = 24;
