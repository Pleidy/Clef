# 设置 → 集成：Gemini 助手

Gemini 桌面端首选本地 MCP。「Gemini 助手」在原有「MCP 集成」下方独立展示，由用户在 Gemini 中添加连接器。Clef 通过现有的 `window.clef.integrationPaths()` 读取本机路径，界面和复制内容跟随中英文语言设置。

## 本地 MCP

默认收起指引，显示「启用指引」和主按钮「复制启动命令」。展开后按以下三步配置。

1. 在 Gemini 桌面端打开「连接器 → + 自定义 → 本地 MCP」。名称填 `Clef`，说明填「编排和管理本机 Clef 子会话」（英文为 `Orchestrate and manage local Clef sub-sessions`）。
2. 粘贴启动命令 `${nodePath} ${mcpPath}`，勾选「授予完整文件访问权限」并保存。含空格的路径分别用双引号包裹。此权限允许 MCP 进程访问 `dataDir` 下的引擎套接字。
3. 点击「复制协作指令」并发送给 Gemini。每次派发都传入 `master_session_id`（同一主会话沿用固定 ID）、`master_title`（主会话标题）和 `master_cwd`（项目目录）。若外部完成事件无法唤醒 Gemini，派发后在同一轮用 `agent_wait` 阻塞等待，超时后继续等待，直到所有子会话结束。需要审批时向用户确认。

## 底部折叠项

- **备选方式：目录授权 + CLI 派发**。展开后可复制 `resourcesDir`、`dataDir` 和接入指令。允许 Gemini 访问这两个目录及本地套接字后，运行 `CLEF_DATA_DIR="<dataDir>" "<cliPath>" list-sessions --json` 验证连通性，再用 CLI 派发和等待。
- **使用终端版 Gemini CLI？** 展开后显示可合并到 `~/.gemini/settings.json` 的 `mcpServers.clef` 配置，按本机路径填入 `command`、`args` 和 `env.CLEF_DATA_DIR`，并设置 `env.CLEF_CALLER` 为 `gemini`。
