# Clef

**面向 Apple 芯片 Mac 的本地优先 AI Agent 编排器、iPhone 协同端与原生低延迟远程控制工具。**

`v1.0.0` · `Build 10120` · `Wire v41` · [English](README.md)

---

Clef 将多执行端编程 Agent 统一托管在本地后台引擎（`clefd`）之上：你可以在一个主会话中并行派发子任务、在独立 Git 工作树中审阅文件差异与检查结果后再合并；关闭桌面窗口后任务持续运行；离开电脑时既可通过配对的 iPhone 或局域网浏览器实时跟进与审批，也可以直接远程控制 Mac 屏幕与键鼠。

## 核心能力

- **对话与审阅**支持在对话中查找、按提问跳转，还能一次发送多条批注。额度用完时保留排队消息，审批 Claude 方案时可查看全文。
- **实时会话**按会话数调整布局，显示本轮进度、用时和操作数。处理过的审批和回答回到对话过程里。悬浮窗显示当前步骤，自动跟随最新输出，上翻时暂停跟随。
- **对话记录**可查看外部主会话和多级子代理的完整过程。每轮结束后自动收起操作和思考，派发过任务的外部主会话默认在本机保留副本。支持读取 Codex 压缩记录，按记录中的截止位置拼接分段，分叉会话也能看到分叉前的对话。
- **扩展**包括模型评测、实时上报、手机与中继、远程控制、用量与额度，可在各自的设置页启用或停用，停用后保留数据。
- 在 **设置 → 模型评测** 中可开启 [ModelDial 能力榜单](https://modeldial.com/leaderboard/coding)和[稳定监测](https://modeldial.com/status)。电脑匿名读取公开数据，不发送会话、账号或密钥。群体表现不能用于判断个人账号是否降档。编排建议可带入草稿，派发前需确认。对外分发前请核对[数据许可](https://modeldial.com/data-license)。
- 在 **设置 → 实时上报** 中可用昵称分享生成速度和用量。默认关闭，开启前可预览发送内容。Agent Speed 正在上报时，Clef 自动待命。

- **多执行端本地编排**：统一调度 Codex、Claude Code、Antigravity、OpenCode、Pi 与 DSH。桌面窗口关闭不中断执行，本地引擎 `clefd` 持续维护任务账本与输出流。
- **工作树隔离与审阅合并**：支持在独立 Git 工作树中执行修改，按轮次查看差异与检查状态后再确认合并；支持分叉、回退，以及阻塞审批与内联快捷选项回复。
- **手机对话**在段落间用一行小结概括操作，点开可看明细。正常结束后，过程收成「已处理 …」，下方保留结果和文件改动。
- **端到端加密 iPhone 协同与同步**：在局域网或 Tailscale 下通过 2 分钟有效期的扫码邀请与 6 位验证码双向确认配对。实时消息流、审批确认、快捷回复、标题、分组、置顶、归档、手动排序与「已了解」状态在控制设备间同步；支持受信任 HTTPS 局域网网页端与自建 WSS 中继。
- **原生 iPhone 控制 Mac（Remote Control）**：基于 Swift 原生构建（`ScreenCaptureKit`、`VideoToolbox`、`CGEvent`、`AVSampleBufferDisplayLayer`），支持直连与 `/clef-remote` 端到端加密中继：
  - 硬件加速 HEVC / H.264 Retina 画面推流（匹配显示器实际刷新率、原生全屏零拷贝直通、GPU 本地丝滑缩放平移）
  - 触控模式与精密触控板模式（双指惯性滚动、三指切桌面 / 调度中心手势、外置快捷键栏）
  - 极低功耗设计：未连接时零周期定时唤醒；关闭画面进入纯触控板模式后立即释放采集、编解码与 60Hz 光标轮询
  - 隐私屏、远程锁屏/解锁、Mac 端离线语音听写、双向剪贴板与断点续传文件传输
- **CLI 与 MCP 编排接口**：内置 `clef` 命令行工具与 stdio MCP 服务（`agent_start`、`agent_batch`、`agent_wait`、`agent_reply`、`agent_view`、`agent_finish_run`），便于脚本化或主代理协同调用。

## 系统架构

```text
┌───────────────────────────── macOS (Apple silicon) ─────────────────────────────┐
│                                                                                 │
│  Clef.app (Electron 桌面壳)  ◄── Unix IPC ──►  clefd (LaunchAgent · Wire v41)   │
│       │                                          ├── 执行端适配 (Codex/Claude…) │
│       │ stdio JSON-RPC                           ├── SQLite 账本与输出归档      │
│       ▼                                          ├── CLI 与 MCP 服务            │
│  clef-remote-host (Swift)                        └── 手机 / 浏览器协同网关      │
│  ScreenCaptureKit · VideoToolbox · CGEvent                    ▲                 │
│       ▲                                                       │                 │
└───────┼───────────────────────────────────────────────────────┼─────────────────┘
        │ 端到端加密 (局域网 / Tailscale / /clef-remote WSS)     │ 端到端加密
        ▼                                                       ▼
              iPhone 客户端 (Expo / React Native + 原生 ClefRemoteKit)
```

### 仓库结构

| 目录 | 职责说明 |
| --- | --- |
| `apps/desktop` | macOS Electron 桌面端壳、渲染层界面、设置页与远控桥接 |
| `apps/mobile` | iPhone 客户端（Expo / React Native）及原生 `clef-remote` 模块 |
| `packages/contracts` | 共享 Zod 契约、手机和桌面协议（`PROTOCOL_VERSION = 41`）及 [CLI 和 MCP 本机兼容规则](packages/contracts/README.md) |
| `packages/engine` | 本地后台引擎（`clefd`）、账本存储、状态投影、手机网关与文件工具 |
| `packages/providers` | 多执行端协议适配器与流式解析器（Codex、Claude Code、Antigravity 等） |
| `packages/mcp` | 内置 stdio MCP 服务与编排技能说明 |
| `packages/relay` | 自建零知识 WSS 中继（`/clef` 与 `/clef-remote` 二进制房间） |
| `packages/remote-kit` | 跨端共享 Swift 加密、帧协议、手势引擎、视频抗丢包与码率控制 |
| `packages/remote-host` | macOS ARM64 原生远程控制服务进程（`clef-remote-host`） |
| `packages/remote-bridge` | 远控进程生命周期管理与局域网 / Tailscale 候选地址探测 |

新增扩展时，在 `apps/desktop/src/extensions/<id>/` 下编写 `manifest.ts`（名称、依赖和数据清单）、`main.ts` 和 `renderer.tsx`，在上级目录的 `main.ts` 和 `renderer.ts` 各加一行导出。需要引擎支持时，在 `packages/engine/src/extensions/<id>/` 下实现，并在上级目录的 `index.ts` 登记一行。

## 安装与更新（Apple 芯片 Mac）

请将 `Clef.zip`、`Clef.app.sig` 和 `SHA256SUMS` 放在同一目录，在该目录中执行以下命令完成校验与安装。

```sh
shasum -a 256 -c SHA256SUMS
ditto -x -k Clef.zip .
res="$PWD/Clef.app/Contents/Resources"
codesign --verify --deep --strict "$PWD/Clef.app"
"$res/node-runtime/bin/node" "$res/clefd/install.mjs"
```

安装脚本会将应用部署至 `/Applications/Clef.app`，注册当前用户的 LaunchAgent `com.clef.clefd.v41` 并启动应用。应用内已完整打包 Node `24.23.0`、`clefd`、`clef-remote-host`、`clef` CLI 与 MCP 服务。

后续版本可通过应用内更新器升级（选择本地更新包时需保留同级 `Clef.app.sig`）。更新器会校验签名、等待活跃任务排空，并保留回滚快照直至新版本激活成功。

启动时，Clef 会检查已接入客户端的集成配置。有变更时，点击**立即更新**会先备份再更新所列项目，选择**稍后**则不再重复提醒同一批变更。也可以在 **设置 → 集成 → 客户端集成更新** 中一键更新或撤销上次更新。更新后重新打开相关客户端即可加载新配置。新派发和审查默认沿用执行端的权限配置，调用方或工作流明确指定权限时按指定值执行。

## 快速上手

### 1. 配置执行端并启动任务

1. 打开 **设置 → 执行端**，检查本地 CLI、登录状态与模型配置。
2. 选择项目目录或临时工作区新建聊天；如需隔离改动再审阅合并，可启用独立 Git 工作树。
3. 在会话中派发子任务、处理阻塞审批或点击内联快捷回复，查看文件差异和检查状态后再确认合并。外部 Antigravity 主会话在 Clef 内为只读视图。

在 **设置 → 项目** 管理各项目的通知，在 **需要你** 底部查看已读动态。更新、存储和诊断在 **设置 → 维护**。

### 2. 配对 iPhone、局域网网页与自建中继

1. 安装 [iPhone 客户端](apps/mobile/README.md)，电脑引擎支持 **Wire v21–v41** 的客户端配对（模型评测摘要需两端均支持 **v24**）。
2. 确保设备位于同一局域网或 Tailscale 网络，在 Mac 打开 **设置 → 手机与中继** 生成邀请，2 分钟内扫码并核对 6 位验证码完成双向确认。
3. 局域网浏览器控制可参考 [apps/mobile/README.md](apps/mobile/README.md) 配置 `phone-https.json` 与受信任 HTTPS 证书。
4. 首次直连配对完成后，如需公网远程使用，可部署 [自建中继](deploy/relay/README.md) 并在 Mac 端填写 WSS 地址与部署密钥。

### 3. 开启手机远程控制 Mac

1. 在 Mac 打开 **设置 → 远程控制**，启用该扩展，授权已配对的 iPhone，并授予系统 **屏幕录制** 与 **辅助功能** 权限（如需离线听写可一并授予 **语音识别**）。
2. 在 iPhone 打开 **设置 → 设备与连接**，点击对应电脑卡片上的 **控制电脑** 即可连接。
3. 在远控工具栏 `···` 中可随时切换高清画面与零视频消耗的 **仅触控板模式**、调整画质预设、开关隐私屏或进行文件与剪贴板互传。

## 同步与永久删除机制

- **跨端同步**：会话标题、分组、置顶、归档、手动排序及「已了解」状态在控制设备间实时同步。「已了解」仅消除提醒，不替代审批或合并决策；只读设备上的确认仅保留在本地。
- **永久删除**：归档仅用于隐藏会话；**永久删除不可撤销**，会停止运行中的任务并同步清理 Clef 账本中的记录与关联子会话（若存在未解除依赖的任务则拒绝删除）。项目源码、外部客户端原生历史与包含未保存改动的工作树会被保留；干净的独立工作树与未共享临时目录可能会被清理。

## CLI 与 MCP 调用

### 命令行（CLI）

```sh
export PATH="/Applications/Clef.app/Contents/Resources/clefd:$PATH"
clef list-sessions --json
clef start --run-id review-1 --provider codex --prompt "Review the test coverage"
clef wait --run-id review-1 --json
```

### MCP 服务

可在 **设置 → 集成** 中一键预览并写入配置，或手动合并以下 stdio 配置到对应客户端：

```json
{
  "mcpServers": {
    "clef": {
      "command": "/Applications/Clef.app/Contents/Resources/node-runtime/bin/node",
      "args": ["/Applications/Clef.app/Contents/Resources/clefd/mcp.js"]
    }
  }
}
```

使用 `agent_start` / `agent_batch` 发起任务，携带返回的游标调用 `agent_wait` 零轮询等待，配合 `agent_reply`、`agent_view` 与 `agent_finish_run` 完成编排闭环，详见 [packages/mcp/SKILL.md](packages/mcp/SKILL.md)。

## 从源码构建

环境要求：**Apple 芯片 macOS**、**Node 24.23.0**、**pnpm 10.34.10** 及 **Xcode Command Line Tools**（Swift 工具链）。

```sh
pnpm install --frozen-lockfile
pnpm version:check
pnpm check:protocol
pnpm check:boundaries
pnpm typecheck
pnpm lint
pnpm check:artifacts
```

运行以下命令仅构建本地签名的 `.app`。脚本自动选用有效的 `Apple Development` 证书，避免重编后 macOS 权限失效。未找到证书时默认报错退出。显式设置 `CLEF_ALLOW_ADHOC=1` 可允许回退到 ad-hoc 临时签名，设置 `CLEF_MAC_SIGN_IDENTITY=-` 可直接指定临时签名。

```sh
CLEF_APP_ONLY=1 bash scripts/package.sh
```

构建完整发行包（`Clef.zip`、`Clef.app.sig`、`SHA256SUMS`）需通过受保护环境变量 `CLEF_UPDATE_PRIVATE_KEY` 传入匹配的 PEM 私钥：

```sh
bash scripts/package.sh
```

默认输出路径为 `/private/tmp/clef-release/`。更多细节见 [scripts/README.md](scripts/README.md) 与 [docs/next/protocol.md](docs/next/protocol.md)。

## 安全设计

- 中继部署密钥与设备凭据保存在系统钥匙串中；每台设备的远控认证密钥由 `clefd` 在内存经 HKDF 派生，不落盘明文存储。
- 手机协同与远程控制全链路端到端加密（`X25519` + `ChaCha20-Poly1305` / `HKDF-SHA256`），覆盖局域网直连、Tailscale 与自建中继。
- 桌面端启用 Electron Fuses（`OnlyLoadAppFromAsar`、`EnableEmbeddedAsarIntegrityValidation`，禁用 `RunAsNode` 与调试参数），防止运行时篡改。
