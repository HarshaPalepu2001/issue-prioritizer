// Shared fixtures for the field visit validator tests: one visit in the FV
// space at an Indiranagar site, a technician, the app account and capture
// records. (Not a *.test.js file, so the test runner only imports it.)

import { DEFAULT_VISIT_SETTINGS } from '../src/field-visit-config.js';
import { MGTECHDEMO_VISIT_SPACES as VISIT_SPACES } from './fixtures/mgtechdemo-settings.js';
import { formatCoordinates } from '../src/lib/coordinates.js';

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
