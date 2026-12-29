# Field Trip manager screen: design

**Status: direction agreed with Harsha on 8 Dec 2026. The Rovo parts (sections 5–7) were built on 8 Dec 2026 at Harsha's request ("all rovo agents required … get it done"), tested locally, not yet deployed. The page additions in section 4 ("To add") are not built.**

Built (8 Dec 2026, uncommitted):
- `rovo:agent` **Field Trip Dispatcher** (`field-trip-dispatcher`); its instructions are in `issue-prioritizer/rovo/dispatcher-prompt.md`.
- Six `action` modules in `issue-prioritizer/src/rovo-actions.js`, answers in `src/lib/rovo-answers.js`:
  - the Dispatcher's four: `get-needs-attention`, `get-visit-candidates`, `get-technician-day`, `assign-visit`;
  - `get-visit-trail` and `get-period-summary`, which the Dispatcher also uses, so period and audit questions can be asked from the page (`rovo.open` opens only this app's own agents).
- `rovo:mcp` **Field Trip** (`field-trip-mcp`): every read-only action (not `get-technician-distances`, 27 Dec), for Field Visit Auditor in Rovo Studio. `assign-visit` is not exposed there.
- On the page: "Brief me" in the header and "Ask Dispatcher" on each "Needs you" visit, both shown only when `rovo.isEnabled()` is true. If `rovo.open` fails, the page shows the prompt to type into Rovo chat (the fallback for test 1).
- The grid now also returns `underWay` and `freeByRegion` for the Dispatcher; the page doesn't draw them yet.
- `app.rovo` metadata is ready in a comment in manifest.yml. Forge CLI 14.1 rejects it, so the CLI must be upgraded before 5 Jan 2027.

This comes from the brainstorm in the Android session. The manager page code is not committed and not yet reviewed. It came from another Claude session ("Manager screen design"), not from the web-app session:
- `issue-prioritizer/src/dispatch.js`
- `issue-prioritizer/src/lib/dispatch-grid.js`
- `issue-prioritizer/manifest.yml`

Don't change those files, and don't deploy, until Harsha has decided about that work. A deploy ships the whole working tree.

## 1. The split (agreed)

Harsha's words:
- "Forge code for the rules and records, Rovo for the decisions and answers"
- "Rovo is the brain, not the engine"
- "engine and driver with brain"

| Forge code (the engine: same answer every time) | Rovo (the brain: judgement and answers) |
| --- | --- |
| GPS capture, the mock-location check, the 50 m End trip check, the workflow validator | "What needs me now?" |
| Jira writes and time stamps, the assignee lock | "Who should take FV-23?" |
| Live positions (En Route only), Ola road times | "Ravi is off sick. Who takes his visits?" |
| The live board: who is where, doing what | The 8 audit questions, exceptions, coaching |

Rules that follow from the split:
- **The technician app does not change.** Rovo is never involved in:
  - a technician's action;
  - a workflow rule;
  - any Jira write the app makes by itself.
- **Rovo is used on the manager screen only.**
- **Facts come from Forge; Rovo supplies the judgement.** Rovo reads the same numbers the page shows. It never computes its own distances, times or counts.
- **Rovo proposes; the manager decides.** An assignment Rovo suggests is made by the manager, through the page's existing assign code, under the manager's name, with all of Jira's checks.
- **Recommendations are never stored in Jira.** App-written fields hold facts only, so a recommendation is never written to a field. The assignment itself is a fact, and Jira records it under the manager's name.
- **Rovo runs only when the manager asks.** The page itself must:
  - appear instantly;
  - look the same every time;
  - cost no Rovo credits.

## 2. Who it is for

**Assumption, for Harsha to confirm or change:** one person does both dispatching and regional management. That is the usual set-up in the small and mid-sized teams we sell to.

So the screen leads with "right now", and the questions about a day, a week or a period are asked in Rovo.

## 3. The questions the screen answers

| # | Question | Answered by | How |
| --- | --- | --- | --- |
| 1 | What needs me right now? | Forge list + Rovo | The page's "needs you" list is always there and needs no Rovo. "Ask Dispatcher" on a line gives the reason and a recommendation. |
| 2 | Who should take this visit? | Forge plan + Rovo | The plan already suggests the nearest free technician who is logged in. Rovo handles the visits the plan leaves to the manager, and trade-offs such as an SLA about to break against a shorter drive. |
| 3 | Where is everyone, and what are they doing? | Forge | Technician list on the page (section 4). |
| 4 | Who is running late? | Forge | Late marks on the page (section 4). |
| 5 | Ravi logged off sick. Who takes his visits? | Rovo | Dispatcher proposes, one line per visit; the manager approves each one. |
| 6 | A customer is on the phone. When will the technician get there? | Forge | ETA on the page and in the ticket glance. |
| 7 | Did we keep our promises? | Rovo (Auditor), counts by Forge | Period summary tool (section 7). |
| 8 | Which visits can't I trust? | Rovo (Auditor) | Visit trail tool, plus the Audit exceptions queue. |
| 9 | Who needs help or coaching? | Rovo | Period summary per technician; every claim cites its numbers. |
| 10 | Are we short anywhere? | Forge | Per region: waiting visits against free technicians who are logged in. |
| 11 | The 8 audit questions | Rovo (Auditor) | Visit trail tool through `rovo:mcp`. |

## 4. The page (Forge)

### What it does today

The "Field Trip" page under Apps (`jira:globalPage` `field-trip-manager`). The last commit is 6.21.0 (17d6256). The page, its distance grid and the plan rebuild are uncommitted and unreviewed. It is not confirmed which parts, if any, are deployed to development.

**Across the top:**
- Counts by status. Each count opens its JQL in Jira.
- The average rating over the last 7 days.
- The team summary: free, assigned, en route, on site, off duty.

**The plan:**
- One row per visit waiting for a technician, and per assigned visit whose trip has not started.
- Each row shows the nearest technicians: road km and minutes, from live positions. Nobody who is on the way to a visit (27 Dec).
- The plan suggests a technician for each row: the nearest one on duty who has no other visit waiting for them. The longest-waiting visit gets its pick first.
- If no suggestion is possible, the row says it needs the manager, and why:
  - no site location;
  - nobody on duty;
  - nobody within reach (`reachKm`, 50 km, a placeholder);
  - everyone within reach is busy.
- The manager assigns one row, or the whole plan in one click.

**How it behaves:**
- Jira is read as the person viewing the page.
- Every assignment is made in their name. Jira refusals are shown word for word.
- The page lists only spaces where the viewer has both Browse projects and Assign issues.
- Technicians' positions stay on the server; the page gets distances, times and states.
- It loads when opened, when you come back to the tab, and on Refresh. It never polls.

### To add (all Forge, all work without Rovo)

- **Technician list (Q3).** One line each, built from the existing technician states:
  - "Logged off"
  - "Free, last at FV-9's site"
  - "Assigned FV-23, trip not started"
  - "On the way to FV-17 since 10:42, about 18 min left"
  - "At FV-12 since 11:05"

  Places are named by visit, never shown as coordinates. Location rules:
  - En Route: live position.
  - In Progress: the customer site.
  - Between visits: the last site.
  - Logged off: no position at all.
- **Running late (Q4).** A visit is late when the time since Start trip exceeds Ola's road time for that trip plus a margin. The minutes left from the live position show beside it. This is on screen only and never written to a field. The margin is an open decision.
- **ETA (Q6).** For each En Route visit: Ola road time from the live position to the site, asked fresh on every page load and Refresh.
- **Short by region (Q10).** Per region: visits waiting against free technicians who are logged in.
- **Rovo buttons.**
  - "Brief me" opens the Dispatcher with "What needs me now?".
  - "Ask Dispatcher" on each line of the "needs you" list opens the Dispatcher with that visit named.
  - The buttons show only where Rovo can be opened (section 9, test 1).

## 5. Where Rovo's answers appear

Forge's UI bridge opens Rovo chat with a chosen agent and a starting prompt (`rovo.open`). Rovo answers in its own chat panel beside the page. The page cannot put Rovo's text inside itself.

So "Rovo runs the show" works like this:
- The manager starts from "Brief me" or "Ask Dispatcher".
- Rovo's answer sits beside the board.
- The board is the evidence for that answer.

A brief drawn inside the page would need a different route. We have not researched one, and it is not part of this design.

## 6. The Dispatcher agent (`rovo:agent`, built into Field Trip)

### Instructions (summary)

- Use only the numbers Field Trip's actions return. Never guess a distance, a time or a state.
- Recommend; never assign until the manager says yes to that technician for that visit in this conversation.
- Name visits by key and technicians by name, and give the reason in one line: road time now, free or finishing a job, SLA time left, region.
- When Jira refuses an assignment, give Jira's message word for word.
- Never say where a technician is beyond what the actions return. Technicians who are logged off have no position.

### Conversation starters

- "What needs me now?"
- "Who should take FV-…?"
- "… is off sick. Who takes their visits?"
- "Are we short anywhere today?"

### Actions (Forge `action` modules)

| Action | Verb | Input | Returns | Built on |
| --- | --- | --- | --- | --- |
| `get-needs-attention` | GET | space (optional) | The "needs you" rows with their reason, waiting since and SLA clocks; late trips; team summary; regions short of technicians | `loadDispatchGrid` |
| `get-visit-candidates` | GET | issue key | The visit's facts, and up to 8 nearest technicians who are logged in. For each: road km and minutes from Ola asked now, state, the visit they are busy with, visits done today | the plan's ranking for one row, plus `fetchPairs` |
| `get-technician-day` | GET | technician | Logged in or off; today's visits by stage; current visit | technician status, jobs |
| `get-technician-distances` (27 Dec) | GET | technician; space (optional) | Road km and minutes to every visit whose trip has not started, nearest first; what they are doing; when their position was taken. Someone on the way is skipped, with that visit's key | the grid's reads, plus `fetchRoadLegsFrom` |
| `assign-visit` | UPDATE | issue key, technician account id | Done; or Jira's refusal word for word; or "fill in … in Jira first" | `assignVisit`, unchanged |

### Rules for every action

- **Who is asking** comes from the Rovo context (account id), never from an input.
- **The same permission check as the page:** Browse projects and Assign issues in that space. Without them, the action says so and returns nothing.
- **Reads and the assignment run as the person asking**, so Jira's history and Dispatched By show the manager. Section 9, test 3 confirms this works inside a Rovo action.
- **Distances, times, states and visit keys only, never coordinates.** Rovo keeps chat history outside the app, and the page already keeps positions on the server.
- **Short answers:** the short list a row shows, not the whole team. The same action then works for 6 technicians or 600.
- **Every space in `src/spaces.js`.** Nothing is tied to FV.

### Writing

`assign-visit` is the only action that changes anything.
- It works only on Open or Assigned visits. From Start trip on, the assignee lock refuses anyway.
- It never moves a visit to any other status.
- It never writes the app's fields.

### A technician off sick (Q5)

1. Rovo reads the technician's day (`get-technician-day`).
2. For each of their visits it reads the candidates (`get-visit-candidates`).
3. It proposes one line per visit.
4. The manager approves each line.
5. Each line runs as its own `assign-visit`, and Rovo reports each result.

The page's "assign whole plan" stays the way to assign many visits in one go.

**Gap:** a visit already En Route stays locked to the technician (assignee lock). Rovo says so, but what the manager should then do is an open decision (section 11).

## 7. Field Visit Auditor upgrade (`rovo:mcp`)

Field Visit Auditor is a Rovo Studio agent. Studio agents can use Forge actions only through the app's `rovo:mcp` module:
- It is in Preview.
- An app has one, with up to 50 tools.
- From 5 Jan 2027, apps with `rovo:mcp` or `rovo:skill` need `app.rovo` metadata.

### Tools exposed

| Tool | Verb | Input | Returns |
| --- | --- | --- | --- |
| `get-visit-trail` | GET | issue key | The 8 audit answers from the app's records, plus the trail (below) |
| `get-period-summary` | GET | space; region, technician, from, to (optional) | Counts made by code (below) |
| The Dispatcher's GET actions | GET | as in section 6 | So one Auditor question can use them |

`get-visit-trail` returns:
- The stamps.
- The capture records: time, GPS accuracy, distance to the site, source (web or Android), mock flag.
- Refused attempts: which check, when, how far.
- Audit flags and notes.

`get-period-summary` returns:
- Visits by outcome.
- SLA met and breached, per SLA.
- Median travel and on-site minutes.
- Refusals.
- Audit flags by type.
- Ratings.

The counting is done by code, not by Rovo reading 200 tickets.

With these tools the Auditor answers the 8 questions from records, without "from ticket history". That meets the handoff's acceptance criterion for the Auditor.

## 8. Without Rovo; cost

**Without Rovo:**
- The page is complete without it: the board, the "needs you" list, the plan and assigning all work.
- The Rovo buttons are hidden where Rovo is off.
- Nothing in the technician app or the workflow depends on Rovo.

**Rovo credits:** Rovo runs only when the manager asks. There are no scheduled briefs and no Rovo run on page load.

**Ola:**
- Each Dispatcher question asks Ola for one row: from the logged-in technicians near that visit to its site.
- That row is asked fresh every time, never skipped to save calls.
- Site-to-site legs are cached, because customer sites don't move.

**Jira:** each action makes about the reads the page makes for one row. That is small against the app's 65,000 points an hour.

## 9. Riskiest assumptions: test before building screens

Before building any screens, run one small test on mgtechdemo (development environment):
- One Dispatcher agent.
- `get-visit-candidates` and `assign-visit`.
- One `rovo:mcp` tool.

Harsha has OK'd the test. But the working tree also holds the uncommitted, unreviewed manager-page work, and a deploy ships all of it. So Harsha decides what ships with the test.

| # | What we test | Pass | If it fails |
| --- | --- | --- | --- |
| 1 | `rovo.open` from the `field-trip-manager` page, with our agent and a prompt naming a visit | Rovo chat opens with the Dispatcher and that visit | Put the Rovo buttons on the JSM queue page: the app already has a `queuePage` module, and Atlassian lists that page as one Rovo opens from. The manager page shows the prompt to copy into Rovo chat. |
| 2 | `get-visit-candidates` from Rovo chat | Answers within about 10 s, with the same numbers as the page | Shorten the answer; check the action's time limit |
| 3 | `assign-visit`, 10 times over several chats | Runs every time. Rovo asks before running it. History and Dispatched By show the manager. Jira's refusal comes back word for word (try an En Route visit). | Assign on the page only. Rovo recommends and links to the row. |
| 4 | A site with Rovo off | The page detects it and hides the Rovo buttons | — |
| 5 | Field Visit Auditor in Rovo Studio sees `get-visit-trail` | The Auditor answers the 8 questions from it | The Auditor keeps JQL and the changelog; the Dispatcher gets the trail action instead |

## 10. Build order after the test

1. **Page additions** (Forge only): technician list, running late, ETA, short by region.
2. **The Dispatcher agent** with its four actions, and the "Brief me" and "Ask Dispatcher" buttons.
3. **The Auditor tools** through `rovo:mcp`, and the period summary.

**Parked:**
- **Rovo answering customers on the portal.** The safe fallback is a Field Trip panel on the customer's request page that shows the time only ("about 18 min"), never the technician's location.
- **Rovo running by itself on a workflow transition.** Unclear in service spaces and with validators.
- **Morning briefs sent on a schedule.**

## 11. Open decisions (ask Harsha)

- **Roles:** one person, or separate dispatcher and regional manager roles?
- **Log in / log off:** where does it live? It is in app storage today. A JSM Assets "Technician" record was proposed so it is visible and searchable in JSM. Rovo reads it through an action either way.
- **Thresholds:**
  - The running-late margin. This ties to the handoff's open travel-time threshold.
  - `reachKm`, now a 50 km placeholder.
- **A technician who falls sick while En Route:** the assignee is locked from Start trip on. What should the manager do with that visit?
- **Codegeist (22 Dec) or Android first?** This decides:
  - how soon steps 2 and 3 happen;
  - whether a setup page that prepares any JSM space comes first, since judges install on their own sites.

  The Dispatcher fits the "Best Agents" bonus, and the Auditor tools fit "Best MCP".
