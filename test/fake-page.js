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
    this.selected ||= new Map();
    if (!this.selected.has(selector)) this.selected.set(selector, new FakeNode('div'));
    return this.selected.get(selector);
  }
  querySelectorAll() { return []; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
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
 *
 * Returns the browser's parts for the test to look at: `requests` (every
 * fetch, in order), `byId(id)`, `localStorage`, `serviceWorker` (its
 * `registered` calls and `send(message)`), and `settle()` to let pending
 * promise callbacks run.
 */
export function openPage({ storage = {}, respond = () => new Promise(() => {}), path = '/x1/tok' } = {}) {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeNode('div'));
    return elements.get(id);
  };
  const body = new FakeNode('body');
  const document = {
    hidden: false,
    body,
    activeElement: body,
    getElementById: byId,
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (ns, tag) => new FakeNode(tag),
    createTextNode: (text) => new FakeNode('#text', String(text)),
    querySelectorAll: () => [],
    addEventListener() {},
    contains: () => true
  };

  const localStorage = fakeStorage(storage);
  const sessionStorage = fakeStorage();
  const requests = [];
  const fetch = (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', headers: init.headers || {} });
    return Promise.resolve(respond(url, init)).then(({ status = 200, body: data = {} } = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(data)
    }));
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
    origin: 'https://app.example',
    pathname: path,
    hash: '',
    search: '',
    href: `https://app.example${path}`,
    reloaded: 0,
    reload() { this.reloaded += 1; }
  };

  const globals = {
    window: { requestAnimationFrame: (callback) => callback() },
    document,
    location,
    history: { replaceState() {} },
    navigator: { serviceWorker },
    localStorage,
    sessionStorage,
    fetch,
    crypto: { getRandomValues: (array) => array },
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout() {},
    clearInterval() {}
  };

  new Function(...Object.keys(globals), PAGE_SCRIPT)(...Object.values(globals));

  return {
    requests,
    byId,
    localStorage,
    location,
    serviceWorker,
    settle: () => new Promise((resolve) => setImmediate(resolve))
  };
}
