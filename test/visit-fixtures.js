// Shared fixtures for the field visit validator tests: one visit in the FV
// space at an Indiranagar site, a technician, the app account and capture
// records. (Not a *.test.js file, so the test runner only imports it.)

import { DEFAULT_VISIT_SETTINGS } from '../src/field-visit-config.js';
import { MGTECHDEMO_VISIT_SPACES as VISIT_SPACES } from './fixtures/mgtechdemo-settings.js';
import { formatCoordinates } from '../src/lib/coordinates.js';
import { haversineKm } from '../src/lib/distance.js';

export const FV = VISIT_SPACES[11924];
export const F = FV.fields;
export const FV_PROJECT = { id: '11924', key: 'FV' };

export const STATUS = {
  OPEN: '1',
  ASSIGNED: '10842',
  EN_ROUTE: '10893',
  IN_PROGRESS: '10005',
  VISIT_COMPLETE: '10894',
  CLOSED: '6',
  CANCELLED: '10035',
};

export const NOW = Date.parse('2026-12-04T10:00:00.000Z');
export const TECH = 'tech-account';
export const DISPATCHER = 'dispatcher-account';
export const APP = 'field-trip-app-account';
export const ISSUE_KEY = 'FV-9';

export const SITE = { latitude: 12.9784, longitude: 77.6408 };
// About 30 m north of the site: inside the 50 m circle.
export const NEAR_SITE = { latitude: 12.97867, longitude: 77.6408 };
// About 5 km away (MG Road): a sensible place to start a trip from.
export const FAR_AWAY = { latitude: 12.9716, longitude: 77.5946 };

const iso = (ms) => new Date(ms).toISOString();

export function startCapture(overrides = {}) {
  return {
    action: 'start',
    issueKey: ISSUE_KEY,
    accountId: TECH,
    capturedAt: NOW - 5_000,
    ...FAR_AWAY,
    accuracy: 20,
    route: { distanceKm: 6.1 },
    ...overrides,
  };
}

export function endCapture(overrides = {}) {
  return {
    action: 'end',
    issueKey: ISSUE_KEY,
    accountId: TECH,
    capturedAt: NOW - 5_000,
    ...NEAR_SITE,
    accuracy: 12,
    ...overrides,
  };
}

/** Issue fields as the web trigger leaves them right before Start trip. */
export function fieldsBeforeStart(overrides = {}) {
  return {
    project: FV_PROJECT,
    status: { id: STATUS.ASSIGNED },
    assignee: { accountId: TECH },
    attachment: [],
    [F.siteCoordinates]: formatCoordinates(SITE),
    [F.tripStartCoordinates]: formatCoordinates(FAR_AWAY),
    [F.fieldTechnician]: { accountId: TECH },
    [F.tripStartedAt]: iso(NOW - 4_000),
    ...overrides,
  };
}

/** Issue fields as the web trigger leaves them right before End trip. */
export function fieldsBeforeEnd(overrides = {}) {
  return {
    ...fieldsBeforeStart({ status: { id: STATUS.EN_ROUTE } }),
    [F.tripEndCoordinates]: formatCoordinates(NEAR_SITE),
    [F.arrivalDistance]: 30,
    [F.tripEndGpsAccuracy]: 12,
    [F.tripEndedAt]: iso(NOW - 4_000),
    ...overrides,
  };
}

export const ARRIVED_AT = NOW - 60 * 60_000;

let photoId = 0;

export function photo(overrides = {}) {
  photoId += 1;
  return {
    id: `att-${photoId}`,
    mimeType: 'image/jpeg',
    author: { accountId: TECH },
    created: iso(ARRIVED_AT + 10 * 60_000),
    ...overrides,
  };
}

/** Issue fields during the visit, ready for Complete visit. */
export function fieldsBeforeComplete(overrides = {}) {
  return {
    ...fieldsBeforeEnd({ status: { id: STATUS.IN_PROGRESS }, [F.tripEndedAt]: iso(ARRIVED_AT) }),
    attachment: [photo(), photo()],
    ...overrides,
  };
}

export const SUBMITTED_CHECKLIST = [{ id: 'f1', name: 'On-site completion checklist', submitted: true }];

/** A visit snapshot as lib/workflow-validator.js builds it. */
export function visit(overrides = {}) {
  return {
    issueKey: ISSUE_KEY,
    executorId: APP,
    appAccountId: APP,
    now: NOW,
    fields: {},
    capture: null,
    forms: null,
    settings: { ...DEFAULT_VISIT_SETTINGS },
    space: FV,
    ...overrides,
  };
}

// ── A visit under the two-map check ───────────────────────────────────────
// A made-up address and pin, with the destination as published and the trip
// as Start trip froze it (src/lib/trip-snapshot.js).

export const ISSUE_ID = '10009';
export const TRIP_ID = 'trip-fixture-0001';
export const PIN = { latitude: 12.5, longitude: 77.5 };
export const PIN_ADDRESS = 'Sample Residency, 12 Example Road, Demo Nagar, Testpur, Karnataka 560999';
export const PIN_STARTED_AT = NOW - 30 * 60_000;

/** 'exact', 'approximate' or 'manual' (exact, set by a person), or a state without a pin. */
export function pinDestination(kind = 'exact', overrides = {}) {
  const hasPin = ['exact', 'approximate', 'manual'].includes(kind);
  return {
    issueId: ISSUE_ID, revision: '13631-501', address: PIN_ADDRESS,
    state: kind === 'manual' ? 'exact' : kind,
    source: hasPin ? (kind === 'manual' ? 'manual' : 'geoapify') : null,
    point: hasPin ? { ...PIN } : null,
    reason: hasPin ? 'maps-agree' : 'more-attempts', apartM: hasPin ? 4 : null,
    ...overrides
  };
}

/** What Start trip froze. `kind` as above; `destination` replaces it whole. */
export function frozenTrip(kind = 'exact', overrides = {}) {
  const { issueId, ...destination } = pinDestination(kind);
  return {
    schema: 1, issueId, issueKey: ISSUE_KEY, tripId: TRIP_ID, accountId: TECH, startedAt: PIN_STARTED_AT, status: 'started',
    destination, readings: {}, ...overrides
  };
}

/** The point `metres` north of another, as near below that as a number gets. */
export function northOf(point, metres) {
  let latitude = point.latitude + (metres / 6_371_000) * (180 / Math.PI);
  while (haversineKm(point, { ...point, latitude }) * 1000 > metres) latitude -= 1e-14;
  return { latitude, longitude: point.longitude };
}

/** Jira's fields right before End trip of a visit `metres` from its pin. */
export function pinnedFieldsBeforeEnd(metres, overrides = {}) {
  return fieldsBeforeEnd({
    created: iso(NOW - 3 * 60 * 60_000),
    [FV.addressField]: PIN_ADDRESS,
    [F.siteCoordinates]: formatCoordinates(PIN),
    [F.tripStartedAt]: iso(PIN_STARTED_AT),
    [F.tripEndCoordinates]: formatCoordinates(northOf(PIN, metres)),
    [F.arrivalDistance]: Math.round(metres),
    ...overrides
  });
}

/** Jira's fields right before Start trip of a visit with a published pin. */
export function pinnedFieldsBeforeStart(overrides = {}) {
  return fieldsBeforeStart({
    created: iso(NOW - 3 * 60 * 60_000),
    [FV.addressField]: PIN_ADDRESS,
    [F.siteCoordinates]: formatCoordinates(PIN),
    [F.tripStartedAt]: iso(NOW - 5_000),
    ...overrides
  });
}
