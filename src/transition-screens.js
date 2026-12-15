// The transition screens of one job, as the technician web app shows them:
// for each status change Jira allows the technician right now, the fields of
// its screen (prefilled, required ones marked) and what its validators will
// check (photos taken on site, forms submitted). The page draws exactly
// this, so a tap on the phone asks for what the same transition asks for in
// Jira.
//
// Calls per load (in parallel where possible):
//   1 transitions read (as the technician, with screen fields)
//   1 issue read (as the technician: current values, files, project)
//   workflow rules (as the app, cached 10 min, see workflow-rules.js)
//   forms on the issue + project form templates, only when a transition
//   needs a form (as the technician)
//   visit settings (storage), only for a field visit's Complete visit

import { kvs } from '@forge/kvs';
import { getIssueFields, getTransitions, listIssueForms, listProjectFormTemplates } from './user-jira.js';
import { getTransitionRules } from './workflow-rules.js';
import { describeScreenFields } from './lib/transition-screen.js';
import { isSubmitted } from './lib/forms.js';
import { proofStatus } from './lib/visit-rules.js';
import { effectiveSettings } from './lib/workflow-validator.js';
import { visitSettingsKey, visitSpaceFor, visitSpacesFrom } from './field-visit-config.js';

/** Form names compared without case or extra spaces. */
const tidy = (text) => String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Load every transition's screen for this job.
 *   hiddenIds   transition ids the page runs another way (Start/End trip)
 * Returns { transitions: [...], issueFields } where each transition is
 *   { id, name, toStatus, toCategory, fields, hints, checks }
 *   fields  describeScreenFields(...)
 *   hints   the workflow admins' messages for this transition
 *   checks  { photos?: { have, need, arrived }, forms?: { items, add } }
 *           items  forms on the issue that must be submitted
 *                  [{ id, name, submitted }]
 *           add    form templates to attach first [{ templateId, name }]
 */
export async function loadTransitionScreens(session, issueKey, { hiddenIds = new Set(), spaces } = {}) {
  const transitions = (await getTransitions(session, issueKey)).filter(
    (transition) => !hiddenIds.has(String(transition.id))
  );

  // One issue read covers every screen's current values.
  const screenIds = new Set(['project', 'issuetype', 'assignee', 'attachment']);
  for (const transition of transitions) for (const id of Object.keys(transition.fields)) screenIds.add(id);
  const firstFields = await getIssueFields(session, issueKey, [...screenIds]);

  const projectId = firstFields.project?.id ? String(firstFields.project.id) : null;
  const space = visitSpaceFor(projectId, visitSpacesFrom(spaces));
  let issueFields = firstFields;
  if (space && !(space.fields.tripEndedAt in issueFields)) {
    // Ask for the arrival time too (needed to count on-site photos).
    issueFields = { ...firstFields, ...(await getIssueFields(session, issueKey, [space.fields.tripEndedAt])) };
  }

  const rules = await getTransitionRules(projectId, firstFields.issuetype?.id);

  const stageOf = (transition) => (space && transition.toStatusId ? space.stages[transition.toStatusId] : null) ?? null;
  const needsProof = transitions.some((transition) => stageOf(transition) === 'complete');
  const needsForms = needsProof || transitions.some((transition) => rules[transition.id]?.formsSubmitted);

  const [forms, savedSettings] = await Promise.all([
    needsForms ? listIssueForms(session, issueKey) : [],
    needsProof ? kvs.get(visitSettingsKey(projectId)) : null
  ]);
  const settings = needsProof ? effectiveSettings(space.settings, savedSettings) : null;

  // The checklist template, when a Complete visit needs it and it isn't
  // attached yet.
  let checklistTemplate = null;
  if (needsProof && !forms.some((form) => tidy(form.name) === tidy(space.checklistForm))) {
    const templates = await listProjectFormTemplates(session, projectId);
    const template = templates.find((entry) => tidy(entry.name) === tidy(space.checklistForm));
    if (template?.id) checklistTemplate = { templateId: String(template.id), name: template.name };
  }

  const formItems = forms.map((form) => ({ id: String(form.id), name: form.name || 'Form', submitted: isSubmitted(form) }));

  return {
    issueFields,
    projectId,
    transitions: transitions.map((transition) => {
      const rule = rules[transition.id] || { requiredFields: [], formsSubmitted: false, messages: [] };
      const checks = {};

      if (stageOf(transition) === 'complete') {
        const proof = proofStatus({
          fields: issueFields,
          forms: forms.map((form) => ({ name: form.name, submitted: isSubmitted(form) })),
          settings,
          space
        });
        checks.photos = { have: proof.photoCount, need: proof.photosNeeded, arrived: proof.arrivedAt !== null };
        checks.forms = {
          items: formItems,
          add: checklistTemplate ? [checklistTemplate] : [],
          // Named here so the page can say what is missing even if the
          // template could not be found.
          required: [space.checklistForm]
        };
      } else if (rule.formsSubmitted) {
        checks.forms = { items: formItems, add: [], required: [] };
      }

      return {
        id: String(transition.id),
        name: transition.name,
        toStatus: transition.toStatus,
        toCategory: transition.toCategory,
        fields: describeScreenFields(transition.fields, rule.requiredFields, issueFields),
        hints: rule.messages,
        checks
      };
    })
  };
}
