入口为 `src/index.ts`。进程、密钥和探测命令经 `src/ports.ts` 注入。只传隔离环境，启动时才解析引用，禁止记录环境和凭据。
每轮创建解析器，按原始顺序喂 JSON。块按会话、轮次、消息、块 ID 和版本合并。执行端问题只产生待决事件。
在本目录执行 `pnpm typecheck && pnpm test`。只回放包内合成帧，Vitest 单线程。
