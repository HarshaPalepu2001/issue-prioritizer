// The HTML for the technician web app (served by technician-app.js).
//
// One self-contained page: no build step and no external scripts or fonts,
// so it works under the strict Content-Security-Policy in lib/http.js. All
// text from Jira is inserted with `textContent`, never `innerHTML`.
//
// What the technician does here, all day:
//   Sign in with Atlassian → Start my day → follow the route → "I've
//   arrived" (or accept the automatic arrival prompt) → notes / status →
//   Complete job → next job → End my day.
//
// Keeping load low:
//   - GPS fixes are thinned on the phone (a point every 30 m or 2 minutes)
//     and sent in batches: every 2 minutes while moving, every 10 minutes
//     while standing still. Unsent points survive being offline.
//   - The job list is only re-fetched when an upload's reply says it changed,
//     after the technician changes a job, or when they press Refresh.
//
// Written with String.raw so regular expressions keep their backslashes.
// The script must not contain backticks or "${".

export const TECHNICIAN_PAGE_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0C66E4">
<title>Field jobs</title>
<style>
  :root {
    --text: #172B4D; --subtle: #626F86; --border: #DFE1E6; --bg: #F7F8F9;
    --card: #FFFFFF; --brand: #0C66E4; --brand-bg: #E9F2FF; --danger: #AE2E24;
    --danger-bg: #FFECEB; --ok: #216E4E; --ok-bg: #DCFFF1; --warn-bg: #FFF7D6;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
         color: var(--text); background: var(--bg); font-size: 15px; line-height: 1.4; }
  header { background: var(--card); border-bottom: 1px solid var(--border); padding: 12px 16px;
           position: sticky; top: 0; z-index: 5; }
  header h1 { font-size: 18px; margin: 0; }
  header p { margin: 2px 0 0; color: var(--subtle); font-size: 13px; }
  main { max-width: 720px; margin: 0 auto; padding: 16px; padding-bottom: 40px; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .spacer { flex: 1; }
  .banner { border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; background: var(--brand-bg); }
  .banner.ok { background: var(--ok-bg); color: var(--ok); }
  .banner.error { background: var(--danger-bg); color: var(--danger); }
  .banner.warn { background: var(--warn-bg); }
  button, .button { font: inherit; border: 1px solid var(--border); background: var(--card);
         color: var(--text); border-radius: 6px; padding: 9px 14px; cursor: pointer;
         text-decoration: none; display: inline-block; text-align: center; }
  button.primary, .button.primary { background: var(--brand); border-color: var(--brand); color: #fff; }
  button.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
  button.big { padding: 13px 20px; font-size: 16px; font-weight: 600; }
  button.link { border: none; background: none; color: var(--brand); padding: 6px; }
  button:disabled { opacity: .6; cursor: default; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px;
          padding: 14px; margin-bottom: 12px; }
  .card.center { text-align: center; padding: 28px 18px; }
  .card.active { border: 2px solid var(--ok); }
  .card.duty.on { border-left: 5px solid var(--ok); }
  .card h2 { font-size: 16px; margin: 6px 0 4px; }
  .meta { color: var(--subtle); font-size: 13px; }
  .key { font-weight: 700; }
  .order { display: inline-flex; width: 26px; height: 26px; border-radius: 50%; align-items: center;
           justify-content: center; background: var(--brand); color: #fff; font-weight: 700; font-size: 13px; }
  .pill { display: inline-block; font-size: 12px; font-weight: 600; border-radius: 4px;
          padding: 1px 6px; background: #DFE1E6; }
  .pill.urgent { background: var(--danger-bg); color: var(--danger); }
  .pill.ok { background: var(--ok-bg); color: var(--ok); }
  .eta { font-weight: 600; color: var(--brand); margin-top: 6px; }
  .actions { margin-top: 10px; }
  .actions > * { flex: 1 1 auto; }
  .toolbar { margin: 18px 0 8px; }
  .sheet { position: fixed; inset: 0; background: rgba(9, 30, 66, .54); display: flex;
           align-items: flex-end; justify-content: center; z-index: 10; }
  .sheet-body { background: var(--card); width: 100%; max-width: 720px; border-radius: 14px 14px 0 0;
                padding: 18px 16px calc(18px + env(safe-area-inset-bottom)); max-height: 90vh; overflow: auto; }
  .sheet-body h2 { margin: 0 0 4px; font-size: 18px; }
  select, textarea { font: inherit; width: 100%; padding: 10px; border: 1px solid var(--border);
          border-radius: 6px; margin: 6px 0; background: #fff; color: var(--text); }
  textarea { min-height: 90px; resize: vertical; }
  label.check { display: flex; gap: 8px; align-items: center; font-size: 14px; margin: 6px 0 12px; }
  .hidden { display: none !important; }
  .muted-list { color: var(--subtle); font-size: 13px; text-align: center; padding: 18px; }
</style>
</head>
<body>
<header>
  <div class="row">
    <div>
      <h1>Field jobs</h1>
      <p id="who">Field service technician app</p>
    </div>
    <span class="spacer"></span>
    <button id="signOut" class="link hidden" type="button">Sign out</button>
  </div>
</header>

<main>
  <div id="banner" class="banner hidden" role="status"></div>

  <section id="signedOut" class="hidden">
    <div class="card center">
      <h2>Sign in to see your jobs</h2>
      <p class="meta">Use your Atlassian account, the same one you use for Jira.</p>
      <button id="signIn" class="primary big" type="button">Sign in with Atlassian</button>
      <p id="setupHelp" class="meta hidden"></p>
    </div>
  </section>

  <section id="signedIn" class="hidden">
    <div id="dutyCard" class="card duty">
      <div class="row">
        <div>
          <strong id="dutyTitle">Off duty</strong>
          <div id="dutyMeta" class="meta">Start your day to share your location and plan your route.</div>
        </div>
        <span class="spacer"></span>
        <button id="dutyButton" class="primary big" type="button">Start my day</button>
      </div>
      <p id="dutyHint" class="meta hidden">Keep this screen open while you work. Location sharing pauses if you lock the phone or switch apps.</p>
    </div>

    <div class="row toolbar">
      <strong id="jobsTitle">Your jobs</strong>
      <span class="spacer"></span>
      <button id="refresh" type="button">Refresh</button>
    </div>
    <div id="jobs"><div class="muted-list">Loading your jobs…</div></div>
  </section>
</main>

<div id="sheet" class="sheet hidden" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
  <div class="sheet-body">
    <h2 id="sheetTitle"></h2>
    <p id="sheetText" class="meta"></p>
    <div id="sheetContent"></div>
  </div>
</div>

<script>
(function () {
  'use strict';

  // ── Settings ──────────────────────────────────────────────────────────
  var KEEP_EVERY_METERS = 30;          // keep a point after moving this far
  var KEEP_EVERY_MS = 2 * 60000;       // ...or after this long standing still
  var SEND_MOVING_MS = 2 * 60000;      // upload interval while moving
  var SEND_STILL_MS = 10 * 60000;      // upload interval while stationary
  var MOVING_SPEED = 1.5;              // metres per second
  var MAX_ACCURACY = 200;              // ignore fixes less accurate than this
  var ARRIVAL_METERS = 150;            // "you are at the customer" radius
  var ARRIVAL_FIXES = 2;               // consecutive fixes inside the radius
  var MAX_BATCH = 60;                  // points per upload (server limit)
  var MAX_PENDING = 500;               // points kept while offline
  var STALE_AFTER_MS = 10 * 60000;     // refresh jobs after this long hidden

  var STORE = {
    session: 'fs_session', nonce: 'fs_nonce', pending: 'fs_pending_points',
    active: 'fs_active_job', dismissed: 'fs_arrival_dismissed'
  };

  var base = location.origin + location.pathname.replace(/\/+$/, '');

  var state = {
    token: null, me: null, onDuty: false, jobs: [], version: null, plannedAt: null,
    watchId: null, lastFix: null, lastKept: null, moving: false,
    pending: [], lastSentAt: 0, sending: false, offline: false,
    wakeLock: null, nearCounts: {}, activeKey: null, hiddenAt: 0, sheetOpen: false
  };

  // ── Small helpers ─────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }

  function read(storage, key) {
    try { return storage.getItem(key); } catch (e) { return null; }
  }
  function write(storage, key, value) {
    try {
      if (value === null) storage.removeItem(key); else storage.setItem(key, value);
    } catch (e) { /* private mode: keep working without storage */ }
  }

  // Build an element. Text always goes in through textContent.
  function el(tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (name) { node[name] = props[name]; });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function show(node, visible) { node.classList.toggle('hidden', !visible); }

  function timeText(date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function randomId() {
    var bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode.apply(null, bytes))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function metersBetween(a, b) {
    var rad = Math.PI / 180;
    var dLat = (b.latitude - a.latitude) * rad;
    var dLon = (b.longitude - a.longitude) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }

  function hasCoordinates(job) {
    return typeof job.latitude === 'number' && typeof job.longitude === 'number';
  }

  var bannerTimer = null;
  function banner(kind, text, hideAfterMs) {
    var node = $('banner');
    node.className = 'banner' + (kind ? ' ' + kind : '');
    node.textContent = text;
    show(node, Boolean(text));
    clearTimeout(bannerTimer);
    if (hideAfterMs) bannerTimer = setTimeout(function () { show(node, false); }, hideAfterMs);
  }

  // ── API ───────────────────────────────────────────────────────────────
  function api(method, path, body, options) {
    var headers = { Authorization: 'Bearer ' + state.token };
    if (body) headers['Content-Type'] = 'application/json';

    return fetch(base + path, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      keepalive: Boolean(options && options.keepalive),
      cache: 'no-store'
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.status === 401 && data.signIn) {
          signedOutLocally(data.error || 'Please sign in again.');
          throw new Error(data.error || 'Please sign in again.');
        }
        if (!response.ok) throw new Error(data.error || 'Something went wrong (' + response.status + ').');
        return data;
      });
    });
  }

  // ── Sign in / out ─────────────────────────────────────────────────────
  var SIGN_IN_ERRORS = {
    setup: 'Sign-in is not set up yet. Ask your Jira admin to finish the app setup.',
    denied: 'Sign-in was cancelled.',
    wrong_site: 'Your Atlassian account does not have access to this company\'s Jira site.',
    no_access: 'Your account is not set up as a technician on the field service project in Jira. Ask your Jira admin to make you assignable there.',
    expired: 'Sign-in took too long. Please try again.',
    failed: 'Sign-in failed. Please try again.',
    mismatch: 'Sign-in could not be confirmed on this device. Please try again.'
  };

  function readSignInResult() {
    var hash = new URLSearchParams(location.hash.slice(1));
    if (!location.hash) return;
    history.replaceState(null, '', location.pathname + location.search);

    var error = hash.get('error');
    if (error) {
      banner('error', SIGN_IN_ERRORS[error] || SIGN_IN_ERRORS.failed);
      if (error === 'setup') {
        $('setupHelp').textContent = 'Admin: register this callback URL in the Atlassian developer console: ' +
          base + '/auth/callback';
        show($('setupHelp'), true);
      }
      return;
    }

    var token = hash.get('t');
    var nonce = hash.get('n');
    var expected = read(sessionStorage, STORE.nonce);
    write(sessionStorage, STORE.nonce, null);

    if (token && nonce && expected && nonce === expected) {
      write(localStorage, STORE.session, token);
    } else if (token) {
      banner('error', SIGN_IN_ERRORS.mismatch);
    }
  }

  function startSignIn() {
    var nonce = randomId();
    write(sessionStorage, STORE.nonce, nonce);
    location.href = base + '/auth/start?n=' + encodeURIComponent(nonce);
  }

  function signedOutLocally(message) {
    stopTracking();
    state.token = null;
    state.me = null;
    write(localStorage, STORE.session, null);
    show($('signedIn'), false);
    show($('signOut'), false);
    show($('signedOut'), true);
    $('who').textContent = 'Field service technician app';
    if (message) banner('warn', message);
  }

  function signOut() {
    var finish = function () {
      api('POST', '/api/signout', {}).catch(function () {}).then(function () {
        signedOutLocally('');
        banner('ok', 'You are signed out.', 4000);
      });
    };
    if (state.onDuty) endDay().then(finish, finish); else finish();
  }

  // ── Start ─────────────────────────────────────────────────────────────
  function start() {
    readSignInResult();
    state.token = read(localStorage, STORE.session);
    state.activeKey = read(localStorage, STORE.active);
    try { state.pending = JSON.parse(read(localStorage, STORE.pending) || '[]'); } catch (e) { state.pending = []; }

    if (!state.token) {
      show($('signedOut'), true);
      return;
    }

    api('GET', '/api/me').then(function (me) {
      state.me = me;
      state.version = me.jobsVersion;
      $('who').textContent = me.displayName;
      show($('signedIn'), true);
      show($('signOut'), true);

      if (me.onDuty) {
        // The day was started earlier (or on another visit): carry on.
        state.onDuty = true;
        startTracking();
      }
      renderDuty();
      return loadJobs();
    }).catch(function (error) {
      if (state.token) banner('error', error.message);
    });
  }

  // ── The working day ───────────────────────────────────────────────────
  function currentPosition() {
    return new Promise(function (resolve, reject) {
      if (!('geolocation' in navigator)) {
        reject(new Error('This browser cannot share location.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(function (position) {
        resolve(toPoint(position));
      }, function (error) {
        reject(new Error(error.code === 1
          ? 'Location permission is off. Allow location for this site in your browser settings, then try again.'
          : 'Could not get your location. Move to open sky and try again.'));
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    });
  }

  function toPoint(position) {
    return {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy: position.coords.accuracy,
      speed: position.coords.speed,
      recordedAt: new Date(position.timestamp || Date.now()).toISOString()
    };
  }

  function uploadPoint(point) {
    return { latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracy, recordedAt: point.recordedAt };
  }

  function startDay() {
    var button = $('dutyButton');
    button.disabled = true;
    button.textContent = 'Finding you…';

    currentPosition().then(function (point) {
      state.lastFix = point;
      return api('POST', '/api/day/start', { points: [uploadPoint(point)] }).then(function (reply) {
        if (state.me) state.me.dayStartedAt = reply.dayStartedAt;
        state.onDuty = true;
        state.lastSentAt = Date.now();
        startTracking();
        renderDuty();
        banner('ok', 'You are on duty. Your route is ready below.', 5000);
        return loadJobs();
      });
    }).catch(function (error) {
      banner('error', error.message);
    }).then(function () {
      button.disabled = false;
      renderDuty();
    });
  }

  function endDay() {
    var points = state.pending.slice(-MAX_BATCH).map(uploadPoint);
    return api('POST', '/api/day/end', { points: points }).then(function () {
      state.onDuty = false;
      setPending([]);
      stopTracking();
      setActive(null);
      renderDuty();
      renderJobs();
      banner('ok', 'Day ended. Location sharing is off.', 5000);
    }).catch(function (error) {
      banner('error', error.message);
    });
  }

  function renderDuty() {
    var on = state.onDuty;
    $('dutyCard').classList.toggle('on', on);
    $('dutyTitle').textContent = on ? 'On duty' : 'Off duty';
    var button = $('dutyButton');
    if (!button.disabled) button.textContent = on ? 'End my day' : 'Start my day';
    button.className = on ? 'big' : 'primary big';
    show($('dutyHint'), on);

    if (!on) {
      $('dutyMeta').textContent = 'Start your day to share your location and plan your route.';
      return;
    }

    var parts = [];
    if (state.me && state.me.dayStartedAt) parts.push('since ' + timeText(new Date(state.me.dayStartedAt)));
    if (state.lastSentAt) parts.push('location sent ' + timeText(new Date(state.lastSentAt)));
    if (state.pending.length) parts.push(state.pending.length + ' point(s) waiting');
    if (state.offline) parts.push('offline, will retry');
    $('dutyMeta').textContent = parts.join(' · ') || 'Sharing your location';
  }

  // ── Location tracking (only while on duty and the page is open) ──────
  function startTracking() {
    if (state.watchId !== null || !('geolocation' in navigator)) return;

    state.watchId = navigator.geolocation.watchPosition(onFix, function (error) {
      if (error.code === 1) banner('error', 'Location permission is off, so your position is not being shared.');
    }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 60000 });

    keepScreenOn();
  }

  function stopTracking() {
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
    if (state.wakeLock) state.wakeLock.release().catch(function () {});
    state.wakeLock = null;
  }

  function keepScreenOn() {
    if (!state.onDuty || state.wakeLock || !('wakeLock' in navigator) || document.hidden) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      state.wakeLock = lock;
      lock.addEventListener('release', function () { state.wakeLock = null; });
    }).catch(function () { /* not allowed right now (e.g. low battery) */ });
  }

  function setPending(points) {
    state.pending = points.slice(-MAX_PENDING);
    write(localStorage, STORE.pending, JSON.stringify(state.pending));
  }

  function onFix(position) {
    var fix = toPoint(position);
    state.lastFix = fix;
    if (fix.accuracy > MAX_ACCURACY) return;

    var last = state.lastKept;
    var moved = last ? metersBetween(last, fix) : Infinity;
    var elapsed = last ? Date.parse(fix.recordedAt) - Date.parse(last.recordedAt) : Infinity;

    if (moved >= KEEP_EVERY_METERS || elapsed >= KEEP_EVERY_MS) {
      var speed = last && elapsed > 0 ? moved / (elapsed / 1000) : 0;
      state.moving = (typeof fix.speed === 'number' && fix.speed > MOVING_SPEED) || speed > MOVING_SPEED;
      state.lastKept = fix;
      setPending(state.pending.concat([uploadPoint(fix)]));
    }

    checkArrival(fix);
    sendIfDue();
    renderDuty();
  }

  function sendIfDue() {
    if (!state.onDuty || state.sending || state.pending.length === 0) return;
    var interval = state.moving ? SEND_MOVING_MS : SEND_STILL_MS;
    if (Date.now() - state.lastSentAt >= interval) sendPoints(false);
  }

  function sendPoints(keepalive) {
    if (state.sending || state.pending.length === 0) return Promise.resolve();
    state.sending = true;

    var batch = state.pending.slice(0, MAX_BATCH);
    return api('POST', '/api/location', { points: batch, jobsVersion: state.version }, { keepalive: keepalive })
      .then(function (reply) {
        setPending(state.pending.slice(batch.length));
        state.lastSentAt = Date.now();
        state.offline = false;

        if (!reply.onDuty) {
          // The day was ended on another device.
          state.onDuty = false;
          stopTracking();
        } else if (reply.jobsChanged) {
          loadJobs(true);
        }
      })
      .catch(function () {
        // Keep the points; try again in a minute.
        state.offline = true;
        state.lastSentAt = Date.now() - (state.moving ? SEND_MOVING_MS : SEND_STILL_MS) + 60000;
      })
      .then(function () {
        state.sending = false;
        renderDuty();
        // A backlog from being offline goes out in several batches.
        if (!state.offline && state.pending.length >= MAX_BATCH) sendPoints(false);
      });
  }

  // ── Jobs ──────────────────────────────────────────────────────────────
  function loadJobs(changedByDispatcher) {
    var query = '';
    if (state.lastFix) {
      query = '?lat=' + encodeURIComponent(state.lastFix.latitude) + '&lon=' + encodeURIComponent(state.lastFix.longitude);
    }

    var before = {};
    state.jobs.forEach(function (job) { before[job.key] = true; });

    return api('GET', '/api/jobs' + query).then(function (data) {
      var hadJobs = state.jobs.length > 0 || changedByDispatcher;
      state.jobs = data.jobs || [];
      state.version = data.version;
      state.plannedAt = data.plannedAt;

      if (state.activeKey && !state.jobs.some(function (job) { return job.key === state.activeKey; })) {
        setActive(null);
      }

      var added = state.jobs.filter(function (job) { return !before[job.key]; });
      if (hadJobs && added.length) {
        banner('warn', (added.length === 1 ? 'New job assigned: ' : 'New jobs assigned: ') +
          added.map(function (job) { return job.key; }).join(', ') + '. Your route has been updated.');
      } else if (changedByDispatcher) {
        banner('', 'Your job list was updated.', 5000);
      }

      renderJobs();
    }).catch(function (error) {
      banner('error', error.message);
    });
  }

  function setActive(key) {
    state.activeKey = key;
    write(localStorage, STORE.active, key);
  }

  function priorityPill(priority) {
    var urgent = priority === 'Highest' || priority === 'High' || priority === 'Critical' || priority === 'Blocker';
    return el('span', { className: 'pill' + (urgent ? ' urgent' : ''), textContent: priority });
  }

  function etaText(job) {
    if (!state.onDuty || job.etaMinutes === null || job.etaMinutes === undefined || !state.plannedAt) return '';
    var eta = new Date(Date.parse(state.plannedAt) + job.etaMinutes * 60000);
    var parts = ['ETA ' + timeText(eta)];
    if (job.travelMinutes !== null) parts.push('≈' + Math.max(1, job.travelMinutes) + ' min drive');
    if (job.distanceKm !== null) parts.push(job.distanceKm + ' km');
    return parts.join(' · ');
  }

  function mapsUrl(job) {
    var destination = hasCoordinates(job) ? job.latitude + ',' + job.longitude : (job.formattedAddress || job.address);
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(destination);
  }

  function jiraUrl(job) {
    var site = state.me && state.me.siteUrl;
    return site && /^https:\/\//.test(site) ? site.replace(/\/+$/, '') + '/browse/' + encodeURIComponent(job.key) : null;
  }

  function renderJobs() {
    var list = $('jobs');
    clear(list);
    $('jobsTitle').textContent = state.onDuty ? 'Today\'s route' : 'Your jobs';

    if (state.jobs.length === 0) {
      list.appendChild(el('div', { className: 'muted-list', textContent: 'No open jobs are assigned to you.' }));
      return;
    }

    if (!state.onDuty) {
      list.appendChild(el('div', { className: 'muted-list', textContent: 'Most urgent first. Start your day to plan the route.' }));
    }

    // The job being worked on stays at the top.
    var jobs = state.jobs.slice().sort(function (a, b) {
      return (b.key === state.activeKey) - (a.key === state.activeKey);
    });

    var stop = 0;
    jobs.forEach(function (job) {
      var active = job.key === state.activeKey;
      if (!active) stop += 1;
      var jira = jiraUrl(job);
      var eta = active ? '' : etaText(job);

      var actions = active
        ? [
            el('button', { type: 'button', className: 'primary', textContent: 'Complete job', onclick: function () { openStatusSheet(job, true); } }),
            el('button', { type: 'button', textContent: 'Add note', onclick: function () { openNoteSheet(job); } }),
            el('button', { type: 'button', textContent: 'Update status', onclick: function () { openStatusSheet(job, false); } })
          ]
        : [
            el('a', { className: 'button primary', href: mapsUrl(job), target: '_blank', rel: 'noopener noreferrer', textContent: 'Navigate' }),
            el('button', { type: 'button', textContent: 'I\'ve arrived', onclick: function () { confirmArrival(job, false); } }),
            el('button', { type: 'button', textContent: 'Add note', onclick: function () { openNoteSheet(job); } }),
            el('button', { type: 'button', textContent: 'Update status', onclick: function () { openStatusSheet(job, false); } })
          ];

      list.appendChild(el('div', { className: 'card' + (active ? ' active' : '') }, [
        el('div', { className: 'row' }, [
          state.onDuty && !active ? el('span', { className: 'order', textContent: String(stop) }) : null,
          el('span', { className: 'key', textContent: job.key }),
          priorityPill(job.priority),
          el('span', { className: 'pill' + (active ? ' ok' : ''), textContent: active ? 'On site' : job.status }),
          el('span', { className: 'spacer' }),
          jira ? el('a', { className: 'meta', href: jira, target: '_blank', rel: 'noopener noreferrer', textContent: 'Jira' }) : null
        ]),
        el('h2', { textContent: job.summary }),
        el('div', { textContent: job.formattedAddress || job.address }),
        job.dueDate ? el('div', { className: 'meta', textContent: 'Due ' + job.dueDate }) : null,
        !hasCoordinates(job) ? el('div', { className: 'meta', textContent: 'Location: ' + job.locationStatus }) : null,
        eta ? el('div', { className: 'eta', textContent: eta }) : null,
        el('div', { className: 'row actions' }, actions)
      ]));
    });
  }

  // ── Arrival ───────────────────────────────────────────────────────────
  function dismissedToday() {
    var today = new Date().toISOString().slice(0, 10);
    var saved = {};
    try { saved = JSON.parse(read(localStorage, STORE.dismissed) || '{}'); } catch (e) { saved = {}; }
    return saved.date === today ? saved : { date: today, keys: [] };
  }

  function dismissArrival(key) {
    var saved = dismissedToday();
    if (saved.keys.indexOf(key) === -1) saved.keys.push(key);
    write(localStorage, STORE.dismissed, JSON.stringify(saved));
  }

  function checkArrival(fix) {
    if (!state.onDuty || state.sheetOpen || fix.accuracy > 100) return;
    var dismissed = dismissedToday().keys;

    for (var i = 0; i < state.jobs.length; i++) {
      var job = state.jobs[i];
      if (!hasCoordinates(job) || job.key === state.activeKey || dismissed.indexOf(job.key) !== -1) continue;

      if (metersBetween(fix, job) <= ARRIVAL_METERS) {
        state.nearCounts[job.key] = (state.nearCounts[job.key] || 0) + 1;
        if (state.nearCounts[job.key] >= ARRIVAL_FIXES) {
          state.nearCounts[job.key] = 0;
          confirmArrival(job, true);
          return;
        }
      } else {
        state.nearCounts[job.key] = 0;
      }
    }
  }

  function confirmArrival(job, automatic) {
    var startButton = el('button', { type: 'button', className: 'primary big', textContent: 'Start work' });
    var laterButton = el('button', { type: 'button', className: 'big', textContent: 'Not yet' });

    openSheet(
      automatic ? 'Arrived at ' + job.key + '?' : 'Record arrival at ' + job.key,
      job.summary + ' · ' + (job.formattedAddress || job.address),
      [
        el('p', { className: 'meta', textContent: 'Your arrival time and position are added to the ticket in Jira, under your name.' }),
        el('div', { className: 'row actions' }, [startButton, laterButton])
      ]
    );

    laterButton.onclick = function () {
      if (automatic) dismissArrival(job.key);
      closeSheet();
    };

    startButton.onclick = function () {
      startButton.disabled = true;
      startButton.textContent = 'Saving…';

      var position = state.lastFix && Date.now() - Date.parse(state.lastFix.recordedAt) < 120000
        ? Promise.resolve(state.lastFix)
        : currentPosition();

      Promise.all([position, api('GET', '/api/jobs/' + job.key + '/transitions')]).then(function (results) {
        var point = results[0];
        // Move to "In progress" automatically only when there is exactly one
        // such status to choose; otherwise just record the arrival.
        var inProgress = (results[1].transitions || []).filter(function (t) { return t.toCategory === 'indeterminate'; });
        var transition = inProgress.length === 1 ? inProgress[0] : null;

        return api('POST', '/api/jobs/' + job.key + '/arrive', {
          latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracy,
          transitionId: transition ? transition.id : null
        }).then(function () {
          setActive(job.key);
          closeSheet();
          banner('ok', 'Arrival recorded on ' + job.key + (transition ? ' and status set to ' + transition.toStatus : '') + '.', 6000);
          return loadJobs();
        });
      }).catch(function (error) {
        startButton.disabled = false;
        startButton.textContent = 'Start work';
        setSheetText(error.message);
      });
    };
  }

  // ── Notes and status ──────────────────────────────────────────────────
  function noteFields(placeholder) {
    var text = el('textarea', { placeholder: placeholder, maxLength: 5000 });
    var visible = el('input', { type: 'checkbox' });
    var label = el('label', { className: 'check' }, [visible, 'Visible to the customer']);
    return { text: text, visible: visible, nodes: [text, label] };
  }

  function openNoteSheet(job) {
    var fields = noteFields('What did you find or do?');
    var save = el('button', { type: 'button', className: 'primary big', textContent: 'Save note' });
    var cancel = el('button', { type: 'button', className: 'big', textContent: 'Cancel', onclick: closeSheet });

    openSheet('Note on ' + job.key, job.summary, fields.nodes.concat([el('div', { className: 'row actions' }, [save, cancel])]));
    fields.text.focus();

    save.onclick = function () {
      if (!fields.text.value.trim()) { setSheetText('Write a note first.'); return; }
      save.disabled = true;
      api('POST', '/api/jobs/' + job.key + '/comment', {
        text: fields.text.value, visibleToCustomer: fields.visible.checked
      }).then(function () {
        closeSheet();
        banner('ok', 'Note added to ' + job.key + '.', 4000);
      }).catch(function (error) {
        save.disabled = false;
        setSheetText(error.message);
      });
    };
  }

  function openStatusSheet(job, completing) {
    openSheet(completing ? 'Complete ' + job.key : 'Update ' + job.key, 'Loading statuses…', []);

    api('GET', '/api/jobs/' + job.key + '/transitions').then(function (data) {
      var all = data.transitions || [];
      var done = all.filter(function (t) { return t.toCategory === 'done'; });
      var choices = completing && done.length ? done : all;

      if (choices.length === 0) {
        setSheetText('No status changes are available for you on this ticket.');
        setSheetContent([el('button', { type: 'button', className: 'big', textContent: 'Close', onclick: closeSheet })]);
        return;
      }

      var select = el('select', {}, choices.map(function (t) {
        return el('option', { value: t.id, textContent: t.name === t.toStatus ? t.name : t.name + ' → ' + t.toStatus });
      }));
      var fields = noteFields(completing ? 'What was done? (required)' : 'Add a note (optional)');
      var save = el('button', { type: 'button', className: 'primary big', textContent: completing ? 'Complete job' : 'Save' });
      var cancel = el('button', { type: 'button', className: 'big', textContent: 'Cancel', onclick: closeSheet });

      setSheetText(job.summary);
      setSheetContent([select].concat(fields.nodes, [el('div', { className: 'row actions' }, [save, cancel])]));

      save.onclick = function () {
        if (completing && !fields.text.value.trim()) { setSheetText('Describe what was done before completing the job.'); return; }
        save.disabled = true;
        api('POST', '/api/jobs/' + job.key + '/transition', {
          transitionId: select.value, comment: fields.text.value, visibleToCustomer: fields.visible.checked
        }).then(function (reply) {
          closeSheet();
          if (reply.closed && state.activeKey === job.key) setActive(null);
          banner('ok', reply.closed ? job.key + ' completed. Route updated for your next job.' : job.key + ' updated.', 6000);
          return loadJobs();
        }).catch(function (error) {
          save.disabled = false;
          setSheetText(error.message);
        });
      };
    }).catch(function (error) {
      setSheetText(error.message);
      setSheetContent([el('button', { type: 'button', className: 'big', textContent: 'Close', onclick: closeSheet })]);
    });
  }

  // ── Bottom sheet ──────────────────────────────────────────────────────
  function openSheet(title, text, content) {
    state.sheetOpen = true;
    $('sheetTitle').textContent = title;
    setSheetText(text);
    setSheetContent(content);
    show($('sheet'), true);
  }
  function setSheetText(text) { $('sheetText').textContent = text || ''; }
  function setSheetContent(nodes) {
    var box = $('sheetContent');
    clear(box);
    nodes.forEach(function (node) { box.appendChild(node); });
  }
  function closeSheet() {
    state.sheetOpen = false;
    show($('sheet'), false);
    setSheetContent([]);
  }

  // ── Wiring ────────────────────────────────────────────────────────────
  $('signIn').addEventListener('click', startSignIn);
  $('signOut').addEventListener('click', signOut);
  $('refresh').addEventListener('click', function () { loadJobs(); });
  $('dutyButton').addEventListener('click', function () {
    if (state.onDuty) {
      var button = $('dutyButton');
      button.disabled = true;
      endDay().then(function () { button.disabled = false; renderDuty(); });
    } else {
      startDay();
    }
  });
  $('sheet').addEventListener('click', function (event) {
    if (event.target === $('sheet')) closeSheet();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      state.hiddenAt = Date.now();
      // Send what we have before the browser pauses the page.
      if (state.onDuty) sendPoints(true);
    } else {
      keepScreenOn();
      if (state.token && state.hiddenAt && Date.now() - state.hiddenAt > STALE_AFTER_MS) loadJobs();
    }
  });

  setInterval(function () {
    sendIfDue();
    if (state.onDuty) renderDuty();
  }, 15000);

  start();
})();
</script>
</body>
</html>`;
