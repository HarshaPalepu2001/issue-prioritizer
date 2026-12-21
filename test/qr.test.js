import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQr, qrSvgData } from '../static/hello-world/src/qr.js';

test('encodeQr rejects empty or oversized input', () => {
  assert.equal(encodeQr(''), null);
  assert.equal(encodeQr(null), null);
  assert.equal(encodeQr(123), null);
  assert.equal(encodeQr('x'.repeat(700)), null);
});

test('encodeQr places 7x7 finders and dark module on technician URLs', () => {
  const url = 'https://0f35827a-244b-4fd9-986f-9c8789200982.hello.atlassian-dev.net/x1/1076DzJc7eJyBq_Rr8-_afvtprU';
  const matrix = encodeQr(url);
  assert.ok(matrix);
  const n = matrix.length;
  assert.equal(n, 41); // 99 bytes -> Version 6 ECC-M (41x41)
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[3][3], true);
  assert.equal(matrix[1][1], false);
  assert.equal(matrix[0][n - 1], true);
  assert.equal(matrix[n - 1][0], true);
  assert.equal(matrix[n - 8][8], true); // Always-dark module
});

test('qrSvgData includes quiet-zone viewBox and valid SVG path', () => {
  const svg = qrSvgData('https://example.hello.atlassian.net/x1/abc');
  assert.ok(svg);
  assert.equal(svg.size, svg.modules + 8);
  assert.match(svg.path, /^M\d+,\d+h1v1h-1z/);
});
