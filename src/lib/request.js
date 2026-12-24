// Shared bounded upstream transport. Only safe reads may be replayed; a write
// timeout is uncertain and must be reconciled by its caller before another write.
import { AsyncLocalStorage } from 'node:async_hooks';

const requestBudget = new AsyncLocalStorage();

/** Leave runtime headroom under Forge's 25 s invocation limit for cleanup and failure reporting. */
export function withRequestBudget(work, { timeoutMs = 22000 } = {}) {
  const deadline = Math.min(Date.now() + timeoutMs, requestBudget.getStore()?.deadline ?? Infinity);
  return requestBudget.run({ deadline }, work);
}

export class RequestTimeoutError extends Error {
  constructor(uncertain = false) {
    super(uncertain ? 'The upstream change did not finish in time; its outcome is unknown.' : 'The upstream request did not finish in time.');
    this.name = 'RequestTimeoutError';
    this.status = 504;
    this.code = 'UPSTREAM_TIMEOUT';
    this.retryable = !uncertain;
    this.uncertain = uncertain;
  }
}

export class UpstreamRateLimitError extends Error {
  constructor(delayMs = 1000) {
    super('The upstream service is rate limiting requests.');
    this.name = 'UpstreamRateLimitError';
    this.status = 429;
    this.code = 'RATE_LIMITED';
    this.retryAfterMs = Math.max(0, delayMs);
    this.retryable = true;
  }
}

/** Numeric seconds and HTTP dates, never a shorter replacement for a delay. */
export function retryAfterMs(response, now = Date.now()) {
  const headers = response?.headers;
  const value = typeof headers?.get === 'function'
    ? headers.get('retry-after')
    : Object.entries(headers || {}).find(([key]) => key.toLowerCase() === 'retry-after')?.[1];
  const text = String(Array.isArray(value) ? value[0] : value ?? '').trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? Math.max(0, parsed - now) : null;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function abortError() { const error = new Error('Request cancelled.'); error.name = 'AbortError'; return error; }
function uncertainWrite(error) {
  error.uncertain = true;
  error.retryable = false;
  error.status = error.status || 502;
  error.code = error.code || 'UPSTREAM_WRITE_UNCERTAIN';
  return error;
}

/**
 * Forge asking the person to allow access, thrown by asUser() before anything
 * is sent. Its caller must let it through as it is. Known by name, so nothing
 * here imports Forge: @forge/api names it NEEDS_AUTHENTICATION_ERR.
 */
export const asksForAccess = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

// Race even transports which ignore AbortSignal, and still signal cooperative
// transports so an expired request does not occupy their socket indefinitely.
async function bounded(work, controller, callerSignal, deadline, now, uncertain) {
  if (callerSignal?.aborted) { controller.abort(); throw abortError(); }
  const remaining = deadline - now();
  if (remaining <= 0) { controller.abort(); throw new RequestTimeoutError(uncertain); }
  let timer, onAbort;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new RequestTimeoutError(uncertain)); }, remaining);
    onAbort = () => { controller.abort(); reject(abortError()); };
    callerSignal?.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([Promise.resolve().then(work), limit]); }
  catch (error) {
    if (asksForAccess(error)) throw error;
    throw uncertain ? uncertainWrite(error) : error;
  }
  finally { clearTimeout(timer); callerSignal?.removeEventListener('abort', onAbort); }
}

function boundedBody(response, controller, signal, deadline, now, uncertain) {
  return new Proxy(response, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (['json', 'text', 'arrayBuffer', 'blob', 'formData'].includes(key)) {
        return (...args) => bounded(() => value.apply(target, args), controller, signal, deadline, now, uncertain);
      }
      return value.bind(target);
    }
  });
}

/**
 * Fetch plus body deadline: 10 s per attempt, 15 s overall by default.
 * At most one GET/HEAD retry for a network failure or 429/502/503/504. A
 * Retry-After beyond the remaining budget is returned to the caller at once.
 * `now` and `sleep` are injectable clocks for deterministic transport tests.
 */
export async function requestWithDeadline(fetchFn, url, options = {}, policy = {}) {
  const { timeoutMs = 10000, totalTimeoutMs = 15000, retries = 1, now = Date.now, sleep = pause } = policy;
  const safe = ['GET', 'HEAD'].includes(String(options.method || 'GET').toUpperCase());
  const lastAttempt = safe ? Math.min(1, Math.max(0, retries)) : 0;
  const totalDeadline = Math.min(now() + totalTimeoutMs, requestBudget.getStore()?.deadline ?? Infinity);
  for (let attempt = 0; attempt <= lastAttempt; attempt++) {
    const controller = new AbortController();
    const deadline = Math.min(totalDeadline, now() + timeoutMs);
    let response;
    try {
      response = await bounded(() => fetchFn(url, { ...options, signal: controller.signal }), controller, options.signal, deadline, now, !safe);
    } catch (error) {
      if (error.name === 'AbortError' || !safe || attempt === lastAttempt || now() + 250 >= totalDeadline) throw error;
      await bounded(() => sleep(250), controller, options.signal, totalDeadline, now, false);
      continue;
    }
    const delay = retryAfterMs(response, now());
    if ([429, 502, 503, 504].includes(response.status) && attempt < lastAttempt && now() + (delay ?? 250) < totalDeadline) {
      // Discard the refused read, then wait the full server-requested delay.
      controller.abort();
      await bounded(() => sleep(delay ?? 250), new AbortController(), options.signal, totalDeadline, now, false);
      continue;
    }
    if (response.status === 429) { controller.abort(); throw new UpstreamRateLimitError(delay ?? 1000); }
    return boundedBody(response, controller, options.signal, deadline, now, !safe);
  }
}

/** Forge's SDK keeps its authenticated Route object; apply the same budget. */
export function requestJiraWithDeadline(client, path, options = {}, policy = {}) {
  return requestWithDeadline((target, init) => client.requestJira(target, init), path, options, policy);
}
