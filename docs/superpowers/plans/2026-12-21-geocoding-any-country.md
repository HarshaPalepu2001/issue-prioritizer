# Addresses in any country: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A visit whose Site Address is in any country gets a pin in that country, or no pin. It never gets a pin in India just because the lookup only searches India.

**Architecture:** Geoapify searches the whole world. It tries the space's saved `country` first (`bias`) instead of searching India only (`filter`). The PIN-code check becomes a postcode check that works for any country. The address's postcode comes from our proven Indian PIN reader first, then from Geoapify's own parse of the address. A match with no postcode to check against is used (as an approximate pin, the 21 Dec rule) only when it is in the space's own country. Ola Maps covers India only, so it is asked only when the address can be in India.

**Tech Stack:** Forge Node runtime, plain ES modules, `node --test`; Custom UI (React) for one hint line.

**Spec:** No separate spec. The design is this plan's "Design" section, from the 21 Dec session on GW-2 (kb5k).

## Why (GW-2, kb5k, 21 Dec)

- GW-2's Site Address is "Charminar Restaurant Green Street, 245 Plashet Road, London E13 0QU". The app wrote Site Coordinates `12.959828, 77.716994`, which is east Bengaluru, at 23:44:27 IST. The app was `field-trip-location-test`, the **production** install on kb5k.
- Cause: `GEOCODING_COUNTRY = 'in'` (`src/config.js:15`) is sent as `filter=countrycode:in` (`src/geo.js:74`). A UK postcode has no 6-digit PIN, so rule 2 of `chooseLocation` saved the Indian match as an approximate pin. End trip then has no distance check.
- The GW space's saved country is **`us`** (seen in Set up → Settings file → Export on kb5k). So "search only the space's country" would not fix GW-2 either: overseas visits in a space must work.
- Set up's country picker says "Addresses are looked up in this country.", but nothing reads `country` today.

## Design

1. **Search:** `https://api.geoapify.com/v1/geocode/search?text=…&format=json&limit=1&lang=en&bias=countrycode:<space country>&apiKey=…`. No `filter`. If the space has no country, send `bias=countrycode:none` (Geoapify's default is `auto`, the caller's IP country, which would be wherever Forge runs).
2. **Address postcode:** `extractPinCode(address)` (unchanged) ?? Geoapify's `query.parsed.postcode`. Both are normalised by `normalisePostcode`: upper case, letters and digits only (`"e13 0qu"` → `"E130QU"`, `"560 008"` → `"560008"`).
3. **Postcode check** (`postcodeStatus`, replaces `pinStatus`): `match` when the two are equal, or one starts with the other and the shorter has at least 3 characters (US ZIP+4 `94043-1351` vs `94043`; UK outward code `E13` vs `E130QU`). `mismatch` otherwise. `unknown` when either side is missing.
4. **Country rule** (new, in `chooseLocation`): a candidate whose postcode check is `unknown` is used (as precision `uncertain`) only if its `countryCode` is missing or equals the space's country. Otherwise it is not used, and the result is `{ status: 'uncertain', reason: 'other-country', … }` with no point. Rules 0, 1 and 3 are unchanged: a postcode match in any country can be exact, and a mismatch is never used.
5. **Ola Maps** (India only): asked when the space's country is `in` (as today, every time), or when Geoapify's match is in India. Not asked in a space outside India for a match outside India: this saves one call per such address. Ola candidates get `countryCode: 'in'`.
6. **Wording:** a status line says "PIN" when the space's country is `in`, and "postcode" otherwise. For the new reason: `Location uncertain: best match is in <CC>, outside <SPACE CC>; add the postcode`.
7. **Cache:** `GEOCODER_VERSION` 9 → 10, so every cached address is looked up again once, in the existing batches of 5. GW-2 then gets its London pin through the existing `syncSiteCoordinates` path: the app's own pin follows the lookup until Start trip.

**Cost per new or changed address:** 1 Geoapify call (as today), plus 1 Ola call only when the match is in India (today: always 1 Ola call). Storage is unchanged: one `geo:<issueKey>` record. One-time cost of the version bump: 1 Geoapify call (+1 Ola call in India) per open visit with an address, on each site.

## Global Constraints

- Hard rules in `AGENTS.md`: no Jira automation, facts only in app fields, never trade freshness for fewer calls, nothing space-specific in code, never log coordinates.
- Customer location comes from the typed address only (no DIGIPIN, Mappls, OSRM).
- 21 Dec rules stay: a match with no postcode to check is an approximate pin at best; a match only in another postcode gets no pin; a pin a person typed counts as exact.
- `manifest.yml` unchanged (`api.geoapify.com` is already in egress), so no `forge install --upgrade`.
- Commit only when Harsha asks. Branch `codegeist`, remote `fork`. No AI attribution of any kind in commits.
- **The worktree already has uncommitted changes that are not part of this plan** (`src/atlassian-auth.js`, `src/lib/front-door.js`, `test/front-door.test.js`, docs). `forge deploy` ships the whole tree: ask Harsha before any deploy.
- Deploy only on Harsha's "yes, deploy". kb5k runs **production**, so GW-2 is fixed only by a production deploy.

## Review Focus

1. An Indian address with a PIN code whose worldwide match is abroad, in another postcode (the 30 Nov Bengaluru → Arkansas case): must get no pin. Test in Task 1.
2. An Indian address with no PIN code ("Britannia") whose worldwide match is abroad: must get no pin, not an approximate pin abroad. Test in Task 1.
3. A space with no `country` (a settings record from before country was required): fail closed, so no match without a postcode is used. Test in Task 1.
4. The same postcode written with different case or spacing (`e13 0qu`, `E13 0QU`, `E130QU`): must match. Test in Task 1.
5. A match abroad for an address with no postcode must not call Ola, and the record must still say why there is no pin. Test in Task 1 (`shouldAskOla`) and Task 2 (`locationStatusText`).

---

### Task 1: Postcode and country rules in `src/lib/geocoding.js`

**Files:**
- Modify: `src/lib/geocoding.js`
- Test: `test/geocoding.test.js`

**Interfaces:**
- Produces:
  - `normalisePostcode(value: string|null) → string|null`: upper case, `[A-Z0-9]` only, null when empty.
  - `postcodeStatus(postcode: string|null, candidate: {postcode}) → 'match'|'mismatch'|'unknown'` (replaces `pinStatus`; update its existing test and every internal use).
  - `addressPostcode(address: string, parsedPostcode: string|null) → string|null` = `extractPinCode(address) ?? normalisePostcode(parsedPostcode)`.
  - `parseGeoapifyResult(data, address)`: also returns `countryCode` (`result.country_code` lower case, or null). `postcode` now uses `normalisePostcode` (was `digitsOnly`).
  - `parseGeoapifyResponse(data, address) → { match: parseGeoapifyResult(…)|null, parsedPostcode: string|null }` (`data.query.parsed.postcode`).
  - `parseOlaGeocodeResults(data)`: each match also has `countryCode: 'in'`; `postcode` uses `normalisePostcode`.
  - `buildGeoapifySearchUrl({ address, country, apiKey }) → string` (Design 1).
  - `shouldAskOla(geoapifyMatch, spaceCountry) → boolean` (Design 5).
  - `chooseLocation(postcode, geoapify, olaMatches = [], spaceCountry = null)`: Design 4. The `uncertain` results carry `postcode` (renamed from `pinCode`) and, for `other-country`, `guessCountry` and `spaceCountry`.

- [ ] **Step 1: Write the failing tests** in `test/geocoding.test.js`:
  - `normalisePostcode('e13 0qu') === 'E130QU'`, `normalisePostcode('560 008') === '560008'`, `normalisePostcode('') === null`.
  - `postcodeStatus`: `('E130QU', {postcode:'E13 0QU'})` match; `('94043', {postcode:'94043-1351'})` match; `('E13', {postcode:'E130QU'})` match; `('E1', {postcode:'E130QU'})` mismatch (shorter than 3); `('560008', {postcode:'605005'})` mismatch; missing side unknown.
  - `addressPostcode(indiranagar, null) === '560008'`; `addressPostcode('245 Plashet Road, London E13 0QU', 'e13 0qu') === 'E130QU'`; `addressPostcode('Britannia', null) === null`.
  - `parseGeoapifyResponse({ query:{ parsed:{ postcode:'e13 0qu' } }, results:[{ lat:51.536, lon:0.04, postcode:'E13 0QU', country_code:'gb', result_type:'building' }] }, '…')` gives `parsedPostcode 'E130QU'`, `match.countryCode 'gb'`, `match.postcode 'E130QU'`.
  - `buildGeoapifySearchUrl({ address:'x', country:'us', apiKey:'k' })` has `bias=countrycode:us` and no `filter`; with `country: null` it has `bias=countrycode:none`.
  - `shouldAskOla({countryCode:'gb'}, 'us') === false`; `shouldAskOla({countryCode:'in'}, 'us') === true`; `shouldAskOla(null, 'in') === true`; `shouldAskOla(null, 'us') === false`; `shouldAskOla({countryCode:'us'}, 'in') === true` (an India space always asks Ola, as today).
  - "GW-2: a London address with its postcode gets the London building": `chooseLocation('E130QU', { …exact, postcode:'E130QU', countryCode:'gb' }, [], 'us')` → `status 'geocoded'`, `precision 'exact'`.
  - "Review 1: PIN code, match abroad in another postcode → no point": `chooseLocation('560008', { …, postcode:'72201', countryCode:'us' }, [], 'in')` → `status 'uncertain'`, no `latitude`, no `guessLatitude`.
  - "Review 2: no postcode, match abroad → no point": `chooseLocation(null, { …, postcode:null, countryCode:'gb' }, [], 'in')` → `status 'uncertain'`, `reason 'other-country'`, `guessCountry 'gb'`, no point.
  - "no postcode, match in the space's country → approximate pin (21 Dec kept)": same with `countryCode:'in'` → `geocoded`, `precision 'uncertain'`.
  - "Review 3: space with no country → a match without a postcode is not used": `chooseLocation(null, { countryCode:'in', postcode:null, … }, [], null)` → `uncertain`, `other-country`.
  - Existing tests keep passing unchanged except for the `pinStatus` → `postcodeStatus` rename (fixtures without `countryCode` count as "country unknown" and are allowed, Design 4).

- [ ] **Step 2: Run them and see them fail**

Run: `node --test test/geocoding.test.js`
Expected: FAIL (`normalisePostcode is not a function`, and the others).

- [ ] **Step 3: Implement the Interfaces above in `src/lib/geocoding.js`.** Update the header comment's rules list (PIN → postcode; new country rule). `digitsOnly` goes away.

- [ ] **Step 4: Run them and see them pass**

Run: `node --test test/geocoding.test.js`
Expected: PASS, every test in the file.

### Task 2: Wire the space's country through the lookup

**Files:**
- Modify: `src/lib/tickets.js` (`toTicket` adds `country: space.country ?? null`)
- Modify: `src/geo.js` (`geocodeWithGeoapify(address, country)` uses `buildGeoapifySearchUrl` and `parseGeoapifyResponse`; `geocodeAddress(address, country)` uses `addressPostcode`, `shouldAskOla` and `chooseLocation(…, country)`; `geocodePending` passes `ticket.country`; `applySaved` uses `locationStatusText`; `GEOCODER_VERSION = 10`, with a line in its history comment)
- Modify: `src/config.js` (remove `GEOCODING_COUNTRY` and its comment)
- Modify: `src/lib/geocoding.js` (add `locationStatusText`)
- Test: `test/tickets.test.js`, `test/geocoding.test.js`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces: `locationStatusText(saved, spaceCountry) → string|null`, the `uncertain` wording only (null for any other status). `applySaved` keeps its other branches.

- [ ] **Step 1: Write the failing tests**
  - `test/tickets.test.js`: "toTicket carries its space's country": with a space whose `country` is `'gb'`, `ticket.country === 'gb'`; with a space without `country`, `null`.
  - `test/geocoding.test.js`, `locationStatusText`:
    - `({status:'uncertain', postcode:'560008', guessPostcode:'605005'}, 'in')` → `'Location uncertain: best match is in PIN 605005, not 560008'` (today's words).
    - `({status:'uncertain', postcode:'E130QU', guessPostcode:'E61AA'}, 'gb')` → `'Location uncertain: best match is in postcode E61AA, not E130QU'`.
    - `({status:'uncertain', postcode:'560008'}, 'in')` → `'Location uncertain: no match in PIN 560008'`.
    - "Review 5": `({status:'uncertain', reason:'other-country', guessCountry:'gb', spaceCountry:'in'}, 'in')` → `'Location uncertain: best match is in GB, outside IN; add the postcode'`.
    - The `maps-disagree` wording is unchanged: `'Location uncertain: Geoapify and Ola Maps place this address 120 m apart'`.

- [ ] **Step 2: Run them and see them fail**

Run: `node --test test/tickets.test.js test/geocoding.test.js`
Expected: FAIL (`country` undefined; `locationStatusText is not a function`).

- [ ] **Step 3: Make the changes listed under Files.** `grep -rn "GEOCODING_COUNTRY\|pinStatus\|pinCode" src test` must come back empty afterwards, except `extractPinCode`.

- [ ] **Step 4: Run the whole suite**

Run: `npm test`
Expected: all pass (832 before this plan, plus the new ones), 0 fail.

### Task 3: Set up's hint, docs, lint

**Files:**
- Modify: `static/hello-world/src/SetupWizard.js:487` hint → `"Addresses here are found first. An address in another country needs its postcode."`
- Modify: `docs/project/decisions.md` (new entry dated the day Harsha approves, with his words, which supersedes the 20 Dec "Outside India: Geoapify alone … after Codegeist" line for the search, and adds the country rule)
- Modify: `docs/project/state.md` (what changed, not deployed yet)

- [ ] **Step 1: Make the three edits.**
- [ ] **Step 2: Check them**

Run: `npm test && forge lint`
Expected: tests all pass; lint 0 errors (the known `app.rovo` warning only).

- [ ] **Step 3: Commit, only if Harsha asks.** Stage only this plan's files, never the unrelated uncommitted ones:

```bash
git add src/lib/geocoding.js src/geo.js src/config.js src/lib/tickets.js static/hello-world/src/SetupWizard.js test/geocoding.test.js test/tickets.test.js docs/superpowers/plans/2026-12-21-geocoding-any-country.md
git commit -m "Geocoding: any country, postcode check, space country first"
```

### Task 4: Deploy and check on real sites (only on Harsha's "yes, deploy")

- [ ] **Step 1: Before deploying,** run `git status` and `git diff`, and ask Harsha about the unrelated uncommitted files. Then save the Site Coordinates of every open FV visit on mgtechdemo (JQL `project = FV AND statusCategory != Done`), to compare afterwards.
- [ ] **Step 2: Deploy to development** with `npm run deploy` (builds Custom UI). Then open the manager page on mgtechdemo. Expected: FV pins are unchanged, except visits whose lookup now differs. List each changed pin and why.
- [ ] **Step 3: Deploy to production** with `forge deploy --non-interactive -e production`, after `npm run build`. Then open Apps → Field Trip on kb5k. Expected: in GW-2's history, the app replaces `12.959828, 77.716994` with a point near 51.53, 0.04 (Plashet Road, London E13). The Field Trip panel shows it as exact if Geoapify found the building, otherwise as approximate.
- [ ] **Step 4: Logs:** `forge logs -e development --since 15m` and `-e production`. Expected: no ERROR from geocoding.
- [ ] **Step 5:** Update `docs/project/state.md` with what was seen and what was not.
