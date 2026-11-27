import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TECHNICIAN_PAGE_HTML } from '../src/technician-page.js';

test('technician page script is valid JavaScript and never uses innerHTML', () => {
  const match = /<script>([\s\S]*?)<\/script>/.exec(TECHNICIAN_PAGE_HTML);
  assert.ok(match, 'page has an inline script');

  // Throws a SyntaxError if the template literal mangled the script.
  assert.doesNotThrow(() => new Function(match[1]));
  assert.ok(!/innerHTML/.test(match[1]));
});
