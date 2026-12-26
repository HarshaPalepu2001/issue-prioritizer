// The background lookup of a visit's address: a Forge async consumer
// (manifest.yml, queue pin-lookup) that takes a run's attempts one after the
// other, asks the maps and hands the decision on. It goes back to the queue
// only to wait out a pause: a technician is waiting too. What to ask, and when
// to stop, is in lib/pin-run.js; the record is in src/visit-destination.js.
//
// An event holds ids only: { issueId, revision, runId }. Forge delivers it at
// least once, and again after a crash or a timeout, so nothing depends on an
// event coming once: every call to a map is stored as spent before it is
// sent. A run makes six at most however often its events arrive.
//
// Cost of one event: 4 storage calls, then for each attempt at most one call
// to each map and 4 storage calls (4 more when the country is not known at
// first); one more event when a map asks for a pause, and at the end the
// publication (src/visit-destination.js). An event for a run that is over or
// an address that has changed: 3 storage calls. One for a decision nobody
// finished publishing: those 3 and the publication, no map call.

import { randomUUID } from 'node:crypto';
import { InvocationError, InvocationErrorCode } from '@forge/events';
import { kvs } from '@forge/kvs';
import { lookupProvider } from './pin-providers.js';
import { enqueueLookup, PinBusyError, pinKey, pinRolloutIsOn, publishDestination, readPinRecord, WORKER_LOCK_WAIT_MS, withPinLock } from './visit-destination.js';
import { claimable, LIMITS, nextStep, recordAnswers, requeued, reserve, spendLost } from './lib/pin-run.js';
import { withRequestBudget } from './lib/request.js';
import { isUnfinished } from './lib/pin-publish.js';
import { failureLabel } from './lib/safe-error.js';

// Under the function's 120 s (manifest.yml pin-lookup-fn), with room for the
// last storage calls, and over the slowest run without a pause: three 18 s
// Geoapify answers and 10 s of Ola.
const WORK_BUDGET_MS = 90_000;

/**
 * Take a run's attempts until it is decided or has to pause, and publish the
 * decision; or publish one that was left unpublished. Does nothing for a run
 * that is over, not due yet, or not the visit's current one. Throws when
 * storage or the queue fails, or another worker has the run: the event may be
 * delivered again.
 * `lookup` and `publish` are there for tests.
 */
export async function runPinAttempt({ issueId, revision, runId }, { lookup = lookupProvider, publish = publishDestination } = {}) {
  if (!pinRolloutIsOn()) return;
  const token = randomUUID();
  const holdsLease = (run) => run.status === 'running' && run.lease.token === token;

  /** Change the run as its only writer; `change` returns { run, step }, or null to leave it. */
  const update = (change) => withPinLock(issueId, async () => {
    const record = await readPinRecord(issueId);
    if (record?.policy !== 'v2' || record.revision !== revision || record.run.id !== runId) return null;
    const visit = { address: record.address, spaceCountry: record.spaceCountry };
    if (isUnfinished(record)) return { kind: 'settle' };
    const changed = change(record.run, visit);
    if (changed?.run) await kvs.set(pinKey(issueId), { ...record, run: changed.run });
    return changed?.step ?? null;
  }, { waitMs: WORKER_LOCK_WAIT_MS });

  const lease = () => ({ token, until: Date.now() + LIMITS.leaseMs });
  const claim = (run, visit) => {
    const answer = claimable(run, Date.now());
    if (answer === 'leased') throw new PinBusyError(run.lease.until - Date.now());
    if (answer !== 'yes') return null;
    const mine = spendLost(run);
    const step = nextStep({ ...visit, run: mine });
    return step.kind === 'settle' ? { step } : { step, run: reserve(mine, step, lease()) };
  };
  const checkpoint = (asked, outcomes) => (run, visit) => {
    if (!holdsLease(run)) return null;
    const known = recordAnswers(run, asked, outcomes, { ...visit, now: Date.now() });
    const step = nextStep({ ...visit, run: known });
    // Free for the next event at once, should publishing fail: the answers are kept.
    if (step.kind === 'settle') return { step, run: requeued(known, Date.now()) };
    if (step.attempt === asked.attempt || known.dueAt <= Date.now()) return { step, run: reserve(known, step, lease()) };
    return { step: { kind: 'later', dueAt: known.dueAt }, run: requeued(known, known.dueAt) };
  };

  let step = await update(claim);
  while (step?.kind === 'ask') {
    const { maps, text, country } = step;
    const answers = await Promise.all(maps.map((map) => lookup(map, text, country)));
    step = await update(checkpoint(step, Object.fromEntries(maps.map((map, i) => [map, answers[i]]))));
  }
  if (step?.kind === 'later') await enqueueLookup({ issueId, revision, runId }, step.dueAt - Date.now());
  if (step?.kind === 'settle') await publish({ issueId, revision, runId, decision: step.decision });
}

// How often Forge may deliver an event again after a failure here. After
// that the next read of the visit sends a new one.
const MAX_REDELIVERIES = 3;
const REDELIVER_AFTER_MS = 30_000;

const isId = (value) => typeof value === 'string' && value !== '';

/** The consumer. A failure asks Forge for the event again, a few times, and never says what was looked up. */
export async function pinLookup(event) {
  const { issueId, revision, runId } = event?.body ?? {};
  if (![issueId, revision, runId].every(isId)) {
    console.error('A pin lookup event without its ids was ignored.');
    return undefined;
  }
  try {
    await withRequestBudget(() => runPinAttempt({ issueId, revision, runId }), { timeoutMs: WORK_BUDGET_MS });
    return undefined;
  } catch (error) {
    console.error(`The address lookup of visit ${issueId} did not finish:`, failureLabel(error));
    if ((event.retryContext?.retryCount ?? 0) >= MAX_REDELIVERIES) return undefined;
    const waitMs = Math.max(REDELIVER_AFTER_MS, error instanceof PinBusyError ? error.retryAfterMs : 0);
    return new InvocationError({ retryAfter: Math.ceil(waitMs / 1000), retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
  }
}
