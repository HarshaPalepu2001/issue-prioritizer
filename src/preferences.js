// Each technician's own settings for the web app, stored in Forge KVS so
// they follow the technician to any phone or browser they sign in on.
//
// Storage key:
//   pref:<accountId>  → { jobOrder, updatedAt }
//
// `jobOrder` is how the technician wants their job list ordered: best route,
// SLA time left, priority, urgency or due date (see lib/job-order.js). The
// same order decides which job the dispatcher sees as their "next job".

import { kvs } from '@forge/kvs';
import { DEFAULT_JOB_ORDER, isJobOrder } from './lib/job-order.js';

const prefKey = (accountId) => `pref:${accountId}`;

/** The technician's saved settings, with defaults filled in. */
export async function getPreferences(accountId) {
  const saved = (await kvs.get(prefKey(accountId))) || {};

  return {
    jobOrder: isJobOrder(saved.jobOrder) ? saved.jobOrder : DEFAULT_JOB_ORDER
  };
}

/** Save how the technician wants their jobs ordered. `jobOrder` must be valid. */
export async function saveJobOrder(accountId, jobOrder) {
  if (!isJobOrder(jobOrder)) {
    throw new Error(`Unknown job order: ${jobOrder}`);
  }

  await kvs.set(prefKey(accountId), { jobOrder, updatedAt: new Date().toISOString() });
  return { jobOrder };
}
