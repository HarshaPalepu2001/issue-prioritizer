import { kvs } from '@forge/kvs';
import { createMobileAuth } from './lib/mobile-auth.js';
import { createToken } from './lib/tokens.js';

export const mobileAuth = createMobileAuth({
  now: Date.now, token: createToken,
  // The record contains a bearer token, so use secret storage. Expiry is
  // checked explicitly; successful exchanges delete it immediately.
  save: (key, value) => kvs.setSecret(`mobileauth:${key}`, value),
  read: (key) => kvs.getSecret(`mobileauth:${key}`),
  remove: (key) => kvs.deleteSecret(`mobileauth:${key}`),
  async lock(key) {
    try { await kvs.set(`mobileauthlock:${key}`, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 60, unit: 'SECONDS' } }); return true; }
    catch (error) { if (error?.responseDetails?.status === 409 || /exist|conflict/i.test(error?.code || '')) return false; throw error; }
  },
  unlock: (key) => kvs.delete(`mobileauthlock:${key}`)
});
