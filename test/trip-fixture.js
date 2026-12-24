// Shared by the tests that record trips: one visit with a published pin and
// the real files that start, end, recover and describe its trip
// (src/visit-jira.js, src/trip-destination.js, src/workflow-validator.js,
// src/mobile-trips.js, src/sessions.js, src/rovo-actions.js, src/navigation.js,
// src/jobs.js) on the fake Jira, storage and queue of test/pin-fixture.js.
// Nothing here is a real place or person.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { backendModule } from './backend-fixture.js';
import {
  empty, answered, FV, fakeVisit, HERE, indianMatch, NOW, ONE_SEARCH, pinWorld, route,
  SITE_FIELD, SITE_SPACES, TECHNICIAN
} from './pin-fixture.js';
import { northOf } from './visit-fixtures.js';
import * as spaces from '../src/spaces.js';
import * as fieldVisitConfig from '../src/field-visit-config.js';
import * as coordinates from '../src/lib/coordinates.js';
import * as tripCapture from '../src/lib/trip-capture.js';
import * as tripSnapshot from '../src/lib/trip-snapshot.js';
import * as addressLock from '../src/lib/address-lock.js';
import * as safeError from '../src/lib/safe-error.js';
import * as request from '../src/lib/request.js';
import * as tokens from '../src/lib/tokens.js';
import * as mobileTrips from '../src/lib/mobile-trips.js';
import * as technicianStatus from '../src/lib/technician-status.js';
import * as dispatchGrid from '../src/lib/dispatch-grid.js';
import * as rovoDecide from '../src/lib/rovo-decide.js';
import * as rovoAnswers from '../src/lib/rovo-answers.js';
import * as visitDestination from '../src/lib/visit-destination.js';
import * as pinPublish from '../src/lib/pin-publish.js';
import * as visitRules from '../src/lib/visit-rules.js';
import * as geocoding from '../src/lib/geocoding.js';
import * as tickets from '../src/lib/tickets.js';
import { NOT_YOUR_JOB } from '../src/lib/http.js';
import * as config from '../src/config.js';
import * as workflowValidator from '../src/lib/workflow-validator.js';

export const TECH = TECHNICIAN.accountId;
export const OTHER = 'other-technician-account';
export const F = FV.visit.fields;
export const IN_PROGRESS = FV.visit.trips.end.toStatus;
export const APPROXIMATE = { geoapify: [answered(indianMatch({ confidence: 1 }))], ola: [empty()] };
export const ELSEWHERE = '12.700000, 77.700000';
export const PRIVATE = /Sample|Example Road|Testpur|560999|12\.[4-9]\d|77\.[4-9]\d/;
export const SPACES = structuredClone(SITE_SPACES);

export const settle = async () => { for (let i = 0; i < 300; i++) await Promise.resolve(); };
/** Lets short waits pass until `work` is done. */
export async function pass(t, work, { step = 250, most = 400 } = {}) {
  let isDone = false;
  const end = () => { isDone = true; };
  work.then(end, end);
  for (let i = 0; i < most && !isDone; i++) { await settle(); if (!isDone) t.mock.timers.tick(step); }
  return work;
}

/** From the first transition on Jira answers nothing, though it did it when `does`. */
export const falls = (w, { does }) => {
  let isDown = false;
  w.jiraFails = (call) => {
    if (call.startsWith('POST') && !does) isDown = true;
    return isDown ? new Error('gone') : null;
  };
  w.jiraLoses = (call) => { if (call.startsWith('POST')) isDown = true; return isDown; };
};
export const recovers = (w) => { w.jiraFails = null; w.jiraLoses = null; };

/** One visit with a published pin, a technician, and everything that records trips. */
export async function trips(t, { visit = {}, isReady = true, spaces: siteSpaces = SPACES, timeZone = 'UTC', ...options } = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const one = fakeVisit({ address: ONE_SEARCH, assignee: TECH, ...visit });
  const w = pinWorld({ clock: t.mock.timers, visits: [one], ...options });
  Object.assign(w, { visit: one, routes: [], route: { distanceKm: 6.1 }, duringRoute: null, statuses: [] });
  const shared = {
    api: w.api, route, kvs: w.storage.kvs, console: w.quiet, requestJiraWithDeadline: request.requestJiraWithDeadline, withRequestBudget: request.withRequestBudget,
    ...fieldVisitConfig
  };
  w.trips = backendModule('trip-destination.js', {
    ...shared, ...w.pins, ...tripSnapshot
  }, ['readTripDestination', 'readTripPin', 'saveTrip', 'dropTrip']);
  const refreshJob = async (key, _, how) => { w.refreshed.push(key); await w.refreshJob?.(key, how); };
  // visit-jira.js has a tripFields of its own.
  const { tripFields, ...tripFlow } = tripCapture;
  const visits = backendModule('visit-jira.js', {
    ...shared, ...coordinates, ...tripFlow, ...addressLock, ...safeError, ...w.pins, ...w.trips, ...w.metrics, randomUUID, refreshJob,
    ensureOk: w.ensureOk, effectiveSettings: workflowValidator.effectiveSettings,
    fetchRoadDistance: null, fetchGeoapifyDistance: null,
    createRouteLookup: () => async (from, to) => { w.routes.push({ from, to }); await w.duringRoute?.(); return w.route; }
  }, ['captureTrip', 'recoverTrip']);
  const { validateVisit } = backendModule('workflow-validator.js', {
    ...shared, ...w.trips, getAppAccountId: w.getAppAccountId, loadSpaces: async () => siteSpaces, createWorkflowValidator: workflowValidator.createWorkflowValidator
  }, ['validateVisit']);
  w.validate = validateVisit;
  const { handleMobileTrip, readIssueTrip } = backendModule('mobile-trips.js', {
    ...shared, ...spaces, ...tokens, ...coordinates, ...mobileTrips, ...visits, randomUUID,
    getIssueFields: async (session, key) => ({
      project: { id: FV.id }, status: { id: w.phoneSees ?? one.statusId, statusCategory: { key: 'indeterminate' } }, assignee: one.assignee && { accountId: one.assignee },
      summary: 'Visit', ...one.fields, [SITE_FIELD]: one.coordinates
    }),
    updateTechnicianStatus: async (session, status) => { w.statuses.push(status); },
    publishGlobal: async () => {}, signRealtimeToken: async () => ({ token: null })
  }, ['handleMobileTrip', 'readIssueTrip']);
  // Who sees the trip afterwards: the visit's panel, the queue and manager
  // pages (every technician's position), and the Auditor.
  w.panel = () => readIssueTrip('FV-1', siteSpaces);
  const { listTechnicianLocations } = backendModule('sessions.js', {
    ...shared, ...config, ...tokens, ...technicianStatus, ...mobileTrips, randomUUID, WhereConditions: { beginsWith: (prefix) => prefix }
  }, ['listTechnicianLocations']);
  w.team = async () => (await listTechnicianLocations({ projectId: FV.id, space: siteSpaces[FV.id], timeZone: 'UTC' })).map(technicianStatus.forDispatcher);
  const { rovoVisitTrail, rovoAssignVisit } = backendModule('rovo-actions.js', {
    ...shared, ...config, ...spaces, ...coordinates, ...dispatchGrid, ...rovoDecide, ...rovoAnswers, ...visitDestination, ...safeError, ...w.pins, ...w.trips,
    NeedsAuthenticationError: class extends Error {}, NOT_SET_UP: 'not set up', loadSite: async () => ({ spaces: siteSpaces, timeZone }),
    loadReportFields: async (space) => space.visit.reportFields ?? {},
    assignVisit: async (key, accountId, fields, region) => { w.assigned.push([key, accountId, region]); return { ok: true }; }
  }, ['rovoVisitTrail', 'rovoAssignVisit']);
  w.assigned = [];
  w.trail = () => rovoVisitTrail({ issueKey: 'FV-1' }, {});
  w.assign = () => rovoAssignVisit({ issueKey: 'FV-1', technicianAccountId: TECH }, {});

  w.frozen = () => structuredClone(w.storage.data.get('pintrip:10001')?.value ?? null);
  w.tap = (action, point, extra = {}) => visits.captureTrip({ accountId: TECH, issueKey: 'FV-1', action, reading: { ...point, accuracy: 10 }, spaces: siteSpaces, ...extra });
  w.recover = (action, extra = {}) => visits.recoverTrip({ accountId: TECH, issueKey: 'FV-1', action, trackingTripId: undefined, spaces: siteSpaces, ...extra });
  w.start = (extra) => w.tap('start', northOf(HERE, 5000), extra);
  w.end = (metres, extra) => w.tap('end', northOf(HERE, metres), extra);
  const session = { accountId: TECH, nativeDeviceId: 'device-123456789012' };
  w.phone = (action, body = {}) => handleMobileTrip(session, action, { deviceId: session.nativeDeviceId, issueKey: 'FV-1', ...body }, siteSpaces);
  w.reading = (metres, extra = {}) => ({ ...northOf(HERE, metres), accuracy: 10, isMock: false, recordedAt: new Date(Date.now()).toISOString(), ...extra });
  if (isReady) {
    await w.ensure();
    await w.drain();
    t.mock.timers.tick(60_000);
  }
  w.reset = () => { w.costs(); w.fieldWrites.length = 0; w.refreshed.length = 0; w.logs.length = 0; w.writes.length = 0; };
  await w.getAppAccountId();
  w.reset();
  return w;
}

/** One visit, and the endpoint as its technician calls it. */
export async function navigation(t, options) {
  const w = await trips(t, options);
  Object.assign(w, { ownReads: [], isVisible: true, healed: [] });
  const { readNavigation } = backendModule('navigation.js', {
    ...spaces, ...fieldVisitConfig, ...addressLock, ...visitDestination, ...pinPublish, ...safeError, ...visitRules, NOT_YOUR_JOB, console: w.quiet,
    getIssue: async (session, key, fields) => {
      w.ownReads.push(fields);
      if (w.ownReadFails) throw w.ownReadFails;
      if (!w.isVisible) throw Object.assign(new Error(`Jira 404 ${ONE_SEARCH}`), { status: 404 });
      return {
        id: w.visit.id,
        fields: {
          project: { id: w.projectId ?? FV.id }, assignee: w.visit.assignee && { accountId: w.visit.assignee }, created: w.visit.created,
          status: { id: w.visit.statusId, statusCategory: { key: 'indeterminate' } }, ...w.visit.fields
        }
      };
    },
    readVisitPin: async (...args) => { await w.meanwhile?.(); return w.readVisitPin(...args); },
    readPin: w.pins.readPin, isContested: w.pins.isContested, readTripDestination: w.trips.readTripDestination,
    getCachedJob: async (accountId, key) => { assert.deepEqual([accountId, key], [TECH, 'FV-1']); if (w.jobs) return w.jobs.getCachedJob(accountId, key); if (w.cardFails) throw w.cardFails; return w.card === undefined ? { revision: w.record()?.revision } : w.card; },
    refreshJob: async (key, _, how) => { w.healed.push([key, how]); await (w.jobs ? w.jobs.refreshJob(key, SPACES, how) : w.ensure()); }
  }, ['readNavigation']);
  w.navigate = (extra = {}) => readNavigation({ session: { accountId: TECH }, issueKey: 'FV-1', spaces: SPACES, ...extra });
  w.reset();
  return w;
}

/**
 * The whole way of a visit, from the Jira event that books it: navigation()
 * with the real job list (src/jobs.js) and lookup callers (src/geo.js) on it.
 * The older address lookup and its Jira write must not be touched. Nothing
 * has happened to the visit yet.
 */
export async function journey(t, options = {}) {
  const w = await navigation(t, { isReady: false, visit: { assignee: null }, ...options });
  const never = (what) => () => { throw new Error(`${what} was used for a new visit`); };
  const { locateTickets } = backendModule('geo.js', {
    api: { fetch: never('The older lookup') }, kvs: w.storage.kvs, console: w.quiet, requestWithDeadline: never('The older lookup'),
    ...config, ...geocoding, ...safeError, geocodeWithOla: never('The older lookup'), withDestinations: w.pins.withDestinations
  }, ['locateTickets']);
  const { tripFields, ...tripRules } = tripCapture;
  w.jobs = backendModule('jobs.js', {
    kvs: w.storage.kvs, console: w.quiet, WhereConditions: { beginsWith: (prefix) => prefix },
    getProjectIssue: w.getProjectIssue,
    getOpenJobsFor: async (accountId) => Promise.all(w.visits.filter((one) => one.assignee === accountId).map((one) => w.getProjectIssue(one.key, SPACES))),
    locateTickets, syncSiteCoordinates: async (located) => { if (located.some((one) => one.pinPolicy !== 'v2')) never('The older Site Coordinates write')(); return located; },
    ensureLookup: w.pins.ensureLookup, pinRolloutIsOn: w.pins.pinRolloutIsOn, readPin: w.pins.readPin, withRequestBudget: request.withRequestBudget,
    ...addressLock, ...visitDestination, ...tripRules, ...tickets, ...fieldVisitConfig, ...config, ...safeError
  }, ['refreshJob', 'handleIssueEvent', 'listJobs', 'getCachedJob']);
  w.refreshJob = (key, how) => w.jobs.refreshJob(key, SPACES, how);
  /**
   * Jira's event about the visit, as often as Jira sends it: 'created', or an
   * update of these fields. A field's id alone is an event that does not say
   * what was written; an item of the visit's history says it, as Jira's do.
   */
  w.event = (what, { visit = w.visit } = {}) => w.jobs.handleIssueEvent({
    eventType: `avi:jira:${what === 'created' ? 'created' : 'updated'}:issue`, issue: { key: visit.key, fields: { project: { id: FV.id } } },
    ...(what === 'created' ? {} : { changelog: { items: [].concat(what).map((item) => (typeof item === 'string' ? { fieldId: item } : item)) } })
  }, SPACES);
  w.assignTo = async (accountId) => { w.visit.assignee = accountId; await w.event('assignee'); };
  /** What the technician's page gets for its job list. */
  w.list = async () => (await w.jobs.listJobs(TECH, SPACES)).jobs;
  return w;
}
