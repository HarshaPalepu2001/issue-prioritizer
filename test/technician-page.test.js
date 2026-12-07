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

test('job details show the pin as its coordinates, never the map service\'s place name', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(TECHNICIAN_PAGE_HTML)[1];
  const pinned = /fact\('Pinned at'[\s\S]*?\]\)\);/.exec(script);
  assert.ok(pinned, 'details sheet has a Pinned at row');
  assert.match(pinned[0], /coordinatesText\(job\)/);
  assert.doesNotMatch(pinned[0], /formattedAddress/);

  // The helpers, run as the page runs them.
  const helpers = new Function(`${/function coordinatesText[\s\S]*?\n  }/.exec(script)[0]}
    ${/function pinUrl[\s\S]*?\n  }/.exec(script)[0]}
    return { coordinatesText, pinUrl };`)();
  const job = { latitude: 12.959086, longitude: 77.651999 };
  assert.equal(helpers.coordinatesText(job), '12.959086, 77.651999');
  assert.equal(helpers.coordinatesText({ latitude: 12.95, longitude: 77.6 }), '12.950000, 77.600000');
  assert.equal(helpers.pinUrl(job), 'https://www.google.com/maps/search/?api=1&query=12.959086%2C77.651999');
});
