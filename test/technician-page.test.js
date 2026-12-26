import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TECHNICIAN_PAGE_HTML } from '../src/technician-page.js';
import { DIRECTIONS_URL_JS, MAX_DIRECTIONS_URL } from '../src/lib/directions.js';

// The very text the page runs (its Content-Security-Policy allows no file of its own).
const directionsUrl = new Function(`return (${DIRECTIONS_URL_JS})`)();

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

test('Start my day says it shares where you are once; live location only during a trip (Harsha, 27 Dec)', () => {
  const startBox = /<div id="startBox"[\s\S]*?<\/div>/.exec(TECHNICIAN_PAGE_HTML);
  assert.ok(startBox, '#startBox exists');
  assert.match(startBox[0], /Shares where you are now, to order your jobs and help dispatch\. After that, your location is shared only during a trip\./);

  const endBox = /<div id="endBox"[\s\S]*?<\/div>/.exec(TECHNICIAN_PAGE_HTML);
  assert.ok(endBox, '#endBox exists');
  assert.match(endBox[0], /Marks you off duty for the day\./);

  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /Shares your location while this page is open/);
  assert.doesNotMatch(TECHNICIAN_PAGE_HTML, /Ending the day stops sharing your location/);
});

// ── Directions for visits under the two-map check ─────────────────────────

const ADDRESSES = [
  'Sample Residency, 12 Example Road, Testpur 560999',
  'Flat #4 & 5, "Sample" C++ Park, 50% Gate?, a=b',
  "Shop 7, Demo's Arcade\nBehind Trial Hall\r\nTestpur 560999",
  'नमूना भवन, १२ उदाहरण मार्ग, परीक्षापुर',
  'Example House \u{1F3E0} / East\\West; lane:2'
];

test('the page runs the tested directions builder and has no other for these visits', () => {
  assert.ok(TECHNICIAN_PAGE_HTML.includes(`var directionsUrl = (${DIRECTIONS_URL_JS});`));
  assert.equal(TECHNICIAN_PAGE_HTML.split('google.com/maps/dir/').length - 1, 2, 'this one, and the older visits\' own');
  assert.doesNotMatch(DIRECTIONS_URL_JS, /`|\$\{/);
});

test('a directions link carries the whole address and nothing else', () => {
  for (const address of ADDRESSES) {
    const url = new URL(directionsUrl({ revision: '1-1', kind: 'address', value: address }));
    assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/');
    assert.deepEqual(url.searchParams.getAll('destination'), [address]);
    assert.equal(url.searchParams.get('travelmode'), 'driving');
    assert.equal(url.searchParams.get('api'), '1');
    assert.equal(url.searchParams.has('origin'), false);
    assert.deepEqual([[...url.searchParams.keys()].sort(), url.hash], [['api', 'destination', 'travelmode'], '']);
  }
  const manualTarget = { revision: '1-1', kind: 'manual', value: '12.500000, 77.500000' };
  assert.equal(new URL(directionsUrl(manualTarget)).searchParams.get('destination'), manualTarget.value);
});

test('a link of 2,048 characters is a link; of 2,049 it is none, never a shorter address', () => {
  const room = MAX_DIRECTIONS_URL - directionsUrl({ kind: 'address', value: 'a' }).length;
  assert.equal(MAX_DIRECTIONS_URL, 2048);
  assert.equal(directionsUrl({ kind: 'address', value: 'a'.repeat(room + 1) }).length, 2048);
  assert.equal(directionsUrl({ kind: 'address', value: 'a'.repeat(room + 2) }), null);
});

test('no link without a destination this page knows', () => {
  for (const target of [null, undefined, {}, { kind: 'address' }, { kind: 'address', value: '  ' }, { kind: 'address', value: 12 }, { kind: 'site', value: 'x' }, { value: 'x' }, { kind: 'address', value: '\ud800' }]) {
    assert.equal(directionsUrl(target), null);
  }
});
