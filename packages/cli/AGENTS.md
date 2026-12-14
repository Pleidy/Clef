# @clef/cli

- `src/main.ts` 提供 clef，Node 24.23.0 直接运行可擦除类型的 TS。等待占用一次订阅，取消只退订。stdout 只输出结果。
- `@clef/client-runtime（workspace:*）` 复用同一检出的编排和本机传输。精确锁定 TypeScript 6.0.3（Apache-2.0，编译）、@types/node 24.19.5（MIT，命令行接口类型）和 Vitest 5.1.2（MIT，单线程测试）。
- 根目录安装工作区依赖后，包内执行 `npm run build && npm test`。
