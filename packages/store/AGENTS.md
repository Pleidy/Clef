# @clef/store

- 入口为 `src/index.ts`，存储接口见 `src/ports.ts`。
- SQLite 写连接只由 `src/worker.ts` 持有。回执与业务变更同一事务，外部副作用在提交后执行。
- 自动回收仅处理无引用且符合条件的登记缓存。保留用户数据、回执和水位。
- 本目录运行 `npm run typecheck && npm test`。测试使用隔离目录和虚拟时钟。
