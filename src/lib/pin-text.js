// What people read about a visit's pin: the one place that turns the codes
// of a destination (lib/visit-destination.js) into words, for the lists, the
// technician's page, the issue panel and Rovo. The Custom UI bundle cannot
// import it (its build only takes files from its own src), so pages get the
// finished sentence from the server. Never show a code.
//
// Pure functions, no imports.

const BY_STATE = {
  exact: 'Geocoded',
  pending: 'Checking the customer address…',
  unavailable: 'Maps are temporarily unavailable. Dispatch can retry the lookup.',
  unresolved: 'We couldn’t confirm this address. Ask dispatch to check the building or set the pin.'
};
const BY_REASON = {
  'pin-missing': 'Add the six-digit PIN code to Site Address.',
  // Some countries have no postcodes: their way out is the pin.
  'postcode-missing': 'Add the postcode to Site Address, or edit Site Coordinates in Jira.',
  'address-missing': 'No address',
  'one-map': 'Approximate pin · Only one map found this address.',
  'edit-unverified': 'Site Coordinates was changed in Jira. Edit Site Coordinates in Jira to set the pin.',
  'edit-conflict': 'Something keeps changing Site Coordinates. Edit Site Coordinates in Jira to set the pin.'
};

/** What to say about a destination on a list or a card. */
export function destinationText({ state, reason, apartM }) {
  if (BY_REASON[reason]) return BY_REASON[reason];
  if (state !== 'approximate') return BY_STATE[state];
  return reason === 'maps-apart'
    ? `Approximate pin · Maps disagree by ${Math.round(apartM)} m. Check the entrance before leaving.`
    : 'Approximate pin · Check the entrance before leaving.';
}

/** Reasons why a pin waits for a person, though nobody is looking for one any more. */
export const HELD = new Set(['edit-unverified', 'edit-conflict']);

/** The same on the visit's own panel: { text, isWarning }. */
export function panelText(destination) {
  const { state, source, reason } = destination;
  if (state === 'exact') return { text: source === 'manual' ? 'Exact pin · Set in Jira' : 'Exact pin', isWarning: false };
  return { text: destinationText(destination), isWarning: state !== 'pending' || HELD.has(reason) };
}

const IN_PANEL = 'in the visit’s Field Trip panel.';
const SET_PIN = 'Edit Site Coordinates in Jira to set the pin.';
const FIX_ADDRESS = 'Add the building or house number to Site Address, or edit Site Coordinates in Jira.';

/**
 * The same for the people who can do something about it, on the queue page,
 * the manager page and in Rovo: { text, fix, isWarning }. `fix` is what to
 * do next, or null when there is nothing to do or `text` already says it.
 */
export function dispatcherText(destination) {
  const { state, source, reason, apartM } = destination;
  const say = (text, fix = null, isWarning = true) => ({ text, fix, isWarning });
  if (state === 'exact') return say(panelText({ state, source, reason }).text, null, false);
  if (state === 'approximate') {
    const why = reason === 'one-map' ? 'Only one map found this address.'
      : reason === 'maps-apart' ? `Maps disagree by ${Math.round(apartM)} m.` : 'The maps could not confirm the exact building.';
    return say(`Approximate pin · ${why}`, FIX_ADDRESS);
  }
  if (HELD.has(reason)) return say(reason === 'edit-conflict' ? 'Something keeps changing Site Coordinates.' : 'Site Coordinates was changed in Jira.', SET_PIN);
  if (state === 'pending') return say(BY_STATE.pending, null, false);
  if (state === 'unavailable') return say('Maps are temporarily unavailable.', `Use Retry lookup ${IN_PANEL}`);
  return BY_REASON[reason] ? say(BY_REASON[reason]) : say('We couldn’t confirm this address.', FIX_ADDRESS);
}
