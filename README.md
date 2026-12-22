# dsh-tasks-plugin

DeepSeek Harness (dsh) plugin: treats every top-level session as a **task** and provides a sidebar **Tasks** panel with timeline and by-type views, period and tag filters, and per-task token and model statistics.

Each top-level session is one task. The panel shows live status, token usage (including cached tokens), models used, todo progress and scheduled tasks. It supports period filters (**Current / This week / This month / All**), tag filters, search, and inline tag and note editing. Tags and notes are stored by session id and shared by the panel, the `task_manage` agent tool and the standalone CLI.

## Install

```sh
# from a local checkout
dsh plugin --profile web add file:/absolute/path/to/dsh-tasks-plugin

# from a packed tarball (npm pack)
dsh plugin --profile web add file:/absolute/path/to/dsh-tasks-plugin-0.1.0.tgz

# straight from GitHub (before publishing to npm)
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin
# or shorthand
dsh plugin --profile web add shaowenchen/dsh-tasks-plugin

# only after it is published to npm:
dsh plugin --profile web add dsh-tasks-plugin
```

`dsh plugin` installs the package into the profile's `node_modules` and adds `dsh-tasks-plugin` to the profile's `dsh.profile.bundles` automatically (the package declares `dsh.bundle.patch`). Restart `dsh web` afterwards. To remove:

```sh
dsh plugin --profile web remove dsh-tasks-plugin
```

Requirements: dsh `>=0.3.0-rc.1 <0.4.0`, Node `>=22` (uses the built-in `node:zlib` Zstandard decoder).

## UI

### Overview row

- **Tasks**: task count in the current filter scope, plus a status breakdown chip for every status (Running / Completed / Error / Interrupted / Cancelled), and todo progress when available
- **Total tokens**: total, input, output, and **Cached** (cache read + cache write)
- **Cache read**: cache-read tokens, cache share, cache write
- **Models**: model count, token usage bar and call count per model

### Views

- **Timeline**: groups tasks by day (Today / Yesterday / date), shows per-day task count and tokens, and connects task cards with a vertical timeline colored by status.
- **By type**: status board grouping tasks under Running / Completed / Error / Interrupted / Cancelled, with per-type count, token total and task cards.

Both views share the toolbar:

- view switch (Timeline / By type)
- period tabs: **Current** (running or active today) / **This week** (from Monday) / **This month** (from the 1st) / **All**
- search: title, working directory, tags, note, models
- status filter: All / Running / Completed / Error / Cancelled / Interrupted
- tag filter bar: All tags, each tag with count, Untagged

### Task card

- status dot (pulsing while running) and status badge
- working directory (folder icon)
- token pills: total / input / output / **Cached** (cache read + cache write shown in tooltip) / cache write when non-zero / call count
- turns, steps, tool call count
- inline tag editing: click a tag to filter; `×` removes; `+` opens the input (Enter to add, Esc to cancel)
- model chips: `provider/model`, token usage and call count
- error banner for failed tasks
- todo progress bar and pending items (clickable to open the session)
- updated / created timestamps and `Show details`
- expanded details: first prompt, latest answer, note editor, full session id, Open session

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
- **Models**: every `provider/model` route used by a task, with its own tokens and call count.
- **Todos**: the latest `todo_write` list in the session log and its completion state.
- **Tags**: case-insensitive deduplication, `#` prefix stripped, max 32 chars each, at most 16 tags per task.

## Agent tool

The host registers the model-facing `task_manage` tool:

```
action: list | tag | untag | note | refresh
  list      optional: period week|month|all, tag, status, limit
  tag/untag: id, tags[]
  note:     id, note
  refresh:  force rescan of session logs
```

## CLI (offline)

The package ships `dsh-tasks`, which reads the same session logs and tag storage without needing the web server running:

```sh
dsh-tasks list --period current|week|month|all [--tag t] [--status s] [--json]
dsh-tasks show <session-id>
dsh-tasks stats --period month --json
dsh-tasks tag <session-id> work urgent
dsh-tasks untag <session-id> urgent
dsh-tasks note <session-id> "follow up"
dsh-tasks tags
```

Data home is `$DSH_HOME` (default `~/.dsh`); override with `$DSH_TASKS_SESSIONS` and `$DSH_TASKS_STORE`.

## HTTP API

The host registers one authenticated exact Fetch route on the `/api` channel:

- `GET /api/dsh.tasks` (add `?refresh=1` to force a rescan) — returns `{ ok, generatedAt, tasks, scheduled, tags, stats, error }`
- `POST /api/dsh.tasks` — body `{ op: "setTags", id, tags }`, `{ op: "setNote", id, note }` or `{ op: "refresh" }`; returns the refreshed payload plus `updated`

Tags and notes live in the `dsh_tasks_plugin` storage domain (`$DSH_HOME/storages/dsh_tasks_plugin.json`).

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
