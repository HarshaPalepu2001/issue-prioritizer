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
//   GET  /auth/start?n=<nonce>        go to Atlassian sign-in
//   GET  /auth/callback               back from Atlassian sign-in
//   GET  /api/me                      who am I, am I on duty, my settings
//   POST /api/signout                 sign this device out
//   POST /api/preferences             { jobOrder }  how I want my jobs ordered
//   POST /api/day/start               { points? }   start sharing location
//   POST /api/day/end                 { points? }   stop sharing location
//   POST /api/location                { points, jobsVersion } → { jobsChanged }
//   GET  /api/jobs?lat=..&lon=..&order=..
//                                     my open jobs, in my chosen order
//   GET  /api/jobs/:key/transitions   statuses I can move the job to
//   POST /api/jobs/:key/transition    { transitionId, comment?, visibleToCustomer? }
//   POST /api/jobs/:key/comment       { text, visibleToCustomer? }
//   POST /api/jobs/:key/arrive        { latitude, longitude, accuracy, transitionId? }

import {
  finishSignIn,
  forgetUserTokens,
  getAppUrl,
  SignInError,
  startSignIn,
  verifyTechnician
} from './atlassian-auth.js';
import { addComment, getTransitions, transitionIssue } from './user-jira.js';
import { getCachedJob, getJobsVersion, isAssignedTo, listJobs, refreshJob } from './jobs.js';
import { getPreferences, saveJobOrder } from './preferences.js';
import {
  deleteSession,
  getSession,
  getDuty,
  getTechnicianStatus,
  markSessionChecked,
  savePoints,
  savePosition,
  setDuty,
  updateTechnicianStatus
} from './sessions.js';
import { haversineKm, isValidCoordinate } from './lib/distance.js';
import { isJobOrder, JOB_ORDERS, orderJobs } from './lib/job-order.js';
import { sessionNeedsRecheck, sessionPastGrace } from './lib/oauth.js';
import {
  errorResponse,
  getBearerToken,
  getQueryParam,
  htmlResponse,
  jsonResponse,
  matchRoute,
  parseJsonBody,
  redirectResponse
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
import { MAX_POINTS_PER_UPLOAD, ROUTE_SETTINGS, SESSION_RECHECK_MINUTES } from './config.js';
import { fetchRouteMatrix } from './ola-maps.js';
import { TECHNICIAN_PAGE_HTML } from './technician-page.js';

const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;

/** Forge web trigger entry point (see `technician-app-fn` in manifest.yml). */
export async function handleTechnicianRequest(request, context) {
  const match = matchRoute(request.method, request.userPath);

  switch (match.name) {
    case 'page':
      return htmlResponse(TECHNICIAN_PAGE_HTML);
    case 'authStart':
      return handleAuthStart(request);
    case 'authCallback':
      return handleAuthCallback(request, context);
    case 'notFound':
      return errorResponse(404, 'Not found.');
    case 'methodNotAllowed':
      return errorResponse(405, 'Method not allowed.');
    default:
      return handleApi(match, request);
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
    const { sessionToken, nonce } = await finishSignIn({
      code: getQueryParam(request, 'code'),
      state: getQueryParam(request, 'state'),
      installContext: context?.installContext
    });

    // After `#`, so the token never reaches a server log.
    return redirectResponse(`${appUrl}#t=${sessionToken}&n=${nonce}`);
  } catch (error) {
    console.error('Finishing sign-in failed:', error.message);
    return redirectResponse(`${appUrl}#error=${error instanceof SignInError ? error.code : 'failed'}`);
  }
}

// ── API ────────────────────────────────────────────────────────────────────

function signInRequired(message) {
  return jsonResponse(401, { error: message, signIn: true });
}

async function handleApi(match, request) {
  const token = getBearerToken(request.headers);
  const session = await getSession(token);

  if (!session) {
    return signInRequired('Please sign in with Atlassian.');
  }

  // A session is only as good as the Atlassian access behind it. Every
  // SESSION_RECHECK_MINUTES, confirm with the user's own token that their
  // sign-in is still valid and they are still a technician on the project.
  if (match.name !== 'signOut' && sessionNeedsRecheck(session, SESSION_RECHECK_MINUTES)) {
    let stillAllowed = null;

    try {
      stillAllowed = await verifyTechnician(session);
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
      case 'me':
        return await handleMe(session);
      case 'signOut':
        // Signing out also forgets the Atlassian tokens, so nothing can act
        // as this technician until they sign in again. Their other devices
        // are asked to sign in again at their next access check.
        await deleteSession(token);
        await forgetUserTokens(session.accountId);
        return jsonResponse(200, { signedOut: true });
      case 'savePreferences':
        return await handleSavePreferences(session, request);
      case 'startDay':
        return await handleDay(session, request, true);
      case 'endDay':
        return await handleDay(session, request, false);
      case 'saveLocation':
        return await handleSaveLocation(session, request);
      case 'listJobs':
        return await handleListJobs(session, request);
      case 'listTransitions':
        return await handleListTransitions(session, match.issueKey);
      case 'transitionJob':
        return await handleTransition(session, match.issueKey, request);
      case 'commentJob':
        return await handleComment(session, match.issueKey, request);
      case 'arriveJob':
        return await handleArrive(session, match.issueKey, request);
      default:
        return errorResponse(404, 'Not found.');
    }
  } catch (error) {
    if (error.needsSignIn) {
      return signInRequired('Your Atlassian sign-in has expired. Please sign in again.');
    }

    // Log the details for `forge logs`, but do not send Jira's raw error body
    // to the browser.
    console.error(`Technician API ${match.name} failed:`, error, error.details || '');

    if (error.status === 403) {
      return errorResponse(403, 'Jira did not allow this. Ask your Jira admin to check your permissions.');
    }
    if (error.status === 404) {
      return errorResponse(404, 'Jira could not find that ticket.');
    }
    if (error.status === 400 || error.status === 409) {
      return errorResponse(409, 'Jira rejected the change. The ticket may have changed; refresh and try again.');
    }

    return errorResponse(502, 'Jira could not be reached. Please try again.');
  }
}

async function handleMe(session) {
  const [status, jobsVersion, preferences] = await Promise.all([
    getTechnicianStatus(session.accountId),
    getJobsVersion(session.accountId),
    getPreferences(session.accountId)
  ]);

  return jsonResponse(200, {
    displayName: session.displayName,
    siteUrl: session.siteUrl,
    sessionExpiresAt: new Date(session.expiresAt).toISOString(),
    onDuty: status?.onDuty === true,
    dayStartedAt: status?.dayStartedAt || null,
    jobsVersion,
    // How this technician orders their jobs, and the choices the page offers.
    jobOrder: preferences.jobOrder,
    jobOrders: JOB_ORDERS
  });
}

async function handleSavePreferences(session, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  if (!isJobOrder(body.data.jobOrder)) {
    return errorResponse(400, 'jobOrder must be one of: ' + JOB_ORDERS.map((order) => order.value).join(', ') + '.');
  }

  return jsonResponse(200, await saveJobOrder(session.accountId, body.data.jobOrder));
}

/** Optional `points` in a body: validated list, or [] when absent. */
function optionalPoints(data) {
  if (!Array.isArray(data.points) || data.points.length === 0) return { ok: true, value: [] };
  return validateLocationBatch(data, MAX_POINTS_PER_UPLOAD);
}

async function handleDay(session, request, onDuty) {
  const body = parseJsonBody(request, 50000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const points = optionalPoints(body.data);
  if (!points.ok) return errorResponse(400, points.error);

  // Starting: go on duty first, so the first points count as today's.
  // Ending: keep the last points for audit only, then go off duty, which
  // also removes the live position.
  let duty;

  if (onDuty) {
    duty = await setDuty(session, true);
    if (points.value.length > 0) await savePoints(session, points.value, { updatePosition: true });
  } else {
    if (points.value.length > 0) await savePoints(session, points.value, { updatePosition: false });
    duty = await setDuty(session, false);
  }

  return jsonResponse(200, { onDuty: duty.onDuty, dayStartedAt: duty.dayStartedAt || null });
}

async function handleSaveLocation(session, request) {
  const body = parseJsonBody(request, 50000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const points = validateLocationBatch(body.data, MAX_POINTS_PER_UPLOAD);
  if (!points.ok) return errorResponse(400, points.error);

  // Location is only collected while on duty. Points arriving after the day
  // ended (for example a late upload from another device) are not stored;
  // the reply tells the page to stop tracking.
  // If "end my day" lands while this upload is in flight, the position
  // written here is ignored: it is only shown while on duty (see
  // lib/technician-status.js), and this upload never changes the duty record.
  const duty = await getDuty(session.accountId);
  if (duty?.onDuty !== true) {
    return jsonResponse(200, { saved: 0, onDuty: false, jobsVersion: null, jobsChanged: false });
  }

  const [, jobsVersion] = await Promise.all([
    savePoints(session, points.value, { updatePosition: true }),
    getJobsVersion(session.accountId)
  ]);

  return jsonResponse(200, {
    saved: points.value.length,
    onDuty: true,
    jobsVersion,
    // The page refreshes its job list only when this is true.
    jobsChanged: jobsVersion !== null && jobsVersion !== body.data.jobsVersion
  });
}

async function handleListJobs(session, request) {
  const [status, preferences] = await Promise.all([
    getTechnicianStatus(session.accountId),
    getPreferences(session.accountId)
  ]);

  // Measure from the phone's fix when it is fresh, and save it as the live
  // position so the dispatcher measures from the same point; otherwise from
  // the newer of the fix and the stored position (lib/validate.js).
  const query = (name) => getQueryParam(request, name);
  const { origin, save } = chooseOrigin(
    { lat: query('lat'), lon: query('lon'), acc: query('acc'), at: query('at') },
    status && isValidCoordinate(status.latitude, status.longitude) ? status : null
  );

  // The page sends the order it is showing, so a change of order takes
  // effect at once even if saving the preference is still on its way.
  const requested = getQueryParam(request, 'order');
  const order = isJobOrder(requested) ? requested : preferences.jobOrder;

  const [{ version, jobs }] = await Promise.all([
    listJobs(session.accountId),
    save && status?.onDuty ? savePosition(session, origin) : null
  ]);
  const travelMatrix = origin ? await fetchRouteMatrix(origin, jobs) : null;
  const route = orderJobs(jobs, origin, order, ROUTE_SETTINGS, new Date(), travelMatrix);
  const plannedAt = new Date().toISOString();

  // Let the dispatcher see what this technician is heading to next: the
  // first job in the order the technician chose.
  if (status?.onDuty) {
    const next = route[0];
    await updateTechnicianStatus(session, {
      nextJob: next ? { key: next.key, summary: next.summary, etaMinutes: next.etaMinutes, plannedAt } : null,
      openJobs: route.length
    });
  }

  return jsonResponse(200, {
    version,
    plannedAt,
    order,
    distanceSource: travelMatrix ? 'ola_maps' : 'estimate',
    origin: origin ? { latitude: origin.latitude, longitude: origin.longitude } : null,
    jobs: route
  });
}

async function requireOwnJob(session, issueKey) {
  return isAssignedTo(session.accountId, issueKey);
}

const NOT_YOUR_JOB = 'This job is not on your list any more. Refresh your jobs.';

async function handleListTransitions(session, issueKey) {
  if (!(await requireOwnJob(session, issueKey))) return errorResponse(404, NOT_YOUR_JOB);
  return jsonResponse(200, { transitions: await getTransitions(session, issueKey) });
}

/** Refresh the cache right away so the next job list is already correct. */
async function refreshAfterChange(issueKey) {
  try {
    return { job: await refreshJob(issueKey) };
  } catch (error) {
    console.error(`Refreshing ${issueKey} after a change failed:`, error);
    return { failed: true };
  }
}

async function handleTransition(session, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const input = validateTransition(body.data);
  if (!input.ok) return errorResponse(400, input.error);

  if (!(await requireOwnJob(session, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  const commentAdf = input.value.comment ? buildCommentAdf(input.value.comment) : null;

  await transitionIssue(session, issueKey, input.value.transitionId, commentAdf, body.data.visibleToCustomer === true);
  const refreshed = await refreshAfterChange(issueKey);

  // The job left the list (e.g. completed): it is no longer the current job.
  if (!refreshed.failed && !refreshed.job) {
    const status = await getTechnicianStatus(session.accountId);
    if (status?.currentJob?.key === issueKey) {
      await updateTechnicianStatus(session, { currentJob: null });
    }
  }

  return jsonResponse(200, { updated: true, closed: !refreshed.failed && !refreshed.job });
}

async function handleComment(session, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const input = validateComment(body.data);
  if (!input.ok) return errorResponse(400, input.error);

  if (!(await requireOwnJob(session, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  await addComment(session, issueKey, buildCommentAdf(input.value.text), input.value.visibleToCustomer);

  return jsonResponse(200, { commented: true });
}

async function handleArrive(session, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const location = validateLocation(body.data);
  if (!location.ok) return errorResponse(400, location.error);

  const transitionId = body.data.transitionId == null ? null : String(body.data.transitionId);
  if (transitionId !== null && !/^\d{1,10}$/.test(transitionId)) {
    return errorResponse(400, 'transitionId must be a Jira transition id.');
  }

  const job = await getCachedJob(session.accountId, issueKey);
  if (!job) return errorResponse(404, NOT_YOUR_JOB);

  const arrivedAt = new Date().toISOString();
  const distanceMeters = isValidCoordinate(job.latitude, job.longitude)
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
    savePoints(session, [{ ...location.value, recordedAt: arrivedAt }], { updatePosition: duty?.onDuty === true }),
    updateTechnicianStatus(session, { currentJob: { key: issueKey, summary: job.summary, arrivedAt } }),
    transitionId ? refreshAfterChange(issueKey) : null
  ]);

  return jsonResponse(200, { arrivedAt, distanceMeters: distanceMeters == null ? null : Math.round(distanceMeters) });
}
