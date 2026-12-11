# Android and website job-order difference — 11 December 2026

Harsha reported different job orders on Android and the website. This investigation confirms mechanisms that can cause divergence; it does not establish which caused the reported screens. Selected modes, first issue keys and account confirmation were requested. `adb devices -l` returned no connected device or emulator.

No application code, Jira data or deployed configuration was changed. No deployment was requested or performed.

## Evidence

- Downloaded the current public technician HTML from the registered development URL; HTTP 200. SHA-256: `0fce8247b448e80c04b4e3161a86ae05bd1d4e00ed6a922619a50d412a68bd86`.
- Ran the downloaded and local page scripts through the existing `test/fake-page.js` harness with synthetic accounts, jobs, GPS and API responses, exercising browser and Android native-bridge transports. All diagnostic assertions passed.
- Temporary artifacts: `/tmp/field-trip-order-diagnostic.mjs` and `/tmp/field-trip-order-live.html`.
- The existing browser tab belonged to another browser session; it was not taken over or changed. The user's actual website and phone screens were not compared.

## Open clients retain their selected order

Using one synthetic account and shared server preferences: open both clients with Priority; select SLA in the browser; refresh the already-open Android screen. The saved preference and browser show SLA, but Android still shows Priority and requests `order=priority`.

This reproduces with both deployed and local scripts. `useOrder` saves the preference, but normal refresh explicitly sends the screen's existing selection. `checkForChanges` checks the jobs version without adopting the saved order. Shared backend/preferences do not provide immediate cross-device selection synchronization.

## Deployed order-selection race

Hold a Priority jobs response, select Distance / Best trip and hold GPS, then deliver the older Priority reply followed by GPS.

| Page script | Transport | Picker after old reply | Final requested order |
| --- | --- | --- | --- |
| Currently deployed | Browser | Priority | Priority |
| Currently deployed | Android bridge | Priority | Priority |
| Local committed | Browser | Distance | Best trip |
| Local committed | Android bridge | Distance | Best trip |

The deployed script increments the request generation only after the GPS wait; an older response can overwrite `state.order` before that. The local script captures intent and invalidates old responses before waiting. This existing local fix is not live.

## Remaining comparison

Distance ordering uses a per-request planning origin: native Android location versus the browser's own geolocation result. A saved Round trip destination does not necessarily make the starting origin identical. Compare account, mode, base, job snapshot, origin and planning time before treating differing routes as incorrect.

Android source also caches the public HTML shell separately and revalidates it. The installed APK and cached shell were not inspected; no phone-version claim is made.

Obtain selected modes, first three issue keys and account confirmation from both screens to distinguish preference synchronization, the deployed race, different inputs, stale content or another defect. No speculative application change was made.
