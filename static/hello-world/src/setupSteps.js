// The Set up wizard's pure logic (no React, no Forge): step list, the space
// key from a name, input checks, and each step's row on the progress screen.
// Tested in test/setup-wizard.test.js.
//
// SETUP_STEPS must equal the server's list (src/lib/setup-run.js, judge-journey
// plan Task 3): the server runs them in this order, one per runSetupStep call,
// and records each finished step in run.done.

export const SETUP_STEPS = [
  { id: 'check', label: 'Checking permissions and the key' },
  { id: 'project', label: 'Creating the space and its Field Visit work type' },
  { id: 'fields', label: 'Adding fields' },
  { id: 'statuses', label: 'Adding statuses' },
  { id: 'screens', label: 'Building screens' },
  { id: 'workflow', label: 'Setting up the workflow and visit checks' },
  { id: 'form', label: 'Adding the on-site checklist' },
  { id: 'requestType', label: 'Adding the request type' },
  { id: 'portalForm', label: 'Adding the booking form to the portal' },
  { id: 'people', label: 'Adding your people' },
  { id: 'settings', label: 'Saving Field Trip settings' },
  { id: 'ready', label: 'Checking that everything works' },
  { id: 'finish', label: 'Finishing in Jira' }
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

/**
 * The first step not yet done, or null when the run is finished. As the
 * server's: a finished run stays finished when a later version adds a step.
 */
export function nextStep(run) {
  const done = new Set(run?.done || []);
  if (done.has('finish')) return null;
  const step = SETUP_STEPS.find((item) => !done.has(item.id));
  return step ? step.id : null;
}

export function isFinished(run) {
  return Boolean(run) && nextStep(run) === null;
}

/**
 * The summary screen (what was built, what is left to do in Jira, the test
 * visit) shows once every built part passed: at Finish in Jira, and after.
 */
export function showsSummary(run) {
  return isFinished(run) || nextStep(run) === 'finish';
}

/**
 * Start over drops a run. As the server's discardSetup: only an unfinished
 * run that Jira has no space for yet.
 */
export function canStartOver(run) {
  return Boolean(run) && !isFinished(run) && !run.ids?.projectId;
}

/** What the start screen offers for the site's latest run. */
export function startActions(run) {
  if (run && !isFinished(run)) return { primary: 'resume', label: 'Continue setup', summary: false, startOver: canStartOver(run) };
  if (run) return { primary: 'start', label: 'Set up new space', summary: true, startOver: false };
  return { primary: 'start', label: 'Set up', summary: false, startOver: false };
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

/**
 * What the page says about one of the two Jira configurations: { status, line,
 * link }. SLAs are Created, never Done: the check sees that all six exist, but
 * Atlassian lets no app read their conditions and goals (24 Dec). Decided here,
 * not on the server, so a setup finished earlier says it too.
 */
export function jiraItemSays(item) {
  const link = item.link || null;
  if (!item.ok) return { status: 'Not yet', line: item.detail || null, link };
  if (item.id === 'slas') return { status: 'Created', line: "Field Trip can't read their settings. Check them in Open SLAs.", link };
  return { status: 'Done', line: null, link: null };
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
