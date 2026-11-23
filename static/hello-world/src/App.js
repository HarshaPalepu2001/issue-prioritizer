
import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';

function App() {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [geoMessage, setGeoMessage] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);

  // Technician GPS location.
  const [technicianLocation, setTechnicianLocation] = useState(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [trackingLocation, setTrackingLocation] = useState(false);

  const watchIdRef = useRef(null);

  async function loadTickets(showLoading = false) {
    if (showLoading) {
      setLoading(true);
    }

    setError('');

    try {
      let result = await invoke('getProjectTickets');

      if (!result?.success) {
        setError(result?.message || 'Unable to retrieve Jira tickets.');
        return;
      }

      setTickets(result.tickets || []);

      const pending = (result.tickets || []).some(
        (ticket) =>
          ticket.address &&
          ticket.locationStatus === 'Waiting for geocoding'
      );

      if (pending) {
        setGeoMessage('Converting customer addresses into coordinates...');

        const geoResult = await invoke('geocodePendingTickets');

        if (!geoResult?.success) {
          setGeoMessage(
            geoResult?.message || 'Address conversion could not be completed.'
          );
        } else {
          const successful = (geoResult.results || []).filter(
            (item) => item.success
          ).length;

          const failed = (geoResult.results || []).filter(
            (item) => !item.success
          ).length;

          setGeoMessage(
            `Geocoding checked ${geoResult.processed} address(es). ` +
            `${successful} converted successfully, ${failed} not converted. ` +
            `${geoResult.remaining} remaining for the next check.`
          );
        }

        result = await invoke('getProjectTickets');

        if (result?.success) {
          setTickets(result.tickets || []);
        }
      } else {
        setGeoMessage('All available customer addresses have been processed.');
      }

      setLastUpdated(new Date());

    } catch (err) {
      console.error('Dashboard error:', err);
      setError(err.message || 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }

  // Start continuous technician GPS tracking.
  function startLocationTracking() {
    if (!navigator.geolocation) {
      setLocationError(
        'Your browser does not support GPS location detection.'
      );
      return;
    }

    setLocationLoading(true);
    setLocationError('');

    const options = {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 20000
    };

    // Get the initial location.
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setTechnicianLocation({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          updatedAt: new Date()
        });

        setLocationLoading(false);
        setTrackingLocation(true);

        // Continue watching for location changes.
        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current);
        }

        watchIdRef.current = navigator.geolocation.watchPosition(
          (updatedPosition) => {
            setTechnicianLocation({
              latitude: updatedPosition.coords.latitude,
              longitude: updatedPosition.coords.longitude,
              accuracy: updatedPosition.coords.accuracy,
              updatedAt: new Date()
            });

            setLocationError('');
          },
          (err) => {
            console.error('GPS tracking error:', err);
            setLocationError(getLocationErrorMessage(err));
          },
          options
        );
      },
      (err) => {
        console.error('GPS location error:', err);
        setLocationError(getLocationErrorMessage(err));
        setLocationLoading(false);
      },
      options
    );
  }

  function getLocationErrorMessage(err) {
    switch (err.code) {
      case 1:
        return 'Location permission was denied. Allow location access in your browser settings and try again.';
      case 2:
        return 'Your current location could not be determined. Check your device GPS or network connection.';
      case 3:
        return 'Location detection timed out. Please try again.';
      default:
        return err.message || 'Unable to retrieve your location.';
    }
  }

  // Stop continuous GPS tracking.
  function stopLocationTracking() {
    if (
      watchIdRef.current !== null &&
      navigator.geolocation
    ) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    setTrackingLocation(false);
    setLocationLoading(false);
  }

  useEffect(() => {
    loadTickets(true);

    const interval = setInterval(() => {
      loadTickets(false);
    }, 60000);

    return () => {
      clearInterval(interval);

      if (
        watchIdRef.current !== null &&
        navigator.geolocation
      ) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const styles = {
    page: {
      padding: '24px',
      fontFamily: 'Arial, sans-serif',
      color: '#172B4D'
    },
    heading: {
      marginBottom: '6px'
    },
    subtitle: {
      color: '#626F86',
      marginTop: 0
    },
    button: {
      background: '#0C66E4',
      color: '#FFFFFF',
      border: 'none',
      borderRadius: '4px',
      padding: '10px 16px',
      cursor: 'pointer',
      marginBottom: '18px',
      marginRight: '10px'
    },
    stopButton: {
      background: '#AE2E24',
      color: '#FFFFFF',
      border: 'none',
      borderRadius: '4px',
      padding: '10px 16px',
      cursor: 'pointer',
      marginBottom: '18px'
    },
    tableWrapper: {
      overflowX: 'auto'
    },
    table: {
      width: '100%',
      borderCollapse: 'collapse',
      fontSize: '13px',
      minWidth: '1050px'
    },
    th: {
      background: '#F4F5F7',
      textAlign: 'left',
      padding: '12px',
      borderBottom: '2px solid #DFE1E6'
    },
    td: {
      padding: '12px',
      borderBottom: '1px solid #DFE1E6',
      verticalAlign: 'top'
    },
    message: {
      padding: '14px',
      background: '#F4F5F7',
      borderRadius: '4px',
      marginTop: '12px',
      marginBottom: '16px'
    },
    error: {
      padding: '14px',
      background: '#FFEBE6',
      color: '#AE2E24',
      borderRadius: '4px',
      marginTop: '12px',
      marginBottom: '16px'
    },
    success: {
      padding: '14px',
      background: '#E3FCEF',
      color: '#216E4E',
      borderRadius: '4px',
      marginTop: '12px',
      marginBottom: '16px'
    },
    count: {
      fontWeight: 'bold',
      marginBottom: '16px'
    },
    coordinates: {
      fontSize: '12px',
      color: '#626F86'
    },
    locationHeading: {
      marginTop: '24px',
      marginBottom: '12px'
    }
  };

  return (
    <div style={styles.page}>
      <h1 style={styles.heading}>Distance Prioritizer</h1>

      <p style={styles.subtitle}>
        Customer issues from Jira Service Management project DIST
      </p>

      <button
        style={styles.button}
        onClick={() => loadTickets(true)}
        disabled={loading}
      >
        {loading ? 'Loading...' : 'Refresh Tickets'}
      </button>

      {lastUpdated && (
        <p style={styles.subtitle}>
          Last updated: {lastUpdated.toLocaleString()}
        </p>
      )}

      <p style={styles.subtitle}>
        Automatic ticket refresh and address geocoding: Every 60 seconds
        while this dashboard is open.
      </p>

      <hr />

      <h2 style={styles.locationHeading}>Technician Location</h2>

      <p style={styles.subtitle}>
        Enable GPS to detect your current location automatically.
      </p>

      {!trackingLocation ? (
        <button
          style={styles.button}
          onClick={startLocationTracking}
          disabled={locationLoading}
        >
          {locationLoading ? 'Detecting Location...' : 'Enable Live Location'}
        </button>
      ) : (
        <button
          style={styles.stopButton}
          onClick={stopLocationTracking}
        >
          Stop Live Location
        </button>
      )}

      {locationError && (
        <div style={styles.error}>
          <strong>Location error:</strong>
          <p>{locationError}</p>
        </div>
      )}

      {technicianLocation && (
        <div style={styles.success}>
          <strong>Technician GPS location detected</strong>

          <p>
            Latitude: {technicianLocation.latitude}
          </p>

          <p>
            Longitude: {technicianLocation.longitude}
          </p>

          <p>
            Accuracy: Approximately {Math.round(technicianLocation.accuracy)} metres
          </p>

          <p>
            Last GPS update: {technicianLocation.updatedAt.toLocaleTimeString()}
          </p>

          <p>
            {trackingLocation
              ? 'Live location tracking is active while this dashboard remains open.'
              : 'Location tracking is stopped. The displayed coordinates are the last detected location.'}
          </p>
        </div>
      )}

      {geoMessage && (
        <div style={styles.message}>
          <strong>Address processing:</strong>
          <p>{geoMessage}</p>
        </div>
      )}

      {loading && (
        <div style={styles.message}>
          Retrieving tickets from Jira...
        </div>
      )}

      {!loading && error && (
        <div style={styles.error}>
          <strong>Could not load tickets</strong>
          <p>{error}</p>
        </div>
      )}

      {!loading && !error && (
        <>
          <div style={styles.count}>
            Tickets found: {tickets.length}
          </div>

          {tickets.length === 0 ? (
            <div style={styles.message}>
              No tickets with a Customer Address were found in project DIST.
            </div>
          ) : (
            <div style={styles.tableWrapper}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Issue</th>
                    <th style={styles.th}>Summary</th>
                    <th style={styles.th}>Customer Address</th>
                    <th style={styles.th}>Priority</th>
                    <th style={styles.th}>Status</th>
                    <th style={styles.th}>Location Status</th>
                    <th style={styles.th}>Coordinates</th>
                  </tr>
                </thead>

                <tbody>
                  {tickets.map((ticket) => (
                    <tr key={ticket.id}>
                      <td style={styles.td}>
                        <strong>{ticket.key}</strong>
                      </td>

                      <td style={styles.td}>
                        {ticket.summary}
                      </td>

                      <td style={styles.td}>
                        {ticket.address || 'Address unavailable'}

                        {ticket.formattedAddress && (
                          <p style={styles.coordinates}>
                            Matched: {ticket.formattedAddress}
                          </p>
                        )}
                      </td>

                      <td style={styles.td}>
                        {ticket.priority}
                      </td>

                      <td style={styles.td}>
                        {ticket.status}
                      </td>

                      <td style={styles.td}>
                        {ticket.locationStatus}
                      </td>

                      <td style={styles.td}>
                        {ticket.latitude != null &&
                        ticket.longitude != null
                          ? `${ticket.latitude}, ${ticket.longitude}`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default App;
