# Android Wrapper Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver an installable wrapper retaining the technician web app and adding issue-linked native live tracking from Start trip to End trip.

**Architecture:** Keep the hosted web UI and Forge backend. A small Kotlin WebView host owns browser sign-in, protected session storage, a restricted API bridge and a location foreground service with a durable queue. Server trip state binds technician, issue and device; existing configured Jira start/end operations remain authoritative.

**Tech Stack:** Existing JavaScript/Forge, Kotlin/Android Views/WebView, AndroidX WebKit, Android location foreground service, SQLite, Gradle.

**Spec:** `docs/superpowers/specs/2026-12-09-android-wrapper-design.md` (approved 9 December; user emphasized simple and reliable).

## Global Constraints

- Preserve existing screens and Jira-provided forms/fields/workflow rules.
- Tracking is trip-scoped; one active trip/device per technician.
- Android 10+; request about 10-second fixes, upload about every 15 seconds, show stale after 60 seconds.
- Existing configured arrival rule remains 50 m; failed End trip does not claim completion.
- Keep browser operation compatible and preserve all unrelated dirty files.
- Native session tokens stay out of JavaScript and logs; bridge uses exact trusted page origin/path and main-frame checks.
- Start/end require connectivity. Buffer up to 10,000 points / 24 hours and distinguish history from live position.
- No deployment/publication without authorization; report APK, Forge and actual-device evidence separately.

## Review Focus

- Lost start/end responses: idempotent reconciliation prevents duplicate transitions and unintended tracking.
- Older/offline/ended-trip points: do not replace the latest point or revive sharing.
- External navigation/iframes/callback replay: cannot invoke native commands or obtain a session.
- App/OS/network interruption: never presents a stale position as live or silently resumes after force-stop.
- Concurrent browser/second-device activity: cannot overwrite an active native trip or leak it across Jira projects.

---

### Task 1: Authenticated trip protocol and storage

**Files:** Create `src/lib/mobile-trips.js`, `src/mobile-trips.js`, `test/mobile-trips.test.js`; modify `src/lib/http.js`, `src/technician-app.js`, `src/sessions.js`.

**Interfaces:** `createMobileTrips(deps)` produces async `handle(session, action, body)`; dependencies provide lock/unlock, read/write technician state, issue access, capture action, history and clock. Responses are `{status, body}`; state carries trip ID, device, issue/project, phase, latest, sequence and operation IDs. Forge adapter supplies atomic per-technician locks and reuses existing visit capture.

- [ ] Write/run failing tests for any assigned supported issue, duplicate/lost-response start/end, two devices, refused end, interrupted/resumed trips, older/out-of-order/mock/future/late points, freshness and cross-trip ownership.
- [ ] Implement pure protocol and Forge adapter; expose `/api/mobile/trip/{start,end,points,interrupt,resume}` and GET `/api/mobile/trip` through existing auth checks.
- [ ] Prevent legacy uploads/job-list side effects overwriting native trip position; preserve browser defaults.
- [ ] Run `node --test test/mobile-trips.test.js test/http.test.js test/technician-status.test.js`, then `npm test`; expected zero failures.

### Task 2: Browser-to-app sign-in

**Files:** Create `src/lib/mobile-auth.js`, `test/mobile-auth.test.js`; modify `src/atlassian-auth.js`, `src/technician-app.js`, `src/lib/http.js`.

**Interfaces:** short-lived verifier-bound one-use exchange code, with SHA-256 challenge; mobile OAuth uses the existing configured Atlassian callback and server secret. Native callback is fixed `fieldtrip://signin`; no reusable token in URI. Exchange response is `{sessionToken}` to the native HTTPS caller.

- [ ] Write/run failing tests for verifier mismatch, expiry, replay, invalid input and trusted fixed callback.
- [ ] Add mobile start/exchange routes; preserve ordinary browser sign-in callback behavior.
- [ ] Run targeted tests and `npm test`; expected zero failures.

### Task 3: Native wrapper and reliable service

**Files:** Create `android/` Gradle app, `MainActivity.kt`, `ApiClient.kt`, `SecureStore.kt`, `TripService.kt`, `PointQueue.kt`, bridge policy/point tests, manifest/resources and build instructions.

**Interfaces:** versioned `FieldTripNative.postMessage(JSON)`/reply messages `{id,result}` or `{id,error}`. Commands: capabilities, session, signIn, api, location, tripStart, tripEnd, tripStatus, tripInterrupt, tripResume, signOut. Native API transport accepts only known relative API paths/methods and never exposes bearer tokens. Service persists trip/sequence/queue; foreground notification opens active trip. `FIELD_TRIP_URL` Gradle property supplies the fixed trusted HTTPS page.

- [ ] Write/run failing JVM tests for trusted page/API URL policy, issue/trip identity, queue ordering/freshness and callback validation.
- [ ] Implement host, external login with verifier exchange, encrypted session store, location permission/notification handling, camera/file picker and external navigation.
- [ ] Implement trip service and SQLite queue; bound history, retry sequential uploads, reconcile lost start/end results and stop on interruption/auth revocation.
- [ ] Run Gradle unit tests, lint and debug build; inspect generated APK metadata and emulator behavior when tooling permits.

### Task 4: Existing web UI bridge and Jira visibility

**Files:** Modify `src/technician-page.js`, `test/fake-page.js`; create `test/technician-wrapper.test.js`; modify manager/queue resolver/view as needed and add a dedicated permission-checked live-trip resolver.

**Interfaces:** browser `api()` retains fetch; wrapper `api()` uses native transport. Wrapper sign-in uses native session sentinel (never token). `freshReading()` uses native GPS; wrapper disables duty watch and invokes native trip operations. Sharing status includes observed time/accuracy; Jira gets permission-checked current trip and link to its point, never raw cross-project streams.

- [ ] Write/run failing behavioral tests: native login/API transport, no browser tracking watch in wrapper, Start/End control on plain jobs and configured visits, stale/interrupted labels and sign-out handling.
- [ ] Add narrow wrapper branches and trip status UI without redesigning existing page. Keep camera/forms/file controls functional.
- [ ] Integrate active trip/freshness into manager/queue and issue view; enforce project/issue access before exact location reads.
- [ ] Run Node suite, UI build and Forge lint; expected existing/new checks pass.

### Task 5: Verification and handoff

**Files:** `android/README.md`, `docs/acceptance/2026-12-09-android-wrapper.md`, test APK output.

- [ ] Run complete Node regression, Android JVM tests/lint/debug build, UI build and Forge lint; record outputs and any environment limitations.
- [ ] Obtain a fresh whole-change review focused on the five failure modes above; fix material findings and rerun affected checks.
- [ ] Record APK path, build command, backend deployment requirement and real-device acceptance steps; do not describe unperformed live/device checks as passed.

## Execution record

Implementation proceeds inline in the current approved chat. Existing uncommitted changes are inputs, not ours to discard or commit. A pre-edit source snapshot and file hashes protect shared files; any decision changing the spec is recorded below. Do not make a broad commit of this checkout.
