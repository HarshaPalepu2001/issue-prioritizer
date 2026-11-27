# Issue Prioritizer – field service for Jira Service Management

A Forge app for field service teams working from a Jira Service Management
project (`DIST` by default).

- **Dispatchers** use the *Distance Prioritizer* queue page in JSM. It lists
  open requests with their geocoded customer address, the nearest on-duty
  technician, and every technician's status, current or next job and last
  known position.
- **Technicians** use a standalone web app on their phone, served by a Forge
  web trigger. They sign in with their Atlassian account and do all of their
  work there: start and end the day, follow a planned route with arrival
  times, check in on site, add notes, update the request status and complete
  jobs.

Every change a technician makes in Jira is made with their own Atlassian
sign-in, so the issue history shows them as the author.

## How it works

| Part | Where | What it does |
| --- | --- | --- |
| Queue page | `static/hello-world`, `src/index.js` | Dispatcher view (Custom UI) and its resolvers |
| Technician app | `src/technician-app.js`, `src/technician-page.js` | Web trigger that serves the page, the sign-in flow and a small JSON API |
| Sign in with Atlassian | `src/atlassian-auth.js`, `src/user-jira.js` | OAuth 2.0 (3LO); Jira writes are made with the technician's token |
| Job cache | `src/jobs.js` | Kept current by Jira issue events, so the app never polls Jira |
| Sessions and locations | `src/sessions.js` | Forge KVS: sessions, on-duty status, location trail for audit |
| Helpers | `src/lib/*` | Distance, route planning, validation, routing; covered by unit tests |

Load is kept low by design:

- Job lists are cached in Forge KVS and updated from `avi:jira:*:issue`
  events for the project, with a full resync at most once a day.
- The technician's page batches location points (every 2 minutes while
  moving, every 10 minutes when still) and buffers them offline. The reply
  to each upload says whether the job list changed, so the page never polls.
- Location is shared only while the page is open and the technician is on
  duty.

Technicians must be able to be assigned issues in the project (in JSM this
means they are agents). Each session is re-checked against Atlassian every
30 minutes, so removing someone's access signs them out.

## Setup

Requirements: [Forge CLI](https://developer.atlassian.com/platform/forge/set-up-forge/)
and Node.js.

1. Install dependencies and build the queue page:

   ```bash
   npm install
   cd static/hello-world && npm install && npm run build && cd ../..
   ```

2. Check the site settings in `src/config.js` (project key and the customer
   address custom field).

3. Deploy and install:

   ```bash
   forge deploy --non-interactive -e development
   forge install --non-interactive --site <your-site>.atlassian.net --product jira -e development
   ```

4. Open the *Distance Prioritizer* queue page. The *Technician app* card shows
   the app's address and the callback URL needed in the next step.

5. In the [Atlassian developer console](https://developer.atlassian.com/console/myapps/),
   create an **OAuth 2.0 integration**:
   - Permissions → Jira API: `read:jira-work`, `write:jira-work`,
     User identity API: `read:me`.
   - Authorization → callback URL: the one shown on the queue page.
   - Distribution → enable sharing, so other people can sign in.

6. Store the credentials and the geocoding key as Forge variables, then
   deploy again:

   ```bash
   forge variables set -e development ATLASSIAN_CLIENT_ID <client id>
   forge variables set -e development --encrypt ATLASSIAN_CLIENT_SECRET <client secret>
   forge variables set -e development --encrypt GEOAPIFY_API_KEY <geoapify key>
   forge deploy --non-interactive -e development
   ```

7. Share the technician app's address with your technicians. They open it on
   their phone and choose *Sign in with Atlassian*.

## Development

```bash
npm test          # unit tests for src/lib
forge lint        # manifest and code checks
forge logs -e development --since 15m
```
