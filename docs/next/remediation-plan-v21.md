# Clef 项目排查与修复方案（Wire v21 工作区审计）

- **审计日期**：2026-12-15
- **项目基线**：Clef `v1.0.0`（`series: r2`、`buildNumber: 10025`、`HEAD = 41b4bc8`）
- **当前工作区状态**：37 个已修改文件（`+943 / -206`）、1 个未追踪文件（`packages/contracts/test/snapshots/v21.json`），主要涉及 Antigravity 外部会话实时状态/文件变更展示、桌面端与移动端 Markdown 链接渲染，以及协议版本从 Wire `v20` 升至 `v21`。
- **说明**：本次排查基于源码、配置与未提交 diff 的两轮全量静态审计（涵盖桌面端、移动端、引擎、`provider-admin`、`updater`、`remote-bridge`、`relay` 与构建脚本）；所有修复落地后，需在本机终端执行第 5 节的完整 `pnpm` 校验套件。

---

## 1. 问题项总览（共 12 项）

| 编号 | 优先级 | 问题摘要 | 涉及文件 | 是否变更协议 |
| --- | --- | --- | --- | --- |
| #1 | **P0 安全** | 桌面端 `openLink` 直接对任意 `file://` 调用 `shell.openPath`，存在任意文件执行风险 | `apps/desktop/src/main/shell.ts`、`apps/desktop/src/main/routes.ts`、`apps/desktop/tests/shell.test.ts` | 否 |
| #2 | **P1 缺陷** | Antigravity 日志解析中 `pending` 队列在 `findIndex === -1` 时误消费队首并污染状态 | `packages/provider-admin/src/history.ts`、`packages/provider-admin/test/admin.test.ts` | 否 |
| #3 | **P1 稳定性** | 主进程打开终端时对 `summaries` 查询使用非空断言 `!`，查不到时抛出未捕获 `TypeError` | `apps/desktop/src/main/index.ts` | 否 |
| #4 | **P1 竞态** | `preload` 层 `watchExternal` 未校验推送事件中的 `nativeId`，切会话时可能串扰刷新 | `apps/desktop/src/preload/index.ts` | 否 |
| #5 | **P2 一致性** | 协议已升至 Wire `v21`，但中英文 README 仍为 `v20` 且 `v21.json` 未纳入 Git 跟踪 | `README.md`、`README.zh-CN.md`、`packages/contracts/test/snapshots/v21.json` | 否（对齐现状） |
| #6 | **P2 规范** | 单元测试硬编码开发者本机路径；打包脚本硬编码个人 Apple Team OU | `packages/provider-admin/test/admin.test.ts`、`scripts/package.sh` | 否 |
| #7 | **P2 规范** | 根目录运行时目录 `.clef/` 未加入 `.gitignore`，存在误提交风险 | `.gitignore` | 否 |
| #8 | **P1 缺陷** | 更新器 `update()` 失败且未触发回滚时，错误上报 `phase: 'updated'` | `packages/updater/src/index.ts` | 否 |
| #9 | **P1 稳定性** | `remoteBridge.stop()` 缺少已退出判空与超时兜底，可能阻塞桌面端 `will-quit` 退出 | `packages/remote-bridge/src/index.ts`、`apps/desktop/src/main/index.ts` | 否 |
| #10 | **P2 边界** | `tailscale()` 解析 JSON 时未防御 `TailscaleIPs` 为 `null` 或非数组，导致误判 `failed` | `packages/remote-bridge/src/index.ts` | 否 |
| #11 | **P2 连接** | 远控中继 `RemoteRooms` 心跳超时断开使用 `socket.close()`，半开死连接释放偏慢 | `packages/relay/src/remote-rooms.ts` | 否 |
| #12 | **P2 文档** | 中英文 README 中继路径写为 `/relay`，与实际代码与反代配置 `/clef` 不一致 | `README.md`、`README.zh-CN.md` | 否 |

---

## 2. 逐项详细修复方案

### #1（P0 · 安全）桌面端 `openLink` 存在任意本地文件执行风险

#### 问题位置
- `apps/desktop/src/main/shell.ts:66-73`
- `apps/desktop/src/main/routes.ts:16-21`
- `packages/desktop-ui/src/markdown.tsx:76-81`

#### 根因与触发路径
1. `packages/desktop-ui/src/markdown.tsx` 会把任意 `file://` Markdown 链接渲染为可点击按钮，点击后调用 `window.clef.openLink(href)`。
2. `apps/desktop/src/main/shell.ts` 收到 `openLink` 后：
   ```ts
   case 'openLink': {
     const route = parseRoute(call.href)
     if (route) return navigate(route)
     if (/^https?:\/\//i.test(call.href)) return shell.openExternal(call.href)
     const path = localFile(call.href)
     if (path && (await stat(path).catch(() => undefined))?.isFile()) await shell.openPath(path)
     return
   }
   ```
3. 在 macOS 上，`shell.openPath(path)` 会交给 LaunchServices 按默认程序**直接执行或安装**文件（例如 `.command`、`.tool`、`.scpt`、`.applescript`、`.workflow`、`.terminal`、`.dmg`、`.pkg`、`.webloc` 或带有可执行权限的脚本/二进制），且当前代码：
   - 未限制文件路径范围（可指向磁盘上任意文件）；
   - 未拦截危险扩展名或可执行权限位；
   - 使用 `stat()` 会跟随符号链接（symlink），无法拦截指向敏感/可执行目标的链接；
   - `localFile()` 未拒绝包含 `username` / `password` 的 `file://user@/` 异常 URL。
4. 若 AI 回复、第三方仓库 README 或外部会话内容包含提示词注入（例如伪装成 `[查看变更报告](file:///Users/.../payload.command)`），用户误点即会触发本机命令执行。

#### 修复方案（二选一，推荐方案 A）

**方案 A（推荐，零执行风险）：统一改为在访达中定位**
- 强化 `apps/desktop/src/main/routes.ts` 中的 `localFile`：
  ```ts
  export function localFile(href: string) {
    let url: URL
    try { url = new URL(href) } catch { return }
    if (url.protocol !== 'file:' || url.host || url.search || url.username || url.password) return
    const path = fileURLToPath(url)
    if (!path.includes('\0')) return path
  }
  ```
- 修改 `apps/desktop/src/main/shell.ts`：使用 `lstat` 避免跟随恶意符号链接，并改用 `shell.showItemInFolder(path)`：
  ```ts
  import { lstat, stat } from 'node:fs/promises'
  // ...
  case 'openLink': {
    const route = parseRoute(call.href)
    if (route) return navigate(route)
    if (/^https?:\/\//i.test(call.href)) return shell.openExternal(call.href)
    const path = localFile(call.href)
    if (path && (await lstat(path).catch(() => undefined))?.isFile()) {
      shell.showItemInFolder(path)
    }
    return
  }
  ```

**方案 B（如需保留部分文件直接打开）：白名单只读扩展名 + 可执行位拦截 + 其余回退访达定位**
- 仅对明确无执行风险的文本/源码/图片扩展名白名单（如 `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.json`, `.md`, `.txt`, `.css`, `.html`, `.yaml`, `.yml`, `.toml`, `.swift`, `.py`, `.rs`, `.go`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.pdf`）且 `(info.mode & 0o111) === 0`（无可执行位）且非符号链接时允许 `shell.openPath(path)`；
- 其他所有文件一律回退到 `shell.showItemInFolder(path)`，绝不直接 `openPath`。

#### 回归测试要求
在 `apps/desktop/tests/shell.test.ts` 中补充用例：
- `localFile('file://user:pass@/tmp/a.ts')` 返回 `undefined`；
- 对 `.command` / `.sh` / 符号链接调用 `openLink` 时，断言**不触发** `shell.openPath`（方案 A 下所有 `file://` 均仅调用 `shell.showItemInFolder`）。

---

### #2（P1 · 逻辑缺陷）Antigravity 日志解析 `pending` 队列未命中时错位消费

#### 问题位置
- `packages/provider-admin/src/history.ts:222-235`

#### 根因分析
当前实现：
```ts
const match = /Made \d+ replacements? in (.+?)(?: starting at line \d+)? \(\+(\d+)\/-(\d+) lines\)/.exec(text)
const id = /task id:\s*([^\s"]+)/i.exec(text)?.[1] ?? r.task_id
const running = r.status === 'RUNNING'
const index = match ? pending.findIndex(p => p.path === match[1]) : running ? pending.findIndex(p => p.tool) : 0
const [call] = pending.splice(Math.max(0, index), 1)
if (match && index >= 0) call?.correct?.(+match[2], +match[3])
```
- 当 `match` 命中（文件编辑回执）但在 `pending` 中找不到对应 `path`，或 `running === true` 但 `pending` 中已无带 `tool` 的项时，`findIndex` 返回 `-1`；
- `Math.max(0, -1)` 退化为 `0`，`pending.splice(0, 1)` 会**错误弹出队列中第一个无关工具**，把当前 `GENERIC` 事件的 `status` 和 `durationMs` 写到该无关工具上，并导致后续真正的工具回执全部错位。

#### 修复方案
仅在 `index >= 0` 时弹出对应项；未命中时 `call` 为 `undefined`，不破坏队列：
```ts
const match = /Made \d+ replacements? in (.+?)(?: starting at line \d+)? \(\+(\d+)\/-(\d+) lines\)/.exec(text)
const id = /task id:\s*([^\s"]+)/i.exec(text)?.[1] ?? r.task_id
const running = r.status === 'RUNNING'
const index = match
  ? pending.findIndex(p => p.path === match[1])
  : running
    ? pending.findIndex(p => p.tool)
    : (pending.length ? 0 : -1)
const call = index >= 0 ? pending.splice(index, 1)[0] : undefined
if (match && call) call.correct?.(+match[2], +match[3])
const tool = call?.tool
```

#### 回归测试要求
在 `packages/provider-admin/test/admin.test.ts` 中新增用例：
- 构造一条 `PLANNER_RESPONSE` 包含 `[edit_file(pathA), run_command('test')]`；
- 先收到路径不匹配的 `GENERIC` 编辑回执（如 `Made 1 replacement in /other/file.ts (+1/-0 lines).`），再收到正常的 `pathA` 回执与 `run_command` 失败回执；
- 断言 `edit_file(pathA)` 与 `run_command('test')` 各自状态、耗时及行数校正均未被错位污染。

---

### #3（P1 · 稳定性）主进程打开终端时对 `summaries` 使用非空断言

#### 问题位置
- `apps/desktop/src/main/index.ts:283-286`

#### 根因分析
```ts
if (call.method === 'terminal' && call.action.kind === 'open' && call.turnId) {
  const row = [...summaries.values()].find(row => row.turnId === call.turnId)!
  return link.terminal(call.action, row.projectId)
}
```
若渲染层传入的 `turnId` 对应的会话已被删除、归档，或主进程重连后 `summaries` 尚未完成全量投影，`find(...)` 返回 `undefined`，访问 `row.projectId` 将直接抛出未捕获的 `TypeError`。

#### 修复方案
改为安全判空，未命中时交由 `actions.dispatch(call, away)` 回退到当前默认项目（`shell.ts:144` 已有 `(await store.read()).project` 回退逻辑）：
```ts
if (call.method === 'terminal' && call.action.kind === 'open' && call.turnId) {
  const row = [...summaries.values()].find(row => row.turnId === call.turnId)
  if (row?.projectId) return link.terminal(call.action, row.projectId)
}
```

#### 回归测试要求
- 传入不存在的 `turnId` 触发 `terminal` `open` 请求时，不再抛出 `TypeError`，能正常回退到默认项目目录打开终端。

---

### #4（P1 · 竞态）`preload` 层 `watchExternal` 未按 `nativeId` 过滤变更事件

#### 问题位置
- `apps/desktop/src/preload/index.ts:35-39`
- 关联：`apps/desktop/src/main/index.ts:246-258`

#### 根因分析
主进程发送事件时已携带 `nativeId`（`send(win, 'externalChanged', nativeId)`），但 `preload` 直接将 `changed` 传入 `listen('externalChanged', changed)`。快速切换外部会话 A → B 时，A 的 300ms 防抖回调在 `unwatch()` 到达前发出的事件会被 B 的新监听器误收并触发冗余刷新；同时还会把 `nativeId` 字符串透传给声明为 `() => void` 的 `changed` 回调。

#### 修复方案
在 `apps/desktop/src/preload/index.ts` 中显式按 `nativeId` 过滤：
```ts
watchExternal(nativeId, changed) {
  const remove = listen<string>('externalChanged', id => {
    if (id === nativeId) changed()
  })
  void invoke({ method: 'watchExternal', nativeId })
  return () => { remove(); void invoke({ method: 'watchExternal', nativeId: null }) }
},
```

#### 回归测试要求
- 监听 `nativeId = A` 时，模拟收到负载为 `B` 的 `externalChanged` 事件，断言 `changed` 不被调用；负载为 `A` 时断言调用 1 次且无多余参数。

---

### #5（P2 · 一致性）Wire v21 文档与协议快照状态对齐

#### 问题位置
- `packages/contracts/src/version.ts`（当前已为 `PROTOCOL_VERSION = 21`、`PHONE_REMOTE_VERSION = 21`）
- `packages/contracts/test/snapshots/v21.json`（当前为 Git 未追踪文件 `??`）
- `README.md`：第 `5`、`28`、`47`、`68`、`82` 行
- `README.zh-CN.md`：第 `5`、`28`、`47`、`68`、`82` 行

#### 修复方案
1. **同步更新中英文 README 中的协议与 LaunchAgent 标识**：
   - `Wire v20` → `Wire v21`
   - `PROTOCOL_VERSION = 20` → `PROTOCOL_VERSION = 21`
   - `com.clef.clefd.v20` → `com.clef.clefd.v21`
2. **确认 `v21.json` 快照**：
   - 本机运行 `pnpm test` 校验 `packages/contracts/test/contracts.test.ts` 通过，并将 `packages/contracts/test/snapshots/v21.json` 纳入 Git 提交（`git add`）。
3. **确认发版构建号（如本次计划发版）**：
   - 若准备产出新构建，确认是否将根 `package.json` 的 `buildNumber` 从 `10025` 递增至 `10026`，并运行 `pnpm version:generate` 同步更新 `packages/product/src/version.json`、`apps/mobile/package.json`、`apps/mobile/app.json`、`apps/mobile/ios/Clef/Info.plist` 及 README 顶部 Build 号；暂不发版则保持 `10025`。

---

### #6（P2 · 工程规范）消除硬编码本机绝对路径与个人 Apple Team OU

#### 问题位置
1. `packages/provider-admin/test/admin.test.ts:220,236`
2. `scripts/package.sh:27`

#### 修复方案
1. **`packages/provider-admin/test/admin.test.ts`**：
   - 将硬编码本机路径 `'/path/to/Clef/packages/engine/build.ts'` 替换为虚拟路径（如 `'/workspace/clef/packages/engine/build.ts'`），并在第 236 行改用模板拼接 `` `Made 1 replacement in ${path} starting at line 23 (+9/-1 lines).` ``。
2. **`scripts/package.sh`**：
   - 将第 27 行硬编码的 `/^OU=9CM88SYHTY$/m` 改为通过环境变量 `CLEF_MAC_SIGN_OU` 注入（仅设置该变量时按 OU 匹配，否则沿用首个有效 `Apple Development` 证书或回退 `-`）：
   ```js
   const teamOu = process.env.CLEF_MAC_SIGN_OU?.trim()
   if (hashes.length && teamOu) {
     const pem = security('find-certificate', '-a', '-p', '-c', 'Apple Development:')
     for (const block of pem.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g) ?? []) {
       const cert = new X509Certificate(block)
       const hash = cert.fingerprint.replaceAll(':', '')
       if (hashes.includes(hash) && cert.subject.split('\n').includes('OU=' + teamOu)) {
         selected = hash
         break
       }
     }
   }
   ```

---

### #7（P2 · 工程规范）忽略本地运行目录 `.clef/`

#### 问题位置
- `.gitignore`

#### 修复方案
在 `.gitignore` 末尾追加：
```gitignore
.clef/
```
防止本地 `.clef/worktrees/` 下的临时工作树或运行时文件被误提交到 Git。

---

### #8（P1 · 逻辑缺陷）更新器 `update()` 失败且未回滚时错误上报 `phase: 'updated'`

#### 问题位置
- `packages/updater/src/index.ts:163-171`
- 契约定义：`packages/contracts/src/lifecycle.ts:18`（`phase: z.enum(['ready', 'waiting', 'trial', 'updated', 'rolledBack', 'rejected'])`）

#### 根因分析
当前 `update()` 的异常处理分支：
```ts
} catch {
  await candidateWriter?.close().catch(() => {})
  const restored = await rollback(app, data)
  writer = await boot()
  await writer.activate()
  publish({ ...writer.status, phase: restored ? 'rolledBack' : 'updated', pending: undefined, oldHostDraining: false })
  return
}
```
- 如果在 `transaction.promote()` 之前失败（例如 `--trial` 试运行失败或快照失败），此时旧版本尚未被替换，`rollback(app, data)` 会返回 `false`；
- `phase: restored ? 'rolledBack' : 'updated'` 会错误广播 **`updated`**（更新成功），而桌面端 `apps/desktop/src/main/index.ts:321,331` 会把 `updated` 视为升级完成，甚至可能误触发重启或跳转至更新成功页。

#### 修复方案
将未回滚的失败路径改为上报 `'rejected'`（与 `ServiceStatus` 契约枚举保持一致）：
```ts
} catch {
  await candidateWriter?.close().catch(() => {})
  const restored = await rollback(app, data)
  writer = await boot()
  await writer.activate()
  publish({ ...writer.status, phase: restored ? 'rolledBack' : 'rejected', pending: undefined, oldHostDraining: false })
  return
}
```

#### 回归测试要求
在 `packages/updater` 测试中新增用例：
- 模拟 `--trial` 阶段抛错（未执行 `promote()`，`rollback` 返回 `false`），断言对外广播的 `service.status.phase` 为 `'rejected'` 而非 `'updated'`。

---

### #9（P1 · 稳定性）`remoteBridge.stop()` 存在挂起风险，可能阻塞桌面端退出

#### 问题位置
- `packages/remote-bridge/src/index.ts:143-177`
- 关联调用：`apps/desktop/src/main/index.ts:351-353`（`app.once('will-quit', event => { event.preventDefault(); void remote.stop().finally(() => app.quit()) })`）

#### 根因分析
1. `permissions()` 中 `probes.add(child)` 仅在 `child.once('close', () => probes.delete(child))` 时移除；若 `clef-remote-host` 缺失或启动触发 `error`（如 `ENOENT`），可能不会触发或已错过 `close`，导致 `probes` 残留无效进程。
2. `stop()` 中对每个 `probe` 等待 `probe.once('close', () => resolve())` 且**没有超时兜底**；对 `current` 同样假设 `close` 必达且未先判断 `child.exitCode !== null || child.signalCode !== null`。
3. 桌面端退出事件 `will-quit` 调用了 `event.preventDefault()` 并等待 `remote.stop()` 结束后才重新 `app.quit()`，一旦 `stop()` 永不 resolve，应用将无法正常退出。

#### 修复方案
1. 在 `permissions()` 中对 `error` 也执行 `probes.delete(child)`；
2. 抽取带已退出判断与超时兜底的关闭辅助函数用于 `stop()`：
```ts
function settleExit(child: ReturnType<typeof spawn>, graceful: boolean) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(kill)
      clearTimeout(deadline)
      resolve()
    }
    child.once('close', finish)
    child.once('error', finish)
    const kill = graceful
      ? setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 700)
      : undefined
    const deadline = setTimeout(finish, graceful ? 1500 : 500)
    if (graceful) {
      try { child.stdin?.end('{"type":"shutdown"}\n') } catch { try { child.kill('SIGKILL') } catch {} }
    } else {
      try { child.kill('SIGKILL') } catch {}
    }
  })
}
```
在 `stop()` 中统一使用 `settleExit(probe, false)` 与 `settleExit(child, true)`，确保最坏情况下也在 1.5s 内结束并放行 `app.quit()`。

#### 回归测试要求
在 `packages/remote-bridge` 测试中新增用例：
- 传入不存在的二进制路径调用 `permissions()` / `start()` 后立即调用 `stop()`，断言 `stop()` 在超时阈值内正常 resolve 而不挂起。

---

### #10（P2 · 边界处理）`tailscale()` 未防御 `TailscaleIPs` 为 `null` 或非数组

#### 问题位置
- `packages/remote-bridge/src/index.ts:44-48`

#### 根因分析
`tailscale status --json` 在未登录或守护进程刚启动阶段，返回的 JSON 中 `TailscaleIPs` 字段可能为 `null` 或缺失；直接执行 `status.TailscaleIPs.filter(...)` 会抛出 `TypeError`，被外层 `catch` 捕获并误判为 `state: 'failed'`。

#### 修复方案
```ts
const ips = Array.isArray(status.TailscaleIPs)
  ? status.TailscaleIPs.filter((a: unknown) => typeof a === 'string' && tailAddress(a))
  : []
return resolve({ ips, state: 'running' })
```

#### 回归测试要求
- 构造 `BackendState: "Running"` 且 `TailscaleIPs: null` 的模拟输出，断言返回 `{ ips: [], state: 'running' }` 而非 `'failed'`。

---

### #11（P2 · 连接清理）远控中继 `RemoteRooms` 心跳超时使用 `socket.close()` 释放偏慢

#### 问题位置
- `packages/relay/src/remote-rooms.ts:55-65`

#### 根因分析
普通房间 `packages/relay/src/rooms.ts:54` 断开时调用 `socket.terminate()` 立即销毁连接；而 `remote-rooms.ts` 的 `disconnect` 统一调用 `socket.close(code, reason)`。当 `heartbeat` 检测到 `!alive`（对端断网或 TCP 半开）时，优雅关闭握手会等待对端回包直至关闭超时（最长约 30s），延缓连接资源回收。

#### 修复方案
区分主动踢出与死连接强制销毁：
```ts
const disconnect = (code = role === "phone" ? 4000 : 4001, reason = "", force = false) => {
  socket.off("close", cleanup);
  if (force || socket.readyState !== WebSocket.OPEN) {
    socket.terminate();
  } else {
    socket.close(code, reason);
    setTimeout(() => {
      if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
    }, 1000).unref();
  }
  cleanup();
};
let alive = true;
const heartbeat = () => {
  if (!alive || socket.readyState !== WebSocket.OPEN) return disconnect(undefined, "", true);
  alive = false;
  socket.ping();
  cancelPing = this.clock.after(PING_MS, heartbeat);
};
```

#### 回归测试要求
- 在 `packages/relay` 测试中验证：心跳超时触发时调用 `terminate()` 立即断连；撤销/顶号踢出时仍先发送对应关闭码（`4000` / `4001` / `4002`）。

---

### #12（P2 · 文档一致性）中英文 README 中继路径与实际代码不一致

#### 问题位置
- `README.md:51`（当前写为 ``(`/relay` + `/clef-remote` binary rooms)``）
- `README.zh-CN.md:51`（当前写为 `（/relay 与 /clef-remote 二进制房间）`）
- 实际代码与配置：`packages/relay/src/server.ts:44`（`req.url !== "/clef"`）、`deploy/relay/Caddyfile`、`deploy/relay/nginx.conf`

#### 修复方案
与 #5 同步修改：
- `README.md:51`：`/relay` → `/clef`
- `README.zh-CN.md:51`：`/relay` → `/clef`

---

## 3. 建议执行顺序

1. **第一批（安全与高优稳定性缺陷）**：完成 **#1 → #2 → #3 → #4 → #8 → #9**，并补齐对应单元测试。
2. **第二批（边界处理、连接清理与工程规范）**：完成 **#10 → #11 → #5 → #12 → #6 → #7**，检查 `git status` 确保无多余未追踪文件且 `v21.json` 已暂存。
3. **第三批（全量回归验证）**：在本机终端执行第 5 节的完整校验命令。

---

## 4. 可选：本机派发 Codex 子会话参考命令

如果你希望通过本机 Clef 将本修复方案派发给 Codex 子会话在独立工作树中执行，可先确认 #1 采用方案 A 或 B，然后在本机终端运行：

```sh
export PATH="/Applications/Clef.app/Contents/Resources/clefd:$PATH"
clef start \
  --run-id fix-v21-audit \
  --provider codex \
  --prompt "请按 docs/next/remediation-plan-v21.md 依次修复全部 12 个问题项（#1 采用方案 A：showItemInFolder；#2~#12 按文档执行），补齐对应单元测试，最后运行 pnpm version:check && pnpm check:protocol && pnpm check:boundaries && pnpm typecheck && pnpm lint && pnpm test 并汇报结果。"
```

---

## 5. 验收与回归检查清单

在本机已配置 Node `24.23.0` 与 pnpm `10.34.10` 的终端中，依次执行并确保全部通过：

```sh
pnpm version:check
pnpm check:protocol
pnpm check:boundaries
pnpm typecheck
pnpm lint
pnpm test
pnpm check:artifacts
pnpm --filter @clef/desktop test:e2e
```
