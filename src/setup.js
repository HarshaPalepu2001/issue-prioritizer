// Set up (Apps → Field Trip → Set up): the resolvers behind the wizard
// (static/hello-world/src/SetupWizard.js). The steps themselves are in
// src/lib/setup-run.js; this file is the Forge side: who may run them, Jira
// as the admin, and the run record in app storage.
//
// Every call checks, fresh and as the caller, that they are a Jira admin
// (ADMINISTER). Jira is called as the admin (asUser), so Jira's audit log
// shows them; only Field Trip's own account id is read as the app.
//
// Storage: setup:run:<runId> (the run, saved after every object Jira
// creates) and setup:latest (the runId). One run at a time per site.
//
// Cost: getSetupState 1–3 Jira reads + 2 KVS reads; a step call 2 Jira
// reads (permission, app account) + the step's own calls + 1 KVS set per
// object created. A whole setup is about 200–300 Jira calls over 15–30 step
// calls, once per site.

import api, { assumeTrustedRoute, getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';
import { requestJiraWithDeadline } from './lib/request.js';
import { getAppUrl } from './atlassian-auth.js';
import { checkSettings, SETTINGS_KEY, withSpace } from './lib/settings-check.js';
import { saveSettings, SettingsError } from './settings.js';
import {
  appIdsFrom,
  checkSetupInputs,
  discoverSlaFields,
  ensureFieldSchemeAssociations,
  entryFromRun,
  isFinished,
  jiraText,
  KEY_PATTERN,
  needsConsent,
  newRun,
  nextStep,
  runSetupStep,
  StepError
} from './lib/setup-run.js';
import { checkReadiness } from './lib/setup-readiness.js';
import { buildSetupGuide } from './lib/setup-guide.js';

const RUN_PREFIX = 'setup:run:';
const LATEST_KEY = 'setup:latest';
// One step call works for at most this long, inside Forge's 25 s.
const STEP_BUDGET_MS = 18000;
// A step call holds the run this long, so a second tab waits instead of doubling work.
const LEASE_MS = 25000;
export const NOT_ADMIN = 'Only a Jira admin can set up Field Trip.';
// Settings for a few spaces are a few KB; app storage holds at most 240 KB a value.
const MAX_SETTINGS_CHARS = 200_000;

/** Jira as `client` (api.asUser() or api.asApp()): { status, body } for any answer. */
function jiraAs(client) {
  return async (method, path, body, headers = {}, policy = {}) => {
    const response = await requestJiraWithDeadline(client, assumeTrustedRoute(path), {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined
    }, policy);
    const text = response.status === 204 ? '' : await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: response.status, body: parsed };
  };
}

function forgeDeps() {
  return {
    userJira: (...args) => jiraAs(api.asUser())(...args),
    appJira: (...args) => jiraAs(api.asApp())(...args),
    store: kvs,
    appIds: () => {
      const context = getAppContext();
      return appIdsFrom(context.appAri, context.environmentAri);
    },
    appUrl: getAppUrl,
    saveSettings,
    now: () => Date.now(),
    newId: () => globalThis.crypto.randomUUID(),
  };
}

/** "en_IN" → "in"; '' when the locale names no country. */
export function countryFromLocale(locale) {
  const match = /[-_]([A-Za-z]{2})\b/.exec(String(locale || ''));
  return match ? match[1].toLowerCase() : '';
}

export class SetupRefusal extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'SetupRefusal';
    this.status = status;
  }
}

/**
 * The resolvers, built on `deps` (Forge by default; tests pass fakes).
 * Each takes the resolver request and returns a plain object for the page.
 */
export function createSetupHandlers(overrides = {}) {
  const deps = { ...forgeDeps(), ...overrides };
  const { userJira, appJira, store } = deps;

  async function requireAdmin() {
    const answer = await userJira('GET', '/rest/api/3/mypermissions?permissions=ADMINISTER');
    if (answer.status >= 400) throw new SetupRefusal(`Checking your permissions: ${jiraText(answer.body) || answer.status}`, 502);
    if (answer.body?.permissions?.ADMINISTER?.havePermission !== true) throw new SetupRefusal(NOT_ADMIN, 403);
  }

  const readRun = (runId) => store.get(`${RUN_PREFIX}${runId}`);
  const writeRun = (run) => store.set(`${RUN_PREFIX}${run.runId}`, run);
  const pageRun = (run) => {
    if (!run) return null;
    const { lease, ...rest } = run;
    return rest;
  };

  async function latestRun() {
    const runId = await store.get(LATEST_KEY);
    return runId ? readRun(runId) : null;
  }

  /**
   * True when Jira no longer has the space: deleted or in the trash (Jira
   * answers 404). Any other answer counts as still there, so nothing is
   * dropped on a guess. One read per space, remembered for the call.
   */
  function goneChecker() {
    const asked = new Map();
    return (projectId) => {
      if (!projectId) return Promise.resolve(false);
      const id = String(projectId);
      if (!asked.has(id)) {
        asked.set(id, userJira('GET', `/rest/api/3/project/${encodeURIComponent(id)}`)
          .then((answer) => answer.status === 404 || answer.body?.deleted === true));
      }
      return asked.get(id);
    };
  }

  /** An unfinished run can be continued only while its space exists. */
  const openRun = async (run, gone) => Boolean(run) && !isFinished(run) && !(await gone(run.ids?.projectId));

  /**
   * Drop spaces Jira no longer has from this site's settings, so the app
   * stops running them. Writes only when one is gone. Returns the record.
   */
  async function dropGoneSpaces(record, gone) {
    if (!record || !checkSettings(record).ok) return record;
    const ids = Object.keys(record.spaces);
    const flags = await Promise.all(ids.map(gone));
    const dropped = ids.filter((id, index) => flags[index]);
    if (!dropped.length) return record;
    const kept = { ...record, spaces: Object.fromEntries(Object.entries(record.spaces).filter(([id]) => !dropped.includes(id))) };
    await deps.saveSettings(kept);
    console.warn(`Setup: removed ${dropped.length} deleted space(s) from the settings: ${dropped.join(', ')}`);
    return kept;
  }

  async function saveSpace(entry, timeZone) {
    const stored = await store.get(SETTINGS_KEY);
    if (stored) {
      const checked = checkSettings(stored);
      if (!checked.ok) throw new StepError(`This site's saved Field Trip settings fail their check, so setup won't change them: ${checked.errors.join('; ')}`);
    }
    try {
      await deps.saveSettings(withSpace(stored, entry, timeZone));
    } catch (error) {
      if (error instanceof SettingsError) throw new StepError(`The new space's settings fail their check: ${error.errors.join('; ')}`);
      throw error;
    }
  }

  return {
    async getSetupState() {
      try {
        await requireAdmin();
      } catch (error) {
        if (error.status === 403) return { isAdmin: false };
        throw error;
      }
      const gone = goneChecker();
      const [me, latest, stored, technicianUrl] = await Promise.all([
        userJira('GET', '/rest/api/3/myself'),
        latestRun(),
        store.get(SETTINGS_KEY),
        deps.appUrl().catch(() => null)
      ]);
      // A space deleted in Jira: its run (unfinished or finished) is gone, and the app stops running it.
      const [settings, latestGone] = await Promise.all([
        dropGoneSpaces(stored, gone),
        latest?.ids?.projectId ? gone(latest.ids.projectId) : false
      ]);
      const run = latestGone ? null : latest;
      const profile = me.status < 400 ? me.body : {};
      return {
        isAdmin: true,
        configured: Boolean(settings && checkSettings(settings).ok && Object.keys(settings.spaces).length),
        run: pageRun(run),
        technicianUrl,
        defaults: { name: 'Field Visits', key: 'FV', country: countryFromLocale(profile.locale), timeZone: profile.timeZone || '' },
        me: profile.accountId ? { accountId: profile.accountId, displayName: profile.displayName || 'You' } : null
      };
    },

    async searchPeople(payload) {
      await requireAdmin();
      const query = String(payload?.query || '').trim().slice(0, 100);
      if (query.length < 2) return { people: [] };
      const answer = await userJira('GET', `/rest/api/3/user/search?query=${encodeURIComponent(query)}&maxResults=20`);
      if (answer.status >= 400) return { people: [], message: jiraText(answer.body) || 'Jira did not search people.' };
      const people = (Array.isArray(answer.body) ? answer.body : [])
        .filter((user) => user.accountType === 'atlassian' && user.active !== false)
        .map((user) => ({ accountId: user.accountId, displayName: user.displayName }));
      return { people };
    },

    async checkSpaceKey(payload) {
      await requireAdmin();
      const key = String(payload?.key || '');
      if (!KEY_PATTERN.test(key)) return { free: false, message: 'Use 2–10 capital letters or digits, starting with a letter.' };
      const answer = await userJira('GET', `/rest/api/3/projectvalidate/key?key=${encodeURIComponent(key)}`);
      if (answer.status >= 400) throw new SetupRefusal(`Checking the key: ${jiraText(answer.body) || answer.status}`, 502);
      const problem = jiraText(answer.body);
      if (!problem) return { free: true };
      for (const status of ['deleted', 'archived']) {
        const search = await userJira('GET', `/rest/api/3/project/search?query=${encodeURIComponent(key)}&status=${status}&maxResults=10`);
        const values = search.status < 400 ? (Array.isArray(search.body?.values) ? search.body.values : []) : [];
        const clash = values.find((project) => project.key === key);
        if (clash) {
          const where = status === 'deleted' ? "in Jira's trash" : 'archived';
          const action = status === 'deleted' ? 'Permanently delete it in Jira Settings → Spaces → Trash to reuse this key' : 'Pick another key';
          return { free: false, message: `Key ${key} is still held by "${clash.name}" ${where}. ${action}, or pick another key.` };
        }
      }
      return { free: false, message: problem };
    },

    async startSetup(payload, context = {}) {
      await requireAdmin();
      const checked = checkSetupInputs(payload);
      if (!checked.ok) throw new SetupRefusal(Object.values(checked.errors).join(' '));
      const latest = await latestRun();
      if (await openRun(latest, goneChecker())) {
        throw new SetupRefusal(`Setup of "${latest.inputs?.name}" isn't finished. Continue it from the start screen first.`, 409);
      }
      const run = newRun({ runId: deps.newId(), inputs: checked.inputs, adminAccountId: context.accountId || null, now: deps.now() });
      await writeRun(run);
      await store.set(LATEST_KEY, run.runId);
      return pageRun(run);
    },

    // Start over: drop an unfinished setup Jira has not seen yet. The space is
    // the first object a run makes, so no space means nothing is in Jira.
    async discardSetup(payload) {
      await requireAdmin();
      const runId = String(payload?.runId || '');
      const latest = await latestRun();
      if (!latest || latest.runId !== runId) throw new SetupRefusal('That setup is no longer the unfinished one. Reload the page.', 409);
      if (isFinished(latest)) throw new SetupRefusal('That setup is already finished.', 409);
      if (latest.ids?.projectId) throw new SetupRefusal(`Jira already has the space "${latest.inputs?.name}". Continue its setup instead.`, 409);
      await store.delete(LATEST_KEY);
      await store.delete(`${RUN_PREFIX}${runId}`);
      return { discarded: true };
    },

    // Temporary diagnostic (remove before production): can Field Trip read this
    // space's queues and SLA definitions, as the admin and as the app? Reads only.
    async diagnoseDesk(payload) {
      await requireAdmin();
      const key = String(payload?.key || '');
      if (!KEY_PATTERN.test(key)) throw new SetupRefusal('Give a space key.');
      // A refused call (for example Forge asking for consent) is reported, not thrown,
      // so the other reads still run.
      const attempt = async (call) => {
        try {
          return await call();
        } catch (error) {
          return { status: 0, body: { errorMessages: [`${error?.name || 'Error'}: ${error?.message || error}`] } };
        }
      };
      const ok = (answer) => answer.status >= 200 && answer.status < 300;
      const desks = await attempt(() => userJira('GET', '/rest/servicedeskapi/servicedesk?limit=100'));
      if (!ok(desks)) return { desk: `Listing service desks as you: ${jiraText(desks.body) || desks.status}` };
      const desk = (Array.isArray(desks.body?.values) ? desks.body.values : []).find((item) => item.projectKey === key);
      if (!desk) return { desk: `No service desk for ${key} is visible to you.` };
      const queuePath = `/rest/servicedeskapi/servicedesk/${encodeURIComponent(String(desk.id))}/queue?limit=50`;
      const slaPath = `/rest/servicedesk/1/servicedesk/agent/${encodeURIComponent(key)}/sla/metrics`;
      const summary = (answer, namesOf) => {
        if (!ok(answer)) return { status: answer.status, message: jiraText(answer.body) || 'no message' };
        const names = namesOf(answer.body);
        return { status: answer.status, count: names.length, names: names.slice(0, 20) };
      };
      const queueNames = (body) => (Array.isArray(body?.values) ? body.values : []).map((item) => String(item.name || ''));
      const slaNames = (body) => (Array.isArray(body?.timeMetrics) ? body.timeMetrics : []).map((item) => String(item.name || ''));
      return {
        desk: { id: String(desk.id), key },
        queues: {
          asAdmin: summary(await attempt(() => userJira('GET', queuePath)), queueNames),
          asApp: summary(await attempt(() => appJira('GET', queuePath)), queueNames)
        },
        slas: {
          asAdmin: summary(await attempt(() => userJira('GET', slaPath)), slaNames),
          asApp: summary(await attempt(() => appJira('GET', slaPath)), slaNames)
        }
      };
    },

    async runSetupStep(payload, context = {}) {
      await requireAdmin();
      const runId = String(payload?.runId || '');
      const run = runId ? await readRun(runId) : null;
      if (!run) throw new SetupRefusal('That setup was not found. Start again.', 404);
      if ((await store.get(LATEST_KEY)) !== runId) throw new SetupRefusal('A newer setup has started on this site.', 409);
      const recheck = payload?.recheck === true;
      if (isFinished(run) && !recheck) return pageRun(run);

      const started = deps.now();
      if (run.lease && run.lease.until > started) return { ...pageRun(run), busy: true };
      const lease = { until: started + LEASE_MS };
      await writeRun({ ...run, lease });

      const appAccount = await appJira('GET', '/rest/api/3/myself');
      const ctx = {
        jira: userJira,
        appJira,
        app: { ...deps.appIds(), appAccountId: appAccount.status < 400 ? appAccount.body?.accountId : null, cloudId: context.cloudId },
        timeLeft: () => started + STEP_BUDGET_MS - deps.now(),
        checkpoint: (current) => writeRun({ ...current, lease }),
        saveSpace,
        readSettings: () => store.get(SETTINGS_KEY),
        // From the page (@forge/bridge rovo.isEnabled): only the page can ask.
        rovoEnabled: typeof payload?.rovoEnabled === 'boolean' ? payload.rovoEnabled : null,
      };
      let next;
      try {
        next = await runSetupStep(run, ctx, { recheck });
      } catch (error) {
        // Forge needs the admin's consent: free the run so Retry after
        // "Allow access" carries on at once, and let the page ask.
        await writeRun(run);
        if (needsConsent(error)) console.warn(`Setup ${runId} at ${nextStep(run)}: Forge answered ${error.status ?? '?'} ${error.message} (needs the admin's consent).`);
        throw error;
      }
      await writeRun(next);
      if (next.failed) console.warn(`Setup ${runId} stopped at ${next.failed.step}: ${next.failed.message}`);
      return pageRun(next);
    },

    /** Live setup guide and optional-item status for the Rovo Setup Guide agent. */
    async getSetupGuide(payload, context = {}) {
      await requireAdmin();
      const run = await latestRun();
      const askedKey = String(payload?.space || '').trim().toUpperCase();
      if (!run) {
        return { hasRun: false, message: 'No Field Trip setup run found yet. Open Apps → Field Trip → Set up and click Set up now (1 click).' };
      }
      if (askedKey && run.inputs?.key && askedKey !== run.inputs.key.toUpperCase()) {
        return { hasRun: false, message: `Latest setup run is for ${run.inputs.key}, not ${askedKey}.` };
      }
      if (!run.ids?.projectId) {
        return { hasRun: false, message: `Setup for ${run.inputs?.name || 'your space'} has not created the Jira space yet. Continue setup under Apps → Field Trip.` };
      }
      if (await goneChecker()(run.ids.projectId)) {
        return { hasRun: false, message: `The space "${run.inputs?.name || run.inputs?.key}" was deleted in Jira. Set up a new space under Apps → Field Trip.` };
      }
      const appAccount = await appJira('GET', '/rest/api/3/myself');
      const ctx = {
        jira: userJira,
        appJira,
        app: { ...deps.appIds(), appAccountId: appAccount.status < 400 ? appAccount.body?.accountId : null, cloudId: context.cloudId },
        readSettings: () => store.get(SETTINGS_KEY),
        rovoEnabled: true
      };
      const readiness = await checkReadiness(run, ctx);
      if (!run.progress?.fieldSchemeAssigned) {
        try {
          await ensureFieldSchemeAssociations(run, ctx);
          run.progress = { ...(run.progress || {}), fieldSchemeAssigned: true };
        } catch (error) {
          if (needsConsent(error)) throw error;
        }
      }
      const slaFields = await discoverSlaFields(run, ctx);
      let syncedSlas = false;
      if (slaFields.length) {
        await saveSpace(entryFromRun(run, slaFields), run.inputs.timeZone);
        syncedSlas = true;
      }
      await writeRun({ ...run, readiness });
      return { hasRun: true, ...buildSetupGuide({ run, readiness, slaFields, syncedSlas }) };
    },

    async createTestVisit(payload) {
      await requireAdmin();
      const address = String(payload?.address || '').trim();
      if (!address) throw new SetupRefusal('Enter an address.');
      if (address.length > 255) throw new SetupRefusal('Use 255 characters or fewer.');
      const run = await latestRun();
      if (!isFinished(run)) throw new SetupRefusal('Finish setup first.', 409);
      if (await goneChecker()(run.ids?.projectId)) throw new SetupRefusal('This Jira space was deleted. Set up a new space first.', 409);
      const { ids } = run;
      const visitType = ids.fields.visitType?.options || {};
      const siteAddressValue = ids.fields.siteAddress?.type === 'paragraph'
        ? { version: 1, type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: address }] }] }
        : address;
      const answer = await userJira('POST', '/rest/api/3/issue', {
        fields: {
          project: { id: ids.projectId },
          issuetype: { id: ids.issueTypeId },
          summary: 'Test visit',
          [ids.fields.siteAddress.id]: siteAddressValue,
          [ids.fields.visitType.id]: { id: visitType.Repair || Object.values(visitType)[0] }
        }
      });
      if (answer.status >= 400) throw new SetupRefusal(`Creating the test visit: ${jiraText(answer.body) || answer.status}`, 502);
      return { issueKey: answer.body.key };
    },

    /** This site's saved settings as JSON text, or null when there are none. */
    async exportSettings() {
      await requireAdmin();
      const record = await store.get(SETTINGS_KEY);
      return { settings: record ? JSON.stringify(record, null, 2) : null };
    },

    /**
     * Replace this site's settings with `payload.settings` (JSON text, as
     * Export gives it). A record that fails the check is refused with its
     * errors and the saved one stays.
     */
    async importSettings(payload) {
      await requireAdmin();
      const text = String(payload?.settings ?? '');
      if (!text.trim()) throw new SetupRefusal('Paste a settings file.');
      if (text.length > MAX_SETTINGS_CHARS) throw new SetupRefusal('That file is too large to be Field Trip settings.');
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        return { success: false, errors: ['The file is not valid JSON.'] };
      }
      try {
        await deps.saveSettings(record);
      } catch (error) {
        if (error instanceof SettingsError) return { success: false, errors: error.errors };
        throw error;
      }
      return { success: true, spaces: Object.keys(record.spaces).length };
    }
  };
}
