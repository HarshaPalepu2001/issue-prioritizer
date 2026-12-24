// This site's Field Trip settings: one app-storage record,
//   { version: 1, timeZone, spaces: { <projectId>: <entry> } }
// with entries of exactly the src/spaces.js shape plus `country` (ISO 3166
// alpha-2, lower case). Set up writes it; every entry point reads it
// (src/settings.js).
//
// checkSettings collects every problem, so a bad import can be fixed in one
// go. A record that fails it is never saved, and a stored one that fails it
// is treated as "not set up" (fail closed).
//
// No Forge imports.

export const SETTINGS_KEY = 'settings:spaces';
export const SETTINGS_VERSION = 1;
export const NOT_SET_UP = "Field Trip isn't set up on this site yet. Ask your Jira admin to open Apps → Field Trip → Set up.";

/** The visit field keys every field visit space must map (as mgtechdemo's FV does). */
export const REQUIRED_VISIT_FIELDS = [
  'siteCoordinates', 'technicianAssignedAt', 'dispatchedBy', 'fieldTechnician', 'tripStartedAt', 'tripStartCoordinates',
  'tripStartMap', 'tripStartGpsAccuracy', 'dispatchTime', 'travelDistance', 'tripEndedAt', 'tripEndCoordinates',
  'tripEndGpsAccuracy', 'tripEndMap', 'arrivalDistance', 'travelTime', 'completedBy', 'feedbackCallOutcome',
  'customerRating', 'visitCompletedAt', 'proofSubmittedAt', 'customerFeedback', 'auditFlags', 'auditNotes'
];

/**
 * Fields only the audit trail reads (src/rovo-actions.js), kept in
 * `visit.reportFields`, apart from `visit.fields`: Start trip, End trip and
 * the workflow check read every id in that one. Optional, since settings
 * saved before 24 Dec 2026 have none (src/settings.js loadReportFields).
 */
export const REPORT_FIELDS = ['workSummary', 'customerSignOffName', 'customerSignedOff', 'revisitRequired', 'feedbackCallDate', 'feedbackLoggedBy'];

/** App storage: each Set up run's record is under this prefix (src/setup.js). */
export const SETUP_RUN_PREFIX = 'setup:run:';

const STAGES = ['start', 'end', 'complete', 'close'];
const FIELD_ID = /^customfield_\d+$/;
const ID = /^\d+$/;

/** The report fields' ids a Set up run made: { [key]: id }, only those it has. */
export function reportFieldsFromRun(run) {
  const made = run?.ids?.fields || {};
  return Object.fromEntries(REPORT_FIELDS.map((key) => [key, made[key]?.id]).filter(([, id]) => FIELD_ID.test(id || '')));
}

function validTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function checkVisit(visit, where, errors) {
  if (!visit || typeof visit !== 'object') {
    errors.push(`${where}: visit must be an object or null`);
    return;
  }
  const stages = Object.entries(visit.stages || {});
  for (const [status, stage] of stages) {
    if (!ID.test(status)) errors.push(`${where}: stage status ${status} is not a status id`);
    if (!STAGES.includes(stage)) errors.push(`${where}: stage ${stage} is not one of ${STAGES.join(', ')}`);
  }
  for (const stage of STAGES) {
    const count = stages.filter(([, value]) => value === stage).length;
    if (count !== 1) errors.push(`${where}: stage ${stage} must be on exactly one status (found ${count})`);
  }
  for (const trip of ['start', 'end']) {
    const value = visit.trips?.[trip];
    for (const part of ['fromStatus', 'transitionId', 'toStatus']) {
      if (!ID.test(String(value?.[part] ?? ''))) errors.push(`${where}: trips.${trip}.${part} is missing`);
    }
  }
  for (const key of REQUIRED_VISIT_FIELDS) {
    if (!FIELD_ID.test(visit.fields?.[key] || '')) errors.push(`${where}: visit field ${key} is missing`);
  }
  if (Array.isArray(visit.reportFields)) errors.push(`${where}: reportFields must be an object of field ids`);
  else {
    for (const [key, id] of Object.entries(visit.reportFields || {})) {
      if (!FIELD_ID.test(id || '')) errors.push(`${where}: report field ${key} is not a custom field id`);
    }
  }
  for (const list of ['jobDoneStatuses', 'assignableStatuses']) {
    if (!Array.isArray(visit[list]) || !visit[list].length || !visit[list].every((id) => ID.test(String(id)))) {
      errors.push(`${where}: ${list} must list status ids`);
    }
  }
  if (!ID.test(String(visit.reachedOption?.id ?? ''))) errors.push(`${where}: reachedOption.id is missing`);
  if (visit.regions && !FIELD_ID.test(visit.regions.field || '')) errors.push(`${where}: regions.field is not a custom field id`);
  for (const centre of visit.regions?.centres || []) {
    if (!centre?.name || !Number.isFinite(centre.latitude) || !Number.isFinite(centre.longitude)) {
      errors.push(`${where}: region ${centre?.name || '(no name)'} needs a name, latitude and longitude`);
    }
  }
}

/** { ok: true } or { ok: false, errors: [text] }. */
export function checkSettings(record) {
  const errors = [];
  if (!record || typeof record !== 'object') return { ok: false, errors: ['settings must be an object'] };
  if (record.version !== SETTINGS_VERSION) errors.push(`version must be ${SETTINGS_VERSION}`);
  if (!validTimeZone(record.timeZone)) errors.push(`timeZone ${JSON.stringify(record.timeZone)} is not a time zone`);
  if (!record.spaces || typeof record.spaces !== 'object' || Array.isArray(record.spaces)) {
    errors.push('spaces must be an object keyed by project id');
    return { ok: false, errors };
  }
  for (const [projectId, entry] of Object.entries(record.spaces)) {
    const where = `space ${projectId}`;
    if (!ID.test(projectId)) errors.push(`${where}: key is not a project id`);
    if (String(entry?.id) !== projectId) errors.push(`${where}: id ${JSON.stringify(entry?.id)} does not match its key`);
    if (!/^[A-Z][A-Z0-9]{1,9}$/.test(entry?.key || '')) errors.push(`${where}: key ${JSON.stringify(entry?.key)} is not a space key`);
    if (!/^[a-z]{2}$/.test(entry?.country || '')) errors.push(`${where}: country must be a two-letter code in lower case`);
    if (!FIELD_ID.test(entry?.addressField || '')) errors.push(`${where}: addressField is not a custom field id`);
    if (entry?.urgencyField !== null && entry?.urgencyField !== undefined && !FIELD_ID.test(entry.urgencyField)) {
      errors.push(`${where}: urgencyField is not a custom field id`);
    }
    if (!Array.isArray(entry?.slaFields)) errors.push(`${where}: slaFields must be a list`);
    else if (!entry.slaFields.every((sla) => FIELD_ID.test(sla?.id || '') && typeof sla?.name === 'string' && sla.name)) {
      errors.push(`${where}: each of slaFields needs a custom field id and a name`);
    }
    if (entry?.visit !== null && entry?.visit !== undefined) checkVisit(entry.visit, where, errors);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/**
 * `record` with one space's SLA fields replaced, everything else kept. The
 * same record when they are already these (nothing to write), and null when
 * the record has no such space.
 */
export function withSlaFields(record, projectId, slaFields) {
  const entry = record?.spaces?.[String(projectId)];
  if (!entry) return null;
  if (JSON.stringify(entry.slaFields) === JSON.stringify(slaFields)) return record;
  return { ...record, spaces: { ...record.spaces, [String(projectId)]: { ...entry, slaFields } } };
}

/** `record` with `entry` added (or replaced), every other space kept. */
export function withSpace(record, entry, timeZone) {
  return {
    version: SETTINGS_VERSION,
    timeZone: record?.timeZone || timeZone,
    spaces: { ...(record?.spaces || {}), [String(entry.id)]: entry }
  };
}
