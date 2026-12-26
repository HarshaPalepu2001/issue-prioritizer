// A small stand-in browser for running the technician page's script in Node
// tests: just enough DOM, storage, fetch and service worker to watch what
// the page does when it opens. Not a test file itself (no .test.js).

import { TECHNICIAN_PAGE_HTML } from '../src/technician-page.js';

const PAGE_SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(TECHNICIAN_PAGE_HTML)[1];

class FakeNode {
  constructor(tagName, text = '') {
    this.tagName = tagName;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.style = {};
    this.dataset = {};
    this.parentNode = null;
    this.value = '';
    this.disabled = false;
    this.ownText = text;
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) classes.add(name); else classes.delete(name);
        return on;
      }
    };
  }

  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.ownText = String(value); this.children = []; }

  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    this.children.push(node);
    node.parentNode = this;
    return node;
  }
  insertBefore(node, before) {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    this.children.splice(this.children.indexOf(before), 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node) {
    this.children = this.children.filter((child) => child !== node);
    node.parentNode = null;
    return node;
  }
  replaceChildren(...nodes) { this.children = []; nodes.forEach((node) => this.appendChild(node)); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  removeEventListener() {}
  // Markup children (like #dayBar's .fill) are not modelled: one stand-in
  // node per selector.
  querySelector(selector) {
    const found = this.querySelectorAll(selector)[0];
    if (found) return found;
    if (/button|input|select|textarea|a\b/.test(selector)) return null;
    this.selected ||= new Map();
    if (!this.selected.has(selector)) this.selected.set(selector, new FakeNode('div'));
    return this.selected.get(selector);
  }
  querySelectorAll(selector) {
    const matches = (node) => selector.split(',').some((part) => {
      const tag = /^([a-z]+)/i.exec(part.trim());
      return tag ? node.tagName === tag[1] : part.includes('[tabindex]') && node.getAttribute('tabindex') !== null;
    });
    const found = [];
    const visit = (node) => node.children.forEach((child) => { if (matches(child)) found.push(child); visit(child); });
    visit(this);
    return found;
  }
  closest() { return null; }
  contains(node) { return this === node || this.children.some((child) => child.contains(node)); }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  click() { if (!this.disabled && this.onclick) this.onclick(); }
  blur() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

function fakeStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); }
  };
}

/**
 * Open the page in the stand-in browser.
 *
 *   storage   localStorage contents ({ key: string })
 *   respond   (url, init) => a Promise of { status, body } for each fetch;
 *             by default every request stays unanswered
 *   popup     what window.open gives back: a window, or null when the browser
 *             blocks it
 *   clipboard navigator.clipboard, or null for a browser without one
 *
 * Returns the browser's parts for the test to look at: `requests` (every
 * fetch, in order), `opened` (every address given to window.open),
 * `byId(id)`, `localStorage`, `serviceWorker` (its `registered` calls and
 * `send(message)`), and `settle()` to let pending promise callbacks run.
 */
export function openPage({ storage = {}, respond = () => new Promise(() => {}), path = '/x1/tok', origin = 'https://app.example', native = null, geolocation = null, locks = null, fileReader = null, popup = () => ({ closed: false, opener: {} }), clipboard = null } = {}) {
  const elements = new Map();
  let document;
  const makeNode = (tag, text) => { const node = new FakeNode(tag, text); node.ownerDocument = document; return node; };
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, makeNode('div'));
    return elements.get(id);
  };
  const body = new FakeNode('body');
  const documentListeners = {};
  document = {
    hidden: false,
    body,
    activeElement: body,
    getElementById: byId,
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag),
    createTextNode: (text) => makeNode('#text', String(text)),
    querySelectorAll: (selector) => selector.startsWith('#sheetContent') ? byId('sheetContent').querySelectorAll(selector.replaceAll('#sheetContent ', '')) : [],
    addEventListener(type, callback) { (documentListeners[type] ||= []).push(callback); },
    contains: (node) => body.contains(node)
  };
  body.ownerDocument = document;
  body.appendChild(byId('appContent'));
  body.appendChild(byId('sheet'));
  for (const id of TECHNICIAN_PAGE_HTML.matchAll(/id="([^"]+)"/g)) {
    if (['appContent', 'sheet'].includes(id[1])) continue;
    (id[1].startsWith('sheet') ? byId('sheet') : byId('appContent')).appendChild(byId(id[1]));
  }

  const localStorage = fakeStorage(storage);
  const sessionStorage = fakeStorage();
  const requests = [];
  const fetch = (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body || null, signal: init.signal });
    const reply = Promise.resolve(respond(url, init)).then(({ status = 200, body: data = {}, headers = {} } = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[name] ?? headers[name.toLowerCase()] ?? null },
      json: () => Promise.resolve(data)
    }));
    if (!init.signal) return reply;
    return Promise.race([reply, new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true }))]);
  };

  const messageListeners = [];
  const serviceWorker = {
    registered: [],
    register(scriptUrl, options) {
      this.registered.push({ scriptUrl, options });
      return Promise.resolve({});
    },
    addEventListener(type, listener) { if (type === 'message') messageListeners.push(listener); },
    send(data) { messageListeners.forEach((listener) => listener({ data })); }
  };

  const location = {
    origin,
    pathname: path,
    hash: '',
    search: '',
    href: `${origin}${path}`,
    reloaded: 0,
    reload() { this.reloaded += 1; }
  };

  const nativeCalls = [];
  const nativeBridge = native ? {
    postMessage(raw) {
      const request = JSON.parse(raw); nativeCalls.push(request);
      Promise.resolve(native(request.command, request.args || {})).then((result) => {
        if (nativeBridge.onmessage) nativeBridge.onmessage({ data: JSON.stringify({ id: request.id, result }) });
      }).catch((error) => { if (nativeBridge.onmessage) nativeBridge.onmessage({ data: JSON.stringify({ id: request.id, error: error.message }) }); });
    }
  } : null;
  const timers = new Map();
  let timerSequence = 0;
  const opened = [];
  const globals = {
    window: {
      requestAnimationFrame: (callback) => callback(),
      open: (url) => { opened.push(url); return popup(url); },
      ...(nativeBridge ? { FieldTripNative: nativeBridge } : {})
    },
    document,
    location,
    history: { replaceState() {} },
    navigator: { serviceWorker, ...(geolocation ? { geolocation } : {}), ...(locks ? { locks } : {}), ...(clipboard ? { clipboard } : {}) },
    localStorage,
    sessionStorage,
    fetch,
    AbortController,
    ...(fileReader ? { FileReader: fileReader } : {}),
    crypto: { getRandomValues: (array) => array },
    setInterval: () => 0,
    setTimeout: (callback, delay = 0) => { const id = ++timerSequence; timers.set(id, { callback, delay }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    clearInterval() {}
  };

  new Function(...Object.keys(globals), PAGE_SCRIPT)(...Object.values(globals));

  return {
    requests,
    opened,
    nativeCalls,
    byId,
    localStorage,
    sessionStorage,
    location,
    serviceWorker,
    document,
    keydown(key, shiftKey = false) {
      const event = { key, shiftKey, prevented: false, preventDefault() { this.prevented = true; } };
      (documentListeners.keydown || []).forEach((listener) => listener(event));
      return event;
    },
    runTimers(delay) {
      for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.callback(); }
    },
    settle: () => new Promise((resolve) => setImmediate(resolve))
  };
}
