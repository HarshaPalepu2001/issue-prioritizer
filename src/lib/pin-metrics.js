// How reliable the two-map check is, in numbers for whoever runs Field Trip:
// what is kept of a visit under the new rules (facts), how facts become daily
// counts, and the report made of those. Pure functions, no Forge imports.
// src/pin-metrics.js stores the facts and the counts; nothing shows either.
//
// A fact is one thing that happened, stored once and never changed:
//   opened   { at }: the first look-up of the visit's address began
//   lookup   { at, outcome, isApart, isAfterStart, attempts, calls }: a run
//            of look-ups is over. outcome: 'exact', 'approximate',
//            'unresolved', 'unavailable' (outage), or null when a person's pin
//            or another address ended it. calls: per map, how each one ended
//   manual   { at, hadAutomatic }: a person set or confirmed the pin
//   end      { at, attempt, startedAt, earlier, isRefused, type, distance,
//            accuracy }: an End trip tap that reached the 50 m check, so only
//            on exact pins. attempt: the phone's id of the tap, null when it
//            sent none. earlier: how many taps of this trip had reached the
//            check before it, by the phone's own trip record, which is how a
//            tap whose fact was never stored is noticed
//   arrival  { at, startedAt, type, distance, accuracy }: End trip recorded
// `at` is epoch ms, `type` a key of TYPES, `distance` and `accuracy` keys of
// BANDS. A fact has no address, coordinate, distance, person or issue key.
//
// Facts have ids (factId), so one that arrives twice is the same one, and the
// order they arrive in does not matter: nothing is added up until a report
// is made. Daily counts are always made anew from the facts.
//
// How a visit is counted (design of 23 December, sections 4 and 5):
//   - once per measure, on the UTC day of the fact that decides it;
//   - its automatic result is the last run that ended before Start trip, or
//     before the report. A person's pin never replaces it;
//   - its first End trip is the earliest tap that reached the check. When an
//     earlier one is known to be missing, or had no id, nobody can say which
//     was first: it is counted as missing, not guessed.

import { AGREE_WITHIN_M } from './geocoding.js';
import { metresBetween } from './visit-rules.js';

/** Facts kept per visit. One that reached it is reported as cut short. */
export const MAX_FACTS_PER_VISIT = 40;
/** Days in a report, the current UTC day included. */
export const WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

// ── Bands ─────────────────────────────────────────────────────────────────

// Metres, each up to and including its limit.
const BANDS = { to25: 25, to50: 50, to100: 100, to250: 250, to1000: 1000, over1000: Infinity };
const BAND_LABELS = { to25: '0–25 m', to50: 'over 25–50 m', to100: 'over 50–100 m', to250: 'over 100–250 m', to1000: 'over 250–1,000 m', over1000: 'over 1,000 m' };

/** The band of unrounded metres, or null when there are none. */
export function bandOf(metres) {
  if (!Number.isFinite(metres) || metres < 0) return null;
  return Object.keys(BANDS).find((band) => metres <= BANDS[band]);
}

// ── Making facts ──────────────────────────────────────────────────────────

const TYPES = { automaticExact: 'Exact, automatic', manualExact: 'Exact, set by a person', approximate: 'Approximate' };
const typeOf = ({ state, source }) => (state === 'approximate' ? 'approximate' : source === 'manual' ? 'manualExact' : 'automaticExact');

export const openedFact = (at) => ({ kind: 'opened', id: 'first', at });

// How a call ended (src/pin-providers.js outcomes; 'lost' and 'reserved' are
// calls of a worker that never reported back).
const CALLS = { answered: 'answered', empty: 'found nothing', timeout: 'timed out', rateLimited: 'refused as too many', failed: 'failed', notConfigured: 'no working key', lost: 'answer lost' };
const callOf = ({ kind, cause }) => ({
  ok: 'answered', empty: 'empty', configuration: 'notConfigured', reserved: 'lost',
  temporary: { timeout: 'timeout', 'rate-limited': 'rateLimited', lost: 'lost' }[cause]
}[kind] ?? 'failed');

const MAPS = { geoapify: 'Geoapify', ola: 'Ola Maps' };
function callsOf(attempts) {
  const calls = {};
  for (const attempt of attempts) {
    for (const map of Object.keys(MAPS)) {
      if (!attempt[map]) continue;
      const how = callOf(attempt[map]);
      (calls[map] ??= {})[how] = (calls[map][how] ?? 0) + 1;
    }
  }
  return calls;
}

/** Both maps had a usable answer, and not the same place. */
const mapsDisagreed = ({ reason, apartM }) => reason === 'maps-apart' || reason === 'maps-conflict' || apartM > AGREE_WITHIN_M;

/**
 * What a visit's pin record (lib/pin-publish.js) has to say: its run, once it
 * is over, and the person's pin that stands. Safe to ask of the same record
 * again: the facts have the same ids.
 */
export function pinFacts(record) {
  const { run, automatic, manual } = record;
  const facts = [];
  if (run?.status === 'settled') {
    const decision = automatic?.runId === run.id ? automatic : null;
    facts.push({
      kind: 'lookup', id: run.id, at: run.settledAt,
      outcome: decision?.state ?? null, isApart: Boolean(decision) && mapsDisagreed(decision), isAfterStart: Boolean(record.closed),
      attempts: run.attempts.length, calls: callsOf(run.attempts)
    });
  }
  if (manual) facts.push({ kind: 'manual', id: manual.receipt ?? manual.changeId, at: manual.at, hadAutomatic: Boolean(automatic) });
  return facts;
}

/** Where someone was when they tapped End trip, against the frozen pin (lib/trip-snapshot.js), as bands. */
const placeOf = ({ startedAt, destination }, reading) => ({
  at: new Date(reading.capturedAt).getTime(), startedAt,
  type: typeOf(destination), distance: bandOf(metresBetween(reading, destination.point)), accuracy: bandOf(reading.accuracy)
});

/** An End trip tap that reached the check of 50 m. `reading` is the capture or the saved reading, with its operationId. */
export function endFact({ trip, reading, isRefused, earlier = 0 }) {
  const place = placeOf(trip, reading);
  const attempt = reading.operationId ?? null;
  // The same tap can be judged twice, when its first answer was lost.
  const id = `${attempt ?? `none-${place.at}`}-${isRefused ? 'refused' : 'passed'}`;
  return { kind: 'end', id, attempt, earlier, isRefused, ...place };
}

/** End trip recorded in Jira: one per trip. */
export const arrivalFact = ({ trip, reading }) => ({ kind: 'arrival', id: trip.tripId, ...placeOf(trip, reading) });

/**
 * The facts of an End trip tap that passed every rule but, when `isRefused`,
 * the distance. `isRecorded`: Jira has it. An approximate pin has no distance
 * check, so it only leaves its arrival.
 */
export function endFacts({ trip, reading, isRefused = false, isRecorded = false, earlier = 0 }) {
  return [
    ...(trip.destination.state === 'exact' ? [endFact({ trip, reading, isRefused, earlier })] : []),
    ...(isRecorded ? [arrivalFact({ trip, reading })] : [])
  ];
}

export const factId = ({ kind, id }) => `${kind}:${id}`;

// ── One visit ─────────────────────────────────────────────────────────────

/** The facts of a visit with one more. The same fact again, or another order, gives the same facts. */
export function reduceVisit(previous, fact) {
  const known = previous?.[factId(fact)];
  return known && known.at <= fact.at ? previous : { ...previous, [factId(fact)]: fact };
}

const byTime = (a, b) => a.at - b.at;

/** The End taps of a visit, oldest first, each tap once: its first answer, and when it was first refused. */
function attemptsOf(ends) {
  const attempts = new Map();
  for (const end of ends) {
    const key = end.attempt ?? end.id;
    const known = attempts.get(key) ?? { ...end, refusedAt: null };
    if (end.isRefused) known.refusedAt ??= end.at;
    attempts.set(key, known);
  }
  return [...attempts.values()];
}

/** Add one visit to the counts, through `add(at, path, n)`. */
function countVisit(visit, add) {
  const facts = Object.values(visit).sort(byTime);
  if (!facts.length) return;
  const of = (kind) => facts.filter((fact) => fact.kind === kind);
  const [opened] = of('opened');
  const lookups = of('lookup');
  const manuals = of('manual');
  const ends = of('end');
  const arrivals = of('arrival');
  const attempts = attemptsOf(ends);

  add(opened?.at ?? facts[0].at, 'visits');
  if (facts.length >= MAX_FACTS_PER_VISIT) add(facts[0].at, 'truncatedVisits');

  // What the maps said.
  const startedAt = Math.min(...[...ends, ...arrivals].map((fact) => fact.startedAt));
  const decision = lookups.filter((run) => run.outcome && !run.isAfterStart && run.at <= startedAt).at(-1);
  if (decision) {
    const name = { exact: 'automaticExact', approximate: 'automaticApproximate' }[decision.outcome] ?? 'automaticUnresolved';
    add(decision.at, name);
    if (decision.outcome === 'unavailable') add(decision.at, 'automaticOutages');
    if (decision.isApart) add(decision.at, 'mapsDisagreed');
  } else if (manuals.some((fact) => fact.hadAutomatic) || lookups.some((run) => run.outcome) || (startedAt !== Infinity && !manuals.length)) {
    add(facts[0].at, 'missingAutomatic');
  } else if (manuals.length) {
    add(manuals[0].at, 'manualOnly');
  } else {
    add(facts[0].at, 'pending');
  }
  for (const run of lookups) {
    add(run.at, 'lookups');
    add(run.at, 'lookupAttempts', run.attempts);
    for (const [map, calls] of Object.entries(run.calls)) for (const [how, n] of Object.entries(calls)) add(run.at, `mapCalls.${map}.${how}`, n);
  }
  if (manuals.length) add(manuals[0].at, 'correctedVisits');
  for (const fact of manuals) add(fact.at, 'corrections');

  // What happened at End trip on an exact pin.
  const [first] = attempts;
  if (first?.attempt && first.earlier === 0) {
    const isManual = first.type === 'manualExact';
    for (const name of ['firstEndChecks', ...(first.isRefused ? ['firstDistanceRefusals'] : [])]) {
      add(first.at, name);
      if (isManual) add(first.at, `${name}Manual`);
    }
    add(first.at, `firstEndDistance.${first.type}.${first.distance}`);
    add(first.at, `firstEndAccuracy.${first.type}.${first.accuracy}`);
  } else if (first || (arrivals.length && arrivals[0].type !== 'approximate')) {
    add((first ?? arrivals[0]).at, 'missingFirstEnd');
  }
  const refused = attempts.filter((attempt) => attempt.refusedAt !== null).sort((a, b) => a.refusedAt - b.refusedAt);
  if (refused.length) add(refused[0].refusedAt, refused[0].type === 'manualExact' ? 'refusedVisitsManual' : 'refusedVisitsAutomatic');
  for (const attempt of refused) if (attempt.attempt) add(attempt.refusedAt, 'refusedTaps');
  for (const attempt of attempts) if (!attempt.attempt) add(attempt.at, 'endsWithoutId');

  if (arrivals.length) {
    const [{ at, type, distance, accuracy }] = arrivals;
    add(at, `arrivalDistance.${type}.${distance}`);
    add(at, `arrivalAccuracy.${type}.${accuracy}`);
  }
}

// ── Daily counts ──────────────────────────────────────────────────────────

const zeros = (names) => Object.fromEntries(Object.keys(names).map((name) => [name, 0]));
const perName = (names, inner) => Object.fromEntries(Object.keys(names).map((name) => [name, zeros(inner)]));
const { approximate, ...EXACT_TYPES } = TYPES;

/** Every number there is, at zero. It is also the list of what may leave the site: see checkDailyCounts. */
const noCounts = () => ({
  visits: 0, pending: 0, manualOnly: 0,
  automaticExact: 0, automaticApproximate: 0, automaticUnresolved: 0, automaticOutages: 0, mapsDisagreed: 0,
  lookups: 0, lookupAttempts: 0, corrections: 0, correctedVisits: 0,
  firstEndChecks: 0, firstDistanceRefusals: 0, firstEndChecksManual: 0, firstDistanceRefusalsManual: 0,
  refusedVisitsAutomatic: 0, refusedVisitsManual: 0, refusedTaps: 0,
  missingAutomatic: 0, missingFirstEnd: 0, endsWithoutId: 0, truncatedVisits: 0,
  mapCalls: perName(MAPS, CALLS),
  firstEndDistance: perName(EXACT_TYPES, BANDS), firstEndAccuracy: perName(EXACT_TYPES, BANDS),
  arrivalDistance: perName(TYPES, BANDS), arrivalAccuracy: perName(TYPES, BANDS)
});

/**
 * Daily counts of the visits (reduceVisit) for the `days` UTC days up to and
 * including `until`, oldest first: noCounts, with `daysAgo` and no date. The
 * caller leaves out facts from after `until`. O(facts).
 */
export function aggregateVisits(visits, { until, days = WINDOW_DAYS }) {
  const today = Math.floor(until / DAY_MS);
  const counts = Array.from({ length: days }, (_, i) => ({ daysAgo: days - 1 - i, ...noCounts() }));
  const add = (at, path, n = 1) => {
    const day = counts[days - 1 - (today - Math.floor(at / DAY_MS))];
    if (!day || at > until) return;
    const names = path.split('.');
    const last = names.pop();
    names.reduce((level, name) => level[name], day)[last] += n;
  };
  for (const visit of visits) countVisit(visit, add);
  return counts;
}

// ── The gate ──────────────────────────────────────────────────────────────

// More than any site counts in a day, and less than a six-digit PIN code, a
// time or most ids.
const MAX_COUNT = 99_999;

class NotAllowedError extends Error {
  /** `where` is a position this code chose, never something from the input. */
  constructor(where) {
    super(`Not allowed in daily counts: ${where}. Nothing was read from it.`);
    this.name = 'NotAllowedError';
  }
}

const isPlain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;

/** True when `value` has exactly the keys of `model` at every depth, and a count at the end of each. */
function fits(value, model) {
  if (typeof model === 'number') return isCount(value);
  if (!isPlain(value) || Reflect.ownKeys(value).length !== Object.keys(model).length) return false;
  return Object.keys(model).every((name) => Object.hasOwn(value, name) && fits(value[name], model[name]));
}

const sum = (counts) => Object.values(counts).reduce((total, n) => total + n, 0);

/** Counts that cannot all be true did not come from aggregateVisits. */
function addsUp(day) {
  const firstManual = day.firstEndChecksManual;
  return day.automaticOutages <= day.automaticUnresolved &&
    day.correctedVisits <= day.corrections &&
    firstManual <= day.firstEndChecks &&
    day.firstDistanceRefusalsManual <= firstManual &&
    day.firstDistanceRefusals - day.firstDistanceRefusalsManual <= day.firstEndChecks - firstManual &&
    day.firstDistanceRefusalsManual <= day.firstDistanceRefusals &&
    [day.firstEndDistance, day.firstEndAccuracy].every((table) => sum(table.manualExact) === firstManual && sum(table.automaticExact) === day.firstEndChecks - firstManual) &&
    Object.keys(TYPES).every((type) => sum(day.arrivalDistance[type]) === sum(day.arrivalAccuracy[type]));
}

/**
 * Throws unless `days` is a list of daily counts and nothing else: only known
 * names, only whole numbers a day can have, that agree with each other. So no
 * address, key, id, date or coordinate gets through, under whatever name. The
 * error does not repeat what it found.
 */
export function checkDailyCounts(days) {
  if (!Array.isArray(days) || !days.length || days.length > WINDOW_DAYS) throw new NotAllowedError(`it must be a list of 1 to ${WINDOW_DAYS} days`);
  const model = { daysAgo: 0, ...noCounts() };
  days.forEach((day, i) => {
    if (!fits(day, model) || day.daysAgo >= WINDOW_DAYS) throw new NotAllowedError(`entry ${i + 1} has something else than the known counts`);
    if (!addsUp(day)) throw new NotAllowedError(`entry ${i + 1} has counts that contradict each other`);
  });
  if (new Set(days.map((day) => day.daysAgo)).size !== days.length) throw new NotAllowedError('a day is in it twice');
}

const added = (a, b) => Object.fromEntries(Object.keys(a).map((name) => [name, typeof a[name] === 'number' ? a[name] + b[name] : added(a[name], b[name])]));

/** The days added up. */
export function totalsOf(days) {
  checkDailyCounts(days);
  return days.reduce(added, noCounts());
}

// ── The report ────────────────────────────────────────────────────────────

const rate = (part, whole) => (whole ? `${part} of ${whole} visits (${Math.round((part / whole) * 1000) / 10}%)` : 'unavailable (no visits to divide by)');

/** One table: a line per band, a column per type of pin. */
function table(title, counts) {
  const types = Object.keys(counts);
  const lines = Object.keys(BANDS).map((band) => `    ${BAND_LABELS[band].padEnd(18)}${types.map((type) => String(counts[type][band]).padStart(TYPES[type].length + 2)).join('')}`);
  return [`  ${title}`, `    ${''.padEnd(18)}${types.map((type) => `  ${TYPES[type]}`).join('')}`, ...lines];
}

/** The daily counts as text for the people who run Field Trip. Throws as checkDailyCounts. */
export function renderReport(days) {
  const n = totalsOf(days);
  const settled = n.automaticExact + n.automaticApproximate + n.automaticUnresolved;
  const automaticFirst = n.firstEndChecks - n.firstEndChecksManual;
  return [
    'Field Trip pin reliability · internal',
    `Rolling window: ${days.length} of ${WINDOW_DAYS} days, UTC. ${n.visits} visits came under the two-map check in it.`,
    'Each visit counts once per line, on the day of what is counted, so lines can be about different visits.',
    '',
    'Automatic result',
    `  Automatic exact coverage: ${rate(n.automaticExact, settled)}`,
    `  Approximate: ${n.automaticApproximate}`,
    `  Unresolved: ${n.automaticUnresolved}, of them by a map outage: ${n.automaticOutages}`,
    `  Not settled, still being checked: ${n.pending}`,
    `  No automatic result, only a person: ${n.manualOnly}`,
    `  Maps disagreed: ${n.mapsDisagreed}`,
    '',
    'End trip on exact pins',
    `  First End trip refused for distance: ${rate(n.firstDistanceRefusals, n.firstEndChecks)}`,
    `    automatic pins: ${rate(n.firstDistanceRefusals - n.firstDistanceRefusalsManual, automaticFirst)}`,
    `    manual pins: ${rate(n.firstDistanceRefusalsManual, n.firstEndChecksManual)}`,
    `  Visits with at least one refusal for distance: ${n.refusedVisitsAutomatic} automatic, ${n.refusedVisitsManual} manual (${n.refusedTaps} taps)`,
    '  A refusal can be an early tap or a weak reading. It is a reason to look, never proof of a wrong pin or of what a technician did.',
    ...table('Distance at the first End trip, refused ones included', n.firstEndDistance),
    ...table('GPS accuracy of that reading', n.firstEndAccuracy),
    '',
    'Recorded arrivals',
    '  Exact pins only let arrivals within 50 m through, so theirs say little by themselves.',
    ...table('Distance from the pin', n.arrivalDistance),
    ...table('GPS accuracy', n.arrivalAccuracy),
    '',
    'Corrections by a person',
    `  Corrections: ${n.corrections} on ${n.correctedVisits} visits`,
    '',
    'Map requests (requests, not visits)',
    `  ${n.lookups} look-ups, ${n.lookupAttempts} attempts`,
    ...Object.entries(MAPS).map(([map, name]) => `  ${name}: ${Object.entries(CALLS).map(([how, label]) => `${n.mapCalls[map][how]} ${label}`).join(', ')}`),
    '',
    'Missing evidence (in no rate above)',
    `  Visits whose automatic result is not known: ${n.missingAutomatic}`,
    `  Visits whose first End trip is not known: ${n.missingFirstEnd}`,
    `  End trip taps without an id: ${n.endsWithoutId}`,
    `  Visits with more happening than is kept: ${n.truncatedVisits}`
  ].join('\n');
}
