import React, { useEffect, useRef, useState } from 'react';
import { invoke, realtime, router } from '@forge/bridge';
import { arrivalWords } from './pinWords';

const openMap = ({ latitude, longitude }) => router.open(`https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`);

// Push invalidations contain no coordinates. Each read checks Jira access.
export default function LiveTrip() {
  const [trip, setTrip] = useState(null);
  const [message, setMessage] = useState('Loading trip…');
  const [, tick] = useState(0);
  const reload = useRef(() => {});
  useEffect(() => {
    let alive = true, subscription = null, renew = null;
    const load = async (subscribe = false) => {
      try {
        const result = await invoke('getLiveTrip', { subscribe });
        if (!alive) return;
        setTrip(result.trip); setMessage(result.trip ? '' : 'No Android trip recorded for this issue.');
        if (subscribe && result.token) {
          subscription?.unsubscribe();
          subscription = await realtime.subscribeGlobal(result.channel, () => load(false), { token: result.token });
          if (!alive) { subscription.unsubscribe(); return; }
          const expiry = new Date(result.expiresAt).getTime();
          if (Number.isFinite(expiry)) renew = setTimeout(() => load(true), Math.max(1000, expiry - Date.now() - 60000));
          // Close the read/subscribe gap once; subsequent changes arrive by push.
          load(false);
        }
      } catch (error) { if (alive) { setTrip(null); setMessage(error.message || 'Trip location is unavailable.'); } }
    };
    reload.current = () => load(false);
    const visible = () => { if (!document.hidden) load(false); };
    document.addEventListener('visibilitychange', visible);
    load(true);
    const clock = setInterval(() => tick((value) => value + 1), 10000); // local age display only
    return () => { alive = false; subscription?.unsubscribe(); clearTimeout(renew); clearInterval(clock); document.removeEventListener('visibilitychange', visible); };
  }, []);
  const point = trip?.latest;
  // After End trip on a visit under the two-map check: where they were, not where they are.
  const arrival = trip?.arrival;
  const fresh = trip?.phase === 'active' && point && Date.now() - Date.parse(point.recordedAt) <= 60000;
  const status = !trip ? message : trip.phase === 'ended' ? 'Trip ended' : trip.phase === 'interrupted' ? 'Sharing stopped' : fresh ? 'Sharing location' : 'Location update overdue';
  return <div style={{ padding: 12, color: '#172B4D', fontFamily: 'system-ui' }}>
    <strong role="status">{status}</strong>
    {trip && <p>{trip.issueKey} · {trip.phase}</p>}
    {point && <><p>{fresh ? 'Latest' : 'Last recorded'}: {new Date(point.recordedAt).toLocaleString()} · ±{Math.round(point.accuracy)} m</p>
      <button onClick={() => openMap(point)}>View recorded position</button></>}
    {arrival && <><p>Last known arrival: {new Date(arrival.recordedAt).toLocaleString()} · ±{Math.round(arrival.accuracy)} m</p>
      <p>{arrivalWords(trip)}</p>
      <button onClick={() => openMap(arrival)}>View arrival position</button></>}
    <button onClick={() => reload.current()}>Refresh</button>
  </div>;
}
