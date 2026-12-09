// The service worker that keeps the technician page on the phone
// (src/service-worker.js), run in a stand-in worker scope.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { SERVICE_WORKER_JS } from '../src/service-worker.js';

const SCOPE = 'https://app.example/x1/tok';
const OLD_PAGE = '<!DOCTYPE html><p>old</p>';
const NEW_PAGE = '<!DOCTYPE html><p>new</p>';

function htmlResponse(text, status = 200) {
  return new Response(text, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

/** Start the worker with a saved page (or none) and a network answer. */
function startWorker({ savedPage = null, network = () => htmlResponse(NEW_PAGE) } = {}) {
  const stores = new Map();
  const listeners = {};
  const fetched = [];
  const messages = [];

  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        match: async (key) => (store.has(String(key)) ? store.get(String(key)).clone() : undefined),
        put: async (key, response) => { store.set(String(key), response); },
        delete: async (key) => store.delete(String(key))
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name)
  };

  const self = {
    registration: { scope: SCOPE },
    clients: {
      claim: async () => {},
      matchAll: async () => [{ postMessage: (message) => messages.push(message) }]
    },
    skipWaiting: async () => {},
    addEventListener: (type, listener) => { listeners[type] = listener; }
  };

  const context = vm.createContext({
    self,
    caches,
    fetch: async (url, init) => {
      fetched.push(String(url));
      return network(String(url), init);
    },
    Response,
    URL,
    Promise,
    console
  });
  vm.runInContext(SERVICE_WORKER_JS, context);

  /** Send one request through the worker, as the browser would. */
  async function request(url, mode = 'navigate', method = 'GET') {
    let responded = null;
    const waits = [];
    listeners.fetch({
      request: { url, mode, method },
      respondWith: (promise) => { responded = Promise.resolve(promise); },
      waitUntil: (promise) => { waits.push(promise); }
    });
    const response = responded ? await responded : null;
    await Promise.all(waits);
    return response;
  }

  async function savedText() {
    for (const store of stores.values()) {
      if (store.has(SCOPE)) return store.get(SCOPE).clone().text();
    }
    return null;
  }

  const ready = (async () => {
    if (savedPage !== null) {
      // As an earlier open of the page would have left it.
      const name = 'fieldtrip-page-v1';
      stores.set(name, new Map([[SCOPE, htmlResponse(savedPage)]]));
    }
  })();

  return { listeners, fetched, messages, request, savedText, stores, ready };
}

test('the first open fetches the page and keeps a copy', async () => {
  const worker = startWorker();
  await worker.ready;

  const response = await worker.request(SCOPE);
  assert.equal(await response.text(), NEW_PAGE);
  assert.equal(await worker.savedText(), NEW_PAGE);
  assert.deepEqual(worker.messages, []);
});

test('a later open shows the kept page at once and refreshes it behind', async () => {
  const worker = startWorker({ savedPage: OLD_PAGE });
  await worker.ready;

  const response = await worker.request(SCOPE);
  assert.equal(await response.text(), OLD_PAGE);
  assert.deepEqual(worker.fetched, [SCOPE]);
  assert.equal(await worker.savedText(), NEW_PAGE);
  // The open page is told a newer version is ready. (The message comes from
  // the worker's own realm, so compare it as plain data.)
  assert.deepEqual(JSON.parse(JSON.stringify(worker.messages)), [{ type: 'fieldtrip-page-updated' }]);
});

test('an unchanged page sends no update message', async () => {
  const worker = startWorker({ savedPage: NEW_PAGE });
  await worker.ready;

  await worker.request(SCOPE);
  assert.deepEqual(worker.messages, []);
});

test('with no connection, the kept page still opens', async () => {
  const worker = startWorker({ savedPage: OLD_PAGE, network: () => Promise.reject(new TypeError('offline')) });
  await worker.ready;

  const response = await worker.request(SCOPE);
  assert.equal(await response.text(), OLD_PAGE);
  assert.equal(await worker.savedText(), OLD_PAGE);
});

test('an error page is never kept, and a gone page is forgotten', async () => {
  const failing = startWorker({ savedPage: OLD_PAGE, network: () => htmlResponse('busy', 503) });
  await failing.ready;
  await failing.request(SCOPE);
  assert.equal(await failing.savedText(), OLD_PAGE);

  const gone = startWorker({ savedPage: OLD_PAGE, network: () => htmlResponse('Not found', 404) });
  await gone.ready;
  await gone.request(SCOPE);
  assert.equal(await gone.savedText(), null);
});

test('sign-in, the API and other requests go straight to the network', async () => {
  const worker = startWorker({ savedPage: OLD_PAGE });
  await worker.ready;

  for (const [url, mode, method] of [
    [`${SCOPE}/auth/start?n=abc`, 'navigate', 'GET'],
    [`${SCOPE}/auth/callback?code=1`, 'navigate', 'GET'],
    [`${SCOPE}/api/me`, 'cors', 'GET'],
    [`${SCOPE}/api/location`, 'cors', 'POST'],
    [`${SCOPE}/sw.js`, 'same-origin', 'GET'],
    ['https://app.example/x1/other', 'navigate', 'GET']
  ]) {
    assert.equal(await worker.request(url, mode, method), null, url);
  }
  assert.deepEqual(worker.fetched, []);
});

test('the page opened with a trailing slash or a query is still the page', async () => {
  const worker = startWorker({ savedPage: OLD_PAGE });
  await worker.ready;

  assert.equal(await (await worker.request(`${SCOPE}/`)).text(), OLD_PAGE);
  // The first open refreshed the kept copy behind it.
  assert.equal(await (await worker.request(`${SCOPE}?from=home`)).text(), NEW_PAGE);
  // The network copy is always fetched from the page's own address.
  assert.ok(worker.fetched.every((url) => url === SCOPE));
});

test('activating removes copies kept by an older worker', async () => {
  const worker = startWorker({ savedPage: OLD_PAGE });
  await worker.ready;
  worker.stores.set('fieldtrip-page-v0', new Map());
  worker.stores.set('someone-else', new Map());

  const waits = [];
  worker.listeners.activate({ waitUntil: (promise) => waits.push(promise) });
  await Promise.all(waits);

  assert.deepEqual([...worker.stores.keys()].sort(), ['fieldtrip-page-v1', 'someone-else']);
});
