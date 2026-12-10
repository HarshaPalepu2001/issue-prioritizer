// One "Let Rovo decide" run as a React hook, shared by the widget
// (RovoBoard: a run for a whole space) and the Field Trip panel on a visit
// (FieldTripPanel: a run for that visit, `scope` { forThisVisit: true }).
//
// Starting a run asks the app for a run id and a subscribe-only token for
// the manager's own Realtime channel, listens, then opens the Dispatcher in
// Rovo's panel. Rovo hands each visit's picks back through put-rovo-picks;
// they arrive here as pushes (src/rovo-runs.js). A run is kept for an hour:
// on mount the latest run for this scope is restored, and catchUp reads
// back any push missed (hidden tab, late open). It never polls.

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, realtime, rovo } from '@forge/bridge';
import { emptyPickState, mergeRunPicks, mergeVisitPicks } from './rovoRows';

const RUN_MINUTES = 60;
const DISPATCHER = { type: 'forge', agentKey: 'field-trip-dispatcher', agentName: 'Field Trip Dispatcher' };

const parse = (payload) => {
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
};

export function useRovoRun(scope = {}) {
  const scopeRef = useRef(scope);
  const [rovoOn, setRovoOn] = useState(false);
  const [run, setRun] = useState(null); // { runId, startedAt, visits: [{ key, noneAvailable }] | null }
  // Store picks and their per-visit version metadata together so every React
  // state update merges monotonically without ref side effects.
  const [pickState, setPickState] = useState(emptyPickState);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState(null);
  const subscription = useRef(null);
  // The run events and read-backs are for; anything for another run is ignored.
  const currentRun = useRef(null);

  // Recover saved picks and merge by per-visit version so newer catch-up reads
  // replace stale local picks while stale reads never overwrite newer pushes.
  const catchUp = useCallback(async (runId) => {
    if (currentRun.current !== runId) return;
    const found = await invoke('getRovoRun', { runId }).catch(() => null);
    if (!found?.success || found.runId !== runId || currentRun.current !== runId) return;
    setRun((current) => (current?.runId === runId ? { ...current, visits: current.visits || found.visits || null } : current));
    setPickState((current) => (currentRun.current === runId ? mergeRunPicks(current, found.picks, found.revisions) : current));
  }, []);

  const stopListening = () => {
    const live = subscription.current;
    subscription.current = null;
    live?.handle?.unsubscribe();
  };

  /** Listen on the manager's channel for `runId`'s events. */
  const listen = useCallback(async (runId, channel, token) => {
    stopListening();
    // Reserve this slot before awaiting: cleanup or another run can replace
    // it while the bridge is still establishing the subscription.
    const pending = { handle: null };
    subscription.current = pending;
    const handle = await realtime.subscribeGlobal(
      channel,
      (payload) => {
        const event = parse(payload);
        if (!event || subscription.current !== pending || event.runId !== runId || currentRun.current !== runId) return;
        if (event.visitKey) {
          setPickState((current) =>
            mergeVisitPicks(current, event.visitKey, event.picks, { revision: event.revision, at: event.at })
          );
        }
        if (event.visits) setRun((current) => (current?.runId === event.runId ? { ...current, visits: event.visits } : current));
      },
      { token }
    );
    if (subscription.current !== pending || currentRun.current !== runId) {
      handle.unsubscribe();
      return false;
    }
    pending.handle = handle;
    return true;
  }, []);

  /** Make `found` (getRovoRun's answer) the run shown. */
  const show = (found) => {
    currentRun.current = found.runId;
    setRun({ runId: found.runId, startedAt: Date.parse(found.createdAt) || Date.now(), visits: found.visits || null });
    setPickState(mergeRunPicks(emptyPickState(), found.picks, found.revisions));
  };

  useEffect(() => {
    let active = true;
    rovo
      .isEnabled()
      .then((enabled) => setRovoOn(enabled === true))
      .catch(() => setRovoOn(false));
    // The manager's latest run for this scope, if it is still kept (a reload, or opened late).
    invoke('getRovoRun', { ...scopeRef.current })
      .then(async (found) => {
        if (!active || !found?.success || !found.runId || currentRun.current) return;
        show(found);
        // Picks saved between the restore snapshot and subscription are
        // absent from both the snapshot and the live stream.
        if (await listen(found.runId, found.channel, found.token)) await catchUp(found.runId);
      })
      .catch(() => {});
    return () => {
      active = false;
      currentRun.current = null;
      stopListening();
    };
  }, [listen, catchUp]);

  /** Read back the current run's picks while it is still kept. */
  const catchUpRun = useCallback(() => {
    if (run && Date.now() - run.startedAt <= RUN_MINUTES * 60000) catchUp(run.runId);
  }, [catchUp, run]);

  /** Start a run in `spaceId` and open the Dispatcher. */
  const start = async (spaceId) => {
    if (starting) return;
    setStarting(true);
    setNote(null);
    try {
      const started = await invoke('startRovoRun', { spaceId, ...scopeRef.current });
      if (!started?.success) return setNote(started?.message || 'Could not start Rovo.');
      show({ runId: started.runId, createdAt: new Date().toISOString(), visits: null, picks: {}, revisions: {} });
      if (!(await listen(started.runId, started.channel, started.token))) return;
      await rovo.open({ ...DISPATCHER, prompt: started.prompt });
    } catch (caught) {
      currentRun.current = null;
      stopListening();
      setRun(null);
      setPickState(emptyPickState());
      setNote(caught.message || 'Could not start Rovo.');
    } finally {
      setStarting(false);
    }
  };

  return { rovoOn, run, picks: pickState.picks, starting, note, setNote, start, catchUpRun };
}
