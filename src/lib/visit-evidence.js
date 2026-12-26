// What the audit trail gives the Auditor beyond the eight answers
// (src/lib/rovo-answers.js trailAnswer): the visit's attachments, every
// other filled field, form answers, comments, SLA clocks and who changed
// what, so it can say what the records show together. Facts only: Rovo does
// the reading. No coordinates, addresses, account ids or links leave here.
// Pure, no Forge imports.

import { adfToText } from './adf.js';
import { describeForm } from './forms.js';
import { summarizeSla } from './sla.js';

const TEXT_LIMIT = 500;
const MOST_FIELDS = 80;
const MOST_ATTACHMENTS = 50;
const MOST_COMMENTS = 20;
const MOST_CHANGES = 80;

const PLACE_NAME = /coordinates|address|location|latitude|longitude|\bmap\b/i;
const COORDINATES = /-?\d{1,3}\.\d{3,}\s*[,;]?\s*-?\d{1,3}\.\d{3,}/g;
// Jira's own bookkeeping, or given elsewhere in the trail.
const SKIPPED = new Set(['summary', 'status', 'assignee', 'created', 'resolutiondate', 'attachment', 'comment', 'worklog', 'project', 'updated', 'lastViewed',
  'statuscategorychangedate', 'statusCategory', 'workratio', 'watches', 'votes', 'issuerestriction', 'thumbnail', 'progress', 'aggregateprogress', 'timetracking', 'security']);
const SKIPPED_NAME = /^(rank|development|\[chart\].*)$/i;

const momentOf = (time) => { const at = Date.parse(time ?? ''); return Number.isNaN(at) ? null : at; };
const oldestFirst = (list, time) => [...list].sort((a, b) => (momentOf(time(a)) ?? 0) - (momentOf(time(b)) ?? 0));
const clean = (text) => text.replace(COORDINATES, '[location]');
const textOf = (value) => clean(adfToText(value, TEXT_LIMIT)) || null;
const isSla = (value) => Boolean(value) && typeof value === 'object' && ('ongoingCycle' in value || Array.isArray(value.completedCycles));

/** A field's value in words; null when empty or an app's own data. */
function wordsOf(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') return /^\s*[{[]/.test(value) ? null : textOf(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(wordsOf).filter((entry) => entry !== null).join(', ') || null;
  if (value.type === 'doc') return textOf(value);
  const name = value.displayName ?? value.value ?? value.requestType?.name ?? value.name ?? value.key;
  if (typeof name !== 'string') return null;
  const child = value.child?.value;
  return clean(child ? `${name} / ${child}` : name);
}

/** At which stage something added at `time` came: null when it can't be told. */
function stageOf(time, { tripStartedAt, tripEndedAt, visitCompletedAt, closedAt }) {
  const at = momentOf(time);
  if (at === null) return null;
  const stages = [['before the trip', tripStartedAt], ['on the way', tripEndedAt], ['on site', visitCompletedAt], ['after completion', closedAt]];
  const ends = stages.map(([, end]) => momentOf(end));
  for (let i = 0; i < stages.length; i += 1) {
    if (ends[i] === null) return ends.slice(i + 1).every((end) => end === null) ? stages[i][0] : null;
    if (at < ends[i]) return stages[i][0];
  }
  return 'after closing';
}

/** The visit's files, oldest first, with what is in those that were read (src/rovo-actions.js readTextFile). */
export function attachmentFacts(attachments, times) {
  return oldestFirst(Array.isArray(attachments) ? attachments : [], (file) => file.created).slice(0, MOST_ATTACHMENTS).map((file) => ({
    name: file.filename || null,
    type: file.mimeType || null,
    sizeKb: Number.isFinite(file.size) ? Math.round(file.size / 1024) : null,
    addedBy: file.author?.displayName || null,
    addedAt: file.created || null,
    stage: stageOf(file.created, times || {}),
    // Neither Forge nor Rovo can look inside a photo or a PDF on a visit.
    contents: typeof file.text === 'string' ? clean(file.text) : 'not read'
  }));
}

/** Every filled field not in `knownIds`, by its Jira name; fields that hold a place are only named. */
export function otherFields(issue, knownIds) {
  const known = new Set(knownIds);
  const fields = {};
  const placesLeftOut = [];
  for (const [id, value] of Object.entries(issue?.fields || {})) {
    const name = issue.names?.[id] || id;
    if (known.has(id) || SKIPPED.has(id) || SKIPPED_NAME.test(name) || isSla(value)) continue;
    const words = wordsOf(value);
    if (words === null) continue;
    if (PLACE_NAME.test(name)) placesLeftOut.push(name);
    else if (Object.keys(fields).length < MOST_FIELDS) fields[Object.hasOwn(fields, name) ? `${name} (${id})` : name] = words;
  }
  return { fields, placesLeftOut };
}

/** Each SLA clock among `values` (Jira's SLA list of the ticket, or its fields). `ranOut`: a paused one that had already run out, which `state` alone does not say. */
export const slaClockFacts = (values) => Object.values(values || {}).filter(isSla).flatMap((value) => {
  const clock = summarizeSla(value);
  if (!clock) return [];
  const { name, state, dueAt } = clock;
  return [{ name, state, dueAt: dueAt || null, ...(state === 'paused' && value.ongoingCycle.breached ? { ranOut: true } : {}) }];
});

/** Each form's questions and answers in words. */
export function formFacts(forms) {
  return (Array.isArray(forms) ? forms : []).map((form) => {
    const { name, submitted, questions } = describeForm(form);
    return {
      name,
      submitted,
      answers: questions.filter(({ label }) => !PLACE_NAME.test(label)).map(({ label, kind, value, choices }) => {
        const chosen = choices && value !== null ? [value].flat().map((id) => choices.find((choice) => choice.id === id)?.label || id).join(', ') : value;
        return { question: label, answer: wordsOf(chosen), ...(kind === 'unsupported' ? { notRead: true } : {}) };
      })
    };
  });
}

export function commentFacts(comment) {
  const comments = Array.isArray(comment?.comments) ? comment.comments : [];
  return {
    total: comment?.total ?? comments.length,
    latest: oldestFirst(comments, (entry) => entry.created).slice(-MOST_COMMENTS).map((entry) => ({
      at: entry.created || null, by: entry.author?.displayName || null, public: entry.jsdPublic ?? null, text: textOf(entry.body)
    }))
  };
}

/** Who changed which field when, the newest MOST_CHANGES; values only for status. Null when the history was not read. */
export function changeFacts(histories) {
  if (!Array.isArray(histories)) return null;
  return oldestFirst(histories.filter((history) => Array.isArray(history?.items)), (history) => history.created)
    .flatMap((history) => history.items.filter((item) => item.field && !SKIPPED_NAME.test(item.field)).map((item) => ({
      at: history.created || null,
      by: history.author?.displayName || null,
      field: item.field,
      ...(item.field === 'status' ? { from: item.fromString || null, to: Object.hasOwn(item, 'toString') ? item.toString : null } : {})
    })))
    .slice(-MOST_CHANGES);
}
