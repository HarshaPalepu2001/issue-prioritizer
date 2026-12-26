// The technician web app: the page a field technician opens on their phone,
// plus the JSON API it calls. Both are served by one Forge web trigger, so
// the app has one public URL that works on its own, no Jira needed.
//
//   Phone (this page)  ──HTTPS──▶  web trigger (Forge)  ──▶  Jira / JSM
//
// Identity: technicians "Sign in with Atlassian" (see atlassian-auth.js).
// Everything they change in Jira is written with their own sign-in, so Jira
// shows them as the author.
//
// Load: the job list is served from a cache that Jira events keep current
// (jobs.js), location points arrive in batches, and each upload's reply says
// whether the job list changed. Opening and using the app normally costs no
// Jira searches at all.
//
// Routes (relative to the web trigger URL):
//   GET  /                            the page
//   GET  /sw.js                       its service worker (keeps the page on the phone)
//   GET  /auth/start?n=<nonce>        go to Atlassian sign-in
//   GET  /auth/callback               back from Atlassian sign-in
//   POST /auth/handoff                { handoff }  the front door's sealed
//                                     sign-in → { sessionToken } (one sign-in)
//   GET  /api/me                      who am I, am I on duty, my settings
//   POST /api/signout                 sign this device out
//   POST /api/preferences             { jobOrder }  how I want my jobs ordered
//   GET  /api/places                  my saved locations (read from my Jira
//                                     profile) and my round trip's base
//   POST /api/places                  { name, latitude, longitude, accuracy }
//                                     save where I am as a named location;
//                                     { id, remove: true } removes one
//   POST /api/round-trip              { base, latitude?, longitude?, accuracy? }
//                                     where my round trip starts and ends: a
//                                     saved location, or 'here' (where I am now)
//   POST /api/day/start               { points: [point]? }  go on duty, with
//                                     where I am now → { located, … }
//   POST /api/day/end                 go off duty
//   POST /api/location                { points, jobsVersion } → { jobsChanged }
//   GET  /api/jobs?lat=..&lon=..&order=..&nav=2
//                                     my open jobs, in my chosen order; nav=2:
//                                     this page asks where Navigate goes
//                                     (lib/directions.js jobsForPage)
//   GET  /api/jobs/:key/navigation    where Navigate goes, asked at each tap:
//                                     { revision, kind, value } (navigation.js)
//   GET  /api/jobs/:key/transitions   statuses I can move the job to, each
//                                     with its Jira screen (transition-screens.js)
//   POST /api/jobs/:key/transition    { transitionId, fields?, comment?, visibleToCustomer? }
//   POST /api/jobs/:key/attachments   { filename, contentType, data (base64) }
//   POST /api/jobs/:key/forms         { templateId }  attach a form
//   GET  /api/jobs/:key/forms/:id     the form's questions and answers
//   POST /api/jobs/:key/forms/:id     { answers, submit? }
//   POST /api/jobs/:key/comment       { text, visibleToCustomer? }
//   POST /api/jobs/:key/arrive        { latitude, longitude, accuracy, transitionId? }
//                                     (plain jobs; field visits use End trip)
//   POST /api/jobs/:key/start-trip    { latitude, longitude, accuracy, timestamp?, … }
//   POST /api/jobs/:key/end-trip      same; field visits only (lib/trip-capture.js)
//   GET  /go, /go/start, /go/callback the front door: one link for every site
//                                     (lib/front-door.js)

import {
  finishDoorSignIn,
  finishHandoff,
  finishSignIn,
  forgetUserTokens,
  getAppUrl,
  SignInError,
  startDoorSignIn,
  startSignIn,
  verifyTechnician
} from './atlassian-auth.js';
import { openRelayState, relayTarget } from './lib/relay.js';
import {
  addComment,
  addIssueForm,
  getIssueForm,
  getIssueFields,
  listProjectFormTemplates,
  saveIssueForm,
  transitionIssue,
  uploadAttachment
} from './user-jira.js';
import { loadTransitionScreens } from './transition-screens.js';
import { buildTransitionFields, jiraErrorText } from './lib/transition-screen.js';
import { buildFormAnswers, describeForm } from './lib/forms.js';
import { validateUpload } from './lib/validate.js';
import { getCachedJob, getJobsVersion, listJobs, refreshJob } from './jobs.js';
import { spaceById } from './spaces.js';
import { loadSite } from './settings.js';
import { NOT_SET_UP } from './lib/settings-check.js';
import { getPreferences, saveJobOrder, saveRoundTripBase } from './preferences.js';
import { forgetLocation, getSavedLocations, saveLocation } from './saved-locations.js';
import {
  deleteSession,
  getSession,
  bindNativeSession,
  getDuty,
  getTechnicianStatus,
  markSessionChecked,
  recordJobDone,
  savePoints,
  savePosition,
  setDuty,
  updateTechnicianStatus
} from './sessions.js';
import { haversineKm, isValidCoordinate } from './lib/distance.js';
import { factsForJobs, HIDDEN_JOB_ORDERS, isDistanceOrder, isJobOrder, jobOrderFor, OFFERED_JOB_ORDERS, offeredJobOrder, planJobs } from './lib/job-order.js';
import { roundTripBase, roundTripChoice, SET_OFF_BASE, validateLocationName, validatePlacePoint } from './lib/places.js';
import { sessionNeedsRecheck, sessionPastGrace } from './lib/oauth.js';
import { failureLabel } from './lib/safe-error.js';
import {
  errorResponse,
  getBearerToken,
  getHeader,
  getQueryParam,
  htmlResponse,
  jsonResponse,
  matchRoute,
  NOT_YOUR_JOB,
  parseJsonBody,
  redirectResponse,
  scriptResponse
} from './lib/http.js';
import {
  buildArrivalText,
  buildCommentAdf,
  chooseOrigin,
  validateComment,
  validateLocation,
  validateLocationBatch,
  validateTransition
} from './lib/validate.js';
import { captureTrip } from './visit-jira.js';
import { pinRolloutIsOn } from './visit-destination.js';
import { readNavigation } from './navigation.js';
import { jobsForPage } from './lib/directions.js';
import { TRIP_LABELS } from './lib/trip-capture.js';
import { visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { MAX_POINTS_PER_UPLOAD, ROUTE_SETTINGS, SESSION_RECHECK_MINUTES, TRAFFIC_SETTINGS } from './config.js';
import { fetchRouteMatrix } from './route-matrix.js';
import { learnTraffic } from './traffic.js';
import { describeProfile, trafficScale } from './lib/traffic.js';
import { TECHNICIAN_PAGE_HTML } from './technician-page.js';
import { FRONT_DOOR_HTML } from './front-door-page.js';
import { encodeChoices } from './lib/front-door.js';
import { SERVICE_WORKER_JS } from './service-worker.js';
import { handleMobileTrip, readMobileTrip } from './mobile-trips.js';
import { MAX_READING_ACCURACY_M } from './lib/mobile-trips.js';
import { mobileAuth } from './mobile-auth.js';
import { withRequestBudget } from './lib/request.js';

const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;
const unfinishedTrip = (trip) => ['starting', 'active', 'ending', 'interrupted'].includes(trip?.phase);

/** Forge web trigger entry point (see `technician-app-fn` in manifest.yml). */
export async function handleTechnicianRequest(request, context) {
  const match = matchRoute(request.method, request.userPath);

  switch (match.name) {
    case 'page':
      return htmlResponse(TECHNICIAN_PAGE_HTML);
    case 'serviceWorker':
      return scriptResponse(SERVICE_WORKER_JS);
    case 'authStart':
      return withRequestBudget(() => handleAuthStart(request));
    case 'mobileAuthStart': {
      const challenge = getQueryParam(request, 'challenge');
      if (!/^[A-Za-z0-9_-]{43}$/.test(challenge || '')) return errorResponse(400, 'Invalid sign-in challenge.');
      return withRequestBudget(async () => redirectResponse(await startSignIn(challenge, challenge)));
    }
    case 'mobileAuthExchange': {
      const parsed = parseJsonBody(request);
      if (!parsed.ok || !/^[A-Za-z0-9_-]{43}$/.test(parsed.data.installationSecret || '')) return errorResponse(400, 'Invalid sign-in exchange.');
      return withRequestBudget(async () => {
        const sessionToken = await mobileAuth.exchange(parsed.data.code, parsed.data.verifier);
        if (!sessionToken) return errorResponse(401, 'Sign-in expired or could not be verified. Try again.');
        const deviceId = await bindNativeSession(sessionToken, parsed.data.installationSecret);
        return jsonResponse(200, { sessionToken, deviceId });
      });
    }
    case 'authCallback':
      return withRequestBudget(() => handleAuthCallback(request, context));
    case 'authRelay':
      return handleAuthRelay(request);
    case 'authHandoff': {
      const parsed = parseJsonBody(request, 50000);
      if (!parsed.ok || typeof parsed.data.handoff !== 'string') return errorResponse(400, 'Invalid sign-in hand-off.');
      return withRequestBudget(() => handleAuthHandoff(parsed.data.handoff, context));
    }
    case 'door':
      return htmlResponse(FRONT_DOOR_HTML);
    case 'doorStart':
      return withRequestBudget(() => handleDoorStart(request));
    case 'doorCallback':
      return withRequestBudget(() => handleDoorCallback(request));
    case 'notFound':
      return errorResponse(404, 'Not found.');
    case 'methodNotAllowed':
      return errorResponse(405, 'Method not allowed.');
    default:
      return withRequestBudget(() => handleApi(match, request));
  }
}

// ── Sign in ────────────────────────────────────────────────────────────────

async function handleAuthStart(request) {
  const appUrl = await getAppUrl();
  const nonce = getQueryParam(request, 'n');

  if (!NONCE_PATTERN.test(nonce || '')) {
    return redirectResponse(`${appUrl}#error=failed`);
  }

  try {
    return redirectResponse(await startSignIn(nonce));
  } catch (error) {
    console.error('Starting sign-in failed:', error);
    return redirectResponse(`${appUrl}#error=${error instanceof SignInError ? error.code : 'failed'}`);
  }
}

async function handleAuthCallback(request, context) {
  const appUrl = await getAppUrl();

  // The technician pressed "Cancel" on Atlassian's consent screen.
  if (getQueryParam(request, 'error')) {
    return redirectResponse(`${appUrl}#error=denied`);
  }

  try {
    const { sessionToken, nonce, mobileChallenge } = await finishSignIn({
      code: getQueryParam(request, 'code'),
      state: getQueryParam(request, 'state'),
      installContext: context?.installContext,
      spaces: (await loadSite()).spaces
    });

    if (mobileChallenge) return redirectResponse(await mobileAuth.issue(sessionToken, mobileChallenge));

    // After `#`, so the token never reaches a server log.
    return redirectResponse(`${appUrl}#t=${sessionToken}&n=${nonce}`);
  } catch (error) {
    console.error('Finishing sign-in failed:', error.message);
    return redirectResponse(`${appUrl}#error=${error instanceof SignInError ? error.code : 'failed'}`);
  }
}

// ── Front door (src/lib/front-door.js) ──────────────────────────────────────

async function handleDoorStart(request) {
  const door = `${await getAppUrl()}/go`;
  const nonce = getQueryParam(request, 'n');
  if (!NONCE_PATTERN.test(nonce || '')) return redirectResponse(`${door}#error=failed`);
  try {
    return redirectResponse(await startDoorSignIn(nonce));
  } catch (error) {
    console.error('Starting front-door sign-in failed:', error.message);
    return redirectResponse(`${door}#error=${error instanceof SignInError ? error.code : 'failed'}`);
  }
}

async function handleDoorCallback(request) {
  const door = `${await getAppUrl()}/go`;
  if (getQueryParam(request, 'error')) return redirectResponse(`${door}#error=denied`);
  try {
    const { choices, nonce, handoff } = await finishDoorSignIn({
      code: getQueryParam(request, 'code'),
      state: getQueryParam(request, 'state')
    });
    // After `#`: the sites and links never reach a server log.
    // The sealed sign-in rides along for the site's link (src/lib/handoff.js).
    const sealed = handoff ? `&h=${encodeURIComponent(handoff)}` : '';
    return redirectResponse(`${door}#n=${encodeURIComponent(nonce)}&s=${encodeChoices(choices)}${sealed}`);
  } catch (error) {
    console.error('Finishing front-door sign-in failed:', error.message);
    return redirectResponse(`${door}#error=${error instanceof SignInError ? error.code : 'failed'}`);
  }
}

/**
 * The door page hands this link its sealed sign-in (same origin, POST body).
 * The answer carries the session token the page then takes through its own
 * #t=..&n=.. sign-in, nonce check included. Failures say only the code.
 */
async function handleAuthHandoff(seal, context) {
  try {
    const sessionToken = await finishHandoff({ seal, installContext: context?.installContext, spaces: (await loadSite()).spaces });
    return jsonResponse(200, { sessionToken });
  } catch (error) {
    console.error('Front-door hand-off failed:', error.message);
    return jsonResponse(error instanceof SignInError && error.code !== 'failed' ? 403 : 502, { code: error instanceof SignInError ? error.code : 'failed' });
  }
}

/**
 * The sign-in relay (src/lib/relay.js): Atlassian sends the browser here, and
 * we pass code and state on to the installation the sign-in started from,
 * when the state's signature and expiry check out. The code is never logged.
 */
function handleAuthRelay(request) {
  const key = process.env.AUTH_RELAY_KEY || '';
  const query = {
    code: getQueryParam(request, 'code'),
    state: getQueryParam(request, 'state'),
    error: getQueryParam(request, 'error')
  };
  const opened = openRelayState(query.state, { key });
  if (!opened) {
    console.error('Sign-in relay refused a state.');
    return errorResponse(400, 'This sign-in link has expired or is not valid. Start sign-in again.');
  }
  return redirectResponse(relayTarget(opened.returnUrl, query));
}

// ── API ────────────────────────────────────────────────────────────────────

function signInRequired(message) {
  return jsonResponse(401, { error: message, signIn: true });
}

async function handleApi(match, request) {
  const token = getBearerToken(request.headers);
  // This site's settings are read once for the whole request.
  const [session, site] = await Promise.all([getSession(token), loadSite()]);

  if (!session) {
    return signInRequired('Please sign in with Atlassian.');
  }

  // Without a space there is nothing to do but sign out.
  if (!Object.keys(site.spaces).length && match.name !== 'signOut') {
    return jsonResponse(409, { error: NOT_SET_UP, code: 'NOT_SET_UP' });
  }

  // A session is only as good as the Atlassian access behind it. Every
  // SESSION_RECHECK_MINUTES, confirm with the user's own token that their
  // sign-in is still valid and they are still a technician on the project.
  if (match.name !== 'signOut' && sessionNeedsRecheck(session, SESSION_RECHECK_MINUTES)) {
    let stillAllowed = null;

    try {
      stillAllowed = await verifyTechnician(session, site.spaces);
    } catch (error) {
      // Atlassian is unreachable or rate limiting us. Keep working for a
      // short grace period and check again on the next request; after that,
      // refuse until a check succeeds. The session is kept, so the
      // technician does not have to sign in again once Atlassian is back.
      console.warn(`Could not re-check access for ${session.accountId}:`, error.message);

      if (sessionPastGrace(session, SESSION_RECHECK_MINUTES)) {
        return errorResponse(503, 'Cannot confirm your Atlassian access right now. Please try again in a few minutes.');
      }
    }

    if (stillAllowed === false) {
      await deleteSession(token);
      await forgetUserTokens(session.accountId);
      return signInRequired('Your Atlassian access has changed. Please sign in again.');
    }

    if (stillAllowed === true) await markSessionChecked(token, session);
  }

  try {
    switch (match.name) {
      case 'mobileTrip': {
        const result = await handleMobileTrip(session, 'get', {}, site.spaces);
        return jsonResponse(result.status, result.body);
      }
      case 'mobileTripAction': {
        const parsed = parseJsonBody(request, 50000);
        if (!parsed.ok) return errorResponse(400, 'Invalid trip request.');
        const result = await handleMobileTrip(session, match.issueKey, parsed.data, site.spaces);
        if (result.status === 200) result.body.jobsVersion = await getJobsVersion(session.accountId);
        return jsonResponse(result.status, result.body);
      }
      case 'me':
        return await handleMe(session, site);
      case 'signOut':
        if (unfinishedTrip(await readMobileTrip(session.accountId))) return errorResponse(409, 'End your trip before signing out.');
        // Signing out also forgets the Atlassian tokens, so nothing can act
        // as this technician until they sign in again. Their other devices
        // are asked to sign in again at their next access check.
        await forgetUserTokens(session.accountId);
        await deleteSession(token);
        return jsonResponse(200, { signedOut: true });
      case 'savePreferences':
        return await handleSavePreferences(session, request);
      case 'listPlaces':
        return await handleListPlaces(session);
      case 'savePlace':
        return await handleSavePlace(session, request);
      case 'saveRoundTrip':
        return await handleSaveRoundTrip(session, request);
      case 'startDay':
        return await handleDay(session, request, true);
      case 'endDay':
        return await handleDay(session, request, false);
      case 'saveLocation':
        return await handleSaveLocation(session, site, request);
      case 'listJobs':
        return await handleListJobs(session, site, request);
      case 'jobNavigation': {
        const result = await readNavigation({ session, issueKey: match.issueKey, spaces: site.spaces });
        return jsonResponse(result.status, result.body);
      }
      case 'listTransitions':
        return await handleListTransitions(session, site, match.issueKey);
      case 'transitionJob':
        return await handleTransition(session, site, match.issueKey, request);
      case 'commentJob':
        return await handleComment(session, site, match.issueKey, request);
      case 'arriveJob':
        return await handleArrive(session, site, match.issueKey, request);
      case 'startTrip':
        return await handleTrip(session, site, match.issueKey, request, 'start');
      case 'endTrip':
        return await handleTrip(session, site, match.issueKey, request, 'end');
      case 'uploadFile':
        return await handleUpload(session, site, match.issueKey, request);
      case 'addForm':
        return await handleAddForm(session, site, match.issueKey, request);
      case 'getForm':
        return await handleGetForm(session, site, match.issueKey, match.formId);
      case 'saveForm':
        return await handleSaveForm(session, site, match.issueKey, match.formId, request);
      default:
        return errorResponse(404, 'Not found.');
    }
  } catch (error) {
    if (error.needsSignIn) {
      return signInRequired('Your Atlassian sign-in has expired. Please sign in again.');
    }

    // Never log upstream URLs/bodies: query strings and transports may carry
    // credentials or precise location. Status/code are enough to classify it.
    console.error(`Technician API ${match.name} failed:`, error.status || '', error.code || error.name || 'Error');

    if (error.status === 429) {
      const delay = error.retryAfterMs ?? 1000;
      const response = jsonResponse(429, { error: 'Atlassian is busy. Please try again shortly.', code: 'RATE_LIMITED', retryable: true, retryAfterMs: delay });
      response.headers['Retry-After'] = [String(Math.ceil(delay / 1000))];
      return response;
    }
    if (error.status === 504 || error.code === 'UPSTREAM_TIMEOUT') {
      return jsonResponse(504, { error: error.uncertain
        ? 'The change is taking too long. Refresh to check whether it succeeded before trying again.'
        : 'The request took too long. Please try again.', code: 'UPSTREAM_TIMEOUT', retryable: error.retryable !== false, uncertain: error.uncertain === true });
    }
    if (error.uncertain) return jsonResponse(502, { error: 'The connection was lost while saving. Refresh to check whether the change succeeded before trying again.', code: 'UPSTREAM_WRITE_UNCERTAIN', retryable: false, uncertain: true });
    if (error.status === 503) {
      const response = jsonResponse(503, { error: 'Atlassian is temporarily unavailable. Please try again shortly.', code: error.code || 'UPSTREAM_UNAVAILABLE', retryable: true, ...(error.retryAfterMs == null ? {} : { retryAfterMs: error.retryAfterMs }) });
      if (error.retryAfterMs != null) response.headers['Retry-After'] = [String(Math.ceil(error.retryAfterMs / 1000))];
      return response;
    }

    if (error.status === 403) {
      return errorResponse(403, 'Jira did not allow this. Ask your Jira admin to check your permissions.');
    }
    if (error.status === 404) {
      return errorResponse(404, 'Jira could not find that ticket.');
    }
    if (error.status === 400 || error.status === 409 || error.status === 422) {
      // Jira's own reason (a validator's message, a required field) is what
      // the technician needs to read; it never holds secrets.
      const reason = jiraErrorText(error.details);
      return errorResponse(409, reason
        ? `Jira did not accept this: ${reason}`
        : 'Jira rejected the change. The ticket may have changed; refresh and try again.');
    }

    return errorResponse(502, 'Jira could not be reached. Please try again.');
  }
}

async function handleMe(session, site) {
  const [status, jobsVersion, preferences, locations] = await Promise.all([
    getTechnicianStatus(session.accountId, site.timeZone),
    getJobsVersion(session.accountId),
    getPreferences(session.accountId),
    getSavedLocations(session.accountId)
  ]);

  return jsonResponse(200, {
    accountId: session.accountId,
    trackingDeviceId: session.trackingDeviceId,
    displayName: session.displayName,
    siteUrl: session.siteUrl,
    sessionExpiresAt: new Date(session.expiresAt).toISOString(),
    onDuty: status?.onDuty === true,
    dayStartedAt: status?.dayStartedAt || null,
    jobsVersion,
    // How this technician orders their jobs, and the choices the page offers.
    // A hidden order (Round trip, for now) comes back as Best trip.
    jobOrder: offeredJobOrder(preferences.jobOrder),
    // The Distance toggle as they last left it: Best trip or Round trip.
    tripMode: offeredJobOrder(preferences.tripMode),
    jobOrders: OFFERED_JOB_ORDERS,
    // Saved locations from the copy (no Jira call); the round-trip sheet
    // reads them from Jira when it opens (GET /api/places).
    ...placesReply(locations, preferences.roundTrip)
  });
}

/**
 * The technician's saved locations and round-trip pick, as the page shows
 * them: `places` ([{ id, name, accuracy, savedAt }], no coordinates: the
 * page does not need them) and `roundTrip` ({ id, label }: the pick, which
 * stays until they change it, or null).
 */
function placesReply(locations, roundTrip) {
  return {
    places: locations.map(({ id, name, accuracy, savedAt }) => ({ id, name, accuracy, savedAt })),
    roundTrip: roundTripChoice(roundTrip, locations)
  };
}

async function handleListPlaces(session) {
  const [locations, preferences] = await Promise.all([
    getSavedLocations(session.accountId, { fresh: true }),
    getPreferences(session.accountId)
  ]);
  return jsonResponse(200, placesReply(locations, preferences.roundTrip));
}

// Save the technician's current position as a named location ({ name,
// latitude, longitude, accuracy }), or remove one ({ id, remove: true }).
async function handleSavePlace(session, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  if (body.data.remove === true) {
    if (typeof body.data.id !== 'string') return errorResponse(400, 'Say which location to remove.');
    const locations = await forgetLocation(session, body.data.id);
    // The round trip came back to that location: pick again.
    let { roundTrip } = await getPreferences(session.accountId);
    if (roundTrip?.base === body.data.id) roundTrip = await saveRoundTripBase(session.accountId, null);
    return jsonResponse(200, placesReply(locations, roundTrip));
  }

  const name = validateLocationName(body.data.name);
  if (!name.ok) return errorResponse(400, name.error);
  const point = validatePlacePoint(body.data);
  if (!point.ok) return errorResponse(400, point.error);

  const result = await saveLocation(session, name.value, point.value);
  if (!result.ok) return errorResponse(409, result.error);
  const { roundTrip } = await getPreferences(session.accountId);
  return jsonResponse(200, { ...placesReply(result.locations, roundTrip), saved: { id: result.saved.id, name: result.saved.name } });
}

async function handleSaveRoundTrip(session, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const base = body.data.base;
  if (base === SET_OFF_BASE) {
    const point = validatePlacePoint(body.data);
    if (!point.ok) return errorResponse(400, point.error);
    const roundTrip = await saveRoundTripBase(session.accountId, base, point.value);
    return jsonResponse(200, placesReply(await getSavedLocations(session.accountId), roundTrip));
  }

  const locations = await getSavedLocations(session.accountId);
  if (typeof base !== 'string' || !locations.some((location) => location.id === base)) {
    return errorResponse(409, 'That location is no longer saved. Pick another, or save where you are.');
  }
  return jsonResponse(200, placesReply(locations, await saveRoundTripBase(session.accountId, base)));
}

async function handleSavePreferences(session, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  if (!isJobOrder(body.data.jobOrder) || HIDDEN_JOB_ORDERS.has(body.data.jobOrder)) {
    return errorResponse(400, 'jobOrder must be one of: ' + OFFERED_JOB_ORDERS.map((order) => order.value).join(', ') + '.');
  }

  return jsonResponse(200, await saveJobOrder(session.accountId, body.data.jobOrder));
}

async function handleDay(session, request, onDuty) {
  if (!onDuty && unfinishedTrip(await readMobileTrip(session.accountId))) return errorResponse(409, 'End your trip before ending your day.');
  const body = parseJsonBody(request, 50000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  // A day starts without a position too; `located` tells the page to say so.
  const read = onDuty ? validateLocationBatch(body.data, MAX_POINTS_PER_UPLOAD) : { ok: false };
  const newest = read.ok ? read.value.at(-1) : null;
  const point = newest?.accuracy != null && newest.accuracy <= MAX_READING_ACCURACY_M ? newest : null;
  const duty = await setDuty(session, onDuty, point);

  return jsonResponse(200, { onDuty: duty.onDuty, dayStartedAt: duty.dayStartedAt || null, located: Boolean(point) });
}

async function handleSaveLocation(session, site, request) {
  // Legacy browser clients may upload only into their own active trip.
  // A day/route-planning request can never create a live location stream.
  const parsed = parseJsonBody(request, 50000);
  if (!parsed.ok) return errorResponse(400, 'Send a JSON body.');
  const validated = validateLocationBatch(parsed.data, MAX_POINTS_PER_UPLOAD);
  if (!validated.ok) return errorResponse(400, validated.error);
  const trip = await readMobileTrip(session.accountId);
  if (!trip || trip.phase !== 'active' || trip.deviceId !== session.trackingDeviceId) return errorResponse(409, 'Start a trip to share location. Reload Field Trip to use the trip controls.');
  const result = await handleMobileTrip(session, 'points', {
    deviceId: session.trackingDeviceId, tripId: trip.id,
    points: validated.value.map((point, index) => ({ ...point, isMock: false, sequence: trip.sequence + index + 1 }))
  }, site.spaces);
  const jobsVersion = await getJobsVersion(session.accountId);
  return jsonResponse(result.status, { ...result.body, onDuty: true, jobsVersion, jobsChanged: jobsVersion !== parsed.data.jobsVersion });
}

async function handleListJobs(session, site, request) {
  const [status, preferences, { version, jobs: listed }] = await Promise.all([
    getTechnicianStatus(session.accountId, site.timeZone),
    getPreferences(session.accountId),
    listJobs(session.accountId, site.spaces)
  ]);

  // Use a fresh planning fix or the newer stored trip position. Planning
  // fixes never become shared live tracking positions.
  const query = (name) => getQueryParam(request, name);
  // A page from before address-first directions does not get what it would
  // send to Google Maps instead (lib/directions.js).
  const { jobs, rows } = jobsForPage(listed, { isCurrent: query('nav') === '2' || !pinRolloutIsOn() });
  const { origin } = chooseOrigin(
    { lat: query('lat'), lon: query('lon'), acc: query('acc'), at: query('at') },
    status && isValidCoordinate(status.latitude, status.longitude) ? status : null
  );

  // The page sends the order it is showing, so a change of order takes
  // effect at once even if saving the preference is still on its way.
  const order = offeredJobOrder(jobOrderFor(getQueryParam(request, 'order')) || preferences.jobOrder);
  const now = new Date();
  const facts = factsForJobs(jobs, order, status?.currentJob?.key || null, now);
  if (query('facts') === '1') {
    // Cheap first response while precise GPS/road data is being acquired.
    // Do not publish an uncomputed next-job suggestion to the dispatcher.
    return jsonResponse(200, {
      version, plannedAt: null, order, planning: true, trip: null,
      distanceSource: null, traffic: null, origin: null,
      onSiteMinutes: ROUTE_SETTINGS.onSiteMinutes,
      doneToday: status?.doneToday || [], currentJob: status?.currentJob || null,
      jobs: rows(facts)
    });
  }

  // A round trip comes back to the base the technician picked; it also
  // starts there when their position is not known. "Current location"
  // takes, on each new day, the first position known that day.
  const locations = order === 'round' ? await getSavedLocations(session.accountId) : [];
  const picked = order === 'round' ? roundTripChoice(preferences.roundTrip, locations) : null;
  const base = order === 'round'
    ? roundTripBase(preferences.roundTrip, locations, now, site.timeZone, origin)
    : null;
  if (base?.renewed) {
    await saveRoundTripBase(session.accountId, SET_OFF_BASE, { latitude: base.latitude, longitude: base.longitude, accuracy: base.accuracy });
  }
  const start = origin || base;

  const matrix = start ? fetchRouteMatrix(start, jobs, base,
    { accountId: session.accountId, ...(isDistanceOrder(order) ? {} : { orderedJobs: facts }) }) : null;

  // Ola's drive times are for traffic right now. Learn from them how
  // traffic changes through the day, then time each later leg for the hour
  // it will be driven (lib/traffic.js).
  const [travelMatrix, trafficProfile] = await Promise.all([matrix, learnTraffic(matrix, now, site.timeZone)]);
  const traffic = trafficScale(trafficProfile, now, { ...TRAFFIC_SETTINGS, timeZone: site.timeZone });

  // A job the technician is already on (on site, or a trip started) leads
  // the list, whatever the order; the rest follow it (lib/job-order.js).
  const plan = planJobs({
    jobs,
    order,
    technician: origin,
    base,
    currentKey: status?.currentJob?.key || null,
    settings: ROUTE_SETTINGS,
    now,
    travelMatrix,
    traffic
  });
  const route = plan.jobs;
  const shown = rows(route);
  const plannedAt = now.toISOString();

  // Let the dispatcher see what this technician is heading to next: the
  // first job in the order the technician chose.
  if (status?.onDuty) {
    const next = route[0];
    await updateTechnicianStatus(session, {
      nextJob: next ? { key: next.key, summary: next.summary, etaMinutes: next.etaMinutes, plannedAt } : null,
      openJobs: shown.length
    });
  }

  return jsonResponse(200, {
    version,
    plannedAt,
    order: plan.order,
    planning: false,
    // Where the plan starts ('you', 'base' or null) and, on a round trip,
    // the base, the way back to it and the whole loop (lib/job-order.js).
    trip: {
      startsAt: plan.startsAt,
      // The pick (it stays until changed) and the base planned with: none
      // yet when "Current location" waits for today's first position.
      picked,
      base: base ? { id: base.id, label: base.label } : null,
      needsBase: plan.needsBase,
      back: plan.back,
      totalKm: plan.totalKm,
      byRoad: plan.byRoad
    },
    distanceSource: travelMatrix ? 'road' : 'estimate',
    // How much time-of-day traffic has been learned so far (hour slots with
    // samples, and samples in all).
    traffic: describeProfile(trafficProfile),
    origin: origin ? { latitude: origin.latitude, longitude: origin.longitude } : null,
    // Minutes planned at each customer, so the page can say when the day
    // ends (the last arrival plus this).
    onSiteMinutes: ROUTE_SETTINGS.onSiteMinutes,
    // Jobs closed today from this app: the filled part of the day's bar.
    doneToday: status?.doneToday || [],
    // The job the technician recorded arriving at, if any.
    currentJob: status?.currentJob || null,
    jobs: shown
  });
}

async function requireOwnJob(session, site, issueKey, issueFields = null) {
  // The event cache is display data, never mutation authority. Reuse a fresh
  // screen read when available; other actions cost one small issue GET.
  const fields = issueFields || await getIssueFields(session, issueKey, ['assignee', 'project']);
  return spaceById(fields?.project?.id, site.spaces) && fields?.assignee?.accountId === session.accountId ? fields : null;
}

/**
 * Transition ids that only the trip capture may run on this job (Start trip
 * and End trip of a field visit). Empty for a plain job.
 */
function tripTransitionIds(job, site) {
  const trips = visitSpaceFor(job?.projectId, visitSpacesFrom(site.spaces))?.trips || {};
  return new Set(Object.values(trips).map((trip) => String(trip.transitionId)));
}

async function handleListTransitions(session, site, issueKey) {
  // Start trip and End trip have their own buttons, which record location.
  const { transitions, issueFields } = await loadTransitionScreens(session, issueKey, { spaces: site.spaces });
  if (!(await requireOwnJob(session, site, issueKey, issueFields))) return errorResponse(404, NOT_YOUR_JOB);
  const hiddenIds = tripTransitionIds({ projectId: issueFields.project.id }, site);
  return jsonResponse(200, { transitions: transitions.filter((transition) => !hiddenIds.has(String(transition.id))) });
}

/** Refresh the cache right away so the next job list is already correct. */
async function refreshAfterChange(issueKey, site) {
  try {
    return { job: await refreshJob(issueKey, site.spaces) };
  } catch (error) {
    console.error(`Refreshing ${issueKey} after a change failed:`, failureLabel(error));
    return { failed: true };
  }
}

async function handleTransition(session, site, issueKey, request) {
  const body = parseJsonBody(request, 100_000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const input = validateTransition(body.data);
  if (!input.ok) return errorResponse(400, input.error);

  // The cached job also gives the summary to remember if this closes it.
  // The transition's screen, read fresh: only its fields are sent, and
  // required ones are checked here first so the message names them.
  const [job, { transitions, issueFields }] = await Promise.all([
    getCachedJob(session.accountId, issueKey),
    loadTransitionScreens(session, issueKey, { spaces: site.spaces })
  ]);
  if (!(await requireOwnJob(session, site, issueKey, issueFields))) return errorResponse(404, NOT_YOUR_JOB);
  if (tripTransitionIds({ projectId: issueFields.project.id }, site).has(input.value.transitionId)) {
    return errorResponse(409, 'Use the Start trip or End trip button: it records your location.');
  }
  const transition = transitions.find((entry) => entry.id === input.value.transitionId);
  if (!transition) return errorResponse(409, 'That status change is no longer available. Refresh and try again.');

  const screen = buildTransitionFields(transition.fields, body.data.fields, { files: (issueFields.attachment || []).length });
  if (!screen.ok) return errorResponse(400, screen.error);

  const commentAdf = input.value.comment ? buildCommentAdf(input.value.comment) : null;

  await transitionIssue(session, issueKey, input.value.transitionId, commentAdf, body.data.visibleToCustomer === true, screen.fields);
  const refreshed = await refreshAfterChange(issueKey, site);

  // The job left the list (e.g. completed): it is no longer the current job,
  // and it counts towards the technician's jobs done today (the progress bar
  // on their page and on the dispatcher's queue page).
  if (!refreshed.failed && !refreshed.job) {
    const status = await getTechnicianStatus(session.accountId, site.timeZone);
    if (status?.currentJob?.key === issueKey) {
      await updateTechnicianStatus(session, { currentJob: null });
    }
    await recordJobDone(session, { key: issueKey, summary: job?.summary || issueKey }, site.timeZone);
  }

  return jsonResponse(200, { updated: true, closed: !refreshed.failed && !refreshed.job });
}

// Photos are resized on the phone before upload, so 3 MB of JSON (about
// 2.2 MB of file) is plenty and keeps each request small.
const MAX_UPLOAD_JSON = 3_000_000;

async function handleUpload(session, site, issueKey, request) {
  const body = parseJsonBody(request, MAX_UPLOAD_JSON);
  if (!body.ok) return errorResponse(400, 'Send one photo or file of at most 2 MB.');

  const file = validateUpload(body.data);
  if (!file.ok) return errorResponse(400, file.error);

  if (!(await requireOwnJob(session, site, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  const attachment = await uploadAttachment(session, issueKey, file.value);
  return jsonResponse(200, { attachment });
}

const TEMPLATE_ID = /^[A-Za-z0-9-]{1,64}$/;

async function handleAddForm(session, site, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');
  const templateId = String(body.data.templateId ?? '');
  if (!TEMPLATE_ID.test(templateId)) return errorResponse(400, 'templateId is required.');

  const fields = await requireOwnJob(session, site, issueKey);
  if (!fields) return errorResponse(404, NOT_YOUR_JOB);

  // Only the job's own project's forms can be attached.
  const templates = await listProjectFormTemplates(session, fields.project.id);
  if (!templates.some((template) => String(template.id) === templateId)) {
    return errorResponse(404, 'That form is not available for this job.');
  }

  const form = await addIssueForm(session, issueKey, templateId);
  return jsonResponse(200, { formId: form?.id ? String(form.id) : null });
}

async function handleGetForm(session, site, issueKey, formId) {
  if (!(await requireOwnJob(session, site, issueKey))) return errorResponse(404, NOT_YOUR_JOB);
  return jsonResponse(200, { form: describeForm(await getIssueForm(session, issueKey, formId)) });
}

async function handleSaveForm(session, site, issueKey, formId, request) {
  const body = parseJsonBody(request, 100_000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  if (!(await requireOwnJob(session, site, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  const form = describeForm(await getIssueForm(session, issueKey, formId));
  if (form.submitted) return errorResponse(409, `${form.name} is already submitted.`);

  const submit = body.data.submit === true;
  const answers = buildFormAnswers(form.questions, body.data.answers, { requireAll: submit });
  if (!answers.ok) return errorResponse(400, answers.error);

  await saveIssueForm(session, issueKey, formId, answers.answers, submit);
  return jsonResponse(200, { saved: true, submitted: submit });
}

async function handleComment(session, site, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const input = validateComment(body.data);
  if (!input.ok) return errorResponse(400, input.error);

  if (!(await requireOwnJob(session, site, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  await addComment(session, issueKey, buildCommentAdf(input.value.text), input.value.visibleToCustomer);

  return jsonResponse(200, { commented: true });
}

async function handleArrive(session, site, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const location = validateLocation(body.data);
  if (!location.ok) return errorResponse(400, location.error);

  const transitionId = body.data.transitionId == null ? null : String(body.data.transitionId);
  if (transitionId !== null && !/^\d{1,10}$/.test(transitionId)) {
    return errorResponse(400, 'transitionId must be a Jira transition id.');
  }

  const job = await getCachedJob(session.accountId, issueKey);
  const fields = await requireOwnJob(session, site, issueKey);
  if (!fields) return errorResponse(404, NOT_YOUR_JOB);

  if (visitSpaceFor(fields.project.id, visitSpacesFrom(site.spaces))) {
    return errorResponse(409, 'This is a field visit: use End trip when you reach the customer.');
  }

  const arrivedAt = new Date().toISOString();
  const distanceMeters = isValidCoordinate(job?.latitude, job?.longitude)
    ? haversineKm(location.value, job) * 1000
    : null;

  const noteAdf = buildCommentAdf(buildArrivalText({ arrivedAt, ...location.value, distanceMeters }));

  if (transitionId) {
    await transitionIssue(session, issueKey, transitionId, noteAdf, false);
  } else {
    await addComment(session, issueKey, noteAdf, false);
  }

  // The arrival point always goes to the audit trail; it becomes the live
  // position only while the technician is on duty.
  const duty = await getDuty(session.accountId);

  await Promise.all([
    savePoints(session, [{ ...location.value, recordedAt: arrivedAt, issueKey }], { updatePosition: duty?.onDuty === true }),
    updateTechnicianStatus(session, { currentJob: { key: issueKey, summary: job?.summary || issueKey, arrivedAt } }),
    transitionId ? refreshAfterChange(issueKey, site) : null
  ]);

  return jsonResponse(200, { arrivedAt, distanceMeters: distanceMeters == null ? null : Math.round(distanceMeters) });
}

/**
 * Start trip / End trip on a field visit. The reading is checked and
 * recorded by lib/trip-capture.js, which reads the visit fresh from Jira
 * (not from the job cache) and runs the transition as the app.
 *
 * Location is recorded at these two moments only: the reading is not added
 * to the technician's location trail.
 */
async function handleTrip(session, site, issueKey, request, action) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const location = validateLocation(body.data);
  if (!location.ok) return errorResponse(400, location.error);

  const number = (value) => (value == null || value === '' ? null : Number(value));
  const result = await captureTrip({
    accountId: session.accountId,
    issueKey,
    action,
    reading: location.value,
    spaces: site.spaces,
    device: {
      deviceTime: number(body.data.timestamp),
      altitude: number(body.data.altitude),
      altitudeAccuracy: number(body.data.altitudeAccuracy),
      heading: number(body.data.heading),
      speed: number(body.data.speed),
      userAgent: getHeader(request.headers, 'user-agent')
    }
  });

  // Reaching the customer makes this visit the technician's current job,
  // as "I've arrived" does for plain jobs.
  if (result.status === 200 && action === 'end') {
    try {
      const job = await getCachedJob(session.accountId, issueKey);
      await updateTechnicianStatus(session, {
        currentJob: { key: issueKey, summary: job?.summary || issueKey, arrivedAt: result.body.recordedAt }
      });
    } catch (error) {
      console.error(`Saving the current job after ${TRIP_LABELS[action]} on ${issueKey} failed:`, error.message);
    }
  }

  return jsonResponse(result.status, result.body);
}
