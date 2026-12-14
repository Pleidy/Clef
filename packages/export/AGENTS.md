# @clef/export

入口为 `src/index.ts`。附件引用相对引擎附件目录解析。诊断包只接受引擎已筛选的字段。归档成功后才发布文件。

在仓库根目录运行 `pnpm exec vitest run packages/engine/src/files/wire.test.ts --pool=threads --maxWorkers=1 --no-file-parallelism`。
