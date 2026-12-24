// How directions reach the technician's page, for visits under the two-map
// check (lib/visit-destination.js visitPolicy 'v2'). Pure functions, no Forge
// imports.
//
// The page asks GET /api/jobs/:key/navigation (src/navigation.js) at every tap
// and builds the link from the answer with the function below, its only way to
// make one for these visits. A page that does not know how to ask, one that
// does not send `nav=2`, is not sent what it would need to travel there.

/** Longest link Google Maps promises to open (its URL documentation). */
export const MAX_DIRECTIONS_URL = 2048;

/**
 * directionsUrl(target) as the page runs it (src/technician-page.js puts this
 * text in its script; the page may load no file of its own). `target` is the
 * endpoint's answer, { kind: 'address' | 'manual', value }. Null for anything
 * else, and for a value that does not fit in a link: never a shorter one.
 */
export const DIRECTIONS_URL_JS = `function directionsUrl(target) {
    var isKnown = Boolean(target) && (target.kind === 'address' || target.kind === 'manual');
    if (!isKnown || typeof target.value !== 'string' || !target.value.trim()) return null;
    try {
      var url = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(target.value) + '&travelmode=driving';
      return url.length <= ${MAX_DIRECTIONS_URL} ? url : null;
    } catch (e) { return null; } // text with half a character in it
  }`;

const isUnderNewRules = (job) => Boolean(job.pinPolicy) && job.pinPolicy !== 'legacy';

/** A visit not started yet, for a page that cannot open it. Older pages show the summary and `locationStatus`. */
const standIn = ({ key, space, projectId, status, statusId, statusCategory }) => ({
  key, space, projectId, status, statusId, statusCategory,
  summary: 'New visit: reload Field Trip to open it',
  description: 'Reload this page to see this visit. In the Android app, install the latest Field Trip.',
  address: '', formattedAddress: null, priority: null, urgency: null, requestType: null, dueDate: null, created: null, customer: null, slas: [],
  latitude: null, longitude: null, locationPrecision: null, locationStatus: 'Reload this page, or update the Android app.',
  visit: true, trip: null, tripStartedAt: null, distanceKm: null, travelMinutes: null, etaMinutes: null, byRoad: null
});

/**
 * A visit under way, for the same page: End trip and the rest keep working.
 * Its Navigate sends coordinates when it has them and the address when not,
 * so it only gets those of a pin a person confirmed.
 */
function withoutPin({ pinPolicy, revision, source, canNavigate, canStart, isUnderWay, ...job }) {
  if (source === 'manual') return job;
  return { ...job, latitude: null, longitude: null, locationStatus: 'Directions go to the address on the request.' };
}

/**
 * A technician's jobs for the page that asked: { jobs, rows }. `jobs` are the
 * ones to plan and route; `rows(planned)` is what to send, given them in the
 * order they came out. `isCurrent`: the page sent nav=2, or nothing is to be
 * withheld because the rollout is off. Older visits and plain jobs are never
 * touched. No calls.
 */
export function jobsForPage(jobs, { isCurrent }) {
  if (isCurrent) return { jobs, rows: (planned) => planned };
  const withheld = jobs.filter((job) => isUnderNewRules(job) && !job.isUnderWay);
  return {
    jobs: jobs.filter((job) => !withheld.includes(job)),
    rows: (planned) => [...planned.map((job) => (isUnderNewRules(job) ? withoutPin(job) : job)), ...withheld.map(standIn)]
  };
}
