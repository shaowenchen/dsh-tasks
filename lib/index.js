/**
 * dsh-tasks-plugin — host half.
 *
 * Treats every top-level dsh Session as a "task": folds its durable log into
 * status, token usage and model statistics, lets the user attach tags and
 * notes (keyed by session id in the `dsh_tasks_plugin` storage domain), lists
 * Schedule tasks, and exposes everything over the authenticated exact Fetch
 * route `/api/dsh.tasks` plus the model-facing `task_manage` tool.
 *
 * @module dsh-tasks-plugin
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildTask, createSummary, foldEvents, isLegacyModel, normalizeTags, readSessionFile, scanSessionRoot, tokensPerSecond,
} from './core.js'

export const name = 'dsh-tasks-plugin'

/** No hard service requirements: each capability activates when its service exists. */
export const inject = []

const ROUTE = '/api/dsh.tasks'
const DOMAIN_NAME = 'dsh_tasks_plugin'
const DOMAIN_VERSION = 1
const MAX_NOTE_LENGTH = 2000
const SCAN_CONCURRENCY = 3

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

const stringArray = makeSchema(
  (v) => Array.isArray(v) && v.every((item) => typeof item === 'string'),
  'expected string[]',
)

const taskMetaSchema = makeSchema((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'expected an object'
  if (!stringArray.safeParse(value.tags).success) return 'tags must be a string array'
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

function dshSessionRoot() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(home, 'sessions')
}

function isTopLevel(header) {
  if (!header || typeof header !== 'object') return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (header.origin === 'subagent' || header.origin === 'side') return false
  return true
}

/** Local-time start of the current week (Monday) or calendar month, epoch ms. */
export function periodStart(period, now = new Date()) {
  if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const day = (now.getDay() + 6) % 7 // Monday = 0
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - day).getTime()
}

/** Create the task aggregation store (plain closure, not a Cordis service). */
function createStore(ctx) {
  /** @type {Map<string, {rev: string, summary: any, live: boolean}>} */
  const cache = new Map()
  let domain = null
  let lastError = null
  let lastScanAt = 0
  let scanning = null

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
        ctx.logger?.warn?.(`dsh-tasks-plugin: ${lastError}`)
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
    if (!domain) return { tags: [], note: null }
    try {
      const record = domain.table('metas').get(id)
      if (!record) return { tags: [], note: null }
      return { tags: normalizeTags(record.tags), note: typeof record.note === 'string' && record.note ? record.note : null }
    } catch {
      return { tags: [], note: null }
    }
  }

  async function writeMeta(id, patch) {
    if (!domain) throw new Error('task storage is unavailable')
    const table = domain.table('metas')
    const current = table.get(id) ?? { tags: [], note: null }
    const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : normalizeTags(current.tags)
    let note = patch.note !== undefined ? patch.note : (current.note ?? null)
    note = typeof note === 'string' ? note.trim().slice(0, MAX_NOTE_LENGTH) || null : null
    if (tags.length === 0 && !note) {
      if (table.get(id)) await table.delete(id)
      return { tags, note }
    }
    const record = { tags, note, updatedAt: new Date().toISOString() }
    await table.put(id, record)
    return { tags, note }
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

  /** Read every top-level stored session summary. */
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
      for (const snapshot of snapshots) {
        if (!isTopLevel(snapshot.header)) continue
        entries.push({ snapshot })
      }
    } else {
      // No persistence service (unusual composition): fall back to raw scanning.
      const summaries = await scanSessionRoot(dshSessionRoot(), signal ? { signal } : {})
      for (const summary of summaries) {
        if (!isTopLevel({ delegationDepth: summary.delegationDepth, origin: summary.origin })) continue
        entries.push({ summary })
      }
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
        .map(({ summary, live, running }) => {
          const meta = readMeta(String(summary.id))
          const task = buildTask(summary, { tags: meta.tags, live, running })
          task.note = meta.note
          return task
        })
        .filter((task) => task.status !== 'blank')
      // Drop stale cache entries for sessions that no longer exist.
      const present = new Set(tasks.map((task) => task.id))
      for (const id of [...cache.keys()]) if (!present.has(id)) cache.delete(id)
      tasks.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id))
      const scheduled = await collectScheduled()
      const tagSet = new Set()
      for (const task of tasks) for (const tag of task.tags) tagSet.add(tag)
      lastScanAt = Date.now()
      return {
        ok: true,
        generatedAt: lastScanAt,
        tasks,
        scheduled,
        tags: [...tagSet].sort((a, b) => a.localeCompare(b)),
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
        ok: true, generatedAt: Date.now(), tasks: [], scheduled: [], tags: [], stats: aggregateStats([]), error: lastError,
      }
    } finally {
      if (scanning === run) scanning = null
    }
  }

  async function setTags(id, tags) {
    if (typeof id !== 'string' || !id) throw new Error('task id is required')
    return writeMeta(id, { tags: normalizeTags(tags) })
  }

  async function setNote(id, note) {
    if (typeof id !== 'string' || !id) throw new Error('task id is required')
    return writeMeta(id, { note })
  }

  return { snapshot, setTags, setNote, attachDomain }
}

function aggregateStats(tasks) {
  const stats = {
    total: tasks.length,
    byStatus: {},
    running: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 },
    byModel: [],
    byTag: {},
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
      if (isLegacyModel(model.provider, model.model)) continue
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
    for (const tag of task.tags ?? []) {
      const entry = stats.byTag[tag] ?? { sessions: 0, total: 0, running: 0 }
      entry.sessions += 1
      entry.total += task.usage?.total ?? 0
      if (task.status === 'running') entry.running += 1
      stats.byTag[tag] = entry
    }
    if (task.todo) {
      stats.todo.tasksWithTodo += 1
      stats.todo.total += task.todo.total
      stats.todo.completed += task.todo.completed
      stats.todo.inProgress += task.todo.inProgress
      stats.todo.pending += task.todo.pending
    }
    const timestamp = task.updatedAt ?? task.createdAt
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
      'Inspect and organize the user\'s "Tasks" panel (one task per top-level DSH session): list session tasks with status, '
      + 'token usage and model statistics; attach or remove tags; save a short note. '
      + 'Use action "list" to read tasks (optionally filtered by period week|month|all, tag, or status), '
      + '"tag"/"untag" to change tags on a task id, "note" to write a note, "refresh" to rescan session logs.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'tag', 'untag', 'note', 'refresh'],
          description: 'Operation to perform.',
        },
        id: { type: 'string', description: 'Task (session) id, required for tag/untag/note.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags to add or remove for tag/untag.',
        },
        note: { type: 'string', description: 'Note text for note action (empty clears it).' },
        period: {
          type: 'string',
          enum: ['week', 'month', 'all'],
          description: 'Time filter for list: sessions active since Monday, since the 1st of this month, or all.',
        },
        tag: { type: 'string', description: 'Tag filter for list.' },
        status: { type: 'string', description: 'Status filter for list (running, idle, error, cancelled, interrupted).' },
        limit: { type: 'number', description: 'Maximum tasks returned by list (default 30).' },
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
      if (action === 'tag' || action === 'untag') {
        const id = String(input.id ?? '')
        if (!id) throw new Error('id is required')
        const payload = await store.snapshot()
        const task = payload.tasks.find((item) => item.id === id)
        if (!task) throw new Error(`unknown task: ${id}`)
        const incoming = normalizeTags(input.tags)
        const next = action === 'tag'
          ? normalizeTags([...task.tags, ...incoming])
          : task.tags.filter((tag) => !incoming.some((item) => item.toLowerCase() === tag.toLowerCase()))
        const result = await store.setTags(id, next)
        return { id, tags: result.tags }
      }
      if (action === 'note') {
        const id = String(input.id ?? '')
        if (!id) throw new Error('id is required')
        const result = await store.setNote(id, input.note ?? '')
        return { id, note: result.note }
      }
      if (action === 'list') {
        const payload = await store.snapshot()
        let tasks = payload.tasks
        const period = input.period === 'week' || input.period === 'month' ? input.period : 'all'
        if (period !== 'all') {
          const cutoff = periodStart(period)
          tasks = tasks.filter((task) => (task.updatedAt ?? task.createdAt ?? 0) >= cutoff)
        }
        if (typeof input.tag === 'string' && input.tag) {
          const wanted = input.tag.toLowerCase()
          tasks = tasks.filter((task) => task.tags.some((tag) => tag.toLowerCase() === wanted))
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
            updatedAt: task.updatedAt,
            models: task.models.map((m) => `${m.provider}/${m.model}`),
            tokens: task.usage,
            tags: task.tags,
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
      throw new Error(`unknown action: ${action} (expected list, tag, untag, note or refresh)`)
    },
  }
}

// ── Cordis plugin ──

export function apply(ctx) {
  const store = createStore(ctx)

  ctx.inject(['storageDomain'], (scope) => {
    scope.effect(() => store.attachDomain(scope.storageDomain), 'dsh-tasks-plugin: storage domain')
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
          if (op === 'setTags') {
            const value = await store.setTags(String(body.id ?? ''), body.tags)
            const payload = await store.snapshot()
            return jsonResponse({ ...payload, updated: { id: body.id, ...value } })
          }
          if (op === 'setNote') {
            const value = await store.setNote(String(body.id ?? ''), body.note)
            const payload = await store.snapshot()
            return jsonResponse({ ...payload, updated: { id: body.id, ...value } })
          }
          if (op === 'refresh') {
            return jsonResponse(await store.snapshot({ force: true }))
          }
          return jsonResponse({ ok: false, error: `unknown op: ${op}` }, 400)
        } catch (error) {
          return jsonResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400)
        }
      },
    }), 'dsh-tasks-plugin: api route')
  })

  // Model-facing tool; available in every profile that mounts a tool registry.
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register(createTool(store)), 'dsh-tasks-plugin: task_manage tool')
  })
}
