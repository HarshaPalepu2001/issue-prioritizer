// Time-of-day traffic: how much slower or faster driving is at one hour of
// the day than at another. Pure functions, no Forge imports, so they can be
// unit tested. Storage is in src/traffic.js.
//
// Why: Ola Maps gives drive times for traffic as it is right now. A planned
// day has legs that will be driven hours from now, in different traffic
// (a leg at 6 PM is slower than the same leg at noon). Ola has no way to ask
// for a later departure time, so the app learns the pattern itself.
//
// How:
//   1. Every time Ola Maps answers a distance matrix, the answer is one
//      sample of city-wide traffic: its total minutes ÷ total km (the
//      "pace", minutes per km). See samplePace.
//   2. Samples are kept per hour slot: day type (weekday, Saturday, Sunday)
//      × hour of the day, in the site's time zone. Each slot keeps a
//      running average that counts at most maxSamplesPerSlot samples, so it
//      keeps following traffic as it changes. See addSample.
//   3. Until a slot has samples, a usual Indian-city rush-hour curve stands
//      in for it (STARTING_CURVE). Learned samples outweigh the curve once a
//      slot has more than priorWeight of them. See slotPace.
//   4. A leg driven `m` minutes from now takes Ola's live time × pace then ÷
//      pace now (trafficScale). A drive starting now is exactly Ola's.
//
// A sample mixes short and long, town and highway legs, so its pace is a
// rough city-wide figure; what matters is how it changes through the day,
// and that comes out of many samples.
//
// Profile shape (stored as one record):
//   { slots: { 'weekday:17': { pace, samples, lastAt }, ... }, updatedAt }

export const DAY_TYPES = ['weekday', 'saturday', 'sunday'];

// The starting curve: how slow driving usually is at each hour of a weekday
// (index = hour, 0–23) compared with an ordinary daytime hour (1.0): quiet
// at night, morning rush 8–11 AM, evening rush 5–8 PM, the shape seen in
// Bengaluru and other Indian metros. It is only a starting guess: each slot
// moves to what Ola Maps shows as samples come in.
const WEEKDAY_CURVE = [
  0.75, 0.72, 0.7, 0.7, 0.72, 0.78, 0.88, 1.0, 1.2, 1.35, 1.3, 1.15,
  1.1, 1.1, 1.1, 1.15, 1.25, 1.4, 1.5, 1.45, 1.25, 1.05, 0.9, 0.8
];

// Weekends have the same shape with smaller peaks: Saturday keeps 60% of a
// weekday's difference from an ordinary hour, Sunday 40%.
const soften = (curve, share) => curve.map((value) => 1 + (value - 1) * share);

const STARTING_CURVE = {
  weekday: WEEKDAY_CURVE,
  saturday: soften(WEEKDAY_CURVE, 0.6),
  sunday: soften(WEEKDAY_CURVE, 0.4)
};

const HOUR_MS = 60 * 60 * 1000;

/** A profile with nothing learned yet. */
export function emptyProfile() {
  return { slots: {}, updatedAt: null };
}

// Intl formatters are slow to create, so keep one per time zone.
const formatters = new Map();
function formatterFor(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(
      timeZone,
      new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    );
  }
  return formatters.get(timeZone);
}

/** Local weekday, hour and minute of a moment in `timeZone`. */
function localTime(date, timeZone) {
  const parts = Object.fromEntries(formatterFor(timeZone).formatToParts(date).map((part) => [part.type, part.value]));
  return { weekday: parts.weekday, hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

/**
 * The hour slot a moment falls in, in `timeZone`:
 * `{ dayType, hour, key }`, for example `{ 'weekday', 17, 'weekday:17' }`.
 */
export function slotOf(date, timeZone) {
  const { weekday, hour } = localTime(date, timeZone);
  const dayType = weekday === 'Sat' ? 'saturday' : weekday === 'Sun' ? 'sunday' : 'weekday';
  return { dayType, hour, key: `${dayType}:${hour}` };
}

/**
 * One traffic sample from an Ola Maps distance matrix (a Map of
 * `{ distanceKm, travelMinutes }`): the pace (minutes per km) over all its
 * usable legs. Legs that are very short or at impossible speeds are left
 * out, and so are another service's (`source`): only Ola's times carry live
 * traffic. Returns `{ pace, km, legs }`, or null when there is too little
 * driving in it to say anything.
 */
export function samplePace(travelMatrix, settings) {
  if (!travelMatrix || typeof travelMatrix.values !== 'function') return null;

  let km = 0;
  let minutes = 0;
  let legs = 0;
  for (const leg of travelMatrix.values()) {
    const legKm = leg?.distanceKm;
    const legMinutes = leg?.travelMinutes;
    if (leg?.source || !Number.isFinite(legKm) || !Number.isFinite(legMinutes) || legKm < settings.minLegKm || legMinutes <= 0) continue;

    const speedKmh = legKm / (legMinutes / 60);
    if (speedKmh < settings.minSpeedKmh || speedKmh > settings.maxSpeedKmh) continue;

    km += legKm;
    minutes += legMinutes;
    legs += 1;
  }

  return km >= settings.minSampleKm ? { pace: minutes / km, km, legs } : null;
}

/**
 * Add one sample (a pace, taken at `at`) to its hour slot. Returns
 * `{ profile, changed }`: a new profile, or the same one unchanged when the
 * slot already had a sample less than minMinutesBetweenSamples ago (many
 * refreshes in a row see the same traffic and count once).
 */
export function addSample(profile, pace, at, settings) {
  const current = profile?.slots ? profile : emptyProfile();
  if (!Number.isFinite(pace) || pace <= 0) return { profile: current, changed: false };

  const { key } = slotOf(at, settings.timeZone);
  const slot = current.slots[key];
  if (slot?.lastAt && at.getTime() - Date.parse(slot.lastAt) < settings.minMinutesBetweenSamples * 60000) {
    return { profile: current, changed: false };
  }

  // Running average that counts at most maxSamplesPerSlot samples: past
  // that, each new sample moves it by 1/maxSamplesPerSlot of the gap, so
  // old samples fade out.
  const samples = Math.min((slot?.samples || 0) + 1, settings.maxSamplesPerSlot);
  const average = slot ? slot.pace + (pace - slot.pace) / samples : pace;

  return {
    profile: {
      slots: { ...current.slots, [key]: { pace: average, samples, lastAt: at.toISOString() } },
      updatedAt: at.toISOString()
    },
    changed: true
  };
}

/**
 * The pace the starting curve stands for, in the same units as the learned
 * samples: the learned slots compared with the curve at those slots,
 * weighted by their samples. With nothing learned the units do not matter
 * (only ratios are used), so it is 1.
 */
function curveScale(profile) {
  let weighted = 0;
  let samples = 0;
  for (const [key, slot] of Object.entries(profile.slots)) {
    const [dayType, hour] = key.split(':');
    const curve = STARTING_CURVE[dayType]?.[Number(hour)];
    if (!curve || !(slot.samples > 0)) continue;
    weighted += (slot.pace / curve) * slot.samples;
    samples += slot.samples;
  }
  return samples > 0 ? weighted / samples : 1;
}

/**
 * The expected pace of one slot: the starting curve, worth priorWeight
 * samples, blended with what has been learned for that slot.
 */
function slotPace(profile, dayType, hour, scale, settings) {
  const prior = STARTING_CURVE[dayType][hour] * scale;
  const slot = profile.slots[`${dayType}:${hour}`];
  if (!slot || !(slot.samples > 0)) return prior;
  return (prior * settings.priorWeight + slot.pace * slot.samples) / (settings.priorWeight + slot.samples);
}

/**
 * The expected pace at a moment. Each slot stands for the middle of its hour
 * (17:30 for 5 PM); between two middles the pace changes in a straight line,
 * so there is no jump on the hour.
 */
export function paceAt(profile, date, settings, scale = null) {
  const current = profile?.slots ? profile : emptyProfile();
  const unit = scale ?? curveScale(current);
  const { minute } = localTime(date, settings.timeZone);

  // How far past the middle of an hour we are (0 at :30, 0.5 at :00).
  const past = ((minute + 30) % 60) / 60;
  const before = new Date(date.getTime() - past * HOUR_MS);
  const after = new Date(before.getTime() + HOUR_MS);

  const paceOf = (moment) => {
    const { dayType, hour } = slotOf(moment, settings.timeZone);
    return slotPace(current, dayType, hour, unit, settings);
  };

  return paceOf(before) * (1 - past) + paceOf(after) * past;
}

/**
 * How much longer than now a drive takes when it starts `minutesFromNow`
 * minutes from `now`: pace then ÷ pace now. Exactly 1 for a drive starting
 * now. Returns that as a function, for the route planner (lib/route.js).
 */
export function trafficScale(profile, now, settings) {
  const current = profile?.slots ? profile : emptyProfile();
  const unit = curveScale(current);
  const paceNow = paceAt(current, now, settings, unit);
  // A planning invocation repeatedly visits the same calendar slots while
  // searching routes. Cache only minutes whose exact model inputs are
  // constant throughout. Historical time zones can have second offsets:
  // those minutes keep using paceAt instead of rounding their boundaries.
  // This cache never outlives the profile/road-planning snapshot.
  const minutePaces = new Map();
  const modelSlot = date => {
    const { minute } = localTime(date, settings.timeZone);
    const past = ((minute + 30) % 60) / 60;
    const before = new Date(date.getTime() - past * HOUR_MS);
    return `${minute}:${slotOf(before, settings.timeZone).key}:${slotOf(new Date(before.getTime() + HOUR_MS), settings.timeZone).key}`;
  };

  return (minutesFromNow) => {
    if (!(minutesFromNow > 0)) return 1;
    const at = new Date(now.getTime() + minutesFromNow * 60000);
    const minute = Math.floor(at.getTime() / 60000);
    if (!minutePaces.has(minute)) {
      const first = new Date(minute * 60000), last = new Date((minute + 1) * 60000 - 1);
      minutePaces.set(minute, modelSlot(first) === modelSlot(last) ? paceAt(current, at, settings, unit) : null);
    }
    return (minutePaces.get(minute) ?? paceAt(current, at, settings, unit)) / paceNow;
  };
}

/** How much has been learned, for the technician API's response. */
export function describeProfile(profile) {
  const slots = Object.values(profile?.slots || {});
  return {
    slotsLearned: slots.filter((slot) => slot.samples > 0).length,
    samples: slots.reduce((total, slot) => total + (slot.samples || 0), 0)
  };
}
