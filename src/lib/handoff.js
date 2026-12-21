// The front door's sign-in hand-off (pure, no Forge imports).
//
// One sign-in only (Harsha, 20 Dec: "we want only one sign in please").
// Atlassian shows its consent screen on every sign-in, so the site's link
// cannot sign in again silently after the door. Instead the door seals the
// Atlassian tokens it just got and the door page gives them to the site's
// link (POST /auth/handoff), which runs the normal sign-in checks and starts
// the session.
//
// The seal: AES-256-GCM with a key derived (HKDF-SHA256) from AUTH_RELAY_KEY,
// which every installation that uses the relay shares. It names the links it
// may be used at (the door's choices) and expires after HANDOFF_SECONDS. The
// site's link keeps a one-time mark, so a seal is used once there. The seal
// only ever travels in the URL fragment and a same-origin POST body, never
// in a query string or a log.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

export const HANDOFF_SECONDS = 120;
// Clocks of two Forge invocations may differ a little; never more than this.
const SKEW_SECONDS = 60;
const VERSION = 'h1';
// Atlassian access and refresh tokens are long JWTs; a seal is usually 5–10 KB.
const MAX_LENGTH = 40000;

function keyFrom(secret) {
  return Buffer.from(hkdfSync('sha256', Buffer.from(String(secret), 'utf8'), Buffer.alloc(0), 'fieldtrip handoff v1', 32));
}

/** A seal of `tokens` for `links`, or null without a key, tokens or links. */
export function sealHandoff({ tokens, links, key, now = Date.now() }) {
  if (!key || !tokens?.accessToken || !Array.isArray(links) || !links.length) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(key), iv);
  cipher.setAAD(Buffer.from(VERSION));
  const body = JSON.stringify({ l: links, x: now + HANDOFF_SECONDS * 1000, t: tokens });
  const sealed = Buffer.concat([cipher.update(body, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString('base64url')}.${sealed.toString('base64url')}`;
}

/**
 * The tokens in `seal` when it was made with `key`, has not expired, and
 * names `link`; otherwise null.
 */
export function openHandoff(seal, { key, link, now = Date.now() } = {}) {
  if (!key || typeof seal !== 'string' || seal.length > MAX_LENGTH || typeof link !== 'string') return null;
  const [version, ivText, sealedText, extra] = seal.split('.');
  if (version !== VERSION || !ivText || !sealedText || extra !== undefined) return null;

  let body;
  try {
    const iv = Buffer.from(ivText, 'base64url');
    const sealed = Buffer.from(sealedText, 'base64url');
    if (iv.length !== 12 || sealed.length < 17) return null;
    // One spelling per seal: the decoder ignores padding and stray characters,
    // so a variant would open too but hash to a new used-once mark.
    if (iv.toString('base64url') !== ivText || sealed.toString('base64url') !== sealedText) return null;
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(key), iv);
    decipher.setAAD(Buffer.from(VERSION));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
    body = JSON.parse(plain.toString('utf8'));
  } catch {
    return null;
  }

  if (!body || !Number.isFinite(body.x) || !Array.isArray(body.l) || typeof body.t?.accessToken !== 'string') return null;
  if (now > body.x || body.x - now > (HANDOFF_SECONDS + SKEW_SECONDS) * 1000) return null;
  if (!body.l.includes(link)) return null;
  return body.t;
}
