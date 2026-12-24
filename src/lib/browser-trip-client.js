// Foreground driver for the same trip protocol Android uses. A Web Lock
// gives one tab the queue/watch; generations reject superseded responses.
export const BROWSER_TRIP_CLIENT_JS = String.raw`function createBrowserTripClient(deps) {
  const clock = deps.now || Date.now, request = deps.request;
  const visible = deps.isVisible || function () { return true; };
  const key = 'fs_tracking:' + deps.accountId + ':' + deps.deviceId;
  const id = deps.id || function () { return crypto.randomUUID(); };
  let trip = null, points = [], sequence = 0, startIntent = null, endIntent = null, pendingStop = false, warning = '';
  let watch = null, timer = null, lastKept = 0, flushing = false, busy = false, releaseLease = null, generation = 0, jobsVersion = null;
  function load() {
    let saved; try { saved = JSON.parse(deps.storage.getItem(key) || '{}'); } catch { saved = {}; }
    trip = saved.trip || null; points = saved.points || []; sequence = saved.sequence || 0;
    startIntent = saved.startIntent || null; endIntent = saved.endIntent || null; pendingStop = saved.pendingStop || false; warning = saved.warning || '';
  }
  load();
  function snapshot() { return { trip: trip, warning: warning, jobsVersion: jobsVersion }; }
  function persist() {
    if (!releaseLease) { deps.onChange(snapshot()); return; }
    deps.storage.setItem(key, JSON.stringify({ trip: trip, points: points, sequence: sequence, startIntent: startIntent, endIntent: endIntent, pendingStop: pendingStop, warning: warning }));
    deps.onChange(snapshot());
  }
  async function lease() {
    if (releaseLease) return;
    if (!visible()) throw new Error('Keep this browser page open and active to share location.');
    const release = deps.acquire ? await deps.acquire() : function () {};
    if (!release) throw new Error('Another tab is sharing this trip. Use that tab to continue or end your trip.');
    releaseLease = release; load();
  }
  function releaseIdle() {
    if (!busy && !flushing && watch === null && releaseLease) { const release = releaseLease; releaseLease = null; release(); }
  }
  function accept(result) {
    trip = result.trip || null;
    if (trip) sequence = Math.max(sequence, trip.sequence || 0);
    if (trip && result.owned !== undefined) trip.owned = result.owned;
    if (trip && trip.owned === false) stopWatch();
    if (result.jobsVersion != null) jobsVersion = result.jobsVersion;
  }
  function body() { return { deviceId: deps.deviceId, tripId: trip && trip.id }; }
  function stopWatch() { if (watch !== null) deps.geolocation.clearWatch(watch); watch = null; }
  function reading(position) { return { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy,
    recordedAt: new Date(position.timestamp || clock()).toISOString(), isMock: false }; }
  function fresh() {
    return new Promise(function (resolve, reject) {
      if (!deps.geolocation) { reject(new Error('This browser cannot read location. Use the app or an updated browser.')); return; }
      deps.geolocation.getCurrentPosition(function (position) { resolve(reading(position)); }, function () { reject(new Error('Allow location and move to open sky, then try again.')); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }
  function prune() {
    const before = points.length;
    points = points.filter(function (point) { return clock() - Date.parse(point.recordedAt) <= 86400000; }).slice(-10000);
    if (points.length < before) warning = 'Some older route history is unavailable.';
  }
  function startWatch() {
    if (!releaseLease || !visible() || watch !== null || !trip || trip.phase !== 'active' || trip.owned === false || pendingStop) return;
    if (!deps.geolocation) throw new Error('Allow browser location to share this trip.');
    watch = deps.geolocation.watchPosition(function (position) {
      if (!visible() || !releaseLease || !trip || trip.owned === false || trip.phase !== 'active' || pendingStop || clock() - lastKept < 10000) return;
      const point = reading(position);
      if (clock() - Date.parse(point.recordedAt) > 60000 || Date.parse(point.recordedAt) > clock() + 5000 || !Number.isFinite(point.accuracy) || point.accuracy > 1000) return;
      lastKept = clock(); point.sequence = ++sequence; point.tripId = trip.id; points.push(point); prune();
      try { persist(); } catch { stopWatch(); trip.phase = 'interrupted'; pendingStop = true; warning = 'Browser storage is full. Sharing stopped; free storage or use the app.'; deps.onChange(snapshot()); }
    }, function () { interrupt(); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    if (timer === null) timer = deps.setInterval(function () { flush().catch(function () {}); }, 15000);
  }
  async function syncStop() {
    if (!pendingStop || !trip || !trip.id) return;
    const epoch = generation, tripId = trip.id;
    const result = await request('POST', '/api/mobile/trip/interrupt', body(), { keepalive: true });
    if (generation === epoch && trip && trip.id === tripId && pendingStop) { accept(result); pendingStop = false; persist(); }
  }
  async function pauseAccepted(result) {
    accept(result); startIntent = null;
    if (trip && trip.phase === 'active') { trip.phase = 'interrupted'; pendingStop = true; }
    stopWatch(); persist(); try { await syncStop(); } catch { /* Saved Stop survives offline. */ }
    return snapshot();
  }
  async function flush() {
    if (busy || flushing || (!visible() && !releaseLease)) return snapshot();
    try { await lease(); } catch { return snapshot(); }
    flushing = true;
    try {
      await syncStop(); prune();
      const first = points[0]; if (!first) { persist(); return snapshot(); }
      const batch = points.filter(function (point) { return point.tripId === first.tripId; }).slice(0, 60), epoch = generation;
      try {
        const result = await request('POST', '/api/mobile/trip/points', { deviceId: deps.deviceId, tripId: first.tripId, points: batch });
        const through = result.acknowledgedThrough || batch[batch.length - 1].sequence;
        points = points.filter(function (point) { return point.tripId !== first.tripId || point.sequence > through; });
        if (result.discarded) warning = 'Some route points were recorded after sharing stopped and were discarded.';
        if (result.jobsVersion != null) jobsVersion = result.jobsVersion;
        if (generation === epoch && trip && result.trip && result.trip.id === trip.id && !pendingStop) accept(result);
        if (trip && trip.phase !== 'active') stopWatch();
      } catch (error) {
        const code = error.data && error.data.code;
        if (code === 'INVALID_POINTS' || (trip && first.tripId !== trip.id && ['DEVICE_MISMATCH', 'TRIP_TERMINAL', 'NO_TRIP'].indexOf(code) !== -1)) {
          points = points.filter(function (point) { return point.tripId !== first.tripId || point.sequence > batch[batch.length - 1].sequence; }); warning = 'Some older route history is unavailable.';
        }
        if (generation === epoch && trip && trip.id === first.tripId && ['ISSUE_CHANGED', 'DEVICE_MISMATCH', 'TRIP_TERMINAL'].indexOf(code) !== -1) { stopWatch(); trip = error.data.trip || Object.assign({}, trip, { phase: 'abandoned' }); }
        persist(); throw error;
      }
      persist(); return snapshot();
    } finally { flushing = false; releaseIdle(); }
  }
  async function status(reconcile) {
    if (!reconcile || busy) return snapshot();
    let owner = false;
    try { await lease(); owner = true; } catch { /* Observer tabs may read, never mutate a trip. */ }
    if (owner) await syncStop();
    const epoch = generation, result = await request('GET', '/api/mobile/trip');
    if (epoch !== generation || busy) return snapshot();
    accept(result);
    if (!owner && trip) trip.owned = false;
    if (owner) {
      if (trip && trip.startCapture) startIntent = null;
      if (trip && ['ended', 'abandoned', 'rejected'].indexOf(trip.phase) !== -1) { endIntent = null; stopWatch(); }
      else if (trip && trip.phase === 'active' && trip.owned !== false) {
        if (visible()) startWatch(); else await pauseAccepted(result);
      }
      persist();
      // Back in front: a trip this browser paused resumes by itself. Any
      // failure (GPS denied, visit changed) leaves it interrupted, with
      // Resume sharing on the page.
      if (resumable() && visible()) { try { await resume(); } catch { /* Resume sharing stays offered. */ } return snapshot(); }
      releaseIdle();
    } else deps.onChange(snapshot());
    return snapshot();
  }
  async function start(issueKey) {
    if (busy) throw new Error('A trip action is still being checked.');
    await lease(); busy = true; const epoch = ++generation, previous = trip, stopPending = pendingStop; let sent = false;
    try {
      if (trip && ['active', 'ending', 'interrupted'].indexOf(trip.phase) !== -1 && !startIntent) {
        // The server releases a trip whose visit was cancelled or moved on.
        const current = await request('GET', '/api/mobile/trip');
        if (current.trip && ['active', 'ending', 'interrupted', 'starting'].indexOf(current.trip.phase) !== -1) throw new Error('End or release the current trip first.');
        accept(current); stopWatch(); endIntent = null; pendingStop = false;
      }
      startIntent = startIntent || { operationId: id(), issueKey: issueKey, deviceId: deps.deviceId };
      if (startIntent.issueKey !== issueKey) throw new Error('Resolve the pending Start trip first.');
      trip = { issueKey: issueKey, phase: 'starting', owned: true }; persist();
      const point = await fresh();
      if (generation !== epoch || !visible()) throw new Error('Keep the browser open, then check Start trip.');
      startIntent.reading = point; sent = true;
      const result = await request('POST', '/api/mobile/trip/start', startIntent);
      if (generation !== epoch || !visible()) return await pauseAccepted(result);
      accept(result); startIntent = null; endIntent = null; persist(); startWatch(); return result;
    } catch (error) {
      if (!sent || (error.data && !error.data.retryable && ['CAPTURE_REFUSED', 'INVALID_REQUEST', 'ISSUE_CHANGED', 'ACTIVE_TRIP'].indexOf(error.data.code) !== -1)) { startIntent = null; trip = previous; pendingStop = stopPending; }
      else {
        try {
          const result = await request('GET', '/api/mobile/trip');
          if (result.owned && result.trip && result.trip.startOperation === startIntent.operationId) {
            if (generation !== epoch || !visible()) return await pauseAccepted(result);
            accept(result); if (trip.startCapture) { startIntent = null; startWatch(); }
          }
        } catch { /* Keep the same operation ID and pending issue for Check start. */ }
      }
      persist(); throw error;
    } finally { busy = false; releaseIdle(); }
  }
  async function end() {
    if (busy) throw new Error('A trip action is still being checked.');
    await lease(); busy = true; const epoch = ++generation;
    try {
      if (!trip || trip.owned === false) throw new Error('This browser does not own the active trip.');
      await syncStop(); const point = await fresh();
      endIntent = endIntent || { operationId: id(), previousPhase: trip.phase };
      trip.phase = 'ending'; stopWatch(); persist();
      try {
        const result = await request('POST', '/api/mobile/trip/end', Object.assign(body(), { operationId: endIntent.operationId, reading: point }));
        accept(result); endIntent = null; pendingStop = false; persist(); return result;
      } catch (error) {
        if (error.data && !error.data.retryable && error.data.code === 'CAPTURE_REFUSED') { if (generation === epoch) trip.phase = endIntent.previousPhase; endIntent = null; persist(); if (generation === epoch && visible()) startWatch(); }
        throw error;
      }
    } finally { busy = false; releaseIdle(); }
  }
  async function interrupt() {
    if (!releaseLease) return snapshot();
    ++generation; stopWatch();
    if (trip && trip.owned !== false && ['active', 'starting', 'ending', 'interrupted'].indexOf(trip.phase) !== -1) { trip.phase = 'interrupted'; pendingStop = true; persist(); }
    try { await syncStop(); } catch { /* Local Stop wins until reconnection. */ }
    releaseIdle(); return snapshot();
  }
  function resumable() {
    return Boolean(trip && trip.owned !== false && trip.phase === 'interrupted' && trip.startCapture && !trip.endOperation && !startIntent && !endIntent);
  }
  async function resume() {
    if (busy) throw new Error('A trip action is still being checked.');
    await lease(); busy = true; const epoch = ++generation;
    try {
      if (!trip || trip.phase !== 'interrupted' || startIntent || endIntent) throw new Error('Resolve pending Start/End trip first.');
      await syncStop(); pendingStop = true; persist();
      const result = await request('POST', '/api/mobile/trip/resume', Object.assign(body(), { reading: await fresh() }));
      if (generation !== epoch || !visible()) return await pauseAccepted(result);
      accept(result); pendingStop = false; persist(); startWatch(); return result;
    } finally { busy = false; releaseIdle(); }
  }
  async function abandon(tripId) {
    if (busy) throw new Error('A trip action is still being checked.');
    await lease(); busy = true; ++generation;
    try {
      stopWatch();
      const result = await request('POST', '/api/mobile/trip/abandon', { deviceId: deps.deviceId, tripId: tripId });
      accept(result); startIntent = null; endIntent = null; pendingStop = false; persist(); return result;
    } finally { busy = false; releaseIdle(); }
  }
  timer = deps.setInterval(function () { flush().catch(function () {}); }, 15000);
  function stop() { ++generation; stopWatch(); if (timer !== null) deps.clearInterval(timer); timer = null; releaseIdle(); }
  return { start: start, end: end, status: status, interrupt: interrupt, resume: resume, abandon: abandon, flush: flush, stop: stop };
}`;
