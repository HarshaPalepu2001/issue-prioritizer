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
import { MAX_TICKETS, OLA_MAPS_SETTINGS, ROUTE_SETTINGS } from './config.js';
import { spaceTicketsJql } from './lib/tickets.js';
import { attachLocations, geocodePending, WAITING } from './geo.js';
import { fetchRoadLegs } from './route-matrix.js';
import { learnTraffic } from './traffic.js';
import { listTechnicianLocations } from './sessions.js';
import { getAppUrl } from './atlassian-auth.js';
import { shareUrl } from './front-door.js';
import { spaceById } from './spaces.js';
import { loadSite, loadSpaces } from './settings.js';
import { ensurePinFieldLock } from './pin-field-lock.js';
import { handleIssueEvent } from './jobs.js';
import { lockSite, readSitePrecision, stampAssignment, stampProof } from './visit-jira.js';
import { candidatePairs, isValidCoordinate, nearestTechnician } from './lib/distance.js';
import { handleTechnicianRequest } from './technician-app.js';
import { forDispatcher } from './lib/technician-status.js';
import { assignablePeople, assignVisit, dispatchSpaces, loadAssignForm, loadDispatchGrid, loadVisitDispatch, searchVisits, viewerCanDispatch } from './dispatch.js';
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
  return tickets.map(({ customer, description, ...ticket }) => {
    const nearest = ticket.isResolved ? null : nearestTechnician(ticket, technicians, travelMatrix, ROUTE_SETTINGS);

    return {
      ...ticket,
      nearestTechnician: nearest
        ? {
            displayName: nearest.displayName,
            // Same calculation as the technician app (lib/distance.js
            // travelBetween): road distance, or a road estimate.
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

// All three queue operations use the same project gate and Jira visibility.
function queueResolver(name, empty, run) {
  resolver.define(name, (req) => withRequestBudget(async () => {
    try {
      const project = req?.context?.extension?.project;
      const denied = { success: false, ...empty, message: 'This queue requires Browse Projects and Assign Issues in a configured space.' };
      if (!req?.context?.accountId || !project?.id || !project.key) return denied;
      const { spaces, timeZone } = await loadSite();
      const space = spaceById(project.id, spaces);
      if (!space?.id || String(space.id) !== String(project.id) || space.key !== project.key) return denied;
      if (!(await viewerCanDispatch(space))) return denied;

      const { tickets } = await searchVisits(spaceTicketsJql(space), space, MAX_TICKETS);
      const visible = tickets.filter(ticket => ticket.projectId === space.id);
      return await run({ space, spaces, timeZone, tickets: visible });
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      console.error(`${name} failed:`, failureLabel(error));
      return { success: false, ...empty, message: safeMessage(error, 'Could not load this queue.') };
    }
  }));
}

async function queueTechnicians({ space, timeZone, tickets }) {
  const people = await assignablePeople(space);
  if (!people.length) return [];
  const team = await listTechnicianLocations({ projectId: space.id, space, timeZone, queue: { people, tickets } });
  return team.map(forDispatcher);
}

queueResolver('getProjectTickets', { tickets: [] }, async (queue) => {
  const [tickets, technicians] = await Promise.all([
    attachLocations(queue.tickets, { spaces: queue.spaces }),
    queueTechnicians(queue)
  ]);
  const onDuty = technicians.filter(tech => tech.onDuty);
  const locatedOpen = tickets
    .filter(ticket => !ticket.isResolved && isValidCoordinate(ticket.latitude, ticket.longitude))
    .slice(0, OLA_MAPS_SETTINGS.maxDispatcherTickets);
  const measuring = fetchRoadLegs(candidatePairs(locatedOpen, onDuty, OLA_MAPS_SETTINGS.techniciansPerTicket));
  const [travelMatrix] = await Promise.all([measuring, learnTraffic(measuring, new Date(), queue.timeZone)]);

  return {
    success: true,
    project: queue.space.key,
    count: tickets.length,
    distanceSource: travelMatrix ? 'road' : 'estimate',
    pendingGeocoding: tickets.filter(t => t.address && t.locationStatus === WAITING).length,
    technicians,
    tickets: withNearestTechnician(tickets, onDuty, travelMatrix)
  };
});

queueResolver('geocodePendingTickets', { processed: 0, remaining: 0, results: [] }, async ({ tickets, spaces }) => {
  const located = await attachLocations(tickets, { spaces });
  const { processed, remaining, results } = await geocodePending(located);
  return { success: true, processed, remaining, results };
});

// Older queue bundles fetch the team separately.
queueResolver('listTechnicians', { technicians: [] }, async (queue) => ({
  success: true, technicians: await queueTechnicians(queue)
}));

// The technician web app's address, for the dispatcher to share. Technicians
// open it on their phone and sign in with Atlassian; no personal link needed.
async function technicianAppUrl() {
  try {
    const [ownUrl, share] = await Promise.all([getAppUrl(), shareUrl()]);
    // Both url (visit panel) and shareUrl (queue page) point to the single technician app.
    return { success: true, url: share, shareUrl: share, callbackUrl: `${ownUrl}/auth/callback` };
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
      // The gadget's settings only list the spaces.
      if (req.payload?.spacesOnly === true) return { success: true, spaces: (await dispatchSpaces(site)).map(({ id, key, name }) => ({ id, key, name })) };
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
//   confirmSitePin    compatibility for panels opened before native field editing
//   retryPinLookup    look the address up again ({ revision, runId })
// Who is asking comes from Forge too (context.accountId), never the payload.
const panelIssueKey = (req) => req.context?.extension?.issue?.key || null;

managerResolver.define('getVisitDispatch', (req) =>
  withRequestBudget(async () => {
    try {
      const issueKey = panelIssueKey(req);
      if (!issueKey) return { success: true, mode: 'none' };
      return { success: true, ...(await loadVisitDispatch(issueKey, req.context.extension.project?.id, await loadSite())) };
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
      const [{ runId }, live] = await Promise.all([createRun({ accountId, spaceId: space.id, visitKey }), subscribeToken(accountId)]);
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
