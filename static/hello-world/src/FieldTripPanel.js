// The Field Trip panel on a visit (jira:issueContext field-trip-live-location).
// What it shows follows the visit:
//   - Open or Assigned, for someone who may assign visits in its space: who
//     could take it, nearest first, measured by road from where they were
//     last (an estimate, shown with ~, when the map does not answer), with what
//     they are doing and their open visits; the nearest free technician; Let
//     Rovo decide for this one visit (Rovo's ranked picks arrive here live);
//     Assign on any name.
//   - Otherwise: the technician's trip location (LiveTrip).
//   - Either way, above it: a warning when Site Coordinates is an
//     approximate pin, with how to make it exact (Harsha, 21 Dec). On a
//     visit under the two-map check, how its pin stands and, for a
//     dispatcher, Retry lookup (PinCheck).
// Every number is Field Trip's (src/dispatch.js loadVisitDispatch). Assign
// re-checks that the visit and the technician have not changed meanwhile.
// It loads when opened, when the tab comes back into view, on Refresh and
// after an assignment; it never polls.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { events, invoke, rovo, router, view } from '@forge/bridge';
import { Avatar } from './App';
import { ageText, AssignBar, slaAtRisk, StateIcon, travelWords } from './Manager';
import LiveTrip from './LiveTrip';
import { EXACT_PIN_HINT, PRECISION_TEXT } from './pinWords';
import { kmOf, openText, RovoPicks, toPick } from './RovoBoard';
import { rowState, WIDGET_ASSIGN_OPTIONS } from './rovoRows';
import { useRovoRun } from './useRovoRun';
import { AUDITOR_PROMPT } from './agentPrompts.generated';
import './RovoBoard.css';

const NEEDS_TEXT = {
  location: 'No site location yet: distances need the address to be located.',
  // "Free": those on the way to a visit are left out here (src/dispatch.js decideFor).
  nobody: 'Nobody free with a known position.',
  far: 'Nobody free within reach.',
  busy: 'Everyone near already has a visit waiting.'
};

const stateOf = (now) => (now?.startsWith('on site') ? 'site' : now?.startsWith('on the way') ? 'road' : null);

function Candidate({ candidate, label, chosen, onPick, visitKey }) {
  const kind = stateOf(candidate.now);
  return (
    <button
      type="button"
      className={`rb-pick${chosen ? ' on' : ''}`}
      onClick={() => onPick(candidate)}
      title={`Assign ${visitKey} to ${candidate.name}, ${travelWords(toPick(candidate).option)}`}
    >
      <Avatar name={candidate.name} />
      <span className="rb-who">
        <strong>
          {candidate.name}
          {candidate.isAssignee && <span className="subtlest"> · assigned</span>}
          {label && <span className="subtlest"> · {label}</span>}
        </strong>
        <span className="num">
          {kmOf(candidate)} km · {Math.max(1, candidate.roadMinutes)} min
          {kind && (
            <span className="rb-state">
              <StateIcon kind={kind} /> {candidate.now}
            </span>
          )}
          {candidate.alreadyWaitingForThem && <span className="rb-state">· has {candidate.alreadyWaitingForThem}</span>}
          {openText(candidate.openVisits) && <span className="rb-state">{openText(candidate.openVisits)}</span>}
        </span>
      </span>
    </button>
  );
}

function VisitDispatch({ answer, reload }) {
  const [assigning, setAssigning] = useState(null); // { pick, fromRovo }
  const { rovoOn, run, picks, starting, note, start, catchUpRun } = useRovoRun({ forThisVisit: true });

  const refresh = useCallback(() => {
    catchUpRun();
    reload();
  }, [catchUpRun, reload]);

  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [refresh]);

  const head = (
    <div className="rb-head">
      <button type="button" className="btn subtle" onClick={refresh}>Refresh</button>
    </div>
  );
  if (answer.error) {
    return (
      <div className="rb">
        <div className="flag error">{answer.error}</div>
        {head}
      </div>
    );
  }

  const { visit, assignee, nearestFree } = answer;
  const now = Date.now();
  const late = slaAtRisk(visit.slaClocks, now);
  const candidates = visit.candidates || [];
  const nearest = candidates.find((candidate) => candidate.accountId === nearestFree);
  // AssignBar's view of the visit: who it showed as assignee is re-checked before the write.
  const row = { key: visit.key, region: visit.region, assignee, options: candidates };
  const chosen = (fromRovo) => (assigning && assigning.fromRovo === fromRovo ? assigning.pick.accountId : null);
  const choose = (candidate, fromRovo = false) => setAssigning({ pick: toPick(candidate), fromRovo });

  return (
    <div className="rb rb-panel">
      <div className="rb-visit">
        <span className="subtlest">{visit.region || 'No region'}</span>
        {visit.waitingMinutes !== null && <span className={`num${late ? ' late' : ''}`}>waiting {ageText(new Date(now - visit.waitingMinutes * 60000).toISOString(), now)}</span>}
        <span className="rb-actions">
          <button type="button" className="btn subtle" onClick={refresh}>Refresh</button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setAssigning(null);
              start(answer.space.id);
            }}
            disabled={!rovoOn || starting || visit.noneAvailable}
            title={rovoOn ? '' : 'Rovo is off on this site'}
          >
            {starting ? 'Starting Rovo…' : 'Let Rovo decide'}
          </button>
        </span>
      </div>
      {note && <div className="flag error">{note}</div>}
      {visit.noneAvailable && <div className="rb-empty">{(visit.needs === 'location' && visit.siteNote) || NEEDS_TEXT[visit.needs] || NEEDS_TEXT.nobody}</div>}

      <RovoPicks
        key={run?.runId || 'none'}
        row={{ key: visit.key, options: candidates }}
        picks={picks[visit.key]}
        state={rowState({ key: visit.key, index: 0 }, run, picks, now)}
        chosen={chosen(true)}
        onPick={(pick) => choose(pick, true)}
      />

      {candidates.length > 0 && (
        <div className="rb-app">
          <span className="rb-label">Nearest</span>
          <ol className="rb-list">
            {candidates.map((candidate) => (
              <li key={candidate.accountId}>
                <Candidate
                  candidate={candidate}
                  visitKey={visit.key}
                  label={candidate === nearest ? 'nearest free' : null}
                  chosen={chosen(false) === candidate.accountId}
                  onPick={(picked) => choose(picked)}
                />
              </li>
            ))}
          </ol>
        </div>
      )}

      {assigning && (
        <AssignBar
          // A new bar per pick, so a refusal shown for one technician never stays under the next.
          key={`${assigning.fromRovo}-${assigning.pick.accountId}`}
          row={row}
          pick={assigning.pick}
          // As in the widget: refused if the technician has started a trip meanwhile.
          assignOptions={WIDGET_ASSIGN_OPTIONS}
          onCancel={() => setAssigning(null)}
          onAssigned={() => {
            setAssigning(null);
            // The issue view shows the new assignee; not every host supports refresh.
            if (typeof view.refresh === 'function') view.refresh().catch(() => {});
            reload();
          }}
        />
      )}
    </div>
  );
}

// The app's second Rovo agent (manifest.yml rovo:agent): key and name must match.
const AUDITOR = { type: 'forge', agentKey: 'field-trip-auditor', agentName: 'Field Trip Auditor' };

/**
 * Ask the Auditor about this visit, and read how it works. Agents built by a
 * Forge app are hard to find in Jira, so the visit itself opens it; its
 * instructions are the very text it runs on (decisions.md, 14 Dec). Shown
 * only where Rovo is on.
 */
function AuditorBar() {
  const [available, setAvailable] = useState(false);
  const [fallback, setFallback] = useState(null);

  useEffect(() => {
    let live = true;
    rovo.isEnabled().then((on) => live && setAvailable(on === true)).catch(() => live && setAvailable(false));
    return () => { live = false; };
  }, []);

  const ask = async () => {
    setFallback(null);
    const key = (await view.getContext().catch(() => null))?.extension?.issue?.key;
    const prompt = key ? `What happened on ${key}?` : 'What happened on this visit?';
    try {
      await rovo.open({ ...AUDITOR, prompt });
    } catch (caught) {
      console.warn('Opening Rovo failed:', caught?.message);
      setFallback(prompt);
    }
  };

  if (!available) return null;
  return (
    <div className="rb rb-auditor">
      <button type="button" className="btn" onClick={ask}>Ask the Auditor</button>
      {fallback && <p className="rb-hint">Jira could not open Rovo here. Ask Field Trip Auditor: “{fallback}”</p>}
      <details className="rb-how">
        <summary>How the Auditor works</summary>
        <pre className="rb-prompt">{AUDITOR_PROMPT}</pre>
      </details>
    </div>
  );
}

/**
 * The technician app as a link on every visit, so whoever has the ticket open
 * (on a phone too) taps straight into the app in the browser (Harsha, 20 Dec).
 * One resolver call when the panel opens; no Jira call (the address is the
 * app's own web trigger). Hidden if the address can't be had.
 */
export function TechnicianAppLink() {
  const [url, setUrl] = useState(null);

  useEffect(() => {
    let live = true;
    invoke('getTechnicianAppUrl')
      .then((result) => live && result?.success && setUrl(result.shareUrl || result.url))
      .catch(() => {});
    return () => { live = false; };
  }, []);

  if (!url) return null;
  return (
    <div className="rb rb-techapp">
      <a
        className="link"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => { event.preventDefault(); router.open(url); }}
      >
        Open in technician app
      </a>
    </div>
  );
}

/** Why the last Retry lookup was refused: until the next one. */
const Refusal = ({ text }) => <div className="flag error" role="alert">{text}</div>;

/**
 * The pin of a visit under the two-map check, before Start trip: how it
 * stands, in the server's words (src/lib/pin-text.js), Retry lookup after an
 * outage. Jira's native Site Coordinates field is the only editor.
 * Why a click was refused is kept by SitePinNote: the reload after it may
 * bring another pin, and this component starts over for that one.
 */
function PinCheck({ pin, reload, refusal, setRefusal }) {
  const [busy, setBusy] = useState(false);

  const send = async (request) => {
    setBusy(true);
    setRefusal(null);
    try {
      const result = await request;
      if (result?.success !== true) setRefusal(result?.message || 'Field Trip could not finish this. Try again.');
    } catch (caught) {
      setRefusal(caught.message || 'Field Trip could not finish this. Try again.');
    }
    setBusy(false);
    reload();
  };

  return (
    <div className="rb rb-pin">
      <div className={pin.isWarning ? 'flag warn' : 'flag'} role="status">{pin.text}</div>
      {refusal && <Refusal text={refusal} />}
      {pin.editorHelp && <div className="flag warn">{pin.editorHelp}</div>}
      {pin.canRetry && (
        <button type="button" className="btn" disabled={busy} onClick={() => send(invoke('retryPinLookup', { revision: pin.revision, runId: pin.runId }))}>Retry lookup</button>
      )}
    </div>
  );
}

/**
 * "Approximate pin" on the visit, when Site Coordinates is not an exact
 * building. Refresh on issue changes and when the tab becomes visible.
 * A visit under the two-map check shows PinCheck instead until Start trip.
 */
function SitePinNote() {
  const [pin, setPin] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const isLive = useRef(true);

  const sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const result = await invoke('getSitePin');
      if (isLive.current && request === sequence.current && result?.success) {
        setPin({ precision: result.precision, locked: result.locked === true, check: result.pin || null });
      }
    } catch {
      // Keep the last successful status until the next refresh.
    }
  }, []);

  useEffect(() => {
    isLive.current = true;
    let refresh;
    const subscription = events.on('JIRA_ISSUE_CHANGED', ({ changes } = {}) => {
      if (!isLive.current || !changes?.some(change => change.changeType === 'updated')) return;
      // A native edit may reach the panel before the backend issue trigger.
      clearTimeout(refresh);
      refresh = setTimeout(load, 3000);
      return load();
    }).catch(() => null);
    const onShow = () => {
      if (document.visibilityState === 'visible') load();
    };
    load();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      isLive.current = false;
      clearTimeout(refresh);
      subscription.then(listener => listener?.unsubscribe()).catch(() => {});
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [load]);

  if (pin?.check) {
    const { revision, runId } = pin.check;
    return <PinCheck key={`${revision} ${runId}`} pin={pin.check} reload={load} refusal={refusal} setRefusal={setRefusal} />;
  }
  const isApproximate = Boolean(pin?.precision) && pin.precision !== 'exact';
  if (!isApproximate && !refusal && !pin?.locked) return null;
  return (
    <div className="rb rb-pin">
      {pin?.locked && <div className="flag" role="status">Site Coordinates are locked from En Route onward.</div>}
      {refusal && <Refusal text={refusal} />}
      {isApproximate && <div className="flag warn">
        <strong>Approximate pin</strong>
        Site Coordinates: {PRECISION_TEXT[pin.precision] || PRECISION_TEXT.area}.{' '}
        {!pin.locked && EXACT_PIN_HINT}
      </div>}
    </div>
  );
}

export default function FieldTripPanel() {
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const result = await invoke('getVisitDispatch', {});
      if (result?.success === false) setError(result.message);
      else {
        setError(null);
        setAnswer(result);
      }
    } catch (caught) {
      setError(caught.message || 'Could not load who could take this visit.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The pin, the technician link and the Auditor never wait for the distances.
  return (
    <>
      <SitePinNote />
      {error && (
        <div className="rb">
          <div className="flag error" role="alert">{error}</div>
          <button type="button" className="btn" onClick={load}>Try again</button>
        </div>
      )}
      {!answer && !error && <div className="rb">Loading…</div>}
      {answer && (answer.mode !== 'dispatch' ? <LiveTrip /> : <VisitDispatch answer={answer} reload={load} />)}
      <TechnicianAppLink />
      <AuditorBar />
    </>
  );
}
