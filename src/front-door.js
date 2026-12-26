// The front door's Forge side (rules in src/lib/front-door.js).
//
//   publishTechnicianLink(spaces)  this installation writes its technician link
//                                  on each of its Field Trip spaces, as the app
//                                  (project property; one PUT per space, the
//                                  same value each time, so it is always true).
//   shareUrl()                     the link to hand technicians, the same for
//                                  every site: TECHNICIAN_APP_URL (config.js).

import api, { route } from '@forge/api';
import { getAppUrl } from './atlassian-auth.js';
import { TECHNICIAN_APP_URL } from './config.js';
import { LINK_PROPERTY, linkValue } from './lib/front-door.js';

/**
 * Write this installation's link on each space (keys of `spaces`: project
 * ids). Called when an admin opens Set up and when Set up saves a space, so a
 * site is findable by the door from then on. Never throws: a failure is
 * logged and the next Set up visit writes again.
 */
export async function publishTechnicianLink(spaces) {
  const ids = Object.keys(spaces || {});
  if (!ids.length) return;
  try {
    const body = JSON.stringify(linkValue(await getAppUrl()));
    const answers = await Promise.all(ids.map((id) =>
      api.asApp().requestJira(route`/rest/api/3/project/${id}/properties/${LINK_PROPERTY}`, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body
      })));
    const failed = answers.map((answer, index) => (answer.ok ? null : `${ids[index]}: ${answer.status}`)).filter(Boolean);
    if (failed.length) console.warn(`Front door: the technician link was not written on ${failed.join(', ')}.`);
  } catch (error) {
    console.warn('Front door: writing the technician link failed:', error.message);
  }
}

/** The single technician link shown and shared across every site and install. */
export async function shareUrl() {
  return TECHNICIAN_APP_URL;
}
