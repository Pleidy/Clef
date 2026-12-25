# @clef/contracts

入口为 `src/index.ts`，公开类型由同名 Zod schema 推导。手机和桌面消息定义变更须升 `PROTOCOL_VERSION`。本机组件仅在删除、改名、改类型、收紧约束或新增必填项时升 `LOCAL_VERSION`。本机可选回包字段须登记到引擎 `localFields`，最低版本升到 32 后可连同严格兼容检查一起删除。用 `pnpm snapshot` 新增版本快照并更新本机基线，保留旧版本。只定义公开 JSON 结构，不存放密钥或执行副作用。

在本目录运行 `pnpm typecheck && pnpm test`。
