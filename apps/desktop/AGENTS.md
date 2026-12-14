# Clef 桌面

- `src/main/index.ts` 管窗口与托盘，`src/preload/index.ts` 只暴露具名操作。引擎、设置、钥匙串接口见 `src/ports.ts`。
- `src/resources.ts` 集中管理隔离标识。仅桌面设置录入中继地址。配置只保存密钥引用。测试只用临时目录和内存钥匙串。
- `src/main/launchd.ts` 只返回 plist 文本。禁止安装或加载 LaunchAgent。
- 根目录安装工作区依赖后，包内执行 `pnpm typecheck`、`pnpm build`、`pnpm test` 验证。Vitest 只开一个工作线程。
