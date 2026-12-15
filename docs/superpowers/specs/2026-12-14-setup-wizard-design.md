# Set up wizard (Apps → Field Trip), design

Date: 14 Dec 2026. Status: built as a page against a stubbed step runner; the real steps are judge-journey Tasks 1–5.

## Why

Harsha's mockup "Field Management Service — Setup Wizard" is the look of the any-site design's Set up page (`2026-12-12-any-site-setup-design.md` §2, which lives in the main checkout). He asked for it "in forge global screen" and, asked about the mockup's "Link existing JSM space" path, said "Yes, drop it" (decisions.md, 14 Dec). Then: "Build it now", in parallel with the session doing judge-journey Tasks 1–5.

## Goals

- A Jira admin on a fresh site goes from Apps → Field Trip to a working Field Visits space in five screens, with no Jira admin knowledge.
- Every failure shows Jira's own text and a Retry that resumes where it stopped.

## Non-goals and anti-goals

- No "Link existing space" (dropped). Setup only creates.
- No Facilities template content: the preview lists what Field Trip really creates.
- Never pretend: until the resolvers exist the deployed page reports Jira/Forge's error; the fake runner exists only in the local preview.

## Approaches

1. Build the page now against the resolver contract, with a local preview and fake runner (picked by Harsha, 14 Dec: "Build it now").
2. Fold it into the plan as Task 6 and build it after Tasks 1–5. Simpler, but Harsha sees it later.

## The screens

1. **Start**: one card, "Field Visits", what it is in one line, "Set up". Non-admins see "Only a Jira admin can set up Field Trip." and nothing else. If a run is unfinished, the card says so and resumes it.
2. **What you'll get**: request type (Book a field visit), the workflow as lozenges (Open → Assigned → En Route → In Progress → Visit Complete → Closed, Cancelled), the visit check on Start trip / End trip / Complete visit / Close, the on-site checklist, the field groups with counts, the assignee lock. "Not included" names SLAs and queues (no public API; the judge instructions cover them). "What you'll fill in": name, key, people.
3. **Set up your space**: Space name (default "Field Visits"), Space key (from the name until edited; checked free on blur), People (Jira user search; first = space lead, the rest = technicians; at least one; you are added first by default), and one line "Maps: India · Asia/Kolkata  Change" (prefilled from the admin's Jira profile). Create space.
4. **Setting up your space…**: one row per step (waiting, running, done, failed). Failed shows Jira's text and Retry. Warnings (request type) are listed but do not stop the run.
5. **Your space is ready**: Space, Key, People added, Request types 1, the technician link (Copy), "Create a test visit" (address input), "Open space".

## Resolver contract (manager resolver, all admin-only, checked fresh)

- `getSetupState() -> { isAdmin, configured, run, technicianUrl, defaults: { name, key, country, timeZone }, me: { accountId, displayName } }`
- `searchPeople({ query }) -> { people: [{ accountId, displayName }] }` (Jira user search as the admin)
- `checkSpaceKey({ key }) -> { free: boolean, message? }`
- `startSetup({ name, key, people, country, timeZone }) -> run`
- `runSetupStep({ runId }) -> run`
- `createTestVisit({ address }) -> { issueKey }`

Run shape is the plan's (Task 3) plus `inputs.people`. Steps: `check, project, fields, statuses, screens, workflow, form, requestType, people, settings`. The **people** step adds each person to the space's **Service Desk Team** role (the agents role the JSM template makes; its permission scheme lets that role be assigned), so no new role is made; the first person is also the lead.

## My calls (Harsha may change them)

- Regions are not asked: default "All areas" (any-site design), editable later.
- One template card on Start, not a separate "Choose a template" screen.
- The wizard opens on its own when the site is not set up, and from a "Set up" button in the manager page header otherwise.

## Server side (built 14 Dec, not yet run on a real site)

Code: `src/lib/fv-template.js` (the FV space as data, read from mgtechdemo on 14 Dec), `src/lib/setup-run.js` (the ten steps, pure, Jira passed in), `src/setup.js` (resolvers: admin check, Jira as the admin, run record), `src/lib/settings-check.js` + `src/settings.js` (the `settings:spaces` record, plan Task 1's first half). Resolvers are on the manager resolver in `src/index.js`.

How a run survives failures:
- Every object setup makes carries `[ft:<runId>]` in its description; a retry finds it by name and marker instead of making a second. Same-named objects without the marker are never used, except site-wide statuses and resolutions, which are shared by name (Open, In Progress, Closed usually exist).
- The run is saved after every object Jira makes. A step stops starting new work with under 5 s left of its 18 s and is simply called again.
- A best-effort lease (25 s) makes a second open tab wait instead of doubling work.
- Setup never deletes anything.
- Tested against a fake Jira: losing Jira's answer at any one of the ~200 calls, then Retry, finishes with nothing made twice.

More calls of mine (Harsha may change them):
- The visit work type is the space's first standard type from the JSM template, not a new "Field Visit" type (one fewer site-wide object).
- No SLAs and no urgency field in the new space (`urgencyField: null`, `slaFields: []`); FV's SLAs are on mgtechdemo only.
- A refused request type is a warning on the Ready screen, not a stop (the JSM request type API is experimental). The portal form fields (Site Address, Visit Type) are always a warning: JSM has no public API to put fields on a request type's form.
- The checklist form: if the build has no form design, the form step stops and says exactly which form to add; Retry finds it by name and carries on.

Not proven yet (the spike, plan Task 4), each in one place in `setup-run.js`:
- Rule keys for the transition screen, setting the resolution, and stamping Visit Completed At (`RULES`, marked UNVERIFIED). The required-fields, forms-submitted and app-check keys are read from live FV.
- Whether Forge's `requestJira` reaches the Forms API (`formsPath` in `src/setup.js`), and the form design JSON (not in the build yet).
- How `PUT /workflowscheme/project` answers (at once or with a task); both are handled.
- Scopes (added to `manifest.yml` 14 Dec, Harsha: "Yes, add scopes"; not deployed): `manage:jira-project` (screens, the Forms API), `read:servicedesk-request` (service desk and request type lists), `read:requesttype:jira-service-management` + `write:requesttype:jira-service-management` (creating the request type; granular only). Creating the space, roles, fields, statuses and workflows is under the existing `manage:jira-configuration`. Read from Atlassian's OpenAPI specs; some per-operation scopes there came from a summary, not verbatim text, so the spike confirms them. The next deploy is a major version; after it, `forge install --upgrade` on each site.

## Fresh-site findings

- 14 Dec, prema-naik: a site without Jira Service Management can't have the space (`POST /project` with `service_desk`: "An invalid project type was specified"). The check step now reads `GET /rest/api/3/project/type/accessible` and stops before anything is made, asking the admin to add JSM.
