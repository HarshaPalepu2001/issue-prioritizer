import { createHash } from 'node:crypto';
const SAFE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9_-]{43,100}$/;
const hash = (value) => createHash('sha256').update(value).digest('base64url');

// A short-lived exchange bridges external-browser OAuth back to the native
// app without putting a reusable bearer token in a callback URL.
export function createMobileAuth(deps) {
  return {
    async issue(sessionToken, challenge) {
      if (!SAFE.test(challenge || '')) throw new Error('Invalid mobile sign-in challenge.');
      const code = deps.token();
      await deps.save(hash(code), { sessionToken, challenge, expiresAt: deps.now() + 60000 });
      return `fieldtrip://signin?code=${code}`;
    },
    async exchange(code, verifier) {
      if (!SAFE.test(code || '') || !VERIFIER.test(verifier || '')) return null;
      const key = hash(code);
      if (!(await deps.lock(key))) return null;
      try {
        const pending = await deps.read(key);
        if (!pending || pending.expiresAt <= deps.now() || pending.challenge !== hash(verifier)) return null;
        await deps.remove(key);
        return pending.sessionToken;
      } finally { await deps.unlock(key); }
    }
  };
}
