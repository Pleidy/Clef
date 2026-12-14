# @clef/output

- 入口为 `src/index.ts` 的 `OutputStore`，每个命令由单个写入者依次 open、append、close。订阅同步直推，read 从压缩文件补页。偏移量按原始字节计数，JSON 中的 data 为 base64。
- 根目录安装工作区依赖后，包内执行 `pnpm test`。
- 运行时只使用 Node 的文件系统和 zlib。开发依赖固定 TypeScript 6.0.3（Apache-2.0）编译并产出声明、@types/node 24.19.5（MIT）匹配 Node 24、Vitest 5.1.2（MIT）单线程验证。
