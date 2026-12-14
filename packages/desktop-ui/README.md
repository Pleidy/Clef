# 桌面内容与输入组件

React 19 渲染进程组件。预览使用合成数据，不连接引擎。包内不访问文件系统或引擎套接字，也不创建订阅。

## 接入

本包已接入根工作区、桌面依赖和渲染进程允许列表。依赖统一使用根锁文件。以下按组件列出桌面接线约定。

从包入口导入的五个组件均为 `React.lazy`。在现有详情窗格的 Suspense 边界内按需挂载，保留稳定的轮次 key。也能对 `/messages`、`/diff`、`/usage`、`/composer`、`/sessions` 子路径使用动态 import，均为默认导出。按需载入对应 CSS。每个组件支持 `locale="zh-CN" | "en"` 和 `theme="light" | "dark"`，省略主题跟随系统。

```tsx
import { Suspense } from 'react'
import { MessageBlocks, Usage, DiffViewer, Composer, SessionManager } from '@clef/desktop-ui'

<Suspense fallback={null}>
  <MessageBlocks key={turn.turnId} blocks={blocks} tools={tools} decisions={decisions}
    images={images} onDecision={openDecision} onLink={openLink} />
  {showPatch && <DiffViewer files={changes.files} patch={patch} onComment={addComment} />}
  <Usage usage={turn.usage} elapsedMs={elapsedMs} />
  <Composer {...composerProps} />
  <SessionManager records={records} selected={selected} onSelect={select} onManage={manage} />
</Suspense>
```

## 渲染数据

- 从 `@clef/desktop-ui/blocks` 导入 `BlockStream`、`blockKey`。每轮一个实例。按到达顺序 `push(frame)`，返回 `gap` 时向订阅层请求缺失块或完整投影。将新快照 `snapshot()` 交给 `blocks`，活动流按动画帧批量发布即可。也可直接传不可变的帧数组。四元组和版本判重，不按文本去重。相邻同消息文本块精确拼接，围栏可跨块。不要按版本重建组件。
- `tools` 按 `blockKey` 提供 `ToolDetail`，含状态、开始和结束毫秒、错误、输出。工具块的文本，需补充结构化状态、计时和命令 ID，命令输出由 `output.get` 或活动流提供。失败和等待工具保留，另传本轮 `Decision[]` 以显示待办。`onDecision` 打开所属决策卡。图片从 `Artifact(kind=image)` 按引用取回，交给 `images` 的 src 应符合桌面 CSP。Markdown 不注入原始 HTML，不自动加载模型给出的图片 URL。
- 使用 `item.get` 读取 `changes/<turnId>`，按 `TurnChanges.diffRef` 分页取回 UTF-8 Git 补丁，文件顺序采用同轮 `changes.files`。可选 `onComment(path, line, side)` 交回当前尝试。大补丁、代码和命令输出只挂载可见行及预读行，长正文和长列表按动态高度虚拟化。高亮按行处理，多行语法的跨行着色有限。
- 每轮独立传入 `Turn.usage`，可补充 `elapsedMs`、上下文、额度、重置时间、估算费用和账单。缓存读取和写入单列，不重复计入输入输出之和。缺值显示未知。

## 回调与引擎缺口

接口定义在 [ComposerProps](src/composer.tsx)、[Submission](src/drafts.ts)、[SessionsProps](src/sessions.tsx) 和 [Management](src/records.ts)。主进程只需暴露有明确用途的桥接方法。下表中的“需补”标注桌面接入需求，Wire v4 命令见[协议](../../docs/next/protocol.md)。

| 回调或数据 | 接入方式 |
| --- | --- |
| `capabilities(model)` | 从当前路由取得实际模型能力，限制后的权限档由上游给出。未配置权限时优先使用可用的 `full-access`。 |
| `findFiles(sessionId, query)` | 需补项目文件查询，返回匹配的项目相对路径。项目归属与实际路径解析由桌面文件服务负责。 |
| `onUpload(sessionId, file)` | 需补附件导入，返回持久 `{ id, name, image, thumbnail? }`。缩略图使用可解析的本地引用。草稿按会话存入 localStorage，保存文字、相对路径、附件元数据与执行参数。 |
| `onSubmit(message)` | 新任务映射 `dispatch`，续接映射 `resume`，传原会话与尝试 ID、prompt、附件 ID，忙时携带 queue 或 steer。v4 支持续接、排队和插话。桌面需对接附件、文件引用与执行端命令。仅在明确失败时 reject，送达不明时由调用方按 operationId 查询回执。 |
| `queue`、`onQueueChange` | 只传当前会话未发项。对客户端 Outbox 调用 `messages/edit/withdraw`，操作后更新队列。若项已入引擎队列，需补按 operationId 修改、撤回和投影。 |
| `onStop`、`onDictate` | 前者接 `stop` 的 sessionId 目标，后者由可用的桌面听写服务返回文字。 |
| `records`、`onManage` | 以 sessionId 定位，补齐标题、项目名、来源、更新时间、置顶、失败、活动子任务数与未合并工作树状态。外部来源只提供重命名，原生子代理只读。重命名用 `nameSession`，需补 pin、archive、delete、undo。删除返回 `{ undoId, expiresAt }`，到期时间为毫秒，撤销携带原凭据。归档与删除分开，操作成功后用最新投影更新列表。 |

输入区 Enter 发送或插话，忙时无插话能力则排队。Alt+Enter 排队，Shift+Enter 换行。补全菜单支持方向键、Enter、Tab 和 Escape。失败时仅回填尚未编辑的输入框，已有新内容时保留独立失败项。

## 复现

使用 Node 24.23.0。在根目录执行 `npx --yes pnpm@10.34.10 install --frozen-lockfile` 后，进入本目录执行以下命令。浏览器可通过 `PLAYWRIGHT_BROWSERS_PATH` 安装到独立临时目录。

```sh
../../node_modules/.bin/tsc --noEmit
../../node_modules/.bin/oxlint --threads=1 src test preview
../../node_modules/.bin/vitest run --pool=threads --maxWorkers=1 --no-file-parallelism test/desktop-ui.test.ts
node node_modules/vite/bin/vite.js build
node node_modules/playwright-core/cli.js install chromium --only-shell
node preview/screenshots.mjs
node preview/measure.mjs
```

交互预览运行 `node node_modules/vite/bin/vite.js`。Playwright 在独立浏览器上下文中覆盖 40 个状态、两套主题，输出到 [设计图目录](../../docs/next/design/desktop-ui/)。截图脚本同时验证终稿复用代码节点、十万行虚拟化、纯附件、模型能力变化、队列、草稿回填和会话管理。

## 独立构建字节数

独立生产构建以组件入口为输入，复用宿主 React，不含预览页。下表列出每个文件未压缩字节。入口与 Vite 预加载助手合计 2,946 B，所有文件合计 172,954 B。挂载后按[首屏和异步分块预算](../../docs/next/perf-baseline.md)实测桌面增量。

| 文件 | JS (B) | CSS (B) |
| --- | ---: | ---: |
| index | 1,229 | — |
| preload-helper | 1,717 | — |
| messages | 6,913 | 2,150 |
| markdown | 42,927 | 2,224 |
| highlight | 59,621 | — |
| diff | 3,058 | 992 |
| usage | 1,544 | 719 |
| composer | 13,399 | 2,755 |
| sessions | 9,018 | 2,457 |
| ui | 1,436 | 3,483 |
| virtual | 15,448 | — |
| lines | 611 | — |
| check | 110 | — |
| chevron-down | 114 | — |
| clock-3 | 352 | — |
| trash-2 | 537 | — |
| x | 140 | — |
