// The Set up wizard's pure logic (no React, no Forge): step list, the space
// key from a name, input checks, and each step's row on the progress screen.
// Tested in test/setup-wizard.test.js.
//
// SETUP_STEPS must equal the server's list (src/lib/setup-run.js, judge-journey
// plan Task 3): the server runs them in this order, one per runSetupStep call,
// and records each finished step in run.done.

export const SETUP_STEPS = [
  { id: 'check', label: 'Checking permissions and the key' },
  { id: 'project', label: 'Creating the space' },
  { id: 'fields', label: 'Adding fields' },
  { id: 'statuses', label: 'Adding statuses' },
  { id: 'screens', label: 'Building screens' },
  { id: 'workflow', label: 'Setting up the workflow and visit checks' },
  { id: 'form', label: 'Adding the on-site checklist' },
  { id: 'requestType', label: 'Adding the request type' },
  { id: 'people', label: 'Adding your people' },
  { id: 'settings', label: 'Saving Field Trip settings' },
  { id: 'ready', label: 'Checking that everything works' }
];

export const KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;
export const NAME_MAX = 80;

/**
 * A space key from a space name, the way Jira suggests one: the initials of
 * a name of several words ("Field Visits" → FV), the first three letters of
 * a one-word name ("Facilities" → FAC). Letters A–Z only; 2–10 long, or ''
 * when the name has too few letters.
 */
export function keyFromName(name) {
  const words = String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.replace(/[^A-Za-z]/g, ''))
    .filter(Boolean);
  if (!words.length) return '';
  const key = (words.length === 1 ? words[0].slice(0, 3) : words.map((word) => word[0]).join('')).toUpperCase().slice(0, 10);
  return key.length >= 2 ? key : '';
}

function validTimeZone(timeZone) {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Field errors for the form, `{}` when it can be sent. The server checks the
 * same again (and that the key is free); this is only so the admin sees the
 * problem before waiting on Jira.
 */
export function checkInputs({ name, key, people, country, timeZone }) {
  const errors = {};
  const trimmed = String(name || '').trim();
  if (!trimmed) errors.name = 'Enter a space name.';
  else if (trimmed.length > NAME_MAX) errors.name = `Use ${NAME_MAX} characters or fewer.`;
  if (!key) errors.key = 'Enter a space key.';
  else if (!KEY_PATTERN.test(key)) errors.key = 'Use 2–10 capital letters or digits, starting with a letter.';
  if (!Array.isArray(people) || people.length === 0) errors.people = 'Add at least one person. The first is the space lead.';
  if (!/^[a-z]{2}$/.test(country || '')) errors.country = 'Pick a country.';
  if (!validTimeZone(timeZone)) errors.timeZone = 'Pick a time zone.';
  return errors;
}

/** The first step not yet done, or null when the run is finished. */
export function nextStep(run) {
  const done = new Set(run?.done || []);
  const step = SETUP_STEPS.find((item) => !done.has(item.id));
  return step ? step.id : null;
}

export function isFinished(run) {
  return Boolean(run) && nextStep(run) === null;
}

/**
 * One row per step for the progress screen: done, running (the step being
 * asked for now), failed (with Jira's text), or waiting.
 */
export function stepRows(run, { running = false } = {}) {
  const done = new Set(run?.done || []);
  const current = nextStep(run);
  return SETUP_STEPS.map(({ id, label }) => {
    if (done.has(id)) return { id, label, state: 'done' };
    if (id === current && run?.failed?.step === id) return { id, label, state: 'failed', message: run.failed.message };
    if (id === current && running) return { id, label, state: 'running' };
    return { id, label, state: 'waiting' };
  });
}

/** "India", "United Kingdom": the country's name in the viewer's language. */
export function countryName(code, locale) {
  if (!code) return '';
  try {
    return new Intl.DisplayNames([locale || 'en'], { type: 'region' }).of(code.toUpperCase()) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

const cfClause = (fieldId, op) => {
  const m = /^customfield_(\d+)$/.exec(String(fieldId || ''));
  return m ? `cf[${m[1]}] ${op}` : null;
};

const SLA_SPECS = [
  { name: 'Time to dispatch', text: 'Start on Issue Created; Stop on statuses Assigned, Cancelled; Goal: 2h' },
  { name: 'Time to start trip', text: 'Start on status Assigned; Stop on statuses En Route, Cancelled; Goal: 1h' },
  { name: 'Time to arrive on site', text: 'Start on Issue Created; Stop on statuses In Progress, Cancelled; Goal: 8h' },
  { name: 'Time to resolution', text: 'Start on Issue Created; Stop on statuses Visit Complete, Closed, Cancelled; Goal: 16h' },
  { name: 'Time to collect feedback', text: 'Start on status Visit Complete; Stop on status Closed; Goal: 16h' },
  { name: 'On-site time', text: 'Start on status In Progress; Stop on statuses Visit Complete, Cancelled; Goal: No target' }
];

function extractMissing(detail, prefix, suffix = '') {
  if (!detail || !detail.startsWith(prefix)) return [];
  const rest = suffix && detail.includes(suffix) ? detail.slice(prefix.length, detail.indexOf(suffix)) : detail.slice(prefix.length);
  return rest.replace(/\.$/, '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Prompts for Jira's default Rovo Chat slash skills (/manage-request-type,
 * /manage-queue, /manage-sla) prefilled with this space's exact ids and JQL.
 */
export function rovoSlashPrompt(id, run) {
  const key = run?.inputs?.key || 'FV';
  const name = run?.inputs?.name || 'Field Visits';
  const fields = run?.ids?.fields || {};
  const item = (run?.readiness || []).find((entry) => entry.id === id);

  if (id === 'portal') {
    const desk = run?.ids?.serviceDeskId;
    const type = run?.ids?.requestTypeId;
    const target = desk && type ? `service desk ID ${desk}, request type ID ${type} ("Book a field visit")` : 'the existing request type "Book a field visit"';
    const siteAddr = fields.siteAddress?.id || 'Site Address';
    const visitType = fields.visitType?.id || 'Visit Type';
    const prefDate = fields.preferredVisitDate?.id || 'Preferred Visit Date';
    return `/manage-request-type In Jira Service Management project ${key} (${name}), update ${target}:
1. Add it to a visible portal group (such as General) so it appears on the customer portal.
2. Configure its visible portal Request form with ONLY these fields (do not add Site Coordinates or Visit Region):
- Summary (summary) — required
- Site Address (${siteAddr}) — required
- Visit Type (${visitType}) — required
- Preferred Visit Date (${prefDate}) — optional
- Description (description) — optional
- Attachment (attachment) — optional`;
  }

  if (id === 'queues') {
    const auditParts = [
      cfClause(fields.auditFlags?.id, 'IS NOT EMPTY'),
      cfClause(fields.arrivalDistance?.id, '> 50')
    ].filter(Boolean);
    const auditJql = auditParts.length
      ? `project = ${key} AND (${auditParts.join(' OR ')}) ORDER BY created DESC`
      : `project = ${key} AND "Audit Flags" IS NOT EMPTY ORDER BY created DESC`;
    const allQueues = [
      { name: 'All field visits', jql: `project = ${key} ORDER BY created DESC` },
      { name: 'Unassigned visits', jql: `project = ${key} AND status = "Open" AND assignee IS EMPTY ORDER BY created ASC` },
      { name: 'Waiting to start trip', jql: `project = ${key} AND status = "Assigned" ORDER BY created ASC` },
      { name: 'Technicians en route', jql: `project = ${key} AND status = "En Route" ORDER BY updated DESC` },
      { name: 'Technicians on site', jql: `project = ${key} AND status = "In Progress" ORDER BY updated DESC` },
      { name: 'Awaiting feedback call', jql: `project = ${key} AND status = "Visit Complete" ORDER BY updated ASC` },
      { name: 'Audit exceptions', jql: auditJql },
      { name: 'SLA breached', jql: `project = ${key} AND statusCategory != Done AND "Time to resolution" = breached() ORDER BY created ASC` }
    ];
    const missing = extractMissing(item?.detail, 'Missing queues: ');
    const list = missing.length ? allQueues.filter((q) => missing.some((m) => sameName(m, q.name))) : allQueues;
    return `/manage-queue In Jira Service Management project ${key} (${name}), create these queues:\n${list.map((q) => `- ${q.name}: ${q.jql}`).join('\n')}`;
  }

  if (id === 'slas') {
    const missing = extractMissing(item?.detail, 'Missing SLA fields: ', '. Add them');
    const list = missing.length ? SLA_SPECS.filter((s) => missing.some((m) => sameName(m, s.name))) : SLA_SPECS;
    return `/manage-sla In Jira Service Management project ${key} (${name}), create these SLAs (no pause conditions):\n${list.map((s) => `- ${s.name}: ${s.text}`).join('\n')}`;
  }

  return '';
}
