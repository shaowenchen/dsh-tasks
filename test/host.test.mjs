import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { apply, periodStart } from '../lib/index.js'
import { localDateKey } from '../lib/daily.js'

function makeMockCtx({ persistence, sessions, agents, schedule, storageFacility } = {}) {
  const services = {
    sessionPersistence: persistence,
    sessions: sessions ?? new Map(),
    agents: agents ?? new Map(),
    schedule,
    storageDomain: storageFacility,
    connection: undefined,
    tools: undefined,
  }
  const routes = []
  const tools = new Map()
  const disposers = []
  services.connection = {
    fetch: {
      register(route) {
        routes.push(route)
        return async () => {}
      },
    },
  }
  services.tools = {
    register(tool) {
      tools.set(tool.name, tool)
      return async () => {}
    },
  }
  const ctx = {
    logger: { warn() {}, info() {}, error() {} },
    get(key) { return services[key] },
    inject(deps, callback) {
      const scope = {
        effect(fn, _label) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
          return dispose
        },
        connection: services.connection,
        tools: services.tools,
        storageDomain: services.storageDomain,
      }
      callback(scope)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  return { ctx, routes, tools, services }
}

function makeStoreFacility() {
  const tables = new Map()
  const tableFor = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)
  }
  return {
    async open(spec) {
      return {
        table(name) {
          const t = tableFor(name)
          return {
            get: (key) => t.get(key),
            entries: () => t.entries(),
            put: async (key, value) => {
              spec.tables[name].valueSchema.parse(value)
              t.set(key, value)
            },
            delete: async (key) => t.delete(key),
          }
        },
        close: async () => {},
      }
    },
  }
}

function sessionLines(id, events, extra = {}) {
  const header = { type: 'session', version: 4, id, createdAt: 1700000000000, cwd: '/repo', ...extra }
  return [header, ...events].map((e) => JSON.stringify(e)).join('\n') + '\n'
}

async function writeLog(root, id, events, extra) {
  const dir = join(root, '--repo--', id)
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'session.v4.jsonl.zstd')
  await writeFile(path, zstdCompressSync(Buffer.from(sessionLines(id, events, extra))))
  return path
}

const baseEvents = (now) => [
  { type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: '做一个任务' }], source: { kind: 'user' } } },
  { type: 'turn/start', seq: 1, time: now + 1, data: { turn: 1 } },
  { type: 'assistant/message', seq: 2, time: now + 2, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '完成' }], source: { provider: 'self', model: 'deepseek-v4.1-flash' } }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 130, cacheReadTokens: 10 } } },
  { type: 'step/end', seq: 3, time: now + 3, data: { turn: 1, step: 1 } },
  { type: 'turn/end', seq: 4, time: now + 4, data: { turn: 1, reason: { kind: 'completed' } } },
  { type: 'session/title', seq: 5, time: now + 5, data: { title: '任务一', messageSeqs: [0], source: { kind: 'fallback' } } },
]

test('host plugin serves GET snapshot, notes and tool through /api/dsh.tasks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-'))
  const now = Date.now()
  const p1 = await writeLog(root, 'session-a', baseEvents(now))
  const p2 = await writeLog(root, 'session-b', baseEvents(now - 40 * 86400000))
  const p3 = await writeLog(root, 'session-child', baseEvents(now), { delegationDepth: 1, origin: 'subagent' })
  const snapshots = [
    { header: { id: 'session-a', createdAt: now, cwd: '/repo' }, revision: 'r1', location: { kind: 'jsonl', path: p1 } },
    { header: { id: 'session-b', createdAt: now - 40 * 86400000, cwd: '/repo' }, revision: 'r2', location: { kind: 'jsonl', path: p2 } },
    { header: { id: 'session-child', createdAt: now, cwd: '/repo', delegationDepth: 1, origin: 'subagent' }, revision: 'r3', location: { kind: 'jsonl', path: p3 } },
  ]
  const persistence = { async list() { return snapshots } }
  const schedule = {
    async catalog() {
      return [{ id: 'sched-1', title: '每日巡检', kind: 'cron', expression: '0 9 * * *', timeZone: 'Asia/Shanghai', status: 'active', scheduledAt: new Date(now + 3600000).toISOString(), target: { kind: 'new_once' }, lastDelivery: { deliveredAt: new Date(now).toISOString(), targetSessionId: 'session-a' } }]
    },
  }
  const agents = new Map([['session-a', { status: 'running' }]])
  const { ctx, routes, tools } = makeMockCtx({ persistence, schedule, agents, storageFacility: makeStoreFacility() })
  apply(ctx)
  assert.equal(routes.length, 1)
  const route = routes[0]
  assert.equal(route.path, '/api/dsh.tasks')
  assert.deepEqual(route.methods, ['GET', 'POST'])
  assert.ok(tools.has('task_manage'))

  // GET snapshot: one task per user prompt; subagent sessions become their own tasks.
  const res = await route.fetch(new Request('http://local/api/dsh.tasks'))
  assert.equal(res.status, 200)
  const payload = await res.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.tasks.length, 3)
  assert.equal('tags' in payload, false)
  assert.equal('tags' in payload.tasks[0], false)
  const a = payload.tasks.find((t) => t.id === 'session-a:0')
  const b = payload.tasks.find((t) => t.id === 'session-b:0')
  const child = payload.tasks.find((t) => t.id === 'session-child:0')
  assert.equal(a.status, 'running')
  assert.equal(b.status, 'idle')
  assert.equal(a.usage.total, 130)
  assert.equal(a.models[0].model, 'deepseek-v4.1-flash')
  assert.equal(child.isSubagent, true)
  assert.equal(payload.scheduled.length, 1)
  assert.equal(payload.scheduled[0].title, '每日巡检')
  assert.equal(payload.stats.total, 3)

  // Removed operations are rejected.
  const removedOpRes = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'setTags', id: 'session-b', tags: ['legacy'] }),
  }))
  assert.equal(removedOpRes.status, 400)

  // POST setNote
  const noteRes = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'setNote', id: 'session-a:0', note: '  记得复查  ' }),
  }))
  const noted = await noteRes.json()
  assert.equal(noted.tasks.find((t) => t.id === 'session-a:0').note, '记得复查')

  // Unknown op is 400
  const badRes = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'nope' }),
  }))
  assert.equal(badRes.status, 400)

  // Tool: note/list; retired actions are no longer in the schema.
  const tool = tools.get('task_manage')
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'note', 'refresh', 'writeDaily'])
  assert.equal('tag' in tool.parameters.properties, false)
  assert.equal('tags' in tool.parameters.properties, false)
  const listed = await tool.execute({ action: 'list', period: 'week' })
  assert.equal(listed.total, 2)
  assert.equal(listed.tasks[0].id, 'session-a:0')
  assert.equal('tags' in listed.tasks[0], false)
  await assert.rejects(() => tool.execute({ action: 'tag', id: 'session-a', tags: ['weekly-review'] }), /unknown action/)
  const refreshed = await tool.execute({ action: 'refresh' })
  assert.equal(refreshed.refreshed, true)
})

test('periodStart returns monday and month boundaries', () => {
  const now = new Date(2026, 11, 22, 12, 0, 0) // Tuesday 2026-12-22
  assert.equal(new Date(periodStart('week', now)).getDay(), 1)
  assert.equal(new Date(periodStart('week', now)).getDate(), 21)
  assert.equal(new Date(periodStart('month', now)).getDate(), 1)
})

test('host snapshot sorts tasks by latest user prompt time', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-order-'))
  const now = Date.now()
  const eventSet = (promptTime) => [
    { type: 'user/message', seq: 0, time: promptTime, data: { content: [{ type: 'text', text: 'prompt' }], source: { kind: 'user' } } },
    { type: 'turn/start', seq: 1, time: now + 10000, data: { turn: 1 } },
    { type: 'turn/end', seq: 2, time: now + 20000, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const paths = [
    await writeLog(root, 'session-old', eventSet(now - 10000)),
    await writeLog(root, 'session-new', eventSet(now - 1000)),
  ]
  const snapshots = paths.map((path, i) => ({
    header: { id: i === 0 ? 'session-old' : 'session-new', createdAt: now, cwd: '/repo' },
    revision: `r${i}`, location: { kind: 'jsonl', path },
  })).reverse()
  const { ctx, routes } = makeMockCtx({ persistence: { async list() { return snapshots } }, storageFacility: makeStoreFacility() })
  apply(ctx)
  const payload = await (await routes[0].fetch(new Request('http://local/api/dsh.tasks'))).json()
  assert.deepEqual(payload.tasks.map((task) => task.id), ['session-new:0', 'session-old:0'])
  assert.equal(payload.tasks[0].latestUserPromptAt, now - 1000)
})

test('host splits one session into prompt tasks with per-prompt stats and stable order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-prompts-'))
  const now = Date.now()
  const events = [
    { type: 'turn/start', seq: 0, time: now - 5000, data: { turn: 1 } },
    { type: 'user/message', seq: 1, time: now - 4000, data: { content: [{ type: 'text', text: '第一轮' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: now - 3500, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'self', model: 'm1' } }, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
    { type: 'turn/end', seq: 3, time: now - 3000, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 4, time: now - 2000, data: { turn: 2 } },
    { type: 'user/message', seq: 5, time: now - 1000, data: { content: [{ type: 'text', text: '第二轮' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 6, time: now - 500, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'codeplan', model: 'azure/gpt-6.3-astra' } }, usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 } } },
  ]
  const path = await writeLog(root, 'session-p', events)
  const snapshots = [{ header: { id: 'session-p', createdAt: now - 6000, cwd: '/repo' }, revision: 'r1', location: { kind: 'jsonl', path } }]
  const agents = new Map([['session-p', { status: 'running' }]])
  const sessions = new Map([['session-p', {}]])
  const { ctx, routes } = makeMockCtx({ persistence: { async list() { return snapshots } }, sessions, agents, storageFacility: makeStoreFacility() })
  apply(ctx)
  const route = routes[0]
  const payload = await (await route.fetch(new Request('http://local/api/dsh.tasks'))).json()
  assert.deepEqual(payload.tasks.map((task) => task.id), ['session-p:5', 'session-p:1'])
  assert.deepEqual(payload.tasks.map((task) => task.prompt), ['第二轮', '第一轮'])
  assert.deepEqual(payload.tasks.map((task) => task.status), ['running', 'idle'])
  assert.deepEqual(payload.tasks.map((task) => task.usage.total), [30, 15])
  assert.equal(payload.tasks[0].sessionId, 'session-p')
  assert.equal(payload.tasks[0].promptSeq, 5)
  assert.equal(payload.tasks[0].live, true)
  assert.equal(payload.tasks[1].live, false)
  assert.equal(payload.stats.total, 2)
  assert.equal(payload.stats.usage.total, 45)
  assert.deepEqual(payload.stats.byModel.map((m) => m.model).sort(), ['azure/gpt-6.3-astra', 'm1'])
  const refreshed = await (await route.fetch(new Request('http://local/api/dsh.tasks?refresh=1'))).json()
  assert.deepEqual(refreshed.tasks.map((task) => task.id), ['session-p:5', 'session-p:1'])
})

test('host snapshot and stats keep all provider models, including aliases', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-models-'))
  const now = Date.now()
  const events = (now) => [
    { type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 1, time: now + 1, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'kmd', model: 'deepseek-v4.1-flash' } }, usage: { totalTokens: 10 } } },
    { type: 'assistant/message', seq: 2, time: now + 2, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'ai-kas', model: 'azure/gpt-6.1-terra' } }, usage: { totalTokens: 20 } } },
    { type: 'assistant/message', seq: 3, time: now + 3, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'codeplan', model: 'deepseek/deepseek-v4.1-flash' } }, usage: { totalTokens: 30 } } },
    { type: 'assistant/message', seq: 4, time: now + 4, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'self', model: 'deepseek-v4.1-flash' } }, usage: { totalTokens: 40 } } },
    { type: 'assistant/message', seq: 5, time: now + 5, data: { message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'codeplan', model: 'azure/gpt-6.3-astra' } }, usage: { totalTokens: 50 } } },
  ]
  const p = await writeLog(root, 'session-a', events(now))
  const snapshots = [{ header: { id: 'session-a', createdAt: now, cwd: '/repo' }, revision: 'r1', location: { kind: 'jsonl', path: p } }]
  const persistence = { async list() { return snapshots } }
  const { ctx, routes } = makeMockCtx({ persistence, storageFacility: makeStoreFacility() })
  apply(ctx)
  const res = await routes[0].fetch(new Request('http://local/api/dsh.tasks'))
  const payload = await res.json()
  const task = payload.tasks[0]
  assert.deepEqual(task.models.map((m) => `${m.provider}/${m.model}`), [
    'codeplan/azure/gpt-6.3-astra',
    'self/deepseek-v4.1-flash',
    'codeplan/deepseek/deepseek-v4.1-flash',
    'ai-kas/azure/gpt-6.1-terra',
    'kmd/deepseek-v4.1-flash',
  ])
  assert.equal(task.usage.total, 150)
  assert.equal(payload.stats.byModel.length, 5)
  assert.equal(payload.stats.byModel.reduce((sum, m) => sum + m.usage.total, 0), 150)
  assert.ok(payload.stats.byModel.some((m) => `${m.provider}/${m.model}` === 'kmd/deepseek-v4.1-flash'))
  assert.ok(payload.stats.byModel.some((m) => `${m.provider}/${m.model}` === 'ai-kas/azure/gpt-6.1-terra'))
})

test('host stats aggregate timed model speed and omit unknown timing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-speed-'))
  const now = Date.now()
  const events = [
    { type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
    {
      type: 'assistant/message', seq: 1, time: now + 2000,
      data: {
        message: { content: [{ type: 'text', text: 'a' }], source: { provider: 'self', model: 'deepseek-v4.1-flash' } },
        usage: { inputTokens: 10, outputTokens: 100, totalTokens: 110 },
        stream: [
          { type: 'chunk', time: now + 1000, chunk: { type: 'block-start' } },
          { type: 'text-chunks', time0: now + 1000, dt: [1000], texts: ['a', 'b'] },
        ],
      },
    },
    {
      type: 'assistant/message', seq: 2, time: now + 3000,
      data: {
        message: { content: [{ type: 'text', text: 'b' }], source: { provider: 'codeplan', model: 'azure/gpt-6.3-astra' } },
        usage: { inputTokens: 10, outputTokens: 50, totalTokens: 60 },
      },
    },
  ]
  const path = await writeLog(root, 'session-speed', events)
  const snapshots = [{ header: { id: 'session-speed', createdAt: now, cwd: '/repo' }, revision: 'r1', location: { kind: 'jsonl', path } }]
  const { ctx, routes } = makeMockCtx({ persistence: { async list() { return snapshots } }, storageFacility: makeStoreFacility() })
  apply(ctx)
  const payload = await (await routes[0].fetch(new Request('http://local/api/dsh.tasks'))).json()
  const self = payload.stats.byModel.find((m) => m.provider === 'self')
  const codeplan = payload.stats.byModel.find((m) => m.provider === 'codeplan')
  assert.equal(self.tokensPerSecond, 100)
  assert.equal(self.generationMs, 1000)
  assert.equal(codeplan.tokensPerSecond, null)
  assert.equal(payload.tasks[0].models.find((m) => m.provider === 'self').tokensPerSecond, 100)
  assert.equal(payload.tasks[0].models.find((m) => m.provider === 'codeplan').tokensPerSecond, null)
})

test('host snapshot exposes the live floating panel configuration', async () => {
  let enabled = true
  const { ctx, routes } = makeMockCtx({
    persistence: { async list() { return [] } },
    storageFacility: makeStoreFacility(),
  })
  apply(ctx, { floatingPanel: { get: () => enabled }, floatingHome: { get: () => false } })
  let payload = await (await routes[0].fetch(new Request('http://local/api/dsh.tasks'))).json()
  assert.equal(payload.config.floatingPanel, true)
  assert.equal(payload.config.floatingHome, false)
  assert.equal(payload.config.floatingConversation, true)
  assert.equal(payload.config.floatingPlugins, true)
  assert.equal(payload.config.floatingOther, true)
  assert.equal(payload.config.dailyAuto, true)
  enabled = false
  payload = await (await routes[0].fetch(new Request('http://local/api/dsh.tasks?refresh=1'))).json()
  assert.equal(payload.config.floatingPanel, false)
})

test('host writes daily Markdown reports through the API and tool', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-daily-'))
  const dailyDir = join(root, 'daily')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_TASKS_DAILY_DIR = dailyDir
  try {
    const now = Date.now()
    const path = await writeLog(root, 'session-daily', baseEvents(now))
    const snapshots = [{
      header: { id: 'session-daily', createdAt: now, cwd: '/repo' },
      revision: 'r1',
      location: { kind: 'jsonl', path },
    }]
    const { ctx, routes, tools } = makeMockCtx({
      persistence: { async list() { return snapshots } },
      storageFacility: makeStoreFacility(),
    })
    apply(ctx)
    const route = routes[0]
    const response = await route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'writeDaily' }),
    }))
    assert.equal(response.status, 200)
    const json = await response.json()
    assert.equal(json.ok, true)
    assert.equal(json.daily.tasks, 1)
    assert.equal(json.daily.date, localDateKey(now))
    assert.ok(json.daily.path.startsWith(dailyDir))
    const content = await readFile(json.daily.path, 'utf8')
    assert.match(content, /# \d{4}-\d{2}-\d{2} 工作记录/)
    assert.match(content, /任务一/)
    assert.match(content, /做一个任务/)

    const tool = tools.get('task_manage')
    assert.ok(tool.parameters.properties.action.enum.includes('writeDaily'))
    const toolResult = await tool.execute({ action: 'writeDaily', date: json.daily.date })
    assert.equal(toolResult.ok, true)
    assert.equal(toolResult.tasks, 1)
  } finally {
    if (previous === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previous
  }
})

test('host auto-updates today\'s daily report when dailyAuto is enabled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-daily-auto-'))
  const dailyDir = join(root, 'daily')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_TASKS_DAILY_DIR = dailyDir
  try {
    const now = Date.now()
    const path = await writeLog(root, 'session-daily-auto', baseEvents(now))
    const snapshots = [{
      header: { id: 'session-daily-auto', createdAt: now, cwd: '/repo' },
      revision: 'r1',
      location: { kind: 'jsonl', path },
    }]
    const { ctx, routes } = makeMockCtx({
      persistence: { async list() { return snapshots } },
      storageFacility: makeStoreFacility(),
    })
    apply(ctx, { dailyAuto: { get: () => true } })
    const payload = await (await routes[0].fetch(new Request('http://local/api/dsh.tasks'))).json()
    assert.equal(payload.ok, true)
    const date = localDateKey(now)
    const reportPath = join(dailyDir, date.slice(0, 4), date.slice(5, 7), `${date}.md`)
    const content = await readFile(reportPath, 'utf8')
    assert.match(content, /任务一/)
    assert.match(content, /做一个任务/)
  } finally {
    if (previous === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previous
  }
})

test('host updates boolean plugin configuration through setConfig', async () => {
  const { ctx, routes, services } = makeMockCtx({
    persistence: { async list() { return [] } },
    storageFacility: makeStoreFacility(),
  })
  const saved = []
  ctx.fiber = { entry: { id: 'dsh-tasks' } }
  services.configEditor = {
    async edit(entry, change) {
      saved.push({ entry, config: change({ floatingPanel: true, dailyAuto: true }, {}) })
    },
  }
  apply(ctx, {
    floatingPanel: { get: () => true },
    dailyAuto: { get: () => true },
  })
  const route = routes[0]
  const response = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'setConfig', key: 'floatingPanel', value: false }),
  }))
  assert.equal(response.status, 200)
  const json = await response.json()
  assert.equal(json.ok, true)
  assert.equal(json.config.floatingPanel, false)
  assert.equal(json.config.dailyAuto, true)
  assert.deepEqual(saved, [{ entry: { id: 'dsh-tasks' }, config: { floatingPanel: false, dailyAuto: true } }])

  const badKey = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'setConfig', key: 'nope', value: false }),
  }))
  assert.equal(badKey.status, 400)
  const badValue = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'setConfig', key: 'dailyAuto', value: 'no' }),
  }))
  assert.equal(badValue.status, 400)
})

test('host writes daily reports to the configured dailyDir', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-dailydir-'))
  const dailyDir = join(root, 'configured-reports')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  delete process.env.DSH_TASKS_DAILY_DIR
  try {
    const now = Date.now()
    const path = await writeLog(root, 'session-dir', baseEvents(now))
    const snapshots = [{
      header: { id: 'session-dir', createdAt: now, cwd: '/repo' },
      revision: 'r1',
      location: { kind: 'jsonl', path },
    }]
    const { ctx, routes } = makeMockCtx({
      persistence: { async list() { return snapshots } },
      storageFacility: makeStoreFacility(),
    })
    apply(ctx, { dailyDir: { get: () => dailyDir } })
    const response = await routes[0].fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'writeDaily' }),
    }))
    const json = await response.json()
    assert.equal(json.ok, true)
    assert.ok(json.daily.path.startsWith(dailyDir))
    assert.match(await readFile(json.daily.path, 'utf8'), /任务一/)
  } finally {
    if (previous === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previous
  }
})
