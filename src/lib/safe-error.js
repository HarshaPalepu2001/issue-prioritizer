// What a log line or a reply may say about a failure. The text of an error
// can repeat a customer's address, a request URL with its API key, or the
// body a map or Jira answered with, and printing the error itself prints
// everything attached to it. So the paths that look addresses up and write
// Site Coordinates log a label, and pass on only messages this app wrote.
//
// Pure functions, no Forge imports.

const PLAIN_NAME = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;
const plain = (value) => (typeof value === 'string' && PLAIN_NAME.test(value) ? value : null);

/** "geo.js:120" from the first line of code in a stack trace, or null. */
function firstFrame(error) {
  if (typeof error?.stack !== 'string') return null;
  const frame = error.stack.split('\n').map((line) => /^\s+at .*?([\w.-]+\.[cm]?js:\d+)(?::\d+)?\)?$/.exec(line)).find(Boolean);
  return frame ? frame[1] : null;
}

// jira.js ensureOk: "<our words> failed: Jira returned <status>".
const JIRA_REFUSAL = /^[\w .,'-]+ failed: Jira returned (\d{3})$/;
const isJiraRefusal = (error) => typeof error?.message === 'string' && JIRA_REFUSAL.exec(error.message)?.[1] === String(error.status);

/**
 * The kind of failure, for a log: "Loading FV-1 failed: Jira returned 403",
 * "UPSTREAM_TIMEOUT 504", "Error 400" or, for one with no code or status,
 * where in the code: "TypeError at geo.js:120".
 */
export function failureLabel(error) {
  if (isJiraRefusal(error)) return error.message;
  const code = plain(error?.code);
  const status = Number.isInteger(error?.status) ? error.status : null;
  const label = code ?? plain(error?.name) ?? 'Error';
  if (status !== null) return `${label} ${status}`;
  const at = code ? null : firstFrame(error);
  return at ? `${label} at ${at}` : label;
}

const OWN_ERRORS = new Set(['RequestTimeoutError', 'UpstreamRateLimitError']);

/** The error's message when this app wrote it (request.js, jira.js ensureOk), else `fallback`. */
export function safeMessage(error, fallback) {
  return OWN_ERRORS.has(error?.name) || isJiraRefusal(error) ? error.message : fallback;
}
