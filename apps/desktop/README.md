# Clef 桌面

安装和验证命令见 [AGENTS.md](AGENTS.md)。开发入口为 `pnpm dev`。版本来自仓库根 `package.json`，由 electron-vite 注入窗口，electron-builder 读取同一字段生成包元数据。

主进程通过本机 Wire 订阅 clefd 的运行和待办计数，设置写入本地 JSON。部署口令和执行端密钥保存在 [macOS 钥匙串](../../packages/keychain/README.md)，设置只保存引用。生成手机配对码时由引擎监听所选网卡并记住端口。两端核对六位数字，手机保存回执后引擎才保存设备密钥。已配置中继时引擎主动连接，桌面可查看状态。

引导使用引擎的执行端检测。用户可以选择项目，将 MCP 写入该项目的 `.codex/config.toml` 或 `.mcp.json`。执行端重开后加载配置。开发时需先构建引擎，生成 `dist/mcp.js`。终端由引擎和现有 CLI 共用的 host 持有，只推送选中标签的字节流。重新订阅时补发缺失部分，超出 4 MiB 的部分显示缺少的字节数。

关窗保留托盘和通知。完全退出只断开桌面连接，不终止任务或终端。登录启动和全局快捷键默认都关闭。托盘左键打开计数菜单，右键打开系统菜单。通知答复通过引擎原有的 DecisionKey 结算。应用菜单和托盘可打开软件更新，检查版本或选择带签名的本地更新包。窗口展示引擎的实际版本和待核对轮次。签名、恢复和演练流程见[本机更新](../../packages/updater/README.md)。

发布包默认使用 ad-hoc 签名，关闭公证与 RunAsNode。plist 以传入的 App Resources 目录为基准，约定独立 Node 位于 `node-runtime/bin/node`，引擎入口为 `clefd/index.js`。打包从固定版本 Node 和 packages/engine/dist 取文件，协议版本取自 contracts。随包 `clefd/install.mjs` 在用户执行安装时写入并加载服务。

## 会话总览与实时输出

打开应用进入按运行分组的会话列表。菜单栏只显示透明背景的 Clef 图标。点击图标可查看与主窗口同步的运行中和待处理数量。待决定筛选也列出已完成但工作树仍需处理的会话。工作树操作先向引擎取预览，确认时交回原预览。按钮和普通文字回复分别提交明确的决定类型。

主进程通过 `overview` 的 `sessionSummary` 投影获取运行、父子会话、执行端、状态、用时与工作区。当前会话订阅 `session/<id>`，接收 `sessionTurn`、Decision、消息块和命令输出引用。实时会话只订阅当前页，最多八个会话。窗口被遮挡或最小化时保留当前页及其订阅，翻页或离开视图时释放不再需要的订阅。恢复订阅时提交上次完整游标。跨代或回放窗口不足时，按固定水位收齐快照。实时命令字节由 `output.get` 按偏移补差，补丁用 `item.get` 按需读取。

在本包内依次执行 `pnpm --filter @clef/engine build`、`pnpm build` 和 `pnpm test:e2e`。测试使用临时 HOME、Git 仓库、隔离引擎和生产 Electron 窗口。它回放 [Codex 录制帧](../../packages/providers/test/fixtures/codex.json)，在放行完成帧之前检查实时文本，并覆盖审批、处理人、工作树预览、补丁、中断和启动错误。批准后在临时工作树写入 printf 的实际输出，不确认合并或放弃。执行 `node tests/e2e.mjs --screenshots` 会从同一流程更新[浅色与深色设计图](../../docs/next/design/desktop/)。

共享颜色、字号、间距和圆角从 `@clef/design-tokens/css` 引入。手机端可从 `@clef/design-tokens` 导入 `colors.light`、`colors.dark`、`fontSize`、`spacing` 与 `radius`。修改 [index.ts](../../packages/design-tokens/index.ts) 后运行 `pnpm --filter @clef/design-tokens generate` 同步 CSS。

会话详情、差异、设置和终端均按需加载。xterm 与 WebGL 使用已安装的浏览器 ESM，首屏和普通文字会话不加载这两个模块。首屏、按需分块和外部 ESM 的上限见[工程预算](../../docs/next/perf-baseline.md)。

## 直接依赖

精确版本见本包清单。TypeScript 与 Playwright 为 Apache-2.0，其余下列外部依赖为 MIT。

| 依赖 | 用途 |
| --- | --- |
| electron | 桌面窗口、托盘、沙箱与 IPC。锁定 [稳定版](https://releases.electronjs.org/releases/stable)，同步固定 Chromium 与内置 Node 的版本。 |
| electron-vite、vite | 分别构建主进程、沙箱可读的 CommonJS preload 与 React 页面。 |
| react、react-dom | 用同版本 React 19 和 DOM 渲染器实现总览、详情和设置页。 |
| @tanstack/react-virtual | 虚拟化总览、会话时间线和差异行。 |
| @xterm/xterm、@xterm/addon-webgl | 渲染命令输出，只为可见终端启用 WebGL。 |
| zod | 在主进程对 JSON 请求逐方法校验。 |
| plist | 序列化 launchd 属性表，处理 XML 路径转义。 |
| electron-builder | 描述 macOS 签名、协议注册和 Electron fuses。 |
| typescript、@types/node、@types/react、@types/react-dom | 静态检查，类型主版本跟随内置 Node 和 React。 |
| vitest | 单线程验证 IPC、设置、隔离标识和 plist。 |
| @xterm/xterm、@xterm/addon-webgl、@xterm/addon-fit | 按需载入终端、WebGL 和尺寸适配。 |
| qrcode-generator | 主进程生成一次性邀请二维码。 |
| playwright-core | [隔离运行桌面端到端测试和截图](../../docs/next/design/desktop-shell/README.md)。 |
