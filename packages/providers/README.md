# @clef/providers

## 能力对照

| 1.x 参考 | 本包取舍与声明 | 阶段和证据 |
| --- | --- | --- |
| `core/session-protocols.mjs`、`core/permissions.mjs` | 保留 Codex app-server 的 thread/resume、turn/interrupt 和 Claude stream-json 的 --resume、interrupt。两端默认完全访问，支持 ask。Codex 可选 read-only，Claude 可选原生 plan。舍弃 1.x 的默认审批与模拟自动审核 | N1，`test/cli.test.ts`、`test/replay.test.ts` |
| `adapters/codex.mjs`、`adapters/claude.mjs`、`core/model-profiles.mjs` | 保留只读登录状态、版本、本地模型目录和配置 ID / 别名。调用方提供独立 HOME、状态目录、缓存 JSON 和配置表。63A 等别名由 `resolveProfile` 解析，传入 model、effort、fast、permissionMode | N1，`test/cli.test.ts`、[引擎发现与探测](../engine/src/provider-env/index.test.ts) |
| `core/session-interactions.mjs`、两端原生帧 | 保留审批、提问、请求关闭、正文、思考块、用量和中断。子代理只观察原生工具调用的起止，不能操控子代理 | N1，`test/fixtures/{codex,claude}.json` 真实回放，`*.synthetic.json` 补充边界。MCP 表单见[引擎真实联验](#引擎真实联验) |
| `core/session-protocols-extra.mjs`、单次 CLI 输出 | agy、OpenCode、dsh 走 ACP，pi 走 RPC。六端单轮调用使用 `exec.run` | N4，[常驻协议](test/resident.test.ts)和[单轮回放](test/routes-exec.test.ts)。agy 原生授权成功和失败分开回放 |
| `core/direct-api.mjs`、`core/store.mjs` | 三种 API 协议支持代理选路及独立直连。执行端匹配由 `driversForProtocol` 提供 | N4，[路由](src/direct/routes.ts)、[直连](test/direct.test.ts)、[引擎派发](../engine/src/provider-env/dispatch.test.ts) |

## N1 录制与回放

Codex 0.177.3 用 Responses，Claude Code 2.1.330 用同一 my-relay 网关的 Messages，模型为 `deepseek-v4.1-flash`。录制程序只读旧配置的 my-relay 项，在临时 HOME、原生状态目录和工作区中运行。凭据经子进程环境交付。写入前只选取解析所需的帧和字段，保留顺序、数值用量、请求编号和指定的测试短句。会话、轮次和消息标识映射为短 ID，路径、思考与错误正文用占位符替换。提交前扫描凭据、路径和邮箱。覆盖范围见[功能矩阵](../../docs/next/feature-matrix.md)。

两端的 `reply` 都包含一次增量和同一块的完整终稿，供引擎派发回放。Codex 的 `resume` 包含旧轮用量回送，`error` 是未知线程的 RPC 错误。Claude 的 `approval` 在 Bash 审批期间中断，`error` 来自续接不存在的会话。重复增量、迟到块、提问、子代理等另用合成样本。自动测试只做离线回放。

## 引擎真实联验

2026-12-12 在临时 HOME、独立状态目录和两个临时 Git 仓库中运行引擎、宿主与 clef stdio 服务。只读提取 my-relay 配置，凭据仅在临时本机转发器内存中用于上游请求。两端使用 DeepSeek，显式选择 ask 验证审批，默认权限设置不变。

| 执行端 | 实际核对 |
| --- | --- |
| Codex 0.177.3 | MCP 工具调用批准后发起三字段表单，工具收到 green、false 和 OK。批准命令后首轮写入 FIRST，原线程续接追加 SECOND。以首轮 ID 分叉得到不同线程，执行 /compact，收到压缩条目与轮次完成通知。 |
| Claude Code 2.1.330 | 两轮 Bash 均通过单次审批，续接沿用会话 ID。以首轮 assistant UUID 分叉，续接后 ID 改变，子会话无工具回答 FIRST。执行握手声明的 /compact，收到压缩边界和成功结果。 |

两端每轮均生成独立工作树 checkpoint。预览的目标提交与主分支 HEAD 一致，确认合并后目标文件内容均为 FIRSTSECOND，登记 PID 残留为 0。只保留白名单筛选的 [MCP 表单请求](test/fixtures/codex.form.json)，[表单往返](../engine/src/decisions/engine.test.ts)及[代理分叉和压缩](../engine/src/session-features/features.test.ts)离线验证。

agy 1.5.26 使用已有原生授权，在隔离 HOME 和空工作目录中分别执行一次 ACP 与一次 exec。[成功帧](test/fixtures/agy.authorized.json)只保留握手能力、替换后的标识、测试短句、结束状态和数值用量。其余文本用占位符代替。无授权场景沿用[失败帧](test/fixtures/agy.json)。

## 执行端发现与健康检查

引擎读取数据目录 `settings.json` 的 `providerPaths[driver]`。指定绝对路径时直接使用该文件。未指定时合并进程 PATH、登录 shell 的 PATH 和常见安装目录（含 nvm、Homebrew、`~/.local/bin`）。登录 shell 最多等待 10 秒，同一 clefd 共用一次读取结果。子进程只接收必要系统变量、解析后的 PATH、执行端状态目录和本次调用的凭据。注入 Codex 密钥时关闭 CLI 的 shell 快照，避免把密钥持久化。

本地握手后发送 `{"type":"provider.health.get","requestId":"h1","driver":"codex","refresh":true}` 可重读登录 PATH。省略 `refresh` 可复用缓存。`provider.health` 返回 requestId、driver、installed、version 和 loggedIn。此兼容查询与六端 `provider.admin` 共用 [inspect](../engine/src/provider-admin/cli.ts)，登录状态为 null 表示未知。

## 接入

引擎以 `providers[driver]` 或 `customProviders[].id` 选择配置。自定义代理也可传唯一名称。派发前将 `model_profile` 解析为配置 ID，显式参数优先。代理保留迁移的 `driver`，未指定时按协议、启用状态和 `defaultDriver` 匹配。自定义路由 `runMode: "direct"` 使用 `direct.run`，CLI 的 `Execution.transport: "exec"` 使用单轮模式。密钥引用来自 `providerKeys[routeId]`。

- `buildDriverLaunch` 产生只含密钥引用的计划。宿主通过 `startDriver` 注入钥匙串解析与启动端口，仅将解析值交给子进程环境。宿主需提供运行 CLI 所需的最小系统环境。
- `initialize` 后等待对应成功响应。Codex 依次发 `initialized`、`openThread`，取得线程 ID 后发 `startTurn`。Claude 由启动参数选择续接，在新会话首次发送时 sessionId 传空串。对 stdin 写入每个 JSON 对象和换行。
- 每轮用 `createParser({ attemptId, turnId, resumeSessionId? })` 创建解析器，按原始顺序传帧。Claude 用调用方的用户消息 UUID 关联轮次，Codex 用原生 turn ID。按 sessionId、turnId、messageId、blockId 和 version 消费，`message.delta` 追加，`message.final` 替换。用量区分最近一次模型调用、会话累计和本轮。
- Decision 初始 revision 为 1，保留原生 requestId 的数字或字符串类型。引擎负责决定、修订、送达和作废，本包不自动答复。

开发依赖由根清单锁定，TypeScript 检查类型，Vitest 单线程回放。
