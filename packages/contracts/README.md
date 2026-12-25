# @clef/contracts

Clef 的 Clef Wire 消息和领域对象由 [src/index.ts](src/index.ts) 导出。每个同名值是 Zod schema，同名类型从 schema 推导。包内只描述 JSON 数据，连接、持久化、归并和授权由各自的实现负责。详见[协议](../../docs/next/protocol.md)和[功能矩阵](../../docs/next/feature-matrix.md)。

```ts
import { WireFrame, LOCAL_MIN_VERSION, LOCAL_VERSION } from "@clef/contracts"

const frame: WireFrame = WireFrame.parse({
  type: "hello", client: "cli", versions: { min: LOCAL_MIN_VERSION, max: LOCAL_VERSION },
})
```

## 独立验证

根目录安装工作区依赖后，在本目录使用固定 Node。

```sh
pnpm typecheck
pnpm test
```

手机和桌面共用的消息定义变化时，在 `src/version.ts` 提升 `PROTOCOL_VERSION`，保留全部 `test/snapshots/v<版本>.json`。只改注释、常量或辅助函数不影响消息定义。

CLI、MCP 和状态行使用 `LOCAL_MIN_VERSION` 到 `LOCAL_VERSION`，取双方支持的最高版本。新增可选字段不升本机版本。删除、改名、改类型、收紧约束或新增必填字段须提升 `LOCAL_VERSION`。共享消息同时适用两条规则。执行 `pnpm snapshot` 生成新版本快照并同步 `test/snapshots/local.json`，在根目录运行 `pnpm check:protocol` 对照 Git 基线。

本机 v32 起忽略未知回包字段和消息。兼容严格解析的 v25–v31 时，新增可选回包字段须在 `packages/engine/src/local-replies.ts` 的 `localFields` 登记消息类型、字段路径和起始版本 32。路径用点分隔，数组省略下标。审批详情和会话详情分别使用 `Decision` 和 `SessionInfo`。当 `LOCAL_MIN_VERSION` 提高到 32，可一起删除清单、过滤逻辑和 `checkStrictReplies` 检查。

引擎和更新服务分别监听 `com.clef.clefd.sock` 和 `com.clef.update.sock`。兼容别名从本机最低支持版本发布到 v31，提高最低版本后不再发布低于该版本的旧名。

## 依赖

| 依赖 | 许可证 | 用途 |
| --- | --- | --- |
| zod | MIT | 同一份定义提供运行时解析、TypeScript 类型和 JSON Schema。 |
| typescript | Apache-2.0 | 在独立包内检查类型。 |
| @types/node | MIT | 为快照工具和测试使用的 Node 文件接口提供类型。 |
| vitest | MIT | 单 worker 运行协议和版本测试。 |
