// The front door's page (<link>/go; rules in src/lib/front-door.js).
//
// One link for every technician: they sign in with Atlassian once, and the
// door sends them to their own site's technician app, signed in: it gives
// that link the door's sealed sign-in (POST /auth/handoff, src/lib/handoff.js)
// and opens it through the page's own #t=..&n=.. sign-in, nonce check
// included. Only for a link on this door's own origin (the same Forge host),
// which shares this tab's sessionStorage; any other link, or a hand-off that
// fails, opens normally and the technician signs in there. The phone
// remembers the site it was sent to, so the next open goes straight there.
//
// Before opening a link it asks it for one small file: a site whose app was
// removed answers 424 on every path, and would leave the technician on a
// dead page at every open. The door then offers sign-in. Forge also answers
// 424 when a live app fails once, so the site stays remembered and the next
// open asks again. No connection or a slow one opens the link as before: its
// page is kept on the phone. Not asked when that site's page had an answer
// from its server since the last open (it notes so on the phone), so a normal
// open costs no extra call. The door page itself is kept on the phone too, by
// the technician page's service worker.
//
// A site that refuses the sign-in (not a technician there, not set up) is
// named with the reason here; its own page could only offer sign-in again.
//
// Same rules as the technician page: self-contained, served under the strict
// Content-Security-Policy in lib/http.js, names from Jira inserted with
// `textContent`. A link is followed only when it is this app's own technician
// link (the door's app id, /x1/<token>), so nothing in the URL fragment or in
// storage can send a technician elsewhere.

export const FRONT_DOOR_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#FFFFFF">
<title>Field Trip</title>
<style>
  :root { --text: #172B4D; --text-subtle: #44546F; --text-subtlest: #626F86; --border: #DCDFE4;
          --brand: #0C66E4; --brand-hover: #0055CC; --neutral: #091E420F; --neutral-pressed: #091E4224;
          --danger-text: #AE2E24; --danger-bg: #FFECEB; --focus: #388BFF; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", Ubuntu, sans-serif; color: var(--text); }
  :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 4px; }
  .wrap { max-width: 480px; margin: 0 auto; padding: 48px 20px; }
  h1 { font-size: 24px; line-height: 28px; margin: 0 0 8px; }
  p { margin: 0 0 16px; color: var(--text-subtle); }
  .btn { font: inherit; font-weight: 600; min-height: 48px; padding: 0 18px; border-radius: 6px; border: 0; cursor: pointer;
         background: var(--neutral); color: var(--text); width: 100%; }
  .btn:hover { background: var(--neutral-pressed); }
  .btn.primary { background: var(--brand); color: #fff; }
  .btn.primary:hover { background: var(--brand-hover); }
  .link { font: inherit; background: none; border: 0; padding: 0; color: var(--brand); cursor: pointer; margin-top: 16px; }
  .banner { padding: 12px 16px; border-radius: 6px; background: var(--danger-bg); color: var(--danger-text); margin: 0 0 16px; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .site { display: block; width: 100%; text-align: left; padding: 12px 16px; border: 1px solid var(--border); border-radius: 6px; background: #fff; font: inherit; color: var(--text); cursor: pointer; }
  .site:hover { background: var(--neutral); }
  .site strong { display: block; }
  .site span { font-size: 14px; color: var(--text-subtlest); }
  .hidden { display: none !important; }
</style>
</head>
<body>
<main class="wrap">
  <h1>Field Trip</h1>
  <div id="banner" class="banner hidden" role="alert"></div>
  <section id="signIn" class="hidden">
    <p>Sign in with your Atlassian account and choose your Jira site.</p>
    <button id="signInButton" type="button" class="btn primary">Sign in with Atlassian</button>
  </section>
  <section id="opening" class="hidden">
    <p id="openingText">Opening Field Trip…</p>
    <button id="another" type="button" class="link">Choose another site</button>
  </section>
  <section id="choose" class="hidden">
    <p>Choose your site.</p>
    <ul id="sites"></ul>
  </section>
</main>
<script>
(function () {
  'use strict';
  var STORE = { nonce: 'fieldtrip.door.nonce', link: 'fieldtrip.door.link',
                // The link whose page last heard from its server (written there).
                worked: 'fieldtrip.door.worked',
                // The technician page's sign-in nonce (STORE.nonce in technician-page.js).
                pageNonce: 'fs_nonce' };
  var SESSION = /^[A-Za-z0-9_-]{20,200}$/;
  // Answers of a link with no app behind it, and the longest wait for one.
  var NO_APP = [400, 404, 410, 424];
  var CHECK_MS = 4000;
  var handoff = null;
  var opening = 0;
  var ERRORS = {
    setup: 'Sign-in is not set up yet. Ask your Jira admin.',
    denied: 'Sign-in was cancelled.',
    expired: 'Sign-in took too long. Please try again.',
    failed: 'Sign-in failed. Please try again.',
    silent: 'Field Trip is not answering on that site. Sign in to look again, or ask your Jira admin.',
    mismatch: 'Sign-in could not be confirmed on this device. Please try again.',
    none: 'None of your Jira sites has Field Trip for you yet. Ask your Jira admin.',
    wrong_site: 'Your Atlassian account does not have access to that Jira site.',
    no_access: 'Your account is not a technician in any Field Trip space there. Ask your Jira admin to make you assignable, or sign in and choose another site.',
    not_set_up: 'Field Trip is not set up on that site yet. Ask your Jira admin to open Apps → Field Trip → Set up.'
  };
  var base = location.origin + location.pathname.replace(/\/+$/, '').replace(/\/go$/, '');
  var appId = location.hostname.split('.')[0];
  var LINK = /^https:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.hello\.atlassian(-dev)?\.net\/x1\/[A-Za-z0-9_-]{8,200}$/;

  function $(id) { return document.getElementById(id); }
  function show(id) { ['signIn', 'opening', 'choose'].forEach(function (name) { $(name).classList.toggle('hidden', name !== id); }); }
  function read(store, key) { try { return store.getItem(key); } catch (e) { return null; } }
  function write(store, key, value) { try { if (value === null) store.removeItem(key); else store.setItem(key, value); } catch (e) {} }
  function banner(text) { $('banner').textContent = text; $('banner').classList.remove('hidden'); }

  // Only this app's own technician link (same app id as this door).
  function ours(link) {
    var match = LINK.exec(typeof link === 'string' ? link : '');
    return Boolean(match && match[1] === appId);
  }

  function go(link, site) {
    if (!ours(link)) { banner(ERRORS.failed); show('signIn'); return; }
    write(localStorage, STORE.link, link);
    $('openingText').textContent = site ? 'Opening Field Trip on ' + site + '…' : 'Opening Field Trip…';
    show('opening');
    var turn = ++opening;
    var sealed = handoff;
    handoff = null;
    // Another host: the page's own rules (CSP) let it ask nothing there.
    if (link.indexOf(location.origin + '/') !== 0) { location.replace(link); return; }
    if (!sealed) {
      // Used up here: a site that has stopped answering is asked next time.
      var worked = read(localStorage, STORE.worked) === link;
      write(localStorage, STORE.worked, null);
      if (worked) location.replace(link); else openLink(link, turn);
      return;
    }
    fetch(link + '/auth/handoff', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoff: sealed })
    }).then(function (response) {
      return response.json().catch(function () { return null; });
    }).then(function (answer) {
      var token = answer && answer.sessionToken;
      var refused = answer && ['wrong_site', 'no_access', 'not_set_up'].indexOf(answer.code) !== -1;
      if (!refused && (typeof token !== 'string' || !SESSION.test(token))) { openLink(link, turn); return; }
      if (turn !== opening) return;
      if (refused) {
        opening += 1;
        write(localStorage, STORE.link, null);
        banner((site ? site + ': ' : '') + ERRORS[answer.code]);
        show('signIn');
        return;
      }
      var nonce = randomId();
      write(sessionStorage, STORE.pageNonce, nonce);
      location.replace(link + '#t=' + token + '&n=' + nonce);
    }).catch(function () { openLink(link, turn); });
  }

  // Open a link that has an app behind it, unless another choice was made meanwhile.
  function openLink(link, turn) {
    function leave() { if (turn === opening) { opening += 1; location.replace(link); } }
    setTimeout(leave, CHECK_MS);
    fetch(link + '/sw.js', { credentials: 'omit', cache: 'no-store' }).then(function (response) {
      if (NO_APP.indexOf(response.status) === -1) { leave(); return; }
      if (turn !== opening) return;
      opening += 1;
      banner(ERRORS.silent);
      show('signIn');
    }).catch(leave);
  }

  function randomId() {
    var bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function signIn() {
    var nonce = randomId();
    write(sessionStorage, STORE.nonce, nonce);
    location.href = base + '/go/start?n=' + encodeURIComponent(nonce);
  }

  function decode(text) {
    try {
      var json = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
      var list = JSON.parse(decodeURIComponent(Array.prototype.map.call(json, function (c) {
        return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
      }).join('')));
      return Array.isArray(list) ? list.filter(function (item) { return item && ours(item.l); }) : [];
    } catch (e) {
      return [];
    }
  }

  function choose(list) {
    var ul = $('sites');
    ul.textContent = '';
    list.forEach(function (item) {
      var li = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'site';
      var name = document.createElement('strong');
      name.textContent = String(item.n || item.u || 'Jira site');
      var spaces = document.createElement('span');
      spaces.textContent = (Array.isArray(item.s) ? item.s : []).map(String).join(', ');
      button.appendChild(name);
      button.appendChild(spaces);
      button.addEventListener('click', function () { go(item.l, String(item.n || '')); });
      li.appendChild(button);
      ul.appendChild(li);
    });
    show('choose');
  }

  // Kept on the phone like the technician page, so the one link opens at once.
  if (navigator.serviceWorker) navigator.serviceWorker.register(base + '/sw.js', { scope: base + '/go' }).catch(function () {});

  $('signInButton').addEventListener('click', signIn);
  $('another').addEventListener('click', function () { opening += 1; write(localStorage, STORE.link, null); show('signIn'); });

  var hash = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);

  var error = hash.get('error');
  if (error) { banner(ERRORS[error] || ERRORS.failed); show('signIn'); return; }

  if (hash.has('s')) {
    var expected = read(sessionStorage, STORE.nonce);
    write(sessionStorage, STORE.nonce, null);
    if (!expected || hash.get('n') !== expected) { banner(ERRORS.mismatch); show('signIn'); return; }
    handoff = hash.get('h');
    var list = decode(hash.get('s'));
    if (!list.length) { banner(ERRORS.none); show('signIn'); return; }
    if (list.length === 1) { go(list[0].l, String(list[0].n || '')); return; }
    choose(list);
    return;
  }

  // A phone that was sent somewhere before goes straight back there.
  var remembered = read(localStorage, STORE.link);
  if (ours(remembered)) { go(remembered); return; }
  show('signIn');
})();
</script>
</body>
</html>`;
