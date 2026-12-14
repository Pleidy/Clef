# @clef/search

入口为 `src/index.ts`。只有存储工作线程创建写连接。分词、扫描和查询在引擎的搜索线程完成。

在仓库根目录运行 `pnpm exec vitest run packages/engine/src/files/wire.test.ts --pool=threads --maxWorkers=1 --no-file-parallelism`。
