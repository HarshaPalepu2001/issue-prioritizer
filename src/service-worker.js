// The technician page's service worker. technician-app.js serves it at
// <page>/sw.js, and the page registers it for the page's own address only.
//
// What it does: keeps a copy of the page on the phone. Opening the page
// shows that copy at once while the network copy is fetched behind it, so
// the technician does not wait for a Forge invocation just to see the page.
// When the network copy differs (a new deploy), the copy is replaced and the
// open page is told ("fieldtrip-page-updated") so it can offer Reload.
// Sign-in, the API and everything else go straight to the network: the
// worker never keeps ticket data (the page saves its own last job list).
//
// No connection: the kept copy still opens. An error answer is never kept;
// a 404 or 410 (the web trigger is gone) forgets the copy. A 424 does not:
// a removed app answers it, but so does a live one whose run failed once, and
// a technician out in the field must not lose the page over that. The front
// door (front-door-page.js) keeps people off a removed site instead.
//
// Retiring it: change this script to call self.registration.unregister().
// It is served no-store, so browsers fetch it again on every open and pick
// the change up straight away.
//
// Written with String.raw so regular expressions keep their backslashes.
// The script must not contain backticks or "${".

export const SERVICE_WORKER_JS = String.raw`'use strict';
var CACHE = 'fieldtrip-page-v1';
var CACHE_PREFIX = 'fieldtrip-page-';

self.addEventListener('install', function () {
  self.skipWaiting();
});

// Drop copies kept by an older version of this worker.
self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (names) {
    return Promise.all(names.filter(function (name) {
      return name.indexOf(CACHE_PREFIX) === 0 && name !== CACHE;
    }).map(function (name) { return caches.delete(name); }));
  }).then(function () { return self.clients.claim(); }));
});

function trimSlash(path) { return path.replace(/\/+$/, ''); }

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  var page = trimSlash(self.registration.scope);
  var url = new URL(request.url);
  if (trimSlash(url.origin + url.pathname) !== page) return;

  event.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(page).then(function (kept) {
      // Read the kept copy before the browser starts reading it.
      var keptText = kept ? kept.clone().text() : Promise.resolve(null);
      var fresh = fetch(page, { cache: 'no-store', credentials: 'same-origin' }).then(function (response) {
        return keep(cache, page, keptText, response)
          .catch(function () { /* keeping is a bonus: never fail the page for it */ })
          .then(function () { return response; });
      });
      if (!kept) return fresh;
      event.waitUntil(fresh.catch(function () { /* offline: the kept copy stands */ }));
      return kept;
    });
  }));
});

function keep(cache, page, keptText, response) {
  if (response.status === 404 || response.status === 410) return cache.delete(page);
  var type = response.headers.get('Content-Type') || '';
  if (!response.ok || type.indexOf('text/html') !== 0) return Promise.resolve();
  var copy = response.clone();
  return Promise.all([keptText, response.clone().text()]).then(function (texts) {
    return cache.put(page, copy).then(function () {
      if (texts[0] !== null && texts[0] !== texts[1]) return tellPages();
    });
  });
}

function tellPages() {
  return self.clients.matchAll({ type: 'window' }).then(function (pages) {
    pages.forEach(function (open) { open.postMessage({ type: 'fieldtrip-page-updated' }); });
  });
}
`;
