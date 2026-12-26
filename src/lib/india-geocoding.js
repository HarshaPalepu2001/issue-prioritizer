// Deciding what two maps' answers prove about an Indian address: an exact
// pin, an approximate one, or none. Pure functions, no Forge imports, no
// calls and no storage. The worker (src/pin-worker.js) asks Geoapify and Ola
// Maps together, up to MAX_ATTEMPTS times, and passes in what came back.
// Older visits keep chooseLocation (lib/geocoding.js); this file never
// touches them. Rules: the design of 23 December 2026, sections 2 and 5.
//
// An attempt is { geoapify: Outcome, ola: Outcome }, oldest first. Outcome is
//   { kind: 'ok' | 'empty' | 'temporary' | 'configuration' | 'invalid',
//     matches, parsedPostcode? }, or missing when that map was not asked.
// Matches come from parseGeoapifyEvidence and parseOlaEvidence.
//
// Each match is judged against the ORIGINAL address, whatever was searched:
//   dropped     no valid point in India, another country, or not the full
//               six-digit PIN; or it contradicts the address (Tower A for
//               Tower B, Gate 21 for Gate 2, another house number, stage,
//               sector or phase)
//   premises    the building itself: its name, or its house number on its
//               street, with every part the customer named. A part nobody can
//               explain ("Hangar 2", "Annexe": unexplainedParts) counts as one
//               the map must name too, so an unknown word costs the exact pin
//   campus      the building, but something is short: the tower or an unknown
//               part is not said, the name fits only in part, the street or
//               locality differs, or it is a plot number in a sector with no
//               street to check
//   landmark    a place the customer is only "opposite" or "near", when the
//               street or locality also fits
//   street      the customer's street in the customer's locality
//   locality    the customer's village or locality, when the address names no
//               building; never a city, district or PIN centre
// A map's answer in an attempt is its best such match (its own order between
// equals), so there are at most two per attempt.
//
// Exact: both answers of ONE attempt are 'premises', Geoapify at confidence
// MIN_EXACT_CONFIDENCE or more, at most AGREE_WITHIN_M apart (unrounded).
// Otherwise, after the last attempt (Harsha, 27 December 2026): the attempt
// whose two answers are least apart, and the better of that pair is the
// approximate pin; over MOST_APART_M apart there is no pin. What an attempt
// found comes first: two maps agreeing on the middle of the street are no
// nearer the customer than a building they place 80 m apart. Points are never
// averaged. Geoapify wins between equals.
//
// Reason codes (PIN_REASONS). The UI, metrics and audit give them words:
//   exact        maps-agree           both maps, one attempt, within 50 m
//   pending      more-attempts        not settled yet
//   approximate  one-map              only one map found the place
//                maps-apart           both did, over 50 m apart (apartM)
//                part-not-confirmed   both did, but not the tower, gate, block or
//                                     another part the customer named
//                evidence-short       both within 50 m, short of exact otherwise
//                                     (low confidence, another attempt, a
//                                     name or locality that fits in part)
//                landmark-only        only a landmark the address mentions
//                street-agreed        only the street, both maps within 50 m
//                                     (further apart: maps-apart)
//                locality-only        only the village or locality
//   unresolved   address-too-long     over MAX_ADDRESS_LENGTH characters
//                pin-missing          no six-digit PIN in the address
//                pin-conflict         two different PINs in the address
//                no-match             nothing found in India
//                pin-mismatch         found only outside the address's PIN
//                address-mismatch     found in the PIN, but not this place
//                street-unconfirmed   one map found the street, no more
//                maps-conflict        answers over 1 km apart in every attempt
//                country-unclear      not used here: for the worker, when
//                                     countryForLookup stays 'unknown'
//   unavailable  maps-unavailable     a map could not answer; a retry may help
//                maps-not-configured  a map has no working key

import {
  AGREE_WITHIN_M,
  metresBetween,
  MIN_EXACT_CONFIDENCE,
  normalisePostcode
} from './geocoding.js';
import {
  ABBREVIATIONS,
  callsVillage,
  cleanText,
  compareParts,
  coreName,
  findPhrase,
  houseKey,
  isAreaWord,
  isHouseName,
  isPlainName,
  isPlainRoad,
  joinPins,
  LANDMARK_AFTER,
  LANDMARK_BEFORE,
  localityWords,
  madeOf,
  MAX_ADDRESS_LENGTH,
  mentionsVillage,
  namesBuildingAs,
  namesPlace,
  readAddress,
  readPins,
  squash,
  unexplainedParts,
  without,
  withoutPhones,
  words
} from './india-address.js';

export const PIN_REASONS = Object.freeze([
  'maps-agree', 'more-attempts',
  'one-map', 'maps-apart', 'part-not-confirmed', 'evidence-short', 'landmark-only', 'street-agreed', 'locality-only',
  'address-too-long', 'pin-missing', 'pin-conflict', 'no-match', 'pin-mismatch', 'address-mismatch', 'street-unconfirmed', 'maps-conflict', 'country-unclear',
  'maps-unavailable', 'maps-not-configured'
]);

/** Paired attempts per lookup: six map calls at most. */
export const MAX_ATTEMPTS = 3;

/** Further apart than this, the maps have not found the place (Harsha, 27 December 2026). */
const MOST_APART_M = 1000;

// ── Which country ─────────────────────────────────────────────────────────

const STATES = ['andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat', 'haryana', 'himachal pradesh',
  'jharkhand', 'karnataka', 'kerala', 'madhya pradesh', 'maharashtra', 'manipur', 'meghalaya', 'mizoram', 'nagaland', 'odisha', 'orissa',
  'rajasthan', 'sikkim', 'tamil nadu', 'telangana', 'tripura', 'uttar pradesh', 'uttarakhand', 'west bengal', 'andaman and nicobar islands',
  'jammu and kashmir', 'ladakh', 'lakshadweep', 'puducherry', 'pondicherry'].map(words);
// Places that also exist abroad, or are only a city: they count with a PIN.
const CITIES = ['punjab', 'delhi', 'new delhi', 'chandigarh', 'mumbai', 'bombay', 'navi mumbai', 'thane', 'pune', 'nagpur', 'nashik', 'bengaluru',
  'bangalore', 'mysuru', 'mysore', 'mangaluru', 'hubballi', 'chennai', 'madras', 'coimbatore', 'madurai', 'salem', 'tiruchirappalli', 'hyderabad',
  'secunderabad', 'warangal', 'visakhapatnam', 'vijayawada', 'kolkata', 'calcutta', 'howrah', 'ahmedabad', 'surat', 'vadodara', 'rajkot', 'jaipur',
  'jodhpur', 'udaipur', 'lucknow', 'kanpur', 'varanasi', 'agra', 'noida', 'greater noida', 'ghaziabad', 'gurugram', 'gurgaon', 'faridabad', 'indore',
  'bhopal', 'patna', 'ranchi', 'raipur', 'bhubaneswar', 'cuttack', 'guwahati', 'kochi', 'thiruvananthapuram', 'kozhikode', 'thrissur', 'ludhiana',
  'amritsar', 'dehradun', 'srinagar', 'jammu', 'shimla', 'panaji'].map(words);
const INDIA = ['india', 'bharat', 'भारत'];
const INDIAN_WORDS = new Set([...STATES, ...CITIES].flat().concat(INDIA));
const INDIAN_PLACES = [...STATES, ...CITIES].map(squash).concat(INDIA);

/** Every other country's English name, and the usual short ones, as word lists. */
const FOREIGN = (() => {
  const regions = new Intl.DisplayNames(['en'], { type: 'region' });
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const codes = letters.flatMap((a) => letters.map((b) => a + b)).filter((code) => !['IN', 'ZZ', 'XA', 'XB', 'UN', 'EU', 'EZ'].includes(code));
  const listed = codes.map((code) => [code, regions.of(code)]).filter(([code, name]) => name && name !== code).map(([, name]) => name.replace(/\s*\(.*\)/, ''));
  return [...listed, 'uk', 'england', 'scotland', 'wales', 'great britain', 'usa', 'us', 'america', 'uae', 'hong kong', 'macau', 'burma', 'korea', 'turkey', 'holland']
    .map(words);
})();

// "London E13 0QU", but not "C12 4th Cross".
const UK_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*(?!\d(?:ST|ND|RD|TH)\b)\d[ABD-HJLNP-UW-Z]{2}\b/i;

const isSame = (a, b) => squash(a) === squash(b);
const endsWith = (list, tail) => list.length >= tail.length && tail.every((word, i) => list[list.length - tail.length + i] === word);

/** What the address itself says: 'in', 'other', 'both' or null. */
function countryInText(address, { segments, pins }) {
  const last = segments.at(-1) ?? [];
  const named = INDIA.includes(last.at(-1)) && !['of', 'little', 'air'].includes(last.at(-2));
  const place = segments.some((list) => STATES.some((name) => isSame(list, name)))
    || (pins.length > 0 && [...STATES, ...CITIES].some((name) => endsWith(last, name) || segments.some((list) => isSame(list, name))));
  const india = named || place;
  const foreign = FOREIGN.some((name) => isSame(last, name)) || (!pins.length && UK_POSTCODE.test(cleanText(address)));
  if (india) return foreign ? 'both' : 'in';
  return foreign || FOREIGN.some((name) => endsWith(last, name)) ? 'other' : null;
}

/**
 * Whether an address is in India: 'in' (ask both maps and decideIndia),
 * 'other' (Geoapify only, the overseas rules) or 'unknown'.
 *
 * What the address says comes first: a country, an Indian state, or an
 * Indian city with a PIN. Six digits alone, or the space's country alone,
 * prove nothing. So leave `match` out before any map was asked; 'unknown'
 * then means "ask Geoapify first, as the first call of attempt 1". Then pass
 * its first match, or null when it had none or failed; 'unknown' then means
 * the address needs to be clearer (reason 'country-unclear').
 *
 * A match counts only when it fits the address: the same postcode, or a
 * place the address names. A map searching near the space finds something
 * there for any text. When no match fits, an Indian space and a six-digit
 * PIN together are enough to ask Ola, so a Geoapify failure does not end the
 * lookup.
 */
export function countryForLookup({ address, spaceCountry, match }) {
  const facts = readAddress(address);
  const told = countryInText(address, facts);
  if (told === 'in' || told === 'other') return told;
  if (match === undefined || !facts.segments.length) return 'unknown';

  const country = typeof match?.countryCode === 'string' ? match.countryCode.toLowerCase() : null;
  const postcode = normalisePostcode(match?.postcode);
  const samePin = facts.pins.includes(postcode);
  const placeNamed = [...(match?.localities ?? []), match?.city, match?.district, match?.state]
    .some((place) => place && namesPlace(facts.segments, words(place)));

  if (country === 'in' && (samePin || placeNamed)) return 'in';
  if (country && country !== 'in') {
    if (samePin) return 'other';
    // The overseas rules ask for the postcode on both sides, so this is safe.
    if (!facts.pins.length) return placeNamed || country === spaceCountry ? 'other' : 'unknown';
    if (placeNamed && !postcode) return 'unknown';
  }
  return told === null && spaceCountry === 'in' && facts.pins.length === 1 ? 'in' : 'unknown';
}

// ── What to search ────────────────────────────────────────────────────────

const NOT_IN_WORD = '(?<![\\p{L}\\p{M}\\p{N}])';
const WORD_ENDS = '(?![\\p{L}\\p{M}\\p{N}])';
const anyOf = (phrases) => phrases.map((phrase) => phrase.replaceAll(' ', '\\s+')).join('|');
const ABBREVIATION = new RegExp(`${NOT_IN_WORD}(${Object.keys(ABBREVIATIONS).join('|')})${WORD_ENDS}\\.?`, 'giu');
const FROM_LANDMARK = new RegExp(`${NOT_IN_WORD}(?:${anyOf(LANDMARK_BEFORE)})${WORD_ENDS}.*$`, 'iu');
const TO_LANDMARK = new RegExp(`^.*?${NOT_IN_WORD}(?:${anyOf(LANDMARK_AFTER)})${WORD_ENDS}`, 'iu');
const FLOOR = new RegExp(`${NOT_IN_WORD}(?:(?:\\d+(?:st|nd|rd|th)?|ground|first|second|third|fourth|fifth|top)\\s+floor|floor\\s*(?:no\\.?)?[\\s:-]*\\d+)${WORD_ENDS}`, 'giu');
const DIRECTIONS = /^\s*(?:please|pls|kindly|call|contact|ask|take|turn|go|come|from)(?![\p{L}\p{N}])/iu;

/** Commas and spaces in order, no empty parts. */
const tidy = (value) => value.split(/[,;\n\r]+/).map((part) => part.replace(/\s+/g, ' ').trim()).filter((part) => /[\p{L}\p{N}]/u.test(part)).join(', ');

function normalisedQuery(address) {
  const spaced = cleanText(address)
    .replace(/(?<![\p{L}])b\/h(?![\p{L}])/giu, 'Behind')
    .replace(/(\d)\s*ft(?![\p{L}])\.?/giu, '$1 Feet')
    .replace(ABBREVIATION, (_, word) => ABBREVIATIONS[word.toLowerCase()]);
  return tidy(joinPins(spaced));
}

/** The query without landmarks, floors, phone numbers and spoken directions. */
function focusedQuery(query) {
  const pins = readPins(query);
  const keepsPin = (before, after) => pins.every((pin) => !before.includes(pin) || after.includes(pin));
  const parts = withoutPhones(query).split(',').map((part) => {
    // Only what can go without taking the PIN, and the town before it, along.
    const drop = (from, pattern) => {
      const to = from.replace(pattern, ' ');
      return keepsPin(from, to) ? to : from;
    };
    if (DIRECTIONS.test(part) && keepsPin(part, '')) return '';
    return drop(drop(drop(part, TO_LANDMARK), FROM_LANDMARK), FLOOR);
  });
  return tidy(parts.join(','));
}

/**
 * Two shorter searches, for maps that mix up the whole address: the building
 * with only its town and PIN, and the house on its street without the
 * building's name. Only those the address has.
 */
function halves(query) {
  const parts = query.split(', ');
  const read = parts.map((part) => readAddress(part));
  const isName = (part) => !/\d/.test(part) && coreName(words(part)).length > 0;
  const street = read.findIndex(({ streets }) => streets.length);
  // "12 Example Road" or "12, Example Road".
  const house = read[street - 1]?.houses.length ? street - 1 : street;
  const upTo = street < 0 ? 1 : house;
  if (!parts.slice(0, upTo).some(isName)) return [];
  const town = parts.findIndex((part) => readPins(part).length) - 1;
  return [
    [...parts.slice(0, upTo), ...parts.slice(Math.max(upTo, town))],
    read[house]?.houses.length ? parts.slice(house) : []
  ].map((half) => half.join(', '));
}

/**
 * The searches for an Indian address, at most MAX_ATTEMPTS: the address
 * exactly as written, the same tidied (spacing, commas, abbreviations with
 * one meaning), that without landmarks, floors, phone numbers and directions,
 * and, when these are fewer than three, its halves. Gates, towers, blocks and
 * house numbers stay in all but the halves; answers are judged by the whole
 * address whatever was searched.
 *
 * Only different searches are listed, so the list can be shorter than the
 * attempts. Attempt n uses queries[n]. Past the end of the list there is
 * nothing new to ask: another attempt is only worth it to repeat the last
 * search after a 'temporary' outcome. Empty for a blank or too long address:
 * decideIndia then says why without a map call.
 */
export function queriesForIndia(address) {
  if (typeof address !== 'string' || !address.trim() || address.length > MAX_ADDRESS_LENGTH) return [];
  const normalised = normalisedQuery(address);
  const focused = focusedQuery(normalised);
  return [...new Set([address, normalised, focused, ...halves(focused)])].filter((query) => query.trim()).slice(0, MAX_ATTEMPTS);
}

// ── One match against the address ─────────────────────────────────────────

const LEVEL = { locality: 1, street: 2, landmark: 3, campus: 4, premises: 5 };

// India with its islands, a little generous. Swapped coordinates fall outside.
const inIndia = (point) => point.latitude >= 6 && point.latitude <= 37.7 && point.longitude >= 68 && point.longitude <= 97.8;

const kindOf = (match) => match.kind ?? { exact: 'building', street: 'street' }[match.precision] ?? 'area';

/** 'match' (with the customer's streets as the map reads them), 'differs', or 'unsaid' when either side names no street. */
function compareStreet(facts, match, theirs) {
  const name = words(match.street ?? (kindOf(match) === 'street' ? match.name : ''));
  if (!facts.streets.length) return { status: 'unsaid' };
  const explains = (list, extra) => extra.every((word) => list.has(word));
  const theirWords = new Set(words([match.name, ...(match.localities ?? []), match.city].filter(Boolean).join(' ')));

  let own = null;
  const index = facts.streets.findIndex(({ words: mine, segment, start }) => {
    own = mine;
    if (!name.length) return theirs.segments.some((list) => findPhrase(list, mine));
    if (isSame(mine, name)) return true;
    // "Demo Nagar 100 Feet Road" is "100 Feet Road" when the address also says Demo Nagar.
    if (endsWith(name, mine)) {
      const elsewhere = new Set(facts.segments.flatMap((list, i) => (i === segment ? list.slice(0, start) : list)));
      return explains(elsewhere, name.slice(0, -mine.length));
    }
    own = name;
    return endsWith(mine, name) && explains(theirWords, mine.slice(0, -name.length));
  });
  if (index >= 0) {
    const isPlain = isPlainRoad(facts.streets[index].words);
    // Without commas, words before the road were read as part of its name.
    const streets = facts.streets.map((road, i) => (i === index ? { ...road, start: road.end - own.length, words: own } : road));
    // The house is on the road written first; "Example Road, 2nd Cross" is on the cross, not the road.
    const isDoor = index === 0 && (isPlain || !facts.streets.some((road) => isPlainRoad(road.words)));
    return { status: 'match', isPlain, isDoor, streets };
  }
  return { status: name.length ? 'differs' : 'unsaid' };
}

/** The most words in a locality's name; keeps a very long address cheap to read. */
const LONGEST_PLACE = 4;

/**
 * The places a run of words may name. Without commas it can hold several, so
 * parts of it count too, unless that cuts off a word that matters ("Demo
 * Nagar" from "Demo Nagar East") or leaves too little to compare.
 */
function placesIn(run) {
  const parts = run.flatMap((_, start) => run.slice(start, start + LONGEST_PLACE).map((__, more) => [start, start + more + 1]));
  return [[0, run.length], ...parts]
    .filter(([start, end], i) => i === 0
      || (squash(run.slice(start, end)).length >= 6 && !isAreaWord(run[start - 1]) && !isAreaWord(run[end]) && !run.slice(start, end).every(isAreaWord)))
    .map(([start, end]) => run.slice(start, end));
}

/** 'match', 'differs', 'unnamed' (the customer named none) or 'unsaid' (the map did not). */
function compareLocality(facts, match, theirs) {
  const localities = (match.localities ?? []).map(words).filter((list) => list.length);
  if (localities.some((place) => namesPlace(facts.segments, place))) return 'match';

  const known = new Set([...INDIAN_WORDS, ...words([match.city, match.district, match.state].filter(Boolean).join(' '))]);
  const mine = localityWords(facts, known);
  if (!mine.length) return 'unnamed';
  if (mine.flatMap(placesIn).some((place) => namesPlace(theirs.segments, place))) return 'match';
  return localities.length ? 'differs' : 'unsaid';
}

/**
 * 'match', 'differs' or 'unsaid'; "12" against "12/3" or "12A" is unsaid, and
 * so is a "Plot 9" in the map's name for the place. 'unclear' when only a
 * "T2" stands against the map's "14": another house, or a part of a campus.
 */
function compareHouse(facts, match, named) {
  const theirs = houseKey(match.houseNumber);
  if (!theirs || !facts.houses.length) return 'unsaid';
  if (facts.houses.includes(theirs)) return 'match';
  const extendsIt = (long, short) => long.startsWith(short) && !/\d/.test(long[short.length]);
  const isClose = facts.houses.some((mine) => extendsIt(mine, theirs) || extendsIt(theirs, mine));
  const others = facts.houses.filter((mine) => !named.houses.includes(mine));
  if (isClose || !others.length || facts.units.includes(theirs)) return 'unsaid';
  return others.every((mine) => facts.codes.includes(mine)) ? 'unclear' : 'differs';
}

/** What a match says around the building: its street, locality, city, district and state, as word lists. */
const surroundings = (match) => [match.street, ...(match.localities ?? []), match.city, match.district, match.state].filter(Boolean).map(words);

/**
 * How the customer names a match's building:
 *   core      the name without its tower, gate and phase; [] when it is only
 *             a street's, a place's or a kind of building
 *   status    'full', 'partial' (see namesBuildingAs) or 'none'
 *   phrases   the customer's words that do
 *   pieces    the comma parts of the map's name, without street and places;
 *             none when the map gives no building name
 * A name in parts ("Hangar 2, Sample Tech Park") is the customer's when every
 * part is, in whatever order they stand.
 */
function compareName(facts, match, named, confirmsArea) {
  const around = surroundings(match);
  const known = new Set([...INDIAN_WORDS, ...around.flat()]);
  const pieces = without(named.segments, [...around, words(match.houseNumber)]);
  const name = coreName(words(match.name));
  const core = isPlainName(name) || around.some((other) => isSame(other, name)) ? [] : name;
  const status = core.length ? namesBuildingAs(facts, core, known, confirmsArea) : 'none';
  if (status === 'full') return { core, status, phrases: [core], pieces };

  const cores = pieces.map(coreName).filter((piece) => piece.length);
  const own = cores.map((piece) => (namesBuildingAs(facts, piece, known, confirmsArea) === 'full' ? [piece]
    : madeOf(piece, facts, [...around, words(match.houseNumber), ...cores.filter((other) => other !== piece)])));
  if (own.every(Boolean) && cores.some((piece) => !isPlainName(piece))) return { core, status: 'full', phrases: own.flat(), pieces };
  return { core, status, phrases: status === 'none' ? [] : [core], pieces };
}

/** The parts of the customer's address that a match for its building does not explain (unexplainedParts). */
function leftOutBy(match, facts, { phrases, pieces, theirParts }) {
  const around = surroundings(match);
  const places = new Set([...INDIAN_PLACES, ...around.slice(match.street ? 1 : 0).map(squash)]);
  return unexplainedParts(facts, {
    names: phrases,
    // As the map writes them, and what stands beside the name, street and places.
    texts: [...theirParts.segments, ...without(theirParts.segments, [...pieces.map(coreName), ...around, words(match.houseNumber)])],
    parts: theirParts,
    isPlace: (list) => places.has(squash(list)),
    street: words(match.street),
    house: houseKey(match.houseNumber)
  });
}

/** Whether a match is the village or locality the address asks for. */
function isWantedPlace(facts, match, kind) {
  const name = words(match.name ?? match.localities?.[0] ?? match.city);
  if (facts.namesBuilding || !name.length) return false;
  if (mentionsVillage(facts.segments)) {
    // A village with the name of its district cannot be told from the district's centre.
    const isCentre = kind === 'city' && [match.district, match.state].filter(Boolean).some((place) => isSame(words(place), name));
    return callsVillage(facts.segments, name) && !isCentre;
  }
  return kind === 'locality' && !facts.houses.length && !facts.streets.length && namesPlace(facts.segments, name);
}

/**
 * What a match proves: { drop } with why it cannot be used ('point', 'pin'
 * or 'address'), or the evidence { level, detail, confirmsParts, isConfident }.
 */
function judge(facts, match, source) {
  if (!Number.isFinite(match?.latitude) || !Number.isFinite(match?.longitude) || !inIndia(match) || match.countryCode !== 'in') return { drop: 'point' };
  if (normalisePostcode(match.postcode) !== facts.pins[0]) return { drop: 'pin' };

  const kind = kindOf(match);
  const theirs = readAddress(match.formattedAddress);
  const named = readAddress(match.name);
  const theirParts = readAddress(`${match.name ?? ''}, ${match.formattedAddress ?? ''}`);
  const confirmsArea = compareParts(facts.area, theirParts.area) === 'match';
  const confirmsParts = compareParts(facts.premises, theirParts.premises) === 'match' && compareParts(facts.ownArea, theirParts.area) === 'match';
  const house = compareHouse(facts, match, named);
  const isBuilding = kind === 'building' || kind === 'venue';
  if (house === 'differs' || (house === 'unclear' && !isBuilding) || compareParts(facts.premises, theirParts.premises) === 'conflict' || compareParts(facts.area, theirParts.area) === 'conflict') {
    return { drop: 'address' };
  }

  const street = compareStreet(facts, match, theirs);
  const locality = compareLocality(facts, match, theirs);
  const evidence = (level, extra = {}) => ({
    source,
    point: { latitude: match.latitude, longitude: match.longitude },
    level,
    confirmsParts,
    isConfident: source !== 'geoapify' || (Number.isFinite(match.confidence) && match.confidence >= MIN_EXACT_CONFIDENCE),
    ...extra
  });

  if (kind === 'locality' || kind === 'city') return isWantedPlace(facts, match, kind) ? evidence(LEVEL.locality, { detail: 0 }) : { drop: 'address' };
  if (!isBuilding && kind !== 'street') return { drop: 'address' };

  if (isBuilding) {
    const mine = { ...facts, streets: street.streets ?? facts.streets };
    const { core, status, phrases, pieces } = compareName(mine, match, named, confirmsArea);
    // Every layout has a 5th Cross: a road like that needs its locality too.
    const byHouse = house === 'match' && street.isDoor && locality !== 'differs' && (!street.isPlain || locality === 'match');
    // "Plot 12, Sector 62": planned towns have no street to check, so approximate at best.
    const byPlot = house === 'match' && !facts.streets.length && facts.area.size > 0 && confirmsArea && locality !== 'differs';

    if (status !== 'none' || byHouse || byPlot) {
      const fits = street.status !== 'differs' && locality !== 'differs';
      // A tower the customer never named is the map's guess.
      const addsPart = [...named.premises.keys()].some((part) => !facts.premises.has(part));
      const unexplained = leftOutBy(match, mine, { phrases, pieces, theirParts });
      // Words attached to the name are no doubt once each is explained.
      const byName = status === 'full' || (status === 'partial' && !unexplained.length);
      const isIdentified = byName || byHouse;
      // "Sample Residency, 12 Example Road" against the map's "12 Example Road".
      const isExplained = !unexplained.length || (byHouse && !pieces.length && isHouseName(unexplained));
      const isPremises = isIdentified && fits && confirmsParts && isExplained && !addsPart;
      const facets = [byName, house === 'match', street.status === 'match', locality === 'match', facts.premises.size > 0 && confirmsParts];
      return evidence(isPremises ? LEVEL.premises : LEVEL.campus, {
        detail: facets.filter(Boolean).length,
        confirmsParts: confirmsParts && isExplained
      });
    }
    if (house === 'unclear') return { drop: 'address' };
    if (core.length && facts.landmarks.some((list) => findPhrase(list, core))) {
      const facets = [street.status === 'match', locality === 'match'].filter(Boolean).length;
      return facets ? evidence(LEVEL.landmark, { detail: facets }) : { drop: 'address' };
    }
  }
  return street.status === 'match' && locality === 'match' ? evidence(LEVEL.street, { detail: 0 }) : { drop: 'address' };
}

// ── The decision ──────────────────────────────────────────────────────────

const SOURCES = ['geoapify', 'ola'];
const apart = (a, b) => metresBetween(a.point, b.point);
const strength = (evidence) => [evidence.level, evidence.detail, evidence.isConfident ? 1 : 0];
/** Above 0 when `a` is the better evidence, 0 when they are equal. */
function compare(a, b) {
  const [mine, theirs] = [strength(a), strength(b)];
  const at = mine.findIndex((value, i) => value !== theirs[i]);
  return at < 0 ? 0 : mine[at] - theirs[at];
}
/** The best of a list; the earlier one of equals. */
const best = (list) => list.reduce((top, one) => (!top || compare(one, top) > 0 ? one : top), null);

const decision = (state, reason, chosen = null, apartM = null) =>
  ({ state, source: chosen?.source ?? null, point: chosen ? { ...chosen.point } : null, reason, apartM });

/** Both answers of one attempt prove the same building within 50 m, or null. */
function exactFrom([geoapify, ola]) {
  if (!geoapify || !ola || geoapify.level !== LEVEL.premises || ola.level !== LEVEL.premises || !geoapify.isConfident) return null;
  const apartM = apart(geoapify, ola);
  return apartM <= AGREE_WITHIN_M ? decision('exact', 'maps-agree', compare(ola, geoapify) > 0 ? ola : geoapify, apartM) : null;
}

/** One map's answers alone: its best, unless an equal one says the place is somewhere else. */
function fromOneMap(all) {
  const pick = best(all);
  if (all.some((one) => compare(one, pick) === 0 && apart(one, pick) > MOST_APART_M)) return decision('unresolved', 'maps-conflict');
  if (pick.level === LEVEL.street) return decision('unresolved', 'street-unconfirmed');
  return decision('approximate', { [LEVEL.landmark]: 'landmark-only', [LEVEL.locality]: 'locality-only' }[pick.level] ?? 'one-map', pick);
}

/** No attempt was exact: the approximate pin, or why there is none (see the top of the file). */
function fallback(answers) {
  const bests = SOURCES.map((_, i) => best(answers.map((pair) => pair[i]).filter(Boolean)));
  if (!bests.every(Boolean)) return fromOneMap(answers.flat().filter(Boolean));

  // When the maps never answered the same search, their best answers are the pair.
  const together = answers.filter((pair) => pair.every(Boolean));
  const pairs = (together.length ? together : [bests]).map(([geoapify, ola]) => ({
    pick: compare(ola, geoapify) > 0 ? ola : geoapify,
    apartM: apart(geoapify, ola),
    confirmsParts: geoapify.confirmsParts && ola.confirmsParts
  }));
  const near = pairs.filter(({ apartM }) => apartM <= MOST_APART_M);
  if (!near.length) return decision('unresolved', 'maps-conflict', null, Math.min(...pairs.map(({ apartM }) => apartM)));

  const [{ pick, apartM, confirmsParts }] = near.sort((a, b) => b.pick.level - a.pick.level || a.apartM - b.apartM);
  const reason = { [LEVEL.landmark]: 'landmark-only', [LEVEL.locality]: 'locality-only' }[pick.level]
    ?? (apartM > AGREE_WITHIN_M ? 'maps-apart' : pick.level === LEVEL.street ? 'street-agreed' : confirmsParts ? 'evidence-short' : 'part-not-confirmed');
  return decision('approximate', reason, pick, apartM);
}

/**
 * What the attempts so far prove about an Indian address (see the top of the
 * file): { state, source, point, reason, apartM }.
 *   state   'exact' as soon as one attempt qualifies. Otherwise 'pending'
 *           while `final` is false, and 'approximate', 'unresolved' or
 *           'unavailable' once it is true.
 *   apartM  unrounded metres between the two maps when both gave a usable
 *           answer, else null.
 * An address that is too long or has not exactly one PIN can never qualify,
 * whatever the maps say or fail to say. Ask with no attempts and `final` true
 * to find that out before spending a call.
 */
export function decideIndia({ address, attempts, final }) {
  const facts = readAddress(address);
  const tried = (Array.isArray(attempts) ? attempts : []).map((attempt) => attempt ?? {});
  const judged = facts.pins.length === 1
    ? tried.map((attempt) => SOURCES.map((source) => {
      const matches = attempt[source]?.kind === 'ok' && Array.isArray(attempt[source].matches) ? attempt[source].matches : [];
      return matches.map((match) => judge(facts, match, source));
    }))
    : [];
  const answers = judged.map((pair) => pair.map((list) => best(list.filter((one) => !one.drop))));

  for (const pair of answers) {
    const exact = exactFrom(pair);
    if (exact) return exact;
  }
  if (!final) return decision('pending', 'more-attempts');
  if (facts.isTooLong) return decision('unresolved', 'address-too-long');
  if (facts.pins.length !== 1) return decision('unresolved', facts.pins.length ? 'pin-conflict' : 'pin-missing');

  const result = answers.flat().some(Boolean) ? fallback(answers) : null;
  if (result?.point) return result;

  // Nothing to use. If a map could not answer, that is why, unless both maps
  // did give usable answers and these conflict.
  const kinds = tried.flatMap((attempt) => SOURCES.map((source) => attempt[source]?.kind).filter(Boolean));
  const bothAnswered = SOURCES.every((_, i) => answers.some((pair) => pair[i]));
  const failed = kinds.filter((kind) => kind === 'temporary' || kind === 'configuration');
  if ((failed.length && !bothAnswered) || !kinds.length) {
    return decision('unavailable', failed.length && failed.every((kind) => kind === 'configuration') ? 'maps-not-configured' : 'maps-unavailable');
  }
  if (result) return result;
  const drops = new Set(judged.flat(2).map(({ drop }) => drop));
  return decision('unresolved', drops.has('address') ? 'address-mismatch' : drops.has('pin') ? 'pin-mismatch' : 'no-match');
}
