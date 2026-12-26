// The front door end to end in Node: its routes, its sign-in (fake Atlassian),
// and its page's script in a small stand-in browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { backendModule } from './backend-fixture.js';
import * as oauth from '../src/lib/oauth.js';
import * as door from '../src/lib/front-door.js';
import * as handoffRules from '../src/lib/handoff.js';
import { TECHNICIAN_PAGE_HTML } from '../src/technician-page.js';
import { matchRoute } from '../src/lib/http.js';
import { FRONT_DOOR_HTML } from '../src/front-door-page.js';

const APP = '3216065c-522b-4e0a-9134-31d9dd5e46ff';
const OWN = `https://${APP}.hello.atlassian.net/x1/DoorToken1234`;
const KB5K = `https://${APP}.hello.atlassian.net/x1/Kb5kToken5678`;
const DEV = `https://${APP}.hello.atlassian-dev.net/x1/YGqi2Ab4WsDrCuBe`;
const SACHIN = 'https://0f35827a-244b-4fd9-986f-9c8789200982.hello.atlassian-dev.net/x1/1076DzJc7eJyBq';

test('routes: /go, /go/start and /go/callback are the door; nothing else changes', () => {
  assert.equal(matchRoute('GET', '/go').name, 'door');
  assert.equal(matchRoute('GET', '/go/').name, 'door');
  assert.equal(matchRoute('GET', '/go/start').name, 'doorStart');
  assert.equal(matchRoute('GET', '/go/callback').name, 'doorCallback');
  assert.equal(matchRoute('GET', '/').name, 'page');
  assert.equal(matchRoute('GET', '/auth/callback').name, 'authCallback');
  assert.notEqual(matchRoute('GET', '/go/elsewhere').name, 'door');
  assert.equal(matchRoute('POST', '/auth/handoff').name, 'authHandoff');
  assert.notEqual(matchRoute('GET', '/auth/handoff').name, 'authHandoff', 'the seal only travels in a POST body');
});

// ── Sign-in (src/atlassian-auth.js, startDoorSignIn / finishDoorSignIn) ──────

function auth({ answers = {}, env = { ATLASSIAN_CLIENT_ID: 'id', ATLASSIAN_CLIENT_SECRET: 'secret' }, pending } = {}) {
  const store = new Map(pending ? [[pending.key, pending.value]] : []);
  const secrets = [];
  const sessions = [];
  const fetched = [];
  const flags = {};
  const fetch = async (url, options = {}) => {
    fetched.push(`${options.method || 'GET'} ${url}`);
    const answer = Object.entries(answers).find(([prefix]) => url.startsWith(prefix))?.[1];
    if (!answer) return { ok: false, status: 404, json: async () => ({}) };
    const value = typeof answer === 'function' ? answer(url, options) : answer;
    return { ok: value.status < 400, status: value.status, json: async () => value.body };
  };
  const module = backendModule('atlassian-auth.js', {
    api: { fetch }, webTrigger: { getUrl: async () => OWN },
    kvs: {
      get: async (key) => store.get(key),
      // As Forge storage: FAIL_IF_EXISTS refuses a key that is there (409).
      set: async (key, value, options) => {
        if (flags.failMark && key.startsWith('handoff:')) throw new Error('Storage is not answering');
        if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
          throw Object.assign(new Error('Key already exists'), { code: 'KEY_ALREADY_EXISTS', responseDetails: { status: 409 } });
        }
        store.set(key, value);
      },
      delete: async (key) => { store.delete(key); },
      setSecret: async (key, value) => { secrets.push({ key, value }); }, getSecret: async () => null, deleteSecret: async () => {}
    },
    createToken: () => 'state-token', hashToken: (text) => `h(${text})`,
    ...oauth, OAUTH_SCOPES: ['read:jira-work'], allSpaces: (spaces) => Object.values(spaces || {}),
    createSession: async (session) => { sessions.push(session); return `session-${sessions.length}`; },
    requestWithDeadline: (fetcher, url, options) => fetcher(url, options),
    // The relay is off here (no AUTH_RELAY_URL); src/lib/relay.js has its own tests.
    makeRelayState: () => { throw new Error('relay is off'); },
    ...door,
    ...handoffRules,
    process: { env },
    console: { warn() {}, error() {} }
  }, ['startDoorSignIn', 'finishDoorSignIn', 'finishHandoff', 'SignInError']);
  return { ...module, store, secrets, sessions, fetched, flags };
}

const SITES = [
  { id: '11111111-aaaa', name: 'kb5k', url: 'https://kb5k.atlassian.net', scopes: ['read:jira-work'] },
  { id: '22222222-bbbb', name: 'mgtechdemo', url: 'https://mgtechdemo.atlassian.net', scopes: ['read:jira-work'] },
  { id: '33333333-cccc', name: 'broken', url: 'https://broken.atlassian.net', scopes: ['read:jira-work'] },
  { id: '44444444-dddd', name: 'wiki', url: 'https://wiki.atlassian.net', scopes: ['read:confluence-content.all'] }
];
const search = (...values) => ({ status: 200, body: { values } });
const withLink = (name, url) => ({ name, properties: { [door.LINK_PROPERTY]: { v: 1, url } } });

test('door sign-in starts with its own state and returns to /go/callback', async () => {
  const a = auth();
  const url = new URL(await a.startDoorSignIn('nonce-1234567890abcdef'));
  assert.equal(url.searchParams.get('redirect_uri'), `${OWN}/go/callback`, 'without the relay, this installation\'s own door callback');
  assert.equal(url.searchParams.get('state'), 'state-token');
  assert.equal(a.store.get('door:h(state-token)').nonce, 'nonce-1234567890abcdef');
  assert.equal([...a.store.keys()].filter((key) => key.startsWith('signin:')).length, 0, 'not a technician sign-in');
});

test('door sign-in: each Jira site asked once with the technician\'s token; only this app\'s links come back; nothing kept', async () => {
  const a = auth({
    pending: { key: 'door:h(state-token)', value: { nonce: 'n1', createdAt: Date.now() } },
    answers: {
      [oauth.TOKEN_URL]: { status: 200, body: { access_token: 'tok', refresh_token: 'r', expires_in: 3600 } },
      [oauth.RESOURCES_URL]: { status: 200, body: SITES },
      [`${oauth.jiraApiBase('11111111-aaaa')}/rest/api/3/project/search`]: search(withLink('Field Visits', KB5K), withLink('Sachin', SACHIN)),
      [`${oauth.jiraApiBase('22222222-bbbb')}/rest/api/3/project/search`]: search(withLink('Field Visits', DEV), withLink('Customer Visit', DEV)),
      [`${oauth.jiraApiBase('33333333-cccc')}/rest/api/3/project/search`]: { status: 500, body: {} }
    }
  });
  const result = await a.finishDoorSignIn({ code: 'code', state: 'state-token' });
  assert.equal(result.nonce, 'n1');
  assert.deepEqual(result.choices, [
    { site: 'kb5k', siteUrl: 'https://kb5k.atlassian.net', link: KB5K, spaces: ['Field Visits'] },
    { site: 'mgtechdemo', siteUrl: 'https://mgtechdemo.atlassian.net', link: DEV, spaces: ['Field Visits', 'Customer Visit'] }
  ]);
  const searches = a.fetched.filter((call) => call.includes('/project/search'));
  assert.equal(searches.length, 3, 'one search per Jira site, none for Confluence');
  assert.ok(searches.every((call) => call.includes(encodeURIComponent(door.LINK_QUERY).replace(/%20/g, '+')) || call.includes('propertyQuery=')));
  assert.deepEqual(a.secrets, [], 'the door keeps no tokens');
  assert.equal(a.store.size, 0, 'the state is used once');
  assert.equal(result.handoff, null, 'no relay key, no hand-off: the technician signs in at the site'); 
  const exchange = a.fetched.find((call) => call.startsWith('POST'));
  assert.ok(exchange.includes(oauth.TOKEN_URL));
});

test('door sign-in refuses an unknown or used state, and a missing client, before any Atlassian call', async () => {
  const a = auth();
  await assert.rejects(a.finishDoorSignIn({ code: 'c', state: 'state-token' }), (error) => error.code === 'expired');
  const old = auth({ pending: { key: 'door:h(state-token)', value: { nonce: 'n', createdAt: Date.now() - 11 * 60000 } } });
  await assert.rejects(old.finishDoorSignIn({ code: 'c', state: 'state-token' }), (error) => error.code === 'expired');
  const none = auth({ env: {} });
  await assert.rejects(none.finishDoorSignIn({ code: 'c', state: 's' }), (error) => error.code === 'setup');
  await assert.rejects(none.startDoorSignIn('n'), (error) => error.code === 'setup');
  for (const x of [a, old, none]) assert.deepEqual(x.fetched, []);
});

const KEY = 'relay-key';
const RELAY_ENV = { ATLASSIAN_CLIENT_ID: 'id', ATLASSIAN_CLIENT_SECRET: 'secret', AUTH_RELAY_KEY: KEY };
const TOKEN_ANSWER = { status: 200, body: { access_token: 'tok', refresh_token: 'r', expires_in: 3600 } };

test('door sign-in reads every page of a site\'s spaces and seals the sign-in for the links it found', async () => {
  const pages = [];
  const a = auth({
    env: RELAY_ENV,
    pending: { key: 'door:h(state-token)', value: { nonce: 'n1', createdAt: Date.now() } },
    answers: {
      [oauth.TOKEN_URL]: TOKEN_ANSWER,
      [oauth.RESOURCES_URL]: { status: 200, body: SITES.slice(0, 1) },
      [`${oauth.jiraApiBase('11111111-aaaa')}/rest/api/3/project/search`]: (url) => {
        const startAt = Number(new URL(url).searchParams.get('startAt'));
        pages.push(startAt);
        const page = Array.from({ length: startAt === 0 ? 50 : 3 }, (_, i) => ({ name: `Other ${startAt + i}` }));
        if (startAt === 50) page.push(withLink('Field Visits', KB5K));
        return { status: 200, body: { isLast: startAt !== 0, values: page } };
      }
    }
  });
  const result = await a.finishDoorSignIn({ code: 'code', state: 'state-token' });
  assert.deepEqual(pages, [0, 50], 'a link on the second page is not dropped');
  assert.deepEqual(result.choices.map((c) => c.link), [KB5K]);
  assert.deepEqual(handoffRules.openHandoff(result.handoff, { key: KEY, link: KB5K }).accessToken, 'tok');
  assert.equal(handoffRules.openHandoff(result.handoff, { key: KEY, link: DEV }), null, 'only for the links it found');
  assert.deepEqual(a.secrets, [], 'the door still keeps no tokens');
});

const INSTALL = 'ari:cloud:jira::site/22222222-bbbb';
const SPACES = { 10001: { key: 'FV' } };
const GRANTED = { permissions: Object.fromEntries(['BROWSE_PROJECTS', 'ASSIGNABLE_USER', 'TRANSITION_ISSUES', 'EDIT_ISSUES', 'ADD_COMMENTS', 'CREATE_ATTACHMENTS', 'WORK_ON_ISSUES']
  .map((key) => [key, { havePermission: true }])) };
const siteAnswers = (permissions = GRANTED, resources = SITES) => ({
  [oauth.RESOURCES_URL]: { status: 200, body: resources },
  [oauth.ME_URL]: { status: 200, body: { account_id: 'acc-1', name: 'Ravi' } },
  [`${oauth.jiraApiBase('22222222-bbbb')}/rest/api/3/mypermissions`]: { status: 200, body: permissions }
});
const sealFor = (links, now) => handoffRules.sealHandoff({ tokens: { accessToken: 'tok', refreshToken: 'r', expiresAt: 1 }, links, key: KEY, now });

test('the site\'s link takes the sealed sign-in once, with the same checks as its own sign-in', async () => {
  const a = auth({ env: RELAY_ENV, answers: siteAnswers() });
  const seal = sealFor([KB5K, OWN]);
  assert.equal(await a.finishHandoff({ seal, installContext: INSTALL, spaces: SPACES }), 'session-1');
  assert.deepEqual(a.sessions[0], { accountId: 'acc-1', displayName: 'Ravi', cloudId: '22222222-bbbb', siteUrl: 'https://mgtechdemo.atlassian.net' });
  assert.deepEqual(a.secrets.map((s) => [s.key, s.value.accessToken]), [['oauth:acc-1', 'tok']], 'kept like any sign-in');
  assert.equal(a.fetched.filter((call) => call.startsWith('POST')).length, 0, 'no code exchange: the door did it');

  const calls = a.fetched.length;
  await assert.rejects(a.finishHandoff({ seal, installContext: INSTALL, spaces: SPACES }), (error) => error.code === 'expired');
  assert.equal(a.fetched.length, calls, 'a used seal is refused before any Atlassian call');
});

test('the site\'s link: the same seal sent twice at the same moment starts one session only', async () => {
  const a = auth({ env: RELAY_ENV, answers: siteAnswers() });
  const seal = sealFor([KB5K, OWN]);
  const results = await Promise.allSettled([
    a.finishHandoff({ seal, installContext: INSTALL, spaces: SPACES }),
    a.finishHandoff({ seal, installContext: INSTALL, spaces: SPACES })
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'expired');
  assert.equal(a.sessions.length, 1);
});

test('the site\'s link: a storage failure while marking the seal used starts no session (fail closed)', async () => {
  const a = auth({ env: RELAY_ENV, answers: siteAnswers() });
  a.flags.failMark = true;
  await assert.rejects(a.finishHandoff({ seal: sealFor([OWN]), installContext: INSTALL, spaces: SPACES }));
  assert.equal(a.sessions.length, 0);
});

test('the site\'s link refuses a seal for another link, an expired one, one without the key, or an unconfigured site', async () => {
  const cases = [
    [{ seal: sealFor([KB5K]) }, 'expired'],
    [{ seal: sealFor([OWN], Date.now() - (handoffRules.HANDOFF_SECONDS + 1) * 1000) }, 'expired'],
    [{ seal: sealFor([OWN]), env: { ...RELAY_ENV, AUTH_RELAY_KEY: '' } }, 'expired'],
    [{ seal: sealFor([OWN]), spaces: {} }, 'not_set_up']
  ];
  for (const [{ seal, env = RELAY_ENV, spaces = SPACES }, code] of cases) {
    const a = auth({ env, answers: siteAnswers() });
    await assert.rejects(a.finishHandoff({ seal, installContext: INSTALL, spaces }), (error) => error.code === code);
    assert.deepEqual(a.fetched, [], code);
    assert.deepEqual(a.sessions, []);
  }
});

test('the site\'s link: a sealed sign-in from someone without this site, or who is not a technician here, starts no session', async () => {
  const other = auth({ env: RELAY_ENV, answers: siteAnswers(GRANTED, SITES.slice(0, 1)) });
  await assert.rejects(other.finishHandoff({ seal: sealFor([OWN]), installContext: INSTALL, spaces: SPACES }), (error) => error.code === 'wrong_site');
  const customer = auth({ env: RELAY_ENV, answers: siteAnswers({ permissions: { BROWSE_PROJECTS: { havePermission: true } } }) });
  await assert.rejects(customer.finishHandoff({ seal: sealFor([OWN]), installContext: INSTALL, spaces: SPACES }), (error) => error.code === 'no_access');
  for (const a of [other, customer]) { assert.deepEqual(a.sessions, []); assert.deepEqual(a.secrets, []); }
});

test('the door page writes the technician page\'s own nonce key', () => {
  assert.match(TECHNICIAN_PAGE_HTML, /nonce: 'fs_nonce'/);
  assert.match(FRONT_DOOR_HTML, /pageNonce: 'fs_nonce'/);
});

// ── The page (src/front-door-page.js) ──────────────────────────────────────

const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(FRONT_DOOR_HTML)[1];

function node(id) {
  const classes = new Set(id === 'banner' || ['signIn', 'opening', 'choose'].includes(id) ? ['hidden'] : []);
  const n = {
    id, children: [], listeners: {}, ownText: '',
    get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(''); },
    set textContent(value) { this.ownText = String(value); this.children = []; },
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } },
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { this.listeners.click?.(); }
  };
  return n;
}

// `site` is the HTTP status the site's own link answers a plain read with
// (null: no connection; 'silent': no answer at all). `answer` is for the hand-off.
function openDoor({ hash = '', local = {}, session = {}, host = `${APP}.hello.atlassian.net`, answer = null, site = 200 } = {}) {
  const posts = [];
  const checks = [];
  const timers = [];
  const registered = [];
  const fetch = async (url, options = {}) => {
    if (options.method !== 'POST') {
      checks.push(url);
      if (site === null) throw new Error('offline');
      if (site === 'silent') return new Promise(() => {});
      return { ok: site < 400, status: site };
    }
    posts.push({ url, options });
    if (!answer) throw new Error('offline');
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
  };
  const nodes = {};
  const get = (id) => (nodes[id] ||= node(id));
  const created = [];
  const storage = (data) => ({ getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: (k) => { delete data[k]; } });
  const nav = { replaced: null, href: null };
  const location = {
    origin: `https://${host}`, hostname: host, pathname: '/x1/DoorToken1234/go', search: '', hash,
    replace: (url) => { nav.replaced = url; },
    set href(url) { nav.href = url; }, get href() { return `https://${host}/x1/DoorToken1234/go${hash}`; }
  };
  const context = {
    navigator: { serviceWorker: { register: async (...call) => { registered.push(call); } } },
    document: { getElementById: get, createElement: (tag) => { const n = node(tag); created.push(n); return n; } },
    location, history: { replaceState() { location.hash = ''; } },
    localStorage: storage(local), sessionStorage: storage(session),
    crypto: { getRandomValues: (bytes) => bytes.fill(7) },
    atob: (text) => Buffer.from(text, 'base64').toString('binary'),
    URLSearchParams, encodeURIComponent, decodeURIComponent, JSON, Array, String, Boolean, Uint8Array, fetch,
    setTimeout: (fn) => timers.push(fn), clearTimeout: () => {}
  };
  vm.runInNewContext(SCRIPT, context);
  const visible = (id) => !get(id).classList.contains('hidden');
  return { get, nav, local, session, created, visible, posts, checks, timers, registered };
}

const encoded = (list) => door.encodeChoices(list);
const choice = (site, link, spaces = ['Field Visits']) => ({ site, siteUrl: `https://${site}.atlassian.net`, link, spaces });

test('door page: a fresh phone sees Sign in; signing in keeps a nonce and goes to /go/start', () => {
  const page = openDoor();
  assert.ok(page.visible('signIn'));
  page.get('signInButton').click();
  const nonce = page.session['fieldtrip.door.nonce'];
  assert.match(nonce, /^[0-9a-f]{48}$/);
  assert.equal(page.nav.href, `https://${APP}.hello.atlassian.net/x1/DoorToken1234/go/start?n=${nonce}`);
});

test('door page: one site → straight there, remembered; several → a choice; none → says so', async () => {
  const one = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('kb5k', KB5K)])}` });
  await settle();
  assert.equal(one.nav.replaced, KB5K);
  assert.equal(one.local['fieldtrip.door.link'], KB5K);
  assert.equal(one.session['fieldtrip.door.nonce'], undefined, 'the nonce is used once');

  const two = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('kb5k', KB5K), choice('mgtechdemo', DEV, ['Field Visits', 'Customer Visit'])])}` });
  assert.equal(two.nav.replaced, null);
  assert.ok(two.visible('choose'));
  const buttons = two.created.filter((n) => n.id === 'button');
  assert.deepEqual(buttons.map((b) => b.textContent), ['kb5kField Visits', 'mgtechdemoField Visits, Customer Visit']);
  buttons[1].click();
  assert.equal(two.nav.replaced, DEV);
  assert.equal(two.local['fieldtrip.door.link'], DEV);

  const none = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([])}` });
  assert.equal(none.nav.replaced, null);
  assert.match(none.get('banner').textContent, /None of your Jira sites has Field Trip/);
});

test('door page: never follows a link that is not this app\'s, nor sites from another tab\'s sign-in', () => {
  const foreign = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('x', SACHIN), choice('y', 'https://evil.example/x1/AbCdEfGh123')])}` });
  assert.equal(foreign.nav.replaced, null);
  assert.match(foreign.get('banner').textContent, /None of your Jira sites/);

  const mismatch = openDoor({ session: { 'fieldtrip.door.nonce': 'mine' }, hash: `#n=theirs&s=${encoded([choice('kb5k', KB5K)])}` });
  assert.equal(mismatch.nav.replaced, null);
  assert.match(mismatch.get('banner').textContent, /could not be confirmed/);

  const planted = openDoor({ local: { 'fieldtrip.door.link': SACHIN } });
  assert.equal(planted.nav.replaced, null, 'a remembered link must be ours too');
  assert.ok(planted.visible('signIn'));
});

test('door page: a remembered site opens straight away; Choose another site forgets it', async () => {
  const page = openDoor({ local: { 'fieldtrip.door.link': KB5K } });
  await settle();
  assert.equal(page.nav.replaced, KB5K);
  page.get('another').click();
  assert.equal(page.local['fieldtrip.door.link'], undefined);
  assert.ok(page.visible('signIn'));
});

test('door page: an error from sign-in is shown in words', () => {
  const page = openDoor({ hash: '#error=denied' });
  assert.equal(page.get('banner').textContent, 'Sign-in was cancelled.');
  assert.ok(page.visible('signIn'));
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const TOKEN = 'S'.repeat(43);

test('door page: one sign-in: the sealed sign-in goes to the site\'s link, which opens signed in through its own nonce check', async () => {
  const page = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('kb5k', KB5K)])}&h=SEAL`, answer: { status: 200, body: { sessionToken: TOKEN } } });
  await settle();
  assert.equal(page.posts.length, 1);
  assert.equal(page.posts[0].url, `${KB5K}/auth/handoff`);
  assert.equal(page.posts[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(page.posts[0].options.body), { handoff: 'SEAL' });
  const nonce = page.session.fs_nonce;
  assert.ok(nonce, 'the technician page\'s nonce is set in this tab');
  assert.equal(page.nav.replaced, `${KB5K}#t=${TOKEN}&n=${nonce}`);
  assert.equal(page.local['fieldtrip.door.link'], KB5K);
});

test('door page: with several sites the seal goes only to the one chosen, once', async () => {
  const page = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('a', KB5K), choice('b', OWN)])}&h=SEAL`, answer: { status: 200, body: { sessionToken: TOKEN } } });
  page.created.filter((n) => n.id === 'button')[1].click();
  await settle();
  assert.deepEqual(page.posts.map((p) => p.url), [`${OWN}/auth/handoff`]);
  page.created.filter((n) => n.id === 'button')[0].click();
  await settle();
  assert.equal(page.posts.length, 1, 'the seal is not sent a second time');
  assert.equal(page.nav.replaced, KB5K, 'the second goes plainly');
});

test('door page: another host, a refused or failed hand-off, or a bad answer: the link opens plainly (sign in there)', async () => {
  const other = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('dev', DEV)])}&h=SEAL`, answer: { status: 200, body: { sessionToken: TOKEN } } });
  await settle();
  assert.deepEqual(other.posts, [], 'a link on another host never gets the seal');
  assert.equal(other.nav.replaced, DEV);

  for (const answer of [{ status: 403, body: { code: 'expired' } }, null, { status: 200, body: { sessionToken: 'x&t=evil' } }, { status: 200, body: {} }]) {
    const page = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('kb5k', KB5K)])}&h=SEAL`, answer });
    await settle();
    assert.equal(page.nav.replaced, KB5K, JSON.stringify(answer));
    assert.equal(page.session.fs_nonce, undefined);
  }

  const remembered = openDoor({ local: { 'fieldtrip.door.link': KB5K }, answer: { status: 200, body: { sessionToken: TOKEN } } });
  await settle();
  assert.deepEqual(remembered.posts, [], 'a remembered site already has its own sign-in');
  assert.equal(remembered.nav.replaced, KB5K);
});

// A site whose app was removed answers 424 on every path (seen 25 Dec on the
// uninstalled development link). Forge gives a live app's failed run the same
// 424, so the door stops there but forgets nothing.
test('door page: a remembered site that no longer answers offers sign-in instead of a dead page', async () => {
  for (const status of [400, 404, 410, 424]) {
    const page = openDoor({ local: { 'fieldtrip.door.link': KB5K }, site: status });
    await settle();
    assert.equal(page.nav.replaced, null, String(status));
    assert.ok(page.visible('signIn'));
    assert.equal(page.get('banner').textContent, 'Field Trip is not answering on that site. Sign in to look again, or ask your Jira admin.');
    assert.equal(page.local['fieldtrip.door.link'], KB5K, 'a passing fault must not lose the site: the next open asks again');
  }
});

test('door page: signing in after a dead site replaces the remembered one', async () => {
  const page = openDoor({
    local: { 'fieldtrip.door.link': OWN }, session: { 'fieldtrip.door.nonce': 'n1' },
    hash: `#n=n1&s=${encoded([choice('kb5k', KB5K)])}&h=SEAL`, answer: { status: 200, body: { sessionToken: TOKEN } }
  });
  await settle();
  assert.equal(page.local['fieldtrip.door.link'], KB5K);
  assert.deepEqual(page.checks, [], 'a sign-in the site took needs no second question');
});

test('door page: a site just found that does not answer says so too', async () => {
  const page = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('kb5k', KB5K)])}&h=SEAL`, answer: { status: 424, body: {} }, site: 424 });
  await settle();
  assert.equal(page.nav.replaced, null);
  assert.match(page.get('banner').textContent, /not answering/);
});

test('door page: no connection, a slow answer or a server fault still opens the site, whose own page works offline', async () => {
  for (const site of [null, 429, 500, 503]) {
    const page = openDoor({ local: { 'fieldtrip.door.link': KB5K }, site });
    await settle();
    assert.equal(page.nav.replaced, KB5K, String(site));
  }
  const silent = openDoor({ local: { 'fieldtrip.door.link': KB5K }, site: 'silent' });
  await settle();
  assert.equal(silent.nav.replaced, null);
  silent.timers.forEach((fire) => fire());
  assert.equal(silent.nav.replaced, KB5K, 'a weak connection waits a few seconds at most');
});

test('door page: the check is one small read of the site\'s own link', async () => {
  const page = openDoor({ local: { 'fieldtrip.door.link': KB5K } });
  await settle();
  assert.deepEqual(page.checks, [`${KB5K}/sw.js`]);
});

test('door page: a site whose page heard from its server last time opens without a check, once', async () => {
  const local = { 'fieldtrip.door.link': KB5K, 'fieldtrip.door.worked': KB5K };
  const page = openDoor({ local, site: 424 });
  assert.equal(page.nav.replaced, KB5K, 'at once');
  assert.deepEqual(page.checks, []);
  // The page did not hear from it this time, so the next open asks.
  const next = openDoor({ local, site: 424 });
  await settle();
  assert.deepEqual(next.checks, [`${KB5K}/sw.js`]);
  assert.equal(next.nav.replaced, null);
  // Another site's note says nothing about this one.
  const other = openDoor({ local: { 'fieldtrip.door.link': KB5K, 'fieldtrip.door.worked': OWN } });
  await settle();
  assert.equal(other.checks.length, 1);
});

test('door page: a site that refuses the person says why here, and is not remembered', async () => {
  const reasons = { no_access: /kb5k: Your account is not a technician/, not_set_up: /kb5k: Field Trip is not set up/, wrong_site: /kb5k: Your Atlassian account does not have access/ };
  for (const [code, words] of Object.entries(reasons)) {
    const page = openDoor({ session: { 'fieldtrip.door.nonce': 'n1' }, hash: `#n=n1&s=${encoded([choice('kb5k', KB5K)])}&h=SEAL`, answer: { status: 403, body: { code } } });
    await settle();
    assert.equal(page.nav.replaced, null, code);
    assert.match(page.get('banner').textContent, words);
    assert.ok(page.visible('signIn'));
    assert.equal(page.local['fieldtrip.door.link'], undefined);
  }
});

test('door page: it is kept on the phone by the technician page\'s worker, for its own address only', () => {
  const link = `https://${APP}.hello.atlassian.net/x1/DoorToken1234`;
  assert.deepEqual(JSON.parse(JSON.stringify(openDoor().registered)), [[`${link}/sw.js`, { scope: `${link}/go` }]]);
});

test('door page: Choose another site while it is still opening stays here', async () => {
  const page = openDoor({ local: { 'fieldtrip.door.link': KB5K }, site: 'silent' });
  page.get('another').click();
  page.timers.forEach((fire) => fire());
  await settle();
  assert.equal(page.nav.replaced, null);
  assert.ok(page.visible('signIn'));
});
