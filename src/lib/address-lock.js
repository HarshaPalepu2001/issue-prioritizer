// Site Address is fixed from Start trip on. Harsha, 20 Dec: "every time
// address gets updated let's send that address to forge and forge should
// figure out pin, if found update else same path, once someone starts a
// trip from that moment that address is fixed, no edits."
//
// Until Start trip every edit is located again (visit-jira.js
// syncSiteCoordinates). From the moment the visit first moved into its
// Start trip status (the space's trips.start.toStatus), the address is the
// one it had then. Jira cannot lock one field by status (its status
// properties lock the whole issue, which would also stop the checklist and
// photos), so, as with the assignee, the app puts the address back when
// someone changes it (addressToRestore), and Site Coordinates stay as they
// were (siteLocked).
//
// Everything is read from the ticket's history, never from when an event
// arrived, so running it twice gives the same answer, the app's own put-back
// asks for nothing more, and visits started before this rule are covered.
// Nothing space-specific: the field and status ids come from the space's
// settings, which Set up writes for every space it builds.
//
// Pure functions: no Forge imports, unit tested with Node.

const itemFor = (history, fieldId) => (history.items || []).find((item) => item.fieldId === fieldId);
const statusItem = (history) =>
  (history.items || []).find((item) => item.fieldId === 'status' || item.field === 'status');

/** Oldest first; Jira history ids grow with time, so they break ties. */
function oldestFirst(histories) {
  return [...(histories || [])].sort(
    (a, b) => Date.parse(a.created) - Date.parse(b.created) || Number(a.id) - Number(b.id)
  );
}

/** One way of writing an address: trimmed, spaces and line breaks as one space; empty is null. */
const plain = (text) => {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value || null;
};

/**
 * What to put back in the address field, or undefined when nothing.
 *
 *   histories       the visit's Jira changelog histories (any order)
 *   addressFieldId  the space's addressField (Site Address)
 *   startStatusId   the space's trips.start.toStatus (En Route)
 *
 * Returns { value } with the address as it was when the visit first moved
 * into the start status (null when it had none) if the address has changed
 * since; otherwise undefined: not started, never edited since, or already
 * put back.
 */
export function addressToRestore({ histories, addressFieldId, startStatusId }) {
  if (!addressFieldId || !startStatusId) return undefined;
  const ordered = oldestFirst(histories);
  const started = ordered.findIndex((history) => String(statusItem(history)?.to ?? '') === String(startStatusId));
  if (started < 0) return undefined;

  const edits = ordered.slice(started + 1).map((history) => itemFor(history, addressFieldId)).filter(Boolean);
  if (!edits.length) return undefined;

  const atStart = edits[0].fromString ?? null;
  const now = edits[edits.length - 1].toString ?? null;
  if (plain(now) === plain(atStart)) return undefined;
  return { value: atStart };
}

/**
 * Whether a visit's Site Coordinates must stay as they are: at any status
 * where the technician can no longer be changed (Start trip and after), the
 * point the trip measures to does not move. A space without
 * assignableStatuses keeps the old behaviour.
 */
export function siteLocked(statusId, space) {
  const assignable = space?.assignableStatuses;
  if (!Array.isArray(assignable) || !assignable.length || statusId === null || statusId === undefined) return false;
  return !assignable.map(String).includes(String(statusId));
}
