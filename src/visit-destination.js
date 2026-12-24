// Where each field visit is, under the two-map address check: one record per
// visit in Forge storage, the lookups that fill it (src/pin-worker.js), and
// keeping Jira's Site Coordinates in step with it. The rules are in
// lib/visit-destination.js, lib/pin-run.js and lib/pin-publish.js.
//
// Storage keys, by the issue's id, so a new issue key changes nothing:
//   pin:<issueId>      the visit's record, no TTL
//     { schema, issueId, policy: 'legacy' }   on the older lookup, for good
//     { schema, issueId, policy: 'v2' }       no address looked up yet
//     { schema, issueId, policy: 'v2', address, addressField, revision,
//       revisedAt, editId, spaceCountry,      the address, and the edit it is from
//       state, source, point, reason, apartM, the decision ('pending' until then)
//       published,                            false: nobody may travel on it
//       automatic, manual, hold, rejected, putBacks, seen, retryAt, closed,
//                                             lib/pin-publish.js
//       run }                                 lib/pin-run.js
//   pinlock:<issueId>  { token, expiresAt }, 60 s: one writer at a time
//
// A pin becomes usable in this order, each step only after the one before:
// stored unpublished, written to Jira (if the field differs), read back,
// stored published. Whatever fails, the visit stays blocked, and the next
// event or read carries on from the record without asking a map again. No
// step runs once the trip has started.
//
// Nothing here runs while the rollout is off (src/config.js pinRollout): no
// storage, Jira or queue call, for any visit.
//
// Cost per visit, once the rollout is on:
//   any later read                      1 storage read
//   first sight of an older visit       1 storage read and 1 write
//   first sight, or an edited address   1 Jira read, 5 storage calls, 1 event
//   a creation time missing             1 Jira read more, for older visits
//   an overdue run or publication       4 storage calls more, 1 event
//   Site Coordinates not as expected,   1 Jira read, 3 storage calls more
//     or an event says it was
//   an address event, or a card, a      1 Jira read more; 1 more and 3
//     Navigate or a Start trip that       storage calls when its history has
//     was behind (`verify`)               a change nobody has judged
// Publishing: 1 Jira read, and 1 write with 1 read after it when the field
// differs; 4 storage calls, 5 with the write; then the job list's refresh
// (src/jobs.js refreshJob). A native Jira edit needs no permissions call.
// An address edit that leaves an old automatic pin in the field costs
// 1 Jira write and 1 read more. Missing field history costs 1 Jira read
// more per 100 (src/jira.js readVisitPin). Each new address and each change
// of a pin also leaves its facts for the reliability numbers, beside other
// work and after the lock: 1 or 2 storage calls, a second at most
// (src/pin-metrics.js).

import { randomUUID } from 'node:crypto';
import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import { getAppAccountId } from './app-account.js';
import { pinRollout } from './config.js';
import { readVisitPin } from './jira.js';
import { refreshJob } from './jobs.js';
import { noteFacts } from './pin-metrics.js';
import { viewerPinRights, writePinAsViewer } from './pin-permissions.js';
import { loadSpaces } from './settings.js';
import { updateVisitFields } from './visit-jira.js';
import { visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { pinIsOpen } from './lib/address-lock.js';
import { asksForAccess, withRequestBudget } from './lib/request.js';
import { failureLabel } from './lib/safe-error.js';
import { isFieldVisit, isOpenVisit } from './lib/tickets.js';
import { openedFact, pinFacts } from './lib/pin-metrics.js';
import { isStale, newRun, requeued, settledRun } from './lib/pin-run.js';
import {
  closed,
  confirmed,
  decided,
  fieldText,
  holdsPoint,
  inStep,
  isConfirmation,
  isLeftUnfinished,
  isOutOfStep,
  isUnfinished,
  judgeChange,
  lookingUp,
  MAX_PUT_BACKS,
  newChanges,
  onHold,
  readManualPoint,
  textOf,
  unfinished,
  unseenChanges,
  upToDate,
  withRejected
} from './lib/pin-publish.js';
import {
  admissionPolicy,
  blockedDestination,
  isActivated,
  isNewerEdit,
  reportedDestination,
  withDestination
} from './lib/visit-destination.js';

const RECORD_SCHEMA = 1;

export const pinKey = (issueId) => `pin:${issueId}`;
export const pinLockKey = (issueId) => `pinlock:${issueId}`;

/** True when this deployment has an activation instant. No I/O. */
export const pinRolloutIsOn = () => isActivated(pinRollout());

/** The visit's stored record as it is, or null when it has none. One storage read. */
export async function readPinRecord(issueId) {
  try {
    return (await kvs.get(pinKey(issueId))) ?? null;
  } catch {
    // Not storage's own words: they can repeat what was stored.
    throw Object.assign(new Error('The saved map pins could not be read.'), { name: 'PinStorageError', code: 'PIN_STORAGE' });
  }
}

// ── One writer at a time ──────────────────────────────────────────────────

// Longer than any work done under it. Never hold it across a map call.
const LOCK_MS = 60_000;
const LOCK_TTL = { value: LOCK_MS / 1000, unit: 'SECONDS' };
const LOCK_POLL_MS = 250;

export class PinBusyError extends Error {
  constructor(retryAfterMs = LOCK_POLL_MS) {
    super('This visit\'s address is being updated. Try again.');
    this.name = 'PinBusyError';
    this.code = 'PIN_BUSY';
    this.retryAfterMs = retryAfterMs;
  }
}

const isTaken = (error) => error?.responseDetails?.status === 409 || /exist|conflict/i.test(String(error?.code || ''));

/**
 * Take the lock, or null when someone has it. Forge may keep an expired key
 * for up to 48 hours, so the time inside it decides: an expired lock is
 * replaced, and since storage hands back what the write replaced, the second
 * of two who try that sees the first one's lock, puts it back and leaves.
 */
async function tryLock(key) {
  const mine = { token: randomUUID(), expiresAt: Date.now() + LOCK_MS };
  try {
    await kvs.set(key, mine, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return mine;
  } catch (error) {
    if (!isTaken(error)) throw error;
  }
  const isHeld = (lock) => lock?.expiresAt > Date.now();
  if (isHeld(await kvs.get(key))) return null;
  const replaced = (await kvs.set(key, mine, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS', ttl: LOCK_TTL }))?.value;
  if (!isHeld(replaced)) return mine;
  await kvs.set(key, replaced, { ttl: LOCK_TTL });
  return null;
}

/**
 * Run `work` as the only writer of one visit's pin. Everything that changes
 * the pin, from the lookup to Start trip, takes this lock. When it is taken,
 * waits up to `waitMs` (by default not at all), then throws PinBusyError.
 * `work` must end within 60 s: storage and Jira calls, never a map call.
 *
 * Cost: one storage write and one delete; two more calls when it is taken.
 */
export async function withPinLock(issueId, work, { waitMs = 0 } = {}) {
  const key = pinLockKey(issueId);
  const giveUpAt = Date.now() + waitMs;
  let lock = await tryLock(key);
  while (!lock) {
    if (Date.now() + LOCK_POLL_MS > giveUpAt) throw new PinBusyError();
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    lock = await tryLock(key);
  }
  try {
    return await work();
  } finally {
    // Once it has expired it may be someone else's.
    if (Date.now() < lock.expiresAt) {
      await kvs.delete(key).catch((error) => console.error(`Releasing the pin lock of visit ${issueId} failed:`, failureLabel(error)));
    }
  }
}

// ── The queue ─────────────────────────────────────────────────────────────

// All of a site's lookups share this limit, so a hundred new visits at once
// do not use up their few calls on "too many requests".
const LOOKUPS_AT_ONCE = 5;

/**
 * Send one step of a run to the worker (manifest.yml consumer pin-lookup),
 * `delayMs` from now: at once when that has passed already, and 15 minutes at
 * most, because the queue refuses anything else. The event holds ids only.
 */
export async function enqueueLookup({ issueId, revision, runId }, delayMs = 0) {
  await new Queue({ key: 'pin-lookup' }).push({
    body: { issueId, revision, runId },
    delayInSeconds: Math.min(900, Math.max(0, Math.ceil(delayMs / 1000))),
    concurrency: { key: 'pin-lookup', limit: LOOKUPS_AT_ONCE }
  });
}

/** An event that cannot be sent now is sent by a later read, once the run is overdue. */
async function tryEnqueue({ issueId, revision, run }) {
  try {
    await enqueueLookup({ issueId, revision, runId: run.id });
  } catch (error) {
    console.error(`Queueing the address lookup of visit ${issueId} failed:`, failureLabel(error));
  }
}

const savePin = (record) => kvs.set(pinKey(record.issueId), record);

/** A run nobody works on any more, or a decision nobody finished publishing. */
const isOverdue = (record) => isStale(record.run, Date.now()) || isLeftUnfinished(record, Date.now());

/** Send an overdue record on its way again, once however many readers notice. Returns the record. */
async function revive(record) {
  const revived = await withPinLock(record.issueId, async () => {
    const current = await readPinRecord(record.issueId);
    if (current?.run?.id !== record.run.id || !isOverdue(current)) return null;
    const next = isUnfinished(current) ? unfinished(current, Date.now()) : { ...current, run: requeued(current.run, Date.now()) };
    await savePin(next);
    return next;
  });
  if (revived) await tryEnqueue(revived);
  return revived ?? record;
}

// ── Reading and starting lookups ──────────────────────────────────────────

/** Store which rules a visit is under. The first answer stays. Returns the record that counts. */
async function admit(issueId, policy) {
  const record = { schema: RECORD_SCHEMA, issueId, policy };
  try {
    await kvs.set(pinKey(issueId), record, { keyPolicy: 'FAIL_IF_EXISTS' });
    return record;
  } catch (error) {
    if (!isTaken(error)) throw error;
    return (await readPinRecord(issueId)) ?? record;
  }
}

/**
 * Replace the record with one for the address `visit` has (jira.js
 * readVisitPin) and queue its lookup, unless it already is for that edit or
 * a later one. Only automatic pins belong to an address. A Jira editor's
 * pin belongs to the visit until another person replaces or clears it.
 */
async function openRevision(issueId, visit, spaces) {
  const { record, isNew, replaced } = await withPinLock(issueId, async () => {
    const current = await readPinRecord(issueId);
    if (!visit.isOpen || current?.policy === 'legacy' || (current?.revision && !isNewerEdit(visit, current))) return { record: current };
    const { address, addressField, revision, revisedAt, editId, spaceCountry } = visit;
    let next = {
      schema: RECORD_SCHEMA, issueId, policy: 'v2',
      address, addressField, revision, revisedAt, editId, spaceCountry,
      ...lookingUp(newRun({ id: randomUUID(), address, spaceCountry, now: Date.now() })),
      seen: current?.seen ?? null,
      rejected: current?.rejected ?? []
    };
    if (current?.manual && current.point) {
      // Keep the original settled run and its evidence. No new map lookup
      // took place, so a changed address must not count as another lookup.
      next = confirmed({ ...next, run: current.run, automatic: current.automatic }, current.point, current.manual, Date.now());
    }
    await savePin(next);
    const opened = { isNew: true, replaced: current?.run };
    if (visit.coordinates === null && !next.manual) return { record: next, ...opened };
    try {
      return { record: await underLock(() => bringIntoStep(next, visit, spaces)), ...opened };
    } catch (error) {
      console.error(`Reconciling the pin of visit ${issueId} failed:`, failureLabel(error));
      return { record: (await readPinRecord(issueId)) ?? next, ...opened };
    }
  });
  if (!isNew) return record;
  const now = Date.now();
  // The calls of a lookup this address cut short were made all the same.
  const cutShort = () => (replaced && replaced.status !== 'settled' ? pinFacts({ run: settledRun(replaced, now) }) : []);
  await Promise.all([
    record.run.status !== 'settled' ? tryEnqueue(record) : null,
    noteFacts(issueId, () => [openedFact(now), ...cutShort(), ...pinFacts(record)])
  ]);
  return record;
}

/** Whether an address may still be looked up: before Start trip, and while the visit is open. */
function isBeforeTrip(ticket, spaces) {
  const space = visitSpaceFor(ticket.projectId, visitSpacesFrom(spaces));
  return pinIsOpen(ticket, space) && (isOpenVisit(ticket, spaces) || !ticket.address);
}

/** The policy of a field visit that has no record yet. */
const admission = (created) => admissionPolicy({ ...pinRollout(), created, configuredVisit: true });

/** Whether the record is for the address the ticket shows, as far as anyone can tell without asking Jira. */
const isUpToDate = (record, address, verify) => (record?.revision ? record.address === address && !verify : Boolean(record) && !address);

/**
 * Whether someone other than the app changed Site Coordinates since the
 * record last looked, going by Jira's history (`visit`: jira.js
 * readVisitPin), so also when the old value is back. changePin judges it.
 */
export async function isContested(record, visit) {
  const changes = unseenChanges(record, visit);
  if (!changes.length) return false;
  const appId = await getAppAccountId();
  return changes.some((change) => change.by !== appId);
}

/**
 * One visit's policy and destination, admitting it, starting its lookup and
 * looking into a Site Coordinates field that is not as expected, when
 * needed. `verify`: ask Jira even when address and pin read the same.
 * `written`: what an event says the field was set to, null when emptied.
 * `mayRead()` false: no Jira read now, a later call does it. Only a storage
 * failure while reading the record throws; any other failure blocks travel.
 */
async function resolvePin(ticket, spaces, { verify = false, written, mayRead = () => true } = {}) {
  const issueId = ticket.id ?? null;
  const blocked = blockedDestination(issueId, ticket.address);
  if (!issueId) return { policy: 'unknown', destination: blocked };

  let edit = null;
  const readEdit = async () => (edit ??= mayRead() ? await readVisitPin(issueId, spaces) : null);

  let record = await readPinRecord(issueId);
  let policy = record?.policy;
  try {
    policy ??= admission(ticket.created);
    if (policy === 'unknown') policy = admission((await readEdit())?.created);

    const canLookUp = policy === 'v2' && isBeforeTrip(ticket, spaces);
    if (!record && policy !== 'unknown' && !(canLookUp && ticket.address)) {
      record = await admit(issueId, policy);
      policy = record.policy;
    }
    // What the field was last heard to hold; nothing when it was only just cleared.
    let texts = [ticket.siteCoordinatesText, written];
    let isToBeJudged = false;
    if (canLookUp && !isUpToDate(record, ticket.address, verify)) {
      if (!(await readEdit())) return { policy, destination: blocked };
      texts = [edit.coordinates];
      if (!record?.revision || isNewerEdit(edit, record)) {
        if (!edit.isOpen) return { policy, destination: blocked };
        record = await openRevision(issueId, edit, spaces);
        texts = [];
      } else {
        isToBeJudged = await isContested(record, edit);
      }
      policy = record.policy;
    }
    const isUnknown = (text) => text !== undefined && isOutOfStep(record, text);
    if (policy !== 'v2') return { policy, destination: policy === 'legacy' ? null : blocked };
    if (record.revision && isOverdue(record)) {
      record = await revive(record);
    } else if (canLookUp && record.revision && (isToBeJudged || (record.address === ticket.address && texts.some(isUnknown)))) {
      // Someone changed the field, or this list is behind Jira: only Jira knows.
      if (!mayRead()) return { policy, destination: blocked };
      record = await changePin(issueId, (stored) => stored, { spaces, isRefreshed: false });
    }
    return { policy, destination: record.revision ? reportedDestination(record) : blocked };
  } catch (error) {
    // Busy: someone else is doing the same for this visit.
    if (!(error instanceof PinBusyError)) console.error(`Checking the address of ${ticket.key} failed:`, failureLabel(error));
    return { policy, destination: policy === 'legacy' ? null : blocked };
  }
}

/**
 * The destination of one field visit, starting its lookup when its address is
 * new or changed. Safe to call many times at once: there is one run per
 * revision. `ticket` is one from jira.js; `verify`: an event says the address
 * was edited, so ask Jira even if it reads the same as before; `written`: as
 * resolvePin.
 * Null for a visit on the older lookup, a plain job, and while the rollout
 * is off.
 */
export async function ensureLookup(ticket, { spaces, verify = false, written } = {}) {
  if (!pinRolloutIsOn() || !isFieldVisit(ticket, spaces)) return null;
  return (await resolvePin(ticket, spaces, { verify, written })).destination;
}

// Jira reads for new or edited visits per list. The rest say "checking" and
// have their turn on the next load; an issue event usually came first.
const READS_PER_LIST = 20;

/**
 * Tickets with `pinPolicy` ('v2', 'legacy' or 'unknown') on every field visit
 * and, on 'v2' and 'unknown' ones, the pin (lib/visit-destination.js
 * withDestination). Plain jobs stay as they are, and so does everything while
 * the rollout is off. A ticket that already has a policy is not read again,
 * so one request reads each visit once.
 */
export async function withDestinations(tickets, spaces, { verify = false, written } = {}) {
  if (!pinRolloutIsOn()) return tickets;
  // Without them a visit cannot be told from a plain job.
  if (!spaces) throw new Error('withDestinations needs the site\'s spaces.');
  let reads = READS_PER_LIST;
  const mayRead = () => reads-- > 0;
  return Promise.all(tickets.map(async (ticket) => {
    if (ticket.pinPolicy || !isFieldVisit(ticket, spaces)) return ticket;
    const { policy, destination } = await resolvePin(ticket, spaces, { verify, written, mayRead });
    return withDestination(ticket, policy, destination, { isUnderWay: !pinIsOpen(ticket, visitSpaceFor(ticket.projectId, visitSpacesFrom(spaces))) });
  }));
}

/** A new-rules record as a destination, sending an overdue run on its way again. */
async function currentDestination(record) {
  if (!record.revision || !isOverdue(record)) return reportedDestination(record);
  try {
    return reportedDestination(await revive(record));
  } catch (error) {
    if (!(error instanceof PinBusyError)) console.error(`Resuming the address lookup of visit ${record.issueId} failed:`, failureLabel(error));
    return reportedDestination(record);
  }
}

/**
 * A visit's destination by issue id: one storage read. 'pending' without a
 * point until its decision is published. Null when the visit is on the older
 * lookup or has no record yet, and while the rollout is off. It does not ask
 * Jira: whether the address is still the ticket's is the caller's check.
 */
export async function readDestination(issueId) {
  if (!pinRolloutIsOn()) return null;
  const record = await readPinRecord(issueId);
  return record?.policy === 'v2' ? currentDestination(record) : null;
}

/**
 * readDestination for code that has just read the field visit from Jira, with
 * its policy: { policy, destination, runId, record }. `created`, Jira's
 * creation time, decides for a visit nobody has looked at yet. `runId`: the
 * lookup it is from, for retryPinLookup. `record`: as stored, for
 * isContested only, or null. One storage read, nothing is stored; none while
 * the rollout is off.
 */
export async function readPin({ issueId, created }) {
  if (!pinRolloutIsOn()) return { policy: 'legacy', destination: null };
  const record = await readPinRecord(issueId);
  const policy = record?.policy ?? admission(created);
  if (policy === 'legacy') return { policy, destination: null };
  return { policy, destination: record ? await currentDestination(record) : blockedDestination(issueId), runId: record?.run?.id ?? null, record };
}

// ── Keeping Jira in step ──────────────────────────────────────────────────

/** Why someone may not set a pin or ask for a lookup; the message is for them. */
export class PinRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = 'PinRefusal';
    this.code = 'PIN_REFUSED';
  }
}

/** Jira moved while the pin was being written. The record says it is unpublished, so it is tried again. */
class PinUnsettledError extends Error {
  constructor() {
    super('The visit changed while its pin was being saved.');
    this.name = 'PinUnsettledError';
    this.code = 'PIN_UNSETTLED';
  }
}

// Jira calls made under the lock end before the lock does.
const UNDER_LOCK_MS = 45_000;
const underLock = (work) => withRequestBudget(work, { timeoutMs: UNDER_LOCK_MS });

const writeAsApp = (visit, text) => updateVisitFields(visit.issueId, { [visit.siteField]: text });

// Jira already checked edit permission for each direct user edit. Only
// dispatch operations (such as Retry) require assignment permission.
function judge(record, others) {
  const refused = [];
  for (const change of others) {
    if (isConfirmation(record, change)) break;
    if (change.editor === 'person' && !fieldText(change.to)) {
      // A clear supersedes even an edit whose event has not arrived yet.
      if (record.manual) return { refused, cleared: true };
      if (record.point) refused.push({ change, why: 'not-a-point' });
      break;
    }
    const { answer, why } = judgeChange(change);
    if (answer === 'yes') return { refused, accepted: change };
    const isSame = holdsPoint(change.to, record.point);
    // They typed the pin the visit has anyway: it stays what it is.
    if (answer === 'unknown') return isSame ? { refused } : { refused, uncertain: change };
    if (!isSame) refused.push({ change, why });
  }
  return { refused };
}

// Rounds of write and check: a second change may come in between.
const ROUNDS = 3;

/**
 * Bring Jira's Site Coordinates and the record to `target`, a record with
 * the pin it should have (none while it is looked up), and store it. `visit`
 * is Jira as just read (jira.js readVisitPin). Someone's change the app has
 * not judged comes first: a verified correction replaces the target, a
 * refused one is undone, and one nobody can vouch for stops everything until
 * a person confirms the pin. Call it under the lock. Returns the record as
 * stored; throws when Jira cannot be read, asked, written or made to agree,
 * with the visit blocked until a later try.
 */
async function bringIntoStep(target, visit, spaces, { stored = null, write = writeAsApp } = {}) {
  let record = target;
  let now = visit;
  for (let round = 0; round < ROUNDS; round++) {
    const changes = newChanges(record, now);
    const appId = changes.length ? await getAppAccountId() : null;
    const others = changes.filter((change) => change.by !== appId);

    if (!others.length && holdsPoint(now.coordinates, record.point)) {
      if (record === stored && !record.hold && (record.published || !isUnfinished(record))) return record;
      const done = inStep(record, now);
      await savePin(done);
      return done;
    }
    // From here on nobody travels, whatever happens to this call.
    if (round === 0) {
      // A cached panel may lose its reply. Until Jira records the user's
      // edit, recovery must reconcile the previous pin, never submit the
      // user's proposed coordinates as the app.
      const recoverable = write === writeAsPerson ? stored : record;
      await savePin(unfinished(recoverable, Date.now()));
    }
    // The history must explain the value, or it says nothing about whose it is.
    if (changes.length && fieldText(changes[0].to) !== now.coordinates) throw new PinUnsettledError();

    const { refused, accepted, uncertain, cleared } = judge(record, others);
    if (refused.length) {
      record = withRejected(record, refused);
      for (const { change, why } of refused) console.warn('A change of Site Coordinates was not accepted', { issueId: record.issueId, changeId: change.editId, why });
    }
    if (cleared) {
      const { address, spaceCountry, run } = record;
      const fresh = newRun({ id: randomUUID(), number: run.number + 1, address, spaceCountry, now: Date.now() });
      record = upToDate({ ...record, ...lookingUp(fresh) }, now);
    }
    if (accepted) {
      record = confirmed(record, readManualPoint(accepted.to), { by: accepted.by, at: accepted.revisedAt, changeId: String(accepted.editId) }, Date.now());
    }
    if (uncertain) {
      // Written over before it was seen: put it back for whoever decides.
      const isOverwritten = changes[0].by === appId;
      if (isOverwritten) await writeAsApp(now, fieldText(uncertain.to));
      record = onHold(record, { why: 'edit-unverified', change: uncertain, value: isOverwritten ? uncertain.to : now.coordinates, visit: now });
      await savePin(record);
      return record;
    }
    if (!holdsPoint(now.coordinates, record.point)) {
      if (refused.length) {
        if (record.putBacks >= MAX_PUT_BACKS) {
          record = onHold(record, { why: 'edit-conflict', change: refused[0].change, value: now.coordinates, visit: now });
          await savePin(record);
          return record;
        }
        record = { ...record, putBacks: record.putBacks + 1 };
      }
      record = upToDate(record, now);
      // Later rounds undo what came in between: that is the app's doing.
      await (round === 0 ? write : writeAsApp)(now, textOf(record.point));
      now = await readVisitPin(record.issueId, spaces);
      if (!now?.isOpen || now.revision !== record.revision) throw new PinUnsettledError();
    } else {
      record = upToDate(record, now);
    }
  }
  throw new PinUnsettledError();
}

/** The job list after a change of the pin. It is a copy: a failure here is repaired by the next event. */
async function refreshCopies(issueKey, spaces) {
  try {
    await refreshJob(issueKey, spaces);
  } catch (error) {
    console.error(`Updating the job list after the pin of ${issueKey} changed failed:`, failureLabel(error));
  }
}

/**
 * Change a visit's pin as its only writer, against Jira as it is now.
 *   choose(record)     the record with the pin it should have, the same one
 *                      to only check it against Jira, or null to leave it.
 *                      It may throw a PinRefusal
 *   whenStarted(record) what to store when the trip has started, or null
 *   waitMs             how long to wait for another writer
 *   write              how Jira's field is written (as the app)
 *   isDeliberate       a person decided now: earlier changes are settled by it
 *   isRefreshed        false: the caller updates the job list itself
 * An address edited meanwhile gets its own lookup, and its record is
 * returned: compare `revision`. Returns the record that counts now.
 */
async function changePin(issueId, choose, { spaces: given, whenStarted = () => null, waitMs = 0, write, isDeliberate = false, isRefreshed = true } = {}) {
  const spaces = given ?? (await loadSpaces());
  const { stored, record, visit, isMoved } = await withPinLock(issueId, () => underLock(async () => {
    const before = await readPinRecord(issueId);
    const target = before?.policy === 'v2' && before.revision ? choose(before) : null;
    const now = target ? await readVisitPin(issueId, spaces) : null;
    if (!now) return { stored: before, record: before };

    if (!now.isOpen) {
      const last = whenStarted(target);
      if (last) await savePin(last);
      return { stored: before, record: last ?? before };
    }
    if (now.revision !== before.revision) {
      if (!isNewerEdit(now, before)) throw new PinUnsettledError();
      return { stored: before, record: before, visit: now, isMoved: true };
    }
    const settled = isDeliberate ? upToDate(target, now) : target;
    try {
      return { stored: before, record: await bringIntoStep(settled, now, spaces, { stored: before, write }), visit: now };
    } catch (error) {
      // A no from Jira, or Forge asking the person for access first, before
      // anything moved: as if it had not been asked.
      if (error instanceof PinRefusal || asksForAccess(error)) await savePin(before);
      throw error;
    }
  }), { waitMs });

  const latest = isMoved ? await openRevision(issueId, visit, spaces) : record;
  if (latest === stored) return latest;
  await Promise.all([
    !isMoved && stored?.manual && latest.run.status === 'queued' ? tryEnqueue(latest) : null,
    isRefreshed && visit ? refreshCopies(visit.key, spaces) : null,
    isMoved ? null : noteFacts(issueId, () => pinFacts(latest))
  ]);
  return latest;
}

// How long the worker waits for a page or an event to finish with the record.
export const WORKER_LOCK_WAIT_MS = 10_000;
// A person is waiting for these, within 22 s.
const PERSON_LOCK_WAIT_MS = 5000;

/**
 * Run `work` as the only writer of a visit's pin, with the pin and the visit
 * as they are at this moment: { destination, visit, isContested } (visit:
 * jira.js readVisitPin). For Start trip, so the pin cannot change between the
 * last look and the transition. Throws a PinBusyError when the pin is being
 * written and stays so. Cost: 1 Jira read, 3 storage calls.
 */
export async function withCurrentPin({ issueId, spaces }, work) {
  return withPinLock(issueId, () => underLock(async () => {
    const [record, visit] = await Promise.all([readPinRecord(issueId), readVisitPin(issueId, spaces)]);
    const now = { destination: record && reportedDestination(record), visit };
    return work({ ...now, isContested: Boolean(record?.revision && visit) && (await isContested(record, visit)) });
  }), { waitMs: PERSON_LOCK_WAIT_MS });
}

/**
 * End a run with its decision and make it usable: stored, written to Jira
 * and checked (bringIntoStep). Without `decision` it finishes one that was
 * stored before. Refuses a run or a revision that is no longer the visit's,
 * and one a person has overruled; may be called twice. After Start trip it
 * writes nothing to Jira and publishes nothing. Returns the destination.
 */
export async function publishDestination({ issueId, revision, runId, decision = null }) {
  const record = await changePin(issueId, (stored) => {
    if (stored.revision !== revision || stored.run.id !== runId) return null;
    if (stored.run.status === 'settled') return isUnfinished(stored) ? stored : null;
    return decision && decided(stored, decision, Date.now());
  }, { whenStarted: closed, waitMs: WORKER_LOCK_WAIT_MS });
  return record?.policy === 'v2' ? reportedDestination(record) : null;
}

// ── Issue panel actions ─────────────────────────────

const SAY = {
  pair: 'Type one pair of coordinates: latitude, longitude.',
  notAllowed: 'You need permission to edit and assign this visit.',
  moved: 'The address has changed. Check it, then try again.',
  started: 'The trip has started: the pin is fixed.',
  noAddress: 'Add Site Address first.',
  noRetry: 'There is no failed lookup to retry. Refresh the visit.',
  refused: 'Jira did not save the pin. Try again.'
};
const refuseStarted = () => { throw new PinRefusal(SAY.started); };

/** Write the field only as the person confirming from an already open panel. */
async function writeAsPerson(visit, text) {
  try {
    if (await writePinAsViewer(visit.issueId, visit.siteField, text)) return;
  } catch (error) {
    // Forge's request to allow access has a refusal's status, and is not one.
    if (asksForAccess(error)) throw error;
    // A clear no: nothing was written. Anything else may have been.
    if (error.status >= 400 && error.status < 500 && !error.uncertain) throw new PinRefusal(SAY.refused);
    throw error;
  }
  throw new PinRefusal('Edit Site Coordinates in Jira. If it is missing, ask an admin to add it to the Edit screen.');
}

/**
 * A Jira editor with an already open panel sets or confirms the pin of a visit, for the address it has:
 * `actor` is the person Forge says is on the panel, `revision` the one the
 * panel showed. Also for the value that is there already: source becomes
 * 'manual' all the same. Jira is asked, as that person, whether they may.
 * Throws a PinRefusal with what to tell them, and Forge's request to allow
 * access untouched. Returns the destination.
 *
 * Cost: 1 permission read, 1 Jira read, 1 write and 1 read more when the
 * value differs, 5 to 6 storage calls, and the job list's refresh.
 */
export async function confirmManualPin({ actor, issueId, revision, coordinates }) {
  const point = readManualPoint(coordinates);
  if (!point) throw new PinRefusal(SAY.pair);
  if (!actor || !(await viewerPinRights(issueId)).canSetPin) throw new PinRefusal('You need permission to edit this visit.');

  const manual = { by: actor, at: Date.now(), receipt: randomUUID() };
  const record = await changePin(issueId, (stored) => {
    if (stored.revision !== revision) throw new PinRefusal(SAY.moved);
    if (!stored.address) throw new PinRefusal(SAY.noAddress);
    return confirmed(stored, point, manual, Date.now());
  }, { whenStarted: refuseStarted, waitMs: PERSON_LOCK_WAIT_MS, write: writeAsPerson, isDeliberate: true });
  if (!record?.revision || record.revision !== revision) throw new PinRefusal(SAY.moved);
  return reportedDestination(record);
}

/**
 * A dispatcher asks for one more lookup of the same address after the maps
 * were down. `failedRunId` is the run the panel showed: a second click, or a
 * page from before, finds another run and is refused. Throws a PinRefusal
 * with what to tell them. Returns the destination, 'pending' again.
 *
 * Cost: 1 permission read, 1 Jira read, 5 storage calls, 1 event, and the
 * job list's refresh.
 */
export async function retryPinLookup({ actor, issueId, revision, failedRunId }) {
  if (!actor || !(await viewerPinRights(issueId)).canDispatch) throw new PinRefusal(SAY.notAllowed);

  const record = await changePin(issueId, (stored) => {
    if (stored.revision !== revision) throw new PinRefusal(SAY.moved);
    const { run } = stored;
    if (run.id !== failedRunId || run.status !== 'settled' || reportedDestination(stored).state !== 'unavailable') throw new PinRefusal(SAY.noRetry);
    const { address, spaceCountry, automatic } = stored;
    const next = newRun({ id: randomUUID(), number: run.number + 1, address, spaceCountry, now: Date.now() });
    return { ...stored, ...lookingUp(next), automatic, seen: stored.seen };
  }, { whenStarted: refuseStarted, waitMs: PERSON_LOCK_WAIT_MS });
  if (!record?.revision || record.revision !== revision) throw new PinRefusal(SAY.moved);
  if (record.run.status === 'queued') await tryEnqueue(record);
  return reportedDestination(record);
}
