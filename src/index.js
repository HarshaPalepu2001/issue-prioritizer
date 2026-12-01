// Forge entry points.
//
//   handler        resolvers for the JSM queue page (dispatcher view)
//   technicianApp  web trigger: the technician web app and its API
//   issueEvents    Jira issue events that keep technicians' job lists current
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
import { OLA_MAPS_SETTINGS, PROJECT_KEY, ROUTE_SETTINGS } from './config.js';
import { getTickets } from './jira.js';
import { attachLocations, geocodePending, WAITING } from './geo.js';
import { fetchPairs } from './ola-maps.js';
import { listTechnicianLocations } from './sessions.js';
import { getAppUrl } from './atlassian-auth.js';
import { handleIssueEvent } from './jobs.js';
import { candidatePairs, isValidCoordinate, nearestTechnician } from './lib/distance.js';
import { handleTechnicianRequest } from './technician-app.js';
import { forDispatcher } from './lib/technician-status.js';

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
            receivedAt: nearest.receivedAt
          }
        : null
    };
  });
}

// Tickets for the queue page, with cached coordinates and nearest technician.
resolver.define('getProjectTickets', async () => {
  try {
    const [tickets, technicians] = await Promise.all([
      getTickets().then(attachLocations),
      listTechnicianLocations()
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

    return {
      success: true,
      project: PROJECT_KEY,
      count: tickets.length,
      distanceSource: travelMatrix ? 'ola_maps' : 'estimate',
      pendingGeocoding: tickets.filter((t) => t.address && t.locationStatus === WAITING).length,
      tickets: withNearestTechnician(tickets, onDuty, travelMatrix)
    };
  } catch (error) {
    console.error('Error retrieving Jira tickets:', error, error.details || '');
    return { success: false, message: error.message || 'Could not retrieve Jira tickets.', tickets: [] };
  }
});

// Geocode up to GEOCODING_BATCH_SIZE new or changed addresses.
resolver.define('geocodePendingTickets', async () => {
  try {
    const located = await attachLocations(await getTickets());
    const { processed, remaining, results } = await geocodePending(located);
    return { success: true, processed, remaining, results };
  } catch (error) {
    console.error('Geocoding process failed:', error);
    return { success: false, message: error.message || 'Geocoding failed.', processed: 0, remaining: 0, results: [] };
  }
});

// Last known position of every technician, for the dispatcher view.
resolver.define('listTechnicians', async () => {
  try {
    // Positions are shown only for technicians who are on duty.
    const technicians = await listTechnicianLocations();
    return { success: true, technicians: technicians.map(forDispatcher) };
  } catch (error) {
    console.error('Listing technicians failed:', error);
    return { success: false, message: error.message, technicians: [] };
  }
});

// The technician web app's address, for the dispatcher to share. Technicians
// open it on their phone and sign in with Atlassian; no personal link needed.
resolver.define('getTechnicianAppUrl', async () => {
  try {
    const url = await getAppUrl();
    return { success: true, url, callbackUrl: `${url}/auth/callback` };
  } catch (error) {
    console.error('Getting the technician app URL failed:', error);
    return { success: false, message: error.message || 'Could not get the technician app URL.' };
  }
});

export const handler = resolver.getDefinitions();

// Web trigger: the technician web app and its API.
export const technicianApp = handleTechnicianRequest;

// Trigger: Jira issue created / updated / assigned / deleted in PROJECT_KEY.
export const issueEvents = handleIssueEvent;
