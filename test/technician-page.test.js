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

test('Distance has a Best trip / Round trip toggle and the round trip can save any location', () => {
  // The picker lists Distance (and the ticket orders from the server); under
  // Distance a toggle picks Best trip or Round trip.
  assert.match(TECHNICIAN_PAGE_HTML, /<option value="distance">Distance<\/option>/);
  assert.match(TECHNICIAN_PAGE_HTML, /id="tripMode" class="segmented hidden" role="radiogroup"/);
  assert.match(TECHNICIAN_PAGE_HTML, /name: 'tripMode'/);
  assert.ok(!/Best route/.test(TECHNICIAN_PAGE_HTML));
  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /optgroup/);
  // Round trip: the line under the picker and its sheet, which saves places
  // and the base through their own API routes.
  assert.match(TECHNICIAN_PAGE_HTML, /id="tripLine"/);
  assert.match(TECHNICIAN_PAGE_HTML, /'\/api\/places'/);
  // Any location, named by the technician, saved where they stand.
  assert.match(TECHNICIAN_PAGE_HTML, /'Save this location'/);
  assert.match(TECHNICIAN_PAGE_HTML, /'Name this location'/);
  // Saving needs no round trip: Save location in the top bar, any order.
  assert.match(TECHNICIAN_PAGE_HTML, /<button id="savePlace" class="btn subtle hidden" type="button">Save location<\/button>/);
  assert.match(TECHNICIAN_PAGE_HTML, /addEventListener\('click', openSavePlaceSheet\)/);
  // Remove asks once: a saved location comes back only by standing there.
  assert.match(TECHNICIAN_PAGE_HTML, /'To get it back, save it again while you are there\.'/);
  assert.match(TECHNICIAN_PAGE_HTML, /textContent: 'Keep'/);
  // A round trip pick stays until changed; nothing on the page says "today only".
  assert.match(TECHNICIAN_PAGE_HTML, /Your pick stays until you change it\./);
  assert.match(TECHNICIAN_PAGE_HTML, /'Current location'/);
  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /today only|Where I am now|Where I start from/i);
  // One tap plans it: no separate Plan button after choosing.
  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /Plan round trip|roundTripBase/);
  assert.match(TECHNICIAN_PAGE_HTML, /'\/api\/round-trip'/);
  // A started trip says why it leads the list.
  assert.match(TECHNICIAN_PAGE_HTML, /On your way since /);
  // The page is a String.raw template: no backticks or "${" inside it.
  const body = TECHNICIAN_PAGE_HTML.slice(1, -1);
  assert.ok(!body.includes('`') && !body.includes('${'));
});

test('start and end day copy reflects Decision 8 (live location only during a trip)', () => {
  const startBox = /<div id="startBox"[\s\S]*?<\/div>/.exec(TECHNICIAN_PAGE_HTML);
  assert.ok(startBox, '#startBox exists');
  assert.match(startBox[0], /Marks you on duty for today\. Live location is shared only during a trip\./);

  const endBox = /<div id="endBox"[\s\S]*?<\/div>/.exec(TECHNICIAN_PAGE_HTML);
  assert.ok(endBox, '#endBox exists');
  assert.match(endBox[0], /Marks you off duty for the day\./);

  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /Shares your location while this page is open/);
  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /Ending the day stops sharing your location/);
});
