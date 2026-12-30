import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  activeDateKeys, buildDailyMarkdown, buildPeriodSummaryMarkdown, dailyReportPath, isValidDateKey,
  filterTasksBySearch, filterTasksByStatus, localDateKey, periodDates, tasksForDate, tasksForPeriod,
  todayDateKey, writeDailyMarkdown,
} from '../lib/daily.js'

const localTime = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

function sampleTasks() {
  return [
    {
      id: 's1:1', sessionId: 's1', title: '修复登录问题', cwd: '/repo/app', prompt: '修复登录问题', status: 'idle',
      latestUserPromptAt: localTime(25, 9, 30), createdAt: localTime(25, 9, 30),
      note: '记得复查', lastAnswer: '已修复并补充测试', isSubagent: false,
      usage: { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, total: 20 },
      models: [{ provider: 'self', model: 'deepseek-v4.1-flash', calls: 2, usage: { total: 20 } }],
      todo: { total: 2, completed: 1, inProgress: 0, pending: 1, items: [
        { content: '排查原因', status: 'completed' }, { content: '补测试', status: 'pending' },
      ] },
    },
    {
      id: 's2:1', sessionId: 's2', title: '写周报', cwd: '/repo/docs', prompt: '写周报', status: 'error',
      latestUserPromptAt: localTime(25, 14), createdAt: localTime(25, 14),
      note: null, lastAnswer: null, isSubagent: true,
      usage: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, total: 30 },
      models: [{ provider: 'codeplan', model: 'azure/gpt-6.3-astra', calls: 1, usage: { total: 30 } }],
      todo: null,
    },
    {
      id: 's3:1', sessionId: 's3', title: '昨天的任务', cwd: '/repo/app', prompt: '昨天的任务', status: 'idle',
      latestUserPromptAt: localTime(24, 10), createdAt: localTime(24, 10),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 },
      models: [],
    },
  ]
}

test('daily Markdown groups one local day by project and records work details', () => {
  const markdown = buildDailyMarkdown(sampleTasks(), '2026-12-25', { now: new Date(2026, 11, 25, 20, 5) })
  assert.match(markdown, /^# 2026-12-25 工作记录/)
  assert.match(markdown, /- 任务数：2/)
  assert.match(markdown, /- 会话数：2/)
  assert.match(markdown, /- 状态：已完成 1、出错 1/)
  assert.match(markdown, /- Tokens：50（输入 30 \/ 输出 15 \/ 缓存 5）/)
  assert.match(markdown, /### \/repo\/app/)
  assert.match(markdown, /#### 09:30 · 修复登录问题/)
  assert.match(markdown, /- 备注：记得复查/)
  assert.match(markdown, /- 结果：已修复并补充测试/)
  assert.match(markdown, /- 待办：补测试/)
  assert.match(markdown, /- 来源：子代理任务/)
  assert.match(markdown, /#### 14:00 · 写周报/)
  assert.doesNotMatch(markdown, /昨天的任务/)
  assert.ok(markdown.indexOf('### /repo/app') < markdown.indexOf('### /repo/docs'))
  assert.ok(markdown.endsWith('\n'))
})

test('daily date helpers and report files use a local year/month/day tree', async () => {
  const timestamp = localTime(25, 9)
  assert.equal(localDateKey(timestamp), '2026-12-25')
  assert.equal(todayDateKey(new Date(timestamp)), '2026-12-25')
  assert.equal(isValidDateKey('2026-12-25'), true)
  assert.equal(isValidDateKey('2026-02-30'), false)
  assert.equal(isValidDateKey('2026/12/25'), false)
  assert.equal(tasksForDate(sampleTasks(), '2026-12-25').length, 2)

  const root = await mkdtemp(join(tmpdir(), 'dsh-tasks-daily-'))
  const markdown = buildDailyMarkdown(sampleTasks(), '2026-12-25')
  const first = await writeDailyMarkdown(root, '2026-12-25', markdown)
  assert.equal(first.written, true)
  assert.equal(first.path, dailyReportPath(root, '2026-12-25'))
  assert.equal(first.path, join(root, '2026', '12', '2026-12-25.md'))
  assert.equal(await readFile(first.path, 'utf8'), markdown)
  const second = await writeDailyMarkdown(root, '2026-12-25', markdown)
  assert.equal(second.written, false)
  assert.equal(second.path, first.path)
})

test('period helpers cover today, week, month and the summary overview', () => {
  const now = new Date(2026, 11, 25, 20)
  assert.deepEqual(periodDates('today', now), ['2026-12-25'])
  assert.deepEqual(periodDates('week', now), [
    '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25',
  ])
  const month = periodDates('month', now)
  assert.equal(month[0], '2026-12-01')
  assert.equal(month.at(-1), '2026-12-25')
  assert.equal(month.length, 25)
  assert.deepEqual(periodDates('all', now), [])
  const tasks = sampleTasks()
  assert.equal(tasksForPeriod(tasks, 'today', now).length, 2)
  assert.equal(tasksForPeriod(tasks, 'week', now).length, 3)
  assert.equal(tasksForPeriod(tasks, 'month', now).length, 3)
  assert.equal(tasksForPeriod(tasks, 'all', now).length, 3)
  assert.deepEqual(periodDates('all', now, tasks), ['2026-12-24', '2026-12-25'])
  assert.deepEqual(activeDateKeys(tasks), ['2026-12-24', '2026-12-25'])
  const summary = buildPeriodSummaryMarkdown(tasks, 'week', { now })
  assert.match(summary, /^# 2026-12-21 ~ 2026-12-25 工作概览/)
  assert.match(summary, /周期：本周，共 3 个任务/)
  assert.match(summary, /- 任务数：3/)
})

test('status and search filters narrow the Insight input tasks', () => {
  const now = new Date(2026, 11, 25, 20)
  const tasks = sampleTasks()
  const errors = filterTasksByStatus(tasks, 'error')
  assert.deepEqual(errors.map((task) => task.title), ['写周报'])
  assert.deepEqual(filterTasksByStatus(tasks, 'running'), [])
  const withApproval = [...tasks, { ...tasks[0], id: 's4:1', title: '待审批任务', status: 'approval' }]
  assert.deepEqual(filterTasksByStatus(withApproval, 'running').map((task) => task.title), ['待审批任务'])
  assert.deepEqual(filterTasksBySearch(tasks, '周报').map((task) => task.title), ['写周报'])
  assert.deepEqual(filterTasksBySearch(tasks, '/repo/docs').map((task) => task.title), ['写周报'])
  assert.deepEqual(filterTasksBySearch(tasks, 'azure/gpt').map((task) => task.title), ['写周报'])
  const filteredSummary = buildPeriodSummaryMarkdown(errors, 'today', { now })
  assert.match(filteredSummary, /共 1 个任务/)
  assert.match(filteredSummary, /出错 1/)
  assert.doesNotMatch(filteredSummary, /已完成/)
})

test('manual todo tasks use the todo status label in daily work logs', () => {
  const now = new Date(2026, 11, 25, 20)
  const task = {
    ...sampleTasks()[0],
    id: 'todo:1',
    title: '整理文档',
    status: 'todo',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    models: [],
  }
  const markdown = buildDailyMarkdown([task], '2026-12-25', { now })
  assert.match(markdown, /状态：待办 1/)
  assert.match(markdown, /整理文档/)
})
