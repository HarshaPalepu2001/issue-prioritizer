// The rules of one lookup run: what to ask the maps next, what counts as
// spent, how long to wait and when it is over. Pure functions, no Forge
// imports, no clock of their own. src/pin-worker.js does what they say and
// keeps the run in the visit's record (src/visit-destination.js).
//
// A run looks one address up once, with at most MAX_ATTEMPTS attempts of one
// call to each map: six calls, whatever fails, is lost or arrives twice.
//   { id, number, status, country, openedAt, dueAt, lease, skip, attempts }
//   number    1 for the address's first run, one more for each retry a
//             dispatcher asks for
//   status    'queued'   an event is on its way, due at `dueAt`
//             'running'  a worker holds `lease` { token, until }
//             'settled'  over: { …, settledAt, attempts } with kinds only
//   country   'in' both maps, 'other' Geoapify only, 'unknown' Geoapify
//             first, and its answer decides
//   skip      maps not to ask again in this run
//   attempts  { query, alone?, geoapify?: Slot, ola?: Slot }, oldest first.
//             `query` is the search's place in queriesForIndia, never text.
//             `alone`: Geoapify was asked before the country was known, so
//             Ola's half of the attempt is still open.
// A Slot is 'reserved' before the call is sent, then lookupProvider's outcome
// (src/pin-providers.js). A slot still reserved when a worker takes the run
// over was lost with the worker before it: spent, whatever became of it.
//
//   queued ──claim──▶ running ──answers, more to ask──▶ queued
//     ▲                  │ └────answers, nothing left──▶ settled
//     └──lease expired───┘

import { MAX_ADDRESS_LENGTH } from './india-address.js';
import { countryForLookup, decideIndia, MAX_ATTEMPTS, PIN_REASONS, queriesForIndia } from './india-geocoding.js';
import { addressPostcode, checkHouseNumber, checkLandmark, chooseLocation, MAX_EVIDENCE_MATCHES } from './geocoding.js';

/**
 * Milliseconds.
 *   leaseMs   how long one worker owns a run: over its 120 s function limit
 *             (manifest.yml pin-lookup-fn), so a live worker is never replaced
 *   graceMs   how late an event may be before a read sends another
 *   pauseMs   between a failed call and the next attempt
 *   maxWaitMs the longest Retry-After waited out. A map that asks for more is
 *             not asked again in this run: a technician is waiting.
 *   earlyMs   how much too early an event may come, for clocks that differ
 */
export const LIMITS = Object.freeze({ leaseMs: 150_000, graceMs: 60_000, pauseMs: 10_000, maxWaitMs: 120_000, earlyMs: 2000 });

/**
 * PIN_REASONS and what only the worker can say:
 *   address-missing       unresolved   the visit has no Site Address
 *   overseas-building     exact        the older overseas rules: a building in the postcode
 *   overseas-place        approximate  the same: a street or area in the postcode
 *   postcode-missing      unresolved   an overseas address without a postcode
 *   postcode-unconfirmed  unresolved   the map's match has no postcode to check
 *   not-published         pending      decided, not yet written to Jira
 * and what publishing says (lib/pin-publish.js):
 *   confirmed             exact        a verified person set this pin
 *   edit-unverified       pending      someone changed the pin; nobody can say with what right
 *   edit-conflict         pending      something keeps rewriting the pin
 */
export const PIN_RUN_REASONS = Object.freeze([
  ...PIN_REASONS, 'address-missing', 'overseas-building', 'overseas-place', 'postcode-missing', 'postcode-unconfirmed', 'not-published',
  'confirmed', 'edit-unverified', 'edit-conflict'
]);

const MAPS = ['geoapify', 'ola'];

/** A run for one address, ready to be queued. `now` is epoch ms. */
export function newRun({ id, number = 1, address, spaceCountry, now }) {
  return {
    id, number, status: 'queued',
    country: countryForLookup({ address, spaceCountry }),
    openedAt: now, dueAt: now, lease: null, skip: [], attempts: []
  };
}

// ── What next ─────────────────────────────────────────────────────────────

const none = (state, reason) => ({ state, source: null, point: null, reason, apartM: null });
const settle = (decision) => ({ kind: 'settle', decision });
const isTemporary = (slot) => slot?.kind === 'temporary';

/**
 * The overseas decision from Geoapify's answer, by the rules older visits
 * have (geo.js geocodeAddress): its first match, in the address's postcode.
 */
export function decideOverseas(address, answer) {
  const [first] = answer?.matches ?? [];
  const match = first ? checkLandmark(address, checkHouseNumber(address, first)) : null;
  const found = chooseLocation(addressPostcode(address, answer?.parsedPostcode), match);
  if (found.status === 'geocoded') {
    const isExact = found.precision === 'exact';
    return {
      state: isExact ? 'exact' : 'approximate',
      source: found.source,
      point: { latitude: found.latitude, longitude: found.longitude },
      reason: isExact ? 'overseas-building' : 'overseas-place',
      apartM: null
    };
  }
  if (found.status === 'no_match') return none('unresolved', 'no-match');
  return none('unresolved', { 'no-postcode': 'postcode-missing', 'match-no-postcode': 'postcode-unconfirmed' }[found.reason] ?? 'pin-mismatch');
}

/** Geoapify alone: a place abroad, or a country not known yet. */
function oneMapStep({ address, spaceCountry, run }) {
  const last = run.attempts.at(-1)?.geoapify;
  const hasAnswered = last?.kind === 'ok' || last?.kind === 'empty';
  if (hasAnswered) return settle(run.country === 'other' ? decideOverseas(address, last) : none('unresolved', 'country-unclear'));
  if (last?.kind === 'configuration') return settle(none('unavailable', 'maps-not-configured'));
  if (last && (!isTemporary(last) || run.skip.includes('geoapify') || run.attempts.length >= MAX_ATTEMPTS)) return settle(none('unavailable', 'maps-unavailable'));
  return { kind: 'ask', attempt: run.attempts.length, query: 0, text: address, maps: ['geoapify'], country: spaceCountry ?? null };
}

/**
 * The next search: one not asked yet, else the first one a map that may still
 * be asked could not answer. -1 when another call could teach nothing.
 */
function nextQuery(queries, attempts, maps) {
  const fresh = queries.findIndex((_, i) => !attempts.some((attempt) => attempt.query === i));
  if (fresh >= 0) return fresh;
  return queries.findIndex((_, i) => maps.some((map) => isTemporary(attempts.findLast((attempt) => attempt.query === i)?.[map])));
}

/** Both maps: an Indian address. */
function pairStep({ address, run: { attempts, skip } }) {
  // 'unavailable' without any attempt only means nothing was asked yet.
  const hopeless = decideIndia({ address, attempts: [], final: true });
  if (hopeless.state === 'unresolved') return settle(hopeless);

  const queries = queriesForIndia(address);
  const ask = (attempt, query, maps) => ({ kind: 'ask', attempt, query, text: queries[query], maps, country: 'in' });
  const last = attempts.at(-1);
  if (last?.alone) return ask(attempts.length - 1, last.query, ['ola']);

  const soFar = decideIndia({ address, attempts, final: false });
  if (soFar.state === 'exact') return settle(soFar);

  const maps = MAPS.filter((map) => !skip.includes(map));
  const query = attempts.length < MAX_ATTEMPTS && maps.length ? nextQuery(queries, attempts, maps) : -1;
  return query < 0 ? settle(decideIndia({ address, attempts, final: true })) : ask(attempts.length, query, maps);
}

/**
 * What to do now: { kind: 'ask', attempt, query, text, maps, country } to call
 * `maps` with `text`, all at once, or { kind: 'settle', decision }. The run
 * must hold no reserved slot of a lost worker (spendLost).
 */
export function nextStep({ address, spaceCountry, run }) {
  if (!address?.trim()) return settle(none('unresolved', 'address-missing'));
  if (address.length > MAX_ADDRESS_LENGTH) return settle(none('unresolved', 'address-too-long'));
  return run.country === 'in' ? pairStep({ address, run }) : oneMapStep({ address, spaceCountry, run });
}

// ── What a call costs ─────────────────────────────────────────────────────

const withSlots = (run, at, slots) => run.attempts.map((attempt, i) => (i === at ? { ...attempt, ...slots } : attempt));

/** The run with the step's calls spent, to be stored before they are sent. */
export function reserve(run, step, lease) {
  const slots = Object.fromEntries(step.maps.map((map) => [map, { kind: 'reserved' }]));
  const { alone, ...open } = run.attempts[step.attempt] ?? { query: step.query };
  const attempt = { ...open, ...slots, ...(run.country === 'unknown' ? { alone: true } : {}) };
  return { ...run, status: 'running', lease, attempts: [...run.attempts.slice(0, step.attempt), attempt] };
}

/** Slots a lost worker left behind count as calls that got no answer. */
export function spendLost(run) {
  const spend = (slot) => (slot?.kind === 'reserved' ? { kind: 'temporary', cause: 'lost', matches: [] } : slot);
  return {
    ...run,
    attempts: run.attempts.map((attempt) => ({ ...attempt, ...Object.fromEntries(MAPS.filter((map) => attempt[map]).map((map) => [map, spend(attempt[map])])) }))
  };
}

const MAX_TEXT = 300;
const clip = (value) => {
  if (typeof value === 'string') return value.slice(0, MAX_TEXT);
  return Array.isArray(value) ? value.slice(0, MAX_EVIDENCE_MATCHES).map(clip) : value;
};
const slotOf = ({ kind, cause, parsedPostcode, matches }) => ({
  kind,
  ...(cause ? { cause } : {}),
  ...(parsedPostcode ? { parsedPostcode: clip(parsedPostcode) } : {}),
  matches: (matches ?? []).slice(0, MAX_EVIDENCE_MATCHES).map((match) => Object.fromEntries(Object.entries(match).map(([name, value]) => [name, clip(value)])))
});

const isTooLongToWait = (outcome) => outcome.retryAfterMs > LIMITS.maxWaitMs;

/**
 * The run with the maps' answers to `step` ({ geoapify?, ola? }), the country
 * if they settle it, and `dueAt`, the earliest time for another attempt.
 */
export function recordAnswers(run, step, outcomes, { address, spaceCountry, now }) {
  const isOver = (outcome) => outcome.kind === 'configuration' || isTooLongToWait(outcome);
  const skip = [...new Set([...run.skip, ...step.maps.filter((map) => isOver(outcomes[map]))])];
  const waits = step.maps.filter((map) => !skip.includes(map) && isTemporary(outcomes[map])).map((map) => outcomes[map].retryAfterMs ?? LIMITS.pauseMs);
  const attempts = withSlots(run, step.attempt, Object.fromEntries(step.maps.map((map) => [map, slotOf(outcomes[map])])));

  const country = run.country === 'unknown'
    ? countryForLookup({ address, spaceCountry, match: attempts[step.attempt].geoapify.matches[0] ?? null })
    : run.country;
  return { ...run, country, skip, attempts, dueAt: Math.max(run.dueAt, now, ...waits.map((wait) => now + wait)) };
}

// ── Who may work on it ────────────────────────────────────────────────────

/** 'yes', 'leased' (another worker has it), 'early' (its event is still to come) or 'settled'. */
export function claimable(run, now) {
  if (run.status === 'settled') return 'settled';
  if (run.status === 'running') return now < run.lease.until ? 'leased' : 'yes';
  return now < run.dueAt - LIMITS.earlyMs ? 'early' : 'yes';
}

/** True when the run's event or worker is overdue: it needs another event. */
export function isStale(run, now) {
  if (run?.status === 'queued') return now > run.dueAt + LIMITS.graceMs;
  return run?.status === 'running' && now > run.lease.until;
}

/** The same run with a new event on its way, due at `dueAt`. What was spent stays spent. */
export function requeued(run, dueAt) {
  return { ...run, status: 'queued', lease: null, dueAt };
}

/** What is kept of a finished run: how each call ended. The places the maps named are dropped. */
export function settledRun({ id, number, country, openedAt, attempts }, now) {
  const ended = (slot) => ({ kind: slot.kind, ...(slot.cause ? { cause: slot.cause } : {}) });
  return {
    id, number, status: 'settled', country, openedAt, settledAt: now,
    attempts: attempts.map((attempt) => Object.fromEntries(MAPS.filter((map) => attempt[map]).map((map) => [map, ended(attempt[map])])))
  };
}
