// One call to one map for one search, for visits under the two-map rules
// (lib/india-geocoding.js). Older visits keep the lookup in geo.js.
//
// lookupProvider returns what happened and never throws for it:
//   { kind, matches, parsedPostcode?, retryAfterMs?, cause? }
//   ok             matches, best first (at most MAX_EVIDENCE_MATCHES)
//   empty          the map answered: nothing found
//   temporary      no answer now, a retry may help. cause: 'timeout',
//                  'rate-limited' (with retryAfterMs, the map's whole
//                  Retry-After), 'http' (5xx) or 'network'
//   configuration  no key, or the key was refused (401, 402, 403)
//   invalid        an answer that cannot be read, no possible point in it, or
//                  a search the map refused (other 4xx)
//
// Cost: one HTTP request, never repeated here (none without a key), of up
// to 18 s for Geoapify and 10 s for Ola Maps, or what is left of the
// caller's request budget (lib/request.js). No storage, no Jira.
//
// The log gets the map, the kind and the HTTP status. Never the search, the
// URL (it carries the key), the answer or an error's text.

import crypto from 'node:crypto';
import api from '@forge/api';
import { requestWithDeadline } from './lib/request.js';
import {
  buildGeoapifySearchUrl,
  buildOlaGeocodeUrl,
  GEOAPIFY_REQUEST_POLICY,
  MAX_EVIDENCE_MATCHES,
  parseGeoapifyEvidence,
  parseOlaEvidence
} from './lib/geocoding.js';
import { isValidCoordinate } from './lib/distance.js';

const isNumeric = (value) => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
const isPossiblePoint = (latitude, longitude) =>
  isNumeric(latitude) && isNumeric(longitude) && isValidCoordinate(Number(latitude), Number(longitude));

const PROVIDERS = {
  geoapify: {
    apiKey: () => process.env.GEOAPIFY_API_KEY,
    policy: GEOAPIFY_REQUEST_POLICY,
    request: (query, country, apiKey) => [buildGeoapifySearchUrl({ address: query, country, apiKey, limit: MAX_EVIDENCE_MATCHES }), {}],
    results: (data) => data?.results,
    point: (result) => [result?.lat, result?.lon],
    // Without the search text: a match may not borrow the customer's words.
    parse: (data, results) => parseGeoapifyEvidence({ ...data, results })
  },
  ola: {
    apiKey: () => process.env.OLA_MAPS_API_KEY,
    policy: Object.freeze({ timeoutMs: 10000, totalTimeoutMs: 10000, retries: 0 }),
    request: (query, _country, apiKey) => [buildOlaGeocodeUrl({ address: query, apiKey }), { method: 'GET', headers: { 'X-Request-Id': crypto.randomUUID() } }],
    // Ola may leave the list out when it found nothing.
    results: (data) => data?.geocodingResults ?? (/^zero_results$/i.test(data?.status) ? [] : undefined),
    point: (result) => [result?.geometry?.location?.lat, result?.geometry?.location?.lng],
    parse: (_data, results) => parseOlaEvidence({ geocodingResults: results })
  }
};

function failed(provider, kind, { status = null, ...extra } = {}) {
  console.warn('Map lookup failed:', provider, kind, ...[extra.cause, status].filter(Boolean));
  return { kind, matches: [], ...extra };
}

/** What an error from the request or from reading its body means. */
function outcomeOfError(provider, error) {
  if (error?.code === 'RATE_LIMITED') return failed(provider, 'temporary', { cause: 'rate-limited', retryAfterMs: error.retryAfterMs, status: 429 });
  if (error?.code === 'UPSTREAM_TIMEOUT') return failed(provider, 'temporary', { cause: 'timeout' });
  // Both fetch libraries' way of saying the body is not JSON.
  if (error?.name === 'SyntaxError' || error?.type === 'invalid-json') return failed(provider, 'invalid');
  return failed(provider, 'temporary', { cause: 'network' });
}

function outcomeOfStatus(provider, status) {
  if ([401, 402, 403].includes(status)) return failed(provider, 'configuration', { status });
  if (status === 408 || status >= 500) return failed(provider, 'temporary', { cause: 'http', status });
  return failed(provider, 'invalid', { status });
}

/**
 * Ask `provider` ('geoapify' or 'ola') for `query`, once. `country` (ISO
 * alpha-2, lower case, or null) is what Geoapify searches first; it still
 * searches the whole world. Ola Maps covers India only.
 */
export async function lookupProvider(provider, query, country) {
  const map = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
  if (!map) throw new Error('Unknown map provider.');

  const apiKey = map.apiKey();
  if (!apiKey) return failed(provider, 'configuration');

  const [url, options] = map.request(query, country, apiKey);
  let data;
  try {
    const response = await requestWithDeadline(api.fetch.bind(api), url, options, map.policy);
    if (!response.ok) return outcomeOfStatus(provider, response.status);
    data = await response.json();
  } catch (error) {
    return outcomeOfError(provider, error);
  }

  const results = map.results(data);
  if (!Array.isArray(results)) return failed(provider, 'invalid');
  const possible = results.filter((result) => isPossiblePoint(...map.point(result)));
  if (results.length && !possible.length) return failed(provider, 'invalid');
  const evidence = map.parse(data, possible);
  return { kind: evidence.matches.length ? 'ok' : 'empty', ...evidence };
}
