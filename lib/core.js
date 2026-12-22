/**
 * Pure session-summary folding and stored-log reading for dsh-tasks-plugin.
 *
 * No dsh imports: shared by the host plugin (`lib/index.js`), the standalone
 * CLI (`bin/dsh-tasks.js`) and the test suite. A "task" in this plugin is one
 * top-level dsh Session. Status, tokens and models come from the session
 * event log, while tags and notes live in the plugin's
 * storage domain.
 *
 * @module dsh-tasks-plugin/core
 */

import { createReadStream } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createZstdDecompress } from 'node:zlib'

/** Derived task status vocabulary. */
export const STATUS = Object.freeze({
  RUNNING: 'running',
  IDLE: 'idle',
  ERROR: 'error',
  CANCELLED: 'cancelled',
  INTERRUPTED: 'interrupted',
  BLANK: 'blank',
})

export const MAX_TAG_LENGTH = 32
export const MAX_TAGS_PER_TASK = 16

/**
 * Provider names that were renamed or retired in DSH. They may still exist in
 * historical session logs, but their model rows are hidden from current usage.
 */
export const LEGACY_PROVIDER_ALIASES = Object.freeze(['kmd', 'ai-kas'])

/**
 * Obsolete provider/model pairs keyed as `provider\0model`. The retired KSO
 * Codeplan route used `codeplan` with `deepseek/...`; current Codeplan routes
 * use other model namespaces such as `azure/...` and remain visible.
 */
export const OBSOLETE_MODEL_PREFIXES = Object.freeze(['codeplan\u0000deepseek/'])

/**
 * Whether a historical provider/model pair belongs to a retired route.
 * @param {unknown} provider provider name from a session log or task model.
 * @param {unknown} model model name from a session log or task model.
 */
export function isLegacyModel(provider, model) {
  const p = typeof provider === 'string' ? provider.toLowerCase() : ''
  const m = typeof model === 'string' ? model.toLowerCase() : ''
  return LEGACY_PROVIDER_ALIASES.includes(p)
    || OBSOLETE_MODEL_PREFIXES.some((prefix) => `${p}\u0000${m}`.startsWith(prefix))
}

/** Fresh token-usage accumulator. `total` follows the provider total when present. */
export function newUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 }
}

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Accumulate one provider `TokenUsage` report into an aggregate.
 * @param {ReturnType<typeof newUsage>} target aggregate to mutate.
 * @param {unknown} usage provider usage record (`inputTokens`, `outputTokens`, `totalTokens`, ...).
 */
export function addUsage(target, usage) {
  if (!usage || typeof usage !== 'object') return
  const input = finiteNonNegative(usage.inputTokens)
  const output = finiteNonNegative(usage.outputTokens)
  const cacheRead = finiteNonNegative(usage.cacheReadTokens)
  const cacheWrite = finiteNonNegative(usage.cacheWriteTokens)
  const total = typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)
    ? Math.max(0, usage.totalTokens)
    : input + output + cacheRead + cacheWrite
  target.input += input
  target.output += output
  target.cacheRead += cacheRead
  target.cacheWrite += cacheWrite
  target.total += total
}

/** Concatenate the text blocks of a message content array. */
function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** Shorten a string to `max` characters, appending an ellipsis when cut. */
export function clip(value, max) {
  if (typeof value !== 'string') return value
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value
}

/** End timestamp of a packed stream record (`time0` plus cumulative `dt`). */
function packedEndTime(record) {
  if (!Array.isArray(record.dt)) return null
  let time = record.time0
  if (!Number.isFinite(time)) return null
  for (const gap of record.dt) {
    if (!Number.isFinite(gap)) return null
    time += gap
  }
  return Number.isFinite(time) ? time : null
}

/**
 * Generation duration from a persisted DSH assistant stream. The timed stream
 * covers only provider generation (reasoning, text and tool-call chunks), not
 * tool execution between steps. Returns null when reliable timing is absent.
 * @param {unknown} stream durable `assistant/message` stream records.
 * @returns {number|null} duration in milliseconds.
 */
export function streamTiming(stream) {
  if (!Array.isArray(stream) || stream.length === 0) return null
  let first = Infinity
  let last = -Infinity
  for (const record of stream) {
    if (!record || typeof record !== 'object') continue
    const time = Number.isFinite(record.time) ? record.time : packedEndTime(record)
    const start = Number.isFinite(record.time0) ? record.time0 : time
    if (!Number.isFinite(start) || !Number.isFinite(time)) continue
    if (time < start) continue
    first = Math.min(first, start)
    last = Math.max(last, time)
  }
  return Number.isFinite(first) && last > first ? last - first : null
}

/** Output tokens per second, or null when generation time is unknown. */
export function tokensPerSecond(outputTokens, milliseconds) {
  const output = Number(outputTokens)
  const ms = Number(milliseconds)
  if (!Number.isFinite(output) || output <= 0 || !Number.isFinite(ms) || ms <= 0) return null
  return output / (ms / 1000)
}

/**
 * Create the mutable fold state for one session.
 * @param {object} header session header (`id`, `cwd`, `createdAt`, ...).
 */
export function createSummary(header) {
  const h = header && typeof header === 'object' ? header : {}
  return {
    id: typeof h.id === 'string' ? h.id : '',
    cwd: typeof h.cwd === 'string' ? h.cwd : null,
    createdAt: typeof h.createdAt === 'number' ? h.createdAt : null,
    origin: typeof h.origin === 'string' ? h.origin : null,
    delegationDepth: typeof h.delegationDepth === 'number' ? h.delegationDepth : 0,
    title: null,
    firstPrompt: null,
    lastPrompt: null,
    lastAnswer: null,
    humanMessages: 0,
    turnsStarted: 0,
    turns: 0,
    steps: 0,
    toolCalls: 0,
    tools: {},
    assistantCalls: 0,
    usage: newUsage(),
    models: {},
    modelTimings: {},
    modelHint: null,
    todos: null,
    todoUpdatedAt: null,
    openTurn: null,
    lastTurnReason: null,
    lastError: null,
    lastActivityAt: typeof h.createdAt === 'number' ? h.createdAt : null,
    foldedSeq: 0,
  }
}

/**
 * Fold one session event into the summary. Mutates and returns `summary`.
 * @param {ReturnType<typeof createSummary>} summary fold state.
 * @param {any} event durable session event `{ type, seq, time, data }`.
 */
export function foldEvent(summary, event) {
  if (!event || typeof event !== 'object') return summary
  const type = event.type
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const time = typeof event.time === 'number' ? event.time : null
  if (typeof event.seq === 'number' && event.seq + 1 > summary.foldedSeq) summary.foldedSeq = event.seq + 1
  if (time !== null && (summary.lastActivityAt === null || time > summary.lastActivityAt)) summary.lastActivityAt = time

  switch (type) {
    case 'session/title': {
      const title = typeof data.title === 'string' ? data.title.trim() : ''
      if (title) summary.title = title
      break
    }
    case 'user/message': {
      const source = data.source && typeof data.source === 'object' ? data.source : data
      if (source.kind === 'user') {
        const text = textOfContent(data.content)
        if (text) {
          summary.humanMessages += 1
          if (summary.firstPrompt === null) summary.firstPrompt = clip(text, 300)
          summary.lastPrompt = clip(text, 300)
        }
      }
      break
    }
    case 'assistant/message': {
      summary.assistantCalls += 1
      const message = data.message && typeof data.message === 'object' ? data.message : {}
      const source = message.source && typeof message.source === 'object' ? message.source : {}
      const provider = typeof source.provider === 'string' && source.provider
        ? source.provider
        : (summary.modelHint && summary.modelHint.provider) || 'unknown'
      const model = typeof source.model === 'string' && source.model
        ? source.model
        : (summary.modelHint && summary.modelHint.model) || 'unknown'
      const key = `${provider}\u0000${model}`
      let entry = summary.models[key]
      if (!entry) {
        entry = summary.models[key] = { provider, model, calls: 0, usage: newUsage() }
      }
      const timing = streamTiming(data.stream)
      if (timing !== null && (data.usage?.outputTokens ?? 0) > 0) {
        const timingEntry = summary.modelTimings[key] ?? { milliseconds: 0, samples: 0, outputTokens: 0 }
        timingEntry.milliseconds += timing
        timingEntry.samples += 1
        timingEntry.outputTokens += data.usage.outputTokens
        summary.modelTimings[key] = timingEntry
      }
      entry.calls += 1
      addUsage(summary.usage, data.usage)
      addUsage(entry.usage, data.usage)
      summary.usage.calls = summary.assistantCalls
      entry.usage.calls = entry.calls
      const text = textOfContent(message.content)
      if (text) summary.lastAnswer = clip(text, 240)
      break
    }
    case 'request/header': {
      const header = data.header && typeof data.header === 'object' ? data.header : data
      const config = header && header.config && typeof header.config === 'object' ? header.config : null
      if (config && typeof config.provider === 'string' && typeof config.model === 'string') {
        summary.modelHint = { provider: config.provider, model: config.model }
      }
      break
    }
    case 'turn/start': {
      summary.turnsStarted += 1
      summary.openTurn = typeof data.turn === 'number' ? data.turn : 0
      break
    }
    case 'turn/end': {
      summary.turns += 1
      summary.openTurn = null
      const reason = data.reason && typeof data.reason === 'object' ? data.reason : { kind: 'completed' }
      summary.lastTurnReason = reason
      if (reason.kind === 'error') {
        const error = reason.error && typeof reason.error === 'object' ? reason.error : {}
        summary.lastError = typeof error.message === 'string' && error.message
          ? clip(error.message, 300)
          : 'turn failed'
      } else {
        summary.lastError = null
      }
      break
    }
    case 'step/end': {
      summary.steps += 1
      break
    }
    case 'tool/call': {
      summary.toolCalls += 1
      if (typeof data.name === 'string' && data.name) {
        summary.tools[data.name] = (summary.tools[data.name] ?? 0) + 1
      }
      break
    }
    case 'todo/write': {
      const todos = Array.isArray(data.todos) ? data.todos : []
      summary.todos = todos.map((item) => ({
        content: item && typeof item.content === 'string' ? item.content : '',
        status: item && (item.status === 'in_progress' || item.status === 'completed') ? item.status : 'pending',
      }))
      summary.todoUpdatedAt = time
      break
    }
    default:
      break
  }
  return summary
}

/**
 * Fold a sequence of session events. Mutates and returns `summary`.
 * @param {ReturnType<typeof createSummary>} summary fold state.
 * @param {Iterable<any>} events durable session events in seq order.
 */
export function foldEvents(summary, events) {
  if (!events) return summary
  for (const event of events) foldEvent(summary, event)
  return summary
}

/** Whether a session has no human input, no turns and no model output yet. */
export function isBlank(summary) {
  return summary.humanMessages === 0 && summary.turnsStarted === 0 && summary.assistantCalls === 0
}

/**
 * Derive the user-facing task status.
 * @param {ReturnType<typeof createSummary>} summary fold state.
 * @param {{running?: boolean, live?: boolean}} options live agent facts.
 * @returns {string} one of {@link STATUS}.
 */
export function deriveStatus(summary, options = {}) {
  if (options.running === true) return STATUS.RUNNING
  if (options.live === true && summary.openTurn !== null) return STATUS.RUNNING
  if (summary.openTurn !== null) return STATUS.INTERRUPTED
  const kind = summary.lastTurnReason && summary.lastTurnReason.kind
  if (kind === 'error') return STATUS.ERROR
  if (kind === 'aborted') return STATUS.CANCELLED
  if (kind === 'interrupted') return STATUS.INTERRUPTED
  if (isBlank(summary)) return STATUS.BLANK
  return STATUS.IDLE
}

/**
 * Summarize a todo list into counts plus the item list.
 * @param {Array<{content: string, status: string}>} todos
 * @param {number|null|undefined} updatedAt
 */
export function summarizeTodos(todos, updatedAt) {
  let completed = 0
  let inProgress = 0
  let pending = 0
  for (const item of todos) {
    if (item.status === 'completed') completed += 1
    else if (item.status === 'in_progress') inProgress += 1
    else pending += 1
  }
  return {
    total: todos.length,
    completed,
    inProgress,
    pending,
    items: todos.map((item) => ({ content: item.content, status: item.status })),
    updatedAt: typeof updatedAt === 'number' ? updatedAt : null,
  }
}

/**
 * Project a fold summary into the JSON-serializable task record served to the UI.
 * @param {ReturnType<typeof createSummary>} summary fold state.
 * @param {{tags?: string[], live?: boolean, running?: boolean}} options
 */
export function buildTask(summary, options = {}) {
  const tags = Array.isArray(options.tags) ? options.tags.slice() : []
  const status = deriveStatus(summary, { running: options.running, live: options.live })
  const models = Object.values(summary.models)
    .filter((entry) => !isLegacyModel(entry.provider, entry.model))
    .map((entry) => {
      const numberKey = `${entry.provider}\u0000${entry.model}`
      const timing = summary.modelTimings?.[numberKey]
      return {
        provider: entry.provider,
        model: entry.model,
        calls: entry.calls,
        usage: { ...entry.usage },
        generationMs: timing?.milliseconds ?? 0,
        speedSamples: timing?.samples ?? 0,
        speedOutputTokens: timing?.outputTokens ?? 0,
        tokensPerSecond: tokensPerSecond(timing?.outputTokens ?? 0, timing?.milliseconds ?? 0),
      }
    })
    .sort((a, b) => b.usage.total - a.usage.total || b.calls - a.calls || a.model.localeCompare(b.model))
  if (models.length === 0 && summary.modelHint
    && !isLegacyModel(summary.modelHint.provider, summary.modelHint.model)) {
    models.push({
      provider: summary.modelHint.provider,
      model: summary.modelHint.model,
      calls: 0,
      usage: newUsage(),
      generationMs: 0,
      speedSamples: 0,
      speedOutputTokens: 0,
      tokensPerSecond: null,
    })
  }
  const todo = summary.todos ? summarizeTodos(summary.todos, summary.todoUpdatedAt) : null
  return {
    id: summary.id,
    title: summary.title ?? (summary.firstPrompt ? clip(String(summary.firstPrompt).split('\n')[0], 80) : null),
    cwd: summary.cwd,
    createdAt: summary.createdAt,
    updatedAt: summary.lastActivityAt ?? summary.createdAt,
    status,
    live: options.live === true,
    error: summary.lastError,
    turns: summary.turns,
    turnsStarted: summary.turnsStarted,
    steps: summary.steps,
    toolCalls: summary.toolCalls,
    calls: summary.assistantCalls,
    usage: { ...summary.usage },
    models,
    tags,
    todo,
    prompt: summary.firstPrompt ? clip(summary.firstPrompt, 200) : null,
    lastAnswer: summary.lastAnswer ? clip(summary.lastAnswer, 160) : null,
  }
}

/**
 * Normalize one tag: trim, drop a leading `#`, collapse inner whitespace, cap length.
 * @param {unknown} raw user-provided tag.
 * @returns {string|null} normalized tag, or null when empty.
 */
export function normalizeTag(raw) {
  if (typeof raw !== 'string') return null
  let tag = raw.trim().replace(/\s+/g, ' ')
  if (tag.startsWith('#')) tag = tag.slice(1).trim()
  if (!tag) return null
  return tag.slice(0, MAX_TAG_LENGTH).trim()
}

/**
 * Normalize a tag list: drop empties, dedupe case-insensitively, cap the count.
 * @param {unknown} list raw tags.
 * @returns {string[]} normalized tags in first-seen order.
 */
export function normalizeTags(list) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const tag = normalizeTag(raw)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length >= MAX_TAGS_PER_TASK) break
  }
  return out
}

/**
 * Read one stored session log and fold it into a summary. Supports the JSONL
 * physical layouts (`.jsonl` and compressed `.jsonl.zstd`).
 * @param {string} filePath absolute path to the session log file.
 * @param {object|null} header session header; the log's own header line fills gaps.
 * @param {{signal?: AbortSignal}} options
 */
export async function readSessionFile(filePath, header, options = {}) {
  const summary = createSummary(header ?? null)
  const stream = createReadStream(filePath, options.signal ? { signal: options.signal } : undefined)
  const input = filePath.endsWith('.zstd') ? stream.pipe(createZstdDecompress()) : stream
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    let sawHeader = false
    for await (const line of lines) {
      if (!line) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      if (!sawHeader) {
        sawHeader = true
        if (parsed && parsed.type === 'session') {
          if (!summary.id && typeof parsed.id === 'string') summary.id = parsed.id
          if (summary.createdAt === null && typeof parsed.createdAt === 'number') {
            summary.createdAt = parsed.createdAt
            if (summary.lastActivityAt === null) summary.lastActivityAt = parsed.createdAt
          }
          if (!summary.cwd && typeof parsed.cwd === 'string') summary.cwd = parsed.cwd
          if (summary.origin === null && typeof parsed.origin === 'string') summary.origin = parsed.origin
          if (!summary.delegationDepth && typeof parsed.delegationDepth === 'number') {
            summary.delegationDepth = parsed.delegationDepth
          }
          continue
        }
      }
      foldEvent(summary, parsed)
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  return summary
}

/**
 * Read only the physical header line of one stored session log.
 * @param {string} filePath absolute path to the session log file.
 */
export async function readSessionHeader(filePath) {
  const stream = createReadStream(filePath)
  const input = filePath.endsWith('.zstd') ? stream.pipe(createZstdDecompress()) : stream
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!line) continue
      try {
        const parsed = JSON.parse(line)
        if (parsed && parsed.type === 'session') return parsed
      } catch {
        /* not a header line */
      }
      return null
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  return null
}

const GENERATION_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** Pick the numerically highest canonical generation file inside one session dir. */
async function pickGenerationFile(sessionDir) {
  let names = []
  try {
    names = await readdir(sessionDir)
  } catch {
    return null
  }
  let best = null
  let bestVersion = -1
  for (const name of names) {
    const match = GENERATION_RE.exec(name)
    if (!match) continue
    const version = match[1] === undefined ? 0 : Number(match[1])
    if (version > bestVersion) {
      bestVersion = version
      best = join(sessionDir, name)
    }
  }
  return best
}

/**
 * Scan a session root directory (`$DSH_HOME/sessions`) and fold every stored
 * session. Used by the standalone CLI and tests; the host plugin uses the
 * session persistence service instead.
 * @param {string} root sessions root directory.
 * @param {{signal?: AbortSignal}} options
 * @returns {Promise<Array<ReturnType<typeof createSummary>>>}
 */
export async function scanSessionRoot(root, options = {}) {
  const summaries = []
  let projects = []
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return summaries
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectDir = join(root, project.name)
    let sessionDirs = []
    try {
      sessionDirs = await readdir(projectDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of sessionDirs) {
      if (!entry.isDirectory()) continue
      const sessionDir = join(projectDir, entry.name)
      const file = await pickGenerationFile(sessionDir)
      if (!file) continue
      try {
        const header = await readSessionHeader(file)
        const summary = await readSessionFile(file, header, options)
        if (!summary.id) summary.id = entry.name
        summaries.push(summary)
      } catch {
        /* skip unreadable session logs */
      }
    }
  }
  return summaries
}
