// Each technician's job list, kept ready in Forge KVS so the technician app
// never has to search Jira when it opens or refreshes.
//
// How it stays current:
//   - Jira events (issue created / updated / assigned / deleted in any
//     configured space, this site's settings) call
//     handleIssueEvent, which re-reads that one issue and moves it onto, off,
//     or between technicians' lists. See the `trigger` module in manifest.yml.
//   - Once a day per technician (JOB_RESYNC_HOURS), or the first time they
//     use the app, the list is rebuilt from a Jira search. This heals any
//     event that was missed.
//
// Every change bumps the technician's list `version`. The page sends the
// version it has with each location upload, and the reply says whether the
// list changed; that is how new assignments reach the phone without polling.
//
// Storage keys:
//   job:<accountId>:<issueKey>  → job (see toJob)
//   jobowner:<issueKey>         → accountId of the technician it is assigned to
//   jobsmeta:<accountId>        → { version, syncedAt, schema }

import { kvs, WhereConditions } from '@forge/kvs';
import { getOpenJobsFor, getProjectIssue } from './jira.js';
import { locateTickets } from './geo.js';
import { syncSiteCoordinates } from './visit-jira.js';
import { tripFor } from './lib/trip-capture.js';
import { isOpenJob, isOpenVisit } from './lib/tickets.js';
import { visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { JOB_RESYNC_HOURS } from './config.js';

// Addresses geocoded while rebuilding a list (sequential Geoapify calls).
const SYNC_GEOCODE_LIMIT = 20;
// KVS batch calls take a limited number of items; sets write two keys per job.
const BATCH_SIZE = 10;

const jobKey = (accountId, issueKey) => `job:${accountId}:${issueKey}`;
const ownerKey = (issueKey) => `jobowner:${issueKey}`;
const metaKey = (accountId) => `jobsmeta:${accountId}`;

// Version of the cached job shape. When toJob() gains fields, bump this so
// every technician's list is rebuilt from Jira once, instead of waiting up
// to JOB_RESYNC_HOURS for the new fields to appear.
// 3: rebuilt after geocoding moved to PIN-checked Geoapify + Ola Maps.
// 4: jobs carry locationPrecision.
// 5: jobs from every space; field visits carry their trip step.
// 6: a field visit leaves the list at Visit Complete (jobDoneStatuses).
// 7: a Site Coordinates pin carries how exact it is (street, area, uncertain).
const JOB_SCHEMA = 7;

// Fields that matter to the technician. A change in any of them bumps the
// list version, so the phone reloads its list; edits to anything else (for
// example an internal label) do not disturb the technician.
const VISIBLE_FIELDS = [
  'summary', 'description', 'address', 'formattedAddress', 'priority',
  'urgency', 'requestType', 'status', 'statusCategory', 'dueDate', 'created',
  'customer', 'slas', 'latitude', 'longitude', 'locationPrecision', 'locationStatus',
  'trip'
];

/** True when a ticket belongs on its assignee's job list (lib/tickets.js). */
function isOpenAssignedJob(ticket, spaces) {
  return isOpenJob(ticket, spaces);
}

/**
 * Where the technician goes. For a field visit with Site Coordinates set,
 * that point, with how exact it is (End trip measures the 50 m to it only
 * when exact). Otherwise the geocoded address.
 */
function jobLocation(ticket) {
  if (ticket.siteCoordinates) {
    return {
      latitude: ticket.siteCoordinates.latitude,
      longitude: ticket.siteCoordinates.longitude,
      locationPrecision: ticket.sitePrecision || 'exact',
      locationStatus: ticket.sitePrecision === 'uncertain' ? ticket.locationStatus : 'Geocoded'
    };
  }
  return {
    latitude: ticket.latitude ?? null,
    longitude: ticket.longitude ?? null,
    locationPrecision: ticket.locationPrecision ?? null,
    locationStatus: ticket.locationStatus
  };
}

/** The job fields stored and sent to the technician app. */
function toJob(ticket, spaces) {
  return {
    key: ticket.key,
    space: ticket.space ?? null,
    projectId: ticket.projectId ?? null,
    summary: ticket.summary,
    description: ticket.description || '',
    address: ticket.address,
    formattedAddress: ticket.formattedAddress || null,
    priority: ticket.priority,
    urgency: ticket.urgency ?? null,
    requestType: ticket.requestType ?? null,
    status: ticket.status,
    statusId: ticket.statusId ?? null,
    statusCategory: ticket.statusCategory,
    dueDate: ticket.dueDate,
    created: ticket.created ?? null,
    customer: ticket.customer ?? null,
    // See lib/sla.js: absolute due times, so they stay right in the cache.
    slas: ticket.slas || [],
    ...jobLocation(ticket),
    // Field visits: true, and the trip the technician can record next
    // ({ action: 'start' | 'end', thresholds }) or null.
    visit: visitSpaceFor(ticket.projectId, visitSpacesFrom(spaces)) !== null,
    trip: tripFor(ticket, spaces),
    tripStartedAt: ticket.tripStartedAt ?? null
  };
}

// Customer and SLAs are small objects, so fields are compared as JSON.
const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function jobChanged(before, after) {
  return !before || !after || VISIBLE_FIELDS.some((field) => !sameValue(before[field], after[field]));
}

async function bumpVersion(accountId, extra = {}) {
  const meta = (await kvs.get(metaKey(accountId))) || {};
  const updated = { ...meta, ...extra, version: Date.now() };
  await kvs.set(metaKey(accountId), updated);
  return updated;
}

async function inBatches(items, run) {
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    await run(items.slice(i, i + BATCH_SIZE));
  }
}

/** Every cached job for one technician (no Jira call). */
export async function readCachedJobs(accountId) {
  const jobs = [];
  let cursor;

  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(`job:${accountId}:`)).limit(100);
    if (cursor) query = query.cursor(cursor);

    const page = await query.getMany();
    jobs.push(...page.results.map((result) => result.value));
    cursor = page.nextCursor;
  } while (cursor);

  return jobs;
}

/** Rebuild one technician's list from a Jira search. Returns the new meta. */
async function syncJobs(accountId, spaces) {
  const tickets = (await getOpenJobsFor(accountId, spaces)).filter((ticket) => isOpenAssignedJob(ticket, spaces));
  const jobs = (await syncSiteCoordinates(await locateTickets(tickets, SYNC_GEOCODE_LIMIT), spaces)).map((ticket) => toJob(ticket, spaces));
  const cached = await readCachedJobs(accountId);

  const freshKeys = new Set(jobs.map((job) => job.key));
  const cachedByKey = new Map(cached.map((job) => [job.key, job]));
  const stale = cached.filter((job) => !freshKeys.has(job.key));
  const changed =
    stale.length > 0 || jobs.some((job) => jobChanged(cachedByKey.get(job.key), job));

  await inBatches(stale, (items) =>
    kvs.batchDelete(items.map((job) => ({ key: jobKey(accountId, job.key) })))
  );

  await inBatches(jobs, (items) =>
    kvs.batchSet(
      items.flatMap((job) => [
        { key: jobKey(accountId, job.key), value: job },
        { key: ownerKey(job.key), value: accountId }
      ])
    )
  );

  const meta = (await kvs.get(metaKey(accountId))) || {};
  const updated = {
    ...meta,
    version: changed || !meta.version ? Date.now() : meta.version,
    syncedAt: Date.now(),
    schema: JOB_SCHEMA
  };

  await kvs.set(metaKey(accountId), updated);
  return updated;
}

/**
 * A technician's open jobs and the list version. Rebuilds the list from
 * Jira only when it has never been built, is older than JOB_RESYNC_HOURS,
 * or was built by an older version of this app (JOB_SCHEMA).
 */
export async function listJobs(accountId, spaces) {
  let meta = await kvs.get(metaKey(accountId));

  if (
    !meta?.syncedAt ||
    meta.schema !== JOB_SCHEMA ||
    Date.now() - meta.syncedAt > JOB_RESYNC_HOURS * 3600000
  ) {
    meta = await syncJobs(accountId, spaces);
  }

  return { version: meta.version, jobs: await readCachedJobs(accountId) };
}

/** Current list version for a technician (one KVS read), or null. */
export async function getJobsVersion(accountId) {
  return (await kvs.get(metaKey(accountId)))?.version ?? null;
}

/** True when the issue is on this technician's job list. */
export async function isAssignedTo(accountId, issueKey) {
  return (await kvs.get(ownerKey(issueKey))) === accountId;
}

/**
 * Re-read one issue from Jira and put it on the right technician's list
 * (or take it off). Used by Jira events and right after a technician changes
 * a job, so the cache is correct before the event arrives. Also keeps an
 * open field visit's Site Coordinates in step with its address, assigned or
 * not (visit-jira.js syncSiteCoordinates).
 */
export async function refreshJob(issueKey, spaces) {
  const [ticket, previousOwner] = await Promise.all([
    getProjectIssue(issueKey, spaces),
    kvs.get(ownerKey(issueKey))
  ]);

  const owner = isOpenAssignedJob(ticket, spaces) ? ticket.assignee.accountId : null;

  if (previousOwner && previousOwner !== owner) {
    await kvs.delete(jobKey(previousOwner, issueKey));
    await bumpVersion(previousOwner);
  }

  if (!owner) {
    if (previousOwner) await kvs.delete(ownerKey(issueKey));
    // "Site located" (on create and on Site Address change) does not wait
    // for an assignee. Cost: two storage reads; a geocode only for a new or
    // changed address; a Jira write only when Site Coordinates change.
    if (isOpenVisit(ticket, spaces)) await syncSiteCoordinates(await locateTickets([ticket], 1), spaces);
    return null;
  }

  const [located] = await syncSiteCoordinates(await locateTickets([ticket], 1), spaces);
  const job = toJob(located, spaces);
  const before = previousOwner === owner ? await kvs.get(jobKey(owner, issueKey)) : null;

  await kvs.set(jobKey(owner, issueKey), job);
  if (previousOwner !== owner) await kvs.set(ownerKey(issueKey), owner);
  if (jobChanged(before, job)) await bumpVersion(owner);

  return job;
}

/** Take a deleted issue off whichever list it was on. */
async function removeJob(issueKey) {
  const owner = await kvs.get(ownerKey(issueKey));
  if (!owner) return;

  await kvs.delete(jobKey(owner, issueKey));
  await kvs.delete(ownerKey(issueKey));
  await bumpVersion(owner);
}

/**
 * Jira issue event (the trigger's job-cache half). `spaces` is this site's
 * settings, read once by the trigger. An issue in a project that is not a
 * configured space costs nothing: no Jira call, no storage write. A delete
 * still clears the cache, since a job may be left from before.
 */
export async function handleIssueEvent(event, spaces) {
  const issueKey = event?.issue?.key;
  if (!issueKey) return;

  try {
    if (event.eventType === 'avi:jira:deleted:issue') {
      await removeJob(issueKey);
    } else {
      // Only this site's configured spaces; none when not set up.
      const projectId = event.issue.fields?.project?.id;
      if (!Object.keys(spaces || {}).length || (projectId && !spaces[String(projectId)])) return;
      await refreshJob(issueKey, spaces);
    }
  } catch (error) {
    // The daily resync repairs anything missed here.
    console.error(`Updating the job cache for ${issueKey} failed:`, error, error.details || '');
  }
}

/** One cached job of this technician, or null. */
export async function getCachedJob(accountId, issueKey) {
  return (await kvs.get(jobKey(accountId, issueKey))) || null;
}
