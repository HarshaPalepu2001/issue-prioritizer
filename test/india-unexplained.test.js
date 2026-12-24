// A part of the address nobody understood costs the exact pin
// (lib/india-geocoding.js, lib/india-address.js). Fix of 23 December 2026.
// Every place, PIN, person and coordinate here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideIndia, PIN_REASONS } from '../src/lib/india-geocoding.js';

const PIN = '560999';
const REST = `Example Road, Demo Nagar, Testpur ${PIN}`;
const PARK = 'Sample Tech Park';

/** A map's answer: a building on Example Road, Demo Nagar, called `name`. */
const match = (name, extra = {}) => ({
  latitude: 12.5, longitude: 77.5, postcode: PIN, countryCode: 'in', confidence: 1, precision: 'exact', kind: 'building',
  name, houseNumber: null, street: 'Example Road', localities: ['Demo Nagar'], city: 'Testpur', district: null, state: 'Karnataka',
  formattedAddress: `${name ? `${name}, ` : ''}${extra.houseNumber ? `${extra.houseNumber} ` : ''}Example Road, Demo Nagar, Testpur - ${PIN}, Karnataka, India`,
  ...extra
});
const ok = (...matches) => ({ kind: 'ok', matches });
/** Both maps, 11 m apart, each with its own answer. */
const maps = (address, geoapify, ola = geoapify) =>
  decideIndia({ address, attempts: [{ geoapify: ok(geoapify), ola: ok({ ...ola, latitude: 12.5001 }) }], final: true });
const found = (address, name, extra) => maps(address, match(name, extra));

function assertPart(decision, message) {
  assert.deepEqual([decision.state, decision.reason], ['approximate', 'part-not-confirmed'], message);
  assert.ok(decision.point && PIN_REASONS.includes(decision.reason));
}

const PARTS = ['T2', 'T-2', 'Hangar 2', 'Hangar No. 2', 'Annexe', 'Old Building', 'Main Building', 'Cargo Bay', 'Hangar Two', 'Villa 5', 'पुराना भवन', 'ಹಳೆಯ ಕಟ್ಟಡ'];

// ── The defect: too generous ──────────────────────────────────────────────

test('both maps know only the campus: a part they do not name costs the exact pin, whatever it is called', () => {
  for (const part of PARTS) {
    assertPart(found(`${part}, ${PARK}, ${REST}`, PARK), `${part} first`);
    assertPart(found(`${PARK}, ${part}, ${REST}`, PARK), `${part} after the name`);
    assertPart(found(`${PARK}, 12 ${REST}`.replace('12', `${part}, 12`), PARK), `${part} before the house number`);
  }
});

test('a part the map names differently is never exact', () => {
  for (const [mine, theirs] of [['Annexe', 'Main Building'], ['Old Building', 'New Building'], ['T2', 'T3'], ['Hangar 2', 'Hangar 3'], ['Hangar 2', 'Hangar 21'], ['Hangar 23', 'Hangar 2/3'], ['Unit 7', 'Unit 8'], ['Annexe', 'New Annexe'], ['Hangar 2', 'Hangar 2 Road'], ['Cargo Bay', 'Cargo Bay 5'], ['Cargo Bay', 'New Cargo Bay'], ['Tech', 'Main Building']]) {
    assert.notEqual(found(`${mine}, ${PARK}, ${REST}`, `${theirs}, ${PARK}`).state, 'exact', `${mine} against ${theirs}`);
    assert.notEqual(found(`${mine}, ${PARK}, 12 ${REST}`, `${theirs}, ${PARK}`, { houseNumber: '12' }).state, 'exact', `${mine} against ${theirs}, same house number`);
  }
});

test('the same part of another campus is not the customer\'s', () => {
  for (const part of ['Hangar 2', 'Annexe', 'T2']) {
    assert.notEqual(found(`${part}, ${PARK}, ${REST}`, `${part}, Other Tech Park`).state, 'exact', part);
    assert.notEqual(found(`${part}, ${PARK}, ${REST}`, part, { formattedAddress: `${part}, Other Tech Park, Example Road, Demo Nagar - ${PIN}` }).state, 'exact', part);
  }
});

test('a name with unexplained words attached is not surely the building: nothing to choose over 1,000 m apart', () => {
  const far = { ...match('Sample Residency', { localities: ['Other Nagar'], formattedAddress: `Sample Residency, Other Nagar - ${PIN}` }), latitude: 12.53 };
  const at = (address) => decideIndia({ address, attempts: [{ geoapify: ok(match('Sample Residency')), ola: ok(far) }], final: true });
  assert.equal(at(`Sample Residency, ${REST}`).state, 'approximate');
  assert.equal(at(`New Sample Residency, ${REST}`).point, null);
});

test('one map that names the part is not enough', () => {
  for (const part of PARTS) {
    const address = `${part}, ${PARK}, ${REST}`;
    assert.equal(maps(address, match(`${part}, ${PARK}`), match(PARK)).state, 'approximate', part);
    assert.equal(maps(address, match(PARK), match(`${part}, ${PARK}`)).state, 'approximate', part);
  }
});

// ── The same cause: too strict ────────────────────────────────────────────

test('both maps name the part: exact, in the same or in another comma part', () => {
  for (const part of [...PARTS, 'Unit 7', 'Flat 101, Tower 5', 'Hangar 2, Cargo Bay', 'Unit 7, Hangar 2']) {
    for (const address of [`${part}, ${PARK}, ${REST}`, `${PARK}, ${part}, ${REST}`]) {
      for (const name of [`${part}, ${PARK}`, `${PARK}, ${part}`, `${PARK} (${part})`, `${PARK} - ${part}`]) {
        assert.equal(found(address, name).state, 'exact', `${address} | ${name}`);
      }
      assert.equal(found(address, PARK, { formattedAddress: `${part}, ${PARK}, Example Road, Demo Nagar - ${PIN}` }).state, 'exact', `${address} | in the map's address only`);
    }
    if (!part.includes(',')) assert.equal(found(`${part}, ${PARK}, ${REST}`, `${part} ${PARK}`).state, 'exact', `${part} ${PARK}, no comma`);
  }
  assert.equal(found(`Hangar 2, ${PARK}, ${REST}`, `Hangar No. 2, ${PARK}`).state, 'exact', 'written another way');
  assert.equal(found(`Annexe, ${PARK}, ${REST}`, PARK, { formattedAddress: `Annexe ${PARK} Example Road Demo Nagar ${PIN}` }).state, 'exact', 'a map without commas');
  assert.equal(found(`Hangar II, ${PARK}, ${REST}`, `Hangar 2, ${PARK}`).state, 'exact', 'written another way');
});

test('"T2" of a named campus is no house number, so the map\'s number does not contradict it', () => {
  for (const [part, number] of [['T2', '14'], ['Plot 9', '14']]) {
    assert.equal(found(`${part}, ${PARK}, ${REST}`, `${part}, ${PARK}`, { houseNumber: number }).state, 'exact', `${part} confirmed`);
  }
  assertPart(found(`T2, ${PARK}, ${REST}`, PARK, { houseNumber: '14' }), 'T2 omitted');
  assert.equal(found(`T2, ${REST}`, null, { houseNumber: '14' }).point, null, 'without a campus it is another house');
  assert.equal(found(`T2, ${REST}`, 'Example Road', { kind: 'street', houseNumber: '14' }).point, null);
  assert.equal(found(`12, ${PARK}, ${REST}`, PARK, { houseNumber: '14' }).point, null, 'and 12 is not 14');
});

// ── What may be left out ──────────────────────────────────────────────────

test('a flat, shop, room or floor is inside the building: a map may leave it out', () => {
  for (const inside of ['Flat 101', 'Flat No. 101', 'Flat B-101', 'Flat B 101', 'Shop 4', 'Shop No 4', 'Shop No. 4 & 5', 'Room 12', 'Suite 300', 'Office 5', 'Cabin 2', 'Office', '3rd Floor', 'Ground Floor', 'Lower Ground Floor', 'Floor 3', 'First Floor',
    '2nd and 3rd Floor', 'Shop 4, Ground Floor', 'Shop 4 Ground Floor', 'Flat 101, 3rd Floor']) {
    assert.equal(found(`${inside}, ${PARK}, ${REST}`, PARK).state, 'exact', inside);
    assert.equal(found(`Sample Residency, ${inside}, 12 ${REST}`, 'Sample Residency').state, 'exact', `${inside} after the name`);
  }
  // What stands beside the flat still has to be explained.
  for (const more of ['Flat 101 Annexe', 'Hangar 3rd Floor', 'Hangar 2 Floor 3', 'Flat 101 T2', 'Main Office', 'Post Office', 'Kaveri Apartments']) {
    assert.notEqual(found(`${more}, ${PARK}, ${REST}`, PARK).state, 'exact', more);
  }
});

test('a unit is inside a single building, but one of several on an estate', () => {
  assert.equal(found(`Unit 7, Sample Residency, ${REST}`, 'Sample Residency').state, 'exact');
  assert.equal(found(`Unit No. 7, Sample House, ${REST}`, 'Sample House').state, 'exact');
  for (const site of [PARK, 'Sample Techpark', 'Sample Estate', 'Sample Industrial Area', 'Sample Campus', 'Sample Township', 'Sample Compound', 'Sample SEZ']) {
    for (const unit of ['Unit 7', 'Unit No. 7']) {
      assertPart(found(`${unit}, ${site}, ${REST}`, site), `${unit}, ${site}`);
      assertPart(found(`${site}, ${unit}, ${REST}`, site), `${site}, ${unit}`);
      assert.equal(found(`${unit}, ${site}, ${REST}`, `Unit 7, ${site}`).state, 'exact', `${unit} confirmed, ${site}`);
    }
  }
});

test('a park or an estate that is only the locality does not make a single building a site', () => {
  for (const locality of ['Demo Park', 'Demo Enclave']) {
    const at = { localities: [locality], formattedAddress: `Sample Residency, Example Road, ${locality}, Testpur - ${PIN}` };
    for (const before of ['Unit 7', '12']) assert.equal(found(`${before}, Sample Residency, Example Road, ${locality}, Testpur ${PIN}`, 'Sample Residency', at).state, 'exact', `${before}, ${locality}`);
  }
});

test('a house number of the street may be left out; a plot of an estate may not', () => {
  for (const address of [`12, Sample Residency, ${REST}`, `Sample Residency, 12, ${REST}`, `Sample Residency, 12 ${REST}`, `Door No 12, Sample Residency, ${REST}`, `Sample Residency, Old No 12, New No 45, ${REST}`, `Plot No. 12, Sample Residency, ${REST}`,
    `${PARK}, 12 ${REST}`, `${PARK}, No. 12, ${REST}`]) {
    assert.equal(found(address, address.includes(PARK) ? PARK : 'Sample Residency').state, 'exact', address);
  }
  for (const number of ['Plot 12', 'Plot No. 12', 'House 12', '12', 'B-12']) {
    assertPart(found(`${number}, Sample Estate, ${REST}`, 'Sample Estate'), number);
    assert.equal(found(`${number}, Sample Estate, ${REST}`, 'Sample Estate', { houseNumber: number.replace(/^\D+ /, '') }).state, 'exact', `${number} confirmed`);
  }
  assertPart(found(`Plot 12, Example Road, Sample Estate, Demo Nagar, Testpur ${PIN}`, 'Sample Estate'), 'on a road of the estate');
  assertPart(found(`Sample Estate, Plot 12 ${REST}`, 'Sample Estate'), 'a plot is of the estate, wherever it stands');
  assertPart(found(`12 Example Road, Sample Estate, Demo Nagar, Testpur ${PIN}`, 'Sample Estate'), 'the road may be one inside the estate');
  assertPart(found(`Sample Residency 2, ${REST}`, 'Sample Residency'), 'the second building of that name');
  assertPart(found(`2.1, ${PARK}, ${REST}`, PARK), 'a number with a dot is not dropped unread');
  assertPart(found(`B-12, Sample Residency, ${REST}`, 'Sample Residency'), 'B may be a block');
});

test('a company or a person with a title is no place: the pin stays exact', () => {
  for (const who of ['Acme Pvt Ltd', 'Acme Services Private Limited', 'M/s Acme Ltd.', 'Acme LLP', 'Acme Inc', 'C/o Asha Test', 'c/o. Asha', 'Attn: Asha Test', 'Mr Test Person', 'Mrs. Test', 'Ms Test', 'Dr. Test Person', 'Shri Test', 'Smt. Test']) {
    assert.equal(found(`${who}, ${PARK}, ${REST}`, PARK).state, 'exact', who);
    assert.equal(found(`Flat 101, ${who}, Sample Residency, 12 ${REST}`, 'Sample Residency').state, 'exact', who);
  }
  for (const more of ['Acme Pvt Ltd Hangar 2', 'Hangar 2 Acme Pvt Ltd', 'Acme Pvt Ltd Annexe', 'Old Building Acme Pvt Ltd', 'C/o Asha Hangar 2', 'MS Building', 'Acme Pvt Ltd, Hangar 2']) {
    assertPart(found(`${more}, ${PARK}, ${REST}`, PARK), more);
  }
  for (const address of [`Annexe ${PARK} Acme Pvt Ltd 12 Example Road Demo Nagar Testpur ${PIN}`, `C/o Asha ${PARK} Annexe 12 Example Road Demo Nagar Testpur ${PIN}`, `Sample Residency, C/o Asha Hangar 2 ${REST}`]) {
    assert.notEqual(found(address, address.includes(PARK) ? PARK : 'Sample Residency').state, 'exact', address);
  }
});

test('a person or firm without a title cannot be told from a building: approximate', () => {
  for (const who of ['Test Person', 'Acme Traders']) assertPart(found(`${who}, Sample Residency, ${REST}`, 'Sample Residency'), who);
});

test('a landmark, and a locality or town before the street, are explained', () => {
  for (const extra of ['near Testing Hospital', '(opp. Testing Hospital)', 'Demo Nagar', 'Demo Nagar 2nd Stage', '2nd Stage Demo Nagar', 'Testpur', 'Karnataka', 'Bengaluru']) {
    assert.equal(found(`${PARK}, ${extra}, ${REST}`, PARK).state, 'exact', extra);
  }
  assertPart(found(`${PARK}, Kallpur, ${REST}`, PARK), 'no map knows Kallpur: it may be a building');
  assert.equal(found(`${PARK}, Kallpur, ${REST}`, PARK, { formattedAddress: `${PARK}, Kallpur, Example Road, Demo Nagar - ${PIN}` }).state, 'exact');
});

// ── The house number exception ────────────────────────────────────────────

test('found by house number: one unknown part is the name of the house, two are not', () => {
  const door = (address, extra = {}) => found(address, null, { houseNumber: '12', ...extra });
  for (const address of [`Sample Residency, 12 ${REST}`, `12, Sample Residency, ${REST}`, `12 Example Road, Sample Residency, Demo Nagar, Testpur ${PIN}`, `Flat 3, Sample Residency, 12 ${REST}`, `S R Nilaya, 12 ${REST}`, `Test Person, 12 ${REST}`, `12 ${REST}`,
    `Sample Residency 12 Example Road Demo Nagar Testpur ${PIN}`]) {
    assert.equal(door(address).state, 'exact', address);
  }
  for (const address of [`Hangar 2, Sample Park, 12 ${REST}`, `Annexe, Sample Residency, 12 ${REST}`, `Test Person, Sample Residency, 12 ${REST}`, `12 Example Road, Hangar 2, Sample Park, Demo Nagar, Testpur ${PIN}`,
    ...['Sample Residency', PARK].flatMap((name) => [`12 Example Road, ${name}, Annexe, Demo Nagar, Testpur ${PIN}`, `12 Example Road, Annexe, ${name}, Demo Nagar, Testpur ${PIN}`]),
    // One part, but it says which of several.
    `Hangar 2, 12 ${REST}`, `Hangar 12, 12 ${REST}`, `T2, 12 ${REST}`, `Old Building, 12 ${REST}`, `Annexe B, 12 ${REST}`, `Hangar 2 Sample Park 12 Example Road Demo Nagar Testpur ${PIN}`, `Plot 5, Sample Estate, 12 ${REST}`]) {
    assertPart(door(address), address);
  }
  // The map does give a name, and it is another one.
  for (const name of ['Blue Mart', 'Main Building']) assertPart(found(`Annexe, 12 ${REST}`, name, { houseNumber: '12' }), name);
  assert.equal(door(`Sample Residency, 12 ${REST}`, { name: '12 Example Road' }).state, 'exact', 'a name that is only the address');
});

// ── Other orders ──────────────────────────────────────────────────────────

test('without commas the same rule holds', () => {
  const at = (before) => `${before} Example Road Demo Nagar Testpur ${PIN}`;
  for (const part of ['Hangar 2', 'T2', 'Annexe', 'Old Building', 'Unit 7']) {
    for (const address of [at(`${part} ${PARK}`), at(`${PARK} ${part}`), at(`${PARK} ${part} 12`)]) {
      assert.notEqual(found(address, PARK).state, 'exact', address);
    }
    assert.equal(found(at(`${part} ${PARK}`), `${part}, ${PARK}`).state, 'exact', `${part} confirmed`);
    assert.equal(found(at(`${PARK} ${part}`), `${part}, ${PARK}`).state, 'exact', `${part} confirmed, other order`);
  }
  assert.equal(found(at(`${PARK} Hangar 2`), PARK, { formattedAddress: `Hangar 2, ${PARK}, Example Road, Demo Nagar - ${PIN}` }).state, 'exact', 'said in the map\'s address');
  assert.equal(found(`${PARK} 12, ${REST}`, PARK, { houseNumber: '12' }).state, 'exact', 'the map says 12 too');
  assert.notEqual(found(`Hangar 12 ${PARK}, ${REST}`, PARK, { houseNumber: '12' }).state, 'exact');
  for (const before of [PARK, `Flat 101 ${PARK}`, `${PARK} 12`, `Flat 101 3rd Floor ${PARK} 12`]) assert.equal(found(at(before), PARK).state, 'exact', before);
});

test('without a street, what stands before the locality must be explained', () => {
  const at = (before) => `${before}, Demo Nagar, Testpur ${PIN}`;
  const only = (address, name) => found(address, name, { street: null, formattedAddress: `${name}, Demo Nagar, Testpur - ${PIN}` });
  assert.equal(only(at(PARK), PARK).state, 'exact');
  assert.equal(only(at(`Flat 101, ${PARK}`), PARK).state, 'exact');
  for (const part of ['Hangar 2', 'Annexe', 'T2']) {
    assertPart(only(`${PARK}, Demo Nagar ${part}, Testpur ${PIN}`, PARK), `${part} beside the locality`);
    for (const address of [at(`${part}, ${PARK}`), at(`${PARK}, ${part}`), at(`${part} ${PARK}`), `Demo Nagar, ${part}, ${PARK}, Testpur ${PIN}`]) {
      assertPart(only(address, PARK), address);
      assert.equal(only(address, `${part}, ${PARK}`).state, 'exact', `${address} confirmed`);
    }
  }
});

test('the street first: a part before or after the building\'s name still counts', () => {
  for (const part of ['Hangar 2', 'Annexe', 'T2']) {
    for (const address of [`Example Road, ${part}, ${PARK}, Demo Nagar, Testpur ${PIN}`, `Example Road, ${PARK}, ${part}, Demo Nagar, Testpur ${PIN}`]) {
      assertPart(found(address, PARK), address);
      assert.equal(found(address, `${part}, ${PARK}`).state, 'exact', `${address} confirmed`);
    }
  }
  assertPart(found(`${PARK}, Example Road, Hangar 2, Demo Nagar, Testpur ${PIN}`, PARK), 'numbered, so no locality');
  assert.notEqual(found(`Example Road Sample Works Phase 2 Demo Nagar Testpur ${PIN}`, 'Sample Works').state, 'exact', 'Phase 2 of the works or of Demo Nagar');
  // A second locality after the street is not a building.
  assert.equal(found(`Testing Hospital, Example Road, Testing Hospital Road, Kallpur, Demo Nagar, Testpur ${PIN}`, 'Testing Hospital').state, 'exact');
  assert.equal(found(`${PARK}, Example Road, Kallpur, Demo Nagar, Testpur ${PIN}`, PARK).state, 'exact');
  assert.equal(found(`${PARK}, 12 Example Road, 2nd Cross, Kallpur Layout, Demo Nagar, Testpur ${PIN}`, PARK).state, 'exact');
});
