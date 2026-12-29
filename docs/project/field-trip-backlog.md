# Field Trip backlog

Harsha deferred these three items on 27 December 2026 after reviewing the [Devpost submission](https://devpost.com/software/field-trip-up7wxc). Numbers 1–3 are local references. No Jira keys have been issued.

## 1. Verify technician presence before a client rollout

**Deferred until client rollout planning.** Keep simulated browser locations available for testing now.

The web app checks the reported position against the destination when the pin is exact. A simulated browser position can pass that check. In the production demo on 27 December, a simulated journey finished 5 m from the pin and the visit reached Visit Complete.

**Acceptance criteria**

- Distinguish what the device can verify from what the browser reports. An unknown result must remain unknown in the audit record and the Auditor's answer.
- Check a real device, a simulated location and a device that supplies no simulation signal. Document the limits of each result before client use.
- Keep a way to test the full journey with simulated locations without presenting the result as independently verified presence.

See [browser readings](../../src/lib/browser-trip-client.js) and [trip validation](../../src/lib/mobile-trips.js).

## 2. Monitor every SLA on every ticket across the Jira site

**Deferred.** Cover all projects on a site, all their issues and every applicable SLA throughout its lifecycle. Respect the viewer's Jira permissions.

The dispatch list stops following a visit after work is complete. The feedback SLA starts at that point. On 27 December, Jira showed the feedback SLA on [BV-1](https://mgtechdemo.atlassian.net/browse/BV-1) as breached while the visit was still awaiting closure. The Dispatcher's risk list excluded it.

**Acceptance criteria**

- Include all accessible projects and all issue pages, even when the dispatch board displays only a subset. Read each project's actual SLA definitions and cycles where available.
- Follow each applicable clock from start through pauses, breaches, completion and any later cycles. Include feedback after Visit Complete and retain the final outcome after closure.
- Surface at-risk and breached clocks to the manager and Dispatcher with the issue and SLA name. Distinguish incomplete reads from a clear result.
- Compare results with Jira across multiple projects, including an issue beyond the first page, a completed visit awaiting feedback and a reopened ticket. Check with a restricted viewer as well.

See [dispatch queries](../../src/lib/dispatch-grid.js), [the Dispatcher brief](../../src/lib/rovo-answers.js) and [the feedback clock](../../src/lib/fv-template.js).

## 3. Verify SLA settings during Set up with Forge support

**Deferred pending a supported way to read the configuration.** Keep the current Created status and manual Open SLAs check.

Set up checks for the expected SLA names. That alone cannot establish that the goals, calendars or clock conditions match. The Jira settings endpoint and a subsequent GraphQL read were refused in earlier Forge tests.

**Acceptance criteria**

- Ask Atlassian Forge support which supported API and permissions allow the app to read the settings for the intended project.
- If accessible, compare each expected SLA's goal, calendar and start, pause and stop conditions with the template. Report missing, duplicate and mismatched settings separately.
- Verify the outcome for a matching setup, a correctly named SLA with a wrong goal or condition, and a denied read. When settings cannot be checked, explain what the admin must verify.

See [Set up checks](../../src/lib/setup-readiness.js) and [the admin message](../../static/hello-world/src/setupSteps.js).
