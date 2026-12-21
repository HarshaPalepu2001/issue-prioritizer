// Finding a space in this site's settings. The spaces themselves are not in
// the code: Set up writes them to app storage (src/settings.js), and every
// entry point reads them once per call and passes them down (`spaces`, an
// object keyed by Jira project id: ids survive a key rename, keys don't).
// mgtechdemo's two spaces are in config/sites/mgtechdemo.json.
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
//     minSitePrecision  least precise Site Coordinates pin End trip holds
//                    to the 50 m rule: 'exact' (the building) by default.
//                    A less exact pin is still written, marked, and its End
//                    trip has no distance check (Harsha, 21 Dec)
//     settings       threshold overrides (see DEFAULT_VISIT_SETTINGS)
//     regions        Visit Region: its field, and a centre per option name.
//                    The manager page places a waiting visit in the region
//                    of the nearest centre, shows regions as tabs and fills
//                    Visit Region on Assign (lib/dispatch-grid.js)
//
// No Forge imports: unit tested with plain Node.

/** The space for a project id, or null when it isn't configured. */
export function spaceById(projectId, spaces) {
  return spaces?.[String(projectId)] ?? null;
}

/** The space for a project key, or null. O(spaces); spaces are few. */
export function spaceByKey(projectKey, spaces) {
  return Object.values(spaces || {}).find((space) => space.key === projectKey) ?? null;
}

/** Every configured space, in a stable order. */
export function allSpaces(spaces) {
  return Object.values(spaces || {});
}

/** Geocode precision, most to least precise. */
const PRECISION_RANK = { exact: 3, street: 2, area: 1 };

/** True when a geocode of `precision` is good enough for `minimum`. */
export function precisionAtLeast(precision, minimum) {
  return (PRECISION_RANK[precision] ?? 0) >= (PRECISION_RANK[minimum] ?? PRECISION_RANK.exact);
}
