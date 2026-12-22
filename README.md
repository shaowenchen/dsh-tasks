# dsh-tasks-plugin

Open **Tasks** in the DeepSeek Harness sidebar to browse one timeline of top-level sessions, grouped by day and hour. Each session is one task. Search, filter by period or status, and inspect details.

## Install

Install the latest version straight from GitHub (the default `master` branch); no npm registry or npm account is needed:

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin
```

`dsh plugin` installs the package into the profile's `node_modules` and adds
`dsh-tasks-plugin` to the profile's `dsh.profile.bundles` automatically (the
package declares `dsh.bundle.patch`). No extra configuration is needed; restart
`dsh web` afterwards.

To pin a specific commit, append `#<commit>`:

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin#85b3205
```

A future release may optionally be installed from a tarball path or URL with `dsh plugin --profile web add <tarball path or URL>`.

### Upgrade

```sh
dsh plugin --profile web update dsh-tasks-plugin
# or re-run the install command:
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin
```

`dsh plugin --profile web update dsh-tasks-plugin` refreshes the GitHub-installed
package from its spec. A commit-pinned install (`#<commit>`) stays on that commit
until you run `add` again.

### Uninstall

```sh
dsh plugin --profile web remove dsh-tasks-plugin
```


Requirements: dsh `>=0.3.0-rc.1 <0.4.0`, Node `>=22` (uses the built-in `node:zlib` Zstandard decoder).

## UI

### Overview row

The overview has three side-by-side panels and follows the selected period and search. The panel opens with **Running** selected; choosing another status narrows the timeline without changing the overview. Choosing All again shows every status.

- **Tasks** (left): click a status chip to show that many matching tasks. Click it again to show all statuses. The status dropdown follows the same selection.
- **Tokens** (middle): total, input, output, **Cached** (cache read + cache write) and cache share
- **Models**: model count, token usage bar and call count per model

### Timeline

The panel checks for updates every 5 seconds while visible and catches up when shown again. Background updates keep the last successful timeline on screen, including open details and in-progress edits.

Sticky day headings (Today / Yesterday / date) and hour labels show task and token totals. In Today, hour labels use `HH:00`; in This week, This month and All they include the date, for example `12-22 14:00` (with the year when it differs from the current year). Hour labels sit inline to the right of the timeline marker, never over the vertical rail. The rail, hour markers, task dots and date dots share one centre line. The rail uses a softly descending gradient; the current hour has a filled brand-color marker with a halo, while earlier hours use outlined markers.

Tasks are ordered by `latestUserPromptAt` (the timestamp of the task's latest user message), newest first. Ties are ordered by session id; tasks without a user prompt sort at the end in a separate No user prompt group. Background activity, token changes and status changes do not reorder tasks; day and hour groups use the same latest-prompt timestamp so the 5 second refresh does not jump.

Toolbar:

- period tabs: **Today** (running or active today) / **This week** (from Monday) / **This month** (from the 1st) / **All**
- search: title, working directory, models
- status filter: **Running** by default / All / Completed / Error / Interrupted / Cancelled

### Task card

- status dot and status badge
- working directory (folder icon)
- token pills: total / input / output / **Cached** (cache read + cache write, cache-read breakdown in tooltip) / cache write when non-zero / call count
- turns, steps, tool call count
- model chips: `provider/model`, token usage and call count
- error banner for failed tasks
- updated / created timestamps and `Show details`
- expanded details: latest user prompt, full session id, Open session

### Scheduled tasks

Shown at the bottom: dsh Schedule tasks (active / paused / ended), rule expression and next occurrence, clickable through to the target session.

## Data model

- **Status**: derived from the session log and live agent state:
  - `running`: agent is running, or a live session has an open turn
  - `idle`: last turn completed normally
  - `error`: last turn ended with an error
  - `cancelled`: last turn was aborted
  - `interrupted`: open turn with no live agent
- **Tokens**: summed from `assistant/message` provider `usage` records (input / output / cache read / cache write / total). The "Cached" figure is cache read + cache write.
- **Models**: every active `provider/model` route used by a task, with its own tokens and call count. Each model row also shows output speed in `tok/s` when reliable timing exists. Speed is `sum(output tokens) / sum(generation seconds)`; generation time is the span between the first and last timestamped entries in the `assistant/message` stream (reasoning, text and tool-call generation, excluding tool execution). Calls without reliable stream timing are excluded from the speed ratio; a model with no timed output shows `—`. Legacy providers `kmd`, `ai-kas` and the retired `codeplan/deepseek/*` routes are hidden from model aggregation and cards. Historical session logs are not modified.

## Agent tool

The host registers the model-facing `task_manage` tool. The note action remains available through the tool and HTTP API; the Tasks UI does not display or edit notes.

```
action: list | note | refresh
  list      optional: period week|month|all, status, limit
  note:     id, note
  refresh:  force rescan of session logs
```

## CLI (offline)

The package ships `dsh-tasks`, which reads the same session logs and note storage without needing the web server running. The CLI retains the `current` period name:

```sh
dsh-tasks list --period current|week|month|all [--status s] [--json]
dsh-tasks show <session-id>
dsh-tasks stats --period month --json
dsh-tasks note <session-id> "follow up"
```

Data home is `$DSH_HOME` (default `~/.dsh`); override with `$DSH_TASKS_SESSIONS` and `$DSH_TASKS_STORE`.

## HTTP API

The host registers one authenticated exact Fetch route on the `/api` channel:

- `GET /api/dsh.tasks` (add `?refresh=1` to force a rescan) — returns `{ ok, generatedAt, tasks, scheduled, stats, error }`
- `POST /api/dsh.tasks` — body `{ op: "setNote", id, note }` or `{ op: "refresh" }`; returns the refreshed payload plus `updated`

Notes live in the `dsh_tasks_plugin` storage domain (`$DSH_HOME/storages/dsh_tasks_plugin.json`); existing legacy metadata fields, if present, are left untouched.

## Files

| Path | Role |
|---|---|
| `lib/index.js` | Host plugin: session folding, storage domain, `/api/dsh.tasks`, `task_manage` tool |
| `lib/client.js` | Browser half: sidebar entry + Tasks main panel (`window.__ModuleLoader__` factory) |
| `lib/core.js` | Pure fold/read helpers shared by host and CLI |
| `bin/dsh-tasks.js` | Standalone CLI |
| `cordis.patch.yml` | Bundle patch inserting the host row |
| `locale/{zh,en}.json` | Plugin manager title and description |
| `icon.svg` | Plugin icon |

## Development

```sh
npm install     # dev-only: react, react-dom, jsdom for client tests
npm test        # core + host + client (jsdom) + install (dsh plugin) suites
```
