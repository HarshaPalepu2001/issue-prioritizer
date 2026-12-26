// Time-of-day traffic, stored in Forge KVS. The model itself (what a sample
// is, how slots are averaged, how a leg is scaled) is in lib/traffic.js.
//
// Storage key:
//   traffic:profile  → { slots: { '<dayType>:<hour>': { pace, samples,
//                        lastAt } }, updatedAt }
//                      one record for the whole site: traffic is the same
//                      for every technician in the city
//
// Learning costs no extra Ola Maps calls: every distance matrix the app
// already asks for (the technician's job list, the dispatcher's queue page)
// is used as a sample. A slot takes at most one sample every
// TRAFFIC_SETTINGS.minMinutesBetweenSamples, so the record is written at
// most a few times an hour however often pages refresh.
//
// Two samples arriving at the same moment can overwrite each other (read,
// add, write); one sample of many is lost, which does not matter for an
// average. Storage errors never stop a job list: planning then uses the
// usual rush-hour curve alone.

import { kvs } from '@forge/kvs';
import { OLA_MAPS_SETTINGS, TRAFFIC_SETTINGS } from './config.js';
import { addSample, emptyProfile, samplePace } from './lib/traffic.js';

const PROFILE_KEY = 'traffic:profile';

/** The learned traffic profile (empty when nothing is learned yet). */
export async function getTrafficProfile() {
  try {
    const saved = await kvs.get(PROFILE_KEY);
    return saved?.slots ? saved : emptyProfile();
  } catch (error) {
    console.error('Reading the traffic profile failed:', error?.message || error);
    return emptyProfile();
  }
}

/**
 * Learn from an Ola Maps distance matrix fetched at `at`, and return the
 * profile to plan with (including this sample). `matrix` may be null (no Ola
 * Maps answer): then the profile is only read. It may also still be on its
 * way (a promise): the profile is read meanwhile.
 */
export async function learnTraffic(matrix, at, timeZone) {
  const [travelMatrix, profile] = await Promise.all([matrix, getTrafficProfile()]);
  // Hours and weekdays are counted where the technicians work (settings).
  const settings = { ...TRAFFIC_SETTINGS, timeZone };

  // The basic matrix has no live traffic, so it says nothing about the hour.
  const sample = OLA_MAPS_SETTINGS.useBasicMatrix ? null : samplePace(travelMatrix, settings);
  if (!sample) return profile;

  const { profile: updated, changed } = addSample(profile, sample.pace, at, settings);
  if (!changed) return profile;

  try {
    await kvs.set(PROFILE_KEY, updated);
  } catch (error) {
    console.error('Saving the traffic profile failed:', error?.message || error);
  }
  return updated;
}
