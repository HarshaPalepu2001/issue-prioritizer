// Forge entry points.
//
//   handler        resolvers for the JSM queue page (dispatcher view)
//   managerHandler resolvers for the Field Trip global page (the manager's
//                  plan: a suggested technician for every waiting visit)
//   technicianApp  web trigger: the technician web app and its API
//   issueEvents    Jira issue events that keep technicians' job lists current
//   validateVisit  workflow validator "Field Trip visit check" for field
//                  visit spaces (src/field-visit-config.js)
//
// Architecture:
//   - Technician web app (phone browser): the technician's whole working
//     day. Sign in with Atlassian, start the day, follow the route, record
//     arrival, update status, add notes, end the day.
//   - Forge (this code): the backend in the middle. Knows who each
//     technician is, keeps their job lists and positions, plans routes.
//   - Jira Service Management: where work is assigned and recorded. Every
//     change from the web app is written as the technician.

import Resolver from '@forge/resolver';
import { NeedsAuthenticationError } from '@forge/api';
import { OLA_MAPS_SETTINGS, ROUTE_SETTINGS } from './config.js';
import { getTickets } from './jira.js';
import { attachLocations, geocodePending, WAITING } from './geo.js';
import { fetchPairs } from './ola-maps.js';
import { learnTraffic } from './traffic.js';
import { listTechnicianLocations } from './sessions.js';
import { getAppUrl } from './atlassian-auth.js';
import { shareUrl } from './front-door.js';
import { spaceByKey } from './spaces.js';
import { loadSite, loadSpaces } from './settings.js';
import { ensurePinFieldLock } from './pin-field-lock.js';
import { handleIssueEvent } from './jobs.js';
import { lockSite, readSitePrecision, stampAssignment, stampProof } from './visit-jira.js';
import { candidatePairs, isValidCoordinate, nearestTechnician } from './lib/distance.js';
import { handleTechnicianRequest } from './technician-app.js';
import { forDispatcher } from './lib/technician-status.js';
import { assignVisit, dispatchSpaces, loadAssignForm, loadDispatchGrid, loadVisitDispatch } from './dispatch.js';
import { getLiveTrip } from './live-trip.js';
import { withRequestBudget } from './lib/request.js';
import { confirmManualPin, PinBusyError, PinRefusal, retryPinLookup } from './visit-destination.js';
import { failureLabel, safeMessage } from './lib/safe-error.js';
import { createRun, getRun, latestRun, readPicks, RUN_REFUSAL, subscribeToken } from './rovo-runs.js';
import { runVisits } from './lib/rovo-decide.js';
import { createSetupHandlers, SetupRefusal } from './setup.js';

const resolver = new Resolver();

/** Add the nearest technician (if any) to each ticket, for dispatchers. */
function withNearestTechnician(tickets, technicians, travelMatrix = null) {
  return tickets.map((ticket) => {
    const nearest = ticket.isResolved ? null : nearestTechnician(ticket, technicians, travelMatrix, ROUTE_SETTINGS);

    return {
      ...ticket,
      nearestTechnician: nearest
        ? {
            displayName: nearest.displayName,
            // Same calculation as the technician app (lib/distance.js
            // travelBetween): road distance from Ola Maps, or a road estimate.
            distanceKm: nearest.distanceKm,
            travelMinutes: nearest.travelMinutes,
            byRoad: nearest.byRoad,
            receivedAt: nearest.receivedAt,
            // Measured from the approximate pin of the visit they ended last.
            ...(nearest.positionApproximate ? { fromApproximate: true } : {})
          }
        : null
    };
  });
}

/**
 * The space whose queue page is open (the queue page shows in every service
 * space), or null when the context has no project.
 */
function queueProjectKey(req) {
  return req?.context?.extension?.project?.key || null;
}

// Tickets for the queue page, with cached coordinates and nearest technician.
resolver.define('getProjectTickets', (req) =>
  withRequestBudget(async () => {
    try {
      const projectKey = queueProjectKey(req);
      const { spaces, timeZone } = await loadSite();
      const [tickets, technicians] = await Promise.all([
        getTickets({ projectKey }, spaces).then((list) => attachLocations(list, { spaces })),
        listTechnicianLocations({ projectId: spaceByKey(projectKey, spaces)?.id ?? null, space: spaceByKey(projectKey, spaces), timeZone })
      ]);

      // Only technicians currently on duty can be sent to a ticket.
      const onDuty = technicians.filter((tech) => tech.onDuty);
      // Road distances from Ola Maps: for each open ticket with a location
      // (newest first, up to maxDispatcherTickets), ask only about its few
      // closest technicians in a straight line. Without an Ola Maps key, or if
      // Ola Maps fails, travelMatrix is null and the road estimate is used
      // (lib/distance.js travelBetween, the same as the technician app).
      const locatedOpen = tickets
        .filter((ticket) => !ticket.isResolved && isValidCoordinate(ticket.latitude, ticket.longitude))
        .slice(0, OLA_MAPS_SETTINGS.maxDispatcherTickets);
      const travelMatrix = await fetchPairs(
        candidatePairs(locatedOpen, onDuty, OLA_MAPS_SETTINGS.techniciansPerTicket)
      );
      // These drive times are also a sample of the city's traffic at this
      // hour, for planning technicians' days (src/traffic.js).
      await learnTraffic(travelMatrix, new Date(), timeZone);

      return {
        success: true,
        project: projectKey,
        count: tickets.length,
        distanceSource: travelMatrix ? 'ola_maps' : 'estimate',
        pendingGeocoding: tickets.filter((t) => t.address && t.locationStatus === WAITING).length,
        tickets: withNearestTechnician(tickets, onDuty, travelMatrix)
      };
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      console.error('Error retrieving Jira tickets:', failureLabel(error));
      return { success: false, message: safeMessage(error, 'Could not retrieve Jira tickets.'), tickets: [] };
    }
  })
);

// Geocode up to GEOCODING_BATCH_SIZE new or changed addresses.
resolver.define('geocodePendingTickets', (req) =>
  withRequestBudget(async () => {
    try {
      const spaces = await loadSpaces();
      const located = await attachLocations(await getTickets({ projectKey: queueProjectKey(req) }, spaces), { spaces });
      const { processed, remaining, results } = await geocodePending(located);
      return { success: true, processed, remaining, results };
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      console.error('Geocoding process failed:', failureLabel(error));
      return { success: false, message: safeMessage(error, 'Geocoding failed.'), processed: 0, remaining: 0, results: [] };
    }
  })
);

// Last known position of every technician, for the dispatcher view.
resolver.define('listTechnicians', (req) =>
  withRequestBudget(async () => {
    try {
      // Positions are shown only for technicians who are on duty.
      const { spaces, timeZone } = await loadSite();
      const space = spaceByKey(queueProjectKey(req), spaces);
      const technicians = await listTechnicianLocations({ projectId: space?.id ?? null, space, timeZone });
      return { success: true, technicians: technicians.map(forDispatcher) };
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      console.error('Listing technicians failed:', error);
      return { success: false, message: error.message, technicians: [] };
    }
  })
);

// The technician web app's address, for the dispatcher to share. Technicians
// open it on their phone and sign in with Atlassian; no personal link needed.
async function technicianAppUrl() {
  try {
    const [url, share] = await Promise.all([getAppUrl(), shareUrl()]);
    // url: this site's own link (the visit panel); shareUrl: the link to hand
    // technicians, the front door when FRONT_DOOR_URL is set.
    return { success: true, url, shareUrl: share, callbackUrl: `${url}/auth/callback` };
  } catch (error) {
    console.error('Getting the technician app URL failed:', error);
    return { success: false, message: error.message || 'Could not get the technician app URL.' };
  }
}
resolver.define('getTechnicianAppUrl', technicianAppUrl);

export const handler = resolver.getDefinitions();

// ── Field Trip global page: the manager's plan ────────────────────────────
// A resolver function of its own: a global page opens for everyone with
// Jira access, so it must not reach the queue page's resolvers above (they
// answer with technicians' live positions). Each checks the viewer's
// Jira permissions themselves (src/dispatch.js).
//
// They read and write Jira as the viewer. The first time someone opens the
// page Forge must ask them to allow that; a NeedsAuthenticationError is
// passed on untouched so Forge can show its "Allow access" prompt.
const managerResolver = new Resolver();

/**
 * Turn a failure into the page's error message, except a consent request.
 * The log gets a label only: Jira's answer can repeat a site's address.
 */
function pageError(error, action) {
  if (error instanceof NeedsAuthenticationError) throw error;
  console.error(`${action} failed:`, failureLabel(error));
  return { success: false, message: error.message || `${action} failed.` };
}

// The plan for one field visit space (the viewer's first when none is given).
managerResolver.define('getDispatchGrid', (req) =>
  withRequestBudget(async () => {
    try {
      const site = await loadSite();
      // No space on this site yet: the page opens Set up instead.
      if (!Object.keys(site.spaces).length) return { success: true, notSetUp: true };
      return { success: true, ...(await loadDispatchGrid(req.payload?.spaceId, site)) };
    } catch (error) {
      return pageError(error, 'Loading the plan');
    }
  })
);

// What Assign needs for one visit: the screen fields still empty, if any,
// Visit Region starting at the region the page placed the visit in.
managerResolver.define('getAssignForm', (req) =>
  withRequestBudget(async () => {
    try {
      return { success: true, ...(await loadAssignForm(req.payload?.issueKey, req.payload?.region, await loadSite())) };
    } catch (error) {
      return pageError(error, 'Loading the assignment');
    }
  })
);

// Assign a visit to a technician, as the viewer. The page sends who it
// showed as the assignee (expectedAssignee, null for nobody); "Assign all
// suggested" sends one per visit with fromPlan. The server checks both
// right before the write (src/dispatch.js changedSince).
managerResolver.define('assignVisit', (req) =>
  withRequestBudget(async () => {
    try {
      const { issueKey, accountId, values, region, fromPlan, expectedAssignee, notOnTrip } = req.payload || {};
      const expected = typeof expectedAssignee === 'string' || expectedAssignee === null ? expectedAssignee : undefined;
      return {
        success: true,
        ...(await assignVisit(issueKey, accountId, values, region, {
          fromPlan: fromPlan === true,
          expectedAssignee: expected,
          // From the "Let Rovo decide" widget: refuse if the technician has
          // started a trip meanwhile (for any widget choice).
          notOnTrip: notOnTrip === true
        }, await loadSite()))
      };
    } catch (error) {
      return pageError(error, 'Assigning');
    }
  })
);

// The Field Trip panel on a visit (jira:issueContext): the visit comes from
// Forge's signed module context, never the payload.
//   getVisitDispatch  who could take this visit ({ mode: 'none' } when the
//                     viewer may not assign it or it can't be assigned now)
//   getLiveTrip       the technician's trip location (src/live-trip.js)
//   getSitePin        how exact the visit's Site Coordinates pin is
//   confirmSitePin    set or confirm that pin ({ revision, coordinates })
//   retryPinLookup    look the address up again ({ revision, runId })
// Who is asking comes from Forge too (context.accountId), never the payload.
const panelIssueKey = (req) => req.context?.extension?.issue?.key || null;

managerResolver.define('getVisitDispatch', (req) =>
  withRequestBudget(async () => {
    try {
      const issueKey = panelIssueKey(req);
      if (!issueKey) return { success: true, mode: 'none' };
      return { success: true, ...(await loadVisitDispatch(issueKey, await loadSite())) };
    } catch (error) {
      return pageError(error, 'Loading who could take this visit');
    }
  })
);

managerResolver.define('getSitePin', (req) =>
  withRequestBudget(async () => {
    try {
      const issueKey = panelIssueKey(req);
      if (!issueKey) return { success: true, precision: null, locked: false };
      return { success: true, ...(await readSitePrecision(issueKey, await loadSpaces())) };
    } catch (error) {
      return pageError(error, 'Loading the site pin');
    }
  })
);

/** Run a pin change on the panel's own visit, as the person Forge says is looking at it. */
const changesPin = (change, action) => (req) =>
  withRequestBudget(async () => {
    const issueId = req.context?.extension?.issue?.id;
    const actor = req.context?.accountId;
    if (!issueId || !actor) return { success: false, message: 'Open this on a visit.' };
    try {
      await change({ actor, issueId: String(issueId) }, req.payload || {});
      return { success: true };
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      if (error instanceof PinRefusal || error instanceof PinBusyError) return { success: false, message: error.message };
      console.error(`${action} of visit ${issueId} failed:`, failureLabel(error));
      return { success: false, message: safeMessage(error, 'Field Trip could not finish this. Refresh the visit and try again.') };
    }
  });

managerResolver.define('confirmSitePin', changesPin(
  (who, { revision, coordinates }) => confirmManualPin({ ...who, revision, coordinates }),
  'Confirming the pin'
));
managerResolver.define('retryPinLookup', changesPin(
  (who, { revision, runId }) => retryPinLookup({ ...who, revision, failedRunId: runId }),
  'Retrying the address lookup'
));

managerResolver.define('getLiveTrip', (req) => withRequestBudget(() => getLiveTrip(req)));

// The panel's "Open in technician app" link (Harsha, 20 Dec). No Jira call.
managerResolver.define('getTechnicianAppUrl', technicianAppUrl);

// "Let Rovo decide": start a run for one space the viewer may dispatch in
// (the widget), or for one visit of it (the Field Trip panel, `visitKey`
// taken from the panel's own issue). The caller subscribes to the viewer's
// own Realtime channel with the token, then opens the Dispatcher with
// `prompt`.
managerResolver.define('startRovoRun', (req) =>
  withRequestBudget(async () => {
    try {
      const accountId = req.context?.accountId;
      const spaces = await dispatchSpaces(await loadSite());
      const space = spaces.find((entry) => entry.id === String(req.payload?.spaceId));
      if (!accountId || !space) return { success: false, message: "You can't assign visits in this space." };
      const visitKey = req.payload?.forThisVisit === true ? panelIssueKey(req) : null;
      if (req.payload?.forThisVisit === true && !visitKey) return { success: false, message: 'Open Let Rovo decide on a visit.' };
      const { runId } = await createRun({ accountId, spaceId: space.id, visitKey });
      const live = await subscribeToken(accountId);
      const prompt = visitKey ? `Let Rovo decide run ${runId} for ${visitKey}` : `Let Rovo decide run ${runId}`;
      return { success: true, runId, prompt, ...live };
    } catch (error) {
      return pageError(error, 'Starting Let Rovo decide');
    }
  })
);

// A run as the widget shows it: the visits it covers and the picks Rovo has
// handed back so far, for a widget that missed a push or was reloaded.
// With no runId, the caller's latest run (runId null when there is none),
// with a fresh subscribe token so the widget listens again.
managerResolver.define('getRovoRun', async (req) => {
  try {
    const accountId = req.context?.accountId;
    const asked = req.payload?.runId;
    // The panel asks for its own visit's latest run; the widget for the space run.
    const visitKey = req.payload?.forThisVisit === true ? panelIssueKey(req) : null;
    const found = asked ? { runId: asked, run: await getRun(asked, accountId) } : await latestRun(accountId, visitKey);
    if (!asked && !found) return { success: true, runId: null };
    if (!found?.run) return { success: false, message: RUN_REFUSAL };
    const { runId, run } = found;
    const { picks, revisions } = await readPicks(runId, run);
    return {
      success: true,
      runId,
      createdAt: run.createdAt,
      visits: run.brief ? runVisits(run.brief) : null,
      picks,
      revisions,
      ...(asked ? {} : await subscribeToken(accountId))
    };
  } catch (error) {
    return pageError(error, 'Reading Rovo\'s picks');
  }
});

// Set up (Apps → Field Trip → Set up, static/hello-world/src/SetupWizard.js).
// Each checks that the caller is a Jira admin (src/setup.js); a refusal comes
// back as { success: false, message } for the page to show.
for (const name of ['getSetupState', 'searchPeople', 'checkSpaceKey', 'startSetup', 'discardSetup', 'runSetupStep', 'createTestVisit', 'exportSettings', 'importSettings']) {
  managerResolver.define(name, (req) =>
    withRequestBudget(async () => {
      try {
        return await createSetupHandlers()[name](req.payload || {}, { accountId: req.context?.accountId, cloudId: req.context?.cloudId });
      } catch (error) {
        if (error instanceof SetupRefusal) return { success: false, message: error.message };
        return pageError(error, 'Setup');
      }
    })
  );
}

export const managerHandler = managerResolver.getDefinitions();

// Web trigger: the technician web app and its API.
export const technicianApp = handleTechnicianRequest;

// Trigger: Jira issue created / updated / assigned / deleted. One settings
// read; an issue outside this site's configured spaces costs nothing more.
export async function issueEvents(event) {
  return withRequestBudget(async () => {
    const spaces = await loadSpaces();
    // First, so the job list never caches an address or pin about to go back.
    await lockSite(event, spaces);
    await handleIssueEvent(event, spaces);
    await stampAssignment(event, spaces);
    await stampProof(event, spaces);
    if (event.eventType !== 'avi:jira:deleted:issue') await ensurePinFieldLock(event, spaces);
  });
}

// Workflow validator: one validator for every checked transition of a field
// visit space (Start trip, End trip, Complete visit, Close).
export { validateVisit } from './workflow-validator.js';
