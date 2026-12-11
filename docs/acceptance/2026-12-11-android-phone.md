# First real-phone run — 11 December 2026

Harsha's phone with Claude watching over USB (`adb`). Development v6.30.0, then v6.31.0.

## Phone

- Nothing Phone A015 (MediaTek GNSS), Android 16 (SDK 36), indoors, on USB.
- Field Trip 0.1.0, installed from the 9 Dec build. Replaced at 20:27 with the 11 Dec build, then at 20:55 with build `ce930f89…` (v6.31.0 changes, `-PFIELD_TRIP_URL` set). A 20:49 build without the URL showed "This build needs its Field Trip technician URL".
- Permissions: precise location, notifications and location foreground service allowed. No background restriction. Location mode high accuracy.

## Visit

FV-22, assigned to Harsha. For the test, Site Address was changed (with Harsha's go-ahead) to the Malnad Towers / G M Palaya address. The app geocoded it to Site Coordinates 12.978800, 77.667000, the same pin as FV-20.

## Timeline (IST)

| Time | What happened | Evidence |
|---|---|---|
| 20:32 | Start trip, ±100 m reading (Start limit ±100 m) | validator passed `start`; Trip Start GPS Accuracy 100; Travel Distance 0.04 km |
| 20:33:15, 20:33:37, 20:36:55 | End trip refused `weak-gps` (v6.30.0, ±50 m required) | `forge logs`; phone log: the app listened about 1 s, took the ±100 m network position, never waited for GPS |
| 20:48 | v6.31.0 deployed: weak GPS is flagged, not refused; Android waits up to 30 s for the needed accuracy | decisions.md 11 Dec |
| 21:01 | End trip recorded | validator passed `end`; Trip End GPS Accuracy **42.6 m**; Arrival Distance **35 m**; Travel Time 29 min; no audit flag (correct, the reading was within ±50 m) |
| 21:07 | Complete visit recorded | validator passed `complete`; status Visit Complete |

## What this proves

- Start trip, End trip and Complete visit from the Android app on a real phone, through Jira's workflow validator.
- The refusal at v6.30.0 was the app's own fault: it accepted the first coarse network position.

## Not proven yet

- **The Low GPS flag path live.** At 21:01 the phone already had a reading within ±50 m: the app's listener ran for about 35 ms. Neither the 30 s wait nor the flag was exercised on a phone. Unit tests cover both.
- **Background tracking**: positions reaching Jira while the phone is locked and Maps is in front, during a real drive. The trip was started and ended in the same building.
- Camera and form steps were done by Harsha but not inspected here.
- The browser trip client still takes one GPS reading (state.md follow-up).
