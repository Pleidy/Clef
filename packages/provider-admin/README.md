# 执行端管理与桌面接入

在本机 Unix 会话用 `desktop` 握手。发送 [ProviderAdminRequest](../contracts/src/provider-admin.ts)，按 `requestId` 匹配 `provider.admin.result`。失败只返回 `result.kind=error` 与错误码。安装和网络 I/O 在引擎写队列外运行。桌面主进程按命令转发，渲染进程无需套接字或读取配置文件。

```json
{"type":"provider.admin","requestId":"catalog-1","command":{"kind":"check","routeId":"saved-id","model":"selected"}}
```

| command.kind | 参数与结果 |
| --- | --- |
| list、configure | list 返回六端、安装方式、服务商模板和已存路由的网络、凭据引用状态。configure 按 driver 写 enabled 或 authMode，保留 modelProfiles 和其他设置。 |
| login、inspect | login 在 Terminal 打开原生授权。完成后 inspect 刷新版本和登录状态。native_env 沿用该驱动的本机配置。dsh 的 TUI 身份与 headless 凭据分别处理。 |
| plan、start、job、cancel | driver、action、method 选择登记命令。start 的 requestId 为 jobId，可传 enableAfter。job、cancel 用 jobId。成功需复检到安装和版本，授权单列。 |
| catalog、check | 使用已解析的 routeId 及可选的 model。原生读取缓存或 CLI 目录，保存的服务商只 GET 模型列表。modelListed、authorized、modelUsable 分列。未验证推理时 modelUsable 固定为 null。模型未声明 fast 时隐藏开关。 |
| credential | 使用桌面已有的 saveProviderKey 先将值存入系统钥匙串。Wire 只传 routeId 与 enabled 绑定或解除引用。解除不删除钥匙串项。 |
| network、exit | 路由保存 direct、system 或 proxy 网络。本机 Claude 和 anthropic.com 及其子域的线路必须启用出口检查，至少指定允许地区或 IP，同时配置时两者均须匹配。每轮通过 api.anthropic.com 检测，失败时禁止发送。其他线路可关闭检查。直接 API 调用方用 `providerNetwork(network, required)` 的结果作为 `providerFetch(url, init, env)` 的第三个参数，CLI 在宿主启动前取同一环境。 |
| history、detail、takeover | 按 driver 和 nativeId 浏览 Codex、Claude。takeover 使用原工作目录、线程及 runId、prompt，返回持久派发回执。活动写者标为 tui、desktop、headless 或 unknown，不结束占用进程。 |
| usage | 可筛选 runId、attemptId、routeId。按 turnId 对账并保留重试、父子归属。input 已含缓存，reasoning 属于输出，不能再加一次。null 显示「未知」，updatedAt 和 resetsAt 为毫秒时间戳。estimatedUsd 与 billedUsd 独立，窗口过期标 stale。 |
| integrations、preview、apply、undo | 预览传 driver、enabled，应用时附原 revision。引擎写入私有目录 integration-transactions 后才改配置，返回 transactionId 供撤销。配置再变更会拒绝陈旧操作。冲突项不覆盖。 |

原生 `claude` 固定使用 `native_env`，与终端共用 `~/.claude` 和系统钥匙串登录。仅当用户已设置 `CLAUDE_CONFIG_DIR` 时才沿用该变量。登录按钮在 Terminal 执行 `claude auth login`。旧的 `authMode` 和 `providerKeys.claude` 会被忽略。切换到 `oauth`、`gateway` 或启用 Clef 密钥均返回 `unsupported-auth`。使用 Claude 驱动的自定义服务商仍使用自己的目录、地址和密钥。

引擎接入点为 [provider-admin](../engine/src/provider-admin/index.ts)。`settings.json` 沿用 `providers[driver]`、`customProviders[].id` 和 `providerKeys[routeId]`。自定义服务商的 baseUrl、protocol、credentialType、models 和 network 从已保存的路由读取。配置名、默认档、代理驱动选择与旧设置迁移归设置模块。模型目录只报告能力，不解释别名。新增执行端的原始结构化事件交给 `admin.observe(turnId, frame)`，在引擎提交轮次时一起持久化。

集成使用随引擎打包的 mcp.js、status.js 与编排技能。Claude 已配置其他状态栏时保持原样。pi 扩展注册 stdio MCP。临时 HOME 验证见 [Wire 测试](../engine/src/provider-admin/admin.test.ts)、[管理测试](test/admin.test.ts)、[集成测试](../integrations/test/integrations.test.ts)和[对账测试](../usage/test/usage.test.ts)。
