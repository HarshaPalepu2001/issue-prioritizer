# Field Trip Android app: goal, vision and decisions

Written 9 Dec 2026, ~20:00 IST, from Harsha's own messages (Claude session of 8 Dec, Codex session of 9 Dec) and the approved spec.

This file holds the **why** and **what Harsha decided**. The **how** is in the spec and plan:
- Spec: `docs/superpowers/specs/2026-12-09-android-wrapper-design.md` (approved 9 Dec)
- Plan: `docs/superpowers/plans/2026-12-09-android-wrapper.md`

Where they disagree, this file and `decisions.md` win. If something is unclear, ask Harsha.

## 1. Goal

> "the whole point of app is JIRA can understand the location of the technician whenever it want." (Harsha, 9 Dec)

**In one line:** while a technician is on the way to a job, Jira knows where they are, live, and the manager can act on it. Everything else the technician does stays as it is in the web app today.

> "rest all will be absolutely there just that this additional thing will be added." (9 Dec)
>
> "let's keep it simple and reliable is the goal" (9 Dec)

## 2. Why an app is needed

- **The web app can't do it.** Chrome pauses the page when the phone locks, or when Start trip opens Google Maps. So during the drive, the part the manager most wants to see, no location arrives.
- **A native service can.** It keeps running with Maps in front and the screen off. This is the one new thing the app brings.
- **A native app can also spot fake GPS.** Android marks readings that come from a mock-location app; a web page can't see that mark. The handoff already planned it: "Android app later: same web trigger/token flow + mock-location detection" (`fv-handoff.md`, item 6).

## 3. Vision: where it fits

- **The product:** field service inside Jira Service Management, competing with Salesforce FSM and ServiceNow FSM. "cheaper alternative is JSM + Field Trip" (8 Dec). It has to be reliable and scalable, not a demo.
- **One engine, several screens.** Forge is the engine (rules, records, positions). Rovo is the brain (decisions and answers), on the manager screen only (8 Dec). The Android app is one more screen on the same engine. It adds no logic of its own and no Rovo.

| Who | Where they work | What the Android app adds for them |
|---|---|---|
| Technician | The technician web app inside the Android app; or the browser, with the page kept open and visible | Location shared from Start trip to End trip; fake-GPS refusal |
| Manager | Apps → Field Trip, the queue, the issue's trip panel | A live position, with its age and accuracy, for every visit on the way |
| Rovo (manager only) | Dispatcher, Let Rovo decide | Fresher "who is nearest" inputs; summaries, not raw coordinates |
| Jira | The issue | Start and End trip facts, as today |

- **Why it matters for dispatch:** "managers can figure out who they can assign the ticket to by fetching the location as a request" (8 Dec). A live position for technicians on the way makes the nearest-technician pick real.

## 4. The idea in one picture

```text
Technician picks any of their assigned jobs
  Start trip ─► Jira gets the start facts (same as today)
             └► the phone starts sharing location for THIS issue
                (a quiet notification says so)
  Driving: Maps open, screen locked, points keep arriving
  End trip (within 50 m of the site) ─► Jira gets the end facts (same as today)
                                     └► sharing stops; the last point becomes history
Outside a trip, there is no continuous location sharing. Explicit one-time actions remain available.
```

**The position the manager sees for each technician:**
- On the way (En Route): the live point, with how old it is and how accurate.
- On site (In Progress): the customer's Site Coordinates, because End trip proved the technician was within 50 m.
- Between visits: the last customer site.
- Logged off: nothing.

## 5. Decisions

| # | Decision | Date | Harsha's words |
|---|---|---|---|
| 1 | **A wrapper around the existing technician web app**, not a rewrite. Claude (8 Dec) and Codex (9 Dec) both proposed native Kotlin screens; Harsha chose the wrapper. | 8–9 Dec | "wrapper app is what we thought"; "yes wrapper app is the first thought, let's keep it simple and reliable is the goal" |
| 2 | **Location only during a trip**, from Start trip to End trip. Never all day. (27 Dec: Start my day also records one position, row 8.) | 8 Dec, confirmed 9 Dec | "My manager wants to know where am I only from en-route to in-progress. Only then we need. Not 24 hrs, what am I supposed to do with their location all the time"; "we will purposefully live track location of the technician from start trip to end trip" |
| 3 | **Any issue the technician chooses**, not only the suggested next job. | 9 Dec | "that can be for any issue they choose in app" |
| 4 | **Start trip does two things:** it sends Jira the start facts as today, then starts live sharing until End trip. | 9 Dec | "the moment they click start trip it will send what jira wants and also live tracks his location until he ends the trip" |
| 5 | **Jira can ask for the position at any time.** The manager pulls it when deciding; there is no polling. | 8–9 Dec | "JIRA can understand the location of the technician whenever it want"; "by fetching the location as a request" |
| 6 | **With consent, and for work only.** | 8 Dec | "we are storing location upon consent and only work related apart from that we don't save right, same way" |
| 7 | **No tracking outside a trip.** On site = the site; between visits = the last site. | 8 Dec | "collect the location like that only" |
| 8 | **"Start my day" becomes log in / log off**, with no location (superseded 27 Dec: it records one position, for the job order and dispatch; `decisions.md`). Availability should be a real JSM fact that Rovo can act on. Where it lives is still open. | 8 Dec | "maybe convert that into technician log in log off toggle..? in JSM a real field that will suggest so that ROVO can act along" |
| 9 | **Everything else stays as it is:** the same screens, Jira's transition screens, forms, photos, and Jira's error text passed through. | 9 Dec | "rest all will be absolutely there" |
| 10 | **A quiet ongoing notification while sharing**, like ride-hailing driver apps. It came up when Harsha asked why captain apps show no notice; he accepted the answer. | 8 Dec | "wait so captian app users, all those people I don't see anything like that" → "that's ok" |
| 11 | **No skipping updates to save cost.** No "moved less than X" thresholds; cut cost only by removing waste. | 8 Dec | "Strict NO, don't do such things, this is where we reduce quality, please remember we need to build a reliable one and a scable one" |
| 12 | **Superseded by decision 13 below: the earlier app-required proposal.** Start trip and End trip on a configured visit must come from the Android app; the browser keeps everything else. Chosen knowing that iPhone technicians can't do visit trips until an iOS app exists. | 9 Dec | "Require the app" |

| 13 | **Both browser and Android remain supported.** Recommend Android for background tracking. The browser must remain open and active. No app-only migration is needed. | 9 Dec, latest clarification | "app or browser version both work the same, we recommend app because that will run in background as well, if you browser then you keep that wide open all the time (that's the trade off)" |

**Current browser/app choice (supersedes decision 12).** Both clients use the same authenticated trip protocol and Jira rules. The browser owns a foreground GPS watch, pauses when hidden, and offers Resume on return. Android owns a native foreground location service. A single browser tab owns the watch/queue using a Web Lock. Day/availability actions do not start tracking; explicit one-time saved-location, planning and arrival actions stay available.

There is no app-only switch-over. A permitted technician can adopt sharing for an already-En-Route visit when its existing start evidence matches; adoption does not rewrite its original Jira start facts. Native session binding protects installation ownership, while browser ownership is bound to its authenticated session. Neither is a claim of hardware/Play Integrity attestation.

**Unchanged rules the app must keep:**
- Start trip can be tapped from anywhere (7 Dec).
- End trip only within 50 m of Site Coordinates.
- App-written fields hold facts only, never predictions (7 Dec).
- Rovo is never in a technician action (8 Dec).
- Customer location comes from the typed address only (30 Nov).
- Deploy only when Harsha says so.

**What these decisions replace:**
- The handoff rule "Location is captured at two moments only (Start trip, End trip), never tracked." (`fv-handoff.md`).
- The trip sheet text "It is not tracked."

## 6. How the tracking works

This summarises the spec Harsha approved on 9 Dec.

- **The app.** A small Kotlin app shows the hosted technician page in a WebView. A native foreground location service does the tracking, separate from the page. It is a plain Android host, not Capacitor.
- **Sign-in.** It goes through the browser, as today. The app gets a one-time code back and swaps it for a session. That session sits in Android's Keystore and the page never sees it.
- **One trip at a time.** Each technician has at most one active trip, on one phone. To start another, end this one first.
- **Each point** carries the trip, a sequence number, position, accuracy, when it was observed, and the mock-location mark. Mock readings are refused.
- **Timing.** These are starting values, to be measured on real phones:
  - a GPS fix about every 10 s;
  - an upload about every 15 s;
  - shown as **stale** after 60 s without a fresh fix. A stale point is never shown as live.
- **No signal.**
  - Points wait on the phone (up to 10,000 points or 24 h) and upload later as history.
  - Late points never replace a newer position, and never make an ended trip live again.
  - Start and End trip still need a connection, as today.
- **End trip refused** (for example, more than 50 m from the site): the trip stays active and Jira's reason is shown. A lost reply is checked against the server, never repeated.
- **Stop sharing.** The technician can stop sharing at any time, even offline. This is recorded as "interrupted" and never counts as arrival.
- **Force-stop or reboot:** sharing does not restart by itself. The manager sees the position go stale.
- **Where the data lives:**
  - Live points in Forge storage, kept 90 days (the same as today's trail).
  - Start and End facts on the issue, as today.
  - No Jira field is updated every few seconds, because that would flood the issue history and fire triggers.
- **Who can see a position:**
  - a manager with Browse Projects and Assign Issues on that project;
  - the technician, for their own trip;
  - nobody from another project.
  - Rovo gets freshness and summaries, never raw coordinates.
- **The issue's trip panel** shows the trip state, latest point, its age and accuracy. Updates are pushed (Forge Realtime), not polled.

## 7. Not in version 1

- Tracking all day, or after End trip.
- A new screen design.
- Starting or ending a trip offline.
- A native iPhone app. iPhone technicians may continue using a supported browser kept open and active.
- The Play Store. The first delivery is a test APK; a store release is a separate step, with Harsha's OK.

## 8. Ruled out: don't propose again without Harsha

- **All-day location** ("Not 24 hrs").
- **Native Kotlin or Compose screens** that rebuild the web app. Harsha chose the wrapper.
- **Trusted Web Activity.** It can't hide the address bar, because the page lives on Atlassian's web-trigger host, where we can't publish the file a TWA needs. It also gets no native location service.
- **Sending fewer updates to save cost**, such as skipping when the technician hasn't moved far.

## 9. Cost and load

The active upload path now checks Jira assignment and En Route status freshly; it is not zero-Jira-call tracking. A typical batch makes one Jira read, about three KVS reads, five KVS writes/deletes and Realtime signing/publish. Operation receipts and the issue index are established at start rather than rewritten for every fix. See `docs/acceptance/2026-12-09-android-wrapper.md` for code-derived counts and evidence limits. Tenant quota headroom and simultaneous-technician capacity are unmeasured. Do not reduce freshness or skip updates to hide that work.

## 10. Status — 9 December 2026

The wrapper and shared foreground-browser trip client are implemented locally, uncommitted and not deployed. The test APK is `android/app/build/outputs/apk/debug/app-debug.apk`. Independent review findings were fixed; final local/emulator results and physical-phone limitations are in `docs/acceptance/2026-12-09-android-wrapper.md`.

Continuous sharing is trip-scoped in the new clients. Availability/day actions do not collect a GPS fix. Exact location reads are permission/issue-security checked. Browser trip sharing requires visibility; Android is recommended for background use. The native app-only restriction was not enabled, following Harsha's latest clarification.

Real phone/Jira acceptance and development deployment remain outstanding. Log in / log off is still app availability state rather than a new JSM field; where that should live remains an open product decision.

## 11. Open decisions (Harsha)

Decided: both browser and app work; Android is recommended for background sharing (decision 13, latest 9 Dec clarification).

1. **Where log in / log off lives:** a JSM Assets record, or app storage read by Rovo through an action.
2. **HR/legal sign-off** on the location notice and retention. The code keeps the trail 90 days; 24 months is proposed for audit records.
3. **Native iPhone app:** browser trips remain available; whether to add an iOS wrapper is a later decision.
4. **Play Store release and native attestation:** separate later work, with explicit approval. Current sessions do not prove hardware integrity.
5. No app-only switch-over is needed; browser trips remain supported.
6. **Final timing values**, after measuring on real phones.
