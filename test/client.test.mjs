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

function makeHost({ workspace } = {}) {
  const locales = new Map()
  const registrations = []
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    get(key) { return key === 'uiWorkspace' ? workspace : undefined },
    locale: {
      register(ns, dicts) { locales.set(ns, dicts); return () => {} },
      bind(ns) { return (key) => locales.get(ns)?.zh?.[key] ?? key },
      getSnapshot() { return { active: 'zh', revision: 0 } },
    },
    slots: {
      inject(name, callback) { return callback() },
      register(options, component) {
        registrations.push({ options, component, slot: options.name })
        return () => {}
      },
    },
  }
  return { ctx, locales, registrations, dispose: () => { while (disposers.length) { try { disposers.pop()() } catch {} } } }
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

async function renderPanel({ data = payload(), fetchImpl, workspace } = {}) {
  const posts = []
  const state = { data }
  const fetcher = fetchImpl ?? (async (url, init) => {
    if (String(url).startsWith('https://dummyjson.com/quotes/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ quote: 'Stay hungry, stay foolish.', author: 'Steve Jobs' }),
      }
    }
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
  const host = makeHost({ workspace })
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
  return { container, root, posts, state }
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
  assert.equal(registration.id, 'dsh-tasks-plugin')
  assert.equal(plugin.name, 'dsh-tasks-plugin')
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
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
  assert.match(text, /空闲 10 秒/)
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

test('header shows the English quote without the task-count lead', async () => {
  const { container } = await renderPanel()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const subtitle = container.querySelector('.dskt-header .dskt-sub')
  assert.ok(subtitle)
  assert.doesNotMatch(subtitle.textContent, /每次对话是一个任务|共 3 个/)
  assert.doesNotMatch(subtitle.textContent, /运行中|running/i)
  assert.match(subtitle.textContent, /Stay hungry, stay foolish\./)
  assert.match(subtitle.textContent, /Steve Jobs/)
  assert.ok(subtitle.querySelector('.dskt-quote'))
})

test('header uses the same quote URL for the entire local day', async () => {
  const quoteUrls = []
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://dummyjson.com/quotes/')) {
      quoteUrls.push(String(url))
      return { ok: true, status: 200, json: async () => ({ quote: 'A daily quote.', author: 'Daily Author' }) }
    }
    return { ok: true, status: 200, json: async () => payload() }
  }
  const first = await renderPanel({ fetchImpl })
  const second = await renderPanel({ fetchImpl })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(quoteUrls.length, 2)
  assert.equal(quoteUrls[0], quoteUrls[1])
  assert.match(quoteUrls[0], /^https:\/\/dummyjson\.com\/quotes\/\d+$/)
  assert.match(first.container.querySelector('.dskt-header .dskt-sub').textContent, /A daily quote\./)
  assert.match(second.container.querySelector('.dskt-header .dskt-sub').textContent, /A daily quote\./)
})

test('header omits the quote when the quote request fails', async () => {
  let quoteRequests = 0
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://dummyjson.com/quotes/')) {
      quoteRequests += 1
      throw new Error('quote API unavailable')
    }
    return { ok: true, status: 200, json: async () => payload() }
  }
  const { container } = await renderPanel({ fetchImpl })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(quoteRequests, 1)
  assert.equal(container.querySelector('.dskt-header .dskt-quote'), null)
  assert.equal(container.querySelector('.dskt-header .dskt-sub'), null)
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

test('Models panel keeps the model name, token total and speed on one line', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-plugin-styles').textContent
  assert.match(css, /\.dskt-modelrow-top\{[^}]*flex-wrap:nowrap/)
  assert.match(css, /\.dskt-modelrow-name\{[^}]*white-space:nowrap/)
  assert.match(css, /\.dskt-modelrow-val\{[^}]*flex-wrap:nowrap[^}]*flex:none/)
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
  assert.equal([...timers.values()].includes(10000), false)
  const poll = [...timers].find(([, ms]) => ms === 1000)?.[0]
  assert.ok(poll)
  const next = structuredClone(state.data)
  next.tasks[0].status = 'idle'
  next.tasks[0].live = false
  state.data = next
  await act(async () => poll())
  assert.ok(intervals.includes(10000), intervals.join(', '))
  assert.equal([...timers.values()].includes(1000), false)
  assert.equal([...timers.values()].includes(10000), true)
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
  const errorChip = chips().find((el) => el.getAttribute('data-tone') === 'error')
  assert.ok(errorChip, 'status chip rendered')
  await act(async () => click(errorChip))
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.querySelector('.dskt-task').textContent, /出错的任务/)
  assert.equal(container.querySelector('.dskt-statuschip[data-active="true"]').getAttribute('data-tone'), 'error')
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
  assert.equal(button.textContent, '收起详情')
  await act(async () => click(button))
  assert.equal(container.querySelector('.dskt-sched'), null)
  assert.equal(button.textContent, '展开详情')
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
  t.mock.method(globalThis, 'setInterval', (fn, ms) => { if (ms === 10000) timers.add(fn); return fn })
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
  const css = container.ownerDocument.getElementById('dsh-tasks-plugin-styles').textContent
  assert.match(css, /\.dskt-timeline\{--dskt-rail-x:4px;[^}]*background-position:left calc\(var\(--dskt-rail-x\) - 1px\) top/)
  assert.match(css, /\.dskt-dayitem,\.dskt-hourgroup\{[^}]*margin-left:var\(--dskt-rail-x\)/)
  assert.match(css, /\.dskt-hourgroup::after\{[^}]*left:-5px;top:50%;width:10px;height:10px;[^}]*transform:translateY\(-50%\)/)
  assert.match(css, /\.dskt-node\{[^}]*left:-6px;top:19px;width:8px;height:8px;[^}]*border:2px solid/)
})

test('delta badges animate by direction and respect reduced motion', async () => {
  const { container } = await renderPanel()
  const css = container.ownerDocument.getElementById('dsh-tasks-plugin-styles').textContent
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
