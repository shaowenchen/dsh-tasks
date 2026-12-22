import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  buildTask, createSummary, foldEvent, foldEvents, isBlank, normalizeTag, normalizeTags,
  readSessionFile, scanSessionRoot, deriveStatus, STATUS,
} from '../lib/core.js'

function sampleEvents() {
  return [
    { type: 'user/message', seq: 0, time: 1000, data: { content: [{ type: 'text', text: '实现一个功能' }], source: { kind: 'user' } } },
    { type: 'user/message', seq: 1, time: 1001, data: { content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }], source: { kind: 'agent-instructions' } } },
    { type: 'request/header', seq: 2, time: 1002, data: { header: { config: { provider: 'kmd', model: 'deepseek-v4.1-flash' } } } },
    { type: 'turn/start', seq: 3, time: 1003, data: { turn: 1 } },
    { type: 'step/start', seq: 4, time: 1004, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 5, time: 1005, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好的' }], source: { provider: 'kmd', model: 'deepseek-v4.1-flash' } }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 150, cacheReadTokens: 30 } } },
    { type: 'tool/call', seq: 6, time: 1006, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' } },
    { type: 'step/end', seq: 7, time: 1007, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 8, time: 1008, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '完成' }], source: { provider: 'codeplan', model: 'deepseek/deepseek-v4.1-flash' } }, usage: { inputTokens: 200, outputTokens: 50, totalTokens: 260 } } },
    { type: 'todo/write', seq: 9, time: 1009, data: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' }] } },
    { type: 'step/end', seq: 10, time: 1010, data: { turn: 1, step: 2 } },
    { type: 'turn/end', seq: 11, time: 1011, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 12, time: 1012, data: { title: '实现功能', messageSeqs: [0], source: { kind: 'fallback' } } },
  ]
}

test('foldEvents aggregates usage, models, todos and status', () => {
  const summary = createSummary({ id: 's1', cwd: '/tmp/p', createdAt: 900 })
  foldEvents(summary, sampleEvents())
  const task = buildTask(summary, { tags: ['work'], live: false })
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
  assert.equal(task.models[1].provider, 'kmd')
  assert.equal(task.todo.total, 3)
  assert.equal(task.todo.completed, 1)
  assert.equal(task.todo.inProgress, 1)
  assert.equal(task.todo.pending, 1)
  assert.deepEqual(task.tags, ['work'])
  assert.equal(task.prompt, '实现一个功能')
  assert.equal(task.lastAnswer, '完成')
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

test('normalizeTag and normalizeTags dedupe and trim', () => {
  assert.equal(normalizeTag('  #Work  '), 'Work')
  assert.equal(normalizeTag(''), null)
  assert.equal(normalizeTag('   '), null)
  assert.deepEqual(normalizeTags([' a ', '#A', 'b', null, '  ', 'b', 'c']), ['a', 'b', 'c'])
  assert.ok(normalizeTag('x'.repeat(100)).length <= 32)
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
