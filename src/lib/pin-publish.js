// Which point Site Coordinates should hold, and whose change of it counts.
// Pure functions, no Forge imports, no clock of their own. The steps that
// read and write Jira are in src/visit-destination.js.
//
// A record of the two-map check (src/visit-destination.js) has, on top of
// its address, decision and run:
//   published   true: Jira's field holds the point and nobody contests it.
//               Only then may anyone travel on it
//   automatic   { state, source, point, reason, apartM, runId, settledAt }: what the
//               maps said about this address, kept when a person overrules it
//   manual      { by, at, changeId } a verified edit in Jira, or
//               { by, at, receipt } confirmed on the issue panel; else null
//   hold        { why, changeId, by, at, value, newest }: a change of the
//               field that is not accepted and not undone, so nobody travels;
//               or null. `newest` { editId, revisedAt }: the last change
//               looked at when it was decided
//   rejected    [{ changeId, by, at, why, revision }], newest last, at most
//               MAX_REJECTED. Ids and reasons, never the coordinates
//   putBacks    how often the app undid someone's change of this pin
//   seen        { editId, revisedAt } of the newest change already judged
//   retryAt     not published yet: when a read may send it on its way again
//   closed      true: the trip started first, so it is never published
//
// The coordinate field has its own history, independent of address edits.
// A direct edit by a Jira user already passed Jira's issue permissions.
// Unknown authors are held. Apps and automation cannot claim a human pin.

import { formatCoordinates, parseCoordinates, preciseCoordinates } from './coordinates.js';
import { isLater } from './visit-destination.js';
import { settledRun } from './pin-run.js';

/** Changes undone per pin before the app stops: something keeps rewriting the field. */
export const MAX_PUT_BACKS = 3;
const MAX_REJECTED = 10;
/** Between two attempts to finish a pin that did not get published. */
const RETRY_AFTER_MS = 60_000;

// ── The value ─────────────────────────────────────────────────────────────

/** A text field's value: trimmed, null when empty. */
export const fieldText = (value) => (typeof value === 'string' ? value.trim() : '') || null;

const ONE_PAIR = /^-?\d{1,3}(?:\.\d+)?\s*,\s*-?\d{1,3}(?:\.\d+)?$/;

/**
 * The point a person typed: exactly one "lat, lng" in range, or null. A
 * value pasted twice, a half one, other text and 0, 0 (what a broken export
 * writes) are not a point.
 */
export function readManualPoint(text) {
  const value = fieldText(text);
  if (!value || !ONE_PAIR.test(value)) return null;
  const point = parseCoordinates(value);
  return point && (point.latitude !== 0 || point.longitude !== 0) ? point : null;
}

/** A point as Jira's field will hold it (6 decimals), so everyone measures to the same one. */
const asStored = (point) => (point ? parseCoordinates(formatCoordinates(point)) : null);

/** The text of the field for a point; null (empty) for none. */
export const textOf = point => point ? preciseCoordinates(point) : null;

/** True when the field's text is this very point, however it is spelled; or empty, for no point. */
export function holdsPoint(text, point) {
  if (!point) return fieldText(text) === null;
  const there = parseCoordinates(text);
  return there !== null && there.latitude === point.latitude && there.longitude === point.longitude;
}

/**
 * A text of the field, as it stands or as an event says it was written, that
 * the record does not know. Costs nothing to ask; that it is false does not
 * say nobody changed the field (unseenChanges).
 */
export function isOutOfStep(record, text) {
  if (isUnfinished(record)) return false; // it is being published: its own event sees to it
  return record.hold ? fieldText(text) !== record.hold.value : !holdsPoint(text, record.point);
}

// ── Who changed it ────────────────────────────────────────────────────────

/**
 * What made a change, from its history entry: 'person', 'app', 'customer',
 * 'automation', or 'unclear' when Jira does not say or adds something this
 * code does not know. An automation that runs as a person and leaves no
 * sign of itself cannot be told from that person.
 */
function editorOf({ author, historyMetadata: sign }) {
  const type = author?.accountType;
  if (type === 'app' || type === 'customer') return type;
  if (sign && Object.keys(sign).length) {
    const said = [sign.type, sign.actor?.type, sign.actor?.id, sign.generator?.type, sign.generator?.id, sign.cause?.type];
    return said.some((word) => /automation/i.test(String(word ?? ''))) ? 'automation' : 'unclear';
  }
  return type === 'atlassian' && author.accountId ? 'person' : 'unclear';
}

/** Every change of one field, newest first: { editId, revisedAt, by, editor, to }. */
export function changesOf(histories, fieldId) {
  return histories
    .flatMap((history) => {
      const item = history.items?.find((one) => one.fieldId === fieldId);
      if (!item) return [];
      const to = Object.hasOwn(item, 'toString') ? item.toString : null;
      return [{ editId: Number(history.id), revisedAt: Date.parse(history.created) || 0, by: history.author?.accountId ?? null, editor: editorOf(history), to }];
    })
    .sort((a, b) => (isLater(a, b) ? -1 : 1));
}

/** The changes of the field nobody has judged yet: including edits before or together with an address change. */
export function newChanges(record, visit) {
  return visit.changes.filter((change) => !record.seen || isLater(change, record.seen));
}

/**
 * The changes that came after everything the record has dealt with, whatever
 * the field says now: a value typed and written over is there too. A pin that
 * is held has dealt with what was there then: it waits for a person. None
 * while the pin is being published: that looks for itself.
 */
export function unseenChanges(record, visit) {
  if (isUnfinished(record)) return [];
  const known = record.hold?.newest;
  return newChanges(record, visit).filter((change) => !known || isLater(change, known));
}

/** True for the change a person's own confirmation on the panel made. */
export const isConfirmation = (record, change) => Boolean(record.manual?.receipt) && change.editor === 'person' && record.manual.by === change.by && holdsPoint(change.to, record.point);

/**
 * What can be said of a change without asking Jira about its author:
 *   { answer: 'no', why }   never a correction
 *   { answer: 'unknown' }   Jira does not say who it was
 *   { answer: 'yes' }       direct Jira edit by a person
 */
export function judgeChange(change) {
  if (!readManualPoint(change.to)) return { answer: 'no', why: 'not-a-point' };
  if (change.editor === 'person') return { answer: 'yes' };
  return change.editor === 'unclear' ? { answer: 'unknown' } : { answer: 'no', why: change.editor };
}

// ── The record ────────────────────────────────────────────────────────────

const NO_PIN = { state: 'pending', source: null, point: null, reason: 'more-attempts', apartM: null };
const FRESH = { published: false, manual: null, hold: null, putBacks: 0, seen: null, retryAt: null, closed: false };

/** The parts of a record that start again with an address or a run. */
export const lookingUp = (run) => ({ ...NO_PIN, ...FRESH, automatic: null, run });

/** The record with its run over and the maps' decision, still to be published. */
export function decided(record, decision, now) {
  const { state, source, reason, apartM } = decision;
  const answer = { state, source, point: asStored(decision.point), reason, apartM };
  return { ...record, ...answer, manual: null, published: false, automatic: { ...answer, runId: record.run.id, settledAt: now }, run: settledRun(record.run, now) };
}

/** The record with a person's pin; it ends a lookup that is still running. */
export function confirmed(record, point, manual, now) {
  const run = record.run.status === 'settled' ? record.run : settledRun(record.run, now);
  return { ...record, state: 'exact', source: 'manual', point, reason: 'confirmed', apartM: null, manual, hold: null, putBacks: 0, published: false, run };
}

/** The record as it is stored before Jira is touched: nobody travels on it. */
export const unfinished = (record, now) => ({ ...record, published: false, retryAt: now + RETRY_AFTER_MS });

const newestOf = (visit, record) => {
  const [newest] = visit.changes;
  return newest ? { editId: newest.editId, revisedAt: newest.revisedAt } : record.seen ?? null;
};

/** The record with every change of the field up to now dealt with. */
export const upToDate = (record, visit) => ({ ...record, seen: newestOf(visit, record) });

/** The record once Jira holds its point. A lookup still running has none to publish. */
export const inStep = (record, visit) => ({ ...upToDate(record, visit), hold: null, published: record.run.status === 'settled', retryAt: null });

/** The record with someone's change left standing, for a person to decide. `visit`: Jira as it was looked at. */
export function onHold(record, { why, change, value, visit }) {
  const { editId, by, revisedAt } = change;
  return { ...record, published: false, retryAt: null, hold: { why, changeId: String(editId), by, at: revisedAt, value: fieldText(value), newest: newestOf(visit, record) } };
}

/** The record with refused changes, given newest first, added to its list. */
export function withRejected(record, refused) {
  const entries = refused.map(({ change, why }) => ({ changeId: String(change.editId), by: change.by, at: change.revisedAt, why, revision: record.revision })).reverse();
  return { ...record, rejected: [...(record.rejected ?? []), ...entries].slice(-MAX_REJECTED) };
}

/** The record of a lookup that ended after the trip started: what the maps said is kept, and nothing is published. */
export const closed = (record) => ({ ...record, ...NO_PIN, reason: 'not-published', published: false, retryAt: null, closed: true });

/** Decided, and neither published, held nor given up. */
export const isUnfinished = (record) => record.run?.status === 'settled' && !record.published && !record.hold && !record.closed;

/** Not published in the time that takes: it needs another event. */
export const isLeftUnfinished = (record, now) => isUnfinished(record) && now > (record.retryAt ?? 0);
