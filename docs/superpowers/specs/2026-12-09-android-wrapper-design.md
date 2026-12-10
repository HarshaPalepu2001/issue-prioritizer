# Android wrapper with live trip tracking

Status: approved for implementation on 9 December 2026; implemented locally. Latest clarification: both browser and Android remain supported, with Android recommended for background tracking. Physical-phone and live Jira acceptance are outstanding.

## Agreed intent

Ship the existing technician app as an Android wrapper. Keep its screens and capabilities, with Jira supplying the available jobs, fields, forms and workflow requirements. Add purposeful live location tracking for the issue the technician chooses: Start trip begins sharing; End trip ends sharing. Jira must be able to retrieve the technician's latest position during that trip.

The user's 9 December instruction supersedes the older handoff's statement that location is captured only twice. Continuous collection is bounded by the active trip, rather than by the whole working day. Starting or ending the day retains its business meaning but does not replace the trip tracking boundary.

## Approach

The user selected an Android wrapper. A Kotlin Android host loads the existing hosted technician page in WebView; a native location foreground service handles tracking independently of WebView and JavaScript timers. Native code also integrates Android permissions, camera/file selection, external Maps navigation and browser sign-in.

A native screen rewrite would duplicate the existing UI and is outside this direction. A browser shortcut alone cannot provide the required native trip service. Keep the backend in Forge and business records in Jira; no additional hosted tracking server.

## Browser support clarification

Harsha confirmed both clients should work the same for trip actions. The browser requires an open, visible page; hiding pauses sharing and returning offers Resume. A Web Lock gives one tab its watch and durable queue. Browser tracking identity is bound to the authenticated session; native identity is bound at verifier exchange to a Keystore-protected installation secret. Both use the same server trip state and permission-checked Jira views. No app-only restriction or forced cut-over is enabled. Native mock-location marking is available only on Android, and is not a claim of hardware attestation.

## Existing code to reuse

- `src/technician-page.js`: technician UI, route choices, saved places, notes, photo preparation, forms and dynamic transition screens.
- `src/technician-app.js`: authenticated technician API and browser sign-in routes.
- `src/atlassian-auth.js` and `src/sessions.js`: Atlassian OAuth, session/access checks and current location storage.
- `src/lib/trip-capture.js`, `src/visit-jira.js`, `src/field-visit-config.js`: start/end captures, evidence, workflow transitions and configured visit rules.
- Manager/queue views: reuse the latest technician position for distances and availability, with explicit trip freshness.

The current browser location stream is duty-based and has no issue/trip identifier. It cannot be reused unchanged as the Android trip protocol. Its start/end copy also says location is not tracked; Android-specific copy must accurately describe live sharing.

## Technician experience

Preserve the current Jira-inspired page and its existing progress display. Add only the trip sharing state and necessary wrapper integration.

```text
Today                          On duty
[existing progress and job list]

FV-12 · selected visit
Start trip
  -> Location shared with Jira during this trip.
  -> Start accepted: Sharing location · updated just now
  -> Navigate opens Maps; sharing continues.
End trip
  -> End accepted: Trip ended · location sharing stopped
  -> Photos, checklist and completion continue as today.
```

While active, an Android ongoing notification identifies the issue and opens the trip screen. It must remain clear that sharing is active. Existing photo uploads, forms, notes, job ordering, saved locations, day actions and Jira status changes remain available in the wrapper. This does not introduce a new technician screen design.

## Issue selection and workflow

Any issue available to the technician in the configured app may be selected; tracking is not restricted to the suggested next job or only to FV. The backend checks the authenticated technician's access and assignment. One active trip per technician, owned by one registered device, prevents two streams representing the same person at different places.

Where an issue has configured Start/End trip workflow actions, preserve all existing checks and required fields: fresh start/end readings, route evidence, status/assignee checks and the configured arrival radius. A refused End trip leaves the trip active and explains why. For other supported issues, Start/End controls create tracking records associated with that issue without inventing field IDs, transition IDs or status changes; ordinary Jira transitions still follow the metadata supplied by Jira. Ending tracking and completing work are separate events.

Starting another trip requires ending the active one. Changing selection or opening another job does not silently move the stream. End day and sign-out require resolving an active trip or explicitly stopping sharing as interrupted; they never falsely mark arrival or completion.

## Start and end consistency

On Start trip, the visible activity obtains precise-location permission, a fresh non-mock fix and starts the foreground service in a preparing state. The service calls an idempotent server start operation. Server time, authenticated technician, device, issue, operation ID and trip ID bind the operation. Only a confirmed start becomes active; a refusal tears down preparation. If a response is lost, reconcile the operation/trip state before retrying or declaring failure. For configured field visits, reconciliation also checks the existing Jira capture/transition result so a partial server failure cannot create a second transition.

End trip uses a fresh fix and an idempotent operation. Confirm the existing Jira end operation where applicable, mark the trip ended, then stop updates and the service. Lost responses are reconciled. Start/end require connectivity in v1, preserving the present online transition model. Offline route points can be buffered, but an offline tap must not claim Jira accepted arrival.

The technician can stop sharing locally even if the network or GPS fails, through a clearly labelled interruption action in the trip screen. This stops collection immediately, records an interruption locally and reconciles it later; it does not claim End trip or bypass the arrival check. An interrupted trip can be resumed only by an explicit user action with fresh permission/location checks, or resolved in the app. No silent switching or automatic tracking after a force-stop/reboot.

## Live location protocol and Jira visibility

Each point carries trip ID, sequence number, latitude/longitude, accuracy, observation time and mock-location status. Identity and issue association come from the authenticated server trip, not arbitrary client fields. Server receipt time is separate from observation time. Reject malformed, duplicate, out-of-order-for-latest and future-dated points; older valid queued points may join history but never replace a newer position. Uploads from an ended/interrupted/replaced trip cannot revive live status.

Proposed initial defaults, adjustable after device measurements: request fixes about every 10 seconds while moving and upload the latest point/batch about every 15 seconds; stationary uploads may relax to 30 seconds. These are targets, not Android scheduling guarantees. Mark data stale after 60 seconds without a sufficiently recent observed fix; a heartbeat without a fresh fix cannot reset location freshness. Preserve reported accuracy rather than drawing a misleadingly precise pin.

Persist the active trip, latest position and bounded trail in Forge storage, including issue and device ownership. Reuse the existing 90-day trail retention as the starting proposal. Store trip start/end milestone records on the issue through the existing configured mappings. Continuous coordinates do not produce a Jira edit/comment every 15 seconds.

Provide a permission-checked Forge resolver/API for the current trip position and a Jira issue context/panel view showing trip state, latest point/map link, observation time, age and accuracy. Integrate the latest authorized position into existing queue/manager calculations. Existing manager authorization requires Browse Projects and Assign Issues; use that gate plus issue visibility for exact location access. The technician may read their own trip. A user with access to a different project must not receive the technician's cross-project trip position.

Jira can read the latest known point whenever needed during the trip. V1 does not promise that reading Jira wakes the phone for an instantaneous new GPS fix; continuous updates provide the current stream. After End trip show the final point as historical, never as a live position. The legacy browser stream must not overwrite or reactivate an Android trip, including through the job-list endpoint's position side effect. Rovo may consume freshness/trip summaries through permission-checked tools; raw-coordinate access must not be added to existing Rovo responses as a side effect.

## Offline, interruption and recovery

The native service owns a durable bounded queue of unsent points, separate from WebView storage, tagged with trip/device/sequence. Retry with backoff, batch/deduplicate and retain original observation times. Proposed bound: 10,000 points or 24 hours, whichever is reached first; flag dropped history rather than silently claiming a complete trail. On reconnection, stale queued points are history, not a new current fix. Ended trips may accept eligible pre-end historical points through a separate validated path without changing the latest live position.

If Android stops the process, location is disabled, permission is revoked, authentication expires or the phone loses signal, display the actual sharing state. The server derives stale status without depending on a final message from a dead device. On reopening, reconcile server/local trip state and offer explicit resume where required. A force-stop or powered-off phone cannot be guaranteed to keep tracking.

## Wrapper bridge and sign-in

Load only the configured HTTPS technician page. Allowlist both origin and exact page/API path prefix, require the main frame for privileged messages, block file/content access, cleartext and mixed content, and open external links outside the privileged WebView. Use origin-scoped AndroidX WebKit messages with a small validated command set. A bridge must not accept arbitrary URLs, arbitrary native calls, issue identity overrides or auth redirects supplied by page content.

Use external-browser Atlassian login and retain the existing server-side OAuth client secret. Add a short-lived, one-use browser-to-app exchange bound to a native-generated verifier and pending sign-in. The callback carries only an exchange code, not a reusable session token. Native storage protected by Android Keystore holds the session used by both the service and a restricted API transport bridge. The web page uses this transport only in wrapper mode; the browser keeps its existing transport. Do not expose native session tokens to page storage or logs.

Geolocation requests in wrapper mode use fresh native fixes; continuous sharing belongs exclusively to the trip service. Explicit one-time requests for route planning/saved locations remain possible outside a trip. The wrapper suppresses the browser's duty-based continuous watch. Camera/file choosers return only user-selected content and preserve the existing upload/validation flow. Native compatibility is versioned; an incompatible hosted page shows an actionable update message rather than partially functioning.

## Android requirements and limitations

Use a location foreground service started by the technician's visible Start trip action, with the required location service declarations, precise-location permission handling and an ongoing notification. Continue through normal app switching, Maps navigation and screen lock. Do not assume background service restart or all-day location permission is necessary or automatically available. Reject Android-marked mock readings and report the refusal; this is not a guarantee against every form of device tampering.

Proposed baseline: Android 10 or later, current supported target/compile SDK at implementation time. Keep the wrapper in a separate `android/` project inside this repository and preserve all unrelated dirty files. A working Java/Android SDK toolchain is not currently available in the inspected environment; build tooling and an emulator/device are required for APK validation.

## Acceptance and delivery

1. A test APK signs in with a real permitted Atlassian technician and loads the existing app. Login cancellation, invalid callback and expired access behave correctly.
2. Existing jobs, ordering, saved places, photos/camera, forms, notes, dynamic fields, completion, external Maps and Android Back are exercised in the wrapper.
3. Start any supported assigned issue, including a non-suggested issue and a configured non-FV issue. Jira receives the expected configured start data and shows the issue-linked live stream.
4. During a connected moving trip, verify fresh Jira positions while Maps is foreground, the WebView is absent and the screen is locked. Measure actual intervals, battery/network behavior and stale-state timing on hardware; do not equate emulator GPS tests with field evidence.
5. Successful End trip records configured end data, stops further collection, and keeps the end point historical. End refusal, double taps, lost responses and partial Jira failures do not duplicate operations or hide an active trip.
6. Test offline buffering, reconnect ordering, second-device conflict, sign-out/end-day, interruption, process death, revoked permissions and mock GPS. No delayed upload can restore ended-trip live status.
7. Verify unauthorized and cross-project reads cannot obtain exact location; untrusted pages/frames cannot invoke the bridge; callback codes cannot be replayed.
8. Build/lint, meaningful protocol and bridge tests, existing Node regression suite, emulator inspection and a real-device acceptance record accompany the APK. Clearly separate local APK validation, Forge deployment and live Jira acceptance.

First delivery is a debug/test APK and evidence. Production signing and store publication are separate release actions. No deployment or publication is implied by design approval alone.

## References

- Android location foreground service types and restrictions: https://developer.android.com/about/versions/14/changes/fgs-types-required
- Android user stopping behavior: https://developer.android.com/develop/background-work/services/fgs/handle-user-stopping
- Origin-scoped WebView messages: https://developer.android.com/reference/androidx/webkit/WebViewCompat
- Native bridge security: https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges
- Mock-location marker: https://developer.android.com/reference/android/location/Location
