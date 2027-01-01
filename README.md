# dsh-tasks

English | [简体中文](./README.zh-CN.md)

Open **Tasks** in the DeepSeek Harness sidebar to browse one timeline of user prompts, grouped by day and hour. Each user prompt turn is one task. Search, filter by period or status, and inspect details.

## Overview

### Plugin

All your tasks in one timeline.

Each prompt is one task, grouped by day and hour with status, token usage, and models. Search, filter by period or status, and open a task for details.

![Tasks plugin panel](docs/images/dsh-tasks-plugin.png)

### Session

Tasks also live inside a conversation.

Switch to the **Tasks** view to see the current session's tasks next to the chat; hover over a task or a control to see its tooltip.

![Tasks in a session](docs/images/dsh-tasks-session.png)

![Tasks tooltip](docs/images/dsh-tasks-tooltip.png)

## Install

Install the latest version straight from GitHub (the default `master` branch); no npm registry or npm account is needed:

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks
```

`dsh plugin` installs the package into the profile's `node_modules` and adds
`dsh-tasks` to the profile's `dsh.profile.bundles` automatically (the
package declares `dsh.bundle.patch`). No extra configuration is needed; restart
`dsh web` afterwards.

To pin a specific commit, append `#<commit>`:

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks#85b3205
```

A future release may optionally be installed from a tarball path or URL with `dsh plugin --profile web add <tarball path or URL>`.

### Upgrade

```sh
dsh plugin --profile web update dsh-tasks
# or re-run the install command:
dsh plugin --profile web add github:shaowenchen/dsh-tasks
```

`dsh plugin --profile web update dsh-tasks` refreshes the GitHub-installed
package from its spec. A commit-pinned install (`#<commit>`) stays on that commit
until you run `add` again.

### Local development and upgrades

Local iteration also uses the GitHub source; installing from a local checkout with `link:` or `file:` is deprecated and unsupported for this plugin:

1. Edit and test in the local checkout.
2. Commit and push to `github.com/shaowenchen/dsh-tasks`.
3. Run `dsh plugin --profile web update dsh-tasks` (or re-run `dsh plugin --profile web add github:shaowenchen/dsh-tasks`) to install the pushed commit.
4. Restart `dsh web` if the profile is not hot-reloaded.

The profile dependency must be `"dsh-tasks": "github:shaowenchen/dsh-tasks"`, and `node_modules/dsh-tasks` must be a normal directory copied from GitHub, not a symlink.

### Uninstall

```sh
dsh plugin --profile web remove dsh-tasks
```


Requirements: dsh `>=0.3.0-rc.1 <0.5.0`, Node `>=22` (uses the built-in `node:zlib` Zstandard decoder).

## Configuration

Open **Plugins → Tasks → configure** (the Tasks row's configuration page) in the DeepSeek Harness Web UI. The plugin row exposes seven live boolean fields (the floating-panel fields and `conversationTasks` are enabled by default; `autoApprove` is off by default) and an optional `dailyDir` string:

| Field | Default | Controls |
|---|---|---|
| `floatingPanel` | `true` | Master switch for the floating task panel |
| `floatingHome` | `true` | Floating panel on the home / new-session page (no session open) |
| `floatingConversation` | `true` | Floating panel while a session is open |
| `floatingPlugins` | `true` | Floating panel on the Plugins page |
| `floatingOther` | `true` | Floating panel on other pages (Tasks, Automation tasks, Files, and so on) |
| `autoApprove` | `false` | Host-side auto-approval: answer pending approval requests with **Allow once** without a browser page |
| `conversationTasks` | `true` | Show the Tasks view in conversations; turn it off to hide the Tasks tab |
| `dailyDir` | `""` | Directory for Record daily Markdown files; empty uses `$DSH_HOME/tasks-daily` (an absolute, `~/`, or DSH_HOME-relative path is accepted) |

Changes are saved immediately and take effect on the next polling cycle. The floating panel can also be dragged by its header; its position is stored in the browser's local storage.

The toolbar has no configuration button; `Floating panel` and `Conversation Tasks` are toggled from the plugin configuration page. Daily Markdown recording is always on.

## Daily work log

The host writes a Markdown work log for each local day to `<dailyDir>/YYYY/MM/YYYY-MM-DD.md`. `dailyDir` defaults to `$DSH_HOME/tasks-daily`, so the default is `$DSH_HOME/tasks-daily/YYYY/MM/YYYY-MM-DD.md`; `$DSH_TASKS_DAILY_DIR` overrides both the config and the default. Each day's file contains an overview (task and session counts, statuses, tokens and models) followed by tasks grouped by project working directory and ordered chronologically. Each task records its time, title, status, prompt, saved note, latest result, unfinished todo items, tokens and models.

- Today's file is refreshed from task data at most every 30 seconds while snapshots are being requested (for example while the Tasks panel or floating panel is polling). The file is only written when its content changes. Daily recording is always enabled.
- CLI: `dsh-tasks daily [--date YYYY-MM-DD | --all] [--json]` (`--all` backfills every date with tasks plus today).
- HTTP API: `POST /api/dsh.tasks` with `{ "op": "writeDaily", "date": "YYYY-MM-DD" }` (the date is optional and defaults to today).
- Agent tool: the `task_manage` action `writeDaily` accepts an optional `date`.

Generated files are replaced when the content changes; manual edits to a generated file are overwritten on the next update.


### Period summaries

Press **Insights** in the Tasks toolbar to summarize the currently selected period, status and search in one action. The toolbar keeps the period, search and status filters on the left and the Insights action on the right. The host creates (or reuses) a DSH session titled `tasks-daily` attached to an existing workspace (the first existing workspace), sends it a prompt containing the filtered period overview and matching daily Markdown files, and opens the session. `POST /api/dsh.tasks` accepts `{ "op": "summarizePeriod", "period": "today|week|month|all", "status": "all|running|approval|incomplete|idle|error|cancelled|interrupted", "search": "..." }` for the current selection, or `{ "op": "summarizePeriods" }` for **Today**, **This week** and **This month** together. The first summary creates and renames the session; later summaries reuse the remembered session id. If the remembered session is not attached to any workspace, a new grouped session is created.

## UI

### Overview row

The overview has three side-by-side panels. Row membership and cumulative token/call totals follow the selected period and search; the Models speed column directly sums the live rates of all running sessions. The panel opens with **Running** selected (which also includes tasks awaiting approval); choosing another status narrows the timeline without changing the overview. Choosing All again shows every status.

- **Tasks** (left): click a status chip to filter the timeline to that status; click it again to show all statuses. The card title names the selected status, the large count shows that status's task count, and the **Total** chip (always last) shows all matching tasks. The status dropdown follows the same selection.
- **Tokens** (middle): total, input, output, **Cached** (cache read + cache write) and cache share
- **Models**: model count, token usage bar and call count per model

The header shows only the title; there is no quote or subtitle. The task count, running count, and "one task per prompt" lead are not shown.

### Daily trend chart

A bar chart above the toolbar shows one bar per time bucket for the selected period: the 24 hours of Today, all seven days of This week, every calendar day of This month, and every day from the earliest task to today for All. The scale labels show the current metric's maximum and midpoint. Use the segmented metric control to switch between **Tasks**, **Tokens**, **Duration**, and **Calls**. Like the overview, the chart follows the selected period and search but not the status filter. Duration is the sum of each task's `updatedAt − createdAt` (from its prompt to its last recorded activity). Hover a bar for the exact date or hour and all four values; on touch devices tap a bar to open the same tooltip and tap it again (or tap outside the chart) to close it.

### Mobile layout

On narrow screens the main Tasks panel stacks the overview cards, gives the chart metrics a full-width segmented row, turns the toolbar into full-width rows with wrapping period tabs, and compacts the timeline, task cards, error/warning banners, model rows and scheduled section. The conversation Tasks view collapses to a single column on phones and compacts its stats, model rows and timeline, while the plugin configuration page and floating panel use tighter mobile spacing, full-width inputs and safe-area insets. Touch targets are at least about 40×40px, form inputs use 16px text to prevent iOS focus zoom, long titles/paths/models wrap anywhere, chart columns scroll inside the chart container, and the assignment dialog becomes a full-viewport, internally scrollable panel.

### Conversation Tasks view

Every conversation has a **Tasks** view beside the Chat and Trajectory views, controlled by the `conversationTasks` switch; when disabled the tab is hidden. It uses the same layout and visual style as the main Tasks panel — overview cards, chart, toolbar, filters and timeline — but scoped to the prompt tasks of the current session and its subagent descendants (following each task's `parentSession` chain). The conversation view starts with all periods selected and the Running status selected.  Inline approval and subagent titles keep the same behavior as the main Tasks panel.

### Live tasks overlay

A compact panel floats at the bottom-right of **every page** by default and can be dragged by its header to any position (the position is saved in the browser and kept inside the viewport). When the Session panel (the panel containing the Environment section) is visible, the panel defaults to that panel's width and right edge; otherwise it is 260px wide on desktop and a compact 200px on narrow screens (with tighter padding, type and approval controls). It lists tasks whose status is `running` or `approval`, plus tasks with a pending answer/question interaction, independent of the period, search and status filters of the main Tasks panel. Approval tasks carry the same inline **Reject** / **Allow** buttons, so they can be answered without leaving the current page. Pending answer interactions (for example `ask_user_question` and plan review) show an orange **awaiting answer** reminder with an **Open** action (tooltip “Open session”) that jumps to the conversation; the collapsed icon also carries an orange `?` badge until it is answered. Two icon-only checkboxes sit beside the title: a pin checkbox and an auto-approval checkbox. The pin checkbox defaults off and its state is saved in browser local storage; when unpinned, the panel starts collapsed on first load, refresh, and page switches, and an expanded panel automatically minimizes after 10 seconds; when pinned, it stays expanded. The auto-approval checkbox is backed by plugin config (`autoApprove`), defaults off, and toggles the server-side behavior: the Host answers pending approval requests with **Allow once** automatically, independently of any browser page, and the floating panel opens and expands even if it is disabled for the current page; turning it off returns the panel to its configured visibility. Hovering or focusing either checkbox shows a tooltip explaining its behavior. Collapsing the panel turns it into a single pill icon button showing the task icon and the number of running tasks beside it, right-aligned with the panel's right edge; click it to expand the panel again with its task list and approval buttons, or drag it to move the collapsed icon (sharing the same saved position as the expanded panel). Expanding from the collapsed icon always clamps the panel back inside the visible viewport. It is portaled above fullscreen right-side panels so the approval buttons remain clickable. It polls every second while it has active tasks and every 5 seconds otherwise. The plugin row configuration controls the master switch (`floatingPanel`) and per-page visibility: `floatingHome` (home / new-session page, no session open), `floatingConversation` (a session is open), `floatingPlugins` (Plugins page), and `floatingOther` (Tasks, Automation tasks, Files and other pages). All default to on.

### Timeline

The panel checks for updates every second while a task is running and every 5 seconds when idle, and pauses while the page is hidden or the panel is offscreen. It catches up when shown again. Background updates keep the last successful timeline on screen, including open details and in-progress edits.

Sticky day headings (Today / Yesterday / date) and hour labels show task and token totals. In Today, hour labels use `HH:00`; in This week, This month and All they include the date, for example `12-22 14:00` (with the year when it differs from the current year). Hour labels sit inline to the right of the timeline marker, never over the vertical rail. The rail, hour markers, task dots and date dots share one centre line. The rail uses a softly descending gradient; the current hour has a filled brand-color marker with a halo, while earlier hours use outlined markers.

Tasks are ordered by their prompt timestamp (`latestUserPromptAt`), newest first. Ties are ordered by task id (`<sessionId>:<userMessageSeq>`). Background activity, token changes and status changes do not reorder tasks; day and hour groups use the same prompt timestamp so the 1-second or 5-second refresh does not jump.

When a successful poll changes the overview statistics row's total task count or total token count, a short-lived `+`/`−` delta badge appears beside that number (green for increases, red for decreases). The badge fades out after about 1.8 seconds; no other statistics, including the header and task cards, animate. Token figures use compact K/M/B units, with the exact comma-separated value in the hover title. The first load, unchanged values and failed polls show no delta. Under `prefers-reduced-motion`, the badge remains brief but does not animate.

Toolbar:

- period tabs: **Today** (prompted today) / **Week** (tooltip “This week”, from Monday) / **Month** (tooltip “This month”, from the 1st) / **All**; filtering uses the prompt timestamp
- search: title, working directory, models
- status filter: **Running** by default / All / Incomplete (tooltip “Needs continue”) / Completed / Error / Interrupted / Cancelled

### Task card

- status dot and status badge
- working directory (folder icon)
- the task's latest user prompt excerpt (up to two lines / 120 characters; full text in the tooltip)
- token pills: total / input / output / **Cached** (cache read + cache write, cache-read breakdown in tooltip) / cache write when non-zero / call count
- turns, steps, tool call count
- model chips: `provider/model`, token usage, call count and (when available) output speed; live while running, with the historical average as the fallback before samples or after the task ends
- error banner for failed tasks
- warning banner for tasks whose reply hit the output token limit after automatic continuation attempts, with a hint to send `continue` manually
- updated / created timestamps
- right-side chevron opens the task's session; cards have no expand control

### Scheduled tasks

Shown at the bottom: dsh Schedule tasks (active / paused / ended), rule expression and next occurrence, clickable through to the target session. The section uses **Hide** / **Show** (tooltips “Hide scheduled tasks” / “Show scheduled tasks”).

## Data model

- **Task**: one task per human `user/message` prompt. Every event after that prompt up to the next prompt (including automatic continuation turns) belongs to the task. The id is `<sessionId>:<userMessageSeq>`; for example user message seq `42` in session `session-abc` is `session-abc:42`.
- **Subagent sessions**: prompt tasks from subagent/side sessions are independent tasks marked as subagent and linked with `parentSession`; they are not merged into the parent task's counters. For subagents, delegated `agent-message` prompts are treated as the prompt events.
- **Title**: the session title when present, with `· #N` appended when the session has multiple prompt tasks; otherwise the prompt's first line. The payload also carries `promptFull` (the complete prompt text) for the card tooltip; `prompt` remains a short summary.
- **Status**: derived from the task's own turns and the live state of the latest turn:
  - `todo`: a manual to-do added by the user or another plugin; completion moves it to `idle` while keeping `type: "todo"`
  - `running`: the session's agent is running, or the latest turn is open in a live session
  - `approval`: the latest turn is open and has an `approval/asked` event without its matching `approval/decided`
  - `incomplete`: this task's last turn ended with `max-tokens` (the reply hit the output token limit); the host first compacts the session when DSH compaction is available and then sends `continue` for the same task, up to 5 consecutive times. If it still does not complete, the card shows a warning with a hint to send `continue` manually
  - `idle`: this task's last turn completed normally
  - `error`: this task's last turn ended with an error or a blocked/pre-step rejection
  - `cancelled`: this task's last turn was aborted
  - `interrupted`: this task has an open turn without a live agent, or a follow-up prompt superseded it
- **Restart continuation**: the host persists a running marker for each non-subagent session on `turn/start`, clears it on normal `turn/end`, and preserves it when a turn is interrupted or the agent is disposed. On the next start, after checking the stored logs, dsh-tasks sends a continuation prompt to each unarchived session whose latest turn is still open/interrupted; sessions already running in the current process and stale markers for completed sessions are skipped. On the first start after upgrading (no marker baseline yet), recently interrupted sessions from the last 24 hours are also considered so tasks already running across the upgrade are continued.

- **Inline approval**: a task card whose session has a live pending approval shows the tool name and **Reject** / **Allow** buttons. Answering there resolves the pending host approval directly, without opening the conversation; the approval composer in the session reflects the same decision.
- **Prompt time**: the `user/message` time. Lists, day/hour groups and period filters use this timestamp; the latest prompt task of a session buckets its current live/running state.
- **Tokens**: summed from `assistant/message` provider `usage` records inside the task's prompt-to-prompt span (input / output / cache read / cache write / total). The "Cached" figure is cache read + cache write.
- **Models**: every active `provider/model` route used within the task's prompt-to-prompt span, with its own cumulative token totals and call counts for the selected period/search. Models are attributed per `assistant/message`, so switching providers inside a task retains each route with its own totals. No legacy filtering is applied: all provider routes found in the logs are shown, including historical aliases such as `kmd`, `ai-kas`, and `codeplan/deepseek/*`. The Models panel's speed column is different: for each model it directly sums the live rates of all currently running sessions (a sum, not an average), excluding stopped or ended sessions, and omits the speed when no running session has a live sample. The top Models panel shows token totals and live speed only; call counts remain in task-card model chips. Token and call totals remain cumulative. Task-card model chips use the task's live rate when available and otherwise fall back to the historical average `sum(output tokens) / sum(generation seconds)`. Generation time is the span between the first and last timestamped entries in the `assistant/message` stream (reasoning, text and tool-call generation, excluding tool execution). Historical session logs are not modified.

### Manual to-dos and plugin integration

Manual to-dos are stored in the `dsh_tasks_plugin` storage domain (`todos` table) and appear in the Tasks timeline with `type: "todo"`. A pending to-do has status `todo`; marking it done moves it to `idle` while keeping its to-do type. Cards provide text buttons to complete/reopen and delete a to-do, plus an Open button when the to-do carries a `sessionId`.

To work on a to-do, click **Send** (tooltip “Send to session”) on its card. First choose a workspace directory, then choose one of its non-archived sessions or **New** (tooltip “New session”) (search is available in both steps). Sending to an existing session posts the to-do title and detail as a queued prompt there; **New** creates a session in the chosen directory named after the to-do and sends the same prompt. Archived sessions are filtered by the host and never appear. On success the to-do is removed and the current page stays open (no navigation).

Other plugins can add to-dos through any of these entry points:

- **Host service**: `ctx.inject(['dshTasks'], (scope) => scope.dshTasks.addTodo({ title: '待办标题' }))`; also `listTodos()`, `updateTodo(id, patch)`, `deleteTodo(id)`, and `assignTodo(id, { workspaceId?, sessionId? })`. Only `title` is required; `note`, `cwd`, `sessionId`, and `source` are optional metadata (pass `sessionId` only when the to-do should link to a session). `assignTodo` removes the to-do after the prompt is accepted.
- **Client service**: browser plugins can inject `dshTasks` the same way; its `addTodo`/`listTodos`/`updateTodo`/`deleteTodo`/`assignTodo` methods call `/api/dsh.tasks`.
- **HTTP API**: `POST /api/dsh.tasks` with `{ "op": "addTodo", "title": "待办标题" }` (optional `note`, `cwd`, `sessionId`, `source`; or a `todo` object), plus `listTodos`, `updateTodo`, `deleteTodo`, and `assignTodo` (`{ "op": "assignTodo", "todoId", "workspaceId"? | "sessionId"? }`).
- **Agent tool**: `task_manage` actions `addTodo`, `listTodos`, `updateTodo`, `deleteTodo`, and `assignTodo`.

Callers can read the runtime API guide with `scope.dshTasks.describe()` (or `POST /api/dsh.tasks` with `{ "op": "describe" }`). The plugin detail page shows this README, and agents see the action schema directly on `task_manage`.

## Agent tool

The host registers the model-facing `task_manage` tool. The note action remains available through the tool and HTTP API; the Tasks UI does not display or edit notes.

```
action: list | note | refresh | writeDaily | addTodo | listTodos | updateTodo | deleteTodo | assignTodo
  list      optional: period week|month|all, status, limit
  note:     id, note
  refresh:  force rescan of session logs
  writeDaily: optional date YYYY-MM-DD
  addTodo:   title, optional note, cwd, sessionId, source, done
  listTodos: read manual to-dos
  updateTodo: todoId, optional title, note, cwd, sessionId, source, done
  deleteTodo: todoId
  assignTodo: todoId, optional workspaceId (creates a session there) or sessionId (existing session); removes the todo on success
```

## CLI (offline)

The package ships `dsh-tasks`, which reads the same session logs and note storage without needing the web server running. The CLI retains the `current` period name:

```sh
dsh-tasks list --period current|week|month|all [--status s] [--json]
dsh-tasks show <session-id>:<user-message-seq>
dsh-tasks stats --period month --json
dsh-tasks note <session-id>:<user-message-seq> "follow up"
dsh-tasks daily [--date YYYY-MM-DD] [--json]
```

Data home is `$DSH_HOME` (default `~/.dsh`); override the sessions root with `$DSH_TASKS_SESSIONS`, the note store with `$DSH_TASKS_STORE`, and the daily report root with `$DSH_TASKS_DAILY_DIR`.

## HTTP API

The host registers one authenticated exact Fetch route on the `/api` channel:

- `GET /api/dsh.tasks` (add `?refresh=1` to force a rescan) — returns `{ ok, generatedAt, tasks, scheduled, workspaces, config, stats, error }`; each workspace entry includes its `workspaceId`, `title`, `directory`, and non-archived `sessions`
- `POST /api/dsh.tasks` — body `{ op: "setNote", id, note }`, `{ op: "refresh" }`, `{ op: "writeDaily", date? }`, `{ op: "addTodo", title, note?, cwd?, sessionId?, source?, done? }`, `{ op: "listTodos" }`, `{ op: "updateTodo", todoId, patch }`, `{ op: "deleteTodo", todoId }`, `{ op: "assignTodo", todoId, workspaceId? | sessionId? }`, `{ op: "summarizePeriod", period, status?, search? }`, `{ op: "summarizePeriods" }`, or `{ op: "setConfig", key, value }`; setNote returns the refreshed payload plus `updated`, writeDaily returns `{ ok, daily: { date, path, tasks, written } }`, and setConfig returns `{ ok, config }`

Notes live in the `dsh_tasks_plugin` storage domain (`$DSH_HOME/storages/dsh_tasks_plugin.json`) and are keyed by session id, so every prompt task in one session shares its note; existing legacy metadata fields, if present, are left untouched.

## Files

| Path | Role |
|---|---|
| `lib/index.js` | Host plugin: prompt task folding, storage domain, `/api/dsh.tasks`, `task_manage` tool |
| `lib/client.js` | Browser half: sidebar entry + Tasks main panel (`window.__ModuleLoader__` factory) |
| `lib/core.js` | Pure fold/read helpers shared by host and CLI |
| `lib/daily.js` | Daily work-log Markdown builder and year/month/day file writer |
| `bin/dsh-tasks.js` | Standalone CLI |
| `cordis.patch.yml` | Bundle patch inserting the host row |
| `locale/{zh,en}.json` | Plugin manager title and description |
| `icon.svg` | Plugin icon |

## Development

```sh
npm install     # dev-only: react, react-dom, jsdom for client tests
npm test        # core + host + client (jsdom) + install (dsh plugin) suites
```

## License

MIT — see [LICENSE](./LICENSE).
