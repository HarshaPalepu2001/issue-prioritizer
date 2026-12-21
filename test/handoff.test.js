// The front door's sealed sign-in (src/lib/handoff.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HANDOFF_SECONDS, openHandoff, sealHandoff } from '../src/lib/handoff.js';

const KEY = 'relay-key-shared-by-installations';
const A = 'https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/SiteAToken123';
const B = 'https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/SiteBToken456';
const TOKENS = { accessToken: 'access', refreshToken: 'refresh', expiresAt: 123 };
const NOW = 1_800_000_000_000;

test('a seal opens with the same key, at a link it names, before it expires', () => {
  const seal = sealHandoff({ tokens: TOKENS, links: [A, B], key: KEY, now: NOW });
  assert.match(seal, /^h1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!seal.includes('access') && !seal.includes('refresh'), 'the tokens are not readable in it');
  assert.deepEqual(openHandoff(seal, { key: KEY, link: A, now: NOW }), TOKENS);
  assert.deepEqual(openHandoff(seal, { key: KEY, link: B, now: NOW + HANDOFF_SECONDS * 1000 }), TOKENS, 'still good at the last moment');
});

test('a seal does not open: other key, other link, expired, from too far ahead, changed, or malformed', () => {
  const seal = sealHandoff({ tokens: TOKENS, links: [A], key: KEY, now: NOW });
  assert.equal(openHandoff(seal, { key: 'other', link: A, now: NOW }), null);
  assert.equal(openHandoff(seal, { key: KEY, link: B, now: NOW }), null);
  assert.equal(openHandoff(seal, { key: KEY, link: `${A}/`, now: NOW }), null);
  assert.equal(openHandoff(seal, { key: KEY, link: A, now: NOW + HANDOFF_SECONDS * 1000 + 1 }), null);
  assert.equal(openHandoff(seal, { key: KEY, link: A, now: NOW - 5 * 60000 }), null, 'a clock this far behind means a forged expiry');
  assert.ok(openHandoff(seal, { key: KEY, link: A, now: NOW - 30000 }), 'a little clock skew is fine');
  const [v, iv, body] = seal.split('.');
  const flipped = body.slice(0, 5) + (body[5] === 'A' ? 'B' : 'A') + body.slice(6);
  assert.equal(openHandoff(`${v}.${iv}.${flipped}`, { key: KEY, link: A, now: NOW }), null);
  for (const bad of ['', 'h1', 'h1.x.y', `h2.${iv}.${body}`, `${seal}.extra`, 'x'.repeat(50000), null, 42]) {
    assert.equal(openHandoff(bad, { key: KEY, link: A, now: NOW }), null, String(bad).slice(0, 20));
  }
  assert.equal(openHandoff(seal, { key: '', link: A, now: NOW }), null, 'no key, nothing opens');
});

test('no seal without a key, tokens or links', () => {
  assert.equal(sealHandoff({ tokens: TOKENS, links: [A], key: '' }), null);
  assert.equal(sealHandoff({ tokens: {}, links: [A], key: KEY }), null);
  assert.equal(sealHandoff({ tokens: TOKENS, links: [], key: KEY }), null);
});

test('a seal opens only in its one exact spelling, so a variant cannot dodge the used-once mark', () => {
  const seal = sealHandoff({ tokens: TOKENS, links: [A], key: KEY, now: NOW });
  const [version, iv, sealed] = seal.split('.');
  // Node's base64url decoder ignores padding and stray characters and takes
  // the standard alphabet too: each variant decodes to the same bytes.
  const variants = [
    `${version}.${iv}=.${sealed}`,
    `${version}.${iv}.${sealed}=`,
    `${version}.${iv.slice(0, 4)}!${iv.slice(4)}.${sealed}`,
    `${version}.${iv}.${sealed.slice(0, 8)} ${sealed.slice(8)}`,
    `${version}.${iv}.${sealed.replace(/-/g, '+').replace(/_/g, '/')}${/[-_]/.test(sealed) ? '' : '='}`
  ];
  for (const variant of variants) {
    assert.notEqual(variant, seal);
    assert.equal(openHandoff(variant, { key: KEY, link: A, now: NOW }), null, variant.slice(0, 40));
  }
  assert.deepEqual(openHandoff(seal, { key: KEY, link: A, now: NOW }), TOKENS);
});
