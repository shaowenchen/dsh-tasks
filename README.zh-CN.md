# dsh-tasks

[English](./README.md) | 简体中文

在 DeepSeek Harness 侧边栏打开 **Tasks**，按天和小时浏览用户 Prompt 时间线。每个用户 Prompt 轮次就是一项任务。支持搜索、按时间段或状态筛选，以及查看详情。

## 效果

### 插件

所有任务都在一条时间线上。

每次 Prompt 就是一项任务，按天和小时分组，显示状态、Token 和模型用量。可以搜索、按时间段或状态筛选，也可以点开查看详情。

![Tasks 插件面板](docs/images/dsh-tasks-plugin.png)

### 会话

在会话里也能看任务。

切换到 **Tasks** 视图，与对话并排查看当前会话的任务；悬停任务或面板控件可以查看提示说明。

![会话中的 Tasks](docs/images/dsh-tasks-session.png)

![Tasks 提示](docs/images/dsh-tasks-tooltip.png)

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

### 本地开发与升级

本地迭代同样统一走 GitHub 源；使用本地目录的 `link:` / `file:` 安装方式已废弃，本插件不支持：

1. 在本地仓库修改并测试。
2. commit 并 push 到 `github.com/shaowenchen/dsh-tasks`。
3. 执行 `dsh plugin --profile web update dsh-tasks`（或重新执行 `dsh plugin --profile web add github:shaowenchen/dsh-tasks`），安装刚刚推送的提交。
4. 如果 profile 没有热更新，再重启 `dsh web`。

profile 依赖必须写成 `"dsh-tasks": "github:shaowenchen/dsh-tasks"`，`node_modules/dsh-tasks` 必须是从 GitHub 复制安装的实体目录，不是软链。

### 卸载

```sh
dsh plugin --profile web remove dsh-tasks
```

要求：dsh `>=0.3.0-rc.1 <0.5.0`，Node `>=22`（使用内置的 `node:zlib` Zstandard 解码器）。

## 配置

在 DeepSeek Harness Web UI 中打开 **Plugins → Tasks → 配置**（Tasks 行的配置页）。该插件行提供 7 个实时生效的布尔字段（悬浮面板相关字段和 `conversationTasks` 默认开启；`autoApprove` 默认关闭）以及可选的 `dailyDir` 字符串：

| 字段 | 默认值 | 作用 |
|---|---|---|
| `floatingPanel` | `true` | 悬浮任务面板的总开关 |
| `floatingHome` | `true` | 在首页 / 未打开会话的新会话页显示悬浮面板 |
| `floatingConversation` | `true` | 在打开会话时显示悬浮面板 |
| `floatingPlugins` | `true` | 在 Plugins 页面显示悬浮面板 |
| `floatingOther` | `true` | 在其他页面显示悬浮面板（Tasks、Automation tasks、Files 等） |
| `autoApprove` | `false` | 由 Host 自动审批：无需浏览器页面，直接按 **允许一次** 处理待审批请求 |
| `conversationTasks` | `true` | 在会话中显示 Tasks 视图；关闭后隐藏会话中的 Tasks 标签 |
| `dailyDir` | `""` | Record 每日 Markdown 文件目录；留空使用 `$DSH_HOME/tasks-daily`（支持绝对路径、`~/` 路径，或相对 DSH_HOME 的路径） |

修改会立即保存，并在下一次轮询时生效。悬浮面板也可以通过标题栏拖动；位置保存在浏览器的本地存储中。

工具栏不再提供配置按钮；**悬浮面板** 和 **会话 Tasks** 开关在插件配置页中操作；每日 Markdown 记录始终开启。

## 每日工作记录

Host 会为每个本地日历日写入一份 Markdown 工作记录，路径为 `<dailyDir>/YYYY/MM/YYYY-MM-DD.md`。`dailyDir` 默认为 `$DSH_HOME/tasks-daily`，因此默认路径是 `$DSH_HOME/tasks-daily/YYYY/MM/YYYY-MM-DD.md`；`$DSH_TASKS_DAILY_DIR` 的优先级高于配置项和默认值。每天的文件包含概览（任务数、会话数、状态、Tokens 和模型），以及按项目工作目录分组、按时间排序的任务。每项任务记录时间、标题、状态、Prompt、已保存的备注、最近结果、未完成的待办、Tokens 和模型。

- 在请求任务快照的过程中（例如 Tasks 面板或悬浮面板轮询时），当天的文件最多每 30 秒根据任务数据刷新一次。只有内容发生变化时才会写入文件。每日记录始终开启。
- CLI：`dsh-tasks daily [--date YYYY-MM-DD | --all] [--json]`（`--all` 补录所有有任务的日期以及今天）
- HTTP API：`POST /api/dsh.tasks`，body 为 `{ "op": "writeDaily", "date": "YYYY-MM-DD" }`（日期可选，默认为今天）。
- Agent 工具：`task_manage` 的 `writeDaily` 动作接受可选的 `date`。

生成的文件在内容变化时会被替换；如果手动编辑生成的文件，下一次更新时会覆盖这些修改。


### 周期总结

点击 Tasks 工具栏中的 **Insights**，会按当前选中的时间区间、状态和搜索条件生成洞察；工具栏把时间、搜索和状态筛选放在左侧，Insights 操作放在右侧。Host 创建（或复用）一个标题为 `tasks-daily` 并归属到已有工作区（第一个已有工作区）的 DSH 会话，向会话发送包含筛选后的周期概览和对应每日 Markdown 文件的提示词，并打开该会话。`POST /api/dsh.tasks` 支持 `{ "op": "summarizePeriod", "period": "today|week|month|all", "status": "all|running|approval|incomplete|idle|error|cancelled|interrupted", "search": "..." }` 按当前条件洞察，或 `{ "op": "summarizePeriods" }` 一次总结 **今天**、**本周** 和 **本月** 三个周期。首次总结会创建并重命名会话，之后的总结会复用记住的会话 id；如果记住的会话不在任何工作区中，会新建一个已分组的会话。

## 界面

### 概览行

概览行有三个并排面板。面板内的行归属以及 token/调用累计值跟随所选的时段和搜索条件；Models 的速度列直接对当前所有运行中会话的实时速度求和。面板默认选中 **运行中**（也包含等待审批的任务）；切换其他状态只会收窄时间线，不会改变概览。重新选择全部后会显示所有状态。

- **任务**（左）：点击状态标签可按该状态筛选时间线，再次点击则显示所有状态。卡片标题显示当前状态名称，大数字显示该状态的任务数，**总数** 标签固定在最后并显示全部匹配任务；状态下拉框与所选状态保持一致。
- **Tokens**（中）：总计、输入、输出、**Cached**（缓存读 + 缓存写）和缓存占比
- **模型**：模型数量、各模型的 token 用量条和调用次数

标题栏只显示标题，没有名言或副标题。任务数、运行中数量和“每次对话是一个任务”的说明不再显示。

### 每日趋势柱状图

工具栏上方有一张柱状图，按所选时段的时间粒度显示柱子：今天为 24 小时，本周为全部 7 天，本月为当月每个日历日，全部为从最早任务到今天的每一天。纵轴刻度显示当前指标的最大值和中点。可通过分段按钮在 **任务**、**Tokens**、**时长** 和 **调用** 之间切换。与概览一样，图表跟随所选时段和搜索条件，但不受状态筛选影响。时长是每个任务 `updatedAt − createdAt` 的总和（从 Prompt 时间到最后一次记录的活动）。悬停柱子可查看准确日期或小时和全部四项数值；触屏设备点击柱子可打开同样的提示，再次点击或点击图表外区域可关闭。

### 移动端布局

窄屏下 Tasks 主面板会把概览卡片改为纵向排列，图表指标按钮变为占满整行的分段控件，工具栏改成整行布局并让时段标签自动换行，同时压缩时间线、任务卡片、错误/警告横幅、模型行和定时任务区域。会话内 Tasks 视图在手机上收起为单列，同时压缩统计卡片、模型行和时间线；插件配置页和悬浮面板也使用更紧凑的移动端间距、全宽输入框和安全区域边距。触控目标至少约 40×40px，表单输入框使用 16px 字号以避免 iOS 聚焦缩放，长标题/路径/模型名自动换行，图表列在图表容器内部横向滚动，待办选择弹窗在手机上变为全视口且内部可滚动。

### 会话内的 Tasks 视图

每个会话在 Chat 和 Trajectory 视图旁都有一个 **Tasks** 视图，可通过 `conversationTasks` 开关控制；关闭后该标签会自动隐藏。它复用插件主面板的布局与样式——概览卡片、图表、工具栏、筛选和时间轴——但数据限定为当前会话及其子代理后代会话（沿每个任务的 `parentSession` 链）的 Prompt 任务。会话视图默认选中全部时段和运行中状态。内联审批和子代理标题行为与主面板一致。

### 实时任务悬浮面板

紧凑面板默认悬浮在**每个页面**的右下角，可通过标题栏拖动到任意位置（位置保存在浏览器中，并限制在视口内）。当 Session 面板（包含 Environment 区块的面板）可见时，面板默认采用该面板的宽度并对齐其右边缘；否则桌面端宽 260px，窄屏使用更紧凑的 200px 宽度（内边距、字号和审批按钮同步缩小）。它列出状态为 `running` 或 `approval` 的任务，以及存在待回答交互的任务，不受 Tasks 主面板的时段、搜索和状态筛选影响。待审批任务带有同样的内联 **拒绝** / **允许** 按钮，因此无需离开当前页面即可审批。待回答交互（例如 `ask_user_question` 和计划评审）会显示橙色的**待回答**提醒以及 **打开** 按钮（悬停提示“前往会话”），点击后会跳转到对应会话；在回答之前，折叠图标也会显示橙色 `?` 角标。标题旁有两个无文字的勾选框图标：pin 勾选框和自动审批勾选框。pin 默认关闭，状态保存在浏览器本地存储中；未 pin 时，首次进入、刷新页面和切换页面会默认折叠面板，展开的面板会在 10 秒后自动最小化；pin 住后则保持展开。自动审批勾选框对应插件配置 `autoApprove`，默认关闭；开启后由 Host 在服务端自动按 **允许一次** 处理待审批请求，不依赖任何浏览器页面，并让悬浮框自动显示和展开（即使当前页面禁用了悬浮框）；关闭后恢复按配置显示。鼠标悬停或聚焦任一勾选框时会显示行为说明。收起面板后，它会变成右下角的一个胶囊图标按钮，在任务图标旁显示正在运行的任务数量，并右对齐到展开面板的右边缘；点击该图标可重新展开面板，查看任务列表和审批按钮，也可以拖动胶囊移动悬浮位置（与展开面板共享保存的位置）。从最小化图标展开时，面板始终会被限制回可见视口内。面板通过 Portal 渲染在全屏右侧面板之上，确保审批按钮可点击。面板在有活动任务时每秒轮询，否则每 5 秒轮询一次。插件行配置提供总开关（`floatingPanel`）和按页面的可见性开关：`floatingHome`（首页 / 未打开会话）、`floatingConversation`（已打开会话）、`floatingPlugins`（插件页面）和 `floatingOther`（Tasks、Automation tasks、Files 等其他页面）。这些开关默认全部开启。

### 时间线

当有任务正在运行时，面板每秒检查一次更新；空闲时每 5 秒检查一次，并在页面隐藏或面板不在视口内时暂停，重新显示后会追平进度。后台更新会保留屏幕上最后一次成功获取的时间线，包括已展开的详情和正在进行的编辑。

吸顶的日期标题（今天 / 昨天 / 日期）和小时标签会显示任务数及 token 总量。在“今天”中，小时标签显示 `HH:00`；在“本周”“本月”和“全部”中会带上日期，例如 `12-22 14:00`（跨年时再带上年份）。小时标签内联显示在时间线标记右侧，不会覆盖纵向轨道。轨道、小时标记、任务圆点和日期圆点共享同一条中心线。轨道使用柔和的渐变；当前小时使用带光晕的实心品牌色标记，更早的小时使用空心标记。

任务按 Prompt 时间戳（`latestUserPromptAt`）排序，最新的在前；时间相同时按任务 id（`<sessionId>:<userMessageSeq>`）排序。后台活动、token 变化和状态变化不会改变任务顺序；日期和小时分组使用相同的 Prompt 时间戳，因此 1 秒或 5 秒刷新时列表不会跳动。

当一次成功轮询改变了概览统计行中的任务总数或 token 总数时，对应数字旁会短暂出现 `+`/`−` 差值徽标（增加为绿色，减少为红色）。徽标约 1.8 秒后淡出；其他统计（包括标题栏和任务卡片）不会播放动画。Token 数值使用 K/M/B 紧凑单位，悬停标题中显示带逗号的精确值。首次加载、数值未变化或轮询失败时不显示差值。在 `prefers-reduced-motion` 下，徽标仍短暂出现，但不播放动画。

工具栏：

- 时段标签：**今天**（今天产生 Prompt）/ **本周**（从周一起）/ **本月**（从 1 号起）/ **全部**；按 Prompt 时间戳筛选
- 搜索：标题、工作目录、模型
- 状态筛选：默认 **运行中** / 全部 / 待继续 / 已完成 / 出错 / 已中断 / 已取消

### 任务卡片

- 状态圆点和状态徽标
- 工作目录（文件夹图标）
- 任务最新的用户 Prompt 摘录（最多两行 / 120 个字符；完整文本在 tooltip 中）
- token 标签：总计 / 输入 / 输出 / **Cached**（缓存读 + 缓存写，缓存读明细见 tooltip）/ 非零时的缓存写 / 调用次数
- 轮次、步骤数、工具调用次数
- 模型标签：`provider/model`、token 用量、调用次数以及（可用时）输出速度；运行中显示实时速度，样本生成前或任务结束后回退到历史平均速度
- 失败任务的错误横幅
- 回复触及输出 token 上限，且自动继续仍未完成时，任务卡片会显示警告横幅，并提示手动发送 `continue`
- 更新 / 创建时间
- 右侧箭头打开该任务所属会话；卡片没有展开控件

### 定时任务

底部显示 dsh Schedule 任务（active / paused / ended）、规则表达式和下次执行时间，点击可跳转到目标会话。区域折叠按钮显示 **收起** / **展开**（悬停提示“收起定时任务” / “展开定时任务”）。

## 数据模型

- **任务**：每个用户 `user/message` Prompt 对应一个任务。从该 Prompt 起，直到下一个 Prompt 之前的全部事件（包括自动继续的轮次）都属于该任务。id 为 `<sessionId>:<userMessageSeq>`；例如会话 `session-abc` 中 seq 为 `42` 的用户消息对应 `session-abc:42`。
- **子代理会话**：子代理/侧边会话产生的 Prompt 任务会作为独立任务展示，标记为子代理，并关联 `parentSession`；它们不会合并到父任务的计数中。对于子代理，委托的 `agent-message` Prompt 也被视为 Prompt 事件。
- **标题**：存在会话标题时使用会话标题；一个会话有多个 Prompt 任务时附加 `· #N`；否则使用 Prompt 的第一行。payload 还包含 `promptFull`（完整 Prompt 文本）供卡片 tooltip 使用；`prompt` 仍是简短摘要。
- **状态**：根据任务自身的轮次和最新轮次的实时状态推导：
  - `todo`：用户或其他插件手动添加的待办；完成后状态变为 `idle`，但保留 `type: "todo"`
  - `running`：会话的 Agent 正在运行，或最新轮次仍在一个活跃会话中打开
  - `approval`：最新轮次已打开，且存在 `approval/asked` 事件而没有配对的 `approval/decided`
  - `incomplete`：任务最后一次轮次以 `max-tokens` 结束（回复触及输出 token 上限）；Host 会先调用 DSH 压缩（若可用）压缩会话，再为同一任务自动发送 `continue`，最多连续 5 次；若仍未完成则卡片显示警告并提示手动发送 `continue`
  - `idle`：任务最后一次轮次正常完成
  - `error`：任务最后一次轮次因错误或被 pre-step 拒绝结束
  - `cancelled`：任务最后一次轮次被中止
  - `interrupted`：任务有一个没有活跃 Agent 的打开轮次，或被后续 Prompt 取代
- **重启续跑**：Host 在每个非子代理会话 `turn/start` 时持久化运行标记，正常 `turn/end` 时清除；轮次被中断或 Agent 被释放时保留标记。下次启动后，dsh-tasks 会检查会话日志，对仍未归档且最新轮次仍处于 open/interrupted 的会话发送继续执行的 Prompt；当前进程中已在运行的会话以及已完成会话的过期标记会被跳过。升级后的首次启动（尚无标记基线）还会把最近 24 小时内中断的会话纳入候选，以接续升级前已经在运行的任务。

- **内联审批**：如果会话存在实时待审批请求，对应任务卡片会显示工具名和 **拒绝** / **允许** 按钮。在这里即可直接处理 Host 侧挂起的审批，无需打开会话；会话中的审批输入区会反映同一决定。
- **Prompt 时间**：即 `user/message` 的时间。列表、按天/小时分组和时段筛选都使用该时间戳；会话最新的 Prompt 任务承载其当前的实时/运行状态。
- **Tokens**：汇总任务 Prompt 到下一个 Prompt 区间内的 `assistant/message` provider `usage` 记录（输入 / 输出 / 缓存读 / 缓存写 / 总计）。“Cached”是缓存读 + 缓存写。
- **模型**：任务 Prompt 区间内使用的每个活跃 `provider/model` 路由，都带有各自的累计 token 用量和所选时段/搜索下的调用次数。模型按 `assistant/message` 归属，因此任务内切换 provider 时，每条路由都会保留自己的统计。不做旧版过滤：日志中发现的所有 provider 路由都会展示，包括 `kmd`、`ai-kas`、`codeplan/deepseek/*` 等历史别名。Models 面板的速度列不同：对每个模型，直接汇总所有当前运行中会话的实时速度（求和，而不是求平均），排除已停止或已结束的会话；没有运行中会话的实时样本时不显示速度。顶部 Models 面板只显示 token 总量和实时速度；调用次数仍保留在任务卡片的模型标签里。Token 和调用次数仍为累计值。任务卡片的模型标签优先使用任务的实时速度，否则回退到历史平均速度 `sum(output tokens) / sum(generation seconds)`。生成时间取 `assistant/message` stream 中第一条和最后一条带时间戳记录的跨度（推理、文本和工具调用生成，不含工具执行）。历史会话日志不会被修改。

### 手动待办与插件集成

手动待办保存在 `dsh_tasks_plugin` 存储域的 `todos` 表中，在 Tasks 时间线里以 `type: "todo"` 展示。未完成待办的状态为 `todo`；标记完成后状态变为 `idle`，同时保留待办类型。卡片提供文字按钮用于完成/重新打开和删除；如果待办带有 `sessionId`，还提供打开会话按钮。

要把待办交给某个工作空间处理，点击卡片上的 **发送**（悬停提示“发送到会话”）。先选择工作空间目录，再选择该工作空间下的未归档会话，或选择 **新建**（悬停提示“新建会话”，两步都支持搜索）。选择已有会话时，Host 会把待办标题和说明作为排队中的 Prompt 发送到该会话；选择 **新建** 时，Host 会在所选目录创建会话，以待办标题命名并发送同样的 Prompt。归档会话由 Host 过滤，不会出现在列表中。投递成功后删除待办，并停留在当前页面（不跳转）。

其他插件可以通过以下任入口添加待办：

- **Host 服务**：`ctx.inject(['dshTasks'], (scope) => scope.dshTasks.addTodo({ title: '待办标题' }))`；同时提供 `listTodos()`、`updateTodo(id, patch)`、`deleteTodo(id)`、`assignTodo(id, { workspaceId?, sessionId? })`。只有 `title` 必填；`note`、`cwd`、`sessionId`、`source` 都是可选元数据（只有需要关联会话时才传 `sessionId`）。`assignTodo` 在 Prompt 被接受后删除待办。
- **Client 服务**：浏览器插件可同样注入 `dshTasks`，其 `addTodo`/`listTodos`/`updateTodo`/`deleteTodo`/`assignTodo` 会调用 `/api/dsh.tasks`。
- **HTTP API**：`POST /api/dsh.tasks` 使用 `{ "op": "addTodo", "title": "待办标题" }`（可选 `note`、`cwd`、`sessionId`、`source`，或传 `todo` 对象），以及 `listTodos`、`updateTodo`、`deleteTodo`、`assignTodo`（`{ "op": "assignTodo", "todoId", "workspaceId"? | "sessionId"? }`）。
- **Agent 工具**：`task_manage` 的 `addTodo`、`listTodos`、`updateTodo`、`deleteTodo`、`assignTodo` 动作。

调用方可在运行时用 `scope.dshTasks.describe()`（或 `POST /api/dsh.tasks` 传 `{ "op": "describe" }`）查看接口说明；插件详情页会展示本 README，Agent 则直接从 `task_manage` 的 schema 看到动作说明。

## Agent 工具

Host 会注册面向模型的 `task_manage` 工具。note 操作仍可通过该工具和 HTTP API 使用；Tasks UI 不展示或编辑 note。

```
action: list | note | refresh | writeDaily | addTodo | listTodos | updateTodo | deleteTodo | assignTodo
  list      可选：period week|month|all、status、limit
  note:     id、note
  refresh:  强制重新扫描会话日志
  writeDaily: 可选 date YYYY-MM-DD
  addTodo:   title，可选 note、cwd、sessionId、source、done
  listTodos: 读取手动待办
  updateTodo: todoId，可选 title、note、cwd、sessionId、source、done
  deleteTodo: todoId
  assignTodo: todoId，可选 workspaceId（在该目录新建会话）或 sessionId（已有会话）；投递成功后删除待办
```

## CLI（离线）

包内提供 `dsh-tasks` 命令，无需启动 Web 服务即可读取相同的会话日志和 note 存储。CLI 仍保留 `current` 时段名：

```sh
dsh-tasks list --period current|week|month|all [--status s] [--json]
dsh-tasks show <session-id>:<user-message-seq>
dsh-tasks stats --period month --json
dsh-tasks note <session-id>:<user-message-seq> "follow up"
dsh-tasks daily [--date YYYY-MM-DD] [--json]
```

数据目录为 `$DSH_HOME`（默认 `~/.dsh`）；可用 `$DSH_TASKS_SESSIONS` 覆盖会话目录、用 `$DSH_TASKS_STORE` 覆盖备注存储、用 `$DSH_TASKS_DAILY_DIR` 覆盖每日记录根目录。

## HTTP API

Host 在 `/api` 通道上注册一个需要认证的精确 Fetch 路由：

- `GET /api/dsh.tasks`（加 `?refresh=1` 强制重新扫描）—— 返回 `{ ok, generatedAt, tasks, scheduled, workspaces, config, stats, error }`；每个 workspace 条目包含 `workspaceId`、`title`、`directory` 和未归档的 `sessions`
- `POST /api/dsh.tasks` —— body 为 `{ op: "setNote", id, note }`、`{ op: "refresh" }`、`{ op: "writeDaily", date? }`、`{ op: "addTodo", title, note?, cwd?, sessionId?, source?, done? }`、`{ op: "listTodos" }`、`{ op: "updateTodo", todoId, patch }`、`{ op: "deleteTodo", todoId }`、`{ op: "assignTodo", todoId, workspaceId? | sessionId? }`、`{ op: "summarizePeriod", period, status?, search? }`、`{ op: "summarizePeriods" }` 或 `{ op: "setConfig", key, value }`；setNote 返回刷新后的 payload 并附带 `updated`，writeDaily 返回 `{ ok, daily: { date, path, tasks, written } }`，setConfig 返回 `{ ok, config }`

Notes 保存在 `dsh_tasks_plugin` 存储域（`$DSH_HOME/storages/dsh_tasks_plugin.json`）中，按会话 id 存储，因此同一会话内的所有 Prompt 任务共享同一条 note；如果存在旧版元数据字段，会保持原样不动。

## 文件

| 路径 | 作用 |
|---|---|
| `lib/index.js` | Host 插件：Prompt 任务折叠、存储域、`/api/dsh.tasks`、`task_manage` 工具 |
| `lib/client.js` | 浏览器端：侧边栏入口 + Tasks 主面板（`window.__ModuleLoader__` factory） |
| `lib/core.js` | Host 与 CLI 共用的纯折叠/读取辅助函数 |
| `lib/daily.js` | 每日工作记录的 Markdown 生成器和年/月/日文件写入器 |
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
