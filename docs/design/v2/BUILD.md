# Clef 桌面版 v2 接入约定

第 1 组提供设计系统、应用外壳和编排投影。下文的渲染文件均相对于 `apps/desktop/src/renderer/`。工作区中间和右侧沿用部分 2.0.x 页面，第 2–8 组从下表列出的挂载点继续实现。

## 设计系统

`packages/design-tokens/index.ts` 定义浅深色板、状态色、字号、行高、间距、圆角、布局和阴影。用 `pnpm --filter @clef/design-tokens generate` 生成 `tokens.css`。桌面用 `@clef/design-tokens/css` 和 `--clef-*` 变量，主题沿用根元素的 `color-scheme`，文案用 `language.ts` 的 `t(中文, 英文)`。

从 `@clef/desktop-ui` 导入共享组件。基础样式在 `packages/desktop-ui/src/controls.css`，接口在 `controls.tsx`。

| 组件 | 接口 |
| --- | --- |
| `Button`、`Input` | 原生属性。按钮 `tone` 为 default / primary / danger / plain。输入框可传 `leading`、`trailing`。 |
| `Tag`、`StatusDot` | 标签可用 accent / amber / count / unread。状态点 `state` 为 running / waiting / completed / failed / stopped / queued，可传 `label`。 |
| `TreeNode` | `level` 为 master / run / child / agent / standalone。传 `title`、`state`、`selected`，可折叠行传 `expanded` 和 `toggle`。行尾内容用 children。agent 自带只读锁。 |
| `Tabs`、`Table`、`Card` | 标签页用 `items=[{ id, label, count? }]`、`value`、`onChange(id)`。表格和卡片分别使用 table、section 属性。 |
| `CommandCard`、`DiffCard` | 均接收 `title`、`meta`、`open`、`onToggle`。命令输出放在 children，差异传单文件 unified diff 字符串 `patch`。完整审阅和批注沿用 `DiffViewer`。 |
| `ApprovalCard` | 传 `title`、`source`、`meta`、正文 children 和 `actions`，决定和回执仍由调用方处理。 |
| `Composer`、`MessageBlocks`、`Usage`、`SessionManager` | 沿用原有按需加载和数据接口。回复输入框用 `toolbar` 放模型、权限、隔离信息。显示真实权限，默认完全访问。 |

`Shell` 持有左栏、顶栏和 `.shell-page`。标准窗左栏 272、顶栏 56、右栏 304，对话正文最大宽度 720。宽度不超过 1080 时左栏 248、顶栏 48，右栏默认收起，手动打开时覆盖内容。全局实时默认优先给窗格留出宽度。右栏沿用 `panel.css` 中的 `.right-panel` 和 `.panel-body`。

## 路由与挂载点

路由类型见 `apps/desktop/src/ports.ts` 的 `Route`。由 `index.tsx` 的 `navigate(route)` 统一处理历史和页面切换。主进程传入的 `onPanel` 共用这一入口。`shell.tsx` 导出的 `Selection` 含 `master?`、`run?`、`navigate`。会话跳转用 `tree.tsx` 的 `sessionRoute(row)`，派发成功用 `openTask(runId, sessionId)`，通知用 `noticeRoute(item)`。

| panel / 操作 | 参数与路径 |
| --- | --- |
| `master` | `masterSessionId`、可选 `runId`。默认最新可见 Run。`master.tsx` 接收 `master, run, navigate`。当前共用 `HomePanel`，主会话专属右栏可在 `index.tsx` 的 `HomePanel` 分支替换。 |
| `session` | `sessionId` 和 `runId` 区分复用的会话。可传 `attemptId`、`turnId`、`agentId`、`preview` 进行定位或打开合并预览。`Session` 加载详情，`SessionPage` 接收 `SessionProps`、`detail`、`error`、`reload`。`SessionPanel` 接收 `selection`、`row`、`view`、`notices`，变更页由 children 接入。 |
| `home` / `live` | `index.tsx` 的 `SessionList` / `Live`。使用 `model.tree(rows)`、`flags`、`position`、`livePosition`。多窗格传 `pane`，仅可见窗格订阅会话。右栏为 `home-panel.tsx`。 |
| `inbox` / `terminal` | 当前经 `settings.tsx → onboarding.tsx: ShellPage` 挂载 `Inbox` / `TerminalPanel`。收件箱保留 `resultId` 定位、离开期间与已读记录。 |
| `settings` / `phone` / `updates` / `welcome` | `settings.tsx` 的 `Settings` 接收 `route, open, online, counts, service, languageChanged`。首次引导和更新沿用 `ShellPage`。 |
| `tray` | 独立窗口挂载 `onboarding.tsx` 的 `TrayMenu`。 |
| 新建 / 命令 / 搜索 / 文件 | `setCreating(true)` 打开 `NewTask`，`setPalette('')` 打开命令面板，`show({ page: 'search', query, searchSession })` 或 `show({ page: 'files', row })` 打开 `Workspace`。保留原生 dialog 的焦点、Esc 和快捷键处理。 |

## 数据与订阅

- `packages/contracts/src/desktop.ts` 和 `stream.ts` 定义协议 v7。快照为 `packages/contracts/test/snapshots/v7.json`。应用协议版本决定本地 socket 与服务标签，桌面和引擎需要同版本。已有 v6 服务保持原样。
- 引擎 `packages/engine/src/projections/index.ts` 在 `overview` 上增量发布 `orchestrationRun` 与 `sessionSummary`。按任务标签 `master_session_id` 或本地委派的 `parentSessionId` 归组，用任务实际 `runId` 分 Run。独立会话没有主会话标识。
- `OrchestrationRun` 含 `masterSessionId, run, title?, source?, completed, total`。来源可为 Clef、Claude Code、Codex、CLI、Mobile 或 MCP。外部主会话没有本地标题时显示真实 ID。历史记录没有来源时不显示来源标签。
- `SessionSummary` 包含 `run, session, attempt, turnId, masterSessionId?, taskId?, dependsOn?, reused?, agentCount?, permissionMode?` 以及执行、检查、合并和待决状态。行键用 `rowKey(row)`，即序列化的 `[run, session]`。旧 Run 行的 `reused` 标识同一会话已在新 Run 继续。未读数来自相同键的未读通知，审批和提问单独处理，待合并读 `merge === 'ready'`。
- `model.ts` 的 `Overview.tree(rows)` 返回 `{ masters: Map<string, Master>, standalone: SessionRow[] }`。主会话含 `id, title, source, row?, runs`，其中 `row` 是可打开的本地主会话。`TreeRun` 在投影上增加展示序号 `number` 与 `rows`，按新到旧排列。路由和命令用实际 ID。
- `SessionTree` 只为已展开且进入视口的分支调用 `window.clef.showTree(turnIds)`。空数组保留总览，`null` 取消总览与分支。`agents/<turnId>` 返回只读的 `NativeAgent { turnId, agentId, title, state }`，按轮次缓存在 `model.agents`。会话正文仍由 `showSession(id | ids | null)` 管理。窗口隐藏时取消订阅，恢复时续接游标。计时使用 `useVisibleClock`，只对可见的运行中条目启用。

## 文件归属

| 组 | 主要文件与边界 |
| --- | --- |
| 1 | `packages/design-tokens`、`packages/desktop-ui`、编排契约和投影、主进程订阅、`ports.ts`、`index.tsx` 路由、`model.ts`、`shell.*`、`tree.tsx`、`panel.css`。 |
| 2 | `master.tsx` 的主会话内容和专属右栏。 |
| 3 | `session.tsx`、`turn-content.tsx`、`session.css`、`panel.tsx`、`task.tsx` 中的 Reply。变更审阅与第 6 组衔接。 |
| 4 | `index.tsx` 的总览和实时分支、`home-panel.tsx`、`onboarding.tsx` 的 Inbox / AwaySummary。 |
| 5 | `task.tsx` 的新建和派发、`task.css`、命令面板、`workspace.tsx` 和 `files.tsx` 的搜索部分。 |
| 6 | `decision.tsx`、`request.*`、`diff.tsx`、`session.tsx` 的合并预览与确认、`turn-content.tsx` 的 TurnMenu。 |
| 7 | `settings.*`、`providers.tsx`、`models.tsx`、`../extensions/phone/phone-settings.tsx`、`../extensions/phone/RelayForm.tsx`、`integrations.tsx`、`native-history.tsx` 及 `onboarding.tsx` 的引导和更新。 |
| 8 | `index.tsx` 的 Empty / 断线状态、`onboarding.tsx` 的 TrayMenu、`terminal*.tsx`、`files.tsx` 的文件部分、主进程托盘和系统通知。 |

新增扩展按[仓库结构](../../../README.zh-CN.md#仓库结构)添加目录、编写 `manifest.ts`，并在各进程的登记表中各加一行。

各组新增样式和组件优先放在各自页面目录。共享文件按上表中的挂载点合并，保留按需加载、可见范围订阅、原有深链和刷新恢复。
