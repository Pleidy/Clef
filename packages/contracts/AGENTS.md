# @clef/contracts

入口为 `src/index.ts`，公开类型由同名 Zod schema 推导。协议变更要升 `PROTOCOL_VERSION` 并用 `pnpm snapshot` 新增快照，保留旧版本。只定义公开 JSON 结构，不存放密钥或执行副作用。

在本目录运行 `pnpm typecheck && pnpm test`。
