# Clef 功能矩阵

当前版本范围包括局域网 HTTPS 网页控制、手机 control 写操作和应用内签名更新。新聊天使用稳定项目与配置标识。手机可派发、回退、转项目和批量确认已有合并预览，同仓目标变化后重新审阅。Antigravity 外部主会话在桌面与手机只读，接管限 Codex 和 Claude Code。重连按轮次重建附件句柄。安装排空与激活回滚、同版本构建发现的实现范围见[协议](protocol.md)。真机、公证和长稳验收另计。

当前开发系列是 `1.0.0 r2`（Wire v17）。[纠偏构建验收](remediation-1.0.0/acceptance/implementation.md)按真实操作路径和证据分类。以下各轮统计保留原版本口径，旧的整页派发入口和仅限 App 配对的结论不再作为新系列目标。

基于 1.x 提交 `57ce295` 的只读盘点，N1 补充了 Codex 和 Claude 的隔离实测。1.x 来源路径相对历史提交的仓库根目录，阶段表示验收目标。**保留**指保留用户能完成的事情，**舍弃**指明确移除的行为或实现。验证列给出可复现的检查。

**Wire v4 总集成**共 64 行，已达成 64 行，部分达成 0 行。F 编号按各能力表的行序编排。执行端与协议录制对照表仅补充证据，不重复计数。按每行列明的取舍和检查判定，服务接口可由隔离 Wire 测试证明，涉及用户操作的桌面行还要求入口已接通。已达成只覆盖所列场景。真机、真实公网部署、生产签名安装和两小时性能基线另行验收。

执行端按 [ProviderCapabilities](../../packages/contracts/src/provider.ts) 发布当前可用的一条路由。下表中的功能名是候选 `features`，须以所选驱动版本、模型、握手和实际协议证据为准。未报告的能力不展示、不模拟。模型、强度、命令等值域由对应数组提供。引擎、客户端、系统功能直接列[契约](protocol.md)或负责模块，不冒充驱动能力。

发布包的[会话总览](../design/release/overview.png)、[会话详情](../design/release/session.png)、[设置](../design/release/settings.png)与[现场对照](compare-1x.md)另附。下表阶段截图与录制作为开发时的历史证据保留。

## 1. my-relay + DeepSeek 的证据边界

N1 用临时 HOME、CLI 状态目录和工作区，通过 my-relay 调用 `deepseek-v4.1-flash`。Codex 使用 Responses，Claude 在同一网关使用 Messages，均未使用官方账号。[录制与回放说明](../../packages/providers/README.md)记录了字段取舍。N4 在相同隔离条件下分别录制常驻 CLI 与直连 API。下列帧数只计白名单保留的入站帧，权限请求来自真实 CLI 对接临时本地模拟服务。[1.x 历史证据](../../packages/providers/test/fixtures/native-protocol/README.md)单独标注。

| 执行端和目标阶段 | my-relay + DeepSeek 隔离覆盖 | 可复核证据与未覆盖项 | 集成状态与证据 |
| --- | --- | --- | --- |
| Codex app-server · N1 | [0.177.3，45 帧](../../packages/providers/test/fixtures/codex.json)。初始化、首轮、增量和终稿、用量、命令审批请求与拒绝后的关闭、中断、跨进程 thread/resume、未知线程的 RPC 错误。另实测派发到收件箱一次 | N1 未录批准、模型侧失败、插话、分叉、压缩和历史读取。后续联验见 F19、F44。[1.x 首轮与多轮](../../packages/providers/test/fixtures/native-protocol/codex-0.173.0-my-relay.json)和[分叉与压缩](../../packages/providers/test/fixtures/native-protocol/codex-0.173.0-c-features.json)只覆盖旧版。 | 已达成所列回放 · [录制回放](../../packages/providers/test/replay.test.ts) |
| Claude Code stream-json · N1 | [2.1.330，22 帧](../../packages/providers/test/fixtures/claude.json)。初始化、首轮、文本增量、assistant 与 result、用量、Bash 审批请求、中断及取消请求、跨进程 --resume、会话不存在的失败结果 | 通过 my-relay 提交 3 轮，另一次无提示的续接报错。未录批准或拒绝答复、插话、多个 UUID 合并确认、模型侧错误。后续审批、分叉与压缩联验见 F44。[旧录制](../../packages/providers/test/fixtures/native-protocol/claude-2.1.330.json)来自其他通道。 | 已达成所列回放 · [录制回放](../../packages/providers/test/replay.test.ts) |
| OpenCode ACP · N4 | **已实测**。[1.19.6，7 帧](../../packages/providers/test/fixtures/opencode.json)。Responses 首轮、模型确认、取消、关闭后续接 | [同版本 1.x 录制](../../packages/providers/test/fixtures/native-protocol/opencode-1.19.6-my-relay.json)补充用量与压缩。当前握手没有 effort 和上下文上限。 | 已达成所列回放 · [常驻协议](../../packages/providers/test/resident.test.ts) |
| Antigravity / agy ACP · N4 | 原生登录，未使用 my-relay。1.5.26 在临时 HOME 用已有授权完成 ACP 与 exec 各一轮。[成功实录](../../packages/providers/test/fixtures/agy.authorized.json)各保留 4 帧，包括正文和用量 | [未登录实录](../../packages/providers/test/fixtures/agy.json)保留握手与认证错误 -32000。[合成帧](../../packages/providers/test/fixtures/agy.synthetic.json)补充图片结构、取消、权限、分叉和续接。 | 已达成所列回放 · [常驻协议](../../packages/providers/test/resident.test.ts)、[单轮](../../packages/providers/test/routes-exec.test.ts) |
| pi RPC · N4 | **已实测**。[1.10.0，17 帧](../../packages/providers/test/fixtures/pi.json)。Responses 首轮、增量、终稿、统计、克隆、跨进程续接与取消 | 模型仅报告文本输入。abort 在 agent_start 后触发并观察到 aborted。插话与压缩未用真实模型执行。 | 已达成所列回放 · [常驻协议](../../packages/providers/test/resident.test.ts) |
| dsh ACP · N4 | **已实测**。[0.2.2-rc.5，7 帧](../../packages/providers/test/fixtures/dsh.json)。ACP 自报 0.0.1。Responses 首轮、上下文用量、取消和关闭后续接 | 通过独立 headless 凭据引用配置，关闭会话日志上传。未验证官方 TUI 身份和上传服务。 | 已达成所列回放 · [常驻协议](../../packages/providers/test/resident.test.ts) |
| 直接 API 与其他代理组合 · N4 | **已实测**。[三种 SSE，9 帧](../../packages/providers/test/fixtures/direct.json)。各一次真实请求，均收到文本、结束帧和用量，分别为 50、49、48 个 token | [11 组代理](../../packages/providers/test/fixtures/routes.json)用真实 CLI 和本地模拟服务核对路径、模型、鉴权和流式参数。其余组合的公网对话未核实。取消和历史用离线测试覆盖。 | 已达成所列回放 · [路由与单轮](../../packages/providers/test/routes-exec.test.ts)、[直连](../../packages/providers/test/direct.test.ts) |

另有部分隔离的补充材料。OpenCode 的 `*-real-home.json`、`*-high-profile.json` 以及 Codex 的 `*-p1-my-relay.json`、`*-p3-*.json`、`*-p45-my-relay.json` 记录插件、权限、跨端委派、思考摘要和图片展示等场景。历史记录使用真实 HOME，不能算本轮全隔离验证。新录制须使用临时 HOME 和项目目录，按字段白名单去掉凭据、路径与私有文本，人工审核后离线回放。通用文本回复只能证明该次请求收到文字。

## 2. 六个驱动和路由

共同入口为 `adapters/index.mjs`、`core/session-runtime.mjs`。同一执行端的常驻协议、单轮执行和代理路由可能声明不同能力。以下阶段只覆盖本行主路径，额外路由、集成与额度见后表。

| 能力和 1.x 来源 | 取舍 | 声明或负责模块 | 验证方式 | 阶段 | 集成状态与证据 |
| --- | --- | --- | --- | --- | --- |
| Codex · `adapters/codex.mjs`、`core/session-protocols.mjs` | 保留 | codex / app-server，`steer`、`interrupt`、`resume`、`approval`、`commandOutput` | 回放 thread、turn 和 item，核对线程与轮次 ID，审批只送达原命令 | N1 | **F01 已达成** · [录制回放](../../packages/providers/test/replay.test.ts)、[决策](../../packages/engine/src/decisions/engine.test.ts) |
| Claude Code · `adapters/claude.mjs`、`core/session-protocols.mjs` | 保留 | claude / stream-json，`steer`、`interrupt`、`approval`、streaming | 回放流式块、工具控制和多个 UUID 同次确认，分别核实中断续接 | N1 | **F02 已达成** · [录制回放](../../packages/providers/test/replay.test.ts)、[决策](../../packages/engine/src/decisions/engine.test.ts) |
| Antigravity · `adapters/antigravity.mjs`、`core/session-protocols-extra.mjs` | 保留 | [agy / ACP](../../packages/providers/src/antigravity/acp.ts)，按握手和命令更新声明 resume、fork、imageInput | 已授权的会话创建、提示、正文、用量和结束帧，以及未登录认证失败均使用实录 | N4 | **F03 已达成** · [成功实录](../../packages/providers/test/fixtures/agy.authorized.json)、[常驻协议](../../packages/providers/test/resident.test.ts)。未登录时提示在终端运行 agy 完成登录。 |
| OpenCode · `adapters/opencode.mjs`、`core/session-protocols-extra.mjs` | 保留 | [opencode / ACP](../../packages/providers/src/opencode/index.ts)，models、efforts、approval、compact | [回放](../../packages/providers/test/resident.test.ts)核对配置选择回包、插件选项变化、缺少 effort、压缩和权限拒绝 | N4 已验证 | **F04 已达成** · [常驻协议](../../packages/providers/test/resident.test.ts)、[派发](../../packages/engine/src/provider-env/dispatch.test.ts) |
| pi · `adapters/pi.mjs`、`adapters/pi/clef-guard.ts`、`core/session-protocols-extra.mjs` | 保留 | [pi / RPC](../../packages/providers/src/pi/index.ts)，steer、interrupt、compact、fork、contextUsage | [回放](../../packages/providers/test/resident.test.ts)核对模型输入、abort、clone、统计、显式审批扩展和 agent_settled 结算边界 | N4 已验证 | **F05 已达成** · [常驻协议](../../packages/providers/test/resident.test.ts) |
| dsh · `adapters/dsh.mjs`、`core/session-protocols-extra.mjs` | 保留 | [dsh / ACP](../../packages/providers/src/dsh/index.ts)，authStatus、resume、approval | [回放](../../packages/providers/test/resident.test.ts)核对 headless 配置、真实取消、日志开关和[权限请求](../../packages/providers/test/fixtures/approvals.json)。TUI 登录状态保持未知 | N4 已验证 | **F06 已达成** · [常驻协议](../../packages/providers/test/resident.test.ts) |
| 单轮结构化执行 · `core/worker-exec.mjs`、`core/launch-context.mjs` | 保留 | [exec](../../packages/providers/src/exec/index.ts) 独立声明 streaming、参数和信号中断，无 steer | [六端录制](../../packages/providers/test/fixtures/exec.json)与[回放](../../packages/providers/test/routes-exec.test.ts)分别检查结构化失败、退出码、结果、用量、取消和续接 | N4 | **F07 已达成** · [agy 单轮实录](../../packages/providers/test/fixtures/agy.authorized.json)、[路由与单轮](../../packages/providers/test/routes-exec.test.ts)。实测退出码 0，返回 OK、输入 9225 和输出 32 个 token。 |
| 原生初始化失败时仅在送达前允许切换 · `core/session-host.mjs`、`core/session-runtime.mjs` | 保留送达边界 | OperationProgress、Effect | 断在已发未确认处，核对进程和执行端后仍不明的显示待核对 | N1 | **F08 已达成** · [引擎与宿主联验](../../packages/engine/src/lifecycle/idle.test.ts)。初始化失败切到同权限 exec，只写一次提示。写入后、启动确认前退出进入待核对，不重发。 |
| 代理驱动、别名和默认驱动 · `core/provider-selection.mjs`、`core/dispatch-targets.mjs`、`adapters/index.mjs` | 保留 | [proxy 路由](../../packages/providers/src/direct/routes.ts)，driver + protocol | [组合测试](../../packages/providers/test/routes-exec.test.ts)核对 11 个支持和 7 个不支持的组合、重名、ID 优先、禁用项、默认驱动和凭据交付 | N4 已验证 | **F09 已达成** · [路由与单轮](../../packages/providers/test/routes-exec.test.ts)、[派发](../../packages/engine/src/provider-env/dispatch.test.ts) |
| 直接 API、历史、流式与取消 · `core/direct-api.mjs` | 保留 | [direct](../../packages/providers/src/direct/index.ts)，protocol、streaming、usage、interrupt | [三种 SSE](../../packages/providers/test/direct.test.ts)逐字节拆分、终稿覆盖、异常断流、取消、历史和用量。历史由调用方保存，不提供 CLI 工具 | N4 已验证 | **F10 已达成** · [直连](../../packages/providers/test/direct.test.ts)、[派发](../../packages/engine/src/provider-env/dispatch.test.ts) |

1.x 的 `customProtocols` 来自上面六个 adapter 的 descriptor。它给出需要验证的候选范围，无法单独证明已连通。

| ApiProtocol | N4 代理驱动验证 | N4 直接 API 验证 | 集成状态与证据 |
| --- | --- | --- | --- |
| `openai-responses` | [4/4 通过](../../packages/providers/test/fixtures/routes.json)，codex、opencode、pi、dsh | [Responses 通过](../../packages/providers/test/fixtures/direct.json)，response.completed | 已达成所列回放 · [路由与单轮](../../packages/providers/test/routes-exec.test.ts)、[直连](../../packages/providers/test/direct.test.ts) |
| `openai-chat` | [3/3 通过](../../packages/providers/test/fixtures/routes.json)，opencode、pi、dsh | [Chat Completions 通过](../../packages/providers/test/fixtures/direct.json)，finish_reason、后置用量、[DONE] | 已达成所列回放 · [路由与单轮](../../packages/providers/test/routes-exec.test.ts)、[直连](../../packages/providers/test/direct.test.ts) |
| `anthropic` | [4/4 通过](../../packages/providers/test/fixtures/routes.json)，claude、opencode、pi、dsh | [Messages 通过](../../packages/providers/test/fixtures/direct.json)，合并 message_start 和 message_delta 用量，message_stop 结束 | 已达成所列回放 · [路由与单轮](../../packages/providers/test/routes-exec.test.ts)、[直连](../../packages/providers/test/direct.test.ts) |

以上 N4 状态覆盖 providers 包。[隔离错误录制](../../packages/providers/test/fixtures/errors.json)包含 OpenCode 和 dsh 的无效续接，以及 pi 的模型选择失败。引擎通过 [包入口](../../packages/providers/src/index.ts) 使用 `buildDriverLaunch`、`startDriver`，将逐帧输入交给各驱动的 `createSession`，或使用 `exec.run`、`direct.run`。配置目录由宿主隔离，密钥只在启动或请求时解析。[引擎集成测试](../../packages/engine/src/provider-env/dispatch.test.ts)覆盖模型别名、代理 ACP、单轮 stdin 与退出、多轮直连历史和用量。桌面路由选择仍待接线。

## 3. 配置、能力差异和接入

| 能力和 1.x 来源 | 取舍 | 声明或负责模块 | 验证方式 | 阶段 | 集成状态与证据 |
| --- | --- | --- | --- | --- | --- |
| CLI 发现、登录 shell、可执行路径和版本 · `core/shell.mjs`、`core/cli-install.mjs`、`core/cli-auth.mjs` | 保留 | [provider-env](../../packages/engine/src/provider-env/index.ts)、`provider.health.get` | 临时 HOME 下两端实测版本和未登录状态。测试覆盖指定路径、缓存刷新、超时、缺失、已登录及环境白名单。旧版本兼容和登录失效未核实 | N1、N4 | **F11 已达成** · [发现](../../packages/engine/src/provider-env/index.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |
| OAuth、沿用环境、本机网关授权 · `core/native-profile.mjs`、`core/local-gateway-grant.mjs` | 保留 | [认证](../../packages/provider-admin/src/auth.ts)、login、inspect | [管理测试](../../packages/provider-admin/test/admin.test.ts)隔离 OAuth、指定环境与本机网关授权，校验监听路径、权限与密钥隔离。[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)区分已配置、登录与推理未知。浏览器登录未实测 | N4 管理端已实现，隔离验证 | **F12 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |
| 启用、安装、更新、取消和复检 · `core/provider-install.mjs`、`monitor/app.js` | 保留 | [安装器](../../packages/provider-admin/src/install.ts)、configure、plan、start、job、cancel | [管理测试](../../packages/provider-admin/test/admin.test.ts)模拟安装、更新、失败、取消与复检，[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)核对停用、启用和授权。未改本机安装 | N4 管理端已实现，隔离验证 | **F13 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |
| 模型目录、别名配置、默认档、思考强度和快速模式 · `core/models.mjs`、`core/model-profiles.mjs`、`core/store.mjs` | 保留 | [目录](../../packages/provider-admin/src/catalog.ts)、catalog、Execution | [管理测试](../../packages/provider-admin/test/admin.test.ts)核对模型默认值、思考强度、fast 下发与缺失时隐藏。命名档、默认档解析与续接已与主会话归组、续接一起验证 | N4 管理端已实现，隔离验证 | **F14 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[工具](../../packages/mcp/test/tools.test.ts)、[派发](../../packages/engine/src/provider-env/dispatch.test.ts) |
| 服务商模板、模型与连通性检查 · `core/store-base.mjs`、`core/provider-test.mjs`、`monitor/app.js` | 保留配置，舍弃探测时发模型提示 | [模板与目录](../../packages/provider-admin/src/catalog.ts)、list、check | [管理测试](../../packages/provider-admin/test/admin.test.ts)和[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)对模拟端点仅 GET 模型目录，验证鉴权、模型存在与未知推理状态，零模型提示 | N4 管理端已实现，隔离验证 | **F15 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |
| HTTP 代理、系统网络、可选出口检查 · `core/provider-network.mjs`、`core/proxy-guard.mjs` | 保留，限制仅显式开启 | [网络](../../packages/provider-admin/src/network.ts)、network、exit | [管理测试](../../packages/provider-admin/test/admin.test.ts)通过隔离 HTTP 代理对照 CLI 变量和直接 API 路径，覆盖系统、直连、显式出口地区及默认零检查 | N4 管理端已实现，隔离验证 | **F16 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[派发](../../packages/engine/src/provider-env/dispatch.test.ts) |
| 代理凭据配置和子进程交付 · `core/store.mjs`、`core/launch-context.mjs` | 舍弃明文保存和通用继承 | [路由引用](../../packages/engine/src/provider-admin/settings.ts)、credential、startProvider | [管理测试](../../packages/provider-admin/test/admin.test.ts)和[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)用模拟钥匙串及标记检查参数、配置、Wire 和目录错误，密钥只在对应子进程或授权请求解析 | N4 管理端已实现，隔离验证 | **F17 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[派发](../../packages/engine/src/provider-env/dispatch.test.ts) |
| 权限档、只读、子任务约束 · `core/permissions.mjs`、`core/delegation-permissions.mjs`、`core/policy.mjs` | 保留用户选择，舍弃默认询问和代答 | permissionModes、Execution、Decision | 缺省用可用的完全访问模式，显式限制仅能收窄，原生提问照常上报 | N1 | **F18 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[编排](../../packages/orchestrator/test/orchestrator.test.ts) |
| 命令、文件、MCP 权限请求，提问和表单 · `core/session-interactions.mjs`、`core/exec-permission-hook.mjs` | 保留 | `approval`、`sessionApproval`、`question`、`form` | 逐项核对 scope 和字段，拒绝与纠偏回到原请求，无支持时不代填 | N1、N4 | **F19 已达成** · Codex 真实 MCP 工具发起[表单](../../packages/providers/test/fixtures/codex.form.json)，经 clef stdio 的 agent_wait、agent_view 和 agent_reply 返回选项、文本与布尔值 false，工具逐项核对通过。[离线往返](../../packages/engine/src/decisions/engine.test.ts)检查请求编号、内容和已送达状态。 |
| 原生历史、会话占用与接管 · `core/native-sessions.mjs`、`core/codex-lock.mjs`、`core/session-terminal.mjs`、`core/provider-terminal.mjs` | 保留按能力查看和接管，舍弃旧数据导入 | [原生历史](../../packages/provider-admin/src/history.ts)、history、detail、takeover | [管理测试](../../packages/provider-admin/test/admin.test.ts)只读 SQLite、JSONL 和 TUI 占用，[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)并发接管仅一个写者，模拟宿主在原目录 thread/resume | N4 管理端已实现，隔离验证 | **F20 已达成** · [管理](../../packages/provider-admin/test/admin.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |
| 用量、缓存、上下文和额度重置 · `core/usage.mjs`、`core/usage-math.mjs`、`core/quota.mjs`、`core/quota-events.mjs`、`core/stop-cause.mjs` | 保留 | [用量](../../packages/usage/src/index.ts)、usage、Turn.usage | [对账测试](../../packages/usage/test/usage.test.ts)覆盖累计回放、缓存、上下文、重试与子任务、未知值、估算和账单、额度重置及登录失效。[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)重启后复核来源与用量 | N4 管理端已实现，隔离验证 | **F21 已达成** · [用量](../../packages/usage/test/usage.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |
| MCP、技能接入、Claude 状态栏和 pi 扩展 · `core/integrations.mjs`、`mods/clef-watch/hooks/register.tsx`、`adapters/pi/clef-mcp.ts` | 保留 | [集成](../../packages/integrations/src/index.ts)、preview、apply、undo | [临时 HOME 测试](../../packages/integrations/test/integrations.test.ts)逐端启停、备份、冲突、撤销、主子角色和 pi 注册。[Wire 测试](../../packages/engine/src/provider-admin/admin.test.ts)验证 MCP 工具发现和状态计数，未改真实 CLI 配置 | N4 管理端已实现，隔离验证 | **F22 已达成** · [集成](../../packages/integrations/test/integrations.test.ts)、[管理接口](../../packages/engine/src/provider-admin/admin.test.ts) |

## 4. 引擎、CLI 和 MCP

| 能力和 1.x 来源 | 取舍 | 声明或负责模块 | 验证方式 | 阶段 | 集成状态与证据 |
| --- | --- | --- | --- | --- | --- |
| 需求归组、主会话来源、结案与重开 · `core/runs.mjs`、`core/master-identity.mjs`、`core/store.mjs` | 保留 | Run、Task、Session、Turn | 同会话跨两次需求，按轮次归组，重开不改历史 | N1 | **F23 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[桌面状态](../../apps/desktop/tests/sessions.test.ts) |
| 单次、批次、交叉审查、嵌套与依赖 · `core/runner.mjs`、`core/dispatch-tree.mjs` | 保留 | dispatch、Task.dependsOn、Attempt.parentAttemptId | 17 同根并发计数及依赖次序正确，审查完成可同时检查失败 | N1 | **F24 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[编排](../../packages/orchestrator/test/orchestrator.test.ts)、[会话](../../packages/engine/src/session-features/features.test.ts) |
| 旧预算、层数、并行上限与整树文件锁 · `core/dispatch-tree.mjs`、`cli.mjs`、`core/store-base.mjs` | 舍弃默认限制与整树锁 | orchestrator、store 单写者 | 不配限制时不因旧阈值排队，核对每个操作的回执 | N1 | **F25 已达成** · [编排](../../packages/orchestrator/test/orchestrator.test.ts)、[工具](../../packages/mcp/test/tools.test.ts) |
| 消息队列、修改、撤回、插话、继续 · `core/session-commands.mjs`、`core/runner.mjs` | 保留 | 引擎已实现 · `resume`、`queueEdit`、`queueRemove`、`queueSendNow`、`continue` | [Wire 端到端](../../packages/engine/src/session-features/features.test.ts)验证合成 Codex 排队修改、撤回、插话后 FIFO 续接原线程和目录，Claude 合并确认 UUID | N1、N3 | **F26 已达成** · [会话](../../packages/engine/src/session-features/features.test.ts) |
| 命令领取、持久回执、断线和重试 · `core/store.mjs`、`core/session-host.mjs`、`core/session-supervisor.mjs` | 保留 | OperationId、Receipt、Effect、retry | 在提交前后和送达前后断开，同内容取原回执，异内容冲突，旧完成不结束新尝试 | N1 | **F27 已达成** · [编排](../../packages/orchestrator/test/orchestrator.test.ts)、[存储](../../packages/store/test/store.test.ts)、[更新](../../packages/updater/test/update.test.ts) |
| 进程持有、停止和父子级联 · `core/process-tree.mjs`、`core/runner.mjs`、`core/session-runtime.mjs` | 保留 | stop、`interrupt`、host | 子进程及其后代登记 PID，按归属核对退出事件和零残留 | N1 | **F28 已达成** · [宿主](../../packages/host/test/host.test.ts)、[工具](../../packages/mcp/test/tools.test.ts) |
| 每会话常驻宿主、定时休眠和会话数默认值 · `core/session-host.mjs`、`core/store.mjs` | 舍弃多宿主与默认休眠，保留用户开启休眠 | host、engine | 单宿主服务多 CLI，默认无休眠，显式开启也保留待输入和有活跃子任务的会话 | N1、N4 | **F29 已达成** · [单宿主](../../packages/host/test/host.test.ts)、[常驻与休眠](../../packages/engine/src/lifecycle/idle.test.ts)。默认复用进程，idleSleep 开启后用 30 分钟单次计时器。待输入、未结派发、活跃子任务或桌面与手机详情订阅保留会话。休眠释放可续接的 CLI，唤醒沿用原生线程。 |
| 日志轮转、事件、实时状态和临时输出 · `core/store.mjs`、`core/turn-output.mjs`、`core/session-stream.mjs` | 保留恢复能力，舍弃文件轮转充当恢复边界 | Event、Cursor、Snapshot、OutputPage | 窗口外重连、重叠字节页和中断快照，核对无漏行或重复 | N1 | **F30 已达成** · [输出](../../packages/output/test/output.test.ts)、[投影](../../packages/engine/src/projections/projections.test.ts) |
| 文字终稿、计划、思考摘要、工具步骤和图片 · `core/session-content.mjs`、`core/session-protocols.mjs`、`core/turn-output.mjs` | 保留 | MessageBlock、`plan`、`reasoningSummary`、`toolEvents`、`imageOutput` | 两个相同增量再终稿、迟到帧、工具失败和多图引用，核对块 ID、文本和计时 | N1、N3 | **F31 已达成** · [区块](../../packages/orchestrator/test/stream.test.ts)、[投影](../../packages/engine/src/projections/projections.test.ts)、[桌面回放](../../apps/desktop/tests/content.e2e.mjs)。在隔离 Electron 中回放计划、39 ms 命令与图片帧，核对[摘要和失败步骤](design/desktop/content-steps-dark.png)、两图预览和工具折叠。 |
| 文本猜测决定与完成 · `core/store.mjs`、`core/worker-exec.mjs` | 舍弃作为授权、完成或扣费依据 | Event.source | 终端输出含同形文本也不能改变 Decision 或确认收费 | N1 | **F32 已达成** · [录制回放](../../packages/providers/test/replay.test.ts)、[编排](../../packages/orchestrator/test/orchestrator.test.ts) |
| 同一提问多端处理、子审批上浮 · `core/session-interactions.mjs`、`core/runner.mjs`、`monitor/app.js` | 保留 | DecisionKey、DecisionResult | 两端竞答、停止、旧版本与过期请求，核对处理人、时间和结果 | N1、N3 | **F33 已达成** · [决策](../../packages/engine/src/decisions/engine.test.ts)、[外壳](../../apps/desktop/tests/shell.e2e.mjs) |
| 点名、同名委派、直接 @ 目标和内建子代理 · `core/delegation-rules.mjs`、`core/dispatch-targets.mjs`、`core/session-commands.mjs` | 保留直接委派，分开显示原生子代理 | dispatch、Session.origin、`subagents` | @ 路由不创建父模型轮次，内建只读子代理不显示可控操作 | N2、N3 | **F34 已达成** · [常驻协议](../../packages/providers/test/resident.test.ts)、[桌面回放](../../apps/desktop/tests/content.e2e.mjs)。同名 @Codex 直接在独立工作树派发，执行端只新增一轮。合成原生子代理帧验证[单独只读展示](design/desktop/content-agents-light.png)。 |
| CLI 派发、续接、批次、停止、列表、查看和归属 · `cli.mjs`、`core/view.mjs` | 保留，舍弃直接读写引擎文件 | clef、Command、Subscription | 与 MCP 比对相同操作的目标和回执，检查单行 JSON | N2 | **F35 已达成** · [命令行](../../packages/cli/test/cli.test.ts)、[工具](../../packages/mcp/test/tools.test.ts) |

### MCP 工具对应关系

以下 15 个工具均来自 `mcp/server.mjs` 的工具表和调用分派。保留工具动词，客户端使用短视图，维护类工具按客户端能力延迟发现。表中另列旧实现的关联文件。

| 入口和其他来源 | 取舍 | 声明或负责模块 | 验证方式 | 阶段 | 集成状态与证据 |
| --- | --- | --- | --- | --- | --- |
| `agent_start`、`agent_run`、`agent_batch`、`agent_review` · `core/runner.mjs` | 保留 | dispatch、Run、Task | 同一需求复用 runId，核对启动回执、批次分页和审查证据 | N2 | **F36 已达成** · [工具](../../packages/mcp/test/tools.test.ts) |
| `agent_reply`、`agent_resolve_waiting` · `core/session-commands.mjs` | 保留显式答复与结案，舍弃隐式批准 | resume、answer、DecisionKey | 普通追问不批准，需人时立即返回 pending，旧请求不会复活 | N2 | **F37 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[决策](../../packages/engine/src/decisions/engine.test.ts) |
| `agent_wait`、`agent_view` · `core/wait.mjs`、`core/view.mjs`、`core/runs.mjs` | 保留，舍弃长轮询教程和零 token 承诺 | Subscription、Delivery、take、peek、ItemPage | 17 路含断线场景，FIFO、重取、查看不消费、超时续等、心跳仅走进度，核对字节预算和实际用量 | N2 | **F38 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[命令行](../../packages/cli/test/cli.test.ts) |
| `agent_finish_run`、`agent_list_sessions`、`agent_name_session` · `core/runs.mjs`、`core/store.mjs` | 保留 | Run、Session、MCP 管理工具 | 未决任务可见，列表、命名和归属一致，结果不含凭据 | N2 | **F39 已达成** · [工具](../../packages/mcp/test/tools.test.ts) |
| `agent_interrupt` · `core/process-tree.mjs` | 保留 | stop | 区分取消等待、停单项、停整次运行 | N2 | **F40 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[宿主](../../packages/host/test/host.test.ts) |
| `agent_merge_worktree`、`agent_discard_worktree` · `core/worktrees.mjs` | 保留 | merge、discard、MergePreview | 目标前移重新预览，只执行首次有效决定 | N4 | **F41 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[会话](../../packages/engine/src/session-features/features.test.ts) |
| `agent_check_update` · `core/updater.mjs` | 保留 | 更新协调器 | 只查询 Clef 版本，不触发安装 | N3 | **F42 已达成** · [工具](../../packages/mcp/test/tools.test.ts)、[更新](../../packages/updater/test/update.test.ts) |

## 5. 工作区与桌面

| 能力和 1.x 来源 | 取舍 | 声明或负责模块 | 验证方式 | 阶段 | 集成状态与证据 |
| --- | --- | --- | --- | --- | --- |
| 轮次差异、检查点、撤销和回到某轮 · `core/checkpoints.mjs`、`core/session-features.mjs`、`monitor/turn-content.js` | 保留，按恢复能力开放 | 引擎已实现 · `changes/`、`diff/`、`undo`、`rewind` | [Wire 端到端](../../packages/engine/src/session-features/features.test.ts)验证三轮真实 Git 差异，预演撤销、回到第二轮前并从原生截点续接，下一写轮等待检查点 | N4 | **F43 已达成** · [会话](../../packages/engine/src/session-features/features.test.ts) |
| 会话分叉、上下文压缩和命令 · `core/session-features.mjs`、`core/session-protocols.mjs`、`core/session-protocols-extra.mjs` | 保留 | 引擎已实现 · `fork`、`compact`、`sessionCommand` | my-relay 分别经 Responses 和 Messages 验证首轮截点、独立线程和 /compact。Codex 等待 contextCompaction 及 turn/completed，Claude 等待 compact_boundary 及成功 result | N3、N4 | **F44 已达成** · [代理路由回归](../../packages/engine/src/session-features/features.test.ts)、[联验记录](../../packages/providers/README.md#引擎真实联验)。Claude 首次续接子会话时创建新 ID，核对只记得首轮内容。 |
| 工作区冲突、排队转隔离、工作树复用 · `core/runner.mjs`、`core/worktrees.mjs` | 保留 | 引擎已实现 · `dispatch.isolation`、`isolate`、`retry` | [Wire 端到端](../../packages/engine/src/session-features/features.test.ts)验证共享目录多写者 FIFO，排队转独立工作树，重试保留未提交文件并重建基线 | N4 | **F45 已达成** · [会话](../../packages/engine/src/session-features/features.test.ts)、[工具](../../packages/mcp/test/tools.test.ts) |
| 合并预览、冲突、放弃与清理 · `core/worktrees.mjs`、`monitor/server.mjs` | 保留，舍弃自动删除用户内容 | 引擎已实现 · `mergePlan`、Decision、`archiveSession`、`cleanupWorktree` | [Wire 端到端](../../packages/engine/src/session-features/features.test.ts)验证依赖顺序、目标变更、冲突标记与 MERGE_HEAD，放弃后归档和显式清理均保留分支与差异 | N4 | **F46 已达成** · [会话](../../packages/engine/src/session-features/features.test.ts)、[工具](../../packages/mcp/test/tools.test.ts) |
| 生成提交说明、建分支、提交、推送和 PR · `core/turn-git.mjs`、`monitor/turn-git.js` | 保留桌面操作 | 引擎已实现 · `turnGit`、Artifact | [Wire 端到端](../../packages/engine/src/session-features/features.test.ts)验证合成执行端独立单轮、按补丁提交、保留暂存和后续编辑，裸仓库推送与模拟 gh 失败后跨重启只补做 PR | N4 | **F47 已达成** · [桌面端到端](../../apps/desktop/tests/management.e2e.mjs)从[工作区](design/desktop/manage-git-light.png)生成说明、建分支、按轮次提交、推送至本地裸仓库并用模拟 gh 创建 PR。 |
| 项目、无项目会话转项目 · `core/session-management.mjs`、`core/store.mjs` | 保留 | 引擎已实现 · `projectList`、`projectAdd`、`projectRename`、`projectRemove`、`convertProject` | [Wire 端到端](../../packages/engine/src/session-features/features.test.ts)验证临时目录移入项目并初始化 Git，重启后核对历史、旧检查点和新工作目录，移出列表保留文件 | N4 | **F48 已达成** · [会话](../../packages/engine/src/session-features/features.test.ts) |
| 列表分组、筛选、置顶、重命名、归档、删除撤销 · `monitor/app.js`、`core/session-management.mjs` | 保留 | Session、桌面会话管理 | 覆盖外部来源、重名、未合并工作树和活动子任务 | N3 | **F49 已达成** · [桌面状态](../../apps/desktop/tests/sessions.test.ts)、[内容组件](../../packages/desktop-ui/test/desktop-ui.test.ts)及[桌面端到端](../../apps/desktop/tests/management.e2e.mjs)验证重命名、置顶、归档与取消、删除与撤销。归档和删除仅改变本机列表，保留引擎记录，已删除会话可恢复。 |
| 总览、中控、实时分栏、详情和阅读位置 · `monitor/app.js`、`monitor/index.html` | 保留，舍弃轮询和仅凭缓存标签跳过恢复 | Run、Attempt、Projection、Subscription | 切换窗格并离线补差，核对选中项、滚动位置、待办和检查失败 | N3 | **F50 已达成** · [桌面](../../apps/desktop/tests/e2e.mjs)、[桌面状态](../../apps/desktop/tests/sessions.test.ts) |
| Markdown、代码、步骤、图片、diff 和用量展开 · `monitor/app.js`、`monitor/turn-content.js` | 保留 | MessageBlock、Artifact、Turn | 跨块代码围栏、同文重复、按需加载、折叠工具后仍显示错误和待办 | N3 | **F51 已达成** · [内容组件](../../packages/desktop-ui/test/desktop-ui.test.ts)、[桌面回放](../../apps/desktop/tests/content.e2e.mjs)。首屏无内容分块，打开会话后按需挂载消息、输入、只读子代理、用量及[差异](design/desktop/content-diff-light.png)，核对分段代码、失败步骤保留和用量展开。 |
| 输入菜单、草稿、文件引用、斜杠命令、拖放和粘贴 · `monitor/composer-menus.js`、`monitor/attachments.js`、`monitor/project-files.mjs`、`core/attachments.mjs`、`core/text-attachments.mjs` | 保留 | commands、`fileInput`、`imageInput`、attachments | 核对项目内路径、纯附件提交、模型切换与失败回填 | N3 | **F52 已达成** · [草稿与失败回填](../../packages/desktop-ui/test/desktop-ui.test.ts)、[桌面回放](../../apps/desktop/tests/content.e2e.mjs)。核对[项目与 63A 配置](design/desktop/content-new-light.png)、模型切换、@ 文件、拖放与粘贴、纯附件续接、草稿隔离、握手命令、[插话与队列编辑撤回](design/desktop/content-queue-dark.png)、[批准](design/desktop/content-approval-light.png)和停止。 |
| 索引搜索、项目文件工具和外部编辑器 · `monitor/session-search.mjs`、`monitor/search-ui.js`、`monitor/standalone-files.js`、`core/editors.mjs` | 保留，Wire 已完成 | [FTS5 增量索引](../../packages/search/src/index.ts)、[项目文件与编辑器](../../packages/engine/src/files/README.md) | [Unix Wire 端到端](../../packages/engine/src/files/wire.test.ts)核对中文短词、路径、符号、标题变更、文件更新与重启，定位原轮次和行列，验证嵌套忽略、越界链接、编辑器探测与模拟打开 | N4 | **F53 已达成** · [桌面端到端](../../apps/desktop/tests/management.e2e.mjs)从中文全文命中定位轮次，浏览项目、搜索文件、[预览命中行](design/desktop/manage-files-dark.png)，校验模拟编辑器的路径与行号。 |
| 多标签终端、尺寸、输入与退出 · `core/terminal-panel.mjs`、`core/terminal-pty.py`、`monitor/terminal-panel.js` | 保留桌面终端，舍弃自管 Python PTY | host、桌面终端 | 缩放、切换、补缺、关闭后核对退出与进程归属 | N3 | **F54 已达成** · [外壳](../../apps/desktop/tests/shell.e2e.mjs)、[宿主](../../packages/host/test/host.test.ts) |
| 会话导出、附件包、诊断和定位文件 · `monitor/session-export.mjs`、`monitor/export-files.mjs`、`monitor/diagnostics.mjs` | 保留，Wire 已完成 | [会话与附件导出](../../packages/export/src/index.ts)、[诊断包](../../packages/engine/src/diagnostics/index.ts) | [Unix Wire 端到端](../../packages/engine/src/files/wire.test.ts)核对 Markdown、JSON、工具开关、同名附件字节及链接，验证模拟定位不重复执行，解压诊断包检查合成密钥标记未外泄 | N4 | **F55 已达成** · [桌面端到端](../../apps/desktop/tests/management.e2e.mjs)关闭工具记录后导出 JSON，读取正文，核对诊断 ZIP 和访达定位入口。Markdown、附件与模拟定位见[文件接口](../../packages/engine/src/files/wire.test.ts)。 |
| 首次引导、设置、登录启动、全局快捷键、托盘、通知、深链 · `desktop/Sources/main.swift`、`desktop/Info.plist`、`monitor/app.js` | 保留，舍弃旧标识 | Electron 主进程、Delivery、Decision | 仅路由 Clef，关窗保托盘，完全退出后任务继续，通知直接答复不重复 | N3 | **F56 已达成** · [外壳](../../apps/desktop/tests/shell.e2e.mjs)、[桌面配对](../../apps/desktop/tests/shell.test.ts) |
| Swift / WebView 壳、运行时下载和旧 HTTP 入口 · `desktop/Sources/main.swift`、`monitor/launch.mjs`、`core/monitor-runtime.mjs` | 舍弃 | 固定 Node、clefd、受限 IPC | 独立启动，渲染器无法取得引擎套接字，完全退出后再连 | N2、N3 | **F57 已达成** · [桌面入口](../../apps/desktop/src/renderer/index.tsx)、[外壳](../../apps/desktop/tests/shell.e2e.mjs) |
| 检查、安装更新和重新打开 · `core/updater.mjs`、`monitor/app.js` | 保留，舍弃旧服务替换流程 | 更新协调器、Hello | 跨版本试运行、失败回滚、成功重开，MCP 重连且活动会话仍可见 | N3 | **F58 已达成** · [更新](../../packages/updater/test/update.test.ts)、[外壳](../../apps/desktop/tests/shell.e2e.mjs) |

## 6. 手机协同

| 能力和 1.x 来源 | 取舍 | 声明或负责模块 | 验证方式 | 阶段 | 集成状态与证据 |
| --- | --- | --- | --- | --- | --- |
| 局域网、组网、邀请、只读和撤销 · `core/phone-pairing.mjs`、`monitor/phone-settings.js`、`monitor/mobile/pairing.js` | 保留，加入两端确认 | Device、PairingInvite、Pairing | 两端核对六位数，手机保存回执后启用，换连接、超时或撤销失效，主动只读后写入被拒 | N2 | **F59 已达成** · [手机管理](../../packages/engine/src/extensions/phone/phone.test.ts)、[手机传输](../../apps/mobile/test/phone.test.ts)、[桌面配对](../../apps/desktop/tests/shell.test.ts) |
| 浏览器配对、Cookie、单入口和旧移动 Web 壳 · `monitor/mobile-server.mjs`、`monitor/mobile/shell.js`、`monitor/mobile/manifest.webmanifest` | 舍弃 | 加密连接、客户端运行时 | 直连、组网和已配对中继切换，旧连接不能更新状态，地址仅在授权端配置 | N2 | **F60 已达成** · [中继](../../packages/engine/src/extensions/phone/relay-client/relay.test.ts)、[中继切换](../../apps/mobile/test/relay.test.mjs) |
| 首页、实时分组、任务时间线和会话抽屉 · `monitor/mobile/home.js`、`monitor/mobile/task.js`、`monitor/mobile/session.js` | 保留查看，舍弃首屏常驻看板 | Run、Task、Delivery、Cursor | 前台查看待办，锁屏后恢复水位，已处理提醒不重复 | N5 | **F61 已达成** · [首页](../../apps/mobile/test/tasks.test.ts)、[手机传输](../../apps/mobile/test/phone.test.ts) |
| 新建、续接、项目与模型选择、照片附件、草稿 · `monitor/mobile/new-task.js`、`monitor/mobile/session.js` | 保留 | Execution、dispatch、resume、附件传输 | 分主机恢复草稿、上传进度和取消，失败回填不覆盖新输入 | N5 | **F62 已达成** · [手机任务](../../packages/engine/src/extensions/phone/tasks.test.ts)、[首页](../../apps/mobile/test/tasks.test.ts)、[照片](../../apps/mobile/test/photos.test.ts)。[桌面端到端](../../apps/desktop/tests/management.e2e.mjs)验证项目更名、[63A 配置](design/desktop/manage-providers-light.png)增删改与 my-relay 代理端自动发布，[配对测试](../../packages/engine/src/extensions/phone/phone.test.ts)验证在线更新且不下发项目路径。 |
| 弱网、排队、停止、快捷回复、提问与审批 · `monitor/mobile/session.js`、`monitor/mobile/device.js` | 保留，仅文字可离线排队 | OperationId、Receipt、Decision | 断线查回执、消息顺序、同题双端竞答，离线停止或审批显示未送达 | N5 | **F63 已达成** · [手机连接](../../apps/mobile/test/connection.test.ts)、[决策](../../packages/engine/src/decisions/engine.test.ts)、[外壳](../../apps/desktop/tests/shell.e2e.mjs) |
| 审阅分支和收尾 · `monitor/mobile/task.js`、`monitor/mobile-server.mjs` | 保留决定，舍弃手机直接操作工作树 | merge、discard、MergePreview | 电脑复核提交后执行，过时预览失效，手机无独立 Git、终端或编辑操作 | N5 | **F64 已达成** · [手机管理](../../packages/engine/src/extensions/phone/phone.test.ts)、[工具](../../packages/mcp/test/tools.test.ts)、[会话](../../packages/engine/src/session-features/features.test.ts) |

## 2.1.1 真实数据复验修复

沿用 Wire v17 和 `com.clef.clefd.v17`。

| 场景 | 2.1.1 行为 |
| --- | --- |
| 本机发行包激活 | 打包后执行 `node scripts/activate.mjs`，一次性任务等待轮次和检查点结束，再重启同协议服务并打开一次桌面。重复安装同版本时，已加载的服务和桌面保持原状。 |
| 工作树 | 会话树、主会话、总览和「需要你」只展示当前轮次仍待决定且工作树存在的合并请求。结案后撤下预览入口。 |
| 外部主会话 | 主会话页按所选 Run 显示来源，如 Claude Code、Codex、CLI 或手机。 |
| 子会话 | 状态和统计统一为运行中、等待你、已完成、失败、已中断、排队中。待核对计入等待你，保留核对提示。 |

## 2.1.0 桌面界面改版

[新版桌面](../design/v2/README.md)使用 Wire v17 和本机服务 `com.clef.clefd.v17`。桌面、引擎、CLI、MCP 和手机端配套升级，原有功能编号不变。

| 场景 | 2.1.0 操作 |
| --- | --- |
| 会话与编排 | 在左栏按主会话、Run、子会话展开，查看只读原生子代理。主会话页可切换子会话表与依赖图，查看用量和回传结果。 |
| 新建与派发 | 从新建任务或主会话进入同一派发页，选择归属、工作区和依赖，单个或批量派发。 |
| 查看与处理 | 从总览、全局实时、离开期间摘要或「需要你」进入会话，回复问题和审批请求，查看命令、文件差异及合并预览。 |
| 工作区与设置 | 在会话内打开文件和终端。断线时保留草稿。首次引导可选项目、检查执行端，设置页可管理模型和配对手机。 |

## 2.0.3 修复清单

G 组合入后，2.0.3 使用 Wire v6。桌面、引擎、CLI、MCP 和手机端需配套升级。历史验收计数沿用原有口径。

| 范围 | 修复 | 验证 |
| --- | --- | --- |
| 执行端配置与手机目录 | 移除旧预设中空的模型和思考强度，合并 `antigravity` 到 `agy`，保留同 ID 的现有预设 | [桌面配置测试](../../apps/desktop/tests/shell.test.ts)，E 组真实数据副本同步 5 个项目、11 个模型预设 |
| 历史结果 | 从归档补回快照之后完成的轮次、检查点和回执，跳过已有后续操作的会话，归档补迁移标记升至 4.2 | [迁移测试](../../scripts/switch.test.mjs)，E 组副本 33 轮中仅目标轮次变化 |
| Claude 权限 | 依次采用任务、配置档、Claude Code 用户设置，均未指定时使用完全访问。按 1.x 自动生成特征单独迁移旧默认询问档 | [权限与迁移测试](../../packages/engine/src/decisions/engine.test.ts)，旧版无法区分完全符合默认档特征的手动重选 |
| Antigravity 网关 | 沿用本机环境时把网关配置和协议传至执行端 | [环境测试](../../packages/provider-admin/test/admin.test.ts)，D 组通过真实网关写文件并续接 |
| 任务与审阅 | 父页显示子任务待办，支持停止整次运行、失败轮重试、队列立即发送或转工作树、结案与重开、沿用会话开始新需求、差异行批注回传 | B 组桌面回放，[任务操作](../../apps/desktop/src/renderer/task.tsx)、[会话](../../apps/desktop/src/renderer/session.tsx)、[差异](../../apps/desktop/src/renderer/diff.tsx) |
| 桌面操作 | 恢复单轮执行、手输目录、标题与执行文件路径、分组筛选、阅读位置、命令面板、侧栏折叠、会话搜索、默认编辑器及系统听写入口 | B 组桌面回放。听写使用调用替身，未覆盖真实录音 |
| G · 批次依赖（F24、F35、F36、F38） | CLI 与 MCP 保留批成员的 `task_id` 和 `depends_on`，MCP 的 `agent_wait` 声明 `all` 参数 | [工具测试](../../packages/mcp/test/tools.test.ts)，真实 Codex 63A 三任务按依赖启动，合成 MCP 批次按 5、5、2 分页收齐 |
| G · 返回摘要（F33、F50） | 决定保留 `actorId` 并用 `handledBy` 区分桌面、手机、CLI、MCP。收件箱汇总最近一次离开期间的结果，可跳转到对应轮次，完全退出后清空时段 | [决定测试](../../packages/engine/src/decisions/engine.test.ts)，双端竞答只生效一次，中英文浅色与深色界面验证摘要和跳转 |
| G · 存储与回收 | 「设置 → 维护 → 存储」显示分类占用和可回收量，回收搜索索引、无引用的临时文件及过期回放后刷新统计 | [文件接口测试](../../packages/engine/src/files/wire.test.ts)，回收后 84 个用户文件哈希不变，再次搜索自动重建索引 |
| G · 服务升级（F58） | 原子替换应用，卸载 v5 服务并从原数据目录启动 `com.clef.clefd.v6` | [切换测试](../../scripts/switch.test.mjs)在临时目录实际交换应用，模拟 launchctl 核对服务切换顺序 |
| 手机配对与重连 | 邀请核对码保持可见，前后台切换后刷新待决定项，执行端停用时提示可读原因 | [连接测试](../../apps/mobile/test/connection.test.ts)，C 组 iOS 模拟器直连与本地 WSS 中继验证审批、合并和重发 |
| 总览与会话 | 提前订阅总览，复用列表计算，空闲预取会话代码，打开时并行加载详情 | [签名包 20 会话实测](compare-1x.md#203-启动实测) |

## 2.0.1 修复清单

2026-12-12，Wire v5。编号对应体验、正确性、安全与性能三份审查。图号对应本次发行目录 `final/` 下的 PNG。桌面使用临时 HOME、模拟钥匙串和合成执行端，手机图来自第 4 组 Expo Web。测试文件以仓库内文件名标识。

| 编号 | 问题 | 修法与状态 | 证据 |
| --- | --- | --- | --- |
| 体验 1 | 刷新后列表清空 | 已修，渲染器就绪后重订总览和选中会话 | 图 06、27，`sessions.test.ts` |
| 体验 2 | 手机并行写未隔离 | 已修，发布项目策略，按项目启动并显示位置及排队 | 引擎 `extensions/phone/tasks.test.ts`，手机 `view.test.mjs` |
| 体验 3 | 发送失败丢草稿或照片 | 已修，失败项可重发或回填，保留新稿 | 手机 `connection.test.ts`、`tasks.test.ts` |
| 体验 4 | 缺少全局实时视图 | 已修，恢复三视图，仅订阅可见窗格并分开保存阅读位置 | 图 03、21，`sessions.test.ts` |
| 体验 5 | 执行、验证和合并状态混淆 | 已修，分别显示并补充活动、时间、模型、失败摘要和原项目 | 图 02、20，`projections.test.ts` |
| 体验 6 | 通知或深链打开内部事件 | 已修，直达聊天并定位指定轮次 | `shell.test.ts`，图 08→09 |
| 体验 7 | 合并通知被当作提问 | 已修，待合并直达预览，已读、未读和决定分列 | 图 08、09、25、26 |
| 体验 8 | 归档待办与计数不符 | 已修，以未处理决定计数并保留归档标识 | 图 28，2 项待办含 1 项归档 |
| 体验 9 | 引导缺少安装和登录指引 | 已修，检测六端，选择器显示状态，提示启动错误并保留重试入口 | 图 01、19、29，第 5 组启动失败回放。未确认结果仍显示待核对 |
| 体验 10 | 缺少轮次操作 | 已修，接入分叉、回退、撤销、转项目、重试与回填 | 图 05、23，`features.test.ts`，第 6 组操作回放 |
| 体验 11 | 合并范围和放弃说明错误 | 已修，比较两分支，放弃保留目录和分支，另行清理 | 图 09、26 展示两份文件，`workspace.test.ts` |
| 体验 12 | 断线后设置空白 | 已修，本地偏好独立读取，诊断显示断连 | 图 30、31 |
| 体验 13 | 英文及深色覆盖不全 | 已修，共享控件继承主题，页面与系统菜单使用当前语言 | 图 14–26、29–31，第 5 组托盘图 |
| 体验 14 | 配对入口单一 | 已修，选择局域网或组网入口，支持一次性链接与设备名称 | 图 12、16，`pairing.test.ts`、`phone.test.ts` |
| 体验 15 | 远程验证与电源策略缺失 | 已修，分开显示服务器连接和手机中继验证时间，接入接电防睡眠及闲置休眠 | 图 12、13、16、17，`idle.test.ts`。验证时间为模拟数据 |
| 体验 16 | 切项目带错草稿 | 已修，以电脑和项目区分新任务草稿 | 手机 `tasks.test.ts`、`connection.test.ts` |
| 体验 17 | 手机隐藏验证结果 | 已修，时间线与分支审阅保留三种检查结论 | `view.test.mjs`，第 4 组 timeline、review 图 |
| 体验 18 | 长命令挤掉审批操作 | 已修，详情单独滚动，按钮留在卡内 | 图 07、24，860×580 视口，两个按钮均命中 |
| 体验 19 | 弹窗焦点穿透 | 已修，原生模态框聚焦输入并在 Esc 后恢复焦点 | 图 29，新建任务和搜索分别聚焦 textarea 和 input |
| 体验 20 | 部分缺报抹掉全部用量 | 已修，各指标合计已知值，显示覆盖轮次、来源和时间 | 图 18，`usage.test.ts` |
| 体验 21 | 两套设置导航 | 已修，合并侧栏，仅保留一个手机入口，工作区返回总览 | 图 10、14 |
| 体验 22 | 手机搜索和执行选项缺失 | 已修，支持搜索、电脑识别、发布清单、权限、思考强度和快速模式 | 手机 `connection.test.ts`、`view.test.mjs`，第 4 组 drawer、projects 图 |
| 正确性 B1 | 第 17 路本机连接被拒 | 已修，本机与网络握手分开计数 | `unix.test.ts` 并发 17 路 |
| 正确性 B2 | 宿主输出缺口使引擎崩溃 | 已修，流错误中断对应轮次并继续核对水位 | `recovery.test.ts` 的 gap 回放 |
| 正确性 B3 | 重启后旧进程双写 | 已修，核对全部通道，等待无归属进程退出再释放工作区 | `recovery.test.ts` 的 running 回放 |
| 正确性 B4 | 原生审批编号复用后挂起 | 已修，业务编号绑定轮次，原生编号单独回复 | `idle.test.ts` 重用编号 0，包内 CLI 批准后收到完成通知 |
| 正确性 B5 | 手机旧地址阻塞本机引擎 | 已修，监听错误局限于手机服务，可重新应用地址 | `phone.test.ts` 端口占用回放 |
| 正确性 I1 | 恢复时子线程串入父轮次 | 已修，恢复原生线程及轮次后隔离子帧 | `recovery.test.ts` 原生子线程回放，图 04、22 |
| 正确性 I2 | 未知原生 RPC 静默挂起 | 已修，按原协议返回错误并记录诊断 | `decisions/engine.test.ts` 的 Codex、Claude 回放 |
| 正确性 I3 | 停旧运行误停新运行 | 已修，按当前尝试和子树归属停止 | `orchestrator.test.ts` 续接后停止旧运行 |
| 正确性 I4 | 续接重复收到旧失败 | 已修，回执补 runId 及提交前游标 | `features.test.ts` 新消费者续接 |
| 正确性 I5 | ACP 和 pi 恢复时重发任务 | 已修，还原原会话与待决选项，仅发送回答 | `recovery.test.ts` 的 agy、pi 回放 |
| 正确性 I6 | 停止或合并失联后工作区被占用 | 已修，按宿主退出和 Git 提交关系结算 | `recovery.test.ts` 的 stop、merged、review 回放 |
| 正确性 I7 | 同一检出可重复写入 | 已修，按 Git 真实检出根调度，保留执行目录 | `features.test.ts` 根目录、子目录及符号链接 |
| 正确性 I8 | 直接 API 截断被记为成功 | 已修，按协议结束原因判断，保留已有正文 | `direct.test.ts` 的 JSON、SSE 回放 |
| 正确性 I9 | 断线丢失操作身份 | 已修，用原 operationId 查回执，区分冲突、未确认和拒绝 | `cli.test.ts` 断线回放 |
| 正确性 I10 | 停止后 wait 不返回 | 已修，停止和归档分别投递终态，每条有独立游标 | `decisions/engine.test.ts` 既有等待订阅 |
| 正确性 I11 | 预览版迁移遗漏目录和路径 | 已修，合并缺失文件，修正数据库路径和 Git 登记，成功后写 4.1 | `switch.test.mjs` 回滚与幂等，整包临时 HOME 的标记由 4 变为 4.1 |
| 安全 B1 | 缺失设备凭据影响本机 | 已修，按设备处理缺钥并提示重新配对 | `phone.test.ts` 缺钥和正常设备共存 |
| 安全 B2 | 回显凭据进入归档 | 已修，标记实际注入的凭据，持久化时等长遮盖 | `decisions/engine.test.ts` 双管道跨块回显 |
| 安全 I1 | 手机串行尝试网络 | 已修，直连、组网、中继并行择路，恢复时重新评估 | 手机 `connection.test.ts`、`runtime.test.ts` |
| 安全 I2 | 换址未等手机确认 | 已修，经旧加密会话下发，持久化确认后切换 | 手机 `relay.test.mjs`，引擎 `relay.test.ts` |
| 安全 I3 | 首屏超预算且输出过密 | 已修，按加密字节分页，正文按引用取，增量批量发送 | `view.test.mjs` 220,143 B 正文首屏 ≤64 KiB，每秒 ≤10 批 |
| 安全 I4 | 网络握手长期占位 | 已修，传输握手限时 6 秒，人工配对沿用邀请期限 | `websocket.test.ts`、`pairing.test.ts` |
| 安全 I5 | 中继资源限制默认关闭 | 已修，启用来源、房间和在途字节限制 | 中继 `relay.test.ts`、`outbox.test.ts` |
| 安全 I6 | 脚本含个人绝对路径 | 已修，从脚本位置定位仓库，测试用合成路径 | `switch.test.mjs` 进程归属识别 |
| 安全 I7 | 包内缺少更新证书 | 已修，固定随包分发公开证书 | `package.sh` 比对并解析 update.pem，`update.test.ts` 更新和回滚 |
| 性能 I8 | 瞬时订阅和输出频繁写库 | 已修，订阅回执只在连接内保存，普通输出合并提交 | `projections.test.ts`、中继重连续读 |
| 性能 I9 | 可重建输出无限累积 | 已修，登记可完整重建的重复回放并回收，保留原始历史 | `projections.test.ts` 重启、按偏移重建，`output.test.ts` |
| 正确性 O1 | 项目旧名称覆盖新值 | 已修，串行提交时读最新项目 | `features.test.ts` 并发重命名 |
| 正确性 O2 | 照片只存临时句柄 | 已修，提交时转为持久附件路径 | 引擎 `extensions/phone/tasks.test.ts` 释放句柄后导出 |
| 安全 O1 | Electron 启动开关过宽 | 已修，关闭三项启动入口，开启 ASAR 完整性和加载限制 | 发行包 fuses 为 `000011011` |
| 性能 O2 | 启动全量重放 | 已改为按投影水位恢复并按需读详情，冷启动仍超目标 | 20 会话冷启动点击 1,160 ms，重开 527 ms，图 32 |
| 性能 O3 | MCP 批次重复标识和计量不全 | 已修，按最终正文计量，批次从确认游标取标识 | 包内 stdio 17 路实测正文 8,829 B |
| 执行端 | 完全访问仍触发人工审批 | 已修，Codex 完全访问映射为 never，保留显式权限 | `providers/test/cli.test.ts`，第 7 组真实派发无人工审批 |
| CLI | 审批难读且难回复 | 已修，展示可读字段，支持批准和拒绝快捷方式，不支持会话批准时说明仅批准一次 | `cli/test/cli.test.ts`，包内 `reply --approve` 完成 |
| Claude | 默认配置目录影响本机登录 | 已调整为沿用本机登录，真实鉴权未通过 | 模拟派发通过，唯一一次真实 Haiku CLI 请求返回 HTTP 403 |
| 原生历史 | 1.x 归档线程不可见 | 已修，登记额外来源，按归档路径分叉，保留原记录 | 图 11、15，`admin.test.ts`，未接管真实会话 |
| 升级 | v4 服务与 v5 套接字不匹配 | 已修，原子替换应用，卸载旧服务并移除 plist，启动 v5，沿用数据和命令入口 | `switch.test.mjs` 临时应用实换、模拟 launchctl |
