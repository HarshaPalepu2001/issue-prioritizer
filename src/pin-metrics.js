// The numbers on how reliable the two-map check is, kept inside this
// installation (lib/pin-metrics.js has what they are). Nothing here is shown,
// logged or sent: no page, resolver, trigger or action reads it. It stays so
// until Harsha approves a way to report it.
//
// Storage keys, both with a TTL and only for visits under the new rules:
//   pinfact:<issueId>:<kind>:<id>  one fact, 90 days, at most 40 per visit
//   pindays                        { schema, builtAt, days }, 45 days: the
//                                  last 30 days counted, replaced as a whole
//
// Every fact has a key of its own that is written once and never again, so
// two writers of one visit cannot lose each other's fact, and one that is
// sent twice stays one. No lock is needed and none is taken.
//
// Cost of noteFacts: one storage query and one write per fact not yet there;
// one write alone for a visit's first look-up. None while the rollout is off,
// for older visits, or when there is nothing to note.

import { kvs, WhereConditions } from '@forge/kvs';
import { pinRollout } from './config.js';
import { isActivated } from './lib/visit-destination.js';
import { aggregateVisits, factId, MAX_FACTS_PER_VISIT, reduceVisit } from './lib/pin-metrics.js';
import { failureLabel } from './lib/safe-error.js';

const PREFIX = 'pinfact:';
// Three windows: a visit is often booked weeks before its End trip.
const FACT_TTL = { value: 90, unit: 'DAYS' };
const DAYS_KEY = 'pindays';
const DAYS_TTL = { value: 45, unit: 'DAYS' };

// The most a caller can wait for its facts. Forge stops a call at 25 s and
// Jira may have used 22 of them (lib/request.js).
const MOST_MS = 1000;

const isTaken = (error) => error?.responseDetails?.status === 409 || /exist|conflict/i.test(String(error?.code || ''));

async function save(issueId, factsOf) {
  const facts = factsOf();
  if (!facts.length) return;
  const prefix = `${PREFIX}${issueId}:`;
  const keyOf = (fact) => `${prefix}${factId(fact)}`;
  let missing = facts;
  // A visit has one 'opened'; the others come as often as people act.
  if (facts.some((fact) => fact.kind !== 'opened')) {
    const { results } = await kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(MAX_FACTS_PER_VISIT).getMany();
    const known = new Set(results.map(({ key }) => key));
    missing = facts.filter((fact) => !known.has(keyOf(fact))).slice(0, MAX_FACTS_PER_VISIT - known.size);
  }
  await Promise.all(missing.map(async (fact) => {
    try {
      await kvs.set(keyOf(fact), fact, { keyPolicy: 'FAIL_IF_EXISTS', ttl: FACT_TTL });
    } catch (error) {
      if (!isTaken(error)) throw error;
    }
  }));
}

/**
 * Keep the facts `factsOf()` makes about one visit under the new rules. Never
 * throws, whatever fails, and is done within a second, saved or not, so a
 * trip or a look-up can start it beside its own work and wait for it last,
 * when it holds no lock. A write that is slower may still arrive, which does
 * no harm.
 */
export async function noteFacts(issueId, factsOf) {
  if (!isActivated(pinRollout())) return;
  let timer;
  const tooLong = new Promise((resolve) => { timer = setTimeout(resolve, MOST_MS, 'TOO_SLOW'); });
  const problem = await Promise.race([save(issueId, factsOf).then(() => null, failureLabel), tooLong]);
  clearTimeout(timer);
  if (problem) console.warn('Keeping a pin metric failed:', problem);
}

/**
 * Count the last 30 days anew from the facts and store them. Returns the
 * days, or null when the rollout is off or storage failed: then the ones
 * stored before stay. Nothing calls it yet: it is what a daily trigger would
 * run (docs/project/reference.md).
 *
 * Cost: one storage query per 100 facts of the last 90 days (a visit has
 * about four), and one write.
 */
export async function rebuildDailyCounts({ now = Date.now() } = {}) {
  if (!isActivated(pinRollout())) return null;
  try {
    const visits = new Map();
    let cursor;
    do {
      let query = kvs.query().where('key', WhereConditions.beginsWith(PREFIX)).limit(100);
      if (cursor) query = query.cursor(cursor);
      const page = await query.getMany();
      for (const { key, value } of page.results) {
        const [, issueId] = key.split(':');
        if (value.at <= now) visits.set(issueId, reduceVisit(visits.get(issueId), value));
      }
      cursor = page.nextCursor;
    } while (cursor);
    const days = aggregateVisits(visits.values(), { until: now });
    await kvs.set(DAYS_KEY, { schema: 1, builtAt: now, days }, { ttl: DAYS_TTL });
    return days;
  } catch (error) {
    console.error('Counting the pin metrics failed:', failureLabel(error));
    return null;
  }
}
