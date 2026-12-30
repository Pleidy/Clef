# Clef Wire v38

Clef 的桌面、手机、CLI 和 MCP 共用 [@clef/contracts](../../packages/contracts/src/index.ts)。`WireFrame` 是完整帧的联合类型，[v38 快照](../../packages/contracts/test/snapshots/v38.json)列出全部公开 JSON Schema。下文规定跨帧行为。引擎负责事务、授权和顺序，客户端负责缓存和归并，传输层负责分帧、加密和压缩。

v38 起，外部会话按轮返回交付文件、图注和收尾确认信息。旧版手机继续使用原有轮次格式。确认信息按历史记录展示，不会代替外部客户端提交选择。

v37 起，桌面端通过 `integrationUpdates` 检查已接入客户端的集成更新。用户确认后，`updateIntegrations` 携带预览的 `revision` 批量提交。配置有变化时需重新检查，成功后可用同一事务 ID 撤销。

v36 起，电脑在配对验证后的 `phone.access` 中提供可选的 `hostVersion`，供手机显示 Mac 版本与构建号。协商至 v21–v35 时不发送该字段。

v35 起，桌面通过 `desktop.external` 更新外部会话列表。手机通过 `phone.externalChanged` 收到已授权会话的变更提示，再按修订号请求 `phone.history`。用 `fullTurn`、`revision` 和 `before` 分页获取单轮文本，记录变化时需重新读取。Mac 默认关闭外部会话发现。开启后，近期未关联的 Codex 和 Claude 会话在手机列表带有 `discovered` 标记，手机只可查看。v21–v34 沿用原有轮询。

手机与电脑协商到 v34 起，手机可用 `phone.action` 的 `quota` 查询当前选择的执行端、服务和模型。回包只包含匹配的剩余百分比、周期、重置和过期时间。没有有效数据时返回空数组。v21–v33 不发起查询。

手机与电脑协商到 v33 起，电脑通过 `phone.branch` 为当前订阅同步工作目录的 Git 分支。切换分支时更新，缺少 `branch` 表示当前没有可显示的分支。外部会话通过 `phone.external.branch` 返回。

手机与电脑协商到 v32 及以上时，外部会话每轮最后的 `steps` 可带说明句 `intro` 和从零开始的当前步骤下标 `current`。Clef 会话的 `process/<turnId>` 内容可带 `checklist.steps`，每项含 `title` 和 `status`。v21–v31 不发送这些字段。

## 变更记录

- **v30 · Clef 1.0.0 · Build 10070** 保留 [v29 快照](../../packages/contracts/test/snapshots/v29.json)。手机协商范围为 v21–v30。v21–v29 和显式带 `offset` 的请求沿用消息分页。v30 的外部主会话在缺少可靠状态时省略 `phone.summary.sessions[].state`。
- v30 的 `phone.history` 和 `phone.action` 的 `subagents` 详情省略 `offset` 时返回 `turns`。首页最多 10 轮，按时间正序排列，合计最多 1 MiB。把 `next` 传回 `turnOffset` 取更早的轮，空值表示已到开头。刷新首页时按 `number` 替换已有轮。编号为该轮首条消息从零开始的索引。子代理重复请求首页可更新运行中的轮。同一 Codex 轮的后续用户消息作为带文字和图片的 `steer` 过程项。v30 按消息读取时，插话带 `steer: true`。
- 每轮 `operations`、`fileCount`、`processCount` 分别为操作、文件、过程总数，`omittedOperations`、`omittedFiles`、`omittedProcess` 为本页未含的数量。较长过程先给末尾。用 `processTurn` 指定轮号，`before` 首次传 `omittedProcess`，之后传过程页的 `next`。将返回的过程前插到同轮，保留原摘要。文字截短时长度为原文的 UTF-16 代码单元数。
- v30 的 `phone.activity` 用 `stepCount` 和 `omittedSteps` 表示步骤总数和省略数。用同一订阅的 `phone.read` 读取 `steps/<turnId>`，按原有 `phone.item` 分块拼接后解析为早期步骤 JSON 数组。

- **v25** 出口检查可指定允许的 IPv4 或 IPv6 地址，检测结果包含出口 IP。手机可协商 v21 至 v25。
- **v19 · Clef 1.0.0 · Build 10024** 桌面、引擎和手机配套升级，手机仅协商 v19。上版结构保存在 [v18 快照](../../packages/contracts/test/snapshots/v18.json)。
- `deleteSession` 使用真实 sessionId。外部虚拟主会话传 `external: true` 和主会话 ID。删除包含后代和已回退轮次，存在存活任务依赖时拒绝并返回 `has-dependents`。投递序号允许空洞。旧操作重放返回 `session-deleted`，共享批次只保留存活成员。桌面以新 generation 的 overview 快照替换旧列表，手机收齐 `phone.summary` 分页后再对账。
- 控制手机通过 `phone.action` 的 `delete`、`rename` 管理聊天。真实会话改名调用 `nameSession`，外部主会话名称保存在偏好。列表补丁不再包含 `deleted`。桌面注册 notices 后接收 `desktop.preferences` 全量偏好和 `desktop.settings` 刷新通知。已了解只消除提醒，审批和合并仍须明确答复。
- 模型服务使用显式 bindings，不推导旧端点映射。桌面 settingsPatch 仅经本机管理通道传输变更字段、原值摘要和钥匙串引用，引擎在串行写入点校验摘要并原子替换配置。queueSendNow 确认成功后才将队列消息记入 steers，按原消息 ID 等待时跟随所属轮次。
- 安装器通过本机 service.drain 请求排空，收到 service.drained 后持有连接直至切换。应用内更新在验签、快照、试运行和激活确认后提交。r2 同版本按 buildNumber 比较。

- **v8** 对应 Clef `r2` 系列。控制通道增加 `series` 与 `buildNumber`。支持按 `turnId` 等待排队结果和撤回回执，助手审批策略为 `assisted`。桌面允许按当前轮次及指定前置尝试跳过已失败的依赖。新旧客户端和引擎按协议配套切换。历史快照见 [v7](../../packages/contracts/test/snapshots/v7.json) 和 [v6](../../packages/contracts/test/snapshots/v6.json)。
- CLI 和 MCP 的 `agent_queue` 支持 `list`、`edit`、`remove`、`sendNow`。排队提交返回 `turn` 和 `inbox/turn/<id>` 游标。可用 `clef wait --turn-id ID` 或原游标等该轮结果。长回执的 `itemCursor` 用于读取正文，`ackCursor` 用于确认已应用的结果。批量回执保留 `next.ack`。兼容细节和验证范围见[实施记录](remediation-1.0.0/acceptance/implementation.md)。

- **v6** 批次成员支持 taskId 和 dependsOn。决定保留 actorId，并通过 handledBy 标记处理端。桌面可按离开时段查询活动、统计存储和回收缓存。保留 [v5 快照](../../packages/contracts/test/snapshots/v5.json)。
- **v5** 增加手机项目隔离策略、设备名、远程验证、中继换址确认和按页输出，补齐会话活动、通知轮次、合并文件及用量覆盖数。保留 [v4 快照](../../packages/contracts/test/snapshots/v4.json)。
- **v4** 增加会话总览和轮次投影、队列管理、项目与 Git 操作、搜索和文件、执行端管理与用量。Execution 可指定 `transport: "exec"` 单轮执行。增加本机桌面外壳、终端、手机管理和中继控制的独立消息，管理操作只在本机接收。桌面通过 `phone.manage` 的 `catalog` 发布项目及配置，手机接收的 `phone.catalog` 不含项目绝对路径。手机会话支持权限、上传、摘要、时间线与审阅结果。保留 [v3 快照](../../packages/contracts/test/snapshots/v3.json)。传输加密握手和测试向量仍使用 v1。
- **v3** 增加执行端健康查询、批量派发、会话续接与命名、结束运行、处置等待、工作树预览与确认、分页查询和批次订阅。投递可携带会话、选项、风险与影响。新增轮次变更结构 TurnChanges 和本机更新控制消息。保留 [v2](../../packages/contracts/test/snapshots/v2.json) 和 [v1](../../packages/contracts/test/snapshots/v1.json) 快照。Unix 与加密 WebSocket 握手沿用 [Wire 传输层 v1](../../packages/wire/README.md)。
- 本机 LaunchAgent 仍按桌面版本命名为 `com.clef.clefd.v36`。业务套接字为 `com.clef.clefd.sock`，更新控制套接字为 `com.clef.update.sock`。两者同时发布 v25 至 v31 的旧名，提高 `LOCAL_MIN_VERSION` 后停止发布更低版本的旧名。
- CLI、MCP 和状态行按本机版本区间 v25–v32 协商最高共同版本。v32 起能忽略未知字段和消息，旧版按字段清单过滤回包。v25 至 v31 的派发回执、收件箱审批键、会话列表、队列、计数和更新查询回包结构不变。v31 的完整审批详情新增 `stepId`，低版本读取前移除该字段再分页。批量任务和派发的 `includeUpstream` 属于请求字段。

## 1. 帧和协商

一帧载荷是一个 UTF-8 JSON 对象，以 `type` 区分。标识符为非空字符串，时间为 Unix 毫秒，序号、代次、字节偏移使用非负安全整数。修订号和块版本从 1 开始。大块字节单独传输，JSON 中用标准 Base64。桌面主进程只转发具名调用和授权订阅，本机客户端走私有 Unix 套接字。手机走加密 WebSocket，大块内容由传输层在加密前 gzip。握手之前只处理传输层握手，禁止把客户端自报的名字当成授权依据。

| 方向 | 帧 | 作用 |
| --- | --- | --- |
| 客户端 → 引擎 | `hello` | 客户端种类和可读写的协议闭区间 |
| 引擎 → 客户端 | `welcome` / `incompatible` | 主机和选定版本，或不兼容时返回服务端区间 |
| 客户端 → 引擎 | `command` / `receipt.get` | 提交一次操作或查询该操作的回执 |
| 引擎 → 客户端 | `receipt` / `receipt.error` | 原回执、内容冲突或结果未知 |
| 引擎 → 客户端 | `event` / `snapshot` / `wait.timeout` | 变更、带水位的一页投影、等待到期 |
| 客户端 → 引擎 | `snapshot.next` | 按水位和页令牌读取下一页 |
| 引擎 → 客户端 | `output` / `block` | 临时命令字节、消息块更新 |
| 客户端 ↔ 引擎 | `output.get` → `output.page`，`item.get` → `item.page` | 按命令或产物引用读取字节页 |
| 客户端 ↔ 引擎 | `provider.health.get` → `provider.health` | Codex、Claude 的兼容查询，复用执行端管理的检查结果。refresh 触发重新发现。 |
| 桌面 ↔ 引擎 | `provider.admin` → `provider.admin.result` | [执行端管理](../../packages/provider-admin/README.md)、目录、凭据引用、历史、用量和集成。 |
| 桌面 ↔ 引擎 | `files.query` → `files.page` | [搜索与文件](../../packages/engine/src/files/README.md)按请求分页。 |
| 桌面 ↔ 引擎 | `desktop.shell` → `desktop.reply`，`desktop.terminal`、`desktop.notices` | 本机终端与待办。会话概览和当前轮次分别订阅 `sessionSummary`、`sessionTurn`。 |
| 桌面 ↔ 引擎 | `phone.manage`、`relay.watch`、`relay.test`、`relay.reload`、`relay.revoke` | [配对与目录](../../apps/mobile/README.md)、设备权限和中继状态。 |
| 引擎 ↔ 手机 | `phone.access`、`phone.catalog`、`phone.summary`、`phone.view`、`phone.upload`、`phone.progress`、`relay.grant` | 按配对设备授权，上传按已接收字节确认。 |
| 客户端 ↔ 引擎 | `agent.query` → `agent.page` | 按 requestId 查询会话列表、视图、单项、工作树处理结果或更新版本。 |
| 配对双方 | `pairing` | 仅限正在配对的连接，传递公开进度 |

每端提供 `1 ≤ min ≤ max`。从交集中选最高版本，即两端 max 的较小值。若它小于任一端的 min，回复 `incompatible`，显示两端区间并结束连接。客户端核对选定版本和预期主机后再发业务请求。当前实现范围为 [19, 19]，协议版本独立于产品、构建和数据库版本。

```json
{"type":"hello","client":"mobile","versions":{"min":17,"max":17}}
```

```json
{"type":"welcome","versions":{"min":17,"max":17},"host":"h1","version":17}
```

## 2. 操作、回执和恢复

所有 `command` 都有 `operationId` 和封闭的 `body`。请求方生成 OperationId，重试同一次操作沿用原值。只读补页用 `requestId` 关联响应，不创建任务。引擎按已认证主体授权每次操作和订阅。桌面管理端负责全局配置，主会话管理自己发起的运行，受托子任务只获取本任务所需上下文。手机权限见第 7 节。

| `body.kind` | 目标与语义 |
| --- | --- |
| `dispatch` | 提供 runId、taskId、execution 和 prompt。可引用父 Attempt、依赖、项目、已有 Session、附件和隔离方式。引擎分配新的 Attempt 和 Turn。 |
| `batch` | 在同一 runId 下按序派发 tasks，按 batchId 查看启动页和收件箱。仅指定 maxParallel 时限制该批并行数。 |
| `continue` / `nameSession` | 用 sessionId 续接会话或更新会话标题。 |
| `finishRun` / `resolveWaiting` | 报告未完成轮次数或结案。按会话与 DecisionKey 处置已由主会话处理的等待。 |
| `worktree` | 本机按 sessionId 和 action 取预览。确认时原样提交 preview 和 confirm=true，绑定当前轮次与决定版本。回执 pending 携带 DecisionKey，用 agent.query 的 worktree 查询实际结果。 |
| `resume` | 明确指定 attemptId、sessionId。可追加输入、排队或在执行端支持时插话。继续上下文不改变派发归属。 |
| `retry` | 指向旧 attemptId，使用新的操作 ID。在原工作区新建 Attempt，旧尝试归档。 |
| `answer` | 指定 DecisionKey，显式区分回复、表单、批准和拒绝。 |
| `merge` / `discard` | 指定 DecisionKey 和所见的完整 MergePreview。电脑复核并执行。 |
| `stop` | 明确指定单个 Session、Attempt 或整个 Run，同时停止相应子树。 |
| `subscribe` / `unsubscribe` | 创建或结束指定订阅。取消等待不停止工作。 |
| `acknowledge` | 用 consumerId、resultId 和已应用的 cursor 确认投递。重复确认不消费下一项。 |
| `take` / `peek` / `markRead` | 取件、查看或标记人已读。 |

```json
{"type":"command","operationId":"op1","body":{"kind":"dispatch","runId":"r1","taskId":"t1","execution":{"routeId":"p1"},"prompt":"审查变更"}}
```

```json
{"type":"receipt","operationId":"op1","digest":"d1","recordedAt":1000,"result":{"status":"accepted","attemptId":"a1","sessionId":"s1","turnId":"n1"}}
```

引擎按 **主机、已认证主体、OperationId** 唯一定位。摘要 `digest` 由引擎对包含目标在内的完整 body 计算，按键排序后编码 JSON，数组保留顺序，文本原样保留。例中 `d1` 代表摘要。事件、投影、回执和待办副作用在同一事务提交后才应答。

- 同 ID 同内容返回原回执，包括原时间、标识和取得的投递。异内容返回 `receipt.error` 的 `conflict`，旧回执不变。查不到可确认的结果时返回 `unknown`。
- `OperationProgress` 区分本地 queued、引擎 persisted、执行端 accepted / failed / unknown。`Receipt.result.status=accepted` 只证明引擎持久接收。失联后先用 `receipt.get` 查询，结合进度投影核对执行端。结果未知显示「待核对」，不盲发。
- `Effect` 的 unclaimed 可续办。sent 先向宿主或执行端核对，确认后才记 confirmed。进程死亡使专属交互失效，记 void 和原因。已决定、已送达各留独立证据。
- 手机离线只排队可编辑、撤回的文字，按主机与会话保序。批准、停止、合并、放弃离线显示未送达。重连先同步权限和待办，再查未确认的操作，最后恢复可见详情。

## 3. 事件和投影

`event` 带 subscriptionId、Cursor、来源和一个实体的最新 Projection。只发送变化的条目。同一实体按 `revision` 整体替换。来源包括引擎、结构化执行端事实和可信 hook，终端文本不能证明批准、结案或扣费。

- Run 表示一次需求，Task 是含依赖的验收单元。只有 `Task.currentAttemptId` 所指尝试能推进该任务。旧尝试迟到的结果、检查、成本和 Artifact 保留在原尝试。
- Session 可跨需求使用，Turn 记录实际的会话、尝试和操作。`origin` 区分主会话、主动委派和执行端内部子代理。工作树、文件、提交、PR、验证报告、图片、diff 和命令输出均通过 Artifact 引用，属于产生它的 Attempt。
- Attempt 的 `work / checks / process / merge` 分开演进。例如审查已完成、检查失败、常驻进程仍在、待合并可以同时成立。Turn 的 `providerEndedAt` 结束模型计时，checkpoint 提交前显示「正在整理变更」，同一工作区会改变结果的操作排队。可合并由独立的 merge 状态表示。

## 4. 订阅与断点

```json
{"type":"command","operationId":"op2","body":{"kind":"subscribe","subscriptionId":"sub1","cursor":{"host":"h1","stream":"run/r1","generation":0,"seq":0},"detail":"summary"}}
```

`stream` 标识授权视图，例如 `run/r1`、`attempt/a1`、`session/s1`、`inbox/r1` 或 `output/c1`。generation 标识流的代次，seq 标识该代次已应用的最后一项，初次订阅用 0、0。重连或切换视图使用新的 subscriptionId 和操作 ID，续传提交缓存对应的 Cursor。旧连接、旧订阅、其他主机和流的回包作废。

1. 同代且回放窗口覆盖游标时，只补 seq 之后的事件。已应用的序号跳过，缺口从最后连续游标恢复。
2. 无可用缓存、代次变化或窗口外断点，发送有界快照。每页最多 100 条投影，排除原始工具输出。该上限仅约束传输分页，任务数和提示词不受影响。桌面会话订阅可传 `history: {}`，首次只取最近 12 轮及其正文与引用，决定仍完整保留。快照可返回 `earlier`（前一组的起始轮次 ID）。加载更早记录或定位旧轮次时，以新订阅和零游标传 `history: { from: 轮次ID }`，窗口向前扩展到指定轮次。保留原视图直到新水位的所有分页收齐。未指定 `history` 的订阅沿用完整快照。
3. `next` 非空时，`snapshot.next` 原样携带 subscriptionId、watermark 和 `after=next`。整组页面固定同一水位。收到末页 `next=null` 后，一起提交视图和游标，再应用该水位之后的事件。中断保留上次完整缓存，切回窗格先展示缓存。

```json
{"type":"snapshot","subscriptionId":"sub1","watermark":{"host":"h1","stream":"run/r1","generation":1,"seq":42},"items":[{"revision":1,"item":{"kind":"run","value":{"runId":"r1","title":"审查变更","status":"active"}}}],"next":null}
```

## 5. 决定和收件箱

桌面、手机、通知、主会话均提交同一个 `requestId + attemptId + revision`。Decision 的 revision 是请求内容版本，外层 Projection.revision 是条目更新次序。批准前展示完整请求、选项、风险和影响。普通消息「是」只作文字，不能批准。表单答复按字段 ID 提交。会话级批准仅适用于明确提供该选项的请求。

```json
{"type":"command","operationId":"op3","body":{"kind":"answer","decision":{"requestId":"q1","attemptId":"a1","revision":2},"answer":{"kind":"approve","scope":"once"}}}
```

引擎核对权限、当前尝试、请求版本和答案类别，仅第一个有效决定可将 pending 原子改为 decided。存下处理者、时间和选择，执行端确认后才记 delivered。其他操作晚到，返回 `alreadyDecided` 和原决定。撤销、过期、停止或旧尝试不得复活，已失效的请求保留 void 原因。用 `changes/<turnId>` 读取 checkpoint、合并进度和 TurnChanges，按 diffRef 取补丁。独立工作树 checkpoint 提交后投递待审预览。手机只可回答已有的 merge / discard 请求，电脑执行前还需比对产物、分支、源和目标提交，任一变化需重建预览和请求版本，冲突保留现场。

`Delivery` 对完成、阻塞性失败、提问、升级提供稳定 resultId、序号、摘要和详情 ref。按消费者与 resultId 去重。在指定 Run 或 Attempt 内按 seq 先进先出，`take` 取最早未消费项并在写回执的同一事务消费，`peek` 查看同一队首并保留。空队列返回 `delivery=null`。重试相同操作仍拿到原投递，下一次取件要新操作 ID。主会话收到、用户已读（readAt）、Decision 已决定是三件事。

本机等待使用 `subscribe.inbox`，指定 consumerId，可按 runId、batchId、attemptId 或 sessionIds 选择范围，since 是毫秒时间戳，timeoutMs 是本次等待时长。delivery 事件的 pending 为剩余投递数。看到 next 后用该游标续等，先发 acknowledge 确认上次投递。peek 不确认。桌面以 counts 流订阅 running 和 needsYou 投影。

MCP 等待复用订阅，就绪投递按 200 ms 去抖并按 FIFO 合并，多项结果在 items 内，每页最多 4 KiB。next 中的 ack 只列出本页实际交付的项。携带 more 的续页不再等待去抖。仅完成、需人处理和阻塞后续的失败唤醒。提问可先返回 pending 和 DecisionKey，到期只给续等游标及剩余数。心跳走 MCP progress。查看使用 summary / changes / item，按 Cursor 和条目修订补差，和等待共享 ref。工具层启动回执、普通摘要、批次页预算分别为 512 B、1 KiB、4 KiB，余项用 more 和 next 取页。短视图不截断待批准的原请求。

## 6. 输出和流式归并

```json
{"type":"output.get","requestId":"p1","commandId":"c1","offset":3,"maxBytes":3}
```

```json
{"type":"output.page","requestId":"p1","commandId":"c1","offset":3,"data":"YWJj","nextOffset":null}
```

命令输出按 `commandId` 和原始字节偏移独立恢复。实时帧和补页统一覆盖半开区间 [offset, offset + 解码字节数)，只填空缺，连续后再解码文本，允许跨页分割 UTF-8 字符。nextOffset 为空表示当前无后页。按产物 ref 取 `item.page` 用同一字节规则。页响应只应用到仍有效的请求。输出字节不进入持久事件游标。

```json
{"type":"block","subscriptionId":"sub2","block":{"sessionId":"s1","turnId":"n1","messageId":"m1","blockId":"b1","kind":"text","version":1,"mode":"delta","text":"好"}}
```

每个执行端会话、轮次、消息、块四元组独立归并，Session 映射到相应 providerSessionId。只接收递增 version。delta 逐段追加，缺版暂缓并补全块。replace 覆盖当前块，final 用终稿替换并封闭该块，旧版和迟到的增量丢弃。投影只含 replace 或 final。例如版本 1 和 2 各追加「好」，版本 3 的终稿为「好好」，最后只显示「好好」。相同文本不能用来判重。

## 7. 设备和执行端声明

PairingInvite 只含公开邀请信息，候选限局域网和组网。传输层单独处理短期一次性材料和密钥，邀请不含中继地址或口令。配对步骤绑定 inviteId、connectionId 和 deviceId。在同一连接上双方核对本地计算的六位数，电脑明确 allow，手机明确同意并保存才回 saved，电脑收到后启用 active。取消、超时、撤销或换连接使老确认失效。Device 默认完全控制，可由桌面主动收窄为只读，电脑拒绝只读写操作。readOnly 设备仅查看已授权历史、状态和差异。control 设备可发送、停止、答复、整理列表、增删改已发布路由的非默认配置、导出、分叉、撤销或回退、转项目、重试、结案、派发子任务和批量确认已有合并预览。禁止任意 Git、终端命令和直接编辑文件。写操作复核设备、目标会话和尝试，回退绑定轮次和预览。批量合并限同一运行并按依赖顺序处理，首项推进 targetHead 后，同仓其他分支需重新审阅。

新任务只接受已发布 projectId 或 clef:temporary。HTTPS 网页提交 projectId 和由 routeId、profile、serviceId、model 组成的 profileId，失效须刷新。单连接最多保留 12 个上传，每个上限 32 MiB。文件搜索跳过符号链接、依赖和构建目录，最多检查 12000 项、下探 16 层。重连仅回放未完成活动和待决定消息所需的后缀，phone.refreshAssets 按当前订阅内的已完成轮次重新签发附件句柄，旧句柄失效。回退隐藏的轮次不进入新时间线。

外部主会话按原生 ID 唯一匹配。CLI 可传 `--master-source Antigravity`，未指定来源的 CLI 历史也按原生 ID 查找。Codex 和 Claude Code 可通过短期单次票据继续，提交前复核控制权、来源、版本和占用。Antigravity 按 UUID 读取本机 brain 目录的 transcript_full.jsonl 或 transcript.jsonl，仅显示用户输入和模型正文，跳过超过 4 MiB 的单行。桌面和手机标注「Antigravity · 仅查看」，不发接管票据。

执行端按 routeId 发布 `ProviderCapabilities`，区分本机 CLI、代理驱动和直接 API。features 只列当前路由、版本、模型和会话真正支持的能力，缺项不推定支持。模型、配置、强度、权限和斜杠命令根据实测可用值提供。调用方只提交 Execution 选择，不传密钥。新任务使用执行端可提供的完全访问能力，不设默认预算、深度、并发、休眠或额外审批。用户显式开启的限制只能向子任务收窄。
