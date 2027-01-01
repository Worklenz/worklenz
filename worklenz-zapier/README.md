# Worklenz for Zapier

The Worklenz app for Zapier. It uses only the public API (`/v1`) and has no access to
internal routes.

| Triggers (checked on a schedule) | Actions | Searches |
|---|---|---|
| New Task | Create Task | Find Task |
| Task Updated | Update Task | Find Project |
| Task Completed | Create Project | Find Client |
| New Project | Add Comment | Find Member |
| New Time Log | Log Time | |

## Layout

- `authentication.js`: API key and server address
- `lib/api.js`: every request, the server address check and error messages
- `lib/resources.js`: samples and field labels, one set per API object
- `triggers/polling.js`, `triggers/dropdowns.js`, `creates/`, `searches/`

## Test

```bash
npm install
npm test
```

## Publish

Needs a Zapier account and Node 22 or later. The API at the server address must be
reachable from the internet over HTTPS.

```bash
npm install -g zapier-platform-cli@19.4.0
zapier-platform login
zapier-platform register "Worklenz"   # first time only, writes .zapierapprc
zapier-platform validate
zapier-platform push --disable-dependency-detection
```

Without that flag, the 19.4.0 command leaves out files that some dependencies need and stops with
"Detected a missing file in build.zip".

The app stays private until it is submitted for review. `.zapierapprc` is not committed.

## Good to know

- A trigger reads the newest 100 items from the last 30 days each time it checks. If more
  than 100 change between two checks, the oldest of them are missed.
- Task Updated does not run for a task that has not changed since it was created.
- Searches return only whole matches unless "Include Partial Matches" is on, so a Zap never
  updates "Acme Holdings" when it was asked for "Acme".
- Replaying a step creates the item again. Zapier provides no ID that stays the same between
  a run and its replay.
- Each check is one API request and counts towards the workspace's daily limit.
