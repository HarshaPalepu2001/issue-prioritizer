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

## Judge instructions and project description

Replaced 22 December by [codegeist-devpost-entry.md](codegeist-devpost-entry.md): the Devpost text, bonus write-ups and testing instructions, ready to paste. Its opening list says what must be settled before submitting. The 20 December drafts that were here are in git history (`e6b7c9d`).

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
