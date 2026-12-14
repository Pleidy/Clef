# Clef 1.0.0

**Build 10024 · Wire v19** · [English](README.md)

Clef 在 Mac 上运行编程任务。你可以在一个主会话里派发子任务，查看各执行端的进度、差异和检查结果，再决定是否合并。关闭桌面窗口后，本地引擎继续运行，离开电脑时也可以用配对的 iPhone 答复问题或审批。

![会话总览](docs/design/release/overview.png)

## 在 Apple 芯片 Mac 上安装和更新

下载 macOS arm64 发行包。此构建采用临时签名，未经 Apple 公证。在包含 `Clef.zip` 和 `SHA256SUMS` 的目录中校验文件并安装。

```sh
shasum -a 256 -c SHA256SUMS
ditto -x -k Clef.zip .
res="$PWD/Clef.app/Contents/Resources"
codesign --verify --deep --strict "$PWD/Clef.app"
"$res/node-runtime/bin/node" "$res/clefd/install.mjs"
```

安装器将应用复制到 `/Applications/Clef.app`，注册当前用户的 LaunchAgent `com.clef.clefd.v19` 并打开应用。应用内含 Node、引擎、终端宿主、CLI 和 MCP 服务。

后续构建可在应用内检查并更新。选择本地更新包时，将 `Clef.app.sig` 放在解压后的应用旁。更新程序会验签、等待任务结束，并保留回滚快照直至新版本激活成功。

## 开始第一个任务

1. 在设置里检查执行端 CLI，完成登录并选好模型配置。支持 Codex、Claude Code、Antigravity、OpenCode、Pi 和 DSH，具体功能取决于执行端。
2. 选择项目或临时工作区，新建聊天并描述需求。需要单独审阅修改时，可选择独立 Git 工作树。
3. 在会话中派发子任务、回答问题，查看文件差异和检查结果后再确认合并。外部 Antigravity 主会话在 Clef 内只读。

![会话详情与文件变更](docs/design/release/session.png)

![执行端与工作区设置](docs/design/release/settings.png)

## 连接 iPhone、局域网网页和自建中继

安装配套的 [Wire v19 手机端](apps/mobile/README.md)。让设备接入同一局域网或 Tailscale 网络，在 Mac 的「设置 → 手机与中继」生成邀请。两分钟内扫码，核对六位数字并在两端确认。可随时将设备设为只读或撤销授权。

按[手机端说明](apps/mobile/README.md)配置 `phone-https.json` 和受信任的 HTTPS 证书后，可以用局域网浏览器查看聊天，控制设备还可新建或回复。首次直连配对完成后，如需远程访问，可部署[自建中继](deploy/relay/README.md)，在 Mac 上填写 WSS 地址和部署密钥。部署密钥保存在 Mac 钥匙串中，手机使用单独签发的凭据。

## 同步与永久删除

标题、分组、置顶、归档、手动排序和「已了解」在控制设备间同步。「已了解」只消除提醒，审批和合并仍需明确答复。只读设备上的确认仅在本机生效。

暂时隐藏聊天可选择归档。**永久删除无法撤销**，会停止任务，同步删除 Clef 中的聊天及关联子会话。若其他任务仍依赖目标任务，删除会被拒绝。项目源码、外部客户端原生历史和有改动的工作树会保留。干净的独立工作树及未共享的临时目录可能被清理，请先保存需要的文件。

## CLI 与 MCP 编排

在项目目录中运行以下命令，查看会话、启动任务并等待结果。

```sh
export PATH="/Applications/Clef.app/Contents/Resources/clefd:$PATH"
clef list-sessions --json
clef start --run-id review-1 --provider codex --prompt "Review the test coverage"
clef wait --run-id review-1 --json
```

在「设置 → 集成」中预览并应用配置，重启对应客户端。手动配置 stdio 时，将以下内容合并到客户端配置。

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

使用 `agent_start` 或 `agent_batch` 派发任务。再次调用 `agent_wait` 时传回上次的游标。使用 `agent_reply` 答复、`agent_view` 查看报告、`agent_finish_run` 结束运行。详见[编排示例](packages/mcp/SKILL.md)。

## 从源码构建

在 Apple 芯片 Mac 上使用 Node 24.23.0 和 pnpm 10.34.10。生成发行包前，通过受保护的环境变量 `CLEF_UPDATE_PRIVATE_KEY` 提供与验签公钥匹配的 PEM 私钥。

```sh
pnpm install --frozen-lockfile
pnpm version:check
pnpm check:protocol
pnpm check:artifacts
bash scripts/package.sh
```

默认输出目录为 `/private/tmp/clef-release/`。另见[构建检查](scripts/README.md)和[协议说明](docs/next/protocol.md)。
