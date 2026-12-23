# Clef 实时上报（Live Reporting）设计方案

> 日期：2026-12-22
> 范围：`apps/desktop`、`packages/keychain`（新增一个服务名）、`scripts/process-boundaries.json`
> 不改动：Wire 协议、引擎、手机端、Agent Speed 本身

## 1. 目标

把 Agent Speed 的「实时上报到 API」接进 Clef。接入方式与现有外部插件 ModelDial 相同：默认关闭，有独立的设置页，主进程里一个自包含的服务，一条 IPC 命令通道和一个状态文件。

Clef 直接实现公开协议 `agent-speed-report` v1，不依赖 Agent Speed 进程。资料来源（MIT）：

| 用途 | 上游文件（`github.com/zoefix/agent-speed`，main） |
| --- | --- |
| 报文结构 | `spec/report-schema.json`、`spec/fixtures/report-examples/*.json` |
| 签名、昵称、校验 | `spec/tools/report_reference.py` |
| 取值口径、调度 | `spec/METRICS.md` §6.3、§6.7、§9.2、§11.1–11.8 |
| 称号阈值 | `spec/DESIGN.md` §1 |
| 错误处理 | `macos/Sources/AgentSpeedCore/Reporting/ReportReply.swift`、`ReportScheduler.swift` |
| 测试向量 | `spec/fixtures/report-vectors.json`、`spec/assets/prices.json` 的 `tests` |

## 2. 排查结论

1. **接入样板是 ModelDial。** 链路为 `src/modeldial.ts`（共享类型）→ `main/modeldial.ts`（服务）→ `main/ipc.ts`、`preload/index.ts`、`ports.ts` → `renderer/modeldial-page.tsx` 与 `settings.tsx` 目录项。
2. **Clef 已有数据源。** `main/metrics*.ts` 读取 23 种本机记录，窗口同为 3 秒，与天梯口径一致。缺四样：输入 token 速率、增量账本、逐请求模型、缓存写入量。
3. **Clef 没有价格表**，算不出 API 等价费用。协议规定缺失值不能填 0，所以费用分区整段不发。
4. **本机 Agent Speed 正在运行且已开启上报。** 两边读的是同一批日志，同时上报会让同一份工作以两个身份各计一次。
5. **协议把 `client.app` 固定为常量 `"AgentSpeed"`**，写别的值不符合 schema。处理见 §4.3。

## 3. 本期范围

| 能力 | 本期 | 说明 |
| --- | --- | --- |
| 开关、服务选择（Codex Radar 预设、自定义地址） | 做 | 自定义仅限 `https`，本机回环地址允许 `http` |
| 开启前确认、发送内容预览 | 做 | 确认前不生成密钥，不注册 |
| 昵称、随机昵称、改名 | 做 | 默认随机昵称，不用电脑名（可能含真名） |
| HTTP 上报、暂停与恢复、离开报告 | 做 | |
| 各来源明细、使用中的模型、网络流量 | 做 | 三个独立的分享开关，前两个默认开，网络流量默认关。本机没开流量统计时，流量开关不可用并给出设置入口。分享关闭时整段不发 |
| 与 Agent Speed 互斥 | 做 | §4.4 |
| 忘记此设备（服务端删除） | 做 | |
| WebSocket、头像、多设备配对、性能分、订阅额度、API 等价费用 | 不做 | 界面不放占位控件 |

## 4. 关键设计

### 4.1 文件

| 文件 | 职责 |
| --- | --- |
| `src/report.ts` | 共享类型：`ReportState`、`ReportCommand`、昵称校验、来源名映射 |
| `src/main/report.ts` | 服务：状态、持久化、命令、定时器、互斥检测 |
| `src/main/report-protocol.ts` | discovery 解析、规范串、签名、请求、响应分类 |
| `src/main/report-schedule.ts` | 纯函数调度器（METRICS 11.5），注入时钟 |
| `src/main/report-body.ts` | 采样 → 报文，舍入、排序、体积裁剪、称号 |
| `src/main/report-models.ts` + `report-models.json` | 模型 ID 归一化。JSON 只保留上游 `prices.json` 的 id、aliases、normalize、unknown，去掉价格，附 MIT 版权说明 |
| `src/renderer/report-page.tsx`、`report.css` | 设置页 |

### 4.2 数据口径

在 worker 里新增**累计计数器**，主进程两次取值相减得到窗口增量，每个增量只会进入一份报文：

- 键为 `来源 + 归一化模型`。字段为 `requests, output, input, cachedInput, cacheWriteInput, reasoning, measuredOutput, measuredMs`。
- 只统计开启之后（`at ≥ 开始时间`）且 `at ≥ now − 120s` 的请求。历史扫描、重建索引、解锁后重扫都不补报。
- 按 `hash(source:sid:id)` 去重，跨文件同样只计一次。同一请求多次写入（Claude 流式分行）时，各字段只加 `max(0, 新值 − 已加值)`。时长从该请求首次开始算到最后一行，不能被后续行覆盖成 0。
- `input` 含缓存读写，`output` 含推理，与现有 `samples.inp/out` 相同。缓存写入量单独记录。
- `SpeedSample` 增加输入量，用同一个 `windowRate` 算 `totalTokS`。`outputTokS` 与界面上的速度来自同一批 trace。
- 模型名只发归一化后的公开 ID，对不上的一律写 `unknown`，原始名称不离开本机。
- 来源映射：`claude→claudeCode`、`desktop→claudeDesktop`、`dsh→deepseek`、`agy→antigravity`、`buddyai→workbuddyAi`、`grok→grokBuild`、`factory→droid`、`qodercli→qoderCli`、`codebuddy→codebuddyCode`、`openbit→openbitfun`、`command→commandCode`，其余同名。
- 锁屏和睡眠时 Clef 的采集本来就会暂停，此时发一次离开报告，解锁后开新窗口。

### 4.3 身份与签名

- P-256 密钥由 `node:crypto` 生成，签名用 `dsaEncoding: 'ieee-p1363'`。私钥存钥匙串，新增服务名 `${namespace}.report`，账户为服务 origin。状态文件 `live-report.json`（0600）只存 deviceId、昵称、开关和已确认的服务信息。
- 规范串为 `AGENTSPEED-V1`、方法、authority、path、秒级时间戳、nonce、deviceId、body 的 sha256，共八行，以 `\n` 连接。
- **如实标明来源**：User-Agent 为 `Clef/<版本> (macOS)`；`client.app` 按协议填常量 `AgentSpeed`，`client.version` 填 Clef 版本，并加一个扩展字段 `client.via: "Clef"`（协议要求接收端忽略不认识的字段）。集中在一个常量里，确认页写明这一点。

### 4.4 与 Agent Speed 互斥

启用后每 15 秒检查一次：进程 `AgentSpeed` 在运行，并且它的上报开关为真时，Clef 进入**待命**，发离开报告并停止上报。条件消失后自动恢复，不需要用户操作。

开关存放在偏好文件的 `report` 键里，是一段二进制数据，内容为 JSON，取其中的 `enabled`。没有名为 `report.enabled` 的键。解码只在内存里进行，除 `enabled` 外的字段不使用、不保存、不记日志。偏好里没有 `report` 键表示从未开启过上报，按未上报处理。

偏好文件读不出或解不开时同样待命，文案改为「无法确认 Agent Speed 是否在上报，Clef 暂时待命」。

### 4.5 调度与错误

按 METRICS 11.5 实现：启用期间每 500 ms 一个 tick，工作中按 `intervalSeconds`（≥ 5s），空闲按 `heartbeatSeconds`，10 分钟无活动发离开报告后静默。同一时间只有一个请求，瞬时失败 2 秒后重试一次，丢失的不补发。退出时离开报告最多等 1 秒。

| 响应 | 处理 |
| --- | --- |
| 2xx | 记录时间与名次，采纳 `intervalSeconds` |
| 429 / 503 带 Retry-After | 等待 5s–1h |
| `timestamp_out_of_window` | 用 `serverTime` 校正本次运行的时钟 |
| `unknown_device` | 重新注册，每小时最多一次 |
| `username_taken`、`username_invalid` | 停止并请用户改名 |
| `seq_conflict` | 新 run |
| `gone`、`forbidden`、`device_conflict`、`version_unsupported` | 停止并说明原因 |
| 连续 3 次其他 4xx | 停止，提示「该服务拒绝了上报」 |

**后台失败自动恢复。** 只有需要用户决定的问题才进入「需要处理」。网络不通、限流、服务端 5xx 一律显示「等待重试」并按退避自动重试，注册和重新注册也是如此。

**应用启动。** 已开启时先检查一次服务信息：有变化才请用户重新确认；检查失败就用已保存的服务信息继续，不进入确认页，也不改动已保存的开关。已暂停时不发任何请求。

**改名失败**不影响上报：继续用原昵称，弹窗保持打开并说明原因。**暂停和关闭**随时立即生效，会中断正在进行的检查、注册或改名，离开报告最多等 1 秒。

discovery 在选择服务、开启、应用启动和用户点重试时获取。响应上限 64 KB，禁止跨 origin 重定向。`api`、`terms` 或 `privacy` 变化后需要重新确认。

### 4.6 命令与状态

```ts
type ReportCommand =
  | {op:'read'|'open'|'check'|'disable'|'pause'|'resume'|'forget'|'preview'}
  | {op:'service'; url:string}
  | {op:'start'; username:string; sections:Sections}   // 用户在确认页点击开启
  | {op:'rename'; username:string}
  | {op:'sections'; sections:Sections}
type Status = 'off'|'checking'|'registering'|'active'|'idle'|'paused'|'standby'|'retrying'|'attention'
```

主进程经 `report` 频道推送完整状态。渲染进程拿不到私钥和签名。

**开启前的预览**：不生成 deviceId、run 或密钥，这些位置显示「开启后生成」，其余为当前真实数值，并注明这是示例。开启后显示真实的下一份报文。

**忘记此设备**：先二次确认，再请求服务端删除。成功后删除本机密钥和 deviceId 并关闭上报。失败时保留密钥，提供「重试」和「仅从本机移除」，后者说明服务端记录仍在。

## 5. 设置页

位置：设置 → 会话分组，「模型评测」之后，名称「实时上报 / Live reporting」。版式、字号、卡片、按钮沿用 ModelDial 的 `md-*` 类和 `--clef-*` 变量，`report.css` 只补缺少的部分。

1. **未开启**：标题行右侧为开关。一张介绍卡片，说明发送什么、不发送什么，按钮「设置实时上报」。
2. **开启确认**（同页展开）：服务卡片（名称、API 主机、说明、保留天数、条款、隐私、排行榜链接）→ 昵称与随机按钮 → 发送内容开关 → 真实报文预览 → 「开始上报」。
3. **上报中**：状态卡片（状态点、当前速度、最近送达时间、名次、暂停）→ 服务 → 昵称 → 发送内容 → 此设备（完整设备 ID 与复制按钮、密钥指纹前 8 位、忘记此设备）。设备 ID 取自已保存的状态，不依赖钥匙串，暂停、待命、等待重试和需要处理时都显示。
   暂停是普通按钮，不用主按钮样式。每个状态最多一个主按钮，没有需要推进的动作时就没有主按钮。
4. **待命**：状态卡片显示「Agent Speed 正在上报，Clef 待命」，说明避免重复计数以及如何切换。
5. **需要处理**：琥珀或红色状态，一句人话说明，加一个直接解决问题的按钮。不显示状态码或服务端原文。
6. **预览**：沿用 `md-overlay` 弹层，展示下一份报文，可复制，签名以省略号代替。

侧栏增加一项后，目录行高从 34px 调到 32px，标准窗口不出现滚动。深色主题下 `.md-scope .primary` 的白字对比度不足，改用设计变量里的主按钮文字色，「模型评测」页同步受益。

设计图为 PNG，放在 `docs/next/design/live-reporting/`：以上 6 个状态的中文浅色，加状态 3 的深色和 860 宽窄窗。

## 6. 验收

1. 关闭状态：无定时器、无网络请求、无钥匙串条目、worker 不建账本。
2. 上游向量中的签名规范串、昵称校验、调度用例全部通过，模型归一化通过上游 `tests` 中的适用条目。
3. 账本测试：流式增长、跨文件重复、历史扫描、解锁重扫、窗口增量之和等于总增量。
4. 本机回环假服务端到端：discovery → 注册 → 上报 → 改名 → 暂停 → 删除。服务端独立验签，并用上游 schema 的必填字段核对报文。
5. 报文中没有会话标题、路径、会话 ID、原始模型名、电脑名。
6. 互斥：假进程探测下能进入和退出待命。
7. `typecheck`、`lint`、`check:boundaries` 通过，桌面包测试集中跑一次。
8. 实机截图与设计图一致，中英文和深浅色无溢出。

**边界**：开发和测试只连回环假服务，不向 Codex Radar 发送任何请求，不改动 Agent Speed。真实上报由用户在设置页自行开启。
