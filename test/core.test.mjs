import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  buildTask, compareTasksByLatestPrompt, createSummary, foldEvent, foldEvents, isBlank, isLegacyModel,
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

test('legacy providers are excluded from model rows without changing current providers', () => {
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
  ])
  assert.equal(task.models.reduce((sum, m) => sum + m.usage.total, 0), 90)
  assert.equal(task.usage.total, 126, 'conversation token totals remain unchanged')
  assert.equal(summary.models['kmd\u0000deepseek-v4.1-flash'].usage.total, 11,
    'folding keeps the original data; only the projected model list is filtered')
  assert.equal(isLegacyModel('kmd', 'x'), true)
  assert.equal(isLegacyModel('ai-kas', 'x'), true)
  assert.equal(isLegacyModel('codeplan', 'deepseek/x'), true)
  assert.equal(isLegacyModel('codeplan', 'azure/gpt-6.3-astra'), false)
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
