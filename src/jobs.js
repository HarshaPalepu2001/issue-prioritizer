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
//   - A card of a visit under the two-map check whose pin was still being
//     checked is looked at again whenever the technician reads the list
//     (lookAgain): its lookup may never have run, or Jira may not have
//     answered when the card was saved.
//
// Every change bumps the technician's list `version`. The page sends the
// version it has with each location upload, and the reply says whether the
// list changed; that is how new assignments reach the phone without polling.
//
// Storage keys:
//   job:<accountId>:<issueKey>  → job (see toJob)
//   jobowner:<issueKey>         → accountId of the technician it is assigned to
//   jobsmeta:<accountId>        → { version, syncedAt, schema }
//   jobcheck:<issueKey>         → when a list last asked Jira about a card
//                                 that was behind its pin, 60 s TTL
//
// Cost of reading a list: 1 storage read and 1 query per 100 jobs. One more
// read for each card whose pin is still being checked, and nothing more
// while its lookup is on its way; an overdue one is sent again
// (src/visit-destination.js). A card that is behind its pin: 2 Jira reads,
// 3 storage calls and refreshJob's, at most once a minute, and up to
// REFRESHES_PER_LIST of them per list. Every other job costs what it did.

import { kvs, WhereConditions } from '@forge/kvs';
import { getOpenJobsFor, getProjectIssue } from './jira.js';
import { locateTickets } from './geo.js';
import { syncSiteCoordinates } from './visit-jira.js';
import { ensureLookup, pinRolloutIsOn, readPin } from './visit-destination.js';
import { pinIsOpen } from './lib/address-lock.js';
import { tripFor } from './lib/trip-capture.js';
import { isOpenJob, isOpenVisit } from './lib/tickets.js';
import { isBeingChecked } from './lib/visit-destination.js';
import { visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';
import { JOB_RESYNC_HOURS } from './config.js';
import { withRequestBudget } from './lib/request.js';
import { failureLabel } from './lib/safe-error.js';

// Addresses geocoded while rebuilding a list (sequential Geoapify calls).
const SYNC_GEOCODE_LIMIT = 20;
// KVS batch calls take a limited number of items; sets write two keys per job.
const BATCH_SIZE = 10;

const jobKey = (accountId, issueKey) => `job:${accountId}:${issueKey}`;
const ownerKey = (issueKey) => `jobowner:${issueKey}`;
const metaKey = (accountId) => `jobsmeta:${accountId}`;
const checkKey = (issueKey) => `jobcheck:${issueKey}`;

// Version of the cached job shape. When toJob() gains fields, bump this so
// every technician's list is rebuilt from Jira once, instead of waiting up
// to JOB_RESYNC_HOURS for the new fields to appear.
// 3: rebuilt after geocoding moved to PIN-checked Geoapify + Ola Maps.
// 4: jobs carry locationPrecision.
// 5: jobs from every space; field visits carry their trip step.
// 6: a field visit leaves the list at Visit Complete (jobDoneStatuses).
// 7: a Site Coordinates pin carries how exact it is (street, area, uncertain).
// 8: rebuilt after geocoding moved to any country (GEOCODER_VERSION 10).
// 9: visits under the two-map check say which pin they show (pinFields).
// 10: and whether Start trip may be used, and which ones to look at again.
const JOB_SCHEMA = 10;
// Switching the two-map check on or off rebuilds each list once too.
const listSchema = () => (pinRolloutIsOn() ? `${JOB_SCHEMA}+pins` : JOB_SCHEMA);

// Fields that matter to the technician. A change in any of them bumps the
// list version, so the phone reloads its list; edits to anything else (for
// example an internal label) do not disturb the technician.
const VISIBLE_FIELDS = [
  'summary', 'description', 'address', 'formattedAddress', 'priority',
  'urgency', 'requestType', 'status', 'statusCategory', 'dueDate', 'created',
  'customer', 'slas', 'latitude', 'longitude', 'locationPrecision', 'locationStatus',
  'trip', 'pinPolicy', 'revision', 'source', 'canNavigate', 'canStart', 'isUnderWay'
];

/** True when a ticket belongs on its assignee's job list (lib/tickets.js). */
function isOpenAssignedJob(ticket, spaces) {
  return isOpenJob(ticket, spaces);
}

/** True for a visit under the two-map check, or one nobody could tell apart yet: its pin is the projection, nothing else. */
const hasOwnPin = (ticket) => Boolean(ticket.pinPolicy) && ticket.pinPolicy !== 'legacy';

/**
 * Where the technician goes. An older field visit with Site Coordinates set:
 * that point, with how exact it is (End trip measures the 50 m to it only
 * when exact; a value nobody marked was typed by a person). A visit under the
 * two-map check: its pin as projected (lib/visit-destination.js), so no pin
 * is no point. Otherwise the geocoded address.
 */
function jobLocation(ticket) {
  if (ticket.siteCoordinates && !hasOwnPin(ticket)) {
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

/**
 * What only a visit under the two-map check carries: which rules it is under,
 * the edit of the address its pin is for and who set it, whether Navigate and
 * Start trip may be used, and whether its trip has started. While its pin is
 * still being checked also `pinCheckId`, the visit's id, for lookAgain. Other
 * jobs stay exactly as they were.
 */
function pinFields(ticket, visitSpace) {
  if (!hasOwnPin(ticket)) return {};
  const { pinPolicy, revision, source, canNavigate, canStart } = ticket;
  const isUnderWay = !pinIsOpen(ticket, visitSpace);
  return {
    pinPolicy, revision, source, canNavigate, canStart, isUnderWay,
    ...(!isUnderWay && isBeingChecked(ticket.destination) ? { pinCheckId: ticket.id } : {})
  };
}

/** The job fields stored and sent to the technician app. */
function toJob(ticket, spaces) {
  const visitSpace = visitSpaceFor(ticket.projectId, visitSpacesFrom(spaces));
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
    visit: visitSpace !== null,
    trip: tripFor(ticket, spaces),
    tripStartedAt: ticket.tripStartedAt ?? null,
    ...pinFields(ticket, visitSpace)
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
  const jobs = (await syncSiteCoordinates(await locateTickets(tickets, SYNC_GEOCODE_LIMIT, { spaces }), spaces)).map((ticket) => toJob(ticket, spaces));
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
    schema: listSchema()
  };

  await kvs.set(metaKey(accountId), updated);
  return updated;
}

// Per list: cards looked at again, and those of them Jira is asked about. The
// rest have their turn on the next one.
const CHECKS_PER_LIST = 30;
const REFRESHES_PER_LIST = 5;
// Between two tries to put the same card right.
const CHECK_AGAIN_MS = 60_000;
// How long the list may wait for it; the Jira calls stop a little earlier.
const CHECK_JIRA_MS = 1500;
const CHECK_WAIT_MS = 2000;

/**
 * Look again at cards whose pin was still being checked when they were
 * saved. readPin sends an overdue lookup on its way. A card is behind when
 * its pin is decided by now, or nobody could ask Jira about the address yet:
 * then the visit is read again, its history too, as after an address event.
 * Returns the cards read again by key, null for one that left this list.
 * Never throws, and takes CHECK_WAIT_MS at most.
 */
async function lookAgain(accountId, jobs, spaces) {
  const fresh = new Map();
  const waiting = jobs.filter((job) => job.pinCheckId).slice(0, CHECKS_PER_LIST);
  if (!waiting.length) return fresh;

  let refreshes = REFRESHES_PER_LIST;
  const look = async ({ key, pinCheckId }) => {
    try {
      const { destination } = await readPin({ issueId: pinCheckId });
      if (destination?.revision && isBeingChecked(destination)) return;
      if (Date.now() - (await kvs.get(checkKey(key))) < CHECK_AGAIN_MS || refreshes-- <= 0) return;
      await kvs.set(checkKey(key), Date.now(), { ttl: { value: CHECK_AGAIN_MS / 1000, unit: 'SECONDS' } });
      await refreshJob(key, spaces, { isAddressEdit: true });
      // By key: a query may still find the card as it was.
      fresh.set(key, await getCachedJob(accountId, key));
    } catch (error) {
      console.error(`Looking again at the pin of ${key} failed:`, failureLabel(error));
    }
  };
  let timer;
  await Promise.race([
    withRequestBudget(() => Promise.all(waiting.map(look)), { timeoutMs: CHECK_JIRA_MS }),
    new Promise((resolve) => { timer = setTimeout(resolve, CHECK_WAIT_MS); })
  ]);
  clearTimeout(timer);
  return fresh;
}

/**
 * A technician's open jobs and the list version. Rebuilds the list from
 * Jira only when it has never been built, is older than JOB_RESYNC_HOURS,
 * or was built by an older version of this app or under other rules
 * (listSchema). Cards still waiting for their pin are looked at again.
 *
 * The version is the one from before the cards were read: a phone may load
 * the list once too often, never miss a change.
 */
export async function listJobs(accountId, spaces) {
  const meta = await kvs.get(metaKey(accountId));

  if (
    !meta?.syncedAt ||
    meta.schema !== listSchema() ||
    Date.now() - meta.syncedAt > JOB_RESYNC_HOURS * 3600000
  ) {
    const { version } = await syncJobs(accountId, spaces);
    return { version, jobs: await readCachedJobs(accountId) };
  }

  const jobs = await readCachedJobs(accountId);
  const fresh = await lookAgain(accountId, jobs, spaces);
  return { version: meta.version, jobs: jobs.map((job) => (fresh.has(job.key) ? fresh.get(job.key) : job)).filter(Boolean) };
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
 * not (visit-jira.js syncSiteCoordinates, or visit-destination.js for a visit
 * under the two-map check). `isAddressEdit`: an event says the address was
 * edited, which a text changed and changed back would not show, so Jira's
 * history is asked. `written`: what an event says Site Coordinates was set
 * to, which someone may have written over since.
 */
export async function refreshJob(issueKey, spaces, { isAddressEdit = false, written } = {}) {
  const [ticket, previousOwner] = await Promise.all([
    getProjectIssue(issueKey, spaces),
    kvs.get(ownerKey(issueKey))
  ]);

  const pins = { spaces, verify: isAddressEdit, written };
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
    if (isOpenVisit(ticket, spaces)) await syncSiteCoordinates(await locateTickets([ticket], 1, pins), spaces);
    // An empty address clears an automatic pin and preserves a manual one.
    else if (isAddressEdit && ticket) await ensureLookup(ticket, pins);
    return null;
  }

  const [located] = await syncSiteCoordinates(await locateTickets([ticket], 1, pins), spaces);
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
 * What an update event says about where a visit is, as refreshJob takes it:
 * the address was edited (or the event does not say what was), and the text
 * Site Coordinates was set to. The app's own writes come back as such events
 * too: that text is the pin's, so nothing more is read for them.
 */
function siteEdits(event, spaces) {
  if (event.eventType !== 'avi:jira:updated:issue') return {};
  const items = event.changelog?.items;
  if (!Array.isArray(items)) return { isAddressEdit: true };
  const isAbout = (fields) => (item) => Boolean(item.fieldId) && fields.includes(item.fieldId);
  const site = items.find(isAbout(Object.values(spaces).map((space) => space.visit?.fields?.siteCoordinates)));
  const isSaid = Boolean(site) && Object.hasOwn(site, 'toString');
  return {
    isAddressEdit: items.some(isAbout(Object.values(spaces).map((space) => space.addressField))) || (Boolean(site) && !isSaid),
    ...(isSaid ? { written: site.toString } : {})
  };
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
      await refreshJob(issueKey, spaces, siteEdits(event, spaces));
    }
  } catch (error) {
    // The daily resync repairs anything missed here.
    console.error(`Updating the job cache for ${issueKey} failed:`, failureLabel(error));
  }
}

/** One cached job of this technician, or null. */
export async function getCachedJob(accountId, issueKey) {
  return (await kvs.get(jobKey(accountId, issueKey))) || null;
}
