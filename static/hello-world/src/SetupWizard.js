// Field Trip: Set up wizard (Apps → Field Trip → Set up), from Harsha's
// mockup of 14 Dec. A Jira admin creates a Field Visits space in five
// screens: Start → What you'll get → Set up your space → Setting up… → Ready.
// Design: docs/superpowers/specs/2026-12-14-setup-wizard-design.md.
//
// The page only asks and shows. The server builds the space one step per
// `runSetupStep` call (each under Forge's resolver time limit, each safe to
// repeat), so a closed tab or a failed step resumes where it stopped. Jira's
// own error text is shown as text with a Retry.
//
// Setup only ever creates a new space: "Link existing space" was dropped
// (Harsha, 14 Dec). What it creates is Field Trip's real space (the FV
// workflow, fields, visit check and checklist), not a generic template.
//
// `onClose` (header Close) is given when the manager page opened the wizard
// on purpose; `onDone` (Ready → Done) returns to the manager page.
// `api` and `nav` are injectable so the local preview (setupPreview.js) can
// click through the screens without Jira; in Jira they are @forge/bridge.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, rovo, router } from '@forge/bridge';
import { Avatar } from './App';
import QrCode from './QrCode';
import { SETUP_STEPS, checkInputs, countryName, isFinished, keyFromName, nextStep, rovoSlashPrompt, stepRows } from './setupSteps';
import './SetupWizard.css';

const SETUP_GUIDE_AGENT = { type: 'forge', agentKey: 'field-trip-setup-guide', agentName: 'Field Trip Setup Guide' };
const BRIDGE_API = {
  invoke,
  rovoEnabled: () => rovo.isEnabled(),
  openRovo: (prompt) => rovo.open({ ...SETUP_GUIDE_AGENT, prompt }),
  openDefaultRovo: (prompt) => rovo.open({ type: 'default', prompt })
};
const BRIDGE_NAV = { open: (url) => router.open(url), navigate: (path) => router.navigate(path) };
const SEARCH_DELAY_MS = 300;

/** Whether Rovo is on for this site; null when the page can't tell. Only the page can ask. */
async function rovoOn(api) {
  try {
    return api.rovoEnabled ? Boolean(await api.rovoEnabled()) : null;
  } catch {
    return null;
  }
}

function errorText(caught, fallback) {
  return (caught && (caught.message || String(caught))) || fallback;
}

// ── Small pieces ─────────────────────────────────────────────────────────

function Flag({ tone = 'info', title, children }) {
  return (
    <div className={`flag ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {title && <strong>{title}</strong>}
      {children && <div>{children}</div>}
    </div>
  );
}

function Field({ id, label, required, hint, error, children }) {
  return (
    <div className={`sw-field ${error ? 'invalid' : ''}`}>
      <label htmlFor={id}>
        {label}
        {required && <span className="sw-req" aria-hidden="true">*</span>}
      </label>
      {children}
      {error ? (
        <div className="sw-error" id={`${id}-error`}>{error}</div>
      ) : (
        hint && <div className="sw-hint" id={`${id}-hint`}>{hint}</div>
      )}
    </div>
  );
}

function StepIcon({ state }) {
  if (state === 'done') {
    return (
      <svg className="sw-icon done" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="8" />
        <path d="M4.5 8.2l2.3 2.3 4.7-4.9" />
      </svg>
    );
  }
  if (state === 'failed') {
    return (
      <svg className="sw-icon failed" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="8" />
        <path d="M8 4.2v4.6M8 11.2v.4" />
      </svg>
    );
  }
  if (state === 'running') return <span className="sw-spinner" aria-hidden="true" />;
  return <span className="sw-icon waiting" aria-hidden="true" />;
}

const WORKFLOW = ['Open', 'Assigned', 'En Route', 'In Progress', 'Visit Complete', 'Closed'];

// Countries by name, for the maps line. Region codes that are not countries are left out.
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
function countryOptions(locale) {
  let names;
  try {
    names = new Intl.DisplayNames([locale || 'en'], { type: 'region' });
  } catch {
    return [];
  }
  const options = [];
  for (let a = 65; a <= 90; a += 1) {
    for (let b = 65; b <= 90; b += 1) {
      const code = String.fromCharCode(a, b);
      if (NOT_COUNTRIES.has(code)) continue;
      const name = names.of(code);
      if (name && name !== code && name !== 'Unknown Region') options.push({ code: code.toLowerCase(), name });
    }
  }
  return options.sort((x, y) => x.name.localeCompare(y.name));
}

function timeZoneOptions(current) {
  try {
    const zones = Intl.supportedValuesOf('timeZone');
    return zones.includes(current) || !current ? zones : [current, ...zones];
  } catch {
    return current ? [current] : [];
  }
}

// ── Settings file (Export / Import, admin only) ──────────────────────────
// Moves this site's settings between environments or restores them. Text,
// not a download: Jira's app frame may block downloads.

function SettingsFile({ api, onImported }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const run = async (name, payload) => {
    setBusy(true);
    setResult(null);
    try {
      const answer = await api.invoke(name, payload);
      if (answer?.success === false && answer.message) setResult({ tone: 'error', title: answer.message });
      else return answer;
    } catch (caught) {
      setResult({ tone: 'error', title: errorText(caught, 'Field Trip did not answer.') });
    } finally {
      setBusy(false);
    }
    return null;
  };

  const exportFile = async () => {
    const answer = await run('exportSettings', {});
    if (!answer) return;
    if (answer.settings) setText(answer.settings);
    else setResult({ tone: 'info', title: 'No settings saved on this site yet.' });
  };

  const importFile = async () => {
    const answer = await run('importSettings', { settings: text });
    if (!answer) return;
    if (answer.success) {
      setResult({ tone: 'info', title: `Imported. ${answer.spaces === 1 ? '1 space' : `${answer.spaces} spaces`}.` });
      onImported();
    } else {
      setResult({ tone: 'error', title: 'Not imported', errors: answer.errors || [] });
    }
  };

  return (
    <details className="sw-settings">
      <summary>Settings file</summary>
      <div className="sw-field">
        <label htmlFor="sw-settings-text">Settings (JSON)</label>
        <textarea id="sw-settings-text" className="sw-input sw-textarea" rows={8} spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} />
      </div>
      <div className="sw-actions">
        <button type="button" className="btn" onClick={exportFile} disabled={busy}>Export</button>
        <button type="button" className="btn" onClick={importFile} disabled={busy || !text.trim()}>Import</button>
      </div>
      {result && (
        <Flag tone={result.tone} title={result.title}>
          {result.errors?.length ? <ul>{result.errors.map((error) => <li key={error}>{error}</li>)}</ul> : null}
        </Flag>
      )}
    </details>
  );
}

// ── Screen 1: Start ──────────────────────────────────────────────────────

function Start({ api, state, onStart, onPreview, onViewReady, onResume, onDiscard, onImported }) {
  const unfinished = state.run && !isFinished(state.run);
  const completed = state.run && isFinished(state.run);
  // Temporary diagnostic (remove before production): reads this space's queues and SLAs.
  const [diagnosis, setDiagnosis] = useState('');
  const diagnose = async () => {
    setDiagnosis('Checking…');
    try {
      const answer = await api.invoke('diagnoseDesk', { key: 'FV' });
      setDiagnosis(JSON.stringify(answer, null, 2));
    } catch (caught) {
      setDiagnosis(String(caught?.message || caught));
    }
  };
  return (
    <>
      <div className="sw-title">
        <h2>Set up a Field Visits space</h2>
        <p>Field Trip runs on its own service space: visits, the technician trail, and the checks that keep every visit honest.</p>
      </div>
      <div className="sw-card">
        <div className="sw-card-icon" aria-hidden="true">FV</div>
        <div className="sw-card-body">
          <h3>Field Visits</h3>
          <p>Customers book a visit; you assign a technician; their phone records the trip, the arrival and the proof of work.</p>
          {unfinished ? (
            <>
              <p className="sw-note">
                Setup of <b>{state.run.inputs?.name}</b> ({state.run.inputs?.key}) stopped at “
                {SETUP_STEPS.find((step) => step.id === nextStep(state.run))?.label}”.
              </p>
              <div className="sw-card-actions">
                <button type="button" className="btn primary" onClick={onResume}>Continue setup</button>
                {!state.run.ids?.projectId && <button type="button" className="btn" onClick={onDiscard}>Start over</button>}
              </div>
            </>
          ) : (
            <div className="sw-card-actions">
              <button type="button" className="btn primary" onClick={onStart}>
                {completed ? 'Set up another space' : 'Set up'}
              </button>
              {completed && (
                <button type="button" className="btn" onClick={onViewReady}>
                  View setup summary ({state.run.inputs?.key})
                </button>
              )}
              <button type="button" className="link" onClick={onPreview}>What gets created?</button>
            </div>
          )}
        </div>
      </div>
      {state.configured && !unfinished && (
        <p className="sw-hint">Field Trip already runs a space on this site. This adds another.</p>
      )}
      {/* Temporary diagnostic (remove before production). */}
      <div className="sw-hint">
        <button type="button" className="btn" onClick={diagnose}>Diagnostic: queues and SLAs</button>
        {diagnosis && <pre>{diagnosis}</pre>}
      </div>
      <SettingsFile api={api} onImported={onImported} />
    </>
  );
}

// ── Screen 2: What you'll get ────────────────────────────────────────────

function Preview({ onBack, onNext }) {
  return (
    <>
      <div className="sw-title">
        <h2>What you'll get</h2>
        <p>Everything below is created for you. You only name the space and pick your people.</p>
      </div>

      <section className="sw-box" aria-labelledby="sw-get">
        <h3 id="sw-get" className="visually-hidden">Included</h3>
        <div className="sw-get">
          <h4>Request type</h4>
          <p><b>Book a field visit</b>: the customer gives the site address, Field Trip pins it on the map.</p>
        </div>
        <div className="sw-get">
          <h4>Workflow</h4>
          <div className="sw-flow" aria-label={`${WORKFLOW.join(', then ')}; or Cancelled`}>
            {WORKFLOW.map((status, index) => (
              <React.Fragment key={status}>
                {index > 0 && <span className="sw-arrow" aria-hidden="true">→</span>}
                <span className={`loz ${status === 'Closed' ? 'ok' : index === 0 ? '' : 'blue'}`}>{status}</span>
              </React.Fragment>
            ))}
            <span className="sw-or" aria-hidden="true">or</span>
            <span className="loz">Cancelled</span>
          </div>
        </div>
        <div className="sw-get">
          <h4>Visit check</h4>
          <p>Start trip, End trip (within 50 m of the site), Complete visit (photos and checklist) and Close are checked by Field Trip before Jira lets them through.</p>
        </div>
        <div className="sw-get">
          <h4>Also included</h4>
          <ul>
            <li>Visit details people fill in, and the trip and audit trail only Field Trip writes</li>
            <li>On-site completion checklist (Jira form)</li>
            <li>Screens for assign, complete, feedback and cancel</li>
            <li>Assignee locked once the trip starts</li>
            <li>A technician link for phones</li>
          </ul>
        </div>
        <div className="sw-get">
          <h4>Add by hand later</h4>
          <p>Request type portal form and SLAs: Jira has no way for an app to configure them automatically. Follow the setup links afterwards to finish them.</p>
        </div>
      </section>

      <div className="sw-get sw-fill">
        <h4>What you'll fill in</h4>
        <p>Space name · Space key · People</p>
      </div>

      <div className="sw-actions">
        <button type="button" className="btn" onClick={onBack}>Back</button>
        <button type="button" className="btn primary" onClick={onNext}>Next</button>
      </div>
    </>
  );
}

// ── Screen 3: Set up your space ──────────────────────────────────────────

function PeoplePicker({ api, people, onChange, error }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const asked = useRef(0);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) {
      setResults([]);
      setSearchError('');
      return undefined;
    }
    const ask = ++asked.current;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const result = await api.invoke('searchPeople', { query: text });
        if (ask !== asked.current) return;
        setResults(result?.people || []);
        setSearchError(result?.message || '');
      } catch (caught) {
        if (ask === asked.current) setSearchError(errorText(caught, 'Could not search people.'));
      } finally {
        if (ask === asked.current) setSearching(false);
      }
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [api, query]);

  const chosen = new Set(people.map((person) => person.accountId));
  const add = (person) => {
    onChange([...people, person]);
    setQuery('');
    setResults([]);
  };

  return (
    <Field id="sw-people" label="People" required error={error} hint="The first person is the space lead. Everyone here can be assigned visits.">
      {people.length > 0 && (
        <ul className="sw-people">
          {people.map((person, index) => (
            <li key={person.accountId}>
              <Avatar name={person.displayName} />
              <span className="sw-person">{person.displayName}</span>
              {index === 0 && <span className="loz">Lead</span>}
              <button
                type="button"
                className="sw-remove"
                aria-label={`Remove ${person.displayName}`}
                onClick={() => onChange(people.filter((item) => item.accountId !== person.accountId))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        id="sw-people"
        className="sw-input"
        type="search"
        autoComplete="off"
        placeholder="Search by name or email"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-describedby={error ? 'sw-people-error' : 'sw-people-hint'}
      />
      {(results.length > 0 || searching || searchError || query.trim().length >= 2) && (
        <div className="sw-results" role="listbox" aria-label="People found">
          {searching && <div className="sw-hint">Searching…</div>}
          {!searching && searchError && <div className="sw-error">{searchError}</div>}
          {!searching && !searchError && results.length === 0 && query.trim().length >= 2 && <div className="sw-hint">Nobody found.</div>}
          {results.map((person) => (
            <button
              key={person.accountId}
              type="button"
              role="option"
              aria-selected={chosen.has(person.accountId)}
              className="sw-result"
              disabled={chosen.has(person.accountId)}
              onClick={() => add(person)}
            >
              <Avatar name={person.displayName} />
              <span>{person.displayName}</span>
              {chosen.has(person.accountId) && <span className="sw-hint">Added</span>}
            </button>
          ))}
        </div>
      )}
    </Field>
  );
}

function SpaceForm({ api, state, inputs, setInputs, onBack, onCreate, sending, sendError }) {
  const [keyEdited, setKeyEdited] = useState(Boolean(inputs.keyEdited));
  const [errors, setErrors] = useState({});
  const [keyCheck, setKeyCheck] = useState(null);
  const [placeOpen, setPlaceOpen] = useState(false);
  const locale = typeof navigator !== 'undefined' ? navigator.language : 'en';
  const countries = useMemo(() => (placeOpen ? countryOptions(locale) : []), [placeOpen, locale]);
  const zones = useMemo(() => (placeOpen ? timeZoneOptions(inputs.timeZone) : []), [placeOpen, inputs.timeZone]);

  const set = (patch) => setInputs((current) => ({ ...current, ...patch }));

  const checkKey = useCallback(async (key) => {
    if (!key || checkInputs({ ...inputs, key }).key) return;
    setKeyCheck({ key, checking: true });
    try {
      const result = await api.invoke('checkSpaceKey', { key });
      setKeyCheck({ key, free: Boolean(result?.free), message: result?.message });
    } catch {
      setKeyCheck(null); // The server checks again on Create; a failed look-ahead is not an error.
    }
  }, [api, inputs]);

  const submit = (event) => {
    event.preventDefault();
    const sent = { name: inputs.name.trim(), key: inputs.key, people: inputs.people.map((person) => person.accountId), country: inputs.country, timeZone: inputs.timeZone };
    const found = checkInputs(sent);
    if (keyCheck?.key === inputs.key && keyCheck.free === false) found.key = keyCheck.message || `${inputs.key} is already used by another space.`;
    setErrors(found);
    if (Object.keys(found).length === 0) onCreate(sent);
  };

  const keyError = errors.key || (keyCheck?.key === inputs.key && keyCheck.free === false ? keyCheck.message || `${inputs.key} is already used by another space.` : '');

  return (
    <form onSubmit={submit} noValidate>
      <div className="sw-title">
        <h2>Set up your space</h2>
        <p>Three things. Everything else is already configured.</p>
      </div>

      <div className="sw-box sw-form">
        <Field id="sw-name" label="Space name" required error={errors.name} hint="Agents and customers see this in Jira and on the portal.">
          <input
            id="sw-name"
            className="sw-input"
            value={inputs.name}
            placeholder="e.g. Field Visits"
            maxLength={80}
            onChange={(event) => {
              const name = event.target.value;
              set(keyEdited ? { name } : { name, key: keyFromName(name) });
            }}
            onBlur={() => !keyEdited && checkKey(inputs.key)}
            aria-describedby={errors.name ? 'sw-name-error' : 'sw-name-hint'}
          />
        </Field>

        <Field
          id="sw-key"
          label="Space key"
          required
          error={keyError}
          hint={keyCheck?.key === inputs.key && keyCheck.checking ? 'Checking…' : keyCheck?.key === inputs.key && keyCheck.free ? `${inputs.key} is free.` : 'Filled in from the name. Visits are numbered with it, like FV-1.'}
        >
          <input
            id="sw-key"
            className="sw-input sw-key"
            value={inputs.key}
            placeholder="e.g. FV"
            maxLength={10}
            onChange={(event) => {
              setKeyEdited(true);
              setKeyCheck(null);
              set({ key: event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''), keyEdited: true });
            }}
            onBlur={() => checkKey(inputs.key)}
            aria-describedby={keyError ? 'sw-key-error' : 'sw-key-hint'}
          />
        </Field>

        <PeoplePicker api={api} people={inputs.people} onChange={(people) => set({ people })} error={errors.people} />

        <div className="sw-place">
          <span className="sw-place-label">Maps and times</span>
          {!placeOpen ? (
            <span>
              {countryName(inputs.country, locale) || 'No country'} · {inputs.timeZone || 'No time zone'}{' '}
              <button type="button" className="link" onClick={() => setPlaceOpen(true)}>Change</button>
            </span>
          ) : (
            <div className="sw-place-edit">
              <Field id="sw-country" label="Country" error={errors.country} hint="Addresses are looked up in this country.">
                <select id="sw-country" className="sw-input" value={inputs.country} onChange={(event) => set({ country: event.target.value })}>
                  {!inputs.country && <option value="">Pick a country</option>}
                  {countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
                </select>
              </Field>
              <Field id="sw-zone" label="Time zone" error={errors.timeZone} hint="A technician's day starts and ends in this time zone.">
                <select id="sw-zone" className="sw-input" value={inputs.timeZone} onChange={(event) => set({ timeZone: event.target.value })}>
                  {!inputs.timeZone && <option value="">Pick a time zone</option>}
                  {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                </select>
              </Field>
            </div>
          )}
          {!placeOpen && (errors.country || errors.timeZone) && <div className="sw-error">{errors.country || errors.timeZone}</div>}
        </div>
      </div>

      {sendError && <Flag tone="error" title="Couldn't start setup">{sendError}</Flag>}

      <div className="sw-actions">
        <button type="button" className="btn" onClick={onBack} disabled={sending}>Back</button>
        <button type="submit" className="btn primary" disabled={sending}>{sending ? 'Starting…' : 'Create space'}</button>
      </div>
    </form>
  );
}

// ── Screen 4: Setting up… ────────────────────────────────────────────────

// The readiness check's items (src/lib/setup-readiness.js): what passed and
// what still needs work, each with Jira's or Field Trip's reason.
function Readiness({ items }) {
  return (
    <ul className="sw-checks" aria-label="Checks">
      {items.map((item) => {
        const state = item.ok ? 'done' : item.optional ? 'waiting' : 'failed';
        return (
          <li key={item.id} className={`sw-check ${state}`}>
            <StepIcon state={state} />
            <div>
              <div className="sw-step-label">
                {item.label}
                {item.optional && !item.ok && <span className="sw-hint"> (optional)</span>}
              </div>
              {!item.ok && item.detail && <div className="sw-hint">{item.detail}</div>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Progress({ run, running, onRetry, onDiscard }) {
  const rows = stepRows(run, { running });
  const failed = rows.find((row) => row.state === 'failed');
  const done = rows.filter((row) => row.state === 'done').length;
  const name = run?.inputs?.name || 'Your space';
  const notReady = failed?.id === 'ready';
  return (
    <>
      <div className="sw-title">
        <h2>{notReady ? `${name} isn't ready yet` : failed ? `Setup of ${name} stopped` : `Setting up ${name}…`}</h2>
        <p>
          {notReady
            ? 'Every required check must pass before visits can run. Fix what is marked, then Retry.'
            : failed ? 'Setup stopped. Nothing is lost: Retry carries on from this step.' : 'This takes a minute or two. You can leave this page; setup carries on from here when you come back.'}
        </p>
      </div>
      <ol className="sw-box sw-steps" aria-label={`${done} of ${rows.length} steps done`}>
        {rows.map((row) => (
          <li key={row.id} className={`sw-step ${row.state}`}>
            <StepIcon state={row.state} />
            <div>
              <div className="sw-step-label">{row.label}</div>
              {row.state === 'failed' && (
                <>
                  <div className="sw-step-error">{row.message || 'Jira refused this step.'}</div>
                  {row.id === 'ready' && run?.readiness?.length > 0 && <Readiness items={run.readiness} />}
                  <div className="sw-card-actions sw-retry">
                    <button type="button" className="btn primary" onClick={onRetry}>Retry</button>
                    {!run?.ids?.projectId && onDiscard && (
                      <button type="button" className="btn" onClick={onDiscard}>Start over</button>
                    )}
                  </div>
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
      {run?.warnings?.length > 0 && (
        <Flag tone="warn" title="Needs a quick look afterwards">
          <ul className="sw-warnings">{run.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </Flag>
      )}
      <div className="visually-hidden" role="status" aria-live="polite">
        {failed ? `Stopped at ${failed.label}.` : `${done} of ${rows.length} done.`}
      </div>
    </>
  );
}

// ── Screen 5: Your space is ready ────────────────────────────────────────

function Ready({ api, nav, run, technicianUrl, onDone, onRecheck, rechecking, recheckError }) {
  const [copied, setCopied] = useState(false);
  const [address, setAddress] = useState('');
  const [visit, setVisit] = useState(null);
  const [visitError, setVisitError] = useState('');
  const [creating, setCreating] = useState(false);
  const [rovoFallback, setRovoFallback] = useState('');
  const key = run.inputs?.key;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(technicianUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const runInDefaultRovo = async (prompt) => {
    setRovoFallback('');
    try {
      if (!api.openDefaultRovo) throw new Error('Rovo Chat is not available here.');
      await api.openDefaultRovo(prompt);
    } catch {
      setRovoFallback(prompt);
    }
  };

  const createVisit = async (event) => {
    event.preventDefault();
    if (!address.trim()) {
      setVisitError('Enter an address.');
      return;
    }
    setCreating(true);
    setVisitError('');
    try {
      const result = await api.invoke('createTestVisit', { address: address.trim() });
      if (result?.issueKey) setVisit(result.issueKey);
      else setVisitError(result?.message || 'Jira did not create the visit.');
    } catch (caught) {
      setVisitError(errorText(caught, 'Jira did not create the visit.'));
    } finally {
      setCreating(false);
    }
  };

  const people = run.inputs?.people?.length ?? 0;
  const coreItems = (run.readiness || []).filter((item) => !item.optional);
  const optionalItems = (run.readiness || []).filter((item) => item.optional);
  const optionalPending = optionalItems.filter((item) => !item.ok);
  const optionalWatch = optionalItems.some((item) => !item.ok || Boolean(item.detail));
  const siteAddrId = run.ids?.fields?.siteAddress?.id;
  const visitTypeId = run.ids?.fields?.visitType?.id;
  const lastAutoCheck = useRef(0);
  useEffect(() => {
    if (!onRecheck || !optionalWatch) return undefined;
    const maybeRecheck = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      if (rechecking || Date.now() - lastAutoCheck.current < 5000) return;
      lastAutoCheck.current = Date.now();
      onRecheck();
    };
    document.addEventListener('visibilitychange', maybeRecheck);
    window.addEventListener('focus', maybeRecheck);
    return () => {
      document.removeEventListener('visibilitychange', maybeRecheck);
      window.removeEventListener('focus', maybeRecheck);
    };
  }, [onRecheck, optionalWatch, rechecking]);
  const jiraSettingsLinks = {
    portal: { path: `/jira/servicedesk/projects/${key}/settings/request-types`, text: 'Open Request types', slash: '/manage-request-type' },
    slas: { path: `/jira/servicedesk/projects/${key}/settings/sla`, text: 'Open SLAs', slash: '/manage-sla' }
  };
  const creationWarnings = (run.warnings || []).filter((warning) => !/Add Site Address and Visit Type/.test(warning));

  return (
    <>
      <div className="sw-done-mark" aria-hidden="true">
        <svg viewBox="0 0 16 16"><path d="M4.5 8.2l2.3 2.3 4.7-4.9" /></svg>
      </div>
      <div className="sw-title">
        <h2>Your space is ready</h2>
        <p>Field Trip is running on {run.inputs?.name}.</p>
      </div>

      <dl className="sw-box sw-summary">
        <div><dt>Space</dt><dd>{run.inputs?.name}</dd></div>
        <div><dt>Key</dt><dd className="num">{key}</dd></div>
        <div><dt>Request types</dt><dd>{run.ids?.requestTypeId ? 'Book a field visit' : 'Needs a look'}</dd></div>
        <div><dt>People added</dt><dd className="num">{people}</dd></div>
      </dl>

      {creationWarnings.length > 0 && (
        <Flag tone="warn" title="Needs a quick look">
          <ul className="sw-warnings">{creationWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </Flag>
      )}

      {coreItems.length > 0 && (
        <section className="sw-next" aria-labelledby="sw-core">
          <h3 id="sw-core">Automated Jira setup</h3>
          <ul className="sw-box sw-checks">
            {coreItems.map((item) => {
              const state = item.ok ? 'done' : 'failed';
              const extra = item.id === 'fields' && item.ok && siteAddrId && visitTypeId
                ? `Includes Site Address (${siteAddrId}) and Visit Type (${visitTypeId})`
                : null;
              return (
                <li key={item.id} className={`sw-check ${state}`}>
                  <StepIcon state={state} />
                  <div>
                    <div className="sw-step-label">{item.label}</div>
                    {extra && <div className="sw-hint">{extra}</div>}
                    {!item.ok && item.detail && <div className="sw-hint">{item.detail}</div>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {optionalItems.length > 0 && (
        <section className="sw-next" aria-labelledby="sw-optional">
          <h3 id="sw-optional">Optional Jira setup</h3>
          <p className="sw-hint">
            {optionalPending.length > 0
              ? 'Field Trip works right now without these. Use the links below to configure them in Rovo or directly in Jira:'
              : 'All optional Jira setup items are configured.'}
          </p>
          {optionalPending.length > 0 && onRecheck && (
            <div className="sw-card-actions sw-retry">
              <button type="button" className="btn" onClick={onRecheck} disabled={rechecking}>
                {rechecking ? 'Checking…' : 'Re-check Jira setup'}
              </button>
            </div>
          )}
          {rovoFallback && (
            <Flag tone="info" title="Paste into Jira Rovo Chat">
              <pre className="sw-hint" style={{ whiteSpace: 'pre-wrap' }}>{rovoFallback}</pre>
            </Flag>
          )}
          {recheckError && <div className="sw-error">{recheckError}</div>}
          <ul className="sw-box sw-checks">
            {optionalItems.map((item) => {
              const link = jiraSettingsLinks[item.id];
              const isPortal = item.id === 'portal';
              const detail = item.detail || '';
              const needsPortalCreate = isPortal && /no request type/i.test(detail);
              const needsPortalGroup = isPortal && (!detail || /not on the customer portal/i.test(detail));
              const needsPortalFields = isPortal && (!detail || /portal form doesn't ask/i.test(detail));
              const slashPrompt = !isPortal && link ? rovoSlashPrompt(item.id, run) : '';
              const state = item.ok ? 'done' : 'waiting';
              return (
                <li key={item.id} className={`sw-check ${state}`}>
                  <StepIcon state={state} />
                  <div>
                    <div className="sw-step-label">{item.label}</div>
                    {item.detail && <div className="sw-hint">{item.detail}</div>}
                    {link && (!item.ok || item.detail) && (
                      <div className="sw-card-actions">
                        {!item.ok && needsPortalCreate && (
                          <button type="button" className="link" onClick={() => runInDefaultRovo(rovoSlashPrompt('portal-create', run))}>
                            Create request type (Rovo)
                          </button>
                        )}
                        {!item.ok && needsPortalGroup && (
                          <button type="button" className="link" onClick={() => runInDefaultRovo(rovoSlashPrompt('portal-group', run))}>
                            Add to portal group (Rovo)
                          </button>
                        )}
                        {!item.ok && needsPortalFields && (
                          <button type="button" className="link" onClick={() => runInDefaultRovo(rovoSlashPrompt('portal-fields', run))}>
                            Add form fields (Rovo)
                          </button>
                        )}
                        {!item.ok && slashPrompt && (
                          <button type="button" className="link" onClick={() => runInDefaultRovo(slashPrompt)}>
                            Run {link.slash} in Rovo
                          </button>
                        )}
                        <button type="button" className="link" onClick={() => nav.open(link.path)}>{link.text}</button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="sw-next" aria-labelledby="sw-tech">
        <h3 id="sw-tech">Technician link</h3>
        <p className="sw-hint">Technicians open this on their phone and sign in with their Atlassian account.</p>
        {technicianUrl ? (
          <div className="sw-tech-wrap">
            <div className="sw-tech-info">
              <div className="sw-url-row">
                <code className="sw-url">{technicianUrl}</code>
                <button type="button" className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
              </div>
            </div>
            <QrCode url={technicianUrl} size={116} label="Scan QR code to open the technician link" />
          </div>
        ) : (
          <p className="sw-hint">Not available yet. Refresh this page in a moment.</p>
        )}
      </section>

      <section className="sw-next" aria-labelledby="sw-test">
        <h3 id="sw-test">Try it</h3>
        {visit ? (
          <p>
            Created{' '}
            <button type="button" className="issue-link" onClick={() => nav.open(`/browse/${visit}`)}>{visit}</button>
            . Assign it to yourself from the Field Trip page, then open the technician link on your phone.
          </p>
        ) : (
          <form className="sw-test" onSubmit={createVisit} noValidate>
            <label htmlFor="sw-address" className="sw-hint">Create a test visit at an address you can walk to.</label>
            <div className="sw-url-row">
              <input
                id="sw-address"
                className="sw-input"
                value={address}
                placeholder="Building, street, town"
                onChange={(event) => setAddress(event.target.value)}
              />
              <button type="submit" className="btn" disabled={creating}>{creating ? 'Creating…' : 'Create test visit'}</button>
            </div>
            {visitError && <div className="sw-error">{visitError}</div>}
          </form>
        )}
      </section>

      <div className="sw-actions">
        <button type="button" className="btn" onClick={() => nav.navigate(`/jira/servicedesk/projects/${key}/queues`)}>Open space</button>
        {onDone && <button type="button" className="btn primary" onClick={onDone}>Done</button>}
      </div>
    </>
  );
}

// ── The wizard ───────────────────────────────────────────────────────────

export default function SetupWizard({ api = BRIDGE_API, nav = BRIDGE_NAV, onClose, onDone }) {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [screen, setScreen] = useState('start');
  const [inputs, setInputs] = useState(null);
  const [run, setRun] = useState(null);
  const [running, setRunning] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [rechecking, setRechecking] = useState(false);
  const [recheckError, setRecheckError] = useState('');
  const alive = useRef(true);
  const recheckingRef = useRef(false);

  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const result = await api.invoke('getSetupState');
      if (!alive.current) return;
      if (!result || result.success === false) {
        setLoadError(result?.message || 'Could not load setup.');
        return;
      }
      setState(result);
      setRun(result.run || null);
      const defaults = result.defaults || {};
      setInputs({
        name: '',
        key: '',
        people: result.me ? [result.me] : [],
        country: defaults.country || '',
        timeZone: defaults.timeZone || ''
      });
    } catch (caught) {
      if (alive.current) setLoadError(errorText(caught, 'Could not load setup.'));
    }
  }, [api]);

  useEffect(() => { load(); }, [load]);

  // Ask for one step at a time until the run is finished or a step fails.
  const drive = useCallback(async (start) => {
    let current = start;
    let autoRetriedProject = false;
    setRunning(true);
    try {
      while (alive.current && nextStep(current) && !(current.failed && current.failed.step === nextStep(current))) {
        const step = nextStep(current);
        try {
          const payload = { runId: current.runId };
          if (step === 'ready') payload.rovoEnabled = await rovoOn(api);
          const result = await api.invoke('runSetupStep', payload);
          if (!result || !result.runId) throw new Error(result?.message || 'Setup did not answer.');
          // Provisioning a JSM space can outlive one invocation even though Jira finished it;
          // wait briefly and re-check once automatically before surfacing Retry.
          if (result.failed?.step === 'project' && /did not answer in time/i.test(result.failed.message || '') && !autoRetriedProject) {
            autoRetriedProject = true;
            current = { ...result, failed: null };
            if (alive.current) setRun(current);
            await new Promise((resolve) => setTimeout(resolve, 2000));
            continue;
          }
          current = result;
          // Another tab is running this step: wait, then ask again.
          if (result.busy) await new Promise((resolve) => setTimeout(resolve, 3000));
        } catch (caught) {
          if (step === 'project' && !autoRetriedProject) {
            autoRetriedProject = true;
            if (alive.current) setRun({ ...current, failed: null });
            await new Promise((resolve) => setTimeout(resolve, 2000));
            continue;
          }
          // The step may have finished in Jira even though the answer was lost;
          // Retry asks the server, which records rather than repeats it.
          current = { ...current, failed: { step, message: errorText(caught, 'Setup did not answer.') } };
        }
        if (alive.current) setRun(current);
      }
    } finally {
      if (alive.current) setRunning(false);
    }
    if (alive.current && isFinished(current)) setScreen('ready');
  }, [api]);

  const create = async (sent) => {
    setSending(true);
    setSendError('');
    try {
      const started = await api.invoke('startSetup', sent);
      if (!started?.runId) {
        setSendError(started?.message || 'Setup did not start.');
        return;
      }
      setRun(started);
      setScreen('progress');
      drive(started);
    } catch (caught) {
      setSendError(errorText(caught, 'Setup did not start.'));
    } finally {
      if (alive.current) setSending(false);
    }
  };

  // Drops the unfinished run (only when Jira has none of its objects), then
  // shows the start screen again.
  const discard = async () => {
    const result = await api.invoke('discardSetup', { runId: run.runId });
    if (result?.success === false) {
      setLoadError(result.message || 'Could not start over.');
      return;
    }
    setScreen('start');
    await load();
  };

  const retry = () => drive({ ...run, failed: null });

  const recheck = useCallback(async () => {
    if (!run?.runId || recheckingRef.current) return;
    recheckingRef.current = true;
    setRechecking(true);
    setRecheckError('');
    try {
      const rovoEnabled = await rovoOn(api);
      const result = await api.invoke('runSetupStep', { runId: run.runId, recheck: true, rovoEnabled });
      if (!alive.current) return;
      if (!result || !result.runId) {
        setRecheckError(result?.message || 'Could not check Jira setup.');
        return;
      }
      setRun(result);
      if (result.failed) setScreen('progress');
    } catch (caught) {
      if (alive.current) setRecheckError(errorText(caught, 'Could not check Jira setup.'));
    } finally {
      recheckingRef.current = false;
      if (alive.current) setRechecking(false);
    }
  }, [api, run?.runId]);

  let body;
  if (loadError) {
    body = (
      <>
        <Flag tone="error" title="Couldn't load setup">{loadError}</Flag>
        <button type="button" className="btn" onClick={load}>Try again</button>
      </>
    );
  } else if (!state) {
    body = <div className="skeleton" aria-hidden="true"><span /><span /><span /></div>;
  } else if (!state.isAdmin) {
    body = (
      <div className="sw-title">
        <h2>Set up Field Trip</h2>
        <p>Only a Jira admin can set up Field Trip. Ask yours to open Apps → Field Trip → Set up.</p>
      </div>
    );
  } else if (screen === 'start') {
    body = (
      <Start
        api={api}
        onImported={load}
        state={{ ...state, run }}
        onStart={() => setScreen('form')}
        onPreview={() => setScreen('preview')}
        onViewReady={() => setScreen('ready')}
        onResume={() => { setScreen('progress'); drive({ ...run, failed: null }); }}
        onDiscard={discard}
      />
    );
  } else if (screen === 'preview') {
    body = <Preview onBack={() => setScreen('start')} onNext={() => setScreen('form')} />;
  } else if (screen === 'form') {
    body = (
      <SpaceForm
        api={api}
        state={state}
        inputs={inputs}
        setInputs={setInputs}
        onBack={() => setScreen('start')}
        onCreate={create}
        sending={sending}
        sendError={sendError}
      />
    );
  } else if (screen === 'progress') {
    body = <Progress run={run} running={running} onRetry={retry} onDiscard={discard} />;
  } else {
    body = (
      <Ready
        api={api}
        nav={nav}
        run={run}
        technicianUrl={state.technicianUrl}
        onDone={onDone}
        onRecheck={recheck}
        rechecking={rechecking}
        recheckError={recheckError}
      />
    );
  }

  return (
    <main className="mgr sw">
      <header className="mgr-head">
        <h1>Field Trip</h1>
        <span className="space-name">Set up</span>
        {onClose && screen !== 'progress' && (
          <button type="button" className="btn" onClick={onClose}>Close</button>
        )}
      </header>
      <div className="sw-body">{body}</div>
    </main>
  );
}
