// Field Trip: the manager's page in Jira's Apps menu (jira:globalPage).
//
// One job first: give every waiting visit the right technician, at any team
// size. The app proposes a plan: for each waiting visit, the nearest
// technician on duty who has no other visit waiting for them, the
// longest-waiting visit choosing first, so nobody is suggested twice. The
// manager assigns the whole plan in one click, or any technician on a row
// instead. A visit the plan can't fill (nobody within reach, no site
// location) is marked "Needs you".
//
// Each row shows its nearest technicians, nearest first, as road km from
// their live position. The suggestion is tinted; someone who already has a
// visit waiting is greyed with that visit's key. "More" opens the next few
// and everyone else. Region tabs scope the list (the manager's last choice
// is remembered on this device).
//
// Across the top, one row of counts (Unassigned … Closed today, the week's
// rating, and technicians free); each visit count opens those visits in
// Jira's search.
//
// Rovo: "Brief me" (header) and "Ask Dispatcher" (on a visit that needs
// the manager) open the app's own Rovo agent, Field Trip Dispatcher
// (manifest.yml rovo:agent), beside the page with a prompt. The page itself
// never runs Rovo: it costs no credits until the manager asks, and the
// buttons are hidden where Rovo is off (docs/manager-screen-design.md).
//
// Text is kept to a minimum on purpose (Harsha: "show a lot, say little"):
// numbers, avatars and two small icons carry the page. Everything comes from
// the resolvers in src/index.js (managerHandler) via `invoke`; the page
// loads when opened, when the tab comes back into view and on Refresh, and
// never polls.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, rovo, router } from '@forge/bridge';
import { Avatar } from './App';
import { isEstimate } from './pinWords';
import SetupWizard from './SetupWizard';
import './Manager.css';

// Technicians on a row; the rest open under "More".
const ON_ROW = 3;
// Assigned visits shown before "N more".
const ASSIGNED_SHOWN = 3;
// A visit whose SLA clock runs out within this is marked red, like a breach.
const SLA_SOON_MS = 30 * 60000;
// Coming back to the tab reloads the plan if it is older than this.
const STALE_AFTER_MS = 60000;
// "Assign all suggested" sends this many assignments at a time.
const BULK_PARALLEL = 2;

// ── Small helpers ────────────────────────────────────────────────────────

/** "9m", "2h 10m", "3d 4h": how long ago `isoTime` was. */
export function ageText(isoTime, now) {
  const minutes = Math.max(0, Math.round((now - Date.parse(isoTime)) / 60000));
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** "11:40" in the viewer's own time, with the date when it is not today. */
function clockText(isoTime) {
  const time = new Date(isoTime);
  const day = time.toDateString() === new Date().toDateString() ? {} : { day: 'numeric', month: 'short' };
  return time.toLocaleString([], { ...day, hour: '2-digit', minute: '2-digit' });
}

/** True when an SLA clock on the visit has run out or is about to. */
export function slaAtRisk(slas, now) {
  return (slas || []).some((sla) => {
    if (sla.state === 'breached' || sla.state === 'missed') return true;
    if (sla.state !== 'running') return false;
    const due = Date.parse(sla.dueAt);
    return Number.isFinite(due) && due - now <= SLA_SOON_MS;
  });
}

/** Open a JQL search in Jira, in a new tab. */
function openSearch(jql) {
  router.open(`/issues/?jql=${encodeURIComponent(jql)}`);
}

export function openIssue(key) {
  router.open(`/browse/${key}`);
}

/** "1.5" or "~6.8" (estimate), and the same said in words. */
export function kmText(option) {
  return `${isEstimate(option) ? '~' : ''}${option.km.toFixed(1)}`;
}
export function travelWords(option) {
  const seen = option.fromApproximate
    ? ', from the approximate pin of their last visit'
    : option.seenAt ? `, from where they were at ${clockText(option.seenAt)}` : '';
  return `${option.km.toFixed(1)} km${option.byRoad ? ' by road' : ', estimated'}, ${Math.max(1, option.minutes)} min${seen}`;
}

// The app's Rovo agent (manifest.yml rovo:agent): key and name must match.
const DISPATCHER = { type: 'forge', agentKey: 'field-trip-dispatcher', agentName: 'Field Trip Dispatcher' };

/**
 * Field Trip Dispatcher for this page: `available` once Rovo is known to be
 * on for this site (false where Rovo is off or can't be asked), and
 * ask(prompt), which opens Rovo chat beside the page with that prompt. If
 * Jira can't open it here, `fallback` holds the prompt to type into Rovo.
 */
function useDispatcher() {
  const [available, setAvailable] = useState(false);
  const [fallback, setFallback] = useState(null);

  useEffect(() => {
    let live = true;
    rovo
      .isEnabled()
      .then((enabled) => live && setAvailable(enabled === true))
      .catch(() => live && setAvailable(false));
    return () => {
      live = false;
    };
  }, []);

  const ask = useCallback(async (prompt) => {
    setFallback(null);
    try {
      await rovo.open({ ...DISPATCHER, prompt });
    } catch (error) {
      console.warn('Opening Rovo failed:', error?.message);
      setFallback(prompt);
    }
  }, []);

  return { available, ask, fallback, dismiss: () => setFallback(null) };
}

/** Why the plan left a visit to the manager, in a few words. */
function needsWords(row, reachKm) {
  switch (row.needs) {
    case 'far': return `Nobody on duty within ${reachKm} km`;
    case 'busy': return 'Everyone near already has a visit';
    case 'nobody': return 'Nobody on duty with a recent position';
    case 'location': return row.pinNote?.text || 'No site location';
    default: return '';
  }
}

/** The region tab last used for a space on this device, or 'all'. */
function savedRegion(spaceId) {
  try {
    return window.localStorage.getItem(`fieldtrip.manager.region.${spaceId}`) || 'all';
  } catch {
    return 'all';
  }
}
function saveRegion(spaceId, region) {
  try {
    window.localStorage.setItem(`fieldtrip.manager.region.${spaceId}`, region);
  } catch {
    // Storage can be off in the iframe; the tab is then remembered until reload only.
  }
}

// Small icons, drawn here (the page loads no icon font): a map pin for "on
// site", an arrow for "on the way", three dots for "more". Same stroke as
// Jira's icons.
export function StateIcon({ kind }) {
  return (
    <svg className="state-icon" viewBox="0 0 16 16" aria-hidden="true">
      {kind === 'site' ? (
        <>
          <path d="M8 14.5s4.8-4.3 4.8-8.2a4.8 4.8 0 0 0-9.6 0c0 3.9 4.8 8.2 4.8 8.2z" />
          <circle cx="8" cy="6.3" r="1.7" />
        </>
      ) : (
        <path d="M2 8h10.5M9 4.5 12.5 8 9 11.5" />
      )}
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg className="refresh-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M12.5 1.5v3h-3" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg className="more-icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  );
}

// ── The team at a glance: technicians free, and a bar of everyone ────────

function TeamCount({ team }) {
  const parts = [
    ['free', team.free],
    ['assigned', team.assigned],
    ['road', team.enRoute],
    ['site', team.onSite],
    ['off', team.offDuty]
  ];
  const said =
    `${team.free} free, ${team.assigned} with a visit assigned, ${team.enRoute} on the way, ` +
    `${team.onSite} on site, ${team.offDuty} off duty`;
  return (
    <div className="count team" title={said}>
      <b className="num">
        {team.free}
        <small> of {team.total}</small>
      </b>
      <span className="team-bar" aria-hidden="true">
        {parts.map(([kind, count]) => count > 0 && <i key={kind} className={kind} style={{ flexGrow: count }} />)}
      </span>
      <span>Technicians free</span>
      <span className="visually-hidden">{said}</span>
    </div>
  );
}

// ── One screen field the assignment needs (from Jira's transition screen) ─

function FieldInput({ field, value, onChange }) {
  const id = `field-${field.id}`;
  let input;
  if (field.kind === 'select') {
    input = (
      <select id={id} value={value || ''} onChange={(event) => onChange(event.target.value)}>
        <option value="" disabled>Choose</option>
        {(field.options || []).map((option) => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </select>
    );
  } else if (field.kind === 'multiselect') {
    input = (
      <select
        id={id}
        multiple
        value={value || []}
        onChange={(event) => onChange([...event.target.selectedOptions].map((option) => option.value))}
      >
        {(field.options || []).map((option) => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </select>
    );
  } else {
    const type = { number: 'number', date: 'date', datetime: 'datetime-local' }[field.kind] || 'text';
    input = <input id={id} type={type} value={value || ''} onChange={(event) => onChange(event.target.value)} />;
  }

  return (
    <label className="field" htmlFor={id}>
      <span>{field.name}</span>
      {input}
    </label>
  );
}

// ── The assignment bar under a row ───────────────────────────────────────
// Opens when a technician is clicked: who goes where, any screen field Jira
// still needs (Visit Region starts at the visit's region), and the button.

export function AssignBar({ row, pick, onAssigned, onCancel, assignOptions }) {
  const [form, setForm] = useState(null);
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const assignButton = useRef(null);

  useEffect(() => {
    let live = true;
    invoke('getAssignForm', { issueKey: row.key, region: row.region })
      .then((result) => {
        if (!live) return;
        if (result?.success) {
          setForm(result);
          setValues(Object.fromEntries((result.fields || []).filter((field) => field.value).map((field) => [field.id, field.value])));
        } else setError(result?.message || 'Could not load the assignment.');
      })
      .catch((caught) => live && setError(caught.message || 'Could not load the assignment.'));
    return () => {
      live = false;
    };
  }, [row.key, row.region]);

  // Nothing left to fill in: Enter or Space assigns straight away.
  useEffect(() => {
    const fields = form?.fields || [];
    if (form && form.mode !== 'blocked' && fields.every((field) => field.value)) assignButton.current?.focus();
  }, [form]);

  const assign = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await invoke('assignVisit', {
        issueKey: row.key,
        accountId: pick.accountId,
        values,
        region: row.region,
        // Who this row showed: the server refuses if that changed meanwhile.
        expectedAssignee: row.assignee?.accountId || null,
        // Extra checks a caller asks for (the Rovo widget: notOnTrip).
        ...(assignOptions || {})
      });
      // Success closes this bar, so it sets no state of its own after that.
      if (result?.success && result.ok) return onAssigned();
      setError(result?.error || result?.message || 'Jira refused the assignment.');
    } catch (caught) {
      setError(caught.message || 'Jira refused the assignment.');
    }
    setBusy(false);
  };

  const blocked = form?.mode === 'blocked';

  return (
    <div className="assign-bar" role="group" aria-label={`Assign ${row.key} to ${pick.displayName}`}>
      <span className="who">
        <Avatar name={pick.displayName} />
        <strong>{pick.displayName}</strong>
        {pick.option && <span className="subtlest num">{kmText(pick.option)} km · {Math.max(1, pick.option.minutes)} min</span>}
      </span>
      {(form?.fields || []).map((field) => (
        <FieldInput
          key={field.id}
          field={field}
          value={values[field.id]}
          onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
        />
      ))}
      <span className="actions">
        {(blocked || error) && (
          <span className="assign-error" role="alert">
            {blocked ? form.error : error}
          </span>
        )}
        <button ref={assignButton} type="button" className="btn primary" disabled={!form || busy || blocked} onClick={assign}>
          {busy ? 'Assigning…' : form?.mode === 'reassign' ? 'Reassign' : 'Assign'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </span>
    </div>
  );
}

// ── One technician on a row: a number that turns into Assign ────────────

function TechCell({ row, option, reachKm, picked, disabled, onPick }) {
  const suggested = option.accountId === row.suggested;
  const tone = [
    'cell',
    suggested ? 'pick' : '',
    option.mine ? 'mine' : '',
    option.busyWith ? 'taken' : '',
    !option.busyWith && !suggested && option.km > reachKm ? 'far' : '',
    picked?.key === row.key && picked.accountId === option.accountId ? 'chosen' : ''
  ]
    .filter(Boolean)
    .join(' ');

  const doing = option.state ? `${option.state.kind === 'site' ? 'on site at' : 'on the way to'} ${option.state.key}` : '';
  const notes = [
    travelWords(option),
    suggested ? 'suggested' : '',
    option.busyWith ? `taken by ${option.busyWith}` : '',
    doing
  ]
    .filter(Boolean)
    .join(', ');

  const content = (
    <>
      <Avatar name={option.displayName} />
      <span className="cell-name">{option.displayName}</span>
      {option.busyWith && <span className="tag num">{option.busyWith}</span>}
      {option.state && <StateIcon kind={option.state.kind} />}
      <span className="cell-km num">{kmText(option)}</span>
      {!option.mine && <span className="cell-act">{row.assignee ? 'Reassign' : 'Assign'}</span>}
    </>
  );

  if (option.mine) {
    return (
      <span className={tone} title={`Assigned · ${notes}`}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={tone}
      title={notes}
      disabled={disabled}
      aria-label={`${row.assignee ? 'Reassign' : 'Assign'} ${row.key} to ${option.displayName}, ${notes}`}
      onClick={() => onPick({ key: row.key, accountId: option.accountId, displayName: option.displayName, option })}
    >
      {content}
    </button>
  );
}

// ── One visit row, with its "more" panel and assignment bar ──────────────

function VisitRow({ row, now, reachKm, people, picked, expanded, bulkNote, disabled, onPick, onExpand, onAssigned, onCancel, onAsk }) {
  const late = !row.assignee && slaAtRisk(row.slas, now);
  const open = picked?.key === row.key;
  const onRow = row.options.slice(0, ON_ROW);
  const rest = row.options.slice(ON_ROW);
  const listed = new Set(row.options.map((option) => option.accountId));
  const others = people.filter((person) => !listed.has(person.accountId));

  return (
    <>
      <tr className={open || expanded ? 'picked' : ''}>
        <th scope="row" className="visit">
          <div className="visit-line">
            <button type="button" className="issue-key" onClick={() => openIssue(row.key)}>{row.key}</button>
            {row.assignee ? (
              <span title={`Assigned to ${row.assignee.displayName}`}><Avatar name={row.assignee.displayName} /></span>
            ) : (
              row.created && <span className={`num ${late ? 'late' : 'age'}`} title="Waiting since created">{ageText(row.created, now)}</span>
            )}
            {row.needs && <span className="needs" title={needsWords(row, reachKm)}>Needs you</span>}
          </div>
          <div className="visit-sub" title={row.address || ''}>{row.located || row.pinNote ? row.summary : 'No site location'}</div>
          {row.pinNote && (
            <div className={`pin-note${row.pinNote.isWarning ? ' warn' : ''}`} title={row.pinNote.fix || ''}>
              {row.pinNote.text}{!row.located && row.pinNote.fix ? ` ${row.pinNote.fix}` : ''}
            </div>
          )}
          {row.needs && onAsk && (
            <button
              type="button"
              className="ask-rovo"
              title={`Ask Field Trip Dispatcher who should take ${row.key}`}
              onClick={() => onAsk(`Who should take ${row.key}? The Field Trip page says: ${needsWords(row, reachKm).replace(/[.…]$/, '')}.`)}
            >
              Ask Dispatcher
            </button>
          )}
          {bulkNote && <div className="assign-error" role="alert">{bulkNote}</div>}
        </th>
        {Array.from({ length: ON_ROW }, (_, index) => (
          <td key={index}>
            {onRow[index] && (
              <TechCell row={row} option={onRow[index]} reachKm={reachKm} picked={picked} disabled={disabled} onPick={onPick} />
            )}
          </td>
        ))}
        <td className="more-cell">
          <button
            type="button"
            className="btn icon subtle"
            aria-label={`More technicians for ${row.key}`}
            aria-expanded={expanded}
            title="More"
            onClick={() => onExpand(expanded ? null : row.key)}
          >
            <MoreIcon />
          </button>
        </td>
        <td />
      </tr>
      {expanded && (
        <tr className="more-row">
          <td colSpan={ON_ROW + 3}>
            <div className="more-panel">
              {rest.map((option) => (
                <TechCell key={option.accountId} row={row} option={option} reachKm={reachKm} picked={picked} disabled={disabled} onPick={onPick} />
              ))}
              <label className="field someone">
                <span>Someone else</span>
                <select
                  value=""
                  disabled={disabled}
                  onChange={(event) => {
                    const person = others.find((entry) => entry.accountId === event.target.value);
                    if (person) onPick({ key: row.key, accountId: person.accountId, displayName: person.displayName, option: null });
                  }}
                >
                  <option value="" disabled>Choose</option>
                  {others.map((person) => (
                    <option key={person.accountId} value={person.accountId}>
                      {person.displayName}{person.onDuty ? '' : ' (off duty)'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </td>
        </tr>
      )}
      {open && (
        <tr className="assign-row">
          <td colSpan={ON_ROW + 3}>
            <AssignBar key={picked.accountId} row={row} pick={picked} onAssigned={onAssigned} onCancel={onCancel} />
          </td>
        </tr>
      )}
    </>
  );
}

// ── Loading skeleton: the list's shape, without numbers ──────────────────

function Skeleton() {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      <div className="bar wide" />
      {[0, 1, 2, 3, 4].map((index) => <div key={index} className="bar" />)}
    </div>
  );
}

// ── The page ─────────────────────────────────────────────────────────────

export default function Manager() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [spaceId, setSpaceId] = useState(null);
  const [region, setRegion] = useState('all');
  const [needsOnly, setNeedsOnly] = useState(false);
  const [picked, setPicked] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [allAssigned, setAllAssigned] = useState(false);
  const [bulk, setBulk] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState(null);
  const [now, setNow] = useState(Date.now());
  // The Set up wizard: opened from the header, or shown on its own while
  // this site has no Field Trip space (getDispatchGrid says notSetUp).
  const [setupOpen, setSetupOpen] = useState(false);
  const loadedAt = useRef(0);
  const dispatcher = useDispatcher();

  const load = useCallback(async (id) => {
    setLoading(true);
    try {
      const result = await invoke('getDispatchGrid', { spaceId: id });
      if (result?.success || result?.notSetUp) {
        setData(result);
        setError(null);
        loadedAt.current = Date.now();
      } else {
        setError(result?.message || 'Could not load the plan.');
      }
    } catch (caught) {
      setError(caught.message || 'Could not load the plan.');
    } finally {
      setLoading(false);
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    load(spaceId);
  }, [load, spaceId]);

  // The space's remembered region tab, once its regions are known.
  const loadedSpace = data?.space?.id;
  useEffect(() => {
    if (loadedSpace) setRegion(savedRegion(loadedSpace));
  }, [loadedSpace]);

  // Waiting times tick on screen; this redraws only, it asks nothing.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  // Coming back to the tab after a while: load again (not mid-assignment).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > STALE_AFTER_MS && !bulk?.running) load(spaceId);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load, spaceId, bulk]);

  const assigned = () => {
    setPicked(null);
    setExpanded(null);
    load(spaceId);
  };

  if (setupOpen || data?.notSetUp) {
    const back = () => {
      setSetupOpen(false);
      load(spaceId);
    };
    return <SetupWizard onClose={setupOpen ? back : undefined} onDone={back} />;
  }

  if (!data && loading) {
    return (
      <main className="mgr">
        <h1>Field Trip</h1>
        <Skeleton />
      </main>
    );
  }

  if (!data) {
    return (
      <main className="mgr">
        <h1>Field Trip</h1>
        <div className="flag error" role="alert">
          <strong>Couldn't load the plan</strong>
          <div>{error}</div>
        </div>
        <button type="button" className="btn retry" onClick={() => load(spaceId)}>Try again</button>
      </main>
    );
  }

  if (!data.spaces?.length) {
    return (
      <main className="mgr">
        <h1>Field Trip</h1>
        <p className="empty">You can't assign visits in any field visit space. A Jira admin can give you the Assign issues permission.</p>
        <button type="button" className="btn" onClick={() => setSetupOpen(true)}>Set up a space</button>
      </main>
    );
  }

  const { plan, counts = [], rating, team, regions = [], people = [], reachKm } = data;
  const regionKnown = region === 'all' || regions.includes(region);
  const scope = regionKnown ? region : 'all';
  const inScope = (row) => scope === 'all' || row.region === scope;

  const waiting = plan.waiting.filter(inScope);
  const needing = waiting.filter((row) => row.needs);
  const shownWaiting = needsOnly ? needing : waiting;
  const suggestedRows = waiting.filter((row) => row.suggested && !row.needs);
  const assignedRows = plan.assigned.filter(inScope);
  const shownAssigned = allAssigned ? assignedRows : assignedRows.slice(0, ASSIGNED_SHOWN);
  const hidden = assignedRows.length - shownAssigned.length;
  const shownRows = [...shownWaiting, ...(needsOnly ? [] : shownAssigned)];
  const anyEstimate = shownRows.some((row) => row.options.slice(0, ON_ROW).some(isEstimate));
  const anyTaken = shownRows.some((row) => row.options.slice(0, ON_ROW).some((option) => option.busyWith));
  const anyMine = !needsOnly && shownAssigned.length > 0;
  const nobodyOnDuty = team && team.total - team.offDuty === 0;
  const running = Boolean(bulk?.running);

  const chooseRegion = (name) => {
    setRegion(name);
    setNeedsOnly(false);
    setConfirming(false);
    setPicked(null);
    setExpanded(null);
    saveRegion(data.space.id, name);
  };

  // Assign every suggestion in scope, a couple at a time; each visit shows
  // Jira's refusal if it has one, then the plan reloads. A plan older than
  // STALE_AFTER_MS is never assigned: it is loaded again for the manager to
  // check first. Each assignment goes with fromPlan, so the server also
  // refuses one whose visit or technician changed in the meantime (checked
  // right before each write: an assignment can't be taken back to Open).
  const assignSuggested = async () => {
    setConfirming(false);
    if (Date.now() - loadedAt.current > STALE_AFTER_MS) {
      setNotice('The plan was more than a minute old, so it has been loaded again. Check it, then assign.');
      await load(spaceId);
      return;
    }
    setNotice(null);
    const rows = suggestedRows.map((row) => ({ key: row.key, accountId: row.suggested, region: row.region }));
    if (!rows.length) return;
    setPicked(null);
    setExpanded(null);
    setBulk({ running: true, total: rows.length, done: 0, failed: {} });

    let next = 0;
    const work = async () => {
      while (next < rows.length) {
        const row = rows[next];
        next += 1;
        let failure = null;
        try {
          const result = await invoke('assignVisit', { issueKey: row.key, accountId: row.accountId, values: {}, region: row.region, fromPlan: true });
          if (!(result?.success && result.ok)) failure = result?.error || result?.message || 'Jira refused the assignment.';
        } catch (caught) {
          failure = caught.message || 'Jira refused the assignment.';
        }
        setBulk((current) => ({
          ...current,
          done: current.done + 1,
          failed: failure ? { ...current.failed, [row.key]: failure } : current.failed
        }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(BULK_PARALLEL, rows.length) }, work));
    setBulk((current) => ({ ...current, running: false }));
    load(spaceId);
  };

  const rowProps = {
    now,
    reachKm,
    people,
    picked,
    disabled: running,
    onPick: (pick) => {
      setPicked(pick);
    },
    onExpand: setExpanded,
    onAssigned: assigned,
    onCancel: () => setPicked(null),
    onAsk: dispatcher.available ? dispatcher.ask : null
  };
  const failedCount = bulk ? Object.keys(bulk.failed).length : 0;

  return (
    <main className="mgr">
      <header className="mgr-head">
        <h1>Field Trip</h1>
        {data.spaces.length > 1 ? (
          <select
            className="space-select"
            aria-label="Space"
            value={data.space.id}
            onChange={(event) => {
              setPicked(null);
              setExpanded(null);
              setBulk(null);
              setSpaceId(event.target.value);
            }}
          >
            {data.spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
          </select>
        ) : (
          <span className="space-name">{data.space.name}</span>
        )}
        {dispatcher.available && (
          <button
            type="button"
            className="btn"
            title="Ask Field Trip Dispatcher what needs you now"
            onClick={() => dispatcher.ask(`What needs me now in ${data.space.key}?`)}
          >
            Brief me
          </button>
        )}
        <button type="button" className="btn" disabled={running} onClick={() => setSetupOpen(true)}>Set up</button>
        <button type="button" className="btn icon" aria-label="Refresh" title="Refresh" disabled={loading || running} onClick={() => load(spaceId)}>
          <RefreshIcon />
        </button>
      </header>

      <nav className="counts" aria-label="Visits by status, open in Jira">
        {counts.map((count) => (
          <button
            key={count.id}
            type="button"
            className={`count ${count.id === 'unassigned' && count.count > 0 ? 'risk' : ''}`}
            onClick={() => openSearch(count.jql)}
          >
            <b className="num">{count.count ?? '–'}</b>
            <span>{count.label}</span>
          </button>
        ))}
        {rating && (
          <button type="button" className="count" title={`Average of ${rating.count} ratings`} onClick={() => openSearch(rating.jql)}>
            <b className="num">{rating.average ?? '–'}</b>
            <span>Rating, 7 days</span>
          </button>
        )}
        {team && team.total > 0 && <TeamCount team={team} />}
      </nav>

      {error && (
        <div className="flag error" role="alert">
          <strong>Couldn't refresh</strong>
          <div>{error}</div>
        </div>
      )}
      {notice && (
        <div className="flag" role="status">
          <div>{notice}</div>
        </div>
      )}
      {dispatcher.fallback && (
        <div className="flag" role="status">
          <div>
            Rovo couldn't open from this page. In Rovo chat, choose Field Trip Dispatcher and ask: <q>{dispatcher.fallback}</q>
          </div>
          <button type="button" className="link" onClick={dispatcher.dismiss}>Close</button>
        </div>
      )}
      {data.notReporting > 0 && (
        <div className="flag" role="status">
          <div>
            {data.notReporting} {data.notReporting === 1 ? 'technician on duty has' : 'technicians on duty have'} not sent a position for a while, so {data.notReporting === 1 ? 'is' : 'are'} not on the rows. Pick them under More if you know where they are.
          </div>
        </div>
      )}

      <div className="scope">
        {regions.length > 0 && (
          <div className="region-tabs" role="group" aria-label="Region">
            {['all', ...regions].map((name) => {
              const count = plan.waiting.filter((row) => name === 'all' || row.region === name).length;
              return (
                <button
                  key={name}
                  type="button"
                  className={`region-tab ${scope === name ? 'on' : ''}`}
                  aria-pressed={scope === name}
                  onClick={() => chooseRegion(name)}
                >
                  {name === 'all' ? 'All' : name}
                  <b className="num">{count}</b>
                </button>
              );
            })}
          </div>
        )}
        <div className="scope-actions">
          {needing.length > 0 && (
            <button
              type="button"
              className={`needs-filter ${needsOnly ? 'on' : ''}`}
              aria-pressed={needsOnly}
              onClick={() => {
                setNeedsOnly(!needsOnly);
                setConfirming(false);
              }}
            >
              {needing.length} {needing.length === 1 ? 'needs' : 'need'} you
            </button>
          )}
          {/* Assignments can't be taken back to Open, so "all" asks once, in place. */}
          {confirming && !running && (
            <button type="button" className="btn" onClick={() => setConfirming(false)}>Cancel</button>
          )}
          {(suggestedRows.length > 0 || running) && (
            <button
              type="button"
              className="btn primary"
              disabled={running || loading}
              onClick={confirming ? assignSuggested : () => setConfirming(true)}
            >
              {running
                ? `Assigning ${bulk.done} of ${bulk.total}…`
                : confirming
                  ? `Yes, assign ${suggestedRows.length}`
                  : `Assign ${suggestedRows.length} suggested`}
            </button>
          )}
        </div>
      </div>
      <div className="visually-hidden" role="status" aria-live="polite">
        {bulk && !bulk.running ? `${bulk.total - failedCount} assigned${failedCount ? `, ${failedCount} refused` : ''}.` : ''}
      </div>

      <div className={`grid-wrap ${loading ? 'busy' : ''}`}>
        <table className="grid">
          <colgroup>
            <col className="c-visit" />
            {Array.from({ length: ON_ROW }, (_, index) => <col key={index} className="c-tech" />)}
            <col className="c-more" />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="visit corner">
                <span className="num">{data.distanceSource === 'road' ? 'Road km' : 'Est. km'} · {clockText(data.measuredAt)}</span>
              </th>
              <th scope="colgroup" colSpan={ON_ROW}>{nobodyOnDuty ? 'No technician on duty' : 'Nearest technicians'}</th>
              <th />
              <th />
            </tr>
          </thead>
          <tbody>
            {!shownWaiting.length && (
              <tr className="quiet">
                <td colSpan={ON_ROW + 3}>No visit is waiting for a technician.</td>
              </tr>
            )}
            {shownWaiting.map((row) => (
              <VisitRow key={row.key} row={row} expanded={expanded === row.key} bulkNote={bulk?.failed?.[row.key]} {...rowProps} />
            ))}
            {data.waitingCapped && !needsOnly && (
              <tr className="quiet">
                <td colSpan={ON_ROW + 3}>
                  Showing the oldest {plan.waiting.length} waiting visits. Unassigned above opens all of them in Jira.
                </td>
              </tr>
            )}

            {assignedRows.length > 0 && !needsOnly && (
              <tr className="group">
                <th scope="rowgroup" colSpan={ON_ROW + 3}>Assigned, not started · {assignedRows.length}</th>
              </tr>
            )}
            {!needsOnly &&
              shownAssigned.map((row) => <VisitRow key={row.key} row={row} expanded={expanded === row.key} {...rowProps} />)}
            {hidden > 0 && !needsOnly && (
              <tr className="more">
                <td colSpan={ON_ROW + 3}>
                  <button type="button" className="link" onClick={() => setAllAssigned(true)}>{hidden} more</button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {(waiting.length > 0 || assignedRows.length > 0) && !nobodyOnDuty && (
        <footer className="key">
          <span><i className="swatch pick" />Suggested</span>
          {anyTaken && <span><i className="tag num">{data.space.key}</i>Taken by another visit</span>}
          {anyMine && <span><i className="swatch mine" />Assigned</span>}
          {anyEstimate && <span>~ estimate</span>}
        </footer>
      )}
      {/* Geoapify's terms ask for both. */}
      <p className="subtlest small">
        Powered by <button type="button" className="link" onClick={() => router.open('https://www.geoapify.com/')}>Geoapify</button>
        , © <button type="button" className="link" onClick={() => router.open('https://www.openstreetmap.org/copyright')}>OpenStreetMap</button> contributors
      </p>
    </main>
  );
}
