import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  AUTO_CONTINUE_RPC_PREFIX, buildPromptTasks, buildTask, compareTasksByLatestPrompt, createSummary, foldEvent, foldEvents, isBlank,
  readSessionFile, scanSessionRoot, streamTiming, tokensPerSecond, deriveStatus, STATUS,
} from '../lib/core.js'

function sampleEvents() {
  return [
    { type: 'user/message', seq: 0, time: 1000, data: { content: [{ type: 'text', text: '实现一个功能' }], source: { kind: 'user' } } },
    { type: 'user/message', seq: 1, time: 1001, data: { content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }], source: { kind: 'agent-instructions' } } },
    { type: 'request/header', seq: 2, time: 1002, data: { header: { config: { provider: 'self', model: 'deepseek-v4.1-flash' } } } },
    { type: 'turn/start', seq: 3, time: 1003, data: { turn: 1 } },
    { type: 'step/start', seq: 4, time: 1004, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 5, time: 1005, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好的' }], source: { provider: 'self', model: 'deepseek-v4.1-flash' } }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 150, cacheReadTokens: 30 } } },
    { type: 'tool/call', seq: 6, time: 1006, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' } },
    { type: 'step/end', seq: 7, time: 1007, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 8, time: 1008, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '完成' }], source: { provider: 'codeplan', model: 'azure/gpt-6.3-astra' } }, usage: { inputTokens: 200, outputTokens: 50, totalTokens: 260 } } },
    { type: 'todo/write', seq: 9, time: 1009, data: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' }] } },
    { type: 'step/end', seq: 10, time: 1010, data: { turn: 1, step: 2 } },
    { type: 'turn/end', seq: 11, time: 1011, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 12, time: 1012, data: { title: '实现功能', messageSeqs: [0], source: { kind: 'fallback' } } },
  ]
}

test('foldEvents aggregates usage, models, todos and status', () => {
  const summary = createSummary({ id: 's1', cwd: '/tmp/p', createdAt: 900 })
  foldEvents(summary, sampleEvents())
  const task = buildTask(summary, { live: false })
  assert.equal(task.id, 's1')
  assert.equal(task.title, '实现功能')
  assert.equal(task.status, STATUS.IDLE)
  assert.equal(task.calls, 2)
  assert.equal(task.toolCalls, 1)
  assert.equal(task.steps, 2)
  assert.equal(task.turns, 1)
  assert.equal(task.usage.input, 300)
  assert.equal(task.usage.output, 70)
  assert.equal(task.usage.cacheRead, 30)
  assert.equal(task.usage.total, 410)
  assert.equal(task.models.length, 2)
  assert.equal(task.models[0].provider, 'codeplan')
  assert.equal(task.models[1].provider, 'self')
  assert.equal(task.todo.total, 3)
  assert.equal(task.todo.completed, 1)
  assert.equal(task.todo.inProgress, 1)
  assert.equal(task.todo.pending, 1)
  assert.equal(task.prompt, '实现一个功能')
  assert.equal(task.lastAnswer, '完成')
})

test('task prompt projects the latest user message only', () => {
  const summary = createSummary({ id: 'latest-prompt', createdAt: 1 })
  const user = (seq, text) => ({
    type: 'user/message', seq, time: 1000 + seq,
    data: { content: [{ type: 'text', text }], source: { kind: 'user' } },
  })
  foldEvents(summary, [
    user(0, '第一轮用户输入'),
    user(1, '第二条用户输入'),
    user(2, '最新的用户输入'),
    { type: 'user/message', seq: 3, time: 1003, data: { content: [{ type: 'text', text: 'not user' }], source: { kind: 'agent-instructions' } } },
  ])
  const task = buildTask(summary)
  assert.equal(task.prompt, '最新的用户输入')
  assert.equal(summary.firstPrompt, '第一轮用户输入')
  assert.equal(task.latestUserPromptAt, 1002)
})

const userEvent = (seq, text, time = 1000 + seq * 1000) => ({
  type: 'user/message', seq, time,
  data: { content: [{ type: 'text', text }], source: { kind: 'user' } },
})

const turnStart = (seq, turn, time = 1000 + seq * 1000) => ({
  type: 'turn/start', seq, time, data: { turn },
})

const turnEnd = (seq, turn, kind, time = 1000 + seq * 1000) => ({
  type: 'turn/end', seq, time, data: { turn, reason: { kind } },
})

const assistantEvent = (seq, provider, model, total, time = 1000 + seq * 1000) => ({
  type: 'assistant/message', seq, time,
  data: {
    message: { content: [{ type: 'text', text: `answer-${seq}` }], source: { provider, model } },
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: total },
  },
})

function multiPromptEvents() {
  return [
    // Real DSH logs start a turn before the turn's first user/message.
    turnStart(0, 1, 900),
    userEvent(1, '第一轮对话', 1000),
    assistantEvent(2, 'self', 'm1', 10),
    turnEnd(3, 1, 'completed'),

    turnStart(5, 2, 1600),
    { type: 'step/start', seq: 4, time: 1601, data: { turn: 2, step: 1 } },
    userEvent(6, '第二轮对话', 2000),
    assistantEvent(7, 'codeplan', 'azure/gpt-6.3-astra', 20),
    { type: 'tool/call', seq: 8, time: 2001, data: { turn: 2, name: 'bash' } },
    { type: 'step/end', seq: 9, time: 2002, data: { turn: 2, step: 1 } },
    turnEnd(10, 2, 'error'),

    turnStart(11, 3, 2600),
    userEvent(12, '第三轮对话', 3000),
    assistantEvent(13, 'self', 'm2', 30),
  ]
}

test('prompt tasks split one session by user message with per-turn tokens and models', () => {
  const summary = createSummary({ id: 'sess-multi', cwd: '/repo', createdAt: 1 })
  foldEvents(summary, multiPromptEvents())
  const tasks = buildPromptTasks(summary)
  assert.deepEqual(tasks.map((task) => task.id), ['sess-multi:1', 'sess-multi:6', 'sess-multi:12'])
  assert.deepEqual(tasks.map((task) => task.prompt), ['第一轮对话', '第二轮对话', '第三轮对话'])
  assert.deepEqual(tasks.map((task) => task.title), [
    '第一轮对话 · #1', '第二轮对话 · #2', '第三轮对话 · #3',
  ])
  assert.deepEqual(tasks.map((task) => task.status), ['idle', 'error', 'interrupted'])
  assert.deepEqual(tasks.map((task) => task.usage.total), [10, 20, 30])
  assert.deepEqual(tasks.map((task) => task.calls), [1, 1, 1])
  assert.deepEqual(tasks.map((task) => task.models.map((m) => `${m.provider}/${m.model}`)), [
    ['self/m1'], ['codeplan/azure/gpt-6.3-astra'], ['self/m2'],
  ])
  assert.deepEqual(tasks.map((task) => task.latestUserPromptAt), [1000, 2000, 3000])
  assert.equal(tasks[1].toolCalls, 1)
  assert.equal(tasks[0].turns, 1)
  assert.equal(tasks[1].turns, 1)
  assert.equal(tasks[2].turns, 0)
})

test('only the latest prompt is running while earlier prompts keep their own status', () => {
  const summary = createSummary({ id: 'sess-running', createdAt: 1 })
  foldEvents(summary, multiPromptEvents())
  const live = buildPromptTasks(summary, { live: true })
  assert.deepEqual(live.map((task) => task.status), ['idle', 'error', 'running'])
  const running = buildPromptTasks(summary, { running: true })
  assert.deepEqual(running.map((task) => [task.status, task.live]), [
    ['idle', false], ['error', false], ['running', false],
  ])
  const ended = foldEvents(createSummary({ id: 'sess-ends', createdAt: 1 }), [
    userEvent(0, '取消'), turnStart(1, 1), turnEnd(2, 1, 'aborted'),
    userEvent(3, '中断'), turnStart(4, 2), turnEnd(5, 2, 'interrupted'),
  ])
  assert.deepEqual(buildPromptTasks(ended).map((task) => task.status), ['cancelled', 'interrupted'])
})

test('automatic continuation turns without a user prompt stay on the previous prompt', () => {
  const summary = createSummary({ id: 'sess-goal', createdAt: 1 })
  foldEvents(summary, [
    userEvent(0, '继续执行'),
    turnStart(1, 1),
    assistantEvent(2, 'self', 'm1', 5),
    turnEnd(3, 1, 'completed'),
    turnStart(4, 2),
    assistantEvent(5, 'self', 'm1', 7),
    turnEnd(6, 2, 'completed'),
  ])
  const tasks = buildPromptTasks(summary)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].id, 'sess-goal:0')
  assert.equal(tasks[0].usage.total, 12)
  assert.equal(tasks[0].calls, 2)
  assert.equal(tasks[0].turns, 2)
})

test('prompt tasks from the same session sort by prompt time and stable id', () => {
  const summary = createSummary({ id: 'sess-sort', createdAt: 1 })
  foldEvents(summary, multiPromptEvents())
  const sorted = buildPromptTasks(summary).sort(compareTasksByLatestPrompt)
  assert.deepEqual(sorted.map((task) => task.id), ['sess-sort:12', 'sess-sort:6', 'sess-sort:1'])
})

test('subagent delegated prompts become independent subagent tasks', () => {
  const child = createSummary({ id: 'child', createdAt: 1, origin: 'subagent', delegationDepth: 1, parentSession: 'parent' })
  foldEvents(child, [
    { type: 'user/message', seq: 0, time: 500, data: { content: [{ type: 'text', text: 'delegated task' }], source: { kind: 'agent-message' } } },
    turnStart(1, 1, 600),
    assistantEvent(2, 'self', 'm1', 9),
    turnEnd(3, 1, 'completed'),
  ])
  const tasks = buildPromptTasks(child)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].id, 'child:0')
  assert.equal(tasks[0].isSubagent, true)
  assert.equal(tasks[0].parentSession, 'parent')
  assert.equal(tasks[0].prompt, 'delegated task')

  // Main-agent messages from subagents are results, not new user prompts.
  const main = createSummary({ id: 'parent', createdAt: 1 })
  foldEvents(main, [
    userEvent(0, 'main prompt'),
    { type: 'user/message', seq: 1, time: 1500, data: { content: [{ type: 'text', text: 'agent reply' }], source: { kind: 'agent-message' } } },
  ])
  assert.equal(buildPromptTasks(main).length, 1)
})

test('a mid-turn follow-up prompt takes over the open turn with its own tokens', () => {
  const summary = createSummary({ id: 'sess-mid', createdAt: 1 })
  foldEvents(summary, [
    userEvent(0, '第一轮'),
    turnStart(1, 1, 1100),
    assistantEvent(2, 'self', 'm1', 5),
    userEvent(3, '中途追加', 2100),
    assistantEvent(4, 'self', 'm1', 7),
    turnEnd(5, 1, 'completed', 2200),
  ])
  const tasks = buildPromptTasks(summary)
  assert.deepEqual(tasks.map((task) => [task.id, task.usage.total, task.status]), [
    ['sess-mid:0', 5, 'interrupted'],
    ['sess-mid:3', 7, 'idle'],
  ])
})

test('session title prefixes every prompt task and prompt text labels the rest', () => {
  const summary = createSummary({ id: 'sess-title', createdAt: 1 })
  foldEvents(summary, [
    userEvent(0, '写一段文案'),
    turnStart(1, 1, 1100),
    turnEnd(2, 1, 'completed'),
    userEvent(3, '再改一版'),
    turnStart(4, 2, 2100),
    turnEnd(5, 2, 'completed'),
    { type: 'session/title', seq: 6, time: 2200, data: { title: '视频脚本' } },
  ])
  assert.deepEqual(buildPromptTasks(summary).map((task) => task.title), [
    '视频脚本 · #1', '视频脚本 · #2',
  ])
})

test('latest user prompt time drives stable newest-first task order', () => {
  const tasks = [
    { id: 'b-null', latestUserPromptAt: null },
    { id: 'a-null', latestUserPromptAt: null },
    { id: 'older', latestUserPromptAt: 100 },
    { id: 'newer-b', latestUserPromptAt: 300 },
    { id: 'newer-a', latestUserPromptAt: 300 },
  ].sort(compareTasksByLatestPrompt)
  assert.deepEqual(tasks.map((task) => task.id), [
    'newer-a', 'newer-b', 'older', 'a-null', 'b-null',
  ])
})

test('all provider rows, including historical aliases, remain visible', () => {
  const summary = createSummary({ id: 'legacy', createdAt: 1 })
  const message = (seq, provider, model, total) => ({
    type: 'assistant/message', seq, time: 1000 + seq,
    data: {
      message: { content: [{ type: 'text', text: 'ok' }], source: { provider, model } },
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: total },
    },
  })
  foldEvents(summary, [
    message(0, 'kmd', 'deepseek-v4.1-flash', 11),
    message(1, 'ai-kas', 'azure/gpt-6.1-terra', 12),
    message(2, 'codeplan', 'deepseek/deepseek-v4.1-flash', 13),
    message(3, 'self', 'deepseek-v4.1-flash', 20),
    message(4, 'codeplan', 'azure/gpt-6.3-astra', 30),
    message(5, 'future-provider', 'custom-model', 40),
  ])
  const task = buildTask(summary)
  assert.deepEqual(task.models.map((m) => `${m.provider}/${m.model}`), [
    'future-provider/custom-model',
    'codeplan/azure/gpt-6.3-astra',
    'self/deepseek-v4.1-flash',
    'codeplan/deepseek/deepseek-v4.1-flash',
    'ai-kas/azure/gpt-6.1-terra',
    'kmd/deepseek-v4.1-flash',
  ])
  assert.equal(task.models.reduce((sum, m) => sum + m.usage.total, 0), 126)
  assert.equal(task.usage.total, 126, 'conversation token totals remain unchanged')
  assert.equal(summary.models['kmd\u0000deepseek-v4.1-flash'].usage.total, 11,
    'folding and projection retain all provider routes')
})

test('model token speed uses the timed assistant stream and handles missing timing', () => {
  const summary = createSummary({ id: 'speed', createdAt: 1 })
  const message = (seq, model, output, stream) => ({
    type: 'assistant/message', seq, time: 10000 + seq,
    data: {
      message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'self', model } },
      usage: { inputTokens: 10, outputTokens: output, totalTokens: output + 10 },
      ...(stream ? { stream } : {}),
    },
  })
  foldEvents(summary, [
    message(0, 'with-timing', 100, [
      { type: 'chunk', time: 1000, chunk: { type: 'block-start' } },
      { type: 'reasoning-chunks', time0: 1000, dt: [500, 500], texts: ['a', 'b', 'c'] },
      { type: 'chunk', time: 2000, chunk: { type: 'block-end' } },
    ]),
    message(1, 'with-timing', 100, [
      { type: 'text-chunks', time0: 3000, dt: [1000], texts: ['x', 'y'] },
    ]),
    message(2, 'without-timing', 200),
  ])
  const task = buildTask(summary)
  const timed = task.models.find((m) => m.model === 'with-timing')
  assert.equal(timed.generationMs, 2000)
  assert.equal(timed.speedSamples, 2)
  assert.equal(timed.speedOutputTokens, 200)
  assert.equal(timed.tokensPerSecond, 100)
  const untimed = task.models.find((m) => m.model === 'without-timing')
  assert.equal(untimed.generationMs, 0)
  assert.equal(untimed.speedSamples, 0)
  assert.equal(untimed.tokensPerSecond, null)
  assert.equal(streamTiming([{ type: 'text-chunks', time0: 20, dt: [5, 5], texts: ['a', 'b', 'c'] }]), 10)
  assert.equal(streamTiming([]), null)
  assert.equal(streamTiming([{ type: 'chunk', time: 10 }]), null)
  assert.equal(tokensPerSecond(0, 1000), null)
  assert.equal(tokensPerSecond(10, 0), null)
  assert.equal(tokensPerSecond(NaN, 1000), null)
})

test('running and live flags plus error/cancelled/interrupted statuses', () => {
  const s = createSummary({ id: 's2', createdAt: 1 })
  foldEvent(s, { type: 'user/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } })
  foldEvent(s, { type: 'turn/start', seq: 1, time: 2, data: { turn: 1 } })
  assert.equal(deriveStatus(s), STATUS.INTERRUPTED)
  assert.equal(deriveStatus(s, { running: true }), STATUS.RUNNING)
  assert.equal(deriveStatus(s, { live: true }), STATUS.RUNNING)
  foldEvent(s, { type: 'turn/end', seq: 2, time: 3, data: { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } } })
  assert.equal(deriveStatus(s), STATUS.ERROR)
  assert.equal(buildTask(s).error, 'boom')
  foldEvent(s, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'aborted' } } })
  assert.equal(deriveStatus(s), STATUS.CANCELLED)
  foldEvent(s, { type: 'turn/end', seq: 4, time: 5, data: { turn: 1, reason: { kind: 'interrupted' } } })
  assert.equal(deriveStatus(s), STATUS.INTERRUPTED)
  foldEvent(s, { type: 'turn/end', seq: 5, time: 6, data: { turn: 1, reason: { kind: 'max-tokens' } } })
  assert.equal(deriveStatus(s), STATUS.INCOMPLETE)
  assert.equal(buildTask(s).error, null)
  foldEvent(s, { type: 'turn/end', seq: 6, time: 7, data: { turn: 1, reason: { kind: 'blocked' } } })
  assert.equal(deriveStatus(s), STATUS.ERROR)
  assert.equal(buildTask(s).error, 'turn was blocked')
})

test('host auto-continue messages continue the same task', () => {
  const summary = createSummary({ id: 's-auto-continue', createdAt: 1 })
  foldEvents(summary, [
    turnStart(0, 1, 900),
    userEvent(1, '写一个长文', 1000),
    assistantEvent(2, 'self', 'm1', 10),
    turnEnd(3, 1, 'max-tokens', 1100),
  ])
  assert.equal(buildPromptTasks(summary).length, 1)
  assert.equal(buildPromptTasks(summary)[0].status, STATUS.INCOMPLETE)
  foldEvents(summary, [
    turnStart(4, 2, 1200),
    {
      type: 'user/message', seq: 5, time: 1300,
      data: {
        content: [{ type: 'text', text: 'continue' }],
        source: { kind: 'user', rpcId: `${AUTO_CONTINUE_RPC_PREFIX}test` },
      },
    },
    assistantEvent(6, 'self', 'm1', 20, 1400),
    turnEnd(7, 2, 'completed', 1500),
  ])
  const tasks = buildPromptTasks(summary)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].status, STATUS.IDLE)
  assert.equal(tasks[0].prompt, '写一个长文')
  assert.equal(tasks[0].usage.total, 30)
})

test('a pending approval has its own status until it is decided', () => {
  const s = createSummary({ id: 's-approval', createdAt: 1 })
  foldEvents(s, [
    userEvent(0, '需要审批的任务', 1000),
    turnStart(1, 1, 1001),
    { type: 'approval/asked', seq: 2, time: 1002, data: { id: 'a1', toolName: 'bash' } },
  ])
  assert.equal(deriveStatus(s, { running: true }), STATUS.APPROVAL)
  assert.equal(deriveStatus(s, { live: true }), STATUS.APPROVAL)
  assert.equal(deriveStatus(s), STATUS.INTERRUPTED)
  assert.equal(buildPromptTasks(s, { running: true, live: true })[0].status, STATUS.APPROVAL)
  assert.equal(buildPromptTasks(s, { running: true, live: true })[0].live, true)

  // A second concurrent ask keeps the status until every ask is decided.
  foldEvent(s, { type: 'approval/asked', seq: 3, time: 1003, data: { id: 'a2', toolName: 'write' } })
  foldEvent(s, { type: 'approval/decided', seq: 4, time: 1004, data: { id: 'a1', outcome: 'allowed-once' } })
  assert.equal(deriveStatus(s, { running: true }), STATUS.APPROVAL)
  foldEvent(s, { type: 'approval/decided', seq: 5, time: 1005, data: { id: 'a2', outcome: 'rejected' } })
  assert.equal(deriveStatus(s, { running: true }), STATUS.RUNNING)

  // Ending the turn clears any pending ask left in the log.
  foldEvent(s, { type: 'approval/asked', seq: 6, time: 1006, data: { id: 'a3', toolName: 'bash' } })
  assert.equal(deriveStatus(s, { running: true }), STATUS.APPROVAL)
  foldEvent(s, turnEnd(7, 1, 'completed', 1007))
  assert.equal(deriveStatus(s), STATUS.IDLE)
})

test('blank sessions derive blank and are isBlank', () => {
  const s = createSummary({ id: 'blank', createdAt: 5 })
  assert.equal(isBlank(s), true)
  assert.equal(deriveStatus(s), STATUS.BLANK)
})

test('readSessionFile reads compressed and raw jsonl logs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tasks-core-'))
  const header = { type: 'session', version: 4, id: 'session-x', createdAt: 100000, cwd: '/w' }
  const lines = [header, ...sampleEvents()].map((e) => JSON.stringify(e)).join('\n') + '\n'
  const raw = join(dir, 'session.v4.jsonl')
  const zst = join(dir, 'session.zstd.v4.jsonl.zstd')
  await writeFile(raw, lines)
  await writeFile(zst, zstdCompressSync(Buffer.from(lines)))
  const fromRaw = await readSessionFile(raw, null)
  const fromZstd = await readSessionFile(zst, null)
  for (const summary of [fromRaw, fromZstd]) {
    assert.equal(summary.id, 'session-x')
    assert.equal(summary.cwd, '/w')
    assert.equal(summary.title, '实现功能')
    assert.equal(summary.usage.total, 410)
    assert.equal(summary.assistantCalls, 2)
  }
})

test('scanSessionRoot walks project/session directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-scan-'))
  const dir = join(root, '--proj--', 'session-1')
  await mkdir(dir, { recursive: true })
  const events = sampleEvents()
  const text = JSON.stringify({ type: 'session', version: 4, id: 'session-1', createdAt: 123, cwd: '/p' }) + '\n'
    + events.map((e) => JSON.stringify(e)).join('\n') + '\n'
  await writeFile(join(dir, 'session.v4.jsonl'), text)
  const summaries = await scanSessionRoot(root)
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].id, 'session-1')
  assert.equal(summaries[0].assistantCalls, 2)
})
