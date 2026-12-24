import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  matchRoute,
  getBearerToken,
  getHeader,
  parseJsonBody,
  jsonResponse,
  htmlResponse,
  redirectResponse,
  scriptResponse
} from '../src/lib/http.js';

test('matchRoute serves the page at the root', () => {
  assert.deepEqual(matchRoute('GET', ''), { name: 'page', issueKey: null });
  assert.deepEqual(matchRoute('GET', '/'), { name: 'page', issueKey: null });
  assert.deepEqual(matchRoute('GET', undefined), { name: 'page', issueKey: null });
});

test('matchRoute serves the service worker beside the page', () => {
  assert.deepEqual(matchRoute('GET', '/sw.js'), { name: 'serviceWorker', issueKey: null });
  assert.equal(matchRoute('POST', '/sw.js').name, 'methodNotAllowed');
});

test('scriptResponse serves the service worker so it may look after the page', () => {
  const response = scriptResponse('self.x = 1;');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, 'self.x = 1;');
  assert.deepEqual(response.headers['Content-Type'], ['text/javascript; charset=utf-8']);
  // The page lives at /x1/<id>, one level above the worker's own folder.
  assert.deepEqual(response.headers['Service-Worker-Allowed'], ['/']);
  // Never cached by the browser: a fixed worker reaches phones on the next open.
  assert.deepEqual(response.headers['Cache-Control'], ['no-store']);
});

test('the page may start its own service worker and nothing else', () => {
  const csp = htmlResponse('<p>').headers['Content-Security-Policy'][0];
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'unsafe-inline';/);
});

test('matchRoute recognises sign-in and API routes', () => {
  assert.equal(matchRoute('GET', '/auth/start').name, 'authStart');
  assert.equal(matchRoute('GET', '/auth/callback').name, 'authCallback');
  assert.equal(matchRoute('GET', '/api/me').name, 'me');
  assert.equal(matchRoute('POST', '/api/signout').name, 'signOut');
  assert.equal(matchRoute('POST', '/api/places').name, 'savePlace');
  assert.equal(matchRoute('POST', '/api/round-trip').name, 'saveRoundTrip');
  assert.equal(matchRoute('GET', '/api/places').name, 'listPlaces');
  assert.equal(matchRoute('DELETE', '/api/places').name, 'methodNotAllowed');
  assert.equal(matchRoute('POST', '/api/preferences').name, 'savePreferences');
  assert.equal(matchRoute('GET', '/api/preferences').name, 'methodNotAllowed');
  assert.equal(matchRoute('POST', '/api/day/start').name, 'startDay');
  assert.equal(matchRoute('POST', '/api/day/end').name, 'endDay');
  assert.equal(matchRoute('POST', '/api/location').name, 'saveLocation');
  assert.equal(matchRoute('GET', '/api/jobs').name, 'listJobs');
  assert.equal(matchRoute('GET', '/api/jobs/').name, 'listJobs');
  assert.deepEqual(matchRoute('GET', '/api/jobs/DIST-42/transitions'), {
    name: 'listTransitions',
    issueKey: 'DIST-42'
  });
  assert.deepEqual(matchRoute('POST', '/api/jobs/DIST-7/transition'), { name: 'transitionJob', issueKey: 'DIST-7' });
  assert.deepEqual(matchRoute('POST', '/api/jobs/DIST-7/comment'), { name: 'commentJob', issueKey: 'DIST-7' });
  assert.deepEqual(matchRoute('POST', '/api/jobs/DIST-7/arrive'), { name: 'arriveJob', issueKey: 'DIST-7' });
});

test('matchRoute knows where a visit\'s Navigate asks, by GET and with a valid key only', () => {
  assert.deepEqual(matchRoute('GET', '/api/jobs/FV-12/navigation'), { name: 'jobNavigation', issueKey: 'FV-12' });
  assert.deepEqual(matchRoute('GET', '/api/jobs/FV-12/navigation/'), { name: 'jobNavigation', issueKey: 'FV-12' });
  assert.equal(matchRoute('POST', '/api/jobs/FV-12/navigation').name, 'methodNotAllowed');
  for (const path of ['/api/jobs/fv-12/navigation', '/api/jobs/FV-12/../FV-13/navigation', '/api/jobs/FV-12/navigation/x', '/api/jobs/navigation']) {
    assert.equal(matchRoute('GET', path).name, 'notFound', path);
  }
});

test('matchRoute rejects wrong methods, unknown paths and bad keys', () => {
  assert.equal(matchRoute('POST', '/api/me').name, 'methodNotAllowed');
  assert.equal(matchRoute('GET', '/api/location').name, 'methodNotAllowed');
  assert.equal(matchRoute('POST', '/auth/callback').name, 'methodNotAllowed');
  assert.equal(matchRoute('GET', '/api/nope').name, 'notFound');
  assert.equal(matchRoute('GET', '/api/tickets').name, 'notFound');
  assert.equal(matchRoute('POST', '/api/jobs/dist-7/comment').name, 'notFound');
  assert.equal(matchRoute('POST', '/api/jobs/DIST-7/../comment').name, 'notFound');
});

test('getBearerToken reads the Authorization header case-insensitively', () => {
  const token = 'a'.repeat(43);
  assert.equal(getBearerToken({ Authorization: [`Bearer ${token}`] }), token);
  assert.equal(getBearerToken({ authorization: [`Bearer ${token}`] }), token);
  assert.equal(getBearerToken({ authorization: ['Basic abc'] }), null);
  assert.equal(getBearerToken({ authorization: ['Bearer short'] }), null);
  assert.equal(getBearerToken({}), null);
  assert.equal(getBearerToken(undefined), null);
});

test('getHeader handles plain strings and arrays', () => {
  assert.equal(getHeader({ 'X-Test': 'one' }, 'x-test'), 'one');
  assert.equal(getHeader({ 'x-test': ['two', 'three'] }, 'X-Test'), 'two');
});

test('parseJsonBody accepts objects and rejects everything else', () => {
  assert.deepEqual(parseJsonBody({ body: '{"a":1}' }), { ok: true, data: { a: 1 } });
  assert.deepEqual(parseJsonBody({}), { ok: true, data: {} });
  assert.deepEqual(parseJsonBody({ body: 'not json' }), { ok: false });
  assert.deepEqual(parseJsonBody({ body: '[1,2]' }), { ok: false });
  assert.deepEqual(parseJsonBody({ body: 'null' }), { ok: false });
  assert.deepEqual(parseJsonBody({ body: `"${'x'.repeat(50)}"` }, 10), { ok: false });
});

test('responses use Forge header arrays and no-store caching', () => {
  const json = jsonResponse(200, { a: 1 });
  assert.equal(json.statusCode, 200);
  assert.deepEqual(json.headers['Content-Type'], ['application/json; charset=utf-8']);
  assert.deepEqual(json.headers['Cache-Control'], ['no-store']);
  assert.equal(json.body, '{"a":1}');

  const html = htmlResponse('<p>hi</p>');
  assert.match(html.headers['Content-Security-Policy'][0], /frame-ancestors 'none'/);
});

test('redirectResponse sends a 302 with Location', () => {
  const response = redirectResponse('https://example.com/x#t=1');
  assert.equal(response.statusCode, 302);
  assert.deepEqual(response.headers.Location, ['https://example.com/x#t=1']);
  assert.deepEqual(response.headers['Cache-Control'], ['no-store']);
});
