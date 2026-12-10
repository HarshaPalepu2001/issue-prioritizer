# Field Trip Android wrapper

The wrapper loads the existing technician web app. The Android location foreground service keeps an accepted trip reporting while Maps is open or the screen is locked. Start/End trip, Jira fields, forms, photos, notes and job completion use the existing Forge/Jira backend.

The **browser remains supported**. It uses the same trip protocol while the page is open and visible. Hiding the page stops its GPS watch and pauses sharing; return and choose Resume. Android is recommended for trips because it can continue in the background. There is no app-only cut-over.

## Test APK

Build output: `app/build/outputs/apk/debug/app-debug.apk`.

Package: `com.fieldtrip.technician`, version `0.1.0`, Android 10+ (API 29), target SDK 36. This is a debug-signed test APK. The matching Forge backend must be deployed before real sign-in or trip acceptance; an older hosted page shows a clear backend-update message.

## Build

Use JDK 17+ (verification used JDK 21), Android SDK platform 36 and build tools 35.0.0. Set your SDK location in ignored `local.properties` or `ANDROID_HOME`.

From this directory:

```sh
./gradlew \
  -PFIELD_TRIP_URL='https://3216065c-522b-4e0a-9134-31d9dd5e46ff.hello.atlassian-dev.net/x1/YGqi2Ab4WsDrCuBe-nbk-d5qGgo' \
  testDebugUnitTest lintDebug assembleDebug
```

`FIELD_TRIP_URL` is the exact existing HTTPS technician web-trigger URL. Use the URL for your installation, without a trailing slash. It is compiled into the APK and controls its allowed page origin/path. No OAuth client secret is embedded. Gradle 8.13 is pinned with its official SHA-256 checksum.

The local test tooling for this workspace is in `../.android-tools/` relative to the repository root; it is not part of the application or a dependency users must install globally. The Android SDK launcher's shell script mishandles spaces in this workspace path, so setup invoked its Java entry point directly. Android Studio users can use their own normal SDK installation.

For instrumentation, connect an emulator/device and run the same Gradle command with `connectedDebugAndroidTest`. Node.js is also needed: the test task generates its HTML fixture from the current `src/technician-page.js`. It is packaged only in the test APK, never in the production wrapper.

## Runtime behavior

- A validated, installation-bound cached page opens immediately with its saved security headers. The wrapper checks for a newer shell in the background and announces an available update; it never reloads the current form or trip automatically. Legacy HTML-only caches are ignored. The cache contains the public shell, never session tokens or API responses.
- Generic HTTP reads and one-shot GPS waits use separate bounded workers. Trip/session changes, operation receipts and queue acknowledgements keep their serialized owner. Start/End/Resume acquire the reading first, then recheck the captured sign-in and selected trip before committing. HTTP calls have a 45-second total deadline (15 seconds for page loading); only a safe GET may retry once for a short Retry-After. Uncertain writes retain their existing recovery rules.
- Sign-in opens the external browser. A verifier-bound, sixty-second one-use code returns to the app. Session tokens and the installation secret remain in Keystore-protected native storage.
- Precise location and trip notifications are requested for an Android trip. An ongoing notification identifies the selected issue and opens the trip controls.
- One authenticated technician has one active trip. Another installation/tab can view that fact and directs the technician to end the trip on its owning device. The technician page has no manual release action. Browser tabs use a Web Lock so only one owns their watch and queue.
- Start/End operations keep their IDs across uncertain responses and temporary contention. Existing arrival/GPS/route/assignee rules remain authoritative. A matching already-En-Route visit can be adopted for sharing without rewriting its original Jira start facts.
- Location sampling targets about ten seconds; uploads target about fifteen seconds. These are scheduling targets to measure on hardware. Jira labels a point stale after sixty seconds without a fresh observed fix.
- The device queues up to 10,000 points or 24 hours. Expired/ineligible history cannot block a newer trip or restore live status. A persistent warning reports discarded history.
- Start trip automatically starts tracking after its location disclosure. There is no separate Stop sharing control or routine sharing panel. End trip stops tracking; day end and sign-out are blocked for unfinished trips. System/GPS interruptions stop local collection and are reported honestly, with explicit recovery; pending interruption is synchronized before queued uploads.
- A process/OS force-stop cannot be guaranteed to continue tracking. The app does not silently restart collection after force-stop/reboot; reopening reconciles state and offers Resume.
- Availability/day actions do not collect GPS. Explicit one-time saved-location, route-planning and arrival actions remain available; continuous sharing belongs to the active trip.
- Browser and native sessions have server-bound tracking identities. Copying an exposed device ID cannot claim another device's trip. Android mock-marked fixes are refused; browser GPS cannot supply Android's mock-location signal. This is not hardware/Play Integrity attestation.

The Jira issue context **Technician trip location** shows the latest point, its time, accuracy and trip state. Forge Realtime sends invalidations; each coordinate read rechecks project permissions and issue visibility. The manager/queue uses only authorized positions. Rovo responses retain their existing no-raw-coordinates boundary.

## Evidence and remaining acceptance

See `../docs/acceptance/2026-12-09-android-wrapper.md`. Local builds, emulator evidence and real Jira/phone acceptance are recorded separately. Production signing and store publication are separate release actions. This work has not been deployed, committed or pushed by this session.
