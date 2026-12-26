# "Let Rovo decide": Rovo picks technicians in a widget on the space Summary

Status: design, agreed in conversation with Harsha on 9 Dec 2026, awaiting his approval of this document. Nothing built yet.

## Why

The manager needs to make quick, reliable decisions about who goes where. Rovo should act as the manager's assistant, not a chatbot. Choosing a technician is not a prediction: it means weighing many facts at once (road distance, who is free, SLA clocks, region, who already has a visit waiting). Rovo should do that weighing and show its picks where the manager works, laid out so the value of the data is visible. It should not be buried in a chat in the side panel.

Harsha's words: "we don't want chat bot. We want actual agents that move / ship work". Also: "we want to show it nicely to the customer not like a chat and that too a portion in right side".

## What the manager sees

The place is a **Field Trip widget on the FV space Summary page** (`/jira/servicedesk/projects/FV/summary/...`, "Add widget"). The manager stays inside the space. The widget works the same in every field visit space (`src/spaces.js`).

```
Unassigned (16)                                              [Let Rovo decide]
FV-23  AC not cooling · East · waiting 42m · dispatch SLA 38m left
  App pick   Meena  3.1 km · 9 min · free
  Rovo       1 Meena 3.1 km 9m free   2 Asha 6.0 km 17m free   3 Ravi 4.2 km 14m on site FV-19
             4 …  5 …                                       [Next 5]   [Assign] under each
  "Meena: closest free, SLA safe"  (Rovo's reason, one line per person, on hover or under the name)
FV-24  …   Rovo deciding…
```

The flow:

1. The widget lists the unassigned visits. Each one shows the facts, the **app's pick** (today's plan, unchanged) and the grid of available technicians with the app's road km and minutes.
2. The manager clicks **Let Rovo decide**. Rovo's panel opens on the right (Harsha: "panel is ok") and says what it is working on. Each visit in the widget shows "Rovo deciding…".
3. As Rovo finishes each visit, its ranked picks (top 5) appear in that visit's row, live. The panel only shows that Rovo is working; the manager reads the picks in the widget and may close the panel.
4. **Next 5** shows Rovo's next five for that visit, instantly. Rovo ranks up to 15 per visit in one run, and the widget pages through that list without another Rovo run.
5. **Assign** on a name: the app re-checks that this technician is still not on a trip and that the visit is still unassigned. If both hold, it assigns, as the manager. If not, it says so (for example "Ravi just started a trip to FV-31. Pick another."), and the manager picks another name from the same list.

Phase 2, in the same widget: a **Needs attention** section (breaching or about to breach, nobody within reach, everyone busy). The same button makes Rovo decide those visits too, and give one line saying what to do ("SLA breaks in 20 min: Asha, 22 km, only free one. Or call the customer.").

## Goals, non-goals, anti-goals

Goals
- Rovo ranks technicians for every unassigned visit, and the ranking is shown in the widget, row by row.
- The facts are the app's: road distances (Ola Maps, asked fresh), availability, SLA clocks. Rovo weighs them and never invents a distance or a person.
- Assigning is one click, made by the manager, with a live re-check.

Non-goals
- Assigning without the manager (the earlier "option 1": the app may later auto-assign clear cases, but that is separate work).
- Replacing the app's plan. It stays alongside, as "App pick".
- A widget on the global "Field Trip" page (it can come later, using the same code).

Anti-goals: a failure even if it technically works
- Picks shown only as chat text.
- Rovo naming someone who is not in the pool, or quoting numbers that differ from the widget's.
- A recommendation written into a Jira field (app fields hold facts only, Harsha 7 Dec 2026).
- An assignment that goes through when the technician has meanwhile started a trip.

## Constraints (checked 9 Dec 2026)

- **A Forge app can't run Rovo in the background.** The only way to start a Rovo agent from an app is `rovo.open` from the UI, which opens Rovo's panel with a prompt (`@forge/bridge` rovo: "All Jira modules" are supported; ECO-629 asks for backend invocation and is still open).
- **The app can't read what Rovo writes in its panel.** So Rovo hands its picks back through one of the app's actions, and the app pushes them to the widget with **Forge Realtime** (GA).
- **No Rovo widget exists on the Summary page.** The widget list has Atlassian's widgets and widgets from apps (Tempo's "Structure" is there), so Field Trip's widget is a Forge `jira:dashboardGadget`. **Assumption to test first:** a Forge gadget is offered on the JSM space Summary page.
- Every Rovo run uses the customer's Rovo credits. Next 5 uses none.
- No Jira automation and no third-party apps (CLAUDE.md).
- Every read and the assignment run as the manager (`asUser`), as the existing actions do. No coordinates are handed to Rovo or the widget.

## Approaches considered

1. **Rovo through its panel, picks pushed into the widget (chosen).** It really is Rovo. The panel opens, but the value is shown in the widget. Harsha chose this: "Rovo, panel is ok".
2. **Claude through Forge LLMs, no panel.** Same widget, nothing opens on the right, billed to the app's developer, labelled "AI picks". Rejected because it is not Rovo.
3. **Rovo picks in the panel only** (what was built on 8 Dec: the chat and `get-empty-visit-suggestions`). Rejected because managers can't see the value of the data in a side chat.
4. Rovo writing picks into a Jira field, or a native Summary widget: rejected. Picks go stale within minutes, app fields hold facts only, and no Rovo widget exists.

## How it works (decided)

**One run** is one click of Let Rovo decide.
- The widget creates a run id and opens the Dispatcher with `rovo.open({ type: 'forge', agentKey: 'field-trip-dispatcher', prompt: 'Let Rovo decide run <id> in FV' })`.
- The run belongs to the manager who clicked: the actions check that the person asking is the run's owner.

**Action 1: `get-dispatch-brief` (GET).** Input: run id. It returns what Rovo should weigh, built by the app:
- The unassigned visits: key, summary, region, waiting minutes, SLA clocks.
- The pool for each visit: technicians who are **available**, meaning logged in and not on the way to a visit (Harsha: "all those who are not on their way"). Technicians on site are included and marked "on site at FV-x". For each person: road km and minutes from the app, how it was measured, what they are doing now, and the visit already waiting for them, if any.
- Road distances follow Harsha's rule "reliability over cost shortcuts": the nearest candidates for each visit (up to 15) are measured by Ola road, asked fresh. They are never left as estimates to save calls.
- The app also stores the brief with the run, so it can check the hand-back against it.

**Action 2: `put-rovo-picks` (verb to fit Rovo's types; nothing in Jira changes).** Rovo makes one call per visit, with inputs: run id, visit key, and its ranked picks (up to 15), each as an accountId and a one-line reason. Rovo action inputs are scalars, so the picks go in one string field in a documented format. The app:
- drops any accountId that was not in that visit's pool in the brief (Rovo can't add people);
- caps the reasons at about 120 characters;
- saves the picks with the run in app storage (Forge KVS, about a 1 h lifetime, never in Jira);
- publishes them on the manager's Realtime channel.

The widget then shows the **app's numbers** next to each name, so Rovo's text can't disagree with the grid.

**The widget** subscribes to the manager's channel and fills in rows as picks arrive.
- If it missed a push (the tab was hidden, or it was opened late), it reads the run's saved picks when it comes back into view. It never polls on a timer.
- Next 5 pages through the saved list.

**Assign** uses the existing `assignVisit` (`src/dispatch.js`): transition Assign technician with Visit Region, as the manager, with Jira's refusal word for word. One new check runs right before the write: is the technician now on a trip (En Route)? If so, the app refuses with the message above. The existing `expectedAssignee: null` check covers "someone assigned it meanwhile".

**The Dispatcher's instructions** gain a "decide run" mode:
- call get-dispatch-brief;
- for each visit, rank the pool by the facts (SLA risk first, then road time, free before on site, nobody twice where it can be helped, region) (superseded 27 December 2026: who can finish earliest, `decisions.md`);
- call put-rovo-picks once per visit;
- say "Picks for N visits are on your board" in the panel;
- not ask questions.

Chat stays available for open questions.

## Left to the builder

- The Realtime channel name and token signing (subscribe-only token for the widget, `publishGlobal` from the action), following the Forge Realtime docs.
- The exact string format of the picks input, and checking it parses reliably in about 10 test runs.
- The gadget's manifest (`jira:dashboardGadget`, Custom UI sharing the existing bundle like the global page does) and how it picks its space from the Summary page context.
- How the brief stays within Rovo's action-response size for large pools: cap visits per run (for example 20, oldest first) and say "N more" in the widget.
- Retiring `get-empty-visit-suggestions` (built earlier on 9 Dec), which this replaces.

## Test first, on mgtechdemo (development)

1. A Forge `jira:dashboardGadget` appears in FV Summary → Add widget and renders.
2. `rovo.open` works from that gadget.
3. Rovo, given "decide run X", calls get-dispatch-brief and then put-rovo-picks once per visit, reliably, in 10 runs with 5–16 visits.
4. The picks reach the widget through Realtime within about 2 s of each call.

If 1 fails, the widget becomes a JSM queue page in the same space (Atlassian lists `jiraServiceManagement:queuePage` for `rovo.open`). If 3 or 4 fail, the picks stay in the panel, which is approach 3.

## Before deploying

The working tree holds uncommitted, unreviewed manager-page work and possibly other agents' edits. A `forge deploy` ships all of it, so Harsha decides what ships with the test (see `docs/manager-screen-design.md` and the "Other agents' changes wait for review" rule).
