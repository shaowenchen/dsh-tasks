# dsh-tasks-plugin

Open **Tasks** in the DeepSeek Harness sidebar to browse one timeline of top-level sessions, grouped by day and hour. Each session is one task. Search, filter by period or status, and edit tags and notes inline. Tags and notes are shared by session ID with the `task_manage` tool and standalone CLI.

## Install

Two supported ways; no npm registry or npm account is needed.

### Option A — install straight from GitHub

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin
```

This installs the `master` branch. Pin a tag or commit for a reproducible install (pushed `v*` tags trigger the Release workflow):

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin#v0.1.0
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin#85b3205
```

### Option B — install a GitHub Release tarball

Every `v*` tag runs `.github/workflows/release.yml`, which packs the repository root with `npm pack` and attaches `dsh-tasks-plugin-<version>.tgz` to the [Releases](https://github.com/shaowenchen/dsh-tasks-plugin/releases). Download the tarball, or pass its URL, and install it:

```sh
dsh plugin --profile web add ./dsh-tasks-plugin-0.1.0.tgz
# or directly from the release:
dsh plugin --profile web add https://github.com/shaowenchen/dsh-tasks-plugin/releases/download/v0.1.0/dsh-tasks-plugin-0.1.0.tgz
```

`dsh plugin` installs the package into the profile's `node_modules` and adds
`dsh-tasks-plugin` to the profile's `dsh.profile.bundles` automatically (the
package declares `dsh.bundle.patch`). For local development, `npm pack` in the
repository root produces the same tarball, or link the checkout with
`dsh plugin --profile web add ./`. Restart `dsh web` afterwards.

### Upgrade

Re-run the `add` command with the new tag or release tarball:

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks-plugin
dsh plugin --profile web add ./dsh-tasks-plugin-<new-version>.tgz
```

`dsh plugin --profile web update dsh-tasks-plugin` refreshes a GitHub-installed
package from its spec. A tag-pinned install (`#v0.1.0`) stays on that tag until
you `add` a new one.

### Uninstall

```sh
dsh plugin --profile web remove dsh-tasks-plugin
```

Requirements: dsh `>=0.3.0-rc.1 <0.4.0`, Node `>=22` (uses the built-in `node:zlib` Zstandard decoder).

## UI

### Overview row

The overview follows the selected period and search. Choosing a status narrows the timeline without changing the overview.

- **Tasks**: click a status chip to show that many matching tasks. Click it again to show all statuses. The status dropdown follows the same selection.
- **Tokens**: total, input, output, **Cached** (cache read + cache write) and cache share
- **Models**: model count, token usage bar and call count per model

### Timeline

The panel checks for updates every 5 seconds while visible and catches up when shown again. Background updates keep the last successful timeline on screen, including open details and in-progress edits.

Sticky day headings (Today / Yesterday / date) and hour labels (`HH:00`) show task and token totals. The quick-jump rail lists days, hours for the active day and a shortcut to the top. In narrow panels a compact day picker appears above the timeline.

Toolbar:

- period tabs: **Today** (running or active today) / **This week** (from Monday) / **This month** (from the 1st) / **All**
- search: title, working directory, tags, note, models
- status filter: All / Running / Completed / Error / Interrupted / Cancelled

### Task card

- status dot and status badge
- working directory (folder icon)
- token pills: total / input / output / **Cached** (cache read + cache write, cache-read breakdown in tooltip) / cache write when non-zero / call count
- turns, steps, tool call count
- inline tag editing: `×` removes a tag; `+` opens the input (Enter to add, Esc to cancel)
- model chips: `provider/model`, token usage and call count
- error banner for failed tasks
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

The package ships `dsh-tasks`, which reads the same session logs and tag storage without needing the web server running. The CLI retains the `current` period name and supports `--tag` independently of the panel:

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
