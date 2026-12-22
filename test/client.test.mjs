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

function makeHost() {
  const locales = new Map()
  const registrations = []
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    get() { return undefined },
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
    tags: ['视频', '重要'],
    scheduled: [{ id: 's1', title: '每日巡检', kind: 'cron', expression: '0 9 * * *', timeZone: 'Asia/Shanghai', status: 'active', scheduledAt: new Date(now + 3600000).toISOString(), lastDelivery: { deliveredAt: new Date(now).toISOString(), targetSessionId: 'sess-1' } }],
    stats: {},
    error: null,
    tasks: [
      {
        id: 'sess-1', title: '实现任务面板', cwd: '/home/u/code', createdAt: now - 3600000, updatedAt: now - 60000,
        status: 'running', live: true, error: null, turns: 2, turnsStarted: 2, steps: 9, toolCalls: 14, calls: 9,
        usage: { input: 1000, output: 500, cacheRead: 4000, cacheWrite: 0, total: 5500, calls: 9 },
        models: [{ provider: 'kmd', model: 'deepseek-v4.1-flash', calls: 9, usage: { input: 1000, output: 500, cacheRead: 4000, cacheWrite: 0, total: 5500, calls: 9 } }],
        tags: ['视频'], note: '复查一下', prompt: '做个任务面板', lastAnswer: '完成',
        todo: { total: 3, completed: 1, inProgress: 1, pending: 1, items: [{ content: '写代码', status: 'in_progress' }, { content: '测试', status: 'pending' }], updatedAt: now },
      },
      {
        id: 'sess-2', title: '上月的旧任务', cwd: '/home/u/old', createdAt: now - 40 * 86400000, updatedAt: now - 40 * 86400000,
        status: 'idle', live: false, error: null, turns: 1, turnsStarted: 1, steps: 3, toolCalls: 2, calls: 3,
        usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150, calls: 3 },
        models: [{ provider: 'kso', model: 'azure/gpt-6.1-terra', calls: 3, usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150, calls: 3 } }],
        tags: ['重要'], note: null, prompt: '旧任务', lastAnswer: '好', todo: null,
      },
      {
        id: 'sess-3', title: '出错的任务', cwd: '/home/u/code', createdAt: now - 172800000, updatedAt: now - 172800000,
        status: 'error', live: false, error: 'ECONNRESET', turns: 1, turnsStarted: 1, steps: 1, toolCalls: 0, calls: 1,
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15, calls: 1 },
        models: [], tags: [], note: null, prompt: 'x', lastAnswer: null, todo: null,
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

async function renderPanel({ data = payload(), fetchImpl } = {}) {
  const posts = []
  const state = { data }
  const fetcher = fetchImpl ?? (async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push(body)
      const next = JSON.parse(JSON.stringify(state.data))
      const target = next.tasks.find((t) => t.id === body.id)
      if (body.op === 'setTags' && target) {
        target.tags = body.tags
        next.tags = [...new Set(next.tasks.flatMap((t) => t.tags))]
      }
      if (body.op === 'setNote' && target) target.note = body.note
      state.data = next
      return { ok: true, status: 200, json: async () => next }
    }
    return { ok: true, status: 200, json: async () => state.data }
  })
  const { plugin } = setup({ fetchImpl: fetcher })
  const host = makeHost()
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

function setTextareaValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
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

test('panel shows current tasks with status, tokens, models and todo', async () => {
  const { container } = await renderPanel()
  const text = container.textContent
  assert.match(text, /任务/)
  assert.match(text, /实现任务面板/)
  assert.match(text, /运行中/)
  assert.match(text, /kmd\/deepseek-v4\.1-flash/)
  assert.match(text, /5\.5K/)
  assert.match(text, /写代码/)
  assert.doesNotMatch(text, /上月的旧任务/)
  assert.match(text, /每日巡检/)
})

test('period tabs switch between current, week, month and all', async () => {
  const { container } = await renderPanel()
  const buttons = () => [...container.querySelectorAll('.dskt-tab')]
  assert.equal(buttons().length, 4)
  await act(async () => click(buttons()[2]))
  assert.match(container.textContent, /出错的任务/)
  assert.doesNotMatch(container.textContent, /上月的旧任务/)
  await act(async () => click(buttons()[3]))
  assert.match(container.textContent, /上月的旧任务/)
  assert.match(container.textContent, /出错的任务/)
})

test('tag editing adds a tag and posts setTags', async () => {
  const { container, posts } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  await act(async () => click(container.querySelector('.dskt-tasktag-add')))
  const input = container.querySelector('.dskt-tag-input')
  assert.ok(input, 'tag input opens after clicking +')
  await act(async () => setInputValue(input, '新标签'))
  await act(async () => {
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  assert.ok(posts.some((p) => p.op === 'setTags' && p.id === 'sess-1' && p.tags.includes('新标签')), JSON.stringify(posts))
  assert.ok(container.textContent.includes('#新标签'))
})

test('removing a tag via its × posts setTags without it', async () => {
  const { container, posts } = await renderPanel()
  const tag = [...container.querySelectorAll('.dskt-tasktag')].find((el) => el.textContent.startsWith('#视频'))
  assert.ok(tag)
  const remove = tag.querySelector('button')
  assert.ok(remove)
  await act(async () => click(remove))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  assert.ok(posts.some((p) => p.op === 'setTags' && p.id === 'sess-1' && !p.tags.includes('视频')), JSON.stringify(posts))
})

test('search filters by title and shows empty state', async () => {
  const { container } = await renderPanel()
  const search = container.querySelector('.dskt-search')
  await act(async () => setInputValue(search, 'zzz-no-match'))
  assert.match(container.textContent, /当前筛选条件下没有任务/)

  await act(async () => setInputValue(search, 'kmd'))
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  assert.match(container.textContent, /实现任务面板/)
  assert.doesNotMatch(container.textContent, /出错的任务/)
})

test('expanded detail saves a note', async () => {
  const { container, posts } = await renderPanel()
  const toggle = [...container.querySelectorAll('.dskt-toggle')].find((el) => el.textContent.includes('展开详情'))
  await act(async () => click(toggle))
  const textarea = container.querySelector('.dskt-note')
  assert.ok(textarea)
  await act(async () => setTextareaValue(textarea, '新的备注'))
  await act(async () => click(container.querySelector('.dskt-btn-primary')))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  assert.ok(posts.some((p) => p.op === 'setNote' && p.id === 'sess-1' && p.note === '新的备注'), JSON.stringify(posts))
})

test('error status renders and status select filters', async () => {
  const { container } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[2]))
  assert.match(container.textContent, /ECONNRESET/)
  const select = container.querySelector('.dskt-select')
  await act(async () => {
    select.value = 'error'
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.equal(container.querySelectorAll('.dskt-task').length, 1)
  assert.match(container.querySelector('.dskt-task').textContent, /出错的任务/)
})

test('refresh button requests the refresh query', async () => {
  const urls = []
  await renderPanel({
    fetchImpl: async (url) => {
      urls.push(url)
      return { ok: true, status: 200, json: async () => payload() }
    },
  })
  const refresh = [...dom.window.document.querySelectorAll('.dskt-btn')].find((el) => el.textContent === '刷新')
  assert.ok(refresh)
  await act(async () => click(refresh))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) })
  assert.ok(urls.some((url) => url.includes('refresh=1')), JSON.stringify(urls))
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
})

test('by-type view groups tasks by status and ignores the status filter', async () => {
  const { container } = await renderPanel()
  await act(async () => click(container.querySelectorAll('.dskt-tab')[3]))
  const typeTab = [...container.querySelectorAll('.dskt-viewtab')].pop()
  await act(async () => click(typeTab))
  const groups = [...container.querySelectorAll('.dskt-typegroup')]
  assert.ok(groups.length >= 1)
  assert.equal(container.querySelectorAll('.dskt-tagfilter').length, 0)
  const groupCount = container.querySelectorAll('.dskt-typegroup').length
  // Click the Error status chip: the board still shows every status group
  await act(async () => click([...container.querySelectorAll('.dskt-statuschip')].find((el) => el.getAttribute('data-tone') === 'error')))
  assert.equal(container.querySelectorAll('.dskt-typegroup').length, groupCount)
  assert.ok(container.querySelector('.dskt-typegroup[data-type="error"]'))
  assert.ok(container.querySelector('.dskt-typegroup[data-type="idle"]'))
})
