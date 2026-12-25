# dsh-tasks

English | [简体中文](./README.zh-CN.md)

Open **Tasks** in the DeepSeek Harness sidebar to browse one timeline of user prompts, grouped by day and hour. Each user prompt turn is one task. Search, filter by period or status, and inspect details.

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

### Uninstall

```sh
dsh plugin --profile web remove dsh-tasks
```


Requirements: dsh `>=0.3.0-rc.1 <0.4.0`, Node `>=22` (uses the built-in `node:zlib` Zstandard decoder).

## Configuration

Open **Plugins → Tasks → configure** (the Tasks row's configuration page) in the DeepSeek Harness Web UI. The plugin row exposes five live boolean fields, all enabled by default:

| Field | Default | Controls |
|---|---|---|
| `floatingPanel` | `true` | Master switch for the floating task panel |
| `floatingHome` | `true` | Floating panel on the home / new-session page (no session open) |
| `floatingConversation` | `true` | Floating panel while a session is open |
| `floatingPlugins` | `true` | Floating panel on the Plugins page |
| `floatingOther` | `true` | Floating panel on other pages (Tasks, Automation tasks, Files, and so on) |

Changes are saved immediately and take effect on the next polling cycle. The floating panel can also be dragged by its header; its position is stored in the browser's local storage.

## UI

### Overview row

The overview has three side-by-side panels. Row membership and cumulative token/call totals follow the selected period and search; the Models speed column directly sums the live rates of all running sessions. The panel opens with **Running** selected (which also includes tasks awaiting approval); choosing another status narrows the timeline without changing the overview. Choosing All again shows every status.

- **Tasks** (left): click a status chip to show that many matching tasks. Click it again to show all statuses. The status dropdown follows the same selection.
- **Tokens** (middle): total, input, output, **Cached** (cache read + cache write) and cache share
- **Models**: model count, token usage bar and call count per model

The header shows only the title; there is no quote or subtitle. The task count, running count, and "one task per prompt" lead are not shown.

### Live tasks overlay

A compact panel floats at the bottom-right of **every page** by default and can be dragged by its header to any position (the position is saved in the browser and kept inside the viewport). It lists only tasks whose status is `running` or `approval`, independent of the period, search and status filters of the main Tasks panel. Approval tasks carry the same inline **Reject** / **Allow** buttons, so they can be answered without leaving the current page; the panel is always expanded so those buttons stay available (on narrow screens it widens and uses nearly the full viewport height), and it is portaled above fullscreen right-side panels so the approval buttons remain clickable. It polls every second while it has active tasks and every 5 seconds otherwise. The plugin row configuration controls the master switch (`floatingPanel`) and per-page visibility: `floatingHome` (home / new-session page, no session open), `floatingConversation` (a session is open), `floatingPlugins` (Plugins page), and `floatingOther` (Tasks, Automation tasks, Files and other pages). All default to on.

### Timeline

The panel checks for updates every second while a task is running and every 5 seconds when idle, and pauses while the page is hidden or the panel is offscreen. It catches up when shown again. Background updates keep the last successful timeline on screen, including open details and in-progress edits.

Sticky day headings (Today / Yesterday / date) and hour labels show task and token totals. In Today, hour labels use `HH:00`; in This week, This month and All they include the date, for example `12-22 14:00` (with the year when it differs from the current year). Hour labels sit inline to the right of the timeline marker, never over the vertical rail. The rail, hour markers, task dots and date dots share one centre line. The rail uses a softly descending gradient; the current hour has a filled brand-color marker with a halo, while earlier hours use outlined markers.

Tasks are ordered by their prompt timestamp (`latestUserPromptAt`), newest first. Ties are ordered by task id (`<sessionId>:<userMessageSeq>`). Background activity, token changes and status changes do not reorder tasks; day and hour groups use the same prompt timestamp so the 1-second or 5-second refresh does not jump.

When a successful poll changes the overview statistics row's total task count or total token count, a short-lived `+`/`−` delta badge appears beside that number (green for increases, red for decreases). The badge fades out after about 1.8 seconds; no other statistics, including the header and task cards, animate. Token figures use compact K/M/B units, with the exact comma-separated value in the hover title. The first load, unchanged values and failed polls show no delta. Under `prefers-reduced-motion`, the badge remains brief but does not animate.

Toolbar:

- period tabs: **Today** (prompted today) / **This week** (from Monday) / **This month** (from the 1st) / **All**; filtering uses the prompt timestamp
- search: title, working directory, models
- status filter: **Running** by default / All / Completed / Error / Interrupted / Cancelled

### Task card

- status dot and status badge
- working directory (folder icon)
- the task's latest user prompt excerpt (up to two lines / 120 characters; full text in the tooltip)
- token pills: total / input / output / **Cached** (cache read + cache write, cache-read breakdown in tooltip) / cache write when non-zero / call count
- turns, steps, tool call count
- model chips: `provider/model`, token usage, call count and (when available) output speed; live while running, with the historical average as the fallback before samples or after the task ends
- error banner for failed tasks
- updated / created timestamps
- right-side chevron opens the task's session; cards have no expand control

### Scheduled tasks

Shown at the bottom: dsh Schedule tasks (active / paused / ended), rule expression and next occurrence, clickable through to the target session.

## Data model

- **Task**: one task per human `user/message` prompt. Every event after that prompt up to the next prompt (including automatic continuation turns) belongs to the task. The id is `<sessionId>:<userMessageSeq>`; for example user message seq `42` in session `session-abc` is `session-abc:42`.
- **Subagent sessions**: prompt tasks from subagent/side sessions are independent tasks marked as subagent and linked with `parentSession`; they are not merged into the parent task's counters. For subagents, delegated `agent-message` prompts are treated as the prompt events.
- **Title**: the session title when present, with `· #N` appended when the session has multiple prompt tasks; otherwise the prompt's first line. The payload also carries `promptFull` (the complete prompt text) for the card tooltip; `prompt` remains a short summary.
- **Status**: derived from the task's own turns and the live state of the latest turn:
  - `running`: the session's agent is running, or the latest turn is open in a live session
  - `approval`: the latest turn is open and has an `approval/asked` event without its matching `approval/decided`
  - `idle`: this task's last turn completed normally
  - `error`: this task's last turn ended with an error
  - `cancelled`: this task's last turn was aborted
  - `interrupted`: this task has an open turn without a live agent, or a follow-up prompt superseded it
- **Inline approval**: a task card whose session has a live pending approval shows the tool name and **Reject** / **Allow** buttons. Answering there resolves the pending host approval directly, without opening the conversation; the approval composer in the session reflects the same decision.
- **Prompt time**: the `user/message` time. Lists, day/hour groups and period filters use this timestamp; the latest prompt task of a session buckets its current live/running state.
- **Tokens**: summed from `assistant/message` provider `usage` records inside the task's prompt-to-prompt span (input / output / cache read / cache write / total). The "Cached" figure is cache read + cache write.
- **Models**: every active `provider/model` route used within the task's prompt-to-prompt span, with its own cumulative token totals and call counts for the selected period/search. Models are attributed per `assistant/message`, so switching providers inside a task retains each route with its own totals. No legacy filtering is applied: all provider routes found in the logs are shown, including historical aliases such as `kmd`, `ai-kas`, and `codeplan/deepseek/*`. The Models panel's speed column is different: for each model it directly sums the live rates of all currently running sessions (a sum, not an average), excluding stopped or ended sessions, and omits the speed when no running session has a live sample. The top Models panel shows token totals and live speed only; call counts remain in task-card model chips. Token and call totals remain cumulative. Task-card model chips use the task's live rate when available and otherwise fall back to the historical average `sum(output tokens) / sum(generation seconds)`. Generation time is the span between the first and last timestamped entries in the `assistant/message` stream (reasoning, text and tool-call generation, excluding tool execution). Historical session logs are not modified.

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
dsh-tasks show <session-id>:<user-message-seq>
dsh-tasks stats --period month --json
dsh-tasks note <session-id>:<user-message-seq> "follow up"
```

Data home is `$DSH_HOME` (default `~/.dsh`); override with `$DSH_TASKS_SESSIONS` and `$DSH_TASKS_STORE`.

## HTTP API

The host registers one authenticated exact Fetch route on the `/api` channel:

- `GET /api/dsh.tasks` (add `?refresh=1` to force a rescan) — returns `{ ok, generatedAt, tasks, scheduled, config, stats, error }`
- `POST /api/dsh.tasks` — body `{ op: "setNote", id, note }` or `{ op: "refresh" }`; returns the refreshed payload plus `updated`

Notes live in the `dsh_tasks_plugin` storage domain (`$DSH_HOME/storages/dsh_tasks_plugin.json`) and are keyed by session id, so every prompt task in one session shares its note; existing legacy metadata fields, if present, are left untouched.

## Files

| Path | Role |
|---|---|
| `lib/index.js` | Host plugin: prompt task folding, storage domain, `/api/dsh.tasks`, `task_manage` tool |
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

## License

MIT — see [LICENSE](./LICENSE).
