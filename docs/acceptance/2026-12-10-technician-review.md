# Technician Android app, web app, buttons and API review

Reviewed 10 December 2026 against the current mixed working tree on `Field-Trip`. The state file reports development v6.30.0. That version was not independently reconciled against a downloaded deployment in this audit.

**Verdict: useful foundations, but the clients cannot yet be certified as correct, consistently responsive, or fully accepted.** There are confirmed correctness defects and avoidable waits. Passing unit tests do not cover all of these interactions. No application code was changed, no Jira write was made, and nothing was deployed, committed or pushed. This report and its local diagnostic fixtures are the audit's deliverables.

## Configuration and programming

Both clients use the same `src/technician-page.js` page and `src/technician-app.js` Forge web-trigger API. Android loads that page in a WebView and replaces its transport/sign-in/location operations with a restricted native bridge. It adds an Android foreground location service and a durable SQLite upload queue. Shared backend/UI delays therefore affect both clients; native scheduling adds its own delays.

| Area | Current configuration and assessment |
| --- | --- |
| Forge | Node 24, arm64, 256 MB. A single web trigger serves HTML, OAuth callbacks and authenticated JSON routes. No production/staging deployment is recorded. Raising memory is not a substitute for measuring the CPU/network problems below. |
| Browser | Bearer session, cached page through a service worker, saved last job list, trip-scoped GPS queue with a Web Lock. Browser tracking requires the page visible; it cannot provide Android background guarantees. |
| Android | Android 10+; compile/target SDK 36; version 0.1.0. Exact installation HTTPS URL compiled through `FIELD_TRIP_URL`. Rebuilt with the documented development URL. Debug signing only; not a release APK. |
| Native security | Exact origin/main-frame/path bridge checks, API allowlist, external-browser OAuth, verifier-bound exchange, Keystore encryption, blocked cleartext/mixed content and SSL-error cancellation are good foundations. |
| Jira writes | Ordinary notes, forms and transitions use the technician's OAuth identity. App-owned trip facts use the app with explicit capture/validator checks. The generic mutation ownership gap below still needs fixing. |
| Code organization | Pure logic in `src/lib` and effect adapters outside it is a good seam. One shared UI prevents separate Android/browser form implementations. The 2,931-line page and native controller still combine too many independently asynchronous concerns. |
| Project configuration | Project/field/status IDs are centralized in `src/spaces.js`, as required here. This is configured for the known installation; that is not evidence of multi-site readiness. |

## API and performance findings

### 1. P1 — Android queues unrelated work behind slow network/GPS calls

`android/app/src/main/java/com/fieldtrip/technician/MainActivity.kt:143` dispatches every bridge command onto `controller.worker`. `NativeController.kt:17` creates one single-thread scheduled executor, also used for location callbacks and uploads. `Locations.kt:45` blocks that worker waiting for a fix for up to 30 seconds. `ApiClient.kt:17` performs blocking HTTP with 20-second connect and 30-second read timeouts.

Consequently a job load, photo upload or GPS wait can hold up `/api/me`, later button actions, status snapshots and location queue processing. The page's apparent parallel startup requests are serialized in Android. The bridge's 90-second promise timeout does not cancel queued native work.

**Fix direction:** keep trip state mutations serialized, but separate bounded read/network work and cancellable one-shot location acquisition from that owner. Apply results through the owner with operation/generation checks. Do not simply replace the executor with an unrestricted pool: that would break the current receipt and queue guarantees. This is source-confirmed; device queue-wait timings remain unmeasured.

### 2. P1 — Generic transitions trust stale assignment despite a fresh assignee read

`src/technician-app.js:614` accepts the cached job, then `:623` reads fresh screen/issue data, but `:632` transitions without comparing `issueFields.assignee.accountId` to the signed-in account. The probe supplied a freshly reassigned issue and observed **HTTP 200 and one transition write by the previous technician**.

`requireOwnJob` at `:572` also checks only the cached owner. Notes, uploads and form operations rely on that cache. Jira still enforces the user's own permissions; this is an application assignment-rule bypass when the previous technician retains normal project permissions, not a claim that Jira permissions are bypassed.

**Fix direction:** enforce fresh assignment and supported project checks at the mutation boundary. Reuse the fresh issue read where already available. Cached ownership can accelerate display, not authorize changes. Test reassignment while a screen is open and when the issue-event update is delayed.

### 3. P1 — Temporary OAuth throttling destroys the sign-in

`src/atlassian-auth.js:203` treats every 4xx refresh response as revoked credentials and deletes the stored tokens. A controlled **429** response caused token deletion and a null access token. This can make temporary load/throttling become a forced sign-in in either client.

**Fix direction:** delete tokens only for definitive grant rejection. Preserve them on throttling/transient failures and return a retryable error with a bounded policy. Also deduplicate concurrent refreshes. Atlassian documents 429 and `Retry-After` as rate-limit recovery signals: [Jira rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/). The probe establishes the current branch behavior; it does not claim a real refresh endpoint was throttled during this audit.

### 4. P2 — Every job list waits for a full road matrix

`src/technician-app.js:505` fetches the matrix before returning jobs, regardless of order. `src/ola-maps.js:161` asks for the start plus every located job against every located job. The actual handler, with a controlled Ola transport and 15 located jobs, made **6 HTTP requests / 240 pairs** for each of Priority, SLA and Best trip. Repeating Priority did the same work again. The requests run in two waves of three.

For a fixed ticket order, only the actual consecutive travel legs and direct origin-to-job labels are needed: up to 29 distinct legs for this fixture, rather than 240 pairs. Best/Round trip search still needs its comparison matrix. Repeated identical calls are not by themselves permission to reuse old live traffic.

**Fix direction:** separate authoritative job/status loading from road enrichment, showing an honest calculating state; choose exact road requests based on the selected order. Benchmark the batching strategy: the current sparse `fetchPairs` helper can increase HTTP call count, so fewer pairs alone does not prove lower latency. Preserve fresh traffic and exact coordinates; no movement thresholds, stale-traffic TTLs or approximate distances are proposed.

### 5. P2 — Exact planning repeatedly formats time zones in its inner loop

`src/lib/route.js:173` evaluates the time-of-day curve during the subset search. Each curve call enters `src/lib/traffic.js:183` and performs three `Intl.formatToParts` conversions plus date/object creation. On this Mac, with no network/storage, the retained fixture measured:

| Jobs | Planner time | Traffic evaluations |
| --- | ---: | ---: |
| 5 | 2 ms | 340 |
| 10 | 199 ms | 46,120 |
| 12 | 1,199 ms | 270,384 |
| 15 | 80 ms | 18,870 |

Another initial run took 1,640 ms for 12 jobs. The 15-job path uses a different search strategy; it is not evidence that more jobs generally cost less. These are local diagnostic measurements, not Forge percentiles. They identify work that the normal constant-traffic unit fixtures underrepresent.

**Fix direction:** precompute/reuse the exact time-zone/hour segments for a planning invocation and evaluate the same curve cheaply. Prove identical decisions and travel values across boundaries and skew cases. Do not lower the exact-search threshold or replace traffic with a constant merely to improve a benchmark.

### 6. P2 — Refresh and distance selection wait for GPS before asking for jobs

`src/technician-page.js:1161` and `:2864` wait for `refreshPlanningFix()` before `loadJobs()`. Browser GPS has a 20-second timeout; Android's one-shot acquisition can wait 30 seconds. The probe held GPS unresolved and observed **zero new jobs requests after the selection**, with Refresh still enabled. The order control changes immediately without communicating that recalculation is pending.

**Fix direction:** load fresh job facts promptly and represent distance calculation separately while obtaining a suitable fix. Coalesce repeated refreshes and expose a pending state. Do not label old distances fresh or publish route-planning fixes as live tracking.

### 7. P2 — A delayed job reply undoes an order selection

`src/technician-page.js:1162` changes the selected order before GPS resolves; the request generation increments only later in `loadJobs()` at `:1205`. An older reply can therefore pass the guard and `takeJobs()` overwrites `state.order` at `:1277`.

The full-page probe selected Distance/Best while an older Priority refresh was pending. That reply changed the picker back to Priority; after GPS resolved, the next request also asked for Priority. This confirms the underlying race noted in the state file, using a second order pair.

**Fix direction:** invalidate prior results at intent time, preserve the captured intended order through GPS, and apply a result only when its generation/order/session still matches.

### 8. P2 — Android waits on the network before using its cached page

`MainActivity.kt:75` reads the saved HTML only in the network-error catch at `:87`. A slow/unreachable connection can consume the configured 15-second connect/read waits before the cache opens. In native mode the page deliberately skips the browser service worker, so that worker's immediate cached opening does not help.

**Fix direction:** validate and show the installation-bound cached shell promptly, then revalidate it, retaining update/compatibility and security-header behavior. Measure launch while online, slow, offline and after deployment. Actual device launch time was not measured here.

### 9. P2 — Request deadlines and rate-limit recovery are inconsistent

The browser `api()` at `src/technician-page.js:621`, Jira transport at `src/user-jira.js:16`, and Ola client at `src/ola-maps.js:43` have no explicit application deadline/cancellation policy. Generic API handling maps upstream 429 to a 502-style failure; it does not propagate a useful retry delay. Slow requests can occupy button state/native queues until a lower layer fails. Forge web-trigger invocations themselves have a [55-second runtime limit](https://developer.atlassian.com/platform/forge/limits-invocation/).

**Fix direction:** define an end-to-end budget and bounded per-dependency timeouts; preserve meaningful failure categories. Respect `Retry-After` for safe reads. Retry uncertain trip writes with the same persisted operation ID and reconcile Jira before claiming failure/success. Do not blindly retry comments, uploads or generic transitions: they do not all have idempotency receipts.

## Buttons and interaction findings

### 10. P2 — A late screen response replaces another open sheet

`src/technician-page.js:2578` loads transitions and later changes the single shared sheet without checking which sheet/job is still open. The probe opened Update status, dismissed it, opened Add note, and then delivered the old transition response. The note editor was replaced by **Save status** controls. `openFormSheet()` has the same unguarded reply pattern.

**Fix direction:** give each sheet opening a generation and job/action identity. Invalidate on close/replacement; guard success, errors and post-save UI effects. Keep this independent from the job-list generation.

### 11. P2 — Interrupted-trip exit protection is only partly enforced

The page's `tripBlocksLeaving()` includes interrupted trips. The server lists at `src/technician-app.js:263` and `:442` omit `interrupted`; native `NativeController.signOut()` also omits it. The actual server-function probe returned **200 for both End day and Sign out** with an unfinished interrupted trip, deleting the session. A stale client view or direct request can therefore bypass the page's protection.

**Fix direction:** use one unfinished-trip definition at client, native and API boundaries; test stale snapshots and interrupted pending operations. This does not require adding a separate Stop/release control, which the product decision ruled out.

### 12. P2 — Modal keyboard focus is not contained

The shared sheet declares `aria-modal="true"` at `src/technician-page.js:369`, but the implementation only tries to focus its first control and handles Escape. It has no Tab/Shift-Tab containment or background `inert` handling. Background controls remain keyboard reachable while the sheet is open.

**Fix direction:** implement proper modal focus entry, containment, return and background inertness; check with keyboard and a screen reader. Source-confirmed gap; no full accessibility-conformance claim was attempted.

## What was verified

| Check | Result and limits |
| --- | --- |
| Existing Node suite | **445/445 passed**, no failures/skips. Includes pure validation, forms, transition payloads, trip receipts, duplicate/late uploads, stale coordinates, wrong-device/reassignment stream handling, browser/native UI integration and service-worker tests. Several UI tests are source assertions or a stand-in DOM, not a real browser. |
| Added diagnostic script | All assertions passed, reproducing the defects and smoke flows in [`technician-review-2026-12-10/results.json`](technician-review-2026-12-10/results.json). These assertions prove current defective behavior; they are not regression tests claiming a fix. The script retains actual function bodies with fake transport/storage boundaries. |
| Shared-page button smoke | In both browser and native-bridge modes: Details, opening/submitting Add note, Update status, Save status and Close passed against controlled APIs. The late-response and order-selection flows failed as described above. |
| Live browser | Opened the installed technician URL; jobs rendered. Details → Update status loaded Jira's available cancellation screen and required reason; Cancel closed it. No note/status/trip submission was made. The page reported another-device trip and showed an En Route job; that existing state was not altered. |
| Custom UI build | `npm run build` succeeded. This validates the separate Jira React bundle; it does not benchmark the technician page. |
| Forge lint | **0 errors, 1 warning:** `app.rovo` requirement before 5 January 2027. Initial sandbox Keychain/DNS failure was resolved by running the read-only lint in the permitted host context. CLI 14.1 also reported an available update. No tool/config upgrade was performed. |
| Android | `testDebugUnitTest lintDebug assembleDebug` succeeded against the documented URL. **9 JVM tests, zero failures/errors.** Lint has **17 warnings**, not a warning-free result. Dependencies/i18n/backup rules and guarded WebView calls need triage. The static-context and JavaScript warnings are not automatic proof of a leak/XSS: the controller stores application context and the bridge is origin-gated. Do not blindly replace durable state commits with asynchronous preferences writes. |
| UI source detector | 18 advisory design-token findings, no primary findings: 15 type-ramp differences, two literal colors, one radius. They are design-document consistency advice, not measured speed or contrast defects. |
| Device acceptance | `adb devices -l` returned no connected device/emulator. Fresh device instrumentation, screen-lock/Maps tracking, camera/file selection, battery/network recovery and physical GPS acceptance did not run. Earlier acceptance evidence is not substituted for this run. |
| Diff hygiene | `git diff --check` passed. Existing source/manifest/Android changes were preserved. Only the report, diagnostic directory and state-file audit entry were authored in this audit. |

The source has large touch controls, focus-visible styling, reduced-motion handling, safe `textContent` insertion and a coherent light theme. A full mobile viewport/contrast/screen-reader audit was not performed, so no overall UI health or WCAG score is assigned. CodeRabbit's remote review was not run; these are locally traced and reproduced findings, not an external-review certification.

### Button acceptance matrix

| Flow | Current evidence | Remaining acceptance |
| --- | --- | --- |
| Sign in/out, Start/End day | Existing OAuth/session/UI tests; interrupted API-exit gap reproduced | Real Android OAuth round trip, stale-state exits and account change on a phone |
| Refresh/order/Best/Round | Existing tests plus full-script order-race/GPS-gate reproductions | Slow/reordered real replies, repeated taps, pending feedback and correct final selection |
| Job rows/Details/Close | Local shared-page smoke plus live Details | Narrow viewport, keyboard and screen-reader interaction |
| Navigate/Open in Jira | URL construction/allowlist reviewed; live links visible | Actual Android Maps/browser handoff and return while tracking |
| Start/End trip/Resume/Check start | Existing client/state-machine suites cover receipts, denied GPS, observers, stale replies, interruption and stop-at-end | Real selected-issue Jira journey, 50 m refusal/acceptance, duplicate taps, process kill and offline recovery |
| Notes/status/Complete job | Local note/status smoke, screen validation suites, live read-only transition load | Real submit with Jira validator errors, completion fields and history author; stale sheets need fixing first |
| Photos/files | Resize/upload validation and Android chooser implementation reviewed | Camera/gallery/PDF actual selection, cancellation, interrupted upload and on-site proof acceptance |
| Forms/drafts/submit/back | Existing pure form/payload tests; shared sheet response race found | Real Jira checklist attach/save/submit and return to Complete job in both clients |
| Saved places/round base | Existing validation/routing tests and implementation reviewed | Real user-property permissions, save/remove/choose and delayed-sheet replies on both clients |

It is therefore **not established that all buttons work end to end**. The table distinguishes code/local tests, live observation and missing device/Jira acceptance.

## Fix order and speed acceptance

1. Fix fresh mutation ownership, transient OAuth handling and the unfinished-trip API guard. These protect correctness while changing concurrency.
2. Separate Android blocking work from the serialized state owner, preserving the operation receipts. Guard job/sheet results by current intent and session.
3. Make fresh jobs visible independently of GPS/road computation; expose pending road calculations. Retain cached data only with an honest saved/updating state.
4. Optimize the exact traffic curve and measure order-specific road batching. Keep fresh dependency reads and truthful distances; never introduce a hidden accuracy tradeoff.
5. Add the regression cases from these probes at real call-site seams, then run the button matrix on a device and the development tenant before requesting deployment approval.

Proposed acceptance targets, **not achieved measurements**: local tap feedback within 100 ms; an available cached shell/list within 500 ms on the target phone; normal fresh job facts p95 under 2 seconds on the agreed network; planner CPU under 100 ms for the retained 12-job fixture with identical output. GPS acquisition, road enrichment and Jira commit need separate measured p50/p95 budgets and honest pending states. No credible speedup multiplier or live p95 can be claimed from this audit.

For capacity evidence, record queue wait, dependency duration, pairs/HTTP requests, KVS operations, retries and total time by endpoint; exclude credentials and coordinates. Warm job loading currently includes two session-key reads, four status-record reads, preferences, job metadata/page reads, traffic-profile read/possible write, and on-duty progress reads/write in addition to the road matrix. Startup repeats some of those reads through `/api/me`. Each active point batch additionally performs a fresh issue check, durable history/state writes and realtime invalidation; preserving that authorization is required. Trip GET currently also takes the exclusive trip lock and returns BUSY during another operation, so contention must be measured alongside latency rather than mistaken for network speed.

Reproduce without network or Jira changes:

```sh
node docs/acceptance/technician-review-2026-12-10/probes.mjs
```

The command rewrites only its diagnostic `results.json`. Source fingerprints and fixture timing scope are included there. No product/performance fix has been applied by this review.
