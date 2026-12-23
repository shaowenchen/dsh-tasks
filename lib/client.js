/**
 * dsh-tasks-plugin — browser half.
 *
 * A sidebar entry ("Tasks") opening a main panel that lists every user prompt
 * turn as a task: live status, token usage and models,
 * period filters (today / this week / this month / all), status filters, and
 * detail views on a day/hour timeline. Data comes from
 * `api/dsh.tasks`; session logs are folded on the host.
 */
window.__ModuleLoader__.load({
  id: 'dsh-tasks-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const NS = 'dshTasks'
    const PANEL_ID = 'tasks'
    const API = 'api/dsh.tasks'

    const STATUS_META = {
      running: { color: 'var(--dsw-alias-brand-primary, #4d6bfe)', tone: 'brand' },
      idle: { color: 'var(--dsw-alias-state-success-primary, #2fb344)', tone: 'success' },
      error: { color: 'var(--dsw-alias-state-error-primary, #e5484d)', tone: 'error' },
      cancelled: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      interrupted: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', tone: 'warn' },
      blank: { color: 'var(--dsw-alias-label-tertiary, #999)', tone: 'muted' },
    }

    const STATUS_ORDER = ['running', 'idle', 'error', 'interrupted', 'cancelled']

    const ZH = {
      'panel.title': '任务',
      'panel.subtitleLead': '每次对话是一个任务',
      'panel.subtitleDot': ' · ',
      'panel.subtitleTotalPrefix': '共 ',
      'panel.subtitleTotalSuffix': ' 个',
      'panel.subtitleEmpty': '还没有任何对话任务',
      'panel.autoRefresh': '运行中 1 秒刷新 · 空闲 10 秒',
      'panel.updatedAt': '{time} 更新',
      'panel.search': '搜索标题、路径、模型…',
      'panel.back': '返回会话',
      'panel.loading': '正在扫描会话日志…',
      'panel.loadError': '加载失败：{message}',
      'panel.retry': '重试',
      'period.today': '今天',
      'period.week': '本周',
      'period.month': '本月',
      'period.all': '全部',
      'status.all': '全部状态',
      'status.filterLabel': '状态筛选',
      'status.running': '运行中',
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
      'models.speedUnknown': '—',
      'models.speedTitle': '输出速度：{speed} tok/s · 生成耗时 {seconds} 秒（按 assistant/message 的计时 stream 首尾时间戳计算，不含工具执行时间）',
      'models.liveSpeedTitle': '实时输出速度：{speed} tok/s · 当前全部运行中会话的实时速度按模型直接求和（停下/结束不计入）',
      'models.taskLiveSpeedTitle': '实时输出速度：{speed} tok/s · 本任务最近 {seconds} 秒滑动窗口',
      'models.liveSpeedUnknown': '暂无实时速度（仅统计运行中会话）',
      'task.tokens': '{total} tokens',
      'task.turns': '{turns} 轮',
      'task.steps': '{steps} 步',
      'task.tools': '{tools} 次工具',
      'task.created': '创建 {time}',
      'task.updated': '更新 {time}',
      'task.openAction': '打开',
      'task.noTitle': '未命名会话',
      'task.subagent': '子代理',
      'task.expand': '展开详情',
      'task.collapse': '收起详情',
      'task.promptEmpty': '暂无用户 Prompt',
      'task.error': '错误：{message}',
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
      'day.today': '今天',
      'day.yesterday': '昨天',
      'day.noPrompt': '暂无用户 Prompt',
      'day.count': '{count} 个任务',
      'day.tokens': '{tokens} tokens',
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
      'panel.subtitleLead': 'One task per prompt',
      'panel.subtitleDot': ' · ',
      'panel.subtitleTotalPrefix': '',
      'panel.subtitleTotalSuffix': ' total',
      'panel.subtitleEmpty': 'No prompt tasks yet',
      'panel.autoRefresh': '1s while running · 10s when idle',
      'panel.updatedAt': 'Updated {time}',
      'panel.search': 'Search title, path, models…',
      'panel.back': 'Back',
      'panel.loading': 'Scanning session logs…',
      'panel.loadError': 'Load failed: {message}',
      'panel.retry': 'Retry',
      'period.today': 'Today',
      'period.week': 'This week',
      'period.month': 'This month',
      'period.all': 'All',
      'status.all': 'All statuses',
      'status.filterLabel': 'Status filter',
      'status.running': 'Running',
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
      'models.speedUnknown': '—',
      'models.speedTitle': 'Output speed: {speed} tok/s · generation time {seconds}s (assistant/message timed stream span, excluding tool execution)',
      'models.liveSpeedTitle': 'Live output speed: {speed} tok/s · sum of current live rates for all running sessions by model (stopped/ended excluded)',
      'models.taskLiveSpeedTitle': 'Live output speed: {speed} tok/s · this task\'s latest {seconds}s sliding window',
      'models.liveSpeedUnknown': 'No live speed (only running sessions are counted)',
      'task.tokens': '{total} tokens',
      'task.turns': '{turns} turns',
      'task.steps': '{steps} steps',
      'task.tools': '{tools} tool calls',
      'task.created': 'Created {time}',
      'task.updated': 'Updated {time}',
      'task.openAction': 'Open',
      'task.noTitle': 'Untitled session',
      'task.subagent': 'Subagent',
      'task.expand': 'Show details',
      'task.collapse': 'Hide details',
      'task.promptEmpty': 'No user prompt yet',
      'task.error': 'Error: {message}',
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
      'day.today': 'Today',
      'day.yesterday': 'Yesterday',
      'day.noPrompt': 'No user prompt yet',
      'day.count': '{count} tasks',
      'day.tokens': '{tokens} tokens',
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

    function formatSpeed(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? value.toFixed(1)
        : null
    }

    // buildTask in the host already drops retired provider rows; this keeps
    // the UI consistent if a payload is cached or produced by an older host.
    const LEGACY_PROVIDER_ALIASES = ['kmd', 'ai-kas']
    function isLegacyModel(provider, model) {
      const p = String(provider ?? '').toLowerCase()
      const m = String(model ?? '').toLowerCase()
      return LEGACY_PROVIDER_ALIASES.includes(p) || (p === 'codeplan' && m.startsWith('deepseek/'))
    }
    function activeModels(task) {
      return (task.models ?? []).filter((model) => !isLegacyModel(model.provider, model.model))
    }

    function promptExcerpt(value, max = 120) {
      if (typeof value !== 'string') return ''
      const text = value.replace(/\s+/g, ' ').trim()
      if (!text) return ''
      return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
    }

    const DELTA_VISIBLE_MS = 1800
    const INTEGER_FORMAT = new Intl.NumberFormat('en-US')
    const RUNNING_POLL_MS = 1000
    const IDLE_POLL_MS = 10000
    const LIVE_SPEED_WINDOW_MS = 5000
    const LIVE_SPEED_MIN_SPAN_MS = 1000
    const QUOTE_API = 'https://dummyjson.com/quotes/random'
    const QUOTE_TIMEOUT_MS = 6000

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

    function useRandomQuote(enabled) {
      const [quote, setQuote] = useState(null)

      useEffect(() => {
        if (!enabled || typeof fetch !== 'function') {
          setQuote(null)
          return undefined
        }
        let active = true
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        const timer = setTimeout(() => controller?.abort(), QUOTE_TIMEOUT_MS)
        const options = {
          cache: 'no-store',
          credentials: 'omit',
          headers: { accept: 'application/json' },
        }
        if (controller) options.signal = controller.signal
        fetch(QUOTE_API, options)
          .then((response) => (response && response.ok !== false ? response.json() : null))
          .then((payload) => {
            if (!active) return
            const text = payload && typeof payload.quote === 'string'
              ? payload.quote.replace(/\s+/g, ' ').trim()
              : ''
            const author = payload && typeof payload.author === 'string'
              ? payload.author.replace(/\s+/g, ' ').trim()
              : ''
            setQuote(text ? { text, author } : null)
          })
          .catch(() => { if (active) setQuote(null) })
          .finally(() => clearTimeout(timer))
        return () => {
          active = false
          clearTimeout(timer)
          controller?.abort()
        }
      }, [enabled])

      return quote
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

    function IconArrowBack({ size }) {
      return h(Icon, { size }, h('path', { d: 'M7 3.5 3.5 7 7 10.5' }), h('path', { d: 'M3.75 7h8.5' }))
    }

    /* ---------- styles ---------- */

    const CSS = `
.dskt-root{container-type:inline-size;min-width:0;width:100%;height:100%;overflow:auto;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fafafa);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:14px;line-height:1.5;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif);-webkit-font-smoothing:antialiased}
.dskt-root *{box-sizing:border-box}
.dskt-page{max-width:1240px;margin:0 auto;padding:28px 32px 56px;display:flex;flex-direction:column;gap:18px}
.dskt-header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dskt-heading{display:flex;align-items:center;gap:12px;min-width:0}
.dskt-logo{width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--dsw-alias-bg-layer-2,#f0f1f3);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-title-wrap{display:flex;flex-direction:column;gap:2px;min-width:0}
.dskt-title{font-size:21px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary,#1a1a1a);line-height:1.3}
.dskt-sub{font-size:12.5px;color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-quote{font-style:italic;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-head-actions{display:flex;align-items:center;gap:8px}
.dskt-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#555);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease,color .15s ease}
.dskt-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f5f5f5);color:var(--dsw-alias-label-primary,#1a1a1a);border-color:var(--dsw-alias-border-l2,#d0d0d0)}
.dskt-btn:disabled{opacity:.55;cursor:default}
.dskt-btn-primary{border-color:var(--dsw-alias-brand-primary,#4d6bfe);background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff}
.dskt-btn-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff;filter:brightness(.94)}
.dskt-btn-ghost{border-color:transparent;background:transparent}
.dskt-overview{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:stretch}
.dskt-statuschip{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:99px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);background:var(--dsw-alias-bg-layer-2,#f4f5f6);font-size:10.5px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;font-family:inherit;line-height:1.6;transition:border-color .12s ease,box-shadow .12s ease,background .12s ease}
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
.dskt-modelrow{display:flex;flex-direction:column;gap:4px;min-width:0}
.dskt-modelrow-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.dskt-modelrow-name{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary,#666);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dskt-modelrow-provider{color:var(--dsw-alias-label-tertiary,#999)}
.dskt-modelrow-val{display:flex;align-items:baseline;justify-content:flex-end;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:nowrap;font-variant-numeric:tabular-nums;flex:1;min-width:0}
.dskt-modelrow-val b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:650}
.dskt-modelrow-speed{font-size:10.5px;color:var(--dsw-alias-brand-primary,#4d6bfe);white-space:nowrap}
.dskt-modelbar{height:5px;border-radius:99px;background:var(--dsw-alias-bg-layer-2,#f0f1f3);overflow:hidden}
.dskt-modelbar>span{display:block;height:100%;border-radius:99px;background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.8}
.dskt-stat{position:relative;overflow:hidden;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:14px;padding:14px 16px 13px;display:flex;flex-direction:column;gap:5px;min-width:0}
.dskt-stat-accent{position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.85}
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
.dskt-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.dskt-periods{display:inline-flex;gap:2px;padding:4px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f0f1f3);border:1px solid transparent}
.dskt-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#6b6b6b);font:inherit;font-size:12.5px;font-weight:500;padding:6px 13px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:background .15s ease,color .15s ease}
.dskt-tab:hover{color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-tab[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.dskt-searchwrap{position:relative;flex:1;min-width:200px;max-width:380px}
.dskt-searchicon{position:absolute;left:11px;top:50%;transform:translateY(-50%);display:flex;color:var(--dsw-alias-label-tertiary,#999);pointer-events:none}
.dskt-search{width:100%;height:34px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12.5px;padding:0 10px 0 33px;outline:0;transition:border-color .15s ease,box-shadow .15s ease}
.dskt-search::placeholder{color:var(--dsw-alias-label-tertiary,#9a9a9a)}
.dskt-search:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 3px rgba(77,107,254,.12)}
.dskt-select{height:34px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#555);font:inherit;font-size:12.5px;padding:0 10px;outline:0;cursor:pointer}
.dskt-select:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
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
.dskt-model{display:inline-flex;align-items:center;gap:5px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f4f5f6);padding:2px 8px;font-size:11px;color:var(--dsw-alias-label-secondary,#666);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dskt-model-name{overflow:hidden;text-overflow:ellipsis}
.dskt-model-stats{font-family:var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:10.5px;white-space:nowrap}
.dskt-model-speed{font-family:var(--dsw-font-family,sans-serif);color:var(--dsw-alias-brand-primary,#4d6bfe);font-size:10.5px;white-space:nowrap;font-variant-numeric:tabular-nums}
.dskt-error-line{display:flex;align-items:flex-start;gap:6px;font-size:12px;color:var(--dsw-alias-state-error-primary,#e5484d);background:rgba(229,72,77,.06);border:1px solid rgba(229,72,77,.2);border-radius:9px;padding:6px 10px;overflow-wrap:anywhere}
.dskt-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dskt-toggle{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;padding:2px 4px;border-radius:6px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font:inherit;font-size:11.5px;cursor:pointer}
.dskt-toggle:hover{color:var(--dsw-alias-label-primary,#1a1a1a);background:var(--dsw-alias-bg-layer-2,#f2f3f5)}
.dskt-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:48px 20px;border:1px dashed var(--dsw-alias-border-l2,#d8d8d8);border-radius:14px;color:var(--dsw-alias-label-secondary,#6b6b6b);font-size:13px;text-align:center;background:var(--dsw-alias-bg-layer-1,#fff)}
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
.dskt-sched-expr{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary,#666);background:var(--dsw-alias-bg-layer-2,#f4f5f6);border-radius:6px;padding:2px 7px}
.dskt-sched-next{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-variant-numeric:tabular-nums}
.dskt-footer{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#9a9a9a);padding-top:4px}
.dskt-skeleton{width:100%;height:90px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f0f1f3)}
.dskt-select,.dskt-periods{max-width:100%}
.dskt-cwd span,.dskt-daymeta{overflow:hidden;text-overflow:ellipsis}
.dskt-meta,.dskt-sched,.dskt-footer{overflow-wrap:anywhere}
.dskt-periods{flex-wrap:wrap}
.dskt-search{min-width:0}
@container (max-width:420px){.dskt-dayhead{flex-wrap:wrap;height:auto;min-height:40px;padding:6px 0}.dskt-daymeta{margin-left:0}.dskt-daydate,.dskt-dayline{display:none}.dskt-searchwrap{min-width:100%}.dskt-task{padding:10px}.dskt-prompt{-webkit-line-clamp:2;max-height:calc(1.45em * 2)}.dskt-badge,.dskt-hourmeta,.dskt-metric{white-space:normal;overflow-wrap:anywhere}}
@container (max-width:1080px){.dskt-overview{grid-template-columns:minmax(0,1fr)}}
@container (max-width:640px){.dskt-page{padding:16px 14px 36px;gap:14px}.dskt-title{font-size:18px}.dskt-searchwrap{max-width:none}.dskt-dayitem,.dskt-hourgroup{padding-left:14px}.dskt-tab{padding:6px 8px}}
`

    const STYLE_ID = 'dsh-tasks-plugin-styles'

    function installStyles() {
      let stopped = false
      const applyTo = (doc) => {
        if (!doc || !doc.head || !doc.getElementById) return
        if (doc.getElementById(STYLE_ID)) return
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

    const EMPTY_DATA = { ok: true, generatedAt: 0, tasks: [], scheduled: [], stats: null, error: null }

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

      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        load,
        mutate,
      }
    }

    function makeT(t) {
      return (key, params) => {
        const template = typeof t === 'function' ? t(key) : key
        return interpolate(typeof template === 'string' ? template : key, params)
      }
    }

    /* ---------- components ---------- */

    function StatusBadge({ status, live, tt }) {
      const meta = STATUS_META[status] ?? STATUS_META.blank
      const label = tt(`status.${status}`) !== `status.${status}` ? tt(`status.${status}`) : status
      return h('span', { className: 'dskt-badge', 'data-tone': meta.tone },
        status === 'running' && live ? `${label} · ${tt('live.badge')}` : label)
    }

    const TaskCard = React.memo(function TaskCard({ task, openSession, tt, today, liveSpeeds }) {
      const onOpen = () => openSession(task.sessionId ?? task.id)
      const meta = STATUS_META[task.status] ?? STATUS_META.blank

      const titleRow = h('div', { className: 'dskt-task-titlerow' },
        h('span', { className: 'dskt-task-title' },
          task.title || tt('task.noTitle')),
        h(StatusBadge, { status: task.status, live: task.live, tt }),
        task.isSubagent && h('span', { className: 'dskt-badge', 'data-tone': 'muted' }, tt('task.subagent')))

      const fullPrompt = typeof task.promptFull === 'string' && task.promptFull
        ? task.promptFull
        : (typeof task.prompt === 'string' ? task.prompt : '')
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
        metrics,
        modelsRow,
        task.error && h('div', { className: 'dskt-error-line' }, `⚠ ${tt('task.error', { message: task.error })}`),
        footerRow)
    }, (prev, next) => prev.today === next.today && prev.tt === next.tt
      && prev.openSession === next.openSession
      && prev.liveSignature === next.liveSignature
      && JSON.stringify(prev.task) === JSON.stringify(next.task))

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

    function StatCard({ label, value, unit, icon, accent, children, className }) {
      return h('div', { className: `dskt-stat${className ? ` ${className}` : ''}` },
        accent && h('span', { className: 'dskt-stat-accent', style: { background: accent } }),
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

    function TimelineView({ tasks, onOpen, tt, now, period, liveSpeeds }) {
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
            day = { key, timestamp: ts, hasPromptTime, dates: [], tasks: [], tokens: 0, hours: new Map() }
            byDay.set(key, day)
          }
          if (hasPromptTime && (day.timestamp === null || ts > day.timestamp)) day.timestamp = ts
          const hour = hasPromptTime ? new Date(ts).getHours() : null
          let bucket = day.hours.get(hour)
          if (!bucket) {
            bucket = { hour, stamp: ts, tasks: [], tokens: 0 }
            day.hours.set(hour, bucket)
          }
          if (hasPromptTime && (bucket.stamp === null || ts > bucket.stamp)) bucket.stamp = ts
          bucket.tasks.push(task)
          bucket.tokens += task.usage?.total ?? 0
          day.tasks.push(task)
          day.tokens += task.usage?.total ?? 0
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
      const summary = (group) => `${tt('day.count', { count: group.tasks.length })} · ${tt('day.tokens', { tokens: formatTokens(group.tokens) })}`
      for (const { day, rel, weekdayLabel } of dayEntries) {
        rows.push(h('div', { key: `day:${day.key}`, className: 'dskt-dayhead', 'data-day': day.key },
          h('span', { className: 'dskt-daydot', 'aria-hidden': true }),
          h('span', { className: 'dskt-daytitle' }, rel),
          weekdayLabel && h('span', { className: 'dskt-daydate' }, weekdayLabel),
          h('span', { className: 'dskt-dayline' }),
          h('span', {
            className: 'dskt-daymeta',
            title: tt('task.tokens', { total: formatInteger(day.tokens) }),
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
            title: tt('task.tokens', { total: formatInteger(bucket.tokens) }),
          }, summary(bucket))))
          for (const task of bucket.tasks) {
            const meta = STATUS_META[task.status] ?? STATUS_META.blank
            rows.push(h('div', { key: `task:${task.id}`, className: 'dskt-dayitem' },
              h('span', { className: 'dskt-node', style: { background: meta.color }, 'aria-hidden': true }),
              h(TaskCard, {
                task,
                openSession: onOpen,
                tt,
                today: todayKey,
                liveSpeeds,
                liveSignature: taskLiveSignature(task, liveSpeeds),
              })))
          }
        }
      }
      return h('div', { className: 'dskt-timeline' }, rows)
    }

    function Panel({ t, onBack, source }) {
      const language = t('panel.title')
      const tt = useMemo(() => makeT(t), [t, language])
      const state = useSyncExternalStore(source.subscribe, source.getSnapshot)
      const { data, status, error } = state
      // A new object is created for each successful poll. Filtering
      // reuses the same object, so deltas only follow real poll snapshots.
      const snapshot = status === 'ready' && !error && !data.error ? data : null
      const quote = useRandomQuote((data.tasks?.length ?? 0) > 0)
      const liveSpeeds = useLiveSpeeds(snapshot)
      const hasRunning = (data.tasks ?? []).some((task) => task.status === 'running')
      const [period, setPeriod] = useState('today')
      const [statusFilter, setStatusFilter] = useState('running')
      const [search, setSearch] = useState('')
      const [showScheduled, setShowScheduled] = useState(true)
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
          if (doc.hidden || !intersecting) return
          timer = setInterval(poll, pollIntervalRef.current)
        }
        const sync = () => {
          if (doc.hidden || !intersecting) {
            clearInterval(timer)
            timer = null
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
        }
      }, [source])

      useEffect(() => {
        if (pollIntervalRef.current === pollInterval) return
        pollIntervalRef.current = pollInterval
        reschedulePollRef.current?.()
      }, [pollInterval])

      const tasks = data.tasks ?? []
      const now = Date.now()

      const query = search.trim().toLowerCase()
      const today = startOfToday(new Date(now))
      const matching = useMemo(() => tasks.filter((task) => taskMatchesPeriod(task, period, today) && (
        !query || (task.title ?? '').toLowerCase().includes(query)
        || (task.cwd ?? '').toLowerCase().includes(query)
        || activeModels(task).some((model) => `${model.provider}/${model.model}`.toLowerCase().includes(query))
      )).sort(compareTasksByLatestPrompt), [tasks, period, today, query])
      // Count the results of each chip before applying the selected status.
      const statusCounts = Object.fromEntries(STATUS_ORDER.map((key) => [key, 0]))
      for (const task of matching) {
        if (STATUS_ORDER.includes(task.status)) statusCounts[task.status]++
      }
      const visible = matching.filter((task) => statusFilter === 'all' || task.status === statusFilter)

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

      const scheduled = data.scheduled ?? []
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
            h('div', { className: 'dskt-title' }, tt('panel.title')),
            h('div', { className: 'dskt-sub' }, totalTasks > 0
              ? h(React.Fragment, null,
                tt('panel.subtitleLead'), tt('panel.subtitleDot'),
                h('span', { key: 'total' },
                  `${tt('panel.subtitleTotalPrefix')}${totalTasks}${tt('panel.subtitleTotalSuffix')}`),
                quote && h('span', { key: 'quote', className: 'dskt-quote' },
                  tt('panel.subtitleDot'),
                  `“${quote.text}”`,
                  quote.author ? ` — ${quote.author}` : ''))
              : tt('panel.subtitleEmpty')))),
        h('div', { className: 'dskt-head-actions' },
          onBack && h('button', { type: 'button', className: 'dskt-btn', onClick: onBack },
            h(IconArrowBack, { size: 14 }), tt('panel.back'))))

      const topModels = scopeStats.models.slice(0, 4)
      const modelMax = topModels.length > 0 ? Math.max(...topModels.map((m) => m.total), 1) : 1
      const statusChips = STATUS_ORDER.map((key) => {
        const meta = STATUS_META[key] ?? STATUS_META.blank
        const label = tt(`status.${key}`) !== `status.${key}` ? tt(`status.${key}`) : key
        const active = statusFilter === key
        return h('button', {
          key,
          type: 'button',
          className: 'dskt-statuschip',
          'data-tone': meta.tone,
          'data-active': String(active),
          'aria-pressed': String(active),
          title: active ? tt('status.showAll') : tt('status.filterHint', { status: label }),
          onClick: () => setStatusFilter((current) => (current === key ? 'all' : key)),
        },
          h('span', { className: 'dskt-statuschip-dot', style: { background: meta.color }, 'aria-hidden': 'true' }),
          h('span', { className: 'dskt-statuschip-label' }, label),
          h('b', null, String(statusCounts[key] ?? 0)))
      })
      const statsRow = h('div', { className: 'dskt-overview' },
        h(StatCard, {
          className: 'dskt-taskspanel',
          label: tt('stat.sessions'),
          value: h(DeltaValue, { value: scopeStats.count, snapshot, unit: taskUnit }),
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
          accent: 'var(--dsw-alias-brand-primary, #4d6bfe)',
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
                const isLive = Boolean(liveSpeed)
                return h('div', { key: model.key, className: 'dskt-modelrow' },
                  h('div', { className: 'dskt-modelrow-top' },
                  h('span', { className: 'dskt-modelrow-name', title: model.key },
                    h('span', { className: 'dskt-modelrow-provider' }, `${model.key.split('/')[0]}/`),
                    h('span', { className: 'dskt-modelrow-id' }, model.key.split('/').slice(1).join('/'))),
                  h('span', { className: 'dskt-modelrow-val' },
                    h('b', { title: tt('task.tokens', { total: formatInteger(model.total) }) }, formatTokens(model.total)),
                    h('span', null, ` · ${tt('models.calls', { calls: model.calls })}`),
                    h('span', {
                      className: isLive ? 'dskt-modelrow-speed dskt-modelrow-speed-live' : 'dskt-modelrow-speed',
                      'data-live': isLive ? 'true' : undefined,
                      title: isLive
                        ? tt('models.liveSpeedTitle', {
                          speed: liveSpeed,
                        })
                        : tt('models.liveSpeedUnknown'),
                    }, liveSpeed ? tt('models.speed', { speed: liveSpeed }) : tt('models.speedUnknown'))),
                  h('div', { className: 'dskt-modelbar' },
                    h('span', { style: { width: `${Math.max(3, Math.round((model.total / modelMax) * 100))}%` } }))))
              }))))
      const toolbar = h('div', { className: 'dskt-toolbar' },
        h('div', { className: 'dskt-periods', role: 'tablist' },
          periods.map((key) => h('button', {
            key,
            type: 'button',
            role: 'tab',
            'aria-selected': period === key,
            className: 'dskt-tab',
            'data-active': String(period === key),
            onClick: () => setPeriod(key),
          }, tt(`period.${key}`)))),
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
        }, statuses.map((key) => h('option', { key, value: key }, tt(`status.${key}`)))))

      const content = visible.length === 0
        ? h('div', { className: 'dskt-empty' },
          h('span', { className: 'dskt-empty-icon', 'aria-hidden': 'true' }, h(IconChecklist, { size: 22 })),
          h('span', null, emptyMessage))
        : h(TimelineView, { tasks: visible, onOpen, tt, now, period, liveSpeeds })

      const scheduledSection = scheduled.length > 0
        ? h('div', { className: 'dskt-section' },
          h('div', { className: 'dskt-section-head' },
            h('span', { className: 'dskt-section-title' }, tt('scheduled.title')),
            h('span', { className: 'dskt-section-count' }, String(scheduled.length)),
            h('span', { className: 'dskt-section-line' }),
            h('button', {
              type: 'button',
              className: 'dskt-toggle',
              onClick: () => setShowScheduled((value) => !value),
            }, showScheduled ? tt('task.collapse') : tt('task.expand'))),
          showScheduled && h('div', { className: 'dskt-sched' },
            scheduled.map((entry) => h(ScheduledRow, { key: entry.id, entry, onOpen, tt }))))
        : null

      const footer = h('div', { className: 'dskt-footer' },
        h('span', null, data.generatedAt ? `${tt('panel.autoRefresh')} · ${tt('panel.updatedAt', { time: formatTime(data.generatedAt) })}` : ''),
        (error || data.error) && h('span', { className: 'dskt-error-line', role: 'status' }, error || data.error))

      return h('div', { className: 'dskt-root', ref: rootRef },
        h('div', { className: 'dskt-page' },
          header,
          (status === 'idle' || status === 'loading') && h('div', { className: 'dskt-empty', role: 'status' }, tt('panel.loading'),
            h('div', { className: 'dskt-skeleton', 'aria-hidden': true })),
          status === 'error' && tasks.length === 0 && h('div', { className: 'dskt-empty' },
            h('span', { className: 'dskt-empty-icon', 'aria-hidden': 'true' }, '⚠'),
            h('span', null, tt('panel.loadError', { message: error ?? 'unknown' })),
            h('button', { type: 'button', className: 'dskt-btn', onClick: () => void source.load(true) }, tt('panel.retry'))),
          status === 'ready' && h(React.Fragment, null,
            statsRow, toolbar, h(ScrollAnchor, { rootRef, data }, content), scheduledSection, footer)))
    }

    return {
      name: 'dsh-tasks-plugin',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-tasks-plugin: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => installStyles(), 'dsh-tasks-plugin: styles')

        const source = createTasksSource()
        source.openSession = (sessionId) => {
          const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : ctx.uiWorkspace
          if (workspace && typeof workspace.openSession === 'function') {
            try { workspace.openSession(sessionId) } catch (error) { console.warn('dsh-tasks-plugin: openSession failed', error) }
            return
          }
          try {
            if (typeof window !== 'undefined' && window.dispatchEvent) {
              window.dispatchEvent(new CustomEvent('dsh:open-session', { detail: { sessionId } }))
            }
          } catch { /* no navigation surface */ }
        }

        let layout
        try { layout = typeof ctx.get === 'function' ? ctx.get('layout') : undefined } catch { layout = undefined }
        const canGoBack = Boolean(layout && typeof layout.selectPanel === 'function')
        const goBack = () => {
          if (!canGoBack) return
          try { layout.selectPanel(null) } catch { /* Conversation is always registered */ }
        }

        ctx.effect(
          () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 20,
            label: () => t('panel.title'),
            locale: NS,
          }, ({ size }) => h(IconChecklist, { size: typeof size === 'number' ? size : 16 }))),
          'dsh-tasks-plugin: sidebar entry',
        )

        ctx.effect(
          () => ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
          }, (props) => h(Panel, { ...props, t, source, onBack: canGoBack ? goBack : undefined }))),
          'dsh-tasks-plugin: main panel',
        )
      },
    }
  },
})
