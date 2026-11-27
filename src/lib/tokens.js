// Session tokens for the technician web app.
//
// The token is the only thing that proves "this browser tab belongs to this
// Jira user", because Forge web triggers are public and carry no user
// information. We therefore:
//   - make it long and random (32 bytes, ~256 bits),
//   - store only its SHA-256 hash, so reading storage does not reveal tokens,
//   - give it a short lifetime (see SESSION_TTL_HOURS in sessions.js).

import { createHash, randomBytes } from 'crypto';

/** Create a new random token, safe to put in a URL. */
export function createToken() {
  return randomBytes(32).toString('base64url');
}

/** Hash a token for storage and lookup. */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
