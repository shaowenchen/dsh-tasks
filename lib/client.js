/**
 * dsh-tasks — browser half.
 *
 * A sidebar entry ("Tasks") opening a main panel that lists every user prompt
 * turn as a task: live status, token usage and models,
 * period filters (today / this week / this month / all), status filters, and
 * detail views on a day/hour timeline. Data comes from
 * `api/dsh.tasks`; session logs are folded on the host.
 */
window.__ModuleLoader__.load({
  id: 'dsh-tasks',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const NS = 'dshTasks'
    const PANEL_ID = 'tasks'
    const API = 'api/dsh.tasks'
    const TODO_API_DOC = Object.freeze({
      service: 'dshTasks',
      description: 'Add and manage manual to-dos shown in the Tasks panel.',
      methods: {
        addTodo: 'addTodo({ title, note?, cwd?, sessionId?, source?, done? }) -> Promise<todo>',
        listTodos: 'listTodos() -> Promise<todo[]>',
        updateTodo: 'updateTodo(id, { title?, note?, cwd?, sessionId?, source?, done? }) -> Promise<todo>',
        deleteTodo: 'deleteTodo(id) -> Promise<{ id, deleted }>',
        assignTodo: 'assignTodo(id, { sessionId?, workspaceId? } | sessionId?) -> Promise<{ todo, sessionId, created, deleted }>',
      },
      http: 'POST /api/dsh.tasks with { op: "addTodo" | "listTodos" | "updateTodo" | "deleteTodo" | "assignTodo" | "describe" }',
      notes: 'title is required for addTodo; sessionId is optional and only links the to-do card to a session. assignTodo(id, { workspaceId }) creates a session in that workspace and removes the to-do on success.',
    })
    const EMPTY_PENDING_MAP = new Map()
    const EMPTY_PENDING_INTERACTIONS = {
      subscribe: () => () => {},
      getSnapshot: () => EMPTY_PENDING_MAP,
    }
    const LIVE_POSITION_KEY = 'dsh-tasks.live-panel.position'
    const LIVE_PINNED_KEY = 'dsh-tasks.live-panel.pinned'
    const LIVE_AUTO_MINIMIZE_MS = 10000

    function readLivePosition() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return null
        const raw = window.localStorage.getItem(LIVE_POSITION_KEY)
        if (!raw) return null
        const value = JSON.parse(raw)
        if (value && Number.isFinite(value.left) && Number.isFinite(value.top)) {
          return { left: value.left, top: value.top }
        }
      } catch { /* storage unavailable */ }
      return null
    }

    function saveLivePosition(position) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        window.localStorage.setItem(LIVE_POSITION_KEY, JSON.stringify(position))
      } catch { /* storage unavailable */ }
    }

    function readLivePinned() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return false
        return window.localStorage.getItem(LIVE_PINNED_KEY) === '1'
      } catch {
        return false
      }
    }

    function saveLivePinned(value) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        window.localStorage.setItem(LIVE_PINNED_KEY, value ? '1' : '0')
      } catch { /* storage unavailable */ }
    }

    function clampLivePosition(left, top, width, height) {
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0
      const maxLeft = Math.max(8, viewportWidth - width - 8)
      const maxTop = Math.max(8, viewportHeight - height - 8)
      return {
        left: Math.min(Math.max(8, Math.round(left)), maxLeft),
        top: Math.min(Math.max(8, Math.round(top)), maxTop),
      }
    }

    const STATUS_META = {
      todo: { color: 'var(--dsw-alias-brand-primary, #4d6bfe)', tone: 'brand' },
      running: { color: 'var(--dsw-alias-brand-primary, #4d6bfe)', tone: 'brand' },
      approval: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      answer: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      incomplete: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      idle: { color: 'var(--dsw-alias-state-success-primary, #2fb344)', tone: 'success' },
      error: { color: 'var(--dsw-alias-state-error-primary, #e5484d)', tone: 'error' },
      cancelled: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      interrupted: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      blank: { color: 'var(--dsw-alias-label-tertiary, #999)', tone: 'muted' },
    }

    const STATUS_ORDER = ['running', 'todo', 'approval', 'incomplete', 'idle', 'error', 'interrupted', 'cancelled']
    // The default Running filter also covers tasks waiting for an approval so
    // they stay visible; the Approval chip narrows to those tasks alone.
    const statusMatches = (filter, status) => filter === 'all' || status === filter
      || (filter === 'running' && status === 'approval')

    const ZH = {
      'panel.title': '任务',
      'panel.subtitleEmpty': '还没有任何对话任务',
      'panel.autoRefresh': '运行中 1 秒刷新 · 空闲 5 秒',
      'panel.updatedAt': '{time} 更新',
      'panel.search': '搜索标题、路径、模型…',
      'panel.loading': '正在扫描会话日志…',
      'panel.loadError': '加载失败：{message}',
      'panel.retry': '重试',
      'live.title': '任务',
      'live.empty': '暂无运行中、待审批或待回答的任务',
      'live.collapse': '收起',
      'live.expand': '展开',
      'live.autoApprove': '自动审批',
      'live.autoApproveOn': '自动审批已开启：自动允许待审批任务',
      'live.autoApproveOff': '自动审批已关闭：需要手动审批',
      'live.autoApproveHelp': '开启后自动允许需要审批的任务；关闭后需手动审批。',
      'live.pin': '固定展开',
      'live.pinHelp': '开启后保持展开；关闭时展开 10 秒后自动最小化。',
      'live.answerReminder': '有任务需要你回答，点击展开',
      'live.drag': '拖动调整位置',
      'config.summary': '悬浮任务面板',
      'config.enable.title': '启用悬浮任务面板',
      'config.enable.description': '总开关。关闭后所有页面均不显示悬浮任务面板。',
      'config.home.title': '首页显示',
      'config.home.description': '在未打开会话的首页（新会话页）显示悬浮面板。',
      'config.conversation.title': '会话页面显示',
      'config.conversation.description': '在查看会话时显示悬浮面板。',
      'config.plugins.title': '插件页面显示',
      'config.plugins.description': '在插件管理页面显示悬浮面板。',
      'config.other.title': '其他页面显示',
      'config.other.description': '在 Tasks、Automation tasks、Files 等其他页面显示悬浮面板。',
      'config.autoApprove.title': '自动审批',
      'config.autoApprove.description': '由 Host 自动允许待审批请求（服务端行为，不依赖页面）。',
      'config.conversationTasks.title': '会话中的 Tasks 显示',
      'config.conversationTasks.description': '在会话页面显示 Tasks 视图；关闭后会话中不再显示 Tasks 标签。',
      'config.dailyAuto.title': '自动记录每日工作',
      'config.dailyAuto.description': '自动把当天的任务写入 Markdown 工作记录（约 30 秒更新一次）。',
      'config.dailyDir.title': 'Record 输出目录',
      'config.dailyDir.description': '留空使用 $DSH_HOME/tasks-daily；可填写绝对路径、~/ 开头的路径，或相对 DSH_HOME 的路径。',
      'config.save': '保存',
      'config.unavailable': '当前无法读取插件配置',
      'daily.switch': 'Record',
      'daily.switchHint': '自动把当天任务写入 $DSH_HOME/tasks-daily/YYYY/MM/YYYY-MM-DD.md（默认 ~/.dsh/tasks-daily）',
      'summary.button': 'Insights',
      'summary.working': '生成中…',
      'summary.hint': '按当前筛选条件生成 Insights 并写入 tasks-daily 会话',
      'summary.failed': '无法生成 Insights：{message}',
      'config.failed': '保存配置失败：{message}',
      'chart.title': '每日统计',
      'chart.titleToday': '今日按小时统计',
      'chart.empty': '所选时段暂无数据',
      'chart.total': '合计 {value}',
      'chart.metric.tasks': '任务',
      'chart.metric.tokens': 'Tokens',
      'chart.metric.duration': '时长',
      'chart.metric.calls': '调用',
      'chart.tooltip': '{date} · {tasks} 个任务 · {tokens} tokens · 时长 {duration} · {calls} 次调用',
      'period.today': '今天',
      'period.week': '本周',
      'period.weekShort': '本周',
      'period.month': '本月',
      'period.monthShort': '本月',
      'period.all': '全部',
      'status.all': '全部状态',
      'status.allShort': '全部',
      'status.total': '总数',
      'status.filterLabel': '状态筛选',
      'status.todo': '待办',
      'status.running': '运行中',
      'status.approval': '待审批',
      'status.answer': '待回答',
      'status.incomplete': '待继续',
      'status.incompleteShort': '待继续',
      'status.idle': '已完成',
      'status.error': '出错',
      'status.cancelled': '已取消',
      'status.interrupted': '已中断',
      'stat.total': 'Tokens',
      'stat.calls': '模型调用',
      'stat.input': '输入',
      'stat.output': '输出',
      'stat.cacheRead': '缓存读',
      'stat.cacheWrite': '缓存写',
      'stat.cached': 'Cached',
      'status.showAll': '显示全部状态',
      'status.filterHint': '只看{status}',
      'stat.sessions': '任务数',
      'stat.running': '运行中',
      'stat.models': '模型种类',
      'stat.cacheRate': '缓存占比',
      'models.title': '模型',
      'models.empty': '暂无模型记录',
      'models.calls': '{calls} 次',
      'models.speed': '{speed} tok/s',
      'models.speedTitle': '输出速度：{speed} tok/s · 生成耗时 {seconds} 秒（按 assistant/message 的计时 stream 首尾时间戳计算，不含工具执行时间）',
      'models.liveSpeedTitle': '实时输出速度：{speed} tok/s · 当前全部运行中会话的实时速度按模型直接求和（停下/结束不计入）',
      'models.taskLiveSpeedTitle': '实时输出速度：{speed} tok/s · 本任务最近 {seconds} 秒滑动窗口',
      'task.tokens': '{total} tokens',
      'task.turns': '{turns} 轮',
      'task.steps': '{steps} 步',
      'task.tools': '{tools} 次工具',
      'task.created': '创建 {time}',
      'task.updated': '更新 {time}',
      'task.openAction': '打开',
      'task.todoDone': '完成',
      'task.todoReopen': '重新打开',
      'task.todoDelete': '删除',
      'task.todoFailed': '待办操作失败：{message}',
      'todo.assign': '发送',
      'todo.assignAction': '发送到会话',
      'todo.assignTitle': '选择工作空间',
      'todo.assignHint': '选择工作空间目录，待办会发送到该目录下的新会话。',
      'todo.assignSearch': '搜索工作空间…',
      'todo.noWorkspaces': '没有可用工作空间',
      'todo.sessionTitle': '选择会话',
      'todo.sessionHint': '选择已有会话，或新建会话处理该待办。',
      'todo.sessionSearch': '搜索会话…',
      'todo.newSession': '新建',
      'todo.newSessionTitle': '新建会话',
      'todo.noSessions': '该工作空间暂无未归档会话',
      'todo.back': '返回',
      'todo.assignBusy': '发送中…',
      'todo.assignFailed': '发送失败：{message}',
      'todo.close': '关闭',
      'task.noTitle': '未命名会话',
      'task.subagent': '子代理',
      'approval.tool': '工具 {toolName} 请求审批',
      'approval.allow': '允许',
      'approval.reject': '拒绝',
      'approval.failed': '审批操作失败，请重试',
      'answer.remind': '需要你回答，前往会话处理',
      'answer.open': '打开',
      'answer.openTitle': '前往会话',
      'task.expand': '展开详情',
      'task.collapse': '收起详情',
      'task.promptEmpty': '暂无用户 Prompt',
      'task.error': '错误：{message}',
      'task.incompleteHint': '输出达到 token 上限，回复被截断；Host 会先压缩再自动发送 continue，若仍未完成请手动发送。',
      'meta.updated': '更新',
      'meta.created': '创建',
      'meta.id': 'ID',
      'task.tokensLabel': 'Token',
      'task.inLabel': '输入',
      'task.outLabel': '输出',
      'task.cacheLabel': 'Cached',
      'task.cacheWriteLabel': '缓存写',
      'task.callsLabel': '调用',
      'scheduled.title': '定时任务',
      'scheduled.empty': '没有定时任务',
      'scheduled.active': '运行中',
      'scheduled.paused': '已暂停',
      'scheduled.ended': '已结束',
      'scheduled.kind.cron': 'Cron',
      'scheduled.kind.daily': '每天',
      'scheduled.kind.weekly': '每周',
      'scheduled.kind.every': '间隔',
      'scheduled.kind.at': '定时',
      'scheduled.kind.after': '延迟',
      'scheduled.kind.rrule': '重复规则',
      'scheduled.next': '下次 {time}',
      'scheduled.hide': '收起',
      'scheduled.show': '展开',
      'scheduled.hideTitle': '收起定时任务',
      'scheduled.showTitle': '展开定时任务',
      'day.today': '今天',
      'day.yesterday': '昨天',
      'day.noPrompt': '暂无用户 Prompt',
      'day.count': '{count} 个任务',
      'day.tokens': '{tokens} tokens',
      'day.duration': '时长 {duration}',
      'empty.filtered': '当前筛选条件下没有任务',
      'empty.running': '当前范围内没有运行中的任务',
      'empty.period': '这个时间段内没有任务',
      'empty.today': '今天没有对话任务',
      'live.badge': '在线',
      'delta.taskOne': '任务',
      'delta.tasks': '任务',
      'delta.tokenOne': 'token',
      'delta.tokens': 'tokens',
    }

    const EN = {
      'panel.title': 'Tasks',
      'panel.subtitleEmpty': 'No prompt tasks yet',
      'panel.autoRefresh': '1s while running · 5s when idle',
      'panel.updatedAt': 'Updated {time}',
      'panel.search': 'Search title, path, models…',
      'panel.loading': 'Scanning session logs…',
      'panel.loadError': 'Load failed: {message}',
      'panel.retry': 'Retry',
      'live.title': 'Tasks',
      'live.empty': 'Nothing running, awaiting approval, or awaiting answer',
      'live.collapse': 'Collapse',
      'live.expand': 'Expand',
      'live.autoApprove': 'Auto-approve',
      'live.autoApproveOn': 'Auto-approve is on: allow pending approval tasks automatically',
      'live.autoApproveOff': 'Auto-approve is off: approvals need manual action',
      'live.autoApproveHelp': 'When on, pending approval tasks are allowed automatically; when off, approvals need manual action.',
      'live.pin': 'Pin open',
      'live.pinHelp': 'When on, keep the panel expanded; when off, it minimizes after 10 seconds.',
      'live.answerReminder': 'A task is waiting for your answer; click to open',
      'live.drag': 'Drag to move',
      'config.summary': 'Floating task panel',
      'config.enable.title': 'Enable floating task panel',
      'config.enable.description': 'Master switch. When off, the floating panel is hidden on every page.',
      'config.home.title': 'Show on the home page',
      'config.home.description': 'Show the floating panel on the home / new-session page before a session is open.',
      'config.conversation.title': 'Show on conversation pages',
      'config.conversation.description': 'Show the floating panel while viewing a conversation.',
      'config.plugins.title': 'Show on the Plugins page',
      'config.plugins.description': 'Show the floating panel on the plugin management page.',
      'config.other.title': 'Show on other pages',
      'config.other.description': 'Show the floating panel on Tasks, Automation tasks, Files, and other pages.',
      'config.autoApprove.title': 'Auto-approve',
      'config.autoApprove.description': 'Allow pending approval requests on the host (server-side, independent of the page).',
      'config.conversationTasks.title': 'Tasks view in conversations',
      'config.conversationTasks.description': 'Show the Tasks view on conversation pages; when off, the Tasks tab is hidden in conversations.',
      'config.dailyAuto.title': 'Automatically record the daily work log',
      'config.dailyAuto.description': 'Keep today\'s tasks written to the Markdown work log (updated about every 30 seconds).',
      'config.dailyDir.title': 'Record output directory',
      'config.dailyDir.description': 'Leave empty for $DSH_HOME/tasks-daily; use an absolute path, a ~/ path, or a path relative to DSH_HOME.',
      'config.save': 'Save',
      'config.unavailable': 'Plugin configuration is unavailable',
      'daily.switch': 'Record',
      'daily.switchHint': 'Automatically write today\'s tasks to $DSH_HOME/tasks-daily/YYYY/MM/YYYY-MM-DD.md (default ~/.dsh/tasks-daily)',
      'summary.button': 'Insights',
      'summary.working': 'Generating…',
      'summary.hint': 'Generate Insights for the current filters into the tasks-daily session',
      'summary.failed': 'Could not generate Insights: {message}',
      'config.failed': 'Failed to save configuration: {message}',
      'chart.title': 'Daily trend',
      'chart.titleToday': 'Today by hour',
      'chart.empty': 'No data for this period',
      'chart.total': 'Total {value}',
      'chart.metric.tasks': 'Tasks',
      'chart.metric.tokens': 'Tokens',
      'chart.metric.duration': 'Duration',
      'chart.metric.calls': 'Calls',
      'chart.tooltip': '{date} · {tasks} tasks · {tokens} tokens · {duration} duration · {calls} calls',
      'period.today': 'Today',
      'period.week': 'This week',
      'period.weekShort': 'Week',
      'period.month': 'This month',
      'period.monthShort': 'Month',
      'period.all': 'All',
      'status.all': 'All statuses',
      'status.allShort': 'All',
      'status.total': 'Total',
      'status.filterLabel': 'Status filter',
      'status.todo': 'Todo',
      'status.running': 'Running',
      'status.approval': 'Approval',
      'status.answer': 'Answer',
      'status.incomplete': 'Needs continue',
      'status.incompleteShort': 'Incomplete',
      'status.idle': 'Completed',
      'status.cancelled': 'Cancelled',
      'status.error': 'Error',
      'status.interrupted': 'Interrupted',
      'stat.total': 'Tokens',
      'stat.calls': 'Model calls',
      'stat.input': 'Input',
      'stat.output': 'Output',
      'stat.cacheRead': 'Cache read',
      'stat.cacheWrite': 'Cache write',
      'stat.cached': 'Cached',
      'status.showAll': 'Show all statuses',
      'status.filterHint': 'Show only {status}',
      'stat.sessions': 'Tasks',
      'stat.running': 'Running',
      'stat.models': 'Models',
      'stat.cacheRate': 'Cache share',
      'models.title': 'Models',
      'models.empty': 'No model usage yet',
      'models.calls': '{calls} calls',
      'models.speed': '{speed} tok/s',
      'models.speedTitle': 'Output speed: {speed} tok/s · generation time {seconds}s (assistant/message timed stream span, excluding tool execution)',
      'models.liveSpeedTitle': 'Live output speed: {speed} tok/s · sum of current live rates for all running sessions by model (stopped/ended excluded)',
      'models.taskLiveSpeedTitle': 'Live output speed: {speed} tok/s · this task\'s latest {seconds}s sliding window',
      'task.tokens': '{total} tokens',
      'task.turns': '{turns} turns',
      'task.steps': '{steps} steps',
      'task.tools': '{tools} tool calls',
      'task.created': 'Created {time}',
      'task.updated': 'Updated {time}',
      'task.openAction': 'Open',
      'task.todoDone': 'Done',
      'task.todoReopen': 'Reopen',
      'task.todoDelete': 'Delete',
      'task.todoFailed': 'To-do action failed: {message}',
      'todo.assign': 'Send',
      'todo.assignAction': 'Send to session',
      'todo.assignTitle': 'Choose a workspace',
      'todo.assignHint': 'Pick a workspace directory; the to-do is sent to a new session there.',
      'todo.assignSearch': 'Search workspaces…',
      'todo.noWorkspaces': 'No workspaces available',
      'todo.sessionTitle': 'Choose a session',
      'todo.sessionHint': 'Pick an existing session or start a new one for this to-do.',
      'todo.sessionSearch': 'Search sessions…',
      'todo.newSession': 'New',
      'todo.newSessionTitle': 'New session',
      'todo.noSessions': 'No active sessions in this workspace',
      'todo.back': 'Back',
      'todo.assignBusy': 'Sending…',
      'todo.assignFailed': 'Could not send: {message}',
      'todo.close': 'Close',
      'task.noTitle': 'Untitled session',
      'task.subagent': 'Subagent',
      'approval.tool': 'Tool {toolName} requests approval',
      'approval.allow': 'Allow',
      'approval.reject': 'Reject',
      'approval.failed': 'Approval failed; try again',
      'answer.remind': 'Waiting for your answer — open the session to respond',
      'answer.open': 'Open',
      'answer.openTitle': 'Open session',
      'task.expand': 'Show details',
      'task.collapse': 'Hide details',
      'task.promptEmpty': 'No user prompt yet',
      'task.error': 'Error: {message}',
      'task.incompleteHint': 'The output hit the token limit and was cut off; the host compacts the session and automatically sends "continue" to resume it. If it is still incomplete, send "continue" manually.',
      'meta.updated': 'Updated',
      'meta.created': 'Created',
      'meta.id': 'ID',
      'task.tokensLabel': 'Token',
      'task.inLabel': 'In',
      'task.outLabel': 'Out',
      'task.cacheLabel': 'Cached',
      'task.cacheWriteLabel': 'Cache write',
      'task.callsLabel': 'Calls',
      'scheduled.title': 'Scheduled tasks',
      'scheduled.empty': 'No scheduled tasks',
      'scheduled.active': 'Active',
      'scheduled.paused': 'Paused',
      'scheduled.ended': 'Ended',
      'scheduled.kind.cron': 'Cron',
      'scheduled.kind.daily': 'Daily',
      'scheduled.kind.weekly': 'Weekly',
      'scheduled.kind.every': 'Every',
      'scheduled.kind.at': 'At',
      'scheduled.kind.after': 'After',
      'scheduled.kind.rrule': 'RRULE',
      'scheduled.next': 'Next {time}',
      'scheduled.hide': 'Hide',
      'scheduled.show': 'Show',
      'scheduled.hideTitle': 'Hide scheduled tasks',
      'scheduled.showTitle': 'Show scheduled tasks',
      'day.today': 'Today',
      'day.yesterday': 'Yesterday',
      'day.noPrompt': 'No user prompt yet',
      'day.count': '{count} tasks',
      'day.tokens': '{tokens} tokens',
      'day.duration': 'Duration {duration}',
      'empty.filtered': 'No tasks match the current filters',
      'empty.running': 'No running tasks in this scope',
      'empty.period': 'No tasks in this period',
      'empty.today': 'No prompt tasks today',
      'live.badge': 'live',
      'delta.taskOne': 'task',
      'delta.tasks': 'tasks',
      'delta.tokenOne': 'token',
      'delta.tokens': 'tokens',
    }

    function interpolate(template, params) {
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
      ))
    }

    function formatTokens(value) {
      const n = Number(value) || 0
      if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
      if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
      if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
      return String(n)
    }

    function formatDuration(value) {
      const ms = Number(value) || 0
      if (ms <= 0) return '0s'
      if (ms < 60000) return `${Math.round(ms / 1000)}s`
      if (ms < 3600000) return `${(ms / 60000).toFixed(ms < 600000 ? 1 : 0)}m`
      if (ms < 86400000) return `${(ms / 3600000).toFixed(1)}h`
      return `${(ms / 86400000).toFixed(1)}d`
    }

    function formatSpeed(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? value.toFixed(1)
        : null
    }

    function activeModels(task) {
      return task.models ?? []
    }

    function promptExcerpt(value, max = 120) {
      if (typeof value !== 'string') return ''
      const text = value.replace(/\s+/g, ' ').trim()
      if (!text) return ''
      return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
    }

    function stripSubagentPrefix(value) {
      if (typeof value !== 'string') return ''
      return value.replace(/^\s*Agent lead sent a message:\s*/i, '').replace(/\s+/g, ' ').trim()
    }

    function taskDisplayTitle(task) {
      const rawTitle = typeof task?.title === 'string' ? task.title.trim() : ''
      if (!task?.isSubagent) return rawTitle
      const prompt = stripSubagentPrefix(task.promptFull || task.prompt || '')
      const cleanedTitle = stripSubagentPrefix(rawTitle)
      const titleText = cleanedTitle && !/^·\s*#\d+$/.test(cleanedTitle) ? cleanedTitle : ''
      return promptExcerpt(prompt || titleText, 120) || rawTitle
    }

    const DELTA_VISIBLE_MS = 1800
    const INTEGER_FORMAT = new Intl.NumberFormat('en-US')
    const RUNNING_POLL_MS = 1000
    const IDLE_POLL_MS = 5000
    const MOBILE_BREAKPOINT = 600
    const MOBILE_LIVE_WIDTH = 200
    const LIVE_SPEED_WINDOW_MS = 5000
    const LIVE_SPEED_MIN_SPAN_MS = 1000

    function formatInteger(value) {
      const n = Number(value)
      return Number.isFinite(n) ? INTEGER_FORMAT.format(Math.round(n)) : '0'
    }

    function useStatDelta(value, snapshot) {
      const [delta, setDelta] = useState(null)
      const previous = useRef({ snapshot: null, value: 0 })
      const sequence = useRef(0)

      useEffect(() => {
        if (!snapshot) {
          setDelta(null)
          return undefined
        }
        const prev = previous.current
        if (prev.snapshot === snapshot) {
          // A filter/search changed the value without a new poll snapshot.
          if (prev.value !== value) {
            prev.value = value
            setDelta(null)
          }
          return undefined
        }
        const hadPrevious = prev.snapshot !== null
        const oldValue = prev.value
        prev.snapshot = snapshot
        prev.value = value
        if (!hadPrevious) return undefined
        const difference = value - oldValue
        if (difference === 0) {
          setDelta(null)
          return undefined
        }
        const id = sequence.current + 1
        sequence.current = id
        setDelta({ id, difference, direction: difference > 0 ? 'up' : 'down' })
        const timer = setTimeout(() => {
          setDelta((current) => (current && current.id === id ? null : current))
        }, DELTA_VISIBLE_MS)
        return () => clearTimeout(timer)
      }, [snapshot, value])

      return delta
    }

    function DeltaValue({
      value,
      snapshot,
      prefix = '',
      suffix = '',
      formatValue = formatInteger,
      formatDelta = formatInteger,
      formatDeltaExact = formatDelta,
      unit,
      title,
    }) {
      const delta = useStatDelta(value, snapshot)
      const amount = delta ? Math.abs(delta.difference) : 0
      const unitText = typeof unit === 'function' ? unit(amount) : unit
      const sign = delta ? (delta.difference > 0 ? '+' : '-') : ''
      const valueText = `${prefix}${formatValue(value)}${suffix}`
      const deltaText = delta ? `${sign}${formatDelta(amount)}${unitText ? ` ${unitText}` : ''}` : ''
      const exactDeltaText = delta ? `${sign}${formatDeltaExact(amount)}${unitText ? ` ${unitText}` : ''}` : ''
      return h(React.Fragment, null,
        title ? h('span', { title }, valueText) : valueText,
        delta && h('span', {
          key: delta.id,
          className: `dskt-delta dskt-delta-${delta.direction}`,
          'data-direction': delta.direction,
          title: exactDeltaText,
        }, deltaText))
    }

    function liveSpeedKey(taskId, provider, model) {
      return `${taskId}\u0000${provider}\u0000${model}`
    }

    function measureSpeedWindow(samples) {
      if (!Array.isArray(samples) || samples.length < 2) return null
      const oldest = samples[0]
      const newest = samples[samples.length - 1]
      const spanMs = newest.time - oldest.time
      if (!Number.isFinite(spanMs) || spanMs < LIVE_SPEED_MIN_SPAN_MS) return null
      const timedTokens = newest.timedOutput - oldest.timedOutput
      const timedMs = newest.timedMs - oldest.timedMs
      if (timedTokens > 0 && timedMs > 0) {
        return {
          rate: timedTokens / (timedMs / 1000),
          tokens: timedTokens,
          spanMs: timedMs,
          source: 'timed',
        }
      }
      const tokens = newest.output - oldest.output
      if (tokens > 0) {
        return {
          rate: tokens / (spanMs / 1000),
          tokens,
          spanMs,
          source: 'wall',
        }
      }
      return null
    }

    function advanceLiveHistory(previous, tasks, at) {
      const next = new Map()
      for (const task of tasks) {
        if (!task || task.status !== 'running') continue
        for (const model of activeModels(task)) {
          const key = liveSpeedKey(task.id, model.provider, model.model)
          const prior = previous.get(key)
          const sample = {
            time: at,
            output: Number(model.usage?.output) || 0,
            timedOutput: Number(model.speedOutputTokens) || 0,
            timedMs: Number(model.generationMs) || 0,
          }
          let samples = prior?.samples ?? []
          const last = samples[samples.length - 1]
          let reset = false
          if (!last || at > last.time) {
            samples = [...samples, sample]
          } else if (at === last.time) {
            samples = [...samples.slice(0, -1), sample]
          } else {
            samples = [sample]
            reset = true
          }
          samples = samples.filter((entry) => at - entry.time <= LIVE_SPEED_WINDOW_MS)
          const measured = reset ? null : measureSpeedWindow(samples)
          const held = measured ?? (reset ? null : prior ?? null)
          next.set(key, {
            samples,
            rate: held?.rate ?? null,
            tokens: held?.tokens ?? 0,
            spanMs: held?.spanMs ?? 0,
            source: held?.source ?? null,
          })
        }
      }
      return next
    }

    function useLiveSpeeds(snapshot) {
      const history = useRef(new Map())
      const lastAtRef = useRef(0)
      const [speeds, setSpeeds] = useState(() => new Map())

      useEffect(() => {
        if (!snapshot) return
        const stamp = typeof snapshot.generatedAt === 'number' && Number.isFinite(snapshot.generatedAt) && snapshot.generatedAt > 0
          ? snapshot.generatedAt
          : 0
        const wall = Date.now()
        const at = stamp > lastAtRef.current ? stamp : (wall > lastAtRef.current ? wall : stamp || wall)
        lastAtRef.current = at
        const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : []
        const nextHistory = advanceLiveHistory(history.current, tasks, at)
        history.current = nextHistory
        const nextSpeeds = new Map()
        for (const [key, entry] of nextHistory) {
          if (entry.rate !== null && entry.rate > 0) nextSpeeds.set(key, entry)
        }
        setSpeeds(nextSpeeds)
      }, [snapshot])

      return speeds
    }

    function sumLiveModelSpeeds(tasks, speeds) {
      const rates = new Map()
      for (const task of tasks) {
        if (!task || task.status !== 'running') continue
        for (const model of activeModels(task)) {
          const live = speeds.get(liveSpeedKey(task.id, model.provider, model.model))
          if (!live || !(live.rate > 0)) continue
          const key = `${model.provider}/${model.model}`
          rates.set(key, (rates.get(key) ?? 0) + live.rate)
        }
      }
      return rates
    }

    function taskLiveSignature(task, speeds) {
      if (!task || task.status !== 'running') return ''
      return activeModels(task).map((model) => {
        const live = speeds?.get(liveSpeedKey(task.id, model.provider, model.model))
        return live ? `${model.provider}/${model.model}:${live.rate}` : ''
      }).join('|')
    }

    function formatTime(ts, withDate = true) {
      if (typeof ts !== 'number' || !Number.isFinite(ts)) return '—'
      const date = new Date(ts)
      const now = new Date()
      const sameDay = date.toDateString() === now.toDateString()
      const pad = (n) => String(n).padStart(2, '0')
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
      if (sameDay) return clock
      if (date.getFullYear() === now.getFullYear()) {
        return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
      }
      return withDate ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}` : clock
    }

    function dayKey(ts) {
      if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown'
      const d = new Date(ts)
      const pad = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }

    function startOfToday(now = new Date()) {
      return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    }

    function startOfWeek(now = new Date()) {
      const day = (now.getDay() + 6) % 7
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() - day).getTime()
    }

    function startOfMonth(now = new Date()) {
      return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
    }

    function taskMatchesPeriod(task, period, now = Date.now()) {
      if (period === 'all') return true
      const ts = task.latestUserPromptAt ?? task.createdAt ?? 0
      if (period === 'today') return ts >= startOfToday(new Date(now))
      if (period === 'week') return ts >= startOfWeek(new Date(now))
      if (period === 'month') return ts >= startOfMonth(new Date(now))
      return true
    }

    function chartBuckets(period, tasks, now) {
      const today = new Date(now)
      const pad = (value) => String(value).padStart(2, '0')
      if (period === 'today') {
        const date = dayKey(now)
        return Array.from({ length: 24 }, (_, hour) => ({
          key: `h${hour}`,
          date,
          hour,
          label: hour % 3 === 0 || hour === 23 ? `${pad(hour)}:00` : '',
          titleDate: `${date} ${pad(hour)}:00`,
          tasks: 0,
          tokens: 0,
          duration: 0,
          calls: 0,
        }))
      }
      let dates
      if (period === 'week') {
        const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7))
        dates = Array.from({ length: 7 }, (_, index) => dayKey(
          new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index).getTime(),
        ))
      } else if (period === 'month') {
        const days = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
        dates = Array.from({ length: days }, (_, index) => dayKey(
          new Date(today.getFullYear(), today.getMonth(), index + 1).getTime(),
        ))
      } else {
        const stamps = (tasks ?? [])
          .map((task) => task.latestUserPromptAt ?? task.createdAt)
          .filter((timestamp) => typeof timestamp === 'number' && Number.isFinite(timestamp))
        if (stamps.length === 0) dates = [dayKey(now)]
        else {
          const first = new Date(Math.min(...stamps))
          const last = new Date(Math.max(Math.max(...stamps), startOfToday(today)))
          const cursor = new Date(first.getFullYear(), first.getMonth(), first.getDate())
          const end = new Date(last.getFullYear(), last.getMonth(), last.getDate())
          dates = []
          for (let guard = 0; cursor <= end && guard < 4000; guard += 1) {
            dates.push(dayKey(cursor.getTime()))
            cursor.setDate(cursor.getDate() + 1)
          }
          if (dates.length === 0) dates = [dayKey(now)]
        }
      }
      const labelStep = period === 'all' ? Math.max(1, Math.ceil(dates.length / 12)) : 1
      return dates.map((date, index) => ({
        key: date,
        date,
        hour: null,
        label: period === 'month'
          ? date.slice(8)
          : (index % labelStep === 0 || index === dates.length - 1 ? date.slice(5) : ''),
        titleDate: date,
        tasks: 0,
        tokens: 0,
        duration: 0,
        calls: 0,
      }))
    }

    function taskOrderTime(task) {
      return typeof task.latestUserPromptAt === 'number' && Number.isFinite(task.latestUserPromptAt)
        ? task.latestUserPromptAt
        : null
    }

    function compareTasksByLatestPrompt(a, b) {
      const at = taskOrderTime(a)
      const bt = taskOrderTime(b)
      if (at !== null || bt !== null) {
        if (at === null) return 1
        if (bt === null) return -1
        if (at !== bt) return bt - at
      }
      return String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
    }

    async function fetchTasks(force) {
      const url = force ? `${API}?refresh=1` : API
      const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    async function postOp(body) {
      const response = await fetch(API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload || payload.ok === false) {
        throw new Error((payload && payload.error) || `HTTP ${response.status}`)
      }
      return payload
    }

    const todoServiceApi = {
      async addTodo(input) {
        const payload = await postOp({ op: 'addTodo', todo: input })
        return payload.todo ?? payload
      },
      async listTodos() {
        const payload = await postOp({ op: 'listTodos' })
        return payload.todos ?? []
      },
      async updateTodo(id, patch) {
        const payload = await postOp({ op: 'updateTodo', id, patch })
        return payload.todo ?? payload
      },
      async deleteTodo(id) {
        return postOp({ op: 'deleteTodo', id })
      },
      async assignTodo(id, sessionId) {
        const options = typeof sessionId === 'string'
          ? { sessionId }
          : (sessionId && typeof sessionId === 'object' ? sessionId : {})
        return postOp({ op: 'assignTodo', id, ...options })
      },
    }

    /* ---------- icons ---------- */

    function Icon({ size = 16, children, className }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', className,
      }, children)
    }

    function IconChecklist({ size }) {
      return h(Icon, { size },
        h('rect', { x: 2.25, y: 2.25, width: 11.5, height: 11.5, rx: 2.5 }),
        h('path', { d: 'M5 5.75h1.5M5 8h1.5M5 10.25h1.5M8 5.75h3M8 8h3M8 10.25h3' }))
    }

    function IconSearch({ size }) {
      return h(Icon, { size }, h('circle', { cx: 7, cy: 7, r: 4.25 }), h('path', { d: 'M10.25 10.25 13.5 13.5' }))
    }

    function IconClock({ size }) {
      return h(Icon, { size }, h('circle', { cx: 8, cy: 8, r: 5.75 }), h('path', { d: 'M8 4.75V8l2.25 1.5' }))
    }

    function IconModels({ size }) {
      return h(Icon, { size },
        h('path', { d: 'M8 2.25 13.25 5.1 8 7.95 2.75 5.1 8 2.25Z' }),
        h('path', { d: 'M2.75 7.75 8 10.6l5.25-2.85' }),
        h('path', { d: 'M2.75 10.35 8 13.2l5.25-2.85' }))
    }

    function IconShieldCheck({ size }) {
      return h(Icon, { size },
        h('path', { d: 'M8 1.75 12.75 3.5v4.05c0 2.55-1.85 4.85-4.75 6.7-2.9-1.85-4.75-4.15-4.75-6.7V3.5L8 1.75Z' }),
        h('path', { d: 'm5.7 7.7 1.55 1.55 3.05-3.1' }))
    }

    function IconPin({ size }) {
      return h(Icon, { size },
        h('path', { d: 'M9.25 2.25 13.75 6.75l-1.4.25-2.15 2.15.75 2.9-1.15 1.15-2.5-2.5-3.05 3.05-1.05-1.05 3.05-3.05-2.5-2.5 1.15-1.15 2.9.75 2.15-2.15.25-1.4Z' }))
    }

    function IconChevron({ size, open }) {
      return h('svg', {
        width: size ?? 12, height: size ?? 12, viewBox: '0 0 12 12', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', style: { transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s ease' },
      }, h('path', { d: 'M4.5 2.5 8 6l-3.5 3.5' }))
    }

    function IconFolder({ size }) {
      return h(Icon, { size }, h('path', { d: 'M2.25 4.5A1.25 1.25 0 0 1 3.5 3.25h2.4l1.25 1.5h5.35A1.25 1.25 0 0 1 13.75 6v5.5a1.25 1.25 0 0 1-1.25 1.25h-9A1.25 1.25 0 0 1 2.25 11.5v-7Z' }))
    }

    /* ---------- styles ---------- */

    const CSS = `
.dskt-root{container-type:inline-size;min-width:0;width:100%;max-width:100%;height:100%;overflow-x:hidden;overflow-y:auto;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fafafa);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:14px;line-height:1.5;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif);-webkit-font-smoothing:antialiased}
.dskt-root *{box-sizing:border-box}
.dskt-page{width:100%;min-width:0;max-width:calc(960px + 2 * clamp(24px, 4vw, 48px));margin:0 auto;padding:28px max(clamp(24px, 4vw, 48px),env(safe-area-inset-right)) max(48px,env(safe-area-inset-bottom)) max(clamp(24px, 4vw, 48px),env(safe-area-inset-left));display:flex;flex-direction:column;gap:18px}
.dskt-header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dskt-heading{display:flex;align-items:center;gap:12px;min-width:0}
.dskt-logo{width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--dsw-alias-bg-layer-2,#f0f1f3);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-title-wrap{display:flex;flex-direction:column;gap:2px;min-width:0}
.dskt-title{font-size:21px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary,#1a1a1a);line-height:1.3}
.dskt-sub{font-size:12.5px;color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#555);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease,color .15s ease}
.dskt-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f5f5f5);color:var(--dsw-alias-label-primary,#1a1a1a);border-color:var(--dsw-alias-border-l2,#d0d0d0)}
.dskt-btn:disabled{opacity:.55;cursor:default}
.dskt-btn-primary{border-color:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dskt-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dskt-btn-ghost{border-color:transparent;background:transparent}
.dskt-overview{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:stretch}
.dskt-statuschip{position:relative;display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:99px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);background:var(--dsw-alias-bg-layer-2,#f4f5f6);font-size:10.5px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;font-family:inherit;line-height:1.6;transition:border-color .12s ease,box-shadow .12s ease,background .12s ease}
.dskt-statuschip:hover{filter:brightness(.97);box-shadow:0 0 0 2px rgba(0,0,0,.04)}
.dskt-statuschip[data-active="true"]{box-shadow:0 0 0 2px var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-statuschip[data-active="true"][data-tone="success"]{box-shadow:0 0 0 2px var(--dsw-alias-state-success-primary,#2fb344)}
.dskt-statuschip[data-active="true"][data-tone="error"]{box-shadow:0 0 0 2px var(--dsw-alias-state-error-primary,#e5484d)}
.dskt-statuschip[data-active="true"][data-tone="warn"]{box-shadow:0 0 0 2px var(--dsw-alias-state-warn-primary,#d97706)}
.dskt-statuschip b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:650}
.dskt-statuschip-dot{width:6px;height:6px;border-radius:50%;flex:none}
.dskt-statuschip[data-tone="brand"]{border-color:rgba(77,107,254,.4);background:rgba(77,107,254,.07);color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-statuschip[data-tone="brand"] b{color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-statuschip[data-tone="success"]{border-color:rgba(47,179,68,.35);background:rgba(47,179,68,.07);color:var(--dsw-alias-state-success-primary,#2fb344)}
.dskt-statuschip[data-tone="success"] b{color:var(--dsw-alias-state-success-primary,#2fb344)}
.dskt-statuschip[data-tone="error"]{border-color:rgba(229,72,77,.35);background:rgba(229,72,77,.07);color:var(--dsw-alias-state-error-primary,#e5484d)}
.dskt-statuschip[data-tone="error"] b{color:var(--dsw-alias-state-error-primary,#e5484d)}
.dskt-statuschip[data-tone="warn"]{border-color:rgba(217,119,6,.35);background:rgba(217,119,6,.07);color:var(--dsw-alias-state-warn-primary,#d97706)}
.dskt-statuschip[data-tone="warn"] b{color:var(--dsw-alias-state-warn-primary,#d97706)}
.dskt-modelpanel{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:14px;padding:14px 16px 13px;display:flex;flex-direction:column;gap:10px;min-width:0}
.dskt-modelpanel-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dskt-modelpanel-actions{display:flex;align-items:center;gap:8px}
.dskt-modelpanel-count{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);background:var(--dsw-alias-bg-layer-2,#f0f1f3);border-radius:99px;padding:1px 8px;font-variant-numeric:tabular-nums}
.dskt-modellist{display:flex;flex-direction:column;gap:9px;justify-content:center;flex:1}
.dskt-modellist>.dskt-modelrow:nth-child(n+5){display:none}
.dskt-modelrow{display:flex;flex-direction:column;gap:4px;min-width:0}
.dskt-modelrow-top{display:flex;align-items:baseline;justify-content:space-between;gap:2px 8px;min-width:0;flex-wrap:wrap}
.dskt-modelrow-name{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary,#666);overflow:visible;text-overflow:clip;white-space:normal;overflow-wrap:anywhere;word-break:break-word;min-width:0;flex:1 1 auto}
.dskt-modelrow-provider{color:var(--dsw-alias-label-tertiary,#999)}
.dskt-modelrow-val{display:flex;align-items:baseline;justify-content:flex-end;gap:2px 6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:normal;font-variant-numeric:tabular-nums;flex:none;min-width:0}
.dskt-modelrow-val b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:650}
.dskt-modelrow-speed{font-size:10.5px;color:var(--dsw-alias-brand-primary,#4d6bfe);white-space:nowrap}
.dskt-modelbar{height:5px;border-radius:99px;background:var(--dsw-alias-bg-layer-2,#f0f1f3);overflow:hidden}
.dskt-modelbar>span{display:block;height:100%;border-radius:99px;background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.8}
.dskt-stat{position:relative;overflow:hidden;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:14px;padding:14px 16px 13px;display:flex;flex-direction:column;gap:5px;min-width:0}
.dskt-stat-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-weight:500}
.dskt-stat-icon{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f2f3f5);color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-stat-value{font-size:25px;font-weight:680;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.15;color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-stat-value small{font-size:12px;font-weight:500;color:var(--dsw-alias-label-tertiary,#999);margin-left:4px;letter-spacing:0}
.dskt-stat-foot{display:flex;gap:10px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-variant-numeric:tabular-nums}
.dskt-stat-foot b{color:var(--dsw-alias-label-secondary,#6b6b6b);font-weight:600}
.dskt-delta{display:inline-flex;align-items:center;margin-left:5px;padding:1px 5px;border-radius:999px;font-size:10.5px;font-weight:650;line-height:1.25;letter-spacing:.01em;font-variant-numeric:tabular-nums;white-space:nowrap;vertical-align:middle;pointer-events:none;animation-duration:1.8s;animation-timing-function:ease-out;animation-fill-mode:both}
.dskt-delta-up{color:var(--dsw-alias-state-success-primary,#2fb344);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2fb344) 9%,transparent);animation-name:dskt-delta-up}
.dskt-delta-down{color:var(--dsw-alias-state-error-primary,#e5484d);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 9%,transparent);animation-name:dskt-delta-down}
@keyframes dskt-delta-up{0%{opacity:0;transform:translateY(4px) scale(.94)}18%{opacity:1;transform:translateY(-3px) scale(1.04)}62%{opacity:1;transform:translateY(-3px) scale(1)}100%{opacity:0;transform:translateY(-8px) scale(1)}}
@keyframes dskt-delta-down{0%{opacity:0;transform:translateY(-4px) scale(.94)}18%{opacity:1;transform:translateY(3px) scale(1.04)}62%{opacity:1;transform:translateY(3px) scale(1)}100%{opacity:0;transform:translateY(8px) scale(1)}}
@media (prefers-reduced-motion: reduce){.dskt-delta{animation:none}}
.dskt-chart{position:relative;display:flex;flex-direction:column;gap:12px;min-width:0;padding:16px 18px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dskt-chart-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px}
.dskt-chart-title{font-size:13.5px;font-weight:650;color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-chart-total{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-variant-numeric:tabular-nums}
.dskt-chart-metrics{display:inline-flex;flex-wrap:wrap;gap:2px;margin-left:auto;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#f0f1f3)}
.dskt-chart-metric{height:24px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#6b6b6b);font:inherit;font-size:11.5px;cursor:pointer;transition:background .12s ease,color .12s ease}
.dskt-chart-metric:hover{color:var(--dsw-alias-label-primary,#1a1a1a);background:var(--dsw-alias-bg-layer-1,#fff)}
.dskt-chart-metric[data-active="true"]{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:600}
.dskt-chart-plot{display:flex;align-items:flex-start;gap:8px;min-width:0}
.dskt-chart-scale{display:flex;flex:none;flex-direction:column;justify-content:space-between;min-width:36px;height:82px;margin-top:2px;padding-right:2px;font-size:10px;line-height:1;color:var(--dsw-alias-label-tertiary,#8a8a8a);text-align:right;font-variant-numeric:tabular-nums}
.dskt-chart-bars{display:grid;align-items:end;gap:6px;flex:1;min-width:0;padding:2px 2px 0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch}
.dskt-chart-col{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0}
.dskt-chart-barwrap{display:flex;align-items:flex-end;justify-content:center;width:100%;height:82px;border-bottom:1px solid var(--dsw-alias-border-l1,#e6e6e6)}
.dskt-chart-bar{width:100%;max-width:30px;min-height:2px;border-radius:5px 5px 2px 2px;background:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-chart-bar[data-active="false"]{background:var(--dsw-alias-border-l1,#e6e6e6);opacity:.65}
.dskt-chart-label{min-height:11px;font-size:10px;line-height:1.1;color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:nowrap}
.dskt-chart-empty{padding:30px 10px;text-align:center;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-chart-tip{position:absolute;z-index:3;display:flex;flex-direction:column;gap:5px;max-width:calc(100% - 16px);padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 6px 20px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:11px;line-height:1.4;pointer-events:none;transform:translate(-50%,-100%);white-space:nowrap;overflow-wrap:anywhere}
.dskt-chart-tip-date{font-weight:650;color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-chart-tip-row{display:flex;flex-wrap:wrap;gap:2px 10px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-variant-numeric:tabular-nums}
.dskt-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;min-width:0;max-width:100%}
.dskt-toolbar-filters{display:flex;flex-wrap:wrap;align-items:center;gap:10px;flex:1 1 auto;min-width:0}
.dskt-toolbar-filters>.dskt-periods{flex:none}
.dskt-toolbar-actions{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:8px;flex:none;margin-left:auto;min-width:0;max-width:100%}
.dskt-summary-btn{flex:none}
.dskt-config-status{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);overflow-wrap:anywhere}
.dskt-config-status[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#e5484d)}
.dskt-periods{display:inline-flex;gap:2px;padding:4px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f0f1f3);border:1px solid transparent}
.dskt-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#6b6b6b);font:inherit;font-size:12.5px;font-weight:500;padding:6px 13px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:background .15s ease,color .15s ease}
.dskt-tab:hover{color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-tab[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.dskt-searchwrap{position:relative;flex:1;min-width:200px;max-width:380px}
.dskt-searchicon{position:absolute;left:11px;top:50%;transform:translateY(-50%);display:flex;color:var(--dsw-alias-label-tertiary,#999);pointer-events:none}
.dskt-search{width:100%;height:34px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12.5px;padding:0 10px 0 33px;outline:0;transition:border-color .15s ease,box-shadow .15s ease}
.dskt-search::placeholder{color:var(--dsw-alias-label-tertiary,#9a9a9a)}
.dskt-search:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 3px rgba(77,107,254,.12)}
.dskt-select{appearance:none;-webkit-appearance:none;min-width:132px;height:34px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:10px;background-color:var(--dsw-alias-bg-layer-2,#f4f5f6);background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 4.5 6 8l3.5-3.5' fill='none' stroke='%236b6b6b' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:12px 12px;color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12.5px;font-weight:500;padding:0 32px 0 12px;outline:0;cursor:pointer;transition:background-color .15s ease,border-color .15s ease,box-shadow .15s ease}
.dskt-select:hover{border-color:var(--dsw-alias-border-l2,#d0d0d0);background-color:var(--dsw-alias-bg-layer-1,#fff)}
.dskt-select:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe);background-color:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 0 0 3px rgba(77,107,254,.12)}
.dskt-timeline{--dskt-rail-x:4px;display:flex;flex-direction:column;min-width:0;background-image:linear-gradient(180deg,var(--dsw-alias-brand-primary,#4d6bfe),var(--dsw-alias-border-l2,#d0d0d0) 45%,var(--dsw-alias-border-l1,#e6e6e6) 78%,transparent);background-size:2px 100%;background-repeat:no-repeat;background-position:left calc(var(--dskt-rail-x) - 1px) top}
.dskt-dayhead{position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-base,#fafafa);height:40px;display:flex;align-items:center;gap:9px;min-width:0}
.dskt-daydot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary,#4d6bfe);flex:none;box-shadow:0 0 0 3px rgba(77,107,254,.14)}
.dskt-daytitle{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary,#1a1a1a);white-space:nowrap}
.dskt-daydate{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:nowrap}
.dskt-daymeta{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);margin-left:auto;white-space:nowrap;font-variant-numeric:tabular-nums}
.dskt-dayline{flex:1;height:1px;background:var(--dsw-alias-border-l1,#e6e6e6);min-width:16px}
.dskt-dayitem,.dskt-hourgroup{position:relative;margin-left:var(--dskt-rail-x);padding:0 0 10px 22px}
.dskt-hourgroup{display:flex;align-items:center;flex-wrap:wrap;gap:8px;scroll-margin-top:44px;min-height:22px}
.dskt-hourtime{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b6b6b);font-variant-numeric:tabular-nums;letter-spacing:.01em;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:99px;padding:1px 8px;white-space:nowrap}
.dskt-hourgroup::after{content:"";position:absolute;left:-5px;top:50%;width:10px;height:10px;box-sizing:border-box;transform:translateY(-50%);border:2px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:50%;background:var(--dsw-alias-bg-layer-1,#fff);z-index:1}
.dskt-hourgroup[data-current="true"]::after{border-color:var(--dsw-alias-bg-base,#fafafa);background:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 4px color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 18%,transparent)}
.dskt-hourmeta{font-size:11px;color:var(--dsw-alias-label-tertiary,#9a9a9a);font-variant-numeric:tabular-nums;white-space:nowrap}
.dskt-node{position:absolute;left:-6px;top:19px;width:8px;height:8px;border-radius:50%;border:2px solid var(--dsw-alias-bg-base,#fafafa);box-sizing:content-box;z-index:1;box-shadow:0 0 0 2px color-mix(in srgb,currentColor 16%,transparent)}
.dskt-task{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:13px;padding:13px 15px;display:flex;flex-direction:column;gap:10px;transition:border-color .15s ease,box-shadow .15s ease}
.dskt-todo-card[data-status="idle"] .dskt-task-title{color:var(--dsw-alias-label-tertiary,#8a8a8a);text-decoration:line-through}
.dskt-todo-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dskt-todo-time{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-variant-numeric:tabular-nums}
.dskt-todo-buttons{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-left:auto}
.dskt-task:hover{border-color:var(--dsw-alias-border-l2,#d0d0d0);box-shadow:0 2px 12px rgba(0,0,0,.05)}
.dskt-task-head{display:flex;align-items:flex-start;gap:10px;min-width:0}
.dskt-dot{width:9px;height:9px;border-radius:50%;margin-top:6px;flex:none;position:relative;color:inherit}
.dskt-task-headmain{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.dskt-task-titlerow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.dskt-task-title{font-size:14px;font-weight:650;color:var(--dsw-alias-label-primary,#1a1a1a);line-height:1.4;overflow-wrap:anywhere;letter-spacing:-.005em}
.dskt-badge{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:600;padding:1px 8px;border-radius:99px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);color:var(--dsw-alias-label-secondary,#6b6b6b);white-space:nowrap;line-height:1.6}
.dskt-badge[data-tone="brand"]{color:var(--dsw-alias-brand-primary,#4d6bfe);border-color:rgba(77,107,254,.45);background:rgba(77,107,254,.07)}
.dskt-badge[data-tone="success"]{color:var(--dsw-alias-state-success-primary,#2fb344);border-color:rgba(47,179,68,.4);background:rgba(47,179,68,.07)}
.dskt-badge[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#e5484d);border-color:rgba(229,72,77,.4);background:rgba(229,72,77,.07)}
.dskt-badge[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,#d97706);border-color:rgba(217,119,6,.4);background:rgba(217,119,6,.07)}
.dskt-badge[data-tone="muted"]{color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-prompt{font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,#555);overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;max-height:calc(1.45em * 2)}
.dskt-prompt[data-empty="true"]{color:var(--dsw-alias-label-tertiary,#9a9a9a);font-style:italic}
.dskt-cwd{display:flex;align-items:center;gap:5px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.dskt-cwd svg{flex:none}
.dskt-task-actions{display:flex;align-items:center;gap:4px;flex:none}
.dskt-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8a8a);cursor:pointer}
.dskt-iconbtn:hover{background:var(--dsw-alias-bg-layer-2,#f2f3f5);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-metrics{display:flex;flex-wrap:wrap;gap:6px}
.dskt-metric{display:inline-flex;align-items:baseline;gap:4px;padding:3px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f4f5f6);font-size:11.5px;color:var(--dsw-alias-label-secondary,#666);font-variant-numeric:tabular-nums;white-space:nowrap}
.dskt-metric b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:650}
.dskt-metric-label{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#999)}
.dskt-metric[data-kind="total"]{background:rgba(77,107,254,.08);color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-metric[data-kind="total"] b{color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-metric[data-kind="total"] .dskt-metric-label{color:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.75}
.dskt-models{display:flex;flex-wrap:wrap;gap:6px}
.dskt-model{display:inline-flex;align-items:flex-start;flex-wrap:wrap;gap:2px 5px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f4f5f6);padding:2px 8px;font-size:11px;color:var(--dsw-alias-label-secondary,#666);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);max-width:100%;overflow:visible;text-overflow:clip;white-space:normal}
.dskt-model-name{overflow:visible;text-overflow:clip;white-space:normal;overflow-wrap:anywhere}
.dskt-model-stats{font-family:var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:10.5px;white-space:normal}
.dskt-model-speed{font-family:var(--dsw-font-family,sans-serif);color:var(--dsw-alias-brand-primary,#4d6bfe);font-size:10.5px;white-space:normal;font-variant-numeric:tabular-nums}
.dskt-error-line{display:flex;align-items:flex-start;gap:6px;font-size:12px;color:var(--dsw-alias-state-error-primary,#e5484d);background:rgba(229,72,77,.06);border:1px solid rgba(229,72,77,.2);border-radius:9px;padding:6px 10px;overflow-wrap:anywhere}
.dskt-warning-line{display:flex;align-items:flex-start;gap:6px;font-size:12px;color:var(--dsw-alias-state-warn-primary,#d97706);background:rgba(217,119,6,.06);border:1px solid rgba(217,119,6,.25);border-radius:9px;padding:6px 10px;overflow-wrap:anywhere}
.dskt-approval{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 10px;border:1px solid rgba(217,119,6,.35);border-radius:9px;background:rgba(217,119,6,.06)}
.dskt-approval-text{font-size:12.5px;color:var(--dsw-alias-state-warn-primary,#d97706);min-width:0;overflow-wrap:anywhere}
.dskt-approval-actions{display:flex;align-items:center;gap:8px;flex:none}
.dskt-approval-actions .dskt-btn{height:28px;padding:0 12px;font-size:12px}
.dskt-approval-reject{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-1,#fff));border-color:var(--dsw-alias-border-l2,#d0d0d0);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-approval-reject:hover:not(:disabled){background:rgba(229,72,77,.06);border-color:rgba(229,72,77,.4);color:var(--dsw-alias-state-error-primary,#e5484d)}
.dskt-approval-error{flex-basis:100%;font-size:12px;color:var(--dsw-alias-state-error-primary,#e5484d)}
.dskt-answer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 8px;border:1px solid rgba(217,119,6,.35);border-radius:8px;background:rgba(217,119,6,.06)}
.dskt-answer-text{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-state-warn-primary,#d97706);min-width:0;overflow-wrap:anywhere}
.dskt-answer-mark{display:inline-flex;align-items:center;justify-content:center;flex:none;width:15px;height:15px;border-radius:50%;background:var(--dsw-alias-state-warn-primary,#d97706);color:#fff;font-size:10px;font-weight:700;line-height:1}
.dskt-answer .dskt-btn{height:26px;padding:0 9px;font-size:11.5px;flex:none}
.dskt-live,.dskt-live *{box-sizing:border-box}
.dskt-live{position:fixed;right:16px;bottom:16px;z-index:70;width:min(260px,calc(100vw - 24px));max-height:calc(100vh - 32px);display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:13px;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif);overflow:hidden}
.dskt-live-fab{position:fixed;right:16px;bottom:16px;z-index:70;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:40px;height:40px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:999px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 8px 24px rgba(0,0,0,.2);color:var(--dsw-alias-brand-primary,#4d6bfe);cursor:pointer;touch-action:none;user-select:none;transition:transform .12s ease,box-shadow .12s ease}
.dskt-live-fab:hover{transform:translateY(-1px);box-shadow:0 10px 28px rgba(0,0,0,.24)}
.dskt-live-fab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:2px}
.dskt-live-fab-count{font-size:12.5px;font-weight:650;line-height:1;font-variant-numeric:tabular-nums;color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-live-fab-count[data-empty="true"]{color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-live-fab[data-answer="true"]{border-color:rgba(217,119,6,.6)}
.dskt-live-fab-answer{position:absolute;top:-5px;left:-5px;display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;box-sizing:content-box;border:2px solid var(--dsw-alias-bg-layer-1,#fff);border-radius:999px;background:var(--dsw-alias-state-warn-primary,#d97706);color:#fff;font-size:10px;font-weight:700;line-height:1}
.dskt-live-head{display:flex;align-items:center;gap:8px;flex:none;padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#e6e6e6);background:var(--dsw-alias-bg-layer-2,#f5f6f7);cursor:grab;user-select:none;touch-action:none}
.dskt-live[data-dragging="true"] .dskt-live-head{cursor:grabbing}
.dskt-live-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:12.5px;font-weight:650;white-space:nowrap}
.dskt-live-auto,.dskt-live-pin{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-tertiary,#8a8a8a);cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}
.dskt-live-auto:hover,.dskt-live-pin:hover{border-color:var(--dsw-alias-label-tertiary,#8a8a8a);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-live-auto[data-active="true"],.dskt-live-pin[data-active="true"]{border-color:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dskt-live-auto[data-active="true"]:hover,.dskt-live-pin[data-active="true"]:hover{border-color:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary,#4d6bfe));background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dskt-live-auto:focus-visible,.dskt-live-pin:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:2px}
.dskt-live-auto:disabled{opacity:.55;cursor:default}
.dskt-live-auto-help{position:fixed;z-index:90;display:flex;flex-direction:column;gap:3px;width:max-content;max-width:min(240px,calc(100vw - 16px));padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 8px 24px rgba(0,0,0,.18);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:11px;line-height:1.45;pointer-events:none}
.dskt-live-auto-help-title{font-weight:650}
.dskt-live-auto-help-text{color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-live-toggle{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#6b6b6b);font:inherit;font-size:14px;line-height:1;cursor:pointer}
.dskt-live-toggle:hover{background:var(--dsw-alias-bg-layer-2,#eee);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-live-body{display:flex;flex-direction:column;gap:8px;min-height:0;overflow:auto;padding:8px 10px 10px}
.dskt-live-empty{padding:8px 2px;text-align:center;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-live-item{display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dskt-live-item[data-status="approval"]{border-color:rgba(217,119,6,.35);background:rgba(217,119,6,.05)}
.dskt-live-item[data-status="answer"]{border-color:rgba(217,119,6,.35);background:rgba(217,119,6,.05)}
.dskt-live-itemtop{display:flex;align-items:center;gap:8px;min-width:0}
.dskt-live-itemtitle{flex:1;min-width:0;margin:0;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12.5px;font-weight:600;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.dskt-live-itemtitle:hover{text-decoration:underline}
.dskt-live .dskt-approval{padding:6px 8px;gap:6px;border-radius:8px}
.dskt-live .dskt-approval-text{font-size:11.5px}
.dskt-live .dskt-approval-actions{gap:6px}
.dskt-live .dskt-approval-actions .dskt-btn{height:26px;padding:0 9px;font-size:11.5px}
.dskt-config,.dskt-config *{box-sizing:border-box}
.dskt-config{display:flex;flex-direction:column;gap:10px;max-width:640px;font-size:13px}
.dskt-config-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:12px;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);cursor:pointer}
.dskt-config-text{display:flex;flex-direction:column;gap:4px;min-width:0}
.dskt-config-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-config-desc{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-config-check{flex:none;width:16px;height:16px;margin:2px 0 0;accent-color:var(--dsw-alias-brand-primary,#4d6bfe);cursor:pointer}
.dskt-config-check:disabled{cursor:default;opacity:.5}
.dskt-config-row-dir{cursor:default;align-items:center;flex-wrap:wrap}
.dskt-config-inputwrap{display:flex;align-items:center;gap:6px;flex:none;max-width:100%}
.dskt-config-input{height:30px;width:min(300px,60vw);min-width:0;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12px}
.dskt-config-input:disabled{opacity:.55}
.dskt-config-save{height:30px;padding:0 12px;font-size:12px;flex:none}
.dskt-config-note{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-assign-backdrop,.dskt-assign-backdrop *{box-sizing:border-box}
.dskt-assign-backdrop{position:fixed;inset:0;z-index:90;display:flex;align-items:flex-start;justify-content:center;padding:max(clamp(16px,6vh,64px),env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));background:rgba(0,0,0,.32);overflow:auto;overscroll-behavior:contain}
.dskt-assign-modal{width:min(552px,100%);max-width:100%;max-height:calc(100vh - 64px);max-height:calc(100dvh - 64px);overflow:auto;overscroll-behavior:contain;padding:16px;border:1px solid var(--dsw-alias-border-l2,#d0d0d0);border-radius:14px;background:var(--dsw-alias-bg-base,#fafafa);box-shadow:0 18px 50px rgba(0,0,0,.24);color:var(--dsw-alias-label-primary,#1a1a1a);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif)}
.dskt-assign-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.dskt-assign-headmain{display:flex;align-items:center;gap:8px;min-width:0}
.dskt-assign-title{font-size:16px;font-weight:650}
.dskt-assign-back{height:30px;padding:0 8px;flex:none}
.dskt-assign-todo{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dskt-assign-todotitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#1a1a1a);overflow-wrap:anywhere}
.dskt-assign-todonote{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);overflow-wrap:anywhere}
.dskt-assign-workspace{display:flex;flex-direction:column;gap:2px;margin-top:10px;padding:9px 10px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:9px;background:var(--dsw-alias-bg-layer-2,#f4f5f6)}
.dskt-assign-workspacetitle{font-size:12.5px;font-weight:600;overflow-wrap:anywhere}
.dskt-assign-workspacedir{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);overflow-wrap:anywhere;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dskt-assign-hint{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);margin:10px 0 8px}
.dskt-assign-search{width:100%;height:36px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:13px;padding:0 10px;outline:0;margin-bottom:10px}
.dskt-assign-search:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 3px rgba(77,107,254,.12)}
.dskt-assign-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#e5484d);margin-bottom:8px;padding:7px 9px;border:1px solid rgba(229,72,77,.25);border-radius:8px;background:rgba(229,72,77,.06);overflow-wrap:anywhere}
.dskt-assign-list{display:flex;flex-direction:column;gap:6px}
.dskt-assign-session{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:9px 10px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;text-align:left;cursor:pointer}
.dskt-assign-session:hover:not(:disabled){border-color:var(--dsw-alias-border-l2,#d0d0d0);background:var(--dsw-alias-bg-layer-2,#f4f5f6)}
.dskt-assign-session:disabled{opacity:.6;cursor:default}
.dskt-assign-new{border-style:dashed;color:var(--dsw-alias-brand-primary,#4d6bfe);font-weight:600}
.dskt-assign-sessiontitle{font-size:12.5px;font-weight:600;overflow-wrap:anywhere}
.dskt-assign-sessionmeta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);overflow-wrap:anywhere;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dskt-assign-empty{padding:14px;text-align:center;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
@media (max-width:600px){
  .dskt-live{right:max(8px,env(safe-area-inset-right));top:auto;bottom:max(12px,env(safe-area-inset-bottom));width:min(200px,calc(100vw - 16px));max-width:min(200px,calc(100vw - 16px));max-height:calc(100dvh - 24px);border-radius:12px;font-size:12px}
  .dskt-live-fab{right:max(8px,env(safe-area-inset-right));bottom:max(12px,env(safe-area-inset-bottom));gap:0;width:40px;min-width:40px;height:40px;padding:0;border-radius:50%}
  .dskt-live-fab svg{width:19px;height:19px}
  .dskt-live-fab-count{position:absolute;top:-4px;right:-4px;display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;box-sizing:content-box;border:2px solid var(--dsw-alias-bg-layer-1,#fff);border-radius:999px;background:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-label-primary-foreground,#fff);font-size:10px;line-height:1}
  .dskt-live-head{gap:6px;padding:7px 9px}
  .dskt-live-title{font-size:11.5px}
  .dskt-live-auto,.dskt-live-pin{width:40px;height:40px;border-radius:8px}
  .dskt-live-auto svg,.dskt-live-pin svg{width:18px;height:18px}
  .dskt-live-toggle{width:40px;height:40px;border-radius:8px;font-size:16px}
  .dskt-live-body{gap:6px;padding:6px 7px 8px}
  .dskt-live-empty{font-size:11px}
  .dskt-live-item{gap:5px;padding:6px 7px;border-radius:8px}
  .dskt-live-itemtop{gap:6px}
  .dskt-live-itemtitle{font-size:11.5px;line-height:1.35;white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
  .dskt-live .dskt-approval{padding:5px 6px;gap:5px}
  .dskt-live .dskt-approval-text{font-size:11px}
  .dskt-live .dskt-approval-actions{gap:5px}
  .dskt-live .dskt-approval-actions .dskt-btn{height:24px;padding:0 8px;font-size:11px}
  .dskt-live .dskt-answer{padding:5px 6px;gap:5px}
  .dskt-live .dskt-answer-text{font-size:11px}
  .dskt-live .dskt-answer .dskt-btn{height:24px;padding:0 8px;font-size:11px}
  .dskt-live-auto-help{padding:7px 8px;font-size:10.5px}
}
.dskt-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-toggle{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;padding:2px 4px;border-radius:6px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font:inherit;font-size:11.5px;cursor:pointer}
.dskt-toggle:hover{color:var(--dsw-alias-label-primary,#1a1a1a);background:var(--dsw-alias-bg-layer-2,#f2f3f5)}
.dskt-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:48px 20px;border:1px dashed var(--dsw-alias-border-l2,#d8d8d8);border-radius:14px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-size:13px;text-align:center;background:var(--dsw-alias-bg-layer-1,#fff);overflow-wrap:anywhere}
.dskt-empty-icon{display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#f2f3f5);color:var(--dsw-alias-label-tertiary,#999)}
.dskt-section{display:flex;flex-direction:column;gap:8px}
.dskt-section-head{display:flex;align-items:center;gap:8px}
.dskt-section-title{font-size:12px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-section-line{flex:1;height:1px;background:var(--dsw-alias-border-l1,#e6e6e6)}
.dskt-section-count{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);background:var(--dsw-alias-bg-layer-2,#f0f1f3);border-radius:99px;padding:1px 8px;font-variant-numeric:tabular-nums}
.dskt-sched{display:flex;flex-direction:column;gap:8px}
.dskt-sched-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:11px;padding:10px 13px;font-size:12.5px}
.dskt-sched-title{font-weight:600;color:var(--dsw-alias-label-primary,#1a1a1a);cursor:pointer;overflow-wrap:anywhere}
.dskt-sched-title:hover{color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-sched-expr{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary,#666);background:var(--dsw-alias-bg-layer-2,#f4f5f6);border-radius:6px;padding:2px 7px;max-width:100%;overflow-wrap:anywhere}
.dskt-sched-next{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-variant-numeric:tabular-nums}
.dskt-footer{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#9a9a9a);padding-top:4px}
.dskt-skeleton{width:100%;height:90px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f0f1f3)}
.dskt-select,.dskt-periods{max-width:100%}
.dskt-cwd span,.dskt-daymeta{overflow:hidden;text-overflow:ellipsis}
.dskt-meta,.dskt-sched,.dskt-footer{overflow-wrap:anywhere}
.dskt-periods{flex-wrap:wrap}
.dskt-search{min-width:0}
@container (max-width:420px){.dskt-dayhead{flex-wrap:wrap;height:auto;min-height:40px;padding:6px 0}.dskt-daymeta{margin-left:0}.dskt-daydate,.dskt-dayline{display:none}.dskt-searchwrap{min-width:100%}.dskt-task{padding:10px}.dskt-prompt{-webkit-line-clamp:2;max-height:calc(1.45em * 2)}.dskt-badge,.dskt-hourmeta,.dskt-metric{white-space:normal;overflow-wrap:anywhere}}
@container (max-width:1080px){
  .dskt-overview{grid-template-columns:repeat(2,minmax(0,1fr))}
  .dskt-modelpanel{grid-column:1 / -1}
  .dskt-modellist>.dskt-modelrow:nth-child(n+5){display:flex}
}
@container (max-width:640px){.dskt-page{padding:16px 20px 36px;gap:14px}.dskt-title{font-size:18px}.dskt-searchwrap{max-width:none}.dskt-dayitem,.dskt-hourgroup{padding-left:14px}.dskt-tab{padding:6px 8px}}
@container (max-width:720px){
  .dskt-page{padding:18px max(20px,env(safe-area-inset-right)) max(40px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));gap:16px}
  .dskt-header{gap:12px}
  .dskt-logo{width:36px;height:36px;border-radius:10px}
  .dskt-title{font-size:19px}
  .dskt-heading{gap:12px}
  .dskt-btn{height:40px}
  .dskt-overview{gap:12px}
  .dskt-stat{padding:14px 14px 12px;border-radius:12px;gap:6px}
  .dskt-stat-top{gap:8px;font-size:12px}
  .dskt-stat-icon{width:22px;height:22px;border-radius:6px}
  .dskt-stat-value{font-size:22px}
  .dskt-stat-foot{gap:10px;font-size:11px}
  .dskt-modelrow-top{flex-direction:column;align-items:flex-start;gap:2px}
  .dskt-modelrow-val{flex-wrap:wrap;justify-content:flex-start;white-space:normal}
  .dskt-modelrow-name{width:100%;font-size:11.5px;color:var(--dsw-alias-label-primary,#1a1a1a);white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;word-break:break-word}
  .dskt-model{white-space:normal;overflow:visible;text-overflow:clip;flex-wrap:wrap;row-gap:2px;align-items:flex-start}
  .dskt-model-name{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
  .dskt-model-stats,.dskt-model-speed{white-space:normal}
  .dskt-cwd{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
  .dskt-cwd span{overflow:visible;text-overflow:clip}
  .dskt-daymeta{white-space:normal;overflow:visible;text-overflow:clip}
  .dskt-statuschip{font-size:11px;padding:3px 8px}
  .dskt-statuschip-dot{display:none}
  .dskt-modelpanel{padding:14px 14px;border-radius:12px;gap:10px}
  .dskt-chart{padding:14px;border-radius:12px;gap:12px}
  .dskt-chart-head{gap:8px}
  .dskt-chart-title{font-size:13px}
  .dskt-chart-total{font-size:11.5px}
  .dskt-chart-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));width:100%;margin-left:0}
  .dskt-chart-metric{height:40px;min-width:0;padding:0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}
  .dskt-chart-plot{gap:4px}
  .dskt-chart-scale{min-width:30px;height:72px;font-size:9.5px}
  .dskt-chart-barwrap{height:72px}
  .dskt-chart-bars{gap:4px}
  .dskt-chart-bar{max-width:24px}
  .dskt-chart-label{font-size:9.5px}
  .dskt-chart-tip{max-width:min(220px,calc(100% - 16px));white-space:normal;font-size:10.5px;padding:7px 8px}
  .dskt-toolbar{gap:10px}
  .dskt-toolbar-filters{width:100%;gap:10px}
  .dskt-toolbar-filters>.dskt-periods{width:100%;flex-wrap:wrap}
  .dskt-toolbar-filters>.dskt-periods .dskt-tab{flex:1 1 64px;min-width:0;height:40px;padding:0 6px;font-size:12px}
  .dskt-toolbar-filters>.dskt-searchwrap{flex:1 1 100%;max-width:none;min-width:0}
  .dskt-search,.dskt-select{height:40px;font-size:16px}
  .dskt-toolbar-filters>.dskt-select{width:100%}
  .dskt-toolbar-actions{width:100%;justify-content:flex-end}
    .dskt-dayhead{height:auto;min-height:38px;padding:5px 0;flex-wrap:wrap;row-gap:2px}
  .dskt-dayline{min-width:8px}
  .dskt-daymeta{font-size:10.5px}
  .dskt-dayitem,.dskt-hourgroup{padding-left:16px}
  .dskt-hourgroup{gap:6px;padding-bottom:8px}
  .dskt-hourtime{font-size:10.5px;padding:1px 6px}
  .dskt-hourmeta{font-size:10px}
  .dskt-task{padding:11px 12px;border-radius:11px;gap:8px}
  .dskt-task-head{gap:8px}
  .dskt-task-title{font-size:13px}
  .dskt-warning-line,.dskt-error-line{font-size:11.5px;padding:6px 8px}
  .dskt-iconbtn{width:40px;height:40px}
  .dskt-metric{font-size:11px;padding:2px 7px}
  .dskt-approval{padding:8px;gap:8px}
  .dskt-approval-actions{width:100%;justify-content:flex-end}
  .dskt-approval-actions .dskt-btn{height:40px;min-width:40px}
  .dskt-sched-title{display:inline-flex;align-items:center;min-height:40px;padding:4px 0}
  .dskt-sched-row{padding:9px 10px;font-size:12px}
  .dskt-sched-expr{font-size:10.5px}
  .dskt-footer{font-size:10.5px}
}
@container (max-width:600px){
  .dskt-page{padding:14px max(16px,env(safe-area-inset-right)) max(32px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));gap:14px}
  .dskt-overview{grid-template-columns:minmax(0,1fr)}
  .dskt-modelpanel{grid-column:auto}
}
@container (max-width:420px){
  .dskt-page{padding:14px max(16px,env(safe-area-inset-right)) max(32px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));gap:14px}
  .dskt-title{font-size:18px}
  .dskt-logo{width:34px;height:34px}
  .dskt-stat-value{font-size:22px}
  .dskt-chart{padding:14px}
  .dskt-chart-scale{min-width:26px;height:68px}
  .dskt-chart-barwrap{height:68px}
  .dskt-chart-bar{max-width:22px}
  .dskt-daydate,.dskt-dayline{display:none}
  .dskt-daymeta{margin-left:0}
  .dskt-task{padding:10px;gap:7px}
  .dskt-metric{gap:4px}
  .dskt-approval-actions .dskt-btn{flex:1}
}
@media (max-width:720px){
}
@media (max-width:600px){
}
@media (max-width:520px){
}
@media (max-width:1024px){
  .dskt-btn{height:40px}
  .dskt-iconbtn{width:40px;height:40px}
  .dskt-search,.dskt-select{height:40px;font-size:16px}
  .dskt-config-input,.dskt-assign-search{font-size:16px}
  .dskt-tab{min-height:40px;min-width:40px}
  .dskt-chart-metric{height:40px}
  .dskt-statuschip{min-height:30px}
  .dskt-statuschip::before{content:"";position:absolute;left:0;right:0;top:-6px;bottom:-6px}
  .dskt-toggle{width:40px;height:40px}
  .dskt-prompt{display:block;-webkit-line-clamp:unset;max-height:none;overflow:visible}
  .dskt-live-itemtitle{display:flex;align-items:center;min-height:40px;line-height:1.35;white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
  .dskt-live-auto,.dskt-live-pin,.dskt-live-toggle{width:40px;height:40px}
  .dskt-live-auto svg,.dskt-live-pin svg{width:18px;height:18px}
  .dskt-live .dskt-approval-actions .dskt-btn,.dskt-live .dskt-answer .dskt-btn,.dskt-answer .dskt-btn,.dskt-approval-actions .dskt-btn{height:40px;min-width:40px;padding:0 12px;font-size:12px}
  .dskt-sched-title{display:inline-flex;align-items:center;min-height:40px;padding:4px 0}
  .dskt-config-check{width:22px;height:22px}
  .dskt-config-input,.dskt-config-save{height:40px}
  .dskt-assign-search{height:40px}
  .dskt-assign-session{min-height:40px}
}
@media (max-width:600px){
  .dskt-assign-backdrop{align-items:stretch;padding:0;background:var(--dsw-alias-bg-base,#fafafa)}
  .dskt-assign-modal{width:100%;height:100vh;height:100dvh;max-height:100dvh;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));border:0;border-radius:0;box-shadow:none}
  .dskt-assign-search{height:44px;font-size:16px}
  .dskt-assign-session{min-height:44px}
  .dskt-config-row{padding:10px;gap:10px}
  .dskt-config-desc{font-size:11.5px}
  .dskt-config-row-dir{align-items:stretch}
  .dskt-config-inputwrap{width:100%;flex-wrap:wrap}
  .dskt-config-input{flex:1;width:auto;min-width:0;height:44px;font-size:16px}
  .dskt-config-save{height:44px;width:44px;font-size:13px}
  .dskt-assign-back{height:44px}
  .dskt-live{max-height:calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom))}
}
@media (hover:none) and (pointer:coarse){
  .dskt-btn{min-height:40px}
  .dskt-iconbtn{width:40px;height:40px}
  .dskt-search,.dskt-select,.dskt-config-input,.dskt-assign-search{font-size:16px}
  .dskt-live-itemtitle{display:flex;align-items:center;min-height:40px}
  .dskt-live .dskt-approval-actions .dskt-btn,.dskt-live .dskt-answer .dskt-btn,.dskt-answer .dskt-btn,.dskt-approval-actions .dskt-btn{height:40px;min-width:40px}
  .dskt-config-check{width:22px;height:22px}
  .dskt-config-row{min-height:44px}
  .dskt-sched-title{display:inline-flex;align-items:center;min-height:40px;padding:4px 0}
  .dskt-toggle{min-width:40px;min-height:40px}
  .dskt-live-auto,.dskt-live-pin,.dskt-live-toggle{width:40px;height:40px}
  .dskt-live-fab{min-width:44px;height:44px}
}
`

    const STYLE_ID = 'dsh-tasks-styles'

    function installStyles() {
      let stopped = false
      const applyTo = (doc) => {
        if (!doc || !doc.head || !doc.getElementById) return
        const existing = doc.getElementById(STYLE_ID)
        if (existing) {
          if (existing.textContent !== CSS) existing.textContent = CSS
          return
        }
        const style = doc.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        doc.head.appendChild(style)
      }
      applyTo(document)
      const timer = setInterval(() => { if (!stopped) applyTo(document) }, 3000)
      return () => {
        stopped = true
        clearInterval(timer)
        const existing = document.getElementById(STYLE_ID)
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
      }
    }

    /* ---------- data hook ---------- */

    const EMPTY_DATA = {
      ok: true, generatedAt: 0, tasks: [], scheduled: [], workspaces: [], config: { floatingPanel: true }, stats: null, error: null,
    }

    function createTasksSource() {
      let state = { status: 'idle', data: EMPTY_DATA, error: null }
      const listeners = new Set()
      let inflight = null
      let revision = 0

      function setState(patch) {
        state = { ...state, ...patch }
        for (const listener of [...listeners]) listener()
      }

      async function load(force) {
        if (inflight) return inflight
        const started = revision
        if (state.status === 'idle' || (force && state.status === 'error')) setState({ status: 'loading' })
        const task = fetchTasks(force === true)
          .then((payload) => {
            // A successful write supersedes any older poll still in flight.
            if (started === revision) setState({ status: 'ready', data: { ...EMPTY_DATA, ...payload }, error: null })
            return payload
          })
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error)
            if (started === revision) setState({ status: state.status === 'ready' ? 'ready' : 'error', error: message })
            return state.data
          })
          .finally(() => { if (inflight === task) inflight = null })
        inflight = task
        return task
      }

      async function mutate(body) {
        try {
          const payload = await postOp(body)
          revision++
          setState({ status: 'ready', data: { ...EMPTY_DATA, ...payload }, error: null })
          return true
        } catch (error) {
          setState({ error: error instanceof Error ? error.message : String(error) })
          return false
        }
      }

      async function summarizePeriod(period, status, search) {
        return postOp({ op: 'summarizePeriod', period, status, search })
      }

      async function summarizePeriods() {
        return postOp({ op: 'summarizePeriods' })
      }

      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        pendingInteractions: EMPTY_PENDING_INTERACTIONS,
        panelPolling: false,
        sessionPolling: false,
        applyConfig(patch) {
          if (!patch || typeof patch !== 'object') return
          setState({ data: { ...state.data, config: { ...(state.data.config ?? {}), ...patch } } })
        },
        load,
        mutate,
        summarizePeriod,
        summarizePeriods,
        addTodo: todoServiceApi.addTodo,
        listTodos: todoServiceApi.listTodos,
        updateTodo: todoServiceApi.updateTodo,
        deleteTodo: todoServiceApi.deleteTodo,
        assignTodo: todoServiceApi.assignTodo,
      }
    }

    function makeT(t) {
      return (key, params) => {
        const template = typeof t === 'function' ? t(key) : key
        return interpolate(typeof template === 'string' ? template : key, params)
      }
    }

    function labelFor(tt, key, shortKey) {
      const full = tt(key) !== key ? tt(key) : key
      if (!shortKey) return full
      return tt(shortKey) !== shortKey ? tt(shortKey) : full
    }

    /* ---------- components ---------- */

    function StatusBadge({ status, live, tt }) {
      const meta = STATUS_META[status] ?? STATUS_META.blank
      const label = tt(`status.${status}`) !== `status.${status}` ? tt(`status.${status}`) : status
      return h('span', { className: 'dskt-badge', 'data-tone': meta.tone },
        status === 'running' && live ? `${label} · ${tt('live.badge')}` : label)
    }

    function ApprovalActions({ pending, tt }) {
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(false)
      const answer = (outcome) => {
        if (busy || typeof pending.answer !== 'function' || pending.answerable === false) return
        setBusy(true)
        setFailed(false)
        Promise.resolve()
          .then(() => pending.answer(outcome))
          .catch(() => {
            setBusy(false)
            setFailed(true)
          })
      }
      const disabled = busy || pending.answerable === false
      const reason = typeof pending.reason === 'string' && pending.reason.trim() ? pending.reason.trim() : null
      return h('div', { className: 'dskt-approval' },
        h('span', { className: 'dskt-approval-text' },
          tt('approval.tool', { toolName: pending.toolName || 'tool' }),
          reason ? ` · ${reason}` : ''),
        h('div', { className: 'dskt-approval-actions' },
          h('button', {
            type: 'button',
            className: 'dskt-btn dskt-approval-reject',
            disabled,
            onClick: () => answer('rejected'),
          }, tt('approval.reject')),
          h('button', {
            type: 'button',
            className: 'dskt-btn dskt-btn-primary dskt-approval-allow',
            disabled,
            onClick: () => answer('allowed-once'),
          }, tt('approval.allow'))),
        failed && h('span', { className: 'dskt-approval-error', role: 'status' }, tt('approval.failed')))
    }

    const TaskCard = React.memo(function TaskCard({
      task, openSession, tt, today, liveSpeeds, pendingApproval, onTodoDone, onDeleteTodo, onAssignTodo,
    }) {
      const onOpen = () => openSession(task.sessionId ?? task.id)
      const meta = STATUS_META[task.status] ?? STATUS_META.blank
      const displayTitle = taskDisplayTitle(task)

      if (task.type === 'todo') {
        const done = task.todoDone === true
        const noteText = typeof task.promptFull === 'string' && task.promptFull
          ? task.promptFull
          : (typeof task.prompt === 'string' ? task.prompt : '')
        const noteRow = noteText
          ? h('div', { className: 'dskt-prompt', title: noteText, 'data-empty': 'false' }, promptExcerpt(noteText))
          : null
        const cwdRow = task.cwd
          ? h('div', { className: 'dskt-cwd', title: task.cwd }, h(IconFolder, { size: 12 }), h('span', null, task.cwd))
          : null
        return h('div', {
          className: 'dskt-task dskt-todo-card',
          'data-task-id': task.id,
          'data-status': task.status,
          'data-type': 'todo',
        },
        h('div', { className: 'dskt-task-head' },
          h('span', {
            className: 'dskt-dot',
            style: { background: meta.color, color: meta.color },
            'aria-hidden': 'true',
          }),
          h('div', { className: 'dskt-task-headmain' },
            h('div', { className: 'dskt-task-titlerow' },
              h('span', { className: 'dskt-task-title' }, displayTitle || tt('task.noTitle')),
              h(StatusBadge, { status: task.status, live: false, tt }),
              task.source && h('span', { className: 'dskt-badge', 'data-tone': 'muted' }, task.source)),
            noteRow,
            cwdRow)),
        h('div', { className: 'dskt-todo-footer' },
          h('span', { className: 'dskt-todo-time' }, tt('task.created', { time: formatTime(task.createdAt) })),
          h('div', { className: 'dskt-todo-buttons' },
            !done && h('button', {
              type: 'button',
              className: 'dskt-btn dskt-btn-primary dskt-todo-assign',
              title: tt('todo.assignAction'),
              'aria-label': tt('todo.assignAction'),
              onClick: () => onAssignTodo?.(task),
            }, tt('todo.assign')),
            task.sessionId && h('button', {
              type: 'button',
              className: 'dskt-btn dskt-btn-ghost dskt-todo-open',
              onClick: () => openSession(task.sessionId),
            }, tt('task.openAction')),
            h('button', {
              type: 'button',
              className: 'dskt-btn dskt-todo-toggle',
              onClick: () => onTodoDone?.(task.todoId, !done),
            }, done ? tt('task.todoReopen') : tt('task.todoDone')),
            h('button', {
              type: 'button',
              className: 'dskt-btn dskt-btn-ghost dskt-todo-delete',
              onClick: () => onDeleteTodo?.(task.todoId),
            }, tt('task.todoDelete')))))
      }

      const titleRow = h('div', { className: 'dskt-task-titlerow' },
        h('span', { className: 'dskt-task-title' },
          displayTitle || tt('task.noTitle')),
        h(StatusBadge, { status: task.status, live: task.live, tt }),
        task.isSubagent && h('span', { className: 'dskt-badge', 'data-tone': 'muted' }, tt('task.subagent')))

      const rawPrompt = typeof task.promptFull === 'string' && task.promptFull
        ? task.promptFull
        : (typeof task.prompt === 'string' ? task.prompt : '')
      const fullPrompt = task.isSubagent ? stripSubagentPrefix(rawPrompt) : rawPrompt
      const promptText = promptExcerpt(fullPrompt)
      const promptRow = h('div', {
        className: 'dskt-prompt',
        title: fullPrompt || tt('task.promptEmpty'),
        'data-empty': String(!fullPrompt),
      }, promptText || tt('task.promptEmpty'))

      const cwdRow = task.cwd
        ? h('div', { className: 'dskt-cwd', title: task.cwd }, h(IconFolder, { size: 12 }), h('span', null, task.cwd))
        : null

      const metrics = h('div', { className: 'dskt-metrics' },
        h('span', {
          className: 'dskt-metric',
          'data-kind': 'total',
          title: tt('task.tokens', { total: formatInteger(task.usage.total) }),
        },
          h('span', { className: 'dskt-metric-label' }, tt('task.tokensLabel')),
          h('b', null, formatTokens(task.usage.total))),
        h('span', {
          className: 'dskt-metric',
          title: tt('task.tokens', { total: formatInteger(task.usage.input) }),
        },
          h('span', { className: 'dskt-metric-label' }, tt('task.inLabel')),
          h('b', null, formatTokens(task.usage.input))),
        h('span', {
          className: 'dskt-metric',
          title: tt('task.tokens', { total: formatInteger(task.usage.output) }),
        },
          h('span', { className: 'dskt-metric-label' }, tt('task.outLabel')),
          h('b', null, formatTokens(task.usage.output))),
        h('span', { className: 'dskt-metric', title: `${tt('stat.cacheRead')}: ${formatInteger(task.usage.cacheRead)}` },
          h('span', { className: 'dskt-metric-label' }, tt('task.cacheLabel')),
          h('b', null, formatTokens((task.usage.cacheRead ?? 0) + (task.usage.cacheWrite ?? 0)))),
        task.usage.cacheWrite > 0 && h('span', {
          className: 'dskt-metric',
          title: tt('task.tokens', { total: formatInteger(task.usage.cacheWrite) }),
        },
          h('span', { className: 'dskt-metric-label' }, tt('task.cacheWriteLabel')),
          h('b', null, formatTokens(task.usage.cacheWrite))),
        h('span', { className: 'dskt-metric' },
          h('span', { className: 'dskt-metric-label' }, tt('task.callsLabel')),
          h('b', null, String(task.calls))),
        task.turns > 0 && h('span', { className: 'dskt-metric' }, tt('task.turns', { turns: task.turns })),
        h('span', { className: 'dskt-metric' }, tt('task.steps', { steps: task.steps })),
        task.toolCalls > 0 && h('span', { className: 'dskt-metric' }, tt('task.tools', { tools: task.toolCalls })))

      const taskModels = activeModels(task)
      const modelsRow = taskModels.length > 0
        ? h('div', { className: 'dskt-models' },
          taskModels.slice(0, 4).map((model) => {
            const live = task.status === 'running'
              ? liveSpeeds?.get(liveSpeedKey(task.id, model.provider, model.model))
              : null
            const liveSpeed = formatSpeed(live?.rate)
            const averageSpeed = formatSpeed(model.speedOutputTokens / (model.generationMs / 1000))
            const speed = liveSpeed ?? averageSpeed
            return h('span', {
              key: `${model.provider}/${model.model}`,
              className: 'dskt-model',
              title: `${model.provider}/${model.model} · ${formatInteger(model.usage.total)} tokens`,
            },
            h('span', { className: 'dskt-model-name' }, `${model.provider}/${model.model}`),
            h('span', { className: 'dskt-model-stats' },
              `${formatTokens(model.usage.total)} · ${tt('models.calls', { calls: model.calls })}`),
            speed && h('span', {
              className: 'dskt-model-speed',
              'data-live': liveSpeed ? 'true' : undefined,
              title: liveSpeed
                ? tt('models.taskLiveSpeedTitle', {
                  speed,
                  seconds: LIVE_SPEED_WINDOW_MS / 1000,
                })
                : tt('models.speedTitle', {
                  speed,
                  seconds: (model.generationMs / 1000).toFixed(2),
                }),
            }, tt('models.speed', { speed })))
          }))
        : null

      const footerRow = h('div', { className: 'dskt-meta' },
        h('span', null, tt('task.updated', { time: formatTime(task.updatedAt) })),
        h('span', null, tt('task.created', { time: formatTime(task.createdAt) })))

      const head = h('div', { className: 'dskt-task-head' },
        h('span', { className: 'dskt-dot', style: { background: meta.color, color: meta.color }, 'data-running': String(task.status === 'running'), 'aria-hidden': 'true' }),
        h('div', { className: 'dskt-task-headmain' },
          titleRow,
          promptRow,
          cwdRow),
        h('div', { className: 'dskt-task-actions' },
          h('button', {
            type: 'button',
            className: 'dskt-iconbtn',
            title: tt('task.openAction'),
            'aria-label': tt('task.openAction'),
            onClick: onOpen,
          }, h(IconChevron, { size: 14 }))))

      return h('div', { className: 'dskt-task', 'data-task-id': task.id, 'data-status': task.status },
        head,
        task.status === 'approval' && pendingApproval && pendingApproval.kind === 'approval'
          && h(ApprovalActions, { key: pendingApproval.key, pending: pendingApproval, tt }),
        metrics,
        modelsRow,
        task.status === 'incomplete' && h('div', {
          className: 'dskt-warning-line',
          role: 'status',
        }, `⚠ ${tt('task.incompleteHint')}`),
        task.error && h('div', { className: 'dskt-error-line' }, `⚠ ${tt('task.error', { message: task.error })}`),
        footerRow)
    }, (prev, next) => prev.today === next.today && prev.tt === next.tt
      && prev.openSession === next.openSession
      && prev.onTodoDone === next.onTodoDone
      && prev.onDeleteTodo === next.onDeleteTodo
      && prev.onAssignTodo === next.onAssignTodo
      && prev.liveSignature === next.liveSignature
      && prev.pendingApproval === next.pendingApproval
      && JSON.stringify(prev.task) === JSON.stringify(next.task))

    function TodoAssignModal({ todo, workspaces, busy, error, tt, onSelect, onClose }) {
      const [query, setQuery] = useState('')
      const [workspaceId, setWorkspaceId] = useState('')
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) onClose()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [busy, onClose])
      const selectedWorkspace = workspaceId
        ? workspaces.find((workspace) => workspace.workspaceId === workspaceId)
        : null
      const text = query.trim().toLowerCase()
      const visibleWorkspaces = workspaces.filter((workspace) => (
        !text
        || String(workspace.title ?? '').toLowerCase().includes(text)
        || String(workspace.directory ?? '').toLowerCase().includes(text)
      ))
      const sessions = selectedWorkspace?.sessions ?? []
      const visibleSessions = sessions.filter((session) => (
        !text
        || String(session.title ?? '').toLowerCase().includes(text)
        || String(session.sessionId).toLowerCase().includes(text)
      ))
      const detail = todo.promptFull || todo.prompt
      return h('div', {
        className: 'dskt-assign-backdrop',
        role: 'presentation',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && !busy) onClose()
        },
      }, h('div', {
        className: 'dskt-assign-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': selectedWorkspace ? tt('todo.sessionTitle') : tt('todo.assignTitle'),
      },
      h('div', { className: 'dskt-assign-head' },
        h('div', { className: 'dskt-assign-headmain' },
          selectedWorkspace && h('button', {
            type: 'button',
            className: 'dskt-btn dskt-btn-ghost dskt-assign-back',
            disabled: busy,
            onClick: () => {
              if (busy) return
              setWorkspaceId('')
              setQuery('')
            },
          }, tt('todo.back')),
          h('span', { className: 'dskt-assign-title' },
            selectedWorkspace ? tt('todo.sessionTitle') : tt('todo.assignTitle'))),
        h('button', {
          type: 'button',
          className: 'dskt-iconbtn',
          title: tt('todo.close'),
          'aria-label': tt('todo.close'),
          disabled: busy,
          onClick: onClose,
        }, '×')),
      h('div', { className: 'dskt-assign-todo' },
        h('span', { className: 'dskt-assign-todotitle' }, todo.title),
        detail && h('span', { className: 'dskt-assign-todonote' }, promptExcerpt(detail, 160))),
      selectedWorkspace && h('div', { className: 'dskt-assign-workspace' },
        h('span', { className: 'dskt-assign-workspacetitle' }, selectedWorkspace.title),
        h('span', { className: 'dskt-assign-workspacedir' }, selectedWorkspace.directory)),
      h('div', { className: 'dskt-assign-hint' },
        selectedWorkspace ? tt('todo.sessionHint') : tt('todo.assignHint')),
      h('input', {
        className: 'dskt-assign-search',
        value: query,
        placeholder: selectedWorkspace ? tt('todo.sessionSearch') : tt('todo.assignSearch'),
        'aria-label': selectedWorkspace ? tt('todo.sessionSearch') : tt('todo.assignSearch'),
        disabled: busy,
        onChange: (event) => setQuery(event.target.value),
      }),
      error && h('div', { className: 'dskt-assign-error', role: 'status' }, error),
      selectedWorkspace
        ? h('div', { className: 'dskt-assign-list' },
          h('button', {
            type: 'button',
            className: 'dskt-assign-session dskt-assign-new',
            disabled: busy,
            title: busy ? tt('todo.assignBusy') : tt('todo.newSessionTitle'),
            'aria-label': busy ? tt('todo.assignBusy') : tt('todo.newSessionTitle'),
            onClick: () => onSelect({ workspaceId: selectedWorkspace.workspaceId }),
          }, h('span', { className: 'dskt-assign-sessiontitle' }, busy ? tt('todo.assignBusy') : tt('todo.newSession'))),
          visibleSessions.map((session) => h('button', {
            key: session.sessionId,
            type: 'button',
            className: 'dskt-assign-session',
            'data-session-id': session.sessionId,
            disabled: busy,
            title: `${session.title} · ${session.sessionId}`,
            onClick: () => onSelect({
              workspaceId: selectedWorkspace.workspaceId,
              sessionId: session.sessionId,
            }),
          },
          h('span', { className: 'dskt-assign-sessiontitle' }, session.title),
          h('span', { className: 'dskt-assign-sessionmeta' }, session.sessionId))),
          visibleSessions.length === 0 && h('div', { className: 'dskt-assign-empty' }, tt('todo.noSessions')))
        : h('div', { className: 'dskt-assign-list' },
          visibleWorkspaces.map((workspace) => h('button', {
            key: workspace.workspaceId || workspace.directory,
            type: 'button',
            className: 'dskt-assign-session dskt-assign-workspace',
            'data-workspace-id': workspace.workspaceId,
            disabled: busy,
            title: workspace.directory ? `${workspace.title} · ${workspace.directory}` : workspace.title,
            onClick: () => {
              if (busy) return
              setWorkspaceId(workspace.workspaceId)
              setQuery('')
            },
          },
          h('span', { className: 'dskt-assign-sessiontitle' }, workspace.title || workspace.directory),
          h('span', { className: 'dskt-assign-sessionmeta' }, workspace.directory))),
          visibleWorkspaces.length === 0 && h('div', { className: 'dskt-assign-empty' }, tt('todo.noWorkspaces')))))
    }

    function LiveTasksOverlay({ t, source, useDocumentPortal, usePanelInfo, useSessions }) {
      const language = t('panel.title')
      const tt = useMemo(() => makeT(t), [t, language])
      const Portal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null
      const activePanelId = usePanelInfo(info => (info && info.activePanelId) ?? null)
      const hasSession = useSessions((list) => {
        const byId = list && list.byId
        if (!byId) return false
        return Object.values(byId).some((session) => (session && session.retainedBy && session.retainedBy.mainView) > 0)
      })
      const state = useSyncExternalStore(source.subscribe, source.getSnapshot)
      const pendingInteractions = useSyncExternalStore(
        source.pendingInteractions.subscribe,
        source.pendingInteractions.getSnapshot,
      )
      const [position, setPosition] = useState(() => readLivePosition())
      const [dragging, setDragging] = useState(false)
      const [openAnchor, setOpenAnchor] = useState(null)
      const [collapsed, setCollapsed] = useState(() => !readLivePinned())
      const [pinned, setPinned] = useState(() => readLivePinned())
      const [autoConfigBusy, setAutoConfigBusy] = useState(false)
      const [headerHelp, setHeaderHelp] = useState(null)
      const [matchedWidth, setMatchedWidth] = useState(0)
      const [matchedRight, setMatchedRight] = useState(0)
      const panelRef = useRef(null)
      const fabRef = useRef(null)
      const fabDragRef = useRef(null)
      const fabMovedRef = useRef(false)
      const panelSizeRef = useRef({ width: 0, height: 0 })
      const previousPanelRef = useRef(activePanelId)
      const positionRef = useRef(position)
      const dragRef = useRef(null)
      const { data, status } = state
      const autoApprove = data.config?.autoApprove === true
      const pendingAnswerTaskIds = useMemo(() => {
        const sessions = new Set()
        if (pendingInteractions && typeof pendingInteractions.forEach === 'function') {
          for (const [sessionId, pending] of pendingInteractions) {
            if (sessionId && pending && pending.kind !== 'approval') sessions.add(sessionId)
          }
        }
        const latest = new Map()
        for (const task of data.tasks ?? []) {
          const sessionId = task && task.sessionId
          if (!sessionId || !sessions.has(sessionId)) continue
          const existing = latest.get(sessionId)
          if (!existing || compareTasksByLatestPrompt(task, existing) < 0) latest.set(sessionId, task)
        }
        return new Set([...latest.values()].map((task) => task.id))
      }, [data.tasks, pendingInteractions])
      const active = useMemo(() => (data.tasks ?? [])
        .filter((task) => (
          task.status === 'running'
          || task.status === 'approval'
          || pendingAnswerTaskIds.has(task.id)
        ))
        .sort((a, b) => {
          const aAnswer = pendingAnswerTaskIds.has(a.id)
          const bAnswer = pendingAnswerTaskIds.has(b.id)
          if (aAnswer !== bAnswer) return aAnswer ? -1 : 1
          if (a.status !== b.status) return a.status === 'approval' ? -1 : 1
          return compareTasksByLatestPrompt(a, b)
        }), [data.tasks, pendingAnswerTaskIds])
      const runningCount = active.filter((task) => (
        task.status === 'running' && !pendingAnswerTaskIds.has(task.id)
      )).length
      const pendingAnswerCount = active.filter((task) => pendingAnswerTaskIds.has(task.id)).length
      const floatingEnabled = !data.config || data.config.floatingPanel !== false
      const isConversationPage = activePanelId === null || activePanelId === 'conversation'
      const page = isConversationPage ? (hasSession ? 'conversation' : 'home')
        : activePanelId === 'plugins' ? 'plugins' : 'other'
      const pageEnabled = page === 'conversation'
        ? data.config?.floatingConversation !== false
        : page === 'home'
          ? data.config?.floatingHome !== false
          : page === 'plugins'
            ? data.config?.floatingPlugins !== false
            : data.config?.floatingOther !== false
      // Auto-approve needs its control visible even when the floating panel is
      // otherwise disabled for this page; turning it off restores the config.
      const visible = autoApprove || (floatingEnabled && pageEnabled)
      const hasActive = visible && active.length > 0
      const pollInterval = hasActive ? RUNNING_POLL_MS : IDLE_POLL_MS

      useEffect(() => {
        const doc = document
        const tick = () => {
          if (doc.hidden || source.panelPolling || source.sessionPolling) return
          void source.load(false)
        }
        tick()
        const timer = setInterval(tick, pollInterval)
        doc.addEventListener('visibilitychange', tick)
        return () => {
          clearInterval(timer)
          doc.removeEventListener('visibilitychange', tick)
        }
      }, [source, pollInterval])

      useEffect(() => {
        positionRef.current = position
      }, [position])

      useEffect(() => {
        if (!visible || collapsed || pinned) return undefined
        const timer = setTimeout(() => {
          setHeaderHelp(null)
          setCollapsed(true)
        }, LIVE_AUTO_MINIMIZE_MS)
        return () => clearTimeout(timer)
      }, [collapsed, pinned, visible])

      useEffect(() => {
        if (previousPanelRef.current === activePanelId) return
        previousPanelRef.current = activePanelId
        if (pinned) return
        setHeaderHelp(null)
        setCollapsed(true)
      }, [activePanelId, pinned])

      useEffect(() => {
        if (collapsed) setOpenAnchor(null)
      }, [collapsed])

      useLayoutEffect(() => {
        const clampNow = () => {
          const panel = panelRef.current
          const fab = fabRef.current
          const target = panel || fab
          const current = positionRef.current
          if (panel) {
            const rect = panel.getBoundingClientRect()
            if (rect.width > 0 || rect.height > 0) {
              panelSizeRef.current = { width: rect.width, height: rect.height }
            }
          }
          if (openAnchor) return
          if (!target || !current) return
          const rect = target.getBoundingClientRect()
          const next = clampLivePosition(current.left, current.top, rect.width, rect.height)
          if (next.left === current.left && next.top === current.top) return
          positionRef.current = next
          setPosition(next)
          saveLivePosition(next)
        }
        clampNow()
        window.addEventListener('resize', clampNow)
        return () => window.removeEventListener('resize', clampNow)
      }, [collapsed, matchedWidth, openAnchor])

      useEffect(() => {
        let target = null
        let observer = null
        const update = () => {
          if (!target || !target.isConnected) {
            setMatchedWidth((current) => (current === 0 ? current : 0))
            setMatchedRight((current) => (current === 0 ? current : 0))
            return
          }
          const rect = target.getBoundingClientRect()
          const width = rect.width > 0 ? Math.round(rect.width) : 0
          const right = width > 0 ? Math.max(0, Math.round((window.innerWidth || 0) - rect.right)) : 0
          setMatchedWidth((current) => (current === width ? current : width))
          setMatchedRight((current) => (current === right ? current : right))
        }
        const bind = () => {
          const candidate = [...document.querySelectorAll('[data-session-panel]')]
            .find((element) => element.getBoundingClientRect().width > 0) ?? null
          if (candidate === target) {
            update()
            return
          }
          observer?.disconnect()
          observer = null
          target = candidate
          if (target && typeof ResizeObserver === 'function') {
            observer = new ResizeObserver(update)
            observer.observe(target)
          }
          update()
        }
        bind()
        let queued = false
        const scheduleBind = () => {
          if (queued) return
          queued = true
          queueMicrotask(() => {
            queued = false
            bind()
          })
        }
        const mutation = typeof MutationObserver === 'function'
          ? new MutationObserver(scheduleBind)
          : null
        mutation?.observe(document.body, { childList: true, subtree: true })
        window.addEventListener('resize', update)
        return () => {
          mutation?.disconnect()
          observer?.disconnect()
          window.removeEventListener('resize', update)
        }
      }, [])

      const onPointerDown = (event) => {
        if (event.button !== 0) return
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return
        const panel = panelRef.current
        if (!panel) return
        const rect = panel.getBoundingClientRect()
        if (openAnchor) {
          const next = { left: Math.round(rect.left), top: Math.round(rect.top) }
          positionRef.current = next
          setPosition(next)
          setOpenAnchor(null)
        }
        dragRef.current = {
          pointerId: event.pointerId,
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
          width: rect.width,
          height: rect.height,
        }
        try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* pointer capture unavailable */ }
        setDragging(true)
        event.preventDefault()
      }

      const onPointerMove = (event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        const next = clampLivePosition(
          event.clientX - drag.offsetX,
          event.clientY - drag.offsetY,
          drag.width,
          drag.height,
        )
        positionRef.current = next
        setPosition(next)
      }

      const endDrag = (event) => {
        const drag = dragRef.current
        if (!drag) return
        dragRef.current = null
        setDragging(false)
        try { event.currentTarget.releasePointerCapture?.(drag.pointerId) } catch { /* pointer capture unavailable */ }
        if (positionRef.current) saveLivePosition(positionRef.current)
      }

      const body = active.length === 0
        ? h('div', { className: 'dskt-live-empty' },
          status === 'idle' || status === 'loading' ? tt('panel.loading') : tt('live.empty'))
        : active.map((task) => {
          const pending = task.sessionId && pendingInteractions && typeof pendingInteractions.get === 'function'
            ? pendingInteractions.get(task.sessionId)
            : undefined
          const answerPending = pendingAnswerTaskIds.has(task.id)
          const displayStatus = answerPending ? 'answer' : task.status
          const questionText = answerPending && pending && Array.isArray(pending.questions)
            && pending.questions[0] && typeof pending.questions[0].question === 'string'
            ? pending.questions[0].question
            : null
          const displayTitle = taskDisplayTitle(task)
          return h('div', {
            key: task.id,
            className: 'dskt-live-item',
            'data-status': displayStatus,
          },
          h('div', { className: 'dskt-live-itemtop' },
            h('button', {
              type: 'button',
              className: 'dskt-live-itemtitle',
              title: displayTitle || tt('task.noTitle'),
              onClick: () => source.openSession(task.sessionId ?? task.id),
            }, displayTitle || tt('task.noTitle')),
            h(StatusBadge, { status: displayStatus, live: task.live, tt })),
          task.status === 'approval' && pending && pending.kind === 'approval'
            && h(ApprovalActions, { key: pending.key, pending, tt }),
          answerPending && h('div', { className: 'dskt-answer' },
            h('span', {
              className: 'dskt-answer-text',
              title: questionText || undefined,
            },
              h('span', { className: 'dskt-answer-mark', 'aria-hidden': 'true' }, '?'),
              tt('answer.remind')),
            h('button', {
              type: 'button',
              className: 'dskt-btn dskt-btn-primary dskt-answer-open',
              title: tt('answer.openTitle'),
              'aria-label': tt('answer.openTitle'),
              onClick: () => {
                if (task.sessionId) source.openSession?.(task.sessionId)
                if (!pinned) setCollapsed(true)
              },
            }, tt('answer.open'))))
        })

      if (!visible) return null

      const startFabDrag = (event) => {
        if (event.button !== undefined && event.button !== 0) return
        const fab = fabRef.current
        if (!fab) return
        fabMovedRef.current = false
        const rect = fab.getBoundingClientRect()
        const size = panelSizeRef.current
        const expectedWidth = expectedPanelWidth()
        const panelWidth = expectedWidth > 0 ? expectedWidth : (size.width > 0 ? size.width : rect.width)
        const panelHeight = size.height > 0 ? size.height : rect.height
        const current = positionRef.current
        fabDragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originLeft: current ? current.left : (panelWidth > 0 ? rect.right - panelWidth : rect.left),
          originTop: current ? current.top : rect.top,
          width: panelWidth,
          height: panelHeight,
          moved: false,
        }
        try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* pointer capture unavailable */ }
      }
      const moveFabDrag = (event) => {
        const drag = fabDragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (!drag.moved && Math.hypot(dx, dy) < 4) return
        drag.moved = true
        event.preventDefault()
        const next = clampLivePosition(
          drag.originLeft + dx,
          drag.originTop + dy,
          drag.width,
          drag.height,
        )
        positionRef.current = next
        setPosition(next)
      }
      const endFabDrag = (event) => {
        const drag = fabDragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        fabDragRef.current = null
        try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch { /* pointer capture unavailable */ }
        if (drag.moved) {
          fabMovedRef.current = true
          if (positionRef.current) saveLivePosition(positionRef.current)
        }
      }

      const expectedPanelWidth = () => {
        const viewportWidth = window.innerWidth || 0
        if (viewportWidth <= 0) return 0
        const mobile = viewportWidth <= MOBILE_BREAKPOINT
        if (matchedWidth > 0) {
          return Math.min(
            matchedWidth,
            Math.max(0, viewportWidth - 16),
            mobile ? MOBILE_LIVE_WIDTH : Number.POSITIVE_INFINITY,
          )
        }
        return mobile
          ? Math.min(MOBILE_LIVE_WIDTH, Math.max(0, viewportWidth - 16))
          : Math.min(260, Math.max(0, viewportWidth - 24))
      }

      if (collapsed) {
        const viewportWidth = window.innerWidth || 0
        const panelWidth = expectedPanelWidth() || panelSizeRef.current.width
        let collapsedStyle
        if (position) {
          if (panelWidth > 0 && viewportWidth > 0) {
            const right = Math.max(8, Math.min(
              viewportWidth - 8,
              viewportWidth - (position.left + panelWidth),
            ))
            collapsedStyle = {
              top: `${position.top}px`,
              right: `${right}px`,
              left: 'auto',
              bottom: 'auto',
            }
          } else {
            collapsedStyle = {
              left: `${position.left}px`,
              top: `${position.top}px`,
              right: 'auto',
              bottom: 'auto',
            }
          }
        } else if (matchedWidth > 0) {
          collapsedStyle = { right: `${matchedRight}px` }
        }
        const fab = h('button', {
          type: 'button',
          className: 'dskt-live-fab',
          ref: fabRef,
          style: collapsedStyle,
          title: pendingAnswerCount > 0 ? tt('live.answerReminder') : tt('live.expand'),
          'aria-label': pendingAnswerCount > 0 ? tt('live.answerReminder') : tt('live.expand'),
          'data-answer': String(pendingAnswerCount > 0),
          onPointerDown: startFabDrag,
          onPointerMove: moveFabDrag,
          onPointerUp: endFabDrag,
          onPointerCancel: endFabDrag,
          onClick: (event) => {
            if (fabMovedRef.current) {
              fabMovedRef.current = false
              event.preventDefault()
              return
            }
            const fab = fabRef.current
            const rect = fab?.getBoundingClientRect()
            const viewportHeight = window.innerHeight || 0
            const gap = 8
            const maxHeight = rect && viewportHeight > 0 ? Math.floor(rect.top - gap - 8) : 0
            if (rect && viewportHeight > 0 && maxHeight >= 96) {
              const panelWidth = expectedPanelWidth()
              const maxRight = panelWidth > 0
                ? Math.max(8, viewportWidth - panelWidth - 8)
                : Number.POSITIVE_INFINITY
              setOpenAnchor({
                right: Math.min(Math.max(8, viewportWidth - rect.right), maxRight),
                bottom: Math.max(8, viewportHeight - rect.top + gap),
                maxHeight,
              })
            } else {
              setOpenAnchor(null)
            }
            setCollapsed(false)
          },
        },
        h(IconChecklist, { size: 19 }),
        h('span', {
          className: 'dskt-live-fab-count',
          'data-empty': String(runningCount === 0),
        }, String(runningCount)),
        pendingAnswerCount > 0 && h('span', {
          className: 'dskt-live-fab-answer',
          'aria-hidden': 'true',
        }, '?'))
        return Portal ? h(Portal, null, fab) : fab
      }

      const showHeaderHelp = (event, title, text) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const viewportWidth = window.innerWidth || 0
        const viewportHeight = window.innerHeight || 0
        const width = Math.min(240, Math.max(0, viewportWidth - 16))
        const left = Math.max(8, Math.min(rect.right - width, viewportWidth - width - 8))
        const below = rect.bottom + 8
        const above = below + 92 > viewportHeight
        setHeaderHelp({ left, top: above ? Math.max(8, rect.top - 8) : below, above, title, text })
      }
      const hideHeaderHelp = () => setHeaderHelp(null)
      const showAutoHelp = (event) => showHeaderHelp(event, tt('live.autoApprove'), tt('live.autoApproveHelp'))
      const showPinHelp = (event) => showHeaderHelp(event, tt('live.pin'), tt('live.pinHelp'))

      const viewportWidth = window.innerWidth || 0
      const mobileWidth = viewportWidth > 0 && viewportWidth <= MOBILE_BREAKPOINT ? MOBILE_LIVE_WIDTH : null
      const fittedWidth = matchedWidth > 0
        ? Math.min(
          matchedWidth,
          Math.max(0, viewportWidth - 16),
          mobileWidth ?? Number.POSITIVE_INFINITY,
        )
        : 0
      const panel = h('aside', {
        ref: panelRef,
        className: 'dskt-live',
        style: {
          ...(openAnchor
            ? {
              left: 'auto',
              top: 'auto',
              right: `${openAnchor.right}px`,
              bottom: `${openAnchor.bottom}px`,
              maxHeight: `${openAnchor.maxHeight}px`,
            }
            : position
              ? { left: `${position.left}px`, top: `${position.top}px`, right: 'auto', bottom: 'auto' }
              : {}),
          ...(fittedWidth > 0 ? { width: `${fittedWidth}px` } : {}),
          ...(fittedWidth > 0 && !position && !openAnchor ? { right: `${matchedRight}px` } : {}),
        },
        'aria-label': tt('live.title'),
        'data-collapsed': 'false',
        'data-dragging': String(dragging),
      },
      h('div', {
        className: 'dskt-live-head',
        title: tt('live.drag'),
        onPointerDown,
        onPointerMove,
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        },
        h('span', { className: 'dskt-live-title' }, tt('live.title')),
        h('button', {
          type: 'button',
          className: 'dskt-live-pin',
          role: 'checkbox',
          'aria-checked': String(pinned),
          'data-active': String(pinned),
          'aria-label': tt('live.pin'),
          onMouseEnter: showPinHelp,
          onMouseLeave: hideHeaderHelp,
          onFocus: showPinHelp,
          onBlur: hideHeaderHelp,
          onClick: () => {
            setPinned((current) => {
              const next = !current
              saveLivePinned(next)
              return next
            })
          },
        }, h(IconPin, { size: 12 })),
        h('button', {
          type: 'button',
          className: 'dskt-live-auto',
          role: 'checkbox',
          'aria-checked': String(autoApprove),
          'data-active': String(autoApprove),
          'aria-label': tt('live.autoApprove'),
          disabled: autoConfigBusy,
          onMouseEnter: showAutoHelp,
          onMouseLeave: hideHeaderHelp,
          onFocus: showAutoHelp,
          onBlur: hideHeaderHelp,
          onClick: () => {
            if (autoConfigBusy) return
            const next = !autoApprove
            setAutoConfigBusy(true)
            Promise.resolve()
              .then(() => postOp({ op: 'setConfig', key: 'autoApprove', value: next }))
              .then((response) => {
                if (response && response.config) source.applyConfig(response.config)
                if (next) setCollapsed(false)
              })
              .catch(() => {})
              .finally(() => setAutoConfigBusy(false))
          },
        }, h(IconShieldCheck, { size: 13 })),
        h('button', {
          type: 'button',
          className: 'dskt-live-toggle',
          'aria-expanded': 'true',
          title: tt('live.collapse'),
          'aria-label': tt('live.collapse'),
          onClick: () => {
            const rect = panelRef.current?.getBoundingClientRect()
            if (rect && (rect.width > 0 || rect.height > 0)) {
              panelSizeRef.current = { width: rect.width, height: rect.height }
            }
            setHeaderHelp(null)
            setCollapsed(true)
          },
        }, '−')),
      h('div', { className: 'dskt-live-body' }, body))
      const help = headerHelp
        ? h('div', {
          className: 'dskt-live-auto-help',
          role: 'tooltip',
          style: {
            left: `${headerHelp.left}px`,
            top: `${headerHelp.top}px`,
            transform: headerHelp.above ? 'translateY(-100%)' : 'none',
          },
        },
        h('span', { className: 'dskt-live-auto-help-title' }, headerHelp.title),
        h('span', { className: 'dskt-live-auto-help-text' }, headerHelp.text))
        : null
      const content = h(React.Fragment, null, panel, help)
      return Portal ? h(Portal, null, content) : content
    }

    function TasksConfigPage({ view, form, tt }) {
      const [busyField, setBusyField] = useState(null)
      const value = form && form.state && form.state.value && typeof form.state.value === 'object'
        ? form.state.value
        : {}
      const currentDailyDir = typeof value.dailyDir === 'string' ? value.dailyDir : ''
      const [dailyDirDraft, setDailyDirDraft] = useState(currentDailyDir)
      useEffect(() => {
        setDailyDirDraft(currentDailyDir)
      }, [currentDailyDir])
      if (view === 'summary') return tt('config.summary')
      const writable = Boolean(form && form.state && form.state.writable)
      const fields = [
        ['floatingPanel', 'config.enable.title', 'config.enable.description'],
        ['floatingHome', 'config.home.title', 'config.home.description'],
        ['floatingConversation', 'config.conversation.title', 'config.conversation.description'],
        ['floatingPlugins', 'config.plugins.title', 'config.plugins.description'],
        ['floatingOther', 'config.other.title', 'config.other.description'],
        ['autoApprove', 'config.autoApprove.title', 'config.autoApprove.description'],
        ['conversationTasks', 'config.conversationTasks.title', 'config.conversationTasks.description'],
      ]
      const toggle = (field, next) => {
        if (!form || !writable || busyField !== null) return
        setBusyField(field)
        Promise.resolve()
          .then(() => form.mutate([{ op: 'set', path: [field], value: next }]))
          .catch(() => {})
          .finally(() => setBusyField(null))
      }
      const saveDailyDir = () => {
        if (!form || !writable || busyField !== null) return
        const next = dailyDirDraft.trim()
        if (next === currentDailyDir) return
        setBusyField('dailyDir')
        Promise.resolve()
          .then(() => form.mutate([{ op: 'set', path: ['dailyDir'], value: next }]))
          .catch(() => {})
          .finally(() => setBusyField(null))
      }
      return h('div', { className: 'dskt-config' },
        fields.map(([field, titleKey, descKey]) => h('label', { key: field, className: 'dskt-config-row' },
          h('span', { className: 'dskt-config-text' },
            h('span', { className: 'dskt-config-title' }, tt(titleKey)),
            h('span', { className: 'dskt-config-desc' }, tt(descKey))),
          h('input', {
            type: 'checkbox',
            className: 'dskt-config-check',
            checked: value[field] !== false,
            disabled: !writable || busyField !== null,
            'aria-label': tt(titleKey),
            onChange: (event) => toggle(field, event.target.checked),
          }))),
        h('div', { className: 'dskt-config-row dskt-config-row-dir' },
          h('span', { className: 'dskt-config-text' },
            h('span', { className: 'dskt-config-title' }, tt('config.dailyDir.title')),
            h('span', { className: 'dskt-config-desc' }, tt('config.dailyDir.description'))),
          h('span', { className: 'dskt-config-inputwrap' },
            h('input', {
              type: 'text',
              className: 'dskt-config-input',
              value: dailyDirDraft,
              placeholder: '$DSH_HOME/tasks-daily',
              disabled: !writable || busyField !== null,
              'aria-label': tt('config.dailyDir.title'),
              onChange: (event) => setDailyDirDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  saveDailyDir()
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'dskt-btn dskt-config-save',
              disabled: !writable || busyField !== null || dailyDirDraft.trim() === currentDailyDir,
              onClick: saveDailyDir,
            }, tt('config.save')))),
        !form && h('span', { className: 'dskt-config-note' }, tt('config.unavailable')))
    }

    function ScheduledRow({ entry, onOpen, tt }) {
      const statusTone = entry.status === 'active' ? 'brand' : entry.status === 'paused' ? 'warn' : 'muted'
      const statusLabel = tt(`scheduled.${entry.status}`) !== `scheduled.${entry.status}`
        ? tt(`scheduled.${entry.status}`) : entry.status
      const kindLabel = tt(`scheduled.kind.${entry.kind}`) !== `scheduled.kind.${entry.kind}`
        ? tt(`scheduled.kind.${entry.kind}`) : entry.kind
      const target = entry.lastDelivery && entry.lastDelivery.targetSessionId
      return h('div', { className: 'dskt-sched-row' },
        h(IconClock, { size: 14 }),
        h('span', { className: 'dskt-sched-title', onClick: target ? () => onOpen(target) : undefined }, entry.title),
        h('span', { className: 'dskt-badge', 'data-tone': statusTone }, statusLabel),
        h('span', { className: 'dskt-sched-expr' },
          kindLabel, entry.expression ? ` ${entry.expression}` : '', entry.timeZone ? ` (${entry.timeZone})` : ''),
        entry.scheduledAt && h('span', { className: 'dskt-sched-next' },
          tt('scheduled.next', { time: formatTime(Date.parse(entry.scheduledAt)) })),
        target && h('button', { type: 'button', className: 'dskt-btn dskt-btn-ghost', onClick: () => onOpen(target) }, tt('task.openAction')))
    }

    function StatCard({ label, value, unit, icon, children, className }) {
      return h('div', { className: `dskt-stat${className ? ` ${className}` : ''}` },
        h('div', { className: 'dskt-stat-top' },
          h('span', null, label),
          icon && h('span', { className: 'dskt-stat-icon', 'aria-hidden': 'true' }, icon)),
        h('div', { className: 'dskt-stat-value' }, value, unit ? h('small', null, unit) : null),
        children && h('div', { className: 'dskt-stat-foot' }, children))
    }

    // Capture geometry before React moves keyed rows, then compensate before paint.
    class ScrollAnchor extends React.Component {
      getSnapshotBeforeUpdate(prev) {
        const root = this.props.rootRef.current
        if (prev.data === this.props.data || !root.scrollTop) return null
        const top = root.getBoundingClientRect().top
        const focused = root.ownerDocument.activeElement?.closest('.dskt-task')
        const hovered = root.querySelector('.dskt-task:hover')
        const row = hovered || (root.contains(focused) && focused)
          || Array.from(root.querySelectorAll('.dskt-task')).find((el) => el.getBoundingClientRect().bottom > top + 40)
        return row ? { row, offset: row.getBoundingClientRect().top } : null
      }

      componentDidUpdate(prev, state, anchor) {
        if (anchor?.row.isConnected) {
          const delta = anchor.row.getBoundingClientRect().top - anchor.offset
          if (delta) this.props.rootRef.current.scrollTop += delta
        }
      }

      render() { return this.props.children }
    }

    function hourLabel(day, hour, period, now) {
      const pad = (n) => String(n).padStart(2, '0')
      const clock = `${pad(hour)}:00`
      if (period === 'today') return clock
      const date = new Date(day.timestamp)
      const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      return `${date.getFullYear() === new Date(now).getFullYear() ? monthDay : `${date.getFullYear()}-${monthDay}`} ${clock}`
    }

    function TimelineView({
      tasks, onOpen, onTodoDone, onDeleteTodo, onAssignTodo, tt, now, period, liveSpeeds, pendingInteractions, showDuration = false,
    }) {
      // Group by day, then by hour inside the day (newest first).
      const groups = useMemo(() => {
        const byDay = new Map()
        for (const task of tasks) {
          // Group by the same stable timestamp used for task ordering.
          const hasPromptTime = typeof task.latestUserPromptAt === 'number' && Number.isFinite(task.latestUserPromptAt)
          const ts = hasPromptTime ? task.latestUserPromptAt : null
          const key = hasPromptTime ? dayKey(ts) : 'no-prompt'
          let day = byDay.get(key)
          if (!day) {
            day = { key, timestamp: ts, hasPromptTime, dates: [], tasks: [], tokens: 0, duration: 0, hours: new Map() }
            byDay.set(key, day)
          }
          if (hasPromptTime && (day.timestamp === null || ts > day.timestamp)) day.timestamp = ts
          const hour = hasPromptTime ? new Date(ts).getHours() : null
          let bucket = day.hours.get(hour)
          if (!bucket) {
            bucket = { hour, stamp: ts, tasks: [], tokens: 0, duration: 0 }
            day.hours.set(hour, bucket)
          }
          if (hasPromptTime && (bucket.stamp === null || ts > bucket.stamp)) bucket.stamp = ts
          const elapsed = Number(task.updatedAt) - Number(task.createdAt)
          const duration = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0
          bucket.tasks.push(task)
          bucket.tokens += task.usage?.total ?? 0
          bucket.duration += duration
          day.tasks.push(task)
          day.tokens += task.usage?.total ?? 0
          day.duration += duration
        }
        return [...byDay.values()]
          .sort((a, b) => {
            if (a.hasPromptTime !== b.hasPromptTime) return a.hasPromptTime ? -1 : 1
            if (!a.hasPromptTime) return a.key.localeCompare(b.key)
            return b.timestamp - a.timestamp
          })
          .map((day) => ({
            ...day,
            hours: [...day.hours.values()]
              .sort((a, b) => (a.hour === null ? 1 : b.hour === null ? -1 : b.hour - a.hour))
              .map((bucket) => ({ ...bucket, tasks: bucket.tasks.slice().sort(compareTasksByLatestPrompt) })),
          }))
      }, [tasks])

      const todayKey = dayKey(now)
      const yesterdayKey = dayKey(startOfToday(new Date(now)) - 1)
      const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      const weekdaysZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
      const pad = (n) => String(n).padStart(2, '0')

      const dayEntries = useMemo(() => groups.map((day) => {
        const date = day.hasPromptTime ? new Date(day.timestamp) : null
        const dateLabel = date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : ''
        const rel = !day.hasPromptTime ? tt('day.noPrompt')
          : day.key === todayKey ? tt('day.today')
            : day.key === yesterdayKey ? tt('day.yesterday')
              : dateLabel
        const weekdayLabel = !date || day.key === todayKey || day.key === yesterdayKey ? ''
          : (tt('day.today') === '今天' ? weekdaysZh[date.getDay()] : weekdays[date.getDay()])
        return { day, rel, weekdayLabel, dateLabel }
      }), [groups, todayKey, yesterdayKey, tt])
      const currentHour = new Date(now).getHours()

      // All cards must share one parent: keys are local to a React sibling list.
      const rows = []
      const summary = (group) => `${tt('day.count', { count: group.tasks.length })} · ${tt('day.tokens', { tokens: formatTokens(group.tokens) })}${showDuration ? ` · ${tt('day.duration', { duration: formatDuration(group.duration) })}` : ''}`
      for (const { day, rel, weekdayLabel } of dayEntries) {
        rows.push(h('div', { key: `day:${day.key}`, className: 'dskt-dayhead', 'data-day': day.key },
          h('span', { className: 'dskt-daydot', 'aria-hidden': true }),
          h('span', { className: 'dskt-daytitle' }, rel),
          weekdayLabel && h('span', { className: 'dskt-daydate' }, weekdayLabel),
          h('span', { className: 'dskt-dayline' }),
          h('span', {
            className: 'dskt-daymeta',
            title: showDuration
              ? `${tt('task.tokens', { total: formatInteger(day.tokens) })} · ${tt('day.duration', { duration: formatDuration(day.duration) })}`
              : tt('task.tokens', { total: formatInteger(day.tokens) }),
          }, summary(day))))
        for (const bucket of day.hours) {
          rows.push(h('div', {
            key: `hour:${day.key}:${bucket.hour}`, className: 'dskt-hourgroup',
            'data-hour': bucket.hour ?? 'none',
            'data-current': String(day.hasPromptTime && day.key === todayKey && bucket.hour === currentHour),
          },
          bucket.hour !== null && h('span', { className: 'dskt-hourtime' }, hourLabel(day, bucket.hour, period, now)),
          h('span', {
            className: 'dskt-hourmeta',
            title: showDuration
              ? `${tt('task.tokens', { total: formatInteger(bucket.tokens) })} · ${tt('day.duration', { duration: formatDuration(bucket.duration) })}`
              : tt('task.tokens', { total: formatInteger(bucket.tokens) }),
          }, summary(bucket))))
          for (const task of bucket.tasks) {
            const meta = STATUS_META[task.status] ?? STATUS_META.blank
            const pending = task.sessionId ? pendingInteractions.get(task.sessionId) : undefined
            rows.push(h('div', { key: `task:${task.id}`, className: 'dskt-dayitem' },
              h('span', { className: 'dskt-node', style: { background: meta.color }, 'aria-hidden': true }),
              h(TaskCard, {
                task,
                openSession: onOpen,
                tt,
                today: todayKey,
                liveSpeeds,
                liveSignature: taskLiveSignature(task, liveSpeeds),
                pendingApproval: pending,
                onTodoDone,
                onDeleteTodo,
                onAssignTodo,
              })))
          }
        }
      }
      return h('div', { className: 'dskt-timeline' }, rows)
    }

    function Panel({ t, source, useDocumentPortal, sessionId }) {
      const language = t('panel.title')
      const tt = useMemo(() => makeT(t), [t, language])
      const Portal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null
      const state = useSyncExternalStore(source.subscribe, source.getSnapshot)
      const pendingInteractions = useSyncExternalStore(
        source.pendingInteractions.subscribe,
        source.pendingInteractions.getSnapshot,
      )
      const { data, status, error } = state
      // A new object is created for each successful poll. Filtering
      // reuses the same object, so deltas only follow real poll snapshots.
      const snapshot = status === 'ready' && !error && !data.error ? data : null
      const liveSpeeds = useLiveSpeeds(snapshot)
      const hasRunning = (data.tasks ?? []).some(
        (task) => task.status === 'running' || task.status === 'approval',
      )
      const [period, setPeriod] = useState(() => (sessionId ? 'all' : 'today'))
      const [statusFilter, setStatusFilter] = useState('running')
      const [search, setSearch] = useState('')
      const [showScheduled, setShowScheduled] = useState(true)
      const [chartMetric, setChartMetric] = useState('tasks')
      const [chartHover, setChartHover] = useState(null)
      const chartRef = useRef(null)
      const [summaryBusy, setSummaryBusy] = useState(false)
      const [assignTodo, setAssignTodo] = useState(null)
      const [assignBusy, setAssignBusy] = useState(false)
      const [assignError, setAssignError] = useState(null)

      useEffect(() => {
        if (!chartHover) return undefined
        const onDocumentClick = (event) => {
          if (event.target && typeof event.target.closest === 'function' && event.target.closest('.dskt-chart-col')) return
          setChartHover(null)
        }
        document.addEventListener('click', onDocumentClick)
        return () => document.removeEventListener('click', onDocumentClick)
      }, [chartHover])
      const [configMessage, setConfigMessage] = useState(null)
      const generateInsights = useCallback(async () => {
        if (summaryBusy) return
        setSummaryBusy(true)
        setConfigMessage(null)
        try {
          const response = await source.summarizePeriod(period, statusFilter, search.trim())
          if (response && response.sessionId && typeof source.openSession === 'function') {
            source.openSession(response.sessionId)
          }
        } catch (error) {
          setConfigMessage({
            tone: 'error',
            text: tt('summary.failed', { message: error instanceof Error ? error.message : String(error) }),
          })
        } finally {
          setSummaryBusy(false)
        }
      }, [period, search, source, statusFilter, summaryBusy, tt])
      const setTodoDone = useCallback(async (todoId, done) => {
        try {
          setConfigMessage(null)
          await source.updateTodo(todoId, { done })
          await source.load(true)
        } catch (error) {
          setConfigMessage({
            tone: 'error',
            text: tt('task.todoFailed', { message: error instanceof Error ? error.message : String(error) }),
          })
        }
      }, [source, tt])
      const removeTodo = useCallback(async (todoId) => {
        try {
          setConfigMessage(null)
          await source.deleteTodo(todoId)
          await source.load(true)
        } catch (error) {
          setConfigMessage({
            tone: 'error',
            text: tt('task.todoFailed', { message: error instanceof Error ? error.message : String(error) }),
          })
        }
      }, [source, tt])
      const openTodoAssign = useCallback((todo) => {
        setAssignError(null)
        setAssignTodo(todo)
      }, [])
      const closeTodoAssign = useCallback(() => {
        if (assignBusy) return
        setAssignTodo(null)
        setAssignError(null)
      }, [assignBusy])
      const sendTodoToWorkspace = useCallback(async (target) => {
        if (!assignTodo || assignBusy) return
        setAssignBusy(true)
        setAssignError(null)
        try {
          await source.assignTodo(assignTodo.todoId ?? assignTodo.id, target || {})
          setAssignBusy(false)
          setAssignTodo(null)
          await source.load(true)
        } catch (error) {
          setAssignBusy(false)
          setAssignError(tt('todo.assignFailed', { message: error instanceof Error ? error.message : String(error) }))
        }
      }, [assignBusy, assignTodo, source, tt])
      const rootRef = useRef(null)
      const pollInterval = hasRunning ? RUNNING_POLL_MS : IDLE_POLL_MS
      const pollIntervalRef = useRef(pollInterval)
      const reschedulePollRef = useRef(null)

      useEffect(() => {
        const root = rootRef.current
        const doc = root.ownerDocument
        const Observer = doc.defaultView.IntersectionObserver
        let intersecting = !Observer
        let timer = null
        const poll = () => {
          if (!doc.hidden && intersecting && (!root.checkVisibility || root.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) {
            void source.load(false)
          }
        }
        const startTimer = () => {
          if (timer !== null) clearInterval(timer)
          timer = null
          source.panelPolling = false
          if (doc.hidden || !intersecting) return
          timer = setInterval(poll, pollIntervalRef.current)
          source.panelPolling = true
        }
        const sync = () => {
          if (doc.hidden || !intersecting) {
            clearInterval(timer)
            timer = null
            source.panelPolling = false
          } else if (timer === null) {
            poll()
            startTimer()
          }
        }
        const reschedule = () => {
          if (doc.hidden || !intersecting) return
          startTimer()
        }
        reschedulePollRef.current = reschedule
        const observer = Observer && new Observer(([entry]) => {
          intersecting = entry.isIntersecting
          sync()
        })
        observer?.observe(root)
        doc.addEventListener('visibilitychange', sync)
        sync()
        return () => {
          reschedulePollRef.current = null
          observer?.disconnect()
          doc.removeEventListener('visibilitychange', sync)
          clearInterval(timer)
          source.panelPolling = false
        }
      }, [source])

      useEffect(() => {
        if (pollIntervalRef.current === pollInterval) return
        pollIntervalRef.current = pollInterval
        reschedulePollRef.current?.()
      }, [pollInterval])

      const allTasks = data.tasks ?? []
      const sessionScope = useMemo(() => {
        if (!sessionId) return null
        const scope = new Set([sessionId])
        let changed = true
        while (changed) {
          changed = false
          for (const task of allTasks) {
            if (!task.sessionId || !task.parentSession || !scope.has(task.parentSession)) continue
            if (!scope.has(task.sessionId)) {
              scope.add(task.sessionId)
              changed = true
            }
          }
        }
        return scope
      }, [allTasks, sessionId])
      const tasks = useMemo(() => (
        sessionScope
          ? allTasks
            .filter((task) => task.sessionId && sessionScope.has(task.sessionId))
            .sort(compareTasksByLatestPrompt)
          : allTasks
      ), [allTasks, sessionScope])
      const workspaceChoices = useMemo(() => {
        const rows = Array.isArray(data.workspaces) ? data.workspaces : []
        return rows.map((workspace) => ({
          workspaceId: String(workspace?.workspaceId ?? ''),
          title: typeof workspace?.title === 'string' && workspace.title ? workspace.title : String(workspace?.directory ?? ''),
          directory: typeof workspace?.directory === 'string' ? workspace.directory : '',
          sessions: (Array.isArray(workspace?.sessions) ? workspace.sessions : [])
            .filter((session) => session && session.sessionId)
            .map((session) => ({
              sessionId: String(session.sessionId),
              title: typeof session.title === 'string' && session.title ? session.title : String(session.sessionId),
            })),
        })).filter((workspace) => workspace.workspaceId || workspace.directory)
      }, [data.workspaces])
      const now = Date.now()

      const query = search.trim().toLowerCase()
      const today = startOfToday(new Date(now))
      const matching = useMemo(() => tasks.filter((task) => taskMatchesPeriod(task, period, today) && (
        !query || (task.title ?? '').toLowerCase().includes(query)
        || (task.cwd ?? '').toLowerCase().includes(query)
        || activeModels(task).some((model) => `${model.provider}/${model.model}`.toLowerCase().includes(query))
      )).sort(compareTasksByLatestPrompt), [tasks, period, today, query])
      const chartPoints = useMemo(() => {
        const buckets = chartBuckets(period, tasks, today)
        const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]))
        for (const task of matching) {
          const timestamp = task.latestUserPromptAt ?? task.createdAt
          const bucket = period === 'today'
            ? byKey.get(`h${new Date(timestamp).getHours()}`)
            : byKey.get(dayKey(timestamp))
          if (!bucket) continue
          bucket.tasks += 1
          bucket.tokens += Number(task.usage?.total) || 0
          bucket.calls += Number(task.calls) || 0
          const elapsed = Number(task.updatedAt) - Number(task.createdAt)
          if (Number.isFinite(elapsed) && elapsed > 0) bucket.duration += elapsed
        }
        return buckets
      }, [matching, period, tasks, today])
      // Count chip results once per filter change, not on every hover/render.
      const { statusCounts, visible } = useMemo(() => {
        const counts = Object.fromEntries(STATUS_ORDER.map((key) => [key, 0]))
        for (const task of matching) {
          for (const key of STATUS_ORDER) {
            if (statusMatches(key, task.status)) counts[key]++
          }
        }
        return {
          statusCounts: counts,
          visible: matching.filter((task) => statusMatches(statusFilter, task.status)),
        }
      }, [matching, statusFilter])

      const scopeStats = useMemo(() => {
        const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        const models = new Map()
        let running = 0
        for (const task of matching) {
          if (task.status === 'running') running += 1
          for (const key of Object.keys(usage)) usage[key] += task.usage[key] ?? 0
          for (const model of activeModels(task)) {
            const key = `${model.provider}/${model.model}`
            const entry = models.get(key) ?? { key, calls: 0, total: 0 }
            entry.calls += model.calls
            entry.total += model.usage.total ?? 0
            models.set(key, entry)
          }
        }
        return {
          count: matching.length,
          running,
          usage,
          models: [...models.values()].sort((a, b) => b.total - a.total),
          cacheTotal: usage.cacheRead + usage.cacheWrite,
        }
      }, [matching])

      const liveModelSpeeds = useMemo(
        () => sumLiveModelSpeeds(tasks, liveSpeeds),
        [tasks, liveSpeeds],
      )

      const onOpen = useCallback((id) => {
        if (typeof source.openSession === 'function') source.openSession(id)
      }, [source])

      const scheduled = (data.scheduled ?? []).filter((entry) => {
        if (!sessionScope) return true
        const target = entry.lastDelivery && entry.lastDelivery.targetSessionId
        return Boolean(target && sessionScope.has(target))
      })
      const periods = ['today', 'week', 'month', 'all']
      const statuses = ['all', ...STATUS_ORDER]
      const totalTasks = tasks.length
      const cacheRate = scopeStats.usage.total > 0
        ? Math.round((scopeStats.usage.cacheRead / scopeStats.usage.total) * 100)
        : 0
      const taskUnit = (count) => tt(count === 1 ? 'delta.taskOne' : 'delta.tasks')
      const tokenUnit = (count) => tt(count === 1 ? 'delta.tokenOne' : 'delta.tokens')

      const emptyMessage = !tasks.length ? tt('panel.subtitleEmpty')
        : query ? tt('empty.filtered')
        : statusFilter === 'running' ? tt('empty.running')
          : statusFilter !== 'all' ? tt('empty.filtered')
        : period === 'today' ? tt('empty.today')
          : (period === 'week' || period === 'month') ? tt('empty.period') : tt('empty.filtered')

      const header = h('div', { className: 'dskt-header' },
        h('div', { className: 'dskt-heading' },
          h('span', { className: 'dskt-logo', 'aria-hidden': 'true' }, h(IconChecklist, { size: 21 })),
          h('div', { className: 'dskt-title-wrap' },
            h('div', { className: 'dskt-title' }, tt('panel.title')))))

      const topModels = scopeStats.models
      const modelMax = topModels.length > 0 ? Math.max(...topModels.map((m) => m.total), 1) : 1
      const makeStatusChip = (key) => {
        const meta = STATUS_META[key] ?? STATUS_META.blank
        const label = labelFor(tt, `status.${key}`, `status.${key}Short`)
        const fullLabel = labelFor(tt, `status.${key}`)
        const active = statusFilter === key
        return h('button', {
          key,
          type: 'button',
          className: 'dskt-statuschip',
          'data-tone': meta.tone,
          'data-status': key,
          'data-active': String(active),
          'aria-pressed': String(active),
          title: active ? tt('status.showAll') : tt('status.filterHint', { status: fullLabel }),
          onClick: () => setStatusFilter((current) => (current === key ? 'all' : key)),
        },
          h('span', { className: 'dskt-statuschip-dot', style: { background: meta.color }, 'aria-hidden': 'true' }),
          h('span', { className: 'dskt-statuschip-label' }, label),
          h('b', null, String(statusCounts[key] ?? 0)))
      }
      const totalChip = h('button', {
        key: 'all',
        type: 'button',
        className: 'dskt-statuschip',
        'data-tone': 'muted',
        'data-status': 'all',
        'data-total': 'true',
        'data-active': String(statusFilter === 'all'),
        'aria-pressed': String(statusFilter === 'all'),
        title: statusFilter === 'all' ? tt('status.showAll') : tt('status.total'),
        onClick: () => setStatusFilter('all'),
      },
        h('span', {
          className: 'dskt-statuschip-dot',
          style: { background: 'var(--dsw-alias-label-tertiary,#8a8a8a)' },
          'aria-hidden': 'true',
        }),
        h('span', { className: 'dskt-statuschip-label' }, tt('status.total')),
        h('b', null, String(matching.length)))
      const statusChips = [...STATUS_ORDER.map(makeStatusChip), totalChip]
      const selectedStatusLabel = statusFilter === 'all'
        ? tt('status.total')
        : (tt(`status.${statusFilter}`) !== `status.${statusFilter}` ? tt(`status.${statusFilter}`) : statusFilter)
      const selectedStatusCount = statusFilter === 'all'
        ? matching.length
        : (statusCounts[statusFilter] ?? 0)
      const statsRow = h('div', { className: 'dskt-overview' },
        h(StatCard, {
          className: 'dskt-taskspanel',
          label: `${tt('stat.sessions')} · ${selectedStatusLabel}`,
          value: h(DeltaValue, { value: selectedStatusCount, snapshot, unit: taskUnit }),
          icon: h(IconChecklist, { size: 14 }),
        }, statusChips),
        h(StatCard, {
          className: 'dskt-tokenpanel',
          label: tt('stat.total'),
          value: h(DeltaValue, {
            value: scopeStats.usage.total,
            snapshot,
            formatValue: formatTokens,
            formatDelta: formatTokens,
            formatDeltaExact: formatInteger,
            unit: tokenUnit,
            title: tt('task.tokens', { total: formatInteger(scopeStats.usage.total) }),
          }),
          icon: h(IconClock, { size: 14 }),
        }, [
          h('span', {
            key: 'input',
            title: tt('task.tokens', { total: formatInteger(scopeStats.usage.input) }),
          }, `${tt('stat.input')} `, h('b', null, formatTokens(scopeStats.usage.input))),
          h('span', {
            key: 'output',
            title: tt('task.tokens', { total: formatInteger(scopeStats.usage.output) }),
          }, `${tt('stat.output')} `, h('b', null, formatTokens(scopeStats.usage.output))),
          h('span', {
            key: 'cached',
            title: `${tt('stat.cacheRead')}: ${formatInteger(scopeStats.usage.cacheRead)}${scopeStats.usage.cacheWrite > 0 ? ` · ${tt('stat.cacheWrite')}: ${formatInteger(scopeStats.usage.cacheWrite)}` : ''}`,
          }, `${tt('stat.cached')} `, h('b', null, formatTokens(scopeStats.cacheTotal))),
          h('span', { key: 'rate' }, `${tt('stat.cacheRate')} `, h('b', null, `${cacheRate}%`)),
        ]),
        h('div', { className: 'dskt-modelpanel' },
          h('div', { className: 'dskt-modelpanel-head' },
            h('span', { className: 'dskt-stat-top' }, tt('models.title')),
            h('span', { className: 'dskt-modelpanel-actions' },
              h('span', { className: 'dskt-modelpanel-count' }, String(scopeStats.models.length)),
              h('span', { className: 'dskt-stat-icon', 'aria-hidden': 'true' }, h(IconModels, { size: 14 })))),
          topModels.length === 0
            ? h('div', { className: 'dskt-sub' }, tt('models.empty'))
            : h('div', { className: 'dskt-modellist' },
              topModels.map((model) => {
                const liveSpeed = formatSpeed(liveModelSpeeds.get(model.key))
                return h('div', { key: model.key, className: 'dskt-modelrow' },
                  h('div', { className: 'dskt-modelrow-top' },
                  h('span', { className: 'dskt-modelrow-name', title: model.key },
                    h('span', { className: 'dskt-modelrow-provider' }, `${model.key.split('/')[0]}/`),
                    h('span', { className: 'dskt-modelrow-id' }, model.key.split('/').slice(1).join('/'))),
                  h('span', { className: 'dskt-modelrow-val' },
                    liveSpeed && h('span', {
                      className: 'dskt-modelrow-speed dskt-modelrow-speed-live',
                      'data-live': 'true',
                      title: tt('models.liveSpeedTitle', { speed: liveSpeed }),
                    }, tt('models.speed', { speed: liveSpeed })),
                    h('b', { title: tt('task.tokens', { total: formatInteger(model.total) }) }, formatTokens(model.total))),
                  h('div', { className: 'dskt-modelbar' },
                    h('span', { style: { width: `${Math.max(3, Math.round((model.total / modelMax) * 100))}%` } }))))
              }))))
      const chartMetrics = [
        ['tasks', 'chart.metric.tasks'],
        ['tokens', 'chart.metric.tokens'],
        ['duration', 'chart.metric.duration'],
        ['calls', 'chart.metric.calls'],
      ]
      const chartFormat = (metric, value) => (
        metric === 'tokens' ? formatTokens(value)
          : metric === 'duration' ? formatDuration(value) : formatInteger(value)
      )
      const chartMax = Math.max(...chartPoints.map((point) => point[chartMetric]), 0)
      const chartTotal = chartPoints.reduce((sum, point) => sum + point[chartMetric], 0)
      const chartTitle = period === 'today' ? tt('chart.titleToday') : tt('chart.title')
      const coarsePointer = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches
      const compactViewport = typeof window !== 'undefined' && (window.innerWidth || 0) <= 720
      const chartMinWidth = (coarsePointer || compactViewport)
        ? 40
        : (chartPoints.length <= 7 ? 44 : chartPoints.length <= 24 ? 22 : 24)
      const chartHoverPoint = chartHover ? chartPoints.find((point) => point.key === chartHover.key) : null
      const noHover = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(hover: none)').matches
      const showChartTip = (event, point) => {
        const chart = chartRef.current
        if (!chart) return
        const chartRect = chart.getBoundingClientRect()
        const rect = event.currentTarget.getBoundingClientRect()
        const left = Math.min(
          Math.max(rect.left + rect.width / 2 - chartRect.left, 110),
          Math.max(110, chartRect.width - 110),
        )
        setChartHover({ key: point.key, left, top: Math.max(0, rect.top - chartRect.top) })
      }
      const hideChartTip = (point) => {
        setChartHover((current) => (current && current.key === point.key ? null : current))
      }
      const chartSection = h('div', { ref: chartRef, className: 'dskt-chart', 'aria-label': chartTitle, 'data-metric': chartMetric },
        h('div', { className: 'dskt-chart-head' },
          h('span', { className: 'dskt-chart-title' }, chartTitle),
          h('span', { className: 'dskt-chart-total' }, tt('chart.total', { value: chartFormat(chartMetric, chartTotal) })),
          h('div', { className: 'dskt-chart-metrics' },
            chartMetrics.map(([key, labelKey]) => {
              const active = chartMetric === key
              return h('button', {
                key,
                type: 'button',
                className: 'dskt-chart-metric',
                'data-metric': key,
                'data-active': String(active),
                'aria-pressed': String(active),
                onClick: () => setChartMetric(key),
              }, tt(labelKey))
            }))),
        matching.length === 0
          ? h('div', { className: 'dskt-chart-empty' }, tt('chart.empty'))
          : h('div', { className: 'dskt-chart-plot' },
            h('div', { className: 'dskt-chart-scale', 'aria-hidden': 'true' },
              h('span', null, chartFormat(chartMetric, chartMax)),
              h('span', null, chartFormat(chartMetric, chartMax / 2)),
              h('span', null, '0')),
            h('div', {
              className: 'dskt-chart-bars',
              style: { gridTemplateColumns: `repeat(${chartPoints.length}, minmax(${chartMinWidth}px, 1fr))` },
            }, chartPoints.map((point) => {
              const value = point[chartMetric]
              const height = chartMax > 0 && value > 0 ? Math.max(3, Math.round((value / chartMax) * 100)) : 0
              return h('div', {
                key: point.key,
                className: 'dskt-chart-col',
                'aria-label': tt('chart.tooltip', {
                  date: point.titleDate,
                  tasks: point.tasks,
                  tokens: formatTokens(point.tokens),
                  duration: formatDuration(point.duration),
                  calls: point.calls,
                }),
                'data-date': point.titleDate,
                'data-value': String(value),
                onMouseEnter: (event) => {
                  if (!noHover) showChartTip(event, point)
                },
                onMouseLeave: () => {
                  if (!noHover) hideChartTip(point)
                },
                onClick: (event) => {
                  if (chartHover && chartHover.key === point.key) setChartHover(null)
                  else showChartTip(event, point)
                },
              },
              h('div', { className: 'dskt-chart-barwrap' },
                h('div', {
                  className: 'dskt-chart-bar',
                  style: { height: `${height}%` },
                  'data-active': String(value > 0),
                })),
              h('span', { className: 'dskt-chart-label' }, point.label || '\u00a0'))
            }))),
        chartHover && chartHoverPoint && h('div', {
          className: 'dskt-chart-tip',
          style: { left: `${chartHover.left}px`, top: `${chartHover.top}px` },
        },
        h('div', { className: 'dskt-chart-tip-date' }, chartHoverPoint.titleDate),
        h('div', { className: 'dskt-chart-tip-row' },
          h('span', null, `${tt('chart.metric.tasks')} ${chartHoverPoint.tasks}`),
          h('span', null, `${tt('chart.metric.tokens')} ${formatTokens(chartHoverPoint.tokens)}`),
          h('span', null, `${tt('chart.metric.duration')} ${formatDuration(chartHoverPoint.duration)}`),
          h('span', null, `${tt('chart.metric.calls')} ${chartHoverPoint.calls}`))))
      const toolbar = h('div', { className: 'dskt-toolbar' },
        h('div', { className: 'dskt-toolbar-filters' },
          h('div', { className: 'dskt-periods', role: 'tablist' },
            periods.map((key) => {
              const fullLabel = labelFor(tt, `period.${key}`)
              const shortLabel = labelFor(tt, `period.${key}`, `period.${key}Short`)
              return h('button', {
                key,
                type: 'button',
                role: 'tab',
                'aria-selected': period === key,
                'aria-label': fullLabel,
                title: fullLabel,
                className: 'dskt-tab',
                'data-active': String(period === key),
                onClick: () => setPeriod(key),
              }, shortLabel)
            })),
          h('div', { className: 'dskt-searchwrap' },
            h('span', { className: 'dskt-searchicon', 'aria-hidden': 'true' }, h(IconSearch, { size: 14 })),
            h('input', {
              className: 'dskt-search',
              value: search,
              placeholder: tt('panel.search'),
              'aria-label': tt('panel.search'),
              onChange: (event) => setSearch(event.target.value),
            })),
          h('select', {
            className: 'dskt-select',
            value: statusFilter,
            onChange: (event) => setStatusFilter(event.target.value),
            'aria-label': tt('status.filterLabel'),
          }, statuses.map((key) => {
            const fullLabel = labelFor(tt, `status.${key}`)
            const shortLabel = labelFor(tt, `status.${key}`, `status.${key}Short`)
            return h('option', { key, value: key, title: fullLabel }, shortLabel)
          }))),
        h('div', { className: 'dskt-toolbar-actions' },
          h('button', {
            type: 'button',
            className: 'dskt-btn dskt-summary-btn',
            disabled: summaryBusy,
            title: [tt('summary.hint'), tt(`period.${period}`), tt(`status.${statusFilter}`), search.trim() ? `“${search.trim()}”` : '']
              .filter(Boolean).join(' · '),
            onClick: () => void generateInsights(),
          }, summaryBusy ? tt('summary.working') : tt('summary.button'))))

      const content = visible.length === 0
        ? h('div', { className: 'dskt-empty' },
          h('span', { className: 'dskt-empty-icon', 'aria-hidden': 'true' }, h(IconChecklist, { size: 22 })),
          h('span', null, emptyMessage))
        : h(TimelineView, {
          tasks: visible, onOpen, onTodoDone: setTodoDone, onDeleteTodo: removeTodo, onAssignTodo: openTodoAssign,
          tt, now, period, liveSpeeds, pendingInteractions,
        })

      const scheduledSection = scheduled.length > 0
        ? h('div', { className: 'dskt-section' },
          h('div', { className: 'dskt-section-head' },
            h('span', { className: 'dskt-section-title' }, tt('scheduled.title')),
            h('span', { className: 'dskt-section-count' }, String(scheduled.length)),
            h('span', { className: 'dskt-section-line' }),
            h('button', {
              type: 'button',
              className: 'dskt-toggle',
              title: showScheduled ? tt('scheduled.hideTitle') : tt('scheduled.showTitle'),
              'aria-label': showScheduled ? tt('scheduled.hideTitle') : tt('scheduled.showTitle'),
              'aria-expanded': String(showScheduled),
              onClick: () => setShowScheduled((value) => !value),
            }, showScheduled ? tt('scheduled.hide') : tt('scheduled.show'))),
          showScheduled && h('div', { className: 'dskt-sched' },
            scheduled.map((entry) => h(ScheduledRow, { key: entry.id, entry, onOpen, tt }))))
        : null

      const footer = h('div', { className: 'dskt-footer' },
        h('span', null, data.generatedAt ? `${tt('panel.autoRefresh')} · ${tt('panel.updatedAt', { time: formatTime(data.generatedAt) })}` : ''),
        configMessage && h('span', {
          className: 'dskt-config-status',
          'data-tone': configMessage.tone,
          role: 'status',
        }, configMessage.text),
        (error || data.error) && h('span', { className: 'dskt-error-line', role: 'status' }, error || data.error))

      const assignModal = assignTodo
        ? h(TodoAssignModal, {
          todo: assignTodo,
          workspaces: workspaceChoices,
          busy: assignBusy,
          error: assignError,
          tt,
          onSelect: (target) => void sendTodoToWorkspace(target),
          onClose: closeTodoAssign,
        })
        : null
      return h(React.Fragment, null,
        h('div', { className: 'dskt-root', ref: rootRef },
        h('div', { className: 'dskt-page' },
          header,
          (status === 'idle' || status === 'loading') && h('div', { className: 'dskt-empty', role: 'status' }, tt('panel.loading'),
            h('div', { className: 'dskt-skeleton', 'aria-hidden': true })),
          status === 'error' && tasks.length === 0 && h('div', { className: 'dskt-empty' },
            h('span', { className: 'dskt-empty-icon', 'aria-hidden': 'true' }, '⚠'),
            h('span', null, tt('panel.loadError', { message: error ?? 'unknown' })),
            h('button', { type: 'button', className: 'dskt-btn', onClick: () => void source.load(true) }, tt('panel.retry'))),
          status === 'ready' && h(React.Fragment, null,
            statsRow, chartSection, toolbar, h(ScrollAnchor, { rootRef, data }, content), scheduledSection, footer))),
        assignModal && (Portal ? h(Portal, null, assignModal) : assignModal))
    }

    return {
      name: 'dsh-tasks',
      inject: ['slots', 'locale', 'uiSession'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-tasks: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => installStyles(), 'dsh-tasks: styles')

        const source = createTasksSource()
        if (typeof ctx.provide === 'function') {
          ctx.effect(() => ctx.provide('dshTasks', {
            addTodo: (input) => todoServiceApi.addTodo(input),
            listTodos: () => todoServiceApi.listTodos(),
            updateTodo: (id, patch) => todoServiceApi.updateTodo(id, patch),
            deleteTodo: (id) => todoServiceApi.deleteTodo(id),
            assignTodo: (id, sessionId) => todoServiceApi.assignTodo(id, sessionId),
            describe: () => TODO_API_DOC,
          }), 'dsh-tasks: external todo service')
        }
        const uiSession = typeof ctx.get === 'function' ? ctx.get('uiSession') : ctx.uiSession
        if (uiSession && uiSession.pendingInteractions
          && typeof uiSession.pendingInteractions.subscribe === 'function'
          && typeof uiSession.pendingInteractions.getSnapshot === 'function') {
          source.pendingInteractions = uiSession.pendingInteractions
        }
        source.openSession = (sessionId) => {
          const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : ctx.uiWorkspace
          if (workspace && typeof workspace.openSession === 'function') {
            try { workspace.openSession(sessionId) } catch (error) { console.warn('dsh-tasks: openSession failed', error) }
            return
          }
          try {
            if (typeof window !== 'undefined' && window.dispatchEvent) {
              window.dispatchEvent(new CustomEvent('dsh:open-session', { detail: { sessionId } }))
            }
          } catch { /* no navigation surface */ }
        }

        ctx.effect(
          () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 20,
            label: () => t('panel.title'),
            locale: NS,
          }, ({ size }) => h(IconChecklist, { size: typeof size === 'number' ? size : 16 }))),
          'dsh-tasks: sidebar entry',
        )

        ctx.effect(
          () => ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
          }, (props) => h(Panel, { ...props, t, source }))),
          'dsh-tasks: main panel',
        )

        let conversationViewSlot = false
        let disposeConversationView = null
        const syncConversationView = () => {
          if (!conversationViewSlot) return
          const enabled = source.getSnapshot().data.config?.conversationTasks !== false
          if (enabled) {
            if (disposeConversationView) return
            disposeConversationView = ctx.slots.register({
              name: 'conversation.view',
              id: PANEL_ID,
              order: 5,
              locale: NS,
              label: () => t('panel.title'),
            }, (props) => h(Panel, { ...props, t, source, sessionId: props.sessionId }))
          } else if (disposeConversationView) {
            const dispose = disposeConversationView
            disposeConversationView = null
            dispose()
          }
        }
        ctx.effect(() => {
          const disposeInject = ctx.slots.inject('conversation.view', () => {
            conversationViewSlot = true
            syncConversationView()
            return () => {
              conversationViewSlot = false
              if (disposeConversationView) {
                const dispose = disposeConversationView
                disposeConversationView = null
                dispose()
              }
            }
          })
          const unsubscribe = source.subscribe(syncConversationView)
          return () => {
            unsubscribe()
            disposeInject()
            if (disposeConversationView) {
              const dispose = disposeConversationView
              disposeConversationView = null
              dispose()
            }
          }
        }, 'dsh-tasks: conversation tasks view')

        ctx.effect(
          () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: 'tasks-live',
            order: 50,
            locale: NS,
          }, (props) => h(LiveTasksOverlay, { ...props, t, source }))),
          'dsh-tasks: live tasks overlay',
        )

        ctx.effect(
          () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: 'dsh-tasks#dsh-tasks',
            locale: NS,
          }, (props) => h(TasksConfigPage, { ...props, tt: makeT(t) }))),
          'dsh-tasks: row configuration page',
        )
      },
    }
  },
})
