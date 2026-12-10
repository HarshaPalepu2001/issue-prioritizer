// "Let Rovo decide" runs (docs/superpowers/specs/2026-12-09-rovo-decides-widget-design.md).
// One click of the widget's button is one run, owned by the manager who
// clicked it. The run keeps the brief Rovo was given and the picks it handed
// back, in Forge KVS only (never in Jira), for an hour. Each accepted pick is
// pushed to that manager's widget with Forge Realtime.
//
// KVS keys (TTL 60 minutes):
//   rovorun:<runId>                 { owner, spaceId, visitKey, createdAt, brief }
//                                   (visitKey null for a whole-space run)
//   rovorun:<runId>:<visitKey>      { revision, at, picks }   one per visit, so
//                                   picks handed back at the same time never
//                                   overwrite each other, and replacements bump
//                                   a per-visit revision
//   rovorun-latest:<accountId>      runId           the manager's latest run,
//                                   so a reloaded widget picks it up again
//   rovorun-latest:<accountId>:<visitKey>
//                                   runId           the latest run for one visit,
//                                   from the Field Trip panel on that visit; kept
//                                   apart so it never replaces the widget's run
//
// Realtime events on the owner's channel:
//   { runId, visits: [{ key, noneAvailable }] }          Rovo has read the brief
//   { runId, visitKey, picks, revision, at }             one visit's accepted picks

import { randomBytes } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { publishGlobal, signRealtimeToken } from '@forge/realtime';
import { runVisits } from './lib/rovo-decide.js';

export const RUN_ID = /^r-[a-z0-9]{12}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const TTL = { ttl: { value: 60, unit: 'MINUTES' } };
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export const RUN_REFUSAL = "This run isn't yours or has expired. Click Let Rovo decide again.";

/** A new run id: r- and 12 random lowercase letters or digits. */
export function newRunId() {
  return `r-${[...randomBytes(12)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('')}`;
}

/** True when `run` exists and belongs to `accountId`. */
export function ownsRun(run, accountId) {
  return Boolean(run && accountId && run.owner === accountId);
}

/** The manager's own Realtime channel (characters Forge may refuse become '-'). */
export function channelFor(accountId) {
  return `fieldtrip-rovo-${String(accountId).replace(/[^A-Za-z0-9-]/g, '-')}`;
}

const runKey = (runId) => `rovorun:${runId}`;
export const latestRunKey = (accountId, visitKey = null) =>
  visitKey ? `rovorun-latest:${accountId}:${visitKey}` : `rovorun-latest:${accountId}`;
const picksKey = (runId, visitKey) => `rovorun:${runId}:${visitKey}`;

/** A new run for one space, or for one visit of it (`visitKey`, from the Field Trip panel). */
export async function createRun({ accountId, spaceId, visitKey = null }) {
  if (visitKey !== null && !ISSUE_KEY.test(visitKey)) throw new Error('Unexpected visit key.');
  const runId = newRunId();
  await kvs.set(
    runKey(runId),
    { owner: accountId, spaceId: String(spaceId), visitKey, createdAt: new Date().toISOString(), brief: null },
    TTL
  );
  await kvs.set(latestRunKey(accountId, visitKey), runId, TTL);
  return { runId };
}

/** The manager's latest run (for one visit when `visitKey` is given) that is still kept: { runId, run } or null. */
export async function latestRun(accountId, visitKey = null) {
  if (!accountId) return null;
  if (visitKey !== null && !ISSUE_KEY.test(visitKey)) return null;
  const runId = await kvs.get(latestRunKey(accountId, visitKey));
  const run = await getRun(runId, accountId);
  return run ? { runId, run } : null;
}

/** The run, or null when it is missing, expired or someone else's. */
export async function getRun(runId, accountId) {
  if (!RUN_ID.test(String(runId ?? ''))) return null;
  const run = await kvs.get(runKey(runId));
  return ownsRun(run, accountId) ? run : null;
}

/** Keep the brief Rovo was given and tell the owner's widget which visits the run covers. */
export async function saveBrief(runId, run, brief) {
  await kvs.set(runKey(runId), { ...run, brief, briefAt: new Date().toISOString() }, TTL);
  await push(run.owner, { runId, visits: runVisits(brief) });
}

/** Push an event to the owner's widget. Failures are logged only: the widget reads the run back. */
async function push(owner, payload) {
  const channel = channelFor(owner);
  const { token, errors } = await signRealtimeToken(channel, { accountId: owner }, ['publish']);
  if (!token) {
    console.warn('Realtime token failed:', errors);
    return;
  }
  const result = await publishGlobal(channel, payload, { token });
  if (result.errors) console.warn('Realtime publish failed:', result.errors);
}

const defaultPicksDeps = { store: kvs, push, now: () => Date.now() };

/**
 * Keep one visit's accepted picks with a monotonic per-visit revision and
 * timestamp, then push them to the run owner's widget.
 * Passing `deps` lets unit tests verify versioning without Forge KVS/Realtime.
 */
export async function savePicks(runId, owner, visitKey, picks, deps = defaultPicksDeps) {
  if (!ISSUE_KEY.test(visitKey)) throw new Error('Unexpected visit key.');
  const store = deps.store || kvs;
  const notify = deps.push || push;
  const nowMs = (deps.now || Date.now)();

  const key = picksKey(runId, visitKey);
  const existing = await store.get(key);
  const revision = (Number.isFinite(existing?.revision) ? existing.revision : 0) + 1;
  // Ensure `at` strictly advances even if a replacement lands in the same ms.
  const prevMs = Date.parse(existing?.at || '');
  const at = new Date(Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs).toISOString();

  await store.set(key, { revision, at, picks }, TTL);
  await notify(owner, { runId, visitKey, picks, revision, at });
  return { revision, at };
}

/**
 * Every visit's saved picks and per-visit version metadata for a run:
 *   { picks: { [visitKey]: picks[] }, revisions: { [visitKey]: { revision, at } } }
 */
export async function readPicks(runId, run, store = kvs) {
  const keys = (run?.brief?.visits || []).map((visit) => visit.key);
  const rows = await Promise.all(
    keys.map(async (key) => {
      const entry = await store.get(picksKey(runId, key));
      if (!entry?.picks) return null;
      return {
        key,
        picks: entry.picks,
        version: {
          revision: Number.isFinite(entry.revision) ? entry.revision : 0,
          at: entry.at || null
        }
      };
    })
  );

  const picks = {};
  const revisions = {};
  for (const row of rows) {
    if (!row) continue;
    picks[row.key] = row.picks;
    revisions[row.key] = row.version;
  }
  return { picks, revisions };
}

/** A subscribe-only token for the manager's own channel. */
export async function subscribeToken(accountId) {
  const channel = channelFor(accountId);
  const { token, expiresAt, errors } = await signRealtimeToken(channel, { accountId }, ['subscribe']);
  if (!token) throw new Error(`Field Trip could not open live updates (${JSON.stringify(errors)}).`);
  return { channel, token, expiresAt };
}
