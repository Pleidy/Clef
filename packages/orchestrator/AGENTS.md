# @clef/orchestrator

- 入口 `src/index.ts`。调用 `transition(state, command, now)`，按事件顺序用 `project` 回放。调用方提供同一时基的时间和带主体作用域的 OperationId，串行提交投影、事件、待办和回执。
- 仅当 `sent` 的新事件提交后，执行端才发出对应写入。崩溃后 `recover.maxRecoveries` 按未领取的副作用计数，省略时不限。已发出或待核对的写入仅查询。确认 checkpoint 释放工作区，合并状态单独回报。
- `mergeStream` 只处理按版本顺序补齐的消息块，流式内容不进业务事件表。
- 包内验证用 `pnpm typecheck && pnpm test`。单线程 Vitest 5 和 Vite 8（MIT）负责确定性测试和 TypeScript 加载，TypeScript（Apache-2.0）与 @types/node（MIT）负责静态检查和 Node 内置摘要 API 类型。精确版本见 package.json，无运行时第三方依赖。
