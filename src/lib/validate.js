// Input checks and Jira payload builders for data sent by the technician web
// app. Everything coming from the browser is untrusted, so each value is
// checked before it reaches Jira or storage. No Forge imports (unit testable).

import { isValidCoordinate } from './distance.js';

export const MAX_COMMENT_LENGTH = 5000;

/**
 * Check a location update `{ latitude, longitude, accuracy }`.
 * Returns `{ ok: true, value }` with clean numbers, or `{ ok: false, error }`.
 */
export function validateLocation(data) {
  const latitude = Number(data?.latitude);
  const longitude = Number(data?.longitude);
  const accuracy = data?.accuracy == null ? null : Number(data.accuracy);

  if (!isValidCoordinate(latitude, longitude)) {
    return { ok: false, error: 'latitude and longitude must be valid numbers.' };
  }

  if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0)) {
    return { ok: false, error: 'accuracy must be a positive number of metres.' };
  }

  return { ok: true, value: { latitude, longitude, accuracy } };
}

/**
 * Check a comment request `{ text, visibleToCustomer }`.
 * Returns `{ ok: true, value }` or `{ ok: false, error }`.
 */
export function validateComment(data) {
  const text = typeof data?.text === 'string' ? data.text.trim() : '';

  if (!text) {
    return { ok: false, error: 'Comment text is required.' };
  }

  if (text.length > MAX_COMMENT_LENGTH) {
    return {
      ok: false,
      error: `Comments are limited to ${MAX_COMMENT_LENGTH} characters.`
    };
  }

  return {
    ok: true,
    value: { text, visibleToCustomer: data.visibleToCustomer === true }
  };
}

/**
 * Check a transition request `{ transitionId }` (Jira ids are numeric strings).
 */
export function validateTransition(data) {
  const transitionId = String(data?.transitionId ?? '');

  if (!/^\d{1,10}$/.test(transitionId)) {
    return { ok: false, error: 'transitionId is required.' };
  }

  const comment = typeof data?.comment === 'string' ? data.comment.trim() : '';

  if (comment.length > MAX_COMMENT_LENGTH) {
    return {
      ok: false,
      error: `Comments are limited to ${MAX_COMMENT_LENGTH} characters.`
    };
  }

  return { ok: true, value: { transitionId, comment } };
}

/**
 * Check a batch of location points sent by the page:
 * `{ points: [{ latitude, longitude, accuracy, recordedAt }] }`.
 * Bad points are dropped; times outside the last 24 hours (or in the future)
 * are replaced with the time the batch arrived. Points come back oldest first.
 */
export function validateLocationBatch(data, maxPoints, now = Date.now()) {
  if (!Array.isArray(data?.points) || data.points.length === 0) {
    return { ok: false, error: 'points must be a non-empty list.' };
  }

  if (data.points.length > maxPoints) {
    return { ok: false, error: `Send at most ${maxPoints} points at a time.` };
  }

  const points = [];

  for (const raw of data.points) {
    const checked = validateLocation(raw);
    if (!checked.ok) continue;

    const time = Date.parse(raw.recordedAt);
    const recent = Number.isFinite(time) && time <= now + 5 * 60000 && time >= now - 24 * 3600000;

    points.push({ ...checked.value, recordedAt: new Date(recent ? time : now).toISOString() });
  }

  if (points.length === 0) {
    return { ok: false, error: 'No valid points in the batch.' };
  }

  points.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  return { ok: true, value: points };
}

/**
 * Build a Jira comment body in Atlassian Document Format (ADF).
 *
 * Comments are posted with the technician's own Atlassian sign-in, so Jira
 * already shows them as the author. A short italic footer records that the
 * note came from the field app. Each line of text becomes its own paragraph.
 */
export function buildCommentAdf(text) {
  const paragraphs = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .map((line) =>
      line
        ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
        : { type: 'paragraph' }
    );

  paragraphs.push({
    type: 'paragraph',
    content: [{ type: 'text', text: 'Sent from the field technician app', marks: [{ type: 'em' }] }]
  });

  return { type: 'doc', version: 1, content: paragraphs };
}

/**
 * The audit note added when a technician confirms they arrived on site. The
 * time is the server's, not the phone's, so it cannot be edited.
 */
export function buildArrivalText({ arrivedAt, latitude, longitude, accuracy, distanceMeters }) {
  const lines = [
    `Arrived on site at ${arrivedAt} (UTC).`,
    `Technician position: ${latitude.toFixed(5)}, ${longitude.toFixed(5)}` +
      (accuracy != null ? ` (±${Math.round(accuracy)} m)` : '')
  ];

  if (distanceMeters != null) {
    lines.push(`Distance from the customer address: ${Math.round(distanceMeters)} m`);
  }

  return lines.join('\n');
}
