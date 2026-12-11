// The JSM spaces this app works with: the one place that knows project ids,
// field ids and status ids. Everything else (job list, event trigger,
// sign-in check, trip capture, workflow validator) reads from here, so a new
// space is one new entry, not a code change. The admin page will later
// produce entries of exactly this shape.
//
// Keyed by Jira project id: ids survive a project key rename, keys don't.
//
// Entry:
//   id, key        project id and key (the key is for JQL, logs and people)
//   addressField   where the customer's address is (required for a job)
//   urgencyField   JSM Urgency select, or null
//   slaFields      SLA fields shown to technicians, soonest-to-matter first
//   visit          null for a plain job space, or the field visit setup:
//     stages         target status id → stage the workflow validator checks
//     trips          the two trips the technician app captures: the status
//                    the visit must be in, the transition to run, the status
//                    it lands in
//     fields         visit field ids (written by the app, read by the rules)
//     reachedOption  "Feedback Call Outcome" option that needs a rating
//     auditFlagOptions  Audit Flags option names the app writes:
//                    lowEndAccuracy  End trip read worse than endMaxAccuracyM.
//                    Without it, such an End trip is refused (fail closed)
//     checklistForm  form that must be submitted before Complete visit
//     minSitePrecision  least precise geocode written as Site Coordinates:
//                    'exact' (the building) by default, because a street or
//                    area point cannot prove a 50 m arrival rule
//     settings       threshold overrides (see DEFAULT_VISIT_SETTINGS)
//     regions        Visit Region: its field, and a centre per option name.
//                    The manager page places a waiting visit in the region
//                    of the nearest centre, shows regions as tabs and fills
//                    Visit Region on Assign (lib/dispatch-grid.js)
//
// No Forge imports: unit tested with plain Node.

export const SPACES = {
  // Field Trip Test: the first, plain job space (team-managed).
  11920: {
    id: '11920',
    key: 'DIST',
    addressField: 'customfield_13631',
    urgencyField: 'customfield_10070',
    slaFields: [
      { id: 'customfield_10657', name: 'Time to done' },
      { id: 'customfield_10040', name: 'Time to first response' },
    ],
    visit: null,
  },

  // Field Visits: audited visits, workflow "FV: Field Visit Workflow".
  11924: {
    id: '11924',
    key: 'FV',
    addressField: 'customfield_13636', // Site Address
    urgencyField: null,
    slaFields: [
      { id: 'customfield_13668', name: 'Time to dispatch' },
      { id: 'customfield_13669', name: 'Time to start trip' },
      { id: 'customfield_13670', name: 'Time to arrive on site' },
      { id: 'customfield_10039', name: 'Time to resolution' },
      { id: 'customfield_13671', name: 'Time to collect feedback' },
    ],
    visit: {
      stages: {
        10893: 'start', //    Start trip (21)              Assigned → En Route
        10005: 'end', //      End trip (31)                En Route → In Progress
        10894: 'complete', // Complete visit (41)          In Progress → Visit Complete
        6: 'close', //        Log feedback and close (51)  Visit Complete → Closed
      },
      // Visit Complete: the technician's part is over (the feedback call and
      // close are the office's), so the job leaves their list and counts as
      // done for the day, though the request is still open in Jira.
      jobDoneStatuses: ['10894'],
      // Open, Assigned: the assignee may change until Start trip, and
      // Technician Assigned At follows every change (lib/assignment.js).
      assignableStatuses: ['1', '10842'],
      trips: {
        start: { fromStatus: '10842', transitionId: '21', toStatus: '10893' },
        end: { fromStatus: '10893', transitionId: '31', toStatus: '10005' },
      },
      fields: {
        siteCoordinates: 'customfield_13674',
        technicianAssignedAt: 'customfield_13677',
        dispatchedBy: 'customfield_13676',
        fieldTechnician: 'customfield_13675',
        tripStartedAt: 'customfield_13645',
        tripStartCoordinates: 'customfield_13672',
        tripStartMap: 'customfield_13646',
        tripStartGpsAccuracy: 'customfield_13644',
        dispatchTime: 'customfield_13652', // Created → En Route
        travelDistance: 'customfield_13654',
        tripEndedAt: 'customfield_13650',
        tripEndCoordinates: 'customfield_13673',
        tripEndGpsAccuracy: 'customfield_13649',
        tripEndMap: 'customfield_13651',
        arrivalDistance: 'customfield_13655',
        travelTime: 'customfield_13653',
        completedBy: 'customfield_13678',
        feedbackCallOutcome: 'customfield_13664',
        customerRating: 'customfield_13665',
        // Read only by the Rovo actions (src/rovo-actions.js) for the audit
        // trail and the period summary. Visit Completed At is stamped by the
        // workflow's own post function on Complete visit.
        visitCompletedAt: 'customfield_13658',
        proofSubmittedAt: 'customfield_13679',
        customerFeedback: 'customfield_13666',
        auditFlags: 'customfield_13682',
        auditNotes: 'customfield_13683',
      },
      reachedOption: { id: '19268', value: 'Reached' },
      auditFlagOptions: { lowEndAccuracy: 'Low GPS accuracy at End trip' },
      checklistForm: 'On-site completion checklist',
      minSitePrecision: 'exact',
      // PLACEHOLDERS: the real regions are an open decision (handoff), so
      // these follow the field's placeholder options, with rough Bengaluru
      // centres. Names must match the Visit Region options.
      regions: {
        field: 'customfield_13684',
        centres: [
          { name: 'North', latitude: 13.0358, longitude: 77.597 }, //    Hebbal
          { name: 'South', latitude: 12.9063, longitude: 77.5857 }, //   JP Nagar
          { name: 'East', latitude: 12.9698, longitude: 77.75 }, //      Whitefield
          { name: 'West', latitude: 12.9719, longitude: 77.53 }, //      Vijayanagar
          { name: 'Central', latitude: 12.9716, longitude: 77.5946 }, // MG Road
        ],
      },
      settings: {},
    },
  },
};

/** The space for a project id, or null when it isn't configured. */
export function spaceById(projectId, spaces = SPACES) {
  return spaces[String(projectId)] ?? null;
}

/** The space for a project key, or null. O(spaces); spaces are few. */
export function spaceByKey(projectKey, spaces = SPACES) {
  return Object.values(spaces).find((space) => space.key === projectKey) ?? null;
}

/** Every configured space, in a stable order. */
export function allSpaces(spaces = SPACES) {
  return Object.values(spaces);
}

/** Geocode precision, most to least precise. */
const PRECISION_RANK = { exact: 3, street: 2, area: 1 };

/** True when a geocode of `precision` is good enough for `minimum`. */
export function precisionAtLeast(precision, minimum) {
  return (PRECISION_RANK[precision] ?? 0) >= (PRECISION_RANK[minimum] ?? PRECISION_RANK.exact);
}
