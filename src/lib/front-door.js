// The front door (pure, no Forge imports).
//
// One fixed technician link for every site (Harsha, 20 Dec: "we will go with
// option A only"). A technician link only works for the site its own
// installation is on: sign-in takes the site from the installation, and the
// app's settings and writes belong to it. So the door does not do the work;
// it sends each technician to their own site's link:
//
//   1. Every installation publishes its technician link as a project property
//      (LINK_PROPERTY) on each of its Field Trip spaces.
//   2. The door (<any installation's link>/go; the one handed out is
//      FRONT_DOOR_URL) signs the technician in with Atlassian, asks each of
//      their sites, with their own token, for the spaces that carry the
//      property (one project search per site), and forwards them.
//
// Jira's own permissions decide what the door sees: only spaces the
// technician may browse. A link is followed only when it is this app's own
// web trigger link (same app id, Atlassian web trigger host), so a property
// someone else wrote can never send a technician elsewhere.

export const LINK_PROPERTY = 'fieldtrip.technicianLink';
export const LINK_VERSION = 1;
export const LINK_QUERY = `[${LINK_PROPERTY}].v=${LINK_VERSION}`;

// Spaces per page of a site's project search. Every page is read, and every
// site the technician granted is asked: none is dropped (Harsha, 20 Dec, on
// many sites and spaces).
export const PAGE_SIZE = 50;

const TRIGGER_HOST = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.hello\.atlassian(-dev)?\.net$/;
const TRIGGER_PATH = /^\/x1\/[A-Za-z0-9_-]{8,200}$/;

/** The app id of a web trigger URL (its host's first label), or null. */
export function appIdOf(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    return TRIGGER_HOST.exec(parsed.hostname)?.[1] || null;
  } catch {
    return null;
  }
}

/**
 * Whether `url` is a technician link of app `appId`: https, the app's web
 * trigger host (production or development), /x1/<token>, nothing else.
 */
export function isTechnicianLink(url, appId) {
  if (typeof url !== 'string' || !appId || url.length > 300) return false;
  try {
    const parsed = new URL(url);
    return appIdOf(url) === appId && TRIGGER_PATH.test(parsed.pathname) &&
      !parsed.search && !parsed.hash && !parsed.username && !parsed.password && !parsed.port;
  } catch {
    return false;
  }
}

/** The property value an installation writes on each of its spaces. */
export const linkValue = (url) => ({ v: LINK_VERSION, url });

/** One page of the project search (with the technician's token) for the spaces that carry a link. */
export function linkSearchPath(startAt = 0) {
  const params = new URLSearchParams({
    properties: LINK_PROPERTY,
    propertyQuery: LINK_QUERY,
    startAt: String(startAt),
    maxResults: String(PAGE_SIZE)
  });
  return `/rest/api/3/project/search?${params}`;
}

/**
 * Where the next page of a project search starts, or null when this page
 * was the last (Jira's isLast, or an empty page, so a bad answer cannot loop).
 */
export function nextPageStart(body, startAt) {
  const values = Array.isArray(body?.values) ? body.values : [];
  if (body?.isLast !== false || !values.length) return null;
  return startAt + values.length;
}

/**
 * The links one site's project search answered: [{ link, spaces: [name] }],
 * one per distinct link (a site may run a development and a production
 * installation), each link valid for `appId`. Anything else is dropped.
 */
export function linksFromSearch(body, appId) {
  const byLink = new Map();
  for (const project of Array.isArray(body?.values) ? body.values : []) {
    const value = project?.properties?.[LINK_PROPERTY];
    if (value?.v !== LINK_VERSION || !isTechnicianLink(value.url, appId)) continue;
    if (!byLink.has(value.url)) byLink.set(value.url, []);
    if (typeof project.name === 'string') byLink.get(value.url).push(project.name);
  }
  return [...byLink].map(([link, spaces]) => ({ link, spaces }));
}

/**
 * The one link a site's card opens when the site has several (a development
 * and a production installation, or one left by an installation since
 * removed): the door's own link (`own`) if it is one of them, else the link
 * with the most spaces, a tie going to the first link in text order. No call:
 * a link is not asked whether it still answers.
 */
export function siteLink(entries, own = null) {
  const mine = own && entries.find((entry) => entry.link === own);
  if (mine) return mine;
  return [...entries].sort((a, b) => b.spaces.length - a.spaces.length || (a.link < b.link ? -1 : a.link > b.link ? 1 : 0))[0];
}

/**
 * Where the door can send this technician: [{ site, siteUrl, link, spaces }],
 * one per site (Harsha, 21 Dec: "it should be per site"), from Atlassian's
 * accessible resources and each site's links (`linksBySite`: cloud id →
 * linksFromSearch answer; `own`: the door's own link). `spaces` are only those
 * the chosen link opens. Sites without a link are left out.
 */
export function doorChoices(resources, linksBySite, own = null) {
  const choices = [];
  for (const resource of jiraSites(resources)) {
    const entries = linksBySite.get(resource.id) || [];
    if (!entries.length) continue;
    const { link, spaces } = siteLink(entries, own);
    choices.push({ site: String(resource.name || resource.url), siteUrl: String(resource.url || ''), link, spaces });
  }
  return choices;
}

/** The Jira sites among Atlassian's accessible resources (every one the technician granted). */
export function jiraSites(resources) {
  return (Array.isArray(resources) ? resources : [])
    .filter((resource) => typeof resource?.id === 'string' && /^[0-9a-fA-F-]{8,}$/.test(resource.id) &&
      (resource.scopes || []).includes('read:jira-work'));
}

/** The choices as the door page reads them from the URL fragment (short keys). */
export function encodeChoices(choices) {
  const short = choices.map((choice) => ({ n: choice.site, u: choice.siteUrl, l: choice.link, s: choice.spaces.slice(0, 5) }));
  return Buffer.from(JSON.stringify(short), 'utf8').toString('base64url');
}

/**
 * The link to hand out (FRONT_DOOR_URL), or null when it is unset or not a
 * door of this app (`appId`): https web trigger link ending in /go.
 */
export function frontDoorUrl(value, appId) {
  if (typeof value !== 'string' || !value.endsWith('/go')) return null;
  return isTechnicianLink(value.slice(0, -'/go'.length), appId) ? value : null;
}
