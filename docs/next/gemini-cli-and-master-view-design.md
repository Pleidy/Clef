# 终端 Gemini CLI 完整接入 & 外部主会话总览设计方案（定稿 v2）

> 状态：已结合 Codex「编排」全部 16 条审查结论修订定稿，按 **方式 A（两步推进）** 实施
> 日期：2026-12-16
> 适用范围：阶段 1 仅涉及 `apps/desktop`（**不升协议**）；阶段 2 涉及 `packages/contracts`、`packages/providers`、`packages/provider-admin`、`packages/integrations`、`packages/engine`、`apps/desktop`、`apps/mobile`（升至 Wire `v22`，兼容 `v21` 手机）

---

## 1. 三层整体定位（全部保留、互不冲突）

1. **Gemini 桌面端（保留现有机制）**：保留 `Settings → Integrations` 中独立的「Gemini 助手（目录授权 + CLI 派发）」区块；阶段 1 先消除无本机原生历史时的主区域空白页；阶段 2 接入终端 Gemini CLI 后移除底部重复的手动 MCP 折叠块。
2. **通用监听服务 Trigger Service（完整保留）**：保持 `triggers/inbox` + 策略审批 + `com.clef.triggers.v1.sock` 通用架构，不绑定单一厂家。
3. **终端 Gemini CLI（阶段 2 新增标准执行端）**：作为标准 `Driver: "gemini"` 接入，包含驱动、检测与快捷安装/更新/登录、MCP 集成、本机历史读取与按版本开放接管。

---

## 2. 阶段 1（立刻实施，不修改 Wire `v21`）：外部主会话编排总览视图

### 2.1 状态机细化（解决 `external-chat.tsx` 仅存翻译文案的问题）

在 `apps/desktop/src/renderer/external-chat.tsx` 中将原 `problem: string` 升级为结构化历史读取状态 `historyState`（区分 `'loading' | 'ready' | 'missing' | 'ambiguous' | 'error' | 'offline'`），按以下矩阵精确渲染：

| 状态 | 主区域展示 | 输入区与操作 |
| :--- | :--- | :--- |
| 首次加载 / 重新检查 | 加载提示（避免闪现总览） | 保持现有等待状态 |
| `ready` 且有消息 | 原生对话流（沿用现有逻辑） | 按占用及能力决定可写/只读 |
| `ready` 且消息为空 | 原生空会话提示 | 沿用现有逻辑 |
| `missing` 且 `rows.length > 0` | **独立「外部编排总览」时间线组件** | **隐藏禁用输入区**，顶部/状态栏保留「重新检查」按钮与右侧子会话面板 |
| `missing` 且 `rows.length === 0` | 普通空状态提示 | 保留「重新检查」 |
| `ambiguous` / 权限失败 / 格式异常 | 明确错误提示，禁止接管 | 禁用输入，保留「重新检查」 |
| `offline` | 离线提示及已有缓存（不判定为 `missing`） | 禁用输入 |

> 注意：重新检查若匹配到原生历史，自动切回原生对话流；若原处于 `ready` 后读取失败，清空过时 live 状态并进入明确错误态而非静默保留错误状态。

### 2.2 独立「外部编排总览」组件设计

在 `apps/desktop/src/renderer/` 新增独立总览组件（如 `external-overview.tsx`），不直接照搬 `RunChildren` 或 `MasterPanel`，但复用现有数据与展示基元：

- **数据源**：`childrenOf(master)` 跨批次汇总并去重子会话，按时间排序展示时间线；大数据量复用现有 `Virtual`。
- **统计条（使用真实执行状态）**：严格按子会话真实执行状态统计「总计 / 运行中 / 待处理（审批/提问）/ 已完成 / 失败 / 已中断」，**不复用会把已确认失败归入完成组的 `attention.ts` 分组逻辑**。
- **单条子会话卡片**：复用 `children.tsx` 的 `Child` / `Line` / `sessionRoute()`、`master-panel.tsx` 的 `Summary`（结果摘要）、以及按需加载的 `useRunFiles()`（`master-run.ts`）；未加载文件变更时显示 `—` 而非 `0`，明确标示为当前轮文件变更数；点击卡片直接跳转到对应子会话详情。
- **保留现有审批与停止能力**：若存在待处理审批卡片或运行中子会话，总览顶部/卡片内清晰可见并可跳转处理。

### 2.3 阶段 1 验证要求

- 补齐 `external-chat` / `external-overview` 状态切换与真实状态统计的单元测试；
- 集中运行 `pnpm check:protocol`（确认 `v21.json` 零变更）、`pnpm check:boundaries`、`pnpm typecheck`、`pnpm lint`、`pnpm test` 全部通过。

---

## 3. 阶段 2（后续实施，Wire `v22`）：终端 Gemini CLI 全套接入

### 3.1 ACP 公共化与版本门控（`packages/providers`）

- **复用真正入口**：将 `packages/providers/src/antigravity/acp.ts` 的常驻 ACP `createSession()` 抽象为公共模块（不基于测试用的 38 行 `acp.ts` 重造），Gemini 独立处理启动参数、版本探测、认证与权限映射。
- **按握手能力开放接管**：
  - 探测握手返回的 `loadSession` 能力：支持 `loadSession` 的新版 Gemini CLI 开放完整跨进程恢复与外部历史接管；
  - 旧版（如 `0.20.0` 返回 `loadSession: false`）允许查看历史与新建对话，禁用历史接管并在 UI 引导一键升级；
  - 审批模式下严禁自动降级到 `stream-json`，恢复失败严禁静默新建会话；恢复时隔离 `session/load` 回放的旧消息，避免污染新一轮回复、用量和文件变更。
- **审批范围收口**：第一阶段 Gemini 仅开放单次允许（`allow_once`）和拒绝（`reject`），禁止默认 `.find()` 选中会放大到整个 MCP 服务的 `allow_always`；审批恢复保留原始 `optionId`。
- **工具事件与变更**：扩展公共 `toolUpdates()`，按 `toolCallId` 关联 `request_permission`、`content[]` 文本与 diff，仅在执行成功后计入 `fileChanges`；逐项验证后再声明 `toolEvents / commandOutput / fileChanges`。
- **防止误入代理端**：公共驱动协议表补 `gemini: []`，桌面与引擎共用兼容判断；升级时检测是否与同名自定义路由冲突；补齐 `providers/src/index.ts`、`exec/commands.ts`、`engine/src/effects.ts`、`models.tsx` 注册表。

### 3.2 检测、快捷安装、更新与认证（`packages/provider-admin`）

- **安装方式（`install.ts`）**：`gemini: { npm: '@google/gemini-cli', homebrew: 'gemini-cli' }`，接入现有 `inspect / plan / start / cancel / update`，未安装时在 Settings → 执行端可一键快捷安装，已安装旧版可一键更新。
- **认证与环境变量（`auth.ts` / `cli.ts` / `host/child.ts`）**：独立实现 Gemini 原生配置目录、环境白名单（含 `GEMINI_API_KEY`、Vertex 变量）与登录流，区分「已配置 / 已授权 / 未知」（不以 OAuth 文件存在等同于授权有效）。
- **模型目录（`catalog.ts`）**：优先读已验证的 ACP 能力或本地配置，**严禁沿用通用 `gemini models` 命令探测**（防止把 `models` 当提示词发请求）。

### 3.3 本机历史读取、占用复核与全链路身份统一

- **双格式解析（`history.ts`）**：新增 `geminiRows()` 同时兼容旧版 JSON（`~/.gemini/tmp/<hash>/chats/session-*.json`）与上游新版 JSONL + `projects.json` + `.project_root`。旧版按 Clef 已知项目目录计算 SHA-256 匹配 `cwd`；无法唯一解析 `cwd` 时标为未解析且仅允许只读（不得拿缓存目录充当工作目录）。使用完整 `sessionId`，识别迁移重复记录并排除子代理历史；严格限定扫描路径隔离 `agy` 的 `antigravity/brain`。
- **占用检测与二次复核**：因 Gemini 历史文件采用 `writeFileSync` 写完即关，不能仅凭 `lsof` 判空闲；无可靠原生锁时结合进程、工作目录、参数及 Clef 内部持有状态判断，无法排除占用一律返回 `writer: 'unknown'` 禁止接管，并在 `provider-admin/index.ts` 启动前做二次复核。
- **统一身份与入口**：同步打通 `native-history.tsx`、`external-history.ts`、`provider-admin/index.ts`、`local-file.ts`、`extensions/phone/external.ts` 的驱动列表与唯一性校验。

### 3.4 MCP 集成解耦（`packages/integrations`）

- `agy` 继续独占 `~/.gemini/skills/clef-orchestration/SKILL.md`；
- `gemini` 第一阶段仅管理 **`~/.gemini/settings.json → mcpServers.clef`**，编排说明复用 MCP Server 内置 `instructions`，杜绝启用/禁用/撤销时互相误删技能文件；
- 同步移除 `integrations.tsx` 中 Gemini 桌面端卡片底部的手动 CLI MCP 折叠块。

### 3.5 Trigger Service 权限边界

- `packages/engine/src/triggers/` 在无法可靠限制 Gemini 写入、命令和有副作用 MCP 工具前，对 `read-only` 派发返回 `permission-unsupported`，不在默认 `allowedProviders` 中盲目开放无审批写权限。

### 3.6 Wire `v22` 升级与 iPhone `v21` 兼容路径

- `PROTOCOL_VERSION = 22`，保留 `v21.json`，新增 `v22.json`；
- `PHONE_MIN_VERSION = 21`、`PHONE_REMOTE_VERSION = 21`；本机协议 `[22, 22]`，手机应用层 `[21, 22]`；
- `extensions/phone/peer.ts` 记录协商版本，对 `v21` 手机隐藏 Gemini 原生接管字段与枚举（避免旧端解析失败），保留子会话查看；
- 阶段 2 跨协议升版后本地服务自动切换为 `com.clef.clefd.v22`（`com.clef.triggers.v1.sock` 不变），需通过完整安装器（`activate.mjs`）发布，确认旧服务退出后再升级 iPhone。
