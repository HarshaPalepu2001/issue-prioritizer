// Site Address and Site Coordinates are fixed from Start trip on (the pin
// too since 21 Dec: "after start trip no more change even though the
// location is exact or approximate"). Harsha, 20 Dec, on the address: "every time
// address gets updated let's send that address to forge and forge should
// figure out pin, if found update else same path, once someone starts a
// trip from that moment that address is fixed, no edits."
//
// Only automatic pins follow Site Address before the trip. Jira's native
// editor can still submit edits after departure. The trip keeps a snapshot,
// and fieldToRestore puts both fields back without locking unrelated fields.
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
 * What to put back in a field fixed from Start trip on, or undefined when
 * nothing. Used for Site Address and Site Coordinates (Harsha, 21 Dec:
 * "after start trip no more change even though the location is exact or
 * approximate").
 *
 *   histories       the visit's Jira changelog histories (any order)
 *   fieldId         the field (Site Address, Site Coordinates)
 *   startStatusId   the space's trips.start.toStatus (En Route)
 *
 * Returns { value } with the field as it was when the visit first moved
 * into the start status (null when it had none) if it has changed since;
 * otherwise undefined: not started, never edited since, or already put back.
 */
export function fieldToRestore({ histories, fieldId, startStatusId }) {
  if (!fieldId || !startStatusId) return undefined;
  const ordered = oldestFirst(histories);
  const started = ordered.findIndex((history) => String(statusItem(history)?.to ?? '') === String(startStatusId));
  if (started < 0) return undefined;

  const edits = ordered.slice(started + 1).map((history) => itemFor(history, fieldId)).filter(Boolean);
  if (!edits.length) return undefined;

  const atStart = edits[0].fromString ?? null;
  const now = edits[edits.length - 1].toString ?? null;
  if (plain(now) === plain(atStart)) return undefined;
  return { value: atStart };
}

/** fieldToRestore for Site Address. */
export function addressToRestore({ histories, addressFieldId, startStatusId }) {
  return fieldToRestore({ histories, fieldId: addressFieldId, startStatusId });
}

/**
 * Whether a visit's Site Coordinates must stay as they are: at any status
 * where the technician can no longer be changed (Start trip and after), the
 * point the trip measures to does not move. The configured trip statuses
 * also protect spaces without an assignable status list.
 */
export function siteLocked(statusId, space) {
  if (statusId == null) return false;
  const tripStatuses = [space?.trips?.start?.toStatus, space?.trips?.end?.toStatus];
  if (tripStatuses.some(id => id != null && String(id) === String(statusId))) return true;
  const assignable = space?.assignableStatuses;
  if (!Array.isArray(assignable) || !assignable.length) return false;
  return !assignable.map(String).includes(String(statusId));
}

/**
 * Whether the pin of a visit under the two-map check may still be written:
 * it is known not to have started. Stricter than siteLocked: an unknown
 * status is a no, and a space without assignableStatuses is judged by its
 * trip statuses instead of being left open.
 */
export function pinIsOpen({ statusId, statusCategory, tripStartedAt, created }, space) {
  // A trip timestamp copied from another ticket predates this visit.
  if (Date.parse(tripStartedAt) < Date.parse(created)) tripStartedAt = null;
  return Boolean(space && statusId && !tripStartedAt && statusCategory !== 'done' && !siteLocked(statusId, space));
}

/** A later return to Assigned does not undo the first departure. */
export function hasDeparted(histories, space) {
  const start = space?.trips?.start?.toStatus;
  return Boolean(start) && histories.some(entry => String(statusItem(entry)?.to) === String(start));
}
