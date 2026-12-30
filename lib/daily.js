/**
 * Daily Markdown work log built from the prompt-scoped tasks already exposed
 * by dsh-tasks. Pure formatting helpers plus one small file writer; used by
 * the host plugin and the offline CLI.
 *
 * @module dsh-tasks/daily
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const STATUS_LABELS = Object.freeze({
  todo: '待办',
  running: '运行中',
  approval: '待审批',
  incomplete: '待继续',
  idle: '已完成',
  error: '出错',
  cancelled: '已取消',
  interrupted: '已中断',
  blank: '空白',
})

const STATUS_ORDER = ['running', 'todo', 'approval', 'incomplete', 'idle', 'error', 'cancelled', 'interrupted']
export const TASK_STATUS_FILTERS = Object.freeze(['all', ...STATUS_ORDER])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const PERIOD_LABELS = Object.freeze({
  today: '今天',
  week: '本周',
  month: '本月',
  all: '全部',
})

function pad(value) {
  return String(value).padStart(2, '0')
}

/** Local calendar date (`YYYY-MM-DD`) of a timestamp or Date. */
export function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Today's local calendar date. */
export function todayDateKey(now = new Date()) {
  return localDateKey(now)
}

/** Whether a string is a real `YYYY-MM-DD` calendar date. */
export function isValidDateKey(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

function taskTime(task) {
  const value = task?.latestUserPromptAt ?? task?.createdAt
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** Whether a task matches the selected status filter. */
export function filterTasksByStatus(tasks, filter = 'all') {
  const list = Array.isArray(tasks) ? tasks : []
  if (!filter || filter === 'all') return list
  return list.filter((task) => task?.status === filter || (filter === 'running' && task?.status === 'approval'))
}

/** Whether a task matches the current title/path/model search text. */
export function filterTasksBySearch(tasks, query) {
  const list = Array.isArray(tasks) ? tasks : []
  const text = String(query ?? '').trim().toLowerCase()
  if (!text) return list
  return list.filter((task) => (
    String(task?.title ?? '').toLowerCase().includes(text)
    || String(task?.cwd ?? '').toLowerCase().includes(text)
    || (task?.models ?? []).some((model) => (
      model && `${model.provider ?? ''}/${model.model ?? ''}`.toLowerCase().includes(text)
    ))
  ))
}

/** Localized status label used in the Insights prompt. */
export function statusFilterLabel(status) {
  if (!status || status === 'all') return '全部状态'
  return STATUS_LABELS[status] ?? status
}

/** Tasks whose prompt timestamp falls on the requested local calendar date. */
export function tasksForDate(tasks, date) {
  return (Array.isArray(tasks) ? tasks : [])
    .filter((task) => localDateKey(taskTime(task)) === date)
    .sort((a, b) => taskTime(a) - taskTime(b) || String(a?.id ?? '').localeCompare(String(b?.id ?? '')))
}

/** Local calendar dates in the selected current period (`today`, `week`, `month`, or `all`). */
export function periodDates(period, now = new Date(), tasks = []) {
  const current = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(current.getTime())) return []
  if (period === 'all') return activeDateKeys(tasks)
  let start
  if (period === 'today') {
    start = new Date(current.getFullYear(), current.getMonth(), current.getDate())
  } else if (period === 'week') {
    const offset = (current.getDay() + 6) % 7
    start = new Date(current.getFullYear(), current.getMonth(), current.getDate() - offset)
  } else if (period === 'month') {
    start = new Date(current.getFullYear(), current.getMonth(), 1)
  } else {
    return []
  }
  const endKey = localDateKey(current)
  const dates = []
  for (let cursor = start; dates.length < 400; cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1)) {
    const key = localDateKey(cursor)
    if (!key || key > endKey) break
    dates.push(key)
  }
  return dates
}

/** Tasks whose prompt timestamp falls inside the selected current period. */
export function tasksForPeriod(tasks, period, now = new Date()) {
  if (period === 'all') {
    return (Array.isArray(tasks) ? tasks : [])
      .slice()
      .sort((a, b) => taskTime(a) - taskTime(b) || String(a?.id ?? '').localeCompare(String(b?.id ?? '')))
  }
  const dates = new Set(periodDates(period, now))
  if (dates.size === 0) return []
  return (Array.isArray(tasks) ? tasks : [])
    .filter((task) => dates.has(localDateKey(taskTime(task))))
    .sort((a, b) => taskTime(a) - taskTime(b) || String(a?.id ?? '').localeCompare(String(b?.id ?? '')))
}

/** Sorted local dates that have at least one task. */
export function activeDateKeys(tasks) {
  return [...new Set((Array.isArray(tasks) ? tasks : [])
    .map((task) => localDateKey(taskTime(task)))
    .filter(Boolean))].sort()
}

function formatTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--:--'
  const date = new Date(value)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return `${localDateKey(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number).toLocaleString('en-US') : '0'
}

function inline(value, max = 240) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

function statusLabel(status) {
  return STATUS_LABELS[status] ?? String(status ?? '未知')
}

function usageSummary(tasks) {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  for (const task of tasks) {
    for (const key of Object.keys(usage)) usage[key] += Number(task?.usage?.[key]) || 0
  }
  return usage
}

function modelSummary(tasks) {
  const models = new Map()
  for (const task of tasks) {
    for (const model of task?.models ?? []) {
      if (!model || !model.provider || !model.model) continue
      const key = `${model.provider}/${model.model}`
      const entry = models.get(key) ?? { key, tokens: 0, calls: 0 }
      entry.tokens += Number(model.usage?.total) || 0
      entry.calls += Number(model.calls) || 0
      models.set(key, entry)
    }
  }
  return [...models.values()].sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key))
}

function statusSummary(tasks) {
  const counts = new Map()
  for (const task of tasks) counts.set(task.status, (counts.get(task.status) ?? 0) + 1)
  const keys = [...STATUS_ORDER.filter((key) => counts.has(key)), ...[...counts.keys()].filter((key) => !STATUS_ORDER.includes(key))]
  return keys.map((key) => `${statusLabel(key)} ${counts.get(key)}`).join('、')
}

function taskModels(task) {
  return (task?.models ?? [])
    .filter((model) => model && model.provider && model.model)
    .map((model) => `${model.provider}/${model.model}`)
}

/**
 * Render one local day's work log as Markdown.
 * @param {Array<any>} tasks prompt tasks.
 * @param {string} date local date (`YYYY-MM-DD`).
 * @param {{now?: Date}} options
 */
export function buildDailyMarkdown(tasks, date, options = {}) {
  const dayTasks = tasksForDate(tasks, date)
  const now = options.now instanceof Date ? options.now : new Date()
  const sessions = new Set(dayTasks.map((task) => task.sessionId).filter(Boolean))
  const usage = usageSummary(dayTasks)
  const models = modelSummary(dayTasks)
  const states = statusSummary(dayTasks)
  const lines = []
  lines.push(`# ${date} 工作记录`)
  lines.push('')
  lines.push(`> 自动生成于 ${formatDateTime(now)}，共 ${dayTasks.length} 个任务。`)
  lines.push('')
  lines.push('## 概览')
  lines.push('')
  lines.push(`- 任务数：${dayTasks.length}`)
  lines.push(`- 会话数：${sessions.size}`)
  lines.push(`- 状态：${states || '-'}`)
  lines.push(`- Tokens：${formatNumber(usage.total)}（输入 ${formatNumber(usage.input)} / 输出 ${formatNumber(usage.output)} / 缓存 ${formatNumber(usage.cacheRead + usage.cacheWrite)}）`)
  lines.push(`- 模型：${models.length > 0 ? models.map((model) => `${model.key}（${formatNumber(model.tokens)} tokens / ${model.calls} 次）`).join('、') : '-'}`)
  lines.push('')
  if (dayTasks.length === 0) {
    lines.push('今天没有记录到任务。')
    return `${lines.join('\n')}\n`
  }
  lines.push('## 任务')
  lines.push('')
  const groups = new Map()
  for (const task of dayTasks) {
    const cwd = task.cwd || '（未知目录）'
    if (!groups.has(cwd)) groups.set(cwd, [])
    groups.get(cwd).push(task)
  }
  for (const [cwd, groupTasks] of groups) {
    lines.push(`### ${cwd}`)
    lines.push('')
    for (const task of groupTasks) {
      const time = formatTime(taskTime(task))
      const title = inline(task.title || task.prompt || '（未命名任务）', 120) || '（未命名任务）'
      lines.push(`#### ${time} · ${title}`)
      lines.push('')
      lines.push(`- 状态：${statusLabel(task.status)}`)
      if (task.sessionId) lines.push(`- 会话：\`${task.sessionId}\``)
      if (task.isSubagent) lines.push('- 来源：子代理任务')
      if (task.prompt) lines.push(`- 任务：${inline(task.prompt, 240)}`)
      if (task.note) lines.push(`- 备注：${inline(task.note, 240)}`)
      if (task.lastAnswer) lines.push(`- 结果：${inline(task.lastAnswer, 240)}`)
      const todo = Array.isArray(task.todo?.items)
        ? task.todo.items
          .filter((item) => item && item.status !== 'completed')
          .slice(0, 5)
          .map((item) => inline(item.content, 80))
          .filter(Boolean)
        : []
      if (todo.length > 0) lines.push(`- 待办：${todo.join('；')}`)
      lines.push(`- Tokens：${formatNumber(task.usage?.total)}`)
      const taskModelNames = taskModels(task)
      if (taskModelNames.length > 0) lines.push(`- 模型：${taskModelNames.join('、')}`)
      lines.push('')
    }
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

/**
 * Render a compact overview for a selected period, used as context for summaries.
 * @param {Array<any>} tasks prompt tasks.
 * @param {'today'|'week'|'month'|'all'} period selected current period.
 * @param {{now?: Date}} options
 */
export function buildPeriodSummaryMarkdown(tasks, period, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const dates = periodDates(period, now, tasks)
  const periodTasks = tasksForPeriod(tasks, period, now)
  const sessions = new Set(periodTasks.map((task) => task.sessionId).filter(Boolean))
  const usage = usageSummary(periodTasks)
  const models = modelSummary(periodTasks)
  const states = statusSummary(periodTasks)
  const range = dates.length > 0
    ? `${dates[0]}${dates.length > 1 ? ` ~ ${dates[dates.length - 1]}` : ''}`
    : ''
  const lines = []
  lines.push(`# ${range ? `${range} ` : ''}工作概览`)
  lines.push('')
  lines.push(`> 周期：${PERIOD_LABELS[period] ?? period}，共 ${periodTasks.length} 个任务。`)
  lines.push('')
  lines.push(`- 任务数：${periodTasks.length}`)
  lines.push(`- 会话数：${sessions.size}`)
  lines.push(`- 状态：${states || '-'}`)
  lines.push(`- Tokens：${formatNumber(usage.total)}（输入 ${formatNumber(usage.input)} / 输出 ${formatNumber(usage.output)} / 缓存 ${formatNumber(usage.cacheRead + usage.cacheWrite)}）`)
  lines.push(`- 模型：${models.length > 0 ? models.map((model) => `${model.key}（${formatNumber(model.tokens)} tokens / ${model.calls} 次）`).join('、') : '-'}`)
  return `${lines.join('\n')}\n`
}

/** Root-relative (`YYYY/MM/YYYY-MM-DD.md`) path inside a daily report root. */
export function dailyReportPath(root, date) {
  return join(root, date.slice(0, 4), date.slice(5, 7), `${date}.md`)
}

/**
 * Write (or update) one daily report file. Returns whether the file changed.
 * @param {string} root directory holding the year/month/day tree.
 * @param {string} date local date (`YYYY-MM-DD`).
 * @param {string} markdown complete file content.
 */
export async function writeDailyMarkdown(root, date, markdown) {
  const path = dailyReportPath(root, date)
  await mkdir(dirname(path), { recursive: true })
  let current = null
  try {
    current = await readFile(path, 'utf8')
  } catch {
    /* new file */
  }
  if (current === markdown) return { path, written: false }
  await writeFile(path, markdown, 'utf8')
  return { path, written: true }
}
