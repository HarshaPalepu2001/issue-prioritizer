// Reading an Indian address as people type it: its PIN code, the parts that
// say which building, gate, street and locality is meant, and the landmarks
// it only mentions. Pure text work, no Forge imports, no calls. Used by
// lib/india-geocoding.js on the customer's address and on what a map answers,
// so both sides are read by the same rules.
//
// Everything is compared as whole words ("Gate 2" is not "Gate 21"), in lower
// case, with common abbreviations written out. What cannot be read is not
// guessed at: unexplainedParts lists it, and that costs the exact pin.

// ── Characters ────────────────────────────────────────────────────────────

// Zero of each Indian script's digits (Devanagari to Malayalam).
const SCRIPT_ZEROS = [0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66];

/** One form per character: full-width letters, script digits, dashes, invisible marks. */
export function cleanText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u0966-\u0d6f]/g, (char) => {
      const digit = SCRIPT_ZEROS.map((zero) => char.charCodeAt(0) - zero).find((n) => n >= 0 && n <= 9);
      return digit === undefined ? char : String(digit);
    })
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00ad\u200b\ufeff]/g, '');
}

// ── PIN code ──────────────────────────────────────────────────────────────

const PHONE_LABEL = '(?:(?<![\\p{L}])(?:ph|phone|tel|telephone|mob|mobile|cell|contact|call|whatsapp|fax)(?![\\p{L}])[\\s.:#-]*(?:(?:no|number)[\\s.:#-]*)?)';
const PHONE = new RegExp([
  // Ten digits after +91, however they are grouped.
  `${PHONE_LABEL}?\\+91(?:[\\s-]*\\d){10}(?!\\d)`,
  // A mobile number: 10 digits from 6 to 9, whole or as 5-5, 3-3-4 or 4-3-3.
  `${PHONE_LABEL}?(?<!\\d)(?:91[\\s-]*|0)?[6-9](?:\\d{9}|\\d{4}[\\s-]\\d{5}|\\d{2}[\\s-]\\d{3}[\\s-]\\d{4}|\\d{3}[\\s-]\\d{3}[\\s-]\\d{3})(?!\\d)`,
  // A landline with its area code (11 digits), and toll-free numbers.
  `${PHONE_LABEL}?(?<!\\d)0(?:\\d{2}[\\s-]*\\d{8}|\\d{3}[\\s-]*\\d{7}|\\d{4}[\\s-]*\\d{6})(?!\\d)`,
  `${PHONE_LABEL}?(?<!\\d)1[89]00[\\s-]?\\d{3}[\\s-]?\\d{3,4}(?!\\d)`,
  // Anything of 6 to 8 digits that is called a phone number.
  `${PHONE_LABEL}(?:\\d{3,5}[\\s-])?\\d{6,8}(?!\\d)`
].join('|'), 'giu');

// Six digits, one optional gap, not part of a longer number or a decimal.
const SIX_DIGITS = /(?<!\d)(?<!\d[./])[1-9]\d{2}\s{0,2}\d{3}(?!\d)(?!\.\d)/g;
const NUMBERED = '(?:plot|flat|door|house|shop|unit|site|khata|katha|survey|sy|consumer|customer|order|account|meter|ref|reference|ticket|invoice|h|d)';
// "Khata No. 123456", "#123456": never a PIN. "Plot 123456": only when nothing else is.
const NUMBERED_FOR_SURE = new RegExp(`(?:(?<![\\p{L}])${NUMBERED}[\\s.]*(?:no|number|num|id|#)|#)[\\s.:#-]*$`, 'iu');
const NUMBERED_PERHAPS = new RegExp(`(?<![\\p{L}])${NUMBERED}[\\s.:-]*$`, 'iu');

/** The text without its phone numbers. */
export const withoutPhones = (value) => value.replace(PHONE, ' ');

/** Where the PIN codes are in cleaned, phone-free text: [{ pin, index, length }]. */
function findPins(value) {
  const sure = [];
  const perhaps = [];
  for (const match of value.matchAll(SIX_DIGITS)) {
    const before = value.slice(0, match.index);
    if (NUMBERED_FOR_SURE.test(before)) continue;
    const found = { pin: match[0].replace(/\s/g, ''), index: match.index, length: match[0].length };
    (NUMBERED_PERHAPS.test(before) ? perhaps : sure).push(found);
  }
  return sure.length ? sure : perhaps;
}

/**
 * The different PIN codes written in an address. One is its PIN; none or
 * several cannot be checked against a map. Phone numbers, plot and account
 * numbers and typed coordinates are not PINs.
 */
export function readPins(address) {
  return [...new Set(findPins(withoutPhones(cleanText(address))).map(({ pin }) => pin))];
}

/** The text with each PIN written without a gap ("560 999" → "560999"). */
export function joinPins(value) {
  return findPins(value).reduceRight(
    (result, { pin, index, length }) => result.slice(0, index) + pin + result.slice(index + length), value);
}

// ── Words ─────────────────────────────────────────────────────────────────

/** Abbreviations with one meaning in an address. "St", "Dr" and "Sec" have two. */
export const ABBREVIATIONS = {
  rd: 'Road', ave: 'Avenue', ln: 'Lane', hwy: 'Highway', crs: 'Cross', blvd: 'Boulevard',
  apt: 'Apartment', apts: 'Apartments', appt: 'Apartment', appts: 'Apartments', bldg: 'Building', blk: 'Block', twr: 'Tower',
  flr: 'Floor', opp: 'Opposite', nr: 'Near', adj: 'Adjacent', extn: 'Extension', lyt: 'Layout', ngr: 'Nagar', clny: 'Colony',
  hsg: 'Housing', soc: 'Society', indl: 'Industrial', vill: 'Village', dist: 'District', tq: 'Taluk',
  mkt: 'Market', hosp: 'Hospital', jn: 'Junction', jnc: 'Junction', stn: 'Station', univ: 'University'
};

const setOf = (words) => new Set(words.split(' '));
const ROAD = setOf('road street lane cross main marg avenue highway salai path gali galli sarani boulevard bypass expressway');
// Words after which a name is a place around the building, not the building.
const LOCALITY_NAME = setOf('nagar layout colony extension circle junction signal');
const AROUND = new Set([...LOCALITY_NAME, ...setOf('stop station metro market flyover bridge')]);
/** Buildings a map can be expected to know. */
const BUILDING = setOf('apartment residency residence tower towers building complex mall plaza hospital clinic factory school college '
  + 'university hotel mill works industries plant office heights mansion chambers arcade warehouse institute temple church mosque '
  + 'society campus hostel bank showroom centre center bhavan bhawan godown');
const SMALL_BUILDING = setOf('house shop store stores villa nivas nilaya studio');
const UNIT = setOf('flat unit apartment shop room suite office cabin');
const HOUSE_LABEL = setOf('house door plot villa site bungalow h d');
const NOT_A_HOUSE = setOf('floor level sector phase stage block tower wing gate building ward km pocket zone road street lane cross main '
  + 'highway nh sh route pillar survey sy khata katha mandal division ring number no');
const DIRECTION = setOf('north south east west main front back rear side service staff visitor visitors material central inner outer');
const QUALIFIER = setOf('new old upper lower inner outer little mini north south east west');
const VILLAGE = setOf('village grama gram gaon vpo');
const ADMIN = setOf('taluk taluka tehsil mandal district state division');
const NOT_A_NAME = setOf('post pin pincode code at po no');
const FILLER = setOf('the pvt private ltd limited llp inc and');
const COMPANY = setOf('pvt private ltd limited llp inc');
const PERSON = [['c', 'o'], ['attn'], ['mr'], ['mrs'], ['ms'], ['dr'], ['shri'], ['smt']];
/** Names of places with several buildings, where "Unit 7" is one of them. */
const SITE = setOf('estate estates industrial campus township compound sez complex society enclave zone');
const INSIDE = setOf('flat apartment shop room suite office cabin');
const FLOOR_NAME = setOf('ground upper lower top first second third fourth fifth');
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];

/** Phrases that put a landmark after them ("opposite X"), longest first. */
export const LANDMARK_BEFORE = ['diagonally opposite', 'next door to', 'back side of', 'in front of', 'front of', 'in front', 'across from', 'opposite to',
  'adjacent to', 'next to', 'close to', 'near by', 'near to', 'backside of', 'nearby', 'adjoining', 'adjacent', 'near', 'opposite', 'behind', 'beside', 'besides', 'facing', 'landmark', 'towards', 'between', 'after', 'before', 'past'];
/** Phrases that put it before them ("X ke paas"). */
export const LANDMARK_AFTER = ['ke paas', 'ke pass', 'ke samne', 'ke saamne', 'ke peeche', 'ke piche', 'ke bagal', 'के पास', 'के सामने', 'के पीछे', 'के बगल'];

const ORDINAL = /^\d+(?:st|nd|rd|th)$/;
const HOUSE_NUMBER = /^[a-z]{0,2}-?\d+[a-z]{0,2}(?:[-/]\d*[a-z]{0,2})*$/;
const JOINED_PART = /^(tower|twr|block|blk|wing|gate|building|bldg|phase|stage|sector)(\d{1,4}[a-z]?|[a-rt-z])$/;
const hasDigit = (word) => /\d/.test(word ?? '');

/** The words of one stretch of text, lower case, abbreviations written out. */
function wordsOf(value) {
  const raw = value
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\bb\/h\b/g, 'behind').replace(/\bm\/s\b/g, ' ')
    .replace(/#/g, ' no ')
    // "M.G. Road" → "mg road"
    .replace(/(?<!\p{L})(?:\p{L}\.){2,}/gu, (letters) => `${letters.replaceAll('.', '')} `)
    .replace(/(\d)\s*ft\b/g, '$1 feet')
    .match(/[\p{L}\p{M}\p{N}]+(?:[-/][\p{L}\p{M}\p{N}]+)*/gu) ?? [];

  return raw
    .flatMap((word) => (HOUSE_NUMBER.test(word) ? [word] : word.split(/[-/]/)))
    // "TowerB", "Gate2" (but "Towers" is a building's name)
    .flatMap((word) => JOINED_PART.exec(word)?.slice(1) ?? [word])
    .map((word) => ABBREVIATIONS[word]?.toLowerCase() ?? word)
    .map((word) => ({ apartments: 'apartment', number: 'no' })[word] ?? word)
    // "12 Church St" is a street, "St Mark" a saint.
    .map((word, i, all) => (word === 'st' && i > 0 && i === all.length - 1 ? 'street' : word));
}

/** All words of a text, in order. */
export const words = (value) => wordsOf(cleanText(value));
/** Words as one key, however they are spaced: "Tech Park" is "Techpark", but "2/3" is not "23". */
export const squash = (list) => list.join(' ').replace(/(?<!\d)[ \-/]+|[ \-/]+(?!\d)/g, '');

/** Where `phrase` stands in `list` as whole words, however it is spaced: [start, end), or null. */
export function findPhrase(list, phrase) {
  const wanted = squash(phrase);
  if (!wanted) return null;
  const keys = list.map((word) => squash([word]));
  for (let start = 0; start < list.length; start++) {
    let seen = '';
    for (let end = start; end < list.length && wanted.startsWith(seen); end++) {
      seen += (/\d$/.test(seen) && /^\d/.test(keys[end]) ? ' ' : '') + keys[end];
      if (seen === wanted) return [start, end + 1];
    }
  }
  return null;
}

/**
 * Longer text is not read at all: it is no address, and reading only the
 * start could miss the tower or the second PIN further on.
 */
export const MAX_ADDRESS_LENGTH = 1000;

// ── The parts of an address ───────────────────────────────────────────────

/**
 * Splits one stretch of words into the customer's own and the landmarks.
 * `isOpen` when it is only a landmark word: the next stretch is the landmark.
 */
function splitLandmark(list) {
  for (const phrase of LANDMARK_AFTER) {
    const at = findWords(list, phrase.split(' '));
    if (at > 0) return { own: list.slice(at + phrase.split(' ').length), landmark: list.slice(0, at) };
  }
  let first = null;
  // "off" is only read as a landmark here: a search still needs that road.
  for (const phrase of [...LANDMARK_BEFORE, 'off']) {
    const at = findWords(list, phrase.split(' '));
    const { length } = phrase.split(' ');
    if (at >= 0 && (!first || at < first.at || (at === first.at && length > first.length))) first = { at, length };
  }
  if (!first) return { own: list, landmark: [] };
  const after = list.slice(first.at + first.length);
  // "Testing Hospital opposite": the landmark is what came before.
  return after.length ? { own: list.slice(0, first.at), landmark: after } : { own: [], landmark: list.slice(0, first.at), isOpen: first.at === 0 };
}

function findWords(list, phrase) {
  return list.findIndex((_, i) => phrase.every((word, j) => list[i + j] === word));
}

/** "2", "2nd", "II" and "two" → "2"; "B-2" → "b2"; null when it is not a code. */
function partCode(word) {
  if (!word) return null;
  if (NUMBER_WORDS.includes(word)) return String(NUMBER_WORDS.indexOf(word) + 1);
  if (ROMAN.includes(word)) return String(ROMAN.indexOf(word) + 1);
  if (ORDINAL.test(word)) return String(parseInt(word, 10));
  if (/^\d{1,4}[a-z]?$/.test(word)) return word.replace(/^0+(?=\d)/, '');
  return /^[a-z]$|^[a-z]{1,2}-?\d{1,4}[a-z]?$/.test(word) ? word.replace('-', '') : null;
}

const PARTS = { tower: 'tower', block: 'block', wing: 'wing', gate: 'gate', entrance: 'gate', entry: 'gate', building: 'building',
  plant: 'plant', warehouse: 'warehouse', shed: 'shed', terminal: 'terminal' };
const LOCALITY_PARTS = new Set(['phase', 'stage', 'sector', 'pocket']);
const NAMED_PARTS = new Set(['tower', 'block', 'wing', 'gate']);

/**
 * The towers, gates, blocks and the phases, stages, sectors in one segment:
 * [{ kind, value, inArea, start, end }]. "5th Block" is a part of a locality
 * (`inArea`), "Block 5" and "B Block" of a premises.
 */
function partsIn(list) {
  return list.flatMap((word, i) => {
    const inArea = LOCALITY_PARTS.has(word);
    const kind = inArea ? word : PARTS[word];
    if (!kind) return [];
    const at = list[i + 1] === 'no' ? i + 2 : i + 1;
    const [after, next, before] = [list[at], list[at + 1], list[i - 1]];
    const withBefore = (value, area = inArea) => [{ kind, value, inArea: area, start: i - 1, end: i + 1 }];

    // "Tower B", "Gate No 2", but not "Tower 2nd Floor" or "Gate 100 Feet Road".
    const code = after && !ORDINAL.test(after) && next !== 'feet' && !(hasDigit(after) && ROAD.has(next)) ? partCode(after) : null;
    if (code) return [{ kind, value: code, inArea, start: i, end: at + 1 }];
    if (ORDINAL.test(before) && kind === 'block') return withBefore(partCode(before), true);
    if (DIRECTION.has(before) && NAMED_PARTS.has(kind)) return withBefore(before);
    if (partCode(before) && (inArea || !/^\d+$/.test(before))) return withBefore(partCode(before));
    if (!NAMED_PARTS.has(kind)) return [];
    // "Kaveri Gate", "Tower Jasmine": a name we can only look for as a name.
    if (before && !BUILDING.has(before) && !hasDigit(before)) return withBefore(`"${before}"`);
    return after && !BUILDING.has(after) && !hasDigit(after) ? [{ kind, value: `"${after}"`, inArea, start: i, end: at + 1 }] : [];
  });
}

/** The parts of a list of segments as Maps from kind to a Set of names: { premises, area }. */
function readParts(segments) {
  const [premises, area] = [new Map(), new Map()];
  for (const { kind, value, inArea } of segments.flatMap(partsIn)) {
    const map = inArea ? area : premises;
    map.set(kind, (map.get(kind) ?? new Set()).add(value));
  }
  return { premises, area };
}

/**
 * How the parts a customer named compare with a map's: 'conflict' (Tower B
 * against Tower A), 'missing' (not said, or only a name we cannot find) or
 * 'match'. Numbers and directions can contradict; a name cannot.
 */
export function compareParts(mine, theirs) {
  let result = 'match';
  for (const [kind, wanted] of mine) {
    const found = theirs.get(kind) ?? new Set();
    if ([...wanted].some((value) => found.has(value))) continue;
    const comparable = (set) => [...set].filter((value) => !value.startsWith('"'));
    const groups = (set) => comparable(set).map((value) => DIRECTION.has(value));
    if (groups(wanted).some((group) => groups(found).includes(group))) return 'conflict';
    result = 'missing';
  }
  return result;
}

/** A house number to compare: "#481-B" → "481b", "1-2" stays apart from "12". */
export function houseKey(value) {
  const list = words(value).filter((word) => word !== 'no');
  return list.join('').replace(/(?<=\d)-(?=[a-z])|(?<=[a-z])-(?=\d)/g, '') || null;
}

/**
 * The numbers written in a segment: [{ key, unit, isCode }], `unit` true for a
 * flat or shop, `isCode` for a "T2" or "B-12" that may be a part of a campus
 * as well. No floors, gates or road names.
 */
function readNumbers(list) {
  const isRoadAhead = (i) => list.slice(i + 1).some((word) => ROAD.has(word));
  return list.flatMap((word, i) => {
    if (!HOUSE_NUMBER.test(word) || ORDINAL.test(word)) return [];
    if (list[i + 1] === 'feet' || list[i + 1] === 'km' || ROAD.has(list[i + 1])) return [];
    const labelled = list[i - 1] === 'no';
    const label = labelled ? list[i - 2] : list[i - 1];
    if (NOT_A_HOUSE.has(label)) return [];
    if (UNIT.has(label)) return [{ key: houseKey(word), unit: true }];
    const isHouse = labelled || HOUSE_LABEL.has(label) || isRoadAhead(i);
    return isHouse || i === 0 ? [{ key: houseKey(word), unit: false, isCode: !isHouse && /^[a-z]/.test(word) }] : [];
  });
}

/** The roads named in a segment: [{ start, end, words }]. */
function readStreets(list) {
  const streets = [];
  list.forEach((word, i) => {
    if (!ROAD.has(word) || ROAD.has(list[i + 1])) return;
    let start = i;
    while (ROAD.has(list[start - 1])) start--;
    // "Main Gate" is no road, and "Cross" and "Main" only are with a number or another road word.
    if (start === i && (word === 'main' || word === 'cross') && !hasDigit(list[i - 1]) && !partCode(list[i - 1])) return;
    for (let taken = 0; taken < 4 && start > 0; taken++) {
      const before = list[start - 1];
      if (ORDINAL.test(before) || (hasDigit(before) && list[start] === 'feet')) { start--; break; }
      if (hasDigit(before) || before === 'no' || before === 'floor' || ROAD.has(before)) break;
      // "Church Street", "Testing Hospital Road", but "Sample Residency | Lake Road".
      if (taken > 0 && (BUILDING.has(before) || SMALL_BUILDING.has(before))) break;
      start--;
    }
    if (start < i) streets.push({ start, end: i + 1, words: list.slice(start, i + 1) });
  });
  return streets;
}

/** True when a road's name says nothing but a number or a type ("5th Cross", "Main Road"). */
export const isPlainRoad = (list) => list.every((word) => ROAD.has(word) || word === 'feet' || hasDigit(word) || QUALIFIER.has(word) || Boolean(partCode(word)));

/**
 * Everything the two-map check needs to know about an address (or about what
 * a map calls a place):
 *   pins       the different PIN codes in it
 *   segments   its own words, a list per comma-separated part, without the
 *              PIN, phone numbers and landmarks
 *   landmarks  the words it only uses as landmarks, a list each
 *   houses, units    house numbers, and flat or shop numbers (houseKey)
 *   codes            those of `houses` that may be a part of a campus ("T2")
 *   streets    roads in order: [{ segment, start, end, words }]
 *   premises, area   towers, gates, blocks; phases, stages, sectors
 *   ownArea          those of `area` that stand alone ("…, Phase 2, …"), so
 *                    may tell two sites apart, unlike "Demo Nagar 2nd Stage"
 *   namesBuilding    it names a building or a part of one, not just a place
 *   isTooLong        over MAX_ADDRESS_LENGTH: everything else is empty
 */
export function readAddress(address) {
  const isTooLong = String(address ?? '').length > MAX_ADDRESS_LENGTH;
  const text = isTooLong ? '' : withoutPhones(cleanText(address));
  let rest = text;
  for (const { index, length } of findPins(text).reverse()) rest = `${rest.slice(0, index)},${rest.slice(index + length)}`;

  // Typed coordinates go, "2.1" stays. "Tower (B)" is one part, "(opp. Testing Hospital)" its own.
  rest = rest.replace(/\d+\.\d{3,}/g, ' ').replace(/(?<=\d)\.(?=\d)/g, '/').replace(/\(\s*([\p{L}\p{N}]{1,3})\s*\)/gu, ' $1 ');

  const segments = [];
  const landmarks = [];
  let isOpen = false;
  for (const part of rest.split(/[,;|()\n\r]|\s-+\s/)) {
    const list = wordsOf(part);
    if (!list.length) continue;
    const split = isOpen ? { own: [], landmark: list } : splitLandmark(list);
    if (split.own.length) segments.push(split.own);
    if (split.landmark.length) landmarks.push(split.landmark);
    isOpen = Boolean(split.isOpen);
  }

  const { premises, area } = readParts(segments);
  const numbers = segments.flatMap(readNumbers);
  return {
    pins: [...new Set(findPins(text).map(({ pin }) => pin))],
    segments,
    landmarks,
    houses: numbers.filter(({ unit }) => !unit).map(({ key }) => key),
    codes: numbers.filter(({ isCode }) => isCode).map(({ key }) => key),
    units: numbers.filter(({ unit }) => unit).map(({ key }) => key),
    streets: segments.flatMap((list, segment) => readStreets(list).map((street) => ({ ...street, segment }))),
    premises,
    area,
    ownArea: readParts(segments.filter((list) => list.every((word) => LOCALITY_PARTS.has(word) || word === 'block' || word === 'no' || partCode(word)))).area,
    isTooLong,
    namesBuilding: premises.size > 0 || segments.some((list) => list.some((word) => BUILDING.has(word)))
  };
}

/** True when a place is named in the segments itself, not as part of a road's or building's name. */
export function namesPlace(segments, place) {
  return segments.some((list) => {
    const at = findPhrase(list, place);
    const next = at && list[at[1]];
    return Boolean(at) && !ROAD.has(next) && !BUILDING.has(next) && !ADMIN.has(next);
  });
}

/** True when the address calls a place a village: "Kallpur village", "Vill. Kallpur", "At Post Kallpur". */
export function callsVillage(segments, place) {
  return segments.some((list) => {
    const at = findPhrase(list, place);
    return Boolean(at) && (VILLAGE.has(list[at[1]]) || VILLAGE.has(list[at[0] - 1]) || (list[at[0] - 1] === 'post' && list[at[0] - 2] === 'at'));
  });
}

/** True when the address uses the word village (or gram, V.P.O.) at all. */
export const mentionsVillage = (segments) =>
  segments.some((list) => list.some((word, i) => VILLAGE.has(word) || (word === 'at' && list[i + 1] === 'post')));

/** A building's name without its tower, gate or phase and without "Pvt Ltd". */
export function coreName(list) {
  const isPart = (word) => Boolean(PARTS[word]) || LOCALITY_PARTS.has(word);
  const isValue = (word) => Boolean(partCode(word)) || DIRECTION.has(word);
  return list.filter((word, i) => {
    if (FILLER.has(word)) return false;
    const [before, after] = [list[i - 1], list[i + 1]];
    // "Sample Tower" keeps its name; "Tower B", "North Gate" and "Phase 2" go.
    if (isPart(word)) return !(word === 'gate' || LOCALITY_PARTS.has(word) || partCode(after) || after === 'no' || isValue(before));
    if (word === 'no') return !isPart(before);
    const isPartValue = (isPart(before) || (before === 'no' && isPart(list[i - 2]))) && partCode(word);
    return !isPartValue && !(isPart(after) && isValue(word));
  });
}

/** True when a name is only a kind of place ("Hospital", "Main Office") or a locality's ("Demo Colony"). */
export const isPlainName = (list) => LOCALITY_NAME.has(list.at(-1))
  || list.every((word) => BUILDING.has(word) || SMALL_BUILDING.has(word) || DIRECTION.has(word) || QUALIFIER.has(word));

/**
 * How an address names a building: 'full' when the name stands on its own
 * there, 'partial' when other words we cannot place are attached to it ("New
 * Sample Residency", "Testing Hospital Staff Quarters"), else 'none'. A
 * single word must stand alone: "Sample" is not "Sample Residency".
 * `known` are words explained otherwise (the map's locality, city, state);
 * `confirmsArea` that the map names the same phase, stage or sector.
 */
export function namesBuildingAs(facts, name, known, confirmsArea) {
  // A shop called "Example Road" on Example Road.
  if (facts.streets.some((street) => findPhrase(street.words, name))) return 'none';
  let best = 'none';
  facts.segments.forEach((segment, index) => {
    const list = segment.filter((word) => !FILLER.has(word));
    const at = findPhrase(list, name);
    if (!at) return;
    const [before, after] = [list[at[0] - 1], list[at[1]]];
    if (ROAD.has(after) || AROUND.has(after)) return;

    const roadAhead = facts.streets.some((street) => street.segment === index && segment[street.start] === after);
    const placed = (word) => word === undefined || hasDigit(word) || word === 'no' || word === 'floor' || Boolean(PARTS[word]) || Boolean(partCode(word))
      || UNIT.has(word) || known.has(word);
    // "Sample Park Phase 2" is one phase of Sample Park.
    const isPhase = LOCALITY_PARTS.has(after) || Boolean(partCode(after) && LOCALITY_PARTS.has(list[at[1] + 1]));
    const free = !QUALIFIER.has(before) && (placed(before) || BUILDING.has(before)) && (isPhase ? confirmsArea : placed(after) || roadAhead);
    if (free) best = 'full';
    else if (name.length > 1 && best === 'none') best = 'partial';
  });
  return best;
}

/**
 * The words that can only be the customer's locality: what follows the road
 * (or, without one, the building or the house number) once `known` words,
 * numbers, phases and stages are taken out. A list per run of words.
 */
export function localityWords(facts, known) {
  const road = facts.streets.at(-1);
  const isPremises = (list) => list.some((word) => BUILDING.has(word) || SMALL_BUILDING.has(word) || PARTS[word] || UNIT.has(word));
  const premises = facts.segments.findLastIndex((list) => isPremises(list) || HOUSE_NUMBER.test(list[0]) && !ORDINAL.test(list[0]));
  const runs = [];
  facts.segments.forEach((list, index) => {
    if (road ? index < road.segment : index <= premises) return;
    const from = road?.segment === index ? road.end : 0;
    const rest = list.slice(from);
    if (isPremises(rest)) return;
    let run = [];
    const close = () => { if (run.length) runs.push(run); run = []; };
    rest.forEach((word, i) => {
      const inPart = LOCALITY_PARTS.has(word) || (partCode(word) && (LOCALITY_PARTS.has(rest[i - 1]) || LOCALITY_PARTS.has(rest[i + 1])));
      if (hasDigit(word) || inPart || known.has(word) || ADMIN.has(word) || VILLAGE.has(word) || NOT_A_NAME.has(word)) close();
      else run.push(word);
    });
    close();
  });
  return runs;
}

/** True for words that say little about which locality ("Nagar", "East", "New"). */
export const isAreaWord = (word) => AROUND.has(word) || DIRECTION.has(word) || QUALIFIER.has(word);

// ── What nobody explained ─────────────────────────────────────────────────

/** Every place where a phrase stands in a list: [[start, end), …]. */
function findAll(list, phrase) {
  const found = [];
  for (let from = 0, at; (at = findPhrase(list.slice(from), phrase)); from = found.at(-1)[1]) found.push([from + at[0], from + at[1]]);
  return found;
}

/** The runs of words left when phrases are taken out of runs, wherever they stand. */
export function without(runs, phrases) {
  return phrases.reduce((left, phrase) => left.flatMap((run) => {
    const cuts = findAll(run, phrase);
    return [...cuts, [run.length]].map(([start], i) => run.slice(cuts[i - 1]?.[1] ?? 0, start)).filter((rest) => rest.length);
  }), runs);
}

/** Two ways to write one part compare equal: "Hangar No. II" is "Hangar 2". */
const plain = (list) => list.filter((word) => word !== 'no' && !FILLER.has(word))
  .map((word) => (NUMBER_WORDS.includes(word) || ROMAN.includes(word) ? partCode(word) : word));

/** True when a run says which of several: "Hangar 2", "Annexe B", "Old Building", not "S R Residency". */
const tellsApart = (run) => run.some((word) => hasDigit(word) || NUMBER_WORDS.includes(word)) || /^[a-z]$/.test(run.at(-1))
  || (run.some((word) => QUALIFIER.has(word) || DIRECTION.has(word)) && isPlainName(run));

/**
 * True when a map's texts (each through `plain`) say a run of words too. A
 * single word must stand alone there: "Tech" is not "Sample Tech Park".
 * "Cargo Bay" is not "Cargo Bay 5", "New Cargo Bay" or "Cargo Bay Road".
 */
function isSaid(run, texts) {
  const wanted = plain(run);
  return texts.some((list) => findAll(list, wanted).some(([start, end]) => {
    const [before, after] = [list[start - 1], list[end]];
    if (wanted.length === 1) return before === undefined && after === undefined;
    return !QUALIFIER.has(before) && !DIRECTION.has(before) && !ROAD.has(after) && !partCode(after);
  }));
}

/**
 * The customer's own words that make up a piece of a map's name ("Hangar 2"
 * in "Hangar 2, Sample Tech Park"), as a list of runs, or null when they do
 * not cover it. Only what stands alone at the customer counts: a whole comma
 * part, or what `others` (the rest of the name, the places) leave of one.
 */
export function madeOf(piece, facts, others) {
  const own = without(facts.segments, facts.streets.map((street) => street.words));
  let left = [plain(piece)];
  const used = [];
  for (const run of [...own, ...without(own, others)].sort((a, b) => b.length - a.length)) {
    const rest = without(left, [plain(run)]);
    if (squash(rest.flat()) === squash(left.flat())) continue;
    used.push(run);
    left = rest;
  }
  return left.length ? null : used;
}

const isIgnored = (word) => word === 'no' || FILLER.has(word);

/** The runs of words in a list that are not done yet: [{ at, run }]. */
function openRuns(list, done) {
  const runs = [];
  list.forEach((word, at) => {
    const last = runs.at(-1);
    const isNext = last && last.at + last.run.length === at;
    if (done[at] || (isIgnored(word) && !isNext)) return;
    if (isNext) last.run.push(word);
    else runs.push({ at, run: [word] });
  });
  return runs;
}

/** Marks a flat, shop or office, and a floor: they are inside the building. "Unit 7" only when `unitIsInside`. */
function markInside(list, mark, unitIsInside) {
  list.forEach((word, i) => {
    const at = list[i + 1] === 'no' ? i + 2 : i + 1;
    const code = list[at];
    if (word === 'floor') {
      // "3rd Floor", "Lower Ground Floor", "2nd and 3rd Floor"; else "Floor 3"
      const isName = (j) => FLOOR_NAME.has(list[j]) || ORDINAL.test(list[j]) || (list[j] === 'and' && isName(j - 1)) || (j === 0 && partCode(list[j]));
      let start = i;
      while (isName(start - 1)) start--;
      mark(start, start === i && partCode(code) ? at + 1 : i + 1);
    } else if (INSIDE.has(word) || (word === 'unit' && unitIsInside)) {
      // "Flat 101", "Shop A", "Flat B 101", "Shop 4 & 5", "Office"; never "Unit" alone
      let end = hasDigit(code) || partCode(code) ? at + 1 : i + 1;
      while (end > at && /^\d/.test(list[end]) && !ORDINAL.test(list[end])) end++;
      if (end > at || word !== 'unit') mark(i, end);
    }
  });
}

/** Marks "Acme Services Pvt Ltd" and "C/o Asha", but not a numbered part or a building beside them. */
function markPeople(list, mark, isDone) {
  const last = list.findLastIndex((word) => COMPANY.has(word));
  if (last >= 0) mark(list.slice(0, last).findLastIndex((word, i) => hasDigit(word) || PARTS[word] || (isDone(i) && !isIgnored(word))) + 1, last + 1);

  if (!PERSON.some((title) => title.every((word, i) => list[i] === word))) return;
  const next = list.findIndex((word, i) => hasDigit(word) || isDone(i));
  // The word before a number belongs to it: "C/o Asha Hangar 2".
  const end = next < 0 ? list.length : next - Number(hasDigit(list[next]));
  if (!list.slice(0, end).some((word) => BUILDING.has(word) || PARTS[word])) mark(0, end);
}

/**
 * Marks the house numbers. `isAtStreet(i)` tells whether word i stands right
 * before the street. On a site of several buildings a number says which one,
 * unless it stands there, after the site's name, and is no plot. A bare
 * "B-12" may be Block B anywhere, so only the map's own number (`house`)
 * confirms it.
 */
function markHouses(list, mark, { onSite, isAtStreet, isDone, house }) {
  list.forEach((word, i) => {
    if (!HOUSE_NUMBER.test(word) || ORDINAL.test(word)) return;
    const hasNo = list[i - 1] === 'no';
    const at = hasNo ? i - 1 : i;
    const label = list[at - 1];
    const isPlot = label === 'house' || label === 'plot' || label === 'site';
    const isDoor = label === 'door' || (hasNo && (label === 'h' || label === 'd' || QUALIFIER.has(label)));
    const isOwn = isPlot || isDoor || at === 0 || isAtStreet(i);
    const isNumber = isPlot || isDoor || hasNo || /^\d/.test(word);
    // The map's own number, but not the 2 of "Hangar 2".
    const isConfirmed = houseKey(word) === house && (isOwn || isDone(at - 1));
    const isLeftOut = isOwn && isNumber && (!onSite || (isAtStreet(i) && !isPlot));
    if (isConfirmed || isLeftOut) mark(isPlot || isDoor ? at - 1 : at, i + 1);
  });
}

/** True for words beside a locality's name that belong to it: "2nd Stage", "5th Block", "Village", "Taluk". */
const isOfPlace = (list, i) => VILLAGE.has(list[i]) || ADMIN.has(list[i]) || NOT_A_NAME.has(list[i]) || LOCALITY_PARTS.has(list[i])
  || Boolean(partCode(list[i]) && (LOCALITY_PARTS.has(list[i - 1]) || LOCALITY_PARTS.has(list[i + 1])))
  || (ORDINAL.test(list[i]) && list[i + 1] === 'block') || (list[i] === 'block' && ORDINAL.test(list[i - 1]));

/**
 * The parts of an address that nobody explained: [{ segment, at, run }], a
 * run of words each. Such a part may be the very hangar or annexe the customer
 * means, so an answer that leaves it out is only the campus.
 *
 * Read are the words before the street. Without a street, or when the
 * building's name comes after it, those up to the first place the map
 * confirms after the name. Otherwise the words between the street and that
 * place are taken for localities, unless one of them cannot be: it has a
 * number or a building word. Then the building is described there, and all
 * of them are read.
 *
 * Explained is: the building's name, a street, a place, what the map says
 * too, the flat, shop, office or floor inside, a house number, a company and
 * a person with a title. Landmarks are not in the segments at all. No list
 * of building words decides: an unknown word is unexplained.
 *
 *   facts   readAddress of the customer's address
 *   names   the phrases in it that name the matched building
 *   texts   the map's own words, a list per part
 *   parts   the map's { premises, area }
 *   isPlace(list)  true for a locality, city or state the map confirms
 *   street, house  the map's street as words, and its houseKey
 */
export function unexplainedParts(facts, { names, texts, parts, isPlace, street, house }) {
  const { segments } = facts;
  const done = segments.map((list) => list.map(() => false));
  const marker = (segment) => (start, end) => done[segment].fill(true, Math.max(start, 0), Math.max(end, 0));
  const isBefore = (a, b) => a.segment < b.segment || (a.segment === b.segment && a.at < b.at);
  const road = facts.streets[0] ? { segment: facts.streets[0].segment, at: facts.streets[0].start } : null;

  // What the map and the customer both name, and where.
  let named = null;
  const places = [];
  segments.forEach((list, segment) => {
    const mark = marker(segment);
    for (const { start, end } of facts.streets.filter((one) => one.segment === segment)) mark(start, end);
    for (const [start, end] of findAll(list, street)) mark(start, end);
    for (const [start, end] of names.flatMap((name) => findAll(list, name))) {
      // Not in "Sample Hospital Road", which is marked as a street.
      if (!done[segment][start] && (!named || isBefore(named, { segment, at: start }))) named = { segment, at: start };
      mark(start, end);
    }
    list.forEach((_, start) => {
      if (done[segment][start]) return;
      const length = [5, 4, 3, 2, 1].find((words) => start + words <= list.length && isPlace(list.slice(start, start + words)));
      if (!length) return;
      let [from, to] = [start, start + length];
      while (isOfPlace(list, from - 1)) from--;
      // "Sample Works Phase 2 Demo Nagar": the phase may be the works'.
      if (done[segment][from - 1]) from = start;
      while (isOfPlace(list, to)) to++;
      mark(from, to);
      places.push({ segment, at: start });
    });
  });

  const isNameLast = !road || (named !== null && isBefore(road, named));
  const from = isNameLast ? named ?? { segment: 0, at: -1 } : road;
  const place = places.find((one) => isBefore(from, one)) ?? { segment: segments.length, at: 0 };
  const isRead = (segment, at) => (isNameLast ? segment <= place.segment : isBefore({ segment, at }, road));
  const isSite = (word) => SITE.has(word) || /parks?$/.test(word);
  const onSite = names.flat().some(isSite)
    || segments.some((list, segment) => list.some((word, at) => isSite(word) && !done[segment][at] && isRead(segment, at)));
  const said = texts.map(plain);

  const open = segments.flatMap((list, segment) => {
    const mark = marker(segment);
    for (const { kind, value, inArea, start, end } of partsIn(list)) {
      if ((inArea ? parts.area : parts.premises).get(kind)?.has(value)) mark(start, end);
    }
    // Before the numbers are read: "Hangar 2 Example Road" is not number 2 when the map says Hangar 2.
    for (const { at, run } of openRuns(list, done[segment])) if (isSaid(run, said)) mark(at, at + run.length);
    markInside(list, mark, !onSite);
    markPeople(list, mark, (i) => done[segment][i]);
    const isOnlyNumber = /^(?:(?:door|h|d|new|old) )?(?:no )?\S+$/.test(list.join(' '));
    const isAfterName = named !== null && isBefore(named, { segment, at: list.length });
    markHouses(list, mark, {
      onSite,
      house,
      isDone: (i) => done[segment][i],
      isAtStreet: (i) => road !== null && (!onSite || isAfterName)
        && ((road.segment === segment && road.at === i + 1) || (road.segment === segment + 1 && road.at === 0 && isOnlyNumber))
    });

    return openRuns(list, done[segment]).map(({ at, run }) => ({ segment, at, run }));
  }).filter(({ run }) => !isSaid(run, said));

  const isNoLocality = ({ run }) => run.some((word) => hasDigit(word) || BUILDING.has(word) || SMALL_BUILDING.has(word) || PARTS[word] || UNIT.has(word) || isSite(word));
  const afterRoad = open.filter((one) => !isRead(one.segment, one.at) && isBefore(one, place));
  return [...open.filter((one) => isRead(one.segment, one.at)), ...(afterRoad.some(isNoLocality) ? afterRoad : [])];
}

/** True when the only unexplained part can be the name of the house itself. */
export const isHouseName = (unexplained) => unexplained.length === 1 && !tellsApart(unexplained[0].run);
