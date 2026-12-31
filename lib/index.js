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
const MAX_TODO_TITLE_LENGTH = 500
const MAX_TODO_TEXT_LENGTH = 4000
const RUNNING_BASELINE_KEY = '__dsh_tasks_running_baseline__'
const RESTART_FALLBACK_WINDOW_MS = 24 * 60 * 60 * 1000
const SCAN_CONCURRENCY = 3
const DAILY_AUTO_INTERVAL_MS = 30000
const DAILY_SESSION_TITLE = 'tasks-daily'
const DAILY_SESSION_KEY = '__tasks_daily_session__'
const SUMMARY_CONTENT_LIMIT = 2_000_000
const AUTO_CONTINUE_LIMIT = 5
const RESTART_CONTINUATION_TEXT = 'The Harness was restarted while you were working in this session. Continue the previous work from where you stopped. Check the outcome of any interrupted tool calls before repeating them.'
const TODO_API_DOC = Object.freeze({
  service: 'dshTasks',
  description: 'Add and manage manual to-dos shown in the Tasks panel.',
  methods: {
    addTodo: 'addTodo({ title, note?, cwd?, sessionId?, source?, done? }) -> Promise<todo>',
    listTodos: 'listTodos() -> Promise<todo[]>',
    updateTodo: 'updateTodo(id, { title?, note?, cwd?, sessionId?, source?, done? }) -> Promise<todo>',
    deleteTodo: 'deleteTodo(id) -> Promise<{ id, deleted }>',
    assignTodo: 'assignTodo(id, { sessionId?, workspaceId? } | sessionId?) -> Promise<{ todo, sessionId, created, deleted }>',
  },
  http: 'POST /api/dsh.tasks with { op: "addTodo" | "listTodos" | "updateTodo" | "deleteTodo" | "assignTodo" | "describe" }',
  notes: 'title is required for addTodo; sessionId is optional and only links the to-do card to a session. assignTodo(id, { workspaceId }) creates a session in that workspace and removes the to-do on success.',
})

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

const todoSchema = makeSchema((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'expected an object'
  if (typeof value.id !== 'string' || !value.id) return 'id must be a non-empty string'
  if (typeof value.title !== 'string' || !value.title) return 'title must be a non-empty string'
  for (const key of ['note', 'cwd', 'sessionId', 'source']) {
    if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'string') return `${key} must be a string or null`
  }
  if (value.done !== undefined && typeof value.done !== 'boolean') return 'done must be a boolean'
  for (const key of ['createdAt', 'updatedAt']) {
    if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) return `${key} must be a number`
  }
  return true
}, 'todo')

const runningSchema = makeSchema((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'expected an object'
  if (value.title !== undefined && value.title !== null && typeof value.title !== 'string') return 'title must be a string or null'
  if (value.updatedAt !== undefined && (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt))) return 'updatedAt must be a number'
  return true
}, 'running session')

const DOMAIN_SPEC = {
  name: DOMAIN_NAME,
  version: DOMAIN_VERSION,
  layout: 'single',
  tables: {
    /** Keyed by session id. */
    metas: { valueSchema: taskMetaSchema },
    /** Manually added to-dos; keyed by todo id. */
    todos: { valueSchema: todoSchema },
    /** Sessions whose latest turn was active or interrupted; keyed by session id. */
    running: { valueSchema: runningSchema },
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
  let domainFailed = false
  const domainWaiters = []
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
        const waiters = domainWaiters.splice(0)
        for (const resolve of waiters) resolve(opened)
      } catch (error) {
        domainFailed = true
        lastError = `storage domain: ${error instanceof Error ? error.message : String(error)}`
        ctx.logger?.warn?.(`dsh-tasks: ${lastError}`)
        const waiters = domainWaiters.splice(0)
        for (const resolve of waiters) resolve(null)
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

  function waitForDomain() {
    if (domain) return Promise.resolve(domain)
    if (domainFailed) return Promise.resolve(null)
    return new Promise((resolve) => { domainWaiters.push(resolve) })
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

  const cleanTodoText = (value, max) => (
    typeof value === 'string' ? value.trim().slice(0, max) : ''
  )

  function readTodos() {
    if (!domain) return []
    const records = []
    try {
      for (const [, record] of domain.table('todos').entries()) {
        if (record && typeof record.id === 'string') records.push(record)
      }
    } catch {
      return []
    }
    return records.sort((a, b) => (
      (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || String(a.id).localeCompare(String(b.id))
    ))
  }

  function todoRecordToTask(todo) {
    const created = typeof todo.createdAt === 'number' && Number.isFinite(todo.createdAt)
      ? todo.createdAt
      : Date.now()
    const updated = typeof todo.updatedAt === 'number' && Number.isFinite(todo.updatedAt)
      ? todo.updatedAt
      : created
    const note = typeof todo.note === 'string' && todo.note ? todo.note : null
    return {
      id: todo.id,
      title: todo.title,
      cwd: todo.cwd ?? null,
      createdAt: created,
      updatedAt: updated,
      latestUserPromptAt: created,
      status: todo.done === true ? 'idle' : 'todo',
      live: false,
      error: null,
      turns: 0,
      turnsStarted: 0,
      steps: 0,
      toolCalls: 0,
      calls: 0,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 },
      models: [],
      todo: null,
      prompt: note,
      promptFull: note,
      lastAnswer: null,
      sessionId: todo.sessionId ?? null,
      promptSeq: null,
      type: 'todo',
      todoId: todo.id,
      todoDone: todo.done === true,
      source: todo.source ?? null,
    }
  }

  async function addTodo(input) {
    if (!domain) throw new Error('todo storage is unavailable')
    const source = input && typeof input === 'object' ? input : {}
    const title = cleanTodoText(source.title ?? source.content, MAX_TODO_TITLE_LENGTH)
    if (!title) throw new Error('todo title is required')
    const now = Date.now()
    const todo = {
      id: `todo:${randomUUID()}`,
      title,
      note: cleanTodoText(source.note ?? source.prompt, MAX_TODO_TEXT_LENGTH) || null,
      cwd: cleanTodoText(source.cwd, MAX_TODO_TEXT_LENGTH) || null,
      sessionId: cleanTodoText(source.sessionId, MAX_TODO_TEXT_LENGTH) || null,
      source: cleanTodoText(source.source, 200) || null,
      done: source.done === true,
      createdAt: now,
      updatedAt: now,
    }
    await domain.table('todos').put(todo.id, todo)
    return todo
  }

  async function updateTodo(id, patch) {
    if (!domain) throw new Error('todo storage is unavailable')
    const todoId = String(id ?? '')
    if (!todoId) throw new Error('todo id is required')
    const table = domain.table('todos')
    const current = table.get(todoId)
    if (!current) throw new Error('todo not found')
    const source = patch && typeof patch === 'object' ? patch : {}
    const next = { ...current }
    if (Object.prototype.hasOwnProperty.call(source, 'title')) {
      const title = cleanTodoText(source.title, MAX_TODO_TITLE_LENGTH)
      if (!title) throw new Error('todo title must not be empty')
      next.title = title
    }
    if (Object.prototype.hasOwnProperty.call(source, 'note')) {
      next.note = cleanTodoText(source.note, MAX_TODO_TEXT_LENGTH) || null
    }
    if (Object.prototype.hasOwnProperty.call(source, 'cwd')) {
      next.cwd = cleanTodoText(source.cwd, MAX_TODO_TEXT_LENGTH) || null
    }
    if (Object.prototype.hasOwnProperty.call(source, 'sessionId')) {
      next.sessionId = cleanTodoText(source.sessionId, MAX_TODO_TEXT_LENGTH) || null
    }
    if (Object.prototype.hasOwnProperty.call(source, 'source')) {
      next.source = cleanTodoText(source.source, 200) || null
    }
    if (Object.prototype.hasOwnProperty.call(source, 'done')) {
      next.done = source.done === true
    }
    next.updatedAt = Date.now()
    await table.put(todoId, next)
    return next
  }

  async function deleteTodo(id) {
    if (!domain) throw new Error('todo storage is unavailable')
    const todoId = String(id ?? '')
    if (!todoId) throw new Error('todo id is required')
    const table = domain.table('todos')
    const existed = Boolean(table.get(todoId))
    if (existed) await table.delete(todoId)
    return { id: todoId, deleted: existed }
  }

  async function listTodos() {
    return readTodos()
  }

  async function assignTodo(id, targetOptions) {
    if (!domain) throw new Error('todo storage is unavailable')
    const todoId = String(id ?? '')
    if (!todoId) throw new Error('todo id is required')
    const current = domain.table('todos').get(todoId)
    if (!current) throw new Error('todo not found')
    const options = typeof targetOptions === 'string'
      ? { sessionId: targetOptions }
      : (targetOptions && typeof targetOptions === 'object' ? targetOptions : {})
    const sessionController = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    if (!sessionController || typeof sessionController.prompt !== 'function') {
      throw new Error('DSH session controller is unavailable')
    }
    let target = typeof options.sessionId === 'string' ? options.sessionId.trim() : ''
    const wantedWorkspaceId = typeof options.workspaceId === 'string' ? options.workspaceId.trim() : ''
    let created = false
    let sessionCwd = ''
    if (!target) {
      if (typeof sessionController.create !== 'function') {
        throw new Error('DSH session controller cannot create sessions')
      }
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      let workspace
      if (wantedWorkspaceId) {
        const list = registry && typeof registry.list === 'function' ? registry.list() : []
        workspace = list.find((entry) => entry && String(entry.id) === wantedWorkspaceId)
        if (!workspace) throw new Error('workspace not found')
      } else {
        workspace = await summaryWorkspace()
      }
      let cwd = workspaceDirectory(registry, workspace)
      if (wantedWorkspaceId && !cwd) throw new Error('workspace directory is unavailable')
      if (!cwd && current.cwd) {
        try {
          await mkdir(current.cwd, { recursive: true })
          cwd = current.cwd
        } catch {
          /* fall back to DSH home below */
        }
      }
      if (!cwd) cwd = dshHome()
      await mkdir(cwd, { recursive: true })
      const createdSession = await sessionController.create({ cwd })
      target = createdSession && createdSession.sessionId ? String(createdSession.sessionId) : ''
      if (!target) throw new Error('failed to create session for todo')
      sessionCwd = cwd
      if (typeof sessionController.rename === 'function') {
        await sessionController.rename({ sessionId: target, title: String(current.title).slice(0, 120) })
      }
      if (workspace && typeof workspace.attachSession === 'function') {
        await workspace.attachSession(target)
      }
      created = true
    }
    const lines = [`请完成这个待办：${current.title}`]
    if (current.note) lines.push('', current.note)
    const workDir = sessionCwd || current.cwd
    if (workDir) lines.push('', `工作目录：${workDir}`)
    lines.push('', '完成后请简要说明结果。')
    await sessionController.prompt({
      requestId: randomUUID(),
      sessionId: target,
      mode: 'queue',
      content: [{ type: 'text', text: lines.join('\n') }],
    }, new AbortController().signal)
    const removed = await deleteTodo(todoId)
    return { todo: { ...current, sessionId: target }, sessionId: target, created, deleted: removed.deleted }
  }

  function wasInterruptedSummary(summary) {
    if (!summary) return false
    if (summary.openTurn !== null && summary.openTurn !== undefined) return true
    const reason = summary.lastTurnReason
    if (reason && reason.kind === 'interrupted') return true
    return Boolean(reason && reason.kind === 'aborted' && reason.reason && reason.reason.kind === 'disposed')
  }

  async function markRunning(sessionId, title) {
    if (!domain) return
    const id = String(sessionId ?? '')
    if (!id) return
    try {
      const table = domain.table('running')
      const current = table.get(id) ?? {}
      const record = { ...current, updatedAt: Date.now() }
      if (typeof title === 'string' && title) record.title = title
      await table.put(id, record)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasks: running marker write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function clearRunning(sessionId) {
    if (!domain) return
    const id = String(sessionId ?? '')
    if (!id) return
    try {
      const table = domain.table('running')
      if (table.get(id)) await table.delete(id)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasks: running marker delete failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function readRunningMarkers() {
    if (!domain) return []
    const markers = []
    try {
      for (const [sessionId, marker] of domain.table('running').entries()) {
        if (!sessionId || sessionId === RUNNING_BASELINE_KEY) continue
        markers.push({ ...(marker ?? {}), sessionId: String(sessionId) })
      }
    } catch {
      return []
    }
    return markers.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
  }

  async function syncRunningMarkers(results) {
    if (!domain) return
    for (const entry of results ?? []) {
      const summary = entry?.summary
      const sessionId = String(summary?.id ?? '')
      if (!sessionId || summary?.origin === 'subagent') continue
      try {
        const existing = domain.table('running').get(sessionId)
        if (entry.running === true) {
          if (!existing) await markRunning(sessionId, summary.title)
        } else if (existing && !wasInterruptedSummary(summary)) {
          await clearRunning(sessionId)
        }
      } catch { /* marker state is best-effort */ }
    }
  }

  async function resumeInterruptedTasks() {
    const opened = await waitForDomain()
    if (!opened) return []
    const sessionController = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    if (!sessionController || typeof sessionController.prompt !== 'function') return []
    const markers = readRunningMarkers()
    const hasBaseline = Boolean(opened.table('running').get(RUNNING_BASELINE_KEY))
    let archivedIds = new Set()
    try {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      if (registry && Array.isArray(registry.archivedSessionIds)) {
        archivedIds = new Set(registry.archivedSessionIds.map(String))
      }
    } catch { /* archive state unavailable */ }
    let results = []
    try {
      results = await collectSummaries(undefined, false)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasks: restart resume scan failed: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
    const byId = new Map(results.map((entry) => [String(entry.summary?.id ?? ''), entry]))
    const candidates = new Map(markers.map((marker) => [marker.sessionId, marker]))
    if (!hasBaseline) {
      const cutoff = Date.now() - RESTART_FALLBACK_WINDOW_MS
      for (const entry of results) {
        const summary = entry?.summary
        const id = String(summary?.id ?? '')
        if (!id || summary?.origin === 'subagent' || archivedIds.has(id)) continue
        if (!wasInterruptedSummary(summary)) continue
        if (typeof summary.lastActivityAt === 'number' && summary.lastActivityAt < cutoff) continue
        if (!candidates.has(id)) {
          candidates.set(id, { sessionId: id })
          await markRunning(id, summary.title)
        }
      }
    }
    if (!hasBaseline) {
      try {
        await opened.table('running').put(RUNNING_BASELINE_KEY, { updatedAt: Date.now() })
      } catch { /* best-effort migration marker */ }
    }
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const resumed = []
    for (const marker of candidates.values()) {
      const sessionId = marker.sessionId
      if (!sessionId || archivedIds.has(sessionId)) {
        await clearRunning(sessionId)
        continue
      }
      const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
      if (agent && agent.status === 'running') continue
      const entry = byId.get(sessionId)
      if (!entry) continue
      const summary = entry.summary
      if (summary?.origin === 'subagent' || !wasInterruptedSummary(summary)) {
        await clearRunning(sessionId)
        continue
      }
      try {
        await sessionController.prompt({
          requestId: `dsh-tasks-restart:${randomUUID()}`,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: RESTART_CONTINUATION_TEXT }],
        }, new AbortController().signal)
        resumed.push(sessionId)
      } catch (error) {
        if (isSessionNotFound(error)) await clearRunning(sessionId)
        else ctx.logger?.warn?.(`dsh-tasks: restart resume failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return resumed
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

  /** Workspace directories available as targets for new sessions. */
  async function collectWorkspaces(sessionTitles = new Map()) {
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
    if (!registry || typeof registry.list !== 'function') return []
    try {
      let archived = []
      try {
        archived = Array.isArray(registry.archivedSessionIds) ? registry.archivedSessionIds : []
      } catch { /* archive state unavailable */ }
      const archivedIds = new Set(archived.map(String))
      const rows = []
      for (const workspace of registry.list()) {
        if (!workspace) continue
        const directory = workspaceDirectory(registry, workspace)
        if (!directory) continue
        const workspaceId = String(workspace.id ?? '')
        rows.push({
          workspaceId,
          title: typeof workspace.title === 'string' && workspace.title ? workspace.title : directory,
          directory,
          sessions: (Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [])
            .filter((sessionId) => sessionId && !archivedIds.has(String(sessionId)))
            .map((sessionId) => {
              const id = String(sessionId)
              return {
                sessionId: id,
                title: sessionTitles.get(id) || id,
              }
            }),
        })
      }
      return rows
    } catch (error) {
      lastError = `workspace list: ${error instanceof Error ? error.message : String(error)}`
      return []
    }
  }

  /** Build the complete payload served to the UI, CLI and tool. */
  async function snapshot(options = {}) {
    const signal = options.signal
    if (!options.force && scanning) return scanning
    const run = (async () => {
      const results = await collectSummaries(signal, options.force === true)
      await syncRunningMarkers(results)
      const sessionTasks = results
        .flatMap(({ summary, live, running }) => {
          const meta = readMeta(String(summary.id))
          return buildPromptTasks(summary, { live, running })
            .map((task) => ({ ...task, note: meta.note }))
        })
        .filter((task) => task.status !== 'blank')
      const tasks = [...sessionTasks, ...readTodos().map(todoRecordToTask)]
      // Drop stale cache entries for sessions that no longer exist.
      const present = new Set(results.map(({ summary }) => String(summary.id)))
      for (const id of [...cache.keys()]) if (!present.has(id)) cache.delete(id)
      tasks.sort(compareTasksByLatestPrompt)
      const scheduled = await collectScheduled()
      const sessionTitles = new Map(results.map(({ summary }) => [String(summary.id), summary.title]))
      const workspaces = await collectWorkspaces(sessionTitles)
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
        workspaces,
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
        ok: true, generatedAt: Date.now(), tasks: [], scheduled: [], workspaces: [],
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

  return {
    snapshot, setNote, writeDaily, summarizePeriod, summarizePeriods, attachDomain,
    addTodo, updateTodo, deleteTodo, listTodos, assignTodo,
    resumeInterruptedTasks, markRunning, clearRunning,
  }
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
      + 'token usage and model statistics; save a short note; add, complete, reopen or remove manual to-dos. '
      + 'Use action "list" to read tasks (optionally filtered by period week|month|all or status), '
      + '"note" to write a note, "refresh" to rescan session logs, '
      + '"writeDaily" to write the selected day\'s tasks to a Markdown work log, '
      + '"addTodo" to add a manual to-do, "listTodos" to read manual to-dos, '
      + 'and "updateTodo" / "deleteTodo" to update or remove a to-do.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'note', 'refresh', 'writeDaily', 'addTodo', 'listTodos', 'updateTodo', 'deleteTodo', 'assignTodo'],
          description: 'Operation to perform.',
        },
        id: { type: 'string', description: 'Task id (<sessionId>:<promptSeq>), required for note.' },
        todoId: { type: 'string', description: 'Manual to-do id, required for updateTodo and deleteTodo.' },
        title: { type: 'string', description: 'To-do title for addTodo.' },
        note: { type: 'string', description: 'Note text for note action, or optional detail text for addTodo/updateTodo.' },
        done: { type: 'boolean', description: 'To-do completion state for addTodo/updateTodo.' },
        cwd: { type: 'string', description: 'Optional working directory attached to a to-do.' },
        sessionId: { type: 'string', description: 'Optional session id attached to a to-do, or the target session for assignTodo.' },
        workspaceId: { type: 'string', description: 'Workspace id for assignTodo; creates a new session in that workspace when sessionId is omitted.' },
        source: { type: 'string', description: 'Optional source label for a to-do.' },
        period: {
          type: 'string',
          enum: ['week', 'month', 'all'],
          description: 'Time filter for list: prompt tasks since Monday, since the 1st of this month, or all.',
        },
        status: { type: 'string', description: 'Status filter for list (todo, running, approval, incomplete, idle, error, cancelled, interrupted).' },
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
      if (action === 'addTodo') {
        return {
          todo: await store.addTodo({
            title: input.title,
            note: input.note,
            cwd: input.cwd,
            sessionId: input.sessionId,
            source: input.source,
            done: input.done === true,
          }),
        }
      }
      if (action === 'listTodos') {
        const todos = await store.listTodos()
        return { total: todos.length, todos }
      }
      if (action === 'updateTodo') {
        const todoId = String(input.todoId ?? '')
        if (!todoId) throw new Error('todoId is required')
        const patch = {}
        if (input.title !== undefined) patch.title = input.title
        if (input.note !== undefined) patch.note = input.note
        if (input.cwd !== undefined) patch.cwd = input.cwd
        if (input.sessionId !== undefined) patch.sessionId = input.sessionId
        if (input.source !== undefined) patch.source = input.source
        if (input.done !== undefined) patch.done = input.done === true
        return { todo: await store.updateTodo(todoId, patch) }
      }
      if (action === 'deleteTodo') {
        const todoId = String(input.todoId ?? '')
        if (!todoId) throw new Error('todoId is required')
        return await store.deleteTodo(todoId)
      }
      if (action === 'assignTodo') {
        const todoId = String(input.todoId ?? input.id ?? '')
        if (!todoId) throw new Error('todoId is required')
        return await store.assignTodo(todoId, {
          sessionId: typeof input.sessionId === 'string' ? input.sessionId : undefined,
          workspaceId: typeof input.workspaceId === 'string' ? input.workspaceId : undefined,
        })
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
            type: task.type ?? null,
            todoId: task.todoId ?? null,
            todoDone: task.todoDone ?? null,
            source: task.source ?? null,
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
      throw new Error(`unknown action: ${action}`)
    },
  }
}

// ── Cordis plugin ──

export function apply(ctx, config) {
  const store = createStore(ctx, config)
  const todoService = {
    addTodo: (input) => store.addTodo(input),
    listTodos: () => store.listTodos(),
    updateTodo: (id, patch) => store.updateTodo(id, patch),
    deleteTodo: (id) => store.deleteTodo(id),
    assignTodo: (id, target) => store.assignTodo(id, target),
    describe: () => TODO_API_DOC,
  }
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('dshTasks', todoService), 'dsh-tasks: todo service')
  }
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
      const turnReason = event.type === 'turn/end' && event.data && typeof event.data === 'object'
        ? event.data.reason
        : undefined
      if (session.header?.origin !== 'subagent') {
        if (event.type === 'turn/start') {
          void store.markRunning(sessionId)
        } else if (event.type === 'turn/end') {
          const preserve = Boolean(turnReason && (
            turnReason.kind === 'interrupted'
            || (turnReason.kind === 'aborted' && turnReason.reason && turnReason.reason.kind === 'disposed')
          ))
          if (preserve) void store.markRunning(sessionId)
          else void store.clearRunning(sessionId)
        }
      }
      if (event.type === 'user/message') {
        const source = event.data && typeof event.data === 'object' ? event.data.source : undefined
        if (!isAutoContinueSource(source)) autoContinueAttempts.delete(sessionId)
        return
      }
      if (event.type !== 'turn/end') return
      const reason = turnReason ? turnReason.kind : undefined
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

  // Continue sessions whose latest turn was still running when the previous
  // Host process stopped. Markers are written on turn starts/interruptions and
  // checked against the stored log so stale completed sessions are skipped.
  ctx.inject(['sessionController', 'sessionPersistence'], (scope) => {
    scope.effect(() => {
      let disposed = false
      void store.resumeInterruptedTasks().then((ids) => {
        if (!disposed && ids.length > 0) {
          ctx.logger?.info?.(`dsh-tasks: resumed ${ids.length} interrupted task(s) after restart`)
        }
      }).catch((error) => {
        ctx.logger?.warn?.(`dsh-tasks: restart resume failed: ${error instanceof Error ? error.message : String(error)}`)
      })
      return () => { disposed = true }
    }, 'dsh-tasks: resume interrupted tasks after restart')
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
          if (op === 'describe') {
            return jsonResponse({ ok: true, api: TODO_API_DOC })
          }
          if (op === 'addTodo') {
            const input = body.todo && typeof body.todo === 'object' ? body.todo : body
            return jsonResponse({ ok: true, todo: await store.addTodo(input) })
          }
          if (op === 'listTodos') {
            const todos = await store.listTodos()
            return jsonResponse({ ok: true, total: todos.length, todos })
          }
          if (op === 'updateTodo') {
            const id = String(body.todoId ?? body.id ?? '')
            const patch = body.patch && typeof body.patch === 'object' ? body.patch : body
            return jsonResponse({ ok: true, todo: await store.updateTodo(id, patch) })
          }
          if (op === 'deleteTodo') {
            return jsonResponse({ ok: true, ...(await store.deleteTodo(String(body.todoId ?? body.id ?? ''))) })
          }
          if (op === 'assignTodo') {
            return jsonResponse({
              ok: true,
              ...(await store.assignTodo(
                String(body.todoId ?? body.id ?? ''),
                {
                  sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
                  workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : undefined,
                },
              )),
            })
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
