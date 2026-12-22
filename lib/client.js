/**
 * dsh-tasks-plugin — browser half.
 *
 * A sidebar entry ("Tasks") opening a main panel that lists every top-level
 * DSH session as a task: live status, token usage and models, todo progress,
 * period filters (today / this week / this month / all), status filters, and
 * inline tag + note editing. Two views: a day-grouped timeline and a
 * status-type board ("by type"). Data comes from the host's exact Fetch route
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

    const TYPE_ORDER = ['running', 'idle', 'error', 'interrupted', 'cancelled']

    const ZH = {
      'panel.title': '任务',
      'panel.subtitle': '每个会话是一个任务 · 共 {total} 个，运行中 {running} 个',
      'panel.subtitleEmpty': '还没有任何会话任务',
      'panel.refresh': '刷新',
      'panel.refreshing': '刷新中…',
      'panel.search': '搜索标题、路径、标签、模型…',
      'panel.back': '返回会话',
      'panel.loading': '正在扫描会话日志…',
      'panel.loadError': '加载失败：{message}',
      'panel.retry': '重试',
      'view.timeline': '时间线',
      'period.today': '今天',
      'period.week': '本周',
      'period.month': '本月',
      'period.all': '全部',
      'status.all': '全部状态',
      'status.running': '运行中',
      'status.idle': '已完成',
      'status.error': '出错',
      'status.cancelled': '已取消',
      'status.interrupted': '已中断',
      'tag.all': '全部标签',
      'tag.none': '无标签',
      'tag.empty': '还没有标签',
      'tag.add': '添加标签',
      'tag.placeholder': '输入标签，回车添加',
      'tag.remove': '移除标签',
      'tag.filterLabel': '标签过滤',
      'stat.total': 'Tokens',
      'stat.calls': '模型调用',
      'stat.input': '输入',
      'stat.output': '输出',
      'stat.cacheRead': '缓存读',
      'stat.cacheWrite': '缓存写',
      'stat.statusTitle': '状态分布',
      'stat.cached': 'Cached',
      'status.showAll': '显示全部状态',
      'status.filterHint': '只看{status}',
      'stat.sessions': '任务数',
      'stat.running': '运行中',
      'stat.todos': '待办进度',
      'stat.models': '模型种类',
      'stat.cacheRate': '缓存占比',
      'models.title': '模型',
      'models.empty': '暂无模型记录',
      'models.calls': '{calls} 次',
      'task.tokens': '{total} tokens',
      'task.turns': '{turns} 轮',
      'task.steps': '{steps} 步',
      'task.tools': '{tools} 次工具',
      'task.created': '创建 {time}',
      'task.updated': '更新 {time}',
      'task.open': '打开会话',
      'task.noTitle': '未命名会话',
      'task.todoTitle': '待办 {done}/{total}',
      'task.todoMore': '还有 {count} 项',
      'task.note': '备注',
      'task.notePlaceholder': '给这个任务写点备注…',
      'task.noteSave': '保存备注',
      'task.noteSaved': '已保存',
      'task.expand': '展开详情',
      'task.collapse': '收起详情',
      'task.prompt': '首条指令',
      'task.answer': '最近回复',
      'task.error': '错误：{message}',
      'task.untagged': '无标签',
      'task.tagsTitle': '标签',
      'task.addTagShort': '+ 标签',
      'view.task': '任务',
      'view.schedule': '定时任务',
      'meta.updated': '更新',
      'meta.created': '创建',
      'meta.id': 'ID',
      'task.todoPrefix': '待办',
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
      'quicknav.title': '快速切换',
      'quicknav.top': '回到顶部',
      'day.today': '今天',
      'day.yesterday': '昨天',
      'day.count': '{count} 个任务',
      'day.tokens': '{tokens} tokens',
      'type.empty': '该类下暂无任务',
      'stats.title': '本范围统计',
      'empty.filtered': '当前筛选条件下没有任务',
      'empty.tag': '这个标签下还没有任务',
      'empty.period': '这个时间段内没有任务',
      'empty.today': '今天没有运行中或活跃的任务',
      'live.badge': '在线',
    }

    const EN = {
      'panel.title': 'Tasks',
      'panel.subtitle': 'One task per session · {total} total, {running} running',
      'panel.subtitleEmpty': 'No session tasks yet',
      'panel.refresh': 'Refresh',
      'panel.refreshing': 'Refreshing…',
      'panel.search': 'Search title, path, tags, models…',
      'panel.back': 'Back',
      'panel.loading': 'Scanning session logs…',
      'panel.loadError': 'Load failed: {message}',
      'panel.retry': 'Retry',
      'view.timeline': 'Timeline',
      'period.today': 'Today',
      'period.week': 'This week',
      'period.month': 'This month',
      'period.all': 'All',
      'status.all': 'All statuses',
      'status.running': 'Running',
      'status.idle': 'Completed',
      'status.cancelled': 'Cancelled',
      'status.error': 'Error',
      'status.interrupted': 'Interrupted',
      'tag.all': 'All tags',
      'tag.none': 'Untagged',
      'tag.empty': 'No tags yet',
      'tag.add': 'Add tag',
      'tag.placeholder': 'Type a tag, press Enter',
      'tag.remove': 'Remove tag',
      'tag.filterLabel': 'Tag filter',
      'stat.total': 'Tokens',
      'stat.calls': 'Model calls',
      'stat.input': 'Input',
      'stat.output': 'Output',
      'stat.cacheRead': 'Cache read',
      'stat.cacheWrite': 'Cache write',
      'stat.statusTitle': 'Status',
      'stat.cached': 'Cached',
      'status.showAll': 'Show all statuses',
      'status.filterHint': 'Show only {status}',
      'stat.sessions': 'Tasks',
      'stat.running': 'Running',
      'stat.todos': 'Todos',
      'stat.models': 'Models',
      'stat.cacheRate': 'Cache share',
      'models.title': 'Models',
      'models.empty': 'No model usage yet',
      'models.calls': '{calls} calls',
      'task.tokens': '{total} tokens',
      'task.turns': '{turns} turns',
      'task.steps': '{steps} steps',
      'task.tools': '{tools} tool calls',
      'task.created': 'Created {time}',
      'task.updated': 'Updated {time}',
      'task.open': 'Open session',
      'task.noTitle': 'Untitled session',
      'task.todoTitle': 'Todos {done}/{total}',
      'task.todoMore': '{count} more',
      'task.note': 'Note',
      'task.notePlaceholder': 'Write a note for this task…',
      'task.noteSave': 'Save note',
      'task.noteSaved': 'Saved',
      'task.expand': 'Show details',
      'task.collapse': 'Hide details',
      'task.prompt': 'First prompt',
      'task.answer': 'Latest answer',
      'task.error': 'Error: {message}',
      'task.untagged': 'Untagged',
      'task.tagsTitle': 'Tags',
      'task.addTagShort': '+ Tag',
      'view.task': 'Tasks',
      'view.schedule': 'Scheduled',
      'meta.updated': 'Updated',
      'meta.created': 'Created',
      'meta.id': 'ID',
      'task.todoPrefix': 'Todos',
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
      'quicknav.title': 'Quick jump',
      'quicknav.top': 'Top',
      'day.today': 'Today',
      'day.yesterday': 'Yesterday',
      'day.count': '{count} tasks',
      'day.tokens': '{tokens} tokens',
      'type.empty': 'No tasks of this type',
      'stats.title': 'Scope totals',
      'empty.filtered': 'No tasks match the current filters',
      'empty.tag': 'No tasks under this tag yet',
      'empty.period': 'No tasks in this period',
      'empty.today': 'Nothing running or active today',
      'live.badge': 'live',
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
      const ts = task.updatedAt ?? task.createdAt ?? 0
      if (period === 'today') {
        return task.status === 'running' || task.live === true || ts >= startOfToday(new Date(now))
      }
      if (period === 'week') return ts >= startOfWeek(new Date(now))
      if (period === 'month') return ts >= startOfMonth(new Date(now))
      return true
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

    function IconRefresh({ size }) {
      return h(Icon, { size },
        h('path', { d: 'M13.25 8a5.25 5.25 0 1 1-1.54-3.71' }),
        h('path', { d: 'M13.25 2.75v3.5h-3.5' }))
    }

    function IconSearch({ size }) {
      return h(Icon, { size }, h('circle', { cx: 7, cy: 7, r: 4.25 }), h('path', { d: 'M10.25 10.25 13.5 13.5' }))
    }

    function IconClock({ size }) {
      return h(Icon, { size }, h('circle', { cx: 8, cy: 8, r: 5.75 }), h('path', { d: 'M8 4.75V8l2.25 1.5' }))
    }

    function IconTimeline({ size }) {
      return h(Icon, { size },
        h('path', { d: 'M4 3v10' }),
        h('circle', { cx: 4, cy: 5.25, r: 1.25, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 4, cy: 10.75, r: 1.25, fill: 'currentColor', stroke: 'none' }),
        h('path', { d: 'M7 5.25h6M7 10.75h4.5' }))
    }

    function IconGrid({ size }) {
      return h(Icon, { size },
        h('rect', { x: 2.25, y: 2.25, width: 4.75, height: 4.75, rx: 1.25 }),
        h('rect', { x: 9, y: 2.25, width: 4.75, height: 4.75, rx: 1.25 }),
        h('rect', { x: 2.25, y: 9, width: 4.75, height: 4.75, rx: 1.25 }),
        h('rect', { x: 9, y: 9, width: 4.75, height: 4.75, rx: 1.25 }))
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
.dskt-root{height:100%;overflow:auto;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fafafa);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:14px;line-height:1.5;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif);-webkit-font-smoothing:antialiased}
.dskt-root *{box-sizing:border-box}
.dskt-page{max-width:1240px;margin:0 auto;padding:28px 32px 56px;display:flex;flex-direction:column;gap:18px}
.dskt-header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dskt-heading{display:flex;align-items:center;gap:12px;min-width:0}
.dskt-logo{width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--dsw-alias-bg-layer-2,#f0f1f3);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-title-wrap{display:flex;flex-direction:column;gap:2px;min-width:0}
.dskt-title{font-size:21px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary,#1a1a1a);line-height:1.3}
.dskt-sub{font-size:12.5px;color:var(--dsw-alias-label-secondary,#6b6b6b)}
.dskt-head-actions{display:flex;align-items:center;gap:8px}
.dskt-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#555);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease,color .15s ease}
.dskt-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f5f5f5);color:var(--dsw-alias-label-primary,#1a1a1a);border-color:var(--dsw-alias-border-l2,#d0d0d0)}
.dskt-btn:disabled{opacity:.55;cursor:default}
.dskt-btn-primary{border-color:var(--dsw-alias-brand-primary,#4d6bfe);background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff}
.dskt-btn-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff;filter:brightness(.94)}
.dskt-btn-ghost{border-color:transparent;background:transparent}
.dskt-overview{display:grid;grid-template-columns:minmax(0,1.75fr) minmax(240px,1fr);gap:12px;align-items:stretch}
.dskt-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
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
.dskt-modelpanel-count{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);background:var(--dsw-alias-bg-layer-2,#f0f1f3);border-radius:99px;padding:1px 8px;font-variant-numeric:tabular-nums}
.dskt-modellist{display:flex;flex-direction:column;gap:9px;justify-content:center;flex:1}
.dskt-modelrow{display:flex;flex-direction:column;gap:4px;min-width:0}
.dskt-modelrow-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.dskt-modelrow-name{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-secondary,#666);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dskt-modelrow-provider{color:var(--dsw-alias-label-tertiary,#999)}
.dskt-modelrow-val{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:nowrap;font-variant-numeric:tabular-nums;flex:none}
.dskt-modelrow-val b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:650}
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
.dskt-tasks-tags{display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-height:24px}
.dskt-tasktag{display:inline-flex;align-items:center;gap:4px;height:22px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f4f5f6);color:var(--dsw-alias-label-secondary,#666);font-size:11px;padding:0 7px;white-space:nowrap}

.dskt-tasktag-add{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:1px dashed var(--dsw-alias-border-l2,#d0d0d0);border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#999);font-size:14px;line-height:1;cursor:pointer;padding:0}
.dskt-tasktag-add:hover{color:var(--dsw-alias-brand-primary,#4d6bfe);border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-tag-editor{display:inline-flex;align-items:center;gap:4px}
.dskt-tag-editor input{height:22px;border:1px solid var(--dsw-alias-brand-primary,#4d6bfe);border-radius:6px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:11px;padding:0 7px;outline:0;width:110px;box-shadow:0 0 0 2px rgba(77,107,254,.12)}
.dskt-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dskt-chip{display:inline-flex;align-items:center;gap:5px;height:26px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#666);font:inherit;font-size:12px;padding:0 9px;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease,color .15s ease}
.dskt-chip:hover{background:var(--dsw-alias-bg-layer-2,#f5f5f5);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-chip[data-active="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-brand-primary,#4d6bfe);background:rgba(77,107,254,.07);font-weight:600}
.dskt-chip-count{font-size:10.5px;color:inherit;opacity:.65;font-variant-numeric:tabular-nums}
.dskt-chip-x{border:0;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1;padding:0 1px;cursor:pointer;opacity:.55}
.dskt-chip-x:hover{opacity:1}
.dskt-timeline-layout{display:grid;grid-template-columns:minmax(0,1fr) 156px;gap:18px;align-items:start}
.dskt-timeline{display:flex;flex-direction:column;gap:22px;min-width:0}
.dskt-daygroup{scroll-margin-top:20px}
.dskt-quicknav{position:sticky;top:16px;display:flex;flex-direction:column;gap:6px;max-height:calc(100vh - 48px);overflow:auto;padding:10px;border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dskt-quicknav-title{font-size:11px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#8a8a8a);padding:0 4px 2px}
.dskt-quicknav-item{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#6b6b6b);font:inherit;font-size:12px;padding:5px 7px;cursor:pointer;text-align:left;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.dskt-quicknav-item:hover{background:var(--dsw-alias-bg-layer-2,#f2f3f5);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-quicknav-item[data-active="true"]{border-color:rgba(77,107,254,.4);background:rgba(77,107,254,.07);color:var(--dsw-alias-brand-primary,#4d6bfe);font-weight:600}
.dskt-quicknav-label{overflow:hidden;text-overflow:ellipsis}
.dskt-quicknav-count{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#9a9a9a);font-variant-numeric:tabular-nums;flex:none}
.dskt-quicknav-item[data-active="true"] .dskt-quicknav-count{color:inherit}
.dskt-quicknav-hours{display:flex;flex-wrap:wrap;gap:4px;padding:2px 4px 6px 12px}
.dskt-quicknav-hour{border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8a8a);font:inherit;font-size:10.5px;padding:1px 6px;cursor:pointer;font-variant-numeric:tabular-nums;white-space:nowrap}
.dskt-quicknav-hour:hover{color:var(--dsw-alias-label-primary,#1a1a1a);border-color:var(--dsw-alias-border-l2,#d0d0d0)}
.dskt-daygroup{display:flex;flex-direction:column;gap:10px}
.dskt-dayhead{display:flex;align-items:center;gap:9px;min-width:0}
.dskt-daydot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary,#4d6bfe);flex:none;box-shadow:0 0 0 3px rgba(77,107,254,.14)}
.dskt-daytitle{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary,#1a1a1a);white-space:nowrap}
.dskt-daydate{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:nowrap}
.dskt-daymeta{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);margin-left:auto;white-space:nowrap;font-variant-numeric:tabular-nums}
.dskt-dayline{flex:1;height:1px;background:var(--dsw-alias-border-l1,#e6e6e6);min-width:16px}
.dskt-dayitems{position:relative;margin-left:3px;padding-left:22px;border-left:2px solid var(--dsw-alias-border-l1,#e6e6e6);display:flex;flex-direction:column;gap:14px}
.dskt-hourgroup{display:flex;flex-direction:column;gap:9px;position:relative}
.dskt-hourhead{display:flex;align-items:center;gap:8px;margin-left:-1px}
.dskt-hourtime{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b6b6b);font-variant-numeric:tabular-nums;letter-spacing:.01em;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:99px;padding:1px 8px;white-space:nowrap}
.dskt-hourmeta{font-size:11px;color:var(--dsw-alias-label-tertiary,#9a9a9a);font-variant-numeric:tabular-nums;white-space:nowrap}
.dskt-dayitem{position:relative}
.dskt-node{position:absolute;left:-28px;top:19px;width:10px;height:10px;border-radius:50%;border:2px solid var(--dsw-alias-bg-base,#fafafa);box-sizing:content-box;z-index:1}
.dskt-task{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:13px;padding:13px 15px;display:flex;flex-direction:column;gap:10px;transition:border-color .15s ease,box-shadow .15s ease}
.dskt-task:hover{border-color:var(--dsw-alias-border-l2,#d0d0d0);box-shadow:0 2px 12px rgba(0,0,0,.05)}
.dskt-task-head{display:flex;align-items:flex-start;gap:10px;min-width:0}
.dskt-dot{width:9px;height:9px;border-radius:50%;margin-top:6px;flex:none;position:relative;color:inherit}
.dskt-task-headmain{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.dskt-task-titlerow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.dskt-task-title{font-size:14px;font-weight:650;color:var(--dsw-alias-label-primary,#1a1a1a);cursor:pointer;line-height:1.4;overflow-wrap:anywhere;letter-spacing:-.005em}
.dskt-task-title:hover{color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-badge{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:600;padding:1px 8px;border-radius:99px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);color:var(--dsw-alias-label-secondary,#6b6b6b);white-space:nowrap;line-height:1.6}
.dskt-badge[data-tone="brand"]{color:var(--dsw-alias-brand-primary,#4d6bfe);border-color:rgba(77,107,254,.45);background:rgba(77,107,254,.07)}
.dskt-badge[data-tone="success"]{color:var(--dsw-alias-state-success-primary,#2fb344);border-color:rgba(47,179,68,.4);background:rgba(47,179,68,.07)}
.dskt-badge[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#e5484d);border-color:rgba(229,72,77,.4);background:rgba(229,72,77,.07)}
.dskt-badge[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,#d97706);border-color:rgba(217,119,6,.4);background:rgba(217,119,6,.07)}
.dskt-badge[data-tone="muted"]{color:var(--dsw-alias-label-tertiary,#8a8a8a)}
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
.dskt-tags{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dskt-tag{display:inline-flex;align-items:center;gap:3px;height:22px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f4f5f6);border:1px solid transparent;font-size:11px;padding:0 7px;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
.dskt-tag:hover{border-color:var(--dsw-alias-border-l1,#e2e2e2);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dskt-tag-input{height:22px;border:1px dashed var(--dsw-alias-border-l2,#d0d0d0);border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:11px;padding:0 8px;outline:0;width:96px;transition:border-color .15s ease,width .15s ease}
.dskt-tag-input::placeholder{color:var(--dsw-alias-label-tertiary,#a0a0a0)}
.dskt-tag-input:focus{border-style:solid;border-color:var(--dsw-alias-brand-primary,#4d6bfe);width:130px}
.dskt-models{display:flex;flex-wrap:wrap;gap:6px}
.dskt-model{display:inline-flex;align-items:center;gap:5px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f4f5f6);padding:2px 8px;font-size:11px;color:var(--dsw-alias-label-secondary,#666);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dskt-model-name{overflow:hidden;text-overflow:ellipsis}
.dskt-model-stats{font-family:var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:10.5px;white-space:nowrap}
.dskt-error-line{display:flex;align-items:flex-start;gap:6px;font-size:12px;color:var(--dsw-alias-state-error-primary,#e5484d);background:rgba(229,72,77,.06);border:1px solid rgba(229,72,77,.2);border-radius:9px;padding:6px 10px;overflow-wrap:anywhere}
.dskt-todo{border:1px solid var(--dsw-alias-border-l1,#e6e6e6);border-radius:10px;padding:9px 11px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-2,#fafafa)}
.dskt-todo-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#666);font-weight:500}
.dskt-bar{height:4px;border-radius:99px;background:var(--dsw-alias-border-l1,#e6e6e6);overflow:hidden}
.dskt-bar>span{display:block;height:100%;background:var(--dsw-alias-state-success-primary,#2fb344);border-radius:99px;transition:width .3s ease}
.dskt-todo-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;font-size:12px}
.dskt-todo-list li{display:flex;gap:7px;align-items:flex-start;color:var(--dsw-alias-label-secondary,#666);line-height:1.45}
.dskt-todo-list li[data-status="in_progress"]{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:550}
.dskt-todo-list li[data-status="completed"]{text-decoration:line-through;opacity:.6}
.dskt-todo-mark{flex:none;width:14px;text-align:center;color:var(--dsw-alias-label-tertiary,#999);font-size:11px;line-height:1.55}
.dskt-todo-list li[data-status="in_progress"] .dskt-todo-mark{color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dskt-todo-list button{border:0;background:transparent;padding:0;color:inherit;font:inherit;cursor:pointer;text-align:left;flex:1;min-width:0;overflow-wrap:anywhere}
.dskt-todo-list button:hover{text-decoration:underline}
.dskt-detail{border-top:1px solid var(--dsw-alias-border-l1,#e6e6e6);padding-top:10px;display:flex;flex-direction:column;gap:10px}
.dskt-detail-label{font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary,#8a8a8a);margin-bottom:3px}
.dskt-detail-text{font-size:12.5px;color:var(--dsw-alias-label-secondary,#555);white-space:pre-wrap;overflow-wrap:anywhere;max-height:110px;overflow:auto;background:var(--dsw-alias-bg-layer-2,#f7f7f8);border-radius:8px;padding:8px 10px;line-height:1.55}
.dskt-note-row{display:flex;gap:8px;align-items:flex-start}
.dskt-note{flex:1;min-height:52px;border:1px solid var(--dsw-alias-border-l1,#e2e2e2);border-radius:9px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12.5px;padding:7px 10px;resize:vertical;outline:0;line-height:1.5}
.dskt-note::placeholder{color:var(--dsw-alias-label-tertiary,#a0a0a0)}
.dskt-note:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 3px rgba(77,107,254,.1)}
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
@media (max-width:1080px){.dskt-overview{grid-template-columns:minmax(0,1fr)}}
@media (max-width:900px){.dskt-timeline-layout{grid-template-columns:minmax(0,1fr)}.dskt-quicknav{position:static;max-height:none;flex-direction:row;flex-wrap:wrap;align-items:center}.dskt-quicknav-title{display:none}.dskt-quicknav-group{display:contents}.dskt-quicknav-hours{display:none}.dskt-quicknav-item{width:auto}}
@media (max-width:720px){.dskt-stats{grid-template-columns:minmax(0,1fr)}}
@media (max-width:640px){.dskt-page{padding:16px 14px 36px;gap:14px}.dskt-title{font-size:18px}.dskt-searchwrap{max-width:none}.dskt-dayitems{padding-left:16px}.dskt-node{left:-22px}}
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

    const EMPTY_DATA = { ok: true, generatedAt: 0, tasks: [], scheduled: [], tags: [], stats: null, error: null }

    function createTasksSource() {
      let state = { status: 'idle', data: EMPTY_DATA, error: null, refreshing: false }
      const listeners = new Set()
      let inflight = null

      function setState(patch) {
        state = { ...state, ...patch }
        for (const listener of [...listeners]) listener()
      }

      async function load(force) {
        if (inflight && !force) return inflight
        setState({ status: state.data.tasks.length === 0 ? 'loading' : state.status, refreshing: true, error: null })
        const task = fetchTasks(force === true)
          .then((payload) => {
            setState({ status: 'ready', data: { ...EMPTY_DATA, ...payload }, error: null, refreshing: false })
            return payload
          })
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error)
            setState({ status: state.data.tasks.length === 0 ? 'error' : 'ready', error: message, refreshing: false })
            return state.data
          })
          .finally(() => { if (inflight === task) inflight = null })
        if (!force) inflight = task
        return task
      }

      async function mutate(body) {
        try {
          const payload = await postOp(body)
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

    function TagEditor({ task, onSetTags, tt }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const inputRef = useRef(null)
      useEffect(() => {
        if (editing && inputRef.current) inputRef.current.focus()
      }, [editing])
      const commit = () => {
        const value = draft.trim().replace(/^#/, '')
        setDraft('')
        setEditing(false)
        if (!value) return
        const incoming = value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
        const next = [...task.tags]
        for (const item of incoming) {
          if (!next.some((tag) => tag.toLowerCase() === item.toLowerCase())) next.push(item)
        }
        onSetTags(task.id, next)
      }
      const removeTag = (tag) => {
        onSetTags(task.id, task.tags.filter((item) => item !== tag))
      }
      return h('div', { className: 'dskt-tags' },
        task.tags.map((tag) => h('span', { key: tag, className: 'dskt-tasktag' },
          h('span', { className: 'dskt-tasktag-label' }, `#${tag}`),
          h('button', {
            type: 'button',
            className: 'dskt-chip-x',
            title: tt('tag.remove'),
            onClick: () => removeTag(tag),
          }, '×'))),
        editing
          ? h('span', { className: 'dskt-tag-editor' },
            h('input', {
              className: 'dskt-tag-input',
              ref: inputRef,
              value: draft,
              placeholder: tt('tag.placeholder'),
              'aria-label': tt('tag.add'),
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') { event.preventDefault(); commit() }
                if (event.key === 'Escape') { setDraft(''); setEditing(false) }
              },
              onBlur: commit,
            }))
          : h('button', {
            type: 'button',
            className: 'dskt-tasktag-add',
            title: tt('tag.add'),
            'aria-label': tt('tag.add'),
            onClick: () => setEditing(true),
          }, '+'))
    }

    function TodoBlock({ todo, onOpen, tt }) {
      if (!todo || todo.total === 0) return null
      const pct = Math.round((todo.completed / todo.total) * 100)
      const pending = todo.items.filter((item) => item.status !== 'completed')
      const shown = pending.slice(0, 3)
      return h('div', { className: 'dskt-todo' },
        h('div', { className: 'dskt-todo-head' },
          h('span', null, tt('task.todoTitle', { done: todo.completed, total: todo.total })),
          h('span', null, `${pct}%`)),
        h('div', { className: 'dskt-bar' }, h('span', { style: { width: `${pct}%` } })),
        shown.length > 0 && h('ul', { className: 'dskt-todo-list' },
          shown.map((item, index) => h('li', { key: index, 'data-status': item.status },
            h('span', { className: 'dskt-todo-mark', 'aria-hidden': 'true' }, item.status === 'in_progress' ? '◐' : '○'),
            h('button', {
              type: 'button',
              title: tt('task.open'),
              onClick: () => onOpen(),
            }, item.content)))),
        pending.length > shown.length && h('span', { className: 'dskt-sub' }, tt('task.todoMore', { count: pending.length - shown.length })))
    }

    function TaskCard({ task, onOpen, onSetTags, onSetNote, tt }) {
      const [expanded, setExpanded] = useState(false)
      const [noteDraft, setNoteDraft] = useState(task.note ?? '')
      const [noteState, setNoteState] = useState('idle')
      useEffect(() => { setNoteDraft(task.note ?? '') }, [task.note])
      const meta = STATUS_META[task.status] ?? STATUS_META.blank
      const dirty = (noteDraft ?? '') !== (task.note ?? '')
      const saveNote = async () => {
        setNoteState('saving')
        const ok = await onSetNote(task.id, noteDraft)
        setNoteState(ok ? 'saved' : 'failed')
        if (ok) setTimeout(() => setNoteState('idle'), 1800)
      }

      const titleRow = h('div', { className: 'dskt-task-titlerow' },
        h('span', { className: 'dskt-task-title', onClick: onOpen, title: tt('task.open') },
          task.title || tt('task.noTitle')),
        h(StatusBadge, { status: task.status, live: task.live, tt }))

      const cwdRow = task.cwd
        ? h('div', { className: 'dskt-cwd', title: task.cwd }, h(IconFolder, { size: 12 }), h('span', null, task.cwd))
        : null

      const metrics = h('div', { className: 'dskt-metrics' },
        h('span', { className: 'dskt-metric', 'data-kind': 'total' },
          h('span', { className: 'dskt-metric-label' }, tt('task.tokensLabel')),
          h('b', null, formatTokens(task.usage.total))),
        h('span', { className: 'dskt-metric' },
          h('span', { className: 'dskt-metric-label' }, tt('task.inLabel')),
          h('b', null, formatTokens(task.usage.input))),
        h('span', { className: 'dskt-metric' },
          h('span', { className: 'dskt-metric-label' }, tt('task.outLabel')),
          h('b', null, formatTokens(task.usage.output))),
        h('span', { className: 'dskt-metric', title: `${tt('stat.cacheRead')}: ${formatTokens(task.usage.cacheRead)}` },
          h('span', { className: 'dskt-metric-label' }, tt('task.cacheLabel')),
          h('b', null, formatTokens((task.usage.cacheRead ?? 0) + (task.usage.cacheWrite ?? 0)))),
        task.usage.cacheWrite > 0 && h('span', { className: 'dskt-metric' },
          h('span', { className: 'dskt-metric-label' }, tt('task.cacheWriteLabel')),
          h('b', null, formatTokens(task.usage.cacheWrite))),
        h('span', { className: 'dskt-metric' },
          h('span', { className: 'dskt-metric-label' }, tt('task.callsLabel')),
          h('b', null, String(task.calls))),
        task.turns > 0 && h('span', { className: 'dskt-metric' }, tt('task.turns', { turns: task.turns })),
        h('span', { className: 'dskt-metric' }, tt('task.steps', { steps: task.steps })),
        task.toolCalls > 0 && h('span', { className: 'dskt-metric' }, tt('task.tools', { tools: task.toolCalls })))

      const modelsRow = task.models.length > 0
        ? h('div', { className: 'dskt-models' },
          task.models.slice(0, 4).map((model) => h('span', {
            key: `${model.provider}/${model.model}`,
            className: 'dskt-model',
            title: `${model.provider}/${model.model} · ${formatTokens(model.usage.total)} tokens`,
          },
          h('span', { className: 'dskt-model-name' }, `${model.provider}/${model.model}`),
          h('span', { className: 'dskt-model-stats' },
            `${formatTokens(model.usage.total)} · ${tt('models.calls', { calls: model.calls })}`))))
        : null

      const footerRow = h('div', { className: 'dskt-meta' },
        h('span', null, tt('task.updated', { time: formatTime(task.updatedAt) })),
        h('span', null, tt('task.created', { time: formatTime(task.createdAt) })),
        task.note && h('span', { title: task.note }, `📝 ${task.note.length > 32 ? `${task.note.slice(0, 32)}…` : task.note}`),
        h('button', {
          type: 'button',
          className: 'dskt-toggle',
          onClick: () => setExpanded((value) => !value),
        }, h(IconChevron, { open: expanded }), expanded ? tt('task.collapse') : tt('task.expand')))

      const detail = expanded
        ? h('div', { className: 'dskt-detail' },
          task.prompt && h('div', null,
            h('div', { className: 'dskt-detail-label' }, tt('task.prompt')),
            h('div', { className: 'dskt-detail-text' }, task.prompt)),
          task.lastAnswer && h('div', null,
            h('div', { className: 'dskt-detail-label' }, tt('task.answer')),
            h('div', { className: 'dskt-detail-text' }, task.lastAnswer)),
          h('div', null,
            h('div', { className: 'dskt-detail-label' }, tt('task.note')),
            h('div', { className: 'dskt-note-row' },
              h('textarea', {
                className: 'dskt-note',
                value: noteDraft,
                placeholder: tt('task.notePlaceholder'),
                onChange: (event) => setNoteDraft(event.target.value),
                onBlur: () => { if (dirty) void saveNote() },
              }),
              h('button', {
                type: 'button',
                className: 'dskt-btn dskt-btn-primary',
                disabled: !dirty || noteState === 'saving',
                onClick: () => void saveNote(),
              }, noteState === 'saved' ? tt('task.noteSaved') : tt('task.noteSave')))),
          h('div', { className: 'dskt-meta' },
            h('span', null, `ID: ${task.id}`),
            h('button', { type: 'button', className: 'dskt-btn', onClick: onOpen }, tt('task.open'))))
        : null

      const head = h('div', { className: 'dskt-task-head' },
        h('span', { className: 'dskt-dot', style: { background: meta.color, color: meta.color }, 'data-running': String(task.status === 'running'), 'aria-hidden': 'true' }),
        h('div', { className: 'dskt-task-headmain' },
          titleRow,
          cwdRow),
        h('div', { className: 'dskt-task-actions' },
          h('button', { type: 'button', className: 'dskt-iconbtn', title: tt('task.open'), onClick: onOpen }, h(IconChevron, { size: 14 }))))

      return h('div', { className: 'dskt-task', 'data-task-id': task.id, 'data-status': task.status },
        head,
        metrics,
        h(TagEditor, { task, onSetTags, tt }),
        modelsRow,
        task.error && h('div', { className: 'dskt-error-line' }, `⚠ ${tt('task.error', { message: task.error })}`),
        h(TodoBlock, { todo: task.todo, onOpen, tt }),
        footerRow,
        detail)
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
        target && h('button', { type: 'button', className: 'dskt-btn dskt-btn-ghost', onClick: () => onOpen(target) }, tt('task.open')))
    }

    function StatCard({ label, value, unit, icon, accent, children }) {
      return h('div', { className: 'dskt-stat' },
        accent && h('span', { className: 'dskt-stat-accent', style: { background: accent } }),
        h('div', { className: 'dskt-stat-top' },
          h('span', null, label),
          icon && h('span', { className: 'dskt-stat-icon', 'aria-hidden': 'true' }, icon)),
        h('div', { className: 'dskt-stat-value' }, value, unit ? h('small', null, unit) : null),
        children && h('div', { className: 'dskt-stat-foot' }, children))
    }

    function TimelineView({ tasks, onOpen, onSetTags, onSetNote, tt, now }) {
      // Group by day, then by hour inside the day (newest first).
      const groups = useMemo(() => {
        const byDay = new Map()
        for (const task of tasks) {
          const ts = task.updatedAt ?? task.createdAt ?? 0
          const key = dayKey(ts)
          let day = byDay.get(key)
          if (!day) {
            day = { key, timestamp: ts, dates: [], tasks: [], tokens: 0, hours: new Map() }
            byDay.set(key, day)
          }
          if (ts > day.timestamp) day.timestamp = ts
          const hour = new Date(ts).getHours()
          let bucket = day.hours.get(hour)
          if (!bucket) {
            bucket = { hour, stamp: ts, tasks: [], tokens: 0 }
            day.hours.set(hour, bucket)
          }
          if (ts > bucket.stamp) bucket.stamp = ts
          bucket.tasks.push(task)
          bucket.tokens += task.usage?.total ?? 0
          day.tasks.push(task)
          day.tokens += task.usage?.total ?? 0
        }
        return [...byDay.values()]
          .sort((a, b) => b.timestamp - a.timestamp)
          .map((day) => ({
            ...day,
            hours: [...day.hours.values()]
              .sort((a, b) => b.hour - a.hour)
              .map((bucket) => ({ ...bucket, tasks: bucket.tasks.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)) })),
          }))
      }, [tasks])

      const todayKey = dayKey(now)
      const yesterdayKey = dayKey(now - 86400000)
      const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      const weekdaysZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
      const pad = (n) => String(n).padStart(2, '0')

      const dayEntries = useMemo(() => groups.map((day) => {
        const date = new Date(day.timestamp)
        const dateLabel = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
        const rel = day.key === todayKey ? tt('day.today')
          : day.key === yesterdayKey ? tt('day.yesterday')
            : dateLabel
        const weekdayLabel = day.key === todayKey || day.key === yesterdayKey ? ''
          : (tt('day.today') === '今天' ? weekdaysZh[date.getDay()] : weekdays[date.getDay()])
        return { day, rel, weekdayLabel, dateLabel }
      }), [groups, todayKey, yesterdayKey, tt])

      const railRef = useRef(null)
      const dayRefs = useRef(new Map())
      const [activeDay, setActiveDay] = useState(() => (groups[0]?.key ?? null))
      useEffect(() => {
        setActiveDay((current) => (current && groups.some((g) => g.key === current) ? current : (groups[0]?.key ?? null)))
      }, [groups])

      // Track which day is at the top of the scroll viewport.
      useEffect(() => {
        const root = railRef.current
        if (!root || typeof window === 'undefined') return undefined
        const scroller = root.closest('.dskt-root') ?? root.closest('[data-slot="main"]') ?? window
        let frame = null
        const compute = () => {
          frame = null
          let best = null
          let bestTop = Infinity
          for (const [key, el] of dayRefs.current.entries()) {
            if (!el || typeof el.getBoundingClientRect !== 'function') continue
            const top = el.getBoundingClientRect().top
            if (top <= 120 && Math.abs(top - 120) < bestTop) {
              best = key
              bestTop = Math.abs(top - 120)
            }
          }
          if (best === null && groups.length > 0) best = groups[0].key
          if (best !== null) setActiveDay((current) => (current === best ? current : best))
        }
        const onScroll = () => {
          if (frame !== null) return
          frame = requestAnimationFrame(compute)
        }
        scroller.addEventListener('scroll', onScroll, { passive: true })
        window.addEventListener('resize', onScroll)
        compute()
        return () => {
          scroller.removeEventListener('scroll', onScroll)
          window.removeEventListener('resize', onScroll)
          if (frame !== null) cancelAnimationFrame(frame)
        }
      }, [groups])

      const jumpToDay = (key) => {
        setActiveDay(key)
        const el = dayRefs.current.get(key)
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      const jumpToHour = (key, hour) => {
        setActiveDay(key)
        const el = dayRefs.current.get(key)
        if (!el) return
        const target = el.querySelector?.(`.dskt-hourgroup[data-hour="${hour}"]`)
        if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ behavior: 'smooth', block: 'start' })
        else if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      const jumpTop = () => {
        const root = railRef.current?.closest?.('.dskt-root')
        if (root) root.scrollTo({ top: 0, behavior: 'smooth' })
      }

      const activeGroup = groups.find((g) => g.key === activeDay)

      return h('div', { className: 'dskt-timeline-layout' },
        h('div', { className: 'dskt-timeline' },
          dayEntries.map(({ day, rel, weekdayLabel, dateLabel }) => h('div', {
            key: day.key,
            className: 'dskt-daygroup',
            'data-day': day.key,
            ref: (el) => {
              if (el) dayRefs.current.set(day.key, el)
              else dayRefs.current.delete(day.key)
            },
          },
          h('div', { className: 'dskt-dayhead' },
            h('span', { className: 'dskt-daydot', 'aria-hidden': 'true' }),
            h('span', { className: 'dskt-daytitle' }, rel),
            weekdayLabel && h('span', { className: 'dskt-daydate' }, weekdayLabel),
            h('span', { className: 'dskt-dayline' }),
            h('span', { className: 'dskt-daymeta' },
              `${tt('day.count', { count: day.tasks.length })} · ${tt('day.tokens', { tokens: formatTokens(day.tokens) })}`)),
          h('div', { className: 'dskt-dayitems' },
            day.hours.map((bucket) => h('div', { key: bucket.hour, className: 'dskt-hourgroup', 'data-hour': bucket.hour },
              h('div', { className: 'dskt-hourhead' },
                h('span', { className: 'dskt-hourtime' }, `${pad(bucket.hour)}:00`),
                h('span', { className: 'dskt-hourmeta' },
                  `${tt('day.count', { count: bucket.tasks.length })} · ${tt('day.tokens', { tokens: formatTokens(bucket.tokens) })}`)),
              bucket.tasks.map((task) => {
                const meta = STATUS_META[task.status] ?? STATUS_META.blank
                return h('div', { key: task.id, className: 'dskt-dayitem' },
                  h('span', { className: 'dskt-node', style: { background: meta.color }, 'aria-hidden': 'true' }),
                  h(TaskCard, {
                    task,
                    onOpen: () => onOpen(task.id),
                    onSetTags,
                    onSetNote,
                    tt,
                  }))
              }))))))),
        h('aside', { className: 'dskt-quicknav', ref: railRef, 'aria-label': tt('quicknav.title') },
          h('div', { className: 'dskt-quicknav-title' }, tt('quicknav.title')),
          dayEntries.map(({ day, rel, weekdayLabel }) => h('div', { key: day.key, className: 'dskt-quicknav-group' },
            h('button', {
              type: 'button',
              className: 'dskt-quicknav-item',
              'data-active': String(activeDay === day.key),
              'data-day': day.key,
              title: `${rel}${weekdayLabel ? ` ${weekdayLabel}` : ''}`,
              onClick: () => jumpToDay(day.key),
            },
            h('span', { className: 'dskt-quicknav-label' }, rel === day.key ? day.key : rel),
            h('span', { className: 'dskt-quicknav-count' }, String(day.tasks.length))),
            activeDay === day.key && day.hours.length > 1 && h('div', { className: 'dskt-quicknav-hours' },
              day.hours.map((bucket) => h('button', {
                type: 'button',
                key: bucket.hour,
                className: 'dskt-quicknav-hour',
                title: `${pad(bucket.hour)}:00 · ${tt('day.count', { count: bucket.tasks.length })}`,
                onClick: () => jumpToHour(day.key, bucket.hour),
              }, `${pad(bucket.hour)}:00`))))),
          h('button', {
            type: 'button',
            className: 'dskt-quicknav-item',
            onClick: jumpTop,
          }, h('span', { className: 'dskt-quicknav-label' }, `↑ ${tt('quicknav.top')}`)))
      )
    }

    function Panel({ t, onBack, source }) {
      const tt = makeT(t)
      const state = useSyncExternalStore(source.subscribe, source.getSnapshot)
      const { data, status, error, refreshing } = state
      const [period, setPeriod] = useState('today')
      const [statusFilter, setStatusFilter] = useState('all')
      const [search, setSearch] = useState('')
      const [showScheduled, setShowScheduled] = useState(true)
      const loaded = useRef(false)

      useEffect(() => {
        if (loaded.current) return
        loaded.current = true
        void source.load(false)
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          void source.load(false)
        }, 15000)
        return () => clearInterval(timer)
      }, [source])

      const tasks = data.tasks ?? []
      const now = Date.now()

      const byPeriod = useMemo(
        () => tasks.filter((task) => taskMatchesPeriod(task, period, now)),
        [tasks, period, now],
      )
      // Status counts ignore the status filter itself so clicking one status
      // never zeroes the others.
      const statusCounts = useMemo(() => {
        const counts = {}
        for (const status of TYPE_ORDER) counts[status] = 0
        for (const task of byPeriod) {
          const key = TYPE_ORDER.includes(task.status) ? task.status : 'idle'
          counts[key] = (counts[key] ?? 0) + 1
        }
        return counts
      }, [byPeriod])
      const byStatus = useMemo(
        () => byPeriod.filter((task) => statusFilter === 'all' || task.status === statusFilter),
        [byPeriod, statusFilter],
      )
      const query = search.trim().toLowerCase()
      const visible = useMemo(() => {
        if (!query) return byStatus
        return byStatus.filter((task) => (
          (task.title ?? '').toLowerCase().includes(query)
          || (task.cwd ?? '').toLowerCase().includes(query)
          || task.tags.some((tag) => tag.toLowerCase().includes(query))
          || (task.note ?? '').toLowerCase().includes(query)
          || task.models.some((model) => `${model.provider}/${model.model}`.toLowerCase().includes(query))
        ))
      }, [byStatus, query])

      const scopeStats = useMemo(() => {
        const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        const models = new Map()
        let running = 0
        let todoDone = 0
        let todoTotal = 0
        for (const task of byPeriod) {
          if (task.status === 'running') running += 1
          for (const key of Object.keys(usage)) usage[key] += task.usage[key] ?? 0
          for (const model of task.models) {
            const key = `${model.provider}/${model.model}`
            const entry = models.get(key) ?? { key, calls: 0, total: 0 }
            entry.calls += model.calls
            entry.total += model.usage.total ?? 0
            models.set(key, entry)
          }
          if (task.todo) { todoDone += task.todo.completed; todoTotal += task.todo.total }
        }
        return {
          count: byPeriod.length,
          running,
          usage,
          models: [...models.values()].sort((a, b) => b.total - a.total),
          todoDone,
          todoTotal,
          cacheTotal: usage.cacheRead + usage.cacheWrite,
        }
      }, [byPeriod])

      const onSetTags = useCallback((id, tags) => source.mutate({ op: 'setTags', id, tags }), [source])
      const onSetNote = useCallback((id, note) => source.mutate({ op: 'setNote', id, note }), [source])
      const onOpen = useCallback((id) => {
        if (typeof source.openSession === 'function') source.openSession(id)
      }, [source])

      const scheduled = data.scheduled ?? []
      const periods = ['today', 'week', 'month', 'all']
      const statuses = ['all', 'running', 'idle', 'error', 'cancelled', 'interrupted']
      const totalTasks = tasks.length
      const runningTasks = tasks.filter((task) => task.status === 'running').length
      const cacheRate = scopeStats.usage.total > 0
        ? Math.round((scopeStats.usage.cacheRead / scopeStats.usage.total) * 100)
        : 0

      const emptyMessage = query ? tt('empty.filtered')
        : period === 'today' ? tt('empty.today')
          : (period === 'week' || period === 'month') ? tt('empty.period') : tt('empty.filtered')

      const header = h('div', { className: 'dskt-header' },
        h('div', { className: 'dskt-heading' },
          h('span', { className: 'dskt-logo', 'aria-hidden': 'true' }, h(IconChecklist, { size: 21 })),
          h('div', { className: 'dskt-title-wrap' },
            h('div', { className: 'dskt-title' }, tt('panel.title')),
            h('div', { className: 'dskt-sub' }, totalTasks > 0
              ? tt('panel.subtitle', { total: totalTasks, running: runningTasks })
              : tt('panel.subtitleEmpty')))),
        h('div', { className: 'dskt-head-actions' },
          onBack && h('button', { type: 'button', className: 'dskt-btn', onClick: onBack },
            h(IconArrowBack, { size: 14 }), tt('panel.back')),
          h('button', {
            type: 'button',
            className: 'dskt-btn',
            disabled: refreshing,
            onClick: () => void source.load(true),
          }, h(IconRefresh, { size: 14 }), refreshing ? tt('panel.refreshing') : tt('panel.refresh'))))

      const topModels = scopeStats.models.slice(0, 4)
      const modelMax = topModels.length > 0 ? Math.max(...topModels.map((m) => m.total), 1) : 1
      const statusOrder = ['running', 'idle', 'error', 'interrupted', 'cancelled']
      const statusChips = statusOrder.map((key) => {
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
        h('div', { className: 'dskt-stats' },
          h(StatCard, {
            label: tt('stat.sessions'),
            value: String(scopeStats.count),
            icon: h(IconChecklist, { size: 14 }),
          },
          statusChips,
          scopeStats.todoTotal > 0 && h('span', null, `${tt('stat.todos')} `, h('b', null, `${scopeStats.todoDone}/${scopeStats.todoTotal}`))),
          h(StatCard, {
            label: tt('stat.total'),
            value: formatTokens(scopeStats.usage.total),
            icon: h(IconClock, { size: 14 }),
            accent: 'var(--dsw-alias-brand-primary, #4d6bfe)',
          },
          h('span', null, `${tt('stat.input')} `, h('b', null, formatTokens(scopeStats.usage.input))),
          h('span', null, `${tt('stat.output')} `, h('b', null, formatTokens(scopeStats.usage.output))),
          h('span', { title: `${tt('stat.cacheRead')}: ${formatTokens(scopeStats.usage.cacheRead)}${scopeStats.usage.cacheWrite > 0 ? ` · ${tt('stat.cacheWrite')}: ${formatTokens(scopeStats.usage.cacheWrite)}` : ''}` },
            `${tt('stat.cached')} `, h('b', null, formatTokens(scopeStats.cacheTotal))),
          h('span', null, `${tt('stat.cacheRate')} `, h('b', null, `${cacheRate}%`)))),
        h('div', { className: 'dskt-modelpanel' },
          h('div', { className: 'dskt-modelpanel-head' },
            h('span', { className: 'dskt-stat-top' }, tt('models.title')),
            h('span', { className: 'dskt-modelpanel-count' }, `${scopeStats.models.length}`)),
          topModels.length === 0
            ? h('div', { className: 'dskt-sub' }, tt('models.empty'))
            : h('div', { className: 'dskt-modellist' },
              topModels.map((model) => h('div', { key: model.key, className: 'dskt-modelrow' },
                h('div', { className: 'dskt-modelrow-top' },
                  h('span', { className: 'dskt-modelrow-name', title: model.key },
                    h('span', { className: 'dskt-modelrow-provider' }, `${model.key.split('/')[0]}/`),
                    h('span', { className: 'dskt-modelrow-id' }, model.key.split('/').slice(1).join('/'))),
                  h('span', { className: 'dskt-modelrow-val' },
                    h('b', null, formatTokens(model.total)),
                    h('span', null, ` · ${tt('models.calls', { calls: model.calls })}`))),
                h('div', { className: 'dskt-modelbar' },
                  h('span', { style: { width: `${Math.max(3, Math.round((model.total / modelMax) * 100))}%` } })))))))
      const toolbar = h('div', { className: 'dskt-toolbar' },
        h('div', { className: 'dskt-periods', role: 'tablist' },
          periods.map((key) => h('button', {
            key,
            type: 'button',
            role: 'tab',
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
            onChange: (event) => setSearch(event.target.value),
          })),
        h('select', {
          className: 'dskt-select',
          value: statusFilter,
          onChange: (event) => setStatusFilter(event.target.value),
          'aria-label': tt('status.all'),
        }, statuses.map((key) => h('option', { key, value: key }, tt(`status.${key}`)))))

      const content = visible.length === 0
        ? h('div', { className: 'dskt-empty' },
          h('span', { className: 'dskt-empty-icon', 'aria-hidden': 'true' }, h(IconChecklist, { size: 22 })),
          h('span', null, emptyMessage))
        : h(TimelineView, { tasks: visible, onOpen, onSetTags, onSetNote, tt, now })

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
        h('span', null, data.generatedAt ? `${tt('panel.refresh')} ${formatTime(data.generatedAt)}` : ''),
        data.error && h('span', { className: 'dskt-error-line' }, data.error))

      return h('div', { className: 'dskt-root' },
        h('div', { className: 'dskt-page' },
          header,
          status === 'loading' && tasks.length === 0 && h('div', { className: 'dskt-empty' }, tt('panel.loading')),
          status === 'error' && tasks.length === 0 && h('div', { className: 'dskt-empty' },
            h('span', { className: 'dskt-empty-icon', 'aria-hidden': 'true' }, '⚠'),
            h('span', null, tt('panel.loadError', { message: error ?? 'unknown' })),
            h('button', { type: 'button', className: 'dskt-btn', onClick: () => void source.load(true) }, tt('panel.retry'))),
          statsRow,
          toolbar,
          content,
          scheduledSection,
          footer))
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
