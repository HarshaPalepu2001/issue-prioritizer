// The one Field Trip workflow validator ("Field Trip visit check").
//
// An admin adds this single validator to the Start trip, End trip,
// Complete visit and Close transitions of a field visit space's workflow.
// Jira calls it with the issue, the user running the transition and the
// from/to status ids. The validator finds the space from the issue's
// project, the stage from the target status, and runs that stage's rules
// (lib/visit-rules.js). Any other transition passes.
//
// Cost per call:
//   - not a checked status in any space → no API calls at all
//   - otherwise: 1 Jira issue read + 1 storage read (settings), plus
//       Start/End trip:  1 storage read (capture) + app account id (cached),
//                        and once the two-map check is on 1 more, 2 on a
//                        visit under it (its pin and its frozen trip)
//       Complete visit:  1 Forms API read
//   No writes, so nothing grows per issue in storage.
//
// It fails closed: if anything it needs can't be loaded, the transition is
// refused with "Field Trip could not check this visit, try again."
//
// Everything that talks to Forge is passed in as `deps`
// (src/workflow-validator.js), so the whole flow is unit tested with fakes.

import {
  COULD_NOT_CHECK,
  DEFAULT_VISIT_SETTINGS,
  SPACE_NOT_SET_UP,
  checkedStatusIds,
  visitFieldsToRead,
  visitSpaceFor,
  visitSpacesFrom,
} from '../field-visit-config.js';
import { STAGE_RULES } from './visit-rules.js';

/**
 * Thresholds for one space: defaults ← the space's own entry ← what ops
 * saved in storage. A value of the wrong type (a typo, a negative number)
 * is ignored, so a bad setting can never switch a check off by accident.
 */
export function effectiveSettings(...layers) {
  const settings = { ...DEFAULT_VISIT_SETTINGS };
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    for (const [key, fallback] of Object.entries(DEFAULT_VISIT_SETTINGS)) {
      const value = layer[key];
      if (typeof fallback === 'number' && Number.isFinite(value) && value > 0) settings[key] = value;
      if (typeof fallback === 'boolean' && typeof value === 'boolean') settings[key] = value;
    }
  }
  return settings;
}

/**
 * Values typed on the transition screen reach the validator in
 * `modifiedFields`, before Jira saves them; they win over the issue's
 * values (a cleared field arrives as null and stays cleared).
 *
 * Attachments are the exception: files added on the screen come on top of
 * the issue's files, never instead of them. They may not carry an author or
 * upload time yet; they are being added now by the person transitioning.
 */
export function mergeFields(issueFields, modifiedFields, { executorId = null, now = Date.now() } = {}) {
  const merged = { ...(issueFields || {}), ...(modifiedFields || {}) };

  if (modifiedFields && Array.isArray(modifiedFields.attachment)) {
    const existing = Array.isArray(issueFields?.attachment) ? issueFields.attachment : [];
    const seen = new Set(existing.map((file) => file?.id).filter(Boolean));
    const added = modifiedFields.attachment
      .filter((file) => file && !(file.id && seen.has(file.id)))
      .map((file) => ({
        ...file,
        author: file.author ?? (executorId ? { accountId: executorId } : null),
        created: file.created ?? new Date(now).toISOString(),
      }));
    merged.attachment = [...existing, ...added];
  }

  return merged;
}

/**
 * Builds the validator from its dependencies:
 *   loadSpaces()               → this site's spaces (settings), read once per event
 *   getIssue(key, fields)      → { key, fields } (fields from visitFieldsToRead)
 *   getCapture(key, action)    → capture record or null
 *   getSettings(projectId)     → thresholds saved for the space, or null
 *   getAppAccountId()          → accountId of this app's user
 *   getPin({ issueId, created, action }) → { destination, trip } of a visit
 *                                under the two-map check, null on an older
 *                                one (src/trip-destination.js readTripPin)
 *   getForms(key)              → [{ name, submitted, … }] forms on the issue
 *   now()                      → current time in ms
 *   log                        → { info, warn, error }
 */
export function createWorkflowValidator(deps) {
  const { log } = deps;

  return async function validate(event) {
    const issueKey = event?.issue?.key ?? null;
    const toStatus = String(event?.transition?.to?.id ?? '');

    let spaces;
    try {
      spaces = visitSpacesFrom(await deps.loadSpaces());
    } catch (error) {
      log.error('field visit validator could not read the settings', { issueKey, error: String(error?.message || error) });
      return { result: false, errorMessage: COULD_NOT_CHECK };
    }
    // No field visit space on this site: Set up has not run (or its
    // settings fail their check). The validator only sits on visit
    // transitions, so refuse rather than wave the visit through.
    if (!Object.keys(spaces).length) {
      log.warn('field visit validator on a site with no field visit space', { issueKey });
      return { result: false, errorMessage: SPACE_NOT_SET_UP };
    }

    // Not a checked stage in any space: let it through without a call.
    if (!checkedStatusIds(spaces).has(toStatus)) {
      return { result: true };
    }

    let stage = null;
    try {
      if (!issueKey) throw new Error('event has no issue key');

      // The issue tells us its project, which tells us the space and stage.
      const issue = await deps.getIssue(issueKey, visitFieldsToRead(spaces));
      if (!issue?.fields) throw new Error('issue could not be read');

      const projectId = issue.fields.project?.id;
      const space = visitSpaceFor(projectId, spaces);
      if (!space) {
        // An admin put the validator on a workflow nobody configured.
        // Refuse rather than wave unchecked visits through.
        log.warn('field visit validator on an unconfigured space', { issueKey, projectId });
        return { result: false, errorMessage: SPACE_NOT_SET_UP };
      }

      stage = space.stages[toStatus] ?? null;
      if (!stage) {
        // Same status id is used by another space's stage; not one here.
        return { result: true };
      }

      const executorId = event?.user?.accountId ?? null;
      const tripStage = stage === 'start' || stage === 'end';

      // Load only what this stage needs, all at once.
      const [savedSettings, capture, appAccountId, pin, forms] = await Promise.all([
        deps.getSettings(projectId),
        tripStage ? deps.getCapture(issueKey, stage) : null,
        tripStage ? deps.getAppAccountId() : null,
        tripStage && deps.getPin ? deps.getPin({ issueId: issue.id, created: issue.fields.created, action: stage }) : null,
        stage === 'complete' ? deps.getForms(issueKey) : null,
      ]);

      if (tripStage && !appAccountId) throw new Error('app account id unknown');
      if (stage === 'complete' && !Array.isArray(forms)) throw new Error('forms could not be read');

      const now = deps.now();
      const visit = {
        issueId: issue.id,
        issueKey,
        executorId,
        appAccountId,
        now,
        fields: mergeFields(issue.fields, event.modifiedFields, { executorId, now }),
        capture: capture || null,
        forms,
        settings: effectiveSettings(space.settings, savedSettings),
        space,
        pin,
      };

      const failures = STAGE_RULES[stage](visit);

      if (failures.length === 0) {
        log.info('field visit validator passed', { issueKey, space: space.key, stage });
        return { result: true };
      }

      // Check codes only: never coordinates in logs.
      log.warn('field visit validator refused', {
        issueKey,
        space: space.key,
        stage,
        checks: failures.map((failure) => failure.check),
      });
      return { result: false, errorMessage: failures[0].message };
    } catch (error) {
      log.error('field visit validator could not check', { issueKey, stage, error: error.message });
      return { result: false, errorMessage: COULD_NOT_CHECK };
    }
  };
}
