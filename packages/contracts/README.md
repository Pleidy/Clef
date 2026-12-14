# @clef/contracts

Clef 的 Clef Wire 消息和领域对象由 [src/index.ts](src/index.ts) 导出。每个同名值是 Zod schema，同名类型从 schema 推导。包内只描述 JSON 数据，连接、持久化、归并和授权由各自的实现负责。详见[协议](../../docs/next/protocol.md)和[功能矩阵](../../docs/next/feature-matrix.md)。

```ts
import { WireFrame, PROTOCOL_VERSION } from "@clef/contracts"

const frame: WireFrame = WireFrame.parse({
  type: "hello", client: "cli", versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
})
```

## 独立验证

根目录安装工作区依赖后，在本目录使用固定 Node。

```sh
pnpm typecheck
pnpm test
```

修改公开消息时，在 `src/version.ts` 递增 `PROTOCOL_VERSION`，执行 `pnpm snapshot`，审阅并提交新增的 `test/snapshots/v<版本>.json`。生成器只允许创建新文件。测试按导出名收集所有 Zod schema，比较完整 JSON Schema 和最新版本号。旧文件保留，Vitest 的 `-u` 不会改写它们。跨字段约束（如版本区间的先后关系）还需由 Zod 和针对性测试覆盖。

## 依赖

| 依赖 | 许可证 | 用途 |
| --- | --- | --- |
| zod | MIT | 同一份定义提供运行时解析、TypeScript 类型和 JSON Schema。 |
| typescript | Apache-2.0 | 在独立包内检查类型。 |
| @types/node | MIT | 为快照工具和测试使用的 Node 文件接口提供类型。 |
| vitest | MIT | 单 worker 运行协议和版本测试。 |
