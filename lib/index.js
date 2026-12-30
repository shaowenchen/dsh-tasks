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
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  AUTO_CONTINUE_RPC_PREFIX, buildPromptTasks, compareTasksByLatestPrompt, createSummary,
  foldEvents, isAutoContinueSource, readSessionFile, scanSessionRoot, tokensPerSecond,
} from './core.js'
import {
  buildDailyMarkdown, buildPeriodSummaryMarkdown, dailyReportPath, filterTasksBySearch, filterTasksByStatus,
  isValidDateKey, periodDates, statusFilterLabel, tasksForDate, tasksForPeriod, todayDateKey,
  TASK_STATUS_FILTERS, writeDailyMarkdown,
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
    'Deprecated compatibility switch; daily recording is always enabled. 兼容字段；每日记录始终开启。',
  ),
  autoApprove: z.boolean().default(false).volatile().description(
    'Automatically allow pending approval requests on the host. 由 Host 自动允许待审批请求。',
  ),
  conversationTasks: z.boolean().default(true).volatile().description(
    'Show the Tasks view in conversations. 在会话中显示 Tasks 视图。',
  ),
  dailyDir: z.string().default('').volatile().description(
    'Directory for Record daily Markdown files; leave empty for $DSH_HOME/tasks-daily. Record 每日 Markdown 文件目录；留空使用 $DSH_HOME/tasks-daily。',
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
const DAILY_SESSION_TITLE = 'tasks-daily'
const DAILY_SESSION_KEY = '__tasks_daily_session__'
const SUMMARY_CONTENT_LIMIT = 2_000_000
const AUTO_CONTINUE_LIMIT = 5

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
  if (!configured) return join(dshHome(), 'tasks-daily')
  if (configured === '~') return homedir()
  if (configured.startsWith('~/')) return resolve(homedir(), configured.slice(2))
  return isAbsolute(configured) ? configured : resolve(dshHome(), configured)
}

function isSessionNotFound(error) {
  const code = error && typeof error === 'object' ? (error.code ?? error.name ?? '') : ''
  const message = error instanceof Error ? error.message : String(error ?? '')
  return String(code).includes('not-found') || /session\/not-found|not found/i.test(message)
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
    autoApprove: readConfigBoolean(config, 'autoApprove', false),
    conversationTasks: readConfigBoolean(config, 'conversationTasks', true),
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

  function readDailySessionId() {
    if (!domain) return null
    try {
      const record = domain.table('metas').get(DAILY_SESSION_KEY)
      return record && typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : null
    } catch {
      return null
    }
  }

  async function writeDailySessionId(sessionId) {
    if (!domain) return
    try {
      const table = domain.table('metas')
      const current = table.get(DAILY_SESSION_KEY) ?? { note: null }
      await table.put(DAILY_SESSION_KEY, {
        ...current,
        note: null,
        sessionId,
        updatedAt: new Date().toISOString(),
      })
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasks: daily session storage: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function recordMarkdownForPeriod(tasks, period, now, options = {}) {
    const root = dshDailyRoot(config)
    const dates = periodDates(period, now, tasks)
    const today = todayDateKey(now)
    const parts = []
    for (const date of dates) {
      const dayTasks = tasksForDate(tasks, date)
      if (dayTasks.length === 0 && date !== today) continue
      const dayNow = date === today ? now : new Date(`${date}T12:00:00`)
      let markdown
      if (options.filtered) {
        markdown = buildDailyMarkdown(tasks, date, { now })
      } else {
        try {
          await writeDailyForTasks(tasks, date, dayNow)
        } catch (error) {
          ctx.logger?.warn?.(`dsh-tasks: period Markdown write: ${error instanceof Error ? error.message : String(error)}`)
        }
        try {
          markdown = await readFile(dailyReportPath(root, date), 'utf8')
        } catch {
          markdown = buildDailyMarkdown(tasks, date, { now })
        }
      }
      parts.push(markdown.trimEnd())
    }
    return parts.join('\n\n---\n\n')
  }

  async function summaryWorkspace(sessionId) {
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
    if (!registry || typeof registry.list !== 'function') return undefined
    try {
      const workspaces = registry.list()
      if (sessionId) {
        const member = workspaces.find((workspace) => (
          workspace && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)
        ))
        if (member) return member
      }
      return workspaces[0]
    } catch {
      return undefined
    }
  }

  function workspaceDirectory(registry, workspace) {
    if (!workspace) return undefined
    if (workspace.defaultEnvironmentId !== undefined
      && registry && registry.environments
      && typeof registry.environments.mainDirectory === 'function') {
      try {
        const directory = registry.environments.mainDirectory(workspace.defaultEnvironmentId)
        if (typeof directory === 'string' && directory) return directory
      } catch { /* fall back to the pre-0.4 workspace path */ }
    }
    return typeof workspace.path === 'string' && workspace.path ? workspace.path : undefined
  }

  async function summarizePeriod(period, options = {}) {
    if (!['today', 'week', 'month', 'all'].includes(period)) {
      throw new Error('period must be today, week, month, or all')
    }
    const status = typeof options.status === 'string' && options.status ? options.status : 'all'
    if (!TASK_STATUS_FILTERS.includes(status)) {
      throw new Error(`status must be one of ${TASK_STATUS_FILTERS.join(', ')}`)
    }
    const query = typeof options.search === 'string' ? options.search.trim() : ''
    const sessionController = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    if (!sessionController || typeof sessionController.create !== 'function' || typeof sessionController.prompt !== 'function') {
      throw new Error('DSH session controller is unavailable')
    }
    const now = new Date()
    const payload = await snapshot({ autoDaily: false })
    const allTasks = payload.tasks
    const tasks = filterTasksByStatus(filterTasksBySearch(allTasks, query), status)
    const filtered = status !== 'all' || Boolean(query)
    const dates = periodDates(period, now, tasks)
    const periodTasks = tasksForPeriod(tasks, period, now)
    const root = dshDailyRoot(config)
    const record = await recordMarkdownForPeriod(tasks, period, now, { filtered })
    const truncated = record.length > SUMMARY_CONTENT_LIMIT
    const recordText = truncated
      ? `${record.slice(0, SUMMARY_CONTENT_LIMIT)}\n\n…（内容已截断）`
      : record
    const overview = buildPeriodSummaryMarkdown(tasks, period, { now })
    const periodLabel = period === 'today' ? '今天' : period === 'week' ? '本周' : period === 'month' ? '本月' : '全部'
    const range = dates.length > 0
      ? `${dates[0]}${dates.length > 1 ? ` ~ ${dates[dates.length - 1]}` : ''}`
      : ''
    const filterNote = [
      status === 'all' ? null : `状态：${statusFilterLabel(status)}`,
      query ? `搜索：${query}` : null,
    ].filter(Boolean).join('，')
    const promptText = [
      `请根据下面的任务概览和 Markdown 工作记录，总结${periodLabel}的工作情况。`,
      '请输出：1. 总体情况；2. 主要完成的工作；3. 问题与风险；4. 下一步/待办。',
      '只依据下面提供的材料，不要调用工具。',
      '',
      '## 周期',
      `${range}（${periodLabel}）`,
      ...(filterNote ? ['', '## 筛选条件', filterNote] : []),
      '',
      overview.trim(),
      '',
      '## Markdown 工作记录',
      '',
      recordText.trim(),
    ].join('\n')
    const content = [{ type: 'text', text: promptText }]
    const signal = new AbortController().signal
    const prompt = (sessionId) => sessionController.prompt({
      requestId: randomUUID(),
      sessionId,
      mode: 'queue',
      content,
    }, signal)
    let sessionId = readDailySessionId()
    let created = false
    if (sessionId) {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      if (registry && typeof registry.list === 'function') {
        let grouped = false
        try {
          const workspaces = registry.list()
          grouped = workspaces.some((workspace) => (
            workspace && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)
          ))
        } catch { grouped = true }
        if (!grouped) sessionId = null
      }
      if (sessionId) {
        try {
          await prompt(sessionId)
        } catch (error) {
          if (!isSessionNotFound(error)) throw error
          sessionId = null
        }
      }
    }
    if (!sessionId) {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      const workspace = await summaryWorkspace()
      const cwd = workspaceDirectory(registry, workspace) ?? root
      await mkdir(cwd, { recursive: true })
      const createdSession = await sessionController.create({ cwd })
      sessionId = createdSession && createdSession.sessionId
      if (!sessionId) throw new Error('failed to create tasks-daily session')
      if (typeof sessionController.rename === 'function') {
        await sessionController.rename({ sessionId, title: DAILY_SESSION_TITLE })
      }
      if (workspace && typeof workspace.attachSession === 'function') {
        await workspace.attachSession(sessionId)
      }
      await writeDailySessionId(sessionId)
      created = true
      await prompt(sessionId)
    }
    return {
      ok: true,
      sessionId,
      title: DAILY_SESSION_TITLE,
      period,
      status,
      search: query,
      dates,
      tasks: periodTasks.length,
      markdownChars: recordText.length,
      truncated,
      created,
    }
  }

  async function summarizePeriods() {
    const periods = ['today', 'week', 'month']
    const results = []
    for (const period of periods) {
      results.push(await summarizePeriod(period))
    }
    return {
      ok: true,
      sessionId: results[0]?.sessionId ?? null,
      title: DAILY_SESSION_TITLE,
      periods,
      results,
    }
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

    // A live session already exposes its own events in memory. Fold only the
    // suffix past the cached cursor instead of re-reading the whole session
    // file whenever an event (for example an auto-approval) advances its
    // persistence revision.
    if (cached && liveSession) {
      try {
        const events = await liveSession.readEvents(cached.summary.foldedSeq)
        if (events && events.length > 0) foldEvents(cached.summary, events)
        cache.set(id, { rev: revision, summary: cached.summary, live })
        return { summary: cached.summary, live, running }
      } catch {
        /* fall back to the stored file */
      }
    }
    if (cached && revision !== '' && cached.rev === revision) {
      cached.live = live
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

  return { snapshot, setNote, writeDaily, summarizePeriod, summarizePeriods, attachDomain }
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
        status: { type: 'string', description: 'Status filter for list (running, approval, incomplete, idle, error, cancelled, interrupted).' },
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
    'floatingPanel', 'floatingHome', 'floatingConversation', 'floatingPlugins', 'floatingOther', 'dailyAuto', 'autoApprove',
    'conversationTasks',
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

  // Host-side auto-approval: answer the approval waterfall before any UI
  // answerer when the plugin config enables it. The decision is server-side,
  // so it works while no browser page is open.
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('approval/request', (request, next) => {
      if (readConfigBoolean(config, 'autoApprove', false)) return Promise.resolve('allowed-once')
      return next()
    }, { prepend: true }), 'dsh-tasks: auto-approve')
  }

  // Host-side continuation for output-token truncation: automatically send a
  // `continue` prompt to resume the same task, with a small consecutive-attempt
  // cap so a model that keeps hitting the ceiling cannot loop forever.
  const autoContinueAttempts = new Map()
  async function compactBeforeContinue(sessionId) {
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
    const compaction = typeof ctx.get === 'function' ? ctx.get('compaction') : undefined
    if (!agent || !compaction || typeof compaction.compactNow !== 'function') return
    try {
      if (typeof agent.whenIdle === 'function') await agent.whenIdle()
      await compaction.compactNow(agent, new AbortController().signal)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasks: auto compact: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  async function sendAutoContinue(sessionId) {
    const sessionController = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    if (!sessionController || typeof sessionController.prompt !== 'function') return
    try {
      await sessionController.prompt({
        requestId: `${AUTO_CONTINUE_RPC_PREFIX}${randomUUID()}`,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: 'continue' }],
      }, new AbortController().signal)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasks: auto continue: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('session/event', (session, event) => {
      if (!session || !event) return
      const sessionId = String(session.id ?? session.header?.id ?? '')
      if (!sessionId) return
      if (event.type === 'user/message') {
        const source = event.data && typeof event.data === 'object' ? event.data.source : undefined
        if (!isAutoContinueSource(source)) autoContinueAttempts.delete(sessionId)
        return
      }
      if (event.type !== 'turn/end') return
      const reason = event.data && typeof event.data === 'object' && event.data.reason
        ? event.data.reason.kind
        : undefined
      if (reason !== 'max-tokens') {
        autoContinueAttempts.delete(sessionId)
        return
      }
      const attempts = autoContinueAttempts.get(sessionId) ?? 0
      if (attempts >= AUTO_CONTINUE_LIMIT) return
      autoContinueAttempts.set(sessionId, attempts + 1)
      queueMicrotask(() => {
        void compactBeforeContinue(sessionId).then(() => sendAutoContinue(sessionId))
      })
    }), 'dsh-tasks: auto continue')
  }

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
          if (op === 'summarizePeriod') {
            return jsonResponse(await store.summarizePeriod(String(body.period ?? ''), {
              status: typeof body.status === 'string' ? body.status : undefined,
              search: typeof body.search === 'string' ? body.search : undefined,
            }))
          }
          if (op === 'summarizePeriods') {
            return jsonResponse(await store.summarizePeriods())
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
