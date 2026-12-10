# Technician reliability and performance implementation plan

**Goal:** Fix the 12 findings in `docs/acceptance/2026-12-10-technician-review.md`, test both clients and keep all work local.

**Architecture:** Keep shared UI/backend and trip operation receipts. Isolate native blocking reads from serialized state changes. Return fresh job facts separately from exact road enrichment. Remove repeated exact-model calculation and unnecessary matrix pairs without reusing stale traffic.

**Authorization:** Harsha explicitly requested all 12 fixes and tests on 11 December, with no deployment. Proceed through implementation and verification without a further approval checkpoint. Preserve the current mixed working tree; `/tmp/field-trip-fixes-2026-12-11-baseline` records the starting files. Do not apply parked changes, commit or push.

## Constraints and interfaces

- No accuracy/freshness tradeoff, no movement threshold, no new third-party service, no Rovo in technician actions.
- Existing 50 m arrival rule, precise GPS validation, receipt IDs and fail-closed capture rules remain authoritative.
- `GET /api/jobs?...&facts=1` returns fresh job facts and `planning: true`, without road/traffic work or route estimates. Normal GET returns the complete fresh plan with `planning: false`. Job `order` always names the requested order; interim distance rows do not claim a computed rank.
- Browser/native UI requests facts promptly while GPS is pending, then requests the full plan. Generations bind all replies to the current session, order and sheet. UI transport may add `facts` to the native jobs-query allowlist.
- Shared backend fetch helper owns bounded deadlines and at most one safe GET retry respecting a short Retry-After. Never blindly retry uncertain mutations. Return meaningful 429/timeout errors and retry delays.
- Android page cache: installation-bound HTML and response headers, immediately served when valid; revalidate off the page/operation owner, offer safe update without reloading an active form/trip.
- API cost: facts avoids all Ola and traffic-profile calls; generic mutations add/reuse one fresh issue ownership read; fixed orders cover exact direct and consecutive legs using measured rectangles, choosing no worse HTTP-wave/call count than the full matrix. No persistent road cache.

## Work and verification ledger

### A. API safety — findings 2, 3, 11 and backend portion of 9
- [ ] Write regressions for reassignment/unsupported projects, OAuth 429 and concurrent refresh, interrupted exits, timeouts/rate limits. Observe the failures.
- [ ] Implement fresh ownership, preserve transient credentials, unfinished-state guards, bounded backend transport and error mapping.
- [ ] Run focused tests and record changed files/results. Own `src/technician-app.js` except `handleListJobs`, auth/user-Jira modules, backend request helper, matching tests. Coordinate the request helper with Ola integration.

### B. Android — findings 1, 8 and native portion of 9/11
- [ ] Write regression tests for worker isolation, cached shell-first loading, interrupted exits and allowed facts queries. Observe the failures.
- [ ] Keep mutation/queue state serialized; separate generic HTTP reads and one-shot GPS from it, bound HTTP scheduling, preserve durable state/receipts, load a validated cached shell before revalidation.
- [ ] Run JVM tests/lint/debug build and instrumentation when available. Own `android/` only.

### C. Shared UI — findings 6, 7, 10, 12 and browser portion of 9
- [ ] Write full-page regressions for held GPS, reordered jobs/sheets, sign-out/session changes, request timeout, duplicate taps and modal keyboard focus. Observe failures.
- [ ] Implement facts-first loading with honest pending state, captured intent/generations, safe button completion/error behavior and modal focus/inertness. Guard every asynchronous sheet branch.
- [ ] Run shared-page tests for both native bridge and browser transports. Own `src/technician-page.js`, `test/fake-page.js` and relevant UI tests.

### D. Exact performance — findings 4, 5 and Ola portion of 9
- [ ] Write equivalence and matrix coverage/call-cost tests, plus facts-only handler tests. Observe failures.
- [ ] Optimize exact existing traffic slot evaluation; reduce fixed-order matrix work while preserving every consumed leg and current full search behavior.
- [ ] Integrate the facts endpoint after API safety edits; benchmark retained fixtures with output equivalence and record results.

### E. Integration and acceptance
- [ ] Run the full Node suite, UI build, Forge lint, Android unit/lint/APK and available device/browser checks. Inspect failures, not just summaries.
- [ ] Review session-only changes against the preserved starting tree. Fix any important review findings with regression tests.
- [ ] Update decisions/state and an acceptance report with all 12 dispositions, benchmark evidence and explicit device/live limits. Do not deploy.

## Review focus

- Reassignment or sign-out while a slow mutation/read is in flight must not authorize an old actor or render an old session.
- Facts visible during planning must not claim a final distance rank or fresh ETA.
- Native queue acknowledgements, pending Start/End IDs and interruption must survive new concurrency.
- GPS failure, throttling, uncertain writes and offline cache must remain recoverable without duplicate Jira effects.
- Time-zone boundaries, repeated coordinates, missing pins and >15-job limits must not reduce established calculation accuracy.
