/**
 * Pure session-summary folding and stored-log reading for dsh-tasks.
 *
 * No dsh imports: shared by the host plugin (`lib/index.js`), the standalone
 * CLI (`bin/dsh-tasks.js`) and the test suite. A "task" in this plugin is one
 * user prompt turn. Status, tokens and models come from the session event
 * log, while notes live in the plugin's storage domain.
 *
 * @module dsh-tasks/core
 */

import { createReadStream } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createZstdDecompress } from 'node:zlib'

/** Derived task status vocabulary. */
export const STATUS = Object.freeze({
  TODO: 'todo',
  RUNNING: 'running',
  APPROVAL: 'approval',
  INCOMPLETE: 'incomplete',
  IDLE: 'idle',
  ERROR: 'error',
  CANCELLED: 'cancelled',
  INTERRUPTED: 'interrupted',
  BLANK: 'blank',
})

/** Request-id prefix identifying a host-generated `continue` prompt. */
export const AUTO_CONTINUE_RPC_PREFIX = 'dsh-tasks-auto-continue:'

/** Whether a user message carries the host's automatic-continue marker. */
export function isAutoContinueSource(source) {
  return Boolean(
    source
    && source.kind === 'user'
    && typeof source.rpcId === 'string'
    && source.rpcId.startsWith(AUTO_CONTINUE_RPC_PREFIX),
  )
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
    parentSession: typeof h.parentSession === 'string' ? h.parentSession : null,
    title: null,
    firstPrompt: null,
    lastPrompt: null,
    latestUserPromptAt: null,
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
    pendingApprovals: [],
    lastTurnReason: null,
    lastError: null,
    lastActivityAt: typeof h.createdAt === 'number' ? h.createdAt : null,
    foldedSeq: 0,
    // One entry per user prompt; sessions without prompts produce no tasks.
    prompts: [],
    // Events after a turn/start wait here until the turn's first user prompt,
    // so a turn that begins before its prompt is not attributed to the prior one.
    pendingTurn: null,
  }
}

function isSubagentSummary(summary) {
  return summary.origin === 'subagent' || summary.origin === 'side' || summary.delegationDepth > 0
}

function isPromptEvent(summary, data) {
  const source = data.source && typeof data.source === 'object' ? data.source : data
  if (source.kind === 'user') return true
  // Subagents receive delegated prompts as agent-message, not user.
  return isSubagentSummary(summary) && source.kind === 'agent-message'
}

function eventPromptSeq(event, summary) {
  if (typeof event.seq === 'number' && Number.isFinite(event.seq)) return event.seq
  if (typeof event.time === 'number' && Number.isFinite(event.time)) return event.time
  return summary.prompts.length + 1
}

function updateActivity(target, time) {
  if (time !== null && (target.lastActivityAt === null || time > target.lastActivityAt)) {
    target.lastActivityAt = time
  }
}

function createPromptState(summary, text, time, promptSeq) {
  const prompt = clip(text, 300)
  return {
    id: summary.id ? `${summary.id}:${promptSeq}` : null,
    sessionId: summary.id || null,
    promptSeq,
    prompt,
    promptFull: text,
    firstPrompt: prompt,
    lastPrompt: prompt,
    latestUserPromptAt: time,
    createdAt: time,
    cwd: summary.cwd,
    origin: summary.origin,
    delegationDepth: summary.delegationDepth,
    parentSession: summary.parentSession,
    title: null,
    humanMessages: 1,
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
    pendingApprovals: [],
    lastTurnReason: null,
    lastError: null,
    lastActivityAt: time,
    lastAnswer: null,
    closed: false,
  }
}

function clonePromptState(prompt) {
  return prompt ? JSON.parse(JSON.stringify(prompt)) : null
}

function replayPromptEvent(prompt, event) {
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const time = typeof event.time === 'number' ? event.time : null
  foldCommonEvent(prompt, event.type, data, time)
  updateActivity(prompt, time)
}

function foldAssistantMessage(target, data) {
  target.assistantCalls += 1
  const message = data.message && typeof data.message === 'object' ? data.message : {}
  const source = message.source && typeof message.source === 'object' ? message.source : {}
  const provider = typeof source.provider === 'string' && source.provider
    ? source.provider
    : (target.modelHint && target.modelHint.provider) || 'unknown'
  const model = typeof source.model === 'string' && source.model
    ? source.model
    : (target.modelHint && target.modelHint.model) || 'unknown'
  const key = `${provider}\u0000${model}`
  let entry = target.models[key]
  if (!entry) {
    entry = target.models[key] = { provider, model, calls: 0, usage: newUsage() }
  }
  const timing = streamTiming(data.stream)
  if (timing !== null && (data.usage?.outputTokens ?? 0) > 0) {
    const timingEntry = target.modelTimings[key] ?? { milliseconds: 0, samples: 0, outputTokens: 0 }
    timingEntry.milliseconds += timing
    timingEntry.samples += 1
    timingEntry.outputTokens += data.usage.outputTokens
    target.modelTimings[key] = timingEntry
  }
  entry.calls += 1
  addUsage(target.usage, data.usage)
  addUsage(entry.usage, data.usage)
  target.usage.calls = target.assistantCalls
  entry.usage.calls = entry.calls
  const text = textOfContent(message.content)
  if (text) target.lastAnswer = clip(text, 240)
}

function foldCommonEvent(target, type, data, time) {
  switch (type) {
    case 'assistant/message':
      foldAssistantMessage(target, data)
      break
    case 'request/header': {
      const header = data.header && typeof data.header === 'object' ? data.header : data
      const config = header && header.config && typeof header.config === 'object' ? header.config : null
      if (config && typeof config.provider === 'string' && typeof config.model === 'string') {
        target.modelHint = { provider: config.provider, model: config.model }
      }
      break
    }
    case 'turn/start':
      target.turnsStarted += 1
      target.openTurn = typeof data.turn === 'number' ? data.turn : 0
      break
    case 'turn/end': {
      target.turns += 1
      target.openTurn = null
      target.pendingApprovals = []
      const reason = data.reason && typeof data.reason === 'object' ? data.reason : { kind: 'completed' }
      target.lastTurnReason = reason
      if (reason.kind === 'error') {
        const error = reason.error && typeof reason.error === 'object' ? reason.error : {}
        target.lastError = typeof error.message === 'string' && error.message
          ? clip(error.message, 300)
          : 'turn failed'
      } else if (reason.kind === 'blocked') {
        target.lastError = 'turn was blocked'
      } else {
        target.lastError = null
      }
      break
    }
    case 'approval/asked': {
      const id = typeof data.id === 'string' ? data.id : null
      if (!Array.isArray(target.pendingApprovals)) target.pendingApprovals = []
      if (id && !target.pendingApprovals.includes(id)) target.pendingApprovals.push(id)
      break
    }
    case 'approval/decided': {
      const id = typeof data.id === 'string' ? data.id : null
      if (!Array.isArray(target.pendingApprovals)) target.pendingApprovals = []
      target.pendingApprovals = id
        ? target.pendingApprovals.filter((pending) => pending !== id)
        : []
      break
    }
    case 'step/end':
      target.steps += 1
      break
    case 'tool/call':
      target.toolCalls += 1
      if (typeof data.name === 'string' && data.name) {
        target.tools[data.name] = (target.tools[data.name] ?? 0) + 1
      }
      break
    case 'todo/write': {
      const todos = Array.isArray(data.todos) ? data.todos : []
      target.todos = todos.map((item) => ({
        content: item && typeof item.content === 'string' ? item.content : '',
        status: item && (item.status === 'in_progress' || item.status === 'completed') ? item.status : 'pending',
      }))
      target.todoUpdatedAt = time
      break
    }
    default:
      break
  }
}

function closeActivePrompt(summary, time) {
  const prompt = summary.prompts[summary.prompts.length - 1]
  if (!prompt || prompt.closed) return
  if (prompt.openTurn !== null) {
    prompt.lastTurnReason = { kind: 'interrupted', reason: { kind: 'superseded' } }
    prompt.openTurn = null
  }
  prompt.pendingApprovals = []
  prompt.closed = true
  prompt.closedAt = time
}

function beginTurn(summary, event, data) {
  // Snapshot the active prompt before this turn's events. If the turn belongs
  // to a new prompt that has not arrived yet, the snapshot is restored and the
  // buffered events are replayed into the new prompt.
  const active = summary.prompts[summary.prompts.length - 1] ?? null
  const time = typeof event.time === 'number' ? event.time : null
  summary.pendingTurn = {
    prompt: active,
    snapshot: clonePromptState(active),
    events: [event],
  }
  summary.openTurn = typeof data.turn === 'number' ? data.turn : 0
  summary.turnsStarted += 1
  if (active) {
    updateActivity(active, time)
    foldCommonEvent(active, 'turn/start', data, time)
  }
}

function assignPendingTurnToPrompt(summary, prompt, time) {
  const pending = summary.pendingTurn
  const hasPromptWork = Boolean(pending.prompt) && pending.events.some((event) => (
    event.type === 'assistant/message'
    || event.type === 'step/end'
    || event.type === 'tool/call'
    || event.type === 'tool/result'
    || event.type === 'todo/write'
  ))
  if (hasPromptWork) {
    // The prior prompt already produced work before this user prompt arrived
    // mid-turn. Keep that work on the prior prompt and interrupt it; the new
    // prompt inherits the still-open turn without replaying earlier events.
    prompt.openTurn = summary.openTurn
    prompt.turnsStarted = summary.openTurn !== null ? 1 : 0
    prompt.modelHint = summary.modelHint
    summary.pendingTurn = null
    return
  }
  if (pending.prompt && pending.snapshot) {
    const index = summary.prompts.lastIndexOf(pending.prompt)
    if (index >= 0) {
      summary.prompts[index] = {
        ...pending.snapshot,
        openTurn: null,
        closed: true,
        closedAt: time,
      }
    }
  }
  prompt.openTurn = summary.openTurn
  prompt.turnsStarted = summary.openTurn !== null ? 1 : 0
  prompt.modelHint = summary.modelHint
  for (const buffered of pending.events) {
    if (buffered.type === 'turn/start') continue
    replayPromptEvent(prompt, buffered)
  }
  summary.pendingTurn = null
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
  updateActivity(summary, time)

  if (type === 'session/title') {
    const title = typeof data.title === 'string' ? data.title.trim() : ''
    if (title) summary.title = title
    return summary
  }

  if (type === 'user/message') {
    if (isPromptEvent(summary, data)) {
      const source = data.source && typeof data.source === 'object' ? data.source : data
      const text = textOfContent(data.content)
      if (text) {
        if (isAutoContinueSource(source)) {
          const active = summary.prompts[summary.prompts.length - 1]
          if (active) {
            // The automatic `continue` belongs to the same task: keep the
            // existing prompt open so the resumed turn completes it.
            summary.pendingTurn = null
            updateActivity(active, time)
            return summary
          }
        }
        summary.humanMessages += 1
        if (summary.firstPrompt === null) summary.firstPrompt = clip(text, 300)
        summary.lastPrompt = clip(text, 300)
        if (time !== null && (summary.latestUserPromptAt === null || time > summary.latestUserPromptAt)) {
          summary.latestUserPromptAt = time
        }
        closeActivePrompt(summary, time)
        summary.pendingApprovals = []
        const prompt = createPromptState(summary, text, time, eventPromptSeq(event, summary))
        summary.prompts.push(prompt)
        // A turn can start before its first user/message event. Carry that
        // in-flight turn (and buffered events) into the new prompt task.
        if (summary.pendingTurn) assignPendingTurnToPrompt(summary, prompt, time)
        else {
          prompt.openTurn = summary.openTurn
          prompt.turnsStarted = summary.openTurn !== null ? 1 : 0
          prompt.modelHint = summary.modelHint
        }
        return summary
      }
    }
    const active = summary.prompts[summary.prompts.length - 1]
    if (active) updateActivity(active, time)
    return summary
  }

  if (type === 'turn/start') {
    beginTurn(summary, event, data)
    const active = summary.prompts[summary.prompts.length - 1]
    if (active) updateActivity(active, time)
    return summary
  }
  if (summary.pendingTurn && type !== 'turn/end') {
    summary.pendingTurn.events.push(event)
  }
  if (type === 'turn/end') summary.pendingTurn = null
  foldCommonEvent(summary, type, data, time)
  const active = summary.prompts[summary.prompts.length - 1]
  if (active) {
    updateActivity(active, time)
    foldCommonEvent(active, type, data, time)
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
  const awaitingApproval = summary.openTurn !== null
    && Array.isArray(summary.pendingApprovals)
    && summary.pendingApprovals.length > 0
  if (options.running === true) return awaitingApproval ? STATUS.APPROVAL : STATUS.RUNNING
  if (options.live === true && summary.openTurn !== null) {
    return awaitingApproval ? STATUS.APPROVAL : STATUS.RUNNING
  }
  if (summary.openTurn !== null) return STATUS.INTERRUPTED
  const kind = summary.lastTurnReason && summary.lastTurnReason.kind
  if (kind === 'error') return STATUS.ERROR
  if (kind === 'blocked') return STATUS.ERROR
  if (kind === 'aborted') return STATUS.CANCELLED
  if (kind === 'interrupted') return STATUS.INTERRUPTED
  if (kind === 'max-tokens') return STATUS.INCOMPLETE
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
 * @param {{live?: boolean, running?: boolean}} options
 */
export function buildTask(summary, options = {}) {
  const status = deriveStatus(summary, { running: options.running, live: options.live })
  const models = Object.values(summary.models)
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
  if (models.length === 0 && summary.modelHint) {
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
    todo,
    prompt: summary.lastPrompt ? clip(summary.lastPrompt, 200) : null,
    latestUserPromptAt: summary.latestUserPromptAt,
    lastAnswer: summary.lastAnswer ? clip(summary.lastAnswer, 160) : null,
  }
}

/**
 * Project one session summary into the prompt-scoped tasks served to the UI,
 * CLI and tool. Each task id is `<sessionId>:<userMessageSeq>`.
 * @param {ReturnType<typeof createSummary>} summary fold state.
 * @param {{live?: boolean, running?: boolean}} options live agent facts for the session.
 */
export function buildPromptTasks(summary, options = {}) {
  if (!summary || !Array.isArray(summary.prompts) || summary.prompts.length === 0) return []
  const sessionId = String(summary.id ?? '')
  const sessionTitle = summary.title ? clip(summary.title, 120) : null
  const lastIndex = summary.prompts.length - 1
  return summary.prompts.map((prompt, index) => {
    const ordinal = index + 1
    const promptText = prompt.promptFull ?? prompt.firstPrompt ?? prompt.prompt ?? null
    const promptSummary = prompt.firstPrompt ?? prompt.prompt ?? null
    const fallbackTitle = promptText ? clip(String(promptText).split('\n')[0], 80) : null
    const title = sessionTitle
      ? (summary.prompts.length > 1 ? `${sessionTitle} · #${ordinal}` : sessionTitle)
      : (fallbackTitle && summary.prompts.length > 1 ? `${fallbackTitle} · #${ordinal}` : fallbackTitle)
    const task = buildTask(prompt, {
      live: options.live === true && index === lastIndex,
      running: options.running === true && index === lastIndex,
    })
    const createdAt = prompt.createdAt ?? prompt.latestUserPromptAt ?? summary.createdAt
    const updatedAt = prompt.lastActivityAt ?? prompt.latestUserPromptAt ?? createdAt
    return {
      ...task,
      id: `${sessionId}:${prompt.promptSeq ?? ordinal}`,
      sessionId,
      promptSeq: prompt.promptSeq ?? ordinal,
      prompt: promptSummary ? clip(String(promptSummary), 200) : null,
      promptFull: promptText ? String(promptText) : null,
      title,
      sessionTitle,
      createdAt,
      updatedAt,
      latestUserPromptAt: prompt.latestUserPromptAt ?? prompt.createdAt,
      isSubagent: isSubagentSummary(summary),
      origin: summary.origin,
      parentSession: summary.parentSession ?? null,
    }
  })
}

/**
 * Stable task order: newest latest-user-prompt first, then session id.
 * Tasks without a user prompt sort after every prompted task.
 * @param {{id?: string, latestUserPromptAt?: number|null}} a
 * @param {{id?: string, latestUserPromptAt?: number|null}} b
 */
export function compareTasksByLatestPrompt(a, b) {
  const at = typeof a?.latestUserPromptAt === 'number' && Number.isFinite(a.latestUserPromptAt)
    ? a.latestUserPromptAt
    : null
  const bt = typeof b?.latestUserPromptAt === 'number' && Number.isFinite(b.latestUserPromptAt)
    ? b.latestUserPromptAt
    : null
  if (at !== null || bt !== null) {
    if (at === null) return 1
    if (bt === null) return -1
    if (at !== bt) return bt - at
  }
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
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
          if (summary.parentSession === null && typeof parsed.parentSession === 'string') {
            summary.parentSession = parsed.parentSession
          }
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
