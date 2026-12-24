// Small HTTP helpers for the technician web app's web trigger.
//
// Forge web triggers receive a plain request object
// ({ method, path, userPath, headers, queryParameters, body }) and must return
// { statusCode, headers, body }. Header values are arrays of strings on both
// sides. Nothing here imports Forge, so it can be unit tested with Node.

// Headers sent with every response. `no-store` stops browsers and proxies
// from caching ticket data; `no-referrer` stops the URL leaking to other sites.
const BASE_HEADERS = {
  'Cache-Control': ['no-store'],
  'X-Content-Type-Options': ['nosniff'],
  'Referrer-Policy': ['no-referrer']
};

// The page only loads its own inline script and style, only talks back to
// the same origin, and starts only its own service worker (/sw.js), so a
// strict Content-Security-Policy is possible.
const PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "connect-src 'self'; img-src 'self' data:; worker-src 'self'; base-uri 'none'; " +
  "form-action 'none'; frame-ancestors 'none'";

/** Build a JSON response. */
export function jsonResponse(statusCode, data) {
  return {
    statusCode,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': ['application/json; charset=utf-8']
    },
    body: JSON.stringify(data)
  };
}

/** Build a JSON error response with a human readable message. */
export function errorResponse(statusCode, message) {
  return jsonResponse(statusCode, { error: message });
}

/** What a technician reads about a job that is not theirs, or that they may not see: the two sound the same. */
export const NOT_YOUR_JOB = 'This job is not on your list any more. Refresh your jobs.';

/** Build the HTML response for the technician page. */
export function htmlResponse(html) {
  return {
    statusCode: 200,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': ['text/html; charset=utf-8'],
      'Content-Security-Policy': [PAGE_CSP]
    },
    body: html
  };
}

/**
 * Build the response for the page's service worker (src/service-worker.js).
 * The worker is served from <page>/sw.js but looks after the page itself,
 * one level up, which `Service-Worker-Allowed` permits. `no-store` (from
 * BASE_HEADERS) makes the browser check for a new worker on every open, so
 * a fixed or retired worker reaches phones at once.
 */
export function scriptResponse(script) {
  return {
    statusCode: 200,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': ['text/javascript; charset=utf-8'],
      'Service-Worker-Allowed': ['/']
    },
    body: script
  };
}

/** Send the browser to another URL (used by the sign-in flow). */
export function redirectResponse(location) {
  return {
    statusCode: 302,
    headers: { ...BASE_HEADERS, Location: [location] },
    body: ''
  };
}

/** Read one header value, ignoring the header name's case. */
export function getHeader(headers, name) {
  if (!headers) return undefined;

  const wanted = name.toLowerCase();

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      return Array.isArray(value) ? value[0] : value;
    }
  }

  return undefined;
}

/** Pull the token out of an `Authorization: Bearer <token>` header. */
export function getBearerToken(headers) {
  const value = getHeader(headers, 'authorization');
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(value || '');
  return match ? match[1] : null;
}

/** Read the first value of a query parameter as a string (or undefined). */
export function getQueryParam(request, name) {
  const value = request.queryParameters?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Parse a JSON request body. Returns `{ ok: true, data }` or
 * `{ ok: false }` for missing / invalid / oversized bodies.
 */
export function parseJsonBody(request, maxBytes = 20000) {
  const body = request.body || '';

  if (body.length > maxBytes) {
    return { ok: false };
  }

  try {
    const data = JSON.parse(body || '{}');
    return data && typeof data === 'object' && !Array.isArray(data)
      ? { ok: true, data }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}

// Jira issue keys look like "DIST-123".
const ISSUE_KEY = '([A-Z][A-Z0-9_]+-\\d+)';
// Jira form ids on an issue are UUIDs.
const FORM_ID = '([A-Za-z0-9-]{1,64})';

// Every route the web app understands. `name` is what the handler switches on.
// Routes under /auth are part of "Sign in with Atlassian" and need no
// session; every /api route does.
const ROUTES = [
  { method: 'GET', pattern: /^\/?$/, name: 'page' },
  { method: 'GET', pattern: /^\/sw\.js$/, name: 'serviceWorker' },
  { method: 'GET', pattern: /^\/auth\/start$/, name: 'authStart' },
  { method: 'GET', pattern: /^\/auth\/callback$/, name: 'authCallback' },
  { method: 'GET', pattern: /^\/auth\/relay$/, name: 'authRelay' },
  { method: 'POST', pattern: /^\/auth\/handoff$/, name: 'authHandoff' },
  // The front door (src/lib/front-door.js): one link for every site.
  { method: 'GET', pattern: /^\/go\/?$/, name: 'door' },
  { method: 'GET', pattern: /^\/go\/start$/, name: 'doorStart' },
  { method: 'GET', pattern: /^\/go\/callback$/, name: 'doorCallback' },
  { method: 'GET', pattern: /^\/auth\/mobile$/, name: 'mobileAuthStart' },
  { method: 'POST', pattern: /^\/auth\/mobile-exchange$/, name: 'mobileAuthExchange' },
  { method: 'GET', pattern: /^\/api\/mobile\/trip$/, name: 'mobileTrip' },
  { method: 'POST', pattern: /^\/api\/mobile\/trip\/(start|end|points|interrupt|resume|abandon)$/, name: 'mobileTripAction' },
  { method: 'GET', pattern: /^\/api\/me$/, name: 'me' },
  { method: 'POST', pattern: /^\/api\/signout$/, name: 'signOut' },
  { method: 'POST', pattern: /^\/api\/preferences$/, name: 'savePreferences' },
  { method: 'GET', pattern: /^\/api\/places$/, name: 'listPlaces' },
  { method: 'POST', pattern: /^\/api\/places$/, name: 'savePlace' },
  { method: 'POST', pattern: /^\/api\/round-trip$/, name: 'saveRoundTrip' },
  { method: 'POST', pattern: /^\/api\/day\/start$/, name: 'startDay' },
  { method: 'POST', pattern: /^\/api\/day\/end$/, name: 'endDay' },
  { method: 'POST', pattern: /^\/api\/location$/, name: 'saveLocation' },
  { method: 'GET', pattern: /^\/api\/jobs$/, name: 'listJobs' },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/transitions$`),
    name: 'listTransitions'
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/navigation$`),
    name: 'jobNavigation'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/transition$`),
    name: 'transitionJob'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/comment$`),
    name: 'commentJob'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/arrive$`),
    name: 'arriveJob'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/start-trip$`),
    name: 'startTrip'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/end-trip$`),
    name: 'endTrip'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/attachments$`),
    name: 'uploadFile'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/forms$`),
    name: 'addForm'
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/forms/${FORM_ID}$`),
    name: 'getForm'
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/jobs/${ISSUE_KEY}/forms/${FORM_ID}$`),
    name: 'saveForm'
  }
];

/**
 * Work out which route a request is for.
 * Returns `{ name, issueKey, formId }`, `{ name: 'methodNotAllowed' }` when the path
 * exists but with another method, or `{ name: 'notFound' }`.
 */
export function matchRoute(method, userPath) {
  // Ignore a trailing slash, except on the root path.
  const path = (userPath || '/').replace(/(.)\/+$/, '$1');
  let pathMatched = false;

  for (const route of ROUTES) {
    const match = route.pattern.exec(path);
    if (!match) continue;

    pathMatched = true;

    if (route.method === method) {
      return { name: route.name, issueKey: match[1] || null, ...(match[2] ? { formId: match[2] } : {}) };
    }
  }

  return { name: pathMatched ? 'methodNotAllowed' : 'notFound' };
}
