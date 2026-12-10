# Android wrapper: local verification, 9 December 2026

## Scope

Existing technician UI in an Android WebView, native trip foreground service, protected native sign-in, bounded durable GPS queue, shared browser/app trip protocol, trip-scoped browser foreground sharing and a permission-checked Jira live-location context. Android is recommended for background use; browser support remains. No app-only migration or cut-over is required.

## Verification

- Node regression suite (`npm test`): **428 passed, 0 failed** across **12 suites** (including R1 regressions for planning GPS isolation + `NaN`/negative accuracy rejection, `onDuty`/`dayStartedAt` active-trip position visibility in `sessions.js` & `technician-status.js`, `travelActions`/`hasOpenTrip` UI states, and Decision 8 copy, plus browser/server integration for hidden/late Start, stale upload after End, offline Stop/Resume, denied GPS, renewed sessions and exclusive browser-tab ownership).
- Android JVM unit tests (`testDebugUnitTest`): **8 passed, 0 failed** across **3 suites** (`BridgePolicyTest`: 3, `PageBytesTest`: 2, `TripRecoveryTest`: 3), covering URL/callback policy, bounded page reads and retry/collection decisions.
- Android debug APK, lint and emulator instrumentation (`FieldTrip_API35` / Android 15):
  - `assembleDebug`: built `android/app/build/outputs/apk/debug/app-debug.apk` (**3.5M**).
  - `lintDebug`: **0 errors**, 17 warnings.
  - `connectedDebugAndroidTest`: **6 passed, 0 failed** (`TripServiceDeviceTest`: 1/1; `WrapperDeviceTest`: 5/5 including `pendingStartRemainsVisibleWhenItsServerResponseWasLost` and `pendingStartOverridesStaleTerminalTripWithStartCapture`).
- Custom UI build (`npm run build`): compiled cleanly (`main.789772e6.js` **74.19 kB** gzipped, `979.aef4775a.chunk.js` **9.96 kB**, `main.a03c018b.css` **5.76 kB**).
- Forge lint (`forge lint`): **0 errors**, 1 pre-existing `app.rovo` warning on `manifest.yml`.
- Screenshot evidence: `docs/acceptance/android-wrapper-2026-12-09/wrapper-signin.png` is a verified valid **1080 x 2400** PNG (**82,217** bytes) showing the Technician sign-in screen properly inset below the Android 15 status bar.
- Source review: an independent Android/Forge reviewer identified material native and browser recovery/security issues. Fixes include authenticated ownership, operation receipts, terminal release, stale-history handling, current Jira status/assignment checks, issue-security filtering, browser leases/generations and confirmed-session initialization. Meaningful regression tests accompany the fixes. No claim of independent re-review of the fixes is made.

## Emulator evidence

Android 15 / API 35 ARM emulator. The actual current technician page is rendered inside the wrapper and calls its real native session bridge without receiving a JavaScript token. SQLite tests reopen the queue, isolate trip acknowledgements and expire old rows without a new fix.

The foreground-service test uses an explicitly seeded accepted-trip fixture with the emulator offline. It checks service survival through Home and screen lock. It does not exercise a live Jira Start/End transaction or physical GPS/battery behavior.

Screenshot: `docs/acceptance/android-wrapper-2026-12-09/wrapper-signin.png` (verified `1080 x 2400` PNG, `82,217` bytes, properly inset below the Android 15 status bar).

## Pragmatic "Human" Review ("Now vs Post-Visit")

- **Fixed now (safe surgical wins):**
  - R1 fixes: `refreshPlanningFix()` with `NaN`/negative accuracy rejection and `jobsRequestSeq` sequence guard (`src/technician-page.js`), active-trip `kind: 'gps'` position visibility regardless of `onDuty`/`dayStartedAt` (`src/lib/technician-status.js`, `src/sessions.js`), `hasOpenTrip()` and `travelActions`/`openTripSheet`/`renderNativeTrip` UI state sync fixes (`src/technician-page.js`), Decision 8 UI copy (`src/technician-page.js`), and `handleDay` dead-code cleanup (`src/technician-app.js`).
  - Android fixes: `MainActivity.kt` window-inset margins below the Android 15 status bar and `NativeController.kt` `visibleTrip()` / `status(true)` pending-start handling (verified by `pendingStartOverridesStaleTerminalTripWithStartCapture`).
- **Deferred post-visit (avoiding churn before 10 PM):**
  - Cap `src/lib/browser-trip-client.js` 10,000-point `localStorage` queue (~500 points) and debounce serialization.
  - Remove dual legacy `startTracking`/`sendPoints`/`checkArrival` paths in `src/technician-page.js` once `browserTrips` is confirmed stable in live use.
  - Simplify `mobiletripissue:*:lock` and 15 s Forge Realtime publish churn in `src/mobile-trips.js` / `static/hello-world/src/LiveTrip.js`.
  - Move non-secret `sequence` out of AES-GCM `SecureStore` (into SQLite `PointQueue`), decouple 30 s `Locations.fresh()` from `NativeController.worker`, and update `TripService` notification only on state change.
  - Cross-device laptop-start to phone-end handoff and making technician availability readable by Rovo.

## Backend and authorization

No Forge deployment, Jira issue mutation, production signing, publication, commit or push was performed by this session. A matching development backend deployment is needed before the APK can sign in and perform a real trip. Project instructions require Harsha's explicit deployment authorization.

The checkout also received project-document/base commits from another session during this work. Those commits and unrelated changes were preserved. The pre-edit source copy is `/tmp/field-trip-android-baseline`; review compared this session's changes against that copy rather than attributing the earlier manager/Rovo work to Android.

## Cost / scale from the final code

For an ordinary active location batch, the current path makes one fresh Jira issue read (permissions/assignment/En Route), roughly three KVS reads and five KVS writes/deletes (lock, trail, trip record, technician record, unlock), plus Realtime signing/publish. The immutable operation receipt and per-issue trip pointer are established at start rather than rewritten for every fix. Every batch is bounded to sixty points; the phone/browser queue is bounded to 10,000 points / 24 hours and server trail records expire after ninety days.

Manager aggregates perform one project-permission check and bounded, as-viewer issue searches (up to fifty tracked issues per search), so issue-security filtering precedes map/nearest-technician calculations. The issue context makes fresh permission/issue reads on invalidation; it does not poll Jira. These are code-derived counts, not tenant load or latency measurements. Simultaneous-technician capacity, quota headroom, live traffic, battery and p95 latency remain unmeasured.

## Real-phone acceptance still required

After an authorized development deployment:

1. Sign in as a permitted technician; verify jobs, route choices, saved locations, camera/photo selection, forms, required fields, notes and completion against Jira.
2. Choose an assigned issue other than the suggested next job, start a trip and confirm its configured Jira fields and current position. Repeat on a supported plain issue.
3. Open Maps and lock the phone while moving. Measure upload age/accuracy in Jira, foreground-notification behavior, network/battery cost and recovery on the actual phone vendor/Android version.
4. End within the configured arrival radius; confirm end fields and that collection stops. Confirm out-of-radius/poor GPS refusal preserves the prior sharing state and passes Jira's reason through.
5. Test browser foreground sharing, hiding/returning, two tabs, offline Stop/Resume, queued history, lost responses, another device and account/access changes. Confirm no late point revives a stopped/ended stream.
6. Confirm exact coordinates are unavailable without manager project permission and visibility of the tracked issue; confirm Rovo still receives summaries rather than raw coordinates.

The APK is a test deliverable; physical background-tracking and live Jira acceptance remain outstanding until these checks run.
