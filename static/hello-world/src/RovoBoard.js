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
import { invoke, view } from '@forge/bridge';
import { Avatar } from './App';
import { ageText, AssignBar, openIssue, slaAtRisk, StateIcon, travelWords } from './Manager';
import { isEstimate } from './pinWords';
import { PAGE, pageOf, PER_RUN, rowState, WIDGET_ASSIGN_OPTIONS } from './rovoRows';
import { useRovoRun } from './useRovoRun';
import './RovoBoard.css';

/** "3.1" or "~6.8" (a road estimate, or from an approximate pin). */
export const kmOf = (pick) => `${pick.measuredBy === 'road estimate' || pick.fromApproximate ? '~' : ''}${Number(pick.roadKm).toFixed(1)}`;
const stateOf = (now) => (now?.startsWith('on site') ? 'site' : now?.startsWith('on the way') ? 'road' : null);
/** "· 2 open" when counted (Assigned, En Route, In Progress), nothing when not. */
export const openText = (count) => (Number.isFinite(count) ? `· ${count} open` : '');

/** The space this widget is for: the page's project, else the widget's setting, else none (the viewer's first). */
function spaceFromContext(context) {
  const extension = context?.extension || {};
  return extension.project?.id || extension.gadgetConfiguration?.spaceId || null;
}

// ── Edit view: which space the widget shows ─────────────────────────────

export function RovoBoardEdit() {
  const [spaces, setSpaces] = useState(null);
  const [spaceId, setSpaceId] = useState('');
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    Promise.all([view.getContext(), invoke('getDispatchGrid', { spacesOnly: true })])
      .then(([context, grid]) => {
        if (!live) return;
        if (grid?.success === false) {
          setError(grid.message || 'Could not load spaces.');
          return;
        }
        setSpaces(grid?.spaces || []);
        setSpaceId(context?.extension?.gadgetConfiguration?.spaceId || grid?.spaces?.[0]?.id || '');
      })
      .catch((caught) => {
        if (live) setError(caught?.message || 'Could not load spaces.');
      });
    return () => {
      live = false;
    };
  }, []);

  if (error) return <div className="rb flag error">{error}</div>;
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

export function RovoPicks({ row, picks, state, onPick, chosen }) {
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
                title={`Assign ${row.key} to ${pick.name}, ${travelWords(toPick(pick).option)}`}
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
                    {openText(pick.openVisits) && <span className="rb-state">{openText(pick.openVisits)}</span>}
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
                  <button type="button" className="link" onClick={() => onPick(option)} title={`Assign ${row.key} to ${option.displayName}, ${travelWords(option)}`}>
                    {option.displayName}
                  </button>
                </td>
                <td className="num">
                  {isEstimate(option) ? '~' : ''}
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

/** Why the app picked nobody (lib/dispatch-grid.js buildPlan `needs`). */
const NO_PICK_TEXT = {
  location: 'No site location yet',
  far: 'No pick: nobody near',
  busy: 'No pick: everyone near is busy'
};

/** An app or grid option as AssignBar's pick. */
const fromOption = (option) => ({ accountId: option.accountId, displayName: option.displayName, option });
/** A candidate or a Rovo pick as AssignBar's pick. */
export const toPick = (pick) => ({
  accountId: pick.accountId,
  displayName: pick.name,
  option: { km: pick.roadKm, minutes: pick.roadMinutes, byRoad: !pick.measuredBy.startsWith('road estimate'), fromApproximate: pick.fromApproximate, seenAt: pick.positionAt }
});

export default function RovoBoard() {
  const [grid, setGrid] = useState(null);
  const [error, setError] = useState(null);
  const [assigning, setAssigning] = useState(null); // { row, pick, fromRovo }
  const spaceId = useRef(null);
  const { rovoOn, run, picks, starting, note, start, catchUpRun } = useRovoRun();

  const load = useCallback(async () => {
    try {
      const result = await invoke('getDispatchGrid', { spaceId: spaceId.current });
      const failed = result?.success === false;
      setError(failed ? result.message || 'Could not load the visits.' : null);
      if (!failed) setGrid(result);
    } catch (caught) {
      setError(caught.message || 'Could not load the visits.');
    }
  }, []);

  useEffect(() => {
    view.getContext().catch(() => null).then((context) => {
      spaceId.current = spaceFromContext(context);
      load();
    });
  }, [load]);

  const refresh = useCallback(() => {
    catchUpRun();
    load();
  }, [catchUpRun, load]);

  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [refresh]);

  const decide = () => {
    setAssigning(null);
    start(grid.space.id);
  };

  if (!grid && !error) return <div className="rb">Loading…</div>;
  if (!grid) {
    return (
      <div className="rb">
        <div className="flag error" role="alert">{error}</div>
        <button type="button" className="btn" onClick={refresh}>Try again</button>
      </div>
    );
  }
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
      {(note || error) && <div className="flag error" role="alert">{note || error}</div>}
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
              {row.pinNote && <div className={`small ${row.pinNote.isWarning ? 'warn-text' : 'subtlest'}`} title={row.pinNote.fix || ''}>{row.pinNote.text}</div>}
              <div className="rb-app">
                <span className="rb-label">App</span>
                {app ? (
                  <button type="button" className={`rb-pick${chosen === app.accountId && !assigning?.fromRovo ? ' on' : ''}`} onClick={() => choose(row, fromOption(app))}>
                    <Avatar name={app.displayName} />
                    <strong>{app.displayName}</strong>
                    <span className="num">{isEstimate(app) ? '~' : ''}{app.km.toFixed(1)} km · {Math.max(1, app.minutes)} min</span>
                  </button>
                ) : (
                  <span className="subtlest">{NO_PICK_TEXT[row.needs] || 'Nobody available'}</span>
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
                onPick={(pick) => choose(row, toPick(pick), true)}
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
