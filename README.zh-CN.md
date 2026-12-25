# dsh-tasks

[English](./README.md) | 简体中文

在 DeepSeek Harness 侧边栏打开 **Tasks**，按天和小时浏览用户 Prompt 时间线。每个用户 Prompt 轮次就是一项任务。支持搜索、按时间段或状态筛选，以及查看详情。

## 安装

从 GitHub 安装最新版本（默认 `master` 分支）；无需 npm registry 或 npm 账号：

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks
```

`dsh plugin` 会把包安装到 profile 的 `node_modules`，并自动把 `dsh-tasks` 加入 profile 的 `dsh.profile.bundles`（包内声明了 `dsh.bundle.patch`）。无需额外配置；安装后重启 `dsh web`。

如需固定到某个 commit，在末尾加上 `#<commit>`：

```sh
dsh plugin --profile web add github:shaowenchen/dsh-tasks#85b3205
```

未来的版本也可以选择通过 tarball 路径或 URL 安装：`dsh plugin --profile web add <tarball path or URL>`。

### 升级

```sh
dsh plugin --profile web update dsh-tasks
# 或者重新执行安装命令：
dsh plugin --profile web add github:shaowenchen/dsh-tasks
```

`dsh plugin --profile web update dsh-tasks` 会按安装时的来源刷新 GitHub 安装的包。固定到某个 commit 的安装（`#<commit>`）会停留在该 commit，直到再次执行 `add`。

### 卸载

```sh
dsh plugin --profile web remove dsh-tasks
```

要求：dsh `>=0.3.0-rc.1 <0.4.0`，Node `>=22`（使用内置的 `node:zlib` Zstandard 解码器）。

## 配置

在 DeepSeek Harness Web UI 中打开 **Plugins → Tasks → 配置**（Tasks 行的配置页）。该插件行提供 5 个实时生效的布尔字段，默认全部开启：

| 字段 | 默认值 | 作用 |
|---|---|---|
| `floatingPanel` | `true` | 悬浮任务面板的总开关 |
| `floatingHome` | `true` | 在首页 / 未打开会话的新会话页显示悬浮面板 |
| `floatingConversation` | `true` | 在打开会话时显示悬浮面板 |
| `floatingPlugins` | `true` | 在 Plugins 页面显示悬浮面板 |
| `floatingOther` | `true` | 在其他页面显示悬浮面板（Tasks、Automation tasks、Files 等） |

修改会立即保存，并在下一次轮询时生效。悬浮面板也可以通过标题栏拖动；位置保存在浏览器的本地存储中。

## 界面

### 概览行

概览行有三个并排面板。面板内的行归属以及 token/调用累计值跟随所选的时段和搜索条件；Models 的速度列直接对当前所有运行中会话的实时速度求和。面板默认选中 **运行中**（也包含等待审批的任务）；切换其他状态只会收窄时间线，不会改变概览。重新选择全部后会显示所有状态。

- **任务**（左）：点击状态标签可显示对应数量的任务，再次点击则显示所有状态。状态下拉框与所选状态保持一致。
- **Tokens**（中）：总计、输入、输出、**Cached**（缓存读 + 缓存写）和缓存占比
- **模型**：模型数量、各模型的 token 用量条和调用次数

标题栏只显示标题，没有名言或副标题。任务数、运行中数量和“每次对话是一个任务”的说明不再显示。

### 实时任务悬浮面板

紧凑面板默认悬浮在**每个页面**的右下角，可通过标题栏拖动到任意位置（位置保存在浏览器中，并限制在视口内）。它只列出状态为 `running` 或 `approval` 的任务，不受 Tasks 主面板的时段、搜索和状态筛选影响。待审批任务带有同样的内联 **拒绝** / **允许** 按钮，因此无需离开当前页面即可审批；面板始终展开，保证这些按钮始终可用（窄屏下会变宽并使用接近整个视口的高度），并且通过 Portal 渲染在全屏右侧面板之上，确保审批按钮可点击。面板在有活动任务时每秒轮询，否则每 5 秒轮询一次。插件行配置提供总开关（`floatingPanel`）和按页面的可见性开关：`floatingHome`（首页 / 未打开会话）、`floatingConversation`（已打开会话）、`floatingPlugins`（插件页面）和 `floatingOther`（Tasks、Automation tasks、Files 等其他页面）。这些开关默认全部开启。

### 时间线

当有任务正在运行时，面板每秒检查一次更新；空闲时每 5 秒检查一次，并在页面隐藏或面板不在视口内时暂停，重新显示后会追平进度。后台更新会保留屏幕上最后一次成功获取的时间线，包括已展开的详情和正在进行的编辑。

吸顶的日期标题（今天 / 昨天 / 日期）和小时标签会显示任务数及 token 总量。在“今天”中，小时标签显示 `HH:00`；在“本周”“本月”和“全部”中会带上日期，例如 `12-22 14:00`（跨年时再带上年份）。小时标签内联显示在时间线标记右侧，不会覆盖纵向轨道。轨道、小时标记、任务圆点和日期圆点共享同一条中心线。轨道使用柔和的渐变；当前小时使用带光晕的实心品牌色标记，更早的小时使用空心标记。

任务按 Prompt 时间戳（`latestUserPromptAt`）排序，最新的在前；时间相同时按任务 id（`<sessionId>:<userMessageSeq>`）排序。后台活动、token 变化和状态变化不会改变任务顺序；日期和小时分组使用相同的 Prompt 时间戳，因此 1 秒或 5 秒刷新时列表不会跳动。

当一次成功轮询改变了概览统计行中的任务总数或 token 总数时，对应数字旁会短暂出现 `+`/`−` 差值徽标（增加为绿色，减少为红色）。徽标约 1.8 秒后淡出；其他统计（包括标题栏和任务卡片）不会播放动画。Token 数值使用 K/M/B 紧凑单位，悬停标题中显示带逗号的精确值。首次加载、数值未变化或轮询失败时不显示差值。在 `prefers-reduced-motion` 下，徽标仍短暂出现，但不播放动画。

工具栏：

- 时段标签：**今天**（今天产生 Prompt）/ **本周**（从周一起）/ **本月**（从 1 号起）/ **全部**；按 Prompt 时间戳筛选
- 搜索：标题、工作目录、模型
- 状态筛选：默认 **运行中** / 全部 / 已完成 / 出错 / 已中断 / 已取消

### 任务卡片

- 状态圆点和状态徽标
- 工作目录（文件夹图标）
- 任务最新的用户 Prompt 摘录（最多两行 / 120 个字符；完整文本在 tooltip 中）
- token 标签：总计 / 输入 / 输出 / **Cached**（缓存读 + 缓存写，缓存读明细见 tooltip）/ 非零时的缓存写 / 调用次数
- 轮次、步骤数、工具调用次数
- 模型标签：`provider/model`、token 用量、调用次数以及（可用时）输出速度；运行中显示实时速度，样本生成前或任务结束后回退到历史平均速度
- 失败任务的错误横幅
- 更新 / 创建时间
- 右侧箭头打开该任务所属会话；卡片没有展开控件

### 定时任务

底部显示 dsh Schedule 任务（active / paused / ended）、规则表达式和下次执行时间，点击可跳转到目标会话。

## 数据模型

- **任务**：每个用户 `user/message` Prompt 对应一个任务。从该 Prompt 起，直到下一个 Prompt 之前的全部事件（包括自动继续的轮次）都属于该任务。id 为 `<sessionId>:<userMessageSeq>`；例如会话 `session-abc` 中 seq 为 `42` 的用户消息对应 `session-abc:42`。
- **子代理会话**：子代理/侧边会话产生的 Prompt 任务会作为独立任务展示，标记为子代理，并关联 `parentSession`；它们不会合并到父任务的计数中。对于子代理，委托的 `agent-message` Prompt 也被视为 Prompt 事件。
- **标题**：存在会话标题时使用会话标题；一个会话有多个 Prompt 任务时附加 `· #N`；否则使用 Prompt 的第一行。payload 还包含 `promptFull`（完整 Prompt 文本）供卡片 tooltip 使用；`prompt` 仍是简短摘要。
- **状态**：根据任务自身的轮次和最新轮次的实时状态推导：
  - `running`：会话的 Agent 正在运行，或最新轮次仍在一个活跃会话中打开
  - `approval`：最新轮次已打开，且存在 `approval/asked` 事件而没有配对的 `approval/decided`
  - `idle`：任务最后一次轮次正常完成
  - `error`：任务最后一次轮次因错误结束
  - `cancelled`：任务最后一次轮次被中止
  - `interrupted`：任务有一个没有活跃 Agent 的打开轮次，或被后续 Prompt 取代
- **内联审批**：如果会话存在实时待审批请求，对应任务卡片会显示工具名和 **拒绝** / **允许** 按钮。在这里即可直接处理 Host 侧挂起的审批，无需打开会话；会话中的审批输入区会反映同一决定。
- **Prompt 时间**：即 `user/message` 的时间。列表、按天/小时分组和时段筛选都使用该时间戳；会话最新的 Prompt 任务承载其当前的实时/运行状态。
- **Tokens**：汇总任务 Prompt 到下一个 Prompt 区间内的 `assistant/message` provider `usage` 记录（输入 / 输出 / 缓存读 / 缓存写 / 总计）。“Cached”是缓存读 + 缓存写。
- **模型**：任务 Prompt 区间内使用的每个活跃 `provider/model` 路由，都带有各自的累计 token 用量和所选时段/搜索下的调用次数。模型按 `assistant/message` 归属，因此任务内切换 provider 时，每条路由都会保留自己的统计。不做旧版过滤：日志中发现的所有 provider 路由都会展示，包括 `kmd`、`ai-kas`、`codeplan/deepseek/*` 等历史别名。Models 面板的速度列不同：对每个模型，直接汇总所有当前运行中会话的实时速度（求和，而不是求平均），排除已停止或已结束的会话；没有运行中会话的实时样本时不显示速度。顶部 Models 面板只显示 token 总量和实时速度；调用次数仍保留在任务卡片的模型标签里。Token 和调用次数仍为累计值。任务卡片的模型标签优先使用任务的实时速度，否则回退到历史平均速度 `sum(output tokens) / sum(generation seconds)`。生成时间取 `assistant/message` stream 中第一条和最后一条带时间戳记录的跨度（推理、文本和工具调用生成，不含工具执行）。历史会话日志不会被修改。

## Agent 工具

Host 会注册面向模型的 `task_manage` 工具。note 操作仍可通过该工具和 HTTP API 使用；Tasks UI 不展示或编辑 note。

```
action: list | note | refresh
  list      可选：period week|month|all、status、limit
  note:     id、note
  refresh:  强制重新扫描会话日志
```

## CLI（离线）

包内提供 `dsh-tasks` 命令，无需启动 Web 服务即可读取相同的会话日志和 note 存储。CLI 仍保留 `current` 时段名：

```sh
dsh-tasks list --period current|week|month|all [--status s] [--json]
dsh-tasks show <session-id>:<user-message-seq>
dsh-tasks stats --period month --json
dsh-tasks note <session-id>:<user-message-seq> "follow up"
```

数据目录为 `$DSH_HOME`（默认 `~/.dsh`）；可用 `$DSH_TASKS_SESSIONS` 和 `$DSH_TASKS_STORE` 覆盖。

## HTTP API

Host 在 `/api` 通道上注册一个需要认证的精确 Fetch 路由：

- `GET /api/dsh.tasks`（加 `?refresh=1` 强制重新扫描）—— 返回 `{ ok, generatedAt, tasks, scheduled, config, stats, error }`
- `POST /api/dsh.tasks` —— body 为 `{ op: "setNote", id, note }` 或 `{ op: "refresh" }`；返回刷新后的 payload，并附带 `updated`

Notes 保存在 `dsh_tasks_plugin` 存储域（`$DSH_HOME/storages/dsh_tasks_plugin.json`）中，按会话 id 存储，因此同一会话内的所有 Prompt 任务共享同一条 note；如果存在旧版元数据字段，会保持原样不动。

## 文件

| 路径 | 作用 |
|---|---|
| `lib/index.js` | Host 插件：Prompt 任务折叠、存储域、`/api/dsh.tasks`、`task_manage` 工具 |
| `lib/client.js` | 浏览器端：侧边栏入口 + Tasks 主面板（`window.__ModuleLoader__` factory） |
| `lib/core.js` | Host 与 CLI 共用的纯折叠/读取辅助函数 |
| `bin/dsh-tasks.js` | 独立 CLI |
| `cordis.patch.yml` | 插入 Host 行的 Bundle patch |
| `locale/{zh,en}.json` | 插件管理器标题和描述 |
| `icon.svg` | 插件图标 |

## 开发

```sh
npm install     # 仅开发依赖：client 测试使用的 react、react-dom、jsdom
npm test        # core + host + client (jsdom) + install (dsh plugin) 测试套件
```

## License

MIT —— 见 [LICENSE](./LICENSE)。
