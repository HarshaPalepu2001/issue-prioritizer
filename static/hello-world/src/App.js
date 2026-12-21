// Distance Prioritizer: JSM queue page (Custom UI, runs inside Jira).
//
// What this page does:
//   - Shows every technician's day the way the technician sees it on their
//     phone: one progress bar per technician, cut into one segment per job
//     (green done, blue on site, striped blue on the way, grey to do), with
//     where they are and what is next.
//   - Lists DIST requests with their status, SLA, customer address and pin,
//     and the nearest on-duty technician by road.
//   - Shows the technician web app's address. Technicians work entirely from
//     that app on their phone; their changes arrive here as normal JSM updates.
//
// The look follows the Atlassian Design System (colours, lozenges, tables),
// so the page sits naturally inside Jira and matches the technician app.
// All data comes from the Forge resolvers in src/index.js via `invoke`.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import QrCode from './QrCode';
import './App.css';

const REFRESH_EVERY_MS = 60000;
// An SLA with less than this left is shown amber, as in the technician app.
const SLA_SOON_MS = 2 * 3600000;

// ── Small helpers ────────────────────────────────────────────────────────

/** "5 min ago" style text for a timestamp. */
function timeAgo(isoTime) {
  if (!isoTime) return 'never';
  const minutes = Math.round((Date.now() - new Date(isoTime).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(isoTime).toLocaleDateString();
}

function timeText(date) {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "45m", "2h 10m", "3d 4h" */
function durationText(ms) {
  const minutes = Math.round(Math.abs(ms) / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * Open a point on Google Maps in a new tab: the same map, and for customers
 * the same pin, that the technician's Navigate button goes to.
 */
function openMap(latitude, longitude) {
  router.open(`https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`);
}

function openIssue(key) {
  router.open(`/browse/${key}`);
}

// How close a customer's pin is to the door (see src/lib/geocoding.js).
// Worded as in the technician app (src/technician-page.js PRECISION_TEXT).
export const PRECISION_TEXT = {
  exact: 'exact address',
  street: 'street only, not the building',
  area: 'area only, not the building',
  uncertain: 'approximate, the maps could not confirm it'
};

// How to get an exact pin, shown under any location that is not exact.
export const EXACT_PIN_HINT = 'For an exact pin, add the building or house number to Site Address, or type the exact "lat, lng" in Site Coordinates.';

/** Distance and drive time, worded exactly as in the technician app. */
function travelText(travel) {
  return `${travel.distanceKm} km · ≈${Math.max(1, travel.travelMinutes)} min ${travel.byRoad ? 'by road' : '(estimated)'}`;
}

// ── SLAs (see src/lib/sla.js for the shape) ──────────────────────────────

/** When the SLA clock runs out, in ms. A paused clock counts from now. */
function slaDueMs(sla) {
  if (sla.state === 'paused') return typeof sla.remainingMs === 'number' ? Date.now() + sla.remainingMs : null;
  if (sla.state === 'running' || sla.state === 'breached') {
    const due = Date.parse(sla.dueAt);
    return Number.isNaN(due) ? null : due;
  }
  return null;
}

/** The SLA that matters most for a ticket, as { text, tone }, or null. */
function slaSummary(slas) {
  let soonest = null;
  let soonestDue = null;
  (slas || []).forEach((sla) => {
    const due = slaDueMs(sla);
    if (due !== null && (soonestDue === null || due < soonestDue)) {
      soonest = sla;
      soonestDue = due;
    }
  });

  if (!soonest) {
    const missed = (slas || []).find((sla) => sla.state === 'missed');
    return missed ? { text: `${missed.name}: missed`, tone: 'bad' } : null;
  }

  const left = soonestDue - Date.now();
  if (soonest.state === 'paused') return { text: `${soonest.name}: paused, ${durationText(left)} left`, tone: '' };
  if (left <= 0) return { text: `${soonest.name}: breached ${durationText(left)} ago`, tone: 'bad' };
  return { text: `${soonest.name}: ${durationText(left)} left`, tone: left <= SLA_SOON_MS ? 'warn' : '' };
}

// ── Atlassian-style pieces ───────────────────────────────────────────────

// Jira status categories, coloured as Jira colours them.
const STATUS_TONE = { new: '', indeterminate: 'blue', done: 'ok' };

function Lozenge({ tone = '', children }) {
  return <span className={`loz ${tone}`}>{children}</span>;
}

// Avatar colours from the ADS palette, picked by name so each technician
// keeps one colour.
// No reds or oranges: on this page red and amber mean an SLA at risk.
const AVATAR_COLOURS = ['#6E5DC6', '#0C66E4', '#1F845A', '#206A83', '#5E4DB2', '#943D73', '#0055CC', '#227D9B'];

export function Avatar({ name }) {
  const text = (name || '?').trim();
  const initials = text.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return (
    <span className="avatar" style={{ background: AVATAR_COLOURS[hash % AVATAR_COLOURS.length] }} aria-hidden="true">
      {initials}
    </span>
  );
}

function SectionMessage({ tone = 'info', title, children }) {
  return (
    <div className={`flag ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {title && <strong>{title}</strong>}
      {children && <div>{children}</div>}
    </div>
  );
}

/**
 * A technician's day as one bar, exactly as on their phone: one segment per
 * job, done first. The queue page only knows counts (done today, open jobs)
 * and the current and next job, which is all the bar needs.
 */
/**
 * A technician's day as Jira's child-issue progress bar: one track that
 * fills green with the share of jobs done, the same bar the technician
 * sees on their phone.
 */
function DayBar({ done, total }) {
  const percent = total === 0 ? 0 : Math.round((100 * done) / total);
  return (
    <div
      className="bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={total === 0 ? 'No jobs today' : `${percent}% done, ${done} of ${total} jobs`}
    >
      <span className="fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

// ── Technicians ──────────────────────────────────────────────────────────

/** What the technician is doing, in one line, with the issue as a link. */
function Doing({ technician }) {
  if (!technician.onDuty) {
    return <span className="subtlest">{technician.dayEndedAt ? `Day ended ${timeAgo(technician.dayEndedAt)}` : 'Not started today'}</span>;
  }
  if (technician.currentJob) {
    const { key, summary, arrivedAt } = technician.currentJob;
    return (
      <span>
        On site at <button type="button" className="issue-link" onClick={() => openIssue(key)}>{key}</button>
        {summary ? <span className="subtle"> {summary}</span> : null}
        <span className="subtlest"> · arrived {timeAgo(arrivedAt)}</span>
      </span>
    );
  }
  if (technician.nextJob) {
    const { key, summary, etaMinutes, plannedAt } = technician.nextJob;
    const eta = etaMinutes != null && plannedAt ? new Date(new Date(plannedAt).getTime() + etaMinutes * 60000) : null;
    return (
      <span>
        On the way to <button type="button" className="issue-link" onClick={() => openIssue(key)}>{key}</button>
        {summary ? <span className="subtle"> {summary}</span> : null}
        {eta && <span className="subtlest"> · arrives about {timeText(eta)}</span>}
      </span>
    );
  }
  return <span className="subtlest">No open jobs</span>;
}

function TechnicianDays({ technicians }) {
  if (technicians.length === 0) {
    return (
      <div className="empty-state">
        <strong>No technician has started a day yet.</strong>
        <p>Share the technician app below. Each technician appears here once they sign in and start their day.</p>
      </div>
    );
  }

  return (
    <ul className="days">
      {technicians.map((technician) => {
        const hasPosition = Number.isFinite(technician.latitude) && Number.isFinite(technician.longitude);
        const done = (technician.doneToday || []).length;
        const total = done + Math.max(technician.openJobs || 0, technician.currentJob ? 1 : 0);

        return (
          <li key={technician.accountId} className={`day-row ${technician.onDuty ? '' : 'off'}`}>
            <div className="who">
              <Avatar name={technician.displayName} />
              <div>
                <div className="name">{technician.displayName || 'Technician'}</div>
                {technician.onDuty ? (
                  <Lozenge tone="ok">On duty{technician.dayStartedAt ? ` since ${timeText(new Date(technician.dayStartedAt))}` : ''}</Lozenge>
                ) : (
                  <Lozenge>Off duty</Lozenge>
                )}
              </div>
            </div>
            <div className="progress">
              <div className="count">
                {total === 0 ? 'No jobs today' : (
                  <><b className="num">{Math.round((100 * done) / total)}%</b> done · {done} of {total}</>
                )}
              </div>
              <DayBar done={done} total={total} />
            </div>
            <div className="doing"><Doing technician={technician} /></div>
            <div className="where">
              {hasPosition ? (
                <button type="button" className="btn" onClick={() => openMap(technician.latitude, technician.longitude)}>
                  View on map{technician.accuracy != null ? ` · ±${Math.round(technician.accuracy)} m` : ''}
                </button>
              ) : (
                <span className="subtlest">{technician.onDuty ? 'No position yet' : 'Hidden off duty'}</span>
              )}
              <div className="subtlest small">Seen {timeAgo(technician.receivedAt)}</div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ── Requests ─────────────────────────────────────────────────────────────

const FILTERS = [
  { id: 'open', label: 'Open', test: (ticket) => !ticket.isResolved },
  { id: 'unassigned', label: 'Unassigned', test: (ticket) => !ticket.isResolved && !ticket.assignee },
  { id: 'all', label: 'All', test: () => true }
];

function Requests({ tickets }) {
  const [filter, setFilter] = useState('open');
  const active = FILTERS.find((item) => item.id === filter) || FILTERS[0];
  const shown = tickets.filter(active.test);

  return (
    <>
      <div className="tabs" role="tablist" aria-label="Which requests to show">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === filter}
            className={`tab ${item.id === filter ? 'selected' : ''}`}
            onClick={() => setFilter(item.id)}
          >
            {item.label} <span className="tab-count num">{tickets.filter(item.test).length}</span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="empty-state">
          <strong>{tickets.length === 0 ? 'No requests with a Customer Address in DIST.' : `No ${active.label.toLowerCase()} requests.`}</strong>
          {tickets.length === 0 && <p>Requests appear here once customers enter an address on the request form.</p>}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Request</th>
                <th scope="col">Customer address</th>
                <th scope="col">Status</th>
                <th scope="col">SLA</th>
                <th scope="col">Assignee</th>
                <th scope="col">Nearest on-duty technician</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((ticket) => {
                const sla = ticket.isResolved ? null : slaSummary(ticket.slas);
                const located = ticket.latitude != null && ticket.longitude != null;
                const approximate = located && ticket.locationPrecision && ticket.locationPrecision !== 'exact';

                return (
                  <tr key={ticket.id}>
                    <td className="request">
                      <button type="button" className="issue-link" onClick={() => openIssue(ticket.key)}>{ticket.key}</button>
                      <div className="summary">{ticket.summary}</div>
                      <div className="subtlest small">
                        {ticket.priority}
                        {ticket.urgency ? ` · urgency ${ticket.urgency}` : ''}
                      </div>
                    </td>
                    <td className="address">
                      <div>{ticket.address || 'Address unavailable'}</div>
                      {located ? (
                        <div className="small">
                          <button type="button" className="link" onClick={() => openMap(ticket.latitude, ticket.longitude)}>View pin</button>
                          <span className={approximate ? 'warn-text' : 'subtlest'}>
                            {' '}· {PRECISION_TEXT[ticket.locationPrecision] || PRECISION_TEXT.area}
                          </span>
                          {approximate ? <div className="subtlest">{EXACT_PIN_HINT}</div> : null}
                        </div>
                      ) : (
                        <div className="small warn-text">
                          {ticket.locationStatus}
                          {ticket.address && ticket.locationStatus !== 'Waiting for geocoding' ? <div className="subtlest">{EXACT_PIN_HINT}</div> : null}
                        </div>
                      )}
                    </td>
                    <td><Lozenge tone={STATUS_TONE[ticket.statusCategory] || ''}>{ticket.status}</Lozenge></td>
                    <td className={sla ? `sla ${sla.tone}` : 'subtlest'}>{sla ? sla.text : '—'}</td>
                    <td>
                      {ticket.assignee ? (
                        <span className="person"><Avatar name={ticket.assignee.displayName} />{ticket.assignee.displayName}</span>
                      ) : (
                        <span className="subtlest">Unassigned</span>
                      )}
                    </td>
                    <td>
                      {ticket.nearestTechnician ? (
                        <>
                          <span className="person"><Avatar name={ticket.nearestTechnician.displayName} />{ticket.nearestTechnician.displayName}</span>
                          <div className="subtlest small num">
                            {travelText(ticket.nearestTechnician)} · seen {timeAgo(ticket.nearestTechnician.receivedAt)}
                          </div>
                        </>
                      ) : (
                        <span className="subtlest">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ── Technician app address ───────────────────────────────────────────────

/** The technician web app's address, for sharing with technicians. */
function TechnicianApp() {
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    invoke('getTechnicianAppUrl')
      .then((result) => (result?.success ? setApp(result) : setError(result?.message || 'Unavailable.')))
      .catch((err) => setError(err.message));
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(app.shareUrl || app.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="app-heading">
      <h2 id="app-heading">Technician app</h2>
      <p className="subtle">
        Technicians open this address on their phone and sign in with their Atlassian account. They see only the
        jobs assigned to them, and every change they make is saved to these requests under their own name.
      </p>
      {error && <SectionMessage tone="warn" title="Could not load the address">{error}</SectionMessage>}
      {app && (
        <div className="tech-row">
          <div className="tech-main">
            <div className="url num">{app.shareUrl || app.url}</div>
            <div className="actions">
              <button type="button" className="btn primary" onClick={copy}>{copied ? 'Copied' : 'Copy address'}</button>
              <button type="button" className="btn" onClick={() => router.open(app.shareUrl || app.url)}>Open</button>
            </div>
            <p className="subtlest small">
              Admin setup: in the Atlassian developer console, the OAuth 2.0 app&apos;s callback URL must be{' '}
              <code>{app.callbackUrl}</code>
            </p>
          </div>
          {/* Local SVG, no external calls (Sachin Girish, 21 Dec); the same link as shown. */}
          <QrCode url={app.shareUrl || app.url} size={120} label="Scan QR code to open the technician app" />
        </div>
      )}
    </section>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────

function App() {
  const [tickets, setTickets] = useState([]);
  const [technicians, setTechnicians] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [geoMessage, setGeoMessage] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);

  async function loadData(showLoading = false) {
    if (showLoading) setLoading(true);
    setError('');

    try {
      const [ticketResult, technicianResult] = await Promise.all([
        invoke('getProjectTickets'),
        invoke('listTechnicians')
      ]);

      if (!ticketResult?.success) {
        setError(ticketResult?.message || 'Unable to retrieve Jira tickets.');
        return;
      }

      setTickets(ticketResult.tickets || []);
      setTechnicians(technicianResult?.technicians || []);

      // Geocode a few new addresses, then reload so they show up.
      if (ticketResult.pendingGeocoding > 0) {
        setGeoMessage('Converting customer addresses into map pins…');
        const geoResult = await invoke('geocodePendingTickets');

        if (!geoResult?.success) {
          setGeoMessage(geoResult?.message || 'Address conversion could not be completed.');
        } else {
          const converted = (geoResult.results || []).filter((item) => item.success).length;
          setGeoMessage(
            `Checked ${geoResult.processed} address(es): ${converted} pinned, ` +
              `${geoResult.processed - converted} not found. ${geoResult.remaining} left for the next check.`
          );

          const refreshed = await invoke('getProjectTickets');
          if (refreshed?.success) setTickets(refreshed.tickets || []);
        }
      } else {
        setGeoMessage('');
      }

      setLastUpdated(new Date());
    } catch (err) {
      console.error('Dashboard error:', err);
      setError(err.message || 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData(true);
    const interval = setInterval(() => loadData(false), REFRESH_EVERY_MS);
    return () => clearInterval(interval);
  }, []);

  const onDuty = technicians.filter((tech) => tech.onDuty);
  const doneToday = technicians.reduce((sum, tech) => sum + (tech.doneToday || []).length, 0);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Field today</h1>
          <p className="subtle">
            {loading && !lastUpdated
              ? 'Loading DIST requests and technicians…'
              : `${onDuty.length} of ${technicians.length} technicians on duty · ${doneToday} ${doneToday === 1 ? 'job' : 'jobs'} done today`}
          </p>
        </div>
        <div className="head-actions">
          {lastUpdated && <span className="subtlest small">Updated {timeText(lastUpdated)} · refreshes every minute</span>}
          <button type="button" className="btn" onClick={() => loadData(true)} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      {geoMessage && <SectionMessage tone="info">{geoMessage}</SectionMessage>}
      {!loading && error && <SectionMessage tone="error" title="Could not load requests">{error}</SectionMessage>}

      {loading && !lastUpdated ? (
        <div className="skeleton" aria-hidden="true">
          <span /><span /><span />
        </div>
      ) : (
        !error && (
          <>
            <section aria-labelledby="days-heading">
              <h2 id="days-heading">Technicians&apos; days</h2>
              <TechnicianDays technicians={technicians} />
            </section>

            <section aria-labelledby="requests-heading">
              <h2 id="requests-heading">Requests</h2>
              <Requests tickets={tickets} />
            </section>
          </>
        )
      )}

      <TechnicianApp />
    </div>
  );
}

export default App;
