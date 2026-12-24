// "Let Rovo decide" (docs/superpowers/specs/2026-12-09-rovo-decides-widget-design.md):
// the facts Field Trip hands the Dispatcher for one run, and the check of
// the picks it hands back. Rovo weighs; the app supplies every number and
// decides who may be picked at all.
//
// No Forge imports: unit tested with plain Node. No coordinates leave here.

import { PLAN_SETTINGS } from './dispatch-grid.js';
import { measuredByText, stateText } from './rovo-answers.js';

export const DECIDE_SETTINGS = { candidates: 15, visitsPerRun: 20, shownPerPage: 5, reasonMax: 120 };

/** buildPlan / roadPairs settings for a run: every candidate on the row, so all are measured by road. */
export const decidePlanSettings = { ...PLAN_SETTINGS, shown: DECIDE_SETTINGS.candidates, onRow: DECIDE_SETTINGS.candidates };

const minutesSince = (iso, now) => {
  const start = Date.parse(iso || '');
  return Number.isFinite(start) ? Math.round((now - start) / 60000) : null;
};

/**
 * The technicians Rovo may pick from: everyone given (on duty, fresh
 * position) except those on the way to a visit. Those on site stay in,
 * marked by their state.
 */
export function availablePool(technicians, states) {
  return (technicians || []).filter((tech) => states?.get(tech.accountId)?.kind !== 'road');
}

/**
 * Each technician's visit already waiting for them: the first of their
 * assigned, not-yet-started visits (the search reads oldest first). Only an
 * assignment counts; a visit the app merely suggested makes nobody busy.
 */
export function waitingForMap(assignedRows) {
  const map = new Map();
  for (const row of assignedRows || []) {
    const id = row?.assignee?.accountId;
    if (id && !map.has(id)) map.set(id, row.key);
  }
  return map;
}

/**
 * What Rovo weighs in one run, from a plan made with decidePlanSettings over
 * the available pool: the oldest unassigned visits (at most visitsPerRun),
 * each with its candidates, nearest first. `waitingFor` is waitingForMap
 * of the assigned visits. `more` counts visits left out,
 * plus any the search itself did not read. `openVisits` is
 * dispatch-grid openVisitCounts (null when not counted: each candidate's
 * count is then null, never a guess).
 */
export function briefAnswer({ space, plan, now = Date.now(), measuredAt = null, more = 0, waitingFor = new Map(), openVisits = null }) {
  const waiting = plan?.waiting || [];
  const shown = waiting.slice(0, DECIDE_SETTINGS.visitsPerRun);
  if (shown.some((row) => (row.options || []).slice(0, DECIDE_SETTINGS.candidates).some((option) => !option.byRoad))) {
    return { error: 'Ola Maps could not measure every candidate. Try Let Rovo decide again.' };
  }
  return {
    space: space?.key || null,
    measuredAt,
    visits: shown.map((row) => {
      const candidates = (row.options || []).slice(0, DECIDE_SETTINGS.candidates).map((option) => ({
        accountId: option.accountId,
        name: option.displayName,
        roadKm: option.km,
        roadMinutes: option.minutes,
        measuredBy: measuredByText(option),
        ...(option.fromApproximate ? { fromApproximate: true } : {}),
        now: stateText(option.state),
        alreadyWaitingForThem: waitingFor.get(option.accountId) || null,
        openVisits: openVisits ? openVisits.get(option.accountId) || 0 : null,
        isAssignee: Boolean(option.mine)
      }));
      return {
        key: row.key,
        summary: row.summary || null,
        region: row.region || null,
        waitingMinutes: minutesSince(row.created, now),
        slaClocks: (row.slas || []).map(({ name, state, dueAt }) => ({ name, state, dueAt: dueAt || null })),
        candidates,
        noneAvailable: candidates.length === 0,
        // Why nobody: 'location' (no site position), 'nobody', 'far', 'busy'.
        needs: row.needs || null,
        // Why its distances are to an approximate pin, or there are none.
        ...(row.pinNote ? { siteNote: row.pinNote.text } : {})
      };
    }),
    more: Math.max(0, waiting.length - shown.length) + (Number(more) || 0)
  };
}

/**
 * The Field Trip panel on one visit (src/dispatch.js loadVisitDispatch),
 * from a one-visit brief and its plan: the brief's facts, the visit's
 * assignee (for the Assign re-check) and `nearestFree`, the plan's pick for
 * this visit alone (the nearest free technician within reach; the manager
 * page's grid can differ, as it spreads technicians over every visit).
 * { mode: 'none' } when the plan has no row; a measuring error is passed on.
 */
export function visitDispatchAnswer({ space, brief, plan }) {
  if (brief?.error) return { mode: 'dispatch', space, error: brief.error };
  const visit = brief?.visits?.[0];
  const row = plan?.waiting?.[0];
  if (!visit || !row) return { mode: 'none' };
  return {
    mode: 'dispatch',
    space,
    measuredAt: brief.measuredAt || null,
    visit,
    assignee: row.assignee || null,
    nearestFree: row.suggested || null
  };
}

/** The visits a run covers, for the widget: [{ key, noneAvailable }]. */
export function runVisits(brief) {
  return (brief?.visits || []).map(({ key, noneAvailable }) => ({ key, noneAvailable: Boolean(noneAvailable) }));
}

const PICKS_FORMAT = 'Send picks as a JSON array: [{"accountId":"…","reason":"…"}], best first.';

/** Rovo's picks for one visit, from the action's text input. */
export function parsePicks(text) {
  let value;
  try {
    value = JSON.parse(String(text ?? ''));
  } catch {
    return { error: PICKS_FORMAT };
  }
  if (!Array.isArray(value)) return { error: PICKS_FORMAT };
  const picks = value
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.accountId === 'string')
    .map((entry) => ({ accountId: entry.accountId.trim(), reason: typeof entry.reason === 'string' ? entry.reason.trim() : '' }));
  if (!picks.length) return { error: `Send at least one pick. ${PICKS_FORMAT}` };
  return { picks };
}

/**
 * The picks the app accepts for `briefVisit`: only its candidates, each
 * once, in Rovo's order, at most `candidates`, reasons capped. The numbers
 * are the brief's, never Rovo's. `dropped` counts everything left out.
 */
export function acceptPicks(picks, briefVisit) {
  const byId = new Map((briefVisit?.candidates || []).map((candidate) => [candidate.accountId, candidate]));
  const seen = new Set();
  const accepted = [];
  for (const pick of picks || []) {
    const candidate = byId.get(pick.accountId);
    if (!candidate || seen.has(pick.accountId) || accepted.length >= DECIDE_SETTINGS.candidates) continue;
    seen.add(pick.accountId);
    accepted.push({ rank: accepted.length + 1, ...candidate, reason: String(pick.reason || '').slice(0, DECIDE_SETTINGS.reasonMax) });
  }
  return { accepted, dropped: (picks || []).length - accepted.length };
}
