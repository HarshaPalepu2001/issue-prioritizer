// Pure setup guide builder for the Field Trip Setup Guide Rovo agent.
// Turns a setup run and its live readiness results into site-specific
// instructions and SLA rules using the space's real key and custom field ids.
// No Forge imports.

import { TEMPLATE_SLAS } from './fv-template.js';

const STATUS_NAMES = {
  created: 'Issue Created',
  open: 'Open',
  assigned: 'Assigned',
  enRoute: 'En Route',
  inProgress: 'In Progress',
  visitComplete: 'Visit Complete',
  closed: 'Closed',
  cancelled: 'Cancelled'
};

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** Exact SLA rule specs for any TEMPLATE_SLAS not yet found on the space. */
export function missingSlaSpecs(slaCustomFields = []) {
  const existingNames = slaCustomFields.map((field) => field.name);
  return TEMPLATE_SLAS
    .filter((sla) => !existingNames.some((name) => sameName(name, sla.name)))
    .map((sla) => ({
      name: sla.name,
      start: sla.start.map((key) => STATUS_NAMES[key] || key),
      pause: [],
      stop: sla.stop.map((key) => STATUS_NAMES[key] || key),
      goal: sla.goalHours === null ? 'No target' : `${sla.goalHours}h`
    }));
}

/**
 * Full setup guide payload returned by the get-setup-guide Rovo action.
 */
export function buildSetupGuide({ run, readiness, slaFields = [], syncedSlas = false }) {
  const key = run?.inputs?.key || 'FV';
  const name = run?.inputs?.name || 'Field Visits';
  const fields = run?.ids?.fields || {};
  const byId = Object.fromEntries((readiness || []).map((item) => [item.id, item]));

  const corePending = (readiness || []).filter((item) => !item.ok && !item.optional);
  const optionalItems = (readiness || []).filter((item) => item.optional);
  const allOptionalDone = optionalItems.every((item) => item.ok);

  const portalItem = byId.portal;
  const slasItem = byId.slas;

  const syncedSlasList = slaFields.map((field) => field.name);
  const slasToAdd = slasItem?.ok ? [] : missingSlaSpecs(slaFields);

  return {
    space: { key, name, projectId: run?.ids?.projectId || null },
    coreReady: corePending.length === 0,
    corePending: corePending.map(({ id, label, detail }) => ({ id, label, detail })),
    allOptionalDone,
    syncedSlaCount: slaFields.length,
    syncedSlas,
    portal: {
      done: Boolean(portalItem?.ok),
      detail: portalItem?.detail || null,
      settingsPath: `/jira/servicedesk/projects/${key}/settings/request-types`,
      requestTypeName: 'Book a field visit',
      requiredFields: [
        { name: 'Site Address', fieldId: fields.siteAddress?.id || null, required: true },
        { name: 'Visit Type', fieldId: fields.visitType?.id || null, required: true },
        { name: 'Preferred Visit Date', fieldId: fields.preferredVisitDate?.id || null, required: false },
        { name: 'Description', fieldId: 'description', required: false },
        { name: 'Attachment', fieldId: 'attachment', required: false }
      ],
      steps: [
        `Open Space settings → Request types (${key}).`,
        'Select "Book a field visit".',
        'Assign it to a Portal group (for example, General) so customers can see it on the portal.',
        `On Request form, keep Summary (required), add Site Address (${fields.siteAddress?.id || 'create if missing'}, required), Visit Type (${fields.visitType?.id || 'create if missing'}, required), Preferred Visit Date (${fields.preferredVisitDate?.id || 'create if missing'}, optional), Description (optional), and Attachment (optional), then click Save changes.`
      ]
    },
    slas: {
      done: Boolean(slasItem?.ok),
      detail: slasItem?.detail || null,
      settingsPath: `/jira/servicedesk/projects/${key}/settings/sla`,
      detectedExisting: syncedSlasList,
      toAdd: slasToAdd,
      note: 'Jira Cloud has no API to create SLAs automatically. Add each SLA under Space settings → SLAs (no pause conditions; Sample 9-5 Calendar or your working-hours calendar), then ask me to check again so Field Trip syncs them.'
    }
  };
}
