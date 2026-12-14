# @clef/mcp

- `src/main.ts` 提供 clef stdio 服务，Node 24.23.0 直接运行可擦除类型的 TS。stdout 只写协议帧。心跳只发给提供 progressToken 的请求。
- `@clef/client-runtime（workspace:*）` 复用同一检出的编排和本机传输。精确锁定 @modelcontextprotocol/sdk 1.32.2（MIT，stdio、取消及进度协议）和 zod 4.6.7（MIT，工具名与 SDK schema）。
- 精确锁定 TypeScript 6.0.3（Apache-2.0，编译）、@types/node 24.19.5（MIT，流接口类型）和 Vitest 5.1.2（MIT，单线程及虚拟时钟）。
- 根目录安装工作区依赖后，包内执行 `npm run build && npm test`。`npm run measure` 使用 1.x 的静态工具声明字节数，按 UTF-8 统计工具数组和合成场景回包。
