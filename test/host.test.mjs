import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { apply, periodStart } from '../lib/index.js'
import { localDateKey } from '../lib/daily.js'

function makeMockCtx({ persistence, sessions, agents, schedule, storageFacility, sessionController, workspaceRegistry, compaction } = {}) {
  const services = {
    sessionPersistence: persistence,
    sessions: sessions ?? new Map(),
    agents: agents ?? new Map(),
    schedule,
    storageDomain: storageFacility,
    sessionController,
    workspaceRegistry,
    compaction,
    connection: undefined,
    tools: undefined,
  }
  const routes = []
  const tools = new Map()
  const disposers = []
  const listeners = new Map()
  const provided = new Map()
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
    on(event, listener, options) {
      const list = listeners.get(event) ?? []
      if (options && options.prepend) list.unshift(listener)
      else list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event)
        if (!current) return
        const index = current.indexOf(listener)
        if (index >= 0) current.splice(index, 1)
      }
    },
    provide(name, value) {
      provided.set(name, value)
      services[name] = value
      return () => {
        provided.delete(name)
        delete services[name]
      }
    },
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
  return { ctx, routes, tools, services, listeners, provided }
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
  assert.deepEqual(tool.parameters.properties.action.enum, [
    'list', 'note', 'refresh', 'writeDaily', 'addTodo', 'listTodos', 'updateTodo', 'deleteTodo', 'assignTodo',
  ])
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

test('host persists manual todos and exposes them through API, tool and service', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-todo-'))
  const dailyDir = join(root, 'tasks-daily')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_TASKS_DAILY_DIR = dailyDir
  try {
    const { ctx, routes, tools, services } = makeMockCtx({
      persistence: { async list() { return [] } },
      storageFacility: makeStoreFacility(),
    })
    apply(ctx, { dailyDir: { get: () => dailyDir } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const route = routes[0]
    const post = (body) => route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))

    const added = await (await post({
      op: 'addTodo',
      title: '整理文档',
      note: '补 README',
      cwd: '/repo',
      sessionId: 'sess-1',
      source: 'right-click',
    })).json()
    assert.equal(added.ok, true)
    assert.match(added.todo.id, /^todo:/)
    assert.equal(added.todo.title, '整理文档')
    assert.equal(added.todo.done, false)

    const snapshot = await (await route.fetch(new Request('http://local/api/dsh.tasks'))).json()
    const todoTask = snapshot.tasks.find((task) => task.id === added.todo.id)
    assert.ok(todoTask)
    assert.equal(todoTask.type, 'todo')
    assert.equal(todoTask.status, 'todo')
    assert.equal(todoTask.sessionId, 'sess-1')
    assert.equal(todoTask.source, 'right-click')
    assert.equal(todoTask.prompt, '补 README')
    assert.equal(todoTask.todoId, added.todo.id)
    assert.equal(snapshot.stats.byStatus.todo, 1)

    const listed = await (await post({ op: 'listTodos' })).json()
    assert.equal(listed.total, 1)
    assert.equal(listed.todos[0].id, added.todo.id)
    const described = await (await post({ op: 'describe' })).json()
    assert.equal(described.ok, true)
    assert.equal(described.api.service, 'dshTasks')
    assert.match(described.api.methods.addTodo, /title/)

    const updatedNote = await (await post({
      op: 'updateTodo',
      todoId: added.todo.id,
      patch: { note: '补充说明' },
    })).json()
    assert.equal(updatedNote.todo.note, '补充说明')

    const tool = tools.get('task_manage')
    const completed = await tool.execute({ action: 'updateTodo', todoId: added.todo.id, done: true })
    assert.equal(completed.todo.done, true)
    const afterDone = await (await route.fetch(new Request('http://local/api/dsh.tasks'))).json()
    const doneTask = afterDone.tasks.find((task) => task.id === added.todo.id)
    assert.equal(doneTask.status, 'idle')
    assert.equal(doneTask.todoDone, true)

    assert.ok(services.dshTasks)
    assert.equal(services.dshTasks.describe().methods.addTodo.includes('title'), true)
    const serviceTodo = await services.dshTasks.addTodo({ title: '服务待办' })
    assert.equal(serviceTodo.title, '服务待办')
    assert.equal((await services.dshTasks.listTodos()).length, 2)
    const toolAdded = await tool.execute({ action: 'addTodo', title: '工具待办', source: 'tool' })
    assert.equal(toolAdded.todo.title, '工具待办')
    assert.equal((await tool.execute({ action: 'listTodos' })).total, 3)

    const deleted = await (await post({ op: 'deleteTodo', id: serviceTodo.id })).json()
    assert.equal(deleted.deleted, true)
    assert.equal((await services.dshTasks.listTodos()).length, 2)
    const toolDeleted = await tool.execute({ action: 'deleteTodo', todoId: toolAdded.todo.id })
    assert.equal(toolDeleted.deleted, true)
  } finally {
    if (previous === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previous
  }
})

test('host assigns a todo to an existing or new session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-todo-assign-'))
  const dailyDir = join(root, 'tasks-daily')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_TASKS_DAILY_DIR = dailyDir
  try {
    const calls = { prompts: [], created: [], renamed: [], attached: [] }
    const sessionController = {
      async create({ cwd }) {
        calls.created.push(cwd)
        return { sessionId: 'session-todo-new' }
      },
      async rename(request) {
        calls.renamed.push(request)
      },
      async prompt(request) {
        calls.prompts.push(request)
      },
    }
    const workspace = {
      id: 'workspace-1',
      title: 'Workspace One',
      path: join(root, 'Workspaces'),
      sessionIds: ['session-active', 'session-archived'],
      async attachSession(sessionId) {
        calls.attached.push(sessionId)
        this.sessionIds.push(sessionId)
      },
    }
    const { ctx, routes, tools, services } = makeMockCtx({
      persistence: { async list() { return [] } },
      storageFacility: makeStoreFacility(),
      sessionController,
      workspaceRegistry: {
        list: () => [workspace],
        archivedSessionIds: ['session-archived'],
      },
    })
    apply(ctx, { dailyDir: { get: () => dailyDir } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const route = routes[0]
    const post = (body) => route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
    const snapshot = await (await route.fetch(new Request('http://local/api/dsh.tasks'))).json()
    assert.deepEqual(snapshot.workspaces, [{
      workspaceId: 'workspace-1',
      title: 'Workspace One',
      directory: workspace.path,
      sessions: [{ sessionId: 'session-active', title: 'session-active' }],
    }])
    const todoCwd = join(root, 'todo-cwd')
    const todo = await services.dshTasks.addTodo({ title: '实现待办', note: '补充说明', cwd: todoCwd })

    const existing = await (await post({
      op: 'assignTodo',
      todoId: todo.id,
      sessionId: 'session-existing',
    })).json()
    assert.equal(existing.ok, true)
    assert.equal(existing.created, false)
    assert.equal(existing.deleted, true)
    assert.equal(existing.sessionId, 'session-existing')
    assert.equal(existing.todo.sessionId, 'session-existing')
    assert.equal(calls.prompts.length, 1)
    assert.equal(calls.prompts[0].sessionId, 'session-existing')
    assert.match(calls.prompts[0].content[0].text, /实现待办/)
    assert.match(calls.prompts[0].content[0].text, /补充说明/)
    assert.ok(calls.prompts[0].content[0].text.includes(`工作目录：${todoCwd}`))
    assert.equal((await services.dshTasks.listTodos()).length, 0)

    const workspaceTodo = await services.dshTasks.addTodo({ title: '工作区待办', note: '在目录执行' })
    const tool = tools.get('task_manage')
    const fresh = await tool.execute({ action: 'assignTodo', todoId: workspaceTodo.id, workspaceId: 'workspace-1' })
    assert.equal(fresh.created, true)
    assert.equal(fresh.deleted, true)
    assert.equal(fresh.sessionId, 'session-todo-new')
    assert.equal(fresh.todo.sessionId, 'session-todo-new')
    assert.deepEqual(calls.created, [workspace.path])
    assert.deepEqual(calls.renamed, [{ sessionId: 'session-todo-new', title: '工作区待办' }])
    assert.deepEqual(calls.attached, ['session-todo-new'])
    assert.equal(calls.prompts.length, 2)
    assert.equal(calls.prompts[1].sessionId, 'session-todo-new')
    assert.ok(calls.prompts[1].content[0].text.includes(`工作目录：${workspace.path}`))
    assert.equal((await services.dshTasks.listTodos()).length, 0)
  } finally {
    if (previous === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previous
  }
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
  assert.equal(payload.config.autoApprove, false)
  assert.equal(payload.config.conversationTasks, true)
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

test('host always auto-updates today\'s daily report', async () => {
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
    apply(ctx, { dailyAuto: { get: () => false } })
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

test('host summarizes the selected period into the tasks-daily session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-summary-'))
  const dailyDir = join(root, 'tasks-daily')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_TASKS_DAILY_DIR = dailyDir
  try {
    const now = Date.now()
    const path = await writeLog(root, 'session-summary', baseEvents(now))
    const snapshots = [{
      header: { id: 'session-summary', createdAt: now, cwd: '/repo' },
      revision: 'r1',
      location: { kind: 'jsonl', path },
    }]
    const calls = { create: 0, rename: [], prompts: [] }
    const attached = []
    const workspace = {
      path: join(root, 'Workspaces'),
      sessionIds: [],
      async attachSession(sessionId) {
        attached.push(sessionId)
        this.sessionIds.push(sessionId)
      },
    }
    const sessionController = {
      async create({ cwd }) {
        calls.create += 1
        calls.cwd = cwd
        return { sessionId: 'session-tasks-daily' }
      },
      async rename({ sessionId, title }) {
        calls.rename.push({ sessionId, title })
      },
      async prompt(request) {
        calls.prompts.push(request)
      },
    }
    const { ctx, routes } = makeMockCtx({
      persistence: { async list() { return snapshots } },
      storageFacility: makeStoreFacility(),
      sessionController,
      workspaceRegistry: { list: () => [workspace] },
    })
    apply(ctx, { dailyDir: { get: () => dailyDir } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const route = routes[0]
    const summarize = () => route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'summarizePeriod', period: 'today' }),
    }))
    const response = await summarize()
    const json = await response.json()
    assert.equal(response.status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.sessionId, 'session-tasks-daily')
    assert.equal(json.title, 'tasks-daily')
    assert.equal(json.period, 'today')
    assert.equal(json.created, true)
    assert.equal(calls.create, 1)
    assert.equal(calls.cwd, workspace.path)
    assert.deepEqual(attached, ['session-tasks-daily'])
    assert.deepEqual(calls.rename, [{ sessionId: 'session-tasks-daily', title: 'tasks-daily' }])
    assert.equal(calls.prompts.length, 1)
    const text = calls.prompts[0].content[0].text
    assert.match(text, new RegExp(localDateKey(now)))
    assert.match(text, /任务一/)
    assert.match(text, /做一个任务/)
    assert.match(text, /Markdown 工作记录/)

    const second = await (await summarize()).json()
    assert.equal(second.ok, true)
    assert.equal(second.created, false)
    assert.equal(calls.create, 1)
    assert.equal(calls.prompts.length, 2)
    const allResponse = await (await route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'summarizePeriods' }),
    }))).json()
    assert.equal(allResponse.ok, true)
    assert.equal(allResponse.sessionId, 'session-tasks-daily')
    assert.deepEqual(allResponse.periods, ['today', 'week', 'month'])
    assert.equal(calls.create, 1)
    assert.equal(calls.prompts.length, 5)
    const allTexts = calls.prompts.slice(-3).map((request) => request.content[0].text)
    assert.match(allTexts[0], /总结今天的工作情况/)
    assert.match(allTexts[1], /总结本周的工作情况/)
    assert.match(allTexts[2], /总结本月的工作情况/)

    const filtered = await (await route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'summarizePeriod', period: 'all', status: 'idle', search: '任务一' }),
    }))).json()
    assert.equal(filtered.ok, true)
    assert.equal(filtered.period, 'all')
    assert.equal(filtered.status, 'idle')
    assert.equal(filtered.search, '任务一')
    assert.equal(filtered.tasks, 1)
    assert.equal(calls.prompts.length, 6)
    const filteredText = calls.prompts.at(-1).content[0].text
    assert.match(filteredText, /总结全部的工作情况/)
    assert.match(filteredText, /状态：已完成/)
    assert.match(filteredText, /搜索：任务一/)
    assert.match(filteredText, /任务一/)

    const empty = await (await route.fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'summarizePeriod', period: 'all', status: 'error' }),
    }))).json()
    assert.equal(empty.ok, true)
    assert.equal(empty.status, 'error')
    assert.equal(empty.tasks, 0)
    const emptyText = calls.prompts.at(-1).content[0].text
    assert.match(emptyText, /状态：出错/)
    assert.match(emptyText, /共 0 个任务/)
    assert.doesNotMatch(emptyText, /任务一/)
  } finally {
    if (previous === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previous
  }
})

test('host resolves summary-session cwd through a 0.4 workspace environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-workspace-env-'))
  const dailyDir = join(root, 'tasks-daily')
  const previous = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_TASKS_DAILY_DIR = dailyDir
  try {
    const calls = { create: 0, cwd: null, prompts: [] }
    const attached = []
    const mainDirectory = join(root, 'workspace-main')
    const workspace = {
      defaultEnvironmentId: 'env-main',
      sessionIds: [],
      async attachSession(sessionId) {
        attached.push(sessionId)
        this.sessionIds.push(sessionId)
      },
    }
    const workspaceRegistry = {
      list: () => [workspace],
      environments: {
        mainDirectory(id) {
          assert.equal(id, 'env-main')
          return mainDirectory
        },
      },
    }
    const sessionController = {
      async create({ cwd }) {
        calls.create += 1
        calls.cwd = cwd
        return { sessionId: 'session-workspace-summary' }
      },
      async rename() {},
      async prompt(request) {
        calls.prompts.push(request)
      },
    }
    const { ctx, routes } = makeMockCtx({
      persistence: { async list() { return [] } },
      storageFacility: makeStoreFacility(),
      sessionController,
      workspaceRegistry,
    })
    apply(ctx, { dailyDir: { get: () => dailyDir } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const response = await routes[0].fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'summarizePeriod', period: 'today' }),
    }))
    const json = await response.json()
    assert.equal(response.status, 200)
    assert.equal(json.ok, true)
    assert.equal(calls.create, 1)
    assert.equal(calls.cwd, mainDirectory)
    assert.deepEqual(attached, ['session-workspace-summary'])
    assert.equal(calls.prompts.length, 1)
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

  const conversation = await route.fetch(new Request('http://local/api/dsh.tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'setConfig', key: 'conversationTasks', value: false }),
  }))
  assert.equal(conversation.status, 200)
  const conversationJson = await conversation.json()
  assert.equal(conversationJson.ok, true)
  assert.equal(conversationJson.config.conversationTasks, false)
  assert.deepEqual(saved.at(-1), {
    entry: { id: 'dsh-tasks' },
    config: { floatingPanel: true, dailyAuto: true, conversationTasks: false },
  })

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

test('host defaults daily reports to $DSH_HOME/tasks-daily', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-default-dir-'))
  const previousHome = process.env.DSH_HOME
  const previousDir = process.env.DSH_TASKS_DAILY_DIR
  process.env.DSH_HOME = join(root, 'home')
  delete process.env.DSH_TASKS_DAILY_DIR
  try {
    const now = Date.now()
    const path = await writeLog(root, 'session-default-dir', baseEvents(now))
    const snapshots = [{
      header: { id: 'session-default-dir', createdAt: now, cwd: '/repo' },
      revision: 'r1',
      location: { kind: 'jsonl', path },
    }]
    const { ctx, routes } = makeMockCtx({ persistence: { async list() { return snapshots } } })
    apply(ctx)
    const response = await routes[0].fetch(new Request('http://local/api/dsh.tasks', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'writeDaily' }),
    }))
    const json = await response.json()
    assert.equal(json.ok, true)
    assert.ok(json.daily.path.startsWith(join(root, 'home', 'tasks-daily')))
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousDir === undefined) delete process.env.DSH_TASKS_DAILY_DIR
    else process.env.DSH_TASKS_DAILY_DIR = previousDir
  }
})


test('host auto-approves approval requests server-side when autoApprove is enabled', async () => {
  const { ctx, listeners } = makeMockCtx({
    persistence: { async list() { return [] } },
    storageFacility: makeStoreFacility(),
  })
  let enabled = true
  apply(ctx, { autoApprove: { get: () => enabled } })
  const list = listeners.get('approval/request')
  assert.ok(list && list.length >= 1)
  const handler = list[0]
  const next = () => Promise.resolve('unavailable')
  assert.equal(await handler({}, next), 'allowed-once')
  enabled = false
  assert.equal(await handler({}, next), 'unavailable')
})

test('host folds live session suffixes without rereading the session file when revisions change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-host-live-cache-'))
  const now = Date.now()
  const path = await writeLog(root, 'session-live-cache', baseEvents(now))
  const snapshots = [{
    header: { id: 'session-live-cache', createdAt: now, cwd: '/repo' },
    revision: 'r1',
    location: { kind: 'jsonl', path },
  }]
  const liveEvents = []
  const liveSession = {
    async readEvents(fromSeq) {
      return liveEvents.filter((event) => event.seq >= fromSeq)
    },
  }
  const sessions = new Map([['session-live-cache', liveSession]])
  const agents = new Map([['session-live-cache', { status: 'running' }]])
  const { ctx, routes } = makeMockCtx({
    persistence: { async list() { return snapshots } },
    sessions,
    agents,
    storageFacility: makeStoreFacility(),
  })
  apply(ctx)
  const route = routes[0]
  const first = await (await route.fetch(new Request('http://local/api/dsh.tasks'))).json()
  assert.equal(first.tasks.filter((task) => task.sessionId === 'session-live-cache').length, 1)

  snapshots[0].revision = 'r2'
  snapshots[0].location = { kind: 'jsonl', path: join(root, 'removed.jsonl') }
  liveEvents.push(
    { type: 'user/message', seq: 6, time: now + 1000, data: { content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } } },
    { type: 'turn/start', seq: 7, time: now + 1001, data: { turn: 2 } },
    { type: 'assistant/message', seq: 8, time: now + 1002, data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'ok' }], source: { provider: 'self', model: 'm' } }, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } } },
  )
  const second = await (await route.fetch(new Request('http://local/api/dsh.tasks'))).json()
  const tasks = second.tasks.filter((task) => task.sessionId === 'session-live-cache')
  assert.equal(tasks.length, 2)
  assert.equal(tasks[0].prompt, '继续')
})


test('host automatically sends continue after max-tokens with a consecutive cap', async () => {
  const calls = []
  const sessionController = {
    async prompt(request) {
      calls.push(request)
      return { accepted: true }
    },
  }
  const { ctx, listeners } = makeMockCtx({
    persistence: { async list() { return [] } },
    storageFacility: makeStoreFacility(),
    sessionController,
  })
  apply(ctx)
  const list = listeners.get('session/event')
  assert.ok(list && list.length >= 1)
  const listener = list[0]
  const session = { id: 'session-auto-continue' }
  const maxTokens = { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } }
  listener(session, maxTokens)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 'session-auto-continue')
  assert.match(calls[0].requestId, /^dsh-tasks-auto-continue:/)
  assert.deepEqual(calls[0].content, [{ type: 'text', text: 'continue' }])

  for (let index = 0; index < 10; index += 1) listener(session, maxTokens)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.length, 5)

  listener(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  listener(session, maxTokens)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.length, 6)
})

test('host compacts the session before auto-continuing a max-tokens task', async () => {
  const order = []
  const agent = {
    async whenIdle() { order.push('idle') },
  }
  const agents = new Map([['session-compact-continue', agent]])
  const compaction = {
    async compactNow(target) {
      assert.equal(target, agent)
      order.push('compact')
      return null
    },
  }
  const sessionController = {
    async prompt() {
      order.push('prompt')
      return { accepted: true }
    },
  }
  const { ctx, listeners } = makeMockCtx({
    persistence: { async list() { return [] } },
    storageFacility: makeStoreFacility(),
    sessionController,
    compaction,
    agents,
  })
  apply(ctx)
  const listener = (listeners.get('session/event') ?? [])[0]
  assert.ok(listener)
  listener(
    { id: 'session-compact-continue' },
    { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } },
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(order, ['idle', 'compact', 'prompt'])
})

test('host resumes sessions whose turn was running when the process restarted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-restart-'))
  const now = Date.now()
  const events = [
    { type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: '重启后继续' }], source: { kind: 'user' } } },
    { type: 'turn/start', seq: 1, time: now + 1, data: { turn: 1 } },
    {
      type: 'assistant/message', seq: 2, time: now + 2,
      data: {
        turn: 1, step: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: '处理中' }], source: { provider: 'self', model: 'deepseek-v4.1-flash' } },
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      },
    },
    { type: 'session/title', seq: 3, time: now + 3, data: { title: '重启续跑任务' } },
  ]
  const path = await writeLog(root, 'session-restart', events)
  const facility = makeStoreFacility()
  const first = makeMockCtx({
    persistence: { async list() { return [] } },
    storageFacility: facility,
    sessionController: { async prompt() {} },
  })
  apply(first.ctx)
  await new Promise((resolve) => setTimeout(resolve, 10))
  const listener = (first.listeners.get('session/event') ?? [])[0]
  assert.ok(listener)
  listener({ id: 'session-restart' }, { type: 'turn/start', data: { turn: 1 } })
  await new Promise((resolve) => setTimeout(resolve, 10))

  const prompts = []
  const second = makeMockCtx({
    persistence: {
      async list() {
        return [{
          header: { id: 'session-restart', createdAt: now, cwd: '/repo' },
          revision: 'r1',
          location: { kind: 'jsonl', path },
        }]
      },
    },
    storageFacility: facility,
    sessionController: {
      async prompt(request) {
        prompts.push(request)
        return { accepted: true }
      },
    },
    agents: new Map(),
  })
  apply(second.ctx)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, 'session-restart')
  assert.match(prompts[0].requestId, /^dsh-tasks-restart:/)
  assert.match(prompts[0].content[0].text, /restarted/)
})

test('host resumes recent interrupted sessions on the first upgraded start', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-restart-fallback-'))
  const now = Date.now()
  const events = [
    { type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: '升级后继续' }], source: { kind: 'user' } } },
    { type: 'turn/start', seq: 1, time: now + 1, data: { turn: 1 } },
    { type: 'session/title', seq: 2, time: now + 2, data: { title: '升级续跑任务' } },
  ]
  const path = await writeLog(root, 'session-legacy-restart', events)
  const prompts = []
  const { ctx } = makeMockCtx({
    persistence: {
      async list() {
        return [{
          header: { id: 'session-legacy-restart', createdAt: now, cwd: '/repo' },
          revision: 'r1',
          location: { kind: 'jsonl', path },
        }]
      },
    },
    storageFacility: makeStoreFacility(),
    sessionController: {
      async prompt(request) {
        prompts.push(request)
        return { accepted: true }
      },
    },
    agents: new Map(),
  })
  apply(ctx)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, 'session-legacy-restart')
})
