// How urgent a Jira priority or a JSM "Urgency" value is, as a rank where
// 0 is the most urgent. Pure functions, no Forge imports, so they can be
// unit tested.
//
// Names are compared case-insensitively. A name we do not recognise (for
// example a priority scheme with custom names) is treated as "Medium", so it
// neither jumps the queue nor gets buried.

const PRIORITY_RANK = {
  emergency: 0,
  blocker: 1,
  critical: 1,
  highest: 1,
  high: 2,
  medium: 3,
  low: 4,
  lowest: 5
};

const URGENCY_RANK = {
  critical: 0,
  urgent: 0,
  emergency: 0,
  high: 1,
  medium: 2,
  moderate: 2,
  low: 3,
  minor: 3
};

const MEDIUM_PRIORITY = PRIORITY_RANK.medium;
const MEDIUM_URGENCY = URGENCY_RANK.medium;

// A request with no urgency set sorts after every request that has one.
const URGENCY_NOT_SET = 4;

/** Rank of a Jira priority name: 0 (Emergency) to 5 (Lowest). */
export function priorityRank(name) {
  return PRIORITY_RANK[String(name || '').trim().toLowerCase()] ?? MEDIUM_PRIORITY;
}

/** Rank of an Urgency value: 0 (Critical) to 3 (Low), 4 when not set. */
export function urgencyRank(value) {
  if (!value) return URGENCY_NOT_SET;
  return URGENCY_RANK[String(value).trim().toLowerCase()] ?? MEDIUM_URGENCY;
}
