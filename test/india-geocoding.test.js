// When two maps' answers earn an Indian address a pin (lib/india-geocoding.js).
// Every place, PIN and coordinate here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countryForLookup, decideIndia, PIN_REASONS, queriesForIndia } from '../src/lib/india-geocoding.js';
import { metresBetween } from '../src/lib/geocoding.js';

const PIN = '560999';
const HERE = { latitude: 12.5, longitude: 77.5 };
const ADDRESS = `Sample Residency, 12 Example Road, Demo Nagar, Testpur, Karnataka ${PIN}`;

/**
 * The point due north of HERE at the largest representable distance that is
 * still not over `metres`, so 50 means 50 and not 50.0000001.
 */
function north(metres, from = HERE) {
  let low = 0;
  let high = metres / 100000;
  for (let i = 0; i < 200; i++) {
    const middle = (low + high) / 2;
    if (metresBetween(from, { ...from, latitude: from.latitude + middle }) <= metres) low = middle;
    else high = middle;
  }
  return { ...from, latitude: from.latitude + low };
}

/** What a map says about the customer's building, as the parsers give it. */
const place = (extra = {}) => ({
  ...HERE,
  formattedAddress: `Sample Residency, 12 Example Road, Demo Nagar, Testpur - ${PIN}, Karnataka, India`,
  postcode: PIN, countryCode: 'in', confidence: null, precision: 'exact', houseNumber: '12', name: 'Sample Residency',
  kind: 'building', street: 'Example Road', localities: ['Demo Nagar'], city: 'Testpur', district: 'Testpur District', state: 'Karnataka',
  ...extra
});
const geo = (extra = {}) => place({ confidence: 1, ...extra });
const ok = (...matches) => ({ kind: 'ok', matches });
const failed = (kind) => ({ kind, matches: [] });
const pair = (geoapify, ola) => ({ geoapify: ok(geoapify), ola: ok(ola) });

const decide = (attempts, { address = ADDRESS, final = true } = {}) => decideIndia({ address, attempts: [attempts].flat(), final });

/** Two maps that both identify the building, `metres` apart. */
function pairAt(metres, { final = true, namedGate = false } = {}) {
  const far = north(metres);
  const apart = metresBetween(HERE, far);
  assert.ok(apart <= metres && metres - apart < 1e-6, `fixture is ${apart} m, wanted ${metres}`);
  return {
    address: namedGate ? `Gate 2, ${ADDRESS}` : ADDRESS,
    attempts: [pair(geo(), place({ ...far, ...(namedGate ? { name: 'Sample Residency Gate 2' } : {}) }))],
    final
  };
}

const EMPTY = { source: null, point: null };
function assertEmpty(decision, state, reason) {
  assert.deepEqual({ state: decision.state, source: decision.source, point: decision.point, reason: decision.reason }, { state, ...EMPTY, reason });
}

// ── Exact ─────────────────────────────────────────────────────────────────

test('exact at 49.9 m and at 50 m, not at 50.1 m, on the unrounded distance', () => {
  for (const metres of [0, 49.9, 50]) {
    const decision = decideIndia(pairAt(metres));
    assert.equal(decision.state, 'exact', `${metres} m`);
    assert.equal(decision.source, 'geoapify');
    assert.deepEqual(decision.point, HERE, 'one of the two points, never an average');
    assert.equal(decision.reason, 'maps-agree');
    assert.ok(Math.abs(decision.apartM - metres) < 1e-6);
  }
  assert.equal(decideIndia(pairAt(50.1, { final: false })).state, 'pending');
  assert.notEqual(decideIndia(pairAt(50.1)).state, 'exact');
  // 50.0004 m is "50 m" when rounded, and still over.
  assert.notEqual(decideIndia(pairAt(50.0004)).state, 'exact');
});

test('a distance of exactly 50 is still within 50 m, for buildings and for streets', () => {
  // Found by search: this point measures 50 to the last bit.
  const at50 = { latitude: 12.500448766975932, longitude: 77.500029026 };
  assert.equal(metresBetween(HERE, at50), 50);
  assert.deepEqual([decide(pair(geo(), place(at50))).state, decide(pair(geo(), place(at50))).apartM], ['exact', 50]);
  assert.equal(decide(pair(geo(ON_STREET), place({ ...ON_STREET, ...at50 }))).reason, 'street-agreed');
});

test('an exact pair is accepted before the last attempt; anything less waits', () => {
  assert.equal(decideIndia(pairAt(20, { final: false })).state, 'exact');
  assert.deepEqual(decideIndia(pairAt(180, { final: false })), { state: 'pending', ...EMPTY, reason: 'more-attempts', apartM: null });
  assert.equal(decide([], { final: false }).state, 'pending');
  const second = decide([{ geoapify: failed('empty'), ola: failed('temporary') }, pair(geo(), place(north(10)))], { final: false });
  assert.equal(second.state, 'exact', 'a later pair qualifies on its own');
});

test('Geoapify must be at least 0.90 confident for exact', () => {
  const at = (confidence) => decide(pair(geo({ confidence }), place(north(5))));
  assert.equal(at(0.9).state, 'exact');
  for (const confidence of [0.89, 0.8999, 0, null, undefined, NaN, '1']) {
    const decision = at(confidence);
    assert.equal(decision.state, 'approximate', String(confidence));
    assert.equal(decision.reason, 'evidence-short');
  }
});

test('one map alone never earns exact, however often it repeats itself', () => {
  const others = [undefined, null, failed('empty'), failed('temporary'), failed('configuration'), failed('invalid'), ok()];
  for (const other of others) {
    for (const attempt of [{ geoapify: ok(geo()), ola: other }, { geoapify: other, ola: ok(place()) }]) {
      const decision = decide([attempt, attempt, attempt]);
      assert.equal(decision.state, 'approximate', JSON.stringify(attempt).slice(0, 60));
      assert.equal(decision.reason, 'one-map');
      assert.equal(decision.apartM, null);
      assert.equal(decision.source, attempt.geoapify?.matches?.length ? 'geoapify' : 'ola');
      assert.equal(decide([attempt, attempt], { final: false }).state, 'pending');
    }
  }
});

test('the two maps must agree in the same attempt', () => {
  const decision = decide([
    { geoapify: ok(geo()), ola: failed('temporary') },
    { geoapify: failed('empty'), ola: ok(place(north(10))) }
  ]);
  assert.equal(decision.state, 'approximate');
  assert.equal(decision.reason, 'evidence-short');
  assert.ok(Math.abs(decision.apartM - 10) < 1e-6);
});

test('a street, area or city result is not premises evidence, even when a map calls it exact', () => {
  for (const kind of ['street', 'locality', 'city', 'area']) {
    const decision = decide(pair(geo({ kind }), place(north(5))));
    assert.notEqual(decision.state, 'exact', kind);
  }
});

test('a match straight from the older parsers still works: precision stands in for kind', () => {
  const plain = ({ kind, street, localities, city, district, state, ...match }) => match;
  assert.equal(decide(pair(plain(geo()), plain(place(north(5))))).state, 'exact');
  assert.notEqual(decide(pair(plain(geo({ precision: 'street' })), plain(place(north(5))))).state, 'exact');
});

// ── The PIN ───────────────────────────────────────────────────────────────

test('the full six-digit PIN must be equal on both sides', () => {
  for (const postcode of ['560', '56099', '5609990', '560998', null, undefined, '', '560999;560998']) {
    const oneSided = decide(pair(geo({ postcode }), place()));
    assert.equal(oneSided.state, 'approximate', `Geoapify said ${postcode}`);
    assert.equal(oneSided.source, 'ola', 'the other map can still give an approximate pin');
    assert.equal(oneSided.reason, 'one-map');
    assertEmpty(decide(pair(geo({ postcode }), place({ postcode }))), 'unresolved', 'pin-mismatch');
  }
  assert.equal(decide(pair(geo({ postcode: '560 999' }), place())).state, 'exact', 'spacing does not matter');
});

test('a PIN written with a space, or twice, is the same PIN', () => {
  for (const address of [ADDRESS.replace(PIN, '560 999'), ADDRESS.replace(PIN, '- 560999.'), `${ADDRESS}, PIN 560 999`, ADDRESS.replace(' 560999', '-560999')]) {
    assert.equal(decide(pair(geo(), place(north(5))), { address }).state, 'exact', address);
  }
});

test('no PIN, or two different PINs: no automatic pin, and the reason says which', () => {
  const good = pair(geo(), place(north(5)));
  for (const bare of [ADDRESS.replace(` ${PIN}`, ''), ADDRESS.replace(PIN, '56099'), ADDRESS.replace(PIN, '060999'), '', null, undefined]) {
    assertEmpty(decideIndia({ address: bare, attempts: [good], final: true }), 'unresolved', 'pin-missing');
  }
  assertEmpty(decide(good, { address: `${ADDRESS} or 560998` }), 'unresolved', 'pin-conflict');
  assert.equal(decide(good, { address: `${ADDRESS} or 560998`, final: false }).state, 'pending');
  // Known before a single map call, and an outage does not hide it: a retry cannot help.
  assertEmpty(decide([], { address: 'Sample Residency, Testpur' }), 'unresolved', 'pin-missing');
  assertEmpty(decide({ geoapify: failed('temporary'), ola: failed('temporary') }, { address: 'Sample Residency, Testpur' }), 'unresolved', 'pin-missing');
});

test('a text too long to be an address is not read in part, and costs no call', () => {
  const long = `${ADDRESS}, ${'note '.repeat(250)}Tower B`;
  assertEmpty(decide(pair(geo(), place(north(5))), { address: long }), 'unresolved', 'address-too-long');
  assertEmpty(decide([], { address: long }), 'unresolved', 'address-too-long');
  assert.deepEqual(queriesForIndia(long), []);
  assert.equal(countryForLookup({ address: long, spaceCountry: 'in', match: { countryCode: 'in', postcode: PIN } }), 'unknown');
});

test('the longest address still read is decided quickly', () => {
  for (const filler of ['ke ', '(a) ', 'sample town words ', 'tower b ', '9 ', '- ']) {
    const address = `${filler.repeat(400).slice(0, 980)} ${PIN}`;
    const started = performance.now();
    decide(Array(3).fill(pair(geo(), place({ localities: ['Other Nagar'] }))), { address });
    assert.ok(performance.now() - started < 2000, filler);
  }
});

test('phone numbers, plot numbers and coordinates are not PINs', () => {
  const good = pair(geo(), place(north(5)));
  for (const extra of ['Ph 98765 43210', '+91 987 654 3210', 'Mob: 9876543210', 'Tel 08182 222345', 'phone 222345', '1800 123 456', 'Khata No. 123456', 'Plot 123456', '#123456', '12.500000, 77.500000']) {
    assert.equal(decide(good, { address: `${ADDRESS}, ${extra}` }).state, 'exact', extra);
    const without = decide(good, { address: `Sample Residency, 12 Example Road, Demo Nagar, Testpur, ${extra}` });
    assert.notEqual(without.state, 'exact', `${extra} alone is no PIN`);
  }
  assert.equal(decide(good, { address: `${ADDRESS} 9876543210` }).state, 'exact');
  assert.equal(decide(good, { address: ADDRESS.replace('Karnataka', 'Ph 2,') }).state, 'exact', '"Ph 2" is a phase, not a phone');
});

// ── Points and countries that cannot be used ──────────────────────────────

test('invalid, swapped or foreign points are dropped, and the other map still counts', () => {
  const bad = [
    { latitude: 77.5, longitude: 12.5 }, { latitude: NaN }, { latitude: null }, { longitude: undefined }, { latitude: '12.5' },
    { latitude: 0, longitude: 0 }, { latitude: 51.5, longitude: 0.1 }, { longitude: Infinity },
    { countryCode: 'us' }, { countryCode: null }
  ];
  for (const extra of bad) {
    const decision = decide(pair(geo(extra), place()));
    assert.equal(decision.state, 'approximate', JSON.stringify(extra));
    assert.equal(decision.source, 'ola');
    assertEmpty(decide(pair(geo(extra), place(extra))), 'unresolved', 'no-match');
  }
});

test('malformed attempts and matches never throw and never earn a pin', () => {
  for (const attempts of [null, undefined, [null], [{}], [{ geoapify: null }], [{ geoapify: { kind: 'ok' }, ola: { kind: 'ok', matches: [null, 7, 'x', {}] } }]]) {
    assert.equal(decideIndia({ address: ADDRESS, attempts, final: true }).point, null);
  }
  // Matches next to a failure are not evidence.
  const odd = { kind: 'temporary', matches: [place()] };
  assertEmpty(decide({ geoapify: odd, ola: odd }), 'unavailable', 'maps-unavailable');
});

// ── House, tower, block, gate, locality ───────────────────────────────────

const withTower = `Flat 302, Tower B, ${ADDRESS}`;
const tower = (letter, extra = {}) => ({ name: `Sample Residency Tower ${letter}`, ...extra });

test('Tower A is never Tower B: an explicit contradiction is rejected from both maps', () => {
  const conflictingTowers = { address: withTower, attempts: [pair(geo(tower('A')), place(tower('A', north(5))))], final: true };
  assert.equal(decideIndia(conflictingTowers).point, null);
  assertEmpty(decideIndia(conflictingTowers), 'unresolved', 'address-mismatch');
  assert.equal(decide(pair(geo(tower('B')), place(tower('B', north(5)))), { address: withTower }).state, 'exact');
  const mixed = decide(pair(geo(tower('A')), place(tower('B', north(5)))), { address: withTower });
  assert.equal(mixed.state, 'approximate');
  assert.equal(mixed.source, 'ola');
  assert.equal(mixed.reason, 'one-map');
});

test('repeating the wrong building on every attempt does not make it right', () => {
  const wrong = pair(geo(tower('A')), place(tower('A', north(5))));
  assertEmpty(decide([wrong, wrong, wrong], { address: withTower }), 'unresolved', 'address-mismatch');
  const wrongHouse = pair(geo({ name: null, houseNumber: '77' }), place({ name: null, houseNumber: '77' }));
  assertEmpty(decide([wrongHouse, wrongHouse], {}), 'unresolved', 'address-mismatch');
});

test('both maps give the campus 15 m apart but no tower: approximate at best', () => {
  const sameCampusMissingTower = { address: withTower, attempts: [pair(geo(), place(north(15)))], final: true };
  const decision = decideIndia(sameCampusMissingTower);
  assert.equal(decision.state, 'approximate');
  assert.equal(decision.reason, 'part-not-confirmed');
  assert.ok(Math.abs(decision.apartM - 15) < 1e-6);
  assert.equal(decide(pair(geo(tower('B')), place(north(15))), { address: withTower }).state, 'approximate', 'both maps must name it');
});

test('a simplified query is still judged by the original address', () => {
  // The third query may drop words; the tower the customer named still binds.
  const attempts = [{ geoapify: failed('empty'), ola: failed('empty') }, { geoapify: failed('empty'), ola: failed('empty') }, pair(geo(tower('A')), place(tower('A')))];
  assert.equal(decide(attempts, { address: withTower }).point, null);
});

test('gates, towers and blocks compare as whole names, however they are written', () => {
  const both = (address, name) => decide(pair(geo({ name }), place({ name, ...north(5) })), { address: `${address}, ${ADDRESS}` });
  const same = [
    ['Gate 2', 'Sample Residency Gate 2'], ['Gate No. 2', 'Sample Residency, Gate-2'], ['2nd Gate', 'Sample Residency Gate 2'], ['Gate II', 'Sample Residency Gate 2'],
    ['Main Gate', 'Sample Residency Main Gate'], ['B Block', 'Sample Residency Block B'], ['BLOCK-B', 'Sample Residency B Block'], ['Tower B2', 'Sample Residency Tower B-2'],
    ['TowerB', 'Sample Residency Tower B'], ['Gate2', 'Sample Residency Gate 2'], ['East Wing', 'Sample Residency East Wing'], ['Blk D3', 'Sample Residency Block D3'], ['Tower (B)', 'Sample Residency Tower B'], ['Kaveri Gate', 'Sample Residency Kaveri Gate']
  ];
  for (const [mine, theirs] of same) assert.equal(both(mine, theirs).state, 'exact', `${mine} = ${theirs}`);
  const different = [
    ['Gate2', 'Sample Residency Gate 3'], ['Gate 2', 'Sample Residency Gate 21'], ['Gate 21', 'Sample Residency Gate 2'], ['Gate 2', 'Sample Residency Gate 3'], ['Tower B', 'Sample Residency Tower B1'],
    ['Block A', 'Sample Residency Block B'], ['East Wing', 'Sample Residency West Wing'], ['Main Gate', 'Sample Residency North Gate']
  ];
  for (const [mine, theirs] of different) assert.equal(both(mine, theirs).point, null, `${mine} is not ${theirs}`);
  const unconfirmed = [['Kaveri Gate', 'Sample Residency'], ['Gate 2', 'Sample Residency'], ['TowerB', 'Sample Residency'], ['Tower (B)', 'Sample Residency'], ['Tower AB', 'Sample Residency'], ['Back side gate', 'Sample Residency'], ['Building No 4', 'Sample Residency'], ['Jasmine Tower', 'Sample Residency'], ['Tower B', 'Sample Residency']];
  for (const [mine, theirs] of unconfirmed) assert.equal(both(mine, theirs).state, 'approximate', `${mine} is not on the maps`);
});

test('maps that pick a tower the customer never named are not exact', () => {
  assert.equal(decide(pair(geo(tower('A')), place(tower('A')))).state, 'approximate');
});

test('a different phase, stage, sector or numbered block of the locality is a contradiction', () => {
  const at = (mine, theirs) => decide(
    pair(geo({ formattedAddress: `Sample Residency, 12 Example Road, Demo Nagar ${theirs}, Testpur` }), place({ formattedAddress: `Sample Residency, Demo Nagar ${theirs}, Testpur` })),
    { address: ADDRESS.replace('Demo Nagar', `Demo Nagar ${mine}`) }
  );
  for (const [mine, theirs] of [['2nd Stage', 'Stage 2'], ['Phase II', 'Phase 2'], ['5th Block', '5th Block'], ['Sector 62', 'Sector-62'], ['2nd Stage', ''], ['5th Block', '']]) {
    assert.equal(at(mine, theirs).state, 'exact', `${mine} / ${theirs || 'not said'}`);
  }
  for (const [mine, theirs] of [['2nd Stage', '3rd Stage'], ['Phase 1', 'Phase 2'], ['5th Block', '6th Block'], ['Sector 6', 'Sector 62']]) {
    assert.equal(at(mine, theirs).point, null, `${mine} / ${theirs}`);
  }
});

test('a phase of a campus must be confirmed like a tower', () => {
  const at = (written, name) => decide(
    pair(geo({ name, houseNumber: null, formattedAddress: `${name}, Demo Nagar, Testpur` }), place({ name, houseNumber: null, formattedAddress: `${name}, Demo Nagar, Testpur` })),
    { address: `${written}, Demo Nagar, Testpur ${PIN}` }
  );
  for (const written of ['Sample Works Phase 2', 'Sample Works 2nd Phase', 'Sample Works II Phase', 'Sample Works, Phase 2', 'Phase 2, Sample Works']) {
    assert.equal(at(written, 'Sample Works').state, 'approximate', written);
    assert.equal(at(written, 'Sample Works Phase 2').state, 'exact', written);
    assert.equal(at(written, 'Sample Works Phase 1').point, null, written);
  }
});

test('the house number must be the customer\'s, on the customer\'s street', () => {
  const address = `12, Example Road, Demo Nagar, Testpur, Karnataka ${PIN}`;
  const at = (extra, using = address) => decide(pair(geo({ name: null, ...extra }), place({ name: null, ...extra, ...north(5) })), { address: using });
  const house = (houseNumber, street = 'Example Road') => ({ houseNumber, street, formattedAddress: `${houseNumber}, ${street}, Demo Nagar, Testpur - ${PIN}` });
  assert.equal(at(house('12')).state, 'exact');
  assert.equal(at(house('#12')).state, 'exact');
  assertEmpty(at(house('120')), 'unresolved', 'address-mismatch');
  assertEmpty(at(house('77')), 'unresolved', 'address-mismatch');
  assert.notEqual(at(house('12', 'Other Road')).state, 'exact', 'the same number on another street');
  assert.notEqual(at(house('12', 'Old Example Road')).state, 'exact');
  assert.equal(at(house('12', 'Example Rd')).state, 'exact');
  for (const written of ['No.12', 'Door No:12', 'H.No. 12', '#12', 'Plot No 12']) {
    assert.equal(at(house('12'), address.replace('12,', `${written},`)).state, 'exact', written);
  }
  assert.notEqual(at(house('12'), address.replace('12,', '1-2,')).state, 'exact', '"1-2" is not "12"');
  assert.notEqual(at(house('12'), address.replace('12,', '12/3,')).state, 'exact', '"12/3" is part of "12", not all of it');
});

test('the right number on the right street, but in another locality or on the second road named', () => {
  const at = (written, extra) => decide(pair(geo({ name: null, ...extra }), place({ name: null, ...extra })), { address: `${written}, Testpur ${PIN}` });
  const elsewhere = { localities: ['Other Nagar'], formattedAddress: `12, Example Road, Other Nagar - ${PIN}` };
  assertEmpty(at('12, Example Road, Demo Nagar', elsewhere), 'unresolved', 'address-mismatch');
  const second = { street: 'Other Road', formattedAddress: `12, Other Road, Demo Nagar - ${PIN}` };
  assert.notEqual(at('12, Example Road, Other Road, Demo Nagar', second).state, 'exact');
});

test('a map that gives the flat number as the house number does not contradict the house', () => {
  const flat = { houseNumber: '302', formattedAddress: `302, Sample Residency, Example Road, Demo Nagar - ${PIN}` };
  assert.equal(decide(pair(geo(flat), place(flat)), { address: `Flat 302, ${ADDRESS}` }).state, 'exact', 'found by name');
  const onRoad = { name: null, houseNumber: '302', formattedAddress: `302, Example Road, Demo Nagar - ${PIN}` };
  assert.notEqual(decide(pair(geo(onRoad), place(onRoad)), { address: `Flat 302 Example Road, Demo Nagar, Testpur ${PIN}` }).state, 'exact', 'flat 302 is not house 302');
});

test('a road\'s number, a floor and a flat are not house numbers', () => {
  const address = `Flat 302, 3rd Floor, 100 Feet Road, Demo Nagar, Testpur, Karnataka ${PIN}`;
  for (const houseNumber of ['100', '302', '3']) {
    const match = { name: null, houseNumber, street: '100 Feet Road', formattedAddress: `${houseNumber}, 100 Feet Road, Demo Nagar, Testpur - ${PIN}` };
    assert.notEqual(decide(pair(geo(match), place(match)), { address }).state, 'exact', houseNumber);
  }
  const number12 = { name: null, houseNumber: '12', street: '100ft Road', formattedAddress: `12, 100 Feet Road, Demo Nagar, Testpur - ${PIN}` };
  assert.equal(decide(pair(geo(number12), place(number12)), { address: `12, ${address}` }).state, 'exact');
});

test('a road can be named after a building', () => {
  for (const road of ['Church Street', 'Hospital Road', 'Testing College Road']) {
    const match = { name: null, street: road, formattedAddress: `12, ${road}, Demo Nagar, Testpur - ${PIN}` };
    assert.equal(decide(pair(geo(match), place(match)), { address: `12 ${road}, Demo Nagar, Testpur ${PIN}` }).state, 'exact', road);
  }
});

test('a plot in a sector has no street to check: approximate at best, and never the next sector', () => {
  const at = (sector, houseNumber = '12') => {
    const match = { name: null, houseNumber, street: null, localities: [`Sector ${sector}`], formattedAddress: `${houseNumber}, Sector ${sector}, Testpur - ${PIN}` };
    return decide(pair(geo(match), place(match)), { address: `Plot No 12, Sector 62, Testpur ${PIN}` });
  };
  assert.deepEqual([at(62).state, at(62).reason], ['approximate', 'evidence-short']);
  assert.equal(at(63).point, null);
  assert.equal(at(62, '13').point, null);
});

test('a numbered cross needs its locality: every layout has a 5th Cross', () => {
  const address = `12, 5th Cross, Demo Nagar, Testpur ${PIN}`;
  const at = (localities, formattedAddress) => decide(pair(
    geo({ name: null, street: '5th Cross', localities, formattedAddress }), place({ name: null, street: '5th Cross', localities, formattedAddress })
  ), { address });
  assert.equal(at(['Demo Nagar'], `12, 5th Cross, Demo Nagar - ${PIN}`).state, 'exact');
  assert.equal(at([], `12, 5th Cross - ${PIN}`).point, null, 'locality not said');
  assert.equal(at(['Other Nagar'], `12, 5th Cross, Other Nagar - ${PIN}`).point, null, 'another locality');
});

test('a house on a cross of the road is not a house on the road', () => {
  const match = { name: null, formattedAddress: `12, Example Road, Demo Nagar, Testpur - ${PIN}` };
  for (const written of ['12, Example Road 2nd Cross', '12, Example Road, 2nd Cross', '12, 2nd Cross, Example Road']) {
    assert.notEqual(decide(pair(geo(match), place(match)), { address: `${written}, Demo Nagar, Testpur ${PIN}` }).state, 'exact', written);
  }
});

test('the east of a locality is not the west of it', () => {
  const west = { name: null, localities: ['Demo Nagar West'], formattedAddress: `12, Example Road, Demo Nagar West - ${PIN}` };
  assert.notEqual(decide(pair(geo(west), place(west)), { address: `12, Example Road, Demo Nagar East, Testpur ${PIN}` }).state, 'exact');
});

test('a building found under another locality name is not exact', () => {
  const elsewhere = { localities: ['Other Nagar'], formattedAddress: `Sample Residency, Other Nagar, Testpur - ${PIN}` };
  assert.equal(decide(pair(geo(elsewhere), place(elsewhere))).state, 'approximate');
  const silent = { localities: [], formattedAddress: `Sample Residency, Testpur - ${PIN}` };
  assert.equal(decide(pair(geo(silent), place(silent))).state, 'exact', 'not saying is not contradicting');
});

test('a chain\'s branch on another street is not exact', () => {
  const branch = { name: 'Sample Residency', houseNumber: null, street: 'Other Road', formattedAddress: `Sample Residency, Other Road, Demo Nagar - ${PIN}` };
  assert.equal(decide(pair(geo(branch), place(branch))).state, 'approximate');
});

test('a name must be the building\'s own, not a word of it', () => {
  const named = (name, address = ADDRESS) => decide(pair(
    geo({ name, houseNumber: null, street: null, formattedAddress: `${name}, Demo Nagar - ${PIN}` }),
    place({ name, houseNumber: null, street: null, formattedAddress: `${name}, Demo Nagar - ${PIN}` })
  ), { address });
  assert.equal(named('Sample Residency').state, 'exact');
  assert.equal(named('SAMPLE  residency').state, 'exact');
  assert.equal(named('Example Road').reason, 'street-agreed', 'the road\'s name is the road');
  for (const name of ['Sample', 'Residency', 'Demo Nagar', 'Testpur', 'Karnataka', 'Example Colony', 'Hospital', 'Sample Enclave', 'Another Place', '']) {
    assert.equal(named(name).point, null, name);
  }
  const hospital = `Testing Hospital, 12 Example Road, Demo Nagar, Testpur ${PIN}`;
  assert.equal(named('Testing Hospital', hospital).state, 'exact');
  assert.equal(named('Testing Hospital', hospital.replace('Testing Hospital', 'Testing Hospital Road')).point, null, 'a road named after it');
  assert.equal(named('Testing Hospital', hospital.replace('Testing Hospital', 'Testing Hospital Circle')).point, null, 'a junction named after it');
  assert.notEqual(named('Testing Hospital', hospital.replace('Testing Hospital', 'Testing Hospital Staff Quarters')).state, 'exact');
  assert.notEqual(named('Sample Residency', ADDRESS.replace('Sample Residency', 'New Sample Residency')).state, 'exact');
  // No commas at all.
  assert.equal(named('Sample Residency', ADDRESS.replaceAll(',', '')).state, 'exact');
});

// ── Landmarks ─────────────────────────────────────────────────────────────

const HOSPITAL = { name: 'Testing Hospital', houseNumber: null, kind: 'venue' };

test('a landmark is an approximate reference at most, and only when the rest of the address supports it', () => {
  for (const word of ['opposite', 'Opp.', 'near', 'Nr', 'behind', 'B/H', 'beside', 'next to', 'adjacent to', 'in front of', 'landmark:', 'off']) {
    const address = `${word} Testing Hospital, Example Road, Demo Nagar, Testpur ${PIN}`;
    const decision = decide(pair(geo(HOSPITAL), place({ ...HOSPITAL, ...north(5) })), { address });
    assert.equal(decision.state, 'approximate', word);
    assert.equal(decision.reason, 'landmark-only', word);
  }
  const after = `Testing Hospital ke paas, Example Road, Demo Nagar, Testpur ${PIN}`;
  assert.equal(decide(pair(geo(HOSPITAL), place(HOSPITAL)), { address: after }).reason, 'landmark-only');
  const alone = `Opposite Testing Hospital, ${PIN}`;
  assert.equal(decide(pair(geo(HOSPITAL), place(HOSPITAL)), { address: alone }).point, null, 'nothing else to go on');
});

test('the customer\'s own building wins over the landmark', () => {
  const address = ADDRESS.replace('Demo Nagar', 'opp. Testing Hospital, Demo Nagar');
  const decision = decide(pair(geo(HOSPITAL), place(north(80))), { address });
  assert.equal(decision.state, 'approximate');
  assert.equal(decision.source, 'ola');
  assert.equal(decision.reason, 'maps-apart');
});

test('words that point at a building do not make it the customer\'s', () => {
  for (const words of ['Demo Stores (opp Sample Residency)', 'Sample Residency opposite', 'Next door to Sample Residency', 'In front Sample Residency', 'Demo Stores, nearby Sample Residency',
    'Backside of Sample Residency', '5 min from Sample Residency', '1st left after Sample Residency', 'Landmark - Sample Residency', 'Landmark: Sample Residency', 'near: Sample Residency',
    'Sample Residency Annexe', 'Sample Residency के सामने']) {
    const decision = decide(pair(geo(), place(north(5))), { address: `${words}, Demo Nagar, Testpur ${PIN}` });
    assert.notEqual(decision.state, 'exact', words);
  }
});

// ── Villages, localities, centres ─────────────────────────────────────────

const VILLAGE = `Kallpur village, Demo Taluk, Testing District, Karnataka ${PIN}`;
const spot = (name, extra = {}) => ({
  name, houseNumber: null, street: null, kind: 'locality', localities: [name], city: null, district: 'Testing District',
  formattedAddress: `${name}, Testing District - ${PIN}, Karnataka`, precision: 'area', ...extra
});

test('a named village in the full PIN is an approximate pin, from one map or both', () => {
  const one = decide({ geoapify: ok(geo(spot('Kallpur'))), ola: failed('empty') }, { address: VILLAGE });
  assert.deepEqual([one.state, one.source, one.reason, one.apartM], ['approximate', 'geoapify', 'locality-only', null]);
  const two = decide(pair(geo(spot('Kallpur')), place(spot('Kallpur', north(30)))), { address: VILLAGE });
  assert.deepEqual([two.state, two.source], ['approximate', 'geoapify']);
  // A map that files villages under "city", and other ways to write it.
  const city = spot('Kallpur', { kind: 'city', localities: [], city: 'Kallpur' });
  for (const address of [VILLAGE, VILLAGE.replace('Kallpur village', 'Vill. Kallpur'), VILLAGE.replace('Kallpur village', 'Village: Kallpur'), VILLAGE.replace('Kallpur', 'H.No 4-56, Kallpur')]) {
    assert.equal(decide({ geoapify: ok(geo(city)), ola: failed('empty') }, { address }).state, 'approximate', address);
  }
});

test('a district, taluk, city or PIN centre is not the village', () => {
  const centres = [
    spot('Testing District', { kind: 'city', localities: [], city: 'Testing District' }), spot('Testing', { kind: 'city', localities: [], city: 'Testing', district: 'Testing' }),
    spot('Demo Taluk'), spot('Demo'), spot('Other Village'), spot('Kallpur', { kind: 'area', localities: [] }), spot(PIN, { kind: 'area', localities: [] })
  ];
  for (const centre of centres) {
    assertEmpty(decide(pair(geo(centre), place(centre)), { address: VILLAGE }), 'unresolved', 'address-mismatch');
  }
  // A village with its district's own name cannot be told from the district centre.
  const same = spot('Testing', { kind: 'city', localities: [], city: 'Testing', district: 'Testing' });
  assert.equal(decide(pair(geo(same), place(same)), { address: `Testing village, Testing District, Karnataka ${PIN}` }).point, null);
});

test('the locality is not enough when the address names a building, a street or a gate', () => {
  const locality = spot('Demo Nagar');
  assert.equal(decide(pair(geo(locality), place(locality))).point, null);
  assert.equal(decide(pair(geo(locality), place(locality)), { address: `Gate 2, Testing Factory, Demo Nagar, Testpur ${PIN}` }).point, null);
  for (const written of ['12, Demo Nagar', 'Example Road, Demo Nagar', 'Demo Nagar Road']) {
    assert.equal(decide(pair(geo(locality), place(locality)), { address: `${written}, Testpur ${PIN}` }).point, null, written);
  }
  const taluk = `Kallpur, Demo Taluk, Testing District ${PIN}`;
  assert.equal(decide(pair(geo(spot('Demo')), place(spot('Demo'))), { address: taluk }).point, null, 'the taluk\'s town');
  assert.equal(decide(pair(geo(spot('Kallpur')), place(spot('Kallpur'))), { address: taluk }).state, 'approximate');
  assert.equal(decide(pair(geo(locality), place(locality)), { address: `Ramesh Traders, Demo Nagar, Testpur ${PIN}` }).state, 'approximate');
});

// ── The last attempt's fallback ───────────────────────────────────────────

test('over 50 m and up to 1,000 m: the better supported point, approximate, with the gap', () => {
  for (const metres of [50.1, 180, 1000]) {
    const decision = decideIndia(pairAt(metres, { namedGate: true }));
    assert.equal(decision.state, 'approximate', `${metres} m`);
    assert.equal(decision.source, 'ola', 'the map that knows Gate 2');
    assert.deepEqual(decision.point, north(metres));
    assert.equal(decision.reason, 'maps-apart');
    assert.ok(Math.abs(decision.apartM - metres) < 1e-6);
  }
});

test('equally supported buildings over 50 m through 1 km keep the Geoapify point as approximate', () => {
  for (const metres of [50.1, 180, 1000]) {
    const decision = decideIndia(pairAt(metres));
    assert.deepEqual([decision.state, decision.source, decision.point, decision.reason], ['approximate', 'geoapify', HERE, 'maps-apart']);
    assert.ok(Math.abs(decision.apartM - metres) < 1e-6);
  }
  assertEmpty(decideIndia(pairAt(1000.001)), 'unresolved', 'maps-conflict');
});

test('the attempt whose answers are least apart is the pair, and the better of the two is the pin (Harsha, 27 Dec)', () => {
  // The three attempts are kilometres from each other, and 300, 120 and 700 m apart within.
  const attempts = (extra = {}) => [[0, 300], [2000, 120], [5000, 700]].map(([from, gap]) => pair(geo({ ...north(from), ...extra }), place(north(from + gap))));
  const tied = decide(attempts());
  assert.deepEqual([tied.state, tied.source, tied.point, tied.reason, Math.round(tied.apartM)], ['approximate', 'geoapify', north(2000), 'maps-apart', 120]);
  const doubtful = decide(attempts({ confidence: 0.5 }));
  assert.deepEqual([doubtful.source, doubtful.point], ['ola', north(2120)]);
});

test('a building the maps place 300 m apart is nearer the customer than a street they agree on', () => {
  const street = pair(geo(ON_STREET), place({ ...ON_STREET, ...north(5) }));
  for (const attempts of [[pairAt(300).attempts[0], street], [street, pairAt(300).attempts[0]]]) {
    assert.deepEqual([decide(attempts).reason, Math.round(decide(attempts).apartM)], ['maps-apart', 300]);
  }
  // Too far apart to be the building: the street they agree on is what is left.
  assert.equal(decide([pairAt(1001).attempts[0], street]).reason, 'street-agreed');
});

test('the maps may find the place in different attempts', () => {
  const at = (metres) => decide([{ geoapify: ok(geo()), ola: failed('empty') }, { geoapify: failed('empty'), ola: ok(place(north(metres))) }]);
  assert.deepEqual([at(10).state, at(10).reason], ['approximate', 'evidence-short'], 'never exact');
  assert.deepEqual([at(1000).state, at(1000).reason], ['approximate', 'maps-apart']);
  assertEmpty(at(1000.1), 'unresolved', 'maps-conflict');
});

test('one map that gives two places for the address: approximate through 1 km, no pin beyond', () => {
  const at = (metres) => decide([geo(), geo(north(metres))].map((match) => ({ geoapify: ok(match), ola: failed('empty') })));
  assert.deepEqual([at(1000).state, at(1000).reason, at(1000).point], ['approximate', 'one-map', HERE]);
  assertEmpty(at(1000.1), 'unresolved', 'maps-conflict');
});

test('equal evidence within 50 m keeps Geoapify\'s point even when Ola found it first', () => {
  const decision = decide([
    { geoapify: failed('temporary'), ola: ok(place(north(40))) },
    { geoapify: ok(geo()), ola: failed('empty') }
  ]);
  assert.deepEqual([decision.state, decision.source, decision.point], ['approximate', 'geoapify', HERE]);
});

test('a Geoapify building it is not sure of is weaker evidence than the same from Ola', () => {
  const decision = decide(pair(geo({ confidence: 0.5 }), place(north(180))));
  assert.deepEqual([decision.state, decision.source, decision.reason], ['approximate', 'ola', 'maps-apart']);
});

test('over 1,000 m apart there is no pin, however sure one map is of the building', () => {
  const doubtful = { localities: ['Other Nagar'], formattedAddress: `Sample Residency, Other Nagar - ${PIN}`, street: null, houseNumber: null };
  const at = (metres) => decide(pair(geo(doubtful), place(north(metres))));
  assert.deepEqual([at(1000).state, at(1000).source, at(1000).reason], ['approximate', 'ola', 'maps-apart']);
  for (const metres of [1000.1, 3000]) assertEmpty(at(metres), 'unresolved', 'maps-conflict');
});

test('swapping the maps swaps the answer: neither has a standing advantage', () => {
  const strong = {};
  const weak = { houseNumber: null, street: null };
  for (const metres of [120, 900]) {
    const one = decide(pair(geo(strong), place({ ...weak, ...north(metres) })));
    const two = decide(pair(geo({ ...weak, ...north(metres) }), place(strong)));
    assert.deepEqual([one.state, one.source], ['approximate', 'geoapify']);
    assert.deepEqual([two.state, two.source], ['approximate', 'ola']);
    assert.deepEqual(one.point, two.point);
    assert.equal(one.reason, two.reason);
  }
  // The one exception: level evidence within 50 m keeps Geoapify's point.
  assert.equal(decide(pair(geo(), place(north(40)))).source, 'geoapify');
  // Better evidence within 50 m is still better evidence.
  assert.equal(decide(pair(geo({ ...weak, name: 'Sample Residency' }), place(north(40)))).source, 'ola');
});

const ON_STREET = { kind: 'street', name: 'Example Road', houseNumber: null, precision: 'street', formattedAddress: `Example Road, Demo Nagar, Testpur - ${PIN}` };

test('only the street: used when both maps have it in the same locality, through 1 km', () => {
  const at = (metres, mine = {}, theirs = {}) => decide(pair(geo({ ...ON_STREET, ...mine }), place({ ...ON_STREET, ...theirs, ...north(metres) })));
  const tied = at(50);
  assert.deepEqual([tied.state, tied.source, tied.reason], ['approximate', 'geoapify', 'street-agreed']);
  for (const metres of [50.1, 1000]) assert.deepEqual([at(metres).state, at(metres).reason], ['approximate', 'maps-apart']);
  assertEmpty(at(1000.1), 'unresolved', 'maps-conflict');
  assertEmpty(at(10, { street: 'Other Road', name: 'Other Road', formattedAddress: `Other Road, Demo Nagar - ${PIN}` }), 'unresolved', 'street-unconfirmed');
  assertEmpty(at(10, { localities: ['Other Nagar'], formattedAddress: `Example Road, Other Nagar - ${PIN}` }), 'unresolved', 'street-unconfirmed');
  assertEmpty(decide({ geoapify: ok(geo(ON_STREET)), ola: failed('empty') }), 'unresolved', 'street-unconfirmed');
});

test('two other buildings on the right street count as the street, no more', () => {
  const other = (name) => ({ name, houseNumber: null, formattedAddress: `${name}, Example Road, Demo Nagar - ${PIN}` });
  const near = decide(pair(geo(other('Blue Mart')), place({ ...other('Green Mart'), ...north(20) })));
  assert.deepEqual([near.state, near.reason], ['approximate', 'street-agreed']);
  assert.equal(decide(pair(geo(other('Blue Mart')), place({ ...other('Green Mart'), ...north(1001) }))).point, null);
});

// ── Outages ───────────────────────────────────────────────────────────────

test('an outage with nothing usable is unavailable, never a bad address', () => {
  const nothing = [failed('empty'), failed('invalid'), ok(), ok(geo({ postcode: '560998' }))];
  for (const other of nothing) {
    assertEmpty(decide({ geoapify: other, ola: failed('temporary') }), 'unavailable', 'maps-unavailable');
    assertEmpty(decide({ geoapify: failed('temporary'), ola: other }), 'unavailable', 'maps-unavailable');
    assertEmpty(decide({ geoapify: other, ola: failed('configuration') }), 'unavailable', 'maps-not-configured');
  }
  assertEmpty(decide({ geoapify: failed('configuration'), ola: failed('temporary') }), 'unavailable', 'maps-unavailable');
  assertEmpty(decide([]), 'unavailable', 'maps-unavailable', 'no map was asked');
  assertEmpty(decide([{ geoapify: failed('empty'), ola: failed('temporary') }, { geoapify: failed('empty'), ola: failed('empty') }]), 'unavailable', 'maps-unavailable');
});

test('both maps answered and found nothing usable: unresolved', () => {
  assertEmpty(decide({ geoapify: failed('empty'), ola: failed('empty') }), 'unresolved', 'no-match');
  assertEmpty(decide({ geoapify: failed('invalid'), ola: failed('empty') }), 'unresolved', 'no-match');
});

test('later failures keep a qualifying approximate pair but cannot justify a tie beyond 1 km', () => {
  const outage = { geoapify: failed('temporary'), ola: failed('temporary') };
  assert.equal(decide([pairAt(180).attempts[0], outage]).state, 'approximate');
  assertEmpty(decide([pairAt(1000.1).attempts[0], outage]), 'unresolved', 'maps-conflict');
});

// ── What the other tasks rely on ──────────────────────────────────────────

test('every decision has the five fields and a listed reason, with nothing private in it', () => {
  const decisions = [
    decideIndia(pairAt(10)), decideIndia(pairAt(180)), decideIndia(pairAt(180, { namedGate: true })), decideIndia(pairAt(180, { final: false })),
    decide([]), decide(pair(geo(tower('A')), place(tower('A'))), { address: withTower })
  ];
  for (const decision of decisions) {
    assert.deepEqual(Object.keys(decision).sort(), ['apartM', 'point', 'reason', 'source', 'state']);
    assert.ok(PIN_REASONS.includes(decision.reason), decision.reason);
    assert.match(decision.reason, /^[a-z]+(-[a-z]+)*$/);
    if (decision.point) assert.deepEqual(Object.keys(decision.point).sort(), ['latitude', 'longitude']);
  }
  assert.ok(PIN_REASONS.includes('country-unclear'), 'for the worker, when countryForLookup stays unknown');
});

test('a decision does not change its inputs', () => {
  const input = pairAt(180, { namedGate: true });
  const before = structuredClone(input);
  decideIndia(input);
  assert.deepEqual(input, before);
});

// ── The searches ──────────────────────────────────────────────────────────

test('three searches: as written, tidied, and focused', () => {
  const address = 'Flat 302, 3rd Flr, Tower B , Sample Apts,12 Example Rd, opp. Testing Hosp, Demo Nagar, Testpur 560 999, Ph 98765 43210';
  assert.deepEqual(queriesForIndia(address), [
    address,
    'Flat 302, 3rd Floor, Tower B, Sample Apartments, 12 Example Road, Opposite Testing Hospital, Demo Nagar, Testpur 560999, Ph 98765 43210',
    'Flat 302, Tower B, Sample Apartments, 12 Example Road, Demo Nagar, Testpur 560999'
  ]);
});

test('the first search is the address exactly, and a search is never listed twice', () => {
  assert.equal(queriesForIndia('  Odd   text ,Testpur 560999 ')[0], '  Odd   text ,Testpur 560999 ');
  for (const address of [ADDRESS, withTower, VILLAGE, 'x', 'near Testing Hospital', '1st Floor', `Opp Testing Hospital Demo Nagar Testpur ${PIN}`, 'ಮಾದರಿ ನಗರ 560999']) {
    const queries = queriesForIndia(address);
    assert.ok(queries.length >= 1 && queries.length <= 3);
    assert.equal(queries[0], address);
    assert.equal(new Set(queries).size, queries.length, address);
    assert.ok(queries.every((query) => /[\p{L}\p{N}]/u.test(query)));
  }
  for (const nothing of ['', '   ', null, undefined, 42]) assert.deepEqual(queriesForIndia(nothing), []);
});

test('an address with nothing to tidy still gets other searches: the building in its town, the house on its street', () => {
  assert.deepEqual(queriesForIndia(ADDRESS), [ADDRESS, `Sample Residency, Testpur, Karnataka ${PIN}`, `12 Example Road, Demo Nagar, Testpur, Karnataka ${PIN}`]);
  assert.deepEqual(queriesForIndia(`Flat 3, Tower B, Sample Park, No 12, Example Road, Demo Nagar, Testpur ${PIN}`).slice(1),
    [`Flat 3, Tower B, Sample Park, Demo Nagar, Testpur ${PIN}`, `No 12, Example Road, Demo Nagar, Testpur ${PIN}`]);
  assert.deepEqual(queriesForIndia(`Sample Hall, Old Quarter, Demo Nagar, Testpur, Karnataka ${PIN}`).slice(1), [`Sample Hall, Testpur, Karnataka ${PIN}`]);
  // No building is named, or there is nothing to leave out.
  for (const address of [`12 Example Road, Demo Nagar, Testpur ${PIN}`, `#42, 3rd Cross, 5th Main, Demo Nagar, Testpur ${PIN}`, `Tower B, Example Road, Testpur ${PIN}`, `Sample Works, Testpur ${PIN}`]) {
    assert.deepEqual(queriesForIndia(address), [address]);
  }
});

test('the focused search keeps gates, towers, blocks, house numbers, villages and the PIN', () => {
  const focused = (address) => queriesForIndia(address).at(-1);
  assert.equal(focused(`Gate 2 opp Testing Hospital, Sample Works, Kallpur village ${PIN}`), `Gate 2, Sample Works, Kallpur village ${PIN}`);
  assert.equal(focused(`#12/3, Ground Floor, Block D3, Sample Park, 5th Cross, Testpur ${PIN}`), `#12/3, Block D3, Sample Park, 5th Cross, Testpur ${PIN}`);
  // Dropping the landmark here would drop the town and the PIN with it.
  assert.match(focused(`Shop 4 near Testing Mall Demo Nagar Testpur ${PIN}`), new RegExp(`Testpur ${PIN}$`));
});

test('abbreviations expand only when they have one meaning', () => {
  const tidied = (address) => queriesForIndia(address)[1] ?? address;
  assert.equal(tidied('St Test Church, 3rd Main, 100 Ft Rd, Dr Sample St'), 'St Test Church, 3rd Main, 100 Feet Road, Dr Sample St');
  assert.equal(tidied('ＴＯＷＥＲ B,Demo Extn'), 'TOWER B, Demo Extension');
});

// ── Which country ─────────────────────────────────────────────────────────

const country = (address, spaceCountry, match) => countryForLookup({ address, spaceCountry, match });

test('an address that says India is Indian, in any space', () => {
  for (const spaceCountry of ['in', 'au', 'us', null, undefined]) {
    assert.equal(country(ADDRESS, spaceCountry), 'in', 'state and PIN');
    assert.equal(country(`12 Example Road, Bengaluru ${PIN}`, spaceCountry), 'in', 'city and PIN');
    assert.equal(country(`12 Example Road Demo Nagar Bengaluru ${PIN}`, spaceCountry), 'in', 'no commas');
    assert.equal(country(`12 Example Road, Testpur ${PIN}, India`, spaceCountry), 'in');
  }
});

test('an address that says another country is foreign, in an Indian space too', () => {
  for (const address of ['12 Example Road, Sampleton, Australia', '1 Demo Street, London E13 0QU', '9 Test Ave, New York, USA', '10 Sample Road, Singapore 218989', 'Little India, 10 Sample Road, Singapore 218989', '4 Example St Sampleton United Kingdom', '7 Demo Marg, Kathmandu, Nepal']) {
    assert.equal(country(address, 'in'), 'other', address);
    assert.equal(country(address, 'au'), 'other', address);
  }
});

test('six digits or the space\'s country alone prove nothing', () => {
  assert.equal(country(`12 Example Road ${PIN}`, 'in'), 'unknown', 'before Geoapify is asked');
  assert.equal(country(`12 Example Road ${PIN}`, 'au'), 'unknown');
  assert.equal(country('12 Example Road', 'in'), 'unknown');
  assert.equal(country('12 Example Road', 'in', null), 'unknown');
  assert.equal(country(`12 Example Road ${PIN}`, 'au', null), 'unknown');
  assert.equal(country('12 Example Road', 'in', { countryCode: 'in', city: 'Elsewhere' }), 'unknown', 'found in India only because the space is');
  assert.equal(country('', 'in', { countryCode: 'in' }), 'unknown');
});

test('the first Geoapify answer settles an unclear address when it fits the address', () => {
  assert.equal(country(`12 Example Road, Testpur ${PIN}`, 'au', { countryCode: 'in', postcode: PIN }), 'in', 'same PIN');
  assert.equal(country('12 Example Road, Testpur', 'au', { countryCode: 'in', city: 'Testpur' }), 'in', 'same town');
  assert.equal(country('12 Example Road, Sampleton 2000', 'in', { countryCode: 'au', city: 'Sampleton', postcode: '2000' }), 'other');
  assert.equal(country('10 Example Road, 200999', 'in', { countryCode: 'cn', postcode: '200999' }), 'other', 'the six digits are that country\'s');
  assert.equal(country('12 Example Road', 'au', { countryCode: 'au', city: 'Sampleton' }), 'other', 'the overseas rules ask for the postcode');
  assert.equal(country('12 Example Road', 'au', { countryCode: 'us', city: 'Sampleton' }), 'unknown');
});

test('a foreign answer that does not fit an Indian-looking address is not believed', () => {
  const arkansas = { countryCode: 'us', city: 'Elsewhere', postcode: '72201' };
  assert.equal(country(`100 Feet Road ${PIN}`, 'in', arkansas), 'in', 'Indian space and a PIN, and the match is in neither');
  assert.equal(country(`100 Feet Road ${PIN}`, 'us', arkansas), 'unknown');
  assert.equal(country(`100 Feet Road ${PIN}`, 'in', null), 'in', 'Geoapify failed: Ola can still be asked');
  assert.equal(country(`5 Test Road, Sampleton ${PIN}`, 'in', { countryCode: 'cn', city: 'Sampleton', postcode: null }), 'unknown');
  assert.equal(country(ADDRESS, 'in', arkansas), 'in', 'the address itself says Karnataka');
});

test('names of roads, shops and landmarks do not say which country', () => {
  assert.equal(country(`State Bank of India, 12 High Street, Sampleton`, 'au'), 'unknown');
  assert.equal(country('12 Kerala Street, Sampleton', 'au'), 'unknown');
  assert.equal(country(`12 Test Road, Pune ${PIN}, opp Hotel Oman`, 'in'), 'in');
  assert.equal(country('C12 4th Cross, Sampleton', 'au'), 'unknown', '"C12 4th" is not a UK postcode');
  assert.equal(country(`Flat E1 4AB, Testpur ${PIN}`, 'au'), 'unknown', 'nor is a flat next to a PIN');
  assert.equal(country('12 Sampleton Road', 'in', { countryCode: 'au', city: 'Sampleton' }), 'unknown', 'a road named after the town');
  assert.equal(country(`12 Test Road, Bengaluru ${PIN}, Australia`, 'in'), 'unknown', 'it says both');
});
