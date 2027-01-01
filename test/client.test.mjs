import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

const require = createRequire(import.meta.url)
// One jsdom document for the whole file, installed before React DOM loads so
// React's event delegation binds to this document once.
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://127.0.0.1:3080/', pretendToBeVisual: true,
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.Event = dom.window.Event
globalThis.MouseEvent = dom.window.MouseEvent
globalThis.KeyboardEvent = dom.window.KeyboardEvent
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = require('react')
const ReactDOMClient = require('react-dom/client')
const act = React.act

const clientSource = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

function setup({ fetchImpl }) {
  globalThis.fetch = fetchImpl
  let registration = null
  dom.window.__ModuleLoader__ = { load(reg) { registration = reg } }
  new Function('window', clientSource)(dom.window)
  assert.ok(registration, 'bundle registers a module factory')
  const exports = registration.factory((spec) => {
    if (spec === 'react') return React
    return require(spec)
  })
  return { registration, plugin: exports }
}

function makeHost({ workspace, uiSession, layout, configForms } = {}) {
  const locales = new Map()
  const registrations = []
  const disposers = []
  const services = {}
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    get(key) {
      if (key === 'uiWorkspace') return workspace
      if (key === 'uiSession') return uiSession
      if (key === 'layout') return layout
      if (key === 'configForms') return configForms
      return undefined
    },
    provide(name, value) {
      services[name] = value
      return () => { delete services[name] }
    },
    uiSession,
    locale: {
      register(ns, dicts) { locales.set(ns, dicts); return () => {} },
      bind(ns) { return (key) => locales.get(ns)?.zh?.[key] ?? key },
      getSnapshot() { return { active: 'zh', revision: 0 } },
    },
    slots: {
      inject(name, callback) { return callback() },
      register(options, component) {
        const record = { options, component, slot: options.name }
        registrations.push(record)
        return () => {
          const index = registrations.indexOf(record)
          if (index >= 0) registrations.splice(index, 1)
        }
      },
    },
  }
  return { ctx, locales, registrations, services, dispose: () => { while (disposers.length) { try { disposers.pop()() } catch {} } } }
}

function payload() {
  const now = Date.now()
  return {
    ok: true,
    generatedAt: now,
    scheduled: [{ id: 's1', title: '每日巡检', kind: 'cron', expression: '0 9 * * *', timeZone: 'Asia/Shanghai', status: 'active', scheduledAt: new Date(now + 3600000).toISOString(), lastDelivery: { deliveredAt: new Date(now).toISOString(), targetSessionId: 'sess-1' } }],
    stats: {},
    error: null,
    tasks: [
      {
        id: 'sess-1:0', sessionId: 'sess-1', promptSeq: 0, title: '实现任务面板', cwd: '/home/u/code', createdAt: now - 3600000, updatedAt: now - 60000, latestUserPromptAt: now - 60000,
        status: 'running', live: true, error: null, turns: 2, turnsStarted: 2, steps: 9, toolCalls: 14, calls: 9,
        usage: { input: 1000, output: 500, cacheRead: 4000, cacheWrite: 0, total: 5500, calls: 9 },
        models: [{ provider: 'self', model: 'deepseek-v4.1-flash', calls: 9, usage: { input: 1000, output: 500, cacheRead: 4000, cacheWrite: 0, total: 5500, calls: 9 } }],
        note: '复查一下', prompt: '做个任务面板', lastAnswer: '完成',
      },
      {
        id: 'sess-2:0', sessionId: 'sess-2', promptSeq: 0, title: '上月的旧任务', cwd: '/home/u/old', createdAt: now - 40 * 86400000, updatedAt: now - 40 * 86400000, latestUserPromptAt: now - 40 * 86400000,
        status: 'idle', live: false, error: null, turns: 1, turnsStarted: 1, steps: 3, toolCalls: 2, calls: 3,
        usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150, calls: 3 },
        models: [{ provider: 'codeplan', model: 'azure/gpt-6.3-astra', calls: 3, usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150, calls: 3 } }],
        note: null, prompt: '旧任务', lastAnswer: '好', todo: null,
      },
      {
        id: 'sess-3:0', sessionId: 'sess-3', promptSeq: 0, title: '出错的任务', cwd: '/home/u/code', createdAt: now - 172800000, updatedAt: now - 172800000, latestUserPromptAt: now - 172800000,
        status: 'error', live: false, error: 'ECONNRESET', turns: 1, turnsStarted: 1, steps: 1, toolCalls: 0, calls: 1,
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15, calls: 1 },
        models: [], note: null, prompt: 'x', lastAnswer: null, todo: null,
      },
    ],
  }
}

function todoTask(overrides = {}) {
  const now = Date.now()
  return {
    id: 'todo:1',
    title: '整理文档',
    cwd: '/repo',
    status: 'todo',
    type: 'todo',
    todoId: 'todo:1',
    todoDone: false,
    createdAt: now,
    updatedAt: now,
    latestUserPromptAt: now,
    live: false,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 },
    models: [],
    calls: 0,
    turns: 0,
    turnsStarted: 0,
    steps: 0,
    toolCalls: 0,
    error: null,
    prompt: '补 README',
    promptFull: '补 README',
    sessionId: 'sess-1',
    source: 'right-click',
    ...overrides,
  }
}

const mounted = []
const hosts = []

test.after(() => { dom.window.close() })

test.afterEach(async () => {
  while (mounted.length > 0) {
    const root = mounted.pop()
    try { await act(async () => root.unmount()) } catch { /* already unmounted */ }
  }
  while (hosts.length > 0) hosts.pop().dispose()
  // Remove any leftover children between tests.
  dom.window.document.body.innerHTML = ''
})

async function renderPanel({ data = payload(), fetchImpl, workspace, uiSession, configForms, layout } = {}) {
  const posts = []
  const state = { data }
  const fetcher = fetchImpl ?? (async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push(body)
      const next = JSON.parse(JSON.stringify(state.data))
      const target = next.tasks.find((t) => t.id === body.id)
      if (body.op === 'setNote' && target) target.note = body.note
      state.data = next
      return { ok: true, status: 200, json: async () => next }
    }
    return { ok: true, status: 200, json: async () => state.data }
  })
  const { plugin } = setup({ fetchImpl: fetcher })
  const host = makeHost({ workspace, uiSession, configForms, layout })
  hosts.push(host)
  plugin.apply(host.ctx)
  assert.ok(host.registrations.some((r) => r.slot === 'sidebar.panellist' && r.options.id === 'tasks'))
  const mainReg = host.registrations.find((r) => r.slot === 'main' && r.options.key === 'tasks')
  assert.ok(mainReg, 'main panel registered with key tasks')
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const root = ReactDOMClient.createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(React.createElement(mainReg.component, {}))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
  return { container, root, posts, state, host }
}

async function renderOverlay({ data = payload(), uiSession, layout, slotProps, fetchImpl, pinned = true, workspace } = {}) {
  const pinKey = 'dsh-tasks.live-panel.pinned'
  if (pinned) dom.window.localStorage.setItem(pinKey, '1')
  else dom.window.localStorage.removeItem(pinKey)
  const state = { data }
  const fetcher = fetchImpl ?? (async (url, init) => {
    if (init && init.method === 'POST') {
      return { ok: true, status: 200, json: async () => state.data }
    }
    return { ok: true, status: 200, json: async () => state.data }
  })
  const { plugin } = setup({ fetchImpl: fetcher })
  const host = makeHost({ uiSession, layout, workspace })
  hosts.push(host)
  plugin.apply(host.ctx)
  const overlayReg = host.registrations.find((r) => r.slot === 'shell.overlay' && r.options.id === 'tasks-live')
  assert.ok(overlayReg, 'live tasks overlay registered in shell.overlay')
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const root = ReactDOMClient.createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(React.createElement(overlayReg.component, {
      usePanelInfo: (select) => select({ activePanelId: null }),
      useSessions: (select) => select({ byId: {} }),
      ...slotProps,
    }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
  if (pinned) dom.window.localStorage.removeItem(pinKey)
  return { container, root, state, component: overlayReg.component }
}

async function renderSessionView({ data = payload(), sessionId = 'sess-1' } = {}) {
  const state = { data }
  const fetcher = async (url, init) => {
    if (init && init.method === 'POST') {
      return { ok: true, status: 200, json: async () => state.data }
    }
    return { ok: true, status: 200, json: async () => state.data }
  }
  const { plugin } = setup({ fetchImpl: fetcher })
  const host = makeHost()
  hosts.push(host)
  plugin.apply(host.ctx)
  const viewReg = host.registrations.find((r) => r.slot === 'conversation.view' && r.options.id === 'tasks')
  assert.ok(viewReg, 'conversation tasks view registered')
  assert.equal(viewReg.options.label(), '任务')
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const root = ReactDOMClient.createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(React.createElement(viewReg.component, { sessionId }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
  return { container, root, state }
}

function overlayPageProps({ panelId = null, hasSession = false } = {}) {
  return {
    usePanelInfo: (select) => select({ activePanelId: panelId }),
    useSessions: (select) => select({
      byId: hasSession ? { 'session-current': { retainedBy: { mainView: 1 } } } : {},
    }),
  }
}

function click(el) {
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

test('client bundle registers sidebar entry and main panel with locale dictionaries', () => {
  const { plugin, registration } = setup({ fetchImpl: async () => ({ ok: true, json: async () => payload() }) })
  assert.equal(registration.id, 'dsh-tasks')
  assert.equal(plugin.name, 'dsh-tasks')
    assert.deepEqual(plugin.inject, ['slots', 'locale', 'uiSession'])
  const host = makeHost()
  plugin.apply(host.ctx)
  const dicts = host.locales.get('dshTasks')
  assert.ok(dicts.zh && dicts.en)
  assert.equal(Object.keys(dicts.zh).length, Object.keys(dicts.en).length)
  assert.ok(dicts.zh['panel.subtitleEmpty'] && dicts.en['panel.subtitleEmpty'])
  assert.ok(dicts.zh['delta.tasks'] && dicts.en['delta.tasks'])
  assert.ok(dicts.zh['delta.tokens'] && dicts.en['delta.tokens'])
  assert.ok(dicts.zh['models.liveSpeedTitle'] && dicts.en['models.liveSpeedTitle'])
  assert.ok(dicts.zh['models.taskLiveSpeedTitle'] && dicts.en['models.taskLiveSpeedTitle'])
  const clickableKeys = [
    'panel.retry',
    'approval.reject', 'approval.allow',
    'task.openAction', 'task.todoDone', 'task.todoReopen', 'task.todoDelete',
    'todo.assign', 'todo.newSession', 'todo.back',
    'answer.open', 'live.collapse', 'live.expand', 'config.save',
    'scheduled.hide', 'scheduled.show',
    'summary.button', 'summary.working',
    'period.today', 'period.weekShort', 'period.monthShort', 'period.all',
    'status.allShort', 'status.incompleteShort', 'status.total',
    'chart.metric.tasks', 'chart.metric.tokens', 'chart.metric.duration', 'chart.metric.calls',
  ]
  for (const key of clickableKeys) {
    const en = dicts.en[key]
    assert.ok(en, `missing en label for ${key}`)
    assert.equal(en.trim().split(/\s+/).length, 1, `en clickable label must be one word: ${key}=${en}`)
    const zh = dicts.zh[key]
    assert.ok(zh, `missing zh label for ${key}`)
    if (/[\u4e00-\u9fff]/.test(zh)) {
      const chars = zh.replace(/…/g, '').replace(/\s+/g, '')
      assert.ok(chars.length >= 2 && chars.length <= 4, `zh clickable label must be 2-4 chars: ${key}=${zh}`)
    }
  }
  const sidebar = host.registrations.find((r) => r.slot === 'sidebar.panellist')
  assert.equal(sidebar.options.id, 'tasks')
  assert.equal(sidebar.options.label(), '任务')
  const icon = sidebar.component({ size: 16, active: false })
  assert.equal(typeof icon.type, 'function')
  const rendered = icon.type({ size: 18 })
  assert.equal(rendered.props.size, 18)
  const svg = rendered.type({ size: 18 })
  assert.equal(svg.props.width, 18)
})

test('panel shows today’s tasks with status, tokens and models', async () => {
  const { container } = await renderPanel()
  const text = container.textContent
  assert.match(text, /任务/)
  assert.match(text, /实现任务面板/)
  assert.match(text, /运行中/)
  assert.match(text, /self\/deepseek-v4\.1-flash/)
  assert.match(text, /5\.5K/)
  assert.doesNotMatch(text, /上月的旧任务/)
  assert.match(text, /每日巡检/)
  assert.match(text, /空闲 5 秒/)
  const overview = container.querySelector('.dskt-overview')
  const panels = [...overview.children]
  assert.equal(panels.length, 3)
  assert.ok(panels[0].classList.contains('dskt-taskspanel'))
  assert.ok(panels[1].classList.contains('dskt-tokenpanel'))
  assert.ok(panels[2].classList.contains('dskt-modelpanel'))
  assert.equal(container.querySelectorAll('.dskt-overview .dskt-stat-icon').length, 3)
  assert.ok(panels[2].querySelector('.dskt-modelpanel-actions .dskt-stat-icon svg'))
  const tokens = panels[1].textContent
  assert.match(tokens, /Tokens/)
  assert.match(tokens, /输入/)
  assert.match(tokens, /输出/)
  assert.match(tokens, /Cached/)
  assert.match(tokens, /缓存占比/)
})

test('header shows only the title, without quote or task-count lead', async () => {
  const { container } = await renderPanel()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(container.querySelector('.dskt-header .dskt-title').textContent, '任务')
  assert.equal(container.querySelector('.dskt-header .dskt-sub'), null)
  assert.equal(container.querySelector('.dskt-header .dskt-quote'), null)
})

test('overview total task and token deltas appear for changed poll snapshots and expire', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  const { container, state } = await renderPanel({ data })
  assert.equal(container.querySelectorAll('.dskt-delta').length, 0)
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const next = structuredClone(state.data)
  next.generatedAt += 1000
  next.tasks[0].usage.input += 200
  next.tasks[0].usage.output += 300
  next.tasks[0].usage.cacheRead += 500
  next.tasks[0].usage.total += 1000
  next.tasks[0].models[0].usage.input += 200
  next.tasks[0].models[0].usage.output += 300
  next.tasks[0].models[0].usage.cacheRead += 500
  next.tasks[0].models[0].usage.total += 1000
  const extra = structuredClone(next.tasks[0])
  extra.id = 'sess-1:1'
  extra.promptSeq = 1
  extra.title = '新增任务'
  extra.prompt = '新任务 prompt'
  extra.promptFull = '新任务 prompt'
  extra.latestUserPromptAt = Date.now()
  extra.updatedAt = extra.latestUserPromptAt
  extra.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 }
  extra.calls = 0
  extra.models = [{
    provider: 'codeplan', model: 'azure/gpt-6.3-astra', calls: 1,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 1 },
  }]
  next.tasks.push(extra)
  state.data = next
  await act(async () => poll())
  const deltas = (selector) => [...container.querySelectorAll(selector)].map((el) => el.textContent)
  assert.equal(deltas('.dskt-sub .dskt-delta').length, 0)
  assert.equal(deltas('.dskt-taskspanel .dskt-delta').length, 1)
  assert.deepEqual(deltas('.dskt-taskspanel .dskt-stat-value .dskt-delta'), ['+1 任务'])
  assert.equal(deltas('.dskt-task .dskt-delta').length, 0)
  assert.deepEqual(deltas('.dskt-tokenpanel .dskt-delta'), ['+1.0K tokens'])
  assert.equal(deltas('.dskt-modelpanel .dskt-delta').length, 0)
  assert.equal(container.querySelectorAll('.dskt-overview .dskt-delta').length, 2)
  const tokenDelta = container.querySelector('.dskt-tokenpanel .dskt-delta')
  assert.equal(tokenDelta.getAttribute('title'), '+1,000 tokens')
  const tokenValue = container.querySelector('.dskt-tokenpanel .dskt-stat-value')
  assert.match(tokenValue.textContent, /6\.5K/)
  assert.ok(tokenValue.querySelector('[title="6,500 tokens"]'))
  assert.equal(container.querySelector('.dskt-tokenpanel .dskt-delta-down'), null)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1900)) })
  assert.equal(container.querySelectorAll('.dskt-delta').length, 0)
})

test('stat deltas stay hidden for first load, unchanged polls, filter changes and failures', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  let fail = false
  const fetchImpl = async () => {
    if (fail) throw new Error('offline')
    return { ok: true, status: 200, json: async () => data }
  }
  const { container } = await renderPanel({ data, fetchImpl })
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  assert.equal(container.querySelectorAll('.dskt-delta').length, 0)
  await act(async () => poll())
  assert.equal(container.querySelectorAll('.dskt-delta').length, 0)
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.equal(container.querySelectorAll('.dskt-delta').length, 0)
  fail = true
  await act(async () => poll())
  assert.equal(container.querySelectorAll('.dskt-delta').length, 0)
})

test('token totals use compact K/M/B units with exact hover values', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  const usage = {
    input: 100000,
    output: 634567,
    cacheRead: 500000,
    cacheWrite: 0,
    total: 1234567,
    calls: 9,
  }
  data.tasks[0].usage = { ...usage }
  data.tasks[0].models[0].usage = { ...usage }
  const { container, state } = await renderPanel({ data })
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const totalValue = () => container.querySelector('.dskt-tokenpanel .dskt-stat-value')
  assert.match(totalValue().textContent, /1\.2M/)
  assert.ok(totalValue().querySelector('[title="1,234,567 tokens"]'))
  const cardTotal = container.querySelector('.dskt-task .dskt-metric[data-kind="total"]')
  assert.match(cardTotal.textContent, /1\.2M/)
  assert.equal(cardTotal.getAttribute('title'), '1,234,567 tokens')
  assert.equal(container.querySelector('.dskt-task .dskt-model').getAttribute('title'), 'self/deepseek-v4.1-flash · 1,234,567 tokens')
  assert.equal(container.querySelector('.dskt-modelpanel .dskt-modelrow-val b').getAttribute('title'), '1,234,567 tokens')
  assert.ok(container.querySelector('.dskt-tokenpanel .dskt-stat-foot [title="100,000 tokens"]'))
  assert.ok(container.querySelector('.dskt-tokenpanel .dskt-stat-foot [title="634,567 tokens"]'))

  const next = structuredClone(state.data)
  next.generatedAt += 1000
  next.tasks[0].usage.total += 12300
  next.tasks[0].models[0].usage.total += 12300
  state.data = next
  await act(async () => poll())
  let value = totalValue()
  assert.match(value.textContent, /1\.2M/)
  assert.ok(value.querySelector('[title="1,246,867 tokens"]'))
  let delta = container.querySelector('.dskt-tokenpanel .dskt-delta')
  assert.equal(delta.textContent, '+12.3K tokens')
  assert.equal(delta.getAttribute('title'), '+12,300 tokens')

  const smaller = structuredClone(state.data)
  smaller.generatedAt += 1000
  smaller.tasks[0].usage.total -= 1200000
  smaller.tasks[0].models[0].usage.total -= 1200000
  state.data = smaller
  await act(async () => poll())
  value = totalValue()
  assert.match(value.textContent, /46\.9K/)
  assert.ok(value.querySelector('[title="46,867 tokens"]'))
  delta = container.querySelector('.dskt-tokenpanel .dskt-delta')
  assert.equal(delta.textContent, '-1.2M tokens')
  assert.equal(delta.getAttribute('title'), '-1,200,000 tokens')
})

test('all provider models, including legacy aliases, stay visible', async () => {
  const model = (provider, name, total) => ({
    provider, model: name, calls: 1,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total, calls: 1 },
  })
  const data = payload()
  data.tasks[0].models = [
    model('self', 'deepseek-v4.1-flash', 40),
    model('codeplan', 'deepseek/deepseek-v4.1-flash', 30),
    model('ai-kas', 'deepseek-v4.1-flash', 20),
    model('kmd', 'deepseek-v4.1-flash', 10),
  ]
  const { container } = await renderPanel({ data })
  const overview = container.querySelector('.dskt-overview').textContent
  assert.match(overview, /self\/deepseek-v4\.1-flash/)
  assert.match(overview, /codeplan\/deepseek\/deepseek-v4\.1-flash/)
  assert.match(overview, /ai-kas\/deepseek-v4\.1-flash/)
  assert.match(overview, /kmd\/deepseek-v4\.1-flash/)
  const card = container.querySelector('.dskt-task').textContent
  assert.match(card, /self\/deepseek-v4\.1-flash/)
  assert.match(card, /codeplan\/deepseek\/deepseek-v4\.1-flash/)
  assert.match(card, /ai-kas\/deepseek-v4\.1-flash/)
  assert.match(card, /kmd\/deepseek-v4\.1-flash/)
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  const search = container.querySelector('.dskt-search')
  await act(async () => setInputValue(search, 'kmd'))
  assert.match(container.textContent, /实现任务面板/)
  await act(async () => setInputValue(search, 'self'))
  assert.match(container.textContent, /实现任务面板/)
})

test('Models panel shows token totals without call counts or unknown speed placeholders', async () => {
  const { container } = await renderPanel()
  const rows = [...container.querySelectorAll('.dskt-modelpanel .dskt-modelrow')]
  assert.ok(rows.length > 0)
  for (const row of rows) {
    const values = row.querySelector('.dskt-modelrow-val')
    assert.ok(values)
    assert.doesNotMatch(values.textContent, /calls|次/)
    assert.equal(row.querySelector('.dskt-modelrow-speed'), null)
  }
})

test('Models panel wraps model name and values when space is limited', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-styles').textContent
  assert.match(css, /\.dskt-modelrow-top\{[^}]*flex-wrap:wrap/)
  assert.match(css, /\.dskt-modelrow-name\{[^}]*white-space:normal/)
  assert.match(css, /\.dskt-modelrow-val\{[^}]*flex-wrap:wrap/)
})

test('responsive CSS adds safe-area padding, full prompt text and touch targets', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-styles').textContent
  assert.match(css, /\.dskt-root\{[^}]*overflow-x:hidden/)
  assert.match(css, /\.dskt-page\{[^}]*width:100%;min-width:0/)
  assert.match(css, /\.dskt-assign-backdrop,\.dskt-assign-backdrop \*\{box-sizing:border-box\}/)
  assert.match(css, /\.dskt-page\{padding:14px max\(16px,env\(safe-area-inset-right\)\)/)
  assert.match(css, /\.dskt-prompt\{display:block;-webkit-line-clamp:unset/)
  assert.match(css, /@media \(max-width:1024px\)\{[\s\S]*?\.dskt-btn\{height:40px\}/)
  assert.match(css, /@media \(max-width:1024px\)\{[\s\S]*?\.dskt-search,\.dskt-select\{height:40px;font-size:16px\}/)
  assert.match(css, /@media \(max-width:1024px\)\{[\s\S]*?\.dskt-statuschip\{min-height:30px\}/)
  assert.match(css, /\.dskt-statuschip::before\{[^}]*top:-6px;bottom:-6px\}/)
  assert.match(css, /@media \(max-width:1024px\)\{[\s\S]*?\.dskt-config-input,\.dskt-config-save\{height:40px\}/)
  assert.match(css, /@media \(max-width:1024px\)\{[\s\S]*?\.dskt-live-itemtitle\{display:flex;align-items:center;min-height:40px/)
  assert.match(css, /@media \(hover:none\) and \(pointer:coarse\)\{[\s\S]*?\.dskt-btn\{min-height:40px\}/)
  assert.match(css, /\.dskt-toolbar-filters>\.dskt-periods\{width:100%;flex-wrap:wrap\}/)
  assert.match(css, /\.dskt-toolbar-actions\{[^}]*margin-left:auto/)
  assert.match(css, /\.dskt-toolbar-actions\{width:100%;justify-content:flex-end\}/)
})

test('chart columns use 40px touch targets on compact viewports', async () => {
  const previousWidth = Object.getOwnPropertyDescriptor(dom.window, 'innerWidth')
  Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true, writable: true })
  try {
    const { container } = await renderPanel()
    const bars = container.querySelector('.dskt-chart-bars')
    assert.ok(bars)
    assert.match(bars.getAttribute('style'), /minmax\(40px/)
  } finally {
    if (previousWidth) Object.defineProperty(dom.window, 'innerWidth', previousWidth)
  }
})

test('model panel speed ignores historical averages while task cards keep the end-state average', async () => {
  const data = payload()
  data.tasks[0].status = 'idle'
  data.tasks[0].live = false
  data.tasks[0].models = [
    {
      provider: 'self', model: 'deepseek-v4.1-flash', calls: 2,
      usage: { input: 100, output: 200, cacheRead: 0, cacheWrite: 0, total: 300, calls: 2 },
      generationMs: 2000, speedSamples: 2, speedOutputTokens: 200, tokensPerSecond: 100,
    },
    {
      provider: 'codeplan', model: 'azure/gpt-6.3-astra', calls: 1,
      usage: { input: 10, output: 50, cacheRead: 0, cacheWrite: 0, total: 60, calls: 1 },
      generationMs: 0, speedSamples: 0, speedOutputTokens: 0, tokensPerSecond: null,
    },
  ]
  const { container } = await renderPanel({ data })
  assert.equal(container.querySelectorAll('.dskt-modelrow-speed').length, 0)
  const selfRow = [...container.querySelectorAll('.dskt-modelrow')]
    .find((row) => row.textContent.includes('self/deepseek-v4.1-flash'))
  assert.equal(selfRow.querySelector('.dskt-modelrow-val b').getAttribute('title'), '300 tokens')
  assert.doesNotMatch(selfRow.querySelector('.dskt-modelrow-val').textContent, /calls|次/)
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.equal(container.querySelector('.dskt-model-speed').textContent, '100.0 tok/s')
})

test('model panel live speed sums all running sessions, including ones outside the selected period', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  data.tasks[0].models[0].generationMs = 2000
  data.tasks[0].models[0].speedSamples = 2
  data.tasks[0].models[0].speedOutputTokens = 200
  data.tasks[0].models[0].tokensPerSecond = 100
  const oldTask = data.tasks[1]
  oldTask.status = 'running'
  oldTask.live = true
  oldTask.usage = { input: 100, output: 300, cacheRead: 0, cacheWrite: 0, total: 400, calls: 3 }
  oldTask.models = [{
    provider: 'self', model: 'deepseek-v4.1-flash', calls: 3,
    usage: { input: 100, output: 300, cacheRead: 0, cacheWrite: 0, total: 400, calls: 3 },
    generationMs: 1000, speedSamples: 1, speedOutputTokens: 100, tokensPerSecond: 100,
  }]
  const { container, state } = await renderPanel({ data })
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const speed = () => container.querySelector('.dskt-modelrow-speed')
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.equal(speed(), null)
  const next = structuredClone(state.data)
  next.generatedAt += 1000
  for (const [index, tokens] of [[0, 200], [1, 400]]) {
    const task = next.tasks[index]
    const model = task.models[0]
    for (const target of [task.usage, model.usage]) {
      target.output += tokens
      target.total += tokens
    }
    model.speedOutputTokens += tokens
    model.generationMs += 1000
  }
  state.data = next
  await act(async () => poll())
  assert.equal(speed().textContent, '600.0 tok/s')
  assert.equal(speed().nextElementSibling.tagName, 'B')
  assert.equal(speed().getAttribute('data-live'), 'true')
  assert.match(speed().getAttribute('title'), /直接求和/)
  assert.equal(container.querySelector('.dskt-model-speed').textContent, '200.0 tok/s')
  assert.match(container.querySelector('.dskt-model-speed').getAttribute('title'), /本任务/)
})

test('ended tasks leave the model panel while task cards keep the average', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  const model = data.tasks[0].models[0]
  model.generationMs = 2000
  model.speedSamples = 2
  model.speedOutputTokens = 200
  model.tokensPerSecond = 100
  const { container, state } = await renderPanel({ data })
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const speed = () => container.querySelector('.dskt-modelrow-speed')
  const cardSpeed = () => container.querySelector('.dskt-model-speed')
  assert.equal(speed(), null)
  assert.equal(cardSpeed().textContent, '100.0 tok/s')
  const base = state.data.generatedAt
  let current = structuredClone(state.data)
  const push = (step) => {
    const next = structuredClone(current)
    next.generatedAt = base + step * 1000
    const task = next.tasks[0]
    const entry = task.models[0]
    for (const target of [task.usage, entry.usage]) {
      target.output += 200
      target.total += 200
    }
    entry.speedOutputTokens += 200
    entry.generationMs += 1000
    current = next
    state.data = next
  }
  for (let step = 1; step <= 3; step++) {
    push(step)
    await act(async () => poll())
    assert.equal(speed().textContent, '200.0 tok/s')
    assert.equal(cardSpeed().textContent, '200.0 tok/s')
    assert.equal(speed().getAttribute('data-live'), 'true')
    assert.match(speed().getAttribute('title'), /实时输出速度/)
  }
  const ended = structuredClone(current)
  ended.generatedAt = base + 4000
  ended.tasks[0].status = 'idle'
  ended.tasks[0].live = false
  state.data = ended
  await act(async () => poll())
  assert.equal(speed(), null)
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  const endedCardSpeed = container.querySelector('.dskt-model-speed')
  assert.equal(endedCardSpeed.textContent, '160.0 tok/s')
  assert.equal(endedCardSpeed.getAttribute('data-live'), null)
})

test('live model speed falls back to usage deltas when timing is unavailable', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  const { container, state } = await renderPanel({ data })
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const speed = () => container.querySelector('.dskt-modelrow-speed')
  assert.equal(speed(), null)
  assert.equal(container.querySelector('.dskt-model-speed'), null)
  const base = state.data.generatedAt
  let current = structuredClone(state.data)
  const push = (step, tokens) => {
    const next = structuredClone(current)
    next.generatedAt = base + step * 1000
    const task = next.tasks[0]
    const entry = task.models[0]
    for (const target of [task.usage, entry.usage]) {
      target.output += tokens
      target.total += tokens
    }
    current = next
    state.data = next
  }
  push(1, 200)
  await act(async () => poll())
  assert.equal(speed().textContent, '200.0 tok/s')
  assert.equal(container.querySelector('.dskt-model-speed').textContent, '200.0 tok/s')
  assert.equal(speed().getAttribute('data-live'), 'true')
  push(2, 0)
  await act(async () => poll())
  assert.equal(speed().textContent, '100.0 tok/s')
  push(3, 200)
  await act(async () => poll())
  assert.equal(speed().textContent, '133.3 tok/s')
})

test('live model speed uses receipt time when snapshot timestamps do not advance', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const data = payload()
  const { container, state } = await renderPanel({ data })
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const speed = () => container.querySelector('.dskt-modelrow-speed')
  assert.equal(speed(), null)
  const next = structuredClone(state.data)
  next.tasks[0].usage.output += 200
  next.tasks[0].usage.total += 200
  next.tasks[0].models[0].usage.output += 200
  next.tasks[0].models[0].usage.total += 200
  now += 1000
  state.data = next
  await act(async () => poll())
  assert.equal(speed().textContent, '200.0 tok/s')
  assert.equal(speed().getAttribute('data-live'), 'true')
})

test('polling switches between one second while running and ten seconds when idle', async (t) => {
  const intervals = []
  const timers = new Map()
  t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    intervals.push(ms)
    timers.set(fn, ms)
    return fn
  })
  t.mock.method(globalThis, 'clearInterval', (fn) => { timers.delete(fn) })
  const { state } = await renderPanel()
  assert.ok(intervals.includes(1000), intervals.join(', '))
  assert.equal([...timers.values()].includes(5000), false)
  const poll = [...timers].find(([, ms]) => ms === 1000)?.[0]
  assert.ok(poll)
  const next = structuredClone(state.data)
  next.tasks[0].status = 'idle'
  next.tasks[0].live = false
  state.data = next
  await act(async () => poll())
  assert.ok(intervals.includes(5000), intervals.join(', '))
  assert.equal([...timers.values()].includes(1000), false)
  assert.equal([...timers.values()].includes(5000), true)
})

test('running-task fast polling pauses while the document is hidden', async (t) => {
  const timers = new Set()
  t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    if (ms === 1000) timers.add(fn)
    return fn
  })
  t.mock.method(globalThis, 'clearInterval', (fn) => { timers.delete(fn) })
  t.after(() => { delete document.hidden })
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  await renderPanel()
  assert.equal(timers.size, 1)
  await act(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  assert.equal(timers.size, 0)
  await act(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  assert.equal(timers.size, 1)
})

test('period tabs switch between today, week, month and all', async () => {
  const data = payload()
  data.tasks[2].latestUserPromptAt = Date.now()
  const { container } = await renderPanel({ data })
  const buttons = () => [...container.querySelectorAll('.dskt-tab')]
  assert.equal(buttons().length, 4)
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => click(buttons()[2]))
  assert.match(container.textContent, /出错的任务/)
  assert.doesNotMatch(container.textContent, /上月的旧任务/)
  await act(async () => click(buttons()[3]))
  assert.match(container.textContent, /上月的旧任务/)
  assert.match(container.textContent, /出错的任务/)
})

test('the UI hides note editing while the API payload retains notes', async () => {
  const { container, posts, state } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.equal(container.querySelector('.dskt-tags'), null)
  assert.equal(container.querySelector('.dskt-tasktag-add'), null)
  assert.equal(container.querySelector('.dskt-tag-input'), null)
  assert.doesNotMatch(container.textContent, /#视频|#重要/)
  assert.doesNotMatch(container.querySelector('.dskt-search').placeholder, /标签|tags/i)
  assert.equal('tags' in state.data, false)
  assert.equal('tags' in state.data.tasks[0], false)
  assert.equal(container.querySelector('.dskt-detail'), null)
  assert.equal(container.querySelector('.dskt-note'), null)
  assert.equal(container.querySelector('textarea'), null)
  assert.equal(container.querySelector('[class*="note"]'), null)
  assert.doesNotMatch(container.textContent, /📝|复查一下/)
  assert.match(state.data.tasks[0].note, /复查一下/)
  assert.equal(posts.some((p) => p.op === 'setNote'), false)
})

test('action controls keep their visible text labels', async () => {
  const { container } = await renderPanel({ layout: { selectPanel() {} } })
  assert.equal(container.querySelector('.dskt-head-actions'), null)
  assert.doesNotMatch(container.textContent, /返回会话/)
  assert.deepEqual([...container.querySelectorAll('.dskt-tab')].map((el) => el.textContent), ['今天', '本周', '本月', '全部'])
  assert.deepEqual(
    [...container.querySelectorAll('.dskt-chart-metric')].map((el) => el.textContent),
    ['任务', 'Tokens', '时长', '调用'],
  )
  const filters = container.querySelector('.dskt-toolbar-filters')
  const actions = container.querySelector('.dskt-toolbar-actions')
  assert.ok(filters.querySelector('.dskt-periods'))
  assert.ok(filters.querySelector('.dskt-search'))
  assert.ok(filters.querySelector('.dskt-select'))
  assert.equal(actions.querySelector('.dskt-summary-btn').textContent, 'Insights')
  assert.equal(container.querySelector('.dskt-select').value, 'running')
  assert.ok([...container.querySelectorAll('.dskt-statuschip')].some((el) => el.textContent.includes('运行中')))
})

test('manual todo tasks render with done and delete actions', async () => {
  const posts = []
  const opened = []
  const data = payload()
  data.tasks = [todoTask(), ...data.tasks]
  data.workspaces = [{
    workspaceId: 'ws-1',
    title: '主工作区',
    directory: '/home/u/code',
    sessions: [{ sessionId: 'sess-1', title: '实现任务面板' }],
  }]
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') {
      posts.push(JSON.parse(init.body))
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: true, status: 200, json: async () => data }
  }
  const workspace = { openSession(id) { opened.push(id) } }
  const { container, host } = await renderPanel({ data, fetchImpl, workspace })
  assert.equal(typeof host.services.dshTasks.addTodo, 'function')
  assert.equal(host.services.dshTasks.describe().service, 'dshTasks')
  assert.ok(container.querySelector('.dskt-statuschip[data-status="todo"]'))
  assert.match(
    [...container.querySelectorAll('.dskt-select option')].map((option) => option.textContent).join(','),
    /待办/,
  )
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'todo'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  const card = container.querySelector('.dskt-todo-card')
  assert.ok(card)
  assert.match(card.textContent, /整理文档/)
  assert.match(card.textContent, /补 README/)
  assert.match(card.textContent, /right-click/)
  assert.match(card.textContent, /待办/)
  await act(async () => click(card.querySelector('.dskt-todo-toggle')))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(posts[0], { op: 'updateTodo', id: 'todo:1', patch: { done: true } })
  await act(async () => click(container.querySelector('.dskt-todo-delete')))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(posts[1], { op: 'deleteTodo', id: 'todo:1' })
  await host.services.dshTasks.addTodo({ title: '外部待办' })
  assert.deepEqual(posts[2], { op: 'addTodo', todo: { title: '外部待办' } })
  await host.services.dshTasks.listTodos()
  assert.deepEqual(posts[3], { op: 'listTodos' })
  await host.services.dshTasks.updateTodo('todo:2', { done: true })
  assert.deepEqual(posts[4], { op: 'updateTodo', id: 'todo:2', patch: { done: true } })
  await host.services.dshTasks.deleteTodo('todo:2')
  assert.deepEqual(posts[5], { op: 'deleteTodo', id: 'todo:2' })
  await act(async () => click(container.querySelector('.dskt-todo-assign')))
  const modal = container.querySelector('.dskt-assign-modal')
  assert.ok(modal)
  assert.equal(container.querySelector('.dskt-todo-assign').textContent, '发送')
  assert.equal(container.querySelector('.dskt-todo-assign').getAttribute('title'), '发送到会话')
  assert.match(modal.textContent, /主工作区/)
  assert.match(modal.textContent, /\/home\/u\/code/)
  assert.doesNotMatch(modal.textContent, /实现任务面板/)
  assert.equal(modal.querySelector('.dskt-assign-new'), null)
  await act(async () => click(modal.querySelector('.dskt-assign-workspace')))
  assert.match(modal.textContent, /实现任务面板/)
  assert.ok(modal.querySelector('.dskt-assign-new'))
  assert.equal(modal.querySelector('.dskt-assign-new').textContent, '新建')
  assert.equal(modal.querySelector('.dskt-assign-new').getAttribute('title'), '新建会话')
  const target = modal.querySelector('.dskt-assign-session[data-session-id="sess-1"]')
  assert.ok(target)
  await act(async () => click(target))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  assert.deepEqual(posts[6], {
    op: 'assignTodo',
    id: 'todo:1',
    workspaceId: 'ws-1',
    sessionId: 'sess-1',
  })
  assert.deepEqual(opened, [])
  assert.equal(container.querySelector('.dskt-assign-modal'), null)
  await act(async () => click(container.querySelector('.dskt-todo-assign')))
  const modal2 = container.querySelector('.dskt-assign-modal')
  await act(async () => click(modal2.querySelector('.dskt-assign-workspace')))
  await act(async () => click(modal2.querySelector('.dskt-assign-new')))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  assert.deepEqual(posts[7], { op: 'assignTodo', id: 'todo:1', workspaceId: 'ws-1' })
})

test('search filters by title and shows empty state', async () => {
  const { container } = await renderPanel()
  const search = container.querySelector('.dskt-search')
  await act(async () => setInputValue(search, 'zzz-no-match'))
  assert.match(container.textContent, /当前筛选条件下没有任务/)

  await act(async () => setInputValue(search, 'self'))
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.match(container.textContent, /实现任务面板/)
  assert.doesNotMatch(container.textContent, /出错的任务/)
})

test('task cards have no show-details expansion', async () => {
  const { container } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const card = container.querySelector('.dskt-task')
  assert.equal(card.querySelector('.dskt-detail'), null)
  assert.equal(card.querySelector('.dskt-toggle'), null)
  assert.equal(card.querySelector('[aria-expanded]'), null)
  assert.doesNotMatch(card.textContent, /展开详情|Show details|收起详情|Hide details/)
})

test('task cards show an empty prompt placeholder when no prompt exists', async () => {
  const data = payload()
  data.tasks[0].prompt = null
  data.tasks[0].promptFull = null
  const { container } = await renderPanel({ data })
  const prompt = container.querySelector('.dskt-task .dskt-prompt')
  assert.equal(prompt.textContent, '暂无用户 Prompt')
  assert.equal(prompt.getAttribute('data-empty'), 'true')
})

test('task cards show a clipped prompt excerpt with full text in the tooltip', async () => {
  const longPrompt = '第一行内容  \n' + '很长的提示词'.repeat(30)
  const data = payload()
  data.tasks[0].prompt = longPrompt
  data.tasks[0].promptFull = longPrompt
  data.tasks[2].prompt = '另一条任务自己的 prompt'
  data.tasks[2].promptFull = '另一条任务自己的 prompt'
  const { container } = await renderPanel({ data })
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const cards = [...container.querySelectorAll('.dskt-task')]
  const excerpt = cards[0].querySelector('.dskt-prompt')
  assert.ok(excerpt, 'prompt excerpt rendered on the card')
  assert.equal(excerpt.textContent.length, 121)
  assert.match(excerpt.textContent, /^第一行内容 很长的提示词/)
  assert.ok(excerpt.textContent.endsWith('…'))
  assert.equal(excerpt.getAttribute('title'), longPrompt)
  assert.match(cards[1].querySelector('.dskt-prompt').textContent, /另一条任务自己的 prompt/)
})

test('task cards omit open-session actions while the right chevron still opens the session', async () => {
  const opened = []
  const workspace = { openSession(id) { opened.push(id) } }
  const { container } = await renderPanel({ workspace })
  const card = container.querySelector('.dskt-task')
  assert.equal([...card.querySelectorAll('button')].filter((el) => el.textContent.includes('打开会话')).length, 0)
  assert.equal(card.querySelector('.dskt-toggle'), null)
  assert.equal(card.querySelector('.dskt-detail'), null)
  const icon = card.querySelector('.dskt-iconbtn')
  assert.equal(icon.getAttribute('title'), '打开')
  assert.equal(icon.getAttribute('aria-label'), '打开')
  await act(async () => click(icon))
  assert.deepEqual(opened, ['sess-1'])
})

test('error status renders and status select filters', async () => {
  const { container } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.equal(container.querySelector('.dskt-select').value, 'running')
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.match(container.textContent, /ECONNRESET/)
  const select = container.querySelector('.dskt-select')
  await act(async () => {
    select.value = 'error'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.querySelector('.dskt-task').textContent, /出错的任务/)
})

test('clicking a status chip filters the task list and toggles back', async () => {
  const { container } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const chips = () => [...container.querySelectorAll('.dskt-statuschip')]
  assert.equal(chips()[0].getAttribute('data-status'), 'running')
  assert.equal(chips().at(-1).getAttribute('data-total'), 'true')
  assert.equal(chips().at(-1).querySelector('b').textContent, '3')
  const errorChip = chips().find((el) => el.getAttribute('data-tone') === 'error')
  assert.ok(errorChip, 'status chip rendered')
  await act(async () => click(errorChip))
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.querySelector('.dskt-task').textContent, /出错的任务/)
  assert.equal(container.querySelector('.dskt-statuschip[data-active="true"]').getAttribute('data-tone'), 'error')
  assert.equal(chips()[0].getAttribute('data-status'), 'running')
  assert.equal(chips().at(-1).getAttribute('data-total'), 'true')
  // Clicking one status must not change other status counts; all chips stay clickable.
  const countOf = (tone) => {
    const el = chips().find((chip) => chip.getAttribute('data-tone') === tone)
    return Number(el.querySelector('b').textContent)
  }
  assert.equal(countOf('error'), 1)
  assert.equal(countOf('brand'), 1)
  assert.equal(countOf('success'), 1)
  // Clicking another status switches the filter directly.
  const runningChip = chips().find((el) => el.getAttribute('data-tone') === 'brand')
  assert.ok(runningChip && !runningChip.disabled)
  await act(async () => click(runningChip))
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.querySelector('.dskt-task').textContent, /实现任务面板/)
  assert.equal(countOf('brand'), 1)
  // click again resets to all statuses
  await act(async () => click(chips().find((el) => el.getAttribute('data-tone') === 'brand')))
  assert.equal(container.querySelectorAll('.dskt-task').length, 3)
  await act(async () => setInputValue(container.querySelector('.dskt-search'), 'self'))
  assert.equal(countOf('error'), 0)
  await act(async () => click(errorChip))
  assert.equal(container.querySelector('.dskt-select').value, 'error')
  assert.equal(container.querySelectorAll('.dskt-task').length, 0)
  assert.match(container.textContent, /当前筛选条件下没有任务/)
})

test('task status statistic shows the selected status count and Total stays last', async () => {
  const data = payload()
  data.tasks[1].status = 'running'
  const { container } = await renderPanel({ data })
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const card = container.querySelector('.dskt-taskspanel')
  const value = () => card.querySelector('.dskt-stat-value').textContent.trim()
  const label = () => card.querySelector('.dskt-stat-top').textContent.trim()
  assert.equal(value(), '2')
  assert.match(label(), /运行中/)
  const chips = [...card.querySelectorAll('.dskt-statuschip')]
  assert.equal(chips.at(-1).getAttribute('data-total'), 'true')
  assert.equal(chips.at(-1).querySelector('b').textContent, '3')
  const errorChip = chips.find((chip) => chip.getAttribute('data-tone') === 'error')
  await act(async () => click(errorChip))
  assert.equal(value(), '1')
  assert.match(label(), /出错/)
  await act(async () => click(chips.at(-1)))
  assert.equal(value(), '3')
  assert.match(label(), /总数/)
  assert.equal(card.querySelector('.dskt-statuschip[data-active="true"]').getAttribute('data-total'), 'true')
})

test('awaiting approval has its own status chip and shows in the Running view', async () => {
  const data = payload()
  data.tasks[0].status = 'approval'
  const { container } = await renderPanel({ data })
  const card = container.querySelector('.dskt-task')
  assert.ok(card)
  assert.match(card.textContent, /实现任务面板/)
  assert.match(card.querySelector('.dskt-badge').textContent, /待审批/)
  const chips = [...container.querySelectorAll('.dskt-statuschip')]
  const approvalChip = chips.find((chip) => chip.textContent.includes('待审批'))
  assert.ok(approvalChip)
  assert.equal(approvalChip.querySelector('b').textContent, '1')
  const runningChip = chips.find((chip) => chip.getAttribute('data-tone') === 'brand')
  assert.equal(runningChip.querySelector('b').textContent, '1')
  await act(async () => click(approvalChip))
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.equal(container.querySelector('.dskt-select').value, 'approval')
  await act(async () => click(approvalChip))
  assert.equal(container.querySelector('.dskt-select').value, 'all')
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
})

test('approval task answers its pending approval inline from the task card', async () => {
  let snapshot = new Map()
  const listeners = new Set()
  const answers = []
  const makePending = (key, toolName) => ({
    kind: 'approval',
    key,
    sessionId: 'sess-1',
    toolName,
    reason: 'needs write access',
    answerable: true,
    answer(outcome) {
      answers.push(outcome)
      this.answerable = false
      snapshot = new Map()
      for (const listener of [...listeners]) listener()
      return Promise.resolve()
    },
  })
  const uiSession = {
    pendingInteractions: {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      getSnapshot() { return snapshot },
    },
  }
  snapshot = new Map([['sess-1', makePending('approval:1', 'bash')]])
  const data = payload()
  data.tasks[0].status = 'approval'
  const { container } = await renderPanel({ data, uiSession })
  const card = container.querySelector('.dskt-task')
  assert.match(card.querySelector('.dskt-approval').textContent, /工具 bash 请求审批/)
  assert.match(card.querySelector('.dskt-approval').textContent, /needs write access/)
  let buttons = [...card.querySelectorAll('.dskt-approval button')]
  assert.deepEqual(buttons.map((button) => button.textContent), ['拒绝', '允许'])
  await act(async () => click(buttons[1]))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(answers, ['allowed-once'])
  assert.equal(container.querySelector('.dskt-approval'), null)

  await act(async () => {
    snapshot = new Map([['sess-1', makePending('approval:2', 'write')]])
    for (const listener of [...listeners]) listener()
  })
  buttons = [...container.querySelectorAll('.dskt-approval button')]
  assert.deepEqual(buttons.map((button) => button.textContent), ['拒绝', '允许'])
  await act(async () => click(buttons[0]))
  assert.deepEqual(answers, ['allowed-once', 'rejected'])
  assert.equal(container.querySelector('.dskt-approval'), null)
})

test('live tasks overlay shows only running and approval tasks and answers approval inline', async () => {
  let snapshot = new Map()
  const listeners = new Set()
  const answers = []
  const pending = {
    kind: 'approval',
    key: 'approval:1',
    sessionId: 'sess-1',
    toolName: 'bash',
    reason: 'needs access',
    answerable: true,
    answer(outcome) {
      answers.push(outcome)
      this.answerable = false
      snapshot = new Map()
      for (const listener of [...listeners]) listener()
      return Promise.resolve()
    },
  }
  snapshot = new Map([['sess-1', pending]])
  const uiSession = {
    pendingInteractions: {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      getSnapshot() { return snapshot },
    },
  }
  const data = payload()
  data.tasks[0].status = 'approval'
  data.tasks[1].status = 'running'
  const { container } = await renderOverlay({ data, uiSession })
  const overlay = container.querySelector('.dskt-live')
  assert.equal(overlay.querySelector('.dskt-live-title').textContent, '任务')
  assert.equal(overlay.querySelector('.dskt-live-count'), null)
  const items = [...container.querySelectorAll('.dskt-live-item')]
  assert.deepEqual(items.map((item) => item.getAttribute('data-status')), ['approval', 'running'])
  assert.doesNotMatch(overlay.textContent, /出错的任务/)
  const buttons = [...items[0].querySelectorAll('.dskt-approval button')]
  assert.deepEqual(buttons.map((button) => button.textContent), ['拒绝', '允许'])
  await act(async () => click(buttons[1]))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(answers, ['allowed-once'])
  assert.equal(container.querySelector('.dskt-approval'), null)
  assert.ok(container.querySelector('.dskt-live-toggle'))
  assert.ok(container.querySelector('.dskt-live-body'))
})

test('floating panel reminds pending questions and jumps to the session', async () => {
  const data = payload()
  data.tasks[0].status = 'idle'
  const opened = []
  const workspace = { openSession(sessionId) { opened.push(sessionId) } }
  const pending = {
    kind: 'question',
    key: 'question:1',
    sessionId: 'sess-1',
    questions: [{ id: 'q1', question: '要继续吗？' }],
  }
  const snapshot = new Map([['sess-1', pending]])
  const uiSession = {
    pendingInteractions: {
      subscribe() { return () => {} },
      getSnapshot() { return snapshot },
    },
  }
  const { container } = await renderOverlay({ data, uiSession, pinned: false, workspace })
  const fab = container.querySelector('.dskt-live-fab')
  assert.ok(fab)
  assert.equal(fab.getAttribute('data-answer'), 'true')
  assert.equal(fab.querySelector('.dskt-live-fab-answer').textContent, '?')
  assert.equal(fab.querySelector('.dskt-live-fab-count').textContent, '0')
  await act(async () => click(fab))
  const item = container.querySelector('.dskt-live-item')
  assert.ok(item)
  assert.equal(item.getAttribute('data-status'), 'answer')
  assert.match(item.textContent, /待回答/)
  const open = item.querySelector('.dskt-answer .dskt-answer-open')
  assert.ok(open)
  assert.equal(open.textContent, '打开')
  assert.equal(open.getAttribute('title'), '前往会话')
  await act(async () => click(open))
  assert.deepEqual(opened, ['sess-1'])
  assert.equal(container.querySelector('.dskt-live'), null)
  assert.ok(container.querySelector('.dskt-live-fab'))
})

test('live overlay toggles server-side auto-approval through plugin config', async () => {
  let snapshot = new Map()
  const listeners = new Set()
  const answers = []
  const pending = {
    kind: 'approval',
    key: 'approval:1',
    sessionId: 'sess-1',
    toolName: 'bash',
    answerable: true,
    answer(outcome) {
      answers.push(outcome)
      this.answerable = false
      snapshot = new Map()
      for (const listener of [...listeners]) listener()
      return Promise.resolve()
    },
  }
  snapshot = new Map([['sess-1', pending]])
  const uiSession = {
    pendingInteractions: {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      getSnapshot() { return snapshot },
    },
  }
  const data = payload()
  data.tasks[0].status = 'approval'
  data.tasks[1].status = 'running'
  let config = { floatingPanel: true, autoApprove: false }
  data.config = { ...config }
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push(body)
      if (body.op === 'setConfig') config = { ...config, [body.key]: body.value }
      return { ok: true, status: 200, json: async () => ({ ok: true, config }) }
    }
    return { ok: true, status: 200, json: async () => ({ ...data, config }) }
  }
  const { container } = await renderOverlay({ data, uiSession, fetchImpl })
  const toggle = container.querySelector('.dskt-live-auto')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-label'), '自动审批')
  assert.ok(toggle.querySelector('svg'))
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.deepEqual(answers, [])
  await act(async () => {
    toggle.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
  })
  const help = container.querySelector('.dskt-live-auto-help')
  assert.ok(help)
  assert.match(help.textContent, /自动审批/)
  assert.match(help.textContent, /开启后自动允许需要审批的任务/)
  await act(async () => {
    toggle.dispatchEvent(new dom.window.MouseEvent('mouseout', {
      bubbles: true,
      relatedTarget: dom.window.document.body,
    }))
  })
  assert.equal(container.querySelector('.dskt-live-auto-help'), null)
  await act(async () => click(toggle))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(posts, [{ op: 'setConfig', key: 'autoApprove', value: true }])
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.deepEqual(answers, [])
  await act(async () => click(toggle))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(posts, [
    { op: 'setConfig', key: 'autoApprove', value: true },
    { op: 'setConfig', key: 'autoApprove', value: false },
  ])
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
})

test('unpinned live overlay auto-minimizes after 10 seconds unless pinned', async (t) => {
  const pinKey = 'dsh-tasks.live-panel.pinned'
  const positionKey = 'dsh-tasks.live-panel.position'
  dom.window.localStorage.removeItem(pinKey)
  dom.window.localStorage.removeItem(positionKey)
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const pending = new Map()
  let timerId = 0
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
    if (Number(delay) >= 10000) {
      timerId += 1
      pending.set(timerId, { fn, delay })
      return timerId
    }
    return realSetTimeout(fn, delay, ...args)
  })
  t.mock.method(globalThis, 'clearTimeout', (handle) => {
    if (pending.has(handle)) {
      pending.delete(handle)
      return
    }
    if (typeof handle === 'number' && handle <= timerId) return
    return realClearTimeout(handle)
  })
  try {
    const { container } = await renderOverlay({ data: payload(), pinned: false })
    assert.equal(container.querySelector('.dskt-live'), null)
    assert.ok(container.querySelector('.dskt-live-fab'))
    assert.equal(pending.size, 0)
    await act(async () => click(container.querySelector('.dskt-live-fab')))
    assert.ok(container.querySelector('.dskt-live'))
    assert.equal(pending.size, 1)
    const timer = [...pending.values()][0]
    assert.equal(timer.delay, 10000)
    await act(async () => { timer.fn() })
    assert.equal(container.querySelector('.dskt-live'), null)
    assert.ok(container.querySelector('.dskt-live-fab'))

    await act(async () => click(container.querySelector('.dskt-live-fab')))
    assert.ok(container.querySelector('.dskt-live'))
    assert.equal(pending.size, 1)
    const pin = container.querySelector('.dskt-live-pin')
    assert.ok(pin)
    assert.equal(pin.getAttribute('aria-checked'), 'false')
    await act(async () => {
      pin.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
    })
    const help = container.querySelector('.dskt-live-auto-help')
    assert.ok(help)
    assert.match(help.textContent, /固定展开/)
    assert.match(help.textContent, /10 秒/)
    await act(async () => {
      pin.dispatchEvent(new dom.window.MouseEvent('mouseout', {
        bubbles: true,
        relatedTarget: dom.window.document.body,
      }))
    })
    await act(async () => click(pin))
    assert.equal(pin.getAttribute('aria-checked'), 'true')
    assert.equal(dom.window.localStorage.getItem(pinKey), '1')
    assert.equal(pending.size, 0)
    assert.ok(container.querySelector('.dskt-live'))
    await act(async () => click(pin))
    assert.equal(pin.getAttribute('aria-checked'), 'false')
    assert.equal(dom.window.localStorage.getItem(pinKey), '0')
    assert.equal(pending.size, 1)
  } finally {
    dom.window.localStorage.removeItem(pinKey)
    dom.window.localStorage.removeItem(positionKey)
  }
})

test('floating panel starts collapsed and collapses again on page changes unless pinned', async () => {
  const pinKey = 'dsh-tasks.live-panel.pinned'
  dom.window.localStorage.removeItem(pinKey)
  const panelId = { value: null }
  const usePanelInfo = (select) => select({ activePanelId: panelId.value })
  const useSessions = (select) => select({ byId: {} })
  try {
    const { container, root, component } = await renderOverlay({
      data: payload(),
      pinned: false,
      slotProps: { usePanelInfo },
    })
    assert.equal(container.querySelector('.dskt-live'), null)
    assert.ok(container.querySelector('.dskt-live-fab'))
    await act(async () => click(container.querySelector('.dskt-live-fab')))
    assert.ok(container.querySelector('.dskt-live'))

    panelId.value = 'tasks'
    await act(async () => {
      root.render(React.createElement(component, { usePanelInfo, useSessions }))
    })
    assert.equal(container.querySelector('.dskt-live'), null)
    assert.ok(container.querySelector('.dskt-live-fab'))

    await act(async () => click(container.querySelector('.dskt-live-fab')))
    const pin = container.querySelector('.dskt-live-pin')
    assert.ok(pin)
    await act(async () => click(pin))
    panelId.value = 'plugins'
    await act(async () => {
      root.render(React.createElement(component, { usePanelInfo, useSessions }))
    })
    assert.ok(container.querySelector('.dskt-live'))
  } finally {
    dom.window.localStorage.removeItem(pinKey)
  }
})

test('collapsing the live tasks overlay shows an icon that expands the panel again', async () => {
  const runningData = payload()
  runningData.tasks[0].status = 'running'
  runningData.tasks[1].status = 'running'
  const onlyRunning = await renderOverlay({ data: runningData })
  assert.ok(onlyRunning.container.querySelector('.dskt-live'))
  await act(async () => click(onlyRunning.container.querySelector('.dskt-live-toggle')))
  assert.equal(onlyRunning.container.querySelector('.dskt-live'), null)
  const fab = onlyRunning.container.querySelector('.dskt-live-fab')
  assert.ok(fab)
  assert.ok(fab.querySelector('svg'))
  assert.equal(fab.querySelector('.dskt-live-fab-count').textContent, '2')
  await act(async () => click(fab))
  assert.ok(onlyRunning.container.querySelector('.dskt-live'))
  assert.ok(onlyRunning.container.querySelector('.dskt-live-body'))

  const listeners = new Set()
  const pending = {
    kind: 'approval',
    key: 'approval:1',
    sessionId: 'sess-1',
    toolName: 'bash',
    answerable: true,
    answer: () => Promise.resolve(),
  }
  const snapshot = new Map([['sess-1', pending]])
  const uiSession = {
    pendingInteractions: {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      getSnapshot() { return snapshot },
    },
  }
  const approvalData = payload()
  approvalData.tasks[0].status = 'approval'
  approvalData.tasks[1].status = 'running'
  const withApproval = await renderOverlay({ data: approvalData, uiSession })
  await act(async () => click(withApproval.container.querySelector('.dskt-live-toggle')))
  assert.equal(withApproval.container.querySelector('.dskt-live'), null)
  const approvalFab = withApproval.container.querySelector('.dskt-live-fab')
  assert.equal(approvalFab.querySelector('.dskt-live-fab-count').textContent, '1')
  await act(async () => click(approvalFab))
  const items = [...withApproval.container.querySelectorAll('.dskt-live-item')]
  assert.equal(items.length, 2)
  const approvalItem = items.find((item) => item.getAttribute('data-status') === 'approval')
  assert.ok(approvalItem)
  const buttons = [...approvalItem.querySelectorAll('.dskt-approval button')]
  assert.deepEqual(buttons.map((button) => button.textContent), ['拒绝', '允许'])
  assert.equal(buttons[0].disabled, false)
})

test('server-side auto-approve keeps the floating panel visible when page visibility is off', async () => {
  const data = payload()
  data.config = { floatingPanel: false, autoApprove: true }
  const { container } = await renderOverlay({ data })
  assert.ok(container.querySelector('.dskt-live'))
  assert.equal(container.querySelector('.dskt-live-auto').getAttribute('aria-checked'), 'true')
})

test('live tasks overlay can be dragged and remembers its position', async () => {
  const key = 'dsh-tasks.live-panel.position'
  dom.window.localStorage.removeItem(key)
  const { container } = await renderOverlay()
  const panel = container.querySelector('.dskt-live')
  const head = container.querySelector('.dskt-live-head')
  const dispatch = (type, x, y) => {
    head.dispatchEvent(new dom.window.MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
    }))
  }
  await act(async () => { dispatch('pointerdown', 50, 50) })
  await act(async () => { dispatch('pointermove', 250, 180) })
  assert.equal(panel.style.left, '200px')
  assert.equal(panel.style.top, '130px')
  assert.equal(panel.getAttribute('data-dragging'), 'true')
  await act(async () => { dispatch('pointerup', 250, 180) })
  assert.equal(panel.getAttribute('data-dragging'), 'false')
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), { left: 200, top: 130 })
  dom.window.localStorage.removeItem(key)
})

test('collapsed live overlay icon can be dragged without expanding', async () => {
  const key = 'dsh-tasks.live-panel.position'
  dom.window.localStorage.removeItem(key)
  try {
    const { container } = await renderOverlay()
    await act(async () => click(container.querySelector('.dskt-live-toggle')))
    const fab = container.querySelector('.dskt-live-fab')
    assert.ok(fab)
    const dispatch = (type, x, y) => fab.dispatchEvent(new dom.window.MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
    }))
    const viewportWidth = dom.window.innerWidth
    const panelWidth = Math.min(260, Math.max(0, viewportWidth - 24))
    await act(async () => { dispatch('pointerdown', 50, 50) })
    await act(async () => { dispatch('pointermove', 150, 120) })
    assert.equal(container.querySelector('.dskt-live'), null)
    assert.equal(fab.style.left, 'auto')
    assert.equal(fab.style.right, `${viewportWidth - (8 + panelWidth)}px`)
    assert.equal(fab.style.top, '70px')
    await act(async () => { dispatch('pointerup', 150, 120) })
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), { left: 8, top: 70 })
    await act(async () => click(fab))
    assert.equal(container.querySelector('.dskt-live'), null)
    await act(async () => {
      dispatch('pointerdown', 150, 120)
      dispatch('pointerup', 150, 120)
    })
    await act(async () => click(fab))
    const panel = container.querySelector('.dskt-live')
    assert.ok(panel)
    assert.equal(panel.style.left, '8px')
    assert.equal(panel.style.top, '70px')
  } finally {
    dom.window.localStorage.removeItem(key)
  }
})

test('collapsing right-aligns the icon and expanding opens upward inside the viewport', async () => {
  const positionKey = 'dsh-tasks.live-panel.position'
  dom.window.localStorage.removeItem(positionKey)
  const previousWidth = Object.getOwnPropertyDescriptor(dom.window, 'innerWidth')
  const previousHeight = Object.getOwnPropertyDescriptor(dom.window, 'innerHeight')
  Object.defineProperty(dom.window, 'innerWidth', { value: 800, configurable: true, writable: true })
  Object.defineProperty(dom.window, 'innerHeight', { value: 600, configurable: true, writable: true })
  const prototype = dom.window.HTMLElement.prototype
  const originalRect = prototype.getBoundingClientRect
  prototype.getBoundingClientRect = function () {
    if (this.classList && this.classList.contains('dskt-live')) {
      return { width: 300, height: 400, left: 0, top: 0, right: 300, bottom: 400, x: 0, y: 0, toJSON() {} }
    }
    if (this.classList && this.classList.contains('dskt-live-fab')) {
      return { width: 60, height: 36, left: 732, top: 556, right: 792, bottom: 592, x: 732, y: 556, toJSON() {} }
    }
    return originalRect.call(this)
  }
  try {
    const { container } = await renderOverlay()
    await act(async () => click(container.querySelector('.dskt-live-toggle')))
    const fab = container.querySelector('.dskt-live-fab')
    assert.ok(fab)
    const dispatch = (type, x, y) => fab.dispatchEvent(new dom.window.MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
    }))
    await act(async () => { dispatch('pointerdown', 20, 20) })
    await act(async () => { dispatch('pointermove', 520, 520) })
    await act(async () => { dispatch('pointerup', 520, 520) })
    assert.equal(fab.style.left, 'auto')
    assert.equal(fab.style.right, '8px')
    assert.equal(fab.style.top, '192px')
    await act(async () => {
      dispatch('pointerdown', 520, 520)
      dispatch('pointerup', 520, 520)
    })
    await act(async () => click(fab))
    const panel = container.querySelector('.dskt-live')
    assert.ok(panel)
    assert.equal(panel.style.left, 'auto')
    assert.equal(panel.style.top, 'auto')
    assert.equal(panel.style.right, '8px')
    assert.equal(panel.style.bottom, '52px')
    assert.equal(panel.style.maxHeight, '540px')
  } finally {
    prototype.getBoundingClientRect = originalRect
    if (previousWidth) Object.defineProperty(dom.window, 'innerWidth', previousWidth)
    else delete dom.window.innerWidth
    if (previousHeight) Object.defineProperty(dom.window, 'innerHeight', previousHeight)
    else delete dom.window.innerHeight
    dom.window.localStorage.removeItem(positionKey)
  }
})

test('first-entry collapsed icon stays right-aligned with a saved dragged position', async () => {
  const positionKey = 'dsh-tasks.live-panel.position'
  const pinKey = 'dsh-tasks.live-panel.pinned'
  dom.window.localStorage.removeItem(pinKey)
  dom.window.localStorage.setItem(positionKey, JSON.stringify({ left: 200, top: 130 }))
  try {
    const { container } = await renderOverlay({ data: payload(), pinned: false })
    assert.equal(container.querySelector('.dskt-live'), null)
    const fab = container.querySelector('.dskt-live-fab')
    assert.ok(fab)
    const viewportWidth = dom.window.innerWidth
    const panelWidth = Math.min(260, Math.max(0, viewportWidth - 24))
    const right = Math.max(8, Math.min(viewportWidth - 8, viewportWidth - (200 + panelWidth)))
    assert.equal(fab.style.left, 'auto')
    assert.equal(fab.style.right, `${right}px`)
    assert.equal(fab.style.top, '130px')
    await act(async () => click(fab))
    const panel = container.querySelector('.dskt-live')
    assert.ok(panel)
    assert.equal(panel.style.left, '200px')
    assert.equal(panel.style.top, '130px')
  } finally {
    dom.window.localStorage.removeItem(positionKey)
    dom.window.localStorage.removeItem(pinKey)
  }
})

test('live tasks overlay matches the docked Session panel width', async () => {
  const column = dom.window.document.createElement('div')
  column.setAttribute('data-session-panel', 'docked')
  column.getBoundingClientRect = () => ({ width: 420, right: dom.window.innerWidth - 24 })
  dom.window.document.body.appendChild(column)
  try {
    const { container } = await renderOverlay()
    const panel = container.querySelector('.dskt-live')
    assert.ok(panel)
    assert.equal(panel.style.width, '420px')
    assert.equal(panel.style.right, '24px')
    await act(async () => click(container.querySelector('.dskt-live-toggle')))
    assert.equal(container.querySelector('.dskt-live'), null)
    assert.equal(container.querySelector('.dskt-live-fab').style.right, '24px')
  } finally {
    column.remove()
  }
})

test('live tasks overlay caps its width on mobile viewports', async () => {
  const previousWidth = Object.getOwnPropertyDescriptor(dom.window, 'innerWidth')
  Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true, writable: true })
  const column = dom.window.document.createElement('div')
  column.setAttribute('data-session-panel', 'docked')
  column.getBoundingClientRect = () => ({ width: 360, right: dom.window.innerWidth - 8 })
  dom.window.document.body.appendChild(column)
  try {
    const { container } = await renderOverlay()
    const panel = container.querySelector('.dskt-live')
    assert.ok(panel)
    assert.equal(panel.style.width, '200px')
  } finally {
    column.remove()
    if (previousWidth) Object.defineProperty(dom.window, 'innerWidth', previousWidth)
  }
})

test('live tasks overlay shows on every page by default', async () => {
  const pages = [
    overlayPageProps({ hasSession: false }),
    overlayPageProps({ hasSession: true }),
    overlayPageProps({ panelId: 'plugins' }),
    overlayPageProps({ panelId: 'tasks' }),
  ]
  for (const slotProps of pages) {
    const { container } = await renderOverlay({ slotProps })
    assert.ok(container.querySelector('.dskt-live'))
  }
})

test('live tasks overlay honours the floatingPanel configuration', async () => {
  const data = payload()
  data.config = { floatingPanel: false }
  const { container } = await renderOverlay({ data })
  assert.equal(container.querySelector('.dskt-live'), null)
  const enabledData = payload()
  enabledData.config = { floatingPanel: true }
  const second = await renderOverlay({ data: enabledData })
  assert.ok(second.container.querySelector('.dskt-live'))
})

test('live tasks overlay follows per-page visibility configuration', async () => {
  const data = payload()
  data.config = {
    floatingPanel: true,
    floatingHome: false,
    floatingConversation: false,
    floatingPlugins: true,
    floatingOther: false,
  }
  const hidden = [
    overlayPageProps({ hasSession: false }),
    overlayPageProps({ hasSession: true }),
    overlayPageProps({ panelId: 'tasks' }),
  ]
  for (const slotProps of hidden) {
    const { container } = await renderOverlay({ data, slotProps })
    assert.equal(container.querySelector('.dskt-live'), null)
  }
  const shown = await renderOverlay({ data, slotProps: overlayPageProps({ panelId: 'plugins' }) })
  assert.ok(shown.container.querySelector('.dskt-live'))
})

test('plugin row config page toggles the floating task panel', async () => {
  const mutations = []
  const form = {
    state: { writable: true, value: { floatingPanel: true } },
    mutate(ops) {
      mutations.push(ops)
      return Promise.resolve(true)
    },
  }
  const { plugin } = setup({ fetchImpl: async () => ({ ok: true, json: async () => payload() }) })
  const host = makeHost()
  hosts.push(host)
  plugin.apply(host.ctx)
  const reg = host.registrations.find((r) => r.slot === 'plugins.row.config' && r.options.key === 'dsh-tasks#dsh-tasks')
  assert.ok(reg, 'row configuration page registered')
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const root = ReactDOMClient.createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(React.createElement(reg.component, { view: 'page', form }))
  })
  const checkboxes = [...container.querySelectorAll('.dskt-config-check')]
  assert.equal(checkboxes.length, 7)
  const checkbox = checkboxes[0]
  assert.ok(checkbox)
  assert.equal(checkbox.checked, true)
  await act(async () => { checkbox.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  await act(async () => { checkboxes[1].click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  await act(async () => { checkboxes[6].click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(mutations, [
    [{ op: 'set', path: ['floatingPanel'], value: false }],
    [{ op: 'set', path: ['floatingHome'], value: false }],
    [{ op: 'set', path: ['conversationTasks'], value: false }],
  ])
  const input = container.querySelector('.dskt-config-input')
  assert.ok(input)
  await act(async () => { setInputValue(input, '/notes/daily') })
  const save = container.querySelector('.dskt-config-save')
  assert.equal(save.disabled, false)
  await act(async () => click(save))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(mutations.at(-1), [{ op: 'set', path: ['dailyDir'], value: '/notes/daily' }])
})

test('toolbar has no config gear or inline switches', async () => {
  const { container } = await renderPanel()
  assert.equal(container.querySelectorAll('.dskt-switch').length, 0)
  assert.equal(container.querySelector('.dskt-gear-btn'), null)
  assert.ok(container.querySelector('.dskt-select'))
})

test('status select uses the custom dropdown style', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-styles').textContent
  assert.match(css, /\.dskt-select\{[^}]*appearance:none/)
  assert.match(css, /\.dskt-select\{[^}]*background-image:url\("data:image\/svg\+xml/)
  assert.match(css, /\.dskt-select:focus\{[^}]*box-shadow:0 0 0 3px/)
})

test('Insights uses the selected period, status and search and opens the tasks-daily session', async () => {
  const posts = []
  const opened = []
  const data = payload()
  const workspace = { openSession(id) { opened.push(id) } }
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push(body)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          sessionId: 'session-tasks-daily',
          title: 'tasks-daily',
          periods: ['today', 'week', 'month'],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => data }
  }
  const { container } = await renderPanel({ data, fetchImpl, workspace })
  const button = container.querySelector('.dskt-summary-btn')
  assert.ok(button)
  assert.equal(button.disabled, false)
  await act(async () => click(button))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(posts, [{ op: 'summarizePeriod', period: 'today', status: 'running', search: '' }])
  assert.deepEqual(opened, ['session-tasks-daily'])
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'error'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => setInputValue(container.querySelector('.dskt-search'), '出错'))
  assert.equal(container.querySelector('.dskt-summary-btn').disabled, false)
  await act(async () => click(container.querySelector('.dskt-summary-btn')))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(posts, [
    { op: 'summarizePeriod', period: 'today', status: 'running', search: '' },
    { op: 'summarizePeriod', period: 'all', status: 'error', search: '出错' },
  ])
})

test('daily chart shows every date in the selected period and switches metrics', async () => {
  const data = payload()
  data.tasks = [{ ...data.tasks[0], latestUserPromptAt: Date.now() }]
  const { container } = await renderPanel({ data })
  const chart = container.querySelector('.dskt-chart')
  assert.ok(chart)
  assert.equal(chart.querySelectorAll('.dskt-chart-col').length, 24)

  await act(async () => click(container.querySelectorAll('.dskt-tab')[1]))
  assert.equal(container.querySelectorAll('.dskt-chart-col').length, 7)

  await act(async () => click(container.querySelectorAll('.dskt-tab')[2]))
  const now = new Date()
  const monthDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  assert.equal(container.querySelectorAll('.dskt-chart-col').length, monthDays)

  const tokensButton = container.querySelector('.dskt-chart-metric[data-metric="tokens"]')
  assert.ok(tokensButton)
  await act(async () => click(tokensButton))
  assert.equal(tokensButton.getAttribute('data-active'), 'true')
  assert.match(container.querySelector('.dskt-chart-total').textContent, /5\.5K/)
  const durationButton = container.querySelector('.dskt-chart-metric[data-metric="duration"]')
  await act(async () => click(durationButton))
  assert.equal(durationButton.getAttribute('data-active'), 'true')
  const bars = [...container.querySelectorAll('.dskt-chart-col')]
  assert.ok(bars.some((bar) => bar.getAttribute('data-value') !== '0'))
  const activeBar = bars.find((bar) => bar.getAttribute('data-value') !== '0')
  await act(async () => {
    activeBar.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
  })
  const tip = container.querySelector('.dskt-chart-tip')
  assert.ok(tip)
  assert.match(tip.textContent, /5\.5K/)
  await act(async () => {
    activeBar.dispatchEvent(new dom.window.MouseEvent('mouseout', {
      bubbles: true,
      relatedTarget: dom.window.document.body,
    }))
  })
  assert.equal(container.querySelector('.dskt-chart-tip'), null)
  await act(async () => click(activeBar))
  assert.ok(container.querySelector('.dskt-chart-tip'))
  await act(async () => click(activeBar))
  assert.equal(container.querySelector('.dskt-chart-tip'), null)
})

test('conversation tasks view filters and summarizes the current session', async () => {
  const data = payload()
  const now = Date.now()
  data.tasks.push({
    ...data.tasks[0],
    id: 'sess-1:1',
    promptSeq: 1,
    title: '补充任务',
    status: 'idle',
    live: false,
    createdAt: now - 7300000,
    updatedAt: now - 7000000,
    latestUserPromptAt: now - 7300000,
    usage: { input: 200, output: 100, cacheRead: 200, cacheWrite: 0, total: 500, calls: 2 },
    calls: 2,
    models: [{
      provider: 'self', model: 'deepseek-v4.1-flash', calls: 2,
      usage: { input: 200, output: 100, cacheRead: 200, cacheWrite: 0, total: 500, calls: 2 },
    }],
  })
  const { container } = await renderSessionView({ data, sessionId: 'sess-1' })
  await act(async () => click(container.querySelector('.dskt-statuschip[data-total="true"]')))
  assert.equal(container.querySelectorAll('.dskt-overview > *').length, 3)
  assert.equal(container.querySelectorAll('.dskt-task').length, 2)
  assert.equal(container.querySelectorAll('.dskt-modelrow').length, 1)
  const text = container.textContent
  assert.match(text, /实现任务面板/)
  assert.match(text, /补充任务/)
  assert.doesNotMatch(text, /出错的任务|上月的旧任务/)
  assert.match(text, /6\.0K/)
  assert.ok(container.querySelector('.dskt-timeline'))
  assert.ok(container.querySelector('.dskt-hourmeta'))
})

test('conversation tasks view includes descendant subagent tasks', async () => {
  const data = payload()
  const now = Date.now()
  const parent = { ...data.tasks[0], status: 'idle', live: false, latestUserPromptAt: now - 60000 }
  const sub = {
    ...data.tasks[0],
    id: 'sess-sub:1',
    sessionId: 'sess-sub',
    parentSession: 'sess-1',
    isSubagent: true,
    origin: 'subagent',
    title: 'Agent lead sent a message: ',
    prompt: 'Agent lead sent a message: \n检查 SSH 配置',
    promptFull: 'Agent lead sent a message: \n检查 SSH 配置',
    status: 'running',
    live: true,
    latestUserPromptAt: now - 30000,
    usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 300, calls: 1 },
    calls: 1,
  }
  const grandchild = {
    ...sub,
    id: 'sess-grand:1',
    sessionId: 'sess-grand',
    parentSession: 'sess-sub',
    title: 'Agent lead sent a message:  · #2',
    prompt: 'Agent lead sent a message: \n汇总子代理结果',
    promptFull: 'Agent lead sent a message: \n汇总子代理结果',
    status: 'idle',
    live: false,
    latestUserPromptAt: now - 20000,
    usage: { input: 80, output: 20, cacheRead: 0, cacheWrite: 0, total: 200, calls: 1 },
  }
  data.tasks = [parent, data.tasks[1], data.tasks[2], sub, grandchild]
  const { container } = await renderSessionView({ data, sessionId: 'sess-1' })
  await act(async () => click(container.querySelector('.dskt-statuschip[data-total="true"]')))
  assert.equal(container.querySelectorAll('.dskt-task').length, 3)
  const text = container.textContent
  assert.match(text, /检查 SSH 配置/)
  assert.match(text, /汇总子代理结果/)
  assert.doesNotMatch(text, /Agent lead sent a message:/)
  assert.match(text, /子代理/)
})

test('incomplete tasks show a continue warning', async () => {
  const data = payload()
  data.tasks[0].status = 'incomplete'
  const { container } = await renderSessionView({ data, sessionId: 'sess-1' })
  await act(async () => click(container.querySelector('.dskt-statuschip[data-total="true"]')))
  const card = container.querySelector('.dskt-task[data-status="incomplete"]')
  assert.ok(card)
  assert.match(card.textContent, /待继续/)
  assert.match(card.textContent, /输出达到 token 上限/)
  assert.ok(card.querySelector('.dskt-warning-line'))
  assert.equal(card.querySelector('.dskt-error-line'), null)
})

test('status filter defaults to Running and manual choices survive a poll', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const { container, state } = await renderPanel()
  const select = container.querySelector('.dskt-select')
  assert.equal(select.value, 'running')
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.querySelector('.dskt-task').textContent, /实现任务面板/)
  await act(async () => {
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.equal(container.querySelectorAll('.dskt-task').length, 3)
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  state.data = structuredClone(state.data)
  await act(async () => poll())
  assert.equal(container.querySelector('.dskt-select').value, 'all')
  assert.equal(container.querySelectorAll('.dskt-task').length, 3)
})

test('a new panel opens on Running and gives a clear empty state', async () => {
  const data = payload()
  data.tasks[0].status = 'idle'
  data.tasks[0].live = false
  const { container } = await renderPanel({ data })
  assert.equal(container.querySelector('.dskt-select').value, 'running')
  assert.equal(container.querySelectorAll('.dskt-task').length, 0)
  assert.match(container.textContent, /当前范围内没有运行中的任务/)
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
})

test('a poll across day boundaries keeps the card, focus and scroll anchor', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const { container, state, posts } = await renderPanel()
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const root = container.querySelector('.dskt-root')
  // All keeps a task visible when its prompt time crosses a day boundary.
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const card = root.querySelector('.dskt-task')
  const icon = card.querySelector('.dskt-iconbtn')
  icon.focus()
  root.scrollTop = 240
  const next = structuredClone(state.data)
  next.tasks[0].latestUserPromptAt -= 86400000
  next.tasks[0].note = '外部更新'
  next.tasks[0].title = '跨天更新'
  card.getBoundingClientRect = () => ({ top: card.textContent.includes('跨天更新') ? 100 : 60 })
  state.data = next
  await act(async () => poll())
  assert.equal(root.querySelector('.dskt-task'), card)
  assert.match(card.textContent, /跨天更新/)
  assert.equal(document.activeElement, card.querySelector('.dskt-iconbtn'))
  assert.equal(root.scrollTop, 280)
  assert.deepEqual(posts, [])
  state.data = structuredClone(next)
  state.data.tasks[0].status = 'idle'
  state.data.tasks[0].live = false
  state.data.tasks[0].latestUserPromptAt = Date.now()
  await act(async () => poll())
  assert.equal(root.querySelector('.dskt-task'), null)
  await act(async () => click(root.querySelector('.dskt-statuschip[data-tone="brand"]')))
  assert.ok(root.querySelector('.dskt-task'))
})

test('the scheduled tasks section keeps its own collapse control', async () => {
  const { container } = await renderPanel()
  const button = container.querySelector('.dskt-section-head .dskt-toggle')
  assert.ok(button)
  assert.equal(button.textContent, '收起')
  assert.equal(button.getAttribute('title'), '收起定时任务')
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  await act(async () => click(button))
  assert.equal(container.querySelector('.dskt-sched'), null)
  assert.equal(button.textContent, '展开')
  assert.equal(button.getAttribute('title'), '展开定时任务')
  assert.equal(button.getAttribute('aria-expanded'), 'false')
})

test('period filters use the prompt timestamp even for running tasks', async () => {
  const data = payload()
  data.tasks[0].latestUserPromptAt = Date.now() - 2 * 86400000
  const { container } = await renderPanel({ data })
  assert.equal(container.querySelectorAll('.dskt-task').length, 0)
  assert.match(container.textContent, /当前范围内没有运行中的任务/)
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.textContent, /实现任务面板/)
})

test('tasks sort by latest user prompt time and remain stable across unchanged polls', async (t) => {
  const timer = t.mock.method(globalThis, 'setInterval', () => 1)
  const data = payload()
  data.tasks[0].latestUserPromptAt = 100
  data.tasks[1].latestUserPromptAt = 200
  data.tasks[2].latestUserPromptAt = 200
  const { container, state } = await renderPanel({ data })
  const select = container.querySelector('.dskt-select')
  await act(async () => {
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const titles = () => [...container.querySelectorAll('.dskt-task .dskt-task-title')].map((el) => el.textContent)
  assert.deepEqual(titles(), ['上月的旧任务', '出错的任务', '实现任务面板'])
  const poll = timer.mock.calls.find(({ arguments: args }) => args[1] === 1000).arguments[0]
  const next = structuredClone(state.data)
  next.tasks[0].updatedAt = Date.now() + 999999
  next.tasks[0].usage.total = 999999
  next.tasks[0].status = 'error'
  next.tasks.reverse()
  state.data = next
  await act(async () => poll())
  assert.deepEqual(titles(), ['上月的旧任务', '出错的任务', '实现任务面板'])
})

test('tasks without a user prompt sort after prompted tasks', async () => {
  const data = payload()
  data.tasks[0].latestUserPromptAt = null
  data.tasks[1].latestUserPromptAt = null
  const { container } = await renderPanel({ data })
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const titles = [...container.querySelectorAll('.dskt-task .dskt-task-title')].map((el) => el.textContent)
  assert.equal(titles[0], '出错的任务')
  assert.equal(titles[1], '实现任务面板')
  assert.equal(titles[2], '上月的旧任务')
})

test('polling pauses for hidden documents and offscreen panels and resumes once', async (t) => {
  let notify, requests = 0
  const timers = new Set()
  t.mock.method(globalThis, 'setInterval', (fn, ms) => { if (ms === 5000) timers.add(fn); return fn })
  t.mock.method(globalThis, 'clearInterval', (fn) => timers.delete(fn))
  window.IntersectionObserver = class {
    constructor(callback) { notify = (visible) => callback([{ isIntersecting: visible }]) }
    observe() {}
    disconnect() {}
  }
  t.after(() => { delete window.IntersectionObserver; delete document.hidden })
  const { container } = await renderPanel({ fetchImpl: async () => {
    requests++
    return { ok: true, json: async () => ({ tasks: [] }) }
  } })
  assert.equal(requests, 0)
  assert.ok(container.querySelector('.dskt-skeleton'))
  await act(async () => notify(true))
  assert.equal(requests, 1)
  assert.equal(timers.size, 1)
  const hide = (hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  hide(true)
  assert.equal(timers.size, 0)
  notify(false)
  hide(false)
  assert.equal(requests, 1)
  await act(async () => { notify(true); notify(true) })
  assert.equal(requests, 2)
  assert.equal(timers.size, 1)
  assert.equal(container.querySelector('.dskt-skeleton'), null)
})

test('timeline groups tasks by day and hour', async () => {
  const data = payload()
  data.tasks[0].latestUserPromptAt = Date.now()
  const { container } = await renderPanel({ data })
  await act(async () => {
    const select = container.querySelector('.dskt-select')
    select.value = 'all'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.ok(container.querySelectorAll('.dskt-dayhead').length >= 2)
  assert.ok(container.querySelectorAll('.dskt-hourgroup').length >= 1)
})

test('hour labels stay inline beside the marker and current hour is marked', async () => {
  const data = payload()
  data.tasks[0].latestUserPromptAt = Date.now()
  const { container } = await renderPanel({ data })
  const hour = container.querySelector('.dskt-hourgroup')
  assert.ok(hour, 'hour group rendered')
  const label = hour.querySelector('.dskt-hourtime')
  assert.ok(label, 'hour label is attached to the hour group')
  assert.equal(hour.getAttribute('data-current'), 'true')
  assert.ok(container.querySelectorAll('.dskt-hourgroup[data-current="true"]').length >= 1)
  assert.equal(hour.children[0].className, 'dskt-hourtime')
  assert.match(label.textContent, /^\d{2}:\d{2}$/)
})

test('timeline rail, hour markers, task dots and day dots share one centre line', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-styles').textContent
  assert.match(css, /\.dskt-timeline\{--dskt-rail-x:4px;[^}]*background-position:left calc\(var\(--dskt-rail-x\) - 1px\) top/)
  assert.match(css, /\.dskt-dayitem,\.dskt-hourgroup\{[^}]*margin-left:var\(--dskt-rail-x\)/)
  assert.match(css, /\.dskt-hourgroup::after\{[^}]*left:-5px;top:50%;width:10px;height:10px;[^}]*transform:translateY\(-50%\)/)
  assert.match(css, /\.dskt-node\{[^}]*left:-6px;top:19px;width:8px;height:8px;[^}]*border:2px solid/)
})

test('delta badges animate by direction and respect reduced motion', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-styles').textContent
  assert.match(css, /\.dskt-delta-up\{[^}]*animation-name:dskt-delta-up/)
  assert.match(css, /\.dskt-delta-down\{[^}]*animation-name:dskt-delta-down/)
  assert.match(css, /@keyframes dskt-delta-up\{/)
  assert.match(css, /@keyframes dskt-delta-down\{/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\{\.dskt-delta\{animation:none\}\}/)
})

test('hour anchors include the date outside Today', async () => {
  const data = payload()
  const now = new Date()
  data.tasks[0].latestUserPromptAt = now.getTime()
  data.tasks[2].latestUserPromptAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 14, 30).getTime()
  const { container } = await renderPanel({ data })
  const labels = () => [...container.querySelectorAll('.dskt-hourtime')].map((el) => el.textContent)
  assert.ok(labels().every((label) => /^\d{2}:\d{2}$/.test(label)), labels().join(', '))
  await act(async () => click(container.querySelectorAll('.dskt-tab')[1]))
  const weekLabels = labels()
  assert.ok(weekLabels.some((label) => new RegExp(`^\\d{2}-\\d{2} \\d{2}:00$`).test(label)), weekLabels.join(', '))
  await act(async () => click(container.querySelectorAll('.dskt-tab')[2]))
  assert.ok(labels().some((label) => new RegExp(`^\\d{2}-\\d{2} \\d{2}:00$`).test(label)), labels().join(', '))
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.ok(labels().some((label) => new RegExp(`^\\d{2}-\\d{2} \\d{2}:00$`).test(label)), labels().join(', '))
})

test('hour anchors include the year for tasks from another year', async () => {
  const now = new Date()
  const data = payload()
  data.tasks[0].latestUserPromptAt = new Date(now.getFullYear() - 1, 11, 22, 14, 15).getTime()
  const { container } = await renderPanel({ data })
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const labels = [...container.querySelectorAll('.dskt-hourtime')].map((el) => el.textContent)
  assert.ok(labels.includes(`${now.getFullYear() - 1}-12-22 14:00`), labels.join(', '))
})
