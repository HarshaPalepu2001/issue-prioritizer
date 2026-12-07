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

import {
  finishSignIn,
  forgetUserTokens,
  getAppUrl,
  SignInError,
  startSignIn,
  verifyTechnician
} from './atlassian-auth.js';
import {
  addComment,
  addIssueForm,
  getIssueForm,
  listProjectFormTemplates,
  saveIssueForm,
  transitionIssue,
  uploadAttachment
} from './user-jira.js';
import { loadTransitionScreens } from './transition-screens.js';
import { buildTransitionFields, jiraErrorText } from './lib/transition-screen.js';
import { buildFormAnswers, describeForm } from './lib/forms.js';
import { validateUpload } from './lib/validate.js';
import { getCachedJob, getJobsVersion, isAssignedTo, listJobs, refreshJob } from './jobs.js';
import { getPreferences, saveJobOrder } from './preferences.js';
import {
  deleteSession,
  getSession,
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
import { isJobOrder, JOB_ORDERS, orderJobs } from './lib/job-order.js';
import { sessionNeedsRecheck, sessionPastGrace } from './lib/oauth.js';
import {
  errorResponse,
  getBearerToken,
  getHeader,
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
import { captureTrip } from './visit-jira.js';
import { TRIP_LABELS } from './lib/trip-capture.js';
import { visitSpaceFor } from './field-visit-config.js';
import { MAX_POINTS_PER_UPLOAD, ROUTE_SETTINGS, SESSION_RECHECK_MINUTES, TRAFFIC_SETTINGS } from './config.js';
import { fetchRouteMatrix } from './ola-maps.js';
import { learnTraffic } from './traffic.js';
import { describeProfile, trafficScale } from './lib/traffic.js';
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
      case 'startTrip':
        return await handleTrip(session, match.issueKey, request, 'start');
      case 'endTrip':
        return await handleTrip(session, match.issueKey, request, 'end');
      case 'uploadFile':
        return await handleUpload(session, match.issueKey, request);
      case 'addForm':
        return await handleAddForm(session, match.issueKey, request);
      case 'getForm':
        return await handleGetForm(session, match.issueKey, match.formId);
      case 'saveForm':
        return await handleSaveForm(session, match.issueKey, match.formId, request);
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

  // Ola's drive times are for traffic right now. Learn from them how
  // traffic changes through the day, then time each later leg for the hour
  // it will be driven (lib/traffic.js).
  const now = new Date();
  const trafficProfile = await learnTraffic(travelMatrix, now);
  const traffic = trafficScale(trafficProfile, now, TRAFFIC_SETTINGS);

  const route = orderJobs(jobs, origin, order, ROUTE_SETTINGS, now, travelMatrix, traffic);
  const plannedAt = now.toISOString();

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
    jobs: route
  });
}

async function requireOwnJob(session, issueKey) {
  return isAssignedTo(session.accountId, issueKey);
}

const NOT_YOUR_JOB = 'This job is not on your list any more. Refresh your jobs.';

/**
 * Transition ids that only the trip capture may run on this job (Start trip
 * and End trip of a field visit). Empty for a plain job.
 */
function tripTransitionIds(job) {
  const trips = visitSpaceFor(job?.projectId)?.trips || {};
  return new Set(Object.values(trips).map((trip) => String(trip.transitionId)));
}

async function handleListTransitions(session, issueKey) {
  const job = await getCachedJob(session.accountId, issueKey);
  if (!job) return errorResponse(404, NOT_YOUR_JOB);

  // Start trip and End trip have their own buttons, which record location.
  const { transitions } = await loadTransitionScreens(session, issueKey, { hiddenIds: tripTransitionIds(job) });
  return jsonResponse(200, { transitions });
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
  const body = parseJsonBody(request, 100_000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  const input = validateTransition(body.data);
  if (!input.ok) return errorResponse(400, input.error);

  // The cached job also gives the summary to remember if this closes it.
  const job = await getCachedJob(session.accountId, issueKey);
  if (!job) return errorResponse(404, NOT_YOUR_JOB);

  if (tripTransitionIds(job).has(input.value.transitionId)) {
    return errorResponse(409, 'Use the Start trip or End trip button: it records your location.');
  }

  // The transition's screen, read fresh: only its fields are sent, and
  // required ones are checked here first so the message names them.
  const { transitions, issueFields } = await loadTransitionScreens(session, issueKey, { hiddenIds: tripTransitionIds(job) });
  const transition = transitions.find((entry) => entry.id === input.value.transitionId);
  if (!transition) return errorResponse(409, 'That status change is no longer available. Refresh and try again.');

  const screen = buildTransitionFields(transition.fields, body.data.fields, { files: (issueFields.attachment || []).length });
  if (!screen.ok) return errorResponse(400, screen.error);

  const commentAdf = input.value.comment ? buildCommentAdf(input.value.comment) : null;

  await transitionIssue(session, issueKey, input.value.transitionId, commentAdf, body.data.visibleToCustomer === true, screen.fields);
  const refreshed = await refreshAfterChange(issueKey);

  // The job left the list (e.g. completed): it is no longer the current job,
  // and it counts towards the technician's jobs done today (the progress bar
  // on their page and on the dispatcher's queue page).
  if (!refreshed.failed && !refreshed.job) {
    const status = await getTechnicianStatus(session.accountId);
    if (status?.currentJob?.key === issueKey) {
      await updateTechnicianStatus(session, { currentJob: null });
    }
    await recordJobDone(session, { key: issueKey, summary: job.summary });
  }

  return jsonResponse(200, { updated: true, closed: !refreshed.failed && !refreshed.job });
}

// Photos are resized on the phone before upload, so 3 MB of JSON (about
// 2.2 MB of file) is plenty and keeps each request small.
const MAX_UPLOAD_JSON = 3_000_000;

async function handleUpload(session, issueKey, request) {
  const body = parseJsonBody(request, MAX_UPLOAD_JSON);
  if (!body.ok) return errorResponse(400, 'Send one photo or file of at most 2 MB.');

  const file = validateUpload(body.data);
  if (!file.ok) return errorResponse(400, file.error);

  if (!(await requireOwnJob(session, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  const attachment = await uploadAttachment(session, issueKey, file.value);
  return jsonResponse(200, { attachment });
}

const TEMPLATE_ID = /^[A-Za-z0-9-]{1,64}$/;

async function handleAddForm(session, issueKey, request) {
  const body = parseJsonBody(request);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');
  const templateId = String(body.data.templateId ?? '');
  if (!TEMPLATE_ID.test(templateId)) return errorResponse(400, 'templateId is required.');

  const job = await getCachedJob(session.accountId, issueKey);
  if (!job) return errorResponse(404, NOT_YOUR_JOB);

  // Only the job's own project's forms can be attached.
  const templates = await listProjectFormTemplates(session, job.projectId);
  if (!templates.some((template) => String(template.id) === templateId)) {
    return errorResponse(404, 'That form is not available for this job.');
  }

  const form = await addIssueForm(session, issueKey, templateId);
  return jsonResponse(200, { formId: form?.id ? String(form.id) : null });
}

async function handleGetForm(session, issueKey, formId) {
  if (!(await requireOwnJob(session, issueKey))) return errorResponse(404, NOT_YOUR_JOB);
  return jsonResponse(200, { form: describeForm(await getIssueForm(session, issueKey, formId)) });
}

async function handleSaveForm(session, issueKey, formId, request) {
  const body = parseJsonBody(request, 100_000);
  if (!body.ok) return errorResponse(400, 'Send a JSON body.');

  if (!(await requireOwnJob(session, issueKey))) return errorResponse(404, NOT_YOUR_JOB);

  const form = describeForm(await getIssueForm(session, issueKey, formId));
  if (form.submitted) return errorResponse(409, `${form.name} is already submitted.`);

  const submit = body.data.submit === true;
  const answers = buildFormAnswers(form.questions, body.data.answers, { requireAll: submit });
  if (!answers.ok) return errorResponse(400, answers.error);

  await saveIssueForm(session, issueKey, formId, answers.answers, submit);
  return jsonResponse(200, { saved: true, submitted: submit });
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

  if (job.visit) {
    return errorResponse(409, 'This is a field visit: use End trip when you reach the customer.');
  }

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

/**
 * Start trip / End trip on a field visit. The reading is checked and
 * recorded by lib/trip-capture.js, which reads the visit fresh from Jira
 * (not from the job cache) and runs the transition as the app.
 *
 * Location is recorded at these two moments only: the reading is not added
 * to the technician's location trail.
 */
async function handleTrip(session, issueKey, request, action) {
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
