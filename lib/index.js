/**
 * dsh-tasks — host half.
 *
 * Treats every user prompt turn as a "task": folds durable session logs into
 * prompt-scoped status, token usage and model statistics, lets the user save
 * notes (keyed by session id in the `dsh_tasks_plugin` storage domain), lists
 * Schedule tasks, and exposes everything over the authenticated exact Fetch
 * route `/api/dsh.tasks` plus the model-facing `task_manage` tool.
 *
 * @module dsh-tasks
 */

import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  buildPromptTasks, compareTasksByLatestPrompt, createSummary, foldEvents, readSessionFile, scanSessionRoot, tokensPerSecond,
} from './core.js'
import {
  buildDailyMarkdown, isValidDateKey, tasksForDate, todayDateKey, writeDailyMarkdown,
} from './daily.js'

export const name = 'dsh-tasks'

/** Plugin row configuration. Every field updates live through its volatile reference. */
export const Config = z.object({
  floatingPanel: z.boolean().default(true).volatile().description(
    'Master switch for the floating task panel. 悬浮任务面板总开关。',
  ),
  floatingHome: z.boolean().default(true).volatile().description(
    'Show the floating panel on the home / new-session page. 首页（未打开会话）显示悬浮面板。',
  ),
  floatingConversation: z.boolean().default(true).volatile().description(
    'Show the floating panel on conversation pages. 会话页面显示悬浮面板。',
  ),
  floatingPlugins: z.boolean().default(true).volatile().description(
    'Show the floating panel on the Plugins page. 插件页面显示悬浮面板。',
  ),
  floatingOther: z.boolean().default(true).volatile().description(
    'Show the floating panel on all other pages. 其他页面显示悬浮面板。',
  ),
  dailyAuto: z.boolean().default(true).volatile().description(
    'Automatically keep today\'s Markdown work log up to date. 自动更新当天的 Markdown 工作记录。',
  ),
  dailyDir: z.string().default('').volatile().description(
    'Directory for Record daily Markdown files; leave empty for $DSH_HOME/daily-tasks. Record 每日 Markdown 文件目录；留空使用 $DSH_HOME/daily-tasks。',
  ),
})

/** No hard service requirements: each capability activates when its service exists. */
export const inject = []

const ROUTE = '/api/dsh.tasks'
const DOMAIN_NAME = 'dsh_tasks_plugin'
const DOMAIN_VERSION = 1
const MAX_NOTE_LENGTH = 2000
const SCAN_CONCURRENCY = 3
const DAILY_AUTO_INTERVAL_MS = 30000

// ── minimal zod-compatible schemas (storageDomain only calls parse/safeParse) ──

function makeSchema(validate, label) {
  return {
    parse(value) {
      const result = validate(value)
      if (result !== true) throw new Error(`${label}: ${typeof result === 'string' ? result : 'invalid value'}`)
      return value
    },
    safeParse(value) {
      try {
        this.parse(value)
        return { success: true, data: value }
      } catch (error) {
        return { success: false, error }
      }
    },
  }
}

const taskMetaSchema = makeSchema((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'expected an object'
  if (value.note !== undefined && value.note !== null && typeof value.note !== 'string') return 'note must be a string or null'
  if (value.updatedAt !== undefined && typeof value.updatedAt !== 'string') return 'updatedAt must be a string'
  return true
}, 'task meta')

const DOMAIN_SPEC = {
  name: DOMAIN_NAME,
  version: DOMAIN_VERSION,
  layout: 'single',
  tables: {
    /** Keyed by session id. */
    metas: { valueSchema: taskMetaSchema },
  },
}

function jsonResponse(payload, status = 200) {
  return Response.json(payload, { status, headers: { 'cache-control': 'no-store' } })
}

async function readJsonBody(request) {
  const text = await request.text()
  if (!text) return {}
  const parsed = JSON.parse(text)
  return parsed && typeof parsed === 'object' ? parsed : {}
}

function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
}

function dshSessionRoot() {
  return join(dshHome(), 'sessions')
}

function dshDailyRoot(config) {
  const override = process.env.DSH_TASKS_DAILY_DIR
  if (override && override.trim()) return override.trim()
  const configured = readConfigString(config, 'dailyDir', '').trim()
  if (!configured) return join(dshHome(), 'daily-tasks')
  if (configured === '~') return homedir()
  if (configured.startsWith('~/')) return resolve(homedir(), configured.slice(2))
  return isAbsolute(configured) ? configured : resolve(dshHome(), configured)
}

function sessionIdForTaskId(id) {
  const value = String(id)
  const index = value.lastIndexOf(':')
  return index > 0 ? value.slice(0, index) : value
}

/** Local-time start of the current week (Monday) or calendar month, epoch ms. */
export function periodStart(period, now = new Date()) {
  if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const day = (now.getDay() + 6) % 7 // Monday = 0
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - day).getTime()
}

/** Create the task aggregation store (plain closure, not a Cordis service). */
function readConfigBoolean(config, key, fallback) {
  const field = config && typeof config === 'object' ? config[key] : undefined
  const value = field && typeof field.get === 'function' ? field.get() : field
  return typeof value === 'boolean' ? value : fallback
}

function readConfigString(config, key, fallback) {
  const field = config && typeof config === 'object' ? config[key] : undefined
  const value = field && typeof field.get === 'function' ? field.get() : field
  return typeof value === 'string' ? value : fallback
}

function readPluginConfig(config) {
  return {
    floatingPanel: readConfigBoolean(config, 'floatingPanel', true),
    floatingHome: readConfigBoolean(config, 'floatingHome', true),
    floatingConversation: readConfigBoolean(config, 'floatingConversation', true),
    floatingPlugins: readConfigBoolean(config, 'floatingPlugins', true),
    floatingOther: readConfigBoolean(config, 'floatingOther', true),
    dailyAuto: readConfigBoolean(config, 'dailyAuto', true),
  }
}

function createStore(ctx, config) {
  /** @type {Map<string, {rev: string, summary: any, live: boolean}>} */
  const cache = new Map()
  let domain = null
  let lastError = null
  let lastScanAt = 0
  let scanning = null
  let lastDailyWriteAt = 0
  let dailyWriting = false

  async function writeDailyForTasks(tasks, date, now = new Date()) {
    if (!isValidDateKey(date)) throw new Error(`invalid date "${date}" (expected YYYY-MM-DD)`)
    const dayTasks = tasksForDate(tasks, date)
    const markdown = buildDailyMarkdown(tasks, date, { now })
    const result = await writeDailyMarkdown(dshDailyRoot(config), date, markdown)
    return { ok: true, date, path: result.path, tasks: dayTasks.length, written: result.written }
  }

  async function writeDaily(date) {
    const day = date === undefined || date === null || date === '' ? todayDateKey() : String(date)
    if (!isValidDateKey(day)) throw new Error(`invalid date "${day}" (expected YYYY-MM-DD)`)
    const payload = await snapshot({ autoDaily: false })
    return writeDailyForTasks(payload.tasks, day)
  }

  /** Open the storage domain through an available storageDomain facility. */
  function attachDomain(facility) {
    let disposed = false
    let handle = null
    const opening = (async () => {
      try {
        const opened = await facility.open(DOMAIN_SPEC)
        if (disposed) {
          await opened.close().catch(() => {})
          return
        }
        handle = opened
        domain = opened
      } catch (error) {
        lastError = `storage domain: ${error instanceof Error ? error.message : String(error)}`
        ctx.logger?.warn?.(`dsh-tasks: ${lastError}`)
      }
    })()
    return () => {
      disposed = true
      if (handle) {
        const closing = handle
        handle = null
        domain = null
        closing.close().catch(() => {})
      }
      return opening.then(() => undefined)
    }
  }

  function readMeta(id) {
    const empty = { note: null, record: null }
    if (!domain) return empty
    try {
      const record = domain.table('metas').get(id)
      if (!record) return empty
      return { note: typeof record.note === 'string' && record.note ? record.note : null, record }
    } catch {
      return empty
    }
  }

  async function writeMeta(id, patch) {
    if (!domain) throw new Error('task storage is unavailable')
    const table = domain.table('metas')
    const current = table.get(id) ?? { note: null }
    let note = patch.note !== undefined ? patch.note : (current.note ?? null)
    note = typeof note === 'string' ? note.trim().slice(0, MAX_NOTE_LENGTH) || null : null
    if (!note) {
      if (table.get(id)) await table.delete(id)
      return { note }
    }
    // Preserve fields from older records; only the note is owned by this plugin.
    const record = { ...current, note, updatedAt: new Date().toISOString() }
    await table.put(id, record)
    return { note }
  }

  async function pool(items, limit, worker) {
    const results = []
    let index = 0
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const current = index++
        if (current >= items.length) return
        results[current] = await worker(items[current], current)
      }
    })
    await Promise.all(runners)
    return results
  }

  /** Fold one stored session described by a persistence snapshot. */
  async function summarizeSnapshot(snapshot, signal) {
    const header = snapshot.header ?? snapshot
    const id = String(header.id)
    const revision = String(snapshot.revision ?? '')
    const cached = cache.get(id)
    const liveSession = ctx.get('sessions')?.get?.(id)
    const agent = ctx.get('agents')?.get?.(id)
    const live = Boolean(liveSession)
    const running = agent?.status === 'running'

    if (cached && revision !== '' && cached.rev === revision) {
      cached.live = live
      if (liveSession) {
        try {
          const events = await liveSession.readEvents(cached.summary.foldedSeq)
          if (events && events.length > 0) foldEvents(cached.summary, events)
        } catch {
          /* live read is best-effort */
        }
      }
      return { summary: cached.summary, live, running }
    }

    let summary = null
    const path = snapshot.location && typeof snapshot.location.path === 'string' ? snapshot.location.path : null
    if (path) {
      try {
        summary = await readSessionFile(path, header, signal ? { signal } : {})
      } catch (error) {
        if (cached) {
          summary = cached.summary
        } else {
          lastError = `read ${id}: ${error instanceof Error ? error.message : String(error)}`
          summary = createSummary(header)
        }
      }
    } else if (liveSession) {
      summary = createSummary(header)
      try {
        const events = await liveSession.readEvents(0)
        foldEvents(summary, events)
      } catch {
        /* keep header-only summary */
      }
    } else {
      summary = createSummary(header)
    }
    if (!summary.id) summary.id = id
    // Live session events may already be newer than the file.
    if (liveSession) {
      try {
        const events = await liveSession.readEvents(summary.foldedSeq)
        if (events && events.length > 0) foldEvents(summary, events)
      } catch {
        /* best-effort */
      }
    }
    cache.set(id, { rev: revision, summary, live })
    return { summary, live, running }
  }

  /** Read every stored session summary. */
  async function collectSummaries(signal, force = false) {
    const persistence = ctx.get('sessionPersistence')
    const entries = []
    if (persistence && typeof persistence.list === 'function') {
      let snapshots = []
      try {
        snapshots = await persistence.list(signal ? { signal } : undefined)
      } catch (error) {
        lastError = `list sessions: ${error instanceof Error ? error.message : String(error)}`
        snapshots = []
      }
      for (const snapshot of snapshots) entries.push({ snapshot })
    } else {
      // No persistence service (unusual composition): fall back to raw scanning.
      const summaries = await scanSessionRoot(dshSessionRoot(), signal ? { signal } : {})
      for (const summary of summaries) entries.push({ summary })
    }
    if (force) cache.clear()
    const results = await pool(entries, SCAN_CONCURRENCY, async (entry) => {
      if (signal?.aborted) return null
      if (entry.summary) {
        return {
          summary: entry.summary,
          live: Boolean(ctx.get('sessions')?.get?.(entry.summary.id)),
          running: ctx.get('agents')?.get?.(entry.summary.id)?.status === 'running',
        }
      }
      return summarizeSnapshot(entry.snapshot, signal)
    })
    return results.filter(Boolean)
  }

  /** Schedule catalog rows, when the Schedule service is mounted. */
  async function collectScheduled() {
    const schedule = ctx.get('schedule')
    if (!schedule || typeof schedule.catalog !== 'function') return []
    try {
      const entries = await schedule.catalog()
      return entries.map((entry) => ({
        id: String(entry.id),
        title: typeof entry.title === 'string' ? entry.title : 'Untitled',
        status: entry.status ?? 'active',
        kind: entry.kind ?? 'cron',
        expression: entry.expression ?? null,
        timeZone: entry.timeZone ?? null,
        scheduledAt: entry.scheduledAt ?? null,
        createdAt: entry.createdAt ?? null,
        updatedAt: entry.updatedAt ?? null,
        lastDelivery: entry.lastDelivery
          ? { deliveredAt: entry.lastDelivery.deliveredAt, targetSessionId: String(entry.lastDelivery.targetSessionId) }
          : null,
        targetKind: entry.target?.kind ?? null,
      }))
    } catch (error) {
      lastError = `schedule catalog: ${error instanceof Error ? error.message : String(error)}`
      return []
    }
  }

  /** Build the complete payload served to the UI, CLI and tool. */
  async function snapshot(options = {}) {
    const signal = options.signal
    if (!options.force && scanning) return scanning
    const run = (async () => {
      const results = await collectSummaries(signal, options.force === true)
      const tasks = results
        .flatMap(({ summary, live, running }) => {
          const meta = readMeta(String(summary.id))
          return buildPromptTasks(summary, { live, running })
            .map((task) => ({ ...task, note: meta.note }))
        })
        .filter((task) => task.status !== 'blank')
      // Drop stale cache entries for sessions that no longer exist.
      const present = new Set(results.map(({ summary }) => String(summary.id)))
      for (const id of [...cache.keys()]) if (!present.has(id)) cache.delete(id)
      tasks.sort(compareTasksByLatestPrompt)
      const scheduled = await collectScheduled()
      const now = Date.now()
      if (options.autoDaily !== false
        && readConfigBoolean(config, 'dailyAuto', false)
        && !dailyWriting
        && now - lastDailyWriteAt >= DAILY_AUTO_INTERVAL_MS) {
        const date = todayDateKey(new Date(now))
        if (tasksForDate(tasks, date).length > 0) {
          lastDailyWriteAt = now
          dailyWriting = true
          try {
            await writeDailyForTasks(tasks, date, new Date(now))
          } catch (error) {
            ctx.logger?.warn?.(`dsh-tasks: daily report: ${error instanceof Error ? error.message : String(error)}`)
          } finally {
            dailyWriting = false
          }
        }
      }
      lastScanAt = Date.now()
      return {
        ok: true,
        generatedAt: lastScanAt,
        tasks,
        scheduled,
        config: readPluginConfig(config),
        stats: aggregateStats(tasks),
        error: lastError,
      }
    })()
    if (!options.force) scanning = run
    try {
      return await run
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      return {
        ok: true, generatedAt: Date.now(), tasks: [], scheduled: [],
        config: readPluginConfig(config),
        stats: aggregateStats([]), error: lastError,
      }
    } finally {
      if (scanning === run) scanning = null
    }
  }

  async function setNote(id, note) {
    if (typeof id !== 'string' || !id) throw new Error('task id is required')
    return writeMeta(sessionIdForTaskId(id), { note })
  }

  return { snapshot, setNote, writeDaily, attachDomain }
}

function aggregateStats(tasks) {
  const stats = {
    total: tasks.length,
    byStatus: {},
    running: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 },
    byModel: [],
    byDay: {},
    todo: { total: 0, completed: 0, inProgress: 0, pending: 0, tasksWithTodo: 0 },
  }
  const models = new Map()
  for (const task of tasks) {
    stats.byStatus[task.status] = (stats.byStatus[task.status] ?? 0) + 1
    if (task.status === 'running') stats.running += 1
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total']) {
      stats.usage[key] += task.usage?.[key] ?? 0
    }
    stats.usage.calls += task.calls ?? 0
    for (const model of task.models ?? []) {
      const key = `${model.provider}\u0000${model.model}`
      let entry = models.get(key)
      if (!entry) {
        entry = {
          provider: model.provider,
          model: model.model,
          calls: 0,
          sessions: 0,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          generationMs: 0,
          speedOutputTokens: 0,
          tokensPerSecond: null,
        }
        models.set(key, entry)
      }
      entry.calls += model.calls
      entry.sessions += 1
      entry.generationMs += model.generationMs ?? 0
      entry.speedOutputTokens += model.speedOutputTokens ?? 0
      for (const key2 of ['input', 'output', 'cacheRead', 'cacheWrite', 'total']) {
        entry.usage[key2] += model.usage?.[key2] ?? 0
      }
    }
    if (task.todo) {
      stats.todo.tasksWithTodo += 1
      stats.todo.total += task.todo.total
      stats.todo.completed += task.todo.completed
      stats.todo.inProgress += task.todo.inProgress
      stats.todo.pending += task.todo.pending
    }
    const timestamp = task.latestUserPromptAt ?? task.createdAt
    if (typeof timestamp === 'number') {
      const day = new Date(timestamp).toISOString().slice(0, 10)
      const entry = stats.byDay[day] ?? { sessions: 0, total: 0 }
      entry.sessions += 1
      entry.total += task.usage?.total ?? 0
      stats.byDay[day] = entry
    }
  }
  for (const entry of models.values()) {
    entry.tokensPerSecond = tokensPerSecond(entry.speedOutputTokens, entry.generationMs)
  }
  stats.byModel = [...models.values()].sort((a, b) => b.usage.total - a.usage.total || b.calls - a.calls)
  return stats
}

// ── model-facing tool ──

function createTool(store) {
  return {
    name: 'task_manage',
    description:
      'Inspect and organize the user\'s "Tasks" panel (one task per user prompt turn): list prompt tasks with status, '
      + 'token usage and model statistics; save a short note. '
      + 'Use action "list" to read tasks (optionally filtered by period week|month|all or status), '
      + '"note" to write a note, "refresh" to rescan session logs, '
      + 'and "writeDaily" to write the selected day\'s tasks to a Markdown work log.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'note', 'refresh', 'writeDaily'],
          description: 'Operation to perform.',
        },
        id: { type: 'string', description: 'Task id (<sessionId>:<promptSeq>), required for note.' },
        note: { type: 'string', description: 'Note text for note action (empty clears it).' },
        period: {
          type: 'string',
          enum: ['week', 'month', 'all'],
          description: 'Time filter for list: prompt tasks since Monday, since the 1st of this month, or all.',
        },
        status: { type: 'string', description: 'Status filter for list (running, approval, idle, error, cancelled, interrupted).' },
        limit: { type: 'number', description: 'Maximum tasks returned by list (default 30).' },
        date: { type: 'string', description: 'Local date (YYYY-MM-DD) for writeDaily; defaults to today.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {},
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args) {
      const input = args && typeof args === 'object' ? args : {}
      const action = String(input.action ?? '')
      if (action === 'refresh') {
        const payload = await store.snapshot({ force: true })
        return { refreshed: true, total: payload.tasks.length }
      }
      if (action === 'note') {
        const id = String(input.id ?? '')
        if (!id) throw new Error('id is required')
        const result = await store.setNote(id, input.note ?? '')
        return { id, note: result.note }
      }
      if (action === 'writeDaily') {
        return await store.writeDaily(input.date)
      }
      if (action === 'list') {
        const payload = await store.snapshot()
        let tasks = payload.tasks
        const period = input.period === 'week' || input.period === 'month' ? input.period : 'all'
        if (period !== 'all') {
          const cutoff = periodStart(period)
          tasks = tasks.filter((task) => (task.latestUserPromptAt ?? task.createdAt ?? 0) >= cutoff)
        }
        if (typeof input.status === 'string' && input.status) {
          tasks = tasks.filter((task) => task.status === input.status)
        }
        const limit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 100) : 30
        return {
          total: tasks.length,
          tasks: tasks.slice(0, limit).map((task) => ({
            id: task.id,
            title: task.title,
            status: task.status,
            cwd: task.cwd,
            sessionId: task.sessionId,
            promptSeq: task.promptSeq,
            latestUserPromptAt: task.latestUserPromptAt,
            isSubagent: task.isSubagent,
            origin: task.origin,
            parentSession: task.parentSession,
            updatedAt: task.updatedAt,
            models: task.models.map((m) => `${m.provider}/${m.model}`),
            tokens: task.usage,
            note: task.note,
            todo: task.todo ? {
              completed: task.todo.completed,
              total: task.todo.total,
              pending: task.todo.items
                .filter((item) => item.status !== 'completed')
                .slice(0, 5)
                .map((item) => `[${item.status}] ${item.content}`),
            } : null,
          })),
        }
      }
      throw new Error(`unknown action: ${action} (expected list, note or refresh)`)
    },
  }
}

// ── Cordis plugin ──

export function apply(ctx, config) {
  const store = createStore(ctx, config)
  const configKeys = new Set([
    'floatingPanel', 'floatingHome', 'floatingConversation', 'floatingPlugins', 'floatingOther', 'dailyAuto',
  ])

  async function setConfigBoolean(key, value) {
    if (!configKeys.has(key)) throw new Error(`unknown config key: ${key}`)
    if (typeof value !== 'boolean') throw new Error(`config value for ${key} must be a boolean`)
    const entry = ctx.fiber && ctx.fiber.entry
    const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
    if (!entry || !editor || typeof editor.edit !== 'function') {
      throw new Error('configuration cannot be saved in this profile')
    }
    await editor.edit(entry, (current) => ({ ...current, [key]: value }))
    return { ok: true, config: { ...readPluginConfig(config), [key]: value } }
  }

  ctx.inject(['settings'], (scope) => {
    if (!scope.settings || typeof scope.settings.configure !== 'function') return
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber), 'dsh-tasks: row configuration page')
  })

  ctx.inject(['storageDomain'], (scope) => {
    scope.effect(() => store.attachDomain(scope.storageDomain), 'dsh-tasks: storage domain')
  })

  // Exact Fetch route on the authenticated /api channel; the browser half calls it.
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: ROUTE,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          if (request.method === 'GET') {
            const url = new URL(request.url)
            const force = url.searchParams.get('refresh') === '1'
            return jsonResponse(await store.snapshot({ force }))
          }
          const body = await readJsonBody(request)
          const op = String(body.op ?? '')
          if (op === 'setNote') {
            const value = await store.setNote(String(body.id ?? ''), body.note)
            const payload = await store.snapshot()
            return jsonResponse({ ...payload, updated: { id: body.id, ...value } })
          }
          if (op === 'refresh') {
            return jsonResponse(await store.snapshot({ force: true }))
          }
          if (op === 'writeDaily') {
            return jsonResponse({ ok: true, daily: await store.writeDaily(body.date) })
          }
          if (op === 'setConfig') {
            return jsonResponse(await setConfigBoolean(String(body.key ?? ''), body.value))
          }
          return jsonResponse({ ok: false, error: `unknown op: ${op}` }, 400)
        } catch (error) {
          return jsonResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400)
        }
      },
    }), 'dsh-tasks: api route')
  })

  // Model-facing tool; available in every profile that mounts a tool registry.
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register(createTool(store)), 'dsh-tasks: task_manage tool')
  })
}
