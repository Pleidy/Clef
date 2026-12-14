# Clef 本机引擎

在根目录用固定 Node 执行 `npx --yes pnpm@10.34.10 install` 和 `pnpm --filter @clef/engine build`。esbuild（MIT）将 clefd、独立宿主、SQLite 工作线程、CLI 和 MCP 编译为五个 Node ESM 入口。node-pty 预编译模块随宿主放在同一产物目录。打包后用 `Contents/Resources/clefd/clef` 运行随包 Node 和 CLI。

`node packages/engine/dist/index.js` 使用 `CLEF_DATA_DIR` 指定的数据目录，默认放在当前用户的 Clef 应用支持目录。每个目录运行一个实例。引擎和客户端在该目录下使用 `com.clef.clefd.v<协议版本>.sock`。引擎输出 listening 后可接收派发。停止 clefd 会等待宿主与写入线程退出。

Codex 和 Claude 支持派发、续接、审批与结果回放。settings.json 的可选 providerPaths 按 codex、claude 设置绝对可执行路径，providerKeys 单独保存钥匙串引用。独立工作区和轮次提交见 [workspace](../workspace/README.md)。本机 MCP、CLI 和手机使用同一套 [Decision 和工作树协议](../../docs/next/protocol.md)。测试通过隔离的临时执行端回放脱敏录制与合成数据。

安装后用 App 内的 `Contents/Resources/node-runtime/bin/node` 运行 `Contents/Resources/clefd/mcp.js` 启动 stdio MCP。CLI 和 MCP 的 start、batch 回执都提供可执行的 wait 和 report 命令。wait 按派发游标订阅，本轮报告用 `report/<turn>`，批量报告用 `batch/<batch>`。也可用 `view SESSION --full` 读取会话最新报告。

- 设置的 `providers.<driver>.modelProfiles` 和 `customProviders[].modelProfiles` 按 id 或别名选取。省略配置时使用 default，显式字段优先，续接沿用已解析的执行参数。自定义代理项保存 id、name、driver、protocol、baseUrl 和模型配置。密钥按代理 id 在 providerKeys 引用系统钥匙串。
- 本机 V3 客户端通过任务标签携带主会话、主目录、需求标题、工作阶段和冲突策略。用 `list-sessions --master-session-id ID` 跨需求查看同组任务。省略 run_id 时，主会话和 run_title 确定同一需求。
- isolation=worktree 强制隔离，shared 允许共享写入。auto 冲突时按 conflict_policy 选择 queue、worktree 或 shared。未指定时单次派发使用 workspaceConflictPolicy，批量派发冲突时使用工作树。analysis 和 review 不占写锁，权限独立指定。
