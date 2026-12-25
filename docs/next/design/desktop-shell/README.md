# 桌面外壳验证

在 macOS 上将 Node 24.23.0 放在 PATH 首位，从仓库根目录运行以下命令。

```sh
npx --yes pnpm@10.34.10 install --frozen-lockfile
npx --yes pnpm@10.34.10 --filter @clef/engine build
npx --yes pnpm@10.34.10 --filter @clef/desktop build
node apps/desktop/tests/shell.e2e.mjs
```

| 截图 | 场景 |
| --- | --- |
| [首次设置](onboarding.png) · [通用设置](settings.png) | 合成 Codex 和 Claude 检测结果，选择临时项目，验证项目级 MCP、登录启动和快捷键交互。 |
| [终端](terminal.png) | 两个真实 node-pty 进程，xterm.js WebGL 渲染。用 stty 核对窗口前后尺寸，后台标签补发输出，关闭后核对 PID。 |
| [托盘菜单](tray-menu.png) | Electron Tray 点击后打开的计数窗口。 |
| [通知](notifications.png) | 项目通知在「设置 → 项目」中开关，已读动态在「需要你」底部。通过 Electron Notification 的 action 和 reply 事件直接处理审批和提问，另一次由 mobile 客户端先答。 |
| [回滚](rollback.png) · [升级](updates.png) | 临时签名应用包在试运行失败后恢复，再切换服务版本。重开后可见四项任务，核对原 PTY 和 MCP 客户端操作回执。 |

测试入口只在临时 HOME 中运行。文件对话框、登录项、全局快捷键、系统通知的显示和移除均由测试入口接管。深链通过 open-url 事件注入。测试在收到 relaunch 请求后由 Playwright 再次启动同一份 Electron 界面，所以更新图中的桌面构建版本与引擎版本分别显示。未调用系统注册，也未测试线上发布检查。配对测试使用回环 WebSocket、Wire 双端握手和内存钥匙串。

会话深链接收 `<scheme>://session/<sessionId>`，审批接收 `<scheme>://decision/<resultId>`。scheme 来自 `@clef/product`。总览接入时监听窗口的 `clef:open-session` 事件，读取 `detail.sessionId` 并调用 `preventDefault()` 即可接管跳转。保留渲染入口的 `onPanel` 懒加载注册。
