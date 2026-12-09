// The "Let Rovo decide" widget's row logic, kept apart from React so it is
// unit tested with plain Node (test/rovo-board.test.js).

/** Picks shown per page (Next 5). */
export const PAGE = 5;
/** Visits Rovo decides per run, oldest first (src/lib/rovo-decide.js DECIDE_SETTINGS.visitsPerRun). */
export const PER_RUN = 20;
/** A run this old that has not handed back a visit's picks is taken as over for that visit. */
export const STALE_MINUTES = 10;

/**
 * Assignment guard sent with every choice from the "Let Rovo decide" widget
 * (Rovo picks, App suggestion, and the nearby grid): re-check right before
 * assigning that the technician has not started a trip meanwhile.
 */
export const WIDGET_ASSIGN_OPTIONS = Object.freeze({ notOnTrip: true });

/**
 * What a visit's row shows for Rovo:
 *   'picks'       its picks have arrived
 *   'deciding'    Rovo is on it
 *   'none'        nobody Rovo may pick (everyone near is on the way)
 *   'outOfRun'    not one of the visits this run covers
 *   'notDecided'  the run went quiet without picks for it
 *   null          no run yet
 * `run.visits` is the run's brief ([{ key, noneAvailable }]) once Rovo has
 * read it; until then the oldest PER_RUN rows are taken as the run's.
 */
export function rowState({ key, index }, run, picks, now = Date.now()) {
  if (picks?.[key]) return 'picks';
  if (!run) return null;
  const stale = now - run.startedAt > STALE_MINUTES * 60000;
  if (run.visits) {
    const visit = run.visits.find((entry) => entry.key === key);
    if (!visit) return 'outOfRun';
    if (visit.noneAvailable) return 'none';
  } else if (index >= PER_RUN) {
    return 'outOfRun';
  }
  return stale ? 'notDecided' : 'deciding';
}

/** The page to show of `count` picks: `page` while it still exists, else the first. */
export function pageOf(page, count) {
  return page * PAGE < count ? page : 0;
}

/** Empty React state for `{ picks, revisions }` tracked per visit key. */
export function emptyPickState() {
  return { picks: {}, revisions: {} };
}

/** Extract numeric revision and timestamp ms from version metadata safely. */
function parseVersion(meta) {
  const raw = meta?.revision;
  const revision =
    typeof raw === 'number' && Number.isFinite(raw)
      ? raw
      : typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))
        ? Number(raw)
        : 0;
  const parsedAt = Date.parse(meta?.at || '');
  const atMs = Number.isFinite(parsedAt) ? parsedAt : 0;
  return {
    revision,
    atMs,
    at: Number.isFinite(parsedAt) && typeof meta?.at === 'string' ? meta.at : null
  };
}

/**
 * True when `incomingMeta` is strictly newer than `currentMeta`:
 * compares integer `revision` first, breaking ties with timestamp `at`.
 */
export function isNewerVersion(incomingMeta, currentMeta) {
  const next = parseVersion(incomingMeta);
  const current = parseVersion(currentMeta);
  if (next.revision !== current.revision) return next.revision > current.revision;
  return next.atMs > current.atMs;
}

/**
 * Merge one visit's picks into `{ picks, revisions }` only when the visit has
 * no local picks yet or the incoming version is strictly newer. Prevents both
 * stale local state and stale in-flight catch-up reads from overwriting newer picks.
 */
export function mergeVisitPicks(state, visitKey, incomingPicks, versionMeta) {
  const base = state || emptyPickState();
  if (!visitKey || !Array.isArray(incomingPicks)) return base;

  const picks = base.picks || {};
  const revisions = base.revisions || {};
  if (picks[visitKey] && !isNewerVersion(versionMeta, revisions[visitKey])) {
    return base;
  }

  const normalized = parseVersion(versionMeta);
  return {
    picks: { ...picks, [visitKey]: incomingPicks },
    revisions: { ...revisions, [visitKey]: { revision: normalized.revision, at: normalized.at } }
  };
}

/** Merge a full `getRovoRun` snapshot (`picks` + `revisions`) into widget state. */
export function mergeRunPicks(state, incomingPicksByVisit, incomingRevisionsByVisit) {
  let next = state || emptyPickState();
  if (!incomingPicksByVisit || typeof incomingPicksByVisit !== 'object') return next;

  for (const [visitKey, incomingPicks] of Object.entries(incomingPicksByVisit)) {
    next = mergeVisitPicks(next, visitKey, incomingPicks, incomingRevisionsByVisit?.[visitKey]);
  }
  return next;
}
