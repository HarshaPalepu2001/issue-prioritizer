// The Field Visits space that Set up creates: what mgtechdemo's FV space is
// today, as data. Read from the live site on 14 Dec 2026 (field types and
// every option through the create and transition screens, statuses and their
// categories) and from docs/project/fv-handoff.md (workflow, screens).
//
// Template keys are the keys of a settings entry's `visit.fields`
// (src/spaces.js), plus the fields people fill in. entryFromRun
// (src/lib/setup-run.js) maps them to the new site's ids.
//
// No Forge imports.

const T = 'com.atlassian.jira.plugin.system.customfieldtypes:';

// type → Jira's custom field type and searcher (POST /rest/api/3/field).
export const FIELD_TYPES = {
  datetime: { type: `${T}datetime`, searcherKey: `${T}datetimerange` },
  date: { type: `${T}datepicker`, searcherKey: `${T}daterange` },
  user: { type: `${T}userpicker`, searcherKey: `${T}userpickergroupsearcher` },
  number: { type: `${T}float`, searcherKey: `${T}exactnumber` },
  text: { type: `${T}textfield`, searcherKey: `${T}textsearcher` },
  paragraph: { type: `${T}textarea`, searcherKey: `${T}textsearcher` },
  url: { type: `${T}url`, searcherKey: `${T}exacttextsearcher` },
  select: { type: `${T}select`, searcherKey: `${T}multiselectsearcher` },
  multiselect: { type: `${T}multiselect`, searcherKey: `${T}multiselectsearcher` }
};

/** The Visit Region of a visit in a space that has not split its area into regions. */
export const ALL_AREAS = 'All areas';

// Owned by people (they fill them in on the portal or a transition screen).
const PEOPLE_FIELDS = [
  { key: 'siteAddress', name: 'Site Address', type: 'paragraph', about: "The customer's address. Field Trip pins it on the map." },
  { key: 'visitType', name: 'Visit Type', type: 'select', options: ['Installation', 'Repair', 'Inspection', 'Preventive maintenance', 'Other'] },
  { key: 'visitRegion', name: 'Visit Region', type: 'select', options: [ALL_AREAS, 'North', 'South', 'East', 'West', 'Central'] },
  { key: 'preferredVisitDate', name: 'Preferred Visit Date', type: 'date' },
  { key: 'workSummary', name: 'Work Summary', type: 'paragraph', about: 'What the technician did on site.' },
  { key: 'customerSignOffName', name: 'Customer Sign-off Name', type: 'text' },
  { key: 'customerSignedOff', name: 'Customer Signed Off', type: 'select', options: ['Yes', 'No'] },
  { key: 'revisitRequired', name: 'Revisit Required', type: 'select', options: ['No', 'Yes'] },
  { key: 'feedbackCallDate', name: 'Feedback Call Date', type: 'datetime' },
  { key: 'feedbackCallOutcome', name: 'Feedback Call Outcome', type: 'select', options: ['Reached', 'Not reachable', 'Declined to give feedback'] },
  {
    key: 'customerRating',
    name: 'Customer Rating',
    type: 'select',
    options: ['5 - Very satisfied', '4 - Satisfied', '3 - Neutral', '2 - Dissatisfied', '1 - Very dissatisfied']
  },
  { key: 'customerFeedback', name: 'Customer Feedback', type: 'paragraph' },
  { key: 'cancellationReason', name: 'Cancellation Reason', type: 'paragraph' }
];

// Written only by Field Trip (facts, never predictions).
const APP_FIELDS = [
  { key: 'siteCoordinates', name: 'Site Coordinates', type: 'text', about: 'Where Site Address is, "lat, lng".' },
  { key: 'technicianAssignedAt', name: 'Technician Assigned At', type: 'datetime' },
  { key: 'dispatchedBy', name: 'Dispatched By', type: 'user' },
  { key: 'fieldTechnician', name: 'Field Technician', type: 'user' },
  { key: 'tripStartedAt', name: 'Trip Started At', type: 'datetime' },
  { key: 'tripStartCoordinates', name: 'Trip Start Coordinates', type: 'text' },
  { key: 'tripStartMap', name: 'Trip Start Map', type: 'url' },
  { key: 'dispatchTime', name: 'Dispatch Time (min)', type: 'number', about: 'Created to Trip Started At, whole minutes.' },
  { key: 'tripStartGpsAccuracy', name: 'Trip Start GPS Accuracy (m)', type: 'number' },
  { key: 'travelDistance', name: 'Travel Distance (km)', type: 'number', about: 'Road distance from the trip start to Site Coordinates.' },
  { key: 'tripEndedAt', name: 'Trip Ended At', type: 'datetime' },
  { key: 'tripEndCoordinates', name: 'Trip End Coordinates', type: 'text' },
  { key: 'tripEndGpsAccuracy', name: 'Trip End GPS Accuracy (m)', type: 'number' },
  { key: 'tripEndMap', name: 'Trip End Map', type: 'url' },
  { key: 'arrivalDistance', name: 'Arrival Distance From Customer (m)', type: 'number' },
  { key: 'travelTime', name: 'Travel Time (min)', type: 'number', about: 'Trip Started At to Trip Ended At, whole minutes.' },
  { key: 'visitCompletedAt', name: 'Visit Completed At', type: 'datetime' },
  { key: 'completedBy', name: 'Completed By', type: 'user' },
  { key: 'onSiteTime', name: 'On-site Time (min)', type: 'number' },
  { key: 'proofSubmittedAt', name: 'Proof Submitted At', type: 'datetime' },
  { key: 'visitClosedAt', name: 'Visit Closed At', type: 'datetime' },
  { key: 'feedbackLoggedBy', name: 'Feedback Logged By', type: 'user' },
  {
    key: 'auditFlags',
    name: 'Audit Flags',
    type: 'multiselect',
    options: [
      'Trip data edited outside app',
      'Technician changed mid-visit',
      'End trip tried beyond 50 m of customer',
      'Implausible travel speed',
      'Proof submitted late or missing',
      'Low GPS accuracy at End trip',
      // On mgtechdemo's Audit Flags from the start (fv-handoff.md, Module 4); read 15 Dec.
      'Customer did not sign off',
      'Revisit required',
      'Low customer rating',
      'Customer not reachable for feedback'
    ]
  },
  { key: 'auditNotes', name: 'Audit Notes', type: 'paragraph' }
];

export const TEMPLATE_FIELDS = [...PEOPLE_FIELDS, ...APP_FIELDS];

// Statuses are global in a company-managed space: same-named ones are reused.
export const TEMPLATE_STATUSES = [
  { key: 'open', name: 'Open', category: 'TODO' },
  { key: 'assigned', name: 'Assigned', category: 'IN_PROGRESS' },
  { key: 'enRoute', name: 'En Route', category: 'IN_PROGRESS' },
  { key: 'inProgress', name: 'In Progress', category: 'IN_PROGRESS' },
  { key: 'visitComplete', name: 'Visit Complete', category: 'IN_PROGRESS', about: 'Work done on site and customer signed off; awaiting feedback call.' },
  { key: 'closed', name: 'Closed', category: 'DONE' },
  { key: 'cancelled', name: 'Cancelled', category: 'DONE' }
];

export const TEMPLATE_RESOLUTIONS = [
  { key: 'completed', name: 'Completed' },
  { key: 'cancelled', name: 'Cancelled' }
];

// Screens. `tabs` lists field template keys or Jira system field ids.
// Create, Edit and the View screen's first tab list the same ten fields, in
// the order mgtechdemo's FV has them (screens 12947-12949, read 15 Dec).
// Edit and View add Site Coordinates: Jira edits only what is on the Edit
// screen, and typing the exact "lat, lng" is how a person fixes a pin (TT-5).
const DETAILS = ['summary', 'reporter', 'visitType', 'siteAddress', 'preferredVisitDate', 'priority', 'description', 'attachment', 'labels', 'visitRegion'];
export const TEMPLATE_SCREENS = [
  { key: 'create', name: 'Create visit', tabs: [{ name: 'Visit details', fields: DETAILS }] },
  { key: 'edit', name: 'Edit visit', tabs: [{ name: 'Visit details', fields: [...DETAILS, 'siteCoordinates'] }] },
  {
    key: 'view',
    name: 'View visit',
    tabs: [
      { name: 'Visit details', fields: [...DETAILS, 'siteCoordinates'] },
      {
        name: 'Visit timeline',
        fields: ['fieldTechnician', 'dispatchedBy', 'technicianAssignedAt', 'tripStartedAt', 'tripEndedAt', 'visitCompletedAt', 'completedBy',
          'proofSubmittedAt', 'visitClosedAt', 'feedbackLoggedBy', 'customerRating', 'customerFeedback', 'auditFlags', 'auditNotes']
      },
      {
        name: 'Trip audit',
        fields: ['tripStartCoordinates', 'tripStartMap', 'tripStartGpsAccuracy', 'dispatchTime', 'travelDistance', 'tripEndCoordinates',
          'tripEndMap', 'tripEndGpsAccuracy', 'arrivalDistance', 'travelTime', 'onSiteTime']
      },
      {
        name: 'Completion & feedback',
        fields: ['workSummary', 'customerSignOffName', 'customerSignedOff', 'revisitRequired', 'feedbackCallDate', 'feedbackCallOutcome', 'cancellationReason']
      }
    ]
  },
  { key: 'assign', name: 'Assign technician', tabs: [{ name: 'Assign', fields: ['assignee', 'visitRegion'] }] },
  { key: 'complete', name: 'Complete visit', tabs: [{ name: 'Complete', fields: ['workSummary', 'attachment', 'customerSignedOff', 'customerSignOffName', 'revisitRequired'] }] },
  { key: 'feedback', name: 'Log feedback and close', tabs: [{ name: 'Feedback', fields: ['feedbackCallDate', 'feedbackCallOutcome', 'customerRating', 'customerFeedback'] }] },
  { key: 'cancel', name: 'Cancel visit', tabs: [{ name: 'Cancel', fields: ['cancellationReason'] }] }
];

// The workflow, as live in "FV: Field Visit Workflow" (fv-handoff.md). The
// transition ids are kept: the app and its validator know them.
//   required   fields the transition refuses to run without (Jira's own check)
//   appCheck   "Field Trip visit check" (our validator) runs on it
//   forms      Jira's "Forms submitted" check
//   resolution set on the way in
//   stamp      a date field set to the transition's time by Jira
//   stampUser  user fields set to whoever ran the transition, by Jira
// Jira's own first transition into Open.
export const CREATE_TRANSITION = 'Create';

export const TEMPLATE_TRANSITIONS = [
  { id: '11', name: 'Assign technician', from: ['open'], to: 'assigned', screen: 'assign', required: ['assignee', 'visitRegion'], stampUser: ['dispatchedBy'] },
  { id: '71', name: 'Reassign technician', from: ['assigned'], to: 'assigned', screen: 'assign', required: ['assignee', 'visitRegion'], stampUser: ['dispatchedBy'] },
  { id: '21', name: 'Start trip', from: ['assigned'], to: 'enRoute', required: ['tripStartCoordinates', 'tripStartedAt'], appCheck: true },
  { id: '31', name: 'End trip', from: ['enRoute'], to: 'inProgress', required: ['tripEndCoordinates', 'tripEndedAt'], appCheck: true },
  {
    id: '41',
    name: 'Complete visit',
    from: ['inProgress'],
    to: 'visitComplete',
    screen: 'complete',
    required: ['workSummary', 'customerSignOffName', 'customerSignedOff', 'revisitRequired'],
    message: 'Fill in the work summary and customer sign-off before completing the visit.',
    forms: true,
    appCheck: true,
    stamp: 'visitCompletedAt',
    stampUser: ['completedBy']
  },
  {
    id: '51',
    name: 'Log feedback and close',
    from: ['visitComplete'],
    to: 'closed',
    screen: 'feedback',
    required: ['feedbackCallDate', 'feedbackCallOutcome'],
    appCheck: true,
    resolution: 'completed',
    stampUser: ['feedbackLoggedBy']
  },
  { id: '61', name: 'Cancel visit', from: ['open', 'assigned', 'enRoute'], to: 'cancelled', screen: 'cancel', required: ['cancellationReason'], resolution: 'cancelled' }
];

// From Start trip on, nobody but the app may change the assignee (7 Dec).
export const ASSIGNEE_LOCKED_STATUSES = ['enRoute', 'inProgress', 'visitComplete', 'closed', 'cancelled'];

// The checklist a technician submits before Complete visit: a Jira form,
// exactly as an admin built it in the form builder on mgtechdemo's FV
// (7 Dec), read once from Jira on 14 Dec. Set up sends this design to the
// Forms API (POST /forms/project/{id}/form), so every site gets the same
// native form, editable in space settings → Forms. Site ids (templateId,
// templateFormUuid) are left out: Jira gives the new form its own.
const question = (id) => ({
  type: 'extension',
  attrs: { extensionKey: 'question', extensionType: 'com.thinktilt.proforma', parameters: { id }, layout: 'default' }
});
const YES_NO = [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }];
const yesNo = (label) => ({ type: 'cs', label, validation: { rq: true }, choices: YES_NO });

export const CHECKLIST_FORM = {
  name: 'On-site completion checklist',
  design: {
    settings: { name: 'On-site completion checklist', submit: { lock: true, pdf: false }, primaryLocale: 'en-US' },
    layout: [{
      version: 1,
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'For field technicians to complete before completing a field visit. All questions are required except follow-up details.' }] },
        ...[1, 2, 4, 5, 6, 8, 10].map(question)
      ]
    }],
    conditions: {},
    sections: {},
    questions: {
      1: yesNo('Safety check done before starting work'),
      2: { type: 'ts', label: 'Fault diagnosed', validation: { rq: true } },
      4: { type: 'pg', label: 'Parts or materials used', description: 'Write None if none.', validation: { rq: true } },
      5: yesNo('Equipment tested and working after repair'),
      6: yesNo('Site cleaned and left safe'),
      8: yesNo('Customer shown the completed work'),
      10: { type: 'pg', label: 'Follow-up details', description: 'What the revisit needs, when Revisit Required is Yes on the Complete visit screen.', validation: { rq: false } }
    }
  }
};

// The space's SLAs, as on mgtechdemo FV (read 15 Dec from Jira's SLA
// settings page): no pauses; start and stop by template status key, or
// 'created' (Issue Created); goal in hours on the "Sample 9-5 Calendar",
// null for no target. Jira has no API to create an SLA, so Set up's Finish
// step lists these for the admin and checks them afterwards. FV's own "Time to
// resolution" is "Resolution time" here: Jira puts a "Time to resolution" in
// every new space, and Rovo skipped ours for it (Harsha, 24 Dec).
export const SLA_CALENDAR = 'Sample 9-5 Calendar';
export const TEMPLATE_SLAS = [
  { name: 'Time to dispatch', start: ['created'], stop: ['assigned', 'cancelled'], goalHours: 2 },
  { name: 'Time to start trip', start: ['assigned'], stop: ['enRoute', 'cancelled'], goalHours: 1 },
  { name: 'Time to arrive on site', start: ['created'], stop: ['inProgress', 'cancelled'], goalHours: 8 },
  { name: 'Resolution time', start: ['created'], stop: ['visitComplete', 'closed', 'cancelled'], goalHours: 16 },
  { name: 'Time to collect feedback', start: ['visitComplete'], stop: ['closed'], goalHours: 16 },
  { name: 'On-site time', start: ['inProgress'], stop: ['visitComplete', 'cancelled'], goalHours: null }
];

// What mgtechdemo FV's customer portal form asks (15 Dec 2026, read from
// GET /rest/servicedeskapi/servicedesk/601/requesttype/1303/field), after
// Summary, which Jira always asks. `key` is a template field; `id` a Jira
// system field. Jira's API cannot add fields to a request type's own form or
// put it in a portal group: Set up asks for these fields on a Jira form (the
// portalForm step, below), and Finish has the admin (or Rovo) do the group.
export const PORTAL_GROUP = 'General';
// The Rovo message asks for every one of these on the form, none skipped
// (Harsha, 21 Dec: "fields should be there at any cost"); Site Address above all,
// as the customer's location comes from it (20 Dec).
export const PORTAL_FORM = [
  { key: 'siteAddress', name: 'Site Address', required: true },
  { key: 'visitType', name: 'Visit Type', required: true },
  { key: 'preferredVisitDate', name: 'Preferred Visit Date', required: false },
  { id: 'description', name: 'Description', required: false },
  { id: 'attachment', name: 'Attachment', required: false }
];

// Set up asks for the PORTAL_FORM fields the request type does not ask for
// itself on one native Jira form, "Book a field visit", shown on the request
// type's portal. Each question is linked to its field (Forms API `jiraField`),
// so the customer's answer fills the field when the request is raised; a
// linked dropdown takes its choices from the field. Probed on mgtechdemo TT,
// 20 Dec: Site Address, Visit Type and Preferred Visit Date all filled at
// create, and Site Coordinates followed. Question types (Forms API): by the
// field's Jira type, the part of schema.custom after ':'. A linked question
// must match its field's type (Jira's form editor enforces it).
export const FORM_QUESTION_TYPES = { textarea: 'rt', textfield: 'ts', select: 'cd', datepicker: 'da' };
// Jira system fields: Description links like a paragraph; Jira forms link no
// question to Attachment, so its files stay on the form (Attachment question).
export const FORM_SYSTEM_QUESTIONS = { description: { type: 'rt', jiraField: 'description' }, attachment: { type: 'at' } };

// Jira's field type for an SLA (an SLA is a custom field of this type).
export const SLA_FIELD_TYPE = 'com.atlassian.servicedesk:sd-sla-field';

// Queues are not part of Set up (Harsha, 15 Dec: "Queues: ignored, as you
// said"); Jira has no API to create them.

// The work type FV's visits are, as it is on mgtechdemo (work type 10755): a
// space made by Set up gets its own work type scheme holding only this one,
// as FV's "FV: Field Visits Issue Type Scheme" does (Harsha, 17 Dec: "Yes, add it").
export const WORK_TYPE = {
  name: 'Field Visit',
  description: 'An on-site visit by a field technician, with audited trip start/end.'
};

export const REQUEST_TYPE = {
  name: 'Book a field visit',
  description: 'Ask for a technician to visit a site.',
  helpText: 'Give the full site address, with the building and PIN or postcode.'
};

// ── Space-keyed names ────────────────────────────────────────────────────
// Every Set up run sets `run.inputs.nameTag` to its space key (`KEY`), so
// every Jira object it creates (fields, statuses, resolutions, SLAs, work type,
// request type, forms, workflow transitions) carries the space key in front,
// alongside screens, schemes and workflows (`KEY: ...`). Transitions keep their
// ids (the app and its validator know them by id), only the names change. That keeps each space isolated on a
// shared or reused site. `BASE` stays only for older untagged runs.

const BASE = {
  TEMPLATE_FIELDS, TEMPLATE_STATUSES, TEMPLATE_RESOLUTIONS, TEMPLATE_SLAS, TEMPLATE_TRANSITIONS, CREATE_TRANSITION,
  PORTAL_FORM, REQUEST_TYPE, WORK_TYPE, CHECKLIST_FORM
};
const tagged = new Map();

export function templateFor(tag) {
  if (!tag) return BASE;
  if (tagged.has(tag)) return tagged.get(tag);
  const name = (text) => `${tag} ${text}`;
  const withName = (item) => ({ ...item, name: name(item.name) });
  const template = {
    TEMPLATE_FIELDS: TEMPLATE_FIELDS.map(withName),
    TEMPLATE_STATUSES: TEMPLATE_STATUSES.map(withName),
    TEMPLATE_RESOLUTIONS: TEMPLATE_RESOLUTIONS.map(withName),
    TEMPLATE_SLAS: TEMPLATE_SLAS.map(withName),
    TEMPLATE_TRANSITIONS: TEMPLATE_TRANSITIONS.map(withName),
    CREATE_TRANSITION: name(CREATE_TRANSITION),
    // A template field is renamed; a Jira system field (Description, Attachment) is not.
    PORTAL_FORM: PORTAL_FORM.map((field) => (field.key ? withName(field) : field)),
    REQUEST_TYPE: withName(REQUEST_TYPE),
    WORK_TYPE: withName(WORK_TYPE),
    CHECKLIST_FORM: {
      ...CHECKLIST_FORM,
      name: name(CHECKLIST_FORM.name),
      design: { ...CHECKLIST_FORM.design, settings: { ...CHECKLIST_FORM.design.settings, name: name(CHECKLIST_FORM.name) } }
    }
  };
  tagged.set(tag, template);
  return template;
}
