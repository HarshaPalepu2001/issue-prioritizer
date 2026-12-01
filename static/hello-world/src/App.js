// Distance Prioritizer: JSM queue page (Custom UI, runs inside Jira).
//
// What this page does:
//   - Lists DIST tickets with their customer address, geocoded coordinates
//     and the nearest technician (from the technicians' shared locations).
//   - Shows where each technician was last seen.
//   - Shows which technicians are on duty and what they are working on.
//   - Shows the technician web app's address. Technicians work entirely from
//     that app on their phone; their changes arrive here as normal JSM updates.
//
// All data comes from the Forge resolvers in src/index.js via `invoke`.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';

const REFRESH_EVERY_MS = 60000;

// Shared styles, matching Atlassian's colour palette.
const styles = {
  page: { padding: '24px', fontFamily: '-apple-system, "Segoe UI", Roboto, Arial, sans-serif', color: '#172B4D' },
  heading: { marginBottom: '6px' },
  subtitle: { color: '#626F86', marginTop: 0 },
  sectionHeading: { marginTop: '28px', marginBottom: '8px' },
  button: {
    background: '#0C66E4', color: '#FFFFFF', border: 'none', borderRadius: '4px',
    padding: '10px 16px', cursor: 'pointer', marginRight: '10px'
  },
  secondaryButton: {
    background: '#FFFFFF', color: '#172B4D', border: '1px solid #DFE1E6', borderRadius: '4px',
    padding: '6px 10px', cursor: 'pointer'
  },
  card: { border: '1px solid #DFE1E6', borderRadius: '8px', padding: '16px', marginTop: '16px' },
  tableWrapper: { overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px', minWidth: '1050px' },
  th: { background: '#F4F5F7', textAlign: 'left', padding: '12px', borderBottom: '2px solid #DFE1E6' },
  td: { padding: '12px', borderBottom: '1px solid #DFE1E6', verticalAlign: 'top' },
  message: { padding: '14px', background: '#F4F5F7', borderRadius: '4px', margin: '12px 0 16px' },
  error: { padding: '14px', background: '#FFEBE6', color: '#AE2E24', borderRadius: '4px', margin: '12px 0 16px' },
  small: { fontSize: '12px', color: '#626F86' },
  link: { wordBreak: 'break-all', fontSize: '12px', background: '#F4F5F7', padding: '8px', borderRadius: '4px' }
};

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

/**
 * Open a point on Google Maps in a new tab: the same map, and for customers
 * the same pin, that the technician's Navigate button goes to.
 */
function openMap(latitude, longitude) {
  router.open(`https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`);
}

// How close a customer's pin is to the door (see src/lib/geocoding.js).
const PRECISION_TEXT = {
  exact: 'exact address',
  street: 'street only, not the building',
  area: 'area only, not the building'
};

/** Distance and drive time, worded exactly as in the technician app. */
function travelText(travel) {
  return `${travel.distanceKm} km · ≈${Math.max(1, travel.travelMinutes)} min ${travel.byRoad ? 'by road' : '(estimated)'}`;
}

/** Card with the technician web app's address, for sharing with technicians. */
function TechnicianAppCard() {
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
      await navigator.clipboard.writeText(app.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div style={styles.card}>
      <strong>Technician app</strong>
      <p style={styles.subtitle}>
        Technicians open this address on their phone and sign in with their Atlassian account. They see
        only the jobs assigned to them, in route order, and every change they make is saved to these JSM
        requests under their own name.
      </p>
      {error && <p style={styles.small}>Could not load the address: {error}</p>}
      {app && (
        <>
          <div style={styles.link}>{app.url}</div>
          <div style={{ marginTop: '10px' }}>
            <button style={styles.button} onClick={() => router.open(app.url)}>Open</button>
            <button style={styles.secondaryButton} onClick={copy}>{copied ? 'Copied' : 'Copy address'}</button>
          </div>
          <p style={styles.small}>
            Admin setup: in the Atlassian developer console, the OAuth 2.0 app&apos;s callback URL must be{' '}
            <code>{app.callbackUrl}</code>
          </p>
        </>
      )}
    </div>
  );
}

/** Table of technicians: on duty, where they were last seen, what is next. */
function TechniciansTable({ technicians }) {
  if (technicians.length === 0) {
    return <div style={styles.message}>No technician has started a day yet.</div>;
  }

  return (
    <div style={styles.tableWrapper}>
      <table style={{ ...styles.table, minWidth: '760px' }}>
        <thead>
          <tr>
            <th style={styles.th}>Technician</th>
            <th style={styles.th}>Status</th>
            <th style={styles.th}>Working on / next</th>
            <th style={styles.th}>Last seen</th>
            <th style={styles.th}>Position</th>
          </tr>
        </thead>
        <tbody>
          {technicians.map((technician) => {
            const hasPosition = Number.isFinite(technician.latitude) && Number.isFinite(technician.longitude);
            const current = technician.onDuty ? technician.currentJob : null;
            const next = technician.onDuty ? technician.nextJob : null;

            return (
              <tr key={technician.accountId}>
                <td style={styles.td}><strong>{technician.displayName}</strong></td>
                <td style={styles.td}>
                  {technician.onDuty ? 'On duty' : 'Off duty'}
                  {technician.onDuty && technician.dayStartedAt && (
                    <p style={styles.small}>since {new Date(technician.dayStartedAt).toLocaleTimeString()}</p>
                  )}
                  {technician.onDuty && technician.openJobs != null && (
                    <p style={styles.small}>{technician.openJobs} open job(s)</p>
                  )}
                </td>
                <td style={styles.td}>
                  {current && (
                    <div>
                      On site: <button style={styles.secondaryButton} onClick={() => router.open(`/browse/${current.key}`)}>{current.key}</button>
                      <p style={styles.small}>arrived {timeAgo(current.arrivedAt)}</p>
                    </div>
                  )}
                  {!current && next && (
                    <div>
                      Next: <button style={styles.secondaryButton} onClick={() => router.open(`/browse/${next.key}`)}>{next.key}</button>
                      {next.etaMinutes != null && (
                        <p style={styles.small}>
                          ETA {new Date(new Date(next.plannedAt).getTime() + next.etaMinutes * 60000).toLocaleTimeString()}
                        </p>
                      )}
                    </div>
                  )}
                  {!current && !next && '—'}
                </td>
                <td style={styles.td}>{timeAgo(technician.receivedAt)}</td>
                <td style={styles.td}>
                  {hasPosition ? (
                    <button
                      style={styles.secondaryButton}
                      onClick={() => openMap(technician.latitude, technician.longitude)}
                    >
                      View on map{technician.accuracy != null ? ` (±${Math.round(technician.accuracy)} m)` : ''}
                    </button>
                  ) : technician.onDuty ? (
                    '—'
                  ) : (
                    <span style={styles.small}>Hidden while off duty</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Table of tickets with location details and the nearest technician. */
function TicketsTable({ tickets }) {
  if (tickets.length === 0) {
    return <div style={styles.message}>No tickets with a Customer Address were found in project DIST.</div>;
  }

  return (
    <div style={styles.tableWrapper}>
      <table style={styles.table}>
        <thead>
          <tr>
            <th style={styles.th}>Issue</th>
            <th style={styles.th}>Summary</th>
            <th style={styles.th}>Customer Address</th>
            <th style={styles.th}>Priority</th>
            <th style={styles.th}>Status</th>
            <th style={styles.th}>Assignee</th>
            <th style={styles.th}>Location</th>
            <th style={styles.th}>Nearest on-duty technician</th>
          </tr>
        </thead>
        <tbody>
          {tickets.map((ticket) => (
            <tr key={ticket.id}>
              <td style={styles.td}>
                <button style={styles.secondaryButton} onClick={() => router.open(`/browse/${ticket.key}`)}>
                  {ticket.key}
                </button>
              </td>
              <td style={styles.td}>{ticket.summary}</td>
              <td style={styles.td}>
                {ticket.address || 'Address unavailable'}
                {ticket.latitude != null && ticket.longitude != null && (
                  <p style={styles.small}>
                    Pinned at: {ticket.formattedAddress || `${ticket.latitude}, ${ticket.longitude}`} (
                    {PRECISION_TEXT[ticket.locationPrecision] || PRECISION_TEXT.area})
                  </p>
                )}
              </td>
              <td style={styles.td}>{ticket.priority}</td>
              <td style={styles.td}>{ticket.status}</td>
              <td style={styles.td}>{ticket.assignee?.displayName || 'Unassigned'}</td>
              <td style={styles.td}>
                {ticket.latitude != null && ticket.longitude != null ? (
                  <button style={styles.secondaryButton} onClick={() => openMap(ticket.latitude, ticket.longitude)}>
                    View on map
                  </button>
                ) : (
                  ticket.locationStatus
                )}
              </td>
              <td style={styles.td}>
                {ticket.nearestTechnician ? (
                  <>
                    {ticket.nearestTechnician.displayName} · {travelText(ticket.nearestTechnician)}
                    <p style={styles.small}>seen {timeAgo(ticket.nearestTechnician.receivedAt)}</p>
                  </>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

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
        setGeoMessage('Converting customer addresses into coordinates...');
        const geoResult = await invoke('geocodePendingTickets');

        if (!geoResult?.success) {
          setGeoMessage(geoResult?.message || 'Address conversion could not be completed.');
        } else {
          const converted = (geoResult.results || []).filter((item) => item.success).length;
          setGeoMessage(
            `Checked ${geoResult.processed} address(es): ${converted} converted, ` +
              `${geoResult.processed - converted} not found. ${geoResult.remaining} remaining for the next check.`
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

  return (
    <div style={styles.page}>
      <h1 style={styles.heading}>Distance Prioritizer</h1>
      <p style={styles.subtitle}>Customer requests from Jira Service Management project DIST</p>

      <TechnicianAppCard />

      <div style={{ marginTop: '24px' }}>
        <button style={styles.button} onClick={() => loadData(true)} disabled={loading}>
          {loading ? 'Loading...' : 'Refresh'}
        </button>
        {lastUpdated && (
          <span style={styles.small}>
            Last updated {lastUpdated.toLocaleTimeString()} · refreshes every minute while open
          </span>
        )}
      </div>

      {geoMessage && <div style={styles.message}>{geoMessage}</div>}
      {loading && <div style={styles.message}>Retrieving tickets from Jira...</div>}
      {!loading && error && (
        <div style={styles.error}>
          <strong>Could not load tickets</strong>
          <p>{error}</p>
        </div>
      )}

      {!loading && !error && (
        <>
          <h2 style={styles.sectionHeading}>Technicians</h2>
          <TechniciansTable technicians={technicians} />

          <h2 style={styles.sectionHeading}>Tickets ({tickets.length})</h2>
          <TicketsTable tickets={tickets} />
        </>
      )}
    </div>
  );
}

export default App;
