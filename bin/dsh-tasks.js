#!/usr/bin/env node
/**
 * dsh-tasks — standalone CLI for dsh-tasks-plugin.
 *
 * Reads the same session logs and tag/note storage as the host plugin, so it
 * works offline (dsh web does not need to be running):
 *
 *   dsh-tasks list [--period current|week|month|all] [--tag <t>] [--status <s>] [--json]
 *   dsh-tasks show <id> [--json]
 *   dsh-tasks stats [--period <p>] [--tag <t>] [--json]
 *   dsh-tasks tag <id> <tag...>
 *   dsh-tasks untag <id> <tag...>
 *   dsh-tasks note <id> <text...>
 *   dsh-tasks tags
 *
 * Data home: $DSH_HOME (default ~/.dsh). Override the sessions root with
 * $DSH_TASKS_SESSIONS and the storage file with $DSH_TASKS_STORE.
 *
 * @module dsh-tasks-plugin/cli
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  buildTask, normalizeTags, scanSessionRoot,
} from '../lib/core.js'

function dshHome() {
  const env = process.env.DSH_HOME
  return env && env.trim() ? env.trim() : join(homedir(), '.dsh')
}

function sessionsRoot() {
  return process.env.DSH_TASKS_SESSIONS || join(dshHome(), 'sessions')
}

function storePath() {
  return process.env.DSH_TASKS_STORE || join(dshHome(), 'storages', 'dsh_tasks_plugin.json')
}

function loadStore() {
  const path = storePath()
  if (!existsSync(path)) return { unit: { name: 'dsh_tasks_plugin', version: 1 }, global: null, tables: { metas: {} } }
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8'))
    if (!doc.tables || typeof doc.tables !== 'object') doc.tables = {}
    if (!doc.tables.metas || typeof doc.tables.metas !== 'object') doc.tables.metas = {}
    return doc
  } catch {
    return { unit: { name: 'dsh_tasks_plugin', version: 1 }, global: null, tables: { metas: {} } }
  }
}

function saveStore(doc) {
  const path = storePath()
  mkdirSync(dirname(path), { recursive: true })
  doc.unit = { name: 'dsh_tasks_plugin', version: 1 }
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`)
}

function startOfDay(now, offsetDays = 0) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetDays).getTime()
}

function startOfWeek(now) {
  const day = (now.getDay() + 6) % 7
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - day).getTime()
}

function startOfMonth(now) {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
}

function matchesPeriod(task, period, now = new Date()) {
  if (period === 'all' || !period) return true
  const ts = task.updatedAt ?? task.createdAt ?? 0
  if (period === 'current') return task.status === 'running' || ts >= startOfDay(now)
  if (period === 'day' || period === 'today') return ts >= startOfDay(now)
  if (period === 'week') return ts >= startOfWeek(now)
  if (period === 'month') return ts >= startOfMonth(now)
  return true
}

function formatTokens(value) {
  const n = Number(value) || 0
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(n)
}

function formatTime(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '-'
  const d = new Date(ts)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function loadTasks() {
  const summaries = await scanSessionRoot(sessionsRoot())
  const store = loadStore()
  const metas = store.tables.metas
  const tasks = summaries
    .filter((summary) => !(summary.delegationDepth > 0) && summary.origin !== 'subagent' && summary.origin !== 'side')
    .map((summary) => {
      const meta = metas[summary.id] ?? {}
      const task = buildTask(summary, { tags: normalizeTags(meta.tags ?? []) })
      task.note = meta.note ?? null
      return task
    })
    .filter((task) => task.status !== 'blank')
  tasks.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id))
  return tasks
}

function filterTasks(tasks, options) {
  let out = tasks
  if (options.period) out = out.filter((task) => matchesPeriod(task, options.period))
  if (options.tag) {
    const wanted = options.tag.toLowerCase()
    out = out.filter((task) => task.tags.some((tag) => tag.toLowerCase() === wanted))
  }
  if (options.status) out = out.filter((task) => task.status === options.status)
  return out
}

function parseOptions(argv) {
  const options = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--period' || arg === '-p') options.period = argv[++i]
    else if (arg === '--tag' || arg === '-t') options.tag = argv[++i]
    else if (arg === '--status' || arg === '-s') options.status = argv[++i]
    else if (arg === '--limit' || arg === '-n') options.limit = Number(argv[++i])
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg.startsWith('--period=')) options.period = arg.slice(9)
    else if (arg.startsWith('--tag=')) options.tag = arg.slice(6)
    else if (arg.startsWith('--status=')) options.status = arg.slice(9)
    else options._.push(arg)
  }
  return options
}

function usage() {
  process.stdout.write([
    'Usage: dsh-tasks <command> [options]',
    '',
    'Commands:',
    '  list [--period current|week|month|all] [--tag <t>] [--status <s>] [--json] [--limit N]',
    '  show <id> [--json]',
    '  stats [--period <p>] [--tag <t>] [--json]',
    '  tag <id> <tag...>',
    '  untag <id> <tag...>',
    '  note <id> <text...>',
    '  tags',
    '  sessions-root        print the sessions directory in use',
    '',
  ].join('\n'))
}

function printTasks(tasks, options) {
  if (options.json) {
    process.stdout.write(`${JSON.stringify(tasks, null, 2)}\n`)
    return
  }
  if (tasks.length === 0) {
    process.stdout.write('No tasks.\n')
    return
  }
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : tasks.length
  for (const task of tasks.slice(0, limit)) {
    const title = task.title || '(untitled)'
    const tags = task.tags.length ? ` [${task.tags.map((t) => `#${t}`).join(' ')}]` : ''
    const models = task.models.map((m) => `${m.provider}/${m.model}`).join(',')
    process.stdout.write(
      `${task.id}\t${task.status.padEnd(11)}\t${formatTokens(task.usage.total).padStart(7)} tok\t`
      + `${String(task.calls).padStart(4)} calls\t${formatTime(task.updatedAt)}\t${title}${tags}\n`,
    )
    process.stdout.write(
      `\t${' '.repeat(11)}\t${' '.repeat(7)}     \t`
      + `turns=${task.turns} steps=${task.steps} tools=${task.toolCalls} models=${models || '-'}`
      + `${task.todo ? ` todo=${task.todo.completed}/${task.todo.total}` : ''}`
      + `${task.note ? ` note=${JSON.stringify(task.note.slice(0, 60))}` : ''}\n`,
    )
  }
  if (tasks.length > limit) process.stdout.write(`... and ${tasks.length - limit} more\n`)
}

async function main() {
  const argv = process.argv.slice(2)
  const options = parseOptions(argv)
  const command = options._[0] ?? 'list'
  if (options.help || command === 'help') {
    usage()
    return
  }
  if (command === 'sessions-root') {
    process.stdout.write(`${sessionsRoot()}\n`)
    return
  }
  const tasks = await loadTasks()
  if (command === 'list' || command === 'ls') {
    const filtered = filterTasks(tasks, options)
    if (options.json) {
      printTasks(filtered, options)
    } else {
      printTasks(filtered, options)
    }
    return
  }
  if (command === 'show') {
    const id = options._[1]
    const task = tasks.find((item) => item.id === id)
    if (!task) {
      process.stderr.write(`unknown task: ${id}\n`)
      process.exitCode = 1
      return
    }
    process.stdout.write(`${JSON.stringify(task, null, 2)}\n`)
    return
  }
  if (command === 'stats') {
    const filtered = filterTasks(tasks, options)
    const stats = { count: filtered.length, byStatus: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, models: {}, byDay: {} }
    for (const task of filtered) {
      stats.byStatus[task.status] = (stats.byStatus[task.status] ?? 0) + 1
      for (const key of Object.keys(stats.usage)) stats.usage[key] += task.usage[key] ?? 0
      for (const model of task.models) {
        const key = `${model.provider}/${model.model}`
        const entry = stats.models[key] ?? { calls: 0, total: 0 }
        entry.calls += model.calls
        entry.total += model.usage.total ?? 0
        stats.models[key] = entry
      }
      const ts = task.updatedAt ?? task.createdAt
      if (typeof ts === 'number') {
        const day = new Date(ts).toISOString().slice(0, 10)
        const entry = stats.byDay[day] ?? { sessions: 0, total: 0 }
        entry.sessions += 1
        entry.total += task.usage.total ?? 0
        stats.byDay[day] = entry
      }
    }
    if (options.json) {
      process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`)
      return
    }
    process.stdout.write(`tasks: ${stats.count}\n`)
    process.stdout.write(`status: ${JSON.stringify(stats.byStatus)}\n`)
    process.stdout.write(`tokens: total=${formatTokens(stats.usage.total)} input=${formatTokens(stats.usage.input)} output=${formatTokens(stats.usage.output)} cacheRead=${formatTokens(stats.usage.cacheRead)}\n`)
    for (const [key, entry] of Object.entries(stats.models).sort((a, b) => b[1].total - a[1].total)) {
      process.stdout.write(`model ${key}: ${formatTokens(entry.total)} tokens, ${entry.calls} calls\n`)
    }
    return
  }
  if (command === 'tag' || command === 'untag') {
    const id = options._[1]
    const incoming = normalizeTags(options._.slice(2))
    if (!id || incoming.length === 0) {
      process.stderr.write(`usage: dsh-tasks ${command} <id> <tag...>\n`)
      process.exitCode = 1
      return
    }
    const store = loadStore()
    const current = store.tables.metas[id] ?? { tags: [], note: null }
    const currentTags = normalizeTags(current.tags ?? [])
    const nextTags = command === 'tag'
      ? normalizeTags([...currentTags, ...incoming])
      : currentTags.filter((tag) => !incoming.some((item) => item.toLowerCase() === tag.toLowerCase()))
    store.tables.metas[id] = { ...current, tags: nextTags, note: current.note ?? null, updatedAt: new Date().toISOString() }
    saveStore(store)
    process.stdout.write(`${id}: tags ${JSON.stringify(nextTags)}\n`)
    return
  }
  if (command === 'note') {
    const id = options._[1]
    const note = options._.slice(2).join(' ').trim()
    if (!id) {
      process.stderr.write('usage: dsh-tasks note <id> <text...>\n')
      process.exitCode = 1
      return
    }
    const store = loadStore()
    const current = store.tables.metas[id] ?? { tags: [], note: null }
    store.tables.metas[id] = { ...current, tags: normalizeTags(current.tags ?? []), note: note || null, updatedAt: new Date().toISOString() }
    saveStore(store)
    process.stdout.write(`${id}: note ${JSON.stringify(note || null)}\n`)
    return
  }
  if (command === 'tags') {
    const store = loadStore()
    const counts = new Map()
    for (const task of tasks) for (const tag of task.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    for (const tag of Object.keys(store.tables.metas).length ? [...counts.entries()].sort((a, b) => b[1] - a[1]) : []) {
      process.stdout.write(`#${tag[0]} (${tag[1]})\n`)
    }
    return
  }
  process.stderr.write(`unknown command: ${command}\n`)
  usage()
  process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`dsh-tasks: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
