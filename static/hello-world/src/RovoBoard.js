// "Let Rovo decide": the Field Trip widget for a space's Summary page
// (jira:dashboardGadget field-trip-rovo-board).
// Design: docs/superpowers/specs/2026-12-09-rovo-decides-widget-design.md.
//
// One row per unassigned visit: its facts, the app's own pick, and, after
// the manager clicks Let Rovo decide, Rovo's ranked picks, five at a time.
// Rovo works in its panel on the right (the only way an app can run it);
// each visit's picks are pushed here over Forge Realtime the moment Rovo
// hands them back (src/rovo-runs.js). Every number shown is Field Trip's.
// Assign re-checks that the technician has not started a trip meanwhile.
//
// It loads when shown, when the tab comes back into view and on Refresh;
// it never polls. The manager's latest run is kept for an hour: a reloaded
// widget picks it up again, and Refresh or coming back into view reads back
// any push it missed.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, realtime, rovo, view } from '@forge/bridge';
import { Avatar } from './App';
import { ageText, AssignBar, openIssue, slaAtRisk, StateIcon } from './Manager';
import {
  emptyPickState,
  mergeRunPicks,
  mergeVisitPicks,
  PAGE,
  pageOf,
  PER_RUN,
  rowState,
  WIDGET_ASSIGN_OPTIONS
} from './rovoRows';
import './RovoBoard.css';

const RUN_MINUTES = 60;
const DISPATCHER = { type: 'forge', agentKey: 'field-trip-dispatcher', agentName: 'Field Trip Dispatcher' };

/** "3.1" or "~6.8" (a road estimate). */
const kmOf = (pick) => `${pick.measuredBy === 'road estimate' ? '~' : ''}${Number(pick.roadKm).toFixed(1)}`;
const stateOf = (now) => (now?.startsWith('on site') ? 'site' : now?.startsWith('on the way') ? 'road' : null);
const parse = (payload) => {
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
};

/** The space this widget is for: the page's project, else the widget's setting, else none (the viewer's first). */
function spaceFromContext(context) {
  const extension = context?.extension || {};
  return extension.project?.id || extension.gadgetConfiguration?.spaceId || null;
}

// ── Edit view: which space the widget shows ─────────────────────────────

export function RovoBoardEdit() {
  const [spaces, setSpaces] = useState(null);
  const [spaceId, setSpaceId] = useState('');

  useEffect(() => {
    Promise.all([view.getContext(), invoke('getDispatchGrid', {})]).then(([context, grid]) => {
      setSpaces(grid?.spaces || []);
      setSpaceId(context?.extension?.gadgetConfiguration?.spaceId || grid?.space?.id || '');
    });
  }, []);

  if (!spaces) return <div className="rb">Loading…</div>;
  return (
    <form
      className="rb rb-edit"
      onSubmit={(event) => {
        event.preventDefault();
        view.submit({ spaceId });
      }}
    >
      <label htmlFor="rb-space">Field visit space</label>
      <select id="rb-space" value={spaceId} onChange={(event) => setSpaceId(event.target.value)}>
        {spaces.map((space) => (
          <option key={space.id} value={space.id}>
            {space.name} ({space.key})
          </option>
        ))}
      </select>
      <button className="btn primary" type="submit">Save</button>
    </form>
  );
}

// ── Rovo's picks for one visit ──────────────────────────────────────────

const WAITING_TEXT = {
  deciding: 'Rovo deciding…',
  none: 'Nobody Rovo may pick: everyone near is on the way.',
  outOfRun: `Not in this run: Rovo takes the oldest ${PER_RUN}.`,
  notDecided: 'Rovo did not decide this one. Click Let Rovo decide again.'
};

function RovoPicks({ row, picks, state, onPick, chosen }) {
  const [wanted, setPage] = useState(0);
  // With nobody near at all the app's line already says so.
  if (state === 'none' && !row.options?.length) return null;
  if (state !== 'picks') return state ? <div className="rb-picks waiting">{WAITING_TEXT[state]}</div> : null;
  const page = pageOf(wanted, picks.length);
  const pages = Math.ceil(picks.length / PAGE);
  const shown = picks.slice(page * PAGE, page * PAGE + PAGE);
  return (
    <div className="rb-picks">
      <span className="rb-label">Rovo</span>
      <ol className="rb-list" start={page * PAGE + 1}>
        {shown.map((pick) => {
          const kind = stateOf(pick.now);
          return (
            <li key={pick.accountId}>
              <button
                type="button"
                className={`rb-pick${chosen === pick.accountId ? ' on' : ''}`}
                onClick={() => onPick(pick)}
                title={`Assign ${row.key} to ${pick.name}`}
              >
                <span className="rank num">{pick.rank}</span>
                <Avatar name={pick.name} />
                <span className="rb-who">
                  <strong>{pick.name}</strong>
                  <span className="num">
                    {kmOf(pick)} km · {Math.max(1, pick.roadMinutes)} min
                    {kind && (
                      <span className="rb-state">
                        <StateIcon kind={kind} /> {pick.now}
                      </span>
                    )}
                    {pick.alreadyWaitingForThem && <span className="rb-state">· has {pick.alreadyWaitingForThem}</span>}
                  </span>
                  {pick.reason && <span className="rb-reason">{pick.reason}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {pages > 1 && (
        <button type="button" className="btn subtle rb-next" onClick={() => setPage((page + 1) % pages)}>
          {page + 1 < pages ? 'Next 5' : 'First 5'}
        </button>
      )}
    </div>
  );
}

// ── Everyone near one visit (the app's distance grid) ───────────────────

function stateLine(option) {
  if (option.state?.kind === 'site') return `on site at ${option.state.key}`;
  if (option.state?.kind === 'road') return `on the way to ${option.state.key}`;
  return 'free';
}

function NearbyGrid({ row, onPick, chosen }) {
  const [open, setOpen] = useState(false);
  const options = row.options || [];
  if (!options.length) return null;
  return (
    <div className="rb-near">
      <button type="button" className="link rb-near-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Everyone near'} <span className="num">({options.length})</span>
      </button>
      {open && (
        <table className="rb-near-table">
          <thead>
            <tr>
              <th scope="col">Technician</th>
              <th scope="col" className="num">Road</th>
              <th scope="col">Now</th>
            </tr>
          </thead>
          <tbody>
            {options.map((option) => (
              <tr key={option.accountId} className={chosen === option.accountId ? 'on' : ''}>
                <td>
                  <button type="button" className="link" onClick={() => onPick(option)} title={`Assign ${row.key} to ${option.displayName}`}>
                    {option.displayName}
                  </button>
                </td>
                <td className="num">
                  {option.byRoad ? '' : '~'}
                  {option.km.toFixed(1)} km · {Math.max(1, option.minutes)} min
                </td>
                <td className="subtlest">
                  {option.state && <StateIcon kind={option.state.kind} />} {stateLine(option)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── The widget ──────────────────────────────────────────────────────────

/** An app or grid option as AssignBar's pick. */
const fromOption = (option) => ({ accountId: option.accountId, displayName: option.displayName, option });
/** A Rovo pick as AssignBar's pick. */
const fromRovo = (pick) => ({
  accountId: pick.accountId,
  displayName: pick.name,
  option: { km: pick.roadKm, minutes: pick.roadMinutes, byRoad: pick.measuredBy !== 'road estimate' }
});

export default function RovoBoard() {
  const [grid, setGrid] = useState(null);
  const [error, setError] = useState(null);
  const [rovoOn, setRovoOn] = useState(false);
  const [run, setRun] = useState(null); // { runId, startedAt, visits: [{ key, noneAvailable }] | null }
  // Store picks and their per-visit version metadata together so every React
  // state update merges monotonically without ref side effects.
  const [pickState, setPickState] = useState(emptyPickState);
  const [assigning, setAssigning] = useState(null); // { row, pick, fromRovo }
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState(null);
  const spaceId = useRef(null);
  const subscription = useRef(null);
  // The run events and read-backs are for; anything for another run is ignored.
  const currentRun = useRef(null);
  const picks = pickState.picks;

  const load = useCallback(async () => {
    setError(null);
    try {
      const result = await invoke('getDispatchGrid', { spaceId: spaceId.current });
      if (result?.success === false) setError(result.message);
      else setGrid(result);
    } catch (caught) {
      setError(caught.message || 'Could not load the visits.');
    }
  }, []);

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
    view.getContext().then((context) => {
      spaceId.current = spaceFromContext(context);
      load();
    });
    rovo
      .isEnabled()
      .then((enabled) => setRovoOn(enabled === true))
      .catch(() => setRovoOn(false));
    // The manager's latest run, if it is still kept (a reload, or a widget opened late).
    invoke('getRovoRun', {})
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
  }, [load, listen, catchUp]);

  const refresh = useCallback(() => {
    if (run && Date.now() - run.startedAt <= RUN_MINUTES * 60000) catchUp(run.runId);
    load();
  }, [catchUp, load, run]);

  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [refresh]);

  const decide = async () => {
    if (starting) return;
    setStarting(true);
    setNote(null);
    setAssigning(null);
    try {
      const started = await invoke('startRovoRun', { spaceId: grid.space.id });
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

  if (error) return <div className="rb flag error">{error}</div>;
  if (!grid) return <div className="rb">Loading…</div>;
  if (!grid.space) return <div className="rb">You can't assign visits in any field visit space.</div>;

  const rows = grid.plan?.waiting || [];
  const now = Date.now();
  const arrived = rows.filter((row) => picks[row.key]).length;
  // Visits Rovo can decide in this run: the brief's, once Rovo has read it.
  const decidable = run?.visits ? run.visits.filter((visit) => !visit.noneAvailable).length : Math.min(rows.length, PER_RUN);
  const appPick = (row) => (row.options || []).find((option) => option.accountId === row.suggested);
  const choose = (row, pick, rovoPick = false) => setAssigning({ row, pick, fromRovo: rovoPick });

  return (
    <div className="rb">
      <div className="rb-head">
        <strong>
          Unassigned <span className="num">{rows.length}</span>
          {grid.waitingCapped && '+'}
        </strong>
        <span className="subtlest">{grid.space.key}</span>
        {run && <span className="subtlest num">Rovo: {arrived} of {decidable} decided</span>}
        <span className="rb-actions">
          <button type="button" className="btn subtle" onClick={refresh}>Refresh</button>
          <button
            type="button"
            className="btn primary"
            onClick={decide}
            disabled={!rows.length || !rovoOn || starting}
            title={rovoOn ? '' : 'Rovo is off on this site'}
          >
            {starting ? 'Starting Rovo…' : 'Let Rovo decide'}
          </button>
        </span>
      </div>
      {note && <div className="flag error">{note}</div>}
      {!rows.length && <div className="rb-empty">No visit is waiting for a technician.</div>}

      <ul className="rb-rows">
        {rows.map((row, index) => {
          const app = appPick(row);
          const late = slaAtRisk(row.slas, now);
          const chosen = assigning?.row.key === row.key ? assigning.pick.accountId : null;
          return (
            <li key={row.key} className="rb-row">
              <div className="rb-visit">
                <button type="button" className="link" onClick={() => openIssue(row.key)}>{row.key}</button>
                <span className="rb-summary">{row.summary}</span>
                <span className="subtlest">{row.region || 'No region'}</span>
                <span className={`num${late ? ' late' : ''}`}>waiting {ageText(row.created, now)}</span>
              </div>
              <div className="rb-app">
                <span className="rb-label">App</span>
                {app ? (
                  <button type="button" className={`rb-pick${chosen === app.accountId && !assigning?.fromRovo ? ' on' : ''}`} onClick={() => choose(row, fromOption(app))}>
                    <Avatar name={app.displayName} />
                    <strong>{app.displayName}</strong>
                    <span className="num">{app.byRoad ? '' : '~'}{app.km.toFixed(1)} km · {Math.max(1, app.minutes)} min</span>
                  </button>
                ) : (
                  <span className="subtlest">{row.options?.length ? 'No pick: everyone near is busy' : 'Nobody available'}</span>
                )}
                <NearbyGrid row={row} chosen={assigning?.fromRovo ? null : chosen} onPick={(option) => choose(row, fromOption(option))} />
              </div>
              <RovoPicks
                // A new run starts on its first page.
                key={run?.runId || 'none'}
                row={row}
                picks={picks[row.key]}
                state={rowState({ key: row.key, index }, run, picks, now)}
                chosen={assigning?.fromRovo ? chosen : null}
                onPick={(pick) => choose(row, fromRovo(pick), true)}
              />
              {assigning?.row.key === row.key && (
                <AssignBar
                  // A new bar per pick, so a refusal shown for one technician never stays under the next.
                  key={`${assigning.fromRovo}-${assigning.pick.accountId}`}
                  row={row}
                  pick={assigning.pick}
                  // Every widget choice (App pick, nearby grid, and Rovo picks) re-checks
                  // right before assigning that the technician has not started a trip meanwhile.
                  assignOptions={WIDGET_ASSIGN_OPTIONS}
                  onCancel={() => setAssigning(null)}
                  onAssigned={() => {
                    setAssigning(null);
                    load();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
