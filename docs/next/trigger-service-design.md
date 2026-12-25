# Clef 通用本地事件监听服务设计方案（Trigger Service · 定稿 v2）

> 状态：已结合 Codex「编排」审查意见完善，可进入第一阶段实现
> 日期：2026-12-15
> 适用范围：`packages/engine`、`packages/store`、`packages/updater`、`apps/desktop`（**第一阶段不修改 Wire `v21` 协议与 `v21.json` 快照**）

---

## 1. 目标与核心原则

在常驻进程 `clefd` 内新增通用本地事件监听与策略执行服务（Trigger Service），让任何本地来源（Gemini、Claude Code、Codex、脚本、快捷指令等）都能以统一方式触发受控操作：

1. **来源无关**：外部只需往本机 `triggers/inbox/` 原子写入 JSON 请求即可触发，不依赖 MCP 或 Unix Socket 权限。
2. **无固定周期轮询**：复用常驻 `clefd`，基于 macOS `FSEvents`（`fs.watch`）事件唤醒；空闲时无主动扫描，总开关关闭时不持有任何监听句柄。
3. **默认拒绝、硬性边界优先**：外部只声明结构化意图，禁止传任意 shell 命令；硬性安全校验始终优先于用户策略。
4. **不破坏现有 `v21` 协议与 iPhone 连接**：第一阶段采用独立的本地配置与控制通道，不改动 `@clef/contracts` 的 `v21.json` 快照，不强制升版到 `v22`。

---

## 2. 第一阶段范围与取舍

| 能力 | 第一阶段 | 延后至第二阶段 |
| :--- | :--- | :--- |
| 通用文件投递监听、句柄安全校验、SQLite 持久化、原子回执 | 实现 | — |
| `app.install_local`（本地可信签名包安装，强制 `confirm`） | 实现 | — |
| `session.start`（受控子会话派发，强制 `allowedCwds` 与权限边界） | 实现 | — |
| `notify`（桌面通知，带频率限制） | 实现 | — |
| 桌面端配置、待审批卡片/列表、最近触发历史 | 实现 | — |
| `preset.run`（具名本地程序执行） | — | 延后 |
| iPhone 远程审批（随 Wire `v22` 协议与 `[21,22]` 协商接入） | — | 延后 |
| 来源签名凭据 / 复杂规则排序编辑器 | — | 延后 |

---

## 3. 目录结构与文件投递协议

位于 `~/Library/Application Support/Clef/triggers/`，目录权限 `0700`，文件权限 `0600`：

```text
~/Library/Application Support/Clef/triggers/
├── config.json           # Trigger 独立配置（严格 Zod 校验，默认关闭）
├── inbox/                # 外部投递区（原子写入：.<id>.tmp -> <id>.json）
├── outbox/               # Clef 原子写入回执：<id>.result.json（可由 SQLite 重建）
├── staged/               # app.install_local 审批前私有暂存目录（防 TOCTOU）
├── processed/            # 已完成请求归档
├── failed/               # 被拒绝/过期/冲突/失败请求归档
└── install-handover.json # supervisor 与新 writer 之间的安装结果交接文件
```

### 3.1 请求格式（`inbox/<id>.json`）

```json
{
  "version": 1,
  "id": "trg_20261215_001",
  "source": "gemini",
  "createdAt": 1797395000000,
  "ttlSec": 300,
  "action": "app.install_local",
  "payload": {
    "appPath": "/private/tmp/clef-release/Clef.app"
  }
}
```

- `id`：`^[a-zA-Z0-9._-]{8,128}$`，**必须与文件名 `<id>.json` 完全一致**。
- `source`：**仅用于展示和审计**，不作为可信身份或自动放行依据（同一用户下任何进程都可自报 `source`）。
- `ttlSec`：默认 `300`，上限 `3600`。

### 3.2 安全读取（防 TOCTOU）

参考 `packages/engine/src/extensions/phone/activity.ts`：
- 仅处理 `.json` 且非 `.` 开头文件；
- 使用 `fs.open(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)` 打开句柄；
- 通过同一句柄 `fstat()` 校验为常规文件且体积 `<= 64 KB`，再限量读取内容；
- 计算规范化内容摘要 `requestDigest`（SHA-256），写入 SQLite 作为幂等与冲突校验依据。

### 3.3 回执格式（`outbox/<id>.result.json`）

一律通过 `.result.tmp` + `rename` 原子写入，字段包含：`version`, `id`, `action`, `source`, `status`, `decision`, `decidedBy`, `startedAt`, `finishedAt`, `result`, `error`。

`status` 枚举：`pending_approval` | `running` | `succeeded` | `rejected` | `denied` | `expired` | `conflict` | `failed`

---

## 4. 事件唤醒与生命周期（无固定周期轮询）

- **挂载点**：`packages/engine/src/server.ts` 的 `startEngine()` 激活后初始化 `TriggerService`，`drain()` 开始时停止接收新文件，`close()` 时释放 watcher 与定时器。
- **防漏事件机制**：
  1. `fs.watch(inboxDir, { persistent: false })` **仅作为「有变更」信号**，合并去抖（50ms）后统一扫描 `inbox/` 目录，避免依赖 macOS 上可能缺失或重复的文件名事件；
  2. **先建立 watcher，再执行首次补扫**，杜绝启动窗口漏件；
  3. 监听 watcher `error` 事件，异常时自动重建句柄并补扫一次；
  4. 配置保存后通过显式回调通知 `TriggerService` 热启/热停；`enabled === false` 时关闭 watcher。

---

## 5. 统一执行管线与策略配置

### 5.1 独立配置文件（`triggers/config.json`）

由桌面端 Electron 主进程通过具名 IPC（`triggerSettings`）读写，写前与读时均经严格 Zod Schema 校验（读取异常则默认禁用），不开放渲染进程调用通用 `settingsPatch`：

```ts
type TriggerPolicyDecision = 'deny' | 'confirm' | 'auto'

interface TriggerConfig {
  enabled: boolean                              // 默认 false
  actions: {
    'app.install_local': 'deny' | 'confirm'     // 硬性禁止 auto，默认 'confirm'（启用后）
    'session.start': TriggerPolicyDecision      // 默认 'confirm'；设为 'auto' 时仅允许 read-only
    'notify': TriggerPolicyDecision             // 默认 'auto'
  }
  sessionStart: {
    allowedCwds: string[]                       // 必须显式配置，默认 []（空则拒绝所有 session.start）
    allowedProviders: ('codex' | 'claude')[]    // 默认 ['codex']
    allowedModelProfiles?: string[]             // 可选白名单
    maxPermissionMode: 'read-only' | 'full-access' // 默认 'read-only'；full-access 强制 confirm
  }
}
```

### 5.2 统一判定顺序（硬性限制永远优先）

```text
1. 总开关检查（enabled !== true → 不监听）
2. 句柄安全读取 + Schema / 文件名与 ID 一致 / TTL / 去重校验
   - 同 id 同 digest → 幂等返回已有结果
   - 同 id 不同 digest → 写 conflict 回执并移入 failed/
3. Action 硬性前置校验（app 暂存与签名校验 / cwd realpath 归属校验 / notify 限频）
4. 策略匹配（未命中或配置异常一律 deny）
5. 若需 confirm → 写入 pending_approval（带 revision + 审批摘要），推送桌面端等待审批
6. 批准后二次复核（TTL 未过期、配置仍允许、暂存包 CDHash 未变）
7. 执行 Action，持久化状态并原子写入 outbox 回执，归档原文件
```

---

## 6. 三个内置 Action 的具体实现与安全边界

### 6.1 `app.install_local`（复用 `packages/updater` + supervisor 交接）

**核心规则**：
- **绝不在验签失败后降级到 `scripts/activate.mjs`**；跨协议升级直接拒绝（提示走安装器）。
- **审批前私有暂存（防 TOCTOU）**：校验时先把 `appPath` 复制到 `triggers/staged/<id>/Clef.app`，在暂存副本上完成全部校验并生成 `CDHash`、`buildNumber`、`teamId` 摘要，审批卡片展示这些不可变摘要；批准后直接安装暂存副本并在安装前复核 `CDHash`。
- **双模式验签（在 `packages/updater/src/sign.ts` 显式区分）**：
  - 带 `.sig` 发行包：走现有 `verifyPackage()`（`update.pem` + `.sig` + `codesign --verify --deep --strict` + `buildNumber` 递增）。
  - 本地仅签名 `.app`（如 `CLEF_APP_ONLY=1` 构建，无 `.sig`）：仅在显式 `localVerified` 模式下允许，且强制同时满足：
    1. `codesign --verify --deep --strict` 通过，提取 `TeamIdentifier` 与当前运行中 `/Applications/Clef.app` 严格一致，**拒绝 `Signature=adhoc` 或无 Team ID 的包**；
    2. `CFBundleIdentifier === bundleId`、`ClefReleaseSeries === 'r2'`、`buildNumber > current.buildNumber`；
    3. 必须经过人工 `confirm` 审批。
- **解决 writer 退出与排空死锁**：
  - `app.install_local` **不加入 `ledger.track()`，不在 `ledger.serial()` 内等待安装完成**。
  - 批准后，writer 先在 SQLite 写入 `status = 'running'` 与 `{ buildNumber, cdHash }`，向 `com.clef.update.v21.sock` 发送带 `triggerId` 与 `mode: 'signed' | 'localVerified'` 的更新请求。
  - `supervisor` 同步回复 `accepted` 或 `busy`（不再静默忽略），writer 释放锁进入正常排空退出。
  - `supervisor` 执行 `stageUpdate -> drain -> snapshot -> --trial -> promote -> activate`，无论成功、回滚还是拒绝，将结果写入 `triggers/install-handover.json`。
  - 新 writer 启动时读取 `install-handover.json` 对账 `trigger_events`，原子补写 `outbox/<id>.result.json` 并清理 `staged/<id>`。
  - **回滚边界说明**：沿用现有 `packages/updater` 语义——`commit` 前任意阶段失败自动回滚旧版应用与 SQLite 快照；`commit` 后激活失败不自动回滚旧快照。

### 6.2 `session.start`（防越权派发 + 防重放）

- `cwd` 必须通过 `realpath` 归属检查，位于 `sessionStart.allowedCwds` 之内（列表为空时一律拒绝）。
- 校验 `provider` 与可选 `modelProfile` 在白名单内；由引擎构造 `dispatch` 与 `runId`（参考 `packages/engine/src/extensions/phone/tasks.ts`）。
- 权限边界：`auto` 策略**强制限制为 `read-only`**；请求读写/完整权限时即使策略为 `auto` 也强制降级为 `confirm`（或当 `maxPermissionMode === 'read-only'` 时直接 `deny`）。
- `masterSessionId / masterTitle / masterCwd / masterSource` 仅作 UI 展示关联，不替代父子任务授权。
- **幂等防重放**：使用确定性 `operationId = "trigger:" + id`，复用 `ledger.lookup()`；崩溃恢复时先查 `ledger.lookup(operationId)`，已受理则回填结果而不重复创建会话。

### 6.3 `notify`

- 纯文本 `{ title, body }` 通知，带长度上限与滑动窗口限频（如每分钟最多 10 条），不产生本地副作用，推送到桌面端通知栏。

---

## 7. 持久化、独立审批与通信通道

### 7.1 SQLite 持久化（`packages/store`）

在 `packages/store/src/schema.ts` 新增向后兼容表，并在 `packages/store/src/worker.ts` 与 `packages/store/src/index.ts` 同步暴露读写端口：

```sql
CREATE TABLE IF NOT EXISTS trigger_events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  status TEXT NOT NULL,
  decision TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  summary_json TEXT,
  payload_json TEXT NOT NULL,
  result_json TEXT,
  decided_by TEXT,
  decided_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS trigger_events_status ON trigger_events(status, updated_at);
```

- **并发审批原子性**：`UPDATE trigger_events SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ? AND status = 'pending_approval' AND revision = ?`，仅首个有效决定生效，重复操作返回当前状态。
- **启动恢复**：`clefd` 启动时扫描 `pending_approval`（超时转 `expired` 并写回执）与 `running`（`app.install_local` 对账 `install-handover.json` / 当前运行 `buildNumber`；`session.start` 对账 `ledger.lookup("trigger:" + id)`；无法确认者标为 `failed`，禁止盲目重放）。

### 7.2 独立本地控制通道（不碰 Wire `v21`）

桌面入口为「设置 → 集成 → 事件监听」。

- 不复用 `packages/engine/src/decisions/`（避免污染 session/turn 状态机），也不改动 `packages/contracts/test/snapshots/v21.json`。
- `TriggerService` 在数据目录监听独立的本机控制 socket `com.clef.triggers.v1.sock`（权限 `0600`，仅桌面端主进程连接），提供 5 个极简本地 JSON-line 操作：
  1. `config.get` / `config.set`（热更新配置并启停 watcher）
  2. `events.list`（查询待审批与最近触发记录）
  3. `events.decide`（提交 `approve` / `reject`，带 `triggerId + revision`）
  4. `events.subscribe`（推送新待审批项与 `notify` 通知给桌面端主进程）
- 桌面端 `apps/desktop/src/main` 封装具名 IPC 暴露给渲染进程；`apps/desktop/src/renderer` 在 Settings 新增「事件监听 / Triggers」区块，并在顶部/通知区展示待审批卡片与历史记录。

---

## 8. 测试与验证计划

1. **单元测试（`packages/engine`、`packages/store`、`packages/updater`）**：
   - 文件安全读取：symlink 拒绝、超 64KB 拒绝、文件名与 `id` 不一致拒绝、TTL 过期拒绝；
   - 幂等与冲突：同 `id` 同内容幂等返回、同 `id` 不同内容返回 `conflict`、`session.start` 崩溃恢复不重复派发；
   - 策略与边界：`app.install_local` 禁止 `auto`、`session.start` 空 `allowedCwds` 拒绝、`auto` 强制 `read-only`、`notify` 限频；
   - `updater` 本地验签：`localVerified` 校验 Team ID 一致、拒绝 ad-hoc、拒绝降级、supervisor `accepted/busy` 与 `install-handover.json` 对账；
   - Watcher 健壮性：先监听后补扫、并发多文件、热启停。
2. **协议与全仓检查**：
   - `pnpm check:protocol` 保持通过（不改动 `v21.json`）；
   - `pnpm typecheck`、`pnpm lint`、`pnpm check:boundaries`、`pnpm test` 全部通过。
