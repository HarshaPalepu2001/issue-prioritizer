# Codegeist submission preparation

Working draft, 20 December 2026. This is not a record of a completed submission or a successful judge rehearsal.

Deadline: 22 December 2026, noon Pacific time / 23 December 2026, 1:30 a.m. India time. [Official rules](https://codegeist2026.devpost.com/rules).

## Release and entry checklist

- [x] Devpost account is registered for Codegeist (observed 20 December).
- [x] Forge manifest includes Jira/JSM modules, two Rovo agents and a `rovo:mcp` module. Commits dated 15–19 December show updates during the submission period.
- [x] An installation link was created and used to install the production app on another site, according to the current project state. Obtain the current link from the developer console for the submission; do not substitute the technician web link.
- [ ] Open the current installation link as a judge on a fresh suitable site, install the production app, and complete the steps below. Record the app version, site, date, failures and workarounds.
- [ ] Rehearse a real visit from request through assignment, Start trip, End trip, checklist/proof and completion. Check the address pin first; wrong geocoding can prevent arrival.
- [ ] Verify Dispatcher and Auditor answers against the visit; test at least one MCP tool from Rovo Studio if claiming the MCP bonus. Ensure the displayed agent instructions are the ones in the deployed release.
- [ ] Verify production sign-in after the latest relay-key deployment, road-distance provider behavior, address lock after Start trip and browser sharing auto-resume on a phone. Earlier successful sign-in predates the latest key rotation.
- [ ] Review the worktree's modified and untracked files and choose the exact release. Preserve other agents' work. Do not deploy or commit without Harsha's instruction; the repository requires explicit deploy approval in the current conversation.
- [ ] Confirm the installation link and supporting configuration will remain available throughout judging, 5 January–3 February 2027.
- [ ] Resolve the `app.rovo` metadata requirement and validate with a compatible Forge CLI before 5 January. Atlassian says deployments of apps with `rovo:mcp` will be blocked without it from that date: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/. The current manifest has the metadata commented out; the project notes say the installed CLI rejects it. This is a deployment deadline, not evidence that an existing deployment will stop working.
- [ ] Prepare and publish an English demonstration video on YouTube, preferably under five minutes. Show the actual production behavior on the intended device and the bonus features claimed. Check the link opens publicly.
- [ ] Complete the Devpost form: project description, Forge/Atlassian explanation, category, applicable bonus entries, video, installation link and detailed setup instructions. The project-start action currently presents a CAPTCHA.
- [ ] Confirm entrant/team ownership, eligibility and rights to all code, names, visuals, music and third-party services. Verify permission to use any real customer, location or other personal data in the public video.
- [ ] Review the completed entry and submit before the deadline. Save evidence of Devpost's submission confirmation.

## Draft judge instructions — rehearse before sending

1. Open the supplied **Forge installation link** and install Field Trip for Jira on your Atlassian Cloud site. You need Jira Service Management and a site administrator who can configure the service space. Enable Rovo where available for the agent features. A production installation and its app permissions are required.
2. In Jira, open **Apps → Field Trip → Set up**. Choose a new Field Visits space, name and key, and select people who can be assigned visits. The first selected person is the space lead. Check the country and time zone: the country controls address lookup. Start setup; if Jira times out, use **Retry** to continue the saved run.
3. At **Finish in Jira**, complete both items. The wizard supplies site-specific field IDs and buttons to open Jira or ask Rovo. Rovo may perform only part of the task, so check its response and finish any missing work in Jira:
   - Put **Book a field visit** in the General portal group. Add Site Address, Visit Type, Preferred Visit Date, Description and Attachment to its portal form. Use the field IDs shown by the wizard to distinguish same-named fields.
   - Create or configure the six requested SLAs. Use the exact site-specific names and conditions in the wizard's Rovo message. The template is: dispatch (2 h), start trip (1 h), arrive on site (8 h), resolution (16 h), collect feedback (16 h), and on-site time (no goal); no pauses, using the sample 9–5 calendar for goals. The readiness check currently checks for the six fields, not all their goal or timing conditions: verify those in Jira.
4. Select **Re-check** until both items are Done. If duplicate SLA names make the result ambiguous, follow the wizard's instruction to create a test visit and re-check. Do not assume a Rovo response means the setup succeeded.
5. Create a test visit using a complete, real address you can safely reach. Inspect the resulting location before starting. Assign an eligible person, open the technician link shown in Field Trip, sign in with that person's Atlassian account and grant only the permissions needed to test. On a phone, allow location when prompted.
6. Start the trip, view its progress from the Jira issue, and end it at the site. Complete the visit with the required checklist and proof. Inspect the issue's Field Trip panel and ask Field Trip Auditor what happened. Ask Field Trip Dispatcher for a recommendation using suitable on-duty test data. Actual screens and prerequisites must be confirmed in the rehearsal.
7. For the MCP bonus, in Rovo Studio connect the Field Trip tools to a custom agent and ask it about the test visit; check the answer against the issue. External MCP clients require separate site-admin enablement; do not assume that is enabled. See [Atlassian's MCP instructions](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/).

The service uses provider credentials configured by the app operator; judges should not be asked for the operator's secrets. Confirm actual availability, coverage and quotas during the rehearsal.

## Draft project description

**Field Trip — field service built into Jira Service Management**

Field teams need more than a ticket: someone has to choose a technician, get them to the right site, record the visit, and explain what happened later. Field Trip brings those steps into Jira Service Management.

A dispatcher can view field visits and technician context, then use the Field Trip Dispatcher Rovo agent to help decide who should take a visit. A technician signs in on a phone, sees assigned work, and starts and ends a trip from the field. The Jira issue brings together visit progress, the on-site checklist and proof. The read-only Field Trip Auditor answers questions about the recorded visit trail.

Field Trip is built on Atlassian Forge and integrates with Jira Service Management and Rovo. Its Forge Rovo MCP module exposes read-only Field Trip actions as tools for other agents. A setup wizard creates much of the service-space configuration; a Jira administrator finishes the portal and SLA configuration and verifies it with the wizard.

**Suggested category:** Apps for Specialized Industries, positioning the app for field-service operations. **Suggested bonuses:** Best Agents and Best app with Atlassian MCP, after both are demonstrated. Do not claim Teamwork Graph or Marketplace bonuses without separate evidence.

## Suggested video outline — under five minutes

Use a rehearsed production environment and avoid presenting unverified behavior as working.

| Time | Show |
| --- | --- |
| 0:00–0:25 | The field-service problem, the dispatcher and the technician. |
| 0:25–1:05 | A real request and the Field Trip dispatch context in Jira; show the Dispatcher recommendation and its supporting data. |
| 1:05–2:30 | Phone sign-in, assigned visit, Start trip, and the issue panel; show End trip at the verified site. Edit time only if the sequence stays clear. |
| 2:30–3:15 | Complete the checklist and proof; show the resulting Jira visit. |
| 3:15–4:05 | Ask the Auditor about that same visit and show the recorded facts. Demonstrate a real MCP tool invocation if entering that bonus. |
| 4:05–4:40 | Briefly show setup and name the required admin steps; close with who benefits and how Forge, Jira Service Management and Rovo connect. |

Recordings, public video, and a completed rehearsal are still outstanding; this outline is not a substitute for them.
